import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const scope = 'https://www.googleapis.com/auth/drive.file';
const message = text => '<!doctype html><meta charset="utf-8"><title>HWPX Cowork</title><p>' + text + '</p>';
const random = () => randomBytes(32).toString('base64url');
const validId = value => typeof value === 'string' && /^[\w-]{1,256}$/.test(value);

async function readSelection(req) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2048) throw Error('Picker 응답이 너무 큽니다.');
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw Error('Google Picker 응답 형식을 확인할 수 없습니다.'); }
  if (data === null) return null;
  if (data?.error) throw Error('Google Picker를 열지 못했습니다. Picker API와 키의 웹사이트 제한을 확인하세요.');
  if (!validId(data?.id) || (data.resourceKey && !validId(data.resourceKey))) throw Error('Google Picker 파일 ID가 올바르지 않습니다.');
  return { id: data.id, resourceKey: data.resourceKey || '' };
}

async function exchange(settings, code, verifier, redirect, fetchToken, signal) {
  const response = await fetchToken('https://oauth2.googleapis.com/token', {
    method: 'POST', redirect: 'error', signal,
    body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: settings.clientId,
      client_secret: settings.secret, redirect_uri: redirect, code_verifier: verifier }),
  });
  if (!response.ok) throw Error('Google 인증 코드 교환에 실패했습니다. Desktop OAuth 설정을 확인하세요 (HTTP ' + response.status + ').');
  const result = await response.json();
  if (result.scope?.trim() !== scope || result.token_type?.toLowerCase() !== 'bearer' ||
      !result.access_token || !(Number(result.expires_in) > 0)) throw Error('선택한 파일에 대한 Google 권한을 확인할 수 없습니다.');
  return { token: result.access_token, expires: Date.now() + Number(result.expires_in) * 1000 };
}

// Each operation owns its listener, state and PKCE verifier; none are re-used.
async function browserFlow({ settings, cached, pick, webDir, openExternal, fetchToken, signal, timeoutMs }) {
  const state = random(), verifier = random(), prefix = '/' + random() + '/';
  let grant = cached, phase = cached ? 'picker' : 'oauth', origin;
  const controller = new AbortController();
  let resolve, reject;
  const done = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  const server = http.createServer((req, res) => {
    const send = (status, body, type = 'text/html; charset=utf-8', extra = {}) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY', 'Connection': 'close', ...extra });
      res.end(body);
    };
    async function handle() {
      if (!origin || req.headers.host !== new URL(origin).host || !req.url.startsWith('/') || req.url.startsWith('//')) {
        return send(403, '');
      }
      const url = new URL(req.url, origin);
      if (url.origin !== origin) return send(403, '');
      if (req.method === 'GET' && url.pathname === '/' && phase === 'oauth') {
        if (url.searchParams.get('state') !== state) return send(403, '');
        phase = 'exchange';
        const code = url.searchParams.get('code');
        if (url.searchParams.has('error') || !code) throw Error('Google 로그인이 취소되었거나 권한 요청이 거절되었습니다.');
        grant = await exchange(settings, code, verifier, origin, fetchToken, controller.signal);
        if (!pick) {
          res.once('finish', () => resolve({ grant }));
          send(200, message('연결했습니다. 이 탭을 닫고 HWPX Cowork로 돌아가세요.'));
          return;
        }
        phase = 'picker';
        return send(303, '', 'text/plain', { Location: prefix });
      }
      if (phase !== 'picker' || !url.pathname.startsWith(prefix)) return send(404, '');
      const name = url.pathname.slice(prefix.length);
      if (!name && req.method === 'GET') {
        const nonce = random();
        const boot = JSON.stringify({token:grant.token,projectNumber:settings.projectNumber,pickerKey:settings.pickerKey}).replaceAll('<','\\u003c');
        return send(200, `<!doctype html><html lang="ko"><meta charset="utf-8"><title>Google Drive · HWPX Cowork</title>
<p role="status">파일 선택 창을 여는 중입니다.</p><button type="button">취소</button>
<script type="module" nonce="${nonce}">
import { loadPicker, pickDriveFile } from './google-picker.js';
const config = ${boot};
let sent = false;
async function finish(value) {
  if (sent) return;
  sent = true;
  try {
    const res = await fetch('./result', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(value)});
    document.querySelector('p').textContent = res.ok ? '이 탭을 닫고 HWPX Cowork로 돌아가세요.' : '선택 결과를 전달하지 못했습니다. 앱에서 다시 열어 주세요.';
  } catch { document.querySelector('p').textContent = '연결 시간이 끝났습니다. 앱에서 다시 시도해 주세요.'; }
  document.querySelector('button').hidden = true;
}
document.querySelector('button').onclick = () => finish(null);
window.addEventListener('pagehide', () => { if (!sent) navigator.sendBeacon('./result',new Blob(['null'],{type:'application/json'})); });
try {
  await new Promise((ok, fail) => { const s=document.createElement('script'); s.src='https://apis.google.com/js/api.js'; s.onload=ok; s.onerror=fail; document.head.append(s); });
  await loadPicker(); await finish(await pickDriveFile(config.token, config));
} catch { await finish({error:true}); }
</script></html>`, undefined, {'Content-Security-Policy': `default-src 'none'; script-src 'self' 'nonce-${nonce}' https://apis.google.com https://*.gstatic.com; style-src 'unsafe-inline' https://*.google.com https://*.gstatic.com; frame-src https://*.google.com https://*.googleusercontent.com; connect-src 'self' https://*.google.com https://*.googleapis.com; img-src data: https://*.google.com https://*.gstatic.com; base-uri 'none'; frame-ancestors 'none'`});
      }
      if (req.method === 'GET' && ['google-picker.js','google-drive-api.js'].includes(name)) {
        return send(200, fs.readFileSync(path.join(webDir, name)), 'text/javascript; charset=utf-8');
      }
      if (req.method !== 'POST' || name !== 'result') return send(404, '');
      if (req.headers.origin !== origin || req.headers['content-type']?.split(';')[0] !== 'application/json') return send(403, '');
      phase = 'result';
      const selected = await readSelection(req);
      res.once('finish', () => resolve({ grant, selected }));
      send(200, 'ok', 'text/plain');
    }
    handle().catch(err => {
      if (res.headersSent || res.destroyed) return reject(err);
      res.once('finish', () => reject(err));
      send(400, message('연결을 마치지 못했습니다. 앱에서 안내를 확인하세요.'));
    });
  });
  const cancel = () => reject(Error('Google 연결이 종료되었습니다.'));
  signal.addEventListener('abort', cancel, {once:true});
  const timer = setTimeout(() => reject(Error('Google 연결 시간이 끝났습니다. 다시 열어 주세요.')), timeoutMs);
  server.on('error', reject);
  server.listen({ port: 0, host: '127.0.0.1', signal: controller.signal }, () => {
    if (signal.aborted) return cancel();
    origin = 'http://127.0.0.1:' + server.address().port;
    let url = origin + prefix;
    if (!cached) {
      const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      auth.search = new URLSearchParams({ client_id:settings.clientId, scope, redirect_uri:origin,
        response_type:'code', state, code_challenge_method:'S256', code_challenge:createHash('sha256').update(verifier).digest('base64url'),
        access_type:'online', prompt:'select_account' });
      url = auth.href;
    }
    Promise.resolve().then(() => openExternal(url)).catch(reject);
  });
  try { return await done; }
  finally {
    clearTimeout(timer); signal.removeEventListener('abort', cancel); controller.abort();
    await new Promise(ok => { server.close(ok); server.closeAllConnections(); });
  }
}

export function createDriveSession({ settings, webDir, openExternal, fetchToken = fetch, timeoutMs = 180000 }) {
  let grant, pending, closed = false;
  async function run(pick) {
    if (closed || pending) throw Error('열려 있는 Google 연결 창을 먼저 확인하세요.');
    if (grant && Date.now() + 60000 >= grant.expires) grant = null;
    if (!pick && grant) return grant.token;
    pending = new AbortController();
    try {
      const result = await browserFlow({settings:settings(), cached:grant, pick, webDir, openExternal, fetchToken, signal:pending.signal, timeoutMs});
      if (closed) throw Error('Drive 편집기가 닫혔습니다.');
      grant = result.grant;
      return pick ? (result.selected ? {token:grant.token,selected:result.selected} : null) : grant.token;
    } finally { pending = null; }
  }
  return { pick:()=>run(true), get:()=>run(false), clear(){grant=null;}, close(){closed=true;grant=null;pending?.abort();} };
}
