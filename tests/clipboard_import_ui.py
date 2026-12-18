"""Exercise same-editor, cross-tab, and external paste in Chromium’s virtual clipboard."""
import base64
import io
import json
import os
import pathlib
import re
import runpy
import sys
import tempfile
import time
import urllib.request
import zipfile
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
FRAME = "document.querySelector('.editorhost iframe')"
sys.stdout.reconfigure(encoding='utf-8', errors='replace')
sys.stderr.reconfigure(encoding='utf-8', errors='replace')

def windows_html_fragment(path):
    raw = pathlib.Path(path).read_bytes()
    start = int(re.search(rb'^StartFragment:(\d+)', raw, re.M)[1])
    end = int(re.search(rb'^EndFragment:(\d+)', raw, re.M)[1])
    return raw[start:end].decode('utf-8')


def write_clipboard(frame, html, text):
    frame.evaluate('''async ([html, text]) => {
      const data = {'text/plain': new Blob([text], {type: 'text/plain'})};
      if (html) data['text/html'] = new Blob([html], {type: 'text/html'});
      await navigator.clipboard.write([new ClipboardItem(data)]);
    }''', [html, text])


def counts(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    s = z.read('Contents/section0.xml').decode('utf-8')
    return {kind: len(re.findall('<hp:' + kind + r'\b', s)) for kind in ['tbl', 'pic', 'caption', 'autoNum']}


def main():
    Server = runpy.run_path(str(ROOT / 'tests' / 'export_hangul.py'))['Server']
    with tempfile.TemporaryDirectory(prefix='hwpx_import_ui_') as tmp:
        tmp = pathlib.Path(tmp)
        srv = Server(tmp, studio_dir=os.environ.get('HWPX_COWORK_STUDIO_DIR'))
        try:
            source = (ROOT / 'testdata' / '매크로테스트용_저장.hwpx').read_bytes()
            token = srv.tokens['a']
            def post_tutorial(path):
                req = urllib.request.Request(srv.base + path, data=b'{}', method='POST',
                    headers={'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json'})
                with urllib.request.urlopen(req) as response:
                    return json.load(response)

            intro = post_tutorial('/api/tutorial/entry')
            assert post_tutorial(f"/api/tutorial/{intro['docId']}/complete")['saved']
            def upload():
                req = urllib.request.Request(srv.base + '/api/docs', data=source, method='POST', headers={
                    'Authorization': 'Bearer ' + token, 'Content-Type': 'application/octet-stream', 'x-file-name': 'clipboard.hwpx'})
                with urllib.request.urlopen(req) as r: return json.load(r)['id']
            with sync_playwright() as p:
                br = p.chromium.launch(headless=True, executable_path=os.environ.get('HWPX_TEST_CHROMIUM'))
                ctx = br.new_context(viewport={'width': 1440, 'height': 960})
                ctx.grant_permissions(['clipboard-read', 'clipboard-write'], origin=srv.base)
                ctx.add_init_script("localStorage.setItem('hwpx.token', " + json.dumps(token) + ");")
                # Web-to-web must work without Windows/COM export support.
                errors, imports = [], []
                ctx.route('**/api/clipboard/read-native', lambda route: route.fulfill(status=409, json={'ok': False}))
                ctx.on('request', lambda req: imports.append(req.url) if req.url.endswith('/api/clipboard/import') else None)
                def open_doc():
                    pg = ctx.new_page()
                    pg.on('pageerror', lambda e: errors.append(str(e)))
                    doc_id = upload()
                    pg.goto(srv.base + '/#/doc/' + doc_id)
                    pg.wait_for_function('window.__doc?.editor?.ready === true', timeout=120000)
                    assert pg.evaluate('() => window.__doc?.id') == doc_id
                    pg.wait_for_function(FRAME + '?.contentWindow?.rhwpCowork', timeout=30000)
                    pg.evaluate('async () => await ' + FRAME + '.contentWindow.rhwpCowork.debug.settled()')
                    frame = next(f for f in pg.frames if '/studio/' in f.url)
                    frame.evaluate('''() => {
                      const api=window.rhwpStudio.automation;
                      api.registerCommand({id:'ext:clipboard-test',label:'test',execute(s){
                        window.clipTest={wasm:s.wasm,input:s.getInputHandler()};
                      }}); api.execute('ext:clipboard-test');
                    }''')
                    focus(pg, 's0/p0')
                    return pg, frame
                def focus(pg, ref, start=0, end=None):
                    point = pg.evaluate('(ref) => ' + FRAME + '.contentWindow.rhwpCowork.debug.pointFor(ref, 0)', ref)
                    offset = pg.evaluate('() => { const r=' + FRAME + '.getBoundingClientRect(); return {x:r.left,y:r.top}; }')
                    pg.mouse.click(point['x'] + offset['x'] + 2, point['y'] + offset['y'] + 2)
                    selected = pg.evaluate('([ref,start,end]) => ' + FRAME + '.contentWindow.rhwpCowork.debug.select(ref,start,end)', [ref,start,start if end is None else end])
                    assert selected
                def snapshot(frame):
                    raw = frame.evaluate('''() => {
                      const b=window.clipTest.wasm.exportHwpx();let s='';
                      for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode(...b.subarray(i,i+32768));
                      return btoa(s);
                    }''')
                    return base64.b64decode(raw)
                def wait_counts(frame, expected, name):
                    until = time.time() + 25
                    while time.time() < until:
                        assert not imports, imports
                        data = snapshot(frame)
                        actual = counts(data)
                        if actual == expected:
                            print(name + ': ' + json.dumps(actual), flush=True)
                            return
                        time.sleep(.15)
                    raise AssertionError({'case':name,'expected':expected,'actual':actual})
                original = {'tbl':4,'pic':3,'caption':7,'autoNum':7}
                doubled = {'tbl':8,'pic':6,'caption':14,'autoNum':14}
                if '--external-only' not in sys.argv:
                    first, ff = open_doc()
                    ff.evaluate("() => window.rhwpStudio.automation.execute('view:ctrl-mark')")
                    assert ff.evaluate('window.rhwpStudio.automation.getContext().showControlCodes') is True
                    assert ff.evaluate('window.rhwpStudio.automation.getContext().showParagraphMarks') is True
                    focus(first, 's0/p5/n0')
                    ff.evaluate('''() => {
                      const {input} = window.clipTest;
                      const caption = {sectionIndex: 0, paragraphIndex: 5, parentParaIndex: 5,
                                       controlIndex: 0, cellIndex: 65534, cellParaIndex: 0};
                      input.cursor.selectRange({...caption, charOffset: 3}, {...caption, charOffset: 4});
                    }''')
                    first.keyboard.press('Control+c')
                    focus(first, 's0/p5/n0', 0)
                    first.keyboard.press('Control+v')
                    with_number = {**original, 'autoNum':8}
                    wait_counts(ff, with_number, 'same-editor-number')
                    first.keyboard.press('Control+z')
                    wait_counts(ff, original, 'number-undo')
                    first.keyboard.press('Control+y')
                    wait_counts(ff, with_number, 'number-redo')
                    first.close()
                    for copy_key, label in [('Control+c', 'copy'), ('Control+x', 'cut')]:
                        source_pg, sf = open_doc()
                        source_pg.keyboard.press('Control+a')
                        source_pg.keyboard.press(copy_key)
                        if label == 'cut': wait_counts(sf, {kind:0 for kind in original}, 'cut-source')
                        target_pg, tf = open_doc()
                        focus(target_pg, 's0/p3')
                        target_pg.keyboard.press('Control+v')
                        wait_counts(tf, doubled, 'other-tab-full-document-' + label)
                        source_pg.close(); target_pg.close()
                    for kind, para, expected in [('image',7,{**original,'pic':4,'caption':8,'autoNum':8}),
                                                  ('table',5,{**original,'tbl':5,'caption':8,'autoNum':8})]:
                        pg, frame = open_doc()
                        if kind == 'image':
                            frame.evaluate("window.clipTest.input.selectPictureObject(0,7,0,'image')")
                        else:
                            frame.evaluate('window.clipTest.input.cursor.enterTableObjectSelectionDirect(0,5,0)')
                        pg.keyboard.press('Control+c')
                        pg.wait_for_function("async () => (await navigator.clipboard.readText()) === " + json.dumps('[그림]' if kind == 'image' else '[표]'))
                        target, target_frame = open_doc()
                        focus(target, 's0/p3')
                        target.keyboard.press('Control+v')
                        wait_counts(target_frame, expected, 'object-' + kind)
                        pg.close(); target.close()
                pg, frame = open_doc()
                board = frame.evaluate('''() => {
                  const wasm = window.clipTest.wasm;
                  const last = wasm.getParagraphCount(0) - 1;
                  wasm.copySelection(0, 0, 0, last, wasm.getParagraphLength(0, last));
                  return wasm.exportClipboardHancomHtml();
                }''')
                native = frame.evaluate('''() => {
                  const bytes = window.clipTest.wasm.exportHwp();
                  let raw = '';
                  for (let i = 0; i < bytes.length; i += 32768) raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
                  return btoa(raw);
                }''')
                pg.close()
                if os.environ.get('HWPX_TEST_HANCOM_HTML'):
                    board = windows_html_fragment(os.environ['HWPX_TEST_HANCOM_HTML'])
                if os.environ.get('HWPX_TEST_HANCOM_NATIVE'):
                    native = base64.b64encode(pathlib.Path(os.environ['HWPX_TEST_HANCOM_NATIVE']).read_bytes()).decode('ascii')
                bad_native = base64.b64encode(bytes.fromhex('d0cf11e0a1b11ae1')).decode('ascii')
                for case, html, fetched in [
                    ('hancom-native-html', f'<!--rhwp-native-source:hancom-2022--><!--rhwp-fragment-v1:{native}-->', None),
                    ('hancom-native-win32', '<p>Hancom native</p>', native),
                    ('hancom-json', board, None),
                    ('hancom-rejected-native-to-json', f'<!--rhwp-native-source:hancom-2022--><!--rhwp-fragment-v1:{bad_native}-->' + board, None),
                ]:
                    pg, frame = open_doc()
                    if fetched:
                        pg.route('**/api/clipboard/read-native', lambda route: route.fulfill(json={'ok': True, 'native': fetched}))
                    write_clipboard(frame, html, 'Hancom clipboard')
                    focus(pg, 's0/p3')
                    pg.keyboard.press('Control+v')
                    wait_counts(frame, doubled, case)
                    pg.close()

                for html, text in [('<p>Hancom HTML fallback</p>', 'Plain fallback'), ('', 'Plain clipboard')]:
                    pg, frame = open_doc()
                    write_clipboard(frame, html, text)
                    focus(pg, 's0/p3')
                    pg.keyboard.press('Control+v')
                    expected_text = 'Hancom HTML fallback' if html else text
                    frame.wait_for_function('(text) => rhwpCowork.debug.paragraphs().some(p => p.includes(text))', arg=expected_text)
                    print(f'{expected_text}: OK', flush=True)
                    pg.close()
                pg, frame = open_doc()
                focus(pg, 's0/p3', 0, 3)
                before_text = pg.evaluate('() => ' + FRAME + '.contentWindow.rhwpCowork.debug.text("s0/p3")')
                bad_model = {'ro': {'hp':'p','p':{'np':'','ru':[{'cp':'','ch':[{'cc':11,'ci':1,'co':'bad'}]}]}}, 'cs':{'bad':{'ci':1}}}
                html = '<p>failed structural paste</p><!--[data-hwpjson]' + json.dumps(bad_model) + '-->'
                frame.evaluate('''html => {
                  const data=new DataTransfer();data.setData('text/plain','failed structural paste');data.setData('text/html',html);
                  window.clipTest.input.textarea.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
                }''', html)
                frame.get_by_text('한글 원본 구조를 읽지 못했습니다.', exact=False).wait_for(timeout=15000)
                wait_counts(frame, original, 'invalid-structure-rollback')
                assert pg.evaluate('() => ' + FRAME + '.contentWindow.rhwpCowork.debug.text("s0/p3")') == before_text
                pg.close()
                assert not imports, imports
                assert not errors, errors
                br.close()
        finally:
            srv.stop()


if __name__ == '__main__': main()
