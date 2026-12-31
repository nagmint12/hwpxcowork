// AI 세션(2026-12-23 사용자 지시): 파일마다 이어지는 대화 + 지정한 자리의 작업 폴더를 Claude Code·Codex·Antigravity·Gemini CLI 가 함께 쓴다. 모델 호출 없음.
//   node --test tests/runner_sessions.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { sessionCli } from './helpers/session-cli.mjs';
import { createApiWorker } from '../server/worker.js';
import { ClaudeCodeProposer } from '../server/claude-cli-ai.js';
import { CodexProposer } from '../server/codex-ai.js';
import { GoogleCliProposer } from '../server/google-cli-ai.js';
import { RunnerSessions, folderTitle, rootProblem, trashFolder } from '../server/runner-sessions.js';
import { conversationForgetters } from '../server/runner-conversations.js';
import { cleanPath, cleanPrefs, DEFAULT_PREFS, extraFolders } from '../server/ai-session-prefs.js';
import { removeTree } from '../server/fs-safe.js';
import { createAiSessions } from '../server/ai-sessions.js';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { claudePersonalMcp, claudePersonalPlugin, codexPersonalMcp, stalePersonal } from '../server/runner-personal.js';
import { runCodexAgent } from '../scripts/codex-agent.mjs';

const temp = (t) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-sess-'))); t.after(() => removeTree(d)); return d; };
const until = async (fn, what, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`시간 초과: ${what}`); await new Promise((r) => setTimeout(r, 60)); } };
const prefs = (over = {}) => cleanPrefs(over, DEFAULT_PREFS, { strict: true });

test('설정: 기본은 파일마다 세션·작업 폴더만, 틀린 값은 거절, 경로는 절대 경로만', () => {
  assert.deepEqual(cleanPrefs(undefined), { mode: 'file', root: '', permissions: { shell: true, web: true, files: 'work', folders: [], mcp: false, skills: false, agents: false } });
  assert.throws(() => prefs({ mode: 'x' }), { code: 'BAD_AI_SESSION' }); assert.throws(() => prefs({ permissions: { folders: ['상대/경로'] } }), { code: 'BAD_AI_SESSION' });
  for (const p of ['D:\\AI 작업', 'D:/a/b', '\\\\srv\\share\\x', '/home/a']) assert.equal(cleanPath(p), p);
  for (const p of ['', 'a\\b', 'D:', 'D:\\a\\..\\b', 'D:\\a"b', 'D:\\a:b', '\\\\srv']) assert.equal(cleanPath(p), null, p);
  assert.deepEqual(extraFolders(prefs({ permissions: { files: 'folders', folders: ['C:\\a', 'C:\\b'] } }).permissions, { existing: (f) => f.endsWith('a') }), ['C:\\a']);
  assert.deepEqual(extraFolders(prefs({ permissions: { files: 'work', folders: ['C:\\a'] } }).permissions), []);
  assert.deepEqual(extraFolders(prefs({ permissions: { files: 'all' } }).permissions, { platform: 'win32', existing: (f) => f === 'D:\\' }), ['D:\\']);
  assert.equal(folderTitle('2026/사업: 계획?.hwpx'), '2026 사업 계획'); assert.equal(folderTitle('con'), 'con 문서'); assert.equal(folderTitle('...'), '문서');
  if (process.platform === 'win32') for (const p of ['D:\\', os.homedir(), process.env.SystemRoot + '\\x']) assert.ok(rootProblem(p), p);
  assert.equal(rootProblem(path.join(os.homedir(), 'x', 'y')), null);
});

test('세션: 파일마다 폴더가 따로, 모든 문서 모드는 하나, 다른 사용자와 섞이지 않는다', async (t) => {
  const root = temp(t); const s = new RunnerSessions({ env: { HWPX_COWORK_WORK_ROOT: path.join(root, 'r') }, home: root, host: 'PC' }); s.setOwner('srv', '가');
  const a = await s.open({ kind: 'codex', docId: 'd1', title: '보고서.hwpx' }); const b = await s.open({ kind: 'codex', docId: 'd2', title: '보고서.hwpx' });
  assert.equal(path.basename(a.dir), '보고서'); assert.equal(path.basename(b.dir), '보고서 (2)');
  assert.equal((await s.open({ kind: 'claude-code', docId: 'd1', title: '이름 바꿈' })).dir, a.dir, '제목이 바뀌어도 같은 폴더, 다른 AI 도 같은 폴더');
  const all1 = await s.open({ prefs: prefs({ mode: 'all' }), kind: 'codex', docId: 'd1', title: 'x', thread: 't9' }); const all2 = await s.open({ prefs: prefs({ mode: 'all' }), kind: 'codex', docId: 'd2', title: 'y' });
  assert.equal(all1.dir, all2.dir); assert.equal(all1.thread, 'main');
  const other = new RunnerSessions({ env: { HWPX_COWORK_WORK_ROOT: path.join(root, 'r') }, home: root }); other.setOwner('srv', '나');
  assert.notEqual((await other.open({ kind: 'codex', docId: 'd1', title: '보고서' })).dir, a.dir); assert.equal(other.list().sessions.length, 1); assert.equal(s.list().sessions.length, 3);
  await assert.rejects(s.open({ kind: 'codex', docId: '../x', title: 'x' }), { code: 'NO_SESSION' });
  // 쓸 수 없는 자리면 기본 폴더로 가고 까닭을 알린다
  assert.ok(s.list(prefs({ root: root })).rootError, '사용자 폴더 전체'); assert.equal(s.list(prefs({ root: path.join(root, '다른 자리') })).rootError, null);
});

test('정리: 기억만 지우면 파일은 남고, 모두 지우면 그 세션 폴더만 없어진다. 처리 중·손댄 기록·바깥 경로는 거절', async (t) => {
  const root = temp(t); const forgot = []; const opened = []; const trashed = [];
  const s = new RunnerSessions({ env: { HWPX_COWORK_WORK_ROOT: path.join(root, 'r') }, home: root, forgetters: { codex: async (id) => { forgot.push(id); } }, open: async (p) => opened.push(p), trash: async (p) => { trashed.push(p); removeTree(p); } });
  s.setOwner('srv', '가'); const ws = await s.open({ kind: 'codex', docId: 'd1', title: '문서' }); const keep = await s.open({ kind: 'codex', docId: 'd2', title: '다른' });
  const id = '11111111-1111-4111-8111-111111111111'; ws.setConversation(id); ws.setConversation('나쁜 값'); assert.equal(ws.conversation, id);
  fs.mkdirSync(path.join(ws.work, 'regression_demo')); fs.writeFileSync(path.join(ws.work, 'regression_demo', 'a.py'), 'print(1)'); fs.writeFileSync(path.join(ws.temp, 'x'), 'x');
  const md = fs.readFileSync(ws.record({ rid: 1, instruction: '분석해 줘', answer: '했습니다', status: 'done' }), 'utf8');
  assert.match(md, /분석해 줘/); assert.match(md, /- work\/regression_demo\/a\.py/); assert.ok(!md.includes('tmp/'));
  await assert.rejects(s.remove(DEFAULT_PREFS, ws.key), { code: 'SESSION_BUSY' });
  await ws.close(); await keep.close(); assert.ok(!fs.existsSync(ws.temp));
  await s.openFolder(DEFAULT_PREFS, ws.key); assert.deepEqual(opened, [ws.work]);
  assert.deepEqual(await s.remove(DEFAULT_PREFS, ws.key), { left: [] }); assert.deepEqual(forgot, [id]);
  assert.ok(fs.existsSync(path.join(ws.work, 'regression_demo', 'a.py'))); assert.deepEqual(fs.readdirSync(ws.history), []);
  await s.remove(DEFAULT_PREFS, ws.key, { what: 'all', root: s.list().root }); assert.deepEqual(trashed, [ws.dir]); assert.ok(fs.existsSync(keep.dir)); assert.equal(s.list().sessions.length, 1);
  // 기록의 폴더 이름을 바꿔 바깥을 가리키게 해도 지우지 않는다
  const f = path.join(keep.meta, 'session.json'); const outside = path.join(root, '바깥'); fs.mkdirSync(outside);
  for (const folder of ['..\\바깥', '../바깥', '..', '.hwpx-cowork', '']) { fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), folder })); await assert.rejects(s.remove(DEFAULT_PREFS, keep.key, { what: 'all', root: s.list().root }), { code: 'NO_SESSION' }, folder); }
  for (const key of ['../x', 'd2-00000000']) await assert.rejects(async () => s.remove(DEFAULT_PREFS, key, { what: 'all', root: s.list().root }), { code: 'NO_SESSION' });
  assert.ok(fs.existsSync(outside)); assert.equal(trashed.length, 1);
});

test('동시에 쓰기(2026-12-23 검증에서 재현한 결함): 지우는 중의 요청은 기다렸다 새로 열고, 실행끼리 설정·기억·폴더를 건드리지 않는다', async (t) => {
  const root = temp(t); const id = '11111111-1111-4111-8111-111111111111';
  const mk = (n, o = {}) => { const s = new RunnerSessions({ env: { HWPX_COWORK_WORK_ROOT: path.join(root, n) }, home: root, trash: async (p) => removeTree(p), ...o }); s.setOwner('srv', '가'); return s; };
  // 지우는 동안 온 요청
  let s = mk('1', { forgetters: { codex: () => new Promise((r) => setTimeout(r, 400)) } }); const a = await s.open({ kind: 'codex', docId: 'd1', title: '문서' }); a.setConversation(id); await a.close();
  const gone = s.remove(DEFAULT_PREFS, a.key, { what: 'all', root: s.list().root }); await new Promise((r) => setTimeout(r, 80)); const w = await s.open({ kind: 'claude-code', docId: 'd1', title: '문서' }); await gone;
  assert.ok(fs.existsSync(w.runDir) && fs.existsSync(w.dir)); w.setConversation(id); assert.equal(w.conversation, id); await w.close();
  // 같은 실행기 두 벌: 뒤의 것은 기억을 잇지 않고, 끝나도 앞 것의 파일을 두며, 도는 동안 지우기는 거절
  const x = await s.open({ kind: 'codex', docId: 'd2', title: '문서' }); fs.writeFileSync(path.join(x.runDir, 'mcp.json'), '{}'); const y = await s.open({ kind: 'codex', docId: 'd2', title: '문서' });
  assert.deepEqual([x.keepsMemory, y.keepsMemory], [true, false]); await x.close(); await assert.rejects(s.remove(DEFAULT_PREFS, x.key), { code: 'SESSION_BUSY' }); fs.writeFileSync(path.join(y.runDir, 'm'), ''); await y.close(); await s.remove(DEFAULT_PREFS, x.key);
  // 강제로 꺼진 실행의 잠금: 살아 있는 다른 프로그램의 번호여도 시각이 멈췄으면 남은 것
  const z = await s.open({ kind: 'codex', docId: 'd3', title: '문서' }); await z.close(); const old = new Date(Date.now() - 120000);
  for (const n of ['mem-codex.lock', 'use-codex-aaaaaaaaaaaa.lock']) { fs.writeFileSync(path.join(z.meta, n), JSON.stringify({ pid: process.ppid, token: 'x' })); fs.utimesSync(path.join(z.meta, n), old, old); }
  fs.mkdirSync(path.join(z.meta, 'run-codex-dead')); const z2 = await s.open({ kind: 'codex', docId: 'd3', title: '문서' }); assert.equal(z2.keepsMemory, true); assert.ok(!fs.existsSync(path.join(z.meta, 'run-codex-dead'))); await z2.close(); await s.remove(DEFAULT_PREFS, z.key, { what: 'all', root: s.list().root });
  // 목록이 보인 자리와 지금 자리가 다르면 지우지 않는다
  s = mk('2'); const other = prefs({ root: path.join(root, '외장') }); const p = await s.open({ prefs: other, kind: 'codex', docId: 'd1', title: '문서' }); await p.close(); const q = await s.open({ kind: 'codex', docId: 'd1', title: '문서' }); await q.close();
  const shown = s.list(other).root; fs.renameSync(path.join(root, '외장'), path.join(root, '뺌')); fs.writeFileSync(path.join(root, '외장'), ''); await assert.rejects(s.remove(other, p.key, { what: 'all', root: shown }), { code: 'ROOT_CHANGED' }); assert.ok(fs.existsSync(q.dir));
  // 링크로 바꿔 둔 임시 폴더·손댄 폴더 이름 → 바깥과 남의 폴더는 그대로, 실패해도 잠금이 남지 않는다
  const out = path.join(root, '밖'); fs.mkdirSync(path.join(out, 'codex'), { recursive: true }); removeTree(path.join(q.work, 'tmp')); fs.symlinkSync(out, path.join(q.work, 'tmp'), 'junction');
  await assert.rejects(s.open({ kind: 'codex', docId: 'd1', title: '문서' }), { code: 'NO_SESSION' }); assert.deepEqual(fs.readdirSync(out), ['codex']); fs.unlinkSync(path.join(q.work, 'tmp'));
  const mineDir = path.join(root, '2', '내 자료'); fs.mkdirSync(mineDir); const f = path.join(q.meta, 'session.json'); const info = JSON.parse(fs.readFileSync(f, 'utf8')); fs.writeFileSync(f, JSON.stringify({ ...info, folder: '내 자료' }));
  await assert.rejects(s.remove(DEFAULT_PREFS, q.key, { what: 'all', root: s.list().root }), { code: 'NO_SESSION' }); assert.ok(fs.existsSync(mineDir)); fs.writeFileSync(f, JSON.stringify(info)); await s.remove(DEFAULT_PREFS, q.key, { what: 'all', root: s.list().root }); assert.ok(!fs.existsSync(q.dir));
});

test('두 실행기(프로세스 둘)가 같은 새 문서를 동시에 열어도 폴더는 하나', { timeout: 60000 }, async (t) => {
  const root = temp(t); const at = Date.now() + 1500; const code = `import { RunnerSessions } from ${JSON.stringify(new URL('../server/runner-sessions.js', import.meta.url).href)};
    const [root, kind, at] = process.argv.slice(1); const s = new RunnerSessions({ env: { HWPX_COWORK_WORK_ROOT: root }, home: root + '-h' }); s.setOwner('srv', '가'); await new Promise((r) => setTimeout(r, at - Date.now()));
    const out = []; for (let i = 0; i < 20; i++) { const w = await s.open({ kind, docId: 'd' + i, title: '문서' }); out.push(w.dir); await w.close(); } console.log(JSON.stringify(out));`;
  const run = (kind) => new Promise((ok, no) => execFile(process.execPath, ['--input-type=module', '-e', code, path.join(root, 'r'), kind, String(at)], (e, o, er) => (e ? no(new Error(er)) : ok(JSON.parse(o)))));
  const [a, b] = await Promise.all([run('codex'), run('claude-code')]); assert.deepEqual(a, b); assert.equal(new Set(a).size, 20);
});

test('서버: 작업 중이라 못 지운 기억은 다음에 다시, 상태 파일은 PC 10대까지, 자리가 바뀐 명령은 거절', (t) => {
  const dataDir = temp(t); const u = { name: '가' }; const A = createAiSessions({ config: { dataDir }, agents: () => ({ sessions: () => [{ session: 'S', runKind: 'codex' }], sendSession() {} }) });
  const row = { key: 'd1-aaaaaaaa', title: '문서', kinds: [] }; A.report(u, { host: 'PC', root: 'C:\\a', sessions: [row] }, 'S', 'codex'); A.forgetThread(u, 'd1', 't1');
  const c = A.claim(u, { host: 'PC' }); assert.equal(c.thread, 't1'); assert.ok(A.claim(u, { host: 'PC', skip: [c.id] }).none); A.done(u, { id: c.id, host: 'PC', ok: false, busy: true });
  assert.equal(A.claim(u, { host: 'PC' }).id, c.id); A.done(u, { id: c.id, host: 'PC', ok: true }); assert.ok(A.claim(u, { host: 'PC' }).none); assert.equal(A.claim(u, { host: 'PC2' }).id, c.id);
  assert.throws(() => A.command(u, { host: 'PC', key: row.key, action: 'delete', root: 'C:\\b' }), { code: 'ROOT_CHANGED' }); assert.equal(A.command(u, { host: 'PC', key: row.key, action: 'delete', root: 'C:\\a' }).state, 'wait');
  for (let i = 0; i < 30; i++) A.report(u, { host: 'H' + i, sessions: [row] }, 'S', 'codex'); assert.ok(A.view(u).hosts.length <= 10); assert.equal(A.view({ name: '나' }).hosts.length, 0);
});

test('실행기: 설정을 읽지 못하면 앞서 읽은(그새 끈) 권한으로 돌지 않는다', async (t) => {
  const s = new RunnerSessions({ env: { HWPX_COWORK_WORK_ROOT: path.join(temp(t), 'r') } }); let status = 200;
  const w = createApiWorker({ url: 'http://localhost:1/mcp', token: 't', ai: { runMcp() {}, runKind: 'codex', runSettings: {}, setRunSettings() {} }, sessions: s, log() {}, fetchImpl: async () => new Response(JSON.stringify({ serverId: 's', user: 'u', prefs: DEFAULT_PREFS }), { status }) });
  assert.equal((await w.sessionPrefs()).permissions.shell, true); status = 500; await assert.rejects(w.sessionPrefs(), { code: 'SESSION_PREFS' }); status = 404; assert.equal(await w.sessionPrefs(), null); await w.stop();
});

test('개인 MCP → Codex 설정: 사용자가 막은 도구·승인은 그대로, 비밀은 명령줄에 없고, 우리 도구 이름·끈 서버·키가 든 주소는 뺀다', () => {
  const r = codexPersonalMcp({ a: { command: 'x', args: ['--key', 's1'], env: { KEY: 's1' }, env_vars: ['TOK'], disabled_tools: ['send_mail'], tools: { rm: { approval_mode: 'prompt' } } }, web: { url: 'https://e.test/mcp', http_headers: { Authorization: 'Bearer s2' }, bearer_token_env_var: 'TOK', default_tools_approval_mode: 'writes' },
    HWPX: { command: 'y' }, off: { command: 'z', enabled: false }, 'b.c': { command: 'z' }, q: { url: 'https://e.test/mcp?key=s4' } }, { env: { TOK: 's3' }, file: 'F', launcher: 'L' });
  assert.deepEqual([r.names, r.skipped], [['a', 'web'], 2]); assert.deepEqual(r.file, { a: { command: 'x', args: ['--key', 's1'], env: { TOK: 's3', KEY: 's1' } } }); assert.deepEqual(r.env, { HWPX_PERSONAL_1: 'Bearer s2', HWPX_PERSONAL_2: 's3' }); assert.deepEqual(r.hidden, Object.keys(r.env));
  assert.ok(!/s1|s2|s3|s4/.test(r.config.join())); assert.match(r.config[0], /"args"=\["L","F","a"\].*"disabled_tools"=\["send_mail"\],"default_tools_approval_mode"="approve","tools"=\{"rm"=\{"approval_mode"="prompt"\}\}/); assert.match(r.config[1], /"default_tools_approval_mode"="writes"/); assert.deepEqual(codexPersonalMcp(null).names, []);
});

test('개인 MCP 시작 프로그램: 값은 그 서버에만 주고 우리 토큰은 주지 않는다 · Claude 쪽도 우리 토큰을 비운다', async (t) => {
  const d = temp(t); const f = path.join(d, '설정 파일.json'); fs.writeFileSync(f, JSON.stringify({ a: { command: process.execPath, args: ['-e', 'console.log(JSON.stringify([process.env.KEY,process.env.HWPX_COWORK_TOKEN??null,process.env.HWPX_PERSONAL_1??null,process.argv[1]]))', '빈 칸 값'], env: { KEY: 's1' } } }));
  const out = await new Promise((r) => execFile(process.execPath, [fileURLToPath(new URL('../server/runner-mcp-launch.js', import.meta.url)), f, 'a'], { env: { ...process.env, HWPX_COWORK_TOKEN: 'ours', HWPX_PERSONAL_1: 'x' } }, (e, o) => r(o))); assert.deepEqual(JSON.parse(out), ['s1', null, null, '빈 칸 값']);
  fs.writeFileSync(path.join(d, '.claude.json'), JSON.stringify({ mcpServers: { mine: { command: 'x', env: { A: '1' } }, web: { type: 'http', url: 'https://e' }, Docx: { command: 'x' } } })); const c = claudePersonalMcp({ CLAUDE_CONFIG_DIR: d });
  assert.deepEqual(c, { mine: { command: 'x', env: { A: '1', HWPX_COWORK_TOKEN: '', HWPX_CODEX_JOB: '', HWPX_COWORK_DEBUG_DIR: '' } }, web: { type: 'http', url: 'https://e' } }); fs.writeFileSync(path.join(d, '.claude.json'), '{깨짐'); assert.throws(() => claudePersonalMcp({ CLAUDE_CONFIG_DIR: d }));
});

test('개인 스킬 사본: 같으면 다시 쓰고, 원본이 바뀌거나 사본이 고쳐지면 새로. 깨진·도는 링크는 건너뛰고 동시에 만들어도 된다', async (t) => {
  const d = temp(t); const env = { CLAUDE_CONFIG_DIR: path.join(d, 'c') }; const cacheRoot = path.join(d, 'k'); const a0 = path.join(d, 'c', 'skills', 'a'); fs.mkdirSync(path.join(a0, 'node_modules', 'x'), { recursive: true }); const f = path.join(a0, 'SKILL.md'); fs.writeFileSync(f, '하나');
  fs.symlinkSync(path.join(d, '없는 곳'), path.join(a0, '깨짐'), 'junction'); fs.symlinkSync(path.join(d, 'c', 'skills'), path.join(a0, '돎'), 'junction'); const make = () => claudePersonalPlugin({ env, skills: true, cacheRoot });
  const [a, a2, a3] = await Promise.all([make(), make(), make()]); assert.equal(a2.dir, a.dir); assert.equal(a3.dir, a.dir); const copy = path.join(a.dir, 'skills', 'a', 'SKILL.md'); assert.equal(fs.readFileSync(copy, 'utf8'), '하나'); assert.ok(!fs.existsSync(path.join(a.dir, 'skills', 'a', 'node_modules'))); assert.equal((await make()).dir, a.dir);
  fs.writeFileSync(copy, '모델이 고침'); const b = await make(); assert.equal(fs.readFileSync(path.join(b.dir, 'skills', 'a', 'SKILL.md'), 'utf8'), '하나'); fs.writeFileSync(f, '바뀐 글'); const c = await make(); assert.equal(fs.readFileSync(path.join(c.dir, 'skills', 'a', 'SKILL.md'), 'utf8'), '바뀐 글');
  const old = new Date(Date.now() - 2 * 86400000); fs.utimesSync(a.dir, old, old); assert.deepEqual(stalePersonal(cacheRoot, c.dir), [a.dir]); assert.deepEqual(stalePersonal(path.join(d, '없음')), []); assert.equal(await claudePersonalPlugin({ env, agents: true, cacheRoot }), null);
});

test('실행기를 켜는 길은 모두 세션을 넘긴다', async () => {
  let got; const ai = { check: async () => ({ ready: true }) };
  await runCodexAgent({ options: { provider: 'codex', url: 'http://localhost:1/mcp', token: 't', check: true }, env: {}, dependencies: { log() {}, createWorkerAi: () => ai, createApiWorker: (o) => { got = o; return { stop: async () => {} }; }, checkWorkerConnection: async () => ({ connected: true }) } });
  assert.ok(got.sessions instanceof RunnerSessions);
  for (const f of ['ai-worker.mjs', 'codex-agent.mjs']) assert.match(fs.readFileSync(new URL(`../scripts/${f}`, import.meta.url), 'utf8'), /createApiWorker\(\{[^}]*sessions|makeNormal\(\{[^}]*sessions/s, f);
});

test('이어 간 대화의 누계 토큰에서 이번 몫만(agy 1.6.1 실제 값)', async (t) => {
  const s = new RunnerSessions({ env: { HWPX_COWORK_WORK_ROOT: path.join(temp(t), 'r') } }); s.setOwner('srv', '가'); const w = await s.open({ kind: 'antigravity', docId: 'd1', title: '문서' }); const id = '44444444-4444-4444-8444-444444444444'; w.setConversation(id);
  const got = [[22292, 2054, 42057], [26742, 2543, 74802], [32186, 3167, 109764]].map(([input, output, cacheRead]) => { const u = w.sinceLast(id, { input, output, cacheRead, toolCalls: 1 }); return [u.input, u.output, u.cacheRead, u.toolCalls]; });
  assert.deepEqual(got, [[22292, 2054, 42057, 1], [4450, 489, 32745, 1], [5444, 624, 34962, 1]]); await w.close();
});

test('CLI 가 저장한 대화 지우기: 그 번호만', async (t) => {
  const home = temp(t); const id = '22222222-2222-4222-8222-222222222222'; const other = '33333333-3333-4333-8333-333333333333'; const calls = [];
  const p = path.join(home, '.claude', 'projects', 'x'); fs.mkdirSync(path.join(p, id), { recursive: true }); for (const i of [id, other]) fs.writeFileSync(path.join(p, `${i}.jsonl`), '{}');
  const brain = path.join(home, '.gemini', 'antigravity-cli', 'brain'); for (const i of [id, other]) fs.mkdirSync(path.join(brain, i), { recursive: true });
  const f = conversationForgetters({ env: {}, home, run: async (l, a) => { calls.push(a); return { code: 0, stdout: '', stderr: '' }; }, resolveCodex: async () => ({ file: 'c', args: [] }), resolveGoogle: async () => ({ file: 'a', args: [] }) });
  for (const k of ['claude-code', 'codex', 'antigravity', 'gemini-cli']) { await f[k](id); await assert.rejects(f[k]('*'), /번호/); }
  assert.deepEqual(fs.readdirSync(p), [`${other}.jsonl`]); assert.deepEqual(fs.readdirSync(brain), [other]);
  assert.deepEqual(calls, [['delete', '--force', id], ['conversations', 'clean', '--yes', id]]);
});

test('서버·실행기: 세 회사 AI 가 같은 폴더에서 이어 일하고, 권한·폴더 열기·삭제를 웹에서 정한다', { timeout: 120000 }, async (t) => {
  const base = temp(t); const srv = await startServer({ ai: 'off' }); const workers = []; t.after(async () => { for (const w of workers) await w.stop(); await srv.stop(); });
  const api = srv.api('a'); const docA = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'), '분석 문서.hwpx'); const docB = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'), '다른 문서.hwpx');
  const opened = []; const forgot = []; const AIS = { 'claude-code': (d) => new ClaudeCodeProposer({}, d), codex: (d) => new CodexProposer({}, d), antigravity: (d) => new GoogleCliProposer({ provider: 'antigravity' }, d), 'gemini-cli': (d) => new GoogleCliProposer({ provider: 'gemini-cli' }, d) };
  const AI_ENV = { ...process.env };
  const NAMES = { 'claude-code': 'Claude Code (실행기)', codex: 'ChatGPT (Codex)', antigravity: 'Antigravity CLI', 'gemini-cli': 'Gemini CLI' };
  const start = async (kind) => {
    const sessions = new RunnerSessions({ env: { HWPX_COWORK_WORK_ROOT: path.join(base, '기본') }, home: base, host: '시험PC', open: async (p) => opened.push(p), trash: async (p) => removeTree(p),
      forgetters: { [kind]: async (id) => { forgot.push(id); }, 'claude-code': async (id) => { forgot.push(id); }, codex: async (id) => { forgot.push(id); }, antigravity: async (id) => { forgot.push(id); }, 'gemini-cli': async (id) => { forgot.push(id); } } });
    const w = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai: AIS[kind]({ ...(await sessionCli(base, kind)), env: AI_ENV }), agent: NAMES[kind], sessions, log() {} });
    workers.push(w); w.start(); await until(async () => (await api('/api/me/ai-sessions')).hosts[0]?.online, `${kind} 연결`); return w;
  };
  const runs = () => fs.readFileSync(path.join(base, 'runs.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const act = (o) => fs.writeFileSync(path.join(base, 'act.json'), JSON.stringify(o));
  const ask = async (doc, kind, instruction, extra = {}) => {
    const before = fs.existsSync(path.join(base, 'runs.jsonl')) ? runs().length : 0;
    const { request } = await api(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction, target: { scope: 'document' }, options: { runSettings: { kind, pin: true } }, route: 'agent', ...extra } });
    const done = await until(async () => { const r = await api(`/api/docs/${doc.id}/requests/${request.rid}`); return ['done', 'failed'].includes(r.status) && r; }, `${kind} 요청`); assert.equal(done.status, 'done', done.error || '');
    await until(async () => workers.every((w) => !w.active), '마무리'); return { runs: runs().slice(before), last: runs().at(-1) };
  };
  // 네 AI 에 한꺼번에 맡긴다(같은 세션 폴더를 동시에 쓴다) → { 종류: { runs, last } }
  const askAll = async (doc, kinds, instruction) => { const before = runs().length; await Promise.all(kinds.map((k) => ask(doc, k, instruction))); return Object.fromEntries(kinds.map((k) => { const mine = runs().slice(before).filter((r) => r.provider === k); return [k, { runs: mine, last: mine.at(-1) }]; })); };
  const KINDS = Object.keys(AIS); await Promise.all(KINDS.map(start));

  // Claude 가 파이썬 코드를 만든다 → 작업 폴더에 남는다
  act({ write: { 'work/regression_demo/regression.py': 'print("ols")' }, answer: '회귀분석 코드를 만들었습니다' });
  const c1 = (await ask(docA, 'claude-code', '회귀분석 코드를 만들어 줘')).last;
  assert.ok(c1.args.includes('--session-id') && !c1.args.includes('--no-session-persistence')); assert.match(c1.input, /세션: 이 작업 폴더/); assert.ok(!c1.input.includes('회귀분석 코드를 만들었습니다'));
  assert.equal(path.dirname(c1.cwd), path.join(base, '기본')); assert.ok(fs.existsSync(path.join(c1.cwd, 'work/regression_demo/regression.py'))); assert.ok(!fs.existsSync(c1.temp), '임시 파일은 비운다');
  // Codex·Antigravity·Gemini 가 같은 폴더에서 그 코드와 기록을 찾는다. 첫 입력에는 앞 대화를 싣지 않는다
  act({ read: ['work/regression_demo/regression.py'], answer: '코드를 찾았습니다' });
  for (const [k, { last: r }] of Object.entries(await askAll(docA, ['codex', 'antigravity', 'gemini-cli'], '클로드가 만든 파이썬 코드를 보여 줘'))) {
    assert.equal(r.cwd, c1.cwd, k); assert.equal(r.read['work/regression_demo/regression.py'], 'print("ols")', k); assert.equal(r.resume, null, k);
    assert.ok(r.seen.some((f) => /^history\/.*_요청1_claude-code\.md$/.test(f)), k); assert.ok(!r.input.includes('회귀분석 코드를 만들었습니다'), k);
  }
  assert.deepEqual(fs.readdirSync(c1.cwd).sort(), ['.hwpx-session', 'history', 'work'], '실행 설정 파일은 남지 않는다');
  assert.match(fs.readFileSync(path.join(c1.cwd, 'history', fs.readdirSync(path.join(c1.cwd, 'history')).find((f) => f.includes('요청1_'))), 'utf8'), /회귀분석 코드를 만들었습니다/);
  // 같은 AI 의 다음 요청은 그 대화를 이어간다. 다른 문서는 새 세션
  act({});
  const second = {}; for (const [k, { last: r }] of Object.entries(await askAll(docA, KINDS, '이어서'))) { second[k] = r; const first = runs().find((x) => x.provider === k); assert.equal(r.resume, first.id, k); }
  const usedBy = (await api(`/api/docs/${docA.id}/requests`)).filter((r) => r.handledBy?.includes('Codex')).map((r) => r.usage?.input); assert.deepEqual(usedBy, [100, 100], 'Codex 의 누계에서 이번 몫만');
  assert.deepEqual((await api(`/api/docs/${docA.id}/requests`)).filter((r) => r.handledBy?.includes('Antigravity')).map((r) => r.usage?.input), [100, 100], 'Antigravity 도');
  assert.equal(second['claude-code'].args[second['claude-code'].args.indexOf('--system-prompt-snapshot') + 1], 'off'); assert.ok(second.codex.args.indexOf('--sandbox') < second.codex.args.indexOf('resume'));
  assert.ok(second.codex.args.some((x) => x.includes('env_vars=') && x.includes('HWPX_COWORK_DEBUG_DIR')), '브리지의 진단 기록이 세션 폴더(cwd/logs)에 쌓이지 않게 자리를 넘긴다(2026-12-23 실제 Codex 실행에서 발견)');
  const b1 = (await ask(docB, 'claude-code', '새 문서')).last; assert.equal(b1.resume, null); assert.notEqual(b1.cwd, c1.cwd);
  // CLI 쪽 대화가 없어졌으면 새 대화로 한 번 더 — 요청은 실패하지 않는다
  for (const k of KINDS) fs.rmSync(path.join(base, 'conv', second[k].id));
  for (const [k, r] of Object.entries(await askAll(docA, KINDS, '다시'))) { assert.deepEqual(r.runs.map((x) => !!x.gone), [true, false], k); assert.equal(r.last.resume, null, k); }

  // 권한: 명령·웹 끄기, 폴더 지정, 전체
  const extra = path.join(base, '자료'); fs.mkdirSync(extra);
  await assert.rejects(api('/api/me/ai-sessions', { method: 'PUT', body: { permissions: { folders: ['상대'] } } }), /절대 경로/);
  await api('/api/me/ai-sessions', { method: 'PUT', body: { permissions: { shell: false, web: false, files: 'folders', folders: [extra] } } });
  const p1 = Object.fromEntries(Object.entries(await askAll(docA, KINDS, '권한')).map(([k, r]) => [k, r.last]));
  const tools = (r) => r.args[r.args.indexOf('--tools') + 1];
  assert.equal(tools(p1['claude-code']), 'Read,Write,Edit,Glob,Grep'); assert.equal(p1['claude-code'].args[p1['claude-code'].args.indexOf('--add-dir') + 1], extra);
  assert.ok(p1.codex.args.includes('web_search="disabled"') && p1.codex.args.includes('shell_tool') && p1.codex.args.includes(`sandbox_workspace_write.writable_roots=${JSON.stringify([extra])}`));
  assert.ok(p1.antigravity.settings.permissions.deny.includes('command(*)') && p1.antigravity.settings.permissions.deny.includes('read_url(*)') && p1.antigravity.settings.permissions.allow.includes(`write_file(${extra})`));
  for (const k of Object.keys(AIS)) {
    assert.match(p1[k].input, /명령·코드 실행을 꺼/, k); assert.match(p1[k].input, /웹 검색·받기를 꺼/, k);
    for (const prompt of [p1[k].input, p1[k].system]) {
      assert.doesNotMatch(prompt, /save_result_file|WebSearch|WebFetch|web_search|내장 웹 도구|웹 검색으로|work\/in\/web/, k);
    }
  }
  await api('/api/me/ai-sessions', { method: 'PUT', body: { permissions: { shell: true, web: true, files: 'all' } } });
  const p2 = Object.fromEntries(Object.entries(await askAll(docA, ['claude-code', 'codex', 'antigravity'], '전체')).map(([k, r]) => [k, r.last]));
  for (const [k, r] of Object.entries(p2)) {
    assert.match(r.input, /save_result_file/, k);
    assert.match(r.system, /save_result_file/, k);
  }
  assert.match(tools(p2['claude-code']), /Bash/); assert.ok(p2['claude-code'].args.includes('--add-dir')); assert.equal(p2.codex.args[p2.codex.args.indexOf('--sandbox') + 1], 'danger-full-access'); assert.equal(p2.antigravity.settings.allowNonWorkspaceAccess, true);
  await api('/api/me/ai-sessions', { method: 'PUT', body: { permissions: { files: 'work' } } });

  // 개인 도구: 켜기 전에는 없고, 켜면 Claude Code·Codex 에만(agy·Gemini 는 그대로 — 사용자 지시)
  const has = (r, ...x) => x.map((v) => r.args.includes(v)); const claudeHome = path.join(base, 'claude-home'); fs.mkdirSync(path.join(claudeHome, 'skills', 's1'), { recursive: true }); fs.writeFileSync(path.join(claudeHome, 'skills', 's1', 'SKILL.md'), 'x');
  fs.writeFileSync(path.join(claudeHome, '.claude.json'), JSON.stringify({ mcpServers: { mine: { command: 'node' }, hwpx: { command: '덮어쓰기' } } })); AI_ENV.CLAUDE_CONFIG_DIR = claudeHome;
  const off = Object.fromEntries(Object.entries(await askAll(docA, KINDS, '개인 끔')).map(([k, r]) => [k, r.last]));
  assert.deepEqual(has(off['claude-code'], '--disable-slash-commands', '--plugin-dir'), [true, false]); assert.ok(!/Skill|Agent/.test(tools(off['claude-code'])));
  // Codex 0.174에서 --disable multi_agent는 첫 요청의 값이 대화에 남아 다음 켜기를 막는다.
  assert.deepEqual(has(off.codex, 'agents.max_depth=0', 'skills.include_instructions=false', 'multi_agent'), [true, true, false]);
  await api('/api/me/ai-sessions', { method: 'PUT', body: { permissions: { mcp: true, skills: true, agents: true } } });
  const on = Object.fromEntries(Object.entries(await askAll(docA, KINDS, '개인 켬')).map(([k, r]) => [k, r.last])); const c = on['claude-code'];
  assert.match(tools(c), /,Skill,Agent$/); assert.match(c.args[c.args.indexOf('--allowedTools') + 1], /^mcp__hwpx,mcp__mine,/); assert.deepEqual(has(c, '--restricted', '--strict-mcp-config', '--disable-slash-commands'), [true, true, false]); assert.ok(!fs.existsSync(c.args[c.args.indexOf('--mcp-config') + 2]), '개인 MCP 설정 사본은 끝나면 지운다');
  assert.deepEqual(has(on.codex, 'agents.enabled=true', 'skills.include_instructions=true', 'agents.max_depth=0'), [true, true, false]);
  assert.equal(on.codex.resume, off.codex.id);
  assert.match(on.codex.input, /Host skills/);
  assert.ok(on.codex.args.includes('skills.config=[{"name"="hidden-note","enabled"=false}]'));
  const mineArg = on.codex.args.find((x) => x.startsWith('mcp_servers.mine=')); assert.match(mineArg, /"disabled_tools"=\["send_mail"\],"default_tools_approval_mode"="prompt"/); assert.ok(!on.codex.args.join(' ').includes('비밀')); assert.match(on.codex.args.join(' '), /exclude=\["HWPX_COWORK_TOKEN","HWPX_CODEX_JOB"\]/);
  for (const k of ['claude-code', 'codex']) assert.match(on[k].input, /개인 MCP 도구\(mine\)/, k);
  const plain = (r) => r.args.map((x) => x.replace(/-[0-9a-f]{12}/g, '')); for (const k of ['antigravity', 'gemini-cli']) { assert.deepEqual(plain(on[k]), plain(off[k]), k); assert.ok(!on[k].input.includes('개인 MCP'), k); } assert.deepEqual(on.antigravity.settings.permissions.deny, off.antigravity.settings.permissions.deny);
  await api('/api/me/ai-sessions', { method: 'PUT', body: { permissions: { mcp: false, skills: false, agents: false } } });

  // 반대 방향도 확인한다. 다른 AI로 넘길 때 대화 원문이나 임시 설정을 파일 대신 전달하지 않는다.
  const script = 'work/회귀분석/fit.py';
  act({ write: { [script]: 'print(2.1 * 6 + 1.7)' }, answer: '앞 대화만의 표지' });
  const produced = (await ask(docA, 'codex', '분석 코드 보관')).last;
  assert.equal(produced.resume, on.codex.id);
  assert.ok(produced.args.includes('agents.max_depth=0') && !produced.args.some(v => v.startsWith('mcp_servers.mine=')));
  act({ read: [script], write: { [script]: 'print(round(2.1 * 6 + 1.7, 1))' } });
  const reused = (await ask(docA, 'claude-code', '같은 분석 코드에 반올림 추가')).last;
  assert.equal(reused.cwd, produced.cwd); assert.equal(reused.read[script], 'print(2.1 * 6 + 1.7)');
  assert.ok(!reused.input.includes('앞 대화만의 표지'));
  act({ read: [script] });
  assert.equal((await ask(docA, 'codex', '반올림 코드 확인')).last.read[script], 'print(round(2.1 * 6 + 1.7, 1))');
  act({});

  // 남의 요청(관리자 실행기·공유)은 세션을 쓰지 않는다 — 판정은 worker.isPersonal
  assert.equal(await workers[0].openWorkspace(false, { docId: docA.id, title: 'x' }), null);

  // 새 대화는 같은 폴더에서 따로 기억하고, 그 대화를 지우면 그 기억만 지운다
  const sent = await api(`/api/docs/${docA.id}/chat/send`, { method: 'POST', body: { text: '따로 묻기', route: 'agent', runSettings: { kind: 'claude-code', pin: true } } });
  const rid = sent.request?.rid ?? sent.turn?.rid; await until(async () => (await api(`/api/docs/${docA.id}/requests/${rid}`)).status === 'done', '새 대화'); await until(async () => workers.every((w) => !w.active), '마무리');
  const n1 = runs().at(-1); assert.equal(n1.resume, null); assert.equal(n1.cwd, c1.cwd); const tid = sent.thread?.id ?? sent.thread; assert.ok(tid && tid !== 'main', JSON.stringify(sent).slice(0, 200));
  forgot.length = 0; await api(`/api/docs/${docA.id}/chat/threads/${tid}`, { method: 'DELETE' }); await until(() => forgot.length, '대화 기억 지우기'); assert.deepEqual(forgot, [n1.id]);

  // 웹: 폴더 열기 · 삭제
  const view = await until(async () => { const v = await api('/api/me/ai-sessions'); return v.hosts[0].sessions.length === 2 && v.hosts[0].sessions.every((s) => !s.busy) && v; }, '목록'); const host = view.hosts[0]; const sA = host.sessions.find((s) => s.docId === docA.id);
  assert.equal(sA.path, path.join(c1.cwd, 'work')); assert.deepEqual([...sA.kinds].sort(), ['antigravity', 'claude-code', 'codex', 'gemini-cli']); assert.ok(sA.bytes > 0);
  const command = async (action, key = sA.key) => { const c = await api('/api/me/ai-sessions/commands', { method: 'POST', body: { host: host.host, root: host.root, key, action } }); return until(async () => { const s = await api(`/api/me/ai-sessions/commands/${c.id}`); return s.state !== 'wait' && s; }, action); };
  assert.equal((await command('open')).state, 'done'); assert.deepEqual(opened, [sA.path]);
  assert.equal((await srv.api('b').res('/api/me/ai-sessions/commands', { method: 'POST', body: { host: host.host, key: sA.key, action: 'delete' } })).status, 404, '남의 세션은 못 지운다');
  assert.equal((await command('delete')).state, 'done'); assert.ok(!fs.existsSync(c1.cwd)); assert.ok(fs.existsSync(b1.cwd));
  await until(async () => (await api('/api/me/ai-sessions')).hosts[0].sessions.length === 1, '목록 갱신');

  // 모든 문서를 한 세션으로 + 다른 자리
  await api('/api/me/ai-sessions', { method: 'PUT', body: { mode: 'all', root: path.join(base, '내 자리') } });
  const x = (await ask(docA, 'codex', '하나')).last; const y = (await ask(docB, 'codex', '둘')).last;
  assert.equal(x.cwd, path.join(base, '내 자리', '모든 문서')); assert.equal(y.cwd, x.cwd); assert.equal(y.resume, x.id);
  for (const w of workers) await w.stop(); workers.length = 0;
  assert.equal((await srv.api('a').res('/api/me/ai-sessions/commands', { method: 'POST', body: { host: host.host, key: (await api('/api/me/ai-sessions')).hosts[0].sessions[0].key, action: 'open' } })).status, 409, '실행기가 꺼져 있으면 알린다');
});

test('작업 폴더 지우기: Mac 은 휴지통으로 옮기고, 못 옮기면 지우지 않고 멈춘다(2026-12-31)', async (t) => {
  const home = temp(t); const dir = path.join(home, '보고서 작업'); const make = () => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, '결과.txt'), '내 파일'); };
  // macOS 의 trashItemAtURL 이 먼저다 — 되면 그것으로 끝난다
  const asked = []; const osa = (works) => (cmd, args, o) => { asked.push([cmd, args.slice(0, 2).join(' '), o.env.HWPX_TRASH_TARGET, args.some((a) => a.includes(dir))]); const c = new EventEmitter(); c.kill = () => {}; setImmediate(() => { if (works) removeTree(o.env.HWPX_TRASH_TARGET); c.emit('close', works ? 0 : 1); }); return c; };
  make(); await trashFolder(dir, { platform: 'darwin', home, spawn: osa(true) }); assert.ok(!fs.existsSync(dir)); assert.deepEqual(asked, [['/usr/bin/osascript', '-l JavaScript', dir, false]], '경로는 명령줄에 싣지 않는다');
  const spawn = osa(false);
  // 옮겼다고 답했는데 그대로 있으면 성공으로 보지 않는다
  make(); await assert.rejects(trashFolder(dir, { platform: 'darwin', home, spawn: () => { const c = new EventEmitter(); c.kill = () => {}; setImmediate(() => c.emit('close', 0)); return c; } }), /확인하지 못했습니다/); assert.ok(fs.existsSync(dir));
  make(); await assert.rejects(trashFolder(dir, { platform: 'darwin', home, spawn }), { code: 'SESSION_IN_USE' }); assert.equal(fs.readFileSync(path.join(dir, '결과.txt'), 'utf8'), '내 파일', '휴지통이 없으면 그대로 둔다');
  fs.mkdirSync(path.join(home, '.Trash')); await trashFolder(dir, { platform: 'darwin', home, spawn }); assert.ok(!fs.existsSync(dir));
  await new Promise((r) => setTimeout(r, 5)); make(); await trashFolder(dir, { platform: 'darwin', home, spawn: () => { throw new Error('osascript 없음'); } });
  const kept = fs.readdirSync(path.join(home, '.Trash')); assert.equal(kept.length, 2, '같은 이름을 두 번 지워도 앞 것을 덮지 않는다');
  for (const k of kept) { assert.match(k, /^보고서 작업 \d{4}-/); assert.equal(fs.readFileSync(path.join(home, '.Trash', k, '결과.txt'), 'utf8'), '내 파일'); }
});
