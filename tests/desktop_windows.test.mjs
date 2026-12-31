// Windows 데스크톱 앱(2026-11-17): 운영 방식(혼자/함께/AI 실행기만), 공동 작업용 설정, 외부 접속(터널) 열기·닫기, cloudflared 서명 규칙,
// AI 실행기 관리(runners.mjs — 목록·다른 서버·토큰 보관·켜기/끄기·상태·기록·다시 띄우기)와 그것이 대신하는 루트 실행기 bat.
// 실제 터널·인터넷·Electron·AI CLI 없이 모의 자식 프로세스(또는 가짜 ai-worker 를 단 진짜 setup-worker 프로세스)로 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServerTray } from '../deploy/desktop/server-tray.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { DesktopHost, desktopEnvironment, runnerEnvironment, placeName, loginScript } from '../deploy/desktop/host.mjs';
import { savedMode, saveMode, modeFromArgs, relaunchArgs, MODE_CHOICE, MODES, MODE_LABELS } from '../deploy/desktop/mode.mjs';
import { shareUrlFromLine, signedByCloudflare, findCloudflared, installCloudflared, cloudflaredPath } from '../deploy/desktop/share.mjs';
import { RunnerManager, RUNNER_AIS, RUNNER_STATES, RUNNER_PAYLOAD_FILES, killTree, descendants, LOCAL_SERVER, serverAddress, runnerLine, redact, privateHost, hostLabel } from '../deploy/desktop/runners.mjs';
import { personalConfig, sharedConfig } from '../deploy/portable/personal.mjs';
import { parseWorkerArgs } from '../scripts/ai-worker.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const temporary = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-desktop-win-'));
const cleanup = (dir) => { assert.ok(path.resolve(dir).startsWith(path.resolve(os.tmpdir()) + path.sep)); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); };
const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test('알림 영역은 실제 서버 상태를 표시하고 창 복원과 정상 종료를 요청한다', () => {
  let tray;
  const actions = [];
  class FakeTray {
    constructor() { tray = this; }
    setToolTip(text) { this.tooltip = text; }
    setContextMenu(items) { this.items = items; }
    on(event, handler) { this[event] = handler; }
    destroy() { this.destroyed = true; }
  }
  for (const [mode, name] of [['personal', '개인 서버'], ['shared', '공동 작업 서버']]) {
    const control = createServerTray({ Tray: FakeTray, Menu: { buildFromTemplate: items => items }, icon: {}, mode,
      showWindow: () => actions.push('open'), quit: () => actions.push('quit') });
    assert.equal(tray.tooltip, `HWPX Cowork · ${name} · 시작 중`);
    control.update('ready');
    assert.equal(tray.items[0].label, `${name} · 실행 중`);
    tray.click(); tray.items.find(item => item.label === '앱과 서버 종료').click();
    assert.deepEqual(actions.splice(0), ['open', 'quit']);
    assert.equal(tray.destroyed, undefined, '종료가 취소되면 아이콘을 유지한다');
    control.update('stopping'); assert.equal(tray.items.at(-1).enabled, false);
    control.update('error'); assert.equal(tray.items.at(-1).enabled, true);
    control.destroy(); assert.equal(tray.destroyed, true);
  }
});

test('운영 방식: 명령줄 → 저장값 → 예전 개인용 설치는 개인용 → 처음이면 null(묻기). 세 방식(혼자·함께·AI 실행기만)', () => {
  const dir = temporary();
  try {
    assert.equal(modeFromArgs(['app.exe', '--mode', 'shared']), 'shared');
    assert.equal(modeFromArgs(['--mode=personal']), 'personal');
    assert.equal(modeFromArgs(['--mode', 'runner']), 'runner');
    assert.equal(modeFromArgs(['--mode', 'server']), null);
    assert.equal(savedMode(dir), null);
    fs.mkdirSync(path.join(dir, 'personal')); fs.writeFileSync(path.join(dir, 'personal', 'config.json'), '{}');
    assert.equal(savedMode(dir), 'personal', '방식을 고르기 전 판의 개인용 설치');
    saveMode(dir, 'shared'); assert.equal(savedMode(dir), 'shared');
    saveMode(dir, 'runner'); assert.equal(savedMode(dir), 'runner');
    assert.throws(() => saveMode(dir, 'admin'));
    assert.deepEqual(relaunchArgs(['--verbose', '--mode', 'shared', '--mode=personal', 'x']), ['--verbose', 'x']);
    assert.deepEqual(MODES, ['personal', 'shared', 'runner']);
    assert.deepEqual(MODE_CHOICE.modes, MODES); assert.equal(MODE_CHOICE.buttons.length, 3);
    assert.equal(MODE_CHOICE.modes[0], 'personal', '창을 닫으면(취소) 혼자 쓰기');
    for (const m of MODES) assert.ok(MODE_LABELS[m]);
    assert.match(MODE_CHOICE.detail, /AI 실행기만/);
  } finally { cleanup(dir); }
});

test('공동 작업용 첫 설정: PC 폴더 연결 끔·변경 요청 규칙은 예제대로, 나머지는 개인용과 같음(127.0.0.1·관리자 한 명)', () => {
  const example = JSON.parse(fs.readFileSync(path.join(root, 'config.example.json'), 'utf8'));
  const p = personalConfig(example, { name: '나', port: 8790, token: 't'.repeat(32) });
  const s = sharedConfig(example, { name: '나', port: 8790, token: 't'.repeat(32) });
  assert.equal(p.local.enabled, true); assert.equal(s.local.enabled, false);
  assert.deepEqual(s.changeRequests, example.changeRequests); assert.equal(s.personal.app, false);
  assert.equal(s.host, '127.0.0.1'); assert.equal(s.users.length, 1); assert.equal(s.users[0].role, 'admin');
  assert.equal(s.ai.enabled, false); assert.equal(s.publicUrl, undefined);
});

test('데스크톱 환경: 공동 작업용·실행기만은 PC 폴더 연결 환경 변수를 켜지 않고, 안내 글은 Windows 에서 "이 PC"', () => {
  assert.equal(desktopEnvironment({}, '/u', '/n/node.exe', 'personal').HWPX_COWORK_LOCAL, '1');
  assert.equal(desktopEnvironment({ HWPX_COWORK_LOCAL: '1' }, '/u', '/n/node.exe', 'shared').HWPX_COWORK_LOCAL, undefined);
  assert.equal(desktopEnvironment({}, '/u', '/n/node.exe', 'runner').HWPX_COWORK_LOCAL, undefined);
  assert.equal(placeName('win32'), '이 PC'); assert.equal(placeName('darwin'), '내 Mac');
  // AI 진단 기록은 설치 폴더(작업 폴더)가 아니라 그 운영 방식의 설정 폴더 아래 — 실행기 환경도 같은 곳(2026-12-02)
  for (const mode of ['personal', 'shared', 'runner']) {
    const userdata = path.join(os.tmpdir(), '한글 경로 ' + mode);
    const env = desktopEnvironment({ HWPX_COWORK_DEBUG_DIR: 'C:\\Program Files\\x\\logs\\ai-debug' }, userdata, '/n/node.exe', mode);
    assert.equal(env.HWPX_COWORK_DEBUG_DIR, path.join(userdata, 'logs', 'ai-debug'));
    assert.equal(runnerEnvironment(env).HWPX_COWORK_DEBUG_DIR, path.join(userdata, 'logs', 'ai-debug'));
  }
  const dir = temporary();
  try {
    const host = new DesktopHost({ payload: root, node: process.execPath, userdata: dir, mode: 'shared', platform: 'win32' });
    assert.match(host.state.message, /이 PC/); assert.equal(host.state.shareSupported, true); assert.equal(host.state.mode, 'shared');
    assert.equal(new DesktopHost({ payload: root, node: process.execPath, userdata: dir, platform: 'win32' }).state.shareSupported, false, '개인용은 외부 접속 없음');
    assert.equal(new DesktopHost({ payload: root, node: process.execPath, userdata: dir, mode: 'shared', platform: 'darwin' }).state.shareSupported, false, 'Mac 은 아직 없음');
  } finally { cleanup(dir); }
});

// quick-tunnel.mjs 를 흉내 내는 자식: 'stop' 을 받으면 공유 주소를 되돌리고 끝난다
function fakeTunnel({ lines = [], failWith = null } = {}) {
  const calls = [];
  const spawnImpl = (file, args, options) => {
    calls.push({ file, args, options });
    const child = new EventEmitter();
    child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.exitCode = null; child.connected = true;
    child.send = (m) => { if (m === 'stop') setImmediate(() => { child.exitCode = 0; child.connected = false; child.emit('exit', 0); }); };
    child.kill = () => child.send('stop');
    setImmediate(() => {
      if (failWith) { child.stderr.write(`[오류] ${failWith}\n`); setImmediate(() => { child.exitCode = 1; child.emit('exit', 1); }); return; }
      for (const l of lines) child.stdout.write(l + '\n');
    });
    return child;
  };
  return { spawnImpl, calls };
}

test('외부 접속 열기: quick-tunnel 을 cloudflared 경로와 IPC 로 띄우고 발급 주소를 상태에 싣는다 → 닫기는 IPC stop', async () => {
  const dir = temporary();
  const { spawnImpl, calls } = fakeTunnel({ lines: ['Cloudflare Quick Tunnel 을 엽니다', '   - 웹:  https://calm-river-12.trycloudflare.com/', '   - MCP: https://calm-river-12.trycloudflare.com/mcp'] });
  const host = new DesktopHost({ payload: root, node: process.execPath, userdata: dir, mode: 'shared', platform: 'win32', spawnImpl });
  host.state.phase = 'ready';
  const states = []; host.on('state', (s) => states.push(s.share));
  try {
    const url = await host.openShare('C:\\tools\\cloudflared.exe');
    assert.equal(url, 'https://calm-river-12.trycloudflare.com');
    assert.equal(host.state.share, 'on'); assert.equal(host.state.shareUrl, url);
    assert.ok(calls[0].args.some((a) => a.endsWith(path.join('scripts', 'quick-tunnel.mjs'))));
    assert.deepEqual(calls[0].args.slice(-2), ['--cloudflared', 'C:\\tools\\cloudflared.exe']);
    assert.ok(calls[0].options.stdio.includes('ipc'), '정상 종료(공유 주소 되돌리기)는 IPC 로');
    assert.equal(calls[0].options.env.HWPX_COWORK_CONFIG, path.join(dir, 'config.json'));
    await assert.rejects(host.openShare('x'), /이미 열려/);
    await host.closeShare();
    assert.equal(host.state.share, 'off'); assert.equal(host.tunnel, null);
    assert.deepEqual(states.slice(0, 2), ['opening', 'on']);
  } finally { cleanup(dir); }
});

test('외부 접속 실패: 주소 전에 끝나면 오류 글(quick-tunnel 의 [오류] 줄)을 알리고 상태는 error', async () => {
  const dir = temporary();
  const { spawnImpl } = fakeTunnel({ failWith: '60초 안에 터널이 열리지 않았습니다.' });
  const host = new DesktopHost({ payload: root, node: process.execPath, userdata: dir, mode: 'shared', platform: 'win32', spawnImpl });
  host.state.phase = 'ready';
  try {
    await assert.rejects(host.openShare('cf.exe'), /60초 안에 터널이 열리지 않았습니다/);
    assert.equal(host.state.share, 'error'); assert.equal(host.tunnel, null);
    host.state.phase = 'starting';
    await assert.rejects(host.openShare('cf.exe'), /준비된 뒤/);
  } finally { cleanup(dir); }
});

test('cloudflared: 주소 줄 읽기·서명 규칙(Cloudflare 유효 서명만)·찾는 순서·서명이 틀리면 지우고 거절', async () => {
  assert.equal(shareUrlFromLine('   - 웹:  https://Calm-1.trycloudflare.com/'), 'https://calm-1.trycloudflare.com');
  assert.equal(shareUrlFromLine('2026 INF |  https://api.trycloudflare.com'), null);
  assert.equal(signedByCloudflare({ status: 'Valid', subject: 'CN="Cloudflare, Inc.", O="Cloudflare, Inc.", L=San Francisco' }), true);
  assert.equal(signedByCloudflare({ status: 'NotSigned', subject: '' }), false);
  assert.equal(signedByCloudflare({ status: 'Valid', subject: 'CN=Someone, O=Other' }), false);
  const dir = temporary();
  try {
    const exists = (p) => p === path.join('C:', 'bin', 'cloudflared.exe');
    assert.equal(findCloudflared(dir, { env: { PATH: [path.join('C:', 'bin')].join(path.delimiter) }, exists }), path.join('C:', 'bin', 'cloudflared.exe'));
    assert.equal(findCloudflared(dir, { env: {}, exists: () => false }), null);
    const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => new TextEncoder().encode('MZ fake').buffer });
    await assert.rejects(installCloudflared(dir, { fetchImpl, signature: () => ({ status: 'NotSigned', subject: '' }) }), /서명을 확인하지 못해/);
    assert.equal(fs.existsSync(cloudflaredPath(dir)), false); assert.equal(fs.existsSync(cloudflaredPath(dir) + '.part'), false);
    const file = await installCloudflared(dir, { fetchImpl, signature: () => ({ status: 'Valid', subject: 'O="Cloudflare, Inc."' }) });
    assert.equal(file, cloudflaredPath(dir)); assert.equal(fs.readFileSync(file, 'utf8'), 'MZ fake');
    assert.equal(findCloudflared(dir, { env: {} }), file, '앱이 받아 둔 것을 먼저');
  } finally { cleanup(dir); }
});

// ── AI 실행기(runners.mjs) ──────────────────────────────────────────────────────────────────────
const TOKEN = 'remote-token-NEVER-IN-LOGS-0123456789';
const LOCAL_TOKEN = 'local-admin-token-NEVER-IN-LOGS-9876';
// safeStorage 대역: 되돌릴 수 있지만 평문이 보이지 않는 암호문
const vault = { available: () => true, encrypt: (text) => `sealed:${Buffer.from(text).reverse().toString('base64')}`, decrypt: (sealed) => Buffer.from(String(sealed).slice(7), 'base64').reverse().toString() };
function fakeFetch({ me = { name: '홍길동', role: 'editor' }, meStatus = 200, config = { features: { mcp3: true, mcp2: false, mcpDefault: 'v3', runnerRest: 1 } }, meText = null } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), auth: init.headers?.Authorization || null, redirect: init.redirect });
    const u = new URL(url);
    if (u.pathname.endsWith('/api/me')) return { ok: meStatus >= 200 && meStatus < 300, status: meStatus, json: async () => { if (meText) throw new SyntaxError('not json'); return me; } };
    if (u.pathname.endsWith('/api/config')) return { ok: true, status: 200, json: async () => config };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { fetchImpl, calls };
}
// setup-worker.mjs 를 흉내 내는 자식: 'stop'(IPC)을 받으면 끝나고, 'exit' 뒤 출력이 닫히면 'close'
function fakeRunners() {
  const children = [];
  const launch = (args, env) => {
    const child = new EventEmitter();
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, signalCode: null, connected: true, pid: 4000 + children.length, sent: [], args, env, exitOnStop: true });
    child.send = (m) => { child.sent.push(m); if (m === 'stop' && child.exitOnStop) setImmediate(() => child.exit(0)); };
    child.exit = (code = 0) => {
      if (child.exitCode !== null) return;
      child.exitCode = code; child.connected = false; child.emit('exit', code, null);
      setImmediate(() => { child.stdout.end(); child.stderr.end(); child.emit('close', code, null); });
    };
    child.say = (text) => child.stderr.write(`[hwpx 개인 AI] ${text}\n`);
    children.push(child);
    return child;
  };
  return { launch, children };
}
// 다시 띄우기·정상 종료 기다림을 손으로 진행하는 타이머
function fakeTimers() {
  let seq = 0; const pending = new Map();
  return {
    setTimeout(fn, ms) { const id = ++seq; pending.set(id, { fn, ms }); return id; },
    clearTimeout(id) { pending.delete(id); },
    delays: () => [...pending.values()].map((t) => t.ms).sort((a, b) => a - b),
    run(ms) { let ran = 0; for (const [id, t] of [...pending]) if (t.ms === ms) { pending.delete(id); t.fn(); ran++; } return ran; },
  };
}
function manager(dir, options = {}) {
  const runners = fakeRunners(); const timers = fakeTimers(); const { fetchImpl, calls } = fakeFetch(options.fetch);
  const prepared = []; const killed = [];
  const m = new RunnerManager({
    dir, vault, launch: runners.launch, timers, fetchImpl,
    prepare: options.prepare || (async (ai, opts) => { prepared.push({ ai, interactive: opts.interactive }); }),
    cancelPrepare: options.cancelPrepare || (() => {}),
    local: options.local || (() => ({ mcpUrl: 'http://127.0.0.1:47123/mcp', token: LOCAL_TOKEN })),
    env: () => ({ PATH: 'x', HWPX_COWORK_DESKTOP_MANAGED: '1' }),
    kill: (child) => { killed.push(child.pid); child.exit(1); },
    now: options.now || Date.now, localSupported: options.localSupported, migrate: options.migrate,
    timing: { restartDelays: [5000, 15000, 45000], stableMs: 600000, quietMs: 45000, stopMs: 45000, killWaitMs: 5000, ...options.timing },
  });
  return { m, runners, timers, calls, prepared, killed };
}
const view = (m, id) => m.snapshot().runners.find((r) => r.id === id);
const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath ?? e.path, e.name));

test('다른 서버 주소: https://…/·…/mcp·스킴 없이 → 기준 주소와 MCP 주소, 인터넷 http·인증정보·?# 는 거절', () => {
  assert.deepEqual(serverAddress('https://cowork.example.com/'), { base: 'https://cowork.example.com/', mcpUrl: 'https://cowork.example.com/mcp' });
  assert.deepEqual(serverAddress('https://cowork.example.com/mcp'), serverAddress('cowork.example.com'));
  assert.deepEqual(serverAddress(' https://x.example/hwpx/mcp/ '), { base: 'https://x.example/hwpx/', mcpUrl: 'https://x.example/hwpx/mcp' });
  assert.equal(serverAddress('http://localhost:8787').mcpUrl, 'http://localhost:8787/mcp', '이 PC 의 운영 서버');
  assert.equal(serverAddress('http://192.168.0.10:8787/').base, 'http://192.168.0.10:8787/');
  assert.throws(() => serverAddress('http://cowork.example.com'), /https/);
  assert.throws(() => serverAddress('https://me:pw@cowork.example.com'), /아이디·비밀번호/);
  assert.throws(() => serverAddress('https://cowork.example.com/?token=x'), /\? 나 #/);
  assert.throws(() => serverAddress('ftp://cowork.example.com'), /https/);
  assert.throws(() => serverAddress(''), /주소/);
  for (const h of ['localhost', '127.0.0.1', '[::1]', '10.1.2.3', '172.20.0.1', '192.168.1.5', '100.100.1.1', 'nas.local']) assert.equal(privateHost(h), true, h);
  for (const h of ['8.8.8.8', '172.32.0.1', 'cowork.example.com', '100.128.0.1']) assert.equal(privateHost(h), false, h);
  assert.equal(hostLabel('https://x.example/hwpx/'), 'x.example/hwpx');
});

test('실행기 줄 읽기: server/worker.js·ai-worker.mjs 가 남기는 줄 → 연결됨·처리 중·끝·다시 시도·스스로 멈춤·시작 점검 실패', () => {
  const k = (text) => runnerLine(`[hwpx 개인 AI] ${text}`);
  assert.deepEqual(k('홍길동의 요청을 처리합니다.'), { kind: 'user', user: '홍길동', text: '홍길동의 요청을 처리합니다.' });
  assert.equal(k('김의진의 요청을 처리합니다.').user, '김의진');
  assert.equal(k('자동 처리를 시작했습니다. 종료하려면 Ctrl+C를 누르세요.').kind, 'ready');
  // 2026-12-03: MCP 는 v3 하나 — server/worker.js 가 실제로 남기는 줄(ask 포함). 예전 연결(v1) Claude 줄 'MCP로 요청 전문…' 은 실행기에서 지웠다
  assert.equal(k('Codex가 작업 도구(task·read·ask·edit·finish)로 필요한 범위만 읽고 결과를 직접 등록합니다.').kind, 'working');
  assert.equal(k('API 모델이 작업 도구(read·ask·edit·finish)로 필요한 범위만 읽고 결과를 직접 등록합니다.').kind, 'working');
  assert.equal(k('모델 gpt-5.5 · 추론 강도 high(웹 설정)').kind, 'working');
  assert.equal(k('Codex 판단 실패로 기본 설정 사용: gpt-5 · 추론 강도 기본').kind, 'working', '"실패"가 들어 있어도 처리 중 줄');
  assert.equal(k('Codex MCP 작업을 완료했습니다. 결과는 편집기에서 확인할 수 있습니다.').kind, 'done');
  assert.equal(k('내 AI 작업 한 건을 완료했습니다. 결과는 편집기에서 확인할 수 있습니다.').kind, 'done');
  assert.equal(k('Codex가 수행하지 못한 사유를 MCP에 등록했습니다.').kind, 'done');
  assert.equal(k('요청 알림 연결을 다시 시도합니다.').kind, 'retry');
  assert.equal(k('중앙 서버 연결을 확인한 뒤 다시 시도합니다.').kind, 'retry');
  assert.equal(k('개인 AI 실행기를 중지합니다. 로그인·사용 권한·모델·API 도구 설정을 점검하고 다시 켜 주세요. 남은 대기 요청은 유지됩니다.').kind, 'stopping');
  assert.deepEqual([k('codex login으로 본인 ChatGPT 계정에 로그인해 주세요.').kind, k('codex login으로 본인 ChatGPT 계정에 로그인해 주세요.').config], ['failed', true]);
  assert.equal(k('중앙 서버를 최신 버전으로 업데이트하세요. 이 실행기는 MCP v3 와 실행기 제어 REST(2026-12-03 이후 서버)가 필요합니다.').config, true);
  assert.equal(k('MCP 는 v3 만 지원합니다 — v3 로 연결합니다').kind, 'info', '예전 값 --mcp 1·2 안내는 오류가 아니다');
  assert.equal(k('중앙 서버 주소와 본인 HWPX 토큰을 확인하세요.').config, false, '주소·토큰(일시적인 502 등)은 다시 띄워 본다');
  assert.equal(k('실행하지 못했습니다. 중앙 주소·본인 토큰·로그인·모델 설정을 확인해 주세요.').config, false, '네트워크 오류일 수 있다');
  assert.equal(k('AI 사용량: 입력 10, 캐시 0, 출력 5').kind, 'info');
  assert.equal(runnerLine('Error: something').kind, null);
  // 줄 글의 출처와 맞춘다 — 실행기 쪽 문구가 바뀌면 이 시험이 runnerLine 을 고치라고 알린다
  const worker = fs.readFileSync(path.join(root, 'server/worker.js'), 'utf8'); const aiWorker = fs.readFileSync(path.join(root, 'scripts/ai-worker.mjs'), 'utf8');
  for (const phrase of ['작업 도구(task·read·ask·edit·finish)로', '작업 도구(read·ask·edit·finish)로', 'MCP 작업을 완료했습니다', '작업 한 건을 완료했습니다', '사유를 MCP에 등록했습니다', '다시 시도합니다', '실행기를 중지합니다', '[hwpx 개인 AI]', '모델 ${run.model']) assert.ok(worker.includes(phrase), `server/worker.js: ${phrase}`);
  for (const phrase of ['의 요청을 처리합니다.', '자동 처리를 시작했습니다', '[hwpx 개인 AI]', '이 실행기는 MCP v3 와 실행기 제어 REST(2026-12-03 이후 서버)가 필요합니다.', 'MCP 는 v3 만 지원합니다 — v3 로 연결합니다']) assert.ok(aiWorker.includes(phrase), `scripts/ai-worker.mjs: ${phrase}`);
  assert.equal(redact(`token ${TOKEN} again ${TOKEN}`, [TOKEN]), 'token *** again ***');
});

test('다른 서버 추가: /api/me·/api/config 확인 → 토큰은 safeStorage 암호문으로만 저장(목록·기록·명령줄에 없음), 실행기에는 환경 변수로', async () => {
  const dir = temporary();
  try {
    const { m, runners, calls } = manager(dir);
    const server = await m.addServer({ url: 'https://cowork.example.com/mcp', token: ` ${TOKEN} ` });
    assert.deepEqual([server.url, server.host, server.user, server.roleLabel, server.mcp3], ['https://cowork.example.com/', 'cowork.example.com', '홍길동', '편집자', true]);
    assert.deepEqual(calls.map((c) => [new URL(c.url).pathname, c.auth, c.redirect]), [['/api/me', `Bearer ${TOKEN}`, 'error'], ['/api/config', null, 'error']], '토큰은 /api/me 머리글로만');
    const runner = m.addRunner({ ai: 'codex', server: server.id });
    assert.deepEqual([runner.mcp, runner.autoStart, runner.state, runner.stateLabel], [3, true, 'off', '꺼짐'], '기본: MCP v3·자동 시작');
    await m.start(runner.id);
    const child = runners.children[0];
    assert.deepEqual(child.args, ['--provider', 'codex', '--url', 'https://cowork.example.com/mcp', '--mcp', '3']);
    assert.equal(child.env.HWPX_COWORK_TOKEN, TOKEN, '토큰은 환경 변수로만');
    child.say(`홍길동의 요청을 처리합니다.`); child.stdout.write(`잘못 찍힌 토큰 ${TOKEN}\n`);
    await settle();
    assert.equal(view(m, runner.id).state, 'connected');
    await m.stop(runner.id);
    assert.deepEqual(child.sent, ['stop'], '정상 종료는 IPC stop');
    // 디스크·화면 어디에도 평문 토큰이 없다
    for (const file of filesUnder(dir)) assert.ok(!fs.readFileSync(file, 'utf8').includes(TOKEN), file);
    assert.ok(!JSON.stringify(m.snapshot()).includes(TOKEN));
    assert.ok(m.lines(runner.id).some((l) => l.text === '잘못 찍힌 토큰 ***'), '실행기가 토큰을 찍어도 기록에는 가린다');
    assert.ok(!JSON.stringify(child.args).includes(TOKEN));
    const secrets = JSON.parse(fs.readFileSync(m.secretFile, 'utf8'));
    assert.equal(vault.decrypt(secrets.tokens[server.id]), TOKEN, '암호문은 vault 로만 풀린다');
    assert.ok(!fs.readFileSync(m.listFile, 'utf8').includes('sealed:'), '목록 파일에는 암호문도 두지 않는다');
    // 같은 주소를 다시 추가하면 토큰·이름만 바꾼다
    const again = await m.addServer({ url: 'cowork.example.com', token: 'other-token-123456' });
    assert.equal(again.id, server.id); assert.equal(m.snapshot().servers.length, 1);
    assert.throws(() => m.removeServer(server.id), /실행기를 먼저 삭제/);
    await m.removeRunner(runner.id); m.removeServer(server.id);
    assert.deepEqual(JSON.parse(fs.readFileSync(m.secretFile, 'utf8')).tokens, {}, '서버를 지우면 토큰도 지운다');
  } finally { cleanup(dir); }
});

test('다른 서버 확인 실패: 토큰 틀림·서버 아님·체험 계정·암호화 불가면 저장하지 않는다', async () => {
  const dir = temporary();
  try {
    await assert.rejects(manager(dir, { fetch: { meStatus: 401 } }).m.addServer({ url: 'https://a.example', token: TOKEN }), /토큰을 확인/);
    await assert.rejects(manager(dir, { fetch: { meText: true } }).m.addServer({ url: 'https://a.example', token: TOKEN }), /HWPX Cowork 서버가 아닙니다/);
    await assert.rejects(manager(dir, { fetch: { me: { name: 'test1', role: 'editor', tutorialApiOnly: true } } }).m.addServer({ url: 'https://a.example', token: TOKEN }), /체험 계정/);
    await assert.rejects(manager(dir).m.addServer({ url: 'https://a.example', token: '' }), /토큰/);
    const locked = new RunnerManager({ dir, vault: { available: () => false }, launch: () => { throw new Error('no'); }, fetchImpl: fakeFetch().fetchImpl });
    await assert.rejects(locked.addServer({ url: 'https://a.example', token: TOKEN }), /안전하게 보관할 수 없어/);
    assert.equal(fs.existsSync(path.join(dir, 'runner-secrets.json')), false);
    assert.deepEqual(manager(dir).m.snapshot().servers, []);
  } finally { cleanup(dir); }
});

test('서버 관리 화면은 이 앱의 서버에 연결한 실행기만 함께 켜고 끈다', async () => {
  const dir = temporary();
  const { m, runners } = manager(dir);
  try {
    const remote = await m.addServer({ url: 'https://cowork.example.com', token: TOKEN });
    m.addRunner({ ai: 'codex', server: remote.id, autoStart: true });
    m.addRunner({ ai: 'codex', server: LOCAL_SERVER, autoStart: true });
    await m.startAuto('remote');
    assert.equal(runners.children.length, 1);
    await m.startAuto('local');
    assert.equal(runners.children.length, 2);
    await m.stopAll({ localOnly: true });
    assert.deepEqual(runners.children[0].sent, []);
    assert.deepEqual(runners.children[1].sent, ['stop']);
    await m.startAuto('local');
    assert.equal(runners.children.length, 3);
  } finally { await m.shutdown(); cleanup(dir); }
});

// 2026-12-03: MCP 는 v3 하나 — 실행기 관리 창의 '연결' 고르기(v1·v2·v3)는 없앴다(deploy/desktop/runners.{mjs,js,html}). 실행기는 늘 --mcp 3 으로 띄우고,
// MCP v3 를 밝히지 않는 서버(features.mcp3 없음)에는 4개 실행기 모두 붙이지 않는다(예전 연결로 비켜 가는 길도 없다)
test('연결: MCP v3 를 모르는 서버에는 실행기를 막고(예전 값 mcp 1·2 로도), 4개 실행기 모두 --mcp 3, 같은 AI·서버는 하나만', async () => {
  const dir = temporary();
  try {
    const old = manager(dir, { fetch: { config: { features: { mcp2: true } } } });
    const server = await old.m.addServer({ url: 'https://old.example', token: TOKEN });
    assert.deepEqual([server.mcp2, server.mcp3], [true, false]);
    for (const ai of Object.keys(RUNNER_AIS)) {
      for (const mcp of [undefined, 1, 2, 3]) assert.throws(() => old.m.addRunner({ ai, server: server.id, ...(mcp === undefined ? {} : { mcp }) }), /MCP v3 지원을 확인할 수 없습니다/, `${ai} mcp=${mcp}`);
    }
    assert.deepEqual(old.m.snapshot().runners, [], '거절한 실행기는 저장하지 않는다');
    assert.equal(old.runners.children.length, 0);
    const none = manager(dir, { fetch: { config: { features: {} } } });
    const bare = await none.m.addServer({ url: 'https://bare.example', token: TOKEN });
    assert.deepEqual([bare.mcp2, bare.mcp3], [false, false]);
    assert.throws(() => none.m.addRunner({ ai: 'codex', server: bare.id }), /MCP v3 지원을 확인할 수 없습니다/);

    const { m, runners } = manager(dir);
    const fresh = await m.addServer({ url: 'https://new.example', token: TOKEN });
    assert.equal(fresh.mcp3, true);
    for (const ai of Object.keys(RUNNER_AIS)) {
      const runner = m.addRunner({ ai, server: fresh.id, autoStart: false, mcp: ai === 'codex' ? 1 : ai === 'claude-code' ? 2 : undefined });
      assert.deepEqual([runner.mcp, runner.autoStart], [3, false], `${ai}: 예전 값 mcp 1·2 를 줘도 v3`);
      await m.start(runner.id);
      // 4개 실행기(codex·claude-code·gemini-cli·antigravity) 모두 같은 --mcp 3 을 넘긴다
      assert.deepEqual(runners.children.at(-1).args, ['--provider', ai, '--url', 'https://new.example/mcp', '--mcp', '3'], ai);
    }
    assert.throws(() => m.addRunner({ ai: 'claude-code', server: fresh.id }), /이미 있습니다/);
    assert.throws(() => m.addRunner({ ai: 'openai', server: fresh.id }), /AI를 골라/, 'API 키 실행기는 이 창에서 다루지 않는다');
    assert.throws(() => m.addRunner({ ai: 'codex', server: 's-00000000' }), /없는 서버/);
    await m.stopAll();
  } finally { cleanup(dir); }
});

test('저장된 실행기의 예전 연결 값(mcp 1·2·빠짐)은 다시 불러오면 v3 로 시작하고, 설정의 mcp 1·2 는 받기만 한다', async () => {
  const dir = temporary();
  let loaded;
  try {
    const initial = manager(dir).m;
    const server = await initial.addServer({ url: 'https://tsv.example', token: TOKEN });
    const remote = initial.addRunner({ ai: 'codex', server: server.id, autoStart: false });
    const local = initial.addRunner({ ai: 'claude-code', server: LOCAL_SERVER, autoStart: false });
    const google = initial.addRunner({ ai: 'gemini-cli', server: server.id, autoStart: false });
    assert.equal(initial.updateRunner(remote.id, { mcp: 2 }).mcp, 3, '예전 값 2 는 받기만 한다');
    assert.equal(initial.updateRunner(local.id, { mcp: 1, autoStart: true }).mcp, 3, '예전 값 1 도');
    assert.equal(view(initial, local.id).autoStart, true, '자동 시작은 바뀐다');
    // 예전 판 앱이 저장한 목록 꼴: mcp 1·2·빠짐
    const list = JSON.parse(fs.readFileSync(initial.listFile, 'utf8'));
    for (const r of list.runners) { if (r.id === remote.id) r.mcp = 2; else if (r.id === local.id) r.mcp = 1; else delete r.mcp; }
    fs.writeFileSync(initial.listFile, JSON.stringify(list));

    loaded = manager(dir);
    assert.equal(loaded.m.snapshot().servers[0].mcp3, true, '서버 확인 결과(MCP v3 지원)는 목록에 남는다');
    for (const r of [remote, local, google]) {
      assert.equal(view(loaded.m, r.id).mcp, 3, r.ai);
      await loaded.m.start(r.id);
      const child = loaded.runners.children.at(-1);
      assert.deepEqual(child.args.slice(-2), ['--mcp', '3']);
      assert.equal(parseWorkerArgs(child.args, child.env).mcp, '3');
    }
    // 그 뒤 서버가 MCP v3 를 밝히지 않게 되면(다시 확인) 연결 값을 바꾸는 설정은 거절하고 실행기를 시작하지 않는다
    await loaded.m.stopAll();
    const older = manager(dir, { fetch: { config: { features: { mcp2: true } } } });
    await older.m.addServer({ url: 'https://tsv.example', token: TOKEN });
    assert.equal(older.m.snapshot().servers[0].mcp3, false);
    assert.throws(() => older.m.updateRunner(remote.id, { mcp: 3 }), /MCP v3 지원을 확인할 수 없습니다/);
    assert.throws(() => older.m.addRunner({ ai: 'antigravity', server: server.id }), /MCP v3 지원을 확인할 수 없습니다/);
    assert.equal(older.runners.children.length, 0, '거절한 설정으로 실행기를 시작하지 않는다');
  } finally {
    await loaded?.m.stopAll();
    cleanup(dir);
  }
});

test('실행기 추가·설정 화면에는 연결 고르기가 없고, 추가 요청에 mcp 를 싣지 않는다', () => {
  const html = fs.readFileSync(path.join(root, 'deploy', 'desktop', 'runners.html'), 'utf8');
  assert.doesNotMatch(html, /<select\b[^>]*\bid="mcp"/, '추가 화면의 연결 선택 없음');
  assert.doesNotMatch(html, /예전 연결\(v1\)|새 연결\(v2\)/);
  assert.match(html, /MCP v3 지원을 확인/, '서버 확인 안내');
  const js = fs.readFileSync(path.join(root, 'deploy', 'desktop', 'runners.js'), 'utf8');
  const edit = js.slice(js.indexOf('function settingsPanel('), js.indexOf('function runnerRow('));
  assert.ok(edit.length > 0, 'settingsPanel');
  assert.doesNotMatch(edit, /el\('option',\s*\{\s*value:\s*'[123]'/, '설정 화면의 연결 선택 없음');
  assert.doesNotMatch(js, /mcp:\s*Number\(/, '추가·설정 요청에 연결 값을 싣지 않는다');
  assert.match(js, /MCP v3 미지원/, '서버 목록은 MCP v3 지원 여부를 보인다');
});

test('앱 인자는 실제 ai-worker 가 받는 꼴이다(토큰은 환경 변수): 4개 실행기 모두 --mcp 3, 예전 값 --mcp 1·2 는 받되 v3', () => {
  const env = { HWPX_COWORK_TOKEN: TOKEN };
  const codex = parseWorkerArgs(['--provider', 'codex', '--url', 'https://cowork.example.com/mcp', '--mcp', '3'], env);
  assert.deepEqual([codex.provider, codex.url, codex.mcp, codex.token, codex.mcpNote], ['codex', 'https://cowork.example.com/mcp', '3', TOKEN, null]);
  for (const old of ['1', '2']) {
    const parsed = parseWorkerArgs(['--provider', 'claude-code', '--url', 'http://127.0.0.1:47123/mcp', '--mcp', old], env);
    assert.equal(parsed.mcp, '3', `--mcp ${old} 도 v3`); assert.match(parsed.mcpNote, /v3 만 지원/);
  }
  assert.throws(() => parseWorkerArgs(['--provider', 'codex', '--url', 'https://cowork.example.com/mcp', '--mcp', '4'], env), /--mcp/);
  for (const ai of ['gemini-cli', 'antigravity']) assert.deepEqual([parseWorkerArgs(['--provider', ai, '--url', 'https://cowork.example.com/mcp', '--mcp', '3'], env).provider, parseWorkerArgs(['--provider', ai, '--url', 'https://cowork.example.com/mcp'], env).mcp], [ai, '3']);
  assert.deepEqual(Object.keys(RUNNER_AIS), ['codex', 'claude-code', 'gemini-cli', 'antigravity']);
  assert.ok(Object.values(RUNNER_AIS).every((ai) => ai.mcp === true), '4개 실행기 모두 MCP 연결');
  assert.deepEqual(Object.values(RUNNER_STATES), ['꺼짐', '준비', '연결됨', '처리 중', '대기', '오류']);
});

test('상태: 준비 → 연결됨(사용자) → 처리 중 → 연결됨, 연결 다시 시도 = 대기(조용해지면 연결됨), 기록 파일은 설정 폴더 runner-logs', async () => {
  const dir = temporary();
  try {
    const { m, runners, timers, prepared } = manager(dir);
    const runner = m.addRunner({ ai: 'claude-code', server: LOCAL_SERVER });
    await m.start(runner.id);
    assert.deepEqual(prepared, [{ ai: 'claude-code', interactive: true }], '직접 켜면 설치·로그인 창을 띄울 수 있다');
    const child = runners.children[0];
    assert.deepEqual(child.args, ['--provider', 'claude-code', '--url', 'http://127.0.0.1:47123/mcp', '--mcp', '3']);
    assert.equal(child.env.HWPX_COWORK_TOKEN, LOCAL_TOKEN);
    assert.equal(view(m, runner.id).state, 'preparing'); assert.equal(view(m, runner.id).active, true);
    child.say('관리자의 요청을 처리합니다.'); child.say('자동 처리를 시작했습니다. 종료하려면 Ctrl+C를 누르세요.'); await settle();
    assert.deepEqual([view(m, runner.id).state, view(m, runner.id).user, view(m, runner.id).serverLabel], ['connected', '관리자', '이 앱의 서버']);
    child.say('Claude Code가 작업 도구(task·read·ask·edit·finish)로 필요한 범위만 읽고 결과를 직접 등록합니다.'); await settle();   // server/worker.js 가 실제로 남기는 줄(2026-12-03)
    assert.equal(view(m, runner.id).stateLabel, '처리 중');
    child.say('요청 알림 연결을 다시 시도합니다.'); await settle();
    assert.equal(view(m, runner.id).state, 'working', '처리 중에는 알림 재연결로 바꾸지 않는다');
    child.say('Claude Code MCP 작업을 완료했습니다. 결과는 편집기에서 확인할 수 있습니다.'); await settle();
    assert.equal(view(m, runner.id).state, 'connected');
    child.say('중앙 서버 연결을 확인한 뒤 다시 시도합니다.'); await settle();
    assert.equal(view(m, runner.id).state, 'waiting');
    assert.equal(timers.run(45000), 1); assert.equal(view(m, runner.id).state, 'connected', '조용해지면 다시 연결됨');
    child.say('Claude Code가 작업 도구(task·read·ask·edit·finish)로 필요한 범위만 읽고 결과를 직접 등록합니다.'); await settle();   // server/worker.js 가 실제로 남기는 줄(2026-12-03)
    child.say('개인 AI 처리에 실패했습니다. 개인 PC의 AI 로그인(Codex·Claude Code) 또는 API 키·모델·연결 상태를 확인한 뒤 다시 요청해 주세요.'); await settle();
    assert.equal(view(m, runner.id).state, 'connected', '요청 실패 뒤에도 실행기는 계속 연결됨');
    const lines = m.lines(runner.id).map((l) => l.text);
    assert.ok(lines.some((t) => t.startsWith('[앱] 켭니다 — Claude Code · 이 앱의 서버 · 연결 v3')));
    assert.ok(lines.includes('[hwpx 개인 AI] 관리자의 요청을 처리합니다.'));
    await m.stop(runner.id);
    assert.deepEqual([view(m, runner.id).state, view(m, runner.id).active], ['off', false]);
    const file = fs.readFileSync(m.logFile(runner.id), 'utf8');
    assert.ok(m.logFile(runner.id).startsWith(path.join(dir, 'runner-logs')));
    assert.match(file, /\t\[hwpx 개인 AI\] 관리자의 요청을 처리합니다\.\n/); assert.match(file, /\[앱\] 실행기가 끝났습니다\(0\)/);
    assert.ok(!file.includes(LOCAL_TOKEN));
    // 앱을 다시 켜면(새 관리자) 앞 실행의 최근 줄을 기록 파일에서 읽어 보인다
    const reopened = manager(dir).m;
    assert.ok(reopened.lines(runner.id).some((l) => l.text === '[hwpx 개인 AI] 관리자의 요청을 처리합니다.'));
  } finally { cleanup(dir); }
});

test('뜻하지 않은 종료: 간격을 늘려 다시 띄우고, 한도를 넘으면 오류. 오래 잘 돌았으면 횟수를 다시 센다', async () => {
  const dir = temporary();
  try {
    let clock = 1_000_000;
    const { m, runners, timers, prepared } = manager(dir, { now: () => clock });
    const runner = m.addRunner({ ai: 'codex', server: LOCAL_SERVER });
    await m.start(runner.id);
    runners.children[0].say('관리자의 요청을 처리합니다.'); await settle();
    runners.children[0].exit(3); await settle();
    assert.equal(view(m, runner.id).state, 'waiting'); assert.match(view(m, runner.id).message, /5초 뒤 다시 켭니다\(1\/3\)/);
    assert.deepEqual(timers.delays(), [5000]); assert.equal(view(m, runner.id).active, true, '다시 켜기를 기다리는 동안은 [끄기]');
    timers.run(5000); await settle();
    assert.equal(runners.children.length, 2); assert.equal(prepared.at(-1).interactive, false, '다시 띄울 때는 로그인 창을 띄우지 않는다');
    runners.children[1].exit(1); await settle();
    assert.deepEqual(timers.delays(), [15000]);
    timers.run(15000); await settle();
    runners.children[2].say('관리자의 요청을 처리합니다.'); await settle();
    clock += 11 * 60000;   // 10분 넘게 잘 돌다가 끝남 → 처음부터 다시 센다
    runners.children[2].exit(1); await settle();
    assert.deepEqual(timers.delays(), [5000]);
    timers.run(5000); await settle(); runners.children[3].exit(1); await settle();
    timers.run(15000); await settle(); runners.children[4].exit(1); await settle();
    timers.run(45000); await settle();
    runners.children[5].say('실행하지 못했습니다. 중앙 주소·본인 토큰·로그인·모델 설정을 확인해 주세요.'); await settle();
    runners.children[5].exit(1); await settle();
    assert.equal(view(m, runner.id).state, 'error'); assert.match(view(m, runner.id).message, /여러 번 다시 켜도 멈췄습니다\. 실행하지 못했습니다/);
    assert.deepEqual(timers.delays(), [], '더 다시 띄우지 않는다');
    assert.equal(runners.children.length, 6);
  } finally { cleanup(dir); }
});

test('다시 띄워도 낫지 않는 경우: 시작 점검의 로그인 오류·실행기가 스스로 멈춤은 바로 오류(다시 띄우지 않음)', async () => {
  const dir = temporary();
  try {
    const { m, runners, timers } = manager(dir);
    const runner = m.addRunner({ ai: 'codex', server: LOCAL_SERVER });
    await m.start(runner.id);
    runners.children[0].say('codex login으로 본인 ChatGPT 계정에 로그인해 주세요.'); await settle();
    runners.children[0].exit(1); await settle();
    assert.equal(view(m, runner.id).state, 'error'); assert.match(view(m, runner.id).message, /codex login/);
    assert.deepEqual(timers.delays(), []);
    await m.start(runner.id);   // 오류에서 다시 켜기
    const child = runners.children[1];
    child.say('관리자의 요청을 처리합니다.'); await settle();
    child.say('개인 AI 실행기를 중지합니다. 로그인·사용 권한·모델·API 도구 설정을 점검하고 다시 켜 주세요. 남은 대기 요청은 유지됩니다.'); await settle(20);
    assert.deepEqual(child.sent, ['stop'], '스스로 멈춘 실행기(IPC 가 남아 살아 있음)를 앱이 정상 종료');
    assert.equal(view(m, runner.id).state, 'error'); assert.match(view(m, runner.id).message, /실행기를 중지합니다/);
    assert.deepEqual(timers.delays(), []);
  } finally { cleanup(dir); }
});

test('끄기: 정상 종료를 기다리지 못하면 그 실행기만 강제로 끄고, 준비 중에 끄면 CLI 준비를 멈추고 띄우지 않는다', async () => {
  const dir = temporary();
  try {
    const { m, runners, timers, killed } = manager(dir);
    const runner = m.addRunner({ ai: 'codex', server: LOCAL_SERVER });
    await m.start(runner.id);
    runners.children[0].exitOnStop = false;
    const stopping = m.stop(runner.id); await settle();
    assert.equal(view(m, runner.id).stopping, true);
    assert.deepEqual(timers.delays(), [45000]);
    timers.run(45000); await stopping;
    assert.deepEqual(killed, [runners.children[0].pid]);
    assert.equal(view(m, runner.id).state, 'off');
    assert.ok(m.lines(runner.id).some((l) => l.text.includes('강제로 끕니다')));
    // 준비(설치·로그인) 중에 끄기
    let finish; const cancelled = [];
    const slow = manager(dir, { prepare: () => new Promise((resolve) => { finish = resolve; }), cancelPrepare: (ai) => cancelled.push(ai) });
    const r2 = slow.m.addRunner({ ai: 'gemini-cli', server: LOCAL_SERVER });
    const starting = slow.m.start(r2.id); await settle();
    assert.equal(view(slow.m, r2.id).state, 'preparing');
    await slow.m.stop(r2.id); finish();
    assert.equal((await starting).state, 'off');
    assert.deepEqual(cancelled, ['gemini-cli']); assert.equal(slow.runners.children.length, 0, '취소 뒤 실행기를 띄우지 않는다');
  } finally { cleanup(dir); }
});

test('자동 시작: 자동 시작 실행기만 설치·로그인 창 없이 켜고, 켜지 못한 것을 돌려준다. 앱 종료는 모두 정상 종료하고 다시 띄우지 않는다', async () => {
  const dir = temporary();
  try {
    const { m, runners, timers, prepared } = manager(dir, { prepare: async (ai, opts) => { if (ai === 'claude-code') throw new Error('Claude 구독 로그인이 필요합니다. [켜기]를 누르면 브라우저에서 로그인합니다.'); prepared.push({ ai, interactive: opts.interactive }); } });
    const a = m.addRunner({ ai: 'codex', server: LOCAL_SERVER });
    const b = m.addRunner({ ai: 'claude-code', server: LOCAL_SERVER });
    m.addRunner({ ai: 'antigravity', server: LOCAL_SERVER, autoStart: false });
    const failed = await m.startAuto();
    assert.deepEqual(failed.map((f) => f.id), [b.id]); assert.match(view(m, b.id).message, /로그인이 필요합니다/);
    assert.deepEqual(prepared, [{ ai: 'codex', interactive: false }]);
    assert.equal(runners.children.length, 1); assert.equal(m.running(), 1);
    runners.children[0].say('관리자의 요청을 처리합니다.'); await settle();
    await m.shutdown();
    assert.deepEqual(runners.children[0].sent, ['stop']);
    assert.equal(view(m, a.id).state, 'off'); assert.deepEqual(timers.delays(), []);
    await assert.rejects(m.start(a.id), /종료하고 있습니다/);
  } finally { cleanup(dir); }
});

test('예전 "내 AI 연결"(desktop.json { ai }) → 이 앱 서버의 자동 시작 실행기 하나로 옮김. AI 실행기만 방식에는 앱 서버가 없다', () => {
  const dir = temporary(); const other = temporary();
  try {
    fs.writeFileSync(path.join(dir, 'desktop.json'), JSON.stringify({ ai: 'claude-code' }));
    const { m } = manager(dir);
    assert.deepEqual(m.snapshot().runners.map((r) => [r.ai, r.server, r.autoStart, r.mcp]), [['claude-code', LOCAL_SERVER, true, 3]]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'desktop.json'), 'utf8')).ai, 'claude-code', '예전 파일은 그대로 둔다');
    assert.equal(manager(dir).m.snapshot().runners.length, 1, '한 번만 옮긴다');
    fs.writeFileSync(path.join(other, 'desktop.json'), JSON.stringify({ ai: 'codex' }));
    const runnerOnly = manager(other, { localSupported: false }).m;
    assert.deepEqual(runnerOnly.snapshot().runners, []);
    assert.equal(runnerOnly.snapshot().localSupported, false);
    assert.throws(() => runnerOnly.addRunner({ ai: 'codex', server: LOCAL_SERVER }), /앱의 서버가 없습니다/);
    // 망가진 목록은 옆에 남기고 빈 목록으로
    fs.writeFileSync(path.join(other, 'runners.json'), '{ broken');
    assert.deepEqual(manager(other, { localSupported: false }).m.snapshot().runners, []);
    assert.ok(fs.readdirSync(other).some((n) => n.startsWith('runners.json.bad-')));
  } finally { cleanup(dir); cleanup(other); }
});

test('DesktopHost: AI 실행기만 방식은 서버를 띄우지 않고, 실행기는 setup-worker 를 IPC·토큰 환경 변수로(앱 서버 설정은 넘기지 않음) 띄운다', async () => {
  const dir = temporary();
  const spawned = [];
  const spawnImpl = (file, args, options) => {
    spawned.push({ file, args, options });
    const child = new EventEmitter();
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, connected: true, pid: 77 });
    child.send = (m) => { if (m === 'stop') setImmediate(() => { child.exitCode = 0; child.connected = false; child.emit('exit', 0, null); child.emit('close', 0, null); }); };
    return child;
  };
  try {
    const host = new DesktopHost({ payload: root, node: process.execPath, userdata: dir, mode: 'runner', platform: 'win32', spawnImpl, vault, runnerOptions: { fetchImpl: fakeFetch().fetchImpl } });
    assert.equal(await host.start(), null); assert.equal(host.state.phase, 'ready'); assert.equal(spawned.length, 0, '서버 없음');
    assert.equal(host.localTarget(), null); assert.equal(host.runners.snapshot().localSupported, false);
    host.prepareCli = async () => ({ ready: true });
    const server = await host.runners.addServer({ url: 'https://cowork.example.com/', token: TOKEN });
    const runner = host.runners.addRunner({ ai: 'codex', server: server.id });
    await host.runners.start(runner.id);
    const { file, args, options } = spawned[0];
    assert.equal(file, process.execPath);
    assert.equal(args[0], path.join(root, 'scripts/setup-worker.mjs'));
    assert.deepEqual(args.slice(1), ['--provider', 'codex', '--url', 'https://cowork.example.com/mcp', '--mcp', '3']);
    assert.ok(options.stdio.includes('ipc')); assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
    assert.equal(options.env.HWPX_COWORK_TOKEN, TOKEN); assert.equal(options.env.HWPX_COWORK_DESKTOP_MANAGED, '1');
    for (const key of ['HWPX_COWORK_CONFIG', 'HWPX_COWORK_USERDATA', 'HWPX_COWORK_LOCAL', 'HWPX_COWORK_AI']) assert.equal(options.env[key], undefined, key);
    assert.equal(runnerEnvironment({ HWPX_COWORK_TOKEN: 'leak', PATH: 'p' }).HWPX_COWORK_TOKEN, undefined, '물려받은 토큰은 지운다');
    await host.stop();
    assert.equal(host.runners.snapshot().runners[0].state, 'off');
  } finally { cleanup(dir); }
});

test('DesktopHost CLI 준비: 자동 시작은 설치·로그인 없이 오류, 직접 켜기는 설치 → 로그인, Google CLI 는 설치만 확인, 같은 AI 는 하나씩', async () => {
  const dir = temporary();
  try {
    const host = new DesktopHost({ payload: root, node: process.execPath, userdata: dir, platform: 'win32', spawnImpl: () => { throw new Error('실제 CLI 를 띄우지 않는다'); } });
    host.state.aiSupported = true;
    const ran = []; let answers = [];
    host.auth = async (provider) => { ran.push(`auth:${provider}`); return answers.shift(); };
    host.run = async (script, args) => { ran.push(args[args.indexOf('--action') + 1]); return ''; };
    answers = [{ installed: false, ready: false }];
    await assert.rejects(host.prepareCli('codex', { interactive: false }), /\[켜기\]를 누르면 설치/);
    answers = [{ installed: true, ready: false, code: 'CODEX_AUTH_REQUIRED', reason: 'codex login…' }];
    await assert.rejects(host.prepareCli('codex', { interactive: false }), /로그인이 필요합니다/);
    assert.deepEqual(ran, ['auth:codex', 'auth:codex'], '자동 시작은 설치·로그인을 띄우지 않는다');
    ran.length = 0; const notes = [];
    answers = [{ installed: false, ready: false }, { installed: true, ready: false, code: 'CODEX_AUTH_REQUIRED' }, { installed: true, ready: true }];
    assert.equal((await host.prepareCli('codex', { interactive: true, note: (t) => notes.push(t) })).ready, true);
    assert.deepEqual(ran, ['auth:codex', 'install', 'auth:codex', 'login', 'auth:codex']);
    assert.equal(notes.length, 2); assert.match(notes[1], /브라우저/);
    // Google 두 CLI 는 물음에 답해야 하는 화면이라 명령 창을 연다(2026-12-31). 실제 점검이 주는 꼴: ready 는 늘 true, login 이 true·false·null(모름)
    ran.length = 0; const opened = []; host.loginPollMs = 1; host.openLogin = async (provider) => { opened.push(provider); };
    const out = { installed: true, ready: true, login: false }; const signed = { ...out, login: true };
    answers = [{ installed: false, ready: false }, out, out, signed];
    assert.equal((await host.prepareCli('gemini-cli', { interactive: true, note: (t) => notes.push(t) })).login, true);
    assert.deepEqual(ran, ['auth:gemini-cli', 'install', 'auth:gemini-cli', 'auth:gemini-cli', 'auth:gemini-cli'], '설치한 뒤 로그인할 때까지 기다린다'); assert.deepEqual(opened, ['gemini-cli']); assert.match(notes.at(-1), /열린 창에서/);
    answers = [out]; await assert.rejects(host.prepareCli('antigravity', { interactive: false }), /Google 계정 로그인이 필요합니다/); assert.equal(opened.length, 1, '자동 시작은 창을 열지 않는다');
    for (const known of [signed, { ...out, login: null }]) { answers = [known]; assert.equal((await host.prepareCli('antigravity')).ready, true); } assert.equal(opened.length, 1, '로그인했거나 모르면 묻지 않는다');
    // 로그인 파일은 있지만 만료돼 앞 요청이 실패했다 — 창을 열고 멈춘다. 다음 [켜기]는 그대로 켠다
    answers = [signed]; await assert.rejects(host.prepareCli('gemini-cli', { relogin: true }), /다시 로그인한 뒤 \[켜기\]/); assert.equal(opened.length, 2);
    // 기다리는 동안 점검이 실패하거나 모름이 나와도 로그인한 것으로 보지 않는다
    answers = [out, { installed: true, ready: false, login: undefined }, { ...out, login: null }, signed]; ran.length = 0; assert.equal((await host.prepareCli('antigravity')).login, true); assert.equal(ran.length, 4);
    let calls = 0; answers = [out, out, out]; await assert.rejects(host.prepareCli('gemini-cli', { active: () => { if (++calls > 4) throw new Error('껐음'); } }), /껐음/, '기다리는 동안 끌 수 있다');
    ran.length = 0;
    answers = [{ installed: false, ready: false }, { installed: true, ready: true }];
    assert.equal((await host.prepareCli('antigravity', { interactive: true })).installed, true);
    assert.deepEqual(ran, ['auth:antigravity', 'install', 'auth:antigravity'], 'Antigravity(agy) 도 앱이 설치·로그인을 돕는다');
    // 같은 AI 의 준비는 겹치지 않는다
    ran.length = 0; let release;
    host.auth = async (provider) => { ran.push(`start:${provider}`); if (!release) await new Promise((r) => { release = r; }); ran.push(`end:${provider}`); return { installed: true, ready: true }; };
    const first = host.prepareCli('claude-code'); const second = host.prepareCli('claude-code');
    await settle(); assert.deepEqual(ran, ['start:claude-code']);
    release(); await Promise.all([first, second]);
    assert.deepEqual(ran, ['start:claude-code', 'end:claude-code', 'start:claude-code', 'end:claude-code']);
    host.state.aiSupported = false; host.state.aiSupportMessage = 'macOS 13 required';
    await assert.rejects(host.prepareCli('codex'), /macOS 13 required/);
  } finally { cleanup(dir); }
});

test('앱 종료: 실행기를 먼저 정상 종료하고, 열린 터널을 닫은 뒤(공유 주소 되돌림) 서버를 끈다', async () => {
  const dir = temporary();
  const order = [];
  const { spawnImpl: tunnelSpawn } = fakeTunnel({ lines: ['   - 웹:  https://a-b.trycloudflare.com/'] });
  const spawnImpl = (file, args, options) => {
    if (!args[0].endsWith('setup-worker.mjs')) return tunnelSpawn(file, args, options);
    const child = new EventEmitter();
    Object.assign(child, { stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null, connected: true, pid: 99 });
    child.send = (m) => { if (m === 'stop') setImmediate(() => { order.push('runner'); child.exitCode = 0; child.connected = false; child.emit('exit', 0, null); child.emit('close', 0, null); }); };
    return child;
  };
  const host = new DesktopHost({ payload: root, node: process.execPath, userdata: dir, mode: 'shared', platform: 'win32', spawnImpl });
  host.state.phase = 'ready'; host.port = 47123; host.token = LOCAL_TOKEN; host.prepareCli = async () => ({ ready: true });
  try {
    await host.openShare('cf.exe');
    const runner = host.runners.addRunner({ ai: 'codex', server: LOCAL_SERVER });
    await host.runners.start(runner.id);
    const tunnel = host.tunnel;
    tunnel.once('exit', () => order.push('tunnel'));
    host.server = Object.assign(new EventEmitter(), { exitCode: null, connected: true, send(m) { if (m === 'stop') setImmediate(() => { order.push('server'); this.exitCode = 0; this.emit('exit', 0); }); } });
    await host.stop();
    assert.deepEqual(order, ['runner', 'tunnel', 'server']);
  } finally { cleanup(dir); }
});

test('진짜 프로세스: setup-worker(그대로) + 가짜 ai-worker — 상태 줄을 읽고, [끄기]는 IPC 로 정상 종료, 토큰은 기록에 남지 않는다', { timeout: 30000 }, async () => {
  const dir = temporary(); const payload = path.join(dir, 'payload'); const userdata = path.join(dir, '설정');
  fs.mkdirSync(path.join(payload, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(root, 'scripts/setup-worker.mjs'), path.join(payload, 'scripts/setup-worker.mjs'));
  fs.writeFileSync(path.join(payload, 'scripts/ai-worker.mjs'), [
    'export async function main() {',
    '  const timer = setInterval(() => {}, 1000);',
    "  process.on('SIGTERM', () => { clearInterval(timer); process.stderr.write('[hwpx 개인 AI] 끝냅니다\\n'); });",
    "  process.stderr.write('[hwpx 개인 AI] 홍길동의 요청을 처리합니다.\\n');",
    "  process.stderr.write('[hwpx 개인 AI] 자동 처리를 시작했습니다. 종료하려면 Ctrl+C를 누르세요.\\n');",
    "  process.stdout.write('args ' + JSON.stringify(process.argv.slice(2)) + ' token ' + process.env.HWPX_COWORK_TOKEN + '\\n');",
    '}',
  ].join('\n'));
  const host = new DesktopHost({ payload, node: process.execPath, userdata, mode: 'runner', vault, runnerOptions: { fetchImpl: fakeFetch().fetchImpl } });
  host.prepareCli = async () => ({ ready: true });
  try {
    await host.start();
    const server = await host.runners.addServer({ url: 'https://cowork.example.com', token: TOKEN });
    const runner = host.runners.addRunner({ ai: 'codex', server: server.id });
    await host.runners.start(runner.id);
    const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await settle(50); } throw new Error('시간 초과'); };
    await until(() => view(host.runners, runner.id).state === 'connected');
    await until(() => host.runners.lines(runner.id).some((l) => l.text.startsWith('args ')));
    const echoed = host.runners.lines(runner.id).find((l) => l.text.startsWith('args ')).text;
    assert.equal(echoed, 'args ["--provider","codex","--url","https://cowork.example.com/mcp","--mcp","3"] token ***');
    await host.runners.stop(runner.id);
    assert.equal(view(host.runners, runner.id).state, 'off');
    const log = fs.readFileSync(host.runners.logFile(runner.id), 'utf8');
    assert.match(log, /\[hwpx 개인 AI\] 끝냅니다/, 'setup-worker 의 IPC stop → SIGTERM 정상 종료 경로');
    assert.match(log, /실행기가 끝났습니다\(0\)/);
    assert.ok(!log.includes(TOKEN));
    await host.stop();
  } finally { await host.stop(); cleanup(dir); }
});

// ── 2026-11-17 루트 bat 정리: 아래 bat 을 지우고 앱(AI 실행기 창·운영 방식)이 같은 일을 한다(사본: backups/v2_default_gui_2026-11-17/) ──
//   start-codex-agent(-v2)·start-claude-worker(-v2)·start-gemini-agent·start-antigravity-agent·start-google-agent → [AI → 실행기 관리]의 실행기
//   start-server·stop-server → 앱이 자기 서버를 켜고 끈다(혼자/함께 쓰기), 개발 폴더는 npm start(server/launcher.js)·node server/control-cli.js stop
//   start-tunnel → [함께 쓰기 → 외부 접속 열기](scripts/quick-tunnel.mjs), start-https → 서버 감시 작업이 https/run-https.mjs 를 띄운다(docs/SERVER_RECOVERY.md)
//   그 bat 만 보던 시험은 함께 지웠다: tests/start_server_batch.test.mjs(관리 실행기의 시작·중복·재시작은 restart_runtime·server_stability 가 본다),
//   codex_agent_launcher·claude_cli_ai·quick_tunnel 시험의 bat 항목(각 파일의 주석).
const REMOVED_BATS = {
  'start-codex-agent.bat': { ai: 'codex', mcp: 1 }, 'start-codex-agent-v2.bat': { ai: 'codex', mcp: 2 },
  'start-claude-worker.bat': { ai: 'claude-code', mcp: 1 }, 'start-claude-worker-v2.bat': { ai: 'claude-code', mcp: 2 },
  'start-gemini-agent.bat': { ai: 'gemini-cli' }, 'start-antigravity-agent.bat': { ai: 'antigravity' }, 'start-google-agent.bat': { ai: 'gemini-cli' },
  'start-server.bat': null, 'stop-server.bat': null, 'start-tunnel.bat': null, 'start-https.bat': null,
};
test('지운 실행기 bat 은 저장소·공개 목록에 없고 사본은 backups/ 에 있다', () => {
  for (const name of Object.keys(REMOVED_BATS)) {
    assert.equal(fs.existsSync(path.join(root, name)), false, `${name} 은 지웠다`);
    assert.ok(fs.existsSync(path.join(root, 'backups/v2_default_gui_2026-11-17', name)), `${name} 사본`);
  }
  const exportList = fs.readFileSync(path.join(root, 'scripts/export-public-repo.mjs'), 'utf8');
  for (const name of Object.keys(REMOVED_BATS)) assert.ok(!exportList.includes(`'${name}'`), `공개 목록에 ${name} 없음`);
});

// 2026-12-03: MCP 는 v3 하나 — 예전 bat 의 --mcp 1·2(예전 연결)는 앱 실행기에서 받기만 하고 늘 --mcp 3 으로 띄운다
test('지운 실행기 bat 이 하던 일을 앱 실행기가 같은 실행기로 한다 — 연결은 늘 --mcp 3, 토큰은 환경 변수', async () => {
  const dir = temporary();
  try {
    const { m, runners } = manager(dir);
    for (const [name, want] of Object.entries(REMOVED_BATS)) {
      if (!want || name === 'start-google-agent.bat') continue;
      const runner = m.snapshot().runners.find((r) => r.ai === want.ai) || m.addRunner({ ai: want.ai, server: LOCAL_SERVER, mcp: want.mcp ?? 3 });
      if (want.mcp) assert.equal(m.updateRunner(runner.id, { mcp: want.mcp }).mcp, 3, `${name}: 예전 연결 값은 받기만 한다`);
      await m.start(runner.id);
      const child = runners.children.at(-1);
      // 4개 실행기(codex·claude-code·gemini-cli·antigravity) 모두 같은 --mcp 3 을 넘긴다
      assert.deepEqual(child.args, ['--provider', want.ai, '--url', 'http://127.0.0.1:47123/mcp', '--mcp', '3'], name);
      assert.equal(child.env.HWPX_COWORK_TOKEN, LOCAL_TOKEN, `${name}: setx 로 둔 토큰 대신 앱이 환경 변수로`);
      await m.stop(runner.id);
    }
  } finally { cleanup(dir); }
});

test('앱 묶음에 실행기가 쓰는 파일이 다 들어간다: setup-worker·desktop-ai 가 부르는 파일은 server/·engine/ 트리이거나 묶을 때 넣는 목록', () => {
  // personal-lite 묶음은 server/·engine/ 를 통째로, scripts 는 허용 목록만 싣는다 — 실행기 쪽 scripts 는 RUNNER_PAYLOAD_FILES 로 확인
  const seen = new Set(); const queue = ['scripts/setup-worker.mjs', 'deploy/desktop/desktop-ai.mjs'];
  const inPayload = (rel) => rel.startsWith('server/') || rel.startsWith('engine/') || RUNNER_PAYLOAD_FILES.includes(rel) || rel === 'deploy/desktop/desktop-ai.mjs' || rel === 'deploy/desktop/cli-versions.mjs';
  while (queue.length) {
    const rel = queue.shift(); if (seen.has(rel)) continue; seen.add(rel);
    assert.ok(inPayload(rel), `앱 묶음에 없는 파일을 부른다: ${rel}`);
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const m of text.matchAll(/(?:from\s+|import\s*\(\s*)'(\.{1,2}\/[^']+)'/g)) queue.push(path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[1])));
  }
  for (const need of ['scripts/ai-worker.mjs', 'server/worker.js', 'server/google-cli-ai.js', 'server/claude-cli-ai.js', 'server/codex-ai.js']) assert.ok(seen.has(need), need);
  for (const file of RUNNER_PAYLOAD_FILES.filter((f) => !['scripts/desktop-ai.mjs', 'scripts/cli-versions.mjs'].includes(f))) assert.ok(fs.existsSync(path.join(root, file)), file);
  for (const script of ['scripts/package-windows-desktop.mjs', 'scripts/package-macos-personal.mjs']) {
    const text = fs.readFileSync(path.join(root, script), 'utf8');
    assert.match(text, /RUNNER_PAYLOAD_FILES/, `${script} 가 묶은 뒤 확인한다`);
    assert.match(text, /desktop-ai\.mjs/); assert.match(text, /setup-worker\.mjs/);
  }
  const portable = fs.readFileSync(path.join(root, 'scripts/package-portable.mjs'), 'utf8');
  assert.match(portable, /const SERVER_TREES = \['server', 'engine'/); assert.match(portable, /'scripts\/ai-worker\.mjs'/);
  for (const file of ['runners.mjs', 'runners.html', 'runners.js', 'runners.css', 'preload.cjs']) assert.ok(fs.existsSync(path.join(root, 'deploy/desktop', file)), file);
  const html = fs.readFileSync(path.join(root, 'deploy/desktop/runners.html'), 'utf8');
  assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'self'; script-src 'self'"/);
  assert.match(html, /<script src="runners\.js"><\/script>/);
});

// 2026-12-02: 앱의 [파일 열기]·연결 프로그램·두 번째 실행이 HWPX 만 받아 office 문서를 열 길이 없었다
test('데스크톱 파일 열기: HWPX·HWP·Word·PowerPoint·Excel·PDF·Markdown·HTML 을 받고 그 밖은 거절', async () => {
  const { officeFileArguments, openOfficeFile, OPENABLE_EXTENSIONS } = await import('../deploy/desktop/office-files.mjs');
  for (const ext of ['hwpx', 'docx', 'pptx', 'xlsx', 'pdf', 'md', 'html']) assert.ok(OPENABLE_EXTENSIONS.includes(ext), ext);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-open-test-'));
  try {
    const got = officeFileArguments(['--mode', 'personal', 'a.DOCX', 'b.pptx', 'c.txt', '-x', 'd.hwpx', 'e.md'], dir);
    assert.deepEqual(got.map((p) => path.basename(p)), ['a.DOCX', 'b.pptx', 'd.hwpx', 'e.md']);
    const docx = path.join(dir, 'report.docx'); fs.writeFileSync(docx, 'PK');
    const file = await openOfficeFile(docx);
    assert.equal(file.name, 'report.docx'); assert.equal(file.size, 2); await file.close();
    const txt = path.join(dir, 'memo.txt'); fs.writeFileSync(txt, 'x');
    await assert.rejects(openOfficeFile(txt), /HWPX·Word/);
    const empty = path.join(dir, 'empty.pptx'); fs.writeFileSync(empty, '');
    await assert.rejects(openOfficeFile(empty), /내용이 있는/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('DesktopHost CLI 준비: 옛 판이면 로그인하라고 하지 않고 새 버전을 받는다, 그 밖의 실패에도 로그인 창을 띄우지 않는다(2026-12-31)', async () => {
  const dir = temporary();
  try {
    const host = new DesktopHost({ payload: root, node: process.execPath, userdata: dir, platform: 'darwin', spawnImpl: () => { throw new Error('실제 CLI 를 띄우지 않는다'); } });
    host.state.aiSupported = true; const ran = []; let answers = []; const notes = [];
    host.auth = async () => { ran.push('auth'); return answers.shift(); }; host.run = async (script, args) => { ran.push(args[args.indexOf('--action') + 1]); return ''; };
    const old = { installed: true, ready: false, code: 'CODEX_UNSUPPORTED', reason: 'Claude Code를 업데이트해 주세요' };
    answers = [old]; await assert.rejects(host.prepareCli('claude-code', { interactive: false }), /오래되어.*새 버전을 받습니다/); assert.deepEqual(ran, ['auth']);
    ran.length = 0; answers = [old, { installed: true, ready: true }];
    assert.equal((await host.prepareCli('claude-code', { note: (t) => notes.push(t) })).ready, true); assert.deepEqual(ran, ['auth', 'install', 'auth'], '로그인을 띄우지 않는다'); assert.match(notes[0], /오래되어/);
    // 새 판을 받은 뒤에 로그인이 필요하면 그때 로그인한다
    ran.length = 0; answers = [old, { installed: true, ready: false, code: 'CODEX_AUTH_REQUIRED' }, { installed: true, ready: true }];
    await host.prepareCli('claude-code'); assert.deepEqual(ran, ['auth', 'install', 'auth', 'login', 'auth']);
    // 새 판을 받아도 그대로면 그 까닭을 보인다
    ran.length = 0; answers = [old, old]; await assert.rejects(host.prepareCli('claude-code'), /업데이트해 주세요/); assert.deepEqual(ran, ['auth', 'install', 'auth']);
    ran.length = 0; answers = [{ installed: true, ready: false, code: 'CODEX_FAILED', reason: '준비 상태를 확인하지 못했습니다' }];
    await assert.rejects(host.prepareCli('codex'), /준비 상태를 확인하지 못했습니다/); assert.deepEqual(ran, ['auth']);
  } finally { cleanup(dir); }
});

test('실행기 강제 종료: Mac·Linux 는 따로 묶여 도는 CLI·npm 까지 끈다(2026-12-31)', () => {
  const table = '    1     0\n  100     1\n  200   100\n  201   200\n  300     1\n  202   200\n  400   201\n';
  assert.deepEqual(descendants(100, table), [200, 201, 202, 400]); assert.deepEqual(descendants(300, table), []); assert.deepEqual(descendants(9, 'x y\n9 9\n'), [], '제 부모가 저인 줄에도 멈춘다');
  const log = []; const child = () => ({ pid: 100, exitCode: null, signalCode: null, kill: (s) => log.push(['runner', s]) });
  const kill = (pid, s) => { log.push([pid, s]); if (pid === 201) throw Object.assign(new Error('gone'), { code: 'ESRCH' }); };
  killTree(child(), { platform: 'darwin', kill, run: (cmd, args) => { log.push([cmd, args.join(' ')]); return { stdout: table }; } });
  assert.deepEqual(log, [['ps', '-axo pid=,ppid='], ['runner', 'SIGKILL'], [200, 'SIGKILL'], [201, 'SIGKILL'], [202, 'SIGKILL'], [400, 'SIGKILL']], '하나가 이미 끝났어도 나머지를 끈다');
  log.length = 0; killTree(child(), { platform: 'linux', kill, run: () => { throw new Error('ps 없음'); } }); assert.deepEqual(log, [['runner', 'SIGKILL']]);
  log.length = 0; killTree(child(), { platform: 'win32', kill, run: (cmd, args) => log.push([cmd, args.join(' ')]) }); assert.deepEqual(log, [['taskkill.exe', '/PID 100 /T /F']]);
  log.length = 0; killTree({ ...child(), exitCode: 0 }, { platform: 'darwin', kill, run: () => log.push('x') }); assert.deepEqual(log, []);
});

test('Google 로그인 창: 앱이 받은 CLI 의 전체 경로로 빈 폴더에서 연다 — 한글·빈칸·특수 글자가 든 경로(2026-12-31)', async () => {
  const dir = temporary();
  try {
    const odd = path.join(dir, "홍 길's 100% 폴더"); fs.mkdirSync(odd); const cli = path.join(odd, 'fake cli.mjs'); const seen = path.join(odd, 'seen.json');
    fs.writeFileSync(cli, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), path: process.env.PATH ?? process.env.Path }));`);
    const host = new DesktopHost({ payload: root, node: process.execPath, userdata: path.join(odd, '설정'), platform: 'win32', openPath: async (file) => { opened.push(file); return ''; } }); const opened = [];
    host.run = async (script, args) => { assert.deepEqual(args.slice(2), ['--action', 'locate']); return JSON.stringify({ file: process.execPath, args: [cli] }); };
    await host.openLogin('antigravity'); assert.equal(path.basename(opened[0]), 'antigravity.cmd');
    const text = fs.readFileSync(opened[0], 'utf8'); assert.ok(!/[^\r]\n/.test(text), '줄 끝은 CRLF'); assert.match(text, /브라우저가 열리면/);
    if (process.platform === 'win32') {   // 진짜 cmd 로 돌려 본다(창 없음)
      const r = spawnSync('cmd.exe', ['/d', '/c', opened[0]], { input: '\r\n', windowsHide: true, encoding: 'utf8', timeout: 20000 }); assert.equal(r.status, 0, r.stderr);
      const got = JSON.parse(fs.readFileSync(seen, 'utf8')); assert.deepEqual(got.args, ['login']); assert.equal(path.resolve(got.cwd), path.join(odd, '설정', 'google-login')); assert.ok(got.path.startsWith(path.dirname(process.execPath)));
    }
    const mac = loginScript({ provider: 'gemini-cli', launch: { file: "/Users/o'hara/Library/Application Support/tools/bin/gemini", args: [] }, dir: '/Users/a b/google-login', searchPath: '/app/runtime/bin:/usr/bin', platform: 'darwin' });
    assert.match(mac, /^#!\/bin\/sh\n/); assert.ok(mac.includes("'/Users/o'\\''hara/Library/Application Support/tools/bin/gemini'\n")); assert.ok(mac.includes("export PATH='/app/runtime/bin:/usr/bin'")); assert.ok(!mac.includes('\r'));
    const none = new DesktopHost({ payload: root, node: process.execPath, userdata: path.join(dir, 'n'), platform: 'linux' }); await assert.rejects(none.openLogin('gemini-cli'), /명령 창에서 gemini를 실행해/);
    host.openPath = async () => '연결된 앱 없음'; await assert.rejects(host.openLogin('gemini-cli'), /로그인 창을 열지 못했습니다: 연결된 앱 없음/);
  } finally { cleanup(dir); }
});

test('로그인이 만료돼 멈춘 실행기: 직접 켤 때 한 번만 다시 로그인하게 한다(2026-12-31)', async () => {
  const dir = temporary();
  try {
    const asked = []; const { m, runners } = manager(dir, { prepare: async (ai, o) => { asked.push([o.interactive, o.relogin]); } });
    const runner = m.addRunner({ ai: 'gemini-cli', server: LOCAL_SERVER }); await m.start(runner.id); const child = runners.children[0];
    child.say('관리자의 요청을 처리합니다.'); await settle();   // 연결된 뒤의 실패 — server/worker.js 가 내는 두 줄 그대로
    child.say('개인 AI 처리에 실패했습니다: Gemini CLI 로그인이 필요합니다. AI 실행기 창에서 [켜기]를 다시 누르면 로그인 창이 열립니다.'); await settle();
    child.say('개인 AI 실행기를 중지합니다. 로그인·사용 권한·모델 설정을 점검하고 다시 켜 주세요. 남은 대기 요청은 유지됩니다.'); for (let i = 0; i < 100 && view(m, runner.id).state !== 'error'; i++) await settle(20); assert.equal(view(m, runner.id).state, 'error');
    await m.start(runner.id, { interactive: false }); runners.children[1].exit(1); await settle(); await m.stop(runner.id);
    await m.start(runner.id); runners.children[2].exit(1); await settle(); await m.stop(runner.id); await m.start(runner.id);
    assert.deepEqual(asked, [[true, false], [false, false], [true, true], [true, false]], '자동 시작은 묻지 않고 남겨 두며, 직접 켤 때 한 번');
  } finally { cleanup(dir); }
});
