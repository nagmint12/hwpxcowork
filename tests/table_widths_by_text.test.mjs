// [hwpx-cowork] 2026-12-25(9) 새 표의 열 너비 — 모든 길이 칸 글 길이를 본다(사용자 지적 '글 길이를 보지 않고 만든 표는 적절하지 못하다').
//  ① columnWidths: 숫자·영문 덩어리는 끊기지 않을 폭을 먼저, 남는 폭은 글이 많은 열에 더(그 전에는 넓은 열끼리 똑같이 나눴다)
//  ② 표 꼴(look)의 열 수가 새 표와 다르면 꼴의 열 너비를 옮기지 않고 꼴의 표 폭 안에서 글 길이로(그 전에는 첫·끝 열만 예시대로, 가운데 고르게 —
//     6차 운영 실험 E1: 25자 열 14.7mm, 짧은 끝 열 112mm). 열 수가 같으면 예시의 너비 그대로
//  ③ 표 칸 안의 새 표도 글 길이로(그 전에는 똑같이) ④ table op 의 col_widths = 준 비율 그대로(look 보다 앞선다), 수가 열 수와 다르거나 도식 표와 함께면 거절
//  ⑤ 같은 요청이 한 문단에만 준 서식은 다음 스타일 없는 문단으로 번지지 않는다 · 문서에 전부터 있던 문단 뒤에서는 그 문단의 꼴을 잇는다
//   node --test tests/table_widths_by_text.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { columnWidths } from '../engine/table.js';
import { tableGeometry } from '../engine/table-edit.js';
import { extractTableLook, applyTableLook, lookWidths } from '../engine/agency/table-look.js';
import { formatRange } from '../engine/formatting.js';
import { parseOps } from '../server/mcp2/ops.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx'); const MM = 7200 / 25.4;
const blank = () => new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK)));
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const widthsOf = (doc, key) => { const { sec, t } = doc._tableTarget(key); return tableGeometry(sec.xml.slice(t.start, t.end)).colW; };
const sum = (a) => a.reduce((x, y) => x + y, 0);
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' }; const AGENT = 'claude-code';
function setup(t) {
  setAgencySkill(true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-widths-')); t.after(() => { setAgencySkill(true); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } }, ai: { enabled: false } });
  const open = async (bytes = fs.readFileSync(BLANK)) => {
    const id = store.create({ fileName: 'd.hwpx', bytes, by: user.name }).id;
    const { rid } = (await service.createRequest(id, { kind: 'instruct', instruction: '써 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
    await service.agentTake(user, AGENT, 'sess-1', { docId: id, rid }); return { id, rid };
  };
  const edit = async ({ id, rid }, ops) => {
    const out = await service.agentEdit(id, { rid, ops }, user, AGENT); if (out.failed?.length) return out;
    for (const p of store.readMeta(id).proposals.filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) await service.applyProposal(id, p.pid, user);
    return out;
  };
  return { store, open, edit };
}
const ROWS = [['과제', '조사 근거와 현황', '예산', '비고'], ['교통', '출근 시간대 배차 간격이 길어 주민 만족도가 가장 낮은 것으로 나타났고 대중교통 노선 확충 요구가 이어진다', '12,345', '신규'],
  ['돌봄', '맞벌이 가구가 늘어 저녁 시간 돌봄 수요가 커졌으나 시설이 부족해 대기 인원이 발생한다', '9,870', '계속']];

test('① columnWidths: 숫자는 끊기지 않게, 남는 폭은 글이 많은 열에 더', () => {
  const total = 42240; const w = columnWidths([['순번', '내용', '근거', '금액(천원)'], ['1', '가나다라마바사아자차카타파하 가나다라마바사아자차카타파하 가나다라마바사아자차카타파하 가나다라마바사', '가나다라마바사아자차 가나다라마바사아자차 가나다', '1,234,567,890'], ['2', '가나다라마바사아자차카타파하 가나다라마바사아자차카타파하 가나다라마바사아자차카타파하', '가나다라마바사아자차 가나다라마바사', '98,765']], total);
  assert.equal(sum(w), total);
  assert.ok(w[1] > w[2] * 1.4, `글이 두 배쯤 긴 열이 뚜렷이 넓다: ${w}`);
  assert.ok(w[3] >= 13 * 0.55 * 1000 + 1000 - 1, `숫자 열은 한 줄 폭: ${w}`); assert.ok(w[0] < 4000, `순번 열은 좁게: ${w}`);
  // 폭이 넉넉하면 예전 그대로(바라는 폭 비율) · 글이 없는 표는 똑같이
  assert.deepEqual(columnWidths([['가', '나'], ['1', '2']], 10000), [5000, 5000]); assert.deepEqual(columnWidths([['', '', ''], ['', '', '']], 9000), [3000, 3000, 3000]);
  // 열이 아주 많아 덩어리도 못 담는 표: 합은 지키고 0 이하 열이 없다
  const many = columnWidths([Array.from({ length: 40 }, (_, i) => `1,234,56${i}`)], total); assert.equal(sum(many), total); assert.ok(many.every((x) => x > 0));
});

test('② 표 꼴의 열 수가 새 표와 다르면 꼴의 표 폭 안에서 글 길이로 · 같으면 예시 너비 그대로', () => {
  const ex = blank(); ex.insertTableAfter(0, 0, { rows: [['구분', '내용', '비고란'], ['가', '나', '다'], ['라', '마', '바']], headerRows: 1 }); fin(ex);
  const key = ex.tables()[0].key; ex.editTable(key, [{ op: 'col_widths', widths: [20, 30, 100], total_mm: 150 }]);
  const look = extractTableLook(ex, key, { header_rows: 1 }); assert.deepEqual(look.col_widths_mm.map(Math.round), [20, 30, 100]);
  const make = (rows) => { const d = blank(); const r = d.insertTableAfter(0, 0, { rows, headerRows: 1 }); applyTableLook(d, r.tableKey, look, { headerRows: 1, lastLabel: rows.at(-1)[0] }); return widthsOf(d, r.tableKey).map((x) => x / MM); };
  const four = make(ROWS);
  assert.ok(Math.abs(sum(four) - 150) < 0.2, `표 폭은 꼴 그대로: ${four}`);
  assert.equal(four.indexOf(Math.max(...four)), 1, `가장 긴 글의 열이 가장 넓다: ${four}`); assert.ok(four[1] > 80, String(four)); assert.ok(four[3] < 30, `짧은 끝 열은 좁다(그 전에는 100mm): ${four}`);
  // 열 수가 같으면 기관 서식이 저장한 너비 그대로 — 그 너비로 두면 표가 글 길이로 나눈 것의 1.5배 넘게 길어지는 때만 글 길이로(운영 실험의 그런 표 다섯을 AI 가 모두 손으로 고쳤다)
  assert.deepEqual(make([['구분', '내용', '비고란'], ['가', '짧은 내용 글', '비고 글이 조금 있다']]).map(Math.round), [20, 30, 100]);
  const off = [['구분', '내용', '비고란'], ['가', ROWS[1][1], '다'], ['나', ROWS[2][1], '라']]; const moved = make(off); assert.ok(moved[1] > 90 && Math.abs(sum(moved) - 150) < 0.2, String(moved));
  // 본문이 모두 빈 열(손으로 쓸 칸)은 꼴의 너비를 지킨다
  assert.equal(Math.round(make(off.map((r, i) => [r[0], r[1], i ? '' : r[2]]))[2]), 100);
  const got = lookWidths(look, off, { headerRows: 1 }); assert.equal(got.by, 'text'); assert.ok(got.was > got.lines * 1.5, JSON.stringify(got));
});

test('③④ 칸 안 새 표도 글 길이로 · table op 의 col_widths 는 준 비율 그대로', { timeout: 120000 }, async (t) => {
  const { store, open, edit } = setup(t); const d = await open();
  const r = await edit(d, [{ op: 'table', after: 's0/p0', rows: ROWS, caption: '서버가 정한 너비' }, { op: 'table', after: 's0/p0', rows: ROWS, caption: 'AI 가 정한 너비', col_widths: [1, 2, 3, 4] }]);
  assert.ok(!r.failed, JSON.stringify(r.failed));
  let doc = await store.doc(d.id); const [a, b] = doc.tables().map((x) => widthsOf(doc, x.key));
  assert.equal(a.indexOf(Math.max(...a)), 1, `서버: ${a}`); const s = sum(b); assert.deepEqual(b.map((x) => Math.round((x / s) * 10)), [1, 2, 3, 4], `AI: ${b}`);
  // 칸 안 새 표
  const cell = doc.tables()[0].cells.find((c) => c.row === 1 && c.col === 1).refs[0];
  const q = await edit(d, [{ op: 'table', after: cell, rows: [['항목', '설명'], ['가', '칸 안에 넣은 작은 표에서 설명 글이 있는 열이 항목 열보다 넓어야 한다']] }]);
  assert.ok(!q.failed, JSON.stringify(q.failed)); doc = await store.doc(d.id);
  const inner = doc.tables().find((x) => x.key.includes('/n')); assert.ok(inner, doc.tables().map((x) => x.key).join(' ')); const w = widthsOf(doc, inner.key); assert.ok(w[1] > w[0] * 1.8, `칸 안 표: ${w}`);
  // 가로로 합치는 긴 제목 행의 글은 첫 열의 글로 세지 않는다(검증 지적 — '번호' 열이 62mm 였다)
  const title = [['이 표는 가상 시험을 위해 만든 아주 긴 제목 행이며 네 칸을 모두 합친다', '', '', ''], ['번호', '내용', '근거', '금액'], ['1', '가나다라 마바사아 자차카타', '가나다라 마바사', '1,234']];
  const z = await edit(d, [{ op: 'table', after: 's0/p0', rows: title, header_rows: 2, merges: ['r0c0:r0c3'], caption: '합친 제목 행' }]); assert.ok(!z.failed, JSON.stringify(z.failed)); doc = await store.doc(d.id);
  const head = doc.tables().find((x) => x.caption?.text?.includes('합친 제목 행')); const hw = widthsOf(doc, head.key).map((x) => x / MM); assert.ok(hw[0] < 32 && hw[0] < hw[1], `번호 열: ${hw}`);
  // 잘못 준 꼴
  const bad = await edit(d, [{ op: 'table', after: 's0/p0', rows: ROWS, col_widths: [1, 2] }]); assert.match(bad.failed[0].error, /col_widths 는 열마다 하나씩입니다\(이 표는 4열인데 2개\)/);
  assert.match(parseOps([{ op: 'table', after: 's0/p0', diagram: { cols_mm: [10], rows_mm: [10], boxes: [] }, col_widths: [1] }]).errors[0].error, /col_widths 는 주지 않는다.*열 너비는 diagram\.cols_mm/);
});

test('⑤ 한 문단에만 준 서식은 다음 스타일 없는 문단으로 번지지 않는다', { timeout: 120000 }, async (t) => {
  const { store, open, edit } = setup(t); const d = await open();
  const look = async (id) => { const doc = await store.doc(id); return doc.sections[0].bodyParas.map((p, i) => { const f = doc.inspectFormatting(`s0/p${i}`); return { text: doc.text(`s0/p${i}`, 'final'), align: f.paragraph.align, indent: f.paragraph.indentPt, bold: f.runs?.[0]?.char?.bold ?? null, style: f.styleId, size: f.runs?.[0]?.char?.sizePt ?? null }; }); };
  const at = (list, text) => list.find((x) => x.text === text);
  const r = await edit(d, [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '1. 서론', style: '&본문 1.' }, { text: '들여 쓴 본문', format: { paragraph: { indentPt: 11 } } }, { text: 'y = a + bx', format: { paragraph: { align: 'CENTER' } } }, { text: '수식 다음 본문' },
    { text: '굵은 표시 줄', format: { char: { bold: true } } }, { text: '표시 줄 다음 본문' }, { runs: [{ text: '라벨', char: { bold: true } }] }, { text: '라벨 다음 본문' }, { text: '항목', style: '&본문1)', format: { paragraph: { align: 'RIGHT' } } }] }]);
  assert.ok(!r.failed, JSON.stringify(r.failed)); let list = await look(d.id);
  assert.equal(at(list, '굵은 표시 줄').bold, true, '제 서식은 그대로'); assert.equal(at(list, '라벨').bold, true);
  assert.equal(at(list, 'y = a + bx').align, 'CENTER'); assert.equal(at(list, 'y = a + bx').indent, 0, '앞 문단의 들여쓰기도 수식으로 번지지 않는다');
  for (const text of ['수식 다음 본문', '표시 줄 다음 본문', '라벨 다음 본문']) { assert.equal(at(list, text).align, 'JUSTIFY', text); assert.equal(at(list, text).indent, 0, text); assert.equal(at(list, text).bold, false, `${text} — 굵게가 번지지 않는다: ${JSON.stringify(at(list, text))}`); }
  // 문서에 전부터 있던 문단(직접 서식 12pt·가운데) 뒤: 그 문단의 꼴을 잇는다 — 같은 목록의 앞 문단만의 서식은 빼고
  const old = fin(blank()); old.insertFinalParagraphsAfter(0, 0, ['있던 문단']); fin(old); formatRange(old, 's0/p1', { start: 0, end: 5, char: { sizePt: 12 }, paragraph: { align: 'CENTER' } });
  const e = await open(Buffer.from(docBytesSync(old)));
  const q = await edit(e, [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '첫 새 문단' }, { text: '오른쪽 줄', format: { paragraph: { align: 'RIGHT' } } }, { text: '그다음 새 문단' }] }]);
  assert.ok(!q.failed, JSON.stringify(q.failed)); list = await look(e.id);
  for (const text of ['첫 새 문단', '그다음 새 문단']) { assert.equal(at(list, text).align, 'CENTER', `${text} — 있던 문단의 정렬`); assert.equal(at(list, text).size, 12, `${text} — 있던 문단의 크기`); }
  assert.equal(at(list, '오른쪽 줄').align, 'RIGHT');
});
