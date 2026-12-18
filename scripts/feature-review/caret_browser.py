"""현재 Studio에서 고정된 ID로 브라우저 조작을 재현한다. 저장 대기는 UI 시험에서 따로 확인한다."""
import base64
import json
import sys
import time

from caret import BASE, OPS, SHA_IDS, SHA_INPUT, SHA_ORACLE, reference, norm
from __main__ import position, settle, code_view, require

# 원래 독립 판정기의 XML 토큰화 함수를 그대로 쓴다.
sys.path.insert(0, str(BASE))
import tok


def sweep(page, frame, mode, plan, record, errors, out):
    ids, oracle = reference()
    def key(cid):
        _, view, p, k, op = cid.split('|')
        return view == 'off', int(p[1:]), int(k[1:]), OPS.index(op)

    plan.extend(sorted(ids, key=key)[:int(mode)])
    require(len(plan) == int(mode) and set(OPS) == {cid.split('|')[-1] for cid in plan}, '동작 누락')
    require(page.evaluate('!!__doc.s.live.paused && !__doc.s.live.pushes'), '실시간 저장 중지 실패')
    session = page.context.new_cdp_session(page)
    kb = page.keyboard
    sequences = {}

    def state():
        return frame.evaluate("""()=>{ const ih=rhwpStudio.plugins.deps.getInputHandler(), c=ih.cursor, p=c.getPosition();
          return {para:p.paragraphIndex,off:p.charOffset,gap:c.currentCodeGap?.()??null,cell:p.cellPath??p.parentParaIndex??null,
            selected:c.hasSelection(),field:ih.fieldStartExitKey?'s':ih.fieldEndExitKey?'e':'',canUndo:ih.canUndo()}; }""")

    def paragraphs():
        encoded = frame.evaluate("""()=>{const a=rhwpStudio.plugins.deps.wasm.exportHwpx();
          let text=''; for(let i=0;i<a.length;i+=8192)text+=String.fromCharCode(...a.subarray(i,i+8192));return btoa(text)}""")
        return norm([tok.fmt_para(p) for p in tok.doc_paras(base64.b64decode(encoded))])

    def gaps(p):
        return frame.evaluate("""para=>{const d=rhwpStudio.plugins.deps.wasm.doc,n=d.getLogicalLength(0,para),g=[];
          for(let i=0; i<=n; i++){const data=JSON.parse(d.getCodeGap(JSON.stringify({sec:0,para,charOffset:i})));
            g.push(data.codes.map(c=>c.kind || c.label || JSON.stringify(c)))}
          return g}""", p)

    def press(k):
        kb.press(k)
        settle(frame)

    def stops(view, p):
        key = f'fx-codes2|{view}'
        if (view, p) not in sequences:
            seq = [state()]
            for _ in range(60):
                press('ArrowRight')
                reached = state()
                if reached['para'] != p or reached['cell'] is not None or reached == seq[-1]:
                    break
                seq.append(reached)
            sequences[view, p] = seq
            with (out / 'stops.jsonl').open('a', encoding='utf8') as f:
                f.write(json.dumps(dict(key=key, para=p, actual=seq,
                    expectedCount=len(oracle['stops'][key][str(p)])), ensure_ascii=False) + '\n')
            position(page, frame, p, view == 'on')
        return sequences[view, p], len(oracle['stops'][key][str(p)])

    def apply(op, row):
        if op == 'type':
            kb.type('Z')
        elif op == 'ime':
            for text in ['ㄱ', '가']:
                session.send('Input.imeSetComposition', dict(text=text, selectionStart=1, selectionEnd=1))
            session.send('Input.insertText', dict(text='가'))
        elif op == 'paste':
            press('Shift+ArrowRight')
            if not state()['selected']:
                row['emptySelection'] = True
                return
            press('Control+c')
            press('End')
            press('Control+v')
        else:
            press({'bs': 'Backspace', 'del': 'Delete', 'enter': 'Enter', 'tab': 'Tab'}[op])
            if op in ('bs', 'del'):
                got = frame.evaluate("""()=>{const d=[...document.querySelectorAll('[role="alertdialog"],[role="dialog"],.modal-overlay .dialog-wrap')]
                  .find(e=>e.offsetParent!==null); return d?[d.innerText.slice(0,120),d.matches('.dialog-wrap')]:null}""")
                if got:
                    response = 'Enter' if got[1] or '지울까요' not in got[0] else 'y'
                    row['dialog'] = [got[0], response]
                    press(response)
        settle(frame)

    def one(cid, row):
        _, view, para, step, op = cid.split('|')
        p, k = int(para[1:]), int(step[1:])
        error_count = len(errors)
        started = time.perf_counter()
        row.update(op=op, path='chromium-memory', view=view, paragraph=p, step=k)
        # 공동 편집기의 다시 열기는 로컬 글꼴 동의창을 띄우지 않고 기록을 비운다.
        # 시험 서버의 고정 원본을 다시 읽는 시간도 브라우저 실행 시간에 포함한다.
        page.evaluate("""async()=>{let timer; try {await Promise.race([__doc.editor.reload(),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error("문서 다시 열기 시간 초과")),12000)})])}
          finally {clearTimeout(timer)}}""")
        settle(frame)
        code_view(frame, view == 'on')
        position(page, frame, p, view == 'on')
        initial = state()
        require(not initial['canUndo'] and not initial['selected'], '편집 기록 또는 선택이 남음')
        before = paragraphs()
        require(before == norm(oracle['base']['fx-codes2|' + view]), '처음 문서 불일치')
        gap = gaps(p)
        row['resetMs'] = (time.perf_counter() - started) * 1000
        seq, expected_count = stops(view, p)
        row.update(stopCount=len(seq), expectedStopCount=expected_count)
        for _ in range(k):
            press('ArrowRight')
        row['at'] = state()
        row['reached'] = (row['at']['para'] == p and row['at']['cell'] is None and
                          k < len(seq) and row['at'] == seq[k] and len(seq) == expected_count)
        require(row['reached'], '한/글과 멈추는 자리 수가 다르거나 계획한 위치에 도달하지 못함')
        apply(op, row)
        row['after'] = state()
        row['paras'] = result = paragraphs()
        row['changed'] = result != before
        row['undo'] = 'unchanged'
        if row['changed']:
            kb.press('Escape')
            press('Control+z')
            restored = paragraphs()
            row['undo'] = 'restored' if restored == before else 'differs'
            row['gapRestored'] = gaps(p) == gap
        t = time.perf_counter()
        expected = norm(oracle['cases'][cid]['paras'])
        row['matches'] = result == expected
        row['compareMs'] = (time.perf_counter() - t) * 1000
        row['errors'] = errors[error_count:]
        require(not row['errors'] and row['matches'] and row['undo'] != 'differs'
                and row.get('gapRestored', True), '한/글 결과·되돌리기 또는 화면 오류 확인')

    (out / 'reference.json').write_text(json.dumps(dict(input=SHA_INPUT, oracle=SHA_ORACLE,
        allIds=SHA_IDS, planned=plan, version=oracle['hwp_version']), ensure_ascii=False), encoding='utf8')
    for cid in plan:
        record(cid, lambda row: one(cid, row))
        require(not page.is_closed(), '브라우저 종료')
    require(page.evaluate('!!__doc.s.live.paused && !__doc.s.live.pushes'), '메모리 시험 중 저장 발생')
