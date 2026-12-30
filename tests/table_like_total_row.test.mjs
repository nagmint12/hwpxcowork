// 목적: 합계 줄이 있는 표를 본뜨거나 그 옆에 새 표를 넣을 때 합계 줄 꼴(맞춤·굵기·배경·병합·위 이중선)이 합계가 아닌 줄로 옮겨지지 않는지 — 합계 줄에는 그대로 옮겨지는지도 함께.
// [hwpx-cowork] 2026-12-30 플러그인 실험: 계획서 표(끝 줄 '합계')를 본뜬 일정표의 끝 줄 '3단계 점검' 이 오른쪽 맞춤·굵게·배경으로 나왔고, 합계 첫 두 칸이 합쳐진 본보기면 새 표 끝 줄의 두 칸 글이 한 칸으로 합쳐졌다.
// 규칙: 합계 줄인지는 새 표가 정한다(표 꼴 look 과 같게). 판정은 engine/table.js totalRows 한 곳, 표 op 의 total_row 가 있으면 그것이 앞선다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { isTotalLabel, totalRows } from '../engine/table.js';
import { insertTableLikeExternal } from '../engine/agency/table-like.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { parseOps, prepareOps } from '../server/mcp2/ops.js';
import { setAgencySkill, agencySkillOn } from '../server/agency-flag.js';

const HEAD = ['단계', '기간', '할 일', '비고'];
const BODY = [['1단계', '1월', '조사', '가'], ['2단계', '4월', '교체', '나'], ['3단계', '10월', '점검', '다']];
const SUM = ['합계', '12개월', '세 단계', ''];
const FRESH = [HEAD, ['첫째', '1월', '조사', '가'], ['둘째', '4월', '교체', '나'], ['셋째', '10월', '점검', '다'], ['넷째', '11월', '정리', '라']];
const FILL = '#FFE0E0';
const range = (m) => { const [row_from, col_from, row_to, col_to] = m.match(/\d+/g).map(Number); return { row_from, row_to, col_from, col_to }; };

/** 본보기 표 하나 든 문서: 합계 줄(sums)은 배경·굵게·첫 칸 오른쪽 맞춤·위 이중선 0.5, 표 바깥 아래 선 0.7 */
function model(rows, sums, merges = [], headerRows = 1) {
  const d = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const { tableKey: k } = d.insertTableAfter(0, 0, { rows, headerRows }, { author: 't' });
  for (const r of sums) {
    d.editTable(k, [{ op: 'fill', range: { row_from: r, row_to: r }, color: FILL }, { op: 'border', range: { row_from: r, row_to: r }, sides: ['top'], line: { type: 'DOUBLE_SLIM', width_mm: 0.5 } }]);
    for (const c of d._tableTarget(k).t.cells.filter((x) => x.row === r)) d.formatRange(c.paras[0].ref, { start: 0, end: d.inspectFormatting(c.paras[0].ref).length, paragraph: { align: c.col === 0 ? 'RIGHT' : 'CENTER' }, char: { bold: true } });
  }
  d.editTable(k, [{ op: 'border', range: { row_from: rows.length - 1, row_to: rows.length - 1 }, sides: ['bottom'], line: { type: 'SOLID', width_mm: 0.7 } }]);
  for (const m of merges) d.editTable(k, [{ op: 'merge', range: range(m) }]);
  return saveDoc(d);
}
/** 줄마다 칸마다 '글|맞춤|굵게|배경|위 선|아래 선|합친 크기' */
function look(d, key) {
  const { sec, t } = d._tableTarget(key); const h = d.header; const out = Array.from({ length: t.rows }, () => []);
  for (const c of t.cells) {
    const bf = h.block('borderFill', c.attrs.get('borderFillIDRef')); const p = sec.xml.slice(c.paras[0].start, c.paras[0].end);
    const line = (s) => { const m = new RegExp(`<hh:${s}Border type="(\\w+)" width="([\\d.]+)`).exec(bf); return m[1] === 'NONE' ? '-' : `${m[1] === 'SOLID' ? '' : '이중 '}${m[2]}`; };
    out[c.row].push({ text: c.paras.map((x) => d.text(x.ref, 'final')).join('/'), align: /horizontal="(\w+)"/.exec(h.block('paraPr', /paraPrIDRef="(\d+)"/.exec(p)[1]))[1], bold: h.isBold(/charPrIDRef="(\d+)"/.exec(p)[1]),
      fill: /faceColor="(#\w+)"/.exec(bf)?.[1] || '', top: line('top'), bottom: line('bottom'), span: `${c.rowSpan}x${c.colSpan}` });
  }
  return out;
}
/** 본보기를 본떠(like) 또는 그 옆에(like 없이) 새 표 → 칸 꼴 */
function put(bytes, rows, { like = true, totalRow = null, headerRows = 1 } = {}) {
  const d = loadDoc(bytes); const k = d.tables()[0].key;
  const merges = like ? d.tableMergesLike(k, rows.length, rows[0].length, { rows, headerRows, totalRow }) : null;
  const made = d.insertTableAfter(0, d.sections[0].bodyParas.length - 1, { rows, headerRows, totalRow, ...(like ? { like: k } : {}) }, { author: 't' }).tableKey;
  for (const m of merges || []) d.editTable(made, [{ op: 'merge', range: range(m) }]);
  return look(d, made);
}
const PLAIN = { bold: false, fill: '', span: '1x1' }; const TOTAL = { bold: true, fill: FILL };
const has = (cell, want, msg) => assert.deepEqual(Object.fromEntries(Object.keys(want).map((k) => [k, cell[k]])), want, `${msg}: ${JSON.stringify(cell)}`);
/** 합계가 아닌 본문 줄들: 보통 꼴, 끝 줄만 바깥 아래 선 0.7, 보통 줄끼리는 이중선 없이 */
function allPlain(rows, msg) {
  rows.slice(1).forEach((r, i, a) => r.forEach((c, k) => {
    has(c, { ...PLAIN, align: k ? 'CENTER' : 'LEFT' }, `${msg} ${i + 1}줄 ${k}칸`);
    assert.equal(c.top, i ? '0.15' : '이중 0.5', `${msg} ${i + 1}줄 위 선`); assert.equal(c.bottom, i === a.length - 1 ? '0.7' : '0.15', `${msg} ${i + 1}줄 아래 선`);
  }));
}

test('합계 줄 이름: 띄어 쓴 것·앞뒤 말·괄호·글머리·영문·한자, 비슷한 낱말은 아님', () => {
  for (const s of ['합계', '합 계', '합　계', '소계', '총계', '계', '계(A+B)', '계 (명)', '(합계)', '▷ 합계', '- 소 계', '4. 합계', '합계:', '합계(VAT 포함)', '총합계', '총 합계', '누계', '총액', '지출 합계', '지출계', '1분기 소계', '1시간 미만 합계', '수도권 계', '합계 금액',
    '합계/평균', '평균', '전체', '전체 평균', '학부 전체', 'Total', 'TOTAL', 'Subtotal', 'Sub-total', 'Grand Total', 'Total (n=120)', 'Sum', 'Average', '合計', '직접비 소계 (K=E1+F)']) assert.ok(isTotalLabel(s), s);
  for (const s of ['3단계', '4단계 점검', '단계', '설 계', '도시교통 설 계', '계 약 금 액', '통계', '회계', '추진체계', 'AI 연계', '계획', '계약', '계속', '합격', '총무', '총괄', '소개', 'Totally', 'Summary', 'total_x', '평균임금', '전체 사업기간', '', '-', '※', '(단위: 명)', `${'가'.repeat(90)} 합계`]) assert.ok(!isTotalLabel(s), s);
});

test('줄 판정: 둘째 글 칸의 소계 · 여러 줄에 걸친 합계 · 빈 줄 · 머리행 · 정해 준 끝 줄', () => {
  assert.deepEqual(totalRows([['구분', '계', '남'], ['가', 'a', '1'], ['', '소계', '3'], ['합계', '4', '5'], ['', '10%', '20%'], ['', '', '']], 1), [false, false, true, true, true, null]);
  assert.deepEqual(totalRows([['합계', '1']], 1), [false], '머리행만 있는 표');
  assert.deepEqual(totalRows([['합계', '1']], 0), [true], '한 줄 표');
  assert.deepEqual(totalRows([['가', '1'], ['전국', '3']], 0, true), [false, true]); assert.deepEqual(totalRows([['가', '1'], ['합계', '3']], 0, false), [false, false]);
});

test('합계인지는 적힌 글로만 본다: 수가 위 줄들의 합이어도 이름이 합계가 아니면 보통 줄(2026-12-30 사용자 지시)', () => {
  const H = ['연도', '가', '나', '합']; const last = (rows, given = null) => totalRows(rows, 1, given).at(-1); const rows = [H, ['2030', '12', '8', '20'], ['2031', '11', '9', '20'], ['총 인원', '23', '17', '40']];
  assert.equal(last(rows), false); assert.equal(last(rows, true), true, 'total_row 로는 정할 수 있다'); assert.equal(last([...rows.slice(0, 3), ['전체', '23', '17', '40']]), true);
});

test('합계가 아닌 새 표: 같은 크기·다른 크기·like 없이 옆에 — 합계 꼴이 어느 줄에도 없다', () => {
  const six = [...FRESH, ['다섯째', '12월', '끝', '마']];
  for (const last of [SUM, ['총 합계', '12', '3', ''], ['Total', '12', '3', ''], ['지출 합계', '12', '3', '']]) {
    const bytes = model([HEAD, ...BODY, last], [4]);
    allPlain(put(bytes, FRESH), `${last[0]} 같은 크기`); allPlain(put(bytes, six), `${last[0]} 다른 크기`); allPlain(put(bytes, six, { like: false }), `${last[0]} 옆 표`);
  }
});

test('새 표의 끝 줄도 합계면 합계 꼴 그대로(이름이 달라도, total_row 로 정해도)', () => {
  const bytes = model([HEAD, ...BODY, SUM], [4]);
  for (const [label, totalRow] of [['합계', null], ['지출 합계', null], ['Total', null], ['전국', true]]) {
    const rows = put(bytes, [...FRESH.slice(0, 3), [label, '5월', '둘', '']], { totalRow });
    rows.at(-1).forEach((c, k) => has(c, { ...TOTAL, align: k ? 'CENTER' : 'RIGHT', top: '이중 0.5', bottom: '0.7' }, label)); has(rows[2][0], PLAIN, `${label} 위 줄`);
  }
  allPlain(put(bytes, [...FRESH.slice(0, 4), ['합계', '5월', '둘', '']], { totalRow: false }), 'total_row:false');
  put(bytes, [['연도', '가', '나', '합'], ['2030', '12', '8', '20'], ['2031', '11', '9', '20'], ['총 인원', '23', '17', '40']]).at(-1).forEach((c) => assert.deepEqual([c.bold, c.fill, c.top], [PLAIN.bold, PLAIN.fill, '0.15'], '수를 더해 보고 합계로 삼지 않는다'));
});

test('합계 첫 두 칸이 합쳐진 본보기: 합계가 아닌 끝 줄은 합치지 않고(글이 섞이지 않는다), 합계 줄이면 합친다', () => {
  const bytes = model([HEAD, ...BODY, ['합계', '', '세 단계', '']], [4], ['r4c0:r4c1']);
  const plain = put(bytes, FRESH); assert.deepEqual(plain[4].map((c) => c.text), ['넷째', '11월', '정리', '라']); allPlain(plain, '병합 본보기');
  const total = put(bytes, [...FRESH.slice(0, 4), ['합계', '', '네 단계', '']]); assert.equal(total[4][0].span, '1x2'); has(total[4][0], { ...TOTAL, align: 'RIGHT' }, '합계 칸');
  const longer = put(bytes, [...FRESH, ['합계', '', '다섯 단계', '']]); longer.at(-1).forEach((c) => has(c, { ...TOTAL, bottom: '0.7' }, '크기 다른 합계 줄은 모든 칸이 합계 꼴'));
  allPlain(put(bytes, [...FRESH, ['다섯째', '12월', '끝', '마']]), '병합 본보기, 다른 크기');
});

test('본문이 한 줄뿐인 본보기·첫 본문 줄이 계인 본보기·가운데 소계: 보통 줄에 합계 꼴이 없다', () => {
  for (const [name, rows, sums] of [['본문 한 줄', [HEAD, BODY[0], SUM], [2]], ['첫 줄 계', [HEAD, ['계', '12', '3', ''], ...BODY], [1]], ['가운데 소계', [HEAD, BODY[0], ['소계', '1', '1', ''], BODY[1], SUM], [2, 4]]]) {
    const bytes = model(rows, sums);
    for (const like of [true, false]) { const got = put(bytes, FRESH, { like }); got.slice(1).flat().forEach((c) => has(c, PLAIN, `${name} like=${like}`)); got.at(-1).forEach((c) => assert.equal(c.bottom, '0.7', `${name} 바깥 아래 선`)); got[1].forEach((c) => assert.equal(c.top, '이중 0.5', `${name} 머리행 아래 선`)); }
  }
});

test('대신 쓸 보통 줄이 없거나(한 줄 표·머리줄만) 합계 줄이 없는 본보기, 빈 줄은 예전대로', () => {
  assert.ok(put(model([SUM], [0], [], 0), FRESH).flat().every((c) => c.fill === FILL), '한 줄 표');
  assert.equal(put(model([HEAD], []), FRESH).length, 5, '머리줄만');
  const none = put(model(FRESH, []), [...FRESH, ['다섯째', '12월', '끝', '마']]); allPlain(none, '합계 없는 본보기');
  const blank = put(model([HEAD, ...BODY, SUM], [4]), [...FRESH.slice(0, 4), ['', '', '', '']]); blank[4].forEach((c) => has(c, TOTAL, '빈 끝 줄은 본보기 자리 그대로'));
});

test('다른 문서의 표를 본뜰 때(table_like)도 같다', () => {
  const src = loadDoc(model([HEAD, ...BODY, ['합계', '', '세 단계', '']], [4], ['r4c0:r4c1'])); const key = src.tables()[0].key;
  const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const a = blank(); allPlain(look(a, insertTableLikeExternal(a, 0, 0, src, key, FRESH, {})), '바깥 본보기');
  const b = blank(); const t = look(b, insertTableLikeExternal(b, 0, 0, src, key, [...FRESH.slice(0, 4), ['전국', '', '넷', '']], { totalRow: true })); assert.equal(t[4][0].span, '1x2'); has(t[4][0], TOTAL, 'total_row:true');
});

test('MCP 표 op → 제안 → 반영: 영수증이 알리고, 본문·칸 안 새 표 모두 보통 줄', { timeout: 120000 }, async (t) => {
  const was = agencySkillOn(); const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-total-row-'));
  t.after(() => { setAgencySkill(was); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } };
  const store = new Store(path.join(tmp, 'store')); const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } }); setAgencySkill(true);
  const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
  const docId = store.create({ fileName: 'a.hwpx', bytes: model([HEAD, ...BODY, ['합계', '', '세 단계', '']], [4], ['r4c0:r4c1']), by: user.name }).id;
  const doc = await store.doc(docId); const like = doc.tables()[0].key; const after = like.split('#')[0];
  const run = async (op) => {
    const r = prepareOps(await store.doc(docId), parseOps([op]).ok); assert.deepEqual(r.errors, []);
    const p = await service.propose(docId, r.steps[0].items[0].input, user, 'claude-code'); await service.applyProposal(docId, p.pid, user);
    const done = (await service.listProposals(docId)).find((x) => x.pid === p.pid); assert.equal(done.status, 'applied');
    return { notes: r.notes.map((n) => n.note).join('\n'), table: r.steps[0].items[0].input.table, rows: look(await store.doc(docId), done.tableKey) };
  };
  const plain = await run({ op: 'table', after, like, rows: FRESH, header_rows: 1 });
  allPlain(plain.rows, 'MCP'); assert.match(plain.notes, /끝 줄은 합계 줄이 아니라서 like 표의 합계 줄 꼴.* 대신 보통 줄 꼴로 넣는다 — 합계 줄이면 total_row:true/); assert.equal(plain.table.totalRow, undefined);
  const said = await run({ op: 'table', after, like, rows: [...FRESH.slice(0, 4), ['전국', '', '넷', '']], header_rows: 1, total_row: true });
  assert.equal(said.table.totalRow, true, '글로 알 수 없는 합계 줄은 total_row 를 싣는다'); has(said.rows[4][0], { ...TOTAL, span: '1x2' }, '전국'); assert.match(said.notes, /끝 줄\(합계 줄 「합계」\) 꼴을 따른다/); assert.doesNotMatch(said.notes, /보통 줄 꼴로/);
  // 제안 카드에서 칸 글만 고쳐도 total_row 로 정한 합계 줄과 본보기가 남는다
  const wait = await service.propose(docId, { type: 'table', afterRef: after, table: { rows: [...FRESH.slice(0, 4), ['전국', '', '넷', '']], headerRows: 1, like, totalRow: true } }, user, 'claude-code');
  await service.patchProposal(docId, wait.pid, { table: { rows: [...FRESH.slice(0, 4), ['전국 모두', '', '넷', '']], headerRows: 1 } }, user);
  const kept = (await service.listProposals(docId)).find((x) => x.pid === wait.pid).table; assert.equal(kept.totalRow, true); assert.equal(kept.like, like); assert.equal(kept.rows[4][0], '전국 모두');
  // 칸 안 새 표
  const d = loadDoc(model([HEAD, ...BODY, SUM], [4])); const k = d.tables()[0].key; const cell = d._tableTarget(k).t.cells.find((c) => c.row === 1 && c.col === 3);
  d.editTable(k, [{ op: 'cell_paragraphs', row: 1, col: 3, count: cell.paras.length, paragraphs: [{ keep: 0 }, { table: { rows: FRESH, headerRows: 1, like: k } }] }]);
  allPlain(look(d, d.tables().find((x) => x.key !== k).key), '칸 안 새 표');
});

test('머리행 표시가 없는 두 줄 머리표: 둘째 줄의 계·소계는 합계 줄이 아니다 — 새 표의 둘째 머리줄이 꾸밈을 지킨다', () => {
  const M = [['구분', '인원', '', ''], ['', '계', '남', '여'], ['가', '3', '1', '2'], ['나', '5', '2', '3']]; const d = loadDoc(model(M, [])); const { t } = d._tableTarget(d.tables?.()[0]?.key ?? [...d.sections[0].bodyParas.keys()].map((i) => `s0/p${i}#t0`).find((k) => { try { return d._tableTarget(k); } catch { return false; } }));
  for (const c of t.cells) { c.header = false; if (!c.row) c.rowSpan = c.col ? 1 : 2; }
  const got = d._modelRows({ sec: d.sections[0], t }); assert.deepEqual([[...got.sums], got.plain], [[], [2, 3]]);
});
