// [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js·doc-worker.js — 설계 docs/DOC_WORKERS.md)
//  ① 같은 일을 작업자를 켠 서버와 끈 서버에 하면 문서(구역·머리글 XML)·제안 상태·기록 수가 같다
//  ② 다섯 사람이 한 문서에 함께 넣어도 빠지는 글이 없고 기록 번호가 겹치지 않는다(작업자의 잠금 = 메인의 큐 하나)
//  ③ 작업자가 일하는 동안 메인은 답한다 · 작업자가 죽으면 그 일만 503, 문서는 마지막 저장 상태, 다음 일은 된다
//     ③-7~12 뜨는 단계(준비됨을 알리기 전)에서 죽거나 멈추거나 늦으면 그 일은 메인이 하고, 준비된 작업자가 생기면 다시 작업자가 한다
//  ④ 저장 도중 죽어 current 만 새 내용이면 meta 의 기록으로 맞춘다
//  ⑤ 오류 코드·상태·덧붙은 값이 그대로 건너온다 · WebSocket 알림이 온다
//  ⑥ 올리는 본문은 디스크로 받고 끝나면 지운다 · 한도를 넘으면 413
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer, uploadDoc, fixture, watchWs } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { Store } from '../server/store.js';
import { bytePaths, reviveBytes, packError, unpackError } from '../server/doc-wire.js';
import { ServiceError } from '../server/service-error.js';
import { EngineError } from '../engine/errors.js';

const FILE = fixture('tool_memo_tracked.hwpx');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const boot = async (t, env = {}, opts = {}) => { const srv = await startServer({ env: { HWPX_DOC_WORKERS: '2', ...env }, ...opts }); t.after(() => srv.stop()); return srv; };
const workers = async (srv) => (await srv.api('admin')('/api/admin/health')).docWorkers;
const srvUp = (w) => w.up;
const docDir = (srv, id) => path.join(srv.dataDir, 'docs', id);

/** 한 사람이 하는 일을 차례로: 메모·제안·반영·거절·되돌리기·모두 반영·실시간 저장·이력 복구 → 비교할 상태 */
async function scenario(srv) {
  const A = srv.api('a'), ADMIN = srv.api('admin');
  const d = await uploadDoc(srv.base, srv.tokens.a, FILE); const D = `/api/docs/${d.id}`;
  const m = await connectV3(srv, 'a');
  try {
    await A(`${D}/memos`, { method: 'POST', body: { ref: 's0/p0', text: '메모 하나' } });
    const r = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '넣어 줘', route: 'queue', target: { scope: 'document' } } })).request;
    await m.task(d.id, r.rid);
    await m.edit(d.id, Array.from({ length: 6 }, (_, i) => ({ op: 'insert', after: 's0/p0', paragraphs: [{ text: `넣은 문단 ${i}` }] })), { rid: r.rid, attempt: 1, done: '넣음' });
    const pids = (await A(`${D}/proposals`)).map((p) => p.pid);
    await ADMIN(`${D}/proposals/${pids[0]}/apply`, { method: 'POST', body: {} });
    await ADMIN(`${D}/proposals/${pids[1]}/reject`, { method: 'POST', body: {} });
    await ADMIN(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    await A(`${D}/requests/${r.rid}/undo`, { method: 'POST' });
    const got = await A.res(`${D}/file?kind=working`); const base = got.headers.get('x-doc-version');
    const h = await HwpxDoc.load(got.data); h.insertParagraphAfter(0, 0, '사람이 친 글', {});
    const live = await A(`${D}/live?base=${base}&seq=1001&loaded=${base}`, { method: 'PUT', body: Buffer.from(await h.save()) });
    assert.equal(live.clean, true);
    const file = await A(`${D}/file?kind=export`);
    const doc = await HwpxDoc.load(fs.readFileSync(path.join(docDir(srv, d.id), 'current.hwpx')));
    const meta = JSON.parse(fs.readFileSync(path.join(docDir(srv, d.id), 'meta.json'), 'utf8'));
    // 만들 때마다 새로 뽑는 시각·id 는 뺀다
    const clean = (x) => x.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, 'T').replace(/\b(?:id|fieldid|instid|memoShapeIDRef|MemoId)="\d{6,}"/gi, 'ID').replace(/>\d{4}-\d\d-\d\d[^<]*</g, '>T<').replace(/\d{8,}/g, 'N').replace(/\d\d-\d\d \d\d:\d\d/g, 'T');
    return { sections: doc.sections.map((s) => clean(s.xml)), header: clean(doc.header.xml), version: meta.version, status: meta.proposals.map((p) => `${p.pid}:${p.status}`), requests: meta.requests.map((x) => x.status),
      versions: meta.versions.map((v) => v.note), activity: meta.activity.map((x) => x.type), exported: file.length > 1000, texts: (await A(`${D}/paragraphs`)).map((p) => p.text) };
  } finally { await m.close(); }
}

test('① 작업자를 켠 결과와 끈 결과가 같다', { timeout: 120000 }, async (t) => {
  const on = await boot(t); const off = await boot(t, { HWPX_DOC_WORKERS: '0' });
  const a = await scenario(on); const b = await scenario(off);
  assert.ok((await workers(on)).done > 10, '작업자가 일했다'); assert.equal(await workers(off), null, '끈 서버에는 작업자가 없다');
  assert.deepEqual(a, b);
});

test('①-2 묶음마다 꺼도(되돌리기) 결과가 같다', { timeout: 180000 }, async (t) => {
  const off = await boot(t, { HWPX_DOC_WORKERS: '0' }); const want = await scenario(off);
  for (const groups of ['read,export', 'edit', 'upload']) {
    const srv = await boot(t, { HWPX_DOC_WORKER_GROUPS: groups }); assert.deepEqual(await scenario(srv), want, groups);
    const w = await workers(srv); assert.deepEqual(w.groups, groups.split(',')); assert.ok(w.done > 0, `${groups}: 작업자가 일했다`); await srv.stop();
  }
});

test('② 다섯 사람이 한 문서에 함께 넣어도 빠지지 않는다', { timeout: 120000 }, async (t) => {
  const users = [{ name: '관리자', role: 'admin' }, ...Array.from({ length: 5 }, (_, i) => ({ name: `사람${i + 1}`, role: 'editor' }))];
  const srv = await boot(t, {}, { users }); const people = srv.userList.slice(1).map((u) => srv.api(u));
  const d = await uploadDoc(srv.base, srv.userList[1].token, FILE); const D = `/api/docs/${d.id}`; const EACH = 4;
  await Promise.all(people.map(async (P, who) => {
    for (let i = 0; i < EACH; i++) {
      const got = await P.res(`${D}/file?kind=working`); const base = got.headers.get('x-doc-version');
      const h = await HwpxDoc.load(got.data); h.insertParagraphAfter(0, 0, `글 ${who}-${i}`, {});
      await P(`${D}/live?base=${base}&seq=${(who + 1) * 100000 + i * 1000 + 1}&loaded=${base}`, { method: 'PUT', body: Buffer.from(await h.save()) });
      await P(`${D}/memos`, { method: 'POST', body: { ref: 's0/p0', text: `메모 ${who}-${i}` } });
    }
  }));
  const texts = (await people[0](`${D}/paragraphs`)).map((p) => p.text); const memos = JSON.stringify(await people[0](`${D}/memos`));
  for (let w = 0; w < 5; w++) for (let i = 0; i < EACH; i++) { assert.equal(texts.filter((x) => x === `글 ${w}-${i}`).length, 1, `글 ${w}-${i}`); assert.ok(memos.includes(`메모 ${w}-${i}`), `메모 ${w}-${i}`); }
  const meta = JSON.parse(fs.readFileSync(path.join(docDir(srv, d.id), 'meta.json'), 'utf8'));
  assert.equal(new Set(meta.versions.map((v) => v.n)).size, meta.versions.length); assert.equal(meta.version, 1 + 5 * EACH * 2);
});

test('③ 일하는 동안 메인이 답하고, 작업자가 죽으면 그 일만 503 — 문서는 그대로, 다음 일은 된다', { timeout: 120000 }, async (t) => {
  const hook = path.join(os.tmpdir(), `dw-hook-${process.pid}.mjs`); t.after(() => fs.rmSync(hook, { force: true }));
  // 작업자에서만: 'BLOCK' 메모는 1.5초 붙잡고, 'DIE' 메모는 문서를 고친 뒤 작업자를 죽인다
  fs.writeFileSync(hook, `import { isMainThread } from 'node:worker_threads';
if (!isMainThread) { const { HwpxDoc } = await import(${JSON.stringify(new URL('../engine/doc.js', import.meta.url).href)}); const f = HwpxDoc.prototype.addMemo;
HwpxDoc.prototype.addMemo = function (...a) { const r = f.apply(this, a); const x = JSON.stringify(a); if (x.includes('BLOCK')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); if (x.includes('DIE')) process.exit(7); return r; }; }`);
  const srv = await boot(t, { NODE_OPTIONS: `--import=${new URL(`file:///${hook.replace(/\\/g, '/')}`).href}` }); const A = srv.api('a');
  const d = await uploadDoc(srv.base, srv.tokens.a, FILE); const D = `/api/docs/${d.id}`;
  const memo = (text) => A.res(`${D}/memos`, { method: 'POST', body: { ref: 's0/p0', text } });
  const slow = memo('BLOCK'); await sleep(200); let max = 0;
  for (let i = 0; i < 10; i++) { const t0 = performance.now(); await A('/api/me'); max = Math.max(max, performance.now() - t0); await sleep(30); }
  assert.equal((await slow).status, 200); assert.ok(max < 700, `메인 응답 ${Math.round(max)}ms`);
  const before = await A(D); const died = await memo('DIE');
  assert.equal(died.status, 503); assert.equal(died.data.error, 'WORKER_RESTARTED');
  assert.equal((await A(D)).version, before.version, '문서는 마지막 저장 상태'); assert.equal((await memo('다시')).status, 200);
  assert.equal((await workers(srv)).crashes, 1);
});

test('③-2 한 작업자에 몰린 문서는 옆 문서의 긴 일을 기다리지 않고 쉬는 작업자로 옮긴다', { timeout: 60000 }, async (t) => {
  const hook = path.join(os.tmpdir(), `dw-hook2-${process.pid}.mjs`); t.after(() => fs.rmSync(hook, { force: true }));
  fs.writeFileSync(hook, `import { isMainThread } from 'node:worker_threads';
if (!isMainThread) { const { HwpxDoc } = await import(${JSON.stringify(new URL('../engine/doc.js', import.meta.url).href)}); const f = HwpxDoc.prototype.addMemo;
HwpxDoc.prototype.addMemo = function (...a) { if (JSON.stringify(a).includes('BLOCK')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2500); return f.apply(this, a); }; }`);
  const srv = await boot(t, { NODE_OPTIONS: `--import=${new URL(`file:///${hook.replace(/\\/g, '/')}`).href}` }); const A = srv.api('a');
  const docs = await Promise.all([0, 1].map((i) => uploadDoc(srv.base, srv.tokens.a, FILE, `m${i}.hwpx`)));   // 막 뜬 서버 — 둘 다 첫 작업자
  for (let i = 0; i < 100 && (await A.res('/api/config')) && srvUp(await workers(srv)) < 2; i++) await sleep(250);
  const memo = (id, text) => A(`/api/docs/${id}/memos`, { method: 'POST', body: { ref: 's0/p0', text } });
  const slow = memo(docs[0].id, 'BLOCK'); await sleep(400); const t0 = Date.now(); await memo(docs[1].id, '옆 문서'); const took = Date.now() - t0; await slow;
  assert.ok(took < 1500, `옆 문서 메모 ${took}ms — 긴 일(2.5초)을 기다리지 않는다`);
  assert.ok(JSON.stringify(await A(`/api/docs/${docs[1].id}/memos`)).includes('옆 문서'));
});

const hookUrl = (n) => new URL(`./helpers/${n}`, import.meta.url).href;
test('③-3 뒤에서 도는 서버 AI 가 읽은 문서는 옮기지 않는다 — 그 사이 사람이 앞에 문단을 넣어도 AI 글이 제자리에', { timeout: 90000 }, async (t) => {
  const srv = await boot(t, { NODE_OPTIONS: `--import=${hookUrl('doc-worker-ai-hook.mjs')}` }, { ai: 'mock' }); const A = srv.api('a'), ADM = srv.api('admin'), B = srv.api('b');
  const seed = await (await HwpxDoc.load(fs.readFileSync(FILE))).flattened(); for (let i = 0; i < 10; i++) seed.insertParagraphAfter(0, 0, `바탕 ${10 - i}`, { author: '준비' }); seed.acceptAll(); const bytes = Buffer.from(await seed.save());
  const docs = await Promise.all([0, 1].map((i) => uploadDoc(srv.base, srv.tokens.a, bytes, `x${i}.hwpx`))); const D = `/api/docs/${docs[1].id}`;
  for (let i = 0; i < 100 && (await workers(srv)).up < 2; i++) await sleep(250);
  await ADM(`${D}/settings`, { method: 'PATCH', body: { editMode: 'realtime', track: 'final' } });
  const target = (await A(`${D}/paragraphs`)).find((p) => p.ref === 's0/p5').text;
  const q = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '넣어 줘', route: 'server', target: { scope: 'document' }, detach: true } });
  await sleep(1200); const slow = ADM(`/api/docs/${docs[0].id}/changes/accept-all`, { method: 'POST', body: {} }); await sleep(300);
  const got = await B.res(`${D}/file?kind=working`); const base = got.headers.get('x-doc-version'); const h = await HwpxDoc.load(got.data); for (let i = 0; i < 5; i++) h.insertParagraphAfter(0, 1, `사람 ${i}`, {});
  await B(`${D}/live?base=${base}&seq=5001&loaded=${base}`, { method: 'PUT', body: Buffer.from(await h.save()) }); await slow;
  for (let i = 0; i < 100; i++) { const l = await A(`${D}/requests`); if ((l.requests || l).find((x) => x.rid === q.request.rid).status !== 'working') break; await sleep(100); }
  const p = (await A(`${D}/proposals`)).at(-1); assert.ok(p, 'AI 제안'); assert.equal((await A(`${D}/paragraphs`)).find((x) => x.ref === (p.afterRef || p.ref))?.text, target);
});

test('③-4 서버 AI 를 돌리던 작업자가 죽으면 그 요청은 실패로 닫힌다(처리 중으로 남지 않는다)', { timeout: 60000 }, async (t) => {
  const srv = await boot(t, { NODE_OPTIONS: `--import=${hookUrl('doc-worker-die-hook.mjs')}` }, { ai: 'mock' }); const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, FILE); const D = `/api/docs/${d.id}`;
  const q = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '넣어 줘', route: 'server', target: { scope: 'document' }, detach: true } });
  let r; for (let i = 0; i < 100; i++) { const l = await A(`${D}/requests`); r = (l.requests || l).find((x) => x.rid === q.request.rid); if (r.status !== 'working') break; await sleep(200); }
  assert.equal(r.status, 'failed'); assert.match(r.error, /작업자가 멈췄습니다/); assert.equal((await workers(srv)).crashes, 1);
});

// 2026-12-23 운영 회귀: 작업자 안 서버 AI 의 실행 표지(기호 키)가 메인을 오가며 빠져 save_result_file 이 CLAIMED 로 요청을 실패시켰다
test('③-6 작업자 안 서버 AI 가 웹 파일을 요청 첨부로 받는다(실행 표지가 메인을 오가도 남는다) — 작업자를 꺼도 같다', { timeout: 120000 }, async (t) => {
  for (const n of ['2', '0']) {
    const srv = await boot(t, { HWPX_DOC_WORKERS: n, NODE_OPTIONS: `--import=${hookUrl('doc-worker-webfile-hook.mjs')}` }, { ai: 'mock', config: { attachments: { maxBytes: 8 * 1024 * 1024, maxPerDoc: 100, webFetch: true } } });
    const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, FILE); const D = `/api/docs/${d.id}`;
    const q = await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '서식 파일을 찾아 받아 줘', route: 'server', target: { scope: 'document' }, detach: true } });
    let r; for (let i = 0; i < 150; i++) { const l = await A(`${D}/requests`); r = (l.requests || l).find((x) => x.rid === q.request.rid); if (r.status !== 'working' && r.status !== 'pending') break; await sleep(200); }
    assert.equal(r.status, 'done', `작업자 ${n}: ${r.status} ${r.error || ''}`);
    assert.equal(r.resultAttachments.length, 1, `작업자 ${n}: 결과 첨부`);
  }
});

test('③-5 정말 답이 없는 작업자는 끝내고 새로 띄운다', { timeout: 60000 }, async (t) => {
  const hook = path.join(os.tmpdir(), `dw-hook3-${process.pid}.mjs`); t.after(() => fs.rmSync(hook, { force: true }));
  fs.writeFileSync(hook, `import { isMainThread } from 'node:worker_threads';
if (!isMainThread) { const { HwpxDoc } = await import(${JSON.stringify(new URL('../engine/doc.js', import.meta.url).href)}); const f = HwpxDoc.prototype.addMemo; HwpxDoc.prototype.addMemo = function (...a) { if (JSON.stringify(a).includes('HANG')) for (;;) {} return f.apply(this, a); }; }`);
  const srv = await boot(t, { HWPX_DOC_WORKER_HANG_MS: '2000', NODE_OPTIONS: `--import=${new URL(`file:///${hook.replace(/\\/g, '/')}`).href}` }); const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, FILE); const D = `/api/docs/${d.id}`;
  const memo = (text) => A.res(`${D}/memos`, { method: 'POST', body: { ref: 's0/p0', text } });
  assert.equal((await memo('HANG')).status, 503); assert.equal((await memo('다시')).status, 200); assert.equal((await workers(srv)).hangs, 1);
});

// 2026-12-24 뜨는 단계의 장애: 예전에는 뜨다 거듭 죽으면 첫 일이 503, 뜨다 멈추면 모든 문서 일이 끝없이 기다렸다(핑은 준비된 작업자만 세고, 뜨는 중에는 하나 더 띄우지도 않았다)
const startEnv = (t, mode, more = {}) => {
  const mark = path.join(os.tmpdir(), `dw-start-${process.pid}-${mode}`); fs.rmSync(mark, { force: true }); t.after(() => fs.rmSync(mark, { force: true }));
  return { mark, env: { NODE_OPTIONS: `--import=${hookUrl('doc-worker-start-hook.mjs')}`, DW_START: mode, DW_MARK: mark, ...more } };
};
const until = async (what, fn, ms = 20000) => { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error(`${ms}ms 안에 되지 않음: ${what}`); await sleep(100); } };
// 상태 응답은 2초쯤 같은 값을 돌려준다(server/routes/admin.js) — 작업자가 한 일의 수가 늘 때까지 본다
const byWorker = async (srv, fn) => { const before = (await workers(srv)).done; await fn(); return until('작업자가 한 일', async () => { const w = await workers(srv); return w.done > before && w; }); };
const memoTo = (A, id) => async (text) => { const t0 = performance.now(); const r = await A.res(`/api/docs/${id}/memos`, { method: 'POST', body: { ref: 's0/p0', text } }); assert.equal(r.status, 200, JSON.stringify(r.data)); return performance.now() - t0; };

test('③-7 작업자가 뜨다 거듭 죽어도 첫 일부터 된다(메인이 한다)', { timeout: 60000 }, async (t) => {
  const srv = await boot(t, startEnv(t, 'crash').env); const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, FILE); const memo = memoTo(A, d.id);
  for (let i = 0; i < 6; i++) { await memo(`메모 ${i}`); await sleep(200); }
  const kept = JSON.stringify(await A(`/api/docs/${d.id}/memos`)); for (let i = 0; i < 6; i++) assert.ok(kept.includes(`메모 ${i}`));
  const w = await workers(srv); assert.equal(w.up, 0); assert.ok(w.crashes >= 2, `죽은 수 ${w.crashes}`); assert.equal(w.active, 0);
});

test('③-8 첫 작업자가 뜨다 멈추면 기다리던 일은 메인이 하고, 새로 띄운 작업자가 이어 맡는다', { timeout: 60000 }, async (t) => {
  const srv = await boot(t, startEnv(t, 'hang-first', { HWPX_DOC_WORKER_START_MS: '3000' }).env); const A = srv.api('a');
  const d = await uploadDoc(srv.base, srv.tokens.a, FILE);   // 예전에는 답이 오지 않았다
  await until('새 작업자', async () => (await workers(srv)).up === 1);
  const w = await byWorker(srv, () => memoTo(A, d.id)('작업자가')); assert.ok(w.lateStarts >= 1); assert.deepEqual([w.crashes, w.hangs, w.active], [0, 0, 0]);
});

test('③-9 작업자가 모두 뜨다 멈춰도 기다림은 한 번뿐 — 그 뒤로는 바로 메인이 한다', { timeout: 60000 }, async (t) => {
  const srv = await boot(t, startEnv(t, 'hang', { HWPX_DOC_WORKER_START_MS: '3000' }).env); const A = srv.api('a');
  const d = await uploadDoc(srv.base, srv.tokens.a, FILE); assert.equal((await workers(srv)).lateStarts, 1);
  // 두 번째 작업자가 뜨는(멈춘) 동안에도 기다리지 않는다
  const memo = memoTo(A, d.id); for (let i = 0; i < 8; i++) { const ms = await memo(`메모 ${i}`); assert.ok(ms < 1500, `메모 ${i}: ${Math.round(ms)}ms`); await sleep(150); }
  const w = await until('두 번째도 늦음', async () => { const x = await workers(srv); return x.lateStarts === 2 && x; }); assert.deepEqual([w.up, w.active, w.crashes], [0, 0, 0]);
  await memo('끝까지');
});

test('③-10 작업자가 없는 동안 AI 가 읽은 문서는 작업자가 생겨도 메인이 맡는다 — 그 사이 사람이 앞에 문단을 넣어도 AI 글이 제자리에', { timeout: 90000 }, async (t) => {
  const { mark, env } = startEnv(t, 'late', { HWPX_DOC_WORKER_START_MS: '800' });
  const srv = await boot(t, env); const A = srv.api('a'), B = srv.api('b'), ADM = srv.api('admin');
  const seed = await (await HwpxDoc.load(fs.readFileSync(FILE))).flattened(); for (let i = 0; i < 10; i++) seed.insertParagraphAfter(0, 0, `바탕 ${10 - i}`, { author: '준비' }); seed.acceptAll(); const bytes = Buffer.from(await seed.save());
  const [d, other] = await Promise.all([0, 1].map((i) => uploadDoc(srv.base, srv.tokens.a, bytes, `y${i}.hwpx`))); const D = `/api/docs/${d.id}`;
  await ADM(`${D}/settings`, { method: 'PATCH', body: { editMode: 'realtime', track: 'final' } });
  const target = (await A(`${D}/paragraphs`)).find((p) => p.ref === 's0/p5').text; assert.match(target, /^바탕/);
  const rid = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '넣어 줘', route: 'queue', target: { scope: 'document' } } })).request.rid;
  const m = await connectV3(srv, 'a'); t.after(() => m.close()); await m.task(d.id, rid);
  assert.equal((await workers(srv)).up, 0); fs.writeFileSync(mark, ''); await until('늦은 작업자가 준비됨', async () => (await workers(srv)).up >= 1);
  const got = await B.res(`${D}/file?kind=working`); const base = got.headers.get('x-doc-version'); const h = await HwpxDoc.load(got.data); for (let i = 0; i < 5; i++) h.insertParagraphAfter(0, 1, `사람 ${i}`, {});
  await B(`${D}/live?base=${base}&seq=5001&loaded=${base}`, { method: 'PUT', body: Buffer.from(await h.save()) });
  await m.edit(d.id, [{ op: 'insert', after: 's0/p5', paragraphs: [{ text: 'AI가 넣은 글' }] }], { rid, attempt: 1, done: '넣음' });
  const p = (await A(`${D}/proposals`)).at(-1); assert.equal((await A(`${D}/paragraphs`)).find((x) => x.ref === (p.afterRef || p.ref))?.text, target);
  await byWorker(srv, () => memoTo(A, other.id)('다른 문서는 늦게 준비된 작업자가'));
});

test('③-11 스레드를 만들지 못해도 서버는 켜져 있고, 만들 수 있게 되면 다시 작업자가 한다', { timeout: 60000 }, async (t) => {
  const srv = await boot(t, startEnv(t, 'no-thread').env); const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, FILE); await memoTo(A, d.id)('메인이');
  await until('다시 띄움', async () => (await workers(srv)).up === 1); await byWorker(srv, () => memoTo(A, d.id)('작업자가')); assert.match(srv.output(), /띄우지 못했습니다: ERR_WORKER_INIT_FAILED/);
});

// 독립 검증이 찾음: 창마다의 메모 기억(server/live.js memoKnown)이 메인과 작업자 사이에서 끊기면, 창이 단 메모를 남이 단 것으로 알아 그 창에서 지워도 서버에 남았다
test('③-12 맡는 쪽이 바뀌어도(메인 → 작업자, 작업자 → 메인) 편집기 창이 단 메모를 그 창에서 지울 수 있다', { timeout: 90000 }, async (t) => {
  const flow = async (srv, change) => {
    const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, FILE); const D = `/api/docs/${d.id}`; await srv.api('admin')(`${D}/settings`, { method: 'PATCH', body: { editMode: 'realtime' } });
    const got = await A.res(`${D}/file?kind=working`); const opened = got.headers.get('x-doc-version'); const h = await HwpxDoc.load(got.data);
    const push = async (seq) => A(`${D}/live?base=${(await A(D)).version}&seq=${seq}&loaded=${opened}`, { method: 'PUT', body: Buffer.from(await h.save()) });
    const mine = async () => JSON.stringify(await A(`${D}/memos`)).split('이 창이 단 메모').length - 1;
    const memo = h.addMemo('s0/p0', { author: '홍길동', text: '이 창이 단 메모' }); await push(7001); assert.ok(await mine() > 0, '단 메모가 저장됨');
    await change(A, D); h.deleteMemo(memo); await push(7002); return mine();
  };
  const late = startEnv(t, 'late', { HWPX_DOC_WORKER_START_MS: '500' }); const one = await boot(t, late.env);
  assert.equal(await flow(one, async () => { fs.writeFileSync(late.mark, ''); await until('늦은 작업자가 준비됨', async () => (await workers(one)).up >= 1); }), 0, '메인 → 작업자');
  // 일하던 작업자가 죽고, 다시 뜨다가 거듭 죽는다
  const two = await boot(t, startEnv(t, 'die-then-crash', { HWPX_DOC_WORKERS: '1' }).env); await until('첫 작업자', async () => (await workers(two)).up === 1);
  assert.equal(await flow(two, async (A, D) => { assert.equal((await A.res(`${D}/memos`, { method: 'POST', body: { ref: 's0/p0', text: 'DIE' } })).status, 503); await until('다시 뜨지 못함', async () => { const w = await workers(two); return w.up === 0 && w.crashes >= 2; }); }), 0, '작업자 → 메인');
});

test('④ 저장 도중 멈춘 문서는 meta 의 기록으로 맞춘다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dw-store-'));
  try {
    const store = new Store(dir); clearInterval(store._cacheSweep);
    const meta = store.create({ fileName: 'a.hwpx', bytes: Buffer.from('앞 기록'), by: '가' }); const cur = path.join(dir, 'docs', meta.id, 'current.hwpx');
    assert.equal(store.repairCurrent(meta.id), false);
    fs.writeFileSync(path.join(dir, 'docs', meta.id, 'versions', '2.hwpx'), '새 기록'); fs.writeFileSync(cur, '새 기록');
    assert.equal(store.repairCurrent(meta.id), true); assert.equal(fs.readFileSync(cur, 'utf8'), '앞 기록'); assert.equal(store.repairCurrent('없는문서'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('⑤ 오류·바이트·알림이 그대로 건너온다', { timeout: 60000 }, async (t) => {
  const s = unpackError(structuredClone(packError(new ServiceError('X', '글', 409, { baseVersion: 3 }))));
  assert.ok(s instanceof ServiceError); assert.deepEqual([s.code, s.status, s.extra.baseVersion, s.message], ['X', 409, 3, '글']);
  assert.ok(unpackError(structuredClone(packError(new EngineError('OVERLAP', '겹침', { at: 1 })))) instanceof EngineError);
  const v = { a: [{ b: Buffer.from('가') }], n: 1 }; const back = reviveBytes(structuredClone(v), bytePaths(v)); assert.ok(Buffer.isBuffer(back.a[0].b)); assert.equal(back.a[0].b.toString(), '가');
  const srv = await boot(t); const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, FILE);
  const ws = watchWs(srv.base, srv.tokens.b, d.id); await ws.ready;
  await A(`/api/docs/${d.id}/memos`, { method: 'POST', body: { ref: 's0/p0', text: '알림' } }); await ws.waitFor((m) => m.type === 'memo' || m.type === 'doc'); ws.close();
  const bad = await A.res(`/api/docs/${d.id}/live?base=999`, { method: 'PUT', body: fs.readFileSync(FILE) }); assert.equal(bad.status, 400); assert.equal(bad.data.error, 'BAD_BASE');
  assert.equal((await A.res('/api/docs/nope')).status, 404);
  const broken = await A.res('/api/docs', { method: 'POST', body: Buffer.from('PK 아님'), headers: { 'x-file-name': 'x.hwpx' } }); assert.equal(broken.status, 400); assert.equal(broken.data.error, 'BAD_FILE');
});

test('⑥ 올리는 본문은 디스크로 받고 끝나면 지운다', { timeout: 60000 }, async (t) => {
  const srv = await boot(t, {}, { config: { attachments: { maxBytes: 2 * 1024 * 1024, maxPerDoc: 100 } } }); const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, FILE);
  const put = (n) => A.res(`/api/docs/${d.id}/attachments`, { method: 'POST', body: Buffer.alloc(n, 'a'), headers: { 'x-file-name': 'a.txt' } });
  const ok = await put(1.5 * 1024 * 1024); assert.equal(ok.status, 200); assert.equal(ok.data.size, 1.5 * 1024 * 1024);
  assert.equal((await put(3 * 1024 * 1024)).status, 413); await sleep(200);
  assert.deepEqual(fs.readdirSync(path.join(srv.dataDir, 'runtime', 'uploads')), []);
});
