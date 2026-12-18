"""관리자 [기능 설정] '첨부 파일 크기'(2026-12-11 사용자 지시 — 기본 2GB, 1~2048MB): 실제 Chromium 화면에서 보기·잘못된 값·저장·바로 적용,
좁은 화면(390px) 배치, 웹 첨부 올리기가 파일을 통째로 읽지 않고(Blob) 보내는 길. 격리 서버(임시 폴더·빈 포트), 캡처는 tests/out/attach_size_*.png."""
import atexit, json, os, secrets, shutil, socket, subprocess, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'tests' / 'out'
CHROME = '%USERPROFILE%/AppData/Local/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-win64/chrome-headless-shell.exe'


def main():
    OUT.mkdir(exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix='hwpx_attach_ui_'))

    def cleanup():
        assert tmp.resolve().parent == Path(tempfile.gettempdir()).resolve() and tmp.name.startswith('hwpx_attach_ui_')
        shutil.rmtree(tmp, ignore_errors=True)

    atexit.register(cleanup)
    admin_token = secrets.token_hex(20)
    sock = socket.socket(); sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]; sock.close()
    base = f'http://127.0.0.1:{port}'
    cfg = {'host': '127.0.0.1', 'port': port, 'dataDir': './data', 'tutorial': {'enabled': False},
           'users': [{'name': '관리시험', 'role': 'admin', 'token': admin_token}], 'ai': {'enabled': False, 'keyFile': str(tmp / 'no-key')}}
    config = tmp / 'config.json'; config.write_text(json.dumps(cfg), encoding='utf-8')
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith('HWPX_COWORK_')}
    env.update(HWPX_COWORK_CONFIG=str(config), HWPX_COWORK_DATA_DIR=str(tmp / 'data'), HWPX_COWORK_AI='off')
    count = 0; errors = []

    def ok(value, message):
        nonlocal count
        assert value, message
        count += 1; print('  ✓ ' + message, flush=True)

    with (OUT / 'attach_size_server.log').open('w', encoding='utf-8') as log:
        srv = subprocess.Popen(['node', 'server/index.js'], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            for _ in range(150):
                if srv.poll() is not None: raise RuntimeError('격리 시험 서버 시작 실패')
                try: urllib.request.urlopen(base + '/api/config', timeout=1).close(); break
                except Exception: time.sleep(.1)
            else: raise RuntimeError('서버 준비 시간 초과')
            up = urllib.request.Request(base + '/api/docs', data=(ROOT / 'tests/fixtures/chart_hangul.hwpx').read_bytes(),
                                        headers={'Authorization': 'Bearer ' + admin_token, 'Content-Type': 'application/octet-stream', 'X-File-Name': 'attach-size.hwpx'}, method='POST')
            with urllib.request.urlopen(up, timeout=20) as r: doc_id = json.load(r)['id']
            with sync_playwright() as p:
                br = p.chromium.launch(executable_path=CHROME)
                ctx = br.new_context(viewport={'width': 1280, 'height': 900})
                page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(base + '/?teaser=0'); page.locator('input[aria-label="접속 토큰"]').fill(admin_token)
                page.get_by_role('button', name='들어가기', exact=True).click(); page.locator('.listpage').wait_for()
                page.get_by_test_id('office-app-menu').click()
                page.locator('[data-testid="admin-list"]').click()
                page.locator('[data-testid="admin-server"]').wait_for()
                page.locator('[data-testid="admin-tab-features"]').click()
                sec = page.locator('[data-testid="admin-attach-size"]'); sec.wait_for()
                box = page.locator('[data-testid="admin-attach-max"]')
                ok(box.input_value() == '2048', '첨부 한 파일 최대 기본 2048MB')
                help_text = page.locator('[data-testid="admin-attach-help"]').inner_text()
                ok('1–2048MB(최대 2GB)' in help_text and '기본 2GB' in help_text and '지금 적용 2GB' in help_text, f'도움말: {help_text}')
                ok('128MB보다 큰 첨부는' in page.locator('[data-testid="admin-attach-open"]').inner_text(), '서버가 여는 한도 안내')
                sec.scroll_into_view_if_needed(); page.screenshot(path=str(OUT / 'attach_size_1_default.png'), full_page=True)
                save = page.locator('[data-testid="admin-features-save"]')
                ok(save.is_disabled(), '바꾸기 전에는 [저장]이 막혀 있다')
                for bad in ['0', '2049', '1.5', 'abc']:
                    box.fill(bad); save.click()
                    err = page.locator('.admin-message.err'); err.wait_for()
                    ok('1–2048MB' in err.inner_text(), f'잘못된 값 {bad!r} → 오류 안내')
                box.fill('300'); save.click()
                notice = page.locator('[data-testid="admin-features-notice"]'); notice.wait_for()
                ok('첨부 한 파일 최대를 300MB로 저장했습니다' in notice.inner_text(), f'저장 알림: {notice.inner_text()}')
                ok('지금 적용 300MB' in page.locator('[data-testid="admin-attach-help"]').inner_text(), '도움말의 지금 적용 값이 바뀜')
                with urllib.request.urlopen(base + '/api/config', timeout=5) as r: ok(json.load(r)['attachments']['maxBytes'] == 300 * 1048576, '/api/config 가 재시작 없이 300MB')
                ok(json.loads(config.read_text(encoding='utf-8'))['attachments']['maxBytes'] == 300 * 1048576, 'config 파일에 저장')
                sec.scroll_into_view_if_needed(); page.screenshot(path=str(OUT / 'attach_size_2_saved.png'), full_page=True)
                # 2GB 로 되돌림(1.5GB 꼴 표시도 확인)
                box.fill('1536'); save.click(); page.wait_for_timeout(500)
                ok('지금 적용 1.5GB' in page.locator('[data-testid="admin-attach-help"]').inner_text(), '1536MB → 1.5GB 로 표시')
                # 웹 첨부 올리기 길: 파일(Blob)을 그대로 보낸다 — 화면의 함수(store)가 쓰는 api() 와 같은 꼴
                res = page.evaluate("""async ([docId]) => {
                  const f = new File([new Uint8Array(3 * 1048576).fill(65)], '큰표.csv', { type: 'text/csv' });
                  const r = await fetch(`/api/docs/${docId}/attachments`, { method: 'POST', body: f,
                    headers: { Authorization: 'Bearer ' + localStorage.getItem('hwpx.token'), 'Content-Type': 'text/csv', 'x-file-name': encodeURIComponent(f.name) } });
                  return { status: r.status, body: await r.json() };
                }""", [doc_id])
                ok(res['status'] == 200 and res['body'].get('size') == 3 * 1048576, f'Blob 본문 첨부 올리기 200 ({res["status"]})')
                # 좁은 화면
                narrow = ctx.new_page(); narrow.set_viewport_size({'width': 390, 'height': 844})
                narrow.goto(base + '/#/admin'); narrow.locator('[data-testid="admin-tab-features"]').click()
                nsec = narrow.locator('[data-testid="admin-attach-size"]'); nsec.wait_for(); nsec.scroll_into_view_if_needed()
                bb = nsec.bounding_box(); ib = narrow.locator('[data-testid="admin-attach-max"]').bounding_box()
                ok(bb['x'] >= 0 and bb['x'] + bb['width'] <= 390 + 1 and ib['x'] + ib['width'] <= 390 + 1, f'390px 화면에서 칸이 넘치지 않음 {bb} {ib}')
                narrow.screenshot(path=str(OUT / 'attach_size_3_narrow.png'))
                ok(not errors, f'페이지 오류 없음 {errors}')
                br.close()
        finally:
            srv.terminate()
            try: srv.wait(10)
            except Exception: srv.kill()
    print(f'통과 {count}')


if __name__ == '__main__':
    main()
