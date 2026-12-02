// GenOffice 연결 시험 — 실제 GenOffice MCP(vendor/genoffice 번들 CLI)를 임시 폴더에서 띄운다. 모델·네트워크 호출 없음.
// 실행: runtime\node.exe --test integrations/genoffice/tests/bridge.test.mjs  (루트 npm test 에는 들지 않는다)
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { genofficeAvailable } from '../runtime.mjs';
import { OfficeStore } from '../office-store.mjs';
import { officeToolset, callOfficeTool, officeInstructions } from '../ai-tools.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..', '..');
const GO = path.join(ROOT, 'vendor', 'genoffice');
const SIMPLE_DOCX = path.join(GO, 'apps', 'docs', 'tests', 'pagination-corpus', 'docx', 'simple.docx'); // 标题 / 第一段。 / 第二段。

const skip = genofficeAvailable() ? false : 'vendor/genoffice 의 CLI 번들이 없음(npm run build -w @genoffice/cli) — 미검증';
const parse = (r) => JSON.parse(r.content[0].text);

async function freshStore(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-genoffice-'));
  const store = new OfficeStore({ dir });
  t.after(async () => { await store.close(); await fs.rm(dir, { recursive: true, force: true }); });
  return { store, dir };
}

async function texts(store, id) {
  const env = await store.read(id, 'docs_read', {});
  return env.detail.items.map((b) => b.text);
}

test('도구 목록 = GenOffice 도구 정의 그대로(file→doc, 편집=제안)', { skip }, async (t) => {
  const { store } = await freshStore(t);
  const tools = await officeToolset(store);
  const names = tools.map((x) => x.name).sort();
  assert.deepEqual(names, ['docs_apply', 'docs_check', 'docs_read', 'guide', 'info', 'pdf_read', 'sheet_apply', 'sheet_check', 'sheet_read', 'slides_apply', 'slides_audit', 'slides_read']);
  const sheet = tools.find((x) => x.name === 'sheet_apply');
  assert.deepEqual(Object.keys(sheet.inputSchema.properties).filter((k) => ['doc', 'sheet', 'cells', 'ops', 'file', 'out', 'force'].includes(k)).sort(), ['cells', 'doc', 'ops', 'sheet']);
  assert.ok(!/GenOffice tab/.test(sheet.description), 'GenOffice 탭 문장은 뺀다');
  const apply = tools.find((x) => x.name === 'docs_apply');
  const props = Object.keys(apply.inputSchema.properties);
  assert.ok(props.includes('doc') && props.includes('ops') && props.includes('reason') && props.includes('dry_run'));
  for (const k of ['file', 'track', 'author', 'out', 'force']) assert.ok(!props.includes(k), `${k} 는 빠져야 함`);
  assert.deepEqual(apply.inputSchema.required.slice(0, 2), ['doc', 'ops']);
  assert.ok(!/GenOffice tab/.test(apply.description), 'GenOffice 탭 문장은 뺀다');
  assert.match(apply.description, /Block indexes inside one batch are live/, 'GenOffice 설명 본문은 그대로');
  assert.match(apply.description, /one proposal/);
  // op 스키마는 GenOffice 의 것(op 마다 한 갈래)
  assert.ok(JSON.stringify(apply.inputSchema.properties.ops).includes('findReplace'));
  assert.match(officeInstructions(store), /Editing: read the file/);
  assert.deepEqual((await officeToolset(store, { kind: 'pptx' })).map((x) => x.name).sort(), ['guide', 'info', 'slides_apply', 'slides_audit', 'slides_read']);
  assert.deepEqual((await officeToolset(store, { kind: 'pdf' })).map((x) => x.name).sort(), ['info', 'pdf_read']);
});

test('DOCX: 제안 = 제안마다 작성자가 다른 Word 변경 추적 → 거절·반영·되돌리기', { skip }, async (t) => {
  const { store, dir } = await freshStore(t);
  const doc = await store.create({ name: '보고서.docx', bytes: await fs.readFile(SIMPLE_DOCX), by: '관리자' });
  assert.equal(doc.kind, 'docx');

  // 읽기 결과에 서버 폴더가 보이지 않는다
  const info = parse(await callOfficeTool(store, 'info', { doc: doc.id }));
  assert.equal(info.status, 'ok');
  const flat = JSON.stringify(info).toLowerCase().replace(/\\\\/g, '/');
  assert.ok(!flat.includes(path.basename(dir).toLowerCase()), `서버 경로가 새지 않음: ${flat}`);

  const r1 = parse(await callOfficeTool(store, 'docs_apply', {
    doc: doc.id, reason: '첫 문단 고침',
    ops: [{ op: 'findReplace', find: '第一段', replace: '첫째 문단' }, { op: 'insert_content', html: '<p>새로 넣은 문단입니다.</p>', afterBlockIndex: 2 }],
  }, { by: 'Claude', rid: 7 }));
  assert.equal(r1.status, 'ok');
  const p1 = r1.detail.proposal;
  assert.equal(p1.mode, 'tracked');
  assert.ok(p1.changes.some((c) => c.type === 'insertion' && c.text === '첫째 문단'));
  assert.ok(p1.changes.some((c) => c.type === 'deletion' && c.text === '第一段'));
  assert.ok(p1.changes.some((c) => c.text === '새로 넣은 문단입니다.'));

  // 두 번째 제안 — 앞 제안이 문서 안(변경 추적)에 있으므로 뒤 제안도 지금 문서 기준
  const p2 = parse(await callOfficeTool(store, 'docs_apply', { doc: doc.id, ops: [{ op: 'findReplace', find: '第二段', replace: '둘째 문단' }] }, { by: 'Claude', rid: 7 })).detail.proposal;
  let meta = await store.get(doc.id);
  assert.deepEqual(meta.proposals.map((p) => [p.pid, p.status, p.author]), [[1, 'pending', 'Claude · 제안 #1'], [2, 'pending', 'Claude · 제안 #2']]);
  const revs = (await store.read(doc.id, 'docs_read', { revisions: true })).detail.revisions;
  assert.deepEqual([...new Set(revs.map((r) => r.author))].sort(), ['Claude · 제안 #1', 'Claude · 제안 #2']);

  // [거절] #1 → #1 의 글만 원래대로, #2 는 그대로 대기
  await store.reject(doc.id, p1.pid, '관리자');
  let tx = await texts(store, doc.id);
  assert.equal(tx[1], '第一段。');
  assert.ok(!tx.includes('새로 넣은 문단입니다.'));
  const left = (await store.read(doc.id, 'docs_read', { revisions: true })).detail.revisions;
  assert.ok(left.length > 0 && left.every((r) => r.author === 'Claude · 제안 #2'));

  // [반영] #2 → 변경 추적 없이 '둘째 문단'
  await store.apply(doc.id, p2.pid, '관리자');
  tx = await texts(store, doc.id);
  assert.equal(tx[2], '둘째 문단。');
  assert.equal(((await store.read(doc.id, 'docs_read', { revisions: true })).detail.revisions || []).length, 0);

  // [되돌리기] #2 → '第二段' 으로
  await store.undo(doc.id, p2.pid, '관리자');
  tx = await texts(store, doc.id);
  assert.equal(tx[2], '第二段。');
  meta = await store.get(doc.id);
  assert.deepEqual(meta.proposals.map((p) => p.status), ['rejected', 'undone']);
  await assert.rejects(store.apply(doc.id, p1.pid), (e) => e.code === 'STATE');
  await store.apply(doc.id, p2.pid, '관리자', { expectedStatus: 'undone' });
  assert.equal((await texts(store, doc.id))[2], '둘째 문단。');
  await store.undo(doc.id, p2.pid);
  await store.reject(doc.id, p2.pid, '관리자', { expectedStatus: 'undone' });
  assert.equal((await texts(store, doc.id))[2], '第二段。');
  assert.equal(((await store.read(doc.id, 'docs_read', { revisions: true })).detail.revisions || []).length, 0);

  // 반영 뒤에 문단 위치를 기준으로 한 제안이 들어왔으면 그 앞 반영은 되돌리지 않는다(STALE) — 그 제안을 거절하면 다시 된다
  const p3 = (await store.propose(doc.id, { tool: 'docs_apply', ops: [{ op: 'findReplace', find: '标题', replace: '제목' }] }));
  await store.apply(doc.id, p3.pid);
  const p4 = (await store.propose(doc.id, { tool: 'docs_apply', ops: [{ op: 'insert_content', html: '<p>끝 문단</p>' }] }));
  await assert.rejects(store.undo(doc.id, p3.pid), (e) => e.code === 'STALE' && /#4/.test(e.message));
  assert.equal((await texts(store, doc.id))[0], '제목', '거절된 되돌리기는 문서를 바꾸지 않음');
  await store.reject(doc.id, p4.pid);
  await store.undo(doc.id, p3.pid);
  const after = await texts(store, doc.id);
  assert.equal(after[0], '标题');
  assert.ok(!after.includes('끝 문단'));

  // 반영할 때 다른 작성자의 변경 추적이 이미 있었던 경우, 두 반영을 역순으로 되돌려도 그 추적이 다시 나타나지 않는다.
  const a = await store.propose(doc.id, { tool: 'docs_apply', ops: [{ op: 'findReplace', find: '第一段', replace: '본문 하나' }], by: 'Claude' });
  const b = await store.propose(doc.id, { tool: 'docs_apply', ops: [{ op: 'findReplace', find: '第二段', replace: '본문 둘' }], by: 'Codex' });
  await store.apply(doc.id, a.pid);
  await store.apply(doc.id, b.pid);
  await store.undo(doc.id, b.pid);
  await store.undo(doc.id, a.pid);
  assert.deepEqual(await texts(store, doc.id), after);
  assert.equal(((await store.read(doc.id, 'docs_read', { revisions: true })).detail.revisions || []).length, 0);
});

test('DOCX: 잘못된 op 는 GenOffice 안내 오류 그대로, 문서·제안 그대로', { skip }, async (t) => {
  const { store } = await freshStore(t);
  const doc = await store.create({ name: 'a.docx', bytes: await fs.readFile(SIMPLE_DOCX) });
  const r = await callOfficeTool(store, 'docs_apply', { doc: doc.id, ops: [{ op: 'deleteBlocks', target: { blockIndexes: [40] } }] });
  assert.equal(r.isError, true);
  const env = parse(r);
  assert.equal(env.status, 'error');
  assert.ok(env.error && env.message, 'GenOffice 의 error·message');
  const meta = await store.get(doc.id);
  assert.equal(meta.version, 1);
  assert.equal(meta.proposals.length, 0);
  // dry_run 은 검사만
  const d = parse(await callOfficeTool(store, 'docs_apply', { doc: doc.id, dry_run: true, ops: [{ op: 'findReplace', find: '第一段', replace: 'X' }] }));
  assert.match(d.summary, /dry run/);
  assert.equal((await store.get(doc.id)).proposals.length, 0);
});

test('DOCX: 메모 = Word 메모, 편집기 저장으로 처리된 변경 추적은 settled', { skip }, async (t) => {
  const { store, dir } = await freshStore(t);
  const doc = await store.create({ name: 'a.docx', bytes: await fs.readFile(SIMPLE_DOCX) });
  await store.memo(doc.id, { at: { blockIndex: 1 }, comment: '근거 자료를 붙여 주세요', by: '검토자' });
  const comments = (await store.read(doc.id, 'docs_read', { comments: true })).detail;
  assert.ok(JSON.stringify(comments).includes('근거 자료를 붙여 주세요'));

  const p = parse(await callOfficeTool(store, 'docs_apply', { doc: doc.id, ops: [{ op: 'findReplace', find: '第一段', replace: '첫째' }] })).detail.proposal;
  // 편집기(사람)가 변경 추적을 모두 받아들이고 저장한 파일
  const work = await store.filePath(doc.id);
  const saved = path.join(dir, 'editor-save.docx');
  await store.mcp.call('docs_apply', { file: work, ops: [{ op: 'accept_changes', all: true }], out: saved, force: true });
  await store.replaceFile(doc.id, await fs.readFile(saved), '사람');
  const meta = await store.get(doc.id);
  assert.equal(meta.proposals.find((x) => x.pid === p.pid).status, 'settled');
  // 파일 통째 저장 뒤에는 그 앞 반영을 되돌리지 않는다
});

test('PPTX: 붙잡은 제안 — 반영 전 파일 그대로, 고정 ID 로 차례 무관 반영, 같은 요소면 STALE, 되돌리기', { skip }, async (t) => {
  const { store, dir } = await freshStore(t);
  const src = path.join(dir, 'src.pptx');
  await store.mcp.call('create_pptx', {
    out: src,
    ops: [
      { op: 'addElement', target: { slide: 0 }, kind: 'textbox', offset: { x: '1in', y: '1in', cx: '8in', cy: '1in' }, paragraphs: [{ runs: [{ text: '분기 보고' }] }] },
      { op: 'addBlankSlide', target: { slide: 0 } },
      { op: 'addElement', target: { slide: 1 }, kind: 'textbox', offset: { x: '1in', y: '1in', cx: '8in', cy: '2in' }, paragraphs: [{ runs: [{ text: '매출이 늘었습니다.' }] }] },
    ],
  });
  const deck = await store.create({ name: '발표.pptx', bytes: await fs.readFile(src) });
  const read = parse(await callOfficeTool(store, 'slides_read', { doc: deck.id }));
  const [s1, s2] = read.detail.pages;
  const e1 = s1.elements[0].id; const e2 = s2.elements[0].id;

  const pa = parse(await callOfficeTool(store, 'slides_apply', { doc: deck.id, ops: [{ op: 'setText', target: { slide: s1.id, el: e1 }, paragraphs: [{ runs: [{ text: '3분기 보고' }] }] }] })).detail.proposal;
  const pb = parse(await callOfficeTool(store, 'slides_apply', { doc: deck.id, ops: [{ op: 'setText', target: { slide: s2.id, el: e2 }, paragraphs: [{ runs: [{ text: '매출이 12% 늘었습니다.' }] }] }] })).detail.proposal;
  const pc = parse(await callOfficeTool(store, 'slides_apply', { doc: deck.id, ops: [{ op: 'setText', target: { slide: s1.id, el: e1 }, paragraphs: [{ runs: [{ text: '4분기 보고' }] }] }] })).detail.proposal;
  assert.equal(pa.mode, 'held');
  assert.deepEqual(pa.changes[0], { type: 'element', slide: s1.id, el: e1, before: '분기 보고', after: '3분기 보고' });

  const now = async () => {
    const env = await store.read(deck.id, 'slides_read', {});
    return env.detail.pages.map((p) => p.elements[0].text);
  };
  assert.deepEqual(await now(), ['분기 보고', '매출이 늘었습니다.'], '반영 전에는 파일 그대로');

  await store.apply(deck.id, pb.pid);   // 뒤 제안 먼저
  await store.apply(deck.id, pa.pid);   // 고정 ID 라 앞 제안도 그대로
  assert.deepEqual(await now(), ['3분기 보고', '매출이 12% 늘었습니다.']);
  await assert.rejects(store.apply(deck.id, pc.pid), (e) => e.code === 'STALE', '같은 요소를 그새 바꿨으면 STALE');

  const file = await store.filePath(deck.id);
  const beforeUndo = await fs.readFile(file);
  await store.undo(deck.id, pb.pid);    // 뒤에 반영된 #a 는 다른 요소 — 다시 적용해 살린다
  assert.deepEqual(await now(), ['3분기 보고', '매출이 늘었습니다.']);
  await store.reject(deck.id, pc.pid);
  const meta = await store.get(deck.id);
  assert.deepEqual(meta.proposals.map((p) => p.status), ['applied', 'undone', 'rejected']);
  const afterUndo = await fs.readFile(file);
  const decision = { expectedStatus: 'undone', expectedDecision: meta.proposals[1].log.length };
  await assert.rejects(store.apply(deck.id, pb.pid), (e) => e.code === 'STATE', '종전 화면의 뒤늦은 반영은 거절한다');
  const decisions = await Promise.allSettled([store.apply(deck.id, pb.pid, '검토자', decision), store.reject(deck.id, pb.pid, '검토자', decision)]);
  assert.deepEqual(decisions.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal(decisions[1].reason.code, 'STATE');
  assert.deepEqual(await fs.readFile(file), beforeUndo, '다른 슬라이드에 있던 후속 편집도 포함해 복원');
  await store.undo(deck.id, pb.pid);
  assert.deepEqual(await fs.readFile(file), afterUndo);
  await assert.rejects(store.apply(deck.id, pb.pid, '검토자', decision), (e) => e.code === 'STATE', '같은 상태로 돌아와도 이전 클릭은 다시 실행하지 않는다');
  const changed = await fs.readFile(src);
  await store.replaceFile(deck.id, changed, '다른 편집자');
  await assert.rejects(store.apply(deck.id, pb.pid, '검토자', { expectedStatus: 'undone' }), (e) => e.code === 'STALE');
  await store.reject(deck.id, pb.pid, '검토자', { expectedStatus: 'undone' });
  assert.deepEqual(await fs.readFile(file), changed, '재반영 충돌과 거절은 다른 편집자가 저장한 내용을 보존한다');
});

test('PDF: 읽기만(pdf_read), 편집·메모는 거절', { skip }, async (t) => {
  const { store } = await freshStore(t);
  const require = createRequire(path.join(GO, 'package.json'));
  const { PDFDocument, StandardFonts } = require('pdf-lib');
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([300, 200]);
  page.drawText('Quarterly review', { x: 20, y: 150, size: 18, font: await pdf.embedFont(StandardFonts.Helvetica) });
  const doc = await store.create({ name: 'review.pdf', bytes: Buffer.from(await pdf.save()) });
  const r = parse(await callOfficeTool(store, 'pdf_read', { doc: doc.id }));
  assert.equal(r.status, 'ok');
  assert.match(JSON.stringify(r.detail), /Quarterly review/);
  const e = await callOfficeTool(store, 'docs_apply', { doc: doc.id, ops: [{ op: 'findReplace', find: 'a', replace: 'b' }] });
  assert.equal(e.isError, true);
  assert.equal(parse(e).error, 'READ_ONLY');
  await assert.rejects(store.memo(doc.id, { comment: 'x' }), (x) => x.code === 'READ_ONLY');
});

test('XLSX: 붙잡은 제안(sheet_apply cells·ops) — 반영 전 그대로, 같은 칸이면 STALE, 범위 op 는 문서가 바뀌면 STALE, 되돌리기는 뒤 단계 다시 적용', { skip }, async (t) => {
  const { store, dir } = await freshStore(t);
  const src = path.join(dir, 'src.xlsx');
  try {
    await store.mcp.call('create_xlsx', { out: src, force: true, data: { sheets: [{ name: '매출', rows: [['지역', '1분기', '2분기'], ['서울', 120, 150], ['부산', 80, 95], ['합계', '=SUM(B2:B3)', '=SUM(C2:C3)']] }] } });
  } catch (e) { return t.skip(`xlsx 만들기 실패(xlsx-sidecar 없음?) — 미검증: ${e.message}`); }
  const book = await store.create({ name: '매출.xlsx', bytes: await fs.readFile(src) });
  const tools = (await officeToolset(store, { kind: 'xlsx' })).map((x) => x.name);
  assert.deepEqual(tools.filter((n) => n.startsWith('sheet_')).sort(), ['sheet_apply', 'sheet_check', 'sheet_read']);
  const grid = async () => (await store.read(book.id, 'sheet_read', {})).detail.rows;

  const pa = parse(await callOfficeTool(store, 'sheet_apply', { doc: book.id, sheet: '매출', cells: [{ cell: 'B2', value: 130 }], reason: '서울 1분기 고침' })).detail.proposal;
  const pb = parse(await callOfficeTool(store, 'sheet_apply', { doc: book.id, sheet: '매출', cells: [{ cell: 'C3', value: 99 }] })).detail.proposal;
  const pc = parse(await callOfficeTool(store, 'sheet_apply', { doc: book.id, sheet: '매출', cells: [{ cell: 'B2', value: 140 }] })).detail.proposal;
  const pd = parse(await callOfficeTool(store, 'sheet_apply', { doc: book.id, ops: [{ op: 'set_range', sheet: '매출', start: 'A5', values: [['대구', 10, 20]] }] })).detail.proposal;
  assert.equal(pa.mode, 'held');
  assert.equal(pa.changes[0].text, '매출!B2 = 130');
  const held = (await store.get(book.id)).proposals;
  assert.deepEqual(held[0].targets, [{ ref: '매출!B2', before: JSON.stringify([120, null]) }]);
  assert.equal(held[3].positional, true);
  assert.deepEqual((await grid())[1], ['서울', 120, 150], '반영 전에는 파일 그대로');

  await store.apply(book.id, pb.pid);   // 뒤 제안 먼저(다른 칸)
  await store.apply(book.id, pa.pid);   // 칸 주소라 앞 제안도 그대로
  assert.deepEqual((await grid()).slice(1, 3), [['서울', 130, 150], ['부산', 80, 99]]);
  await assert.rejects(store.apply(book.id, pc.pid), (e) => e.code === 'STALE' && /매출!B2/.test(e.message), '같은 칸을 그새 바꿨으면 STALE');
  await assert.rejects(store.apply(book.id, pd.pid), (e) => e.code === 'STALE', '범위 op 는 문서가 바뀌었으면 STALE');

  await store.undo(book.id, pb.pid);    // 뒤에 반영된 #a 는 다른 칸 — 다시 적용해 살린다
  assert.deepEqual((await grid()).slice(1, 3), [['서울', 130, 150], ['부산', 80, 95]]);
  await store.reject(book.id, pc.pid);
  await store.reject(book.id, pd.pid);
  const meta = await store.get(book.id);
  assert.deepEqual(meta.proposals.map((p) => p.status), ['applied', 'undone', 'rejected', 'rejected']);
  // 잘못된 칸 주소는 GenOffice 안내 오류 그대로, 제안 안 생김
  const bad = await callOfficeTool(store, 'sheet_apply', { doc: book.id, sheet: '없는시트', cells: [{ cell: 'A1', value: 1 }] });
  assert.equal(bad.isError, true);
  assert.equal((await store.get(book.id)).proposals.length, 4);
  // dry_run: GenOffice 의 cells 꼴은 dry_run 을 무시하고 파일을 쓴다 — 우리는 버릴 사본에 써 보므로 작업 파일 그대로
  const dry = parse(await callOfficeTool(store, 'sheet_apply', { doc: book.id, sheet: '매출', cells: [{ cell: 'A1', value: '바뀜' }], dry_run: true }));
  assert.equal(dry.status, 'ok');
  assert.equal((await grid())[0][0], '지역');
  assert.equal((await store.get(book.id)).proposals.length, 4);
});
