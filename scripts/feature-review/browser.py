"""임시 문서 전용. Chrome headless shell 내부의 입력과 화면만 사용한다."""
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import sys
import time
from urllib.parse import quote, urlsplit
from playwright.sync_api import sync_playwright, expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from caret import id_hash

sys.stdout.reconfigure(encoding='utf8')
out, mode = Path(sys.argv[1]), sys.argv[2]
args = json.loads(sys.stdin.buffer.read().decode('utf8'))
start = time.monotonic()
base, did = args['base'], args['id']
rows, errors = [], []
plan = []
stream = (out / 'cases.jsonl').open('x', encoding='utf8')
clock = time.monotonic


def require(ok, msg):
    if not ok:
        raise AssertionError(msg)


def record(cid, fn):
    t = time.perf_counter()
    row = dict(id=cid)
    try:
        fn(row)
        row['status'] = 'pass'
    except Exception as err:
        row.update(status='fail', error=str(err).replace(args['token'], '[가림]')[:600])
    row['ms'] = round((time.perf_counter() - t) * 1000, 2)
    rows.append(row)
    stream.write(json.dumps(row, ensure_ascii=False) + '\n')
    stream.flush()
    if len(rows) % 50 == 0 or mode != '679':
        print(f'{len(rows)}/{len(plan)} {cid} {row["status"]} {row.get("error", "")[:100]}', flush=True)


def open_editor(pw):
    bins = sorted(Path(os.environ.get('LOCALAPPDATA', ''), 'ms-playwright').glob(
        'chromium_headless_shell-*/chrome-headless-shell-win64/chrome-headless-shell.exe'))
    chrome = os.environ.get('REVIEW_CHROME') or (str(bins[-1]) if bins else None)
    browser = pw.chromium.launch(executable_path=chrome, headless=True,
                                 args=['--num-raster-threads=1', '--renderer-process-limit=2'])
    ctx = browser.new_context(viewport=dict(width=1500, height=1000), device_scale_factor=1)
    ctx.route('**/*', lambda route: route.continue_() if route.request.url.startswith(base + '/') else route.abort())
    local = {'hwpx.token': args['token'], 'hwpx.view': 'detail'}
    if mode != 'ui':
        require(chrome and Path(chrome).name.lower() == 'chrome-headless-shell.exe', '전용 headless shell 필요')
        ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=base)
        local['hwpx.livePause:' + quote(args['user']) + ':' + quote(did)] = '1'
    ctx.add_init_script("try {for(const [k,v] of Object.entries(" + json.dumps(local) + ")) localStorage.setItem(k,v)}catch{}")
    page = ctx.new_page()
    page.set_default_timeout(7000)
    page.on('pageerror', lambda e: errors.append(str(e).replace(args['token'], '[가림]')[:240]))
    page.on('dialog', lambda d: d.accept())
    page.goto(f'{base}/#/doc/{did}')
    try:
        page.wait_for_function('(id) => window.__doc?.id === id && (window.__doc.editor?.ready || window.__doc.editor?.error)', arg=did, timeout=35000)
        require(not page.evaluate('window.__doc.editor.error'), '편집기 준비 오류')
        page.wait_for_function('() => window.__doc.s.loaded && !window.__doc.s.editor.locked && !window.__doc.s.editor.loading')
    except Exception:
        page.screenshot(path=str(out / 'open-error.png'), mask=[page.locator('input, code')])
        print('열기 상태', page.evaluate("() => ({login:!!document.querySelector('#login-token'), doc:!!window.__doc, ready:window.__doc?.editor?.ready, loaded:window.__doc?.s?.loaded})"))
        raise
    frame = next(f for f in page.frames if '/studio/' in f.url)
    frame.evaluate('() => window.rhwpCowork.ready')
    frame.evaluate('() => window.rhwpCowork.debug.settled()')
    urls = frame.evaluate("() => performance.getEntriesByType('resource').map(e=>e.name).filter(u=>u.includes('rhwp_bg') && u.includes('.wasm'))")
    require(urls and all(u.startswith(base + '/') for u in urls), '실제로 읽은 WASM 주소 누락')
    served = hashlib.sha256(ctx.request.get(urls[0]).body()).hexdigest()
    require(served == args['wasm'], '브라우저와 시험 빌드 WASM 불일치')
    (out / 'loaded.json').write_text(json.dumps(dict(version=browser.version, asset=urlsplit(urls[0]).path, wasm=served)), encoding='utf8')
    return browser, page, frame


def settle(frame):
    frame.evaluate('() => window.rhwpCowork.debug.settled()')


def code_view(frame, on):
    def showing():
        return frame.locator('button.tb-btn[data-cmd="view:ctrl-mark"]').first.get_attribute('aria-checked') == 'true'
    if showing() != on:
        if frame.locator('#command-ribbon').count():
            frame.locator('#ribbon-tab-view').click()
            frame.locator('#command-ribbon [data-cmd="view:ctrl-mark"]').first.click()
        else:
            frame.locator('button.tb-btn[data-cmd="view:ctrl-mark"]').first.click()
        settle(frame)
    require(showing() == on, '조판 부호 보기 상태 오류')


def position(page, frame, para, on):
    page.evaluate("() => document.querySelector('.editorhost iframe').focus()")
    page.keyboard.press('Escape')
    frame.evaluate("""([para,on])=>{const ih=rhwpStudio.plugins.deps.getInputHandler();
        ih.cursor.clearSelection(); ih.cursor.moveTo({sectionIndex:0,paragraphIndex:para,charOffset:0});
        if(on) ih.cursor.setCodeGap(0); ih.updateCaret(); ih.textarea.focus({preventScroll:true})}""", [para, on])
    settle(frame)


def ui(page, frame):
    menus = frame.evaluate('() => rhwpStudio.automation.getMenuModel()')
    cmds = frame.evaluate('() => rhwpStudio.automation.listCommands()')
    (out / 'studio.json').write_text(json.dumps(dict(menus=menus, commands=cmds), ensure_ascii=False, indent=2), encoding='utf8')
    scope = json.loads(Path(__file__).with_name('studio-scope.json').read_text(encoding='utf8'))
    tabs, top = scope['tabs'], scope['menus']
    plan.extend(['editor:open', 'studio:registry'] + ['menu:' + m for m in top] + ['panel:' + t for t in tabs]
                + ['view:ctrl-mark', 'live:immediate', 'live:undo', 'live:auto', 'live:auto-undo', 'narrow:editor', 'page:errors'])

    def ready(r):
        r['tabs'] = page.locator('.tabs button[data-tab]:visible').evaluate_all('(els)=>els.map(e=>e.dataset.tab)')
        r['menus'] = frame.locator('#menu-bar .menu-item:visible').evaluate_all('(els)=>els.map(e=>e.dataset.menu)')
        require(page.evaluate('window.__doc.s.editor.mode') == 'live', '실시간 편집이 아닙니다.')
        require(r['tabs'] == tabs and r['menus'] == top, '예정된 패널·상단 메뉴와 실제 목록이 다릅니다.')
        page.screenshot(path=str(out / 'editor.png'))

    def registry(r):
        ids = {v['id'] for v in cmds}
        r.update(commands=len(ids), menus=len(menus))
        r.update(missing=sorted(set(scope['commands']) - ids), added=sorted(ids - set(scope['commands'])))
        require(len(ids) == len(cmds) and not r['missing'] and not r['added'], '명령 누락·추가 또는 중복')
        require(all(any(v['menuId'] == m for v in menus) for m in top), '화면과 메뉴 모델 불일치')

    def menu(m, r):
        entry = frame.locator(f'#menu-bar .menu-item[data-menu="{m}"]').first
        title = entry.locator(':scope > .menu-title')
        dropdown = entry.locator(':scope > .menu-dropdown')
        # 다른 메뉴가 열려 있으면 포인터를 옮기는 것만으로 열린다. 다시 누르면 닫힌다.
        title.hover()
        if not dropdown.is_visible():
            title.click()
        try:
            expect(dropdown).to_be_visible()
            r['items'] = entry.locator('.md-item:visible').count()
            require(r['items'] > 0, '빈 메뉴')
            if m == 'edit':
                page.screenshot(path=str(out / 'menu.png'))
        finally:
            if dropdown.is_visible():
                title.click()
            expect(dropdown).to_be_hidden()

    def panel(t, r):
        btn = page.locator(f'.tabs button[data-tab="{t}"]:visible').first
        btn.click()
        expect(btn).to_have_attribute('aria-selected', 'true')
        expect(page.locator('.tabbody:visible').first).to_be_visible()
        require(page.evaluate('window.__doc.s.tab') == t, '패널 선택 불일치')

    def toggle(r):
        code_view(frame, True)
        code_view(frame, False)

    def save(r, text, immediate, undo):
        n = page.evaluate('window.__doc.s.live.pushes')
        if not undo:
            position(page, frame, 0, False)
            page.keyboard.type(text)
        else:
            page.keyboard.press('Control+z')
        settle(frame)
        wanted = '' if undo else text
        r['editor'] = frame.evaluate("() => rhwpCowork.debug.text('s0/p0')")
        require(r['editor'] == wanted, '편집기 반영 불일치 ' + repr(r['editor']))
        page.wait_for_function('(n)=>__doc.s.draft.dirty || __doc.s.live.pushes > n', arg=n)
        if immediate:
            page.evaluate('async()=>{await __doc.saveDraftNow()}')
        page.wait_for_function('(n)=>__doc.s.live.pushes>n && !__doc.s.draft.dirty && !__doc.s.live.pushing && !__doc.s.live.error', arg=n, timeout=15000)
        response = page.request.get(base + '/api/docs/' + did + '/paragraphs', headers={'Authorization': 'Bearer ' + args['token']})
        require(response.ok, '서버 문단 다시 읽기 실패')
        r['server'] = response.json()[0]['text']
        require(r['server'] == wanted, '서버 내용 불일치 ' + repr(r['server']))

    def narrow(r):
        page.set_viewport_size(dict(width=1024, height=760))
        expect(page.locator('.editorhost iframe:visible').first).to_be_visible()
        page.screenshot(path=str(out / 'narrow.png'))
        r['overflow'] = page.evaluate('document.documentElement.scrollWidth - innerWidth')
        require(r['overflow'] <= 1, '화면 가로 넘침')

    record('editor:open', ready)
    record('studio:registry', registry)
    for m in top:
        record('menu:' + m, lambda r: menu(m, r))
    for t in tabs:
        record('panel:' + t, lambda r: panel(t, r))
    record('view:ctrl-mark', toggle)
    record('live:immediate', lambda r: save(r, 'Z', True, False))
    record('live:undo', lambda r: save(r, '', True, True))
    record('live:auto', lambda r: save(r, 'K', False, False))
    record('live:auto-undo', lambda r: save(r, '', False, True))
    record('narrow:editor', narrow)
    record('page:errors', lambda r: require(not errors, str(errors[:3])))


def main():
    failure = None
    opened = None
    try:
        with sync_playwright() as pw:
            browser, page, frame = open_editor(pw)
            opened = clock()
            try:
                if mode == 'ui':
                    ui(page, frame)
                else:
                    from caret_browser import sweep
                    sweep(page, frame, mode, plan, record, errors, out)
            finally:
                browser.close()
    except Exception as e:
        failure = str(e).replace(args['token'], '[가림]')[:800]
    stream.close()
    counts = Counter(r['status'] for r in rows)
    ids = [r['id'] for r in rows]
    ok = bool(plan) and len(set(ids)) == len(plan) and sorted(ids) == sorted(plan)
    summary = dict(mode=mode, planned=len(plan), total=len(rows), counts=counts, complete=ok,
                   plannedSha=id_hash(plan), idSha=id_hash(ids), wallSeconds=round(clock() - start, 3),
                   openSeconds=round(opened - start, 3) if opened else None,
                   caseSeconds=round(sum(r['ms'] for r in rows) / 1000, 3),
                   comparisonSeconds=round(sum(r.get('compareMs', 0) for r in rows) / 1000, 6),
                   error=failure, pageErrors=errors[:5])
    if mode != 'ui':
        summary.update(changed=sum(r.get('changed') is True for r in rows),
            restored=sum(r.get('undo') == 'restored' for r in rows),
            drift=sum(r.get('gapRestored') is False for r in rows),
            mismatches=sum(r.get('matches') is False for r in rows))
    text = json.dumps(summary, ensure_ascii=False, indent=2)
    (out / 'summary.json').write_text(text, encoding='utf8')
    print(text, flush=True)
    return 2 if failure or not ok else 1 if counts['fail'] or errors else 0


if __name__ == '__main__':
    sys.exit(main())
