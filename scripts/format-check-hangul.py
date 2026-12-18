# [hwpx-cowork] 2026-12-10 서식 점검의 한/글 대조(server/format-check-hangul.js 가 부른다 — 관리자가 [점검 보기]의 [한/글 대조]를 눌렀을 때만).
# 사용: python -I -B scripts/format-check-hangul.py <work 폴더> [<도우미 hangul_owned.py 절대 경로 — 없으면 이 파일 옆의 것>]
#   work/in.hwpx(서버가 매크로·바깥 연결을 걷어낸 사본)를 이 프로세스가 새로 띄운 숨은 한/글(DispatchEx — scripts/hangul_owned.py owned_hwp:
#   확인 창 끔·파일 보안 모듈·자기 인스턴스만 끝냄)로 열어 쪽 수를 재고, 차례를 새로 고친(UpdateAllContents) 사본을 work/out.hwpx 로 저장한다.
#   결과 JSON 한 줄을 표준 출력에(UTF-8).
# 입출력은 임시 폴더(work)에서만 — 다른 드라이브로 바로 저장하면 한/글이 숨은 확인 창을 띄우고 멈춘다(hwpx_finalize.py 실측).
import json
import os
import runpy
import sys

work = os.path.abspath(sys.argv[1])
helper = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), 'hangul_owned.py')
res = {}
try:
    owned_hwp = runpy.run_path(helper)['owned_hwp']
    with owned_hwp(res) as hwp:
        res['open'] = bool(hwp.Open(os.path.join(work, 'in.hwpx'), 'HWPX', 'forceopen:true'))
        if not res['open']:
            raise RuntimeError('한/글이 문서를 열지 못했습니다')
        res['pages'] = int(hwp.PageCount)
        res['toc_updated'] = bool(hwp.HAction.Run('UpdateAllContents'))
        res['pages_after_toc'] = int(hwp.PageCount)
        res['saved'] = bool(hwp.SaveAs(os.path.join(work, 'out.hwpx'), 'HWPX', ''))
except Exception as e:  # 실패는 JSON 으로 알린다(서버가 사람에게 글로)
    res['error'] = str(e)[:400]
sys.stdout.buffer.write((json.dumps(res, ensure_ascii=False) + '\n').encode('utf-8'))
