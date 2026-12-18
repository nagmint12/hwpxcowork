# 합성 시험 문서(make-fixture.py)에서 한/글 2022 의 선택 지우기 결과를 잰다 — 별도 데스크톱의 내 한/글만(owned_hwp).
# 쓰기: py -3.11 -I hangul_fixture.py <fixture.hwpx> <결과.json>
import json, os, re, sys, zipfile, shutil, tempfile
sys.path.insert(0, r'<repo>\tests\helpers')
from hangul_com import owned_hwp

src_doc, out_path = sys.argv[1], sys.argv[2]
ACT = {'B': 'MoveDocBegin', 'P': 'MoveNextParaBegin', 'n': 'MoveNextChar', 's': 'MoveSelNextChar',
       'E': 'MoveSelParaEnd', 'A': 'SelectAll', 'D': 'MoveSelDocEnd', 'e': 'MoveParaEnd'}
# p1 = '가나' [선 둘 — 글자 자리 2] '다라마'
CASES = {
    'select_all': 'A',
    'p0_all': 'BE', 'p0_tail': 'BnE',
    'p1_all': 'BPE', 'p1_before': 'BPs', 'p1_inside': 'BPnsss', 'p1_after': 'BPnnnE',
    'p1_end_at_anchor': 'BPss', 'p1_start_at_anchor': 'BPnns',
    # 문단을 넘는 선택
    'x_doc_sel': 'BD', 'x_p0from1_docend': 'BnD', 'x_p0_to_p1_1': 'BEss', 'x_p0from1_to_p1_0': 'BnEs',
    'x_p0end_to_p1_1': 'Bess', 'x_p1from2_docend': 'BPnnD', 'x_p1from3_docend': 'BPnnnD', 'x_p0end_to_p1_2': 'Besss',
}
if len(sys.argv) > 3:
    CASES = {k: v for k, v in CASES.items() if k.startswith(sys.argv[3])}
work = tempfile.mkdtemp(prefix='delfix-')
result, out = {}, {}
with owned_hwp(result) as hwp:
    for name, seq in CASES.items():
        src = os.path.join(work, name + '.hwpx'); shutil.copy(src_doc, src)
        dst = os.path.join(work, name + '-out.hwpx')
        assert hwp.Open(src, 'HWPX', 'forceopen:true')
        for c in seq:
            hwp.Run(ACT[c])
        hwp.Run('Delete')
        assert hwp.SaveAs(dst, 'HWPX', '')
        hwp.Clear(1)
        x = zipfile.ZipFile(dst).read('Contents/section0.xml').decode('utf-8')
        paras = re.findall(r'<hp:p\b.*?</hp:p>(?=<hp:p\b|</hs:sec>)', x, re.S)
        out[name] = [{'lines': len(re.findall(r'<hp:line\b', p)),
                      'text': ''.join(re.findall(r'<hp:t>([^<]*)</hp:t>', p))} for p in paras]
doc = {'hwp': result.get('hwp_version'), 'desk': result.get('hwp_desktop'), 'cases': CASES, 'out': out}
with open(out_path, 'w', encoding='utf-8') as f:
    json.dump(doc, f, ensure_ascii=False, indent=1)
print(json.dumps(doc, ensure_ascii=False))
