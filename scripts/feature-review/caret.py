"""CARET_679_REPLAY 3절. 저장한 결과만 검산하며 현재 빌드의 실행 수에 넣지 않는다."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import sys
import time

BASE = Path(__file__).resolve().parents[2] / 'artifacts/caret-codes-20261215/save-cmp'
INPUT = BASE / 'fx-codes2.hwpx'
ORACLE = BASE / 'out/h-fx.json'
INDEX = BASE / 'out/r13/x.json'
ARCHIVE = BASE / 'out/r14/x.json'
SHA_INPUT = 'c25c810e7320ea2df64281ec8f59877115f7ea1a47daa6885d3a56ad9d3b98d1'
SHA_ORACLE = '686cd46f476312277110702c189a95c589f84e89bd7c25c7903f3f74e9893165'
SHA_IDS = '2455eea1d703a3c0d3833f436761e2eff037bf6b360a5806d51324cdd408afb7'
SHA_ARCHIVE = '5f96a8ed4c934aa099941995de5d553f5894031090962ca312cc39d869fc2b7f'
OPS = ['type', 'ime', 'bs', 'del', 'enter', 'tab', 'paste']


def strict(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError('JSON 키 중복')
    return obj


def load(file):
    return json.loads(file.read_text(encoding='utf8'), object_pairs_hook=strict)


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def id_hash(ids):
    return hashlib.sha256('\n'.join(sorted(ids)).encode('utf8')).hexdigest()


def reference():
    if sha(INPUT) != SHA_INPUT or sha(ORACLE) != SHA_ORACLE:
        raise ValueError('입력 또는 한/글 기준 지문 불일치')
    ids = list(load(INDEX)['cases'])
    oracle = load(ORACLE)
    if len(ids) != 679 or id_hash(ids) != SHA_IDS or set(ids) - oracle['cases'].keys():
        raise ValueError('ID 기준 누락 또는 지문 불일치')
    return ids, oracle


def norm(paras):
    if not isinstance(paras, list) or not all(isinstance(p, str) for p in paras):
        raise ValueError('문단 결과 오류')
    return [re.sub(r'[A-Za-z]:\\+[^ ]*?\.hwpx', '<경로>', re.sub(r'\d{4}년 \d{1,2}월 \d{1,2}일', '<날짜>', p)) for p in paras]


def compare(ids, oracle, run):
    rows = run['cases']
    if run.get('error') or len(rows) != len(ids) or set(rows) != set(ids):
        raise ValueError(f"실행 오류 또는 ID 불일치 (누락 {len(set(ids)-rows.keys())}, 추가 {len(rows.keys()-set(ids))})")
    undo, drift = ({r['case'] for r in run[k]} for k in ('undo', 'drift'))
    if (undo | drift) - rows.keys():
        raise ValueError('계획에 없는 되돌리기 기록')
    for key in oracle['base']:
        if not (norm(oracle['base'][key]) == norm(run['base'][key]) == norm(run['base'][key + '|model'])):
            raise ValueError('처음 문서 불일치 ' + key)
    for cid in ids:
        doc, view, para, step, op = cid.split('|')
        key = doc + '|' + view
        h, r = oracle['cases'][cid], rows[cid]
        facts = {'id': cid, 'op': op, 'at': r.get('at'), 'undoDifference': cid in undo, 'gapDrift': cid in drift}
        if 'error' in h or 'error' in r or r.get('liveErr'):
            yield {**facts, 'status': 'fail', 'error': h.get('error') or r.get('error') or r.get('liveErr')}
            continue
        try:
            expected, saved = norm(h['paras']), norm(r['paras'])
            # editor_ops.py가 편집기와 서버가 같을 때만 model에 null을 쓴다.
            model = saved if r['model'] is None else norm(r['model'])
            seq = run['stops'][key][para[1:]]
            facts.update(modelMatches=model == expected, serverMatches=saved == expected,
                         stopCountMatches=len(seq) == len(oracle['stops'][key][para[1:]]),
                         reached=r['at'] == seq[int(step[1:])], pushes=r['pushes'])
            good = (facts['modelMatches'] and facts['serverMatches'] and facts['stopCountMatches']
                    and facts['reached'] and cid not in (undo | drift))
            yield {**facts, 'status': 'pass' if good else 'fail'}
        except (KeyError, TypeError, ValueError, IndexError) as err:
            yield {**facts, 'status': 'unverified', 'error': str(err)}


def main(out, file):
    t = time.monotonic()
    try:
        ids, oracle = reference()
        result_sha = sha(file)
        if file == ARCHIVE and result_sha != SHA_ARCHIVE:
            raise ValueError('원본 r14 지문 불일치')
        result = load(file)
        counts = Counter()
        with (out / 'cases.jsonl').open('x', encoding='utf8') as stream:
            for row in compare(ids, oracle, result):
                stream.write(json.dumps(row, ensure_ascii=False) + '\n')
                stream.flush()
                counts[row['status']] += 1
        summary = dict(mode='saved-recheck', file=str(file), inputSha=SHA_INPUT, oracleSha=SHA_ORACLE,
                       resultSha=result_sha, idSha=id_hash(ids), reference=oracle['hwp_version'],
                       counts=counts, undo=len(result['undo']), drift=len(result['drift']),
                       originalSeconds=result['secs'], recheckSeconds=time.monotonic() - t)
        code = 1 if counts['fail'] else 0 if counts['pass'] == 679 else 2
    except (OSError, ValueError, TypeError, KeyError, IndexError) as err:
        summary, code = dict(mode='saved-recheck', counts={'unverified': 679}, error=str(err)), 2
    text = json.dumps(summary, indent=2, ensure_ascii=False)
    (out / 'summary.json').write_text(text, encoding='utf8')
    print(text)
    return code


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf8')
    sys.exit(main(Path(sys.argv[1]), Path(sys.argv[2])))
