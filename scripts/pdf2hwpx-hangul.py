# [hwpx-cowork] PDF → HWPX 새 엔진 결과를 한/글 2022 로 마지막 확인한다(숨은 한/글 — 별도 데스크톱, tests/helpers/hangul_com.py owned_hwp).
# 사용: py -3.11 -I -B -X utf8 scripts/pdf2hwpx-hangul.py <in.hwpx> <결과 폴더> [--images]
# 결과: <폴더>/hangul.pdf(한/글 인쇄) · resaved.hwpx(한/글이 다시 저장) · hangul.json({open, pages, …})
# 빠른 반복은 scripts/pdf2hwpx-check.mjs(Node 만)로 하고, 이 도구는 한/글에서 열림·쪽 수·모양을 확인할 때만 쓴다.
import json, os, runpy, shutil, sys, tempfile

src = os.path.abspath(sys.argv[1])
out = os.path.abspath(sys.argv[2])
os.makedirs(out, exist_ok=True)
helper = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'tests', 'helpers', 'hangul_com.py')
owned_hwp = runpy.run_path(os.path.abspath(helper))['owned_hwp']
work = tempfile.mkdtemp(prefix='pdf2hwpx-hwp-')
res = {}
try:
    shutil.copy(src, os.path.join(work, 'in.hwpx'))
    with owned_hwp(res) as hwp:
        res['open'] = bool(hwp.Open(os.path.join(work, 'in.hwpx'), 'HWPX', 'forceopen:true'))
        res['pages'] = int(hwp.PageCount)
        res['pdf'] = bool(hwp.SaveAs(os.path.join(work, 'hangul.pdf'), 'PDF', ''))
        res['resaved'] = bool(hwp.SaveAs(os.path.join(work, 'resaved.hwpx'), 'HWPX', ''))
        if '--images' in sys.argv:
            for k in range(min(res['pages'], 12)):
                try:
                    hwp.CreatePageImage(os.path.join(work, 'hangul-p%d.png' % (k + 1)), k, 96, 24, 'png')
                except Exception as e:
                    res['img_err'] = str(e)[:200]
    for n in os.listdir(work):
        if n != 'in.hwpx':
            shutil.copy(os.path.join(work, n), os.path.join(out, n))
except Exception as e:
    res['error'] = str(e)[:500]
finally:
    shutil.rmtree(work, ignore_errors=True)
with open(os.path.join(out, 'hangul.json'), 'w', encoding='utf8') as f:
    json.dump(res, f, ensure_ascii=False)
print(json.dumps(res, ensure_ascii=False))
