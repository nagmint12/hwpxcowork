// [hwpx-cowork] 2026-12-21 P3 — [모두 반영](POST /requests/:rid/resolve {apply:'rest'})·[모두 되돌리기](POST /requests/:rid/undo)가 서버 이벤트 루프를 붙잡지 않는다.
//  12-21 운영: 사람이 18번 결과 문서에서 [모두 반영](331건)을 누른 동안 거래 하나가 이벤트 루프를 32.5초 잡아 모든 사용자의 요청이 멈췄다(감독 heartbeat 120초 —
//  더 큰 문서면 서버가 꺼질 수 있다). 고침: 항목 사이 이벤트 루프 양보(server/service.js txYielder). 같은 문서의 읽기·쓰기는 문서 큐에서 기다린다(반쯤 반영한 문서를 보지 않는다).
//  제안 하나 반영을 무겁게 하는 받침(tests/helpers/slow-apply-hook.mjs — 반영마다 동기 60ms)으로 큰 문서를 흉내 낸다(실제 기관 문서 아님 — tests/fixtures 시험 문서).
//  ① 모두 반영 동안 다른 요청이 답한다 · 다른 문서 읽기는 곧바로 · 같은 문서 읽기는 반영이 끝난 판을 본다 · 결과(글·제안 상태)는 양보를 끈 길과 같다
//  ② 양보를 끄면(HWPX_TX_YIELD=0 — 예전 길) 같은 일이 이벤트 루프를 반영 수 × 60ms 넘게 붙잡는다(시험이 막힘을 잡는지 확인)
//  ③ 모두 되돌리기도 같다
//  ④ 쪽 구성 되돌리기 사본(layoutUndo.before)은 처음 읽힐 때 누른다 — 저장된 meta 는 예전과 같은 꼴(마지막 것만 사본, 되돌리기 됨)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { root, startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const hook = pathToFileURL(path.join(root, 'tests', 'helpers', 'slow-apply-hook.mjs')).href;
const N = Number(process.env.EVLOOP_N) || 30;
const SLOW = 60;
// 허용 = 반영 시간의 절반·0.7초 가운데 큰 쪽(P2-fix dry_run_event_loop 와 같은 꼴 — CPU 상한·다른 일로 흔들려도, 예전 길은 반영 시간 거의 전부를 막는다)
const allowed = (ms) => Math.max(700, ms / 2);

/** 받침 서버 + 시험 문서 두 개 + 요청 하나에 N 개 문단 넣기 제안(모두 대기) → { srv, A, ADMIN, doc, other, rid, m } */
async function setup(t, env = {}) {
  const srv = await startServer({ ai: 'off', env: { NODE_OPTIONS: `--import=${hook}`, SLOW_APPLY_MS: SLOW, ...env } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a'); const ADMIN = srv.api('admin');
  const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
  const other = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'), '다른 문서.hwpx');
  const r = (await A(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '문단을 넣어 줘', route: 'queue', target: { scope: 'document' } } })).request;
  await m.task(doc.id, r.rid);
  const ops = Array.from({ length: N }, (_, i) => ({ op: 'insert', after: 's0/p0', paragraphs: [{ text: `넣은 문단 ${i + 1}` }] }));
  const ed = await m.edit(doc.id, ops, { rid: r.rid, attempt: 1, done: '넣었습니다.' });
  assert.equal(ed.saved?.length, N, JSON.stringify(ed).slice(0, 300));
  return { srv, A, ADMIN, doc, other, rid: r.rid, m };
}

/** fn 이 도는 동안 0.05초마다 GET /api/config → { value, ms, maxPing, pings } */
async function whilePinging(A, fn) {
  let busy = true; let maxPing = 0; let pings = 0;
  const pinger = (async () => { while (busy) { const t = Date.now(); await A('/api/config'); maxPing = Math.max(maxPing, Date.now() - t); pings++; await new Promise((r) => setTimeout(r, 50)); } })();
  const t0 = Date.now();
  try { const value = await fn(); return { value, ms: Date.now() - t0, maxPing, pings }; }
  finally { busy = false; await pinger; }
}
const bodyTexts = async (A, id) => (await A(`/api/docs/${id}/paragraphs`)).filter((p) => /^s\d+\/p\d+$/.test(p.ref)).map((p) => p.text);
const statuses = async (A, id, rid) => (await A(`/api/docs/${id}/proposals`)).filter((p) => p.rid === rid).map((p) => `${p.pid}:${p.status}`);

test('P3 ①: [모두 반영] 동안 다른 요청이 답하고, 같은 문서 읽기는 반영이 끝난 판을 본다 — 결과는 양보를 끈 길과 같다', { timeout: 180000 }, async (t) => {
  const { A, ADMIN, doc, other, rid } = await setup(t);
  let otherMs = null; let same = null;
  const r = await whilePinging(A, async () => {
    const res = ADMIN(`/api/docs/${doc.id}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    await new Promise((ok) => setTimeout(ok, 300));
    const t1 = Date.now(); await A(`/api/docs/${other.id}`); otherMs = Date.now() - t1;   // 다른 문서 — 기다리지 않는다
    same = A(`/api/docs/${doc.id}`);   // 같은 문서 — 문서 큐에서 반영이 끝나기를 기다린다
    return res;
  });
  const out = r.value; const sameDoc = await same;
  t.diagnostic(`모두 반영 ${r.ms}ms · 다른 요청 ${r.pings}번 · 가장 늦은 답 ${r.maxPing}ms · 다른 문서 읽기 ${otherMs}ms`);
  assert.equal(out.counts.applied, N, JSON.stringify(out.counts));
  assert.equal(out.counts.failed, 0);
  assert.ok(r.ms >= N * SLOW * 0.8, `반영이 무거웠다(${r.ms}ms)`);
  assert.ok(r.pings >= 3, `반영 동안 다른 요청이 답했다(${r.pings}번)`);
  assert.ok(r.maxPing < allowed(r.ms), `가장 늦은 답 ${r.maxPing}ms — 모두 반영(${r.ms}ms)이 이벤트 루프를 붙잡지 않는다`);
  assert.ok(otherMs < allowed(r.ms), `다른 문서 읽기 ${otherMs}ms`);
  assert.equal(sameDoc.version, out.version, '같은 문서 읽기는 반영을 다 마친 판(반쯤 반영한 문서를 보지 않는다)');
  // 결과가 양보를 끈 길(예전)과 같다 — 같은 입력을 HWPX_TX_YIELD=0 서버에서
  const old = await setup(t, { HWPX_TX_YIELD: '0' });
  const outOld = await old.ADMIN(`/api/docs/${old.doc.id}/requests/${old.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
  assert.deepEqual(outOld.counts, out.counts);
  assert.deepEqual(await bodyTexts(old.A, old.doc.id), await bodyTexts(A, doc.id), '본문 글·차례가 같다');
  assert.deepEqual(await statuses(old.A, old.doc.id, old.rid), await statuses(A, doc.id, rid), '제안 상태가 같다');
});

test('P3 ②: 양보를 끄면(예전 길) 같은 [모두 반영]이 이벤트 루프를 붙잡는다 — 시험이 막힘을 잡는다', { timeout: 120000 }, async (t) => {
  const { A, ADMIN, doc, rid } = await setup(t, { HWPX_TX_YIELD: '0', HWPX_DOC_WORKERS: '0' });   // [hwpx-cowork] 2026-12-22 예전 길 = 문서 작업자도 끔(켜면 메인은 막히지 않는다)
  const r = await whilePinging(A, () => ADMIN(`/api/docs/${doc.id}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } }));
  t.diagnostic(`양보 끔: 모두 반영 ${r.ms}ms · 가장 늦은 답 ${r.maxPing}ms`);
  assert.equal(r.value.counts.applied, N);
  assert.ok(r.maxPing >= N * SLOW * 0.6, `예전 길은 막힌다(가장 늦은 답 ${r.maxPing}ms)`);
});

test('P3 ③: [모두 되돌리기]도 이벤트 루프를 붙잡지 않는다 — 본문은 처음과 같다', { timeout: 120000 }, async (t) => {
  const { A, ADMIN, doc, rid } = await setup(t);
  const first = await bodyTexts(A, doc.id);
  await ADMIN(`/api/docs/${doc.id}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
  const r = await whilePinging(A, () => A(`/api/docs/${doc.id}/requests/${rid}/undo`, { method: 'POST' }));
  t.diagnostic(`모두 되돌리기 ${r.ms}ms · 가장 늦은 답 ${r.maxPing}ms`);
  assert.equal(r.value.undone.length, N);
  assert.deepEqual(r.value.skipped, []);
  assert.ok(r.ms >= N * SLOW * 0.8, `되돌리기가 무거웠다(${r.ms}ms)`);
  assert.ok(r.maxPing < allowed(r.ms), `가장 늦은 답 ${r.maxPing}ms`);
  assert.deepEqual(await bodyTexts(A, doc.id), first, '본문이 처음과 같다');
});

test('P3 ④: 쪽 구성 되돌리기 사본은 마지막 반영에만 남고(예전과 같은 meta 꼴) 그 사본으로 되돌린다', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'off' });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a'); const ADMIN = srv.api('admin');
  const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
  const r = (await A(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '여백', route: 'queue', target: { scope: 'document' } } })).request;
  await m.task(doc.id, r.rid);
  // 따로 낸 쪽 구성 제안 셋(호출마다 제안 하나 — 용지·여백, 홀수 쪽 머리말, 짝수 쪽 머리말)
  for (const op of [{ op: 'paper', section: 0, margins: { left: 30 } }, { op: 'code', action: 'insert', kind: 'header', apply_to: 'ODD', at: 's0/p1', text: '머리 하나' }, { op: 'code', action: 'insert', kind: 'header', apply_to: 'EVEN', at: 's0/p2', text: '머리 둘' }]) await m.edit(doc.id, [op], { rid: r.rid, attempt: 1 });
  const pend = (await A(`/api/docs/${doc.id}/proposals?status=pending`)).filter((p) => p.rid === r.rid);
  assert.equal(pend.length, 3);
  assert.ok(pend.every((p) => p.type === 'page_layout'));
  const out = await ADMIN(`/api/docs/${doc.id}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
  assert.equal(out.counts.applied, 3);
  const meta = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', doc.id, 'meta.json'), 'utf8'));
  const mine = meta.proposals.filter((p) => p.rid === r.rid).sort((a, b) => a.pid - b.pid);
  assert.deepEqual(mine.map((p) => [Boolean(p.layoutUndo?.before), Boolean(p.layoutUndo?.after)]), [[false, false], [false, false], [true, true]], '마지막 쪽 구성 반영만 되돌리기 사본(before·after)');
  assert.deepEqual(Object.keys(mine[2].layoutUndo).slice(0, 4), ['before', 'mapping', 'refs', 'proposalSeq'], '열쇠 차례가 예전 객체와 같다');
  const zip = inflateRawSync(Buffer.from(mine[2].layoutUndo.before, 'base64'));
  assert.equal(zip.subarray(0, 2).toString('latin1'), 'PK', '사본 = 눌러 둔 HWPX(ZIP) 바이트');
  // 그 사본으로 되돌린다 → 짝수 쪽 머리말만 빠진다(홀수 쪽 머리말·여백은 그대로)
  const codes = async () => JSON.stringify(await m.read(doc.id, { view: 'codes' }));
  assert.match(await codes(), /머리 둘/);
  await A(`/api/docs/${doc.id}/proposals/${mine[2].pid}/undo`, { method: 'POST' });
  const after = await codes();
  assert.doesNotMatch(after, /머리 둘/, '되돌린 반영의 머리말이 빠졌다');
  assert.match(after, /머리 하나/, '앞 반영은 그대로');
  const st = (await A(`/api/docs/${doc.id}/proposals`)).find((p) => p.pid === mine[2].pid).status;
  assert.notEqual(st, 'applied');
});
