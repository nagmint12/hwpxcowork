"""웹 편집기(GitHub Pages)의 내 AI 연결: 연결 프로그램 → [실행기 관리] → 요청 → 제안 → 반영.
실제 AI 는 부르지 않는다 — PATH 맨 앞의 가짜 claude(tests/helpers/claude-cli.mjs)가 실제 실행기를 거쳐 답한다.
  python tests/ui_pages_ai.py <지은 사이트 폴더> [--channel chrome] [--shots <폴더>]
사이트에 든 HwpxCowork-Web-AI-*.zip 을 풀어 그대로 쓴다(받은 사람이 하는 일과 같다)."""
import argparse
import json
import os
import pathlib
import re
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from playwright.sync_api import sync_playwright
from ui_pages_personal import api, editor, site, written_text, FIXTURE, ROOT

FAKE = """import { fakeClaude } from %s; await fakeClaude(process.argv[1], { mode: 'v3' });"""


def connector(folder, url, work):
    """ZIP 을 풀고 가짜 claude 를 앞에 둔 채 켠다 → (프로세스, 브라우저가 열 주소, 출력 읽기)"""
    archive = next(pathlib.Path(folder).glob('HwpxCowork-Web-AI-*.zip'))
    with zipfile.ZipFile(archive) as z:
        z.extractall(work / 'connector')
    home = next((work / 'connector').iterdir())
    assert (home / 'AI 연결 시작.cmd').exists() and (home / '읽어 주세요.txt').exists()
    node = shutil.which('node')
    bin_dir = work / 'bin'
    package = bin_dir / 'node_modules/@anthropic-ai/claude-code'
    package.mkdir(parents=True)
    subprocess.run([node, '--input-type=module', '-e', FAKE % json.dumps((ROOT / 'tests/helpers/claude-cli.mjs').as_uri()), str(work)], check=True)
    (package / 'package.json').write_text('{"name":"@anthropic-ai/claude-code","bin":{"claude":"cli.mjs"}}')
    (package / 'cli.mjs').write_text(f"process.argv.splice(2, 0, 'v3', {json.dumps(str(work / 'receipt.json'))}, '-'); await import({json.dumps((work / 'fake-claude.mjs').as_uri())});")
    if os.name == 'nt':
        (bin_dir / 'claude.cmd').write_text(f'@"{node}" "%~dp0node_modules\\@anthropic-ai\\claude-code\\cli.mjs" %*\r\n')
    else:
        (bin_dir / 'claude').write_text(f'#!/bin/sh\nexec "{node}" "{package / "cli.mjs"}" "$@"\n')
        (bin_dir / 'claude').chmod(0o755)
    env = {**os.environ, 'PATH': str(bin_dir) + os.pathsep + os.environ['PATH'], 'HWPX_WEB_AI_SITE': url, 'HWPX_WEB_AI_NO_OPEN': '1', 'HWPX_WEB_AI_HOME': str(work / 'home'), 'HWPX_WEB_AI_GRACE_MS': '6000'}
    out = open(work / 'connector.txt', 'w+', encoding='utf-8')
    process = subprocess.Popen([node, str(home / 'host.mjs')], env=env, stdout=out, stderr=out, creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
    read = lambda: (work / 'connector.txt').read_text(encoding='utf-8')
    for _ in range(200):
        found = re.search(r'URL (\S+)', read())
        if found:
            return process, found[1], read
        time.sleep(.05)
    raise AssertionError(read())


def stop(process):
    if os.name == 'nt':
        subprocess.run(['taskkill', '/T', '/F', '/PID', str(process.pid)], capture_output=True)
    else:
        process.terminate()
    process.wait(15)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('site')
    parser.add_argument('--channel')
    parser.add_argument('--shots')
    args = parser.parse_args()
    shots = pathlib.Path(args.shots) if args.shots else None
    if shots:
        shots.mkdir(parents=True, exist_ok=True)
    work = pathlib.Path(tempfile.mkdtemp(prefix='hwpx-pages-ai-'))
    process = None
    with site(args.site) as url, sync_playwright() as pw:
        options = dict(headless=True, viewport={'width': 1440, 'height': 900})
        if args.channel:
            options['channel'] = args.channel
        ctx = pw.chromium.launch_persistent_context(str(work / 'profile'), **options)
        try:
            page = ctx.pages[0]
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            page.on('console', lambda m: errors.append(m.text) if m.type == 'error' and not re.search('ERR_CONNECTION_REFUSED|WebSocket connection|status of 422', m.text) else None)
            shot = lambda name: shots and page.screenshot(path=str(shots / f'{name}.png'))
            panel = page.locator('dialog.xai')

            # 1. 연결 전: 예전과 같은 화면 + 메뉴의 [실행기 관리]
            page.goto(url + '?teaser=0#/')
            page.get_by_test_id('office-app-menu').click(timeout=60000)
            page.get_by_test_id('cowork-runners').wait_for()
            assert page.get_by_test_id('cowork-download').inner_text() == '앱 다운로드'
            assert page.get_by_test_id('lib-drive').count() == 0 and page.get_by_test_id('lib-ai-settings').count() == 0
            assert api(page, 'config')['webAi'] is False and api(page, 'me')['browserPersonal'] is True
            page.get_by_test_id('cowork-runners').click()
            panel.wait_for()
            assert '연결 프로그램을 받아 압축 풀기' in panel.inner_text()
            assert panel.get_by_test_id('xai-claude-code').is_disabled()
            href = panel.get_by_test_id('xai-download').evaluate('a => a.href')
            assert re.fullmatch(re.escape(url) + r'HwpxCowork-Web-AI-[\d.]+\.zip', href), href
            assert page.request.get(href).body()[:2] == b'PK'
            shot('1-before')
            panel.get_by_role('button', name='닫기').click()
            doc = api_upload(page)
            refused = page.evaluate("""async id => { const r = await fetch('api/docs/' + id + '/requests', {method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({kind:'instruct', instruction:'다듬어 줘', target:{scope:'document'}})}); return [r.status, (await r.json()).error]; }""", doc)
            assert refused == [422, 'PAGES_AI_OFF'], refused
            print('PASS before connecting: same screen, connector download offered, no AI requests taken', flush=True)

            # 2. 연결 프로그램이 연 주소 → 창이 열리고 주소에서 토큰이 지워진다
            process, address, output = connector(args.site, url, work)
            page.goto('about:blank')
            page.goto(address)
            panel.wait_for(timeout=60000)
            page.wait_for_function("() => document.querySelector('[data-testid=xai-claude-code]')?.disabled === false", timeout=30000)
            assert '#connect' not in page.url and 'connect=' not in page.evaluate('() => performance.getEntriesByType("resource").map(e => e.name).join(" ")')
            assert '2.1.999' in panel.inner_text()
            shot('2-connected')
            panel.get_by_test_id('xai-claude-code').click()
            page.wait_for_function("() => document.querySelector('.xai-row .xai-state.on')?.textContent === '연결됨'", timeout=60000)
            shot('3-running')
            panel.get_by_role('button', name='닫기').click()
            assert api(page, 'config')['webAi'] is True
            for name in ('lib-drive', 'admin-list', 'cowork-logout'):
                assert not page.get_by_test_id(name).first.is_visible(), name
            assert '브라우저에 저장' in page.locator('.pages-storage-note').inner_text()
            print('PASS connector link pairs without pasting, token leaves the address, Claude Code turns on', flush=True)

            # 3. 요청 → 제안 → 반영
            page.goto(url + '#/doc/' + doc)
            editor(page, doc)
            if page.get_by_role('button', name='나중에').count():
                page.get_by_role('button', name='나중에').click()
            page.get_by_role('tab', name='AI 작업', exact=True).click()
            shot('3b-doc')
            box = page.locator('textarea.cmp-instr:visible').first
            box.fill('둘째 문장을 다듬어 줘')
            page.get_by_role('button', name=re.compile('보내기')).locator('visible=true').first.click()
            read = lambda: page.evaluate("async id => { const l = await (await fetch('api/docs/' + id + '/requests')).json(); return (l.requests || l).map(r => [r.status, r.error || null, r.model || null]); }", doc)
            requests = until(page, read, lambda r: r and r[0][0] in ('done', 'failed'), 60)
            assert requests[0][0] == 'done', (requests, output(), log_tail(work))
            apply = page.get_by_role('button', name=re.compile(r'^(모두 반영|남은 \d+건 반영)')).locator('visible=true').first
            apply.wait_for(timeout=20000)
            shot('4-proposal')
            apply.click()
            left = until(page, lambda: page.evaluate("async id => (await (await fetch('api/docs/' + id + '/proposals')).json()).map(p => p.status)", doc), lambda r: r and 'pending' not in r, 30)
            assert left == ['applied'], left
            page.wait_for_timeout(1500)
            shot('5-applied')
            data = page.evaluate("async id => Array.from(new Uint8Array(await (await fetch('api/docs/' + id + '/file')).arrayBuffer()))", doc)
            assert '자동 검토한 문장' in written_text(bytes(data))
            print('PASS request → proposal → applied to the document through the real runner', flush=True)

            # 4. 새로 고침: 실행기는 그대로, 다시 붙여 넣지 않는다
            page.reload()
            editor(page, doc)
            state = wait_runner(page, True)
            assert state, page.evaluate("fetch('api/agent/status').then(r => r.json())")
            print('PASS reload keeps the runner', flush=True)

            # 5. 다른 탭: 앞 탭이 닫히면 이어받는다
            other = ctx.new_page()
            other.goto(url + '?teaser=0#/')
            other.get_by_test_id('office-app-menu').wait_for(timeout=60000)
            page.close()
            page = other
            assert wait_runner(page, True)
            page.get_by_test_id('office-app-menu').click()
            page.get_by_test_id('cowork-runners').click()
            panel = page.locator('dialog.xai')
            page.wait_for_function("() => document.querySelector('.xai-row .xai-state.on')", timeout=20000)
            panel.get_by_test_id('xai-claude-code').click()
            page.wait_for_function("() => document.querySelector('[data-testid=xai-claude-code]')?.textContent === '켜기'", timeout=20000)
            print('PASS another tab takes over, runner turns off', flush=True)

            # 6. 연결 프로그램을 끄면 알리고, 문서는 그대로
            stop(process)
            process = None
            page.wait_for_function("() => document.querySelector('.xai-note')?.textContent.includes('연결 프로그램이 꺼져 있습니다')", timeout=20000)
            shot = lambda name: shots and page.screenshot(path=str(shots / f'{name}.png'))
            shot('6-stopped')
            assert api(page, 'docs/' + doc)['id'] == doc
            print('PASS closing the connector is shown, documents stay', flush=True)
            assert not errors, errors
        finally:
            ctx.close()
            if process:
                stop(process)
            if os.environ.get('KEEP'):
                print('작업 폴더', work)
            else:
                shutil.rmtree(work, ignore_errors=True)


def log_tail(work):
    path = work / 'home/connector.log'
    return path.read_text(encoding='utf-8')[-1500:] if path.exists() else ''


def api_upload(page):
    return page.evaluate("""async bytes => { const r = await fetch('api/docs', {method:'POST', headers:{'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent('연결 시험.hwpx')}, body:new Uint8Array(bytes)}); const v = await r.json(); if (!r.ok) throw Error(JSON.stringify(v)); return v.id; }""", list(FIXTURE.read_bytes()))


def until(page, read, good, seconds):
    end = time.time() + seconds
    while True:
        value = read()
        if good(value) or time.time() > end:
            return value
        page.wait_for_timeout(400)


def wait_runner(page, online):
    return until(page, lambda: page.evaluate("fetch('api/agent/status').then(r => r.json()).then(v => v.me.online)"), lambda v: v == online, 30) == online


if __name__ == '__main__':
    main()
