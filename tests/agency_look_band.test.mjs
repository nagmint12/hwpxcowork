// 표 꼴의 본문 줄 묶음(engine/agency/table-look.js bodyBand — 2026-12-15 사용자 지시 '표 꼴 학습이 반복되는 줄 묶음(두 줄 짝)을 그대로 저장하고 그대로 되풀이해 그린다').
// 실제 사례: 문체부 담당 부서 표(26×6)는 병합 없이 '실·국 줄(위 선·아래 선 없음·아래 맞춤) / 과 줄(위 선 없음·아래 선·위 맞춤)' 짝으로
// 담당 부서·실·국 칸을 한 칸처럼 보이게 했는데, 자료 표 꼴이 열마다 한 꼴만 담아 새 표 첫 줄의 위 선이 끊기고 글이 위로 붙었다.
//   · 짝 무늬 표 → 꼴 band(2줄) · 머리 칸 표시가 없으면 첫 줄도 본문 묶음 → 새 표가 예시와 같은 선·세로 맞춤
//   · AI 가 짝을 위아래로 합치면 합친 칸은 위 선·아래 선 모두, 가운데 맞춤
//   · 묶음 안 병합(3줄 묶음의 첫 열 두 줄 합침)도 담아 묶음마다 넣는다
//   · 한 꼴 본문·묶음이 두 번뿐인 표는 예전 그대로(band 없음) · 저장 검사(TableLookSchema)·요약 글
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { extractTableLook, applyTableLook, lookSummary, planTableLook } from '../engine/agency/table-look.js';
import { tableGeometry, readBorderFill } from '../engine/table-edit.js';
import { TableLookSchema } from '../server/agency-look.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const S = { type: 'SOLID', width_mm: 0.12, color: '#000000' };
const N = { type: 'NONE', width_mm: 0.12, color: '#000000' };
const full = { left: S, right: S, top: S, bottom: S };

/** 새 표 하나 — rows(칸 글) · merges · cells(칸마다 {row,col,sides,valign,fill}) */
function makeTable(rows, { merges = [], cells = [] } = {}) {
  const doc = blank();
  const res = doc.insertTableAfter(0, 0, { rows, headerRows: 0 });
  if (merges.length) doc.editTable(res.tableKey, merges.map((s) => { const [row_from, col_from, row_to, col_to] = s.match(/\d+/g).map(Number); return { op: 'merge', range: { row_from, col_from, row_to, col_to } }; }));
  if (cells.length) doc.editTable(res.tableKey, [{ op: 'cell_looks', cells }]);
  return { doc, key: res.tableKey };
}
/** 칸마다 '위/아래 선 보임 + 세로 맞춤 첫 글자' — r,c → 'SN:B' */
function shape(doc, key) {
  const { sec, t } = doc._tableTarget(key); const geo = tableGeometry(sec.xml.slice(t.start, t.end));
  const out = {};
  for (const c of geo.cells) {
    const s = readBorderFill(doc.header, geo.borderFillOf(c)).sides;
    const v = (x) => (x && x.type !== 'NONE' ? 'S' : 'N');
    out[`${c.row},${c.col}`] = `${v(s.top)}${v(s.bottom)}:${geo.vertAlign(c)[0]}${c.rowSpan > 1 ? `↓${c.rowSpan}` : ''}`;
  }
  return out;
}
/** 담당 부서 표 꼴 예시: n짝(2n줄) × 4열 — 0·1열은 짝 무늬, 2·3열은 네 변 선 */
function pairExample(n) {
  const rows = []; const cells = [];
  for (let i = 0; i < n; i++) {
    rows.push(['담당 부서', `실·국 ${i}`, '책임자', '○○○'], ['', `과 ${i}`, '담당자', '○○○']);
    for (const c of [0, 1]) {
      cells.push({ row: 2 * i, col: c, sides: { left: S, right: S, top: S, bottom: N }, valign: 'BOTTOM' });
      cells.push({ row: 2 * i + 1, col: c, sides: { left: S, right: S, top: N, bottom: S }, valign: 'TOP' });
    }
    for (const c of [2, 3]) for (const r of [2 * i, 2 * i + 1]) cells.push({ row: r, col: c, sides: full, valign: 'CENTER' });
  }
  return makeTable(rows, { cells });
}

test('짝 무늬 표 → 꼴 band 2줄 · 머리행 0 → 새 표가 예시와 같은 선·세로 맞춤', () => {
  const ex = pairExample(6);
  const look = extractTableLook(ex.doc, ex.key, {});
  assert.equal(look.kind, 'grid');
  assert.equal(look.header_rows, 0, '머리 칸 표시가 없고 첫 줄도 짝 무늬 — 머리행이 아니다');
  assert.equal(look.band?.rows.length, 2);
  assert.ok(TableLookSchema.safeParse(look).success, '저장 검사를 지난다');
  assert.match(lookSummary(look), /본문 2줄 묶음 되풀이.*rows 는 2줄씩/);
  assert.match(lookSummary(look), /c0·c1 은 묶음 2줄이 칸 선 없이 이어져 한 칸처럼 보인다\(병합 아님\)/);
  const want = shape(ex.doc, ex.key);
  for (const n of [2, 3]) {
    const t = makeTable(Array.from({ length: 2 * n }, () => ['', '', '', '']));
    applyTableLook(t.doc, t.key, look, { headerRows: look.header_rows });
    const got = shape(t.doc, t.key);
    for (let r = 0; r < 2 * n; r++) for (let c = 0; c < 4; c++) assert.equal(got[`${r},${c}`], want[`${r},${c}`], `${n}짝 표 칸 (${r}, ${c})`);
  }
  // 고치기 전에는 열마다 한 꼴 — 첫 줄 0·1열의 위 선이 끊겼다(같은 수의 짝이 둘로 갈려 아랫줄 꼴이 남음)
  const plan = planTableLook(look, 4, 4, { headerRows: 0 });
  const at = (r, c) => plan.cells.find((x) => x.row === r && x.col === c);
  assert.equal(at(0, 0).sides.top.type, 'SOLID'); assert.equal(at(0, 0).valign, 'BOTTOM'); assert.equal(at(1, 0).valign, 'TOP');
});

test('AI 가 짝을 위아래로 합치면 — 합친 칸은 위·아래 선 모두, 가운데 맞춤', () => {
  const ex = pairExample(6);
  const look = extractTableLook(ex.doc, ex.key, { header_rows: 0 });
  const t = makeTable(Array.from({ length: 4 }, () => ['', '', '', '']), { merges: ['r0c0:r1c0'] });
  applyTableLook(t.doc, t.key, look, { headerRows: 0, merges: ['r0c0:r1c0'] });
  const got = shape(t.doc, t.key);
  assert.equal(got['0,0'], 'SS:C↓2', '합친 담당 부서 칸');
  assert.equal(got['0,1'], 'SN:B'); assert.equal(got['1,1'], 'NS:T', '합치지 않은 칸은 짝 그대로');
  assert.equal(got['2,0'], 'SN:B', '다음 짝은 꼴 그대로');
});

test('3줄 묶음 + 묶음 안 병합(첫 열 두 줄) — 꼴이 담고 묶음마다 넣는다', () => {
  // 절차표 꼴: [단계 칸 두 줄 합침 + 설명] 두 줄 + 선 없는 사이 줄, 6번 되풀이
  const rows = []; const cells = []; const merges = [];
  for (let i = 0; i < 6; i++) {
    const r = 3 * i;
    rows.push([`단계 ${i}`, `설명 ${i}`], ['', `비고 ${i}`], ['', '']);
    merges.push(`r${r}c0:r${r + 1}c0`);
    cells.push({ row: r, col: 0, sides: full, valign: 'CENTER', fill: '#C1DCF0' });
    cells.push({ row: r, col: 1, sides: full, valign: 'CENTER' }, { row: r + 1, col: 1, sides: full, valign: 'CENTER' });
    cells.push({ row: r + 2, col: 0, sides: { left: N, right: N, top: S, bottom: S }, valign: 'CENTER' }, { row: r + 2, col: 1, sides: { left: N, right: N, top: S, bottom: S }, valign: 'CENTER' });
  }
  const ex = makeTable(rows, { merges, cells });
  const look = extractTableLook(ex.doc, ex.key, {});
  assert.equal(look.header_rows, 0);
  assert.equal(look.band?.rows.length, 3);
  assert.deepEqual(look.band.merges, ['r0c0:r1c0']);
  assert.ok(TableLookSchema.safeParse(look).success);
  assert.match(lookSummary(look), /묶음마다 병합 r0c0:r1c0\(서버가 넣는다\)/);
  // 새 표 3묶음 + 끝 묶음은 두 줄뿐(사이 줄 없음) — 온전한 묶음 둘에만 병합(마지막 두 줄은 묶음이 모자라 넣지 않는다)
  const plan = planTableLook(look, 8, 2, { headerRows: 0 });
  assert.deepEqual(plan.merges, ['r0c0:r1c0', 'r3c0:r4c0']);
  const t = makeTable(Array.from({ length: 9 }, () => ['', '']));
  applyTableLook(t.doc, t.key, look, { headerRows: 0 });
  const { sec, t: tt } = t.doc._tableTarget(t.key); const geo = tableGeometry(sec.xml.slice(tt.start, tt.end));
  assert.deepEqual(geo.cells.filter((c) => c.rowSpan > 1).map((c) => `r${c.row}c${c.col}`), ['r0c0', 'r3c0', 'r6c0']);
  const fillOf = (r, c) => readBorderFill(t.doc.header, geo.borderFillOf(geo.cells.find((x) => x.row === r && x.col === c))).fill;
  assert.equal(fillOf(3, 0), '#C1DCF0'); assert.equal(fillOf(5, 1), null, '사이 줄은 배경 없음');
  // AI 가 준 병합과 겹치면 꼴의 묶음 병합은 뺀다
  assert.deepEqual(planTableLook(look, 6, 2, { headerRows: 0, merges: ['r0c0:r2c0'] }).merges, ['r3c0:r4c0']);
});

test('묶음이 아닌 표는 예전 그대로 — 한 꼴 본문·두 번뿐인 짝·머리행이 있는 줄무늬', () => {
  const uni = makeTable(Array.from({ length: 8 }, (_, i) => [`항목 ${i}`, '값']), { cells: Array.from({ length: 8 }, (_, r) => [0, 1].map((c) => ({ row: r, col: c, sides: full, valign: 'CENTER' }))).flat() });
  const l1 = extractTableLook(uni.doc, uni.key, {});
  assert.equal(l1.band, undefined); assert.equal(l1.header_rows, 1, '머리 칸 표시가 없으면 첫 줄 = 머리행(예전 그대로)');
  const two = pairExample(2);
  assert.equal(extractTableLook(two.doc, two.key, {}).band, undefined, '짝이 두 번뿐이면 묶음으로 보지 않는다');
  // 머리행(배경) + 줄무늬 본문(배경 번갈아) — 머리행은 묶음에 들지 않는다
  const zebra = []; const zc = [];
  for (let r = 0; r < 9; r++) { zebra.push([`${r}`, '값']); for (const c of [0, 1]) zc.push({ row: r, col: c, sides: full, valign: 'CENTER', ...(r === 0 ? { fill: '#DDDDDD' } : r % 2 ? {} : { fill: '#F2F2F2' }) }); }
  const z = makeTable(zebra, { cells: zc });
  const l3 = extractTableLook(z.doc, z.key, {});
  assert.equal(l3.header_rows, 1); assert.equal(l3.band?.rows.length, 2, '줄무늬 본문은 2줄 묶음');
  const plan = planTableLook(l3, 5, 2, { headerRows: 1 });
  assert.deepEqual([1, 2, 3, 4].map((r) => plan.cells.find((x) => x.row === r && x.col === 0).fill), ['none', '#F2F2F2', 'none', '#F2F2F2']);
});

test('잘못된 묶음 꼴은 자리와 함께 거절', () => {
  const ex = pairExample(6);
  const look = extractTableLook(ex.doc, ex.key, {});
  const bad = structuredClone(look); bad.band.rows[1].cells.pop();
  assert.throws(() => planTableLook(bad, 4, 4, {}), /band\.rows\[1\] 3칸/);
  const bad2 = structuredClone(look); bad2.band.merges = ['r1c0:r2c0'];
  assert.throws(() => planTableLook(bad2, 4, 4, { headerRows: 0 }), /묶음\(2줄\) 밖.*r1c0:r2c0/);
});
