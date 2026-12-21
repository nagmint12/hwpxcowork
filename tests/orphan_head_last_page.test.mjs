// [hwpx-cowork] 2026-12-19 쪽 끝에 홀로 남은 제목·마지막 쪽에 홀로 남은 표(기관 서식 샘플 30·2차 20 평가 — 쪽 사실표 read(view='pages') 에만 나와 그 보기를 부르지 않은 AI 는 몰랐다).
//  · 2026-12-20(L11-follow): 다음 글이 서식이 정한 새 쪽(새 구역·'앞에서 쪽 나눔')에서 시작하면 세지 않는다 — 흐름으로 넘어간 때만. 쪽 나누기로 만들던 사례는 '흐름 사례'(flowDoc)로 바꿨다
//  · 조판 작업자(server/layout-worker.js orphanHeadsOf)가 쪽 사실표와 같은 판정(server/mcp2/page-facts.js orphanHeads·headLooks)으로 → 영수증 pages.heads[] + fix · 서식 점검 '쪽 채움' orphan_head(막지 않는다)
//  · 마지막 쪽에 통째로 밀린 표 하나만 → pages.last_alone + 사실 한 줄(막지 않는다). 글이 이어지다 끝난 마지막 쪽·쪽 나누기로 시작한 마지막 쪽은 알리지 않는다
// 글은 모두 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { formatParagraphs } from '../engine/formatting.js';
import { LayoutChecker, layoutChecker } from '../server/layout-check.js';
import { BLOCKING, addSparse } from '../server/format-check.js';
import { foreignControl } from '../server/mcp2/page-facts.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
const LONG = '가상 문단의 긴 글이다. '.repeat(24);
const oneLiners = (n) => Array.from({ length: n }, (_, i) => `가상 한 줄 ${i + 1}`);
const blank = () => new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK)));
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const breakBefore = (doc, idx) => { const ps = doc.paragraphs({ nested: false }); formatParagraphs(doc, idx.map((i) => ps[i].ref), { paragraph: { pageBreakBefore: true } }); fin(doc); };
const bytesOf = (doc) => new Uint8Array(docBytesSync(doc));
/** 한 줄 문단 n 개 + 제목 + (쪽 나누기) 긴 문단 */
function headDoc(n, head = '1. 사업 개요') {
  const doc = fin(blank()); doc.insertFinalParagraphsAfter(0, 0, [...oneLiners(n), head, LONG]); fin(doc); breakBefore(doc, [n + 2]);
  return doc;
}
/** [hwpx-cowork] 2026-12-20 한 줄 문단 n 개 + 제목 + 긴 문단(쪽 나누기 없음) — n 을 맞추면 제목이 흐름으로 쪽 맨 아래 마지막 줄이 된다 */
function flowDoc(n, head = '1. 사업 개요') { const doc = fin(blank()); doc.insertFinalParagraphsAfter(0, 0, [...oneLiners(n), head, LONG]); return fin(doc); }
/** 흐름으로 홀로 남는 n 찾기(새 문서 틀의 줄 높이에 따라 다르다 — 2026-12-20 틀에서 31) */
async function findFlowN(lc, lo = 20, hi = 45) {
  const ns = []; for (let n = lo; n <= hi; n++) ns.push(n);
  const r = await lc.estimate(ns.map((n) => ({ bytes: bytesOf(flowDoc(n)) })), { sparseBelow: 0.15, waitMs: 120000 });
  assert.equal(r.ok, true, JSON.stringify(r));
  const i = r.results.findIndex((x) => x.heads?.length);
  assert.ok(i >= 0, `${lo}~${hi} 줄 사이에 흐름으로 쪽 끝에 남는 제목이 있어야 한다: ${JSON.stringify(r.results.map((x) => x.pages))}`);
  return { n: ns[i], res: r.results[i] };
}
/** 한 줄 문단 n 개 + 표(3×2) — 표가 들지 않으면 다음 쪽 */
function tableDoc(n, { brk = false } = {}) {
  const doc = fin(blank()); doc.insertFinalParagraphsAfter(0, 0, oneLiners(n)); fin(doc);
  doc.insertTableAfter(0, n, { rows: [['기관', '연락처'], ['가상 기관', '000-0000'], ['가상 부서', '111-1111']] }, { author: 'x' }); fin(doc);
  if (brk) breakBefore(doc, [n + 1]);
  return doc;
}

test('작업자: 쪽 끝 한 줄 제목(다음 글은 흐름으로 다음 쪽) → heads · 다음 글이 쪽 나누기로 시작하면 아님 · 문장 끝 줄·이어지는 글은 아님 · 마지막 쪽에 밀린 표 하나 → lastAlone', { timeout: 180000 }, async () => {
  const lc = new LayoutChecker();
  try {
    // [hwpx-cowork] 2026-12-20 진짜 사례 = 흐름(제목이 쪽 마지막 줄, 다음 글은 들 자리가 없어 다음 쪽)
    const { n: fn, res: fr } = await findFlowN(lc);
    assert.equal(fr.heads.length, 1, JSON.stringify(fr.heads));
    assert.equal(fr.heads[0].page, 0); assert.equal(fr.heads[0].ref, `s0/p${fn + 1}`); assert.equal(fr.heads[0].next, `s0/p${fn + 2}`); assert.equal(fr.heads[0].text, '1. 사업 개요');
    assert.equal(fr.heads[0].nextBreak, undefined);
    assert.ok(Array.isArray(fr.texts) && fr.texts[0].some((x) => x.includes('사업 개요')), '주소를 잇는 본문 글');
    // 같은 자리의 문장 끝 줄·숫자 + 글자('3부 본문')·표지 날짜 꼴은 제목이 아니다(headLooks)
    const notHead = await lc.estimate(['가상 문단을 마친다.', '3부 본문', '2027.1.14.'].map((t) => ({ bytes: bytesOf(flowDoc(fn, t)) })), { sparseBelow: 0.15, waitMs: 60000 });
    for (const x of notHead.results) assert.equal(x.heads, undefined, JSON.stringify(x.heads));
    const docs = [headDoc(10), headDoc(10, '가상 문단을 마친다.'), (() => { const d = fin(blank()); d.insertFinalParagraphsAfter(0, 0, [...oneLiners(10), '1. 사업 개요', LONG]); return fin(d); })(),
      tableDoc(30), tableDoc(30, { brk: true }), tableDoc(5)];
    const r = await lc.estimate(docs.map((d) => ({ bytes: bytesOf(d) })), { sparseBelow: 0.15, waitMs: 60000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [h, sentence, flow, alone, intended, onePage] = r.results;
    // [hwpx-cowork] 2026-12-20 기대값 바꿈(L11-follow): 다음 글이 '앞에서 쪽 나눔'으로 시작하면 서식이 정한 새 쪽 — 홀로 남은 제목으로 세지 않는다
    //  (예전 기대 = heads 1·nextBreak. 통합 확인과 샘플 18 결과에서 차례 끝 줄·서명 줄이 이 갈래로 잡혀 fix 가 그 줄 혼자 한 쪽을 차지하게 권했다)
    assert.equal(h.pages, 2, JSON.stringify(h));
    assert.equal(h.heads, undefined, JSON.stringify(h.heads));
    assert.equal(sentence.heads, undefined, '문장으로 끝나는 줄은 제목이 아니다');
    assert.equal(flow.heads, undefined, '쪽 나누기 없이 이어지는 글이면 제목이 쪽 끝에 홀로 남지 않는다');
    assert.ok(alone.pages >= 2, JSON.stringify(alone));
    assert.equal(alone.lastAlone?.kind, 'table', JSON.stringify(alone));
    assert.equal(alone.lastAlone.ref, 's0/p31'); assert.equal(alone.lastAlone.page, alone.pages - 1);
    assert.equal(intended.lastAlone, undefined, '마지막 쪽이 쪽 나누기로 시작하면(서식이 정한 새 쪽) 알리지 않는다');
    assert.equal(onePage.lastAlone, undefined);
    assert.equal(h.lastAlone, undefined, '글이 이어지다 끝난 마지막 쪽은 알리지 않는다');
  } finally { await lc.stop(); }
});

test('영수증: dry_run 의 heads[].fix = 이번 호출 문단의 patch · 지금 문서 문단은 patch add · 서식 점검 쪽 채움 orphan_head(막지 않음) · 마지막 쪽 표 last_alone', { timeout: 180000 }, async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-orphan-'));
  t.after(async () => { await layoutChecker().drain(); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 } }, ai: { enabled: false } });
  const take = async (docId) => {
    const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '장을 나눠 써 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
    await service.agentTake(user, AGENT, 'sess-1', { docId, rid });
    return rid;
  };
  // [hwpx-cowork] 2026-12-20 흐름 사례로(다음 글이 쪽 나누기로 시작하는 사례는 이제 세지 않는다 — 예전 기대: 다음 문단 쪽 나눔 끄기 merge 까지 둘)
  const { n: fn } = await findFlowN(layoutChecker());
  // ① 이번 호출이 넣는 제목
  const d1 = store.create({ fileName: 'h1.hwpx', bytes: fs.readFileSync(BLANK), by: user.name }).id;
  const rid1 = await take(d1);
  // 이번 호출의 새 문단(작업 기록 메모 자리 등으로 줄 수가 작업자 사본과 조금 다를 수 있다 — dry_run 으로 흐름 자리를 찾는다)
  const opsOf = (n) => [{ op: 'insert', after: 's0/p0', paragraphs: [...oneLiners(n).map((text) => ({ text })), { text: '1. 사업 개요' }, { text: LONG }] }];
  let dry = null; let ops = null; let hn1 = null;
  for (let n = fn - 6; n <= fn + 6 && !dry?.pages?.heads; n++) { ops = opsOf(n); hn1 = n; dry = await service.agentEdit(d1, { rid: rid1, dryRun: true, ops }, user, AGENT); assert.ok(!dry.failed, JSON.stringify(dry.failed)); }
  const h = dry.pages.heads;
  assert.equal(h?.length, 1, JSON.stringify(dry.pages));
  assert.equal(h[0].page, 1); assert.equal(h[0].text, '1. 사업 개요');
  assert.deepEqual(h[0].fix.patch, [{ op: 0, paragraph: hn1, merge: { format: { paragraph: { pageBreakBefore: true } } } }], JSON.stringify(h[0].fix));
  assert.ok(dry.pages.note.includes(`1쪽 [s0/p${hn1 + 1}] 제목이 쪽 맨 아래에 홀로 남았다`), dry.pages.note);
  assert.ok(String(dry.check ?? '').includes(`(1쪽 맨 아래에 제목 [s0/p${hn1 + 1}]`), JSON.stringify(dry.check));
  // patch 를 그대로 내면 홀로 남은 제목이 없어진다
  const dry2 = await service.agentEdit(d1, { rid: rid1, dryRun: true, dryRunId: dry.dry_run_id, patch: h[0].fix.patch }, user, AGENT);
  assert.ok(!dry2.failed, JSON.stringify(dry2.failed));
  assert.equal(dry2.pages.heads, undefined, JSON.stringify(dry2.pages.heads));
  // ② 지금 문서에 이미 있는 제목 → patch add(format)
  const d2 = store.create({ fileName: 'h2.hwpx', bytes: Buffer.from(bytesOf(flowDoc(fn))), by: user.name }).id;
  const rid2 = await take(d2);
  const dryNow = await service.agentEdit(d2, { rid: rid2, dryRun: true, ops: [{ op: 'insert', after: `s0/p${fn + 2}`, text: '가상 끝 줄' }] }, user, AGENT);
  const hn = dryNow.pages.heads;
  assert.equal(hn?.length, 1, JSON.stringify(dryNow.pages));
  assert.equal(hn[0].at, `s0/p${fn + 1}`);
  assert.deepEqual(hn[0].fix.patch?.[0]?.add, [{ op: 'format', at: `s0/p${fn + 1}`, paragraph: { pageBreakBefore: true }, reason: '쪽 끝에 홀로 남은 제목을 다음 쪽으로' }], JSON.stringify(hn[0].fix));
  // 그 patch 를 내면 홀로 남은 제목이 없어진다
  const dryNow2 = await service.agentEdit(d2, { rid: rid2, dryRun: true, dryRunId: dryNow.dry_run_id, patch: hn[0].fix.patch }, user, AGENT);
  assert.ok(!dryNow2.failed, JSON.stringify(dryNow2.failed));
  assert.equal(dryNow2.pages.heads, undefined, JSON.stringify(dryNow2.pages.heads));
  // ③ 마지막 쪽에 밀린 표 하나
  const d3 = store.create({ fileName: 't.hwpx', bytes: Buffer.from(bytesOf(tableDoc(30))), by: user.name }).id;
  const rid3 = await take(d3);
  const dry3 = await service.agentEdit(d3, { rid: rid3, dryRun: true, ops: [] }, user, AGENT);
  assert.equal(dry3.pages.last_alone?.kind, 'table', JSON.stringify(dry3.pages));
  assert.equal(dry3.pages.last_alone.at, 's0/p31');
  assert.match(dry3.pages.note, /마지막 쪽\)에는 앞 쪽에 들지 않아 통째로 넘어간 표 \[s0\/p31\] 하나만 있다/u);
});

test('서식 점검: orphan_head 는 쪽 채움 갈래·막지 않는다', () => {
  assert.equal(BLOCKING.has('orphan_head'), false);
  const res = addSparse({ items: [], counts: {}, total: 0, blocking: 0 }, [], [{ page: 3, at: 's0/p20', next: 's0/p21', text: '2. 추진 계획', fix: { op: { op: 'format', at: 's0/p20' } } }]);
  assert.equal(res.total, 1); assert.equal(res.items[0].group, 'page'); assert.equal(res.items[0].kind, 'orphan_head'); assert.equal(res.blocking, 0);
  assert.match(res.items[0].text, /3쪽 맨 아래에 제목 \[s0\/p20\] 「2\. 추진 계획」 가 홀로 남음 — 다음 글 \[s0\/p21\]은 다음 쪽/u);
  assert.match(res.items[0].fix, /format \{at:'s0\/p20', paragraph:\{pageBreakBefore:true\}\}/u);
  assert.equal(addSparse({ items: [], counts: {}, total: 0, blocking: 0 }, [], []).total, 0);
});

// [hwpx-cowork] 2026-12-19 2차 작성 평가 18번: 엔진이 머리말 안 그림을 머리말 문단 번호(0)로 내 쪽 사실표가 쪽마다 's0/p0(이어짐)'으로 잡았다 —
// 본문의 그림·도형은 제 문단이 놓인 쪽(그 문단의 첫 쪽 ~ 다음 문단의 첫 쪽)에만 있다. 그 밖의 쪽에 나온 표가 아닌 개체는 머리말·꼬리말 것
test('foreignControl: 제 문단 쪽 밖의 그림은 머리말·꼬리말 것 · 표·제 쪽의 그림·글 줄은 본문', () => {
  const firsts = [[0, 0, 1, 3, 4], [5, 6]];   // 구역 0 문단 0~4, 구역 1 문단 0~1
  const f = foreignControl(firsts);
  const img = (secIdx, paraIdx) => ({ type: 'image', secIdx, paraIdx, controlIdx: 0 });
  assert.equal(f(img(0, 0), 0), false, '문단 0 의 첫 쪽');
  assert.equal(f(img(0, 0), 5), true, '문단 0 의 쪽(0) 밖 — 머리말 그림');
  assert.equal(f(img(0, 2), 2), false, '여러 쪽에 걸친 문단(1~3쪽) 안');
  assert.equal(f(img(0, 2), 3), false, '다음 문단의 첫 쪽까지는 본문');
  assert.equal(f(img(0, 4), 4), false, '구역 끝 문단 — 다음 구역 첫 쪽까지');
  assert.equal(f(img(0, 4), 9), true);
  assert.equal(f({ type: 'table', secIdx: 0, paraIdx: 0, controlIdx: 0 }, 7), false, '표는 쪽을 넘어 나뉜다 — 세지 않는다');
  assert.equal(f({ type: 'image', secIdx: 0, paraIdx: 2, parentParaIdx: 1 }, 9), false, '칸 안 개체는 다른 길(bodyControls)');
  assert.equal(f(img(3, 0), 9), false, '모르는 구역은 그대로');
});
