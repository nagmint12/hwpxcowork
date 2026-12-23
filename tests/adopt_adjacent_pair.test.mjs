// [hwpx-cowork] 2026-12-23 '내 수정본에 반영'한 넣기와 문단 전체 바꿈이 붙어 있을 때: 변경 요청을 반영하면 두 제안 모두 '반영됨'이 되고(대기로 남아 다시 반영하면 글이 두 번 들어갔다),
// 하나씩 되돌리면 그 제안의 글만 돌아온다. 짝짓기 engine/diff.js planWithHints, 사실 모으기 server/crs.js _adoptionHints. 임시 서버 · 가상 글
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { defineStyle } from '../engine/formatting.js';
import { planBody, planWithHints } from '../engine/diff.js';

const show = (r) => r.plan.flatMap((s) => s.ops.map((o) => (o.op === 'pair' ? `${o.i}=${o.j}` : o.op === 'del' ? `-${o.i}` : `+${o.j}`))).join(' ');
const hinted = (a, b, h) => show(planWithHints(planBody(a, b), a, b, h));

test('짝 바로잡기 — 넣은 글은 넣기, 바꾼 글은 그 문단의 바꿈', () => {
  const A = ['가', '옛 문단', '끝']; const N = '새로 넣은 말'; const C = '통째로 고친 글';
  assert.equal(show(planBody(A, ['가', N, C, '끝'])), '1=1 +2');                       // 예전 정렬(비슷함이 같으면 앞쪽) — 뒤바뀜
  const H = { inserted: [N], replaced: [{ from: '옛 문단', to: C }] };
  assert.equal(hinted(A, ['가', N, C, '끝'], H), '+1 1=2');
  assert.equal(hinted(A, ['가', C, N, '끝'], H), '1=1 +2');
  assert.equal(hinted(A, ['가', N, C, '끝'], { inserted: [N] }), '+1 1=2');             // 넣기만 반영하고 다음 문단은 손으로 고침
  assert.equal(hinted(A, ['가', N, C, '끝'], { replaced: H.replaced }), '+1 1=2');      // 바꿈만 반영하고 앞에 손으로 넣음
  assert.equal(hinted(A, ['가', N, '둘째 넣은 말', C, '끝'], { inserted: [N, '둘째 넣은 말'], replaced: H.replaced }), '+1 +2 1=3');
  assert.equal(hinted(['가', '옛 1', '옛 2', '끝'], ['가', '바꿈 일', N, '바꿈 이', '끝'], { inserted: [N], replaced: [{ from: '옛 1', to: '바꿈 일' }, { from: '옛 2', to: '바꿈 이' }] }), '1=1 +2 2=3');
  // 맞는 글이 없거나, 빼면 옛 문단이 짝을 잃으면(넣고 다음 문단을 지움) 예전 그대로
  for (const h of [{}, { inserted: ['없는 글'] }, { replaced: [{ from: '옛 문단', to: '없는 글' }] }]) assert.equal(hinted(A, ['가', N, C, '끝'], h), '1=1 +2');
  assert.equal(hinted(A, ['가', N, '끝'], { inserted: [N] }), '1=1');
});

test('짝 바로잡기 — 아무 목록·아무 사실이어도 문단이 빠지거나 겹치지 않고 차례를 지킨다', () => {
  let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; }; const word = () => ['', '가나', '다라 마', '바사 아자', '차카타', '파하 거너'][rnd(6)] + (rnd(3) ? '' : rnd(4));
  for (let t = 0; t < 3000; t++) {
    const a = Array.from({ length: rnd(7) }, word); const b = Array.from({ length: rnd(8) }, word);
    const h = { inserted: b.filter(() => !rnd(3)), replaced: a.filter(() => !rnd(3)).map((from) => ({ from, to: b[rnd(b.length || 1)] ?? '' })) };
    const free = planBody(a, b); const r = planWithHints(free, a, b, h); const ops = r.plan.flatMap((s) => s.ops); const inPlan = new Set(ops.filter((o) => o.op === 'pair').map((o) => o.i));
    const same = r.pairs.filter(([i]) => !inPlan.has(i)); const asc = (l) => l.every((x, k) => !k || l[k - 1] < x);
    assert.deepEqual([...same.map((p) => p[0]), ...ops.filter((o) => o.op !== 'ins').map((o) => o.i)].sort((x, y) => x - y), a.map((_, i) => i)); assert.deepEqual([...same.map((p) => p[1]), ...ops.filter((o) => o.op !== 'del').map((o) => o.j)].sort((x, y) => x - y), b.map((_, j) => j));
    assert.ok(asc(r.pairs.map((p) => p[0])) && asc(r.pairs.map((p) => p[1])) && r.pairs.length >= free.pairs.length); assert.ok(same.every(([i, j]) => a[i] === b[j]));
  }
});

const STYLE = '가상 역할 제목';
async function setup(t, base = ['첫 문단입니다', '둘째 문단입니다', '셋째 문단입니다']) {
  const doc = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server/templates/blank.hwpx')))); base.forEach((x, i) => doc.insertParagraphAfter(0, i, x, { author: '시험' })); doc.acceptAll();
  defineStyle(doc, { name: STYLE, format: { char: { sizePt: 16, bold: true } } });
  const srv = await startServer({ ai: 'mock' }); const m = await connectV3(srv, 'a'); t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a'); const d = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(docBytesSync(doc)), '시험.hwpx'); const D = `/api/docs/${d.id}`;
  const file = async () => { const r = await fetch(`${srv.base}${D}/file?kind=final`, { headers: { authorization: `Bearer ${srv.tokens.a}` } }); assert.equal(r.status, 200); return HwpxDoc.load(Buffer.from(await r.arrayBuffer())); };
  const texts = async () => { const x = await file(); return x.sections[0].bodyParas.map((p) => x.text(p.ref, 'final')).filter(Boolean); };
  const propose = async (ops) => { const r = await m.edit(d.id, ops); assert.equal(JSON.stringify(r.failed || []), '[]'); return (await A(`${D}/proposals`)).filter((p) => p.status === 'pending').sort((a, b) => a.pid - b.pid); };
  const state = async () => (await A(`${D}/proposals`)).map((p) => `${p.type}:${p.status}`).sort().join(' ');
  return { srv, A, D, d, file, texts, propose, state };
}
const OPS = [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '수정본 새 글', style: STYLE }] }, { op: 'replace', at: 's0/p2', whole: true, with: '수정본에서 바꾼 글', style: STYLE }];

test('서식 든 넣기 + 문단 전체 바꿈 — 둘 다 반영됨, 다시 반영은 거절, 하나씩 되돌리기', { timeout: 120000 }, async (t) => {
  const s = await setup(t); const list = await s.propose(OPS); let cid;
  for (const p of list) cid = (await s.A(`${s.D}/proposals/${p.pid}/adopt-format`, { method: 'POST', body: {} })).cr.cid;
  const mg = await s.A(`${s.D}/change-requests/${cid}/merge`, { method: 'POST' });
  assert.deepEqual([mg.report.adopted.applied.length, mg.report.adopted.released.length], [2, 0]); assert.equal(await s.state(), 'insert:applied replace:applied');
  const want = ['첫 문단입니다', '수정본 새 글', '수정본에서 바꾼 글', '셋째 문단입니다']; assert.deepEqual(await s.texts(), want);
  for (const p of list) assert.equal((await s.A.res(`${s.D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} })).status, 409);
  assert.deepEqual(await s.texts(), want);
  const pid = (type) => list.find((p) => p.type === type).pid;
  await s.A(`${s.D}/proposals/${pid('insert')}/undo`, { method: 'POST', body: {} }); assert.deepEqual(await s.texts(), ['첫 문단입니다', '수정본에서 바꾼 글', '셋째 문단입니다']);
  await s.A(`${s.D}/proposals/${pid('replace')}/undo`, { method: 'POST', body: {} }); assert.deepEqual(await s.texts(), ['첫 문단입니다', '둘째 문단입니다', '셋째 문단입니다']);
});

test('수정본 반영을 취소한 제안은 대기 그대로, 나머지만 반영됨', { timeout: 120000 }, async (t) => {
  const s = await setup(t); const list = await s.propose(OPS); let cid;
  for (const p of list) cid = (await s.A(`${s.D}/proposals/${p.pid}/adopt-format`, { method: 'POST', body: {} })).cr.cid;
  await s.A(`${s.D}/proposals/${list.find((p) => p.type === 'replace').pid}/undo-adopt-format`, { method: 'POST', body: {} });
  await s.A(`${s.D}/change-requests/${cid}/merge`, { method: 'POST' });
  assert.equal(await s.state(), 'insert:applied replace:pending'); assert.deepEqual(await s.texts(), ['첫 문단입니다', '수정본 새 글', '둘째 문단입니다', '셋째 문단입니다']);
});

test('글만 든 제안 — 편집기가 반영하고 /adopt 로 기록한 뒤 수정본을 저장', { timeout: 120000 }, async (t) => {
  const s = await setup(t); const list = await s.propose([{ op: 'insert', after: 's0/p1', text: '수정본 새 글' }, { op: 'replace', at: 's0/p2', whole: true, with: '수정본에서 바꾼 글' }]);
  const work = await s.file(); const version = (await s.A(s.D)).version;
  work.mergeParagraphText('s0/p2', '수정본에서 바꾼 글', { author: 'a' }); work.insertParagraphAfter(0, 1, '수정본 새 글', { author: 'a' });
  for (const p of list) await s.A(`${s.D}/proposals/${p.pid}/adopt`, { method: 'POST', body: {} });
  const v = (await s.A(s.D)).version ?? version; const bytes = Buffer.from(await (await work.flattened({ tolerant: true })).save());
  const cr = (await s.A(`${s.D}/drafts/mine?base=${v}`, { method: 'PUT', body: bytes })).cr; assert.deepEqual(cr.hunks.map((h) => [h.type, h.newText]), [['insert', '수정본 새 글'], ['replace', '수정본에서 바꾼 글']]);
  await s.A(`${s.D}/change-requests/${cr.cid}/merge`, { method: 'POST' });
  assert.equal(await s.state(), 'insert:applied replace:applied'); assert.deepEqual(await s.texts(), ['첫 문단입니다', '수정본 새 글', '수정본에서 바꾼 글', '셋째 문단입니다']);
});

test('반영해 둔 바꿈의 원문이 기준 문서에서 사라져도 수정본 저장·다시 맞추기가 된다', { timeout: 120000 }, async (t) => {
  const s = await setup(t); const [p] = await s.propose([{ op: 'replace', at: 's0/p2', find: '둘째', with: '두 번째' }]); const B = s.srv.api('b');
  const work = await s.file(); work.mergeParagraphText('s0/p2', '두 번째 문단입니다', { author: 'a' }); const v = (await s.A(s.D)).version; const bytes = Buffer.from(await (await work.flattened({ tolerant: true })).save());
  await s.A(`${s.D}/drafts/mine?base=${v}`, { method: 'PUT', body: bytes }); await s.A(`${s.D}/proposals/${p.pid}/adopt`, { method: 'POST', body: {} });
  const now = (await s.A(s.D)).version; const other = await s.file(); other.mergeParagraphText('s0/p2', '남이 고친 문단입니다', { author: 'b' });
  const cr = (await B(`${s.D}/drafts/mine?base=${now}`, { method: 'PUT', body: Buffer.from(await (await other.flattened({ tolerant: true })).save()) })).cr; await B(`${s.D}/change-requests/${cr.cid}/merge`, { method: 'POST' });
  assert.equal((await s.A.res(`${s.D}/drafts/mine/rebase`, { method: 'POST' })).status, 200);
});

test('같은 글의 넣기 제안 둘 — 문단마다 하나씩 묶여 따로 되돌려지고, 하나만 들어갔으면 하나는 대기', { timeout: 120000 }, async (t) => {
  const same = [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '같은 글', style: STYLE }] }, { op: 'insert', after: 's0/p3', paragraphs: [{ text: '같은 글', style: STYLE }] }];
  const s = await setup(t); const list = await s.propose(same); let cid;
  for (const p of list) cid = (await s.A(`${s.D}/proposals/${p.pid}/adopt-format`, { method: 'POST', body: {} })).cr.cid;
  await s.A(`${s.D}/change-requests/${cid}/merge`, { method: 'POST' }); assert.equal(await s.state(), 'insert:applied insert:applied');
  const refs = (await s.A(`${s.D}/proposals`)).map((p) => p.insertedRef); assert.notEqual(refs[0], refs[1]);
  await s.A(`${s.D}/proposals/${list[0].pid}/undo`, { method: 'POST', body: {} }); assert.equal((await s.texts()).filter((x) => x === '같은 글').length, 1);
  await s.A(`${s.D}/proposals/${list[1].pid}/undo`, { method: 'POST', body: {} }); assert.deepEqual(await s.texts(), ['첫 문단입니다', '둘째 문단입니다', '셋째 문단입니다']);
  // 글만 든 둘 가운데 한 번만 넣은 수정본
  const s2 = await setup(t); const l2 = await s2.propose(same.map((o) => ({ op: 'insert', after: o.after, text: '같은 글' }))); const v = (await s2.A(s2.D)).version; const work = await s2.file(); work.insertParagraphAfter(0, 1, '같은 글', { author: 'a' });
  for (const p of l2) await s2.A(`${s2.D}/proposals/${p.pid}/adopt`, { method: 'POST', body: {} });
  const now = (await s2.A(s2.D)).version ?? v; const cr = (await s2.A(`${s2.D}/drafts/mine?base=${now}`, { method: 'PUT', body: Buffer.from(await (await work.flattened({ tolerant: true })).save()) })).cr;
  await s2.A(`${s2.D}/change-requests/${cr.cid}/merge`, { method: 'POST' }); assert.equal(await s2.state(), 'insert:applied insert:pending');
});
