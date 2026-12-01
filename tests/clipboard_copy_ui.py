"""Exercise keyboard copy and cut in Chromium's headless clipboard."""
import base64
import io
import json
import os
import pathlib
import re
import runpy
import tempfile
import urllib.request
import zipfile

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
FRAME = "document.querySelector('.editorhost iframe')"
SOURCE = ROOT / 'testdata' / '매크로테스트용_저장.hwpx'
COPY_ENDPOINTS = ('/api/clipboard/status', '/api/clipboard/native')


def inspect_clipboard(page, frame, action):
    frame.evaluate("() => navigator.clipboard.writeText('pending copy')")
    page.keyboard.press(action)
    items = frame.evaluate("""async () => {
      const items = await navigator.clipboard.read();
      const data = {};
      for (const item of items) {
        for (const type of item.types) data[type] = await (await item.getType(type)).text();
      }
      return data;
    }""")
    assert set(items) == {'text/plain', 'text/html'}, list(items)
    assert items['text/plain'].strip()
    html = items['text/html']
    assert 'hwpEditorBoardContent' in html
    fragment = re.search(r'<!--rhwp-fragment-v1:([A-Za-z0-9+/=]+)-->', html)
    assert fragment, 'missing WASM HWPX fragment'
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(fragment.group(1)))) as archive:
        return archive.read('Contents/section0.xml').decode('utf-8')


def main():
    server_class = runpy.run_path(str(ROOT / 'tests/export_hangul.py'))['Server']
    with tempfile.TemporaryDirectory(prefix='hwpx-copy-ui-') as work:
        server = server_class(pathlib.Path(work), studio_dir=os.environ.get('HWPX_COWORK_STUDIO_DIR'))
        try:
            token = server.tokens['a']
            def post_tutorial(path):
                request = urllib.request.Request(server.base + path, data=b'{}', method='POST',
                    headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
                with urllib.request.urlopen(request) as response:
                    return json.load(response)

            intro = post_tutorial('/api/tutorial/entry')
            assert post_tutorial(f"/api/tutorial/{intro['docId']}/complete")['saved']
            request = urllib.request.Request(server.base + '/api/docs', data=SOURCE.read_bytes(), method='POST',
                headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/octet-stream',
                         'x-file-name': 'clipboard-copy.hwpx'})
            with urllib.request.urlopen(request) as response:
                doc_id = json.load(response)['id']

            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(headless=True, executable_path=os.environ.get('HWPX_TEST_CHROMIUM'))
                context = browser.new_context(viewport={'width': 1440, 'height': 960})
                context.grant_permissions(['clipboard-read', 'clipboard-write'], origin=server.base)
                context.add_init_script("localStorage.setItem('hwpx.token', " + json.dumps(token) + ");")
                page = context.new_page()
                errors, native_requests = [], []
                page.on('pageerror', lambda exc: errors.append(str(exc)))
                page.on('request', lambda req: native_requests.append(req.url) if req.url.endswith(COPY_ENDPOINTS) else None)
                page.goto(server.base + '/#/doc/' + doc_id)
                page.wait_for_function('window.__doc?.editor?.ready === true', timeout=120000)
                assert page.evaluate('() => window.__doc?.id') == doc_id
                page.wait_for_function(FRAME + '?.contentWindow?.rhwpCowork', timeout=30000)
                page.evaluate('async () => await ' + FRAME + '.contentWindow.rhwpCowork.debug.settled()')
                frame = next(frame for frame in page.frames if '/studio/' in frame.url)
                paragraphs = frame.evaluate('() => rhwpCowork.debug.paragraphs()')
                assert any(paragraph.strip() for paragraph in paragraphs)
                for action in ('Control+c', 'Control+x'):
                    assert frame.evaluate('([end, ref]) => rhwpCowork.debug.select("s0/p0", 0, end, ref)',
                                          [len(paragraphs[-1]), f's0/p{len(paragraphs) - 1}'])
                    xml = inspect_clipboard(page, frame, action)
                    counts = [len(re.findall(r'<hp:' + tag + r'\b', xml)) for tag in ('tbl', 'pic', 'autoNum')]
                    assert counts == [4, 3, 7], (action, counts)
                    empty = not any(paragraph.strip() for paragraph in frame.evaluate('() => rhwpCowork.debug.paragraphs()'))
                    assert empty == (action == 'Control+x'), (action, empty)
                    print(f'{action}: WASM HWPX and hwpjson, tables={counts[0]}, pictures={counts[1]}, numbers={counts[2]}')
                assert not native_requests, native_requests
                assert not errors, errors
                browser.close()
        finally:
            server.stop()


if __name__ == '__main__':
    main()
