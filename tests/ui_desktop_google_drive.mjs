// Packaged Electron UI + a separate Chromium for the system Picker. All Google traffic is mocked.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import JSZip from 'jszip';

const require = createRequire(import.meta.url);
const { _electron, chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core');
const root = fileURLToPath(new URL('../', import.meta.url));
const executablePath = path.resolve(process.argv[2]);
const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-desktop-drive-'));
const envFile = path.join(fixture, '.env.local');
const clientId = '12345-fixture.apps.googleusercontent.com';
const pickerKey = 'AIza' + 'x'.repeat(35);
const scope = 'https://www.googleapis.com/auth/drive.file';
const id = 'selected-fixture';
await fs.writeFile(envFile, [
  'GOOGLE_CLOUD_PROJECT_NUMBER=12345', 'GOOGLE_DESKTOP_CLIENT_ID=' + clientId,
  'GOOGLE_DESKTOP_CLIENT_SECRET=fictional-secret', 'GOOGLE_PICKER_API_KEY=' + pickerKey
].join('\n'));
let app, browser;
async function until(check, name, duration = 30000) {
  const end = Date.now() + duration;
  while (Date.now() < end) { const value = await check(); if (value) return value; await delay(100); }
  throw Error(name);
}
try {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GOOGLE_|HWPX_|ELECTRON_)/i.test(key)));
  app = await _electron.launch({executablePath, args:['--verification-profile', path.join(fixture,'profile'), '--disable-features=CalculateNativeWinOcclusion'],
    env:{...env, HWPX_GOOGLE_DRIVE_ENV:envFile}, timeout:35000});
  await app.evaluate(({shell}, scope) => {
    shell.openExternal = async url => { globalThis.testExternal = url; };
    const fetchOriginal = globalThis.fetch;
    globalThis.fetch = (url, options) => String(url) !== 'https://oauth2.googleapis.com/token' ? fetchOriginal(url, options) :
      Promise.resolve(Response.json({token_type:'Bearer',scope,access_token:'fixture-access',expires_in:3600}));
  },scope);
  const main = await until(() => app.windows().find(w => w.url().startsWith('http://localhost')), 'Desktop document library');
  await main.locator('[data-testid="lib-drive"] button').click({timeout:30000});
  await main.getByRole('button',{name:'두레이 드라이브',exact:true}).waitFor();
  await main.getByRole('button',{name:'Google Drive',exact:true}).click();
  await main.getByRole('link',{name:'Google Drive 편집기 열기'}).click();
  const editor = await until(() => app.windows().find(w => new URL(w.url()).pathname === '/google-drive.html'), 'Native Google Drive editor window');
  assert.equal(await editor.evaluate(() => typeof window.hwpxGoogleDrive?.pick), 'function');
  let bytes = await fs.readFile(path.join(root,'tests/fixtures/hangul_trk_brk_base.hwpx'));
  let version = 1, reads = 0, writes = 0;
  await editor.route('https://www.googleapis.com/**', async route => {
    const req = route.request(), url = new URL(req.url());
    const headers = {'Access-Control-Allow-Origin':'*', 'Access-Control-Expose-Headers':'ETag'};
    assert.equal(req.headers().authorization, 'Bearer fixture-access');
    assert.equal(req.headers()['x-goog-drive-resource-keys'], id + '/fixture-key');
    if (req.method() === 'PATCH') {
      assert.equal(url.pathname, '/upload/drive/v3/files/' + id);
      assert.equal(url.searchParams.get('uploadType'),'media');
      assert.equal(req.headers()['if-match'], '"v' + version + '"');
      bytes = req.postDataBuffer(); version++; writes++;
    } else {
      assert.equal(req.method(), 'GET'); assert.equal(url.pathname, '/drive/v3/files/' + id);
      if (url.searchParams.get('alt') === 'media') {
        reads++; return route.fulfill({body:bytes,headers,contentType:'application/octet-stream'});
      }
    }
    await route.fulfill({json:{id,name:'시험.hwpx',size:String(bytes.length),version:String(version),mimeType:'application/octet-stream',
      capabilities:{canEdit:true,canDownload:true}},headers:{...headers,ETag:'"v' + version + '"'}});
  });
  await editor.locator('#open').click();
  const auth = new URL(await until(() => app.evaluate(() => globalThis.testExternal), 'System browser OAuth launch'));
  assert.equal(auth.origin,'https://accounts.google.com');
  assert.equal(auth.searchParams.get('client_id'),clientId);
  assert.equal(auth.searchParams.get('scope'),scope);
  const redirect = new URL(auth.searchParams.get('redirect_uri'));
  assert.equal(redirect.hostname,'127.0.0.1');
  redirect.search = new URLSearchParams({code:'fixture-code',state:auth.searchParams.get('state')});
  browser = await chromium.launch({headless:true, executablePath:process.env.TEST_CHROMIUM || undefined});
  const external = await browser.newPage();
  await external.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === redirect.origin) return route.continue();
    if (url.href === 'https://apis.google.com/js/api.js') return route.fulfill({contentType:'text/javascript',body:`
      class View { setMode(){return this} setIncludeFolders(){return this} setSelectFolderEnabled(){return this} }
      class Builder {
        addView(){return this} setAppId(v){if(v!=='12345')throw Error();return this}
        setDeveloperKey(v){if(v!==${JSON.stringify(pickerKey)})throw Error();return this}
        setOAuthToken(v){if(v!=='fixture-access')throw Error();return this}
        setOrigin(v){if(v!==location.origin)throw Error();return this} setTitle(){return this} setLocale(){return this}
        setCallback(fn){this.callback=fn;return this}
        build(){return {dispose(){},setVisible:()=>this.callback({action:'pick',docs:[{id:${JSON.stringify(id)},resourceKey:'fixture-key'}]})}}
      }
      window.google={picker:{DocsView:View,PickerBuilder:Builder,ViewId:{DOCS:'docs'},DocsViewMode:{LIST:'list'},Action:{PICKED:'pick',CANCEL:'cancel'}}};
      window.gapi={load:(api,options)=>options.callback()};`});
    return route.abort();
  });
  await external.goto(redirect.href);
  await until(() => external.locator('p').textContent().then(t => t.includes('돌아가세요')), 'Picker result delivered');
  await assert.rejects(fetch(redirect.origin));
  await editor.waitForFunction(() => !document.querySelector('#save').disabled || document.querySelector('#status').dataset.error==='true', null, {timeout:90000});
  assert(await editor.locator('#save').isEnabled(), await editor.locator('#status').textContent());
  const frame = editor.frameLocator('#editor iframe');
  await frame.getByLabel('문서 편집 입력',{exact:true}).focus();
  const marker = 'NativeDriveRoundTrip';
  await editor.keyboard.type(marker);
  await editor.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await until(() => editor.locator('#status').textContent().then(t => t.includes('원본에 저장했습니다')), 'WASM export and Drive overwrite');
  assert.equal(reads,1); assert.equal(writes,1);
  const zip = await JSZip.loadAsync(bytes);
  const sections = await Promise.all(zip.file(/^Contents\/section\d+\.xml$/).map(file => file.async('string')));
  assert(sections.some(xml => xml.replace(/<[^>]+>/g,'').includes(marker)), 'saved HWPX text');
  version++;
  await editor.locator('#save').click();
  await until(() => editor.locator('#status').textContent().then(t => t.includes('원본이 변경')), 'Concurrent Drive version change');
  assert.equal(writes,1);
  console.log('PASS native Drive menu, separate browser Picker, closed loopback, WASM edit, same-ID PATCH, saved HWPX text and conflict detection');
} finally {
  await browser?.close();
  if (app) await app.close();
  await fs.rm(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:250});
}
