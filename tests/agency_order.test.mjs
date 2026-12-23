// 기관 서식 skill — 넣기 차례·빈 첫 줄·용지 여백(2026-12-03 운영 실험 뒤 고침, artifacts/agency-skill-macro-20261203/STATUS.md '운영 실험 대조').
// 운영에서 빈 새 문서에 머리 표(insert_document)와 본문(insert)을 모두 's0/p0 뒤'로 냈더니 본문 → 머리 표 차례가 됐고, 한 호출의 끼워 넣기 둘(표·빈 줄)이
// 거꾸로, 새 문서의 빈 첫 줄이 맨 위에 남고, 여백이 새 문서 기본값(좌우 30mm)이라 168mm 표가 150mm 글 폭을 넘었다.
// 모의 AI 는 이 흐름을 못 하므로 'AI 가 낼 op' 를 시험이 MCP v3 로 대신 낸다. 임시 서버(빈 포트·임시 data·모의 AI)만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { makeAgency, loadDoc, LOGO_A } from './helpers/agency-fixtures.mjs';
import { HwpDocument } from './helpers/rhwp.mjs';
import { editPageLayout, remapLayoutOps } from '../engine/page-layout.js';
import { applyFill } from '../engine/agency/snippet.js';
import { defineRoleStyles, markRoleParagraphs, paragraphStyleFormat, rolePeers } from '../engine/agency/style-from.js';
import { formattingCatalog, inspectFormatting } from '../engine/formatting.js';
import { docBytesSync } from '../engine/toc.js';
import { paperOf, pageNumbersOf, shrinkLargePictures, setSlots, maskPersonal, maskText, runSkillOp } from '../server/agency-skill.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse((r.content || []).find((c) => c.type === 'text').text); };
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const attrs = (xml, tag) => { const m = new RegExp(`<${tag}\\b[^>]*>`).exec(xml); return m ? Object.fromEntries([...m[0].matchAll(/\s([\w:]+)="([^"]*)"/g)].map((x) => [x[1], x[2]])) : null; };
/** 본문 문단 차례 꼴: 표 = 'T', 빈 문단 = '_', 글 = 첫 글자 */
const shape = (doc) => doc.sections[0].bodyParas.map((p, i) => { const xml = doc.sections[0].xml.slice(p.start, p.end); if (/<hp:tbl\b/.test(xml)) return 'T'; const t = doc.text(`s0/p${i}`, 'final').trim(); return t ? [...t][0] : '_'; }).join('');

test('엔진: 같은 after 의 끼워 넣기 둘은 적은 차례대로 · 빈 새 문서의 빈 첫 줄 자리에 채운다(구역 정의 그대로)', () => {
  const ex = makeAgency('A').bytes;
  const doc = loadDoc(blankBytes());
  assert.equal(doc.sections[0].bodyParas.length, 1);
  const out = editPageLayout(doc, [
    { op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p1', to: 's0/p1' },   // 제목 상자(표·로고)
    { op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p2', to: 's0/p3' },   // 본문 둘 — 같은 after: 앞 덩어리 뒤
  ], { documentOf: () => loadDoc(ex) });
  assert.equal(shape(doc), 'T□○', `빈 첫 줄 없이 표 → □ → ○: ${shape(doc)}`);
  const p0 = doc.sections[0].xml.slice(doc.sections[0].bodyParas[0].start, doc.sections[0].bodyParas[0].end);
  assert.match(p0, /<hp:secPr\b/, '구역 정의는 첫 문단에 그대로');
  assert.ok(p0.indexOf('<hp:secPr') < p0.indexOf('<hp:tbl'), '구역 정의 run 이 맨 앞');
  assert.deepEqual(out.inserted, ['s0/p0', 's0/p1', 's0/p2']);
  assert.match(out.reports[0] ? JSON.stringify(out.reports) : '', /into_empty/);
});

// [hwpx-cowork] 2026-12-04 사용자 지시로 기대를 바꿨다(종전 12-03: 메모만 달린 빈 첫 줄도 채움 → 'T□○'). 빈 문서 맨 앞의 작업 기록 메모는
// 줄 간격 0% 의 제 문단에 두고 AI 내용은 그 뒤 문단으로 — 메모가 든 첫 문단은 채우지 않는다(채우면 메모가 제목 상자·첫 글을 감싸 조판 부호가 섞였다 — 운영 mx8dmptwfd9330).
test('엔진: 빈 첫 줄에 메모가 달려 있으면 채우지 않고 그 뒤에 넣는다 — 메모 문단은 맨 앞에 그대로(12-04 사용자 지시)', () => {
  const ex = makeAgency('A').bytes;
  const doc = loadDoc(blankBytes());
  doc.addMemo('s0/p0', { start: 0, end: 0, text: '작업 메모', author: '시험' });
  editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p1', to: 's0/p1' }, { op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p2', to: 's0/p3' }], { documentOf: () => loadDoc(ex) });
  assert.equal(shape(doc), '_T□○', `메모 문단 → 표 → □ → ○: ${shape(doc)}`);
  const p0 = doc.sections[0].xml.slice(doc.sections[0].bodyParas[0].start, doc.sections[0].bodyParas[0].end);
  assert.match(p0, /<hp:secPr\b/, '구역 정의는 첫 문단(메모 문단)에 그대로');
  assert.match(p0, /type="MEMO"/, '메모는 첫 문단에');
  assert.doesNotMatch(p0, /<hp:tbl\b/, '표는 메모 문단에 들어가지 않는다');
  const again = loadDoc(docBytesSync(doc));
  assert.deepEqual(again.memos().map((m) => m.text), ['작업 메모']);
  assert.equal(shape(again), '_T□○');
});

test('엔진: 글이 있는 첫 문단 뒤면 채우지 않고 뒤에 넣는다 · 다른 after 는 반영 전 주소로 읽는다', () => {
  const ex = makeAgency('A').bytes;
  const doc = loadDoc(ex);   // 첫 문단 s0/p0 은 머리말 글상자를 든 문단, 본문 14개
  const n0 = doc.sections[0].bodyParas.length;
  const out = editPageLayout(doc, [
    { op: 'insert_document', after: 's0/p2', attachment_id: 'a1', from: 's0/p13', to: 's0/p13' },   // 표 하나(본문 p2 '□ 추진 배경' 뒤)
    { op: 'insert_document', after: 's0/p6', attachment_id: 'a1', from: 's0/p13', to: 's0/p13' },   // 반영 전 p6('□ 주요 내용') 뒤 — 앞 넣기로 밀린 주소가 아니다
  ], { documentOf: () => loadDoc(ex) });
  assert.equal(doc.sections[0].bodyParas.length, n0 + 2);
  assert.equal(doc.text('s0/p2', 'final'), '□ 추진 배경');
  assert.match(doc.sections[0].xml.slice(doc.sections[0].bodyParas[3].start, doc.sections[0].bodyParas[3].end), /<hp:tbl\b/);
  assert.equal(doc.text('s0/p7', 'final'), '□ 주요 내용', '두 번째 표는 반영 전 p6 뒤');
  assert.match(doc.sections[0].xml.slice(doc.sections[0].bodyParas[8].start, doc.sections[0].bodyParas[8].end), /<hp:tbl\b/);
  assert.deepEqual(out.inserted, ['s0/p3', 's0/p8']);
});

test('fill: 차례를 주지 않으면 글 전체가 같은 덩어리를 먼저 바꾼다', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  // '가상기관 A' 는 머리말 글상자 '가상기관 A · 시험 문서' 안에도 있다 — 글 전체가 같은 칸(s0/p0/n1)을 먼저
  applyFill(doc, [{ find: '가상기관 A', with: '가상기관 B' }]);
  assert.equal(doc.text('s0/p0/n1', 'final'), '가상기관 B');
  assert.equal(doc.text('s0/p0/n0', 'final'), '가상기관 A · 시험 문서');
  applyFill(doc, [{ find: '시험', with: '실험' }]);   // 글 전체가 같은 덩어리 없음 → 예전처럼 첫 부분 일치
  assert.equal(doc.text('s0/p0/n0', 'final'), '가상기관 A · 실험 문서');
});

/** 문단 ref 의 본문 XML 을 바꾼다(시험지 만들기) */
const setPara = (doc, ref, inner) => { const { sec, p } = doc.resolve(ref); const xml = sec.xml.slice(p.start, p.end); const open = xml.slice(0, xml.indexOf('>') + 1); sec.load(sec.xml.slice(0, p.start) + open + inner + '</hp:p>' + sec.xml.slice(p.end)); };
const runsOf = (doc, ref) => inspectFormatting(doc, ref).runs.map((r) => [r.text, r.charPrId]);

// [hwpx-cowork] 2026-12-03 원본 순번은 앞서 쓴 새 글과 run 수에 영향받지 않는다. 실패한 묶음도 원본을 유지한다.
test('fill은 나뉜 첫 칸과 단일 run 둘째 칸을 원본 차례로 고른다', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  setPara(doc, 's0/p13/n1', '<hp:run charPrIDRef="82"><hp:t>X</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>123</hp:t></hp:run>');
  setPara(doc, 's0/p13/n2', '<hp:run charPrIDRef="0"><hp:t>X123</hp:t></hp:run>');
  applyFill(doc, [{ find: 'X123', with: 'X123 남음', occurrence: 1 }, { find: 'X123', with: '둘째', occurrence: 2 }]);
  assert.deepEqual([doc.text('s0/p13/n1'), doc.text('s0/p13/n2')], ['X123 남음', '둘째']);
  const before = doc.sections[0].xml;
  assert.throws(() => applyFill(doc, [{ find: '둘째', with: '새 값' }, { find: '없는 글', with: '' }]), { code: 'FILL_NOT_FOUND' });
  assert.equal(doc.sections[0].xml, before);
});

test('저장 사본의 나뉜 이름·바탕쪽·원본 미리보기와 작성자 정보가 다시 열어도 가려진다', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  const runs = '<hp:run charPrIDRef="82"><hp:t xml:space="preserve">검토가</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>명</hp:t></hp:run>';
  setPara(doc, 's0/p13/n1', runs);
  doc.container.setText('Contents/masterpage0.xml', `<masterPage><hp:p>${runs}</hp:p></masterPage>`);
  doc.container.setText('Preview/PrvText.txt', '검토가명');
  doc.container.setBytes('Preview/PrvImage.png', LOGO_A);
  doc.container.setBytes('Preview/PrvImage.jpg', LOGO_A);
  const container = 'META-INF/container.xml';
  doc.container.setText(container, doc.container.getText(container).replace('</ocf:rootfiles>', '<ocf:rootfile full-path="Preview/PrvImage.jpg" media-type="image/jpeg"/></ocf:rootfiles>'));
  doc.header.xml = doc.header.xml.replace('</hh:refList>', '<hh:trackChangeAuthors itemCnt="1"><hh:trackChangeAuthor id="1" name="검토가명"/></hh:trackChangeAuthors></hh:refList>');
  maskPersonal(doc, ['검토가명']);
  const again = loadDoc(docBytesSync(doc));
  assert.deepEqual(runsOf(again, 's0/p13/n1'), [['○○○', '82'], ['○', '0']]);
  assert.doesNotMatch(again.container.getText('Contents/masterpage0.xml') + again.header.xml + again.container.getText('Preview/PrvText.txt'), /검토가|검토가명/);
  assert.notDeepEqual(again.container.getBytes('Preview/PrvImage.png'), new Uint8Array(LOGO_A));
  assert.ok(!again.container.files.has('Preview/PrvImage.jpg'));
  assert.match(again.container.getText(container), /full-path="Preview\/PrvImage.png" media-type="image\/png"/);
  const cell = 's0/p13/n2';
  setPara(doc, cell, '<hp:run charPrIDRef="82"/>');
  setSlots(doc, [{ at: cell, name: '값&날짜' }]);
  assert.match(doc.sections[0].xml, /<hp:run charPrIDRef="82"><hp:t>\{\{값&amp;날짜\}\}<\/hp:t><\/hp:run>/);
  const dest = loadDoc(blankBytes());
  const r = editPageLayout(dest, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a', from: 's0/p13', fill: [{ find: '{{값&날짜}}', with: '{{새 문구}}' }] }], { documentOf: () => doc });
  assert.equal(r.reports[0].unfilled_slots, undefined);
  // [hwpx-cowork] 2026-12-19 L1 — 빈 문서에 처음 넣는 예시 범위(s0/p13 — 구역 첫 문단이 아님)는 그 자리에 유효한 머리말·꼬리말을 넣은 첫 문단에 세운다(page_codes_default).
  // 머리말·꼬리말 안 문단도 '/n' 차례에 들어 칸 주소가 밀리므로 칸은 표 자리(줄·칸)로 찾는다
  assert.ok(r.reports[0].page_codes_default?.length, JSON.stringify(r.reports[0]));
  assert.equal(dest.tables()[0].cells.find((c) => c.row === 0 && c.col === 2).text, '{{새 문구}}');
});

// [hwpx-cowork] 2026-12-07 글 앞에 빈 run(·공백만 든 run)이 있는 자리 문단(과기정통부 공고 예시 2 표지 제목 — 17pt 빈 run 뒤 24pt 제목)에서
// 자리 표시가 빈 run 으로 가 24pt 제목이 17pt 가 됐다. 자리는 글이 든 첫 run 의 모양을 쓴다.
test('칸 자리는 앞의 빈 run 이 아니라 글이 든 첫 run 의 모양에 넣는다', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  const cell = 's0/p13/n2';
  setPara(doc, cell, '<hp:run charPrIDRef="0"><hp:t/></hp:run><hp:run charPrIDRef="0"><hp:t> </hp:t></hp:run><hp:run charPrIDRef="82"><hp:t>큰 제목</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>꼬리</hp:t></hp:run>');
  assert.equal(setSlots(doc, [{ at: cell, name: '제목' }]), 1);
  const again = loadDoc(docBytesSync(doc));
  assert.deepEqual(runsOf(again, cell).filter(([t]) => t), [['{{제목}}', '82']]);
  // 글이 하나도 없는 문단은 종전처럼 첫 글 요소에 넣는다
  setPara(doc, cell, '<hp:run charPrIDRef="82"><hp:t/></hp:run><hp:run charPrIDRef="0"><hp:t/></hp:run>');
  setSlots(doc, [{ at: cell, name: '빈칸' }]);
  assert.deepEqual(runsOf(doc, cell).filter(([t]) => t), [['{{빈칸}}', '82']]);
});

test('외부 표 본보기는 바깥 칸의 너비와 실제 새 표 주소를 반환하고 원본 첫 문단의 글을 가져오지 않는다', () => {
  const src = loadDoc(makeAgency('A').bytes), dst = loadDoc(makeAgency('A').bytes);
  const key = 's0/p13#t0';
  src.editTable(key, [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: [{ table: { rows: [['가', '나']] } }] }]);
  const sec = src.sections[0], end = sec.bodyParas[0].end - '</hp:p>'.length;
  sec.load(sec.xml.slice(0, end) + '<hp:run charPrIDRef="0"><hp:t>원본 첫 문단만</hp:t></hp:run>' + sec.xml.slice(end));
  const count = dst.sections[0].bodyParas.length;
  const rows = [['제목1', '제목2', '제목3'], ['값1', '값2', '값3']];
  const op = { op: 'table_like', after: 's0/p0', like: { attachment_id: 'a', table: key }, rows };
  const r = editPageLayout(dst, [op], { documentOf: () => src });
  assert.equal(dst.sections[0].bodyParas.length, count + 1);
  assert.equal(r.reports[0].table, 's0/p1#t0');
  const widths = (d, k) => d._tableTarget(k).t.cells.filter(c => c.row === 0).map(c => c.width);
  assert.deepEqual(widths(dst, r.reports[0].table), widths(src, key));
  const remap = remapLayoutOps([{ ...op, rows: [['s0/p0']] }], () => 's0/p2');
  assert.deepEqual(remap.ops[0], { ...op, after: 's0/p2', rows: [['s0/p0']] });
});

test('그림 축소는 OLE와 경로가 겹치는 작은 PNG를 보존한다', () => {
  const doc = loadDoc(blankBytes());
  const add = (id, href, mime, bytes) => {
    const hpf = 'Contents/content.hpf';
    doc.container.setText(hpf, doc.container.getText(hpf).replace('</opf:manifest>', `<opf:item id="${id}" href="${href}" media-type="${mime}"/></opf:manifest>`));
    doc.container.setBytes(href, bytes);
  };
  const big = new Uint8Array(300000).fill(3);
  add('ole', 'BinData/개체.bin', 'application/octet-stream', big);
  add('photo', 'BinData/example.jpg', 'image/jpeg', big);
  add('logo', 'BinData/example.png', 'image/png', LOGO_A);
  assert.equal(shrinkLargePictures(doc), 1);
  assert.deepEqual(doc.container.getBytes('BinData/개체.bin'), big);
  assert.deepEqual(Buffer.from(doc.binaryItem('logo').bytes), LOGO_A);
  assert.equal(doc.binaryItem('photo').mime, 'image/png');
});

test('구역별 제본 여백 0·쪽 번호 다시 시작·빈 장식 문자를 복사한다', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  editPageLayout(doc, [{ op: 'split_section', before_ref: 's0/p6' }, { op: 'page_number', section: 1, start: 3, position: 'BOTTOM_CENTER', side_char: '' }]);
  assert.deepEqual(paperOf(doc).map(p => p.margins.gutter), [0, 0]);
  assert.deepEqual(pageNumbersOf(doc).find(n => n.section === 1), { op: 'page_number', section: 1, position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '', start: 3 });
});

test('기존 빈 첫 문단과 본문 개체는 보존하고 그 뒤에 예시를 넣는다', () => {
  const ex = makeAgency('A').bytes;
  for (const existing of ['뒤 문단', '개체']) {
    const doc = loadDoc(blankBytes());
    if (existing === '뒤 문단') doc.insertFinalParagraphsAfter(0, 0, ['기존 글']);
    else {
      const { sec, p } = doc.resolve('s0/p0'), end = p.end - '</hp:p>'.length;
      sec.load(sec.xml.slice(0, end) + '<hp:run charPrIDRef="0"><hp:equation id="99999"><hp:script>1+2</hp:script></hp:equation></hp:run>' + sec.xml.slice(end));
    }
    const r = editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a', from: 's0/p2' }], { documentOf: () => loadDoc(ex) });
    assert.equal(r.reports[0].into_empty, undefined);
    assert.equal(doc.text('s0/p1'), '□ 추진 배경');
    if (existing === '뒤 문단') assert.equal(doc.text('s0/p2'), '기존 글');
    else assert.match(doc.sections[0].xml.slice(0, doc.sections[0].bodyParas[0].end), /<hp:equation\b/);
  }
});

// [hwpx-cowork] 2026-12-03 skill 재설계(사용자 지시 — 예시 범위 끼워 넣기 없음·예시 글을 다 옮기지 않음): 지침의 범위 줄로 예시 글을 SKILL.md·manifest 에
// 옮기던 '구성 요소' 셈(예전 이 자리의 시험 — 2만 자를 넘는 예시 글 목록)은 없앴다. 범위를 적어도 서버가 예시 글을 덧붙이지 않는다
test('지침의 범위 줄로 예시 글을 옮기지 않는다 — 구성 요소 줄 없음 · 표 꼴은 looks.json(JSON) · 예시 글을 지침에 길게 옮기면 TOO_LONG', async () => {
  const doc = loadDoc(makeAgency('A').bytes);
  const [titleT, dataT] = doc.tables();
  const instructions = ['## 표와 상자', `- 제목 상자 = ${titleT.ref}..${titleT.ref}`, '사용자가 남긴 끝 문장'].join('\n');
  let archive;
  const service = {
    _read: (_id, fn) => fn(), _load: () => ({ doc, meta: { title: '가상 A' } }), _engine: fn => fn(),
    chat: { putSkillVersion: (_owner, fields, data) => { archive = data.archive; return { ...fields, id: 'k1', version: 1 }; } },
  };
  const out = await runSkillOp(service, 'd1', { op: { op: 'skill_save', name: '계획', instructions, tables: [{ name: '붙임 표', from: dataT.key }] } }, { name: '시험', role: 'editor' });
  assert.equal(out.tables[0].name, '붙임 표'); assert.match(out.tables[0].summary, /^자료 표 \d+열/);
  const z = await JSZip.loadAsync(archive);
  const file = suffix => Object.values(z.files).find(f => f.name.endsWith(suffix))?.async('string');
  const md = await file('/SKILL.md');
  const manifest = JSON.parse(await file('/agency/manifest.json'));
  const looks = JSON.parse(await file('/agency/looks.json'));
  assert.ok(md.includes(instructions));
  assert.doesNotMatch(md, /「추진 배경」|구성 요소\(예시 범위/, '지침의 범위 줄로 예시 글·구성 요소 줄을 덧붙이지 않는다');
  assert.deepEqual(manifest.parts, []);
  assert.equal(looks['붙임 표'].kind, 'grid'); assert.ok(looks['붙임 표'].col_widths_mm.length === dataT.cols);
  // [hwpx-cowork] 2026-12-11 기대 바꿈: 지침(instructions 20,000자)과 서버가 적는 서식 자료를 따로 센다(SKILL.md 전체 40,000자 — server/chat-skills.js SKILL_LIMITS).
  // 예전 기대(지침 19,990자 + 서버 자료 > 20,000자 → TOO_LONG '톤앤매너를 줄이세요')가 30쪽 공고문 학습에서 장별 내용 지도를 지우게 했다 — 한도·글은 tests/agency_skill_limit.test.mjs
  const long = '## 톤앤매너\n' + '예시 글을 그대로 옮겨 적은 긴 줄 '.repeat(1200);
  await assert.doesNotReject(runSkillOp(service, 'd1', { op: { op: 'skill_save', name: '긴 계획', instructions: long.slice(0, 19990) } }, { name: '시험', role: 'editor' }));
});

test('fill(3기관 실측 뒤): 예시 차례 1부터(앞서 바꾼 만큼 당김) · 빈칸 무시 · 글자 모양 여럿에 나뉜 칸은 머리 글 모양을 지키고 나머지에 새 글', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  setPara(doc, 's0/p13/n1', '<hp:run charPrIDRef="82"><hp:t>시군 공무원</hp:t></hp:run>');
  setPara(doc, 's0/p13/n2', '<hp:run charPrIDRef="82"><hp:t>시군 공무원</hp:t></hp:run>');
  setPara(doc, 's0/p13/n4', '<hp:run charPrIDRef="82"><hp:t>(인터넷)</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>2026. 12. 2.(수)<hp:fwSpace/>06:00 </hp:t></hp:run>');
  setPara(doc, 's0/p13/n5', '<hp:run charPrIDRef="82"><hp:t>▪ 폐  회</hp:t></hp:run>');
  applyFill(doc, [{ find: '시군 공무원', with: '가', occurrence: 1 }, { find: '시군 공무원', with: '나', occurrence: 2 },
    { find: '(인터넷) 2026. 12. 2.(수) 06:00', with: '(인터넷) 2026. 12. 3.(목) 12:00' }, { find: '▪ 폐 회', with: '▪ 마무리' }]);
  assert.deepEqual([doc.text('s0/p13/n1', 'final'), doc.text('s0/p13/n2', 'final'), doc.text('s0/p13/n5', 'final')], ['가', '나', '▪ 마무리']);
  // [hwpx-cowork] 2026-12-07 기대값 바꿈(사용자 지시 — 조각 전체를 바꿀 때도 여백 공백을 지킨다): 새 글이 공백으로 끝나지 않으니 원래 칸 끝 공백(「06:00 」)은 남는다.
  // 종전 기대값 ' 2026. 12. 3.(목) 12:00'(끝 공백까지 지움). 머리 글·값 모양 나눔은 그대로.
  assert.deepEqual(runsOf(doc, 's0/p13/n4'), [['(인터넷)', '82'], [' 2026. 12. 3.(목) 12:00 ', '0']], '머리 글은 제 모양, 값은 값 모양');
  assert.throws(() => applyFill(doc, [{ find: '없는 글', with: 'x' }]), (e) => e.code === 'FILL_NOT_FOUND' && /1부터/.test(e.message));
});

test('insert_document: 그림 채우기 테두리·배경 서식의 그림도 옮긴다(예전 FORMAT_UNSUPPORTED)', () => {
  const ex = loadDoc(makeAgency('A').bytes);
  ex.container.setText('Contents/content.hpf', ex.container.getText('Contents/content.hpf').replace('</opf:manifest>', '<opf:item id="fill-band" href="BinData/fill-band.png" media-type="image/png"/></opf:manifest>'));
  ex.container.setBytes('BinData/fill-band.png', new Uint8Array(LOGO_A));
  const bf = ex.header.addItem('borderFills', 'borderFill', '<hh:borderFill id="0" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="fill-band" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush></hc:fillBrush></hh:borderFill>');
  const { sec, p } = ex.resolve('s0/p13');
  const xml = sec.xml.slice(p.start, p.end).replace(/(<hp:tc\b[^>]*\sborderFillIDRef=")\d+(")/, `$1${bf}$2`);
  sec.load(sec.xml.slice(0, p.start) + xml + sec.xml.slice(p.end));
  const exBytes = docBytesSync(ex);
  const doc = loadDoc(blankBytes());
  editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p13', to: 's0/p13' }], { documentOf: () => loadDoc(exBytes) });
  const img = /<hc:img\b[^>]*binaryItemIDRef="([^"]+)"/.exec(doc.header.xml);
  assert.ok(img, '그림 채우기 테두리 정의가 옮겨 왔다');
  assert.deepEqual([...doc.binaryItem(img[1]).bytes], [...LOGO_A], '그 그림 파일도 이 문서에');
  assert.equal(loadDoc(docBytesSync(doc)).tables().length, 1);
});

// [hwpx-cowork] 2026-12-03 사용자 결정('보통 문서는 언어별 글꼴을 다르게 쓰지 않는다 — 다만 모든 것에서 그렇게 나와 그렇게 배웠다면 그게 맞다'):
// 예시 전체에서 그 한글 글꼴의 글자가 늘 같은 다른 언어 글꼴과 짝(95% 이상)일 때만 따른다. 예전 이 시험은 한 문단의 글자 모양만 바꿔도 따랐다(교육부 보도자료 '바탕')
test('역할 스타일: 언어별 글꼴은 예시 전체에서 늘 같은 짝일 때만 따르고, 한 문단만 다르면 한글 글꼴로', () => {
  const hanjaOf = (doc, cp) => /<hh:fontRef\b[^>]*\shanja="(\d+)"/.exec(doc.header.block('charPr', cp))[1];
  const hangulOf = (doc, cp) => /<hh:fontRef\b[^>]*\shangul="(\d+)"/.exec(doc.header.block('charPr', cp))[1];
  const styleCp = (doc, r) => /charPrIDRef="(\d+)"/.exec(doc.header.block('style', r.id))[1];
  // ① 한 글자 모양만 한자 글꼴이 다르다 → 따르지 않는다(한자 = 한글 글꼴)
  const doc = loadDoc(makeAgency('A').bytes);
  const cp = inspectFormatting(doc, 's0/p2').runs.at(-1).charPrId;
  const block = doc.header.block('charPr', cp);
  // [hwpx-cowork] 2026-12-10 '% 12' → 그 문서의 한자 글꼴 수(fontCnt). 새 문서 틀의 바탕글을 원본(KoPubWorld바탕체 Light)으로 되돌려 Noto Sans KR 글꼴이 빠지자
  // 예시의 한자 글꼴이 11개(0~10)가 되어, 고정 12 로는 없는 글꼴 번호 11 을 골랐다. 시험 뜻(다른 한자 글꼴 하나)은 그대로
  const hanjaCount = Number(/<hh:fontface\b[^>]*\blang="HANJA"[^>]*\bfontCnt="(\d+)"/.exec(doc.header.xml)[1]);
  const other = String((Number(/<hh:fontRef\b[^>]*\shanja="(\d+)"/.exec(block)[1]) + 1) % hanjaCount);
  doc.header.xml = doc.header.xml.replace(block, () => block.replace(/(<hh:fontRef\b[^>]*\shanja=")\d+(")/, `$1${other}$2`));
  const before = JSON.stringify(inspectFormatting(doc, 's0/p2').runs.map((x) => x.char));
  const [r] = defineRoleStyles(doc, [{ name: '시험 1수준', from: 's0/p2' }]);
  const face = (d, lang, id) => new RegExp(`<hh:fontface\\b[^>]*lang="${lang}"[^>]*>[\\s\\S]*?<hh:font\\b[^>]*\\bid="${id}"[^>]*\\bface="([^"]*)"`).exec(d.header.xml)?.[1];
  assert.equal(face(doc, 'HANJA', hanjaOf(doc, styleCp(doc, r))), face(doc, 'HANGUL', hangulOf(doc, styleCp(doc, r))), '한 문단만 다른 한자 글꼴은 따르지 않는다');
  assert.equal(r.languages?.hanja, undefined);
  assert.equal(JSON.stringify(inspectFormatting(doc, 's0/p2').runs.map((x) => x.char)), before, '예시 문단의 모양은 그대로');
  // ② 그 한글 글꼴을 쓰는 모든 글자 모양의 한자 글꼴이 같은 다른 글꼴 → 따른다
  const doc2 = loadDoc(makeAgency('A').bytes);
  const hg = hangulOf(doc2, inspectFormatting(doc2, 's0/p2').runs.at(-1).charPrId);
  doc2.header.xml = doc2.header.xml.replace(/<hh:charPr\b[\s\S]*?<\/hh:charPr>/g, (b) => (new RegExp(`<hh:fontRef\\b[^>]*\\shangul="${hg}"`).test(b) ? b.replace(/(<hh:fontRef\b[^>]*\shanja=")\d+(")/, `$1${other}$2`) : b));
  const [r2] = defineRoleStyles(doc2, [{ name: '시험 1수준', from: 's0/p2' }]);
  assert.equal(hanjaOf(doc2, styleCp(doc2, r2)), other, '예시 전체가 그 짝이면 따른다');
  assert.ok(r2.languages?.hanja?.share >= 0.95, JSON.stringify(r2.languages));
});

// [hwpx-cowork] 2026-12-04 경계값은 가상 예시에 직접 넣은 글자 수로 계산한다.
test('굵게 14·15·85·86%와 강조를 포함한 자간 60%를 분리해 판정한다', () => {
  for (const [n, bold, emphasis] of [[14,false,undefined],[15,false,'bold'],[85,false,'bold'],[86,true,undefined]]) {
    const doc = loadDoc(blankBytes());
    doc.insertFinalParagraphsAfter(0,0,['글'.repeat(100)]);
    const ref = 's0/p1';
    doc.formatRange(ref,{start:0,end:100,char:{bold:false,spacingPct:0}});
    doc.formatRange(ref,{start:0,end:n,char:{bold:true}});
    doc.formatRange(ref,{start:0,end:60,char:{spacingPct:-4}});
    const result = paragraphStyleFormat(doc,ref);
    assert.deepEqual([result.format.char.bold,result.emphasis,result.format.char.spacingPct], [bold,emphasis,-4], String(n));
  }
});

test('언어별 글꼴 94%와 95% 경계는 표 칸의 실글자로 세고 소수 본보기에도 다수 슬롯을 쓴다', () => {
  for (const share of [94,95]) {
    const doc = loadDoc(blankBytes());
    doc.insertFinalParagraphsAfter(0,0,['😀'.repeat(100-share)]);
    doc.insertTableAfter(0,1,{rows:[['&'.repeat(share)]],headerRows:0});
    const minority = doc.inspectFormatting('s0/p1').runs[0], font = minority.char.font;
    const other = formattingCatalog(doc).fonts.find(x => x.lang === 'LATIN' && x.name !== font);
    assert.ok(other);
    const xml = doc.header.block('charPr', minority.charPrId);
    const id = doc.header.addItem('charProperties','charPr',xml.replace(/(<hh:fontRef\b[^>]*\slatin=")\d+(")/,(_,a,b)=>a+other.id+b));
    const cellRef = doc.tables()[0].cells[0].refs[0];
    doc.formatRange(cellRef,{start:0,end:share,charPrId:id});
    const [role] = defineRoleStyles(doc,[{name:'시험 역할',from:'s0/p1'}]);
    const cat = formattingCatalog(doc), st = cat.styles.find(s => s.id === role.id);
    const actual = cat.charProperties.find(s => s.id === st.charPrId).props.fonts.latin;
    assert.equal(actual,share === 95 ? other.name : font);
    assert.equal(role.languages?.latin?.share,share === 95 ? 0.95 : undefined);
  }
});

test('같은 글머리라도 다른 들여쓰기·표 칸은 바탕 역할을 받지 않고 대표 문단만 지정할 수 있다', () => {
  const doc = loadDoc(blankBytes());
  doc.insertFinalParagraphsAfter(0,0,['□ 본문','□ 같은 역할','□ 참고']);
  doc.formatRange('s0/p3',{start:0,end:4,paragraph:{indentPt:12}});
  doc.insertTableAfter(0,3,{rows:[['□ 표 안']],headerRows:0});
  const cr = doc.tables()[0].cells[0].refs[0];
  assert.deepEqual(rolePeers(doc,'s0/p1'),['s0/p1','s0/p2']);
  const [r] = defineRoleStyles(doc,[{name:'본문 역할',from:'s0/p1',peers:false}]);
  markRoleParagraphs(doc,[r]);
  assert.equal(doc.inspectFormatting('s0/p1').styleId,r.id);
  for (const ref of ['s0/p2','s0/p3',cr]) assert.notEqual(doc.inspectFormatting(ref).styleId,r.id);
});

test('예시가 묶음 한도를 넘으면 큰 사진만 회색 자리 그림으로(그림 개체·크기는 그대로, 작은 로고는 그대로) — 서울시 21MB', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  const logo = /binaryItemIDRef="([^"]+)"/.exec(doc.sections[0].xml)[1];
  const logoBytes = [...doc.binaryItem(logo).bytes];
  const big = doc._addBinary(new Uint8Array(400 * 1024).fill(7), { ext: 'jpg', mime: 'image/jpeg' });
  doc.header.xml = doc.header.xml.replace('</hh:borderFills>', `<hh:borderFill id="999"><hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="${big}"/></hc:imgBrush></hc:fillBrush></hh:borderFill></hh:borderFills>`);
  assert.equal(shrinkLargePictures(doc), 1);
  const again = loadDoc(docBytesSync(doc));
  const b = again.binaryItem(big);
  assert.equal(b.mime, 'image/png'); assert.ok(b.bytes.length < 200, `${b.bytes.length}`);
  assert.deepEqual([...again.binaryItem(logo).bytes], logoBytes, '작은 로고는 그대로');
});

test('칸 자리(slots)·개인정보 가리기: 예시 칸 글은 {{이름}}, 전화·이메일·주민번호·이름은 ○·0 으로, 작성자 정보는 지움 · 못 채운 자리는 ○○○', () => {
  const doc = loadDoc(makeAgency('A').bytes);
  setPara(doc, 's0/p13/n1', '<hp:run charPrIDRef="82"><hp:t>홍길동</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>(031-0000-1234)</hp:t></hp:run>');
  setPara(doc, 's0/p13/n2', '<hp:run charPrIDRef="82"><hp:t>문의 gildong@example.go.kr · 담당 홍길동 · 900101-1234567</hp:t></hp:run>');
  const hpf = doc.container.getText('Contents/content.hpf');
  doc.container.setText('Contents/content.hpf', hpf.replace('</opf:metadata>', '<opf:meta name="creator" content="text">hong.gildong</opf:meta></opf:metadata>'));
  assert.equal(setSlots(doc, [{ name: '담당자', at: 's0/p13/n1' }]), 1);
  const m = maskPersonal(doc, ['홍길동']);
  assert.equal(doc.text('s0/p13/n1', 'final'), '{{담당자}}');
  assert.equal(doc.text('s0/p13/n2', 'final'), '문의 ○○○@○○○ · 담당 ○○○ · 000000-0000000');
  assert.ok(m.texts >= 1 && m.meta >= 1, JSON.stringify(m));
  const all = loadDoc(docBytesSync(doc));
  const text = all.paragraphs({ nested: true }).map((p) => p.text).join('\n') + (all.container.getText('Contents/content.hpf') || '');
  assert.doesNotMatch(text, /홍길동|0000-1234|gildong|hong\.gildong|1234567/);
  assert.equal(maskText('연락처 02-0000-5678, 010 1234 5678'), '연락처 00-0000-0000, 000 0000 0000');
  assert.throws(() => setSlots(doc, [{ name: 'x', at: 's0/p13' }]), (e) => e.code === 'BAD_SLOT');
  // 쓰기: 채운 자리는 새 글, 못 채운 자리는 ○○○ + 영수증 unfilled_slots
  const exBytes = docBytesSync(doc);
  const out = loadDoc(blankBytes());
  const r = editPageLayout(out, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p13', to: 's0/p13' }], { documentOf: () => loadDoc(exBytes) });
  assert.match(out.paragraphs({ nested: true }).map((p) => p.text).join('|'), /○○○/);
  assert.deepEqual(r.reports[0].unfilled_slots, ['담당자']);
  const out2 = loadDoc(blankBytes());
  const r2 = editPageLayout(out2, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', from: 's0/p13', to: 's0/p13', fill: [{ find: '{{담당자}}', with: '김새글' }] }], { documentOf: () => loadDoc(exBytes) });
  assert.ok(out2.paragraphs({ nested: true }).some((p) => p.text === '김새글'));
  assert.equal(r2.reports[0].unfilled_slots, undefined);
});

test('용지·여백: 예시 값을 paper op 꼴로(mm 셋째 자리 — paper op 로 되돌리면 같은 HWPUNIT)', () => {
  const ex = loadDoc(makeAgency('A').bytes);
  const [op] = paperOf(ex);
  const m = attrs(ex.sections[0].xml, 'hp:margin');
  const doc = loadDoc(blankBytes());
  editPageLayout(doc, [op]);
  const got = attrs(doc.sections[0].xml, 'hp:margin');
  for (const k of ['left', 'right', 'top', 'bottom', 'header', 'footer']) assert.equal(got[k], m[k], `${k} ${got[k]} ≠ ${m[k]}`);
  const pe = attrs(ex.sections[0].xml, 'hp:pagePr'); const pr = attrs(doc.sections[0].xml, 'hp:pagePr');
  assert.deepEqual([pr.width, pr.height, pr.landscape], [pe.width, pe.height, pe.landscape]);
});

// [hwpx-cowork] 2026-12-03 skill 재설계(사용자 지시 '장 끼워 넣기를 절대 쓰지 않는다 — 서식을 묘사해 AI 가 그리게'): 예전 이 시험은 머리 덩어리를
// insert_document {resource} 로 끼웠다. 이제 표·상자는 표 꼴(table look), 로고는 skill 그림(figure image), 글은 insert {style} — 한 호출에 문서 차례대로 낸다.
const bfOf = (doc, id) => String(doc.header.block('borderFill', id) || '').replace(/\sid="\d+"/, '');
/** 표 칸마다 (자리, 합침, 선·배경 정의) — 예시 표와 새 표를 견준다 */
function cellLooks(doc, key) {
  const { sec, t } = doc._tableTarget(key); const xml = sec.xml.slice(t.start, t.end);
  return [...xml.matchAll(/<hp:tc\b[^>]*>[\s\S]*?<\/hp:tc>/g)].map((m) => {
    const a = attrs(m[0], 'hp:cellAddr'); const sp = attrs(m[0], 'hp:cellSpan');
    return `${a.rowAddr},${a.colAddr} ${sp.rowSpan}x${sp.colSpan} ${bfOf(doc, attrs(m[0], 'hp:tc').borderFillIDRef)}`;
  });
}

test('임시 서버: 표 꼴·그림으로 배운 skill → 한 호출에 머리 상자·본문·붙임 표·로고 → 반영 차례와 상관없이 문서 차례 · 선·배경 = 예시 · 끼워 넣기 거절', { timeout: 240000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-order-'));
  const clients = [];
  try {
    const A = srv.api('a');
    const exBytes = makeAgency('A').bytes; const ex = loadDoc(exBytes);
    const exFile = path.join(tmp, 'agency-a.hwpx'); fs.writeFileSync(exFile, exBytes);
    const client = new Client({ name: 'agency-order', version: '1' }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    const [titleT, dataT] = ex.tables();
    // 학습: 역할 스타일 + 표 꼴(제목 상자·붙임 표) + 그림(제목 상자 안 로고)
    const d1 = await uploadDoc(srv.base, srv.tokens.a, exFile);
    const s1 = await A(`/api/docs/${d1.id}/chat/send`, { method: 'POST', body: { text: '이 문서를 예시로 기관 서식 skill 을 만들어 줘. 이름: 가상A 서식', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
    const rid1 = s1.thread.turns.at(-1).rid;
    const task1 = await call('task', { doc_id: d1.id, request_id: rid1 });
    assert.doesNotMatch(textOf(task1), /insert_document \{resource|insert_document \{after/, '학습 지침이 끼워 넣기를 가르치지 않는다');
    const styles = [{ name: '가상A 1수준', from: 's0/p2' }, { name: '가상A 2수준', from: 's0/p3' }];
    const saved = json(await call('edit', { doc_id: d1.id, request_id: rid1, expected_attempt: 1, ops: [{ op: 'skill_save', name: '가상A 서식',
      instructions: '## 톤앤매너\n- 개조식, 명사형 끝맺음\n\n## 표와 상자\n- 문서 맨 앞 「제목 상자」, 끝에 「붙임 표」', styles,
      tables: [{ name: '제목 상자', from: titleT.key, kind: 'fixed' }, { name: '붙임 표', from: dataT.key }], images: [{ name: '로고', from: titleT.ref }] }] }));
    assert.ok(!saved.failed?.length, JSON.stringify(saved));
    const mine = (await A('/api/chat/skills')).skills.find((k) => k.name === '가상A 서식');
    const zip = await JSZip.loadAsync(Buffer.from((await A.res(`/api/chat/skills/${mine.id}/export`)).data));
    const zfile = (suffix) => zip.file(Object.keys(zip.files).find((n) => n.endsWith(suffix)));
    const md = await zfile('SKILL.md').async('string');
    const [pop] = paperOf(ex);
    assert.ok(md.includes(`{op:'paper', section:0, width_mm:${pop.width_mm}, height_mm:${pop.height_mm}, orientation:'portrait', margins:{left:${pop.margins.left}`), md.slice(md.indexOf('## 예시 자료')));
    assert.match(md, /「제목 상자」 고정 [\s\S]*look:\{attachment_id:<이 skill 첨부>, name:'제목 상자'\}/);
    assert.match(md, /「붙임 표」 자료 표 [\s\S]*look:\{attachment_id:<이 skill 첨부>, name:'붙임 표'\}/);
    assert.match(md, /「로고」 [\d.]+×[\d.]+mm[^\n]*「제목 상자」 꼴의 칸 안에 있다/);
    assert.doesNotMatch(md, /구성 요소\(예시 범위/, '예전 구성 요소 줄이 없다(학습은 뼈대 중심 — 예시 범위 끼워 넣기는 쓸 때 고를 수 있는 길로만 안내)');
    const looks = JSON.parse(await zfile('agency/looks.json').async('string'));
    assert.deepEqual(Object.keys(looks).sort(), ['붙임 표', '제목 상자']);
    const mf = JSON.parse(await zfile('agency/manifest.json').async('string'));
    assert.equal(mf.parts.length, 0); assert.equal(mf.images[0].name, '로고');
    assert.ok(zfile(`agency/images/${mf.images[0].file}`), '그림 파일이 묶음에 있다');
    const titleRows = Array.from({ length: looks['제목 상자'].rows }, () => Array.from({ length: looks['제목 상자'].cols }, () => ''));
    titleRows[0][looks['제목 상자'].cols - 1] = '새 보고서 제목';
    const dataRows = [['구분', '내용', '비고'], ['1', '담당 과제', ''], ['2', '협력 기관', '']].map((r) => r.slice(0, looks['붙임 표'].cols).concat(Array(Math.max(0, looks['붙임 표'].cols - 3)).fill('')));

    // 쓰기 — 두 문서: 하나는 번호 차례로 반영, 하나는 거꾸로
    // [hwpx-cowork] 2026-12-04 사람이 반영하는 세 경로와 추적 문서의 거절·복구까지 같은 문서에서 확인한다.
    for (const order of ['pid', 'reverse', 'all']) {
      const d2 = await uploadDoc(srv.base, srv.tokens.a, path.join(root, 'server', 'templates', 'blank.hwpx'), `새 보고서 ${order}.hwpx`);
      const D2 = `/api/docs/${d2.id}`;
      if (order === 'all') await A(`${D2}/settings`, { method:'PATCH', body:{editMode:'realtime',track:'tracked'} });
      const s2 = await A(`${D2}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 써 줘', mode: 'edit', route: 'queue', skills: [mine.id] } });
      const rid2 = s2.thread.turns.at(-1).rid;
      const atts = await A(`${D2}/attachments`); const skAid = String((Array.isArray(atts) ? atts : atts.attachments).find((a) => /\.skill$/.test(a.name)).aid);
      await call('task', { doc_id: d2.id, request_id: rid2 });
      // 2026-12-04 사용자 결정: 예시 범위 끼워 넣기는 현행대로 받는다(미리 해 보기만 — 아래 차례 시험에 넣지 않는다)
      const no = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, dry_run: true, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: skAid, resource: 'agency/example.hwpx', from: 's0/p1', to: 's0/p1' }] }));
      assert.ok(!no.failed?.length, JSON.stringify(no));
      const e1 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [{ op: 'styles', import: { attachment_id: skAid, resource: 'agency/example.hwpx' }, apply_now: true }, pop] }));
      assert.ok(!e1.failed?.length, JSON.stringify(e1));
      const L = (name) => ({ attachment_id: skAid, name });
      const attachmentList = async () => { const a = await A(`${D2}/attachments`); return Array.isArray(a) ? a : a.attachments; };
      if (order === 'all') {
        const before = (await attachmentList()).length;
        const preview = json(await call('edit', { doc_id:d2.id, request_id:rid2, expected_attempt:1, dry_run:true, ops:[{op:'table',after:'s0/p0',rows:titleRows,look:L('제목 상자')}] }));
        assert.ok(!preview.failed?.length, JSON.stringify(preview));
        assert.equal((await attachmentList()).length, before, '미리 보기 그림은 첨부에 남지 않는다');
      }
      const e2 = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, ops: [
        { op: 'table', after: 's0/p0', rows: titleRows, header_rows: 0, look: L('제목 상자') },
        { op: 'insert', after: 's0/p0', paragraphs: [{ runs: [{ text: '□ ' }, { text: '추진 배경', char: { bold: true } }], style: '가상A 1수준' }, { text: '○ 협업 절차', style: '가상A 2수준' }] },
        { op: 'figure', after: 's0/p0', attachment_id: skAid, image: '로고' },
        { op: 'table', after: 's0/p0', rows: dataRows, header_rows: 1, look: L('붙임 표') },
      ], done: '썼습니다' }));
      assert.ok(!e2.failed?.length && !e2.apply_failed?.length, JSON.stringify(e2));
      const bad = json(await call('edit', { doc_id: d2.id, request_id: rid2, expected_attempt: 1, dry_run: true, ops: [{ op: 'table', after: 's0/p0', rows: [['a']], look: L('없는 꼴') }] }));
      assert.match(JSON.stringify(bad), /있는 꼴: [^"]*제목 상자/);
      const pending = (await A(`${D2}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => (order === 'pid' ? a.pid - b.pid : b.pid - a.pid));
      const title = pending.find(p => p.table?.look?.kind === 'fixed');
      assert.ok(title?.table.pictureAids?.['로고']);
      assert.doesNotMatch(JSON.stringify(title.table), /image_data|iVBORw0K/);
      if (order === 'all') {
        await A(`${D2}/proposals/${title.pid}`, { method:'PATCH', body:{table:{rows:titleRows}} });
        const all = await A(`${D2}/requests/${rid2}/resolve`, {method:'POST', body:{apply:'rest'}});
        assert.equal(all.counts.failed, 0, JSON.stringify(all.results));
        assert.equal(all.counts.applied, pending.length);
      } else for (const p of pending) {
        const r = await A.res(`${D2}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
        assert.equal(r.status, 200, `${order} #${p.pid} ${JSON.stringify(r.data)}`);
      }
      const doc2 = loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data));
      // 맨 앞 '_' = 빈 새 문서의 구역 정의 문단(지울 수 없다 — 예전 끼워 넣기는 쪽 구성 제안이라 그 자리에 채웠지만, 표 넣기 제안은 문단 단위로 되돌리므로 합치지 않는다)
      assert.equal(shape(doc2), '_T□○_T', `${order}: 구역 정의 빈 줄 → 제목 상자 → 본문 → 로고(그림 문단) → 붙임 표 — ${shape(doc2)}`);
      const [t1, t2] = doc2.tables();
      assert.deepEqual(cellLooks(doc2, t1.key), cellLooks(ex, titleT.key), `${order}: 제목 상자의 칸 자리·합침·선·배경 = 예시`);
      assert.deepEqual(cellLooks(doc2, t2.key).slice(0, dataT.cols), cellLooks(ex, dataT.key).slice(0, dataT.cols), `${order}: 붙임 표 머리행 = 예시`);
      // 로고 둘: 제목 상자 꼴이 칸 안에 넣은 것(예시 그대로) + 따로 낸 figure {image}
      assert.equal(doc2.figures().length, 2, '칸 안 로고 + 따로 낸 로고');
      const head = doc2.paragraphs({ nested: false }).find((p) => p.text.includes('추진 배경'));
      assert.ok(inspectFormatting(doc2, head.ref).runs.some((r) => r.char.bold && r.text.includes('추진 배경')), '핵심어 굵게(runs)');      const mr = attrs(doc2.sections[0].xml, 'hp:margin'); const me = attrs(ex.sections[0].xml, 'hp:margin');
      for (const k of ['left', 'right', 'top', 'bottom', 'header', 'footer']) assert.equal(mr[k], me[k], `${order}: 여백 ${k}`);
      const working = async () => loadDoc(Buffer.from((await A.res(`${D2}/file?kind=working`)).data));
      if (order === 'all') {
        const tracked = loadDoc(Buffer.from((await A.res(`${D2}/file?kind=tracked`)).data));
        assert.ok(tracked.changes().some(c => c.kind === 'object' && c.objects.some(o => o.tag === 'hp:tbl')), '변경 추적 사본에 표 개체 변경이 있다');
        await A(`${D2}/changes/reject-all`, {method:'POST',body:{}});
        const rejected = await working();
        assert.equal(rejected.tables().length,0);
        assert.equal(rejected.figures().length,0);
        assert.equal(shape(rejected),'_');
        assert.match(rejected.sections[0].xml, /<hp:secPr\b/);
        for (const f of doc2.figures()) assert.ok(!rejected.binaryItem(f.binId)?.bytes?.length, '거절한 로고 바이트도 문서에서 지운다');
      } else if (order === 'pid') {
        await A(`${D2}/proposals/${title.pid}/undo`, {method:'POST',body:{}});
        const undone = await working();
        assert.equal(undone.tables().length,1);
        assert.equal(undone.figures().length,1);
        assert.equal(shape(undone),'_□○_T');
        assert.match(undone.sections[0].xml, /<hp:secPr\b/);
      }
    }
  } finally {
    for (const c of clients) await c.close().catch(() => {});
    await srv.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
