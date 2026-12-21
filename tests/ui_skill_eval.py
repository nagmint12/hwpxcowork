# [hwpx-cowork] 2026-12-19 기관 서식 [확인·예시] 창의 '서식 평가' 화면 시험(판 폴더 agency-eval.js·agency-eval-model.js · web/chat.css).
# 서버는 빈 포트·임시 data·AI 끔·기관 서식 켬(tests/helpers/skill-eval-ui-server.mjs — 가상기관 A 합성 문서로 skill 씨앗). 진짜 config.json·data/ 는 읽지도 쓰지도 않음.
#  ① 실제 길: skill 저장 뒤 서버가 뒤에서 평가 → 카드 '끝남'·요약 · [다시 평가] → 대기/평가 중 → 끝남 · 내 평가(전체·영역 판정·메모) 저장 → 다시 열어 남아 있음
#  ② 가로채기(route)로 §11 응답 꼴: 없음(앞 판)·대기·평가 중·끝남(차이 0 / 29영역·큰 차이·긴 이름·긴 값)·실패(시간 넘김)·낡음·종류 아님·읽기 전용 평가·앞 판 평가 · 좁은 창
#  ③ features.skillEval 이 없는 서버 = 절째 없음
# 실행: python -I tests/ui_skill_eval.py [--headed] [--shots <폴더>]   (--headed 는 scripts/hidden-desktop.py 안에서만)
import json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright

sys.stdout.reconfigure(encoding='utf-8', errors='replace')
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')).replace('\\', '/')
HEADED = '--headed' in sys.argv
OUT = sys.argv[sys.argv.index('--shots') + 1] if '--shots' in sys.argv else f'{ROOT}/tests/out/ui_skill_eval'
os.makedirs(OUT, exist_ok=True)
CHROME = ('%USERPROFILE%/AppData/Local/ms-playwright/chromium-1223/chrome-win64/chrome.exe' if HEADED
          else '%USERPROFILE%/AppData/Local/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-win64/chrome-headless-shell.exe')
results = []


def ok(cond, msg):
    results.append((bool(cond), msg)); print(('PASS ' if cond else 'FAIL ') + msg, flush=True)


def wait_until(fn, timeout=15, step=0.2, msg='조건'):
    t0 = time.time(); last = None
    while time.time() - t0 < timeout:
        try:
            last = fn()
            if last: return last
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(step)
    raise AssertionError(f'{msg} — {timeout}초 안에 되지 않음(마지막: {last})')


def start(no_eval=False, share=False, fail_fast=False):
    args = ['node', 'tests/helpers/skill-eval-ui-server.mjs'] + (['--no-eval'] if no_eval else []) + (['--share'] if share else []) + (['--fail-fast'] if fail_fast else [])
    p = subprocess.Popen(args, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding='utf-8')
    info = json.loads(p.stdout.readline())
    if info.get('seedError') or not info.get('skill'): raise RuntimeError(f'씨앗 실패: {info}')
    return p, info


def stop(p):
    try: p.stdin.close()
    except Exception: pass  # noqa: E722
    try: p.wait(timeout=20)
    except Exception: p.kill()  # noqa: E722


# ── 가로채기 응답(합성 — 실제 기관 문서 글을 쓰지 않는다) ──
LONG = '가상기관 A 주간 업무 보고 본문 영역 이름이 아주 길어서 한 줄에 다 들어가지 않는 경우를 보는 영역'
LONGV = '가나다라마바사아자차카타파하' * 3 + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'


def region(n, kind='same', name=None):
    g = {'n': n, 'name': name or f'영역 {n}', 'from': f's0/p{n * 3}', 'to': f's0/p{n * 3 + 2}', 'verdict': 'same' if kind == 'same' else 'diff',
         'rebuilt_range': {'from': f's0/p{n * 3 + 1}', 'to': f's0/p{n * 3 + 3}'}, 'page_parts': {'same': True}, 'diff_kinds': {}, 'diffs': []}
    if kind == 'minor':
        g['minor_only'] = True
        g['diff_kinds'] = {'style': {'total': 1, 'major': 0, 'minor': 1, 'shown': 1, 'more': 0}}
        g['diffs'] = [{'kind': 'style', 'where': {'example': f's0/p{n * 3}', 'rebuilt': f's0/p{n * 3 + 1}'}, 'example': '바탕글', 'rebuilt': '가상A 빈 줄', 'note': '빈 줄', 'minor': True}]
    if kind == 'major':
        g['diff_kinds'] = {'text': {'total': 1, 'major': 1, 'minor': 0, 'shown': 1, 'more': 0}, 'code': {'total': 5, 'major': 5, 'minor': 0, 'shown': 3, 'more': 2},
                           'page_part': {'total': 1, 'major': 1, 'minor': 0, 'shown': 1, 'more': 0}, 'style': {'total': 1, 'major': 0, 'minor': 1, 'shown': 1, 'more': 0}}
        g['diffs'] = [
            {'kind': 'text', 'where': {'example': f's0/p{n * 3}', 'rebuilt': f's0/p{n * 3 + 1}'}, 'example': LONGV, 'rebuilt': LONGV[::-1], 'note': '글'},
            {'kind': 'code', 'where': {'example': f's0/p{n * 3}/n2', 'rebuilt': None}, 'example': 'columns {"count":1,"type":"NEWSPAPER"}', 'rebuilt': '없음', 'example_label': '단 정의(1단)', 'note': '예시의 부호가 없다'},
            {'kind': 'code', 'where': {'example': None, 'rebuilt': f's0/p{n * 3 + 1}'}, 'example': '없음', 'rebuilt': 'page_number {"position":"BOTTOM_CENTER"}', 'rebuilt_label': '쪽 번호 위치(아래 가운데 · 줄표 -)', 'note': '예시에 없는 부호'},
            {'kind': 'code', 'where': {'example': None, 'rebuilt': f's0/p{n * 3 + 1}/n0'}, 'example': '없음', 'rebuilt': 'footer {"apply_to":"ODD"} 「」', 'rebuilt_label': '꼬리말(홀수 쪽) 빈 글', 'note': '예시에 없는 부호'},
            {'kind': 'page_part', 'where': {'example': f's0/p{n * 3}', 'rebuilt': f's0/p{n * 3 + 1}'}, 'example': 'footer 없음', 'rebuilt': 'footer ODD「」', 'example_label': '꼬리말 없음', 'rebuilt_label': '꼬리말 홀수 쪽 빈 글', 'note': '영역 시작에 유효한 값'},
            {'kind': 'style', 'where': {'example': f's0/p{n * 3 + 2}', 'rebuilt': f's0/p{n * 3 + 3}'}, 'example': '바탕글', 'rebuilt': '가상A 빈 줄', 'note': '빈 줄', 'minor': True},
        ]
        g['page_parts'] = {'same': False, 'example': {'header': {}, 'footer': {}, 'page_number': None, 'hide': None, 'section': 0},
                           'rebuilt': {'header': {}, 'footer': {'ODD': ''}, 'page_number': "BOTTOM_CENTER DIGIT '-'", 'hide': None, 'section': 0},
                           'example_label': {'header': '없음', 'footer': '없음', 'page_number': '없음', 'hide': '없음', 'section': '1번째 구역'},
                           'rebuilt_label': {'header': '없음', 'footer': '홀수 쪽 빈 글', 'page_number': '아래 가운데 · 줄표 -', 'hide': '없음', 'section': '1번째 구역'}}
    return g


def done(regions, stale=False, review=None, can_run=True):
    same = sum(1 for g in regions if g['verdict'] == 'same'); minor = sum(1 for g in regions if g.get('minor_only'))
    major = sum(1 for g in regions if g['verdict'] == 'diff' and not g.get('minor_only'))
    st = {'status': 'done', 'skill': {'id': 'X', 'name': '가상A', 'version': 2, 'sha256': 'ab'}, 'canRun': can_run, 'at': '2026-12-19T12:00:00Z', 'ms': 17400,
          'stale': stale, 'trigger': 'auto', 'evaluatedVersion': 2,
          'result': {'version': 1, 'summary': {'regions': len(regions), 'regions_same': same, 'regions_same_but_minor': minor, 'regions_skipped': 0,
                                                'major_counts': {'text': major, 'code': major * 5, 'page_part': major, 'style': 0, 'shape': 0, 'table': 0, 'object': 0}},
                     'document': {'codes': {'diff': ['auto_number:PAGE 1→2', 'footer:ODD 1→2'] if major else []}, 'pages': {'example': 46, 'rebuilt': 49}},
                     'notes': [], 'replay': {'calls': 13, 'failed': 1 if major else 0}, 'regions': regions}}
    if review: st['review'] = review
    return st


BASE_ST = {'skill': {'id': 'X', 'name': '가상A', 'version': 2, 'sha256': 'ab'}, 'canRun': True}
MANY = [region(i, 'major' if i % 4 == 1 else 'minor' if i % 3 == 0 else 'same', LONG if i == 5 else None) for i in range(1, 30)]
REVIEW = {'version': 1, 'by': '홍길동', 'at': '2026-12-19T12:30:00Z', 'overall': 'issues', 'items': [{'region': 1, 'verdict': 'wrong', 'note': '머리 상자 선 굵기가 예시와 다르다'}, {'region': 2, 'verdict': 'ok'}], 'skillVersion': 2, 'stale': False}
STATES = {
    'none': {**BASE_ST, 'status': 'none', 'previous': {'version': 1, 'status': 'done', 'at': '2026-12-18T09:00:00Z'}},
    'queued': {**BASE_ST, 'status': 'queued', 'at': '2026-12-19T12:00:00Z', 'ahead': 2, 'trigger': 'auto'},
    'running': {**BASE_ST, 'status': 'running', 'at': '2026-12-19T12:00:00Z', 'trigger': 'manual'},
    'done0': done([region(i) for i in range(1, 4)]),
    'many': done(MANY),
    'failed': {**BASE_ST, 'status': 'failed', 'at': '2026-12-19T12:00:00Z', 'ms': 600000, 'stale': False, 'trigger': 'auto', 'error': 'timeout'},
    'stale': done([region(1, 'major'), region(2), region(3, 'minor')], stale=True),
    'unsupported': {**BASE_ST, 'status': 'none', 'canRun': False, 'supported': False, 'reason': 'PPTX 기관 서식은 엔진 평가를 하지 않습니다'},
    'readonly': done([region(1, 'major'), region(2)], review=REVIEW, can_run=False),
    'review_stale': done([region(1, 'major'), region(2)], review={**REVIEW, 'stale': True}),
    'empty': done([]),
}


def main():
    errors = []
    srv, info = start()
    try:
        with sync_playwright() as p:
            br = p.chromium.launch(executable_path=CHROME, headless=not HEADED)
            ctx = br.new_context(viewport={'width': 1500, 'height': 1000}, device_scale_factor=1)
            ctx.add_init_script(f"try {{ localStorage.setItem('hwpx.token', {json.dumps(info['tokens']['a'])}); localStorage.setItem('hwpx-cowork.teaserSeen', '1'); }} catch (e) {{}}")
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(f'pageerror: {e}'))
            pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'favicon' not in m.text and '409' not in m.text else None)
            base = info['base'].replace('127.0.0.1', 'localhost')
            pg.goto(f"{base}/#/doc/{info['doc']}")
            pg.wait_for_selector('.tabs [data-tab="chat"]', timeout=60000)

            def open_chat():
                pg.locator('.tabs [data-tab="chat"]').first.click(timeout=2000)
                return pg.locator('.chat-skill-btn').count() > 0
            wait_until(open_chat, timeout=60, step=0.5, msg='대화 탭 열기')
            sec = pg.locator('[data-testid="agency-eval"]')
            row = pg.locator(f'.chat-skills .csm-row[data-skill="{info["skill"]}"]')

            def open_detail():
                if not pg.locator('.chat-skills').count():
                    # 편집기가 뜬 뒤 오른쪽 창이 다른 탭(메모)으로 바뀌어 skill 창이 닫힐 때가 있다 — 대화 탭부터 다시
                    wait_until(open_chat, timeout=30, step=0.5, msg='대화 탭 다시 열기')
                    pg.locator('.chat-skill-btn').first.click(); row.wait_for(timeout=10000)
                btn = row.locator('.csm-agency')
                if btn.get_attribute('aria-expanded') == 'true': btn.click(); pg.wait_for_timeout(150)
                btn.click(); sec.wait_for(timeout=15000)
            status = lambda: sec.locator('[data-testid="eval-status"]').inner_text().strip()

            def shot(name):
                # 절 머리를 skill 창 안에서 위로 맞추고 창째 찍는다(절이 창보다 길면 절만 찍기는 스크롤 자리가 어긋난다)
                sec.evaluate('e => e.scrollIntoView({ block: "start" })'); pg.wait_for_timeout(150)
                pg.locator('.chat-skills').screenshot(path=f'{OUT}/{name}')

            # ① 실제 길
            open_detail()
            wait_until(lambda: status() == '끝남', timeout=120, step=0.5, msg='자동 평가 끝남')
            ok(sec.locator('[data-testid="eval-summary"]').inner_text().startswith('영역 '), '실제 서버: 끝남 + 요약 줄 ' + sec.locator('[data-testid="eval-summary"]').inner_text())
            shot('10-real-done.png')
            seen = set()
            sec.locator('[data-testid="eval-run"]').click()
            def busy_then_done():
                s = status(); seen.add(s); return s == '끝남' and ({'대기', '평가 중'} & seen)
            wait_until(busy_then_done, timeout=120, step=0.1, msg='다시 평가 → 끝남')
            ok({'대기', '평가 중'} & seen, f'다시 평가 동안 상태 바뀜: {sorted(seen)}')
            rv = sec.locator('[data-testid="eval-review"]')
            rv.locator('summary').click()
            rv.locator('[data-testid="eval-overall-issues"]').click()
            r1 = rv.locator('[data-review-region="1"]')
            r1.locator('button', has_text='틀림').click()
            r1.locator('input').fill('머리 상자 선 굵기가 다르다')
            rv.locator('[data-testid="eval-review-save"]').click()
            pg.wait_for_timeout(600)
            import urllib.request
            req = urllib.request.Request(f"{info['base']}/api/skills/{info['skill']}/evaluation", headers={'Authorization': 'Bearer ' + info['tokens']['a']})
            got = json.loads(urllib.request.urlopen(req, timeout=20).read())
            ok(got.get('review', {}).get('overall') == 'issues' and got['review']['items'] == [{'region': 1, 'verdict': 'wrong', 'note': '머리 상자 선 굵기가 다르다'}], f"내 평가 저장: {got.get('review')}")
            ok(rv.locator('[data-testid="eval-review-save"]').is_disabled(), '저장 뒤 [저장] 꺼짐(바뀐 것 없음)')
            shot('11-real-review.png')
            open_detail()
            rv = sec.locator('[data-testid="eval-review"]')
            ok('고칠 곳 있음' in rv.locator('summary').inner_text(), '다시 열면 저장한 평가 한 줄: ' + rv.locator('summary').inner_text())
            rv.locator('summary').click()
            ok(rv.locator('[data-review-region="1"] button.on').inner_text() == '틀림' and rv.locator('[data-review-region="1"] input').input_value() == '머리 상자 선 굵기가 다르다', '다시 열면 영역 판정·메모 남음')

            # ② 가로채기
            cur = {'st': None}

            def handler(route, request):
                if request.method == 'GET': return route.fulfill(status=200, content_type='application/json', body=json.dumps(cur['st']))
                if request.method == 'POST': return route.fulfill(status=202, content_type='application/json', body=json.dumps({'status': 'queued'}))
                body = json.loads(request.post_data or '{}')
                return route.fulfill(status=200, content_type='application/json', body=json.dumps({'review': {**body, 'version': 1, 'by': '홍길동', 'at': '2026-12-19T13:00:00Z', 'stale': False}}))
            pg.route(re.compile(r'/api/skills/[^/?]+/evaluation'), handler)

            def show(name):
                cur['st'] = STATES[name]; open_detail(); pg.wait_for_timeout(300)
                fits = sec.evaluate('e => [e, ...e.querySelectorAll("*")].every(x => x.scrollWidth <= x.clientWidth + 1 || getComputedStyle(x).overflowX !== "visible" || x.tagName === "svg")')
                width_ok = sec.evaluate('e => { const w = e.getBoundingClientRect(); return [...e.querySelectorAll("*")].every(x => { const r = x.getBoundingClientRect(); return !r.width || (r.left >= w.left - 1 && r.right <= w.right + 1); }); }')
                ok(width_ok, f'{name}: 절 밖으로 넘치는 요소 없음')
                return fits

            show('none'); ok(status() == '없음' and '1판 평가' in sec.inner_text() and sec.locator('[data-testid="eval-run"]').inner_text() == '평가', '없음: 앞 판 표시 + [평가]'); shot('20-none.png')
            show('queued'); ok(status() == '대기' and '앞에 2개' in sec.inner_text() and not sec.locator('[data-testid="eval-run"]').count(), '대기: 앞에 2개, 단추 없음'); shot('21-queued.png')
            show('running'); ok(status() == '평가 중', '평가 중'); shot('22-running.png')
            show('done0'); ok(status() == '끝남' and '영역 3개 중 같음 3 · 작은 차이만 0 · 큰 차이 0' in sec.inner_text() and not sec.locator('[data-testid="eval-kinds"]').count(), '끝남(차이 0)'); shot('23-done0.png')
            show('many')
            ok(sec.locator('[data-testid="eval-filter-diff"]').get_attribute('aria-pressed') == 'true', '29영역: 처음엔 차이 있는 영역만')
            kinds = sec.locator('[data-testid="eval-kinds"]').inner_text()
            ok('조판 부호' in kinds and '쪽 설정' in kinds and '글' in kinds, '종류별 큰 차이: ' + kinds)
            n_diff = sec.locator('[data-testid="eval-regions"] > li[data-region]').count()
            sec.locator('[data-testid="eval-filter-major"]').click(); n_major = sec.locator('[data-testid="eval-regions"] > li[data-region]').count()
            sec.locator('[data-testid="eval-filter-all"]').click(); n_all = sec.locator('[data-testid="eval-regions"] > li[data-region]').count()
            ok(n_all == 29 and n_major == 8 and n_diff == 8 + sum(1 for g in MANY if g.get('minor_only')), f'거르기 수 모두 {n_all} · 큰 차이 {n_major} · 차이 {n_diff}')
            shot('24-many-all.png')
            if not sec.count(): open_detail()
            sec.locator('[data-testid="eval-filter-diff"]').click()
            first = sec.locator('li[data-region="1"]'); first.locator('summary').first.click()
            ok(first.locator('[data-testid="eval-parts"]').count() == 1 and '꼬리말' in first.locator('[data-testid="eval-parts"]').inner_text(), '큰 차이 영역: 쪽 설정 다른 칸(꼬리말)')
            ok(first.locator('.agd-ev-diffs').first.locator('li').count() == 5 and first.locator('.agd-ev-minor').count() == 1, '큰 차이 5 먼저 · 작은 차이는 접힘')
            ok(first.locator('button', has_text='그 밖 2개 보기').count() == 1, '외 n개 = more')
            txt = first.inner_text()
            ok('단 정의(1단)' in txt and '쪽 번호 위치(아래 가운데 · 줄표 -)' in txt and '홀수 쪽 빈 글' in txt and 'BOTTOM_CENTER' not in txt and 'NEWSPAPER' not in txt and 'ODD' not in txt, '차이 값은 사람이 읽는 말(내부 값 없음)')
            ok('재현' in sec.inner_text() and '되살림' not in sec.inner_text(), "용어 '예시' ↔ '재현'")
            ok('예시 답변 13개 중 1개 반영 안 됨' in sec.inner_text(), '예시 답변 반영 안 됨 줄')
            ok(sec.locator('.agd-ev-h > span[title]').first.get_attribute('title').startswith('이 서식의 예시 답변으로'), '서식 평가 말풍선')
            long_row = sec.locator('li[data-region="5"]')
            sec.locator('[data-testid="eval-filter-all"]').click()
            ok(long_row.count() == 1, '긴 이름 영역 보임')
            shot('25-many-open.png')
            show('failed'); ok(status() == '실패' and '시간 넘김' in sec.locator('[data-testid="eval-error"]').inner_text() and sec.locator('[data-testid="eval-run"]').inner_text() == '다시 평가', '실패: 시간 넘김 + [다시 평가]'); shot('26-failed.png')
            sec.locator('[data-testid="eval-run"]').click(); pg.wait_for_timeout(400)
            ok(status() == '실패' or status() == '대기', '다시 평가 누름(가로챈 POST → queued, GET 은 그대로)')
            show('stale'); ok(status() == '낡음' and sec.locator('[data-testid="eval-status"]').get_attribute('title'), '낡음: 표지 하나 + 말풍선'); shot('27-stale.png')
            show('unsupported'); ok(sec.locator('[data-testid="eval-unsupported"]').inner_text() == '이 종류는 엔진 평가 없음' and not sec.locator('[data-testid="eval-status"]').count() and not sec.locator('[data-testid="eval-review"]').count() and not sec.locator('[data-testid="eval-run"]').count(), '종류 아님: 한 줄'); shot('28-unsupported.png')
            show('readonly')
            rv = sec.locator('[data-testid="eval-review"]'); rv.locator('summary').click()
            ok('사용자 평가' in rv.locator('summary').inner_text() and not rv.locator('input').count() and not rv.locator('[data-testid="eval-review-save"]').count() and not sec.locator('[data-testid="eval-run"]').count(), '읽기 전용: 입력·저장·다시 평가 없음')
            shot('29-readonly.png')
            show('review_stale'); ok(sec.locator('[data-testid="eval-review"] summary', has_text='앞 판 평가').count() == 1, '앞 판 평가 표시'); shot('30-review-stale.png')
            show('empty'); ok('견줄 영역 없음' in sec.inner_text(), '영역 0개'); shot('31-empty.png')
            # 좁은 창(skill 창을 AI 작업 창 최소 폭쯤으로 줄여 본다 — 화면 폭을 줄이면 휴대폰 꼴로 바뀌어 skill 창이 닫힌다)
            show('many')
            pg.locator('.chat-skills').evaluate("e => { e.style.width = '380px'; e.style.minWidth = '0'; }"); pg.wait_for_timeout(200)
            sec.locator('li[data-region="5"] summary').first.click(); sec.locator('li[data-region="1"] summary').first.click(); pg.wait_for_timeout(200)
            rv = sec.locator('[data-testid="eval-review"]'); rv.locator('summary').click(); rv.locator('[data-review-region="5"] button', has_text='맞음').click()
            show_fit = sec.evaluate('e => { const w = e.getBoundingClientRect(); return [...e.querySelectorAll("*")].every(x => { const r = x.getBoundingClientRect(); return !r.width || (r.left >= w.left - 1 && r.right <= w.right + 1); }); }')
            ok(show_fit and sec.evaluate('e => e.getBoundingClientRect().width') < 400, '좁은 창(380px): 넘침 없음')
            ok(not rv.locator('[data-testid="eval-review-save"]').is_disabled(), '판정을 고르면 [저장] 켜짐')
            shot('32-narrow.png')
            rv.evaluate('e => e.scrollIntoView({ block: "start" })'); pg.wait_for_timeout(150); pg.locator('.chat-skills').screenshot(path=f'{OUT}/33-narrow-review.png')
            br.close()
    finally:
        stop(srv)

    # ③ features.skillEval 없는 서버
    srv2, info2 = start(no_eval=True)
    try:
        with sync_playwright() as p:
            br = p.chromium.launch(executable_path=CHROME, headless=not HEADED)
            ctx = br.new_context(viewport={'width': 1500, 'height': 1000})
            ctx.add_init_script(f"try {{ localStorage.setItem('hwpx.token', {json.dumps(info2['tokens']['a'])}); localStorage.setItem('hwpx-cowork.teaserSeen', '1'); }} catch (e) {{}}")
            pg = ctx.new_page()
            pg.on('pageerror', lambda e: errors.append(f'pageerror2: {e}'))
            pg.goto(f"{info2['base'].replace('127.0.0.1', 'localhost')}/#/doc/{info2['doc']}")
            pg.wait_for_selector('.tabs [data-tab="chat"]', timeout=60000)
            wait_until(lambda: (pg.locator('.tabs [data-tab="chat"]').first.click(timeout=2000), pg.locator('.chat-skill-btn').count() > 0)[1], timeout=60, step=0.5, msg='대화 탭')
            pg.locator('.chat-skill-btn').first.click()
            r = pg.locator(f'.chat-skills .csm-row[data-skill="{info2["skill"]}"]'); r.wait_for(timeout=10000)
            r.locator('.csm-agency').click(); pg.locator('.agd .agd-sec').first.wait_for(timeout=15000); pg.wait_for_timeout(500)
            ok(pg.locator('[data-testid="agency-eval"]').count() == 0, 'features.skillEval 없음: 서식 평가 절 없음')
            br.close()
    finally:
        stop(srv2)
    # ④ 실제 서버: 자동 평가 시간 넘김(1초) → [다시 평가](30분 한도)로 끝남 · 공용 skill 을 편집자가 보면 읽기 전용
    srv3, info3 = start(share=True, fail_fast=True)
    try:
        with sync_playwright() as p:
            br = p.chromium.launch(executable_path=CHROME, headless=not HEADED)
            for who, doc in (('admin', info3['doc']), ('a', info3['docB'])):
                ctx = br.new_context(viewport={'width': 1500, 'height': 1000}, device_scale_factor=1)
                ctx.add_init_script(f"try {{ localStorage.setItem('hwpx.token', {json.dumps(info3['tokens'][who])}); localStorage.setItem('hwpx-cowork.teaserSeen', '1'); }} catch (e) {{}}")
                pg = ctx.new_page()
                pg.on('pageerror', lambda e: errors.append(f'pageerror3: {e}'))
                pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' and 'favicon' not in m.text else None)
                pg.goto(f"{info3['base'].replace('127.0.0.1', 'localhost')}/#/doc/{doc}")
                pg.wait_for_selector('.tabs [data-tab="chat"]', timeout=60000)
                sec = pg.locator('[data-testid="agency-eval"]')
                row = pg.locator(f'.chat-skills .csm-row[data-skill="{info3["skill"]}"]')

                def open_chat3():
                    pg.locator('.tabs [data-tab="chat"]').first.click(timeout=2000)
                    return pg.locator('.chat-skill-btn').count() > 0

                def open3():
                    if not pg.locator('.chat-skills').count():
                        wait_until(open_chat3, timeout=60, step=0.5, msg='대화 탭')
                        pg.locator('.chat-skill-btn').first.click(); row.wait_for(timeout=10000)
                    btn = row.locator('.csm-agency')
                    if btn.get_attribute('aria-expanded') == 'true': btn.click(); pg.wait_for_timeout(150)
                    btn.click(); sec.wait_for(timeout=15000)

                def shot3(name, target=None):
                    (target or sec).evaluate('e => e.scrollIntoView({ block: "start" })'); pg.wait_for_timeout(150)
                    pg.locator('.chat-skills').screenshot(path=f'{OUT}/{name}')
                st3 = lambda: sec.locator('[data-testid="eval-status"]').inner_text().strip()
                open3()
                if who == 'admin':
                    wait_until(lambda: st3() == '실패', timeout=90, step=0.5, msg='자동 평가 시간 넘김 실패')
                    err = sec.locator('[data-testid="eval-error"]').inner_text()
                    ok('시간 넘김' in err and '다시 평가는 더 오래' in err and sec.locator('[data-testid="eval-run"]').inner_text() == '다시 평가', '실제 서버: 자동 평가 시간 넘김 → 실패 + [다시 평가]: ' + err)
                    shot3('40-real-failed.png')
                    seen = set()
                    sec.locator('[data-testid="eval-run"]').click()
                    def busy_done():
                        if not sec.count(): open3()
                        x = st3(); seen.add(x); return x == '끝남'
                    wait_until(busy_done, timeout=180, step=0.2, msg='다시 평가 → 끝남')
                    ok('끝남' in seen and sec.locator('[data-testid="eval-summary"]').count() == 1, f'[다시 평가]로 끝남(지나온 상태 {sorted(seen)})')
                    shot3('41-real-retry-done.png')
                    rv = sec.locator('[data-testid="eval-review"]'); rv.locator('summary').click()
                    rv.locator('[data-testid="eval-overall-ok"]').click()
                    rv.locator('[data-review-region="1"] button', has_text='맞음').click()
                    rv.locator('[data-review-region="1"] input').fill('관리자가 본 평가')
                    rv.locator('[data-testid="eval-review-save"]').click(); pg.wait_for_timeout(700)
                    ok(rv.locator('[data-testid="eval-review-save"]').is_disabled(), '관리자 평가 저장')
                else:
                    wait_until(lambda: sec.locator('[data-testid="eval-summary"]').count() == 1, timeout=30, step=0.5, msg='편집자 화면 결과')
                    rv = sec.locator('[data-testid="eval-review"]')
                    rv.locator('summary').click(); pg.wait_for_timeout(200)
                    ok(not sec.locator('[data-testid="eval-run"]').count() and not rv.locator('input').count() and not rv.locator('[data-testid="eval-review-save"]').count()
                       and '사용자 평가' in rv.locator('summary').inner_text() and '관리자가 본 평가' in rv.inner_text(), '실제 서버: 공용 skill 을 편집자가 보면 읽기 전용(다시 평가·입력·저장 없음)')
                    shot3('42-real-readonly.png')
                ctx.close()
            br.close()
    finally:
        stop(srv3)
    ok(not errors, f'콘솔 오류 없음 {errors[:5]}')
    bad = [m for c, m in results if not c]
    print(f'\n{len(results) - len(bad)}/{len(results)} 통과')
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
