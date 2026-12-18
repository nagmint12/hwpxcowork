# 문서 대화 탭(web/cowork-*/chat.js + web/chat.css, 2026-11-29) 화면 시험 — 새 화면(DOM·입력·IME·키보드)이라 실제 Chromium 으로 본다(AGENTS.md §2.1 예외).
# 서버는 빈 포트에 임시 data 폴더 + 임시 config + 모의 AI(진짜 config.json·data/ 는 읽지도 쓰지도 않음, 유료 호출 없음). 체험 안내는 끈다(첫 로그인 자동 체험이 문서를 옮긴다).
#  · 대화 탭이 맨 앞 · 빈 대화의 skill 시작 칩 · / 메뉴 → skill(시작 문장·조사·기본 모드) · Enter 보내기 · AI 답 · 자동 이름
#  · 편집 모드 결과(모두 반영·결과 펼침) · 기록(찾기·다시 열기) · 새 대화 · 대화 설정(내 기본·이 문서·조직 읽기만) · skill 만들기 → 쓰기
#  · 지침 겹이 AI 에 실림 · 고쳐 다시 보내기 · 한글 조합 중 Enter 는 보내지 않음 · 콘솔 오류 없음
# 실행: python -I tests/ui_chat.py   (화면 사진은 tests/out/ui_chat/)
import json, os, secrets, socket, subprocess, sys, tempfile, time, urllib.parse, urllib.request, shutil
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')).replace('\\', '/')
OUT = f'{ROOT}/tests/out/ui_chat'
os.makedirs(OUT, exist_ok=True)
CHROME = '%USERPROFILE%/AppData/Local/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-win64/chrome-headless-shell.exe'
FIX = f'{ROOT}/tests/fixtures/tool_memo_tracked.hwpx'
A = {'name': '홍길동', 'role': 'editor', 'token': secrets.token_hex(16)}
ADMIN = {'name': '관리자', 'role': 'admin', 'token': secrets.token_hex(16)}
results = []


def ok(cond, msg):
    results.append((bool(cond), msg)); print(('PASS ' if cond else 'FAIL ') + msg, flush=True)


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); return s.getsockname()[1]


PORT = int(os.environ.get('UI_CHAT_PORT') or free_port())
BASE = f'http://localhost:{PORT}'
REST = f'http://127.0.0.1:{PORT}'


def rest(path, method='GET', body=None, headers=None, raw=False, token=None):
    h = {'Authorization': f"Bearer {token or A['token']}", **(headers or {})}
    data = body if raw else (json.dumps(body).encode() if body is not None else None)
    if data is not None and not raw: h['Content-Type'] = 'application/json'
    req = urllib.request.Request(REST + path, data=data, method=method, headers=h)
    return json.loads(urllib.request.urlopen(req, timeout=20).read() or b'null')


def wait_until(fn, timeout=15, step=0.15, msg='조건'):
    t0 = time.time(); last = None
    while time.time() - t0 < timeout:
        try:
            last = fn()
            if last: return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f'{msg} — {timeout}초 안에 되지 않음(마지막: {last})')


def start_server(tmp):
    data = os.path.join(tmp, 'data'); os.makedirs(data, exist_ok=True)
    cfg = {'host': '127.0.0.1', 'port': PORT, 'dataDir': './data', 'tutorial': {'enabled': False}, 'users': [A, ADMIN],
           'ai': {'enabled': False, 'mock': False, 'keyFile': os.path.join(tmp, 'no-such-key.txt'), 'model': 'claude-opus-5-5'},
           'studio': {'mode': 'local'}, 'agents': {'leaseMinutes': 15}}
    cfg_path = os.path.join(tmp, 'config.json')
    with open(cfg_path, 'w', encoding='utf-8', newline='') as f:
        json.dump(cfg, f, ensure_ascii=False, indent=1)
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith('HWPX_COWORK_')}
    env.update(HWPX_COWORK_CONFIG=cfg_path, HWPX_COWORK_DATA_DIR=data, HWPX_COWORK_AI_MOCK='1', HWPX_COWORK_PORT=str(PORT), HWPX_COWORK_HOST='127.0.0.1', HWPX_COWORK_LAYOUT_CHECK='0')
    log = open(f'{OUT}/server.log', 'w', encoding='utf-8', newline='')
    srv = subprocess.Popen(['node', 'server/index.js'], cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
    for _ in range(160):
        if srv.poll() is not None:
            raise RuntimeError(f'서버가 시작하다 끝났습니다(code {srv.returncode}) — {OUT}/server.log')
        try:
            if json.loads(urllib.request.urlopen(REST + '/api/config', timeout=2).read()).get('features', {}).get('chat') and rest('/api/me')['name'] == A['name']:
                return srv
        except Exception:  # noqa: BLE001
            time.sleep(0.25)
    srv.kill()
    raise RuntimeError('서버가 뜨지 않았습니다')


def check_skill_menu(pg):
    """두 입력 칸 모두 [skill]과 /skill 은 관리 창, / 는 빠른 선택이다."""
    skill = rest('/api/chat/skills', 'POST', {'name': 'skill 메뉴 시험', 'instructions': '보고서 형식으로 쓴다.'})
    win = pg.locator('.chat-skills')
    row = win.locator(f'.csm-row[data-skill="{skill["id"]}"]')
    draft = '/원문 첫 줄을 유지합니다.\n둘째 줄도 유지합니다.'
    for tab, field, trigger in [('ai', '.cmp-instr', '.cmp-skill-btn'), ('chat', '.chat-input', '.chat-skill-btn')]:
        pg.locator(f'.tabs [data-tab="{tab}"]').first.click()
        inp = pg.locator(field).first
        inp.fill(draft)
        pg.locator(trigger).first.click()
        row.wait_for()
        ok(win.count() == 1 and not pg.locator('.cs-menu').count(), f'{tab} 단추로 관리 창 바로 열기')
        row.locator('button.primary').click()
        ok(inp.input_value() == draft and pg.locator('.chat-skill-chip', has_text=skill['name']).count() == 1,
           f'{tab} 해당 입력 칸에 붙이고 여러 줄 초안 보존')
        pg.locator('.chat-skill-chip', has_text=skill['name']).locator('.x').click()
        inp.fill('/')
        item = pg.locator('.cs-item', has_text=skill['name'])
        item.wait_for()
        ok(item.evaluate("""e => e.querySelector('.cs-name').getBoundingClientRect().left - e.getBoundingClientRect().left
                            <= parseFloat(getComputedStyle(e).paddingLeft) + 1"""), f'{tab} 명령어 없는 이름 왼쪽 정렬')
        inp.fill('/skill')
        ok(pg.locator('.cs-item.on .cs-cmd').inner_text() == '/skill', f'{tab} 이름에 skill이 들어가도 관리 명령 우선')
        inp.dispatch_event('keydown', {'key': 'Enter', 'keyCode': 229, 'isComposing': True})
        ok(not win.count() and inp.input_value() == '/skill', f'{tab} 한글 조합 중에는 관리 창을 열지 않음')
        for key in ('Enter', 'Space'):
            inp.fill('/skill')
            inp.press(key)
            row.wait_for()
            ok(inp.input_value() == '' and not pg.locator('.cs-menu').count(), f'{tab} /skill + {key} 관리 창')
            win.locator('.fw-head button.icon').click()


def main():
    tmp = tempfile.mkdtemp(prefix='hwpx-ui-chat-')
    srv = start_server(tmp)
    errors = []
    try:
        with open(FIX, 'rb') as f:
            doc = rest('/api/docs', 'POST', f.read(), {'x-file-name': urllib.parse.quote('대화시험.hwpx'), 'Content-Type': 'application/octet-stream'}, raw=True)
        did = doc['id']
        with sync_playwright() as p:
            br = p.chromium.launch(executable_path=CHROME)
            ctx = br.new_context(viewport={'width': 1500, 'height': 950}, device_scale_factor=1)
            ctx.add_init_script(f"try {{ localStorage.setItem('hwpx.token', {json.dumps(A['token'])}); localStorage.setItem('hwpx-cowork.teaserSeen', '1'); }} catch (e) {{}}")
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'favicon' not in m.text else None)
            pg.goto(f'{BASE}/#/doc/{did}')
            pg.wait_for_selector('.tabs [data-tab="chat"]', timeout=60000)
            tabs = pg.eval_on_selector_all('.tabs [role=tab]', 'els => els.map(e => e.dataset.tab)')
            ok(tabs[:3] == ['ai', 'chat', 'review'], f'대화 탭은 AI 작업 바로 뒤(2026-11-30 사용자 지시): {tabs}')
            # 편집기가 뜨는 동안 탭 줄이 다시 그려진다 — 대화 화면이 보일 때까지 누른다
            def open_chat():
                pg.locator('.tabs [data-tab="chat"]').first.click(timeout=2000)
                return pg.locator('[data-testid="chat-tab"] .chat-starter').count() > 0
            wait_until(open_chat, timeout=60, step=0.5, msg='대화 탭 열기')
            pg.screenshot(path=f'{OUT}/01-empty.png')
            ok(pg.locator('.chat-starter').count() >= 1, '빈 대화의 skill 시작 칩')  # 2026-12-15 일반 기본 skill 은 /개조식 하나
            ok(pg.locator('.chat-ctx-target').inner_text().strip() == '문서 전체', '대상 = 문서 전체(고른 글 없음)')

            print('[1] / 메뉴 → skill → Enter 보내기', flush=True)
            inp = pg.locator('.chat-input')
            inp.click(); inp.type('/개조')
            pg.wait_for_selector('.cs-menu .cs-item', timeout=5000)
            ok('/개조식' in pg.locator('.cs-menu .cs-item').first.inner_text(), '/ 메뉴가 명령으로 거른다')
            inp.press('Enter')
            ok(inp.input_value() == '이 문서를 개조식으로 바꿔 줘', f'시작 문장(조사 맞춤): {inp.input_value()}')
            ok(pg.locator('.chat-modes [data-mode=edit]').get_attribute('aria-checked') == 'true', 'skill 의 기본 모드(편집)')
            # 한글 조합 중 Enter 는 보내지 않는다(IME — keyCode 229)
            inp.dispatch_event('keydown', {'key': 'Enter', 'keyCode': 229, 'isComposing': True})
            time.sleep(0.3)
            ok(inp.input_value() != '' and pg.locator('.ct').count() == 0, '조합 중 Enter 는 보내지 않음')
            inp.press('Enter')
            wait_until(lambda: pg.locator('.ct .ct-reply').count() >= 1, timeout=20, msg='AI 답')
            reply = pg.locator('.ct .ct-reply').first.inner_text()
            ok(reply.startswith('(모의 AI)') and 'skill: 개조식으로 바꾸기 (기본 제공)' in reply, f'AI 답: {reply[:80]}')
            ok(inp.input_value() == '', '보낸 뒤 입력 칸 비움')
            ok(pg.locator('.chat-title b').inner_text().strip() == '문서 대화' and '문서' in pg.locator('.chat-title .chat-tag').first.inner_text(), '기본 = 문서 대화(문서에 속한 대화)')
            pg.screenshot(path=f'{OUT}/02-reply.png')

            print('[2] 편집 모드 — 결과 반영 단추', flush=True)
            pg.click('.chat-modes [data-mode=edit]')
            inp.fill('첫 문단을 더 간결하게 다듬어 줘')
            pg.click('.chat-send')
            wait_until(lambda: pg.locator('.ct').count() >= 2 and pg.locator('.ct').nth(1).locator('.ct-results').count() == 1, timeout=20, msg='편집 결과')
            second = pg.locator('.ct').nth(1)
            ok('앞 대화 1차례 안 받음' in second.locator('.ct-reply').inner_text(), '기본 = 앞 대화를 보내지 않음(AI 가 필요하면 읽음)')
            ok(pg.locator('[data-testid=chat-history-chip]').get_attribute('aria-pressed') == 'false', '[앞 대화] 칩 기본 꺼짐')
            ok(second.locator('.ra-adopt').count() == 1, '[모두 반영] 단추(남은 제안)')
            second.locator('.ct-results > summary').click()
            wait_until(lambda: second.locator('.ct-results .result').count() == 1, timeout=5, msg='결과 펼침')
            ok(True, '결과 펼침 = 제안별 반영·거절')
            pg.screenshot(path=f'{OUT}/03-edit.png')

            print('[3] 기록·새 대화', flush=True)
            pg.click('.chat-hist-btn')
            wait_until(lambda: pg.locator('.chat-hist-item').count() == 1, timeout=5, msg='기록 한 개')
            pg.locator('.chat-hist-bar input').fill('없는말')
            wait_until(lambda: pg.locator('.chat-hist-item').count() == 0, timeout=5, msg='찾기 — 없음')
            pg.locator('.chat-hist-bar input').fill('간결')
            wait_until(lambda: pg.locator('.chat-hist-item').count() == 1, timeout=5, msg='찾기 — 차례 글')
            pg.locator('.chat-hist-bar input').fill('')
            pg.click('.chat-new')
            ok(pg.locator('.chat-empty').count() == 1 and pg.locator('.chat-hist').count() == 0, '새 대화(따로) = 빈 화면')
            pg.click('.chat-hist-btn'); pg.locator('.chat-hist-item').first.click()
            wait_until(lambda: pg.locator('.ct').count() == 2, timeout=5, msg='기록에서 다시 열기')
            ok(True, '기록에서 이전 대화를 불러옴(2차례)')

            print('[4] 대화 설정', flush=True)
            pg.click('.chat-more'); pg.click('.chat-menu >> text=대화 설정')
            pg.wait_for_selector('.chat-settings', timeout=5000)
            pg.click('.chat-settings [data-tab=me]')
            pg.locator('.chat-settings textarea').first.fill('답은 존댓말로')
            pg.click('.chat-settings .csx-foot .primary')
            wait_until(lambda: rest('/api/chat/config')['me']['prompt'] == '답은 존댓말로', timeout=5, msg='내 기본 지침 저장')
            pg.click('.chat-settings [data-tab=doc]')
            pg.locator('.chat-settings textarea').first.fill('이 문서는 연구 보고서다')
            pg.click('.chat-settings .csx-foot .primary')
            wait_until(lambda: rest(f'/api/docs/{did}/chat')['docPrompt']['prompt'] == '이 문서는 연구 보고서다', timeout=5, msg='문서 지침 저장')
            pg.click('.chat-settings [data-tab=org]')
            ok('관리자가 정합니다' in pg.locator('.chat-settings').inner_text(), '조직 탭은 관리자가 아니면 읽기만')
            pg.screenshot(path=f'{OUT}/04-settings.png')
            pg.locator('.chat-settings .fw-head button.icon').click()

            print('[5] skill 만들기 → 쓰기 → 지침 겹', flush=True)
            pg.click('.chat-more'); pg.click('.chat-menu >> text=skill 관리')
            pg.wait_for_selector('.chat-skills .csm-row', timeout=5000)
            n0 = pg.locator('.chat-skills .csm-row').count()
            pg.click('.chat-skills .csm-new')
            pg.locator('.csm-form input').nth(0).fill('보고서 규칙')
            pg.locator('.csm-form input').nth(1).fill('보고서')
            pg.locator('.csm-form textarea').nth(0).fill('- 개조식으로 쓴다\n- 근거 표 이름을 붙인다')
            pg.locator('.csm-form textarea').nth(1).fill('{{대상}}을 보고서 규칙대로 고쳐 줘')
            pg.screenshot(path=f'{OUT}/05-skill-form.png')
            pg.click('.csm-form button.primary')
            wait_until(lambda: pg.locator('.chat-skills .csm-row').count() == n0 + 1, timeout=5, msg='새 skill 목록')
            ok(True, f'새 skill 저장({n0} → {n0 + 1})')
            pg.locator('.chat-skills .csm-row', has_text='보고서 규칙').locator('button.primary').click()
            ok(inp.input_value() == '이 문서를 보고서 규칙대로 고쳐 줘', f'쓰기 → 시작 문장: {inp.input_value()}')
            inp.press('Enter')
            wait_until(lambda: pg.locator('.ct').count() >= 3 and pg.locator('.ct').nth(2).locator('.ct-reply').count() == 1, timeout=20, msg='세 번째 답')
            third = pg.locator('.ct').nth(2).locator('.ct-reply').inner_text()
            ok('내 기본 지침' in third and '이 문서 지침' in third and 'skill: 보고서 규칙 (내 skill)' in third, f'지침 겹이 실림: {third[-110:]}')

            print('[6] 고쳐 다시 보내기', flush=True)
            pg.locator('.ct').nth(2).locator('.ct-me').hover()   # 단추는 마우스를 올린 그 말풍선에만 뜬다(2026-11-30)
            pg.locator('.ct').nth(2).locator('.ct-edit').click()
            ok(pg.locator('.chat-editing').count() == 1, '고치기 안내 줄')
            inp.fill('보고서 규칙대로 한 번 더')
            inp.press('Enter')
            wait_until(lambda: pg.locator('.chat-old-toggle').count() == 1 and pg.locator('.ct').count() == 3, timeout=20, msg='거둔 차례')
            ok(True, '고쳐 보내면 그 차례를 거두고 새 차례')
            pg.screenshot(path=f'{OUT}/06-edited.png')
            print('[7] /명령 글 — 바로 보내면 skill 로 풀림', flush=True)
            inp.fill('/개조식 첫 문단만 봐 줘')
            ok(pg.locator('.cs-menu').count() == 0, '명령 뒤에 글을 치면 / 메뉴는 닫힌다')
            inp.press('Enter')
            wait_until(lambda: pg.locator('.ct').count() == 4 and pg.locator('.ct').nth(3).locator('.ct-reply').count() == 1, timeout=20, msg='네 번째 답')
            last = pg.locator('.ct').nth(3)
            ok(last.locator('.ct-text').inner_text().strip() == '첫 문단만 봐 줘' and '/개조식' in last.locator('.ct-skill').inner_text(), '명령은 떼고 skill 칩으로')
            ok('skill: 개조식으로 바꾸기 (기본 제공)' in last.locator('.ct-reply').inner_text(), 'skill 지침이 AI 에 실림')
            print('[8] AI 작업 탭에서 맡긴 요청·남의 요청이 문서 대화에 든다(실시간)', flush=True)
            n0 = pg.locator('.ct').count()
            rq = rest(f'/api/docs/{did}/requests', 'POST', {'kind': 'instruct', 'instruction': 'AI 작업 탭에서 맡긴 일', 'target': {'scope': 'document'}})['request']
            rest(f'/api/docs/{did}/requests', 'POST', {'kind': 'instruct', 'instruction': '관리자의 비밀 지시', 'target': {'scope': 'document'}}, token=ADMIN['token'])
            wait_until(lambda: pg.locator('.ct').count() == n0 + 2, timeout=15, msg='AI 작업 두 차례가 대화에 듦')
            tab_turn = pg.locator(f'.ct[data-turn="r{rq["rid"]}"]')
            ok(tab_turn.locator('.ct-text').inner_text().strip() == 'AI 작업 탭에서 맡긴 일' and tab_turn.locator('.ct-origin').count() == 1, 'AI 작업 탭 요청 = 출처 꼬리표가 붙은 차례')
            wait_until(lambda: tab_turn.locator('.ct-reply').count() == 1, timeout=15, msg='AI 작업 답')
            other = pg.locator('.ct').last
            ok(other.locator('.ct-by').inner_text().strip() == '관리자' and other.locator('.ct-text').inner_text().strip() == '(지시 비공개)' and other.locator('.ct-edit').count() == 0,
               '남의 요청 = 이름·지시 비공개·고치기 없음')
            ok('관리자의 비밀 지시' not in pg.locator('.chat-body').inner_text(), '남의 지시 글은 화면에 없음')
            pg.screenshot(path=f'{OUT}/08-main-ai-tab.png')

            print('[9] 따로 대화 ↔ 문서 대화', flush=True)
            pg.click('.chat-new')
            ok('따로' in pg.locator('.chat-title').inner_text(), '새 대화 = 따로 대화')
            inp.fill('따로 묻는 말')
            inp.press('Enter')
            wait_until(lambda: pg.locator('.chat-main-btn').count() == 1 and pg.locator('.ct').count() == 1, timeout=20, msg='따로 대화 만들어짐')
            ok(pg.locator('.chat-title b').inner_text().strip() == '따로 묻는 말', '따로 대화 이름 = 첫 글')
            pg.click('.chat-main-btn')
            wait_until(lambda: pg.locator('.chat-title b').inner_text().strip() == '문서 대화', timeout=10, msg='문서 대화로 돌아감')
            ok('따로 묻는 말' not in pg.locator('.chat-body').inner_text(), '따로 대화의 차례는 문서 대화에 들지 않음')
            print('[10] [앞 대화] 칩을 켜면 그 글에만 앞 대화를 함께 보냄', flush=True)
            chip = pg.locator('[data-testid=chat-history-chip]')
            chip.click()
            ok(chip.get_attribute('aria-pressed') == 'true', '칩 켜짐')
            n1 = pg.locator('.ct').count()
            inp.fill('앞 대화를 참고해서 한 줄로')
            inp.press('Enter')
            wait_until(lambda: pg.locator('.ct').count() == n1 + 1 and pg.locator('.ct').last.locator('.ct-reply').count() == 1, timeout=20, msg='앞 대화 보낸 답')
            last = pg.locator('.ct').last
            rep = last.locator('.ct-reply').inner_text()
            ok('앞 대화' in rep and '안 받음' not in rep and last.locator('.ct-hist').count() == 1, f'앞 대화를 함께 보냄: {rep[-60:]}')
            ok(chip.get_attribute('aria-pressed') == 'false', '보낸 뒤 칩은 기본(꺼짐)으로')
            print('[11] 마우스를 올려도 말풍선 크기가 그대로 — 단추는 그 말풍선 위에 떠서', flush=True)
            pg.mouse.move(5, 5)
            ai = pg.locator('.ct .ct-ai').first; me = pg.locator('.ct .ct-me').first
            box0 = ai.bounding_box(); mbox0 = me.bounding_box()
            ok(ai.locator('.ct-acts').evaluate("e => getComputedStyle(e).visibility") == 'hidden', '평소에는 단추가 안 보임')
            ai.hover(); time.sleep(0.3)
            box1 = ai.bounding_box()
            ok(abs(box0['height'] - box1['height']) < 0.5 and abs(box0['width'] - box1['width']) < 0.5, f'올려도 AI 말풍선 크기 그대로: {box0["height"]:.1f} → {box1["height"]:.1f}')
            ok(ai.locator('.ct-acts').evaluate("e => getComputedStyle(e).visibility") == 'visible', '올린 말풍선에 단추')
            ok(me.locator('.ct-acts').evaluate("e => getComputedStyle(e).visibility") == 'hidden', '옆 말풍선 단추는 그대로 숨김')
            me.hover(); time.sleep(0.3)
            mbox1 = me.bounding_box()
            ok(abs(mbox0['height'] - mbox1['height']) < 0.5, f'올려도 내 말풍선 크기 그대로: {mbox0["height"]:.1f} → {mbox1["height"]:.1f}')
            ok(me.locator('.ct-branch').count() == 0 and ai.locator('.ct-branch').text_content().strip() == '이어서', '단추 이름 짧게(이어서)')

            print('[12] 실시간 문서: [모두 반영] 뒤 [모두 되돌리기]', flush=True)
            before = [x['text'] for x in rest(f'/api/docs/{did}/paragraphs') if '/' in x['ref'] and x['ref'].count('/') == 1]
            rest(f'/api/docs/{did}/settings', 'PATCH', {'editMode': 'realtime'})
            time.sleep(2)
            pg.click('.chat-modes [data-mode=edit]')
            n2 = pg.locator('.ct').count()
            inp.fill('문단 하나 추가해 줘')
            inp.press('Enter')
            # 새 차례가 그려진 뒤의 그 차례 — 앞 차례의 [모두 반영]을 누르지 않게
            wait_until(lambda: pg.locator('.ct').count() == n2 + 1 and pg.locator('.ct').nth(n2).locator('.ra-adopt').count() == 1, timeout=30, msg='[모두 반영] 단추')
            turn = pg.locator('.ct').nth(n2)
            turn.locator('.ra-adopt').click()
            try:
                wait_until(lambda: turn.locator('.ra-undo').count() == 1, timeout=30, msg='[모두 되돌리기] 단추')
            except AssertionError:
                pg.screenshot(path=f'{OUT}/09-undo-missing.png')
                print('DEBUG toasts:', pg.locator('.toast, .toasts').all_inner_texts(), 'ra:', turn.locator('.req-actions').all_inner_texts(),
                      'props:', [(x['pid'], x['status']) for x in rest(f'/api/docs/{did}/proposals')][-4:], flush=True)
                raise
            ok('모두 되돌리기' in turn.locator('.ra-undo').inner_text(), '반영한 뒤 [모두 되돌리기 (n)]')
            applied = [x['text'] for x in rest(f'/api/docs/{did}/paragraphs') if '/' in x['ref'] and x['ref'].count('/') == 1]
            ok(applied != before, '모두 반영으로 본문이 바뀜')
            pg.screenshot(path=f'{OUT}/09-undo-all.png')
            turn.locator('.ra-undo').click()
            turn.locator('.confirm-row button.primary').click()
            wait_until(lambda: turn.locator('.ra-undo').count() == 0 and turn.locator('.ra-adopt').count() == 1, timeout=30, msg='되돌린 뒤 [모두 반영]이 다시')
            after = [x['text'] for x in rest(f'/api/docs/{did}/paragraphs') if '/' in x['ref'] and x['ref'].count('/') == 1]
            ok(after == before, '모두 되돌리기로 본문이 처음과 같음')
            ok(turn.locator('.ra-adopt').count() == 1 and turn.locator('.ra-reject').count() == 1, '되돌린 뒤 [모두 반영]·[남은 n건 거절]을 다시 누를 수 있음')
            # 이번엔 모두 거절 → 잘못 눌렀다 → 모두 되돌리기 → 다시 모두 반영
            turn.locator('.ra-reject').click()
            turn.locator('.confirm-row button.danger').click()
            wait_until(lambda: turn.locator('.ra-undo').count() == 1, timeout=30, msg='거절 뒤 [모두 되돌리기]')
            ok('거절' in turn.locator('.ra-undo').get_attribute('title'), f"거절도 되돌릴 수 있음: {turn.locator('.ra-undo').get_attribute('title')[:30]}")
            turn.locator('.ra-undo').click()
            ok('거절' in turn.locator('.confirm-row').inner_text(), '확인 줄에 되돌릴 거절 수')
            turn.locator('.confirm-row button.primary').click()
            wait_until(lambda: turn.locator('.ra-adopt').count() == 1, timeout=30, msg='거절을 되돌린 뒤 [모두 반영]')
            turn.locator('.ra-adopt').click()
            wait_until(lambda: turn.locator('.ra-undo').count() == 1, timeout=30, msg='다시 모두 반영')
            again = [x['text'] for x in rest(f'/api/docs/{did}/paragraphs') if '/' in x['ref'] and x['ref'].count('/') == 1]
            ok(again == applied, '거절을 되돌리고 다시 고른 [모두 반영]이 처음 반영과 같은 글')
            pg.evaluate("document.documentElement.dataset.officeTheme = 'dark'")
            time.sleep(0.3)
            pg.screenshot(path=f'{OUT}/07-dark.png')
            check_skill_menu(pg)
            ok(not errors, f'콘솔·페이지 오류 없음: {errors[:5]}')
            br.close()
    finally:
        srv.terminate()
        try: srv.wait(10)
        except Exception: srv.kill()  # noqa: BLE001
        shutil.rmtree(tmp, ignore_errors=True)
    fails = [m for c, m in results if not c]
    print(f'\n{len(results) - len(fails)}/{len(results)} 통과')
    sys.exit(1 if fails else 0)


if __name__ == '__main__':
    main()
