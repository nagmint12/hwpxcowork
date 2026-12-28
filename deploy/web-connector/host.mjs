// HWPX Cowork 웹 편집기의 PC 연결 프로그램 — 웹 편집기(브라우저 탭)와 내 PC의 AI(Claude Code·Codex)를 잇는다.
//  · 이 PC 안에서만 열리는 주소(127.0.0.1, 빈 포트) 하나를 연다. 문서는 저장하지 않는다.
//    - 브라우저 쪽: WebSocket. 웹 편집기 주소(Origin)와 이번 실행의 짝짓기 토큰이 모두 맞을 때만 받는다. 한 번에 탭 하나.
//    - AI 실행기 쪽: HTTP. 실행기만 아는 다른 토큰이 있어야 하고, 브라우저가 보낸 요청(Origin 이 붙은 것)은 받지 않는다.
//  · 웹이 시킬 수 있는 것은 정해진 두 AI 를 켜고 끄는 것뿐이다. 명령·경로는 받지 않는다.
//  · 탭과 끊기고 GRACE 안에 다시 이어지지 않으면 AI 실행기를 끈다. 창을 닫으면 모두 끝난다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { codexFolders } from '../../server/codex-locate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
// 묶음(build.mjs)에서는 옆의 파일을, 저장소에서 바로 켜면 원본을 쓴다
const beside = (...names) => names.map(name => path.resolve(here, name)).find(file => fs.existsSync(file));
const { version } = JSON.parse(fs.readFileSync(beside('package.json', '../desktop/package.json'), 'utf8')), WORKER = beside('runner/ai-worker.mjs', '../../scripts/ai-worker.mjs');
const SITE = process.env.HWPX_WEB_AI_SITE || 'https://nagmint12.github.io/hwpxcowork/';   // 바꾸는 것은 시험·직접 배포한 사이트용
const ORIGIN = new URL(SITE).origin;
const GRACE = Number(process.env.HWPX_WEB_AI_GRACE_MS) || 20000;
const home = process.env.HWPX_WEB_AI_HOME || path.join(os.homedir(), 'hwpx-cowork-web');
const PROVIDERS = { 'claude-code': 'claude', codex: 'codex' };
const CHUNK = 512 * 1024, MAX_IN = 80 * 1024 * 1024, MAX_BODY = 128 * 1024 * 1024, BEAT = 10000;
const pairing = crypto.randomBytes(32).toString('hex'), token = crypto.randomBytes(32).toString('hex');   // 브라우저용 · 실행기용
const say = line => console.log(line);

if (Number(process.versions.node.split('.')[0]) < 22) { console.error('Node.js 22 이상이 필요합니다. 지금 판: ' + process.version + '\nhttps://nodejs.org 에서 새 판을 설치하세요.'); process.exit(1); }
fs.mkdirSync(home, { recursive: true });
const logFile = path.join(home, 'connector.log');
try { if (fs.statSync(logFile).size > 1024 * 1024) fs.renameSync(logFile, logFile + '.old'); } catch { /* 처음 */ }
const log = line => { try { fs.appendFileSync(logFile, `${new Date().toISOString()} ${line}\n`); } catch { /* 기록 실패는 무시 */ } };
const same = (given, want) => { const a = Buffer.from(String(given || '')), b = Buffer.from(want); return a.length === b.length && crypto.timingSafeEqual(a, b); };

// ── 브라우저 탭 ──
let page = null, clis = null, everConnected = false, leaving = null; const waiting = new Set();
const send = value => { if (page?.readyState === 1) page.send(JSON.stringify(value)); };
/** 탭이 이어질 때까지 기다린다 — 새로 고침하는 몇 초 동안 AI 의 요청이 실패하지 않게 */
const connected = () => (page ? Promise.resolve(true) : new Promise(resolve => { const done = ok => { clearTimeout(timer); waiting.delete(done); resolve(ok); }; const timer = setTimeout(done, GRACE, false); waiting.add(done); }));
const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_IN, handleProtocols: () => 'hwpx-ai' });

// ── 이 PC 안의 주소 ──
const calls = new Map(); let seq = 0;
const local = req => req.headers.host === `127.0.0.1:${server.address().port}`;
const server = http.createServer(async (req, res) => {
  const refuse = (status, error, message) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' }); res.end(JSON.stringify({ error, message })); req.resume(); };
  if (!local(req) || req.headers.origin || req.headers['sec-fetch-site']) return refuse(403, 'FORBIDDEN', '허용하지 않는 요청입니다');
  if (!same(req.headers.authorization, 'Bearer ' + token) && !(req.method === 'GET' && req.url === '/api/config')) return refuse(401, 'unauthorized', '토큰이 올바르지 않습니다');
  const hasBody = Number(req.headers['content-length']) > 0 || !!req.headers['transfer-encoding'];
  if (!await connected()) return refuse(503, 'BROWSER_CLOSED', '웹 편집기 탭과 연결되어 있지 않습니다');
  const id = ++seq, headers = {};
  for (const [name, value] of Object.entries(req.headers)) if (!/^(authorization|host|connection|content-length|transfer-encoding|accept-encoding|expect)$/.test(name)) headers[name] = String(value);
  calls.set(id, res);
  res.on('close', () => { if (calls.delete(id)) send({ t: 'abort', id }); });
  send({ t: 'req', id, method: req.method, path: req.url, headers, body: hasBody });
  if (!hasBody) return;
  let got = 0;
  req.on('data', chunk => {
    got += chunk.length; if (got > MAX_BODY) { calls.delete(id); send({ t: 'abort', id }); req.destroy(); return; }
    for (let at = 0; at < chunk.length; at += CHUNK) send({ t: 'data', id, b64: chunk.subarray(at, at + CHUNK).toString('base64') });
  });
  req.on('end', () => send({ t: 'data', id, b64: '', end: true }));
});
server.requestTimeout = 0;
server.on('upgrade', (req, socket, head) => {
  const refuse = (status, why) => { log('거절 ' + why); socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
  const [name, given] = String(req.headers['sec-websocket-protocol'] || '').split(',').map(s => s.trim());
  if (!local(req) || req.url !== '/browser' || req.headers.origin !== ORIGIN) return refuse('403 Forbidden', '출처 ' + String(req.headers.origin).slice(0, 80));
  if (name !== 'hwpx-ai' || !same(given, pairing)) return refuse('401 Unauthorized', '짝짓기 토큰');
  sockets.handleUpgrade(req, socket, head, attach);
});

function attach(ws) {
  if (page) { const old = page; page = null; dropCalls(); old.close(4001, 'moved'); }
  clearTimeout(leaving); page = ws; ws.alive = true;
  log('탭 연결'); if (!everConnected) say('웹 편집기와 연결됐습니다. 이 창을 닫으면 AI 연결이 끝납니다.'); else say('다시 연결됐습니다.'); everConnected = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', (data, binary) => { ws.alive = true; if (binary) return; let message; try { message = JSON.parse(data.toString('utf8')); } catch { return; } receive(message); });
  ws.on('error', () => {});
  ws.on('close', () => {
    if (page !== ws) return;
    page = null; dropCalls(); log('탭 끊김');
    leaving = setTimeout(() => { if (page) return; const on = runners.size; for (const ai of [...runners.keys()]) stop(ai); if (!quitting) say(`웹 편집기 탭이 닫혔습니다${on ? ' — AI 실행기를 껐습니다' : ''}. 웹 편집기를 다시 열면 이어집니다.`); }, GRACE);
  });
  void clis.then(found => { if (page !== ws) return; send({ t: 'ready', version, clis: found }); for (const [ai, r] of runners) report(ai, r.state, r.line); for (const done of [...waiting]) done(true); });
}
function dropCalls() { for (const [id, res] of calls) { calls.delete(id); if (res.headersSent) res.destroy(); else { res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'BROWSER_CLOSED', message: '웹 편집기 탭과 연결이 끊겼습니다' })); } } }
// 살아 있는지 살피고, 가려진 탭의 서비스 워커가 쉬지 않게 깨운다(가려진 탭의 타이머는 브라우저가 늦춘다)
setInterval(() => { if (!page) return; if (!page.alive) { page.terminate(); return; } page.alive = false; page.ping(); send({ t: 'beat' }); }, BEAT).unref();

// ── AI 실행기 ──
const runners = new Map();
const ESSENTIAL = /^(HWPX_|ANTHROPIC_|OPENAI_|GEMINI_API_KEY|GOOGLE_API_KEY|BAZE_API_KEY|ELECTRON_|NODE_OPTIONS|NODE_PATH|NPM_CONFIG_|CLAUDECODE|CLAUDE_CODE_)/i;
function environment() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !ESSENTIAL.test(key)));
  const key = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'Path';
  env[key] = [env[key], path.dirname(process.execPath), path.join(os.homedir(), '.local/bin'), ...(process.env.APPDATA ? [path.join(process.env.APPDATA, 'npm')] : ['/usr/local/bin', '/opt/homebrew/bin']), ...codexFolders()].filter(Boolean).join(path.delimiter);
  return { ...env, HWPX_COWORK_TOKEN: token, HWPX_COWORK_WORK_ROOT: path.join(home, 'work'), HWPX_COWORK_DEBUG_DIR: path.join(home, 'logs'), HWPX_COWORK_CLI_UPDATE: '0' };
}
const NAMES = { 'claude-code': 'Claude Code', codex: 'Codex' };
function report(ai, state, line = null) { send({ t: 'runner', ai, state, line }); }
function start(ai) {
  if (!Object.hasOwn(PROVIDERS, ai)) return;
  if (runners.has(ai)) { const r = runners.get(ai); if (r.stopped) r.again = true; else report(ai, r.state, r.line); return; }   // 끄는 중이면 끝난 뒤 다시 켠다
  const child = spawn(process.execPath, [WORKER, '--provider', ai, '--url', `http://127.0.0.1:${server.address().port}/mcp`],
    { cwd: home, env: environment(), stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, shell: false });
  const runner = { child, state: 'starting', line: null, stopped: false }; runners.set(ai, runner);
  report(ai, 'starting'); log(`${ai} 실행기 시작 pid ${child.pid}`);
  let text = '';
  child.stderr.setEncoding('utf8').on('data', part => {
    text += part; const lines = text.split(/\r?\n/); text = lines.pop();
    for (const raw of lines) {
      const line = raw.replace(/^\[hwpx 개인 AI\]\s*/, '').trim(); if (!line) continue;
      log(`${ai} ${line}`); runner.line = line.slice(0, 300);
      if (/자동 처리를 시작했습니다/.test(line)) { runner.state = 'on'; runner.line = null; say(`${NAMES[ai]} 켜짐`); }
      report(ai, runner.state, runner.line);
    }
  });
  const ended = why => { if (runners.get(ai) !== runner) return; runners.delete(ai); log(`${ai} 실행기 끝 ${why}`); say(`${NAMES[ai]} 꺼짐${runner.stopped ? '' : ' — ' + (runner.line || why)}`); report(ai, runner.stopped ? 'off' : 'failed', runner.stopped ? null : runner.line || '실행기가 끝났습니다.'); if (runner.again && !quitting) start(ai); };
  child.once('error', error => { runner.line = error.message; ended(error.message); });
  child.once('exit', code => ended('코드 ' + code));
}
function stop(ai) {
  const runner = runners.get(ai); if (!runner) { if (Object.hasOwn(PROVIDERS, ai)) report(ai, 'off'); return; }
  runner.stopped = true; runner.again = false;
  if (process.platform === 'win32') spawnSync('taskkill.exe', ['/PID', String(runner.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 15000 });
  else runner.child.kill('SIGTERM');
}

function receive(message) {
  if (message.t === 'start') return start(message.ai);
  if (message.t === 'stop') return stop(message.ai);
  const res = calls.get(message.id); if (!res) return;
  if (message.t === 'head') { const headers = { ...message.headers }; delete headers['content-length']; delete headers['content-encoding']; res.writeHead(message.status, headers); res.flushHeaders(); }
  else if (message.t === 'chunk') res.write(Buffer.from(String(message.b64), 'base64'));
  else if (message.t === 'end') { calls.delete(message.id); res.end(); }
  else if (message.t === 'fail') { calls.delete(message.id); if (res.headersSent) res.destroy(); else { res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: 'BROWSER', message: String(message.message) })); } }
}
let quitting = false;
function quit(code) {
  if (quitting) return; quitting = true;
  for (const ai of [...runners.keys()]) stop(ai);
  log('연결 끝'); process.exit(code);
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => quit(0));

function cliVersion(command) {
  // 고정된 이름 두 개뿐이라 셸(.cmd 찾기)을 거쳐도 바깥에서 준 값이 들어가지 않는다
  const env = environment(); delete env.HWPX_COWORK_TOKEN;
  return new Promise(resolve => {
    const child = spawn(`${command} --version`, { env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = ''; const timer = setTimeout(() => { child.kill(); resolve(null); }, 8000);
    child.stdout.on('data', part => { out += part; }); child.on('error', () => { clearTimeout(timer); resolve(null); });
    child.on('close', code => { clearTimeout(timer); resolve(code === 0 ? /\d+\.\d+\.\d+/.exec(out)?.[0] || null : null); });
  });
}
function openBrowser(url) {
  const [command, args] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'start', '""', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', windowsHide: true, detached: process.platform !== 'win32', windowsVerbatimArguments: process.platform === 'win32' });
  child.on('error', () => say('브라우저를 열지 못했습니다. 이 주소를 크롬에 붙여 넣으세요:\n' + url)); child.unref();
}
clis = Promise.all([cliVersion('claude'), cliVersion('codex')]).then(([claude, codex]) => ({ 'claude-code': claude, codex }));
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address(), url = `${SITE}#connect=${port}.${pairing}`;   // # 뒤는 웹 서버로 가지 않는다
  log(`연결 시작 ${version} 포트 ${port}`);
  say(`HWPX Cowork 웹 AI 연결 ${version}\n브라우저에서 웹 편집기를 엽니다. 브라우저가 ‘이 기기의 다른 앱 및 서비스에 액세스’를 물으면 [허용]을 누르세요.`);
  if (process.env.HWPX_WEB_AI_NO_OPEN) console.log('URL ' + url); else openBrowser(url);
});
