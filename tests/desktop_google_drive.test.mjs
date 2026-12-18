import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createDriveSession } from '../integrations/google-drive/desktop/session.mjs';
import { configureDesktop } from '../scripts/configure-desktop-google-drive.mjs';
import { BUNDLED_SETTINGS, loadDesktopSettings, resolveDesktopSettings } from '../integrations/google-drive/desktop/settings.mjs';

const scope = 'https://www.googleapis.com/auth/drive.file';
const settings = { clientId: '123-test.apps.googleusercontent.com', secret: 'test-only-secret', pickerKey: 'test-key', projectNumber: '123' };
const grant = { scope, access_token: 'test-only-token', token_type: 'Bearer', expires_in: 3600 };
const webDir = fileURLToPath(new URL('../web/', import.meta.url));

function fixture(options = {}) {
  const opened = Promise.withResolvers();
  const session = createDriveSession({ settings: () => settings, webDir, openExternal: opened.resolve,
    fetchToken: async () => Response.json(grant), ...options });
  return { session, opened: opened.promise.then(url => new URL(url)) };
}
function callback(auth, params) {
  const url = new URL(auth.searchParams.get('redirect_uri'));
  url.search = new URLSearchParams({ state: auth.searchParams.get('state'), ...params });
  return url;
}
async function isClosed(url) {
  await assert.rejects(fetch(url, { signal: AbortSignal.timeout(1500) }), /fetch failed/);
}

test('Desktop OAuth, PKCE, Picker, isolated origin and immediate loopback shutdown', async t => {
  let auth;
  const {session, opened} = fixture({ fetchToken: async (url, {body}) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(body.get('client_id'), settings.clientId);
    assert.equal(body.get('client_secret'), settings.secret);
    assert.equal(body.get('redirect_uri'), auth.searchParams.get('redirect_uri'));
    assert.equal(body.get('code'), 'fake-code');
    assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), auth.searchParams.get('code_challenge'));
    return Response.json(grant);
  }});
  t.after(() => session.close());
  const result = session.pick();
  auth = await opened;
  assert.equal(auth.origin, 'https://accounts.google.com');
  assert.equal(auth.searchParams.get('scope'), scope);
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(auth.searchParams.get('include_granted_scopes'), null);
  assert(!auth.href.includes(settings.secret));
  const redirect = callback(auth, {code:'fake-code'});
  assert.equal(redirect.hostname, '127.0.0.1');
  assert(Number(redirect.port) > 0);
  await assert.rejects(session.pick());
  assert.equal((await fetch(callback(auth, {state:'wrong'}))).status, 403);
  const response = await fetch(redirect);
  assert(response.redirected);
  const html = await response.text();
  assert(!response.url.includes(grant.access_token));
  assert(!html.includes(settings.secret));
  assert(html.includes(grant.access_token));
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const resultUrl = new URL('result', response.url);
  const selected = {id:'test-hwpx', resourceKey:'test-key'};
  const post = origin => fetch(resultUrl, {method:'POST', headers:{'Content-Type':'application/json',Origin:origin}, body:JSON.stringify(selected)});
  assert.equal((await post('https://example.invalid')).status, 403);
  assert.equal((await post(redirect.origin)).status, 200);
  assert.deepEqual(await result, {token:grant.access_token, selected});
  await isClosed(redirect);
  assert.equal(await session.get(), grant.access_token);
});

test('cancellation and clean reauthorization never return extra scopes', async () => {
  for (const scenario of ['deny', 'scope', 'timeout', 'close', 'cancel-picker']) {
    const {session, opened} = fixture({timeoutMs:scenario === 'timeout' ? 250 : 6000,
      fetchToken:async () => Response.json({...grant, scope:scenario === 'scope' ? scope + ' extra' : scope})});
    const outcome = session.pick();
    const checked = scenario === 'cancel-picker' ? outcome.then(value => assert.equal(value, null)) : assert.rejects(outcome);
    const auth = await opened;
    const url = callback(auth, scenario === 'deny' ? {error:'access_denied'} : {code:'test'});
    if (scenario === 'close') session.close();
    else if (scenario !== 'timeout') {
      const response = await fetch(url);
      if (scenario === 'cancel-picker') {
        assert.equal((await fetch(new URL('result',response.url), {method:'POST', headers:{Origin:url.origin,'Content-Type':'application/json'},body:'null'})).status, 200);
      } else assert.equal(response.status, 400);
    }
    await checked;
    await isClosed(url);
    session.close();
  }
});

test('a window closed before listen completes releases the pending operation', async () => {
  const {session} = fixture();
  const rejected = assert.rejects(session.get());
  session.close();
  await rejected;
});

test('get reauthorizes after clearing an in-memory grant, with a new loopback and state', async () => {
  const attempts = [];
  const session = fixture({openExternal:async raw => {
    const auth = new URL(raw);
    attempts.push(auth);
    const response = await fetch(callback(auth,{code:'fake-code'}));
    assert.equal(response.status,200);
  }}).session;
  try {
    assert.equal(await session.get(), grant.access_token);
    assert.equal(await session.get(), grant.access_token);
    assert.equal(attempts.length,1);
    session.clear();
    assert.equal(await session.get(), grant.access_token);
    assert.equal(attempts.length,2);
    assert.notEqual(attempts[0].searchParams.get('state'), attempts[1].searchParams.get('state'));
    await isClosed(callback(attempts[1],{}));
  } finally { session.close(); }
});

test('settings command matches only the Desktop JSON and persists paths only', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'hwpx-drive-settings-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const envFile = path.join(root,'.env.local'), folder = path.join(root,'profile');
  const pickerKey = 'AIza' + 'x'.repeat(35);
  await fs.writeFile(envFile, 'GOOGLE_CLOUD_PROJECT_NUMBER=123\nGOOGLE_DESKTOP_CLIENT_ID=' + settings.clientId + '\nGOOGLE_PICKER_API_KEY=' + pickerKey);
  const directory = path.join(root, 'googledrive');
  await fs.mkdir(directory);
  const installed = {client_id:settings.clientId,client_secret:settings.secret};
  await fs.writeFile(path.join(directory,'client_secret_web.json'),JSON.stringify({web:installed}));
  const credentialsFile = path.join(directory,'client_secret_desktop.json');
  await fs.writeFile(credentialsFile, JSON.stringify({installed}));
  const file = await configureDesktop({envFile,folder});
  assert.deepEqual(JSON.parse(await fs.readFile(file,'utf8')), {envFile,credentialsFile});
  assert.equal(await configureDesktop({envFile,folder}),file);
  assert.deepEqual(loadDesktopSettings(envFile,{GOOGLE_DESKTOP_CREDENTIALS_FILE:credentialsFile}), {...settings,pickerKey});
  assert.throws(() => loadDesktopSettings(envFile,{GOOGLE_DESKTOP_CREDENTIALS_FILE:credentialsFile,GOOGLE_DESKTOP_CLIENT_ID:'123-other.apps.googleusercontent.com'}));
});

test('Windows bundled keys: written only into payload, used only when the user has no own settings', async t => {
  const { bundleDesktopDriveKeys } = await import('../scripts/stage-desktop-drive.mjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'hwpx-drive-bundled-'));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const pickerKey = 'AIza' + 'y'.repeat(35);
  const envFile = path.join(root,'.env.local');
  await fs.writeFile(envFile, 'GOOGLE_CLOUD_PROJECT_NUMBER=123\nGOOGLE_DESKTOP_CLIENT_ID=' + settings.clientId + '\nGOOGLE_PICKER_API_KEY=' + pickerKey);
  await fs.mkdir(path.join(root,'googledrive'));
  await fs.writeFile(path.join(root,'googledrive','client_secret_d.json'), JSON.stringify({installed:{client_id:settings.clientId,client_secret:settings.secret}}));
  const payload = path.join(root,'payload'), moduleDir = path.join(payload,'integrations/google-drive/desktop');
  await fs.mkdir(moduleDir,{recursive:true});
  assert.deepEqual(bundleDesktopDriveKeys(payload,{envFile}), {bundled:true, projectNumber:'123'});
  const written = JSON.parse(await fs.readFile(path.join(moduleDir,BUNDLED_SETTINGS),'utf8'));
  assert.deepEqual(Object.keys(written).sort(), ['GOOGLE_CLOUD_PROJECT_NUMBER','GOOGLE_DESKTOP_CLIENT_ID','GOOGLE_DESKTOP_CLIENT_SECRET','GOOGLE_DESKTOP_PICKER_API_KEY']);
  assert.deepEqual(bundleDesktopDriveKeys(payload,{envFile:path.join(root,'none.env')}), {bundled:false, reason:'.env.local 없음'});
  const folder = path.join(root,'profile'); await fs.mkdir(folder);
  // 사용자 설정이 없으면 묶은 열쇠
  assert.deepEqual(resolveDesktopSettings({folder,moduleDir,environment:{}}), {...settings,pickerKey});
  // 사용자 .env.local 이 있으면 그것이 앞선다(형식이 틀리면 묶은 열쇠로 넘어가지 않고 알린다)
  await fs.writeFile(path.join(folder,'.env.local'), 'GOOGLE_CLOUD_PROJECT_NUMBER=999\n');
  assert.throws(() => resolveDesktopSettings({folder,moduleDir,environment:{}}), /설정해 주세요/);
  await fs.rm(path.join(folder,'.env.local'));
  // 묶은 파일의 경로 항목은 받지 않는다
  await fs.writeFile(path.join(moduleDir,BUNDLED_SETTINGS), JSON.stringify({...written, GOOGLE_DESKTOP_CLIENT_SECRET:'', GOOGLE_DESKTOP_CREDENTIALS_FILE:path.join(root,'googledrive','client_secret_d.json')}));
  assert.throws(() => resolveDesktopSettings({folder,moduleDir,environment:{}}), /설정해 주세요/);
  // 열쇠가 없는 묶음(Mac·--no-google-drive-keys)은 예전처럼 사용자 설정을 요구한다
  await fs.rm(path.join(moduleDir,BUNDLED_SETTINGS));
  assert.throws(() => resolveDesktopSettings({folder,moduleDir,environment:{}}), /설정해 주세요/);
});