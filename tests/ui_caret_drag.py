"""임시 서버의 실제 편집기에서 첫 줄 클릭, 부호 드래그, 삭제와 되돌리기를 확인한다."""
import argparse
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile

from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
import ui_studio as ui


def mark_box(page, para, label=None, page_number=0, offset=None, cell_path=None):
    frame = ui.editor_frame(page)
    box = frame.evaluate("""async ([para, label, page, offset, cellPath]) => {
      const deps = window.rhwpStudio.plugins.deps;
      const wasm = deps.wasm, ih = deps.getInputHandler();
      function find(n) {
        if (n.type === 'TextRun' && n.pi === para && n.text === label) return n.bbox;
        for (const child of n.children || []) { const b = find(child); if (b) return b; }
      }
      let b;
      if (cellPath) b = wasm.getCursorRectByPath(0, para, JSON.stringify(cellPath), offset);
      else if (offset !== null) b = wasm.getCursorRect(0, para, offset);
      else b = find(JSON.parse(wasm.doc.getPageRenderTree(page)));
      if (!b) throw new Error('쪽에서 표지/글자를 찾지 못했습니다. ' + label);
      if (offset !== null && b.pageIndex !== page) throw new Error('다른 쪽에 캐럿이 있습니다');
      const sc = ih.container.querySelector('#scroll-content');
      const zoom = ih.viewportManager.getZoom();
      const left = ih.virtualScroll.getPageLeftResolved(page, sc.clientWidth) + b.x * zoom;
      const top = ih.virtualScroll.getPageOffset(page) + b.y * zoom;
      ih.container.scrollTop = Math.max(0, top - ih.container.clientHeight / 2);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const rect = sc.getBoundingClientRect();
      return [rect.left + left, rect.top + top + (b.h ?? b.height) * zoom / 2, (b.w ?? 1) * zoom];
    }""", [para, label, page_number, offset, cell_path])
    origin = ui.frame_offset(page)
    return box[0] + origin['x'], box[1] + origin['y'], box[2]


def state(page):
    return ui.editor_frame(page).evaluate("""() => {
      const deps = window.rhwpStudio.plugins.deps;
      const ih = deps.getInputHandler(), pos = ih.cursor.getPosition();
      const range = ih.cursor.getCodeGapSelection();
      const gap = deps.wasm.getCodeGap({sec:0, para:0}, 0);
      return { selection: range && [range.first, range.last], offset: pos.charOffset,
        caretGap: ih.cursor.currentCodeGap(), marks: gap.codes.map(c => c.kind),
        text: deps.wasm.doc.getTextRange(0, 0, 0, deps.wasm.doc.getParagraphLength(0, 0)) };
    }""")


def show_codes(page, on):
    frame = ui.editor_frame(page)
    button = frame.locator('button.tb-btn[data-cmd="view:ctrl-mark"]').first
    if (button.get_attribute('aria-checked') == 'true') != on:
        if frame.locator('#command-ribbon').count():
            frame.locator('#ribbon-tab-view').click()
            frame.locator('#command-ribbon [data-cmd="view:ctrl-mark"]').first.click()
        else:
            button.click()
        ui.settle(page)
    assert (button.get_attribute('aria-checked') == 'true') == on


def exercise(page, evidence):
    frame = ui.editor_frame(page)
    dialog = frame.locator('[role="alertdialog"]:visible, [role="dialog"]:visible, .modal-overlay .dialog-wrap:visible')
    def caret_rect():
        return frame.locator('.caret').first.evaluate(
            'e => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; }')

    show_codes(page, False)
    x, y, width = mark_box(page, 0, '1')
    page.mouse.click(x + width * 0.1, y)
    page.keyboard.press('Backspace')
    ui.settle(page)
    assert not dialog.count() and state(page)['marks'] == ['pageNum', 'header']
    show_codes(page, True)
    x, y, _ = mark_box(page, 0, '[쪽 번호 위치]')
    page.mouse.click(x - 3, y)
    page.keyboard.press('Backspace')
    ui.settle(page)
    assert not dialog.count() and state(page)['caretGap'] == 0, state(page)
    x, y, width = mark_box(page, 0, '1')
    page.mouse.click(x + width * 0.1, y)
    page.keyboard.press('Backspace')
    dialog.filter(has_text='머리말').first.wait_for()
    if evidence:
        page.screenshot(path=evidence / 'header-dialog.png')
    page.keyboard.press('n')
    ui.settle(page)
    assert not dialog.count()

    for mark, fraction in [('[쪽 번호 위치]', 0.1), ('[머리말(양쪽)]', 0.1), ('1', 0.1), ('1', 0.8)]:
        for key in ('Backspace', 'Delete'):
            x, y, width = mark_box(page, 0, mark)
            page.mouse.click(x + width * fraction, y)
            before = state(page)
            wanted_offset = 1 if mark == '1' and fraction > 0.5 else 0
            assert before['offset'] == wanted_offset, (mark, fraction, width, wanted_offset, before)
            page.keyboard.type('X')
            ui.settle(page)
            assert state(page)['text'] == ('1X' if before['offset'] == 1 else 'X1')
            if key == 'Delete':
                page.keyboard.press('ArrowLeft')
            page.keyboard.press(key)
            ui.settle(page)
            restored = state(page)
            if evidence and mark == '[머리말(양쪽)]' and key == 'Backspace':
                page.screenshot(path=evidence / 'after-backspace.png', animations='disabled', caret='initial')
            assert not dialog.count() and restored == before, (mark, fraction, key, before, restored)
            x, y, width = mark_box(page, 0, mark)
            origin = ui.frame_offset(page)
            left, top, _, height = caret_rect()
            edge = x + (width if wanted_offset else 0) - origin['x']
            assert abs(left - edge) <= 1 and top - 1 <= y - origin['y'] <= top + height + 1, (
                mark, fraction, key, edge, y - origin['y'], left, top, height)

    x, y, width = mark_box(page, 0, '1')
    page.mouse.click(x + width * 0.8, y)
    page.keyboard.press('Backspace')
    ui.settle(page)
    s = state(page)
    assert not dialog.count() and s['text'] == '' and s['marks'] == ['pageNum', 'header'], s
    page.keyboard.press('Control+z')
    ui.settle(page)
    assert state(page)['text'] == '1'

    for reverse in (False, True):
        x, y, width = mark_box(page, 0, '[머리말(양쪽)]')
        left, right = x + width * 0.18, x + width * 0.82
        start, end = (right, left) if reverse else (left, right)
        page.mouse.move(start, y)
        page.mouse.down()
        page.mouse.move(end, y, steps=3)
        frame.evaluate('() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
        held = state(page)['selection']
        page.mouse.up()
        ui.settle(page)
        released = state(page)['selection']
        if evidence:
            page.screenshot(path=evidence / ('drag-left.png' if reverse else 'drag-right.png'))
        assert held == released == [1, 2], f'머리말 드래그 {reverse=}, 누른 채 {held}, 버튼 놓은 뒤 {released}'
        page.keyboard.press('Delete')
        ui.settle(page)
        s = state(page)
        assert not dialog.count() and s['marks'] == ['pageNum'] and s['text'] == '1', s
        page.keyboard.press('Control+z')
        ui.settle(page)
        assert state(page)['marks'] == ['pageNum', 'header']
        page.keyboard.press('Escape')


def exercise_pages(page, evidence):
    frame = ui.editor_frame(page)

    def text(para):
        return frame.evaluate("""para => {
          const w = window.rhwpStudio.plugins.deps.wasm;
          return w.doc.getTextRange(0, para, 0, w.doc.getParagraphLength(0, para));
        }""", para)

    for para, number in [(1, 0), (3, 1)]:
        x, y, _ = mark_box(page, para, page_number=number, offset=0)
        page.mouse.click(x + 3, y)
        ui.settle(page)
        pos = frame.evaluate("() => window.rhwpStudio.plugins.deps.getInputHandler().cursor.getPosition()")
        if evidence:
            page.screenshot(path=evidence / f'empty-{para}.png')
        assert pos['paragraphIndex'] == para and pos.get('parentParaIndex') is None, (para, pos, x, y)
        page.keyboard.type('X')
        ui.settle(page)
        assert text(para) == 'X', f'빈 문단 {para}, {text(para)!r}'
        page.keyboard.press('Backspace')
        ui.settle(page)
        assert text(para) == ''
    # 넓은 탭 안쪽을 누른 뒤 문서의 어느 쪽에 글이 들어가는지 확인한다.
    for fraction, expected in [(0.25, 'AX\tB'), (0.75, 'A\tXB')]:
        a, y, _ = mark_box(page, 4, page_number=1, offset=1)
        b, _, _ = mark_box(page, 4, page_number=1, offset=2)
        page.mouse.click(a + (b - a) * fraction, y)
        page.keyboard.type('X')
        ui.settle(page)
        assert text(4) == expected, text(4)
        page.keyboard.press('Backspace')
        ui.settle(page)
        assert text(4) == 'A\tB'
    original = text(6)
    # 두 끝을 같은 스크롤 원점에서 잰다. 두 번째 위치로 스크롤한 뒤 첫 좌표를 다시 환산한다.
    first = mark_box(page, 6, page_number=2, offset=2)
    scroll = '() => window.rhwpStudio.plugins.deps.getInputHandler().container.scrollTop'
    old_top = frame.evaluate(scroll)
    end = mark_box(page, 6, page_number=2, offset=len(original) - 2)
    start_y = first[1] + old_top - frame.evaluate(scroll)
    assert end[1] > start_y, '여러 줄 선택 시험지'
    page.mouse.move(first[0], start_y)
    page.mouse.down()
    page.mouse.move(end[0], end[1], steps=4)
    page.mouse.up()
    if evidence:
        page.screenshot(path=evidence / 'multiline.png')
    page.keyboard.type('Z')
    ui.settle(page)
    assert text(6) == original[:2] + 'Z' + original[-2:], text(6)


def exercise_cell(page, evidence):
    show_codes(page, True)
    frame = ui.editor_frame(page)
    desc = """() => {
      const w = window.rhwpStudio.plugins.deps.wasm;
      const path = [{controlIndex:0, cellIndex:0, cellParaIndex:0}];
      return [w.getCodeGap({sec:0, para:1, cellPath:path}, 2).codes.map(c=>c.kind),
        w.doc.getTextInCellByPath(0, 1, JSON.stringify(path), 0, 4)];
    }"""
    x, y, width = mark_box(page, 0, '[책갈피]')
    page.mouse.move(x + width * 0.2, y)
    page.mouse.down()
    page.mouse.move(x + width * 0.75, y, steps=4)
    page.mouse.up()
    ui.settle(page)
    assert state(page)['selection'] == [0, 1], state(page)
    if evidence:
        page.screenshot(path=evidence / 'cell-drag.png')
    page.keyboard.press('Delete')
    ui.settle(page)
    assert frame.evaluate(desc) == [[], '가나다라']
    page.keyboard.press('Control+z')
    ui.settle(page)
    assert frame.evaluate(desc) == [['bookmark'], '가나다라']


def exercise_nested(page, evidence):
    frame = ui.editor_frame(page)
    position = """() => {
      const c = window.rhwpStudio.plugins.deps.getInputHandler().cursor;
      const ids = p => (p.cellPath || []).map(step => step.cellIndex);
      const sel = c.getSelection();
      return { focus: ids(c.getPosition()), anchor: sel && ids(sel.anchor),
        block: c.isInCellSelectionMode(), range: c.getSelectedCellRange() };
    }"""
    points = []
    for index in (0, 1):
        path = [dict(controlIndex=0, cellIndex=i, cellParaIndex=0) for i in (0, index)]
        x, y, _ = mark_box(page, 2, offset=0, cell_path=path)
        points.append((x + 2, y))
    page.mouse.move(*points[0])
    page.mouse.down()
    assert frame.evaluate(position)['focus'] == [0, 0]
    page.mouse.move(*points[1], steps=4)
    page.mouse.up()
    ui.settle(page)
    result = frame.evaluate(position)
    if evidence:
        page.screenshot(path=evidence / 'nested-drag.png')
    if result['block']:
        cells = result['range']
        assert cells and cells['startCol'] == 0 and cells['endCol'] == 1, result
    else:
        assert result['focus'] == [0, 0] and result['anchor'] in (None, [0, 0]), result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--headed', action='store_true')
    ap.add_argument('--width', type=int, default=1440)
    ap.add_argument('--screens', type=Path)
    ap.add_argument('--first-line-fixture', type=Path, help='[쪽 번호 위치][머리말]1 표 구조의 별도 문서 사본')
    args = ap.parse_args()
    if args.screens:
        args.screens.mkdir(parents=True, exist_ok=True)
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        ui.PORT = sock.getsockname()[1]
    ui.BASE = f'http://localhost:{ui.PORT}'
    ui.REST = f'http://127.0.0.1:{ui.PORT}'
    with tempfile.TemporaryDirectory(prefix='hwpx-caret-drag-') as tmp:
        ui.OUT = tmp
        source = Path(tmp, 'caret.hwpx')
        make = "import {caretPointerDoc} from './tests/helpers/caret-pointer-doc.mjs'; process.stdout.write(caretPointerDoc());"
        source.write_bytes(subprocess.check_output(['node', '--input-type=module', '-e', make], cwd=ui.ROOT))
        server, log, _ = ui.start_server(tmp)
        try:
            did = ui.upload(source, '캐럿 경계 시험.hwpx')['id']
            with sync_playwright() as pw:
                executable = os.environ.get('HWPX_TEST_CHROMIUM')
                if not executable and not args.headed and Path(ui.CHROME).is_file():
                    executable = ui.CHROME
                with pw.chromium.launch(executable_path=executable, headless=not args.headed) as browser:
                    def open_test_doc(document_id):
                        p = browser.new_page(viewport={'width': args.width, 'height': 960})
                        p.add_init_script(f"try {{ localStorage.setItem('hwpx.token', {json.dumps(ui.A['token'])}); }} catch {{}}")
                        ui.open_doc(p, document_id)
                        return p

                    page = open_test_doc(did)
                    exercise(page, args.screens)
                    exercise_pages(page, args.screens)
                    page.close()
                    cell_id = ui.upload(Path(ui.ROOT, 'tests/fixtures/codes_hangul_cells.hwpx'), '표 칸.hwpx')['id']
                    page = open_test_doc(cell_id)
                    exercise_cell(page, args.screens)
                    page.close()
                    nested = Path(ui.ROOT, 'tests/fixtures/layout/nested-tables-20261120/inline-wide.hwpx')
                    page = open_test_doc(ui.upload(nested, '중첩 표.hwpx')['id'])
                    exercise_nested(page, args.screens)
                    page.close()
                    if args.first_line_fixture:
                        page = open_test_doc(ui.upload(args.first_line_fixture, '첫 줄 사본.hwpx')['id'])
                        exercise(page, None)
                        page.close()
                    print(f'Chromium {browser.version}, {args.width}px, 첫 줄·빈 문단·쪽 넘김·탭·여러 줄·표 칸·중첩 표 통과')
        finally:
            server.terminate()
            server.wait(timeout=10)
            log.close()


if __name__ == '__main__':
    main()
