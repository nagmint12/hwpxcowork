// 보조 프로세스 하나·문서 하나의 문제가 서버 전체를 끄지 않는다(2026-12-23 안정성 점검에서 재현한 세 가지):
//   ① GenOffice MCP(Word·PPT·Excel — integrations/genoffice/runtime.mjs)가 요청을 받다 죽거나 띄우지 못할 때
//   ② GenOffice 편집기 하위 프로세스(server/office-host.js)가 죽는 순간 요청이 올 때
//   ③ 문서 하나의 meta.json 이 깨졌을 때(server/store.js · server/index.js — 켜지자마자 꺼지기를 되풀이했다)
//   ④ 한글 이름 폴더에서 지우거나 폴더를 복사할 때(Node 24.11 의 rmSync·cpSync — 2026-12-24)
// ①·② 는 '처리 안 된 예외 → 프로세스 끝'을 보아야 하므로 따로 띄운 node 에서 돌리고 종료 코드를 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Store } from '../server/store.js';
import { startServer, fixture } from './helpers/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = (rel) => JSON.stringify(pathToFileURL(path.join(root, rel)).href);

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-guard-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}
/** 스크립트를 따로 띄운 node 에서 → { code, out }(표준 출력 + 오류) */
function run(dir, code) {
  const file = path.join(dir, `run-${Math.random().toString(36).slice(2)}.mjs`); fs.writeFileSync(file, code);
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [file], { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '';
    c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => c.kill(), 40000);
    c.on('close', (exit) => { clearTimeout(timer); resolve({ code: exit, out }); });
  });
}
const survived = (r) => { assert.equal(r.code, 0, `프로세스가 살아 있어야 한다:\n${r.out.slice(0, 1200)}`); return r.out; };

// 가짜 GenOffice CLI: 처음 뜬 것은 tools/call 이 보이면 답을 반쯤 쓰고 죽고, 다시 뜬 것은 제대로 답한다
const FAKE_CLI = `const fs = require('fs'); const first = !fs.existsSync('died'); let buf = ''; process.stdin.setEncoding('utf8');
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
process.stdin.on('data', (d) => { buf += d;
  if (first && buf.includes('tools/call')) { fs.writeFileSync('died', ''); fs.writeSync(1, '{"jsonrpc":"2.0","id":2,"resu'); process.exit(134); }
  for (let i; (i = buf.indexOf('\\n')) >= 0;) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
    if (m.method === 'initialize') say(m.id, { serverInfo: { name: 'fake' } });
    if (m.method === 'tools/call') say(m.id, { content: [{ type: 'text', text: JSON.stringify({ status: 'ok', summary: '다시 됨' }) }] }); } });`;

test('① GenOffice MCP 가 큰 요청을 받다 죽어도 그 일만 실패하고, 다음 호출은 새로 띄워 된다', { timeout: 60000 }, async (t) => {
  const dir = tmp(t); fs.writeFileSync(path.join(dir, 'cli.cjs'), FAKE_CLI);
  // 여럿이 함께 맡긴 요청도 모두 실패로 끝나야 한다(기다리다 시간 초과가 아니라)
  const out = survived(await run(dir, `import { GenofficeMcp } from ${url('integrations/genoffice/runtime.mjs')};
    const mcp = new GenofficeMcp({ cwd: process.cwd(), cli: 'cli.cjs', timeoutMs: 15000 }); await mcp.start(); const t0 = Date.now();
    const all = await Promise.allSettled([mcp.call('docs_edit', { ops: 'x'.repeat(5e6) }), mcp.call('docs_read', {}), mcp.call('info', { x: 'y'.repeat(3e5) })]);
    console.log('실패', all.filter((x) => x.status === 'rejected' && /끝났습니다/.test(x.reason.message)).length, Date.now() - t0 < 10000);
    console.log('다음', (await mcp.call('info', {})).summary); await mcp.close(); process.exit(0);`));
  assert.match(out, /실패 3 true/); assert.match(out, /다음 다시 됨/);
});

test('①-2 GenOffice MCP 를 띄우지 못해도(작업 폴더가 없음) 오류로 돌려주고, 폴더가 돌아오면 다시 된다', { timeout: 60000 }, async (t) => {
  const dir = tmp(t); fs.writeFileSync(path.join(dir, 'cli.cjs'), FAKE_CLI); fs.mkdirSync(path.join(dir, 'home'));
  const out = survived(await run(dir, `import fs from 'node:fs'; import path from 'node:path'; import { GenofficeMcp } from ${url('integrations/genoffice/runtime.mjs')};
    const cwd = path.resolve('work'); const mcp = new GenofficeMcp({ cwd, home: path.resolve('home'), cli: path.resolve('cli.cjs'), timeoutMs: 8000 });
    const t0 = Date.now(); await mcp.call('info', {}).then(() => console.log('이상함'), (e) => console.log('실패', /띄우지 못했습니다/.test(e.message), Date.now() - t0 < 4000));
    fs.mkdirSync(cwd); fs.writeFileSync(path.join(cwd, 'died'), ''); console.log('다음', (await mcp.call('info', {})).summary); await mcp.close(); process.exit(0);`));
  assert.match(out, /실패 true true/); assert.match(out, /다음 다시 됨/);
});

const HOST = path.join(root, 'integrations', 'genoffice', 'electron-host', 'host-process.cjs');
test('② GenOffice 편집기 하위 프로세스가 죽는 틈에 요청이 와도 서버는 살고, 다음 요청은 새 프로세스로', { timeout: 60000, skip: fs.existsSync(HOST) ? false : '하위 프로세스 파일 없음(공개 사본) — 미검증' }, async (t) => {
  const dir = tmp(t);
  const out = survived(await run(dir, `import path from 'node:path'; import { OfficeAppHost } from ${url('server/office-host.js')};
    const host = new OfficeAppHost({}, { dataDir: path.resolve('data') }); const ping = () => host._req('u', 'ping', {}, 8000);
    await ping(); const child = host.hosts.get('u').child; const seen = []; const ask = () => { seen.push(ping().then(() => 'ok', (e) => (/끊겼습니다|끝났습니다/.test(e.message) ? 'lost' : e.message))); };
    child.once('disconnect', ask);                                  // 통로는 닫혔고 exit 는 아직 — 예전에는 여기서 서버가 꺼졌다
    const timer = setInterval(ask, 1); const gone = new Promise((r) => child.once('exit', r)); process.kill(child.pid); await gone; clearInterval(timer);
    const got = await Promise.all(seen); console.log('틈의 요청', got.includes('lost'), got.every((x) => x === 'ok' || x === 'lost') || [...new Set(got)]);
    console.log('다음', JSON.stringify(await ping()), host.hosts.get('u').child !== child); await host.close(); process.exit(0);`));
  assert.match(out, /틈의 요청 true true/); assert.match(out, /다음 \{"sessions":0,"apps":\[\]\} true/);
});

const meta = (id, more = {}) => JSON.stringify({ id, title: id, version: 1, updatedAt: '2026-12-23T00:00:00.000Z', ...more });
test('③ 저장소: 깨진 meta.json 은 그 문서만 목록에서 빠지고 한 번만 알린다 — 고치면 다시 나온다', (t) => {
  const dir = tmp(t); const store = new Store(dir); const file = (id) => path.join(dir, 'docs', id, 'meta.json');
  for (const id of ['good', 'empty', 'nul', 'cut']) { fs.mkdirSync(path.join(dir, 'docs', id), { recursive: true }); fs.writeFileSync(file(id), meta(id)); }
  assert.equal(store.peekList().length, 4);
  fs.writeFileSync(file('empty'), ''); fs.writeFileSync(file('nul'), Buffer.alloc(300)); fs.writeFileSync(file('cut'), meta('cut', { title: '대외비 제목' }).slice(0, 40));
  const logs = []; const real = console.error; console.error = (...a) => logs.push(a.join(' '));
  try {
    for (let i = 0; i < 3; i++) { assert.deepEqual(store.peekList().map((m) => m.id), ['good']); assert.deepEqual(store.list().map((m) => m.id), ['good']); }
  } finally { console.error = real; }
  assert.equal(logs.length, 3, '문서마다 한 번만'); assert.ok(logs.every((l) => /empty|nul|cut/.test(l)));
  assert.ok(!logs.join('').includes('대외비'), '문서 정보(제목 등)를 기록에 싣지 않는다');
  assert.throws(() => store.readMeta('empty'), SyntaxError, '그 문서를 직접 부르면 예전처럼 오류');
  fs.writeFileSync(file('empty'), meta('empty')); assert.deepEqual(store.peekList().map((m) => m.id).sort(), ['empty', 'good']);
});

test('③-2 서버: 문서 하나의 meta.json 이 깨져도 다시 켜지고, 다른 문서는 그대로 쓴다', { timeout: 90000 }, async (t) => {
  const srv = await startServer({ ai: 'off' }); t.after(() => srv.stop()); const A = srv.api('a');
  const make = async (title) => { const r = await A('/api/library/docs', { method: 'POST', body: { title } }); return r.id ?? r.doc.id; };
  const broken = await make('깨질 문서'); const good = await make('멀쩡한 문서'); const dir = path.join(srv.dataDir, 'docs', broken);
  const listed = async () => { const text = JSON.stringify(await A('/api/library')); return [text.includes(good), text.includes(broken)]; };
  assert.deepEqual(await listed(), [true, true]);
  const saved = fs.readFileSync(path.join(dir, 'meta.json')); const before = fs.readFileSync(path.join(dir, 'current.hwpx'));
  fs.writeFileSync(path.join(dir, 'meta.json'), '');
  assert.deepEqual(await listed(), [true, false], '켜져 있는 동안에도 목록은 나온다');
  await srv.restart();   // 예전에는 여기서 'fetch failed' — 켜지자마자 꺼졌다
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(srv.child.exitCode, null, '켜진 채로 있다'); assert.deepEqual(await listed(), [true, false]);
  assert.equal((await A.res(`/api/docs/${good}/paragraphs`)).status, 200);
  const r = await A.res(`/api/docs/${broken}`); assert.ok(r.status >= 400 && r.status < 600, String(r.status)); assert.equal((await A.res('/api/config')).status, 200);
  assert.ok(fs.readFileSync(path.join(dir, 'current.hwpx')).equals(before), '문서 파일은 건드리지 않는다');
  fs.writeFileSync(path.join(dir, 'meta.json'), saved); assert.deepEqual(await listed(), [true, true], '되살리면 재시작 없이 다시 나온다');
});

// '못 읽는 문서'를 '없는 문서'로 알면 같은 PC 파일에 문서가 하나 더 생기고, 이력·메모가 든 원래 문서가 숨는다(독립 검증에서 찾음)
test('③-4 PC 파일의 문서가 깨져도 같은 파일의 문서를 하나 더 만들지 않는다 — 다른 파일은 그대로 열리고, 되살리면 원래 문서', { timeout: 90000 }, async (t) => {
  const dir = tmp(t); const pc = path.join(dir, 'pc'); const lone = path.join(dir, 'lone.hwpx'); fs.mkdirSync(pc);
  fs.copyFileSync(fixture('hangul_trk_brk_base.hwpx'), path.join(pc, 'report.hwpx')); fs.copyFileSync(fixture('tool_memo_tracked.hwpx'), lone);
  const srv = await startServer({ ai: 'off', config: { local: { enabled: true, writeDelayMs: 40 } } }); t.after(() => srv.stop()); const A = srv.api('admin');
  const docs = () => fs.readdirSync(path.join(srv.dataDir, 'docs')).sort(); const metaOf = (id) => path.join(srv.dataDir, 'docs', id, 'meta.json');
  const listed = async () => { await A('/api/local/rescan', { method: 'POST' }); return (await A('/api/library')).docs.map((d) => d.id); };
  const open = (file) => A.res('/api/local/open', { method: 'POST', body: { path: file } });
  await A('/api/local/links', { method: 'POST', body: { path: pc } });
  const [first] = await listed(); assert.equal((await A.res(`/api/docs/${first}`)).status, 200);
  // 이름을 바꾸면 문서 id(처음 자리에서 만든 것)와 지금 자리가 어긋난다 — 깨지면 '처음 보는 파일'처럼 보인다
  const renamed = path.join(pc, 'renamed.hwpx'); fs.renameSync(path.join(pc, 'report.hwpx'), renamed); assert.deepEqual(await listed(), [first]);
  const single = (await open(lone)).data.doc.id; const both = docs(); assert.equal(both.length, 2);
  const saved = [first, single].map((id) => fs.readFileSync(metaOf(id))); const pcBytes = [renamed, lone].map((f) => fs.readFileSync(f));
  for (const id of [first, single]) fs.writeFileSync(metaOf(id), '');
  for (let i = 0; i < 2; i++) {
    for (const id of await listed()) assert.ok((await A.res(`/api/docs/${id}`)).status >= 400, '깨진 문서의 파일은 열리지 않고 알린다');
    for (const file of [renamed, lone]) { const r = await open(file); assert.deepEqual([r.status, r.data.error], [409, 'LOCAL_BROKEN'], JSON.stringify(r.data)); }
  }
  // 같은 자리의 파일은 밖에서 내용이 바뀌었어도 그 문서의 것이다
  fs.copyFileSync(fixture('hangul_trk_brk_base.hwpx'), lone); assert.equal((await open(lone)).data.error, 'LOCAL_BROKEN'); fs.writeFileSync(lone, pcBytes[1]);
  assert.deepEqual(docs(), both, '문서가 늘지 않는다');
  const other = path.join(dir, 'other.hwpx'); fs.copyFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'), other); const fresh = await open(other); assert.equal(fresh.status, 200, '관계없는 새 파일은 열린다');
  [first, single].forEach((id, i) => fs.writeFileSync(metaOf(id), saved[i]));
  assert.deepEqual((await listed()).sort(), [first, single, fresh.data.doc.id].sort(), '되살리면 원래 문서가 돌아온다');
  assert.equal((await open(renamed)).data.doc.id, first); assert.equal((await open(lone)).data.doc.id, single); assert.equal(docs().length, 3);
  assert.ok([renamed, lone].every((f, i) => fs.readFileSync(f).equals(pcBytes[i])), 'PC 파일은 바뀌지 않는다');
});

test('③-3 PC 폴더 연결 파일(local-folders.json)이 깨져도 서버는 켜져 있다(개인용 앱)', { timeout: 60000 }, async (t) => {
  const srv = await startServer({ ai: 'off', config: { local: { enabled: true } } }); t.after(() => srv.stop());
  fs.writeFileSync(path.join(srv.dataDir, 'local-folders.json'), '{"version":1,"links":[{"id":"k0');
  await srv.restart(); await new Promise((r) => setTimeout(r, 500));
  assert.equal(srv.child.exitCode, null, '켜진 채로 있다'); assert.equal((await srv.api('admin').res('/api/config')).status, 200);
  assert.match(srv.output(), /\[PC 폴더\] 연결을 읽지 못했습니다/);
});

// Node 24.11 의 Windows rmSync·폴더 cpSync 는 경로에 한글이 있으면 잡을 수 없는 강제 종료(0xC0000409)를 낸다 — 서버가 부르는 코드는 server/fs-safe.js 나 fs.promises.rm 만 쓴다
test('④ server/·engine/·GenOffice 연결 코드는 rmSync·cpSync 를 직접 부르지 않는다', () => {
  const files = ['server', 'engine', 'integrations/genoffice'].flatMap((top) => fs.readdirSync(path.join(root, top), { recursive: true }).map((f) => path.join(top, f)))
    .filter((f) => /\.(m?js|cjs)$/.test(f) && !/node_modules|[\\/](dist|tests?)[\\/]/.test(f));
  assert.ok(files.length > 200, `살핀 파일 ${files.length}`);
  const bad = files.flatMap((f) => fs.readFileSync(path.join(root, f), 'utf8').split('\n').flatMap((l, i) => (/\b(rmSync|cpSync)\(|\brmdirSync\([^)]*recursive/.test(l.replace(/\/\/.*$/, '')) ? [`${f}:${i + 1}`] : [])));
  assert.deepEqual(bad, []);
});

test('④-2 한글 이름 폴더에서도 지우기·폴더 복사가 되고 프로세스가 죽지 않는다', { timeout: 60000 }, async (t) => {
  const dir = path.join(tmp(t), '바탕 화면'); fs.mkdirSync(dir);
  const out = survived(await run(dir, `import fs from 'node:fs'; import path from 'node:path'; import { removeFile, removeTree, copyTree } from ${url('server/fs-safe.js')}; import { DepartureSaves } from ${url('server/departure-saves.js')};
    const a = path.resolve('원본 폴더'); const b = path.resolve('휴지통', '사본'); fs.mkdirSync(path.join(a, '하위', '빈 폴더'), { recursive: true }); fs.mkdirSync(path.dirname(b));
    fs.writeFileSync(path.join(a, '하위', '글.txt'), '내용'); fs.writeFileSync(path.join(a, '읽기 전용.txt'), 'x', { mode: 0o444 });
    copyTree(a, b); console.log('복사', fs.readFileSync(path.join(b, '하위', '글.txt'), 'utf8'), fs.existsSync(path.join(b, '하위', '빈 폴더')), fs.existsSync(path.join(b, '읽기 전용.txt')));
    let again = ''; try { copyTree(a, b); } catch (e) { again = e.code; } console.log('이미 있음', again);
    removeTree(a); removeTree(a); removeFile(path.join(b, '없는 파일')); console.log('지움', fs.existsSync(a), fs.readdirSync(b).length);
    // 저장 접수(server/departure-saves.js): 하루 지난 접수 기록은 켤 때 지운다
    const saves = path.resolve('접수'); fs.mkdirSync(saves); const key = '0a1b2c3d-1111-4222-8333-444455556666'; for (const x of ['.json', '.hwpx']) fs.writeFileSync(path.join(saves, key + x), JSON.stringify({ key, state: 'saved', time: 0 }));
    new DepartureSaves({ directory: saves, apply: async () => {}, track: (f) => f() }).resume(); console.log('접수', fs.readdirSync(saves).length); removeTree(path.resolve('휴지통')); removeTree(saves); process.exit(0);`));
  assert.match(out, /복사 내용 true true/); assert.match(out, /이미 있음 EEXIST/); assert.match(out, /지움 false 2/); assert.match(out, /접수 0/);
});
