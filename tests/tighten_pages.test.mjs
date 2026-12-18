// [hwpx-cowork] 2026-12-10 쪽 맞추기(사용자 지시) — 모델을 부르지 않는다.
//  ① 자동 번호의 글자 모양: read(view='format')의 numbers·numberNote, 문단 전체 서식(스타일·글자 모양)은 번호 run 까지 바꾼다(되돌리기도)
//  ② 조이기 엔진(engine/formatting.js tightenParagraphs — 같은 날 2차 사양): 기준 = 문단 스타일 값, 줄 간격 −30%p 까지 5%p, 장평·자간 −10%까지 — 넓히지 않고 빈 문단은 그대로
//  ③ 계획기·분석(server/tighten-plan.js + server/layout-worker.js tightenAnalysis): 위험 점수(줄 간격 5%p = 1/6, 장평·자간 1% = 0.1)가 가장 작은 문단별 조합, 여유 먼저, 쪽 넘김·끝 빈 문단, 줄일 양
//  ④ MCP: read(view='tighten') → edit {op:'tighten'} → 반영하면 쪽이 준다. 영수증 pages.used·마지막 쪽이 적을 때 알림
//   node --test tests/tighten_pages.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { automaticNumberRuns, tightenParagraphs, tightenParaInfo, condensedValues, condenseState, isEmptyParagraph, tightenLineMin, TIGHTEN_LIMITS } from '../engine/formatting.js';
import { tightenRefs, editPageLayout } from '../engine/page-layout.js';
import { numberNote } from '../server/automatic-number-context.js';
import { layoutChecker } from '../server/layout-check.js';
import { planTighten, unitsAt, solvePlan, paraOptions, pushRuns, groupPicks, TIGHTEN_GUIDE, riskAmount, RISK_PER_HU } from '../server/tighten-plan.js';
import { parseOps, opsBrief } from '../server/mcp2/ops.js';
import { formatCheck } from '../server/format-check.js';
import { tightenedOnly } from '../engine/formatting.js';
import { activityItem } from '../server/activity.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const RESULT = path.join(root, 'tutorial', '결과보고서.hwpx');                 // 표 캡션에 자동 번호(글과 같은 run)
const REPORT = path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx');   // 표준서식(줄 간격 170%) · 표 s1/p17#t0
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');             // 바탕글 180%
const open = (file) => new HwpxDoc(containerFromBytesSync(fs.readFileSync(file)));
const LINE = '쪽 맞추기 시험 문단입니다. 글은 그대로 두고 줄 간격과 장평을 줄여 마지막 쪽을 앞으로 당길 수 있는지 봅니다.';
// 바탕글 문단 n개(두 줄씩) — 34개면 3쪽(마지막 쪽 두세 줄)
function synth(n, tail = 0) {
  const d = open(BLANK);
  d.insertFinalParagraphsAfter(0, 0, [...Array.from({ length: n }, (_, i) => `${i + 1}. ${LINE}`), ...Array(tail).fill('')]);
  return docBytesSync(d);
}
const charIdsOf = (doc, ref) => { const f = doc.inspectFormatting(ref); return [...f.runs.map((r) => r.charPrId), ...(f.numbers || []).map((x) => x.charPrId)]; };

test('① 자동 번호: format 보기에 번호 글자 모양, 문단 전체 서식은 번호까지(부분 서식은 번호 그대로), 되돌리면 원래대로', () => {
  const doc = open(RESULT);
  const cap = doc.tables().find((t) => t.caption?.text.includes('영역별 만족도')).caption.ref;
  const before = doc.inspectFormatting(cap);
  assert.equal(before.numbers?.length, 1, '번호 하나'); assert.equal(before.numbers[0].offset, 3);
  const n0 = before.numbers[0].charPrId;
  assert.equal(automaticNumberRuns(doc.resolve(cap).p).length, 1);
  // 부분 서식(번호를 품지 않음 — 0..2) → 번호 그대로
  const len = doc.text(cap).length;
  const part = doc.formatRange(cap, { start: 0, end: 2, char: { bold: true } });
  assert.equal(doc.inspectFormatting(cap).numbers[0].charPrId, n0, '번호 밖 부분 서식은 번호를 바꾸지 않는다');
  doc.undoFormatting(part.undo);
  // 문단 전체 서식 → 번호도 같은 모양으로
  const whole = doc.formatRange(cap, { start: 0, end: len, char: { sizePt: 14 } });
  const after = doc.inspectFormatting(cap);
  assert.notEqual(after.numbers[0].charPrId, n0);
  assert.ok(after.runs.every((r) => r.charPrId === after.numbers[0].charPrId), '번호와 글이 같은 모양');
  doc.undoFormatting(whole.undo);
  assert.deepEqual(doc.inspectFormatting(cap).numbers, before.numbers, '되돌리면 번호 모양도 원래대로');
  // 여러 문단 서식(formatParagraphs — 스타일 입히기 길)도 번호까지
  doc.formatParagraphs([cap], { char: { sizePt: 12 } });
  const multi = doc.inspectFormatting(cap);
  assert.equal(multi.numbers[0].charPrId, multi.runs[0].charPrId);
});

test('① numberNote: 번호 모양이 글의 주된 모양과 다를 때만 한 줄', () => {
  const doc = open(RESULT);
  const cap = doc.tables().find((t) => t.caption?.text.includes('영역별 만족도')).caption.ref;
  const ids = () => { const f = doc.inspectFormatting(cap); return { runs: f.runs, numbers: f.numbers }; };
  assert.deepEqual(numberNote(doc, ids()), {}, '같으면 싣지 않는다');
  const len = doc.text(cap).length;
  doc.formatRange(cap, { start: 4, end: len, char: { sizePt: 13, bold: true } });   // 번호(자리 3) 뒤 제목만
  const note = numberNote(doc, ids()).numberNote;
  assert.match(note, /^자동 번호의 글자 모양\(\d+: .*\)이 글의 주된 모양\(.*\)과 다르다/);
  assert.match(note, /문단 전체에 주는 format\(style·char\)은 번호까지 함께 바꾼다/);
});

test('② 조이기 엔진: 기준 = 스타일 값, 하한 −30%p(100% 아래로는 내리지 않음), 넓히지 않기·되풀이, 빈 문단·좁게 정한 문단은 그대로', () => {
  const doc = new HwpxDoc(containerFromBytesSync(synth(6)));
  const info = tightenParaInfo(doc, 's0/p1');
  assert.deepEqual({ style: info.style, type: info.type, cur: info.cur, base: info.base, min: info.min, cond: info.cond }, { style: '바탕글', type: 'PERCENT', cur: 180, base: 180, min: 150, cond: 100 });
  assert.deepEqual([tightenLineMin(180), tightenLineMin(170), tightenLineMin(120), tightenLineMin(90)], [150, 140, 100, 90]);
  assert.equal(TIGHTEN_LIMITS.condenseMin, 90); assert.equal(TIGHTEN_LIMITS.lineDownMax, 30);
  // 빈 문단(s0/p0 — 틀의 첫 문단)은 바꾸지 않는다
  assert.equal(isEmptyParagraph(doc.resolve('s0/p0').p), true); assert.equal(isEmptyParagraph(doc.resolve('s0/p1').p), false);
  assert.equal(tightenParaInfo(doc, 's0/p0').empty, true);
  const refs = doc.sections[0].bodyParas.map((_, i) => `s0/p${i}`);
  const out = tightenParagraphs(doc, refs, { lineDown: 10, condense: 95 });
  assert.equal(out.total, refs.length); assert.equal(out.empty, 1); assert.equal(out.changed, refs.length - 1, '빈 문단만 그대로');
  assert.equal(tightenParaInfo(doc, 's0/p0').cur, 180, '빈 문단의 줄 간격은 그대로');
  const pInfo = tightenParaInfo(doc, 's0/p1');
  assert.equal(pInfo.cur, 170); assert.equal(pInfo.base, 180, '기준은 스타일 값 그대로'); assert.equal(pInfo.cond, 95, '지금 조임 단계');
  // 장평·자간: 스타일 장평 100·자간 0 → 95·−5(머리의 글자 모양 XML)
  const cid = doc.inspectFormatting('s0/p1').runs[0].charPrId;
  const cxml = new RegExp(`<hh:charPr id="${cid}"[\\s\\S]*?</hh:charPr>`).exec(doc.header.xml)[0];
  assert.match(cxml, /<hh:ratio hangul="95"/); assert.match(cxml, /<hh:spacing hangul="-5"/);
  // 넓히지 않는다: 더 약한 조이기(−5%p·99)는 이미 조인 문단을 그대로 둔다
  const ids1 = { pp: doc.inspectFormatting('s0/p1').paraPrId, ch: charIdsOf(doc, 's0/p1') };
  const weak = tightenParagraphs(doc, ['s0/p1'], { lineDown: 5, condense: 99 });
  assert.equal(weak.changed, 0); assert.equal(doc.inspectFormatting('s0/p1').paraPrId, ids1.pp); assert.deepEqual(charIdsOf(doc, 's0/p1'), ids1.ch);
  assert.equal(tightenParagraphs(doc, ['s0/p1'], { line: 175 }).changed, 0, '목표 %가 지금보다 넓으면 그대로');
  // 하한에서 멈춤, 되풀이해도 스타일 값 −30%p 아래로는 가지 않는다
  const floor = tightenParagraphs(doc, ['s0/p1'], { lineDown: 60 });
  assert.equal(floor.clamped, 1); assert.equal(tightenParaInfo(doc, 's0/p1').cur, 150);
  tightenParagraphs(doc, ['s0/p1'], { lineDown: 30, condense: 90 }); tightenParagraphs(doc, ['s0/p1'], { lineDown: 30, condense: 90 });
  assert.equal(tightenParaInfo(doc, 's0/p1').cur, 150); assert.equal(tightenParaInfo(doc, 's0/p1').cond, 90);
  // 좁게 따로 정한 문단(0% 등 — 작업 기록 메모 문단꼴)은 그대로
  doc.formatRange('s0/p2', { start: 0, end: doc.text('s0/p2').length, paragraph: { lineSpacing: { type: 'PERCENT', value: 50 } } });
  assert.equal(tightenParaInfo(doc, 's0/p2').fixed, true);
  tightenParagraphs(doc, ['s0/p2'], { lineDown: 30 }); assert.equal(tightenParaInfo(doc, 's0/p2').cur, 50);
  // 인자 검사
  assert.throws(() => tightenParagraphs(doc, refs, {}), /하나가 필요합니다/);
  assert.throws(() => tightenParagraphs(doc, refs, { condense: 89 }), /90~100/);
  assert.throws(() => tightenParagraphs(doc, refs, { line: 150, lineDown: 5 }), /하나로 줍니다/);
});

test('② 장평·자간 셈: 스타일 비례(장평 200 → 180·자간 −20%p), 이미 좁은 값은 넓히지 않음, 조임 단계', () => {
  const xml = (r, s) => `<hh:charPr id="9"><hh:ratio hangul="${r}" latin="${r}" hanja="${r}" japanese="${r}" other="${r}" symbol="${r}" user="${r}"/><hh:spacing hangul="${s}" latin="${s}" hanja="${s}" japanese="${s}" other="${s}" symbol="${s}" user="${s}"/></hh:charPr>`;
  const a = condensedValues(xml(200, 0), xml(200, 0), 90); assert.equal(a.ratio.hangul, 180); assert.equal(a.spacing.hangul, -20);
  const b = condensedValues(xml(100, -3), xml(100, -3), 95); assert.equal(b.ratio.latin, 95); assert.equal(b.spacing.latin, -8);
  assert.equal(condensedValues(xml(85, -12), xml(100, 0), 95), null, '이미 하한 밑이면 그대로');
  assert.equal(condensedValues(xml(100, 0), xml(100, 0), 100), null, '100 은 스타일 그대로');
  // 운영 문서 평가의 사례: 장평 90·자간 −10(스타일 100·−3)을 91 로 조이면 넓혀졌다 — 이제 장평 90 그대로, 자간만 −12
  const c = condensedValues(xml(90, -10), xml(100, -3), 91); assert.equal(c.ratio.hangul, 90); assert.equal(c.spacing.hangul, -12);
  assert.equal(condensedValues(xml(92, -8), xml(100, 0), 95), null, '목표보다 이미 좁으면 그대로');
  assert.equal(condenseState(xml(92, -8), xml(100, 0)), 92); assert.equal(condenseState(xml(90, -10), xml(100, -3)), 93, '덜 조인 쪽(자간)');
  assert.equal(condenseState(xml(100, -3), xml(100, -3)), 100);
});

test('② 대상: 범위·구역의 문단이 품은 표의 칸·캡션 문단도 함께(tightenRefs)', () => {
  const doc = open(REPORT);
  const t = doc.tables({ captionParagraphs: true }).find((x) => x.key === 's1/p17#t0');
  const refs = new Set(tightenRefs(doc, ['s1/p15..p19']));
  assert.ok(refs.has('s1/p17'));
  for (const r of t.cells.flatMap((c) => c.refs)) assert.ok(refs.has(r), `칸 문단 ${r}`);
  for (const p of t.caption?.paragraphs || []) assert.ok(refs.has(p.ref), `캡션 ${p.ref}`);
  assert.ok(!tightenRefs(doc, ['s1/p15']).some((r) => r.includes('/n')), '표가 없는 문단만이면 칸 없음');
  // 구조 op(restyle {tighten})로 반영하면 글은 그대로
  const text = doc.paragraphs({ view: 'final', nested: true }).map((p) => p.text).join('\n');
  const res = editPageLayout(doc, [{ op: 'restyle', at: ['s1/p15..p19'], tighten: { lineDown: 10, condense: 95 } }]);
  assert.match(res.labels[0], /^쪽 맞추기 조이기 \d+문단\(줄 간격 스타일 값 −10%p·장평·자간 95 — 바뀐 문단 \d+/);
  assert.equal(doc.paragraphs({ view: 'final', nested: true }).map((p) => p.text).join('\n'), text);
});

test('② 서식 점검: 허용 범위 안의 조이기는 스타일과 다르게 덧준 서식(style_override)으로 세지 않는다 — 범위 밖은 센다', () => {
  const overrides = (doc) => formatCheck(doc, {}).items.filter((x) => x.kind === 'style_override').reduce((n, x) => n + x.count, 0);
  const doc = open(REPORT); const base = overrides(doc);
  const refs = tightenRefs(doc, ['*']);
  tightenParagraphs(doc, refs, { lineDown: 20, condense: 90 });
  assert.equal(overrides(doc), base);
  const pp = doc.inspectFormatting('s1/p20').paraPrId; const st = doc.formattingCatalog().styles.find((x) => x.id === doc.inspectFormatting('s1/p20').styleId);
  assert.equal(tightenedOnly(doc.header, 'paraPr', pp, st.paraPrId), true);
  // 범위 밖(줄 간격 100%)은 센다
  const far = open(REPORT);
  far.formatParagraphs(far.sections[1].bodyParas.map((_, i) => `s1/p${i}`), { paragraph: { lineSpacing: { type: 'PERCENT', value: 100 } } });
  assert.ok(overrides(far) > base);
});

test('③ 계획기: 위험 점수 차례(줄 간격 5%p 1/6 < 장평·자간 2% 0.2, 1% 0.1 이 먼저), 같으면 고르게, 넓히는 값은 내지 않음', () => {
  const steps = [90, 91, 92, 93, 94, 95, 96, 97, 98, 99, 100];
  // 두 줄 문단(지금 160, 스타일 180 — 하한 150): 줄 간격은 155·150 만(넓히는 165~175 없음)
  const p = { ref: 's0/p1', lines: 2, lineH: 14.7, info: { type: 'PERCENT', cur: 160, base: 180, min: 150, cond: 100 }, at: { 97: 1 } };
  const opts = paraOptions(p, steps);
  assert.ok(opts.every((o) => !o.k || (o.v < 160 && o.v >= 150)), JSON.stringify(opts.map((o) => o.v)));
  const l1 = opts.find((o) => o.v === 155 && o.t === 100); assert.ok(Math.abs(l1.rl - 1 / 6) < 1e-9);
  // 줄 간격 5%p(위험 0.167)와 장평·자간 2%(0.2)가 같은 높이를 줄이면 줄 간격
  const unit = (ref, options) => ({ ref, lines: 2, cur: 160, cond: 100, options });
  const o = (k, v, t, saving, rl, rc, cost) => ({ k, v, t, n: 2, saving, rl, rc, cost });
  const A = [o(25, 155, 100, 10, 1 / 6, 0, 100 * 1000 + 1), o(0, null, 98, 10, 0, 0.2, 120 * 1000 + 4)].sort((x, y) => x.cost - y.cost);
  const pickA = solvePlan([unit('s0/p1', A)], 10).picks[0]; assert.equal(pickA.v, 155); assert.equal(pickA.t, 100);
  // 장평·자간 1%(0.1)로 되면 그것이 먼저
  const B = [o(25, 155, 100, 10, 1 / 6, 0, 100 * 1000 + 1), o(0, null, 99, 10, 0, 0.1, 60 * 1000 + 1)];
  assert.equal(solvePlan([unit('s0/p1', B)], 10).picks[0].t, 99);
  // 허용 범위로 닿지 않으면 안이 없다
  assert.equal(solvePlan([unit('s0/p1', A)], 30), null);
  // 같은 문단 여럿: 위험 합이 같으면 고르게(한 문단에 몰지 않는다)
  const even = Array.from({ length: 4 }, (_, i) => ({ ref: `s0/p${i}`, lines: 2, cur: 180, cond: 100, options: paraOptions({ ref: `s0/p${i}`, lines: 2, lineH: 14.7, info: { type: 'PERCENT', cur: 180, base: 180, min: 150, cond: 100 }, at: {} }, [100]) }));
  const sol = solvePlan(even, 4 * 2 * 14.7 * 0.1 - 0.5);   // 문단마다 10%p 쯤
  assert.deepEqual(sol.picks.map((x) => x.v), [170, 170, 170, 170]);
  // 묶어 보이기: 같은 바꿈끼리
  assert.equal(groupPicks(sol.picks).length, 1);
  assert.deepEqual(unitsAt(['s0/p1', 's0/p2', 's0/p3', 's0/p7', 's1/p0']), ['s0/p1..p3', 's0/p7', 's1/p0']);
  assert.deepEqual(unitsAt(['s0/p1', 's0/p3', 's0/p7'], new Set(['s0/p2', 's0/p4', 's0/p5', 's0/p6'])), ['s0/p1..p7'], '사이의 빈 문단(조이지 않음)은 건너 잇는다');
});

// [hwpx-cowork] 2026-12-11 위험량(사용자 지시 — '20줄 문단 하나를 −5% 와 1줄 문단 20개를 −5% 는 각각 몇 점인가, HU 를 곱해 정량 평가')
test('③ 위험량 = 걸음 위험 × 바뀌는 높이(HU) ÷ 1,000 — 20줄 문단 하나와 1줄 문단 20개의 −5%p 는 같다(예전 셈 0.17 대 3.33), 계획은 긴 문단에 몰지 않는다', () => {
  assert.equal(RISK_PER_HU, 1000);
  const lineH = 1100 / 75;   // 바탕글 11pt = 1,100 HU — 180% 면 줄 피치 1,980 HU
  const info = { type: 'PERCENT', cur: 180, base: 180, min: 150, cond: 100 };
  const big = paraOptions({ ref: 's0/p0', lines: 20, lineH, info, at: { 95: 19 } }, [95, 100]);
  const one = paraOptions({ ref: 's0/p1', lines: 1, lineH, info, at: {} }, [95, 100]);
  const l5 = (opts) => opts.find((o) => o.k === 5 && o.t === 100);
  assert.equal(l5(big).h, 39600); assert.equal(l5(one).h, 1980);
  // 예전(걸음 위험 — 문단마다 1/6, 높이와 무관): 0.17 대 20 × 0.17 = 3.33
  assert.ok(Math.abs(l5(big).step - 1 / 6) < 1e-9); assert.ok(Math.abs(20 * l5(one).step - 20 / 6) < 1e-9);
  // 새(위험량): 1/6 × 39,600 HU ÷ 1,000 = 6.6 — 둘 다
  assert.ok(Math.abs(l5(big).risk - 6.6) < 1e-9); assert.ok(Math.abs(20 * l5(one).risk - 6.6) < 1e-9);
  // 장평·자간 −5%(걸음 위험 0.5): 예전 0.5 대 10, 새 19.8 대 19.8
  assert.ok(Math.abs(riskAmount(0.5, 39600) - 19.8) < 1e-9);   // (20줄 문단의 장평 95 조합은 줄 간격 −10%p 보다 덜 줄이고 위험량이 커서 파레토에서 빠진다)
  assert.equal(big.find((o) => o.k === 0 && o.t === 95), undefined);
  assert.ok(Math.abs(20 * riskAmount(0.5, 1980) - 19.8) < 1e-9);
  // 계획: 없앨 높이 20px(1,500 HU). 예전 비용(걸음 위험만)이면 20줄 문단 하나 −10%p(0.33 — 29.3px 줄임)가 가장 쌌다.
  // 위험량으로는 줄 간격 한 걸음의 위험량이 줄이는 높이에 비례하므로 넘치게 줄이는 몰기(29.3px)보다 덜 넘치는 나눔이 싸다
  const two = (i) => ({ ref: `s0/p${i}`, lines: 2, cur: 180, cond: 100, options: paraOptions({ ref: `s0/p${i}`, lines: 2, lineH, info, at: {} }, [100]) });
  const units = [{ ref: 's0/p0', lines: 20, cur: 180, cond: 100, options: big }, ...Array.from({ length: 14 }, (_, i) => two(i + 1))];
  const sol = solvePlan(units, 20);
  assert.ok(sol && sol.saving >= 20, JSON.stringify(sol));
  assert.ok(!sol.picks.some((x) => x.ref === 's0/p0' && x.k >= 10), JSON.stringify(sol.picks.map((x) => [x.ref, x.k, x.t])));
  assert.ok(sol.risk < riskAmount(2 / 6, 39600), `${sol.risk} < 13.2(예전 고름의 위험량)`);
  assert.ok(sol.picks.every((x) => x.h > 0 && Math.abs(x.risk - riskAmount(x.step, x.h)) < 1e-9));
});

test('③ 계획기: 쪽 넘김 빈 문단은 덩이를 나누고, 끝 빈 문단은 따로 센다', () => {
  const pi = (body, used) => ({ sec: 0, body, used });
  const para = (ref, page, extra = {}) => ({ ref, inScope: true, page, end: page, lines: 1, lineH: 14.7, info: { type: 'PERCENT', cur: 160, base: 160, min: 130, cond: 100 }, at: {}, ...extra });
  const empty = (ref, page, y0) => para(ref, page, { y0, info: { type: 'PERCENT', cur: 160, base: 160, min: 130, cond: 100, empty: true } });
  // 1쪽: 글 p0~p1 뒤 빈 문단 p2~p4(쪽 끝까지) → 2쪽 첫머리 p5 — 빈 문단이 없었다면 p5 첫 줄이 1쪽에 들어갔다
  const data = { pages: 3, lastFill: 0.1, starts: [0], pageInfo: [pi(800, 790), pi(800, 790), pi(800, 80)], steps: [], tables: [],
    paras: [para('s0/p0', 0, { y0: 0 }), para('s0/p1', 0, { y0: 30 }), empty('s0/p2', 0, 700), empty('s0/p3', 0, 730), empty('s0/p4', 0, 760),
      para('s0/p5', 1, { y0: 0, lines: 30 }), para('s0/p6', 2, { y0: 0, lines: 2 }), empty('s0/p7', 2, 50)] };
  const pushes = pushRuns(data);
  assert.deepEqual(pushes.map((x) => [x.page, x.refs, x.next]), [[0, ['s0/p2', 's0/p3', 's0/p4'], 's0/p5']]);
  const plan = planTighten(data);
  assert.deepEqual(plan.blocks.map((b) => [b.from, b.to, !!b.push]), [[1, 1, true], [2, 3, false]]);
  assert.equal(plan.target.from, 2); assert.equal(plan.target.to, 3);
  assert.deepEqual(plan.trailing.refs, ['s0/p7']); assert.equal(plan.trailing.h_px, 30);
  assert.ok(plan.skip.includes('s0/p7'));
  // 빈 문단 하나는 쪽 넘김으로 보지 않는다
  const one = { ...data, paras: data.paras.filter((x) => x.ref !== 's0/p2' && x.ref !== 's0/p3') };
  assert.equal(pushRuns(one).length, 0);
});

test('③ 분석: 쪽을 없앨 높이(HU·줄)·여유 먼저·조판으로 확인한 안·ops', async () => {
  const r = await layoutChecker().tighten({ bytes: synth(34), budgetMs: 12000 }, { timeoutMs: 40000 });
  assert.ok(r.ok, JSON.stringify(r));
  const d = r.data;
  assert.equal(d.pages, 3); assert.ok(d.used > 2 && d.used < 2.2, `쓴 분량 ${d.used}`);
  assert.ok(d.target.last_px > 5 && d.target.pitch_px > 20 && d.target.pitch_px < 30, JSON.stringify(d.target));
  assert.ok(d.chosen && d.chosen.pages === 2, JSON.stringify(d.verified));
  assert.ok(Number.isInteger(d.chosen.room_hu) && d.chosen.room_hu > 100, `여유(새 마지막 쪽 끝에 100 HU 넘게 남김 — '거의 찼다' 알림 문턱)를 먼저 — ${JSON.stringify(d.chosen)}`);
  // 여유 목표 = 쪽 없애기 + 100 HU + 1px(4차 — HU 로 견줌)
  assert.ok(Math.abs(d.marginNeed - d.need - (100 / 75 + 1)) < 1e-6, JSON.stringify([d.need, d.marginNeed]));
  assert.ok(Array.isArray(d.op) && d.op.every((o) => o.op === 'tighten' && o.at.length && o.line_down % 5 === 0 && o.line_down <= 30), JSON.stringify(d.op));
  // 같은 스타일 문단은 고르게(한 걸음 안)
  const vs = new Set(d.chosen.picks.map((x) => x.v)); assert.ok(Math.max(...vs) - Math.min(...vs) <= 5, JSON.stringify([...vs]));
  assert.match(d.text, /^쪽: 3쪽 · 쓴 분량 2\.\d\d쪽/);
  assert.match(d.text, /1줄 ≈ [\d,]+ HU/);
  assert.match(d.text, /없앨 높이: 쪽을 없애려면 [\d,]+ HU\([\d.]+줄\) · 여유\(새 마지막 쪽 끝에 100 HU 넘게 남김\)까지 [\d,]+ HU · 허용 범위를 다 쓰면/);
  assert.match(d.text, /고른 안\(조판으로 확인 — 여유까지\(끝에 100 HU 넘게 남음\)\): 3쪽이 없어진다 → 2쪽, 그 덩이 마지막 쪽 \d+%\(끝에 [\d,]+ HU 남음\)/);
  assert.equal(d.plans.mid, undefined, '둘째 목표(95%)는 없앴다');
  assert.match(d.text, /ops: \[\{"op":"tighten","at":\["s0\/p\d+\.\.p\d+"\]/);
  // 정한 양: 2줄
  const a = (await layoutChecker().tighten({ bytes: synth(34), amount: { lines: 2 }, budgetMs: 12000 }, { timeoutMs: 40000 })).data;
  assert.ok(a.chosen && a.chosen.saved_px >= 2 * a.target.pitch_px - a.target.pitch_px * 0.5, JSON.stringify(a.verified));
  assert.match(a.text, /줄일 양 2줄 = [\d,]+ HU: 고른 안\(조판으로 확인\) — 줄어든 높이 [\d,]+ HU/);
  // 덩이: 쪽 나누기 뒤 한 쪽 덩이는 조일 곳이 없다 — 여러 쪽 덩이(1~2쪽)가 대상
  const raw = (await layoutChecker().tighten({ bytes: synth(34), measureOnly: true, steps: [95], budgetMs: 6000 }, { timeoutMs: 30000 })).data;
  const plan = planTighten({ ...raw, starts: [0, 2] });
  assert.equal(plan.blocks.length, 2); assert.equal(plan.target.from, 1); assert.equal(plan.target.to, 2);
});

test('③ 분석: 끝 빈 문단은 조이지 않고 따로 센다', async () => {
  const d = (await layoutChecker().tighten({ bytes: synth(34, 4), budgetMs: 12000 }, { timeoutMs: 40000 })).data;
  assert.equal(d.trailing.refs.length, 4); assert.ok(d.trailing.h_px > 0);
  assert.match(d.text, /= 글 [\d,]+ HU \+ 끝 빈 문단 4개 [\d,]+ HU\(빈 문단은 조이기가 바꾸지 않는다\)/);
  assert.match(d.text, /끝 빈 문단 4개\(s0\/p35~p38\) — 뒤에 글이 없다\. 지시가 빈 문단 정리를 허락할 때만/);
  const empties = new Set(d.trailing.refs);
  assert.ok(d.chosen.picks.every((x) => !empties.has(x.ref)), '빈 문단은 안에 들지 않는다');
});

test('③ 분석: 허용 범위를 다 써도 모자라면 모자란 HU 만 알리고 안을 내지 않는다', async () => {
  const r = await layoutChecker().tighten({ bytes: synth(40), budgetMs: 12000 }, { timeoutMs: 40000 });
  assert.ok(r.ok, JSON.stringify(r));
  const d = r.data;
  if (d.chosen) return;   // 조판이 바뀌어 이 분량도 들어가면(어림 밖) 이 사례는 볼 것이 없다
  assert.equal(d.op, null);
  assert.match(d.text, /허용 범위를 다 써도 [\d,]+ HU 모자라다 — 조이기로는 이 덩이의 쪽이 줄지 않는다|확인한 안 .* 남음 — 허용 범위 안의 조이기만으로는/);
});

test('④ op 꼴·안내·작업 기록', () => {
  const bad = (op) => parseOps([op], { surface: 'v3' }).errors.map((e) => e.error).join(' ');
  assert.equal(parseOps([{ op: 'tighten', at: '*', line_down: 10, condense: 95 }], { surface: 'v3' }).errors.length, 0);
  assert.match(bad({ op: 'tighten', at: '*', condense: 80 }), /condense/);
  assert.match(opsBrief('v3'), /\{op:'tighten', at, line_down\?\|line\?, condense\?:90~100, reason\?\}/);
  assert.match(TIGHTEN_GUIDE, /스타일 값 −30%p 까지 5%p 걸음/); assert.match(TIGHTEN_GUIDE, /위험 점수: 줄 간격 5%p = 1\/6/);
  assert.equal(activityItem('edit', { ops: [{ op: 'tighten' }] }).label, '쪽 맞추기 조이기');
  assert.equal(activityItem('read', { view: 'tighten' }).label, '쪽 맞추기 분석');
});

test('④ MCP: read(view=tighten) → edit tighten → 반영하면 3쪽 → 2쪽, 영수증 pages.used·마지막 쪽 알림', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tighten-'));
  const file = path.join(dir, '쪽맞추기.hwpx'); fs.writeFileSync(file, synth(34));
  const srv = await startServer();
  t.after(async () => { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const api = srv.api('a');
  const doc = await uploadDoc(srv.base, srv.tokens.a, file);
  const m = await connectV3(srv, 'a'); t.after(() => m.close());
  const view = await m.read(doc.id, { view: 'tighten' });
  assert.equal(typeof view, 'string');
  assert.match(view, /^쪽: 3쪽 · 쓴 분량/); assert.match(view, /고른 안\(조판으로 확인 — /);
  const ops = JSON.parse(/ops: (\[.*\])/.exec(view)[1]);
  assert.ok(ops.length && ops.every((o) => o.op === 'tighten'));
  assert.match(await m.read(doc.id, { view: 'guide', id: 'tighten' }), /스타일 값 −30%p 까지/);
  assert.match(await m.read(doc.id, { view: 'tighten', id: 'l2' }), /줄일 양 2줄 = [\d,]+ HU/);
  await assert.rejects(m.read(doc.id, { view: 'tighten', id: 'x2' }), /줄일 양은 끝에/);
  assert.match(await m.read(doc.id, { view: 'tighten', id: 'p99' }), /99쪽은 없다 — 이 문서는 1~3쪽이다/);
  // 인자 오류: 요청 번호와 at 함께
  await assert.rejects(m.read(doc.id, { view: 'tighten', id: '1', at: 's0/p0' }), /요청 번호\(id\)와 함께 쓰지 않습니다/);
  // dry_run: 구조 묶음 하나, 쪽 수 어림에 쓴 분량·마지막 쪽 알림
  const dry = await m.edit(doc.id, ops.map((o) => ({ ...o, reason: '쪽 맞추기' })), { dryRun: true });
  assert.equal(dry.failed, undefined, JSON.stringify(dry));
  assert.match(dry.structure.labels[0], /^쪽 맞추기 조이기 /);
  assert.equal(dry.pages.now, 3); assert.equal(dry.pages.all_applied, 2); assert.ok(dry.pages.used > 1 && dry.pages.used <= 2);
  const plain = await m.edit(doc.id, [{ op: 'format', at: 's0/p1', char: { bold: true } }], { dryRun: true });
  assert.ok(plain.pages.used > 2 && plain.pages.used < 2.2, JSON.stringify(plain.pages));
  assert.match(plain.pages.note || '', /마지막 쪽은 \d+mm 만 썼다 — 쪽을 하나 줄이려면 이만큼 줄인다.*read\(view='tighten'\)/);
  // 저장 → 제안 하나('쪽 맞추기') → 반영 → 2쪽
  const saved = await m.edit(doc.id, ops.map((o) => ({ ...o, reason: '쪽 맞추기' })));
  assert.equal(saved.failed, undefined, JSON.stringify(saved));
  const props = await api(`/api/docs/${doc.id}/proposals`);
  assert.equal(props.length, 1); assert.equal(props[0].type, 'page_layout'); assert.equal(props[0].pageLayout.title, '쪽 맞추기');
  const textBefore = (await api(`/api/docs/${doc.id}/paragraphs`)).map((x) => x.text).join('\n');
  await api(`/api/docs/${doc.id}/proposals/${props[0].pid}/apply`, { method: 'POST', body: {} });
  const page = await m.read(doc.id, { view: 'page' });
  assert.equal(page.pages.now, 2, JSON.stringify(page.pages));
  assert.equal((await api(`/api/docs/${doc.id}/paragraphs`)).map((x) => x.text).join('\n'), textBefore, '글은 그대로');
});
