# [hwpx-cowork] 2026-12-22 자료 고르기·채울 곳 화면 시험(web/fill-places.js — 요청 창·대화 탭·Word 요청 칸·요청 카드).
# 임시 서버(tests/helpers/fill-places-ui-server.mjs — 빈 포트·임시 data·모의 AI). 실행: python -I tests/ui_fill_places.py [--shots <폴더>]
import json, os, re, subprocess, sys, time
from playwright.sync_api import sync_playwright
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
ROOT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')).replace('\\', '/')
sys.path.insert(0, ROOT + '/tests/helpers')
import ui_center  # noqa: E402
OUT = sys.argv[sys.argv.index('--shots') + 1] if '--shots' in sys.argv else f'{ROOT}/tests/out/ui_fill_places'
os.makedirs(OUT, exist_ok=True)
CHROME = '%USERPROFILE%/AppData/Local/ms-playwright/chromium_headless_shell-1223/chrome-headless-shell-win64/chrome-headless-shell.exe'
res = []
# 자리 이름의 글이 제 칸 안에 있고 뒤 표시(몇 곳·반영 전)와 겹치지 않는가
APART = """l => [...l.querySelectorAll('.fp-item')].every(b => { const r = document.createRange(); r.selectNodeContents(b.querySelector('.fp-text')); const t = r.getBoundingClientRect(); return [...b.querySelectorAll('.fp-n, .fp-wait')].every(x => x.getBoundingClientRect().left >= t.right - .5) && t.right <= b.getBoundingClientRect().right; })"""


def ok(c, m):
    res.append(bool(c)); print(('PASS ' if c else 'FAIL ') + m, flush=True)


def flow(pw, w, h, tag, scale=1):
    p = subprocess.Popen(['node', 'tests/helpers/fill-places-ui-server.mjs'], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding='utf-8')
    b = None
    try:
        info = json.loads(p.stdout.readline()); base = info['base']
        def work():
            p.stdin.write('work\n'); p.stdin.flush(); return json.loads(p.stdout.readline())
        b = pw.chromium.launch(executable_path=CHROME); cx = b.new_context(viewport={'width': w, 'height': h}, device_scale_factor=scale, has_touch=w < 600)
        pg = cx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        asked = []; pg.on('request', lambda r: asked.append(r.url) if '/fill-places' in r.url else None)
        shot = lambda n: pg.screenshot(path=f'{OUT}/{tag}-{n}.png')
        pg.goto(f"{base}/?teaser=0#/t/{info['tokens']['a']}"); pg.wait_for_timeout(1500)
        pg.goto(f"{base}/#/doc/{info['doc']}"); pg.wait_for_selector('.office-document iframe', timeout=30000); pg.wait_for_timeout(4000)
        def tab(name):
            t = pg.locator('.office-document:not(.parked)').get_by_role('tab', name=name)
            if not t.count() or not t.first.is_visible():
                for s in ['[data-testid="panel-toggle"]', '.panel-toggle', 'button[title*="AI 작업"]']:
                    if pg.locator(s).count() and pg.locator(s).first.is_visible(): pg.locator(s).first.click(); pg.wait_for_timeout(500); break
            t.first.click(); pg.wait_for_timeout(400)
        shot('0-open')
        tab(re.compile('AI 작업'))
        f = pg.locator('[data-testid="cmp-facts"]'); ok(f.is_visible(), f'{tag} 요청 창에 자료 고르기'); ok(f.input_value() == '', f'{tag} 처음은 자동')
        ta = pg.locator('.composer textarea.cmp-instr'); before = ta.bounding_box()['width']
        ta.fill('가상 사업 안내문을 써 줘'); shot('1-compose')
        pg.locator('.composer .chip.k[data-kind="polish"]').click(); ok(pg.locator('[data-testid="cmp-facts"]').count() == 0, f'{tag} 다듬기에는 없음')
        pg.locator('.composer .chip.k[data-kind="ask"]').click(); f.select_option('blank'); shot('2-picked')
        att = pg.locator('.composer .cmp-attach').bounding_box(); fb = f.bounding_box()
        ok(fb['x'] + fb['width'] <= att['x'] + att['width'] + 1 and ta.bounding_box()['width'] == before, f"{tag} 칸을 넘지 않고 입력 칸 폭 그대로 ({fb['width']:.0f}×{fb['height']:.0f})")
        if scale == 3:
            for loc, n in [(f, 'pick')]: m = ui_center.measure(pg, loc, out_dir=OUT, name=f'{tag}-{n}'); print('  ', ui_center.report(m))
        pg.locator('.composer .cmp-send').click(); pg.wait_for_timeout(1200)
        got = work(); ok(got.get('facts') == 'blank' and got.get('todo'), f'{tag} 고른 자료가 AI 요청 내용까지: {got}')
        card = pg.locator(f".card.req[data-rid=\"{got['rid']}\"]"); card.locator('[data-testid="facts-tag"]').wait_for(timeout=15000)
        ok('자료 비워 두기' in card.locator('[data-testid="facts-tag"]').inner_text(), f'{tag} 카드 칩')
        fp = card.locator('[data-testid="fill-places"] .fp-btn'); fp.wait_for(timeout=15000); card.scroll_into_view_if_needed()
        ok(fp.inner_text().strip() == '채울 곳 8', f'{tag} 반영 전에도 셈: {fp.inner_text()}')
        fp.click(); shot('3-pending'); ok(card.locator('.fp-wait').count() == card.locator('.fp-item').count() > 0, f'{tag} 반영 전 표시')
        ok(card.locator('.fp-list').evaluate(APART), f'{tag} 자리 이름과 표시가 겹치지 않음')
        if scale == 3:
            for loc, n in [(fp, 'btn'), (card.locator('[data-testid="facts-tag"]'), 'tag')]:
                m = ui_center.measure(pg, loc, out_dir=OUT, name=f'{tag}-{n}'); print('  ', ui_center.report(m)); ok(ui_center.centered(m), f'{tag} {n} 가운데')
        card.locator('.ra-adopt').click(); pg.wait_for_timeout(5000)
        for _ in range(40):
            if card.locator('.fp-wait').count() == 0 and card.locator('.fp-item').count(): break
            pg.wait_for_timeout(250)
        texts = card.locator('.fp-item').all_inner_texts(); print('  ', [x.replace('\n', ' ') for x in texts]); ok(card.locator('.fp-wait').count() == 0 and any('담당자' in x for x in texts), f'{tag} 반영 뒤 문서 자리'); card.locator('.fp-list').scroll_into_view_if_needed(); shot('4-applied')
        it = card.locator('.fp-item').filter(has_text='[[접수 마감일]]').first; wide = card.locator('.fp-list').evaluate('e => e.scrollWidth <= e.clientWidth'); ok(wide, f'{tag} 긴 자리 이름도 옆으로 넘치지 않음')
        frame = next((x for x in pg.frames if 'studio' in x.url or '/editor' in x.url), pg.frames[-1])
        pos = lambda: frame.evaluate("() => Math.max(0, ...[...document.querySelectorAll('*')].map(e => e.scrollTop))")
        y0 = pos(); it.click(); pg.wait_for_timeout(1800); y1 = pos(); shot('5-go'); ok(y1 != y0, f'{tag} 누르면 그 자리로 ({y0:.0f} → {y1:.0f})')
        # 사람이 채우면 사라진다 — 문서에서 바로(서버 제안 반영 = 다른 창의 사람)
        n0 = len(asked)
        pg.evaluate("""async ([base, tok, id]) => { const h = { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }; const v = await (await fetch(`${base}/api/docs/${id}/fill-places`, { headers: h })).json();
          const row = Object.values(v.requests)[0].items.find((x) => x.text === '[[총사업비]]'); await fetch(`${base}/api/docs/${id}/proposals`, { method: 'POST', headers: h, body: JSON.stringify({ type: 'replace', ref: row.refs[0], find: '[[총사업비]]', replace: '1억 원', applyNow: true }) }); }""", [base, info['tokens']['a'], info['doc']])
        try: card.locator('.fp-btn', has_text='채울 곳 7').wait_for(timeout=9000); ok(True, f'{tag} 채우면 줄어듦')
        except Exception: ok(False, f"{tag} 채우면 줄어듦: {card.locator('.fp-btn').inner_text()}")
        print('   새로 물은 수', len(asked) - n0, '· 모두', len(asked))
        # 대화 탭
        tab(re.compile('대화')); c = pg.locator('[data-testid="chat-facts"]'); c.wait_for(timeout=10000); shot('6-chat')
        pg.locator('.chat-modes [data-mode="ask"]').click(); ok(pg.locator('[data-testid="chat-facts"]').count() == 0, f'{tag} 질문에는 없음'); pg.locator('.chat-modes [data-mode="edit"]').click()
        c.select_option('given'); cb = c.bounding_box(); ok(cb['x'] >= 0 and cb['x'] + cb['width'] <= w, f"{tag} 대화 칸 안 ({cb['width']:.0f}×{cb['height']:.0f})")
        if scale == 3: print('  ', ui_center.report(ui_center.measure(pg, c, out_dir=OUT, name=f'{tag}-chatpick')))
        pg.locator('.chat-input').fill('안내문을 한 번 더 써 줘'); shot('7-chat-picked'); pg.locator('.chat-send').click(); pg.wait_for_timeout(1500)
        g2 = work(); ok(g2.get('facts') == 'given', f'{tag} 대화에서 고른 자료: {g2}'); ok(c.input_value() == '', f'{tag} 보낸 뒤 자동으로')
        turn = pg.locator('.ct').last; turn.locator('[data-testid="fill-places"] .fp-btn').wait_for(timeout=15000); ok('자료 첨부·문서만' in turn.inner_text(), f'{tag} 대화 차례 칩'); turn.locator('.fp-btn').click(); turn.scroll_into_view_if_needed(); shot('8-chat-done')
        ok(turn.locator('.fp-item').count() > 0 and turn.locator('.fp-list').evaluate(APART), f'{tag} 대화 차례의 채울 곳(겹침 없음)')
        if info['word']:
            pg.goto(f"{base}/#/doc/{info['word']}"); pg.wait_for_timeout(3500); g = pg.locator('[data-testid="gof-facts"]')
            if g.count() and g.first.is_visible():
                g.first.select_option('web'); pg.locator('[data-testid="gof-text"]').fill('안내문을 써 줘'); shot('9-word'); pg.locator('[data-testid="gof-send"]').click(); pg.wait_for_timeout(1800)
                ok('자료 웹에서 찾기' in pg.locator('[data-testid="gof-request"]').first.inner_text(), f'{tag} Word 카드 칩'); shot('9-word-sent')
            else: shot('9-word'); print('   (Word 화면에서 칸을 찾지 못함 — 미확인)', pg.url)
        # 튜토리얼 연습 문서 — 문서 정보에 표지만 얹어 같은 문서를 새로 연다(고르기도 목록도 없음)
        for mark in ['tutorial', 'tutorialSession', 'tutorialOwnAi']:
            t = cx.new_page()
            def add(route):
                r = route.fetch(); j = r.json(); j[mark] = True; route.fulfill(response=r, json=j)
            t.route(re.compile(r'/api/docs/' + info['doc'] + r'(\?.*)?$'), add)
            t.goto(f"{base}/?teaser=0#/t/{info['tokens']['a']}"); t.wait_for_timeout(1200)
            t.goto(f"{base}/#/doc/{info['doc']}"); t.get_by_role('tab', name=re.compile('AI 작업')).first.click(timeout=30000); t.wait_for_selector('.composer textarea.cmp-instr', timeout=30000); t.locator('.card.req').first.wait_for(timeout=15000); t.wait_for_timeout(1500)
            ok(t.locator('.card.req .ra-btns').count() > 0 and t.locator('.facts-pick').count() == 0 and t.locator('[data-testid="fill-places"]').count() == 0, f'{tag} 튜토리얼({mark})에는 없음'); t.close()
        ok(not errs, f'{tag} 화면 오류 없음 {errs[:2]}')
    except Exception as e:  # noqa: BLE001
        ok(False, f'{tag} 멈춤: {str(e)[:600]}')
        try: cx.pages[-1].screenshot(path=f'{OUT}/{tag}-stop.png')
        except Exception: pass
    finally:
        if b: b.close()
        try: p.stdin.close(); p.wait(timeout=20)
        except Exception: p.kill()


with sync_playwright() as pw:
    which = sys.argv[sys.argv.index('--only') + 1] if '--only' in sys.argv else 'pc,phone,x3'
    if 'pc' in which: flow(pw, 1480, 900, 'pc')
    if 'phone' in which: flow(pw, 390, 844, 'phone')
    if 'x3' in which: flow(pw, 1480, 900, 'x3', 3)
print(f'{sum(res)}/{len(res)}'); sys.exit(0 if all(res) else 1)
