"""두레이와 Google 응답만 모의 처리하고 실제 문서함과 WASM 편집기를 검증한다."""
import argparse
from contextlib import contextmanager
import hashlib
import json
import subprocess
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import sync_playwright, expect
from ui_pages_personal import FIXTURE, ROOT, written_text

SCOPE = 'https://www.googleapis.com/auth/drive.file'
FILE_ID = 'mock-selected-hwpx'
CONFIG = {'clientId': 'test-client', 'projectNumber': '12345', 'pickerKey': 'mock-picker'}
SERVER = """
import { startServer } from './tests/helpers/server.mjs';
import { startFakeDoorayHttp, FAKE_TOKEN } from './tests/helpers/fake-dooray.mjs';
const fake = await startFakeDoorayHttp();
const server = await startServer({config:{tutorial:{enabled:false}},env: {HWPX_COWORK_DOORAY_API: fake.apiOrigin}});
try {
  await server.api('a')('/api/drive/connection', {method:'PUT',body:{site:'https://test.dooray.com',token:FAKE_TOKEN}});
  console.log(JSON.stringify({base:server.base,token:server.tokens.a}));
  for await (const chunk of process.stdin) {}
} finally { await server.stop(); await fake.close(); }
"""

# The browser still calls the same GIS and Picker public interfaces as production.
GIS = """
window.google ??= {};
window.google.accounts = {oauth2:{initTokenClient(options) {
  window.testGrant = {scope:options.scope,client:options.client_id,incremental:options.include_granted_scopes};
  return {requestAccessToken() { options.callback({access_token:'mock-token',scope:window.testScope || options.scope,expires_in:3600}); }};
}}};
"""
PICKER = """
window.google ??= {};
class DocsView { setMode(){return this} setIncludeFolders(){return this} setSelectFolderEnabled(){return this} }
class PickerBuilder {
  addView(){return this} setAppId(value){this.app=value; return this}
  setDeveloperKey(value){this.key=value; return this} setOAuthToken(value){this.token=value; return this}
  setOrigin(value){this.origin=value; return this} setLocale(){return this} setTitle(){return this}
  setCallback(fn){this.callback=fn; return this}
  build(){
    if (this.app!=='12345'||this.key!=='mock-picker'||this.token!=='mock-token'||this.origin!==location.origin)
      throw Error('Picker configuration mismatch');
    return {dispose(){},setVisible:()=>this.callback(window.testCancel ? {action:'cancel'} :
      {action:'picked',docs:[{id:'mock-selected-hwpx',resourceKey:'mock-key'}]})};
  }
}
window.google.picker = {DocsView,PickerBuilder,ViewId:{DOCS:'docs'},DocsViewMode:{LIST:'list'},
  Action:{CANCEL:'cancel',PICKED:'picked'}};
window.gapi = {load(name, options){if(name==='picker')options.callback()}};
"""


@contextmanager
def isolated_server():
    with subprocess.Popen(['node', '--input-type=module', '-e', SERVER], cwd=ROOT,
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding='utf-8') as child:
        try:
            yield json.loads(child.stdout.readline())
        finally:
            child.stdin.close()
            child.wait(timeout=20)


class MockFile:
    def __init__(self):
        self.data = FIXTURE.read_bytes()
        self.version = 1
        self.writes = []
        self.media_reads = 0
        self.writable = True

    def handle(self, route):
        req = route.request
        url = urlsplit(req.url)
        query = parse_qs(url.query)
        assert url.path.rsplit('/', 1)[-1] == FILE_ID
        assert req.headers.get('authorization') == 'Bearer mock-token'
        assert req.headers.get('x-goog-drive-resource-keys') == FILE_ID + '/mock-key'
        headers = {'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'ETag'}
        if req.method == 'PATCH':
            assert url.path == '/upload/drive/v3/files/' + FILE_ID and query['uploadType'] == ['media']
            assert self.writable and req.headers.get('if-match') == f'"v{self.version}"'
            self.data = req.post_data_buffer
            self.writes.append(self.data)
            self.version += 1
        else:
            assert req.method == 'GET' and url.path == '/drive/v3/files/' + FILE_ID
            if query.get('alt') == ['media']:
                self.media_reads += 1
                route.fulfill(body=self.data, headers=headers, content_type='application/octet-stream')
                return
        meta = {'id':FILE_ID,'name':'시험.hwpx','size':str(len(self.data)),'version':str(self.version),
                'mimeType':'application/octet-stream','capabilities':{'canEdit':self.writable,'canDownload':True}}
        route.fulfill(json=meta, headers={**headers,'ETag':f'"v{self.version}"'})


def exercise(browser, server):
    base = server['base']
    mock = MockFile()
    context = browser.new_context(viewport={'width':1360,'height':900}, service_workers='block')
    config = CONFIG.copy()
    unexpected = []
    def dispatch(route):
        url = route.request.url
        if url == base + '/google-drive-config.json':
            route.fulfill(json=config)
        elif url.startswith(base + '/'):
            route.continue_()
        elif url == 'https://accounts.google.com/gsi/client':
            route.fulfill(body=GIS, content_type='text/javascript')
        elif url == 'https://apis.google.com/js/api.js':
            route.fulfill(body=PICKER, content_type='text/javascript')
        elif url.startswith('https://www.googleapis.com/'):
            mock.handle(route)
        else:
            unexpected.append(urlsplit(url).netloc)
            route.abort()
    context.route('**/*', dispatch)
    page = context.new_page()
    page.goto(base + '/?teaser=0#/t/' + server['token'])
    page.locator('[data-testid="lib-drive"] button').click(timeout=15000)
    expect(page.get_by_role('button', name='두레이 드라이브', exact=True)).to_have_count(0)   # 공급자가 두레이뿐이면 고르는 줄이 없다
    expect(page.locator('.dx-table tr', has_text='보고서.hwpx')).to_be_visible()
    # 웹에서는 웹 설정이 있어도 Google Drive 메뉴가 없다(2026-11-24 — 앱 창에서만). 편집기 페이지 자체는 직접 열어 시험한다.
    expect(page.get_by_role('button', name='Google Drive', exact=True)).to_have_count(0)
    expect(page.get_by_role('link', name='Google Drive 편집기 열기')).to_have_count(0)
    editor = context.new_page()
    editor.goto(base + '/google-drive.html')
    assert urlsplit(editor.url).path == '/google-drive.html'
    print('PASS web library -> Dooray listing only, no Google Drive menu', flush=True)
    status = editor.locator('#status')
    editor.evaluate("window.testScope = 'unexpected-scope'")
    editor.locator('#open').click()
    expect(status).to_contain_text('권한을 다시 확인')
    assert mock.media_reads == 0
    editor.evaluate('delete window.testScope')
    editor.locator('#open').click()
    editor.wait_for_function("!document.querySelector('#save').disabled || document.querySelector('#status').dataset.error==='true'", timeout=90000)
    assert editor.locator('#save').is_enabled(), status.inner_text()
    assert editor.evaluate('window.testGrant') == {'scope':SCOPE,'client':CONFIG['clientId'],'incremental':False}
    assert mock.media_reads == 1
    frame = editor.frame_locator('#editor iframe')
    frame.get_by_label('문서 편집 입력', exact=True).focus()
    marker = 'DriveRoundTrip'
    editor.keyboard.type(marker)
    editor.keyboard.press('Control+s')
    expect(status).to_contain_text('원본에 저장했습니다', timeout=20000)
    assert len(mock.writes) == 1 and marker in written_text(mock.data)
    print('PASS single scope, Picker, alt=media, WASM edit, Ctrl+S PATCH to same ID, edited HWPX content', flush=True)
    frame.get_by_label('문서 편집 입력', exact=True).focus()
    editor.keyboard.type('SaveButton')
    editor.locator('#save').click()
    expect(editor.locator('#save')).to_be_enabled()
    assert len(mock.writes) == 2 and 'SaveButton' in written_text(mock.data)
    editor.evaluate('window.testCancel = true')
    editor.locator('#open').click()
    expect(editor.locator('#open')).to_be_enabled()
    assert mock.media_reads == 1
    frame.get_by_label('문서 편집 입력', exact=True).focus()
    editor.keyboard.type('UnsavedAfterConflict')
    mock.version += 1
    editor.locator('#save').click()
    expect(status).to_contain_text('원본이 변경')
    assert len(mock.writes) == 2
    with editor.expect_download() as copy:
        editor.locator('#download').click()
    assert 'UnsavedAfterConflict' in written_text(copy.value.path().read_bytes())
    editor.evaluate('window.testCancel = false')
    mock.writable = False
    editor.once('dialog', lambda dialog: dialog.accept())
    editor.locator('#open').click()
    expect(status).to_contain_text('읽기 전용', timeout=30000)
    expect(editor.locator('#save')).to_be_disabled()
    expect(editor.locator('#download')).to_be_enabled()
    assert mock.media_reads == 2 and len(mock.writes) == 2
    mock.data = b'PK' + b'truncated' * 5
    editor.locator('#open').click()
    expect(status).to_have_attribute('data-error', 'true', timeout=30000)
    expect(editor.locator('#download')).to_be_enabled()
    with editor.expect_download() as previous:
        editor.locator('#download').click()
    assert marker in written_text(previous.value.path().read_bytes())
    assert editor.locator('#editor iframe').count() == 1
    print('PASS save button, cancel, conflict with copy recovery, read-only, invalid next file preserves document', flush=True)
    assets = editor.frames[1].evaluate("performance.getEntriesByType('resource').map(r=>r.name).filter(u=>/rhwp_bg[^/]*[.]wasm($|[?])/.test(u))")
    assert assets, 'WASM resource missing'
    for asset in set(assets):
        data = context.request.get(asset).body()
        assert data[:4] == b'\x00asm'
        print('WASM', urlsplit(asset).path, hashlib.sha256(data).hexdigest(), flush=True)
    config.clear()
    editor.reload()
    expect(status).to_contain_text('관리자')
    expect(editor.locator('#open')).to_be_disabled()
    assert not unexpected, unexpected
    print('PASS missing configuration; no live external requests', flush=True)
    context.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--chromium', help='installed Chromium executable')
    args = parser.parse_args()
    with isolated_server() as local, sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium)
        try:
            exercise(browser, local)
        finally:
            browser.close()
