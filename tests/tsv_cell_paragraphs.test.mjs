// [hwpx-cowork] 2026-12-20 TSV 칸 글의 뜻(사용자 결정 — 'tsv 칸 안 문단 경계는 \n 으로 통일, 엔터 기호(⏎)가 줄바꿈, \n 자체를 문단 변경으로 취급'):
//   읽기 — 칸 안 문단 경계 = 인용한 칸 안 줄바꿈, 문단 안 줄바꿈(hp:lineBreak) = ' ⏎ '(engine/table.js cellShownText — 본문 보기와 같은 표지)
//   쓰기 — 새 표 rows·줄·칸 넣기 values 의 줄바꿈 = 칸 안 문단 나눔, ⏎ = 문단 안 줄바꿈(server/mcp2/ops.js viewBreaks 'cell')
// 2026-12-21 사용자 결정 둘:
//   ① 엔진·REST 도 같은 뜻 — 칸 글의 '\n'(과 문단 구분자) = 칸 안 문단 나눔, 줄 구분자 = 문단 안 줄바꿈(engine/table.js cellParagraphs).
//      12-20 까지 저장된 제안('\n' = 문단 안 줄바꿈)은 문서를 처음 열 때 한 번 옮긴다(server/service.js migrateCellBreaks·_migrateCellBreaks — 표시 meta.cellBreaks)
//   ② 표 칸 문단의 글 '일부'를 바꾸는 replace 의 줄바꿈도 칸 안 문단 나눔(글만 든 문단일 때 — 개체·부호가 든 문단은 예전처럼 줄 나눔 + 알림)
// 계기: 운영 문서 mxvuxwgxb5a203 — 예시 칸(문단 셋)을 TSV 대로 베낀 새 표 칸이 한 문단 + 줄바꿈 둘로 들어가 내어쓰기 칸에서 둘째 항목부터 밀렸다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { cellShownText, cellParagraphs, legacyCellText } from '../engine/table.js';
import { parseOps, prepareOps, viewBreaks } from '../server/mcp2/ops.js';
import { tsvTableLines } from '../server/mcp2/tsv-view.js';
import { Service, migrateCellBreaks } from '../server/service.js';
import { Store } from '../server/store.js';
import { formCellDoc } from './helpers/form-cell-doc.mjs';
import { LB, PS } from './helpers/cell-breaks.mjs';
import { root } from './helpers/server.mjs';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const blank = () => loadDoc(fs.readFileSync(BLANK));
const cellOf = (doc, key, row, col) => doc.tables({ cellTexts: true }).find((t) => t.key === key).cells.find((c) => c.row === row && c.col === col);
const breaksIn = (doc, key) => { const { sec, t } = doc._tableTarget(key); return (sec.xml.slice(t.start, t.end).match(/<hp:lineBreak\/>/g) || []).length; };
// MCP 길과 같게: parseOps 가 푼 table op 의 rows 로 표를 만든다
function tableFromOp(doc, rows) {
  const parsed = parseOps([{ op: 'table', after: 's0/p0', rows, header_rows: 0 }]);
  assert.equal(parsed.errors?.length || 0, 0, JSON.stringify(parsed.errors));
  const op = parsed.ok[0].op;
  return { op, key: doc.insertTableAfter(0, 0, { rows: op.rows, headerRows: 0 }).tableKey };
}
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
function setup(t, bytes = fs.readFileSync(BLANK)) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-cell-para-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } };
  const store = new Store(path.join(tmp, 'store'));
  const mk = () => new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'cells.hwpx', bytes, by: user.name }).id;
  return { store, service: mk(), mk, docId };
}

test('쓰기(MCP): 새 표 rows 의 줄바꿈 = 칸 안 문단, ⏎ = 문단 안 줄바꿈 — 표지가 없으면 받은 글 그대로', () => {
  assert.equal(viewBreaks('▪ 가\n▪ 나', 'cell'), '▪ 가\n▪ 나');
  assert.equal(viewBreaks('가 ⏎ 나', 'cell'), `가${LB}나`);
  assert.equal(viewBreaks('가\r\n나 ¶ 다', 'cell'), '가\n나\n다');
  assert.equal(viewBreaks('한 줄', 'cell'), '한 줄');
  // 본문 쓰기(with)와 같은 풀이, 찾기(find)는 원문의 '\n'
  assert.equal(viewBreaks('가 ⏎ 나', 'with'), `가${LB}나`);
  assert.equal(viewBreaks('가 ⏎ 나', 'find'), '가\n나');
  assert.equal(viewBreaks('가\n나', 'with'), '가\n나');

  const doc = blank();
  const { op, key } = tableFromOp(doc, [['구분', '▪ 첫 항목\n▪ 둘째 항목\n▪ 셋째 항목'], ['머리 ⏎ 둘째 줄', '한 문단']]);
  assert.equal(op.rows[0][1], '▪ 첫 항목\n▪ 둘째 항목\n▪ 셋째 항목');
  const items = cellOf(doc, key, 0, 1);
  assert.equal(items.refs.length, 3, '줄마다 칸 안 문단 하나');
  assert.deepEqual(items.texts, ['▪ 첫 항목', '▪ 둘째 항목', '▪ 셋째 항목']);
  const head = cellOf(doc, key, 1, 0);
  assert.equal(head.refs.length, 1, '⏎ 는 문단을 나누지 않는다');
  assert.equal(head.texts[0], '머리\n둘째 줄');
  assert.equal(breaksIn(doc, key), 1, '⏎ = hp:lineBreak 하나');
});

test('엔진: 칸 글의 줄바꿈·문단 구분자 = 칸 안 문단 나눔, 줄 구분자 = 문단 안 줄바꿈 — 예전 뜻의 글은 legacyCellText 로 옮긴다', () => {
  assert.deepEqual(cellParagraphs(`가\r\n나${PS}다${LB}라`), ['가', '나', `다${LB}라`]);
  assert.deepEqual(cellParagraphs(''), ['']);
  // 예전 뜻('\n' = 문단 안 줄바꿈, 문단 구분자 = 칸 안 문단) → 지금 뜻
  assert.equal(legacyCellText(`머리\n둘째 줄${PS}둘째 문단`), `머리${LB}둘째 줄\n둘째 문단`);
  assert.equal(legacyCellText('한 줄'), '한 줄');

  const doc = blank();
  const key = doc.insertTableAfter(0, 0, { rows: [['가\n나', `첫 문단${PS}둘째 문단${LB}줄바꿈`, '보통']], headerRows: 0 }).tableKey;
  assert.deepEqual(cellOf(doc, key, 0, 0).texts, ['가', '나']);
  assert.deepEqual(cellOf(doc, key, 0, 1).texts, ['첫 문단', '둘째 문단\n줄바꿈']);
  assert.equal(breaksIn(doc, key), 1);
  // 열 너비 어림은 문단·줄마다 한 줄로 센다(긴 한 줄로 보지 않는다)
  const wide = blank().insertTableAfter(0, 0, { rows: [['가', '가나다라마바사아자차카타파하'.repeat(3)]], headerRows: 0 });
  assert.ok(wide.tableKey);
});

test('읽기: 칸 안 문단 경계는 인용한 줄바꿈, 문단 안 줄바꿈은 ⏎ — 읽은 글을 그대로 쓰면 같은 칸이 된다', () => {
  const doc = blank();
  const key = doc.insertTableAfter(0, 0, { rows: [[`가${LB}나`, `첫 문단\n둘째 문단${LB}줄바꿈`, '보통']], headerRows: 0 }).tableKey;
  const cells = doc.tables({ cellTexts: true }).find((x) => x.key === key).cells;
  assert.equal(cellShownText(cells[0]), '가 ⏎ 나');
  assert.equal(cellShownText(cells[1]), '첫 문단\n둘째 문단 ⏎ 줄바꿈');
  assert.equal(cellShownText({ text: '예전 꼴' }), '예전 꼴', 'texts 가 없는 칸은 text 그대로');
  const t = doc.tables({ cellTexts: true }).find((x) => x.key === key);
  const lines = tsvTableLines(t).filter((l) => l.kind === 'tsv').map((l) => l.text);
  assert.deepEqual(lines, ['가 ⏎ 나\t"첫 문단\n둘째 문단 ⏎ 줄바꿈"\t보통']);
  // 읽은 칸 글을 새 표 rows 로 그대로 내면 문단·줄바꿈이 같다
  const doc2 = blank();
  const { key: k2 } = tableFromOp(doc2, [cells.map(cellShownText)]);
  const again = doc2.tables({ cellTexts: true }).find((x) => x.key === k2).cells;
  assert.deepEqual(again.map((c) => c.texts), cells.map((c) => c.texts));
});

test('쓰기: 줄·칸 넣기 values 도 칸 뜻 — table_edit 와 새 표의 edits 모두', () => {
  const parsed = parseOps([
    { op: 'table_edit', table: 's0/p1#t0', ops: [{ op: 'insert_rows', row: 0, values: [['합계', '▪ 가\n▪ 나', '줄 ⏎ 바꿈']] }] },
  ]);
  assert.equal(parsed.errors?.length || 0, 0, JSON.stringify(parsed.errors));
  const vals = parsed.ok[0].op.ops[0].values[0];
  assert.deepEqual(vals, ['합계', '▪ 가\n▪ 나', `줄${LB}바꿈`]);

  const doc = blank();
  const key = doc.insertTableAfter(0, 0, { rows: [['머리', '값', '비고']], headerRows: 1 }).tableKey;
  doc.editTable(key, parsed.ok[0].op.ops);
  const made = doc.tables({ cellTexts: true }).find((x) => x.key === key).cells.filter((c) => c.row === 1);
  assert.deepEqual(made.map((c) => c.texts), [['합계'], ['▪ 가', '▪ 나'], ['줄\n바꿈']]);
});

test('표 목록의 칸 문단별 글(texts)은 물을 때만 — REST 표 목록 등 tables() 의 응답 꼴은 그대로', () => {
  const doc = blank();
  const key = doc.insertTableAfter(0, 0, { rows: [['가\n나']], headerRows: 0 }).tableKey;
  const plain = doc.tables().find((x) => x.key === key).cells[0];
  assert.deepEqual(Object.keys(plain).sort(), ['col', 'colSpan', 'header', 'refs', 'row', 'rowSpan', 'text']);
  assert.equal(plain.text, '가\n나');
  assert.deepEqual(doc.tables({ cellTexts: true }).find((x) => x.key === key).cells[0].texts, ['가', '나']);
});

test('REST·서비스 길: 표 제안 rows 의 줄바꿈 = 칸 안 문단, 줄 구분자 = 문단 안 줄바꿈 — 반영한 표가 그 꼴', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t);
  const p = await service.propose(docId, { type: 'table', afterRef: 's0/p0', table: { rows: [['구분', '▪ 가\r\n▪ 나\n▪ 다'], [`머리${LB}둘째 줄`, '끝']], headerRows: 0 } }, user, 'claude-code');
  assert.equal(p.table.rows[0][1], '▪ 가\n▪ 나\n▪ 다', '저장 꼴: 줄 끝만 고른다');
  await service.applyProposal(docId, p.pid, user);
  const after = (await service.listProposals(docId)).find((x) => x.pid === p.pid);
  assert.equal(after.status, 'applied');
  const doc = await store.doc(docId);
  assert.deepEqual(cellOf(doc, after.tableKey, 0, 1).texts, ['▪ 가', '▪ 나', '▪ 다']);
  assert.deepEqual(cellOf(doc, after.tableKey, 1, 0).texts, ['머리\n둘째 줄']);
  assert.equal(store.readMeta(docId).cellBreaks, 1, '새 문서는 처음부터 지금 뜻');
});

test('옮기기(순수): 12-20 까지 저장된 제안의 칸 글을 예전 뜻 그대로 지금 꼴로 — 새 표·edits·표 고치기·칸 안 새 표·쪽 구성 묶음·fill 안 op', () => {
  const meta = { proposals: [
    { pid: 1, type: 'table', table: { rows: [['머리\n둘째 줄', `가${PS}나`], ['한 줄', '']], edits: [{ op: 'insert_rows', row: 1, values: [['합\n계', '1']] }] } },
    { pid: 2, type: 'table_edit', tableEdit: { ops: [
      { op: 'insert_cols', col: 1, values: [['가\r\n나', '다']] },
      { op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: [{ keep: 0 }, { table: { rows: [['안\n쪽']] }, near: 0 }, { text: '글\n그대로' }] },
      { op: 'merge', range: { row_from: 0, row_to: 0, col_from: 0, col_to: 1 } },
    ] } },
    { pid: 3, type: 'page_layout', pageLayout: { ops: [
      { op: 'table_like', after: 's0/p0', rows: [['본\n보기']], edits: [{ op: 'insert_rows', row: 0, values: [['넣\n음']] }] },
      { op: 'skeleton', after: 's0/p0', edits: [{ table: 's0/p1#t0', ops: [{ op: 'insert_rows', row: 0, values: [['뼈\n대']] }] }], fill: [
        { find: '가\n나', with: '다\n라' },
        { op: 'table', after: 's0/p1', rows: [['날\n것', '¶ 그대로']], edits: [{ op: 'insert_rows', row: 0, values: [['값\n둘']] }] },
        { op: 'table_edit', table: 's0/p1#t0', ops: [{ op: 'insert_cols', col: 0, values: [['셋\n넷']] }] },
        { op: 'table', after: 's0/p1', diagram: { cols_mm: [40], rows_mm: [10], boxes: [{ at: 'r0c0', text: '상\n자' }, { at: 'r0c0' }] } },
        { op: 'replace', at: 's0/p0', find: '가', with: '나\n다' },
      ] },
    ] } },
    { pid: 4, type: 'replace', ref: 's0/p0', find: '가', replace: '나\n다' },
  ] };
  const n = migrateCellBreaks(meta);
  const [a, b, c, d] = meta.proposals;
  assert.deepEqual(a.table.rows, [[`머리${LB}둘째 줄`, '가\n나'], ['한 줄', '']], '새 표: 줄바꿈 → 줄 구분자, 문단 구분자 → 줄바꿈');
  assert.deepEqual(a.table.edits[0].values, [['합 계', '1']], '줄·칸 넣기 values: 예전에는 줄바꿈을 빈칸으로 접었다');
  assert.deepEqual(b.tableEdit.ops[0].values, [['가 나', '다']]);
  assert.deepEqual(b.tableEdit.ops[1].paragraphs[1].table.rows, [[`안${LB}쪽`]], '칸 안 새 표');
  assert.equal(b.tableEdit.ops[1].paragraphs[2].text, '글\n그대로', '칸 문단 항목의 글(항목 하나 = 문단 하나)은 그대로');
  const [like, sk] = c.pageLayout.ops;
  assert.deepEqual(like.rows, [[`본${LB}보기`]]); assert.deepEqual(like.edits[0].values, [['넣 음']]);
  assert.deepEqual(sk.edits[0].ops[0].values, [['뼈 대']]);
  assert.deepEqual(sk.fill[0], { find: '가\n나', with: '다\n라' }, '글 바꾸기 fill 은 그대로');
  assert.deepEqual(sk.fill[1].rows, [['날 ⏎ 것', '¶ 그대로']], 'fill 안 op 는 반영 때 다시 풀린다 — 줄바꿈을 보기 표지 ⏎ 로');
  assert.deepEqual(sk.fill[1].edits[0].values, [['값 둘']]);
  assert.deepEqual(sk.fill[2].ops[0].values, [['셋 넷']]);
  assert.deepEqual(sk.fill[3].diagram.boxes, [{ at: 'r0c0', text: '상 ⏎ 자' }, { at: 'r0c0' }], 'fill 안 도식 표의 상자 글도 ⏎ 로');
  assert.equal(sk.fill[4].with, '나\n다', '본문 바꿈은 그대로');
  assert.equal(d.replace, '나\n다');
  assert.equal(n, 12, '고친 칸 글 수(새 표 2 + edits 1 · 표 고치기 1 + 칸 안 새 표 1 · table_like 2 · skeleton edits 1 · fill 안 표 2 + 표 고치기 1 + 도식 상자 1)');
  assert.equal(migrateCellBreaks({ proposals: [] }), 0); assert.equal(migrateCellBreaks({}), 0);
});

test('서버: 예전 뜻으로 저장된 대기 표 제안은 문서를 처음 열 때 한 번 옮기고(cellBreaks 표시·기록 한 줄), 반영하면 예전 뜻 그대로의 표가 된다', { timeout: 120000 }, async (t) => {
  const { store, service, mk, docId } = setup(t);
  // 지금 뜻으로 만든 제안을 예전 서버가 남긴 꼴로 되돌려 적는다: '머리⏎둘째 줄' 은 '\n', 칸 안 문단은 문단 구분자, 표시 없음
  const p = await service.propose(docId, { type: 'table', afterRef: 's0/p0', table: { rows: [[`머리${LB}둘째 줄`, '가\n나']], headerRows: 0 } }, user, 'claude-code');
  const meta = store.readMeta(docId);
  delete meta.cellBreaks;
  meta.proposals.find((x) => x.pid === p.pid).table.rows = [['머리\n둘째 줄', `가${PS}나`]];
  store.saveMeta(meta);
  const fresh = mk();
  await fresh._load(docId);
  const moved = store.readMeta(docId);
  assert.equal(moved.cellBreaks, 1);
  assert.deepEqual(moved.proposals.find((x) => x.pid === p.pid).table.rows, [[`머리${LB}둘째 줄`, '가\n나']]);
  assert.ok((moved.activity || []).some((x) => x.type === 'migrate.cellBreaks'), '기록 한 줄');
  await fresh.applyProposal(docId, p.pid, user);
  const after = (await fresh.listProposals(docId)).find((x) => x.pid === p.pid);
  const doc = await store.doc(docId);
  assert.deepEqual(cellOf(doc, after.tableKey, 0, 0).texts, ['머리\n둘째 줄'], '예전 줄바꿈은 문단 안 줄바꿈 그대로');
  assert.deepEqual(cellOf(doc, after.tableKey, 0, 1).texts, ['가', '나'], '예전 칸 안 문단은 문단 그대로');
  // 다시 열어도 두 번 옮기지 않는다
  await mk()._load(docId);
  assert.deepEqual(store.readMeta(docId).proposals.find((x) => x.pid === p.pid).table.rows, [[`머리${LB}둘째 줄`, '가\n나']]);
});

test('칸 일부 바꿈: with 의 줄바꿈 = 칸 안 문단 나눔 — 첫 줄은 그 문단의 글 바꿈, 뒤 줄은 새 칸 문단(부분 강조·같은 호출의 다른 바꿈과 함께 간다)', { timeout: 120000 }, async (t) => {
  // 머리 칸 「안건 및⏎회의내용」(문단 하나·문단 안 줄바꿈 하나)에 항목을 덧붙이는 부분 바꿈: 그 문단은 그대로, 새 칸 문단 하나
  const { doc, key } = await formCellDoc();
  const head = cellOf(doc, key, 2, 0);
  assert.deepEqual(head.texts, ['안건 및\n회의내용']);
  const prep = (d, ops) => { const parsed = parseOps(ops); assert.deepEqual(parsed.errors, []); return prepareOps(d, parsed.ok, { textRanges: true }); };
  const inputsOf = (out) => out.steps.flatMap((s) => (s.kind === 'proposals' ? s.items : [])).map((x) => x.input);
  const out = prep(doc, [{ op: 'replace', at: head.refs[0], find: '회의내용', with: '회의내용\n▪ 덧붙인 항목 ⏎ 둘째 줄' }]);
  assert.deepEqual(out.errors, []);
  const edits = inputsOf(out);
  assert.deepEqual(edits.map((x) => x.type), ['table_edit'], '그 문단의 글은 그대로라 글 바꿈 제안이 없다');
  assert.deepEqual(edits[0].tableEdit.ops[0].paragraphs, [{ keep: 0 }, { text: `▪ 덧붙인 항목${LB}둘째 줄`, near: 0 }]);
  assert.ok(out.notes.some((n) => /새 칸 문단 1개로 넣었습니다/.test(n.note)), JSON.stringify(out.notes));

  // 문단 가운데를 가르기(뒤에 글이 남는 자리): 찾은 자리부터 문단 끝까지를 첫 줄로 바꾸고, 뒤 글은 마지막 새 문단으로 — 원래 있던 문단 안 줄바꿈은 줄바꿈으로 남는다
  const mid = prep(doc, [{ op: 'replace', at: head.refs[0], find: '안건', with: '안건\n▪ 사이' }]);
  const midIn = inputsOf(mid);
  assert.deepEqual(midIn.filter((x) => x.type === 'replace').map((x) => [x.find, x.replace]), [['안건 및\n회의내용', '안건']]);
  assert.deepEqual(midIn.find((x) => x.type === 'table_edit').tableEdit.ops[0].paragraphs, [{ keep: 0 }, { text: `▪ 사이 및${LB}회의내용`, near: 0 }]);

  // 서버에서 반영까지(어느 차례로든): 문단 둘, 첫 문단의 줄바꿈은 그대로
  for (const order of ['as-made', 'reverse']) {
    const bytes = Buffer.from(await (await formCellDoc()).doc.save());
    const { store, service, docId } = setup(t, bytes);
    const live = await store.doc(docId);
    const ref = cellOf(live, key, 2, 0).refs[0];
    const items = prep(live, [{ op: 'replace', at: ref, find: '안건', with: '안건\n▪ 사이' }]).steps.flatMap((s) => (s.kind === 'proposals' ? s.items : []));
    const made = [];
    for (const it of items) made.push(await service.propose(docId, it.input, user, 'claude-code'));
    for (const p of order === 'reverse' ? [...made].reverse() : made) await service.applyProposal(docId, p.pid, user);
    const now = await store.doc(docId);
    assert.deepEqual(cellOf(now, key, 2, 0).texts, ['안건', '▪ 사이 및\n회의내용'], order);
  }

  // 책갈피(부호)가 든 문단: 문단 끝에 덧붙이기는 그대로 된다(그 문단을 다시 쓰지 않는다), 뒤에 글이 남는 자리는 옮기면 부호를 잃을 수 있어 예전처럼 줄 나눔 + 알림
  const marked = await formCellDoc({ bookmarkAt: 1 });
  const body = cellOf(marked.doc, marked.key, 2, 1);
  const text = body.texts[1]; const lastTwo = [...text].slice(-2).join(''); const firstTwo = [...text].slice(0, 2).join('');
  const end = prep(marked.doc, [{ op: 'replace', at: body.refs[1], find: lastTwo, occurrence: text.split(lastTwo).length - 1, with: `${lastTwo}\n새 줄` }]);
  assert.deepEqual(inputsOf(end).map((x) => x.type), ['table_edit']);
  const kept = prep(marked.doc, [{ op: 'replace', at: body.refs[1], find: firstTwo, with: `${firstTwo}\n새 줄` }]);
  assert.deepEqual(inputsOf(kept).map((x) => [x.type, x.ref]), [['replace', body.refs[1]]]);
  assert.ok(kept.notes.some((n) => /개체·부호·변경 추적이 든 문단/.test(n.note) && /줄 나눔\(같은 문단\)/.test(n.note)), JSON.stringify(kept.notes));
});
