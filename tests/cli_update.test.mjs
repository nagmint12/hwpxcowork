// 실행기가 쉬는 동안 Claude Code·Codex CLI 를 새 판으로 올린다(server/cli-update.js · server/worker.js maintainCli — 2026-12-23).
// 가짜 npm·가짜 CLI(spawn)와 임시 폴더로만 — 실제 설치·모델 호출은 없다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { spawn as realSpawn, spawnSync } from 'node:child_process';
import { updateCli, cliInstallKind, cliUpdateRunning, newerVersion, runnableFile } from '../server/cli-update.js';
import { createApiWorker } from '../server/worker.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';

const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function temp(t) { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-cli-update-'))); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; }
const PKG = { 'claude-code': ['@anthropic-ai', 'claude-code', 'claude'], codex: ['@openai', 'codex', 'codex'] };

/** npm -g 꼴의 임시 설치 + 가짜 npm. latest = 저장소의 최신, onInstall(판) → 설치 뒤의 판 */
function setup(t, product, { version, latest, onInstall = (v) => v }) {
  const root = temp(t); const prefix = path.join(root, 'npm'); const [scope, name, cmd] = PKG[product];
  const pkg = path.join(prefix, ...(WIN ? [] : ['lib']), 'node_modules', scope, name);
  fs.mkdirSync(path.join(pkg, 'bin'), { recursive: true });
  const file = path.join(pkg, 'bin', 'cli.js'); fs.writeFileSync(file, '');
  const shim = WIN ? path.join(prefix, `${cmd}.cmd`) : path.join(prefix, 'bin', cmd);
  fs.mkdirSync(path.dirname(shim), { recursive: true }); fs.writeFileSync(shim, '');
  const s = { version, latest, calls: [], prefix, pkg, root, env: { HOME: root, USERPROFILE: root } };
  const spawn = (exe, args, opts) => {
    const child = new EventEmitter(); child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 0; child.kill = () => {};
    child.stdin = { on() {}, end() { setImmediate(() => {
      let out = ''; let code = 0; const line = args.slice(1);
      if (args[0] === 'NPM') {
        s.calls.push(line);
        if (line[0] === 'view') out = JSON.stringify(s.latest);
        else { s.version = onInstall(line.at(-1).split('@').at(-1)); s.sawLock = fs.readdirSync(root).some((f) => f.endsWith('.lock')); }
      } else if (line[0] === '--version') { if (s.version) out = `${s.version} (fake)`; else code = 1; }
      assert.equal(opts.env.DISABLE_AUTOUPDATER, undefined);
      if (out) child.stdout.emit('data', Buffer.from(out));
      child.emit('close', code);
    }); } };
    return child;
  };
  s.update = (more = {}) => updateCli(product, { resolve: async () => ({ file: 'node', args: [file] }), verify: async () => ({ ready: true, code: null }), env: { DISABLE_AUTOUPDATER: '1' }, userEnv: s.env,
    spawn, lockDir: root, npm: { file: 'node', args: ['NPM'] }, ...more });
  s.installs = () => s.calls.filter((c) => c[0] === 'install');
  return s;
}

test('판 견주기', () => {
  assert.ok(newerVersion('2.1.357', '2.1.327')); assert.ok(newerVersion('0.180.0', '0.99.9'));
  assert.ok(!newerVersion('2.1.327', '2.1.327')); assert.ok(!newerVersion('2.1.9', '2.1.10'));
});

for (const product of ['claude-code', 'codex']) {
  test(`${product}: 새 판이 있으면 실행기가 쓰는 그 설치 폴더에 넣고, 같은 판이면 두지 않는다`, async (t) => {
    const s = setup(t, product, { version: '1.0.0', latest: '1.2.0' });
    assert.deepEqual(await s.update(), { status: 'updated', from: '1.0.0', to: '1.2.0' });
    assert.equal(s.installs().length, 1);
    assert.equal(s.installs()[0][s.installs()[0].indexOf('--prefix') + 1], s.prefix);
    assert.equal(s.sawLock, true, '바꾸는 동안 다른 실행기에 알린다');
    assert.equal(await cliUpdateRunning(product, { lockDir: s.root }), false, '끝나면 푼다');
    assert.equal((await s.update()).status, 'current'); assert.equal(s.installs().length, 1);
  });

  test(`${product}: 실행기와 맞지 않는 새 판은 앞 판으로 되돌리고 다시 넣지 않는다`, async (t) => {
    const s = setup(t, product, { version: '1.0.0', latest: '3.0.0' });
    const verify = async () => ({ ready: false, code: s.version === '3.0.0' ? 'CODEX_UNSUPPORTED' : null });
    const res = await s.update({ verify });
    assert.equal(res.status, 'failed'); assert.equal(s.version, '1.0.0'); assert.match(res.reason, /1\.0\.0/);
    assert.equal(s.installs().length, 2);
    assert.equal((await s.update({ verify })).status, 'current'); assert.equal(s.installs().length, 2);
    s.latest = '3.0.1';
    assert.equal((await s.update({ verify })).status, 'updated', '더 새 판은 다시 해 본다');
  });
}

test('설치가 깨지면 앞 판을 다시 넣고, 로그인 문제는 되돌리지 않는다', async (t) => {
  let n = 0; const s = setup(t, 'claude-code', { version: '1.0.0', latest: '4.0.0', onInstall: (v) => (++n === 1 ? null : v) });
  assert.equal((await s.update()).status, 'failed'); assert.equal(s.version, '1.0.0');
  const auth = setup(t, 'claude-code', { version: '1.0.0', latest: '4.1.0' });
  assert.equal((await auth.update({ verify: async () => ({ ready: false, code: 'CODEX_AUTH_REQUIRED' }) })).status, 'updated');
});

test('끔 설정·시험판·다른 실행기가 바꾸는 중·그 밖의 설치는 건드리지 않는다', async (t) => {
  const s = setup(t, 'claude-code', { version: '1.0.0', latest: '5.0.0' });
  assert.equal((await s.update({ userEnv: { ...s.env, HWPX_COWORK_CLI_UPDATE: '0' } })).status, 'off');
  fs.mkdirSync(path.join(s.root, '.claude')); const settings = path.join(s.root, '.claude', 'settings.json');
  fs.writeFileSync(settings, JSON.stringify({ env: { DISABLE_AUTOUPDATER: '1' } }));
  assert.equal((await s.update()).status, 'off'); fs.rmSync(settings);
  const c = setup(t, 'codex', { version: '1.0.0', latest: '5.0.0-alpha.1' });
  assert.equal((await c.update()).status, 'failed');
  fs.mkdirSync(path.join(c.root, '.codex')); fs.writeFileSync(path.join(c.root, '.codex', 'config.toml'), 'check_for_update_on_startup = false\n');
  assert.equal((await c.update()).status, 'off');
  const lock = path.join(s.root, 'hwpx-cowork-claude-code-update.lock');
  fs.writeFileSync(lock, 'x'); assert.equal((await s.update()).status, 'busy');
  fs.utimesSync(lock, new Date(0), new Date(0)); assert.equal(await cliUpdateRunning('claude-code', { lockDir: s.root }), false, '끊긴 실행이 남긴 잠금은 무시한다');
  const own = path.join(s.root, 'claude.exe'); fs.writeFileSync(own, '');
  assert.equal((await cliInstallKind('claude-code', { file: own, args: [] }, { env: s.env })).kind, 'other');
  assert.equal((await cliInstallKind('claude-code', { file: path.join(s.pkg, 'bin', 'cli.js'), args: [] }, { env: { ...s.env, ANDROID_ROOT: '/system' } })).kind, 'other');
  assert.equal(s.installs().length + c.installs().length, 0);
});

test('Windows: 설치 폴더의 실행 파일을 누가 쓰는 중이면 미룬다', { skip: !WIN }, async (t) => {
  const s = setup(t, 'codex', { version: '1.0.0', latest: '6.0.0' });
  const dir = path.join(s.pkg, 'node_modules', 'vendor'); fs.mkdirSync(dir, { recursive: true });
  const exe = path.join(dir, 'codex.exe'); fs.copyFileSync(path.join(process.env.SystemRoot, 'System32', 'PING.EXE'), exe);
  const child = realSpawn(exe, ['-n', '30', '127.0.0.1'], { stdio: 'ignore', windowsHide: true });
  await new Promise((r) => child.once('spawn', r));
  try { assert.equal((await s.update()).status, 'busy'); assert.equal(s.installs().length, 0); }
  finally { const gone = new Promise((r) => child.once('exit', r)); child.kill(); await gone; }
  await sleep(200);
  assert.equal((await s.update()).status, 'updated');
});

test('실행기: 맡은 요청을 끝낸 뒤에만 올리고, 올리는 동안 온 요청은 끝난 뒤 처리하며, 모델 목록을 다시 알린다', async (t) => {
  const srv = await startServer({ ai: 'off' }); t.after(() => srv.stop());
  const doc = await (await HwpxDoc.load(fs.readFileSync(fixture('tool_memo_tracked.hwpx')))).flattened();
  const { id } = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await doc.save())); const D = `/api/docs/${id}`;
  const create = async (instruction) => (await srv.api('a')(`${D}/requests`, { method: 'POST', body: { kind: 'review', target: { ref: 's0/p1' }, instruction, route: 'queue' } })).request;
  const events = []; let updating = false; let models = ['old-model']; let elsewhere = true; let second = null;
  const ai = {
    runKind: 'claude-code', runSettings: { model: null, effort: null }, setRunSettings() {},
    async listModels() { assert.equal(updating, false, '올리는 동안 같은 CLI 를 띄우지 않는다'); return models.map((m) => ({ id: m })); },
    async cliUpdating() { return elsewhere; },
    async updateCli() { updating = true; events.push('update'); second = await create('올리는 동안 온 요청'); await sleep(400); models = ['new-model']; updating = false; events.push('updated'); return { status: 'updated', from: '1.0.0', to: '1.1.0' }; },
    async runV2({ brief }, { signal, toolContext }) {
      assert.equal(updating, false, '올리는 동안 요청을 처리하지 않는다'); events.push(`run${brief.request_id}`);
      await toolContext.call('finish', { no_changes_reason: '이 시험 검토의 결론은 기존 문서를 고칠 필요가 없다는 것입니다.' }, signal);
      return { finished: toolContext.finished, usage: { input: 1, output: 1 }, model: 'fake', execution: 'tool-agent' };
    },
  };
  const first = await create('먼저 온 요청'); const lines = [];
  const timing = { pollMs: 100, backoffMs: 30, maxBackoffMs: 60, connectTimeoutMs: 3000, callTimeoutMs: 5000, deadMs: 3000, cliWaitMs: 50 };
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: 'Claude Code (실행기)', timing, cliUpdate: true, log: (l) => lines.push(l) }).start();
  t.after(() => worker.stop());
  await sleep(400); assert.deepEqual(events, [], '다른 실행기가 CLI 를 바꾸는 동안 맡지 않는다');
  elsewhere = false;
  const end = Date.now() + 15000; while (worker.stats().completed < 2 && Date.now() < end) await sleep(30);
  assert.deepEqual(events, [`run${first.rid}`, 'update', 'updated', `run${second.rid}`]);
  assert.ok(lines.some((l) => l.includes('1.0.0') && l.includes('1.1.0')), lines.join('\n'));
  assert.ok(lines.some((l) => l.includes('new-model')), lines.join('\n'));
  await sleep(300); assert.equal(events.filter((e) => e === 'update').length, 1, '다음 확인은 6시간 뒤');
});

test('실행기를 띄우는 두 길(ai-worker·codex-agent)이 모두 CLI 업데이트를 켠다', async () => {
  const { runCodexAgent, parseCodexAgentArgs } = await import('../scripts/codex-agent.mjs');
  let got = null;
  await runCodexAgent({ options: parseCodexAgentArgs(['--check'], { HWPX_COWORK_TOKEN: 't' }), env: {}, dependencies: { log() {}, createWorkerAi: () => ({ check: async () => ({ ready: true }) }),
    createApiWorker: (o) => { got = o; return { stop: async () => {} }; }, checkWorkerConnection: async () => ({ connected: true }) } });
  assert.equal(got.cliUpdate, true);
  assert.match(fs.readFileSync(new URL('../scripts/ai-worker.mjs', import.meta.url), 'utf8'), /createApiWorker\(\{[^}]*cliUpdate: true/);
});

test('강제로 꺼진 실행기가 남긴 업데이트 잠금: 주인이 없으면 1분 뒤부터 무시한다(2026-12-31)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-lock-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lock = path.join(dir, 'hwpx-cowork-codex-update.lock'); const running = () => cliUpdateRunning('codex', { lockDir: dir }); const age = (ms) => { const d = new Date(Date.now() - ms); fs.utimesSync(lock, d, d); };
  const dead = spawnSync(process.execPath, ['-e', '0']).pid;
  fs.writeFileSync(lock, String(dead)); assert.equal(await running(), true, '방금 생긴 잠금은 남은 npm 을 기다린다'); age(90000); assert.equal(await running(), false);
  fs.writeFileSync(lock, dead + '\n' + process.pid); age(90000); assert.equal(await running(), true, '실행기는 죽었어도 설치가 돌고 있으면 그대로');
  fs.writeFileSync(lock, String(process.pid)); age(90000); assert.equal(await running(), true, '주인이 살아 있으면 그대로'); age(26 * 60000); assert.equal(await running(), false);
});

test('CLI 찾기: Mac·Linux 는 실행 권한이 있는 파일만 고른다(2026-12-31)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-exec-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'claude'); fs.writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(await runnableFile(file, { platform: 'darwin', env: {} }), true); assert.equal(await runnableFile(dir, { platform: 'darwin', env: {} }), false); assert.equal(await runnableFile(path.join(dir, 'none'), { platform: 'darwin', env: {} }), false);
  // Windows 의 access(X_OK) 는 늘 통과한다 — 권한 없는 파일은 POSIX 에서만 만들 수 있다
  if (process.platform !== 'win32') { fs.chmodSync(file, 0o644); assert.equal(await runnableFile(file, { platform: 'darwin', env: {} }), false); assert.equal(await runnableFile(file, { platform: 'linux', env: { ANDROID_ROOT: '/system' } }), true); }
});
