# 선택 지우기 2차 — 누름틀·메모·형광펜·표 칸 꼴에서 한/글 2022 결과를 잰다(별도 데스크톱의 내 한/글만, owned_hwp).
# 쓰기: py -3.11 -I hangul_fixture2.py <폴더 fx2> <결과.json>
# 기록: 지우기 전에 고른 글(saveblock)과, 지운 뒤 문단마다 선 수·글·누름틀 종류·형광펜 수(표 칸 꼴은 첫 칸 문단)
import json, os, re, sys, zipfile, shutil, tempfile
sys.path.insert(0, r'<repo>\tests\helpers')
from hangul_com import owned_hwp

folder, out_path = sys.argv[1], sys.argv[2]
ACT = {'B': 'MoveDocBegin', 'P': 'MoveNextParaBegin', 'n': 'MoveNextChar', 's': 'MoveSelNextChar',
       'E': 'MoveSelParaEnd', 'A': 'SelectAll', 'D': 'MoveSelDocEnd', 'e': 'MoveParaEnd'}
BODY = {'select_all': 'A', 'p1_all': 'BPE', 'p1_from1_end': 'BPnE', 'p1_1_4': 'BPnsss', 'p1_na': 'BPns',
        'x_p0from1_to_p1_3': 'BnEsss', 'x_p1from1_docend': 'BPnD', 'x_doc_sel': 'BD'}
CELL = {'c_all': 'CE', 'c_inside': 'Cnsss', 'c_end_at_anchor': 'Css', 'c_start_at_anchor': 'Cnns', 'c_na': 'Cns',
        'c_from1_end': 'CnE', 'c_selall': 'CnA'}
MEMO = {'select_all': 'A', 'x_p0from1_docend': 'BnD', 'p0_all': 'BE', 'x_doc_sel': 'BD', 'x_p1_to_end': 'BPD'}
DOCS = {'fixture-field': BODY, 'body-mark': BODY, 'cell': CELL, 'cell-field': CELL, 'cell-mark': CELL,
        'fixture-memo': MEMO, 'fixture-memo-p2': MEMO}
if len(sys.argv) > 3:
    DOCS = {k: v for k, v in DOCS.items() if k in sys.argv[3].split(',')}


def para_info(p):
    return {'lines': len(re.findall(r'<hp:line\b', p)),
            'text': ''.join(re.findall(r'<hp:t>([^<]*)</hp:t>', re.sub(r'<hp:markpen(Begin|End)\b[^>]*/>', '', p))),
            'fields': re.findall(r'<hp:fieldBegin\b[^>]*\btype="([A-Z_]+)"', p),
            'fieldEnds': len(re.findall(r'<hp:fieldEnd\b', p)),
            'markpens': len(re.findall(r'<hp:markpenBegin\b', p))}


def snapshot(x, cell):
    if cell:
        tc = re.search(r'<hp:tc\b.*?</hp:tc>', x, re.S).group(0)
        return [para_info(p) for p in re.findall(r'<hp:p\b.*?</hp:p>', tc, re.S)]
    return [para_info(p) for p in re.findall(r'<hp:p\b.*?</hp:p>(?=<hp:p\b|</hs:sec>)', x, re.S)]


def cell_list(hwp):
    for L in range(1, 12):
        if hwp.SetPos(L, 0, 0) and hwp.GetPos()[0] == L:
            hwp.Run('MoveSelParaEnd')
            t = hwp.GetTextFile('TEXT', 'saveblock') or ''
            hwp.Run('Cancel')
            if t.startswith('가'):
                return L
    raise RuntimeError('첫 칸 목록을 찾지 못했습니다')


work = tempfile.mkdtemp(prefix='delfix2-')
result, out = {}, {}
with owned_hwp(result) as hwp:
    for doc, cases in DOCS.items():
        cell = doc.startswith('cell')
        for name, seq in cases.items():
            src = os.path.join(work, f'{doc}-{name}.hwpx'); shutil.copy(os.path.join(folder, doc + '.hwpx'), src)
            dst = os.path.join(work, f'{doc}-{name}-out.hwpx')
            assert hwp.Open(src, 'HWPX', 'forceopen:true')
            for c in seq:
                if c == 'C':
                    L = cell_list(hwp)
                    assert hwp.SetPos(L, 0, 0)
                else:
                    hwp.Run(ACT[c])
            sel = hwp.GetTextFile('TEXT', 'saveblock') or ''
            hwp.Run('Delete')
            assert hwp.SaveAs(dst, 'HWPX', '')
            hwp.Clear(1)
            x = zipfile.ZipFile(dst).read('Contents/section0.xml').decode('utf-8')
            out[f'{doc}:{name}'] = {'seq': seq, 'selected': sel.replace('\r\n', '\\n'), 'after': snapshot(x, cell)}
            print(doc, name, json.dumps(out[f'{doc}:{name}'], ensure_ascii=False), flush=True)
doc = {'hwp': result.get('hwp_version'), 'desk': result.get('hwp_desktop'), 'out': out}
with open(out_path, 'w', encoding='utf-8') as f:
    json.dump(doc, f, ensure_ascii=False, indent=1)
print('saved', out_path)
