// tests/mcp_format_stage1.test.mjs — 서식 작업 1단계(2026-12-10 — 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md §5.1, 설계 docs/MCP_REDESIGN_2026-11-16.md §39.1).
// 도구 정확성·효율: ① 같은 꼴 문단 고르기 {same_as} ② 예시 문단으로 스타일 짓기 define.from ③ 구역 쪽 설정 한 번에 setup_from ④ 쪽 설정을 바꾼 구역의 표·그림 맞추기 fit
// ⑤ 있는 문단의 역할 간격 format.writing ⑥ 탭 ⑦ 캡션 없는 배치용 표의 번호 셈 ⑧ 거절하던 길(본보기 표의 단위·주석·병합 · 여러 구역 범위 · 표 꼴로 못 담는 표 · 고정 꼴의 total_row · 쪽 그림 시간)
// 엔진 몸통은 순수 함수로, MCP 길은 임시 서버(빈 포트·임시 data·모의 AI)에서만 — 운영 data/·config.json 을 쓰지 않는다. 문서는 모두 가상(tests/helpers/agency-fixtures.mjs·이 파일).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { editPageLayout, remapLayoutOps, layoutOpsRefs } from '../engine/page-layout.js';
import { formatParagraphs, formattingCatalog } from '../engine/formatting.js';
import { sameShapeRefs } from '../server/mcp2/format-stage1.js';
import { unnumberLayoutTables } from '../engine/agency/layout-tables.js';
import { trimAround } from '../server/mcp2/preview.js';
import { sectionTextWidth } from '../engine/table.js';
import { LOGO_A } from './helpers/agency-fixtures.mjs';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const MM = 7200 / 25.4;
const last = (doc) => doc.sections[0].bodyParas.length - 1;
const accept = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const tableOf = (doc, key) => doc.tables().find((t) => t.key === key);
const tblXml = (doc, key) => { const sec = doc.sections[Number(/^s(\d+)/.exec(key)[1])]; const t = doc._tableIndex(sec).tables.find((x) => x.key === key); return { sec, t, xml: sec.xml.slice(t.start, t.end) }; };
const widthOf = (doc, key) => Number(/<hp:sz width="(\d+)"/.exec(tblXml(doc, key).xml)[1]);
const colWidths = (doc, key) => { const { t } = tblXml(doc, key); return t.cells.filter((c) => c.row === 0).sort((a, b) => a.col - b.col).map((c) => c.width); };

/** 가상 보고서: 제목·본문 줄 + 본문 폭 그대로의 3열 표(칸 글 한 줄) + 본문 폭 그림 */
function wideDoc() {
  const doc = loadDoc(blankBytes());
  doc.insertFinalParagraphsAfter(0, 0, ['□ 추진 배경', '○ 시험 운영 결과를 정리함', '○ 대상 기관 12곳', '□ 주요 내용', '○ 신청 절차 줄임']); accept(doc);
  doc.insertTableAfter(0, last(doc), { rows: [['구분', '현행 제도의 내용', '개선'], ['신청', '4단계 신청 절차', '2단계']], headerRows: 1 }); accept(doc);
  const key = doc.tables().at(-1).key;
  doc.editTable(key, [{ op: 'col_widths', widths: [1, 3, 2] }]);
  doc.insertPictureAfter(0, last(doc), { data: LOGO_A, widthMm: 300 }); accept(doc);
  return { doc, key };
}

test('① 같은 꼴 문단: same_as 의 열쇠는 style_profile 꼴 묶음과 같다(스타일·문단 모양·주된 글자 모양) · 구역·범위로 좁힌다', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  const body = doc.sections[0].bodyParas.map((p) => ({ ref: p.ref, text: doc.text(p.ref, 'final') }));
  const circle = body.filter((x) => x.text.startsWith('○ ')).map((x) => x.ref);
  assert.ok(circle.length >= 3, '○ 줄이 여럿');
  const r = sameShapeRefs(doc, circle[0]);
  assert.deepEqual(r.refs.filter((x) => !x.includes('/n')), circle, '○ 줄은 모두 같은 꼴 — 다른 수준(□·-)은 들지 않는다');
  const narrow = sameShapeRefs(doc, circle[0], `${circle[0]}..${circle[1].split('/')[1]}`);
  assert.deepEqual(narrow.refs, circle.slice(0, 2));
  assert.ok(sameShapeRefs(doc, 's0/p999').error, '없는 문단은 오류');
});

test('④ fit: 용지를 좁히면 본문 폭을 넘는 표는 칸 너비 비율 그대로, 칸 글 장평도 같은 비율로 · 그림은 비율 그대로 · fit:false 는 그대로', () => {
  const { doc, key } = wideDoc();
  const before = colWidths(doc, key); const pic0 = doc.figures().at(-1);
  const r = editPageLayout(doc, [{ op: 'paper', section: 0, width_mm: 190, height_mm: 260, margins: { left: 30, right: 30 } }]);
  const body = sectionTextWidth(doc.sections[0]);
  assert.ok(Math.abs(body - 130 * MM) < 5, `본문 폭 130mm: ${body / MM}`);
  const w = widthOf(doc, key); const after = colWidths(doc, key);
  assert.ok(w <= body && w > body - 2 * MM, `표 폭이 본문 폭 안(${w / MM}mm)`);
  const ratio = (xs) => xs.map((x) => x / xs.reduce((s, v) => s + v, 0));
  ratio(after).forEach((v, i) => assert.ok(Math.abs(v - ratio(before)[i]) < 0.01, `칸 너비 비율 그대로: ${ratio(after)} vs ${ratio(before)}`));
  const cat = formattingCatalog(doc); const cell = tableOf(doc, key).cells[0].refs[0];
  const ratioPct = cat.charProperties.find((c) => String(c.id) === String(doc.resolve(cell).p.runs[0].charPr)).props.ratioPct;
  assert.ok(ratioPct < 100 && ratioPct >= 80, `칸 글 장평이 줄었다: ${ratioPct}`);
  const pic = doc.figures().at(-1);
  assert.ok(pic.width <= body + 1 && Math.abs(pic.width / pic.height - pic0.width / pic0.height) < 0.01, `그림이 본문 폭·비율 그대로: ${pic.width / MM}`);
  assert.ok(r.fit.length === 2 && r.fit[0].kind === 'table' && /칸 글 장평 100→\d+%/.test(r.labels[0]), r.labels[0]);
  assert.match(r.labels[0], /본문 폭에 맞춰 표 1개 줄임.*그림 1개 줄임.*fit:false/);
  const { doc: d2, key: k2 } = wideDoc(); const w2 = widthOf(d2, k2);
  const r2 = editPageLayout(d2, [{ op: 'paper', section: 0, width_mm: 190, height_mm: 260, margins: { left: 30, right: 30 }, fit: false }]);
  assert.equal(widthOf(d2, k2), w2); assert.equal(r2.fit, undefined);
});

test('⑦ 배치용 표: 캡션 없는 표는 번호 셈 없음(NONE), 캡션 있는 표는 그대로', () => {
  const doc = loadDoc(blankBytes());
  doc.insertTableAfter(0, 0, { rows: [['로고', '제목']], headerRows: 0 }); accept(doc);
  doc.insertTableAfter(0, last(doc), { rows: [['가', '나'], ['1', '2']], caption: '자료 표' }); accept(doc);
  // 한/글 문서의 배치용 표 꼴: 번호 종류가 표(TABLE) — 새 표 만들기는 이미 NONE 이라 예시 문서의 꼴로 바꿔 둔다
  const sec = doc.sections[0]; const at = sec.xml.indexOf('numberingType="NONE"'); sec.load(sec.xml.slice(0, at) + 'numberingType="TABLE"' + sec.xml.slice(at + 'numberingType="NONE"'.length));
  const n = unnumberLayoutTables(doc);
  assert.equal(n, 1);
  const xs = doc.tables().map((t) => /numberingType="(\w+)"/.exec(tblXml(doc, t.key).xml)?.[1]);
  assert.deepEqual(xs, ['NONE', 'TABLE']);
  assert.equal(unnumberLayoutTables(doc), 0, '두 번 해도 같다');
});

test('⑧ 쪽 그림 다시 그리기용 사본: 그 문단 앞뒤만 남기고 주소를 사본 기준으로', async () => {
  const doc = loadDoc(blankBytes());
  doc.insertFinalParagraphsAfter(0, 0, Array.from({ length: 120 }, (_, i) => `문단 ${i + 1}`)); accept(doc);
  const t = await trimAround(saveDoc(doc), 's0/p80', 10);
  const d = loadDoc(t.bytes);
  assert.equal(d.sections[0].bodyParas.length, 1 + 21);
  assert.equal(d.text(t.ref, 'final'), '문단 80');
  assert.equal(await trimAround(saveDoc(doc), 's0/p3', 500), null, '줄일 것이 없으면 null');
});

test('⑤ 쪽 나눔 여러 문단: 서식 일괄도 본문 문단의 쪽 나눔을 켜고 끈다(문단 하나씩 고친 것과 같다 — 칸 문단 거절은 mcp_v2_restyle)', () => {
  const make = () => { const d = loadDoc(blankBytes()); d.insertFinalParagraphsAfter(0, 0, ['가', '나', '다']); return accept(d); };
  const bulk = make(); const one = make();
  bulk.formatParagraphs(['s0/p1', 's0/p3'], { paragraph: { pageBreakBefore: true } });
  for (const ref of ['s0/p1', 's0/p3']) one.formatRange(ref, { start: 0, end: one.inspectFormatting(ref).length, paragraph: { pageBreakBefore: true } });
  const breaks = (d) => d.sections[0].bodyParas.map((p) => /pageBreak="1"/.test(d.sections[0].xml.slice(p.start, d.sections[0].xml.indexOf('>', p.start))));
  assert.deepEqual(breaks(bulk), [false, true, false, true]);
  assert.deepEqual(breaks(bulk), breaks(one));
  bulk.formatParagraphs(['s0/p1', 's0/p3'], { paragraph: { pageBreakBefore: false } });
  assert.deepEqual(breaks(bulk), [false, false, false, false]);
});

test('② define.from: 이 문서의 예시 문단 주소는 대기 중 주소 옮기기를 따르고, 첨부의 주소는 그대로', () => {
  const ops = [{ op: 'styles', define: [{ name: 'a', from: { at: 's0/p5' } }, { name: 'b', from: { at: 's0/p5', attachment_id: 'a1' } }] }, { op: 'restyle', at: ['s0/p7'], style: 'a' }];
  assert.deepEqual(layoutOpsRefs(ops).lead, [0, 1]);
  const r = remapLayoutOps(ops, (ref) => ref.replace(/p(\d+)/, (_, n) => `p${Number(n) + 2}`));
  assert.deepEqual(r.ops[0].define.map((d) => d.from.at), ['s0/p7', 's0/p5']);
  assert.equal(remapLayoutOps(ops, (ref) => (ref === 's0/p5' ? null : ref)).lost, true, '예시 문단이 지워졌으면 낡음');
});

// ───────── 임시 서버: MCP 길 ─────────
const DOC_TARGET = (ref = 's0/p0') => ({ ref, start: 0, end: 0, text: '', refs: [ref], scope: 'document' });
const textsDoc = (texts) => { const doc = loadDoc(blankBytes()); doc.insertFinalParagraphsAfter(0, 0, texts); accept(doc); return saveDoc(doc); };

test('임시 서버: 서식 작업 1단계', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'formatStage1' });
  t.after(() => m.close());
  const request = async (id, body) => (await A(`/api/docs/${id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), ...body } })).request.rid;
  const applyAll = async (id) => { const list = await A(`/api/docs/${id}/proposals?status=pending`); for (const p of (Array.isArray(list) ? list : list.proposals).sort((a, b) => a.pid - b.pid)) await A(`/api/docs/${id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); };
  const attach = async (id, name, bytes) => (await A(`/api/docs/${id}/attachments`, { method: 'POST', body: bytes, headers: { 'x-file-name': encodeURIComponent(name) } })).aid;
  const rawEdit = async (args) => JSON.parse((await m.raw('edit', args)).content[0].text);
  const bodyLines = async (id) => (await m.read(id, { view: 'text' })).split('\n').filter((l) => /^\[s0\/p\d+\] /.test(l));
  const fileOf = async (id) => loadDoc(Buffer.from(await (await fetch(`${srv.base}/api/docs/${id}/file?kind=working`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer()));

  await t.test('S1 첨부 양식 → 서식 입히기: 쪽 설정 한 번에 · 예시 문단으로 스타일 · 같은 꼴 문단 전체 — 쓰기 한 번, 실패 0', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, makeAgency('B').bytes, '다른 서식으로 쓴 글.hwpx');
    const aid = await attach(d.id, '가상A 양식.hwpx', makeAgency('A').bytes);
    const rid = await request(d.id, { instruction: '첨부한 양식대로 서식을 바꿔 줘', attachments: [aid] });
    await m.task(d.id, rid);
    let writes = 0;
    const edit = async (ops) => { writes++; return m.edit(d.id, ops, { rid, attempt: 1 }); };
    const r = await edit([
      { op: 'section', section: 0, setup_from: { attachment_id: aid, section: 0 } },
      { op: 'styles', define: [{ name: '양식 1수준', from: { at: 's0/p2', attachment_id: aid } }, { name: '양식 2수준', from: { at: 's0/p3', attachment_id: aid } }, { name: '양식 3수준', from: { at: 's0/p4', attachment_id: aid } }] },
      { op: 'format', at: { same_as: 's0/p4' }, style: '양식 1수준' },
      { op: 'format', at: { same_as: 's0/p5' }, style: '양식 2수준' },
      { op: 'format', at: { same_as: 's0/p6' }, style: '양식 3수준' },
    ]);
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 800));
    const labels = r.structure.labels.join(' / ');
    assert.match(labels, /쪽 설정을 예시 구역 1 에서/);
    assert.match(labels, /스타일/);
    assert.ok((r.notes || []).some((n) => /same_as s0\/p4 = 꼴이 같은 문단 2개/.test(n.note)), JSON.stringify(r.notes));
    assert.equal(writes, 1);
    await applyAll(d.id);
    const doc = await fileOf(d.id);
    const names = formattingCatalog(doc).styles;
    const styleOf = (ref) => names.find((s) => String(s.id) === String(/styleIDRef="(\d+)"/.exec(doc.sections[0].xml.slice(doc.resolve(ref).p.start))[1]))?.name;
    assert.deepEqual(['s0/p4', 's0/p8', 's0/p5', 's0/p9', 's0/p6'].map(styleOf), ['양식 1수준', '양식 1수준', '양식 2수준', '양식 2수준', '양식 3수준']);
    const margin = /<hp:margin\b[^>]*>/.exec(doc.sections[0].xml)[0];
    assert.match(margin, new RegExp(`left="${Math.round(20 * MM)}"`), '용지·여백 = 예시(왼쪽 20mm)');
  });

  await t.test('⑤ 있는 문단의 역할 간격: 모자란 빈 문단만 더하고 번호 꼴을 맞춘다 · 남는 빈 문단은 지우지 않고 알린다', async () => {
    const ex = textsDoc(['제 1 장 서론', '서론 본문입니다.', '', '제 2 장 방법', '방법 본문입니다.', '', '제 3 장 결과', '결과 본문입니다.']);
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['제1장 서론', '서론 글.', '제2장 방법', '방법 글.', '', '', '제3장 결과', '결과 글.']), '장 문서.hwpx');
    const exAid = await attach(d.id, '장 예시.hwpx', ex);
    const rid = await request(d.id, { instruction: '예시처럼 장 제목 간격을 맞춰 줘', attachments: [exAid] });
    await m.task(d.id, rid);
    const save = await m.edit(d.id, [{ op: 'skill_save', name: '장 서식(시험)', source: exAid, instructions: '## 장 제목',
      writing_roles: [{ name: '장 제목', samples: [{ at: ['s0/p1', 's0/p4', 's0/p7'] }] }] }], { rid, attempt: 1 });
    const skillAid = save.skills[0].file.aid;
    const r = await m.edit(d.id, [{ op: 'format', at: ['s0/p1', 's0/p3', 's0/p7'], writing: { role: '장 제목', attachment_id: skillAid } }], { rid, attempt: 1 });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 800));
    const note = (r.notes || []).find((n) => /서식 「장 제목」/.test(n.note))?.note || '';
    assert.match(note, /앞 빈 문단 1개.*1개 더함/, note);
    assert.match(note, /번호 꼴 '제␣N␣장␣'.*바꿈 3곳/, note);
    assert.match(note, /빈 문단이 예시보다 많은 틈 \d+곳\(있는 빈 문단은 그대로\)/, note);   // 2026-12-11 레인 W: 짧은 글
    await applyAll(d.id);
    const lines = (await bodyLines(d.id)).map((l) => l.replace(/^\[s0\/p\d+\] (〔[^〕]*〕 )?/, ''));
    assert.deepEqual(lines.filter(Boolean).filter((l) => /장/.test(l)), ['제 1 장 서론', '제 2 장 방법', '제 3 장 결과']);
    const doc = await fileOf(d.id);
    const texts = doc.sections[0].bodyParas.map((p) => doc.text(p.ref, 'final'));
    assert.deepEqual(texts.slice(1), ['제 1 장 서론', '서론 글.', '', '제 2 장 방법', '방법 글.', '', '', '제 3 장 결과', '결과 글.'], '모자란 앞(1개)만 더하고 남는 둘은 그대로');
  });

  await t.test('⑥⑦⑧ 탭 · 표 번호 셈 · 본보기 표의 단위·주석·병합 · 여러 구역 범위 · 고정 꼴의 total_row · 용지 fit 영수증', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, textsDoc(['목차', '제1장	3', '본문 글', '끝']), '여러 길.hwpx');
    const aAid = await attach(d.id, '가상A 예시.hwpx', makeAgency('A').bytes);
    const two = loadDoc(textsDoc(['일 구역 첫 글', '일 구역 둘째 글', '이 구역 첫 글', '이 구역 둘째 글']));
    editPageLayout(two, [{ op: 'split_section', before_ref: 's0/p3' }]);
    const twoAid = await attach(d.id, '두 구역.hwpx', saveDoc(two));
    const rid = await request(d.id, { instruction: '여러 가지를 고쳐 줘', attachments: [aAid, twoAid] });
    await m.task(d.id, rid);
    const call = { doc_id: d.id, request_id: rid, expected_attempt: 1 };
    // ⑥ 탭: format 의 paragraph.tabs
    const tab = await rawEdit({ ...call, ops: [{ op: 'format', at: 's0/p2', paragraph: { tabs: { stops: [{ posPt: 400, type: 'RIGHT', leader: 'DOT' }] } } }] });
    assert.equal(tab.failed, undefined, JSON.stringify(tab).slice(0, 500));
    // ⑧ 본보기 표(예시 첨부의 표) + 단위·주석·병합 — 예전에는 거절
    const like = await rawEdit({ ...call, ops: [{ op: 'table', after: 's0/p3', rows: [['구분', '값', '비고'], ['가', '1', ''], ['나', '2', '']], like: { attachment_id: aAid, table: 's0/p13#t0' }, unit: '명', notes: ['주: 가상 자료'], merges: ['r1c2:r2c2'] }] });
    assert.equal(like.failed, undefined, JSON.stringify(like).slice(0, 500));
    // ⑧ 여러 구역에 걸친 범위 — 구역마다 잘라 잇는다
    const span = await rawEdit({ ...call, ops: [{ op: 'insert_document', after: 's0/p4', attachment_id: twoAid, from: 's0/p2', to: 's1/p1' }] });
    assert.equal(span.failed, undefined, JSON.stringify(span).slice(0, 500));
    assert.match(JSON.stringify(span), /원본 구역 2개에 걸친 범위/);
    await applyAll(d.id);
    let doc = await fileOf(d.id);
    const texts = doc.sections[0].bodyParas.map((p) => doc.text(p.ref, 'final'));
    assert.ok(texts.includes('(단위: 명)') && texts.some((x) => x.includes('주: 가상 자료')), texts.join(' | '));
    for (const x of ['일 구역 둘째 글', '이 구역 첫 글', '이 구역 둘째 글']) assert.ok(texts.includes(x), `넣은 글: ${x}`);
    assert.ok(!texts.includes('일 구역 첫 글'), '범위 밖은 넣지 않는다');
    const made = doc.tables().find((t) => t.rows === 3 && t.cols === 3);
    assert.ok(made.cells.some((c) => c.row === 1 && c.col === 2 && c.rowSpan === 2), '병합');
    const tabPr = /tabPrIDRef="(\d+)"/.exec(doc.header.xml.slice(doc.header.xml.indexOf(`<hh:paraPr id="${doc.resolve('s0/p2').p.paraPr ?? /paraPrIDRef="(\d+)"/.exec(doc.sections[0].xml.slice(doc.resolve('s0/p2').p.start))[1]}"`)));
    assert.ok(tabPr && tabPr[1] !== '0', '탭 정의가 붙었다');
    // ⑦ table_edit numbering · 고정 꼴 total_row → 빼고 알림 · 용지 fit 영수증
    const save = await m.edit(d.id, [{ op: 'skill_save', name: '가상A 표(시험)', source: aAid, instructions: '## 표', tables: [{ name: '제목 상자', from: 's0/p1' }] }], { rid, attempt: 1 });
    const skillAid = save.skills[0].file.aid;
    const tkey = made.key;
    const r = await rawEdit({ ...call, ops: [
      { op: 'table_edit', table: tkey, ops: [{ op: 'table', numbering: 'none' }] },
      { op: 'table', after: 's0/p0', rows: [['', '새 제목']], look: { attachment_id: skillAid, name: '제목 상자' }, total_row: true },
      { op: 'paper', section: 0, width_mm: 182, height_mm: 257, margins: { left: 30, right: 30 } },
    ] });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 800));
    assert.ok((r.notes || []).some((n) => /고정 꼴이라 합계 줄이 없어 total_row 를 뺐습니다/.test(n.note)), JSON.stringify(r.notes));
    // 2026-12-10 검토 뒤: 본보기 표(예시 A — 본문 170mm 문서의 표)는 이 문서 본문(150mm)을 원래부터 넘었다 → 줄이지 않고 알린다(줄이는 경우는 ④·tests/format_fit_review.test.mjs)
    assert.match(r.structure.labels.join(' / '), /원래 넘침 1개\(그대로\)/);
    await applyAll(d.id);
    doc = await fileOf(d.id);
    assert.match(tblXml(doc, doc.tables().find((t) => t.rows === 3 && t.cols === 3).key).xml, /numberingType="NONE"/);
  });
});
