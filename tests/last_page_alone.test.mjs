// [hwpx-cowork] 2026-12-25(9) 쪽 배치 알림 — 옛 tests/orphan_head_last_page.test.mjs 에서 남길 것(마지막 쪽에 밀린 표 · 머리말 그림)을 옮기고, 사용자 결정 뒤의 모습을 더했다:
//  · 쪽 맨 아래에 제목 한 줄만 있는 것은 오류가 아니다 — 영수증(pages.heads)·서식 점검·쪽 사실표(read(view='pages')) 어디에도 알리지 않는다.
//  · 쪽 나눔은 지시와 서식(기관 서식이 저장한 새 쪽)이 정한다 — 알림이 쪽 나눔을 권하지 않는다.
//  · '다음 문단과 함께'(keepWithNext) 칸은 없앴다 — 새 입력은 거절하고(받는 칸 목록), 그 판이 저장한 제안은 그 값만 빼고 반영한다. 표준서식 제목 문단은 스타일의 문단 모양 그대로다.
// 글은 모두 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { formatParagraphs, formatRange } from '../engine/formatting.js';
import { LayoutChecker, layoutChecker } from '../server/layout-check.js';
import { formatCheck } from '../server/format-check.js';
import { foreignControl, buildFacts, factsText } from '../server/mcp2/page-facts.js';
import { parseOps } from '../server/mcp2/ops.js';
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
/** 한 줄 문단 n 개 + 제목 + 긴 문단(쪽 나누기 없음) — n 을 맞추면 제목이 흐름으로 쪽 맨 아래 마지막 줄이 된다 */
function flowDoc(n, head = '1. 사업 개요') { const doc = fin(blank()); doc.insertFinalParagraphsAfter(0, 0, [...oneLiners(n), head, LONG]); return fin(doc); }
/** 한 줄 문단 n 개 + 표(3×2) — 표가 들지 않으면 다음 쪽 */
function tableDoc(n, { brk = false } = {}) {
  const doc = fin(blank()); doc.insertFinalParagraphsAfter(0, 0, oneLiners(n)); fin(doc);
  doc.insertTableAfter(0, n, { rows: [['기관', '연락처'], ['가상 기관', '000-0000'], ['가상 부서', '111-1111']] }, { author: 'x' }); fin(doc);
  if (brk) breakBefore(doc, [n + 1]);
  return doc;
}
function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-lastpage-'));
  t.after(async () => { await layoutChecker().drain(); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 } }, ai: { enabled: false } });
  const take = async (docId) => {
    const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '장을 나눠 써 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
    await service.agentTake(user, AGENT, 'sess-1', { docId, rid });
    return rid;
  };
  return { store, service, take };
}

test('작업자: 마지막 쪽에 밀린 표 하나 → lastAlone · 쪽 나누기로 시작한 마지막 쪽·글이 이어지다 끝난 마지막 쪽은 아님', { timeout: 180000 }, async () => {
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([tableDoc(30), tableDoc(30, { brk: true }), tableDoc(5), flowDoc(31)].map((d) => ({ bytes: bytesOf(d) })), { sparseBelow: 0.15, waitMs: 60000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [alone, intended, onePage, flow] = r.results;
    assert.ok(alone.pages >= 2, JSON.stringify(alone));
    assert.equal(alone.lastAlone?.kind, 'table', JSON.stringify(alone));
    assert.equal(alone.lastAlone.ref, 's0/p31'); assert.equal(alone.lastAlone.page, alone.pages - 1);
    assert.equal(intended.lastAlone, undefined, '마지막 쪽이 쪽 나누기로 시작하면(서식이 정한 새 쪽) 알리지 않는다');
    assert.equal(onePage.lastAlone, undefined);
    assert.equal(flow.lastAlone, undefined, '글이 이어지다 끝난 마지막 쪽은 알리지 않는다');
    for (const x of r.results) { assert.equal(x.heads, undefined, '쪽 맨 아래 제목은 재지 않는다'); assert.equal(x.texts, undefined); }
  } finally { await lc.stop(); }
});

test('쪽 맨 아래에 제목 한 줄만 있어도 알리지 않는다 — 영수증·서식 점검·쪽 사실표', { timeout: 180000 }, async (t) => {
  const { store, service, take } = setup(t);
  // 제목이 1쪽 맨 아래 마지막 줄이고 다음 글은 2쪽에서 시작하는 자리를 조판으로 찾는다(그 상황이 실제로 만들어졌는지 확인하고 나서 알림 없음을 본다)
  const E = await import('../vendor/rhwp/pkg/rhwp.js'); E.initSync({ module: fs.readFileSync(path.join(root, 'vendor/rhwp/pkg/rhwp_bg.wasm')) }); const { HwpDocument } = E;
  const pageOf = (bytes, i) => { const d = new HwpDocument(bytes); try { return JSON.parse(d.getPageOfPosition(0, i)).page; } finally { d.free?.(); } };
  let n = 0; for (let k = 24; k <= 40 && !n; k++) { const b = bytesOf(flowDoc(k)); if (pageOf(b, k + 1) === 0 && pageOf(b, k + 2) === 1) n = k; }
  assert.ok(n, '제목이 1쪽 끝, 다음 글이 2쪽에서 시작하는 문서가 있어야 한다');
  const d2 = store.create({ fileName: 'h2.hwpx', bytes: Buffer.from(bytesOf(flowDoc(n))), by: user.name }).id;
  const rid = await take(d2);
  const dry = await service.agentEdit(d2, { rid, dryRun: true, ops: [{ op: 'insert', after: `s0/p${n + 2}`, text: '가상 끝 줄' }] }, user, AGENT);
  assert.ok(!dry.failed, JSON.stringify(dry.failed)); assert.equal(dry.pages.all_applied, 2, JSON.stringify(dry.pages));
  assert.equal(dry.pages.heads, undefined);
  assert.ok(!/홀로|제목이 쪽/.test(JSON.stringify({ note: dry.pages.note, check: dry.check, notes: dry.notes })), JSON.stringify([dry.pages.note, dry.check, dry.notes]));
  // 쪽 사실표: 그 쪽에 ⚠ 가 없다
  const { rawFacts } = await import('../server/mcp2/page-facts.js');
  const bytes = bytesOf(flowDoc(n)); const d = new HwpDocument(bytes); let raw; try { raw = rawFacts(d); } finally { d.free?.(); }
  assert.equal('heads' in raw, false);
  const text = factsText(buildFacts(raw, new HwpxDoc(containerFromBytesSync(bytes))));
  assert.ok(!/홀로/.test(text), text);
});

test('영수증: 마지막 쪽 표 last_alone 은 전처럼 사실 한 줄', { timeout: 180000 }, async (t) => {
  const { store, service, take } = setup(t);
  const d3 = store.create({ fileName: 't.hwpx', bytes: Buffer.from(bytesOf(tableDoc(30))), by: user.name }).id;
  const rid3 = await take(d3);
  const dry3 = await service.agentEdit(d3, { rid: rid3, dryRun: true, ops: [] }, user, AGENT);
  assert.equal(dry3.pages.last_alone?.kind, 'table', JSON.stringify(dry3.pages));
  assert.equal(dry3.pages.last_alone.at, 's0/p31');
  assert.match(dry3.pages.note, /마지막 쪽\)에는 앞 쪽에 들지 않아 통째로 넘어간 표 \[s0\/p31\] 하나만 있다/u);
});

test("'다음 문단과 함께' 칸은 없다 — 새 입력은 거절, 옛 판이 저장한 제안은 그 값만 빼고 반영, 표준서식 제목은 스타일 그대로", { timeout: 120000 }, async (t) => {
  const bad = parseOps([{ op: 'format', at: 's0/p1', paragraph: { keepWithNext: true } }, { op: 'insert', after: 's0/p0', paragraphs: [{ text: '가', format: { paragraph: { keepWithNext: true } } }] }]);
  assert.equal(bad.ok.length, 0); assert.equal(bad.errors.length, 2);
  assert.match(bad.errors[0].error, /받는 키: .*pageBreakBefore/); assert.ok(!/받는 키: [^\n]*keepWithNext/.test(bad.errors[0].error), bad.errors[0].error);
  // 옛 제안의 꼴
  const doc = fin(blank()); doc.insertFinalParagraphsAfter(0, 0, ['가상 제목', '가상 본문']); fin(doc);
  const paraPr = (i) => /paraPrIDRef="(\d+)"/.exec(doc.sections[0].xml.slice(doc.sections[0].bodyParas[i].start))[1];
  const was = paraPr(1);
  formatRange(doc, 's0/p1', { start: 0, end: 5, paragraph: { keepWithNext: true } });
  assert.equal(paraPr(1), was, '그 값만 든 제안은 문단 모양을 바꾸지 않는다');
  formatRange(doc, 's0/p1', { start: 0, end: 5, paragraph: { keepWithNext: true, align: 'CENTER' } });
  const block = doc.header.block('paraPr', paraPr(1)); assert.match(block, /horizontal="CENTER"/); assert.match(block, /keepWithNext="0"/);
  assert.throws(() => formatRange(doc, 's0/p1', { start: 0, end: 5, paragraph: {} }), /적용할 서식이 없습니다/);
  // 그 값만 든 저장된 제안(한 문단 · 범위 · 다른 op 와 한 묶음)도 오류 없이 반영된다 — 바꿀 것이 없는 반영
  { const { store, service, take } = setup(t); const d = fin(blank()); d.insertFinalParagraphsAfter(0, 0, ['가 문단', '나 문단', '다 문단']); fin(d);
    const id = store.create({ fileName: 'old.hwpx', bytes: Buffer.from(bytesOf(d)), by: user.name }).id; const rid = await take(id);
    const r = await service.agentEdit(id, { rid, ops: [{ op: 'format', at: 's0/p1', paragraph: { align: 'CENTER' } }, { op: 'format', at: 's0/p2..p3', paragraph: { align: 'RIGHT' } }, { op: 'format', at: 's0/p1..p3', char: { bold: true } }] }, user, AGENT); assert.ok(!r.failed, JSON.stringify(r.failed));
    const swap = (o) => { if (!o || typeof o !== 'object') return; for (const [k, v] of Object.entries(o)) { if (k === 'paragraph' && v?.align) o[k] = { keepWithNext: true }; else swap(v); } };   // 12-25 17:07 판이 저장한 꼴로 바꿔 놓는다(정렬 → 그 값만)
    { const meta = store.readMeta(id); for (const p of meta.proposals) swap(p); store.saveMeta(meta); }
    for (const p of store.readMeta(id).proposals.filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) await service.applyProposal(id, p.pid, user);
    assert.ok(store.readMeta(id).proposals.every((p) => p.status === 'applied'), JSON.stringify(store.readMeta(id).proposals.map((p) => p.status))); const x = await store.doc(id); assert.equal(x.inspectFormatting('s0/p2').runs[0].char.bold, true, '같은 묶음의 다른 op 는 그대로'); assert.equal(x.inspectFormatting('s0/p1').paragraph.align, 'JUSTIFY');
    for (const p of store.readMeta(id).proposals.sort((a, b) => b.pid - a.pid)) await service.undoProposal(id, p.pid, user); assert.equal((await store.doc(id)).inspectFormatting('s0/p2').runs[0].char.bold, false, '되돌리기도 오류 없이'); }
  // 표준서식 장·절 제목을 입힌 문단 = 스타일이 정한 문단 모양 그대로(서버가 덧붙이지 않는다)
  const { store, service, take } = setup(t);
  const id = store.create({ fileName: 's.hwpx', bytes: fs.readFileSync(BLANK), by: user.name }).id; const rid = await take(id);
  const r = await service.agentEdit(id, { rid, ops: [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '1. 서론', style: '&본문 1.' }, { text: '1) 절', style: '&본문1)' }] }] }, user, AGENT);
  assert.ok(!r.failed?.length, JSON.stringify(r.failed)); for (const p of store.readMeta(id).proposals.filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) await service.applyProposal(id, p.pid, user);
  const out = await store.doc(id); const styles = new Map([...out.header.xml.matchAll(/<hh:style\b[^>]*>/g)].map((m) => [/\bid="(\d+)"/.exec(m[0])[1], { name: /\bname="([^"]*)"/.exec(m[0])[1].replace(/&amp;/g, '&'), para: /paraPrIDRef="(\d+)"/.exec(m[0])[1] }]));
  const got = out.sections[0].bodyParas.map((p) => out.sections[0].xml.slice(p.start, out.sections[0].xml.indexOf('>', p.start))).map((tag) => ({ s: styles.get(/styleIDRef="(\d+)"/.exec(tag)[1]), para: /paraPrIDRef="(\d+)"/.exec(tag)[1] })).filter((x) => /^&본문( 1\.|1\))$/.test(x.s.name));
  assert.deepEqual(got.map((x) => x.s.name), ['&본문 1.', '&본문1)']); for (const x of got) assert.equal(x.para, x.s.para, `${x.s.name} — 스타일의 문단 모양`);
  assert.deepEqual(formatCheck(out, {}).items.filter((x) => x.kind === 'style_override'), []);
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
