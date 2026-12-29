// 표 꼴(look)에서 한 칸만 적은 줄 = 그 줄의 모든 열에 같은 꼴
// 목적: 2026-12-29 네 경로 실험 1라운드 — 세 경로의 표 10개가 '머리행 1칸·본문 3칸', '줄마다 1칸·열 너비 7개' 꼴을 내 BAD_TABLE 로 막혔다(모든 줄이 한 칸이면 전부터 받았다)
// 추가: Claude 세션 50dd80e7
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { evenLook, planTableLook, applyTableLook, lookEditOps } from '../engine/agency/table-look.js';

const line = { left: 'SOLID 0.12 #7F7F7F', right: 'SOLID 0.12 #7F7F7F', top: 'SOLID 0.4 #3A3C84', bottom: 'SOLID 0.12 #7F7F7F' };
const head = { fill: '#3A3C84', valign: 'CENTER', lines: line, char: { sizePt: 11, bold: true, color: '#FFFFFF' }, paragraph: { align: 'CENTER' } };
const cell = (align) => ({ valign: 'CENTER', lines: line, char: { sizePt: 10 }, paragraph: { align } });
const three = { kind: 'grid', header_rows: 1, header: [{ height_mm: 8, cells: [head] }], body: { height_mm: 13, cells: [cell('LEFT'), cell('LEFT'), cell('CENTER')] } };
const seven = { kind: 'grid', header_rows: 1, col_widths_mm: [40, 20, 20, 22, 20, 18, 28], header: [{ height_mm: 8, cells: [head] }], body: { height_mm: 7.5, cells: [cell('CENTER')] }, total: { cells: [{ ...cell('CENTER'), fill: '#E6E8F3' }] } };

test('머리행 1칸·본문 3칸 = 머리행 세 칸을 모두 적은 것과 같다', () => {
  const full = { ...three, header: [{ height_mm: 8, cells: [head, head, head] }] };
  assert.deepEqual(planTableLook(three, 4, 3), planTableLook(full, 4, 3));
  assert.deepEqual(planTableLook(three, 4, 5), planTableLook(full, 4, 5), '표의 열 수가 꼴과 달라도 같은 대응');
});

test('줄마다 1칸 + 열 너비 7개 = 일곱 열에 같은 꼴과 그 너비, 합계 줄도', () => {
  const p = planTableLook(seven, 5, 7, { lastLabel: '합계' });
  assert.deepEqual(p.widthsMm, seven.col_widths_mm); assert.equal(p.cells.length, 35);
  for (let c = 0; c < 7; c++) { assert.equal(p.cells.find((x) => x.row === 0 && x.col === c).fill, '#3A3C84'); assert.equal(p.cells.find((x) => x.row === 4 && x.col === c).fill, '#E6E8F3', '합계 줄'); }
  const band = { ...seven, band: { rows: [{ cells: [cell('LEFT')] }, { cells: [cell('RIGHT')] }] } }; assert.equal(evenLook(band).band.rows[1].cells.length, 7, '본문 묶음 줄도');
});

test('넓힐 것이 없거나 뜻이 갈리면 그대로 — 모든 줄 1칸은 예전 길, 두 칸과 일곱 칸이 섞이면 알린다', () => {
  const plain = { kind: 'grid', header: [{ cells: [head] }], body: { cells: [cell('CENTER')] } }; assert.equal(evenLook(plain), plain); assert.equal(planTableLook(plain, 3, 4).cells.length, 12);
  const full = { ...three, header: [{ cells: [head, head, head] }] }; assert.equal(evenLook(full), full);
  const fixed = { kind: 'fixed', rows: 1, cols: 1, cells: [[head]] }; assert.equal(evenLook(fixed), fixed);
  const mixed = { ...seven, total: { cells: [cell('CENTER'), cell('RIGHT')] } }; assert.equal(evenLook(mixed), mixed);
  assert.throws(() => planTableLook(mixed, 5, 7), (e) => e.code === 'TABLE_LOOK' && /한 칸만 적은 줄은 모든 열에 같은 꼴/.test(e.message) && /total 2칸/.test(e.message));
});

test('새 표에 입히면 머리행의 모든 칸에 배경이 들고 열 너비가 준 값이다', () => {
  const doc = loadDoc(fs.readFileSync(path.join(import.meta.dirname, '..', 'server', 'templates', 'blank.hwpx')));
  const rows = [['변수', '단위', '평균', '표준편차', '최솟값', '중앙값', '최댓값'], ['역량 점수', '점', '52.81', '10.98', '21.00', '53.40', '82.20'], ['학습 시간', '시간', '7.48', '4.35', '0.00', '6.55', '26.00']];
  const res = doc.insertTableAfter(0, 0, { rows, headerRows: 1 }); applyTableLook(doc, res.tableKey, seven, { headerRows: 1, merges: [] });
  const { sec, t } = doc._tableTarget(res.tableKey); const xml = sec.xml.slice(t.start, t.end); const cells = [...xml.matchAll(/<hp:tc\b[\s\S]*?<\/hp:tc>/g)].map((m) => m[0]);
  const ids = cells.slice(0, 7).map((c) => /borderFillIDRef="(\d+)"/.exec(c)[1]); assert.ok(ids.every((id) => /3A3C84/i.test(doc.header.block('borderFill', id))), '머리행 일곱 칸 모두 배경');
  const w = cells.slice(0, 7).map((c) => Number(/<hp:cellSz width="(\d+)"/.exec(c)[1]) / 283.465); w.forEach((v, i) => assert.ok(Math.abs(v - seven.col_widths_mm[i]) < 0.6, `${i}열 ${v}`));
});

test('줄마다 1칸 + 병합: 합계 줄 병합이 새 표의 열을 가리킨다 — 한 줄 전체 합치기도 된다(2라운드에서 막힌 꼴)', () => {
  const one = { kind: 'grid', header: [{ cells: [head] }], body: { cells: [cell('CENTER')] }, total: { cells: [{ ...cell('CENTER'), fill: '#E6E8F3' }], merges: [[0, 6]] } };
  const p = planTableLook(one, 10, 7, { totalRow: true }); assert.deepEqual(p.merges, ['r9c0:r9c6']); assert.equal(p.cells.find((x) => x.row === 9 && x.col === 0).fill, '#E6E8F3');
  assert.deepEqual(planTableLook({ ...one, total: { ...one.total, merges: [[1, 3]] } }, 4, 5, { totalRow: true }).merges, ['r3c1:r3c3']);
  assert.throws(() => planTableLook({ ...one, total: { ...one.total, merges: [[0, 9]] } }, 4, 5, { totalRow: true }), (e) => e.code === 'TABLE_LOOK', '표 밖을 가리키면 전처럼 알린다');
  assert.equal(evenLook(one), one, '꼴은 넓히지 않는다'); const heads = { kind: 'grid', header_rows: 2, header: [{ cells: [head] }, { cells: [head] }], body: { cells: [cell('CENTER')] }, header_merges: ['r0c0:r1c0', 'r0c1:r0c4'] };
  assert.deepEqual(planTableLook(heads, 4, 7, {}).merges.sort(), ['r0c0:r1c0', 'r0c1:r0c4']);
});

test('독립 검증에서 나온 반례: 병합이 든 한 칸 꼴은 있는 표의 줄 높이·끝 줄 아랫선·첫 열 병합을 예전처럼 둔다', () => {
  const base = { kind: 'grid', header_rows: 1, header: [{ height_mm: 9, cells: [head] }], body: { height_mm: 8, cells: [cell('CENTER')] }, total: { height_mm: 12, cells: [cell('CENTER')], merges: [[0, 2]] } };
  assert.deepEqual(lookEditOps(base, { rows: 4, cols: 5, lastLabel: '가' }).map((o) => o.op), ['cell_looks'], '있는 표에 입힐 때 줄 높이를 새로 바꾸지 않는다');
  const red = planTableLook({ ...base, bottom_lines: ['SOLID 0.7 #FF0000'] }, 4, 3, { totalRow: false }).cells.filter((c) => c.row === 3).map((c) => JSON.stringify(c.sides.bottom)); assert.equal(new Set(red).size, 1); assert.match(red[0], /FF0000/i, '끝 줄 아랫선은 세 열 모두');
  const old = { kind: 'grid', cols: 1, col_widths_mm: [150], header_rows: 2, header: [{ cells: [head] }, { cells: [head] }], body: { cells: [cell('CENTER')] }, header_merges: ['r0c0:r1c0'] }; assert.deepEqual(planTableLook(old, 4, 3, {}).merges, ['r0c0:r1c2'], '첫 열만 가리킨 병합은 예전처럼 모든 열');
  // 열 너비로 열 수를 정해 넓힌 꼴도 끝 줄 아랫선을 함께 넓힌다
  const wide = planTableLook({ ...seven, total: undefined, bottom_lines: ['SOLID 0.7 #FF0000'] }, 3, 7, {}).cells.filter((c) => c.row === 2); assert.ok(wide.every((c) => /FF0000/i.test(JSON.stringify(c.sides.bottom))), '일곱 열 모두');
});
