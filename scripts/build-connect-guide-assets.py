# -*- coding: utf-8 -*-
"""'AI 연결' 안내의 그림 — Windows 앱의 실제 AI 실행기 창(deploy/desktop/runners.html)을 보기용 상태로 열어 찍는다.
    py -3.11 scripts/build-connect-guide-assets.py [결과 폴더]     기본 web/tutorial-assets
앱 창의 글·단추가 바뀌면 다시 찍는다. 실제 계정·토큰은 쓰지 않는다(창에 넘기는 상태는 아래 STATE — 앱 코드의 RUNNER_AIS·RUNNER_STATES 와 같은 글).
manifest.json 의 크기와 web/tutorial-modules/common.js 의 examples 크기도 함께 맞춘다.
"""
import json, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'web' / 'tutorial-assets'
CHROME = '%USERPROFILE%/AppData/Local/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-win64/chrome-headless-shell.exe'
AIS = [{'id': i, 'label': l, 'account': a, 'managed': True, 'mcp': True, 'command': i} for i, l, a in
       (('codex', 'Codex', 'ChatGPT 구독'), ('claude-code', 'Claude Code', 'Claude 구독'), ('gemini-cli', 'Gemini CLI', 'Google 계정'), ('antigravity', 'Antigravity', 'Google 계정'))]
RUNNER = {'id': 'r1', 'ai': 'claude-code', 'aiLabel': 'Claude Code', 'account': 'Claude 구독', 'server': 'local', 'serverLabel': '이 앱의 서버', 'autoStart': True, 'mcp': None,
          'state': 'connected', 'stateLabel': '연결됨', 'message': '요청을 기다립니다', 'active': True, 'stopping': False, 'lines': 0}
SHOTS = {'runner-add.png': ([], 480), 'runner-on.png': ([RUNNER], 250)}
OUT.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    b = p.chromium.launch(**({'executable_path': CHROME} if Path(CHROME).exists() else {}))
    for name, (runners, height) in SHOTS.items():
        c = b.new_context(viewport={'width': 780, 'height': height}, device_scale_factor=2, locale='ko-KR', color_scheme='light')
        state = {'mode': 'personal', 'aiSupported': True, 'ais': AIS, 'runners': runners, 'servers': [], 'localSupported': True}
        c.add_init_script('window.hwpxDesktop = { action: async () => ({ ok: true, state: %s }), onState() {} };' % json.dumps(state, ensure_ascii=False))
        g = c.new_page(); g.goto((ROOT / 'deploy' / 'desktop' / 'runners.html').as_uri()); g.wait_for_timeout(400)
        g.screenshot(path=str(OUT / name)); print(name, 780 * 2, height * 2, 'content', g.evaluate('document.documentElement.scrollHeight')); c.close()
    b.close()
