"""도움말·중앙서버 주소 회귀: 임시서버/새토큰/모의AI. 실제 config/data 접근 없음."""
import atexit, json, os, secrets, shutil, socket, subprocess, sys, tempfile, time, urllib.request, zipfile
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / 'tests' / 'out'
CHROME = '%USERPROFILE%/AppData/Local/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-win64/chrome-headless-shell.exe'
OUT.mkdir(exist_ok=True)

def main():
    tmp = Path(tempfile.mkdtemp(prefix='hwpx_help_'))
    def cleanup():
        assert tmp.resolve().parent == Path(tempfile.gettempdir()).resolve() and tmp.name.startswith('hwpx_help_')
        shutil.rmtree(tmp, ignore_errors=True)
    atexit.register(cleanup)
    token = secrets.token_hex(20); member = secrets.token_hex(20)
    sock = socket.socket(); sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]; sock.close()
    config = { 'host': '127.0.0.1', 'port': port, 'publicUrl': f'http://localhost:{port}', 'dataDir': './data', 'tutorial': {'enabled': False},
      'users': [{'name': '도움말시험', 'role': 'admin', 'token': token}, {'name': '참여자시험', 'role': 'editor', 'token': member}], 'studio': {'mode': 'local'},
      'ai': {'enabled': False, 'keyFile': str(tmp / 'no-api-key')} }
    cp = tmp / 'config.json'; cp.write_text(json.dumps(config), encoding='utf-8')
    env = { k:v for k,v in os.environ.items() if not k.upper().startswith('HWPX_COWORK_') }
    env.update(HWPX_COWORK_CONFIG=str(cp), HWPX_COWORK_DATA_DIR=str(tmp / 'data'), HWPX_COWORK_AI_MOCK='1', HWPX_COWORK_HOST='127.0.0.1', HWPX_COWORK_PORT=str(port))
    count = 0; errors = []
    def ok(value, message):
        nonlocal count
        if not value: raise AssertionError(message)
        count += 1; print('  ✓ ' + message, flush=True)
    with (OUT / 'help_server.log').open('w', encoding='utf-8') as log:
        srv = subprocess.Popen(['node', 'server/index.js'], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            base = f'http://127.0.0.1:{port}'
            for _ in range(150):
                if srv.poll() is not None: raise RuntimeError('시험 서버 시작 실패')
                try:
                    with urllib.request.urlopen(base + '/api/config', timeout=1) as res:
                        if json.load(res).get('nonce'): break
                except Exception: time.sleep(.1)
            else: raise RuntimeError('시험 서버 시작 시간 초과')
            with sync_playwright() as p:
                br = p.chromium.launch(executable_path=CHROME, args=['--host-resolver-rules=MAP cowork.test 127.0.0.1', '--no-proxy-server'])
                ctx = br.new_context(viewport={'width':1280,'height':900})
                # 2026-11-04 낡은 흐름 고침: 11-01 부터 토큰 없는 첫 방문은 web/intro.js 가 소개 영상(teaser3)으로 보낸다.
                # 이 시험은 로그인 화면을 보므로 소개 영상을 이미 본 브라우저로 연다(영상 이동은 web/intro.js 가 맡는 별도 흐름).
                ctx.add_init_script("try { localStorage.setItem('hwpx-cowork.teaser3Seen', '2026-11-04'); } catch (e) {}")
                page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(base)
                page.wait_for_selector('[data-testid="help-login"]')
                ok(page.locator('[data-testid="help-login"]').get_attribute('href') == '/help.html#start', '로그인 전 설명서 시작하기로 이동')
                page.goto(base + '/help.html')
                page.wait_for_function("document.querySelector('#worker-run').textContent.includes('--provider codex')")
                # 2026-12-21 설명서 개편(사용자 지시): 혼자 쓰는 앱 설치가 먼저, AI 연결은 앱의 [AI → 실행기 관리…], 명령어는 접힌 '앱을 쓸 수 없을 때'에만
                # 2026-12-21 3차(사용자 지시): 장(details.chapter — 대표 그림 + 제목)을 누르면 아래 절(details.topic)이 함께 펼쳐진다. 2.1 AI 연결 안에 내 AI 키·ChatGPT 앱(접힘), 3장 = AI 작업·AI로 할 수 있는 일·대화·기관 서식·PDF
                order = page.evaluate("[...document.querySelectorAll('main > details.chapter:not([hidden])')].map(s => s.id)")
                ok(order == ['start', 'setup', 'features', 'troubleshooting'], '장 순서(시작하기 → 처음 설정하기 → 기능 설명 → 문제 해결): ' + ','.join(order))
                topics = page.evaluate("[...document.querySelectorAll('main details.topic[id]')].map(d => d.id)")
                ok(topics == ['install', 'first-run', 'news', 'agents', 'local', 'join', 'review', 'prompts', 'chat', 'agency', 'pdf', 'host', 'connections', 'worker-api'], '절 순서: ' + ','.join(topics))
                ok(page.evaluate("document.querySelectorAll('details[open]').length") == 0 and not page.locator('main').inner_text().count('HWPX_COWORK_TOKEN'), '처음 열면 장이 모두 접혀 있고 명령어가 보이지 않음')
                ok(page.evaluate("[...document.querySelectorAll('main > details.chapter:not([hidden]) > summary > img')].every(i => i.complete && i.naturalWidth > 0 && i.src.endsWith('.webp'))"), '장마다 대표 그림(WebP)')
                page.click('#setup > summary'); page.wait_for_timeout(200)
                ok(page.evaluate("['agents','local','join'].every(id => document.getElementById(id).open) && !['personal-key','chatgpt-oauth','agent-commands','mcp'].some(id => document.getElementById(id).open)"), '장을 누르면 아래 절이 함께 펼쳐지고, 다른 연결 방법(내 AI 키·ChatGPT 앱·명령어)은 접힌 채')
                ok(page.locator('#token-command').is_hidden() and page.locator('#worker-run').is_hidden() and '실행기 관리' in page.locator('#agents').inner_text(), '2.1 은 앱의 실행기 관리 안내 — 명령어(토큰·실행기·MCP 등록)는 접힌 칸 안에만')
                page.click('#features > summary'); page.wait_for_timeout(200)
                ok('막대그래프' in page.locator('#prompts').inner_text() and page.locator('#prompts .ask').count() == 8 and '관리' in page.locator('#agency ol.steps').first.inner_text(), '3.2 지시문 예 8묶음 · 3.4 기관 서식은 여는 곳부터')
                ok(all(page.locator('#' + a).count() == 1 for a in ['setup', 'features', 'first-run', 'tutorial', 'news', 'admin', 'prompts', 'edit', 'start', 'install', 'join', 'library', 'review', 'chat', 'ai', 'automatic', 'agents', 'chatgpt-oauth', 'personal-key', 'local', 'manual']), '다른 화면이 거는 설명서 주소 유지')
                page.evaluate("document.querySelectorAll('details.chapter, details.topic').forEach(d => d.open = true)")
                imgs = page.evaluate("(() => { document.querySelectorAll('img').forEach(i => i.loading = 'eager'); return [...document.querySelectorAll('figure.see img')].map(i => i.getAttribute('src')); })()")
                page.wait_for_function("[...document.images].every(i => i.complete)")
                # 2026-12-22 움직이는 그림(사용자 지시): 절마다 하나 — 밝은·어두운 판 두 장 가운데 지금 테마 것만 보인다
                want = ['first-run', 'runners', 'local', 'join', 'ai-work', 'prompts', 'chat', 'agency', 'pdf']
                ok(imgs == [f'/help-assets/anim/{n}{d}.webp' for n in want for d in ('', '-dark')] and page.evaluate("[...document.images].every(i => i.naturalWidth > 0)"), '움직이는 그림 9개(밝은·어두운 판 WebP)를 모두 불러옴')
                shown = lambda: page.evaluate("[...document.querySelectorAll('figure.see.anim')].map(f => [...f.querySelectorAll('img')].filter(i => i.offsetParent).map(i => i.getAttribute('src').includes('-dark') ? 'dark' : 'light').join())")
                light = shown(); page.evaluate("document.documentElement.dataset.officeTheme = 'dark'"); dark = shown(); page.evaluate("document.documentElement.dataset.officeTheme = 'light'")
                ok(light == ['light'] * 9 and dark == ['dark'] * 9, '테마에 맞는 판 하나만 보임')
                ok(all((ROOT / 'web' / s.lstrip('/')).read_bytes()[:4] == b'RIFF' and b'ANMF' in (ROOT / 'web' / s.lstrip('/')).read_bytes()[:4000] for s in imgs), '그림이 모두 움직이는 WebP')
                source = page.content(); visible = page.locator('main').inner_text()
                ok(not any(w in source for w in ['agent-setup-prompt', '--v1', 'BAZE', 'Baze', 'Anthropic', 'OpenAI API 키', 'SSE', '서식묶음']) and not any(w in visible for w in ['유료', '과금', '요금']), 'VS Code 설치 요청문·옛 연결·API 요금 설명 없음')
                ok(page.locator('#host').is_hidden() and page.locator('#worker-api').is_hidden() and page.locator('nav a[href="#host"]').is_hidden(), '로그인 전에는 관리자 절과 목차 숨김')
                for resource in ['/manual-resources/AGENT_SETUP.md', '/manual-resources/Caddyfile.example']:
                    with urllib.request.urlopen(base + resource, timeout=2) as response:
                        ok(response.status == 200 and bool(response.read()), '로그인 없이 보조 자료 읽기: ' + resource.rsplit('/', 1)[-1])
                page.reload(); page.click('#setup > summary'); page.click('#agent-commands > summary'); page.click('#download-worker')
                ok('먼저 내 토큰으로 로그인' in page.locator('#worker-download-status').inner_text(), '실행기 다운로드는 로그인 안내')
                page.goto(base + '/help.html?from=test#chatgpt-oauth'); page.wait_for_timeout(300)
                ok(page.evaluate("['setup','agents','chatgpt-oauth'].every(id => document.getElementById(id).open) && !document.getElementById('personal-key').open && !document.getElementById('features').open"), '#chatgpt-oauth 주소로 열면 그 장과 그 칸만 펼침')
                page.locator('nav a[href="#review"]').click(); page.wait_for_timeout(200)
                ok(page.evaluate("document.getElementById('features').open && document.getElementById('review').open") and page.locator('nav a[href="#review"]').get_attribute('aria-current') == 'location', '목차를 누르면 그 절을 펼치고 목차에 표시')

                participant = br.new_context(viewport={'width':1280,'height':900})
                participant.add_init_script('localStorage.setItem("hwpx.token", ' + json.dumps(member) + ')')
                pp = participant.new_page(); pp.on('pageerror', lambda e: errors.append(str(e)))
                with pp.expect_response(lambda r: r.url.endswith('/api/me')):
                    pp.goto(base + '/help.html#host')
                pp.wait_for_timeout(300)
                ok(pp.locator('#host').is_hidden() and pp.locator('#connections').is_hidden() and pp.locator('nav a[href="#host"]').is_hidden(), '참여자(편집자) 로그인에도 관리자 절 숨김')
                participant.close()

                admin = br.new_context(viewport={'width':1280,'height':900})
                admin.add_init_script('localStorage.setItem("hwpx.token", ' + json.dumps(token) + ')')
                page = admin.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
                page.goto(base + '/help.html?embedded=1#manual')
                page.wait_for_selector('#host', state='visible')
                ok(page.locator('#worker-api').is_visible() and page.locator('nav a[href="#host"]').is_visible(), '관리자 로그인에서만 관리자 절과 목차 표시')
                ok(page.locator('.help-top').is_hidden() and 'embedded-help' in page.locator('html').get_attribute('class'), '프로그램 안의 설명서는 중복 상단 헤더를 숨김')
                ok(page.locator('#host').get_attribute('open') is not None, '#manual(상세 운영 매뉴얼 단추)은 공동 서버 운영 절을 펼침')
                page.click('#setup > summary'); page.locator('#automation-status').click()
                page.wait_for_function("document.querySelector('#automation-result').textContent.includes('내 요청')")
                ok('내 PC의 AI' in page.locator('#automation-result').inner_text(), '내 연결 상태 확인')

                remote = f'http://cowork.test:{port}'
                auth = br.new_context(viewport={'width':1280,'height':900}, accept_downloads=True)
                auth.add_init_script('localStorage.setItem("hwpx.token", ' + json.dumps(token) + ')')
                pg = auth.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
                pg.goto(remote)
                pg.wait_for_selector('.listpage')   # 2026-12-02 사용 설명서 단추는 앱 아이콘 메뉴 안(숨김)이라 문서함 화면으로 기다린다
                pg.get_by_test_id('lib-ai-settings').click()
                pg.click('.list-connections > summary')
                ok(remote + '/mcp' in pg.locator('.list-connections').inner_text(), '원격 목록에서 중앙 localhost 대신 실제 접속 주소 사용')
                pg.goto(remote + '/help.html')
                pg.wait_for_function('(url) => document.querySelector("#shared-mcp").textContent === url', arg=remote + '/mcp')
                ok(pg.locator('#current-web').text_content() == remote, '현재 브라우저 접속 주소 표시')
                ok(f"'{remote}/mcp?agent=Codex'" in pg.locator('#codex-mcp-command').text_content() and f"'{remote}/mcp'" in pg.locator('#worker-run').text_content(), 'MCP 등록·실행기 예제에 실제 접속 주소 사용')
                ok(token not in pg.locator('main').text_content(), '설명서에 개인 토큰 노출 없음')
                pg.click('#setup > summary')
                with pg.expect_download(timeout=15000) as dl:
                    pg.click('#agent-commands > summary'); pg.click('#download-worker')
                download = dl.value
                archive_path = tmp / 'worker.zip'; download.save_as(str(archive_path))
                ok(download.suggested_filename == 'hwpx-cowork-worker.zip', '개인 AI 실행기 ZIP 다운로드')
                with zipfile.ZipFile(archive_path) as archive:
                    names = archive.namelist()
                    ok(any(n.endswith('ai-worker.mjs') for n in names) and any(n.endswith('package.json') for n in names), '실행기 ZIP에 CLI·최소 package 포함')
                    ok(all(token.encode() not in archive.read(n) for n in names if not n.endswith('/')), '실행기 ZIP에 개인 토큰 미포함')

                diagnostic = { 'binding': {'message':'공유 접속을 받을 수 있습니다.'}, 'recommended': {'webUrl': f'http://localhost:{port}', 'selectionRequired':True},
                  'lan': [{'label':'이더넷', 'webUrl':f'http://10.0.0.8:{port}', 'note':'접속 확인 필요'}, {'label':'VPN', 'webUrl':f'http://192.168.4.8:{port}', 'note':'접속 확인 필요'}],
                  'warnings':[{'code':'MULTIPLE_ADDRESSES', 'message':'여러 네트워크가 있습니다. 주소를 고르세요.'}], 'external':{'message':'외부 HTTPS 주소 미설정'} }
                pg.route('**/api/connections', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps(diagnostic)))
                pg.click('#admin > summary')
                pg.wait_for_selector('#check-connections', state='visible')
                pg.click('#check-connections')
                pg.wait_for_selector('#connection-result .address')
                ok(pg.locator('#connection-result .address').count() == 2, '점검 결과에서 내부망 주소 후보를 모두 표시')
                ok(pg.locator('#shared-mcp').text_content() == remote + '/mcp', '다중 NIC의 첫 후보로 주소를 자동 변경하지 않음')
                pg.locator('#connection-result .address button').nth(1).click()
                ok(pg.locator('#shared-mcp').text_content() == f'http://192.168.4.8:{port}/mcp', '선택한 공유 주소를 MCP·명령 예제에 반영')
                pg.locator('#check-connections').scroll_into_view_if_needed(); pg.screenshot(path=str(OUT / 'help_desktop.png'))
                pg.set_viewport_size({'width':390,'height':844}); pg.goto(remote + '/help.html#agents')
                pg.wait_for_selector('#admin', state='visible')
                ok(pg.evaluate('document.documentElement.scrollWidth <= innerWidth + 1'), '390px 화면에서 설명서 가로 넘침 없음')
                pg.screenshot(path=str(OUT / 'help_mobile.png'))
                ok(not errors, '도움말·목록 페이지 오류 없음' + (': ' + ' | '.join(errors) if errors else ''))
                br.close()
            print(f'결과: {count}/{count} 통과', flush=True)
        finally:
            srv.terminate()
            try: srv.wait(timeout=10)
            except subprocess.TimeoutExpired: srv.kill(); srv.wait(timeout=5)
    cleanup()

if __name__ == '__main__': main()
