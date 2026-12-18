// tests/format_fit_review.test.mjs — 서식 작업 1단계 독립 검토(2026-12-10) 뒤 고침의 시험(설계 docs/MCP_REDESIGN_2026-11-16.md §39.1).
// ① fit 은 본문 흐름 안 개체만(배경·떠 있는·묶음·칸 안 그림은 그대로) ② 본문 폭이 실제로 줄었을 때, 그 전 본문 안에 들던 것만(원래 넘침은 그대로 알림)
// ③ 같은 호출의 구역 나누기 뒤에도 그 구역을 맞춘다 ④ 장평은 글자 모양마다 같은 비율(하한 50 알림) ⑤ 기관 서식이 아닌 끼워 넣기는 표 번호 셈 그대로
// ⑥ 여러 구역 범위의 fill·못 채운 자리 ⑦ same_as 0개 오류 ⑧ 간격 근거 없는 옛 skill 의 format.writing 알림 ⑨ 기관 서식 꺼짐 paper fit(임시 서버)
// 엔진 몸통은 순수 함수로, ⑨ 는 임시 서버(빈 포트·임시 data·모의 AI)에서만 — 운영 data/·config.json 을 쓰지 않는다. 문서는 모두 가상.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc, LOGO_A } from './helpers/agency-fixtures.mjs';
import { editPageLayout } from '../engine/page-layout.js';
import { formattingCatalog } from '../engine/formatting.js';
import { scanPictures } from '../engine/picture.js';
import { sectionTextWidth } from '../engine/table.js';
import { expandSameAs } from '../server/mcp2/format-stage1.js';
import { formatWritingOps } from '../server/agency-format-writing.js';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const MM = 7200 / 25.4;
const accept = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const lastOf = (doc, si = 0) => doc.sections[si].bodyParas.length - 1;
const textsDoc = (texts) => { const doc = loadDoc(blankBytes()); doc.insertFinalParagraphsAfter(0, 0, texts); return accept(doc); };
const picWidths = (doc, si = 0) => scanPictures(doc.sections[si]).map((p) => Math.round(Number(/<hp:curSz width="(\d+)"/.exec(p.head)[1]) / MM));
const tblWidth = (doc, key) => { const sec = doc.sections[Number(/^s(\d+)/.exec(key)[1])]; const t = doc._tableIndex(sec).tables.find((x) => x.key === key); return Number(/<hp:sz width="(\d+)"/.exec(sec.xml.slice(t.start, t.end))[1]); };

/** 구역 si 의 k 번째 그림 XML 을 고친다 */
function patchPic(doc, k, fn, si = 0) {
  const sec = doc.sections[si]; const pic = scanPictures(sec)[k];
  sec.load(sec.xml.slice(0, pic.start) + fn(sec.xml.slice(pic.start, pic.end)) + sec.xml.slice(pic.end));
}
const setAttrs = (tag, attrs) => Object.entries(attrs).reduce((t, [k, v]) => t.replace(new RegExp(`\\b${k}="[^"]*"`), `${k}="${v}"`), tag);
const posOf = (attrs) => (xml) => xml.replace(/<hp:pos\b[^>]*\/>/, (t) => setAttrs(t, attrs));
const wrapOf = (wrap) => (xml) => xml.replace(/^<hp:pic\b[^>]*>/, (t) => setAttrs(t, { textWrap: wrap }));
const widthTo = (mmW) => (xml) => { const w = Math.round(mmW * MM); return xml.replace(/<hp:curSz width="\d+" height="(\d+)"/, `<hp:curSz width="${w}" height="$1"`).replace(/<hp:sz width="\d+"/, `<hp:sz width="${w}"`); };

/** 본문 폭(150mm) 안 140mm 그림 n 개 — 문단마다 하나 */
function picsDoc(n, mmW = 140) {
  const doc = textsDoc(Array.from({ length: n }, (_, i) => `문단 ${i + 1}`));
  for (let i = n; i >= 1; i--) { doc.insertPictureAfter(0, i, { data: LOGO_A, widthMm: mmW }); accept(doc); }
  return doc;
}

test('① 흐름 밖 개체(글 뒤·종이 기준·글 앞·쪽 기준·묶음 안·칸 안)는 줄이지 않고 건너뛴 수를 알린다', () => {
  const doc = picsDoc(5);
  patchPic(doc, 1, (x) => posOf({ treatAsChar: '0', vertRelTo: 'PAPER', horzRelTo: 'PAPER' })(wrapOf('BEHIND_TEXT')(x)));
  patchPic(doc, 2, (x) => posOf({ treatAsChar: '0', vertRelTo: 'PAGE', horzRelTo: 'PAGE' })(wrapOf('IN_FRONT_OF_TEXT')(x)));
  patchPic(doc, 3, posOf({ treatAsChar: '0', vertRelTo: 'PARA', horzRelTo: 'COLUMN' }));   // 글과 겹치지 않는 문단 기준 — 흐름 안
  // 묶음(hp:container) 안 그림
  patchPic(doc, 4, (x) => `<hp:container id="77" zOrder="9" numberingType="NONE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="77"><hp:offset x="0" y="0"/>${x}<hp:sz width="39685" widthRelTo="ABSOLUTE" height="39685" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:container>`);
  // 칸 안 그림: 표를 넣고 둘째 그림 XML 을 칸 문단으로 옮긴다
  doc.insertTableAfter(0, lastOf(doc), { rows: [['칸']], headerRows: 0 }); accept(doc);
  { const sec = doc.sections[0]; const pic = scanPictures(sec)[0]; const xml = sec.xml.slice(pic.start, pic.end);
    let s = sec.xml.slice(0, pic.start) + sec.xml.slice(pic.end);
    const tbl = s.indexOf('<hp:tbl'); const run = s.indexOf('<hp:run', s.indexOf('<hp:subList', tbl)); const at = s.indexOf('>', run) + 1;
    s = s.slice(0, at) + xml + s.slice(at); sec.load(s); }
  assert.deepEqual(picWidths(doc), [140, 140, 140, 140, 140]);
  const before = scanPictures(doc.sections[0]).map((p) => !!p.owner?.parent);
  assert.deepEqual(before, [false, false, false, false, true], '마지막 그림은 칸 안');
  const r = editPageLayout(doc, [{ op: 'paper', section: 0, margins: { left: 40, right: 40 } }]);
  // 차례: 그림(글 뒤·종이) · 그림(글 앞·쪽) · 문단 기준 흐름 안 · 묶음 안 · 칸 안 — 흐름 안 것만 130mm
  assert.deepEqual(picWidths(doc), [140, 140, 130, 140, 140]);
  assert.match(r.labels[0], /그림 1개 줄임/);
  assert.match(r.labels[0], /본문 흐름 밖 개체 3개/, r.labels[0]);
  assert.ok(!/원래 넘침/.test(r.labels[0]));
});

test('② 원래 넘치던 개체는 그대로(알림) · 본문 폭이 넓어지면 아무것도 하지 않는다 · 글자처럼 취급 그림은 흐름 안', () => {
  const doc = picsDoc(2);
  patchPic(doc, 1, widthTo(170));   // 원래 본문(150mm)을 넘던 그림
  const r = editPageLayout(doc, [{ op: 'paper', section: 0, margins: { left: 40, right: 40 } }]);
  assert.deepEqual(picWidths(doc), [130, 170]);
  assert.match(r.labels[0], /원래 넘침 1개\(그대로\)/, r.labels[0]);
  const wide = picsDoc(1);
  const before = sectionTextWidth(wide.sections[0]);
  const r2 = editPageLayout(wide, [{ op: 'paper', section: 0, margins: { left: 20, right: 20 } }]);
  assert.ok(sectionTextWidth(wide.sections[0]) > before);
  assert.deepEqual(picWidths(wide), [140]);
  assert.equal(r2.fit, undefined);
  assert.ok(!/줄임|넘침/.test(r2.labels[0]), r2.labels[0]);
});

test('③ 같은 호출의 구역 나누기가 구역 번호를 밀어도 쪽 설정을 바꾼 그 구역을 맞춘다', () => {
  // 본문: p0 빈 문단 · 문단1 · 그림 · 문단2 · 그림 · 문단3 · 그림 · 문단4 · 그림
  const doc = picsDoc(4);
  editPageLayout(doc, [{ op: 'split_section', before_ref: 's0/p5' }]);   // s1 = 문단 3·4 (그림 2개)
  assert.equal(doc.sections.length, 2);
  const r = editPageLayout(doc, [{ op: 'paper', section: 1, margins: { left: 50, right: 50 } }, { op: 'split_section', before_ref: 's0/p2' }]);
  assert.equal(doc.sections.length, 3);
  assert.deepEqual(picWidths(doc, 2), [110, 110], '그림이 든 구역(이제 s2)을 맞춘다');
  assert.deepEqual(picWidths(doc, 1), [140, 140], '나뉘어 생긴 새 s1 은 쪽 설정을 바꾸지 않았다');
  assert.match(r.labels[0], /그림 2개 줄임/);
  // fit:false 는 그 구역만
  const d2 = picsDoc(4); editPageLayout(d2, [{ op: 'split_section', before_ref: 's0/p5' }]);
  editPageLayout(d2, [{ op: 'paper', section: 0, margins: { left: 50, right: 50 }, fit: false }, { op: 'paper', section: 1, margins: { left: 50, right: 50 } }]);
  assert.deepEqual([picWidths(d2, 0), picWidths(d2, 1)], [[140, 140], [110, 110]]);
});

test('④ 칸 글 장평은 글자 모양마다 같은 비율 · 이미 50% 인 글은 하한이라 알린다', () => {
  const doc = textsDoc(['표 앞']);
  doc.insertTableAfter(0, 1, { rows: [['가나다라마바', '사아자차'], ['카타파하', '끝']], headerRows: 0 }); accept(doc);
  const key = doc.tables().at(-1).key;
  const cell = (r, c) => doc.tables().find((t) => t.key === key).cells.find((x) => x.row === r && x.col === c).refs[0];
  doc.formatRange(cell(0, 0), { start: 3, end: 6, char: { ratioPct: 80 } });   // 한 칸 안에 100% · 80% 섞임
  doc.formatRange(cell(1, 0), { start: 0, end: 4, char: { ratioPct: 50 } });
  const ratioAt = (ref, i) => { const cat = formattingCatalog(doc); const p = doc.resolve(ref).p; const c = p.chars.filter((x) => !x.del && x.ch.trim())[i]; return cat.charProperties.find((x) => String(x.id) === String(c.run.charPr)).props.ratioPct; };
  assert.deepEqual([ratioAt(cell(0, 0), 0), ratioAt(cell(0, 0), 4), ratioAt(cell(1, 0), 0)], [100, 80, 50]);
  const w0 = tblWidth(doc, key);
  const r = editPageLayout(doc, [{ op: 'paper', section: 0, margins: { left: 40, right: 40 } }]);
  const shrink = (130 * MM) / w0;
  assert.deepEqual([ratioAt(cell(0, 0), 0), ratioAt(cell(0, 0), 4), ratioAt(cell(1, 0), 0)], [Math.floor(100 * shrink), Math.floor(80 * shrink), 50], '모양마다 같은 비율 — 섞인 모양 그대로');
  assert.match(r.labels[0], /장평 하한\(50%\)이라/, r.labels[0]);
  assert.match(r.labels[0], new RegExp(`100→${Math.floor(100 * shrink)}%`));
});

test('⑤ 기관 서식이 아닌 끼워 넣기(일반 첨부·기능 꺼짐)는 캡션 없는 표의 번호 셈을 그대로 둔다', () => {
  const src = textsDoc(['원본 글']);
  src.insertTableAfter(0, 1, { rows: [['로고', '제목']], headerRows: 0 }); accept(src);
  const sec = src.sections[0]; const at = sec.xml.indexOf('numberingType="NONE"', sec.xml.indexOf('<hp:tbl'));
  sec.load(sec.xml.slice(0, at) + 'numberingType="TABLE"' + sec.xml.slice(at + 'numberingType="NONE"'.length));
  const bytes = saveDoc(src);
  const kinds = (doc) => doc.tables().map((t) => { const s = doc.sections[0]; const x = doc._tableIndex(s).tables.find((y) => y.key === t.key); return /numberingType="(\w+)"/.exec(s.xml.slice(x.start, x.openEnd))[1]; });
  for (const [name, ops, agencySkill] of [
    ['일반 첨부', [{ op: 'insert_document', after: 's0/p0', attachment_id: 'x' }], true],
    ['기능 꺼짐 범위', [{ op: 'insert_document', after: 's0/p0', attachment_id: 'x', from: 's0/p1', to: 's0/p2' }], false],
  ]) {
    const doc = textsDoc(['본문']);
    const r = editPageLayout(doc, ops, { documentOf: () => loadDoc(bytes), agencySkill });
    assert.deepEqual(kinds(doc), ['TABLE'], name);
    assert.equal(r.reports[0].unnumbered_tables, undefined, name);
  }
  const doc = textsDoc(['본문']);
  const r = editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'x', from: 's0/p1', to: 's0/p2' }], { documentOf: () => loadDoc(bytes), agencySkill: true });
  assert.deepEqual(kinds(doc), ['NONE'], '기관 서식 범위 넣기는 번호 셈 없음');
  assert.equal(r.reports[0].unnumbered_tables, 1);
});

test('⑥ 여러 구역 범위: fill 은 찾은 조각에서만 · 못 채운 자리는 모든 조각의 합에서 채운 이름을 뺀 것 · 어느 조각에도 없으면 오류', () => {
  const src = textsDoc(['일 구역 첫 글', '{{가}}', '일 구역 둘째 글', '{{다}}', '이 구역 첫 글', '{{나}}', '이 구역 둘째 글', '{{다}}']);
  editPageLayout(src, [{ op: 'split_section', before_ref: 's0/p5' }]);
  const bytes = saveDoc(src);
  const run = (fill) => { const doc = textsDoc(['본문']); const r = editPageLayout(doc, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'x', from: 's0/p2', to: 's1/p3', fill }], { documentOf: () => loadDoc(bytes), agencySkill: true }); return { doc, r }; };
  const { doc, r } = run([{ find: '일 구역 둘째 글', with: '첫 조각 바꿈' }, { find: '이 구역 둘째 글', with: '둘째 조각 바꿈' }, { find: '{{가}}', with: '가 값' }, { find: '{{다}}', with: '다 값' }]);
  const texts = doc.sections[0].bodyParas.map((p) => doc.text(p.ref, 'final'));
  assert.deepEqual(texts.slice(2), ['가 값', '첫 조각 바꿈', '다 값', '이 구역 첫 글', '○○○', '둘째 조각 바꿈', '다 값']);
  assert.deepEqual(r.reports[0].unfilled_slots, ['나'], '나 만 못 채움(가·다는 채움)');
  assert.throws(() => run([{ find: '어디에도 없는 글', with: 'x' }]), (e) => e.code === 'FILL_NOT_FOUND' && /어느 조각에서도/.test(e.message));
});

test('⑦ same_as 로 고른 문단이 0개면 op 오류 · ⑧ 간격 근거 없는 옛 skill 의 format.writing 은 그렇다고 알린다', () => {
  const doc = textsDoc(['가 글', '나 글']);
  doc.formatRange('s0/p2', { start: 0, end: 3, char: { bold: true } });   // 꼴이 다른 문단
  const errors = [], notes = [];
  const fail = (index, name, error) => ({ index, error: `ops[${index}] ${name}: ${error}` });
  expandSameAs(doc, [{ index: 0, name: 'format', op: { op: 'format', at: { same_as: 's0/p1', in: 's0/p2..p2' }, char: { bold: true } } }], { errors, notes, fail });
  assert.equal(errors.length, 1); assert.match(errors[0].error, /꼴이 같은 문단이 없습니다/);
  const op = { op: 'format', at: 's0/p1', writing: { role: '장 제목' } };
  const parsed = [{ index: 0, name: 'format', op }];
  const out = formatWritingOps(doc, parsed, [{ index: 0, op, role: '장 제목', strict: new Set(), fields: new Set(['page_break', 'blank_lines']), exp: null }]);
  assert.equal(out.errors.length, 0);
  assert.match(out.notes[0].note, /이 skill 에는 간격 근거가 없습니다/);
});

test('⑨ 기관 서식이 꺼진 서버의 paper 도 fit(좁힌 규칙) — 본문 안에 들던 표를 맞춘다', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: false }, tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'fitOff' });
  t.after(() => m.close());
  const src = textsDoc(['□ 표 앞']);
  src.insertTableAfter(0, 1, { rows: [['구분', '현행 제도의 내용', '개선']], headerRows: 0 }); accept(src);
  const d = await uploadDoc(srv.base, srv.tokens.a, saveDoc(src), '꺼짐.hwpx');
  const rid = (await A(`/api/docs/${d.id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: { ref: 's0/p0', start: 0, end: 0, text: '', refs: ['s0/p0'], scope: 'document' }, instruction: '여백을 넓혀 줘' } })).request.rid;
  await m.task(d.id, rid);
  const r = await m.edit(d.id, [{ op: 'paper', section: 0, margins: { left: 40, right: 40 } }], { rid, attempt: 1 });
  assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 500));
  assert.match(r.structure.labels.join(' / '), /본문 폭에 맞춰 표 1개 줄임/);
  const list = await A(`/api/docs/${d.id}/proposals?status=pending`);
  for (const p of (Array.isArray(list) ? list : list.proposals)) await A(`/api/docs/${d.id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
  const doc = loadDoc(Buffer.from(await (await fetch(`${srv.base}/api/docs/${d.id}/file?kind=working`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer()));
  assert.ok(tblWidth(doc, doc.tables()[0].key) <= sectionTextWidth(doc.sections[0]) + 10);
});
