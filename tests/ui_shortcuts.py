# 목적: 단축키(가운데 단추 스크롤·개체 P/L/C·Ctrl+Q·Shift+Insert/Delete 등)와 두 번·세 번 누르기 선택이 실제 브라우저에서 한/글처럼 듣는지 지킨다
# 화면 시험(2026-12-29). 창이 있는 Chromium 으로 돌리므로 반드시 별도 데스크톱에서:
#   node scripts/test-run.mjs -- py -3.11 -I scripts/hidden-desktop.py --watch chrome.exe -- py -3.11 -I tests/ui_shortcuts.py
# 후보 편집기는 HWPX_COWORK_STUDIO_DIR. 서버는 임시 data·config(ui_codes.py 받침), AI 는 끔. 기대값 = 한/글 2022 실측
# (artifacts/editor-shortcuts-20261229/hangul/multiclick*.json).
import json, os, shutil, sys, tempfile, time, traceback, urllib.parse
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
os.environ['UI_CODES_PORT'] = os.environ.get('UI_SHORTCUTS_PORT', '8783')
import ui_codes as U  # noqa: E402
from playwright.sync_api import sync_playwright  # noqa: E402
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
OUT = os.environ.get('HWPX_TEST_OUT') or U.OUT
PIC = f'{U.ROOT}/tests/fixtures/clipboard_picture_effects.hwpx'
CHROME = '%USERPROFILE%/AppData/Local/ms-playwright/chromium-1223/chrome-win64/chrome.exe'   # 창이 있는 Chromium(가운데 단추 스크롤은 창이 있어야 돈다)
RESULTS = []


def check(cond, msg):
    RESULTS.append((bool(cond), msg)); print(('  ✓ ' if cond else '  ✗ ') + msg, flush=True); return bool(cond)


def ed(pg): return U.cw(pg, 'cw.debug.stats()').get('editor') or {}
def fr(pg): return U.active_studio(pg)
def off(pg): return pg.evaluate(f"() => {{ const r = {U.FRAME_JS}.getBoundingClientRect(); return {{ x: r.left, y: r.top }}; }}")
def top(pg): return fr(pg).evaluate("() => document.querySelector('#scroll-container').scrollTop")


def sel(pg):
    s = ed(pg).get('selection')
    if not s: return None
    k = lambda p: [p.get('cellParaIndex', p['paragraphIndex']) if 'parentParaIndex' in p else p['paragraphIndex'], p['charOffset']]
    return [k(s['start']), k(s['end'])]


def point(pg, ref, o, dx=3, dy=6):
    p = U.wait_until(lambda: U.cw(pg, 'cw.debug.pointFor(arg[0], arg[1])', [ref, o]), timeout=10, msg=f'pointFor({ref})'); f = off(pg)
    return p['x'] + f['x'] + dx, p['y'] + f['y'] + dy


def open_doc(pg, path, name):
    with open(path, 'rb') as f:
        did = U.rest('/api/docs', 'POST', f.read(), {'x-file-name': urllib.parse.quote(name), 'Content-Type': 'application/octet-stream'}, raw=True)['id']
    pg.goto(f'{U.BASE}/#/doc/{did}')
    pg.wait_for_function('(id) => !!(window.__doc && window.__doc.id === id && window.__doc.editor && window.__doc.editor.ready)', arg=did, timeout=120000)
    U.settle(pg); pg.wait_for_timeout(400)
    return did


def ime_key(cdp, code, jamo):
    """한글 입력 상태의 글쇠: keydown 229/Process 뒤에 조합 글자가 이어진다"""
    cdp.send('Input.dispatchKeyEvent', {'type': 'rawKeyDown', 'key': 'Process', 'code': code, 'windowsVirtualKeyCode': 229})
    cdp.send('Input.imeSetComposition', {'text': jamo, 'selectionStart': 1, 'selectionEnd': 1})
    cdp.send('Input.dispatchKeyEvent', {'type': 'keyUp', 'key': 'Process', 'code': code, 'windowsVirtualKeyCode': 229})


def composer(pg): return U.store(pg, "s.composer && { ref: s.composer.target?.ref, refs: s.composer.target?.refs, text: s.composer.target?.display, table: s.composer.target?.tableKey, kind: s.composer.kind }")
def close_composer(pg): pg.evaluate("() => window.__doc.d ? 0 : 0"); pg.keyboard.press('Escape'); pg.wait_for_timeout(150)


def run_case(name, fn):
    print(f'\n── {name}', flush=True)
    try: fn()
    except Exception as e:  # noqa: BLE001
        traceback.print_exc(file=sys.stdout); check(False, f'{name}: 예외 {e}')


def main():
    tmp = tempfile.mkdtemp(prefix='hwpx_shortcuts_'); srv = log = None; errors = []
    try:
        srv, log = U.start_server(tmp)
        with sync_playwright() as p:
            br = p.chromium.launch(executable_path=CHROME, headless=False, args=['--force-device-scale-factor=1'])   # 화면 배율이 100% 가 아니면 휠 자동 스크롤의 자리가 가짜 viewport 와 어긋난다(2026-12-30)
            ctx = br.new_context(viewport={'width': 1440, 'height': 960})
            ctx.add_init_script(f"try {{ localStorage.setItem('hwpx.token', {json.dumps(U.A['token'])}); }} catch (e) {{}}")
            pg = ctx.new_page(); cdp = ctx.new_cdp_session(pg)
            # 아직 내보내지 않은 원본 web/ 의 앱 코드로 볼 때(UI_WEB_SOURCE=1) — 판 폴더의 app.js 대신 원본을 준다
            if os.environ.get('UI_WEB_SOURCE') == '1': pg.route('**/app-*/app.js', lambda r: r.fulfill(path=f'{U.ROOT}/web/app.js', content_type='text/javascript; charset=utf-8'))
            pg.on('pageerror', lambda e: errors.append(str(e)))
            open_doc(pg, U.FIX, '단축키.hwpx')
            paras = U.store(pg, "s.paragraphs.map(x => ({ ref: x.ref, text: x.text, cell: !!x.cell }))")
            body = [x for x in paras if not x['cell'] and '/n' not in x['ref'] and len(x['text'].split(' ')) > 3]
            T = body[0]; n = int(T['ref'].split('/p')[1]); words = T['text'].split(' ')
            a = len(words[0]) + 1; b = a + len(words[1]) + 1; mid = a + max(1, len(words[1]) // 2)
            print('문단', T, '낱말', [a, b])

            def multi():
                x, y = point(pg, T['ref'], mid)
                pg.mouse.click(x, y); U.settle(pg); check(sel(pg) is None, '한 번 누르면 캐럿만'); pg.wait_for_timeout(600)
                pg.mouse.dblclick(x, y); U.settle(pg); check(sel(pg) == [[n, a], [n, b]], f'두 번 = 낱말 {sel(pg)}'); pg.wait_for_timeout(600)
                pg.screenshot(path=f'{OUT}/shortcuts_word.png')
                pg.mouse.click(x, y, click_count=3); U.settle(pg); check(sel(pg) == [[n, 0], [n + 1, 0]], f'세 번 = 문단 {sel(pg)}')
                pg.wait_for_timeout(250); pg.screenshot(path=f'{OUT}/shortcuts_paragraph.png')
                t = U.cw(pg, 'cw.getSelection()'); check((t.get('refs') or []) == [T['ref']], f"세 번 고른 문단의 AI·메모 대상은 그 문단 하나 {t.get('refs')}")
                pg.wait_for_timeout(600)
                x2, _ = point(pg, T['ref'], b + 1)
                pg.mouse.move(x, y); pg.mouse.down(); pg.mouse.up(); pg.mouse.down(click_count=2); pg.mouse.move(x2, y, steps=5); pg.wait_for_timeout(120); pg.mouse.up(click_count=2); U.settle(pg)
                c = b + len(words[2]) + 1
                check(sel(pg) == [[n, a], [n, min(c, len(T['text']))]], f'두 번 누른 채 끌기 = 낱말 단위 {sel(pg)}')
                pg.wait_for_timeout(600); left, _ = point(pg, T['ref'], 0, dx=-30)
                for k, want in ((1, '줄'), (2, '문단'), (3, '문서')):
                    pg.mouse.click(left, y, click_count=k); U.settle(pg); s = sel(pg); pg.wait_for_timeout(600)
                    good = s and (s[0][0] == n and s[0][1] == 0 and s[1] != [n, 0] if k == 1 else s == [[n, 0], [n + 1, 0]] if k == 2 else s[0] == [0, 0] and s[1][0] > n + 1)
                    check(good, f'왼쪽 여백 {k}번 = {want} {s}')
                cell = next((q for q in paras if q['cell'] and len(q['text']) > 1), None)
                if cell:
                    cx, cy = point(pg, cell['ref'], 0); w = cell['text'].split(' ')[0]
                    pg.mouse.dblclick(cx, cy); U.settle(pg); s = sel(pg); check(s and s[0][1] == 0 and s[1][1] >= len(w), f"칸 안 두 번 = 낱말 {s} {cell['text']!r}"); pg.wait_for_timeout(600)
            run_case('두 번·세 번 누르기', multi)

            def align():
                x, y = point(pg, T['ref'], mid); pg.mouse.click(x, y, click_count=3); U.settle(pg)
                pg.keyboard.press('Control+Shift+KeyM'); U.settle(pg)
                fr(pg).evaluate("() => 0")
                before = U.cw(pg, 'cw.debug.draftParas ? null : null')  # noqa: F841
                pg.keyboard.press('Alt+Shift+KeyC'); U.settle(pg); pg.wait_for_timeout(300)
                U.wait_until(lambda: not U.store(pg, 's.draft.dirty') and not U.store(pg, 's.draft.saving'), timeout=25, msg='저장')
                did = pg.evaluate('() => window.__doc.id'); xml = __import__('zipfile').ZipFile(__import__('io').BytesIO(U.rest(f'/api/docs/{did}/file?kind=export')))
                import re, xml.etree.ElementTree as ET
                sec = ET.fromstring(xml.read('Contents/section0.xml')); head = xml.read('Contents/header.xml').decode('utf-8')
                ids = [q.get('paraPrIDRef') for q in sec if q.tag.endswith('}p')][n:n + 2]
                al = [re.search(r'<hh:paraPr id="%s".*?<hh:align horizontal="(\w+)"' % i, head, re.S).group(1) for i in ids]
                check(al[0] == 'CENTER' and al[1] != 'CENTER', f'세 번 누르고 가운데 정렬 = 그 문단만 {al}')
                pg.keyboard.press('Control+KeyZ'); U.settle(pg)
            run_case('세 번 누른 뒤 문단 서식', align)

            def middle():
                x, y = point(pg, T['ref'], mid); pg.mouse.click(x, y); U.settle(pg); t0 = top(pg); c0 = ed(pg).get('caret')
                pg.mouse.move(700, 450); pg.mouse.click(700, 450, button='middle'); pg.wait_for_timeout(150); pg.mouse.move(700, 640, steps=6); pg.wait_for_timeout(900)
                t1 = top(pg); check(t1 > t0 + 40, f'가운데 단추를 누르고 아래로 움직이면 스크롤 {t0} → {t1}'); pg.screenshot(path=f'{OUT}/shortcuts_middle.png')
                pg.mouse.click(700, 640, button='middle'); pg.wait_for_timeout(250); t2 = top(pg); pg.wait_for_timeout(400)
                check(abs(top(pg) - t2) < 2, '다시 누르면 멈춤'); c1 = ed(pg).get('caret')
                check((c1['paragraphIndex'], c1['charOffset']) == (c0['paragraphIndex'], c0['charOffset']), '캐럿은 그대로')
                check(fr(pg).evaluate("() => document.activeElement?.tagName") == 'TEXTAREA', '글 입력 포커스 유지')
            run_case('가운데 단추 스크롤', middle)

            def middle_more():
                put = lambda v: (fr(pg).evaluate("(v) => { document.querySelector('#scroll-container').scrollTop = v; }", v), pg.wait_for_timeout(250))
                def hold(label, x, y, dy, start=1500):
                    put(start); pg.mouse.move(x, y); pg.mouse.down(button='middle'); pg.wait_for_timeout(120); pg.mouse.move(x, y + dy, steps=8); pg.wait_for_timeout(700)
                    t = top(pg); pg.mouse.up(button='middle'); pg.wait_for_timeout(200); t2 = top(pg); pg.wait_for_timeout(400)
                    check((t - start) * (1 if dy > 0 else -1) > 40, f'{label}: 누른 채 {"아래" if dy > 0 else "위"}로 끌면 스크롤 {start} → {t}'); check(abs(top(pg) - t2) < 2, f'{label}: 떼면 멈춤')
                hold('본문 위', 560, 450, 170); hold('본문 위', 560, 600, -170); hold('종이 밖 회색 영역', 70, 450, 170)
                pg.keyboard.press('Escape'); put(0)
            run_case('휠을 누른 채 끌기', middle_more)

            def ask():
                x, y = point(pg, T['ref'], mid); pg.mouse.dblclick(x, y); U.settle(pg); want = T['text'][a:b]; pg.wait_for_timeout(200)
                pg.keyboard.press('Control+KeyQ'); m = U.wait_until(lambda: composer(pg), timeout=5, msg='요청 창')
                check(m['ref'] == T['ref'] and m['text'] == want and m['kind'] == 'instruct', f'Ctrl+Q = AI에게 맡기기(고른 글) {m}'); pg.wait_for_timeout(300)
                pg.screenshot(path=f'{OUT}/shortcuts_ctrl_q.png')
                check(pg.evaluate("() => document.activeElement?.tagName") == 'TEXTAREA', '지시 칸에 포커스')
                close_composer(pg); U.wait_until(lambda: not composer(pg), timeout=5, msg='요청 창 닫힘'); pg.wait_for_timeout(500)
                pg.mouse.click(x, y); U.settle(pg); pg.keyboard.press('Control+KeyQ'); m = U.wait_until(lambda: composer(pg), timeout=5, msg='요청 창')
                check(m['ref'] == T['ref'] and m['text'] == T['text'], '고른 글이 없으면 캐럿 문단'); close_composer(pg); pg.wait_for_timeout(500)
                pg.mouse.click(x, y); U.settle(pg); cdp.send('Input.dispatchKeyEvent', {'type': 'rawKeyDown', 'key': 'ㅂ', 'code': 'KeyQ', 'windowsVirtualKeyCode': 81, 'modifiers': 2})
                check(bool(U.wait_until(lambda: composer(pg), timeout=5, msg='요청 창')), '한글 입력 상태의 Ctrl+Q'); close_composer(pg)
                for key, code, vk in (('d', 'KeyD', 68), ('ㅇ', 'KeyD', 68)):
                    pg.wait_for_timeout(500); pg.mouse.dblclick(x, y); U.settle(pg)
                    cdp.send('Input.dispatchKeyEvent', {'type': 'rawKeyDown', 'key': key, 'code': code, 'windowsVirtualKeyCode': vk, 'modifiers': 2}); m = U.wait_until(lambda: composer(pg), timeout=5, msg='요청 창')
                    check(m['ref'] == T['ref'] and m['text'] == want, f'Ctrl+D({key}) = AI에게 맡기기(고른 글)'); close_composer(pg); U.wait_until(lambda: not composer(pg), timeout=5, msg='닫힘')
                pg.wait_for_timeout(500); pg.mouse.dblclick(x, y); U.settle(pg); pg.get_by_role('tab', name='대화').first.click(); pg.wait_for_timeout(300)
                pg.evaluate("() => document.activeElement?.blur()"); pg.keyboard.press('Control+KeyD'); m = U.wait_until(lambda: composer(pg), timeout=5, msg='요청 창')
                check(m['ref'] == T['ref'] and m['text'] == want, '편집기 밖(오른쪽 창)에서도 Ctrl+D = 고른 글 맡기기'); close_composer(pg); U.wait_until(lambda: not composer(pg), timeout=5, msg='닫힘')
                pg.wait_for_timeout(500); pg.mouse.click(x, y); U.settle(pg); pg.keyboard.down('Control'); pg.keyboard.press('KeyK'); pg.keyboard.press('KeyD'); pg.keyboard.up('Control'); pg.wait_for_timeout(300)
                check(not composer(pg), 'Ctrl 을 누른 채 K,D(날짜 글)는 그대로 겹글쇠'); pg.keyboard.press('Control+KeyZ'); U.settle(pg); pg.wait_for_timeout(300)
                pg.mouse.click(x, y, button='right'); pg.wait_for_timeout(250); menu = fr(pg).locator('.context-menu').first.inner_text()
                check('Ctrl+D' in menu, '우클릭 메뉴에 Ctrl+D 표시'); pg.screenshot(path=f'{OUT}/shortcuts_menu.png'); pg.keyboard.press('Escape')
            run_case('Ctrl+Q', ask)

            def legacy():
                x, y = point(pg, T['ref'], mid); pg.mouse.dblclick(x, y); U.settle(pg); s = sel(pg); w = T['text'][a:b]
                fr(pg).evaluate("() => { window.__ev = []; for (const t of ['cut', 'paste']) document.addEventListener(t, (e) => { window.__ev.push(t); e.preventDefault(); e.stopImmediatePropagation(); }, { capture: true, once: true }); }")
                pg.keyboard.press('Shift+Delete'); pg.wait_for_timeout(120); pg.keyboard.press('Shift+Insert'); pg.wait_for_timeout(120)
                check(fr(pg).evaluate('() => window.__ev') == ['cut', 'paste'], f"Shift+Delete·Shift+Insert = 오려 두기·붙이기 이벤트 {fr(pg).evaluate('() => window.__ev')} ({w!r})")
                check(sel(pg) == s, '이벤트가 처리하기 전에는 글이 그대로(지우기·삽입 전환이 끼어들지 않음)')
            run_case('Shift+Delete · Shift+Insert', legacy)

            def picture():
                open_doc(pg, PIC, '그림.hwpx'); f = off(pg); hit = None
                for yy in range(260, 900, 40):
                    for xx in range(420, 1000, 60):
                        pg.mouse.click(xx, yy); pg.wait_for_timeout(60)
                        if ed(pg).get('pictureObject'): hit = (xx, yy); break
                    if hit: break
                pg.screenshot(path=f'{OUT}/shortcuts_pic.png'); print('그림', hit, flush=True)
                assert hit, '그림을 찾지 못함'
                dlg = fr(pg).locator('.modal-overlay'); tab = fr(pg).locator('.modal-overlay .active')
                text0 = U.store(pg, "s.paragraphs.map(x => x.text).join('|')")
                def pick():
                    pg.wait_for_timeout(600)
                    if not ed(pg).get('pictureObject'): pg.mouse.click(*hit); U.settle(pg); pg.wait_for_timeout(100)
                    assert ed(pg).get('pictureObject'), '그림 선택'
                def shut():
                    pg.keyboard.press('Escape'); dlg.first.wait_for(state='hidden', timeout=3000)
                for label, press in (('영문 P', lambda: pg.keyboard.press('KeyP')), ('한글 상태 P', lambda: ime_key(cdp, 'KeyP', 'ㅔ')), ('한글 상태 L(선)', lambda: ime_key(cdp, 'KeyL', 'ㅣ'))):
                    pick(); press(); pg.wait_for_timeout(400)
                    vis = dlg.count() > 0 and dlg.first.is_visible(); check(vis, f'그림 선택 + {label} = 개체 속성 창 {[t for t in tab.all_inner_texts()][:2]}')
                    pg.screenshot(path=f"{OUT}/shortcuts_pic_{label.replace(' ', '_')}.png")
                    if vis:
                        shut(); pg.wait_for_timeout(100)
                        check(fr(pg).evaluate("() => document.activeElement?.tagName") == 'TEXTAREA', '창을 닫으면 포커스가 문서로 돌아온다(다음 단축키가 바로 듣는다)')
                pick(); st = top(pg); pg.mouse.move(*hit); pg.mouse.click(*hit, button='middle'); pg.wait_for_timeout(120); pg.mouse.move(hit[0], hit[1] + 200, steps=6); pg.wait_for_timeout(700); en = top(pg); pg.mouse.click(hit[0], hit[1] + 200, button='middle'); pg.wait_for_timeout(250)
                check(en > st + 40 and ed(pg).get('pictureObject'), f'고른 그림 위에서 휠을 눌러도 스크롤되고 그림 선택은 그대로 {st} → {en}')
                fr(pg).evaluate("() => { document.querySelector('#scroll-container').scrollTop = 0; }"); pg.wait_for_timeout(300)
                U.settle(pg); pg.wait_for_timeout(500)
                check(U.store(pg, "s.paragraphs.map(x => x.text).join('|')") == text0 and not U.store(pg, 's.draft.dirty'), '문서에 ㅔ·p 글자가 들어가지 않음')
                pick(); pg.keyboard.press('Control+KeyQ'); m = U.wait_until(lambda: composer(pg), timeout=5, msg='요청 창')
                check(bool(m['ref']), f'그림 선택 + Ctrl+Q = 그 문단으로 맡기기 {m}'); pg.wait_for_timeout(200); pg.screenshot(path=f'{OUT}/shortcuts_pic_ctrl_q.png')
            run_case('그림을 고른 상태', picture)
            br.close()
        check(not errors, f'페이지 오류 없음 {errors[:3]}')
    finally:
        if srv: srv.terminate(); srv.wait(timeout=15)
        if log: log.close()
        shutil.rmtree(tmp, ignore_errors=True)
    bad = [m for c, m in RESULTS if not c]; print(f'\n{len(RESULTS) - len(bad)}/{len(RESULTS)} 통과'); return 1 if bad else 0


if __name__ == '__main__': sys.exit(main())
