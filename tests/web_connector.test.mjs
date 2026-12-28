// 웹 편집기의 PC 연결 프로그램(deploy/web-connector/host.mjs)과 탭 쪽 다리(deploy/github-pages/browser/ai-bridge.js).
// 브라우저 대신 WebSocket 으로, AI 실행기 대신 가짜 claude 로 — 실제 AI·웹 사이트를 부르지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { allowed, readLink } from '../deploy/github-pages/browser/ai-bridge.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), ORIGIN = 'https://web.example';
const wait = ms => new Promise(r => setTimeout(r, ms));
async function connector(t, { grace = 600, setup = null } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-web-ai-'));
  // 정해진 이름의 AI 프로그램이 하나도 없는 PC 처럼(이 PC 의 실제 구독 AI 를 켜지 않는다)
  const env = { SystemRoot: process.env.SystemRoot, ComSpec: process.env.ComSpec, PATH: process.env.SystemRoot ? path.join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin', TEMP: os.tmpdir(), TMP: os.tmpdir(), USERPROFILE: home, HOME: home,
    HWPX_WEB_AI_SITE: ORIGIN + '/app/', HWPX_WEB_AI_NO_OPEN: '1', HWPX_WEB_AI_HOME: home, HWPX_WEB_AI_GRACE_MS: String(grace), HWPX_AI_REGISTRY: '0', ...setup?.(home) };
  const child = spawn(process.execPath, [path.join(root, 'deploy/web-connector/host.mjs')], { env, windowsHide: true });
  let out = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { out += d; });
  t.after(async () => { child.kill(); await new Promise(r => (child.exitCode == null && child.signalCode == null ? child.once('exit', r) : r())); fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  for (let i = 0; i < 100 && !/URL /.test(out); i++) await wait(50);
  const url = new URL(/URL (\S+)/.exec(out)?.[1] || assert.fail(out)), link = readLink(url.hash);
  assert.equal(url.origin + url.pathname, ORIGIN + '/app/'); assert.ok(link, '주소의 # 조각에 포트와 토큰');
  return { ...link, home, output: () => out, child };
}
/** 탭 흉내: 온 요청을 answer 로 답한다 */
function tab(link, { origin = ORIGIN, token = link.token, protocols = ['hwpx-ai', token], answer = null, path: at = '/browser', headers } = {}) {
  const ws = new WebSocket(`ws://127.0.0.1:${link.port}${at}`, protocols, { origin, headers }), seen = [];
  const box = { ws, seen, closed: new Promise(r => ws.on('close', code => r(code))), opened: new Promise((ok, no) => { ws.on('open', () => ok(true)); ws.on('error', no); ws.on('unexpected-response', (_q, r) => { no(Object.assign(new Error('거절'), { status: r.statusCode })); }); }) };
  box.opened.catch(() => {});
  const bodies = new Map();
  ws.on('message', async data => {
    const m = JSON.parse(data); seen.push(m);
    const reply = async (id, body) => { const r = await answer?.(seen.find(x => x.t === 'req' && x.id === id), body); if (!r) return; ws.send(JSON.stringify({ t: 'head', id, status: r.status || 200, headers: { 'content-type': 'text/plain', ...r.headers } })); for (const c of r.chunks || []) { ws.send(JSON.stringify({ t: 'chunk', id, b64: Buffer.from(c).toString('base64') })); await wait(20); } if (!r.open) ws.send(JSON.stringify({ t: 'end', id })); };
    if (m.t === 'req') { if (m.body) bodies.set(m.id, []); else await reply(m.id, null); }
    if (m.t === 'data') { bodies.get(m.id).push(Buffer.from(m.b64, 'base64')); if (m.end) await reply(m.id, Buffer.concat(bodies.get(m.id))); }
  });
  box.until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { const hit = seen.find(fn); if (hit) return hit; await wait(20); } assert.fail('오지 않음: ' + JSON.stringify(seen).slice(0, 400)); };
  return box;
}
/** 실행기 쪽 주소를 부른다. 실행기만 아는 토큰이 맞는 길은 tests/ui_pages_ai.py 가 실제 실행기로 본다 */
const call = (link, { path: at = '/api/config', method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const q = http.request({ host: '127.0.0.1', port: link.port, path: at, method, headers }, r => { const parts = []; r.on('data', d => parts.push(d)); r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, text: Buffer.concat(parts).toString() })); });
  q.on('error', reject); q.end(body);
});

test('주소의 # 조각과 실행기에 여는 길', () => {
  const token = 'a'.repeat(64);
  assert.deepEqual(readLink('#connect=4321.' + token), { port: 4321, token });
  for (const bad of ['', '#/doc/x', '#connect=4321', '#connect=99999.' + token, '#connect=4321.' + 'A'.repeat(64), '#connect=4321.' + token + '&x=1']) assert.equal(readLink(bad), null, bad);
  for (const [m, p] of [['POST', '/mcp'], ['GET', '/api/config'], ['GET', '/api/agent/events'], ['POST', '/api/docs/ab/requests/3/start'], ['GET', '/api/docs/ab/attachments/2/file'], ['PUT', '/api/me/ai-run/catalog']]) assert.ok(allowed(m, p), m + p);
  for (const [m, p] of [['DELETE', '/api/docs/ab'], ['POST', '/api/docs/ab/requests/3/resolve'], ['POST', '/api/docs'], ['GET', '/api/docs'], ['PUT', '/api/me/ai-run'], ['POST', '/api/pages/ai'], ['GET', '/api/docs/ab/file'], ['GET', '/mcp/../api/docs'], ['GET', '/api/configx']]) assert.ok(!allowed(m, p), m + p);
});

test('출처·토큰·주소가 하나라도 틀리면 브라우저 연결을 받지 않는다', async t => {
  const link = await connector(t);
  for (const [why, options, status] of [['다른 사이트', { origin: 'https://evil.example' }, 403], ['비슷한 사이트', { origin: ORIGIN + '.evil.example' }, 403], ['출처 없음', { origin: null }, 403], ['토큰 없음', { protocols: ['hwpx-ai'] }, 401],
    ['틀린 토큰', { token: 'b'.repeat(64) }, 401], ['다른 길', { path: '/other' }, 403], ['다른 이름으로 온 요청(DNS 바꿔치기)', { headers: { Host: 'web.example:' + link.port } }, 403]]) {
    await assert.rejects(tab(link, options).opened, e => (assert.equal(e.status, status, why), true), why);
  }
  const good = tab(link); await good.opened; const ready = await good.until(m => m.t === 'ready');
  assert.deepEqual(Object.keys(ready.clis), ['claude-code', 'codex', 'antigravity']); assert.equal(good.ws.protocol, 'hwpx-ai', '토큰을 되돌려 주지 않는다');
  assert.ok(!fs.readFileSync(path.join(link.home, 'connector.log'), 'utf8').includes(link.token), '기록에 토큰이 없다');
});

test('실행기 쪽 주소: 브라우저가 보낸 요청·토큰 없는 요청은 거절, 상태 확인은 탭으로 넘겨 답한다', async t => {
  const link = await connector(t), page = tab(link, { answer: async req => ({ chunks: ['가', '나', ' ' + req.path], headers: { 'content-length': '3' } }) }); await page.until(m => m.t === 'ready');
  const host = { Host: '127.0.0.1:' + link.port };
  assert.equal((await call(link, { headers: { ...host, Origin: ORIGIN } })).status, 403);
  assert.equal((await call(link, { headers: { ...host, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await call(link, { headers: { Host: 'web.example' } })).status, 403);
  for (const at of ['/mcp', '/api/me', '/api/docs/x/requests/1']) assert.equal((await call(link, { path: at, headers: host })).status, 401, at);
  assert.equal((await call(link, { path: '/mcp', method: 'POST', body: '{}', headers: { ...host, Authorization: 'Bearer ' + link.token } })).status, 401, '브라우저용 토큰은 실행기 주소에 통하지 않는다');
  const ok = await call(link, { headers: host }); assert.equal(ok.status, 200); assert.equal(ok.text, '가나 /api/config');
  assert.equal(page.seen.filter(m => m.t === 'req').length, 1, '거절한 요청은 탭에 가지 않는다');
});

test('탭은 하나: 새 탭이 오면 앞 탭을 닫고, 새로 고침하는 동안의 요청은 이어진 탭이 답한다', async t => {
  const link = await connector(t, { grace: 1500 }), first = tab(link); await first.until(m => m.t === 'ready');
  const second = tab(link, { answer: async () => ({ chunks: ['둘째'] }) }); await second.until(m => m.t === 'ready'); assert.equal(await first.closed, 4001);
  second.ws.close(); await second.closed; await wait(50);
  const pending = call(link, { headers: { Host: '127.0.0.1:' + link.port } }); await wait(200);
  const third = tab(link, { answer: async () => ({ chunks: ['셋째'] }) }); await third.until(m => m.t === 'ready');
  assert.equal((await pending).text, '셋째');
  third.ws.close(); await third.closed;
  assert.equal((await call(link, { headers: { Host: '127.0.0.1:' + link.port } })).status, 503, '다시 이어지지 않으면 기다린 뒤 알린다');
});

test('켤 수 있는 것은 정해진 세 AI 뿐이고, 없는 PC 에서는 까닭을 알린다', async t => {
  const link = await connector(t), page = tab(link, { answer: async () => ({ status: 404 }) }); await page.until(m => m.t === 'ready');
  for (const ai of ['cmd', '../x', '__proto__', 'constructor', '', null]) page.ws.send(JSON.stringify({ t: 'start', ai }));
  page.ws.send('{잘못된'); page.ws.send(JSON.stringify({ t: 'end', id: 99 }));
  await wait(300); assert.equal(page.seen.filter(m => m.t === 'runner').length, 0);
  page.ws.send(JSON.stringify({ t: 'start', ai: 'claude-code' }));
  await page.until(m => m.t === 'runner' && m.state === 'starting');
  const failed = await page.until(m => m.t === 'runner' && m.state === 'failed', 20000); assert.match(failed.line, /Claude Code/);
  page.ws.send(JSON.stringify({ t: 'stop', ai: 'codex' })); await page.until(m => m.t === 'runner' && m.ai === 'codex' && m.state === 'off');
});

// Codex 데스크톱 앱만 있는 PC(PATH 에 codex 없음)를 탐색기에서 켠 꼴 — 2026-12-28 다른 PC 에서 '설치되지 않음'으로 보인 것. 가짜 codex.exe 는 이름만 바꾼 node.exe(--version 만 답한다)
test('PATH 에 없는 데스크톱 앱의 Codex 도 설치된 것으로 알린다', { skip: process.platform !== 'win32' }, async t => {
  const setup = home => { const local = path.join(home, 'AppData', 'Local'), folder = path.join(local, 'OpenAI', 'Codex', 'bin', '0123456789abcdef'); fs.mkdirSync(folder, { recursive: true }); fs.copyFileSync(process.execPath, path.join(folder, 'codex.exe')); return { LOCALAPPDATA: local }; };
  const link = await connector(t, { setup }), page = tab(link), ready = await page.until(m => m.t === 'ready', 15000);
  assert.deepEqual(ready.clis, { 'claude-code': null, codex: process.versions.node, antigravity: null });
  // 켜 둔 채 새로 설치한 것은 [실행기 관리]를 다시 열면(scan) 보인다
  const agy = path.join(link.home, 'AppData', 'Local', 'agy', 'bin'); fs.mkdirSync(agy, { recursive: true }); fs.copyFileSync(process.execPath, path.join(agy, 'agy.exe'));
  page.ws.send(JSON.stringify({ t: 'scan' })); const again = await page.until(m => m.t === 'clis', 15000);
  assert.deepEqual(again.clis, { 'claude-code': null, codex: process.versions.node, antigravity: process.versions.node });
});

// 백신 검사로 첫 실행이 느린 PC: 연결은 먼저 되고, 찾은 것은 뒤에 온다(확장은 15초 안에 ready 를 받아야 한다)
test('찾기가 오래 걸려도 연결을 먼저 알리고, 다 찾으면 마저 알린다', async t => {
  const link = await connector(t, { setup: () => ({ HWPX_AI_SCAN_WAIT_MS: '1' }) }), page = tab(link);
  assert.equal((await page.until(m => m.t === 'ready')).clis, null); assert.deepEqual((await page.until(m => m.t === 'clis', 15000)).clis, { 'claude-code': null, codex: null, antigravity: null });
});
