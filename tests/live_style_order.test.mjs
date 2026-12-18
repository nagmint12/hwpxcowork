// 기관 서식 스타일 자리(2026-12-07 사용자 지시): 편집기가 역할 스타일을 바탕글 다음(2번째)부터 넣으면 실시간 저장도 그 자리를 지킨다
// (engine/formatting.js placeStylesLike — 덧붙인 스타일을 편집기 목록 자리로 옮기고 번호를 자리대로 다시 매김, server/live.js 가 부른다).
// 편집기 쪽 문서는 시험 안에서 직접 만든다: 바탕글 뒤에 스타일 k 개를 끼우고 그 뒤 번호를 k 씩 민다(한/글 = 목록 자리가 번호).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { remapProposalStyleIds } from '../server/service.js';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const BLANK = fs.readFileSync('server/templates/blank.hwpx');
const names = (doc) => doc.formattingCatalog().styles.map((s) => s.name);
const styleName = (doc, id) => doc.formattingCatalog().styles.find((s) => s.id === String(id))?.name;
const paraStyle = (doc, ref) => styleName(doc, doc.inspectFormatting(ref).styleId);
const nextOf = (doc, name) => {
  const tag = doc.header.xml.match(new RegExp(String.raw`<hh:style\b[^>]*\bname="${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/&/g, '&amp;')}"[^>]*>`))[0];
  return styleName(doc, /nextStyleIDRef="(\d+)"/.exec(tag)[1]);
};
const newStyle = (id, name) => `<hh:style id="${id}" type="PARA" name="${name}" engName="" paraPrIDRef="0" charPrIDRef="0" nextStyleIDRef="${id}" langID="1042" lockForm="0"/>`;

/** 편집기가 importStyles 로 바탕글 다음에 넣은 꼴: 번호 ≥ 1 을 k 만큼 밀고 1..k 에 새 스타일 */
function insertAfterNormal(doc, added) {
  const k = added.length;
  const shift = (xml) => xml.replace(/\b(styleIDRef|nextStyleIDRef)="(\d+)"/g, (a, key, v) => (Number(v) >= 1 ? `${key}="${Number(v) + k}"` : a));
  let h = shift(doc.header.xml).replace(/(<hh:style\b[^>]*?\bid=")(\d+)"/g, (a, pre, v) => (Number(v) >= 1 ? `${pre}${Number(v) + k}"` : a));
  h = h.replace(/(<hh:style\b[^>]*\bid="0"[^>]*\/>)/, (s0) => s0 + added.map((n, i) => newStyle(i + 1, n)).join(''));
  h = h.replace(/<hh:styles itemCnt="(\d+)"/, (a, n) => `<hh:styles itemCnt="${Number(n) + k}"`);
  doc.header.xml = h;
  for (const sec of doc.sections) sec.load(shift(sec.xml));
}

async function styledDoc() {
  const doc = await HwpxDoc.load(BLANK);
  doc.insertTracked('s0/p0', 0, '제목 문단', { author: '시험' }); doc.acceptAll();
  doc.formatRange('s0/p0', { start: 0, end: 5, styleId: '5' });
  return doc;
}

test('엔진: 편집기 자리(바탕글 다음)로 옮기고 본문·다음 스타일 참조를 이름 그대로 지킨다', async () => {
  const doc = await styledDoc();
  doc.header.xml = doc.header.xml.replace(/(<hh:style\b[^>]*name="&amp;본문제목"[^>]*nextStyleIDRef=")\d+"/, '$16"');
  const head = await HwpxDoc.load(await doc.save());
  insertAfterNormal(head, ['가상 1수준', '가상 2수준']);
  assert.deepEqual(names(head).slice(0, 4), ['바탕글', '가상 1수준', '가상 2수준', '&󰋪']);
  const firstAdded = String(names(doc).length);   // 덧붙인 첫 스타일의 번호 = 새 문서 틀의 스타일 수(2026-12-10 '&참고문헌' 더해 24)
  const copied = await doc.copyStyleDefinitionsFrom(head);
  assert.deepEqual(copied.added, ['가상 1수준', '가상 2수준']);
  assert.deepEqual(names(doc).slice(-2), ['가상 1수준', '가상 2수준'], '덧붙이기만 하면 끝에 간다(고치기 전 동작)');
  const placed = doc.placeStylesLike(head, copied.added);
  assert.equal(placed.changed, true);
  assert.deepEqual(names(doc), names(head), '편집기와 같은 차례');
  assert.deepEqual(doc.formattingCatalog().styles.map((s) => s.id), names(doc).map((_, i) => String(i)), '번호 = 자리');
  assert.equal(paraStyle(doc, 's0/p0'), '&본문제목', '본문 문단은 같은 이름의 스타일을 가리킨다');
  assert.equal(nextOf(doc, '&본문제목'), '&본문 1.', '다음 스타일도 이름 그대로');
  assert.equal(nextOf(doc, '가상 2수준'), '가상 2수준');
  assert.equal(placed.map['5'], '7'); assert.equal(placed.map[firstAdded], '1'); assert.equal(placed.map['0'], '0');
  // 다시 열어도 같다
  const again = await HwpxDoc.load(await doc.save());
  assert.deepEqual(names(again), names(head));
  assert.equal(paraStyle(again, 's0/p0'), '&본문제목');
  assert.equal(again.formattingFingerprint('s0/p0'), head.formattingFingerprint('s0/p0'), '지문(뜻)이 편집기 문서와 같다');
});

test('엔진: 편집기도 끝에 붙였으면(취소 = 끝) 번호를 바꾸지 않는다', async () => {
  const doc = await styledDoc();
  const head = await HwpxDoc.load(await doc.save());
  head.header.addItem('styles', 'style', newStyle(0, '가상 끝'));
  const copied = await doc.copyStyleDefinitionsFrom(head);
  const before = doc.header.xml; const sec = doc.sections[0].xml;
  const placed = doc.placeStylesLike(head, copied.added);
  assert.equal(placed.changed, false);
  assert.equal(doc.header.xml, before); assert.equal(doc.sections[0].xml, sec);
  assert.equal(names(doc).at(-1), '가상 끝');
});

test('제안에 저장된 스타일 번호도 옮긴다(styleId·XML·눌러 둔 표 되돌리기)', () => {
  const xml = '<hp:p styleIDRef="5"/><hp:p styleIDRef="0"/>';
  const meta = { proposals: [
    { id: 'p1', input: { format: { styleId: '5' }, paragraphs: [{ text: 'a', format: { styleId: '7' } }] }, undo: { before: { styleId: '5' } } },
    { id: 'p2', tableUndo: { beforeZ: deflateRawSync(Buffer.from(xml)).toString('base64') }, xml },
    { id: 'p3', input: { format: { styleId: '0' } } },
  ] };
  const n = remapProposalStyleIds(meta, { 0: '0', 5: '7', 7: '9' });
  assert.ok(n >= 5);
  assert.equal(meta.proposals[0].input.format.styleId, '7');
  assert.equal(meta.proposals[0].input.paragraphs[0].format.styleId, '9');
  assert.equal(meta.proposals[0].undo.before.styleId, '7');
  assert.equal(meta.proposals[1].xml, '<hp:p styleIDRef="7"/><hp:p styleIDRef="0"/>');
  assert.equal(inflateRawSync(Buffer.from(meta.proposals[1].tableUndo.beforeZ, 'base64')).toString(), '<hp:p styleIDRef="7"/><hp:p styleIDRef="0"/>');
  assert.equal(meta.proposals[2].input.format.styleId, '0');
});

test('임시 서버: 실시간 저장이 바탕글 다음 자리를 지키고, 다시 보내도 새 기록을 만들지 않는다', { timeout: 120000 }, async () => {
  const s = await startServer();
  try {
    const start = await styledDoc();
    const meta = await uploadDoc(s.base, s.tokens.a, Buffer.from(await start.save()), 'style-order.hwpx');
    const head = await HwpxDoc.load(await start.save());
    insertAfterNormal(head, ['가상 1수준', '가상 2수준']);
    const headers = { Authorization: 'Bearer ' + s.tokens.a, 'Content-Type': 'application/octet-stream' };
    const body = await head.save();
    const first = await fetch(`${s.base}/api/docs/${meta.id}/live?base=1&loaded=1&seq=1`, { method: 'PUT', headers, body });
    const out = await first.json();
    assert.equal(first.status, 200, JSON.stringify(out));
    assert.equal(out.version, 2);
    const file = await fetch(`${s.base}/api/docs/${meta.id}/file?kind=working`, { headers });
    const saved = await HwpxDoc.load(new Uint8Array(await file.arrayBuffer()));
    assert.deepEqual(names(saved), names(head), '저장본도 바탕글 다음 2번째부터');
    assert.equal(paraStyle(saved, 's0/p0'), '&본문제목');
    assert.equal(saved.text('s0/p0'), '제목 문단');
    const second = await fetch(`${s.base}/api/docs/${meta.id}/live?base=2&loaded=2&seq=2`, { method: 'PUT', headers, body });
    const out2 = await second.json();
    assert.equal(second.status, 200, JSON.stringify(out2));
    assert.equal(out2.version, 2, '같은 문서를 다시 보내면 바꿀 것이 없다');
  } finally { await s.stop(); }
});

// ── 2026-12-09 리본 [기관 서식 스타일]: 이미 있는 스타일의 차례만 바꾼 것(편집기 WASM reorderStyles)도 저장한다(engine/formatting.js orderStylesLike)
/** 편집기 reorderStyles 꼴: 이름 있는 스타일을 바탕글 다음(1..)으로 옮기고 번호를 자리대로 다시 매김 */
function moveAfterNormal(doc, picked) {
  const list = doc.formattingCatalog().styles.map((s) => ({ id: s.id, name: s.name }));
  const rest = list.filter((s) => !picked.includes(s.name));
  const order = [rest[0], ...picked.map((n) => list.find((s) => s.name === n)), ...rest.slice(1)];
  const map = Object.fromEntries(order.map((s, i) => [s.id, String(i)]));
  const remap = (xml) => xml.replace(/\b(styleIDRef|nextStyleIDRef)="(\d+)"/g, (a, k, v) => (map[v] != null ? `${k}="${map[v]}"` : a));
  const tags = [...doc.header.xml.matchAll(/<hh:style\b[^>]*\/>/g)].map((m) => m[0]);
  const byId = Object.fromEntries(tags.map((t) => [/\bid="(\d+)"/.exec(t)[1], t]));
  const body = order.map((s, i) => remap(byId[s.id]).replace(/\bid="\d+"/, `id="${i}"`)).join('');
  const all = /(<hh:style\b[^>]*\/>)+/.exec(doc.header.xml)[0];
  doc.header.xml = remap(doc.header.xml.replace(all, '\u0000')).replace('\u0000', body);
  for (const sec of doc.sections) sec.load(remap(sec.xml));
}

async function endStyledDoc() {
  const doc = await styledDoc();
  doc.header.addItem('styles', 'style', newStyle(0, '가상 1수준'));
  doc.header.addItem('styles', 'style', newStyle(0, '가상 2수준'));
  const saved = await HwpxDoc.load(await doc.save());
  saved.insertFinalParagraphsAfter(0, 0, ['둘째 문단']);
  const id1 = saved.formattingCatalog().styles.find((s) => s.name === '가상 1수준').id;
  saved.formatRange('s0/p1', { start: 0, end: 5, styleId: id1 });
  return HwpxDoc.load(await saved.save());
}

test('엔진: 차례만 바뀐 스타일을 편집기 차례로 옮기고 본문 참조를 이름 그대로 지킨다(orderStylesLike)', async () => {
  const doc = await endStyledDoc();
  assert.deepEqual(names(doc).slice(-2), ['가상 1수준', '가상 2수준']);
  assert.equal(paraStyle(doc, 's0/p1'), '가상 1수준');
  const head = await HwpxDoc.load(await doc.save());
  moveAfterNormal(head, ['가상 1수준', '가상 2수준']);
  assert.deepEqual(names(head).slice(0, 3), ['바탕글', '가상 1수준', '가상 2수준']);
  assert.equal(paraStyle(head, 's0/p1'), '가상 1수준');
  const copied = await doc.copyStyleDefinitionsFrom(head);
  assert.equal(copied.changed, false, '새 이름은 없다');
  const ordered = doc.orderStylesLike(head);
  assert.equal(ordered.changed, true);
  assert.deepEqual(names(doc), names(head), '편집기와 같은 차례');
  assert.deepEqual(doc.formattingCatalog().styles.map((s) => s.id), names(doc).map((_, i) => String(i)), '번호 = 자리');
  assert.equal(paraStyle(doc, 's0/p0'), '&본문제목');
  assert.equal(paraStyle(doc, 's0/p1'), '가상 1수준');
  assert.equal(doc.orderStylesLike(head).changed, false, '다시 부르면 바꿀 것이 없다');
  // 이름 묶음이 다르면(편집기에서 하나 지움) 손대지 않는다
  const fewer = await HwpxDoc.load(await doc.save());
  fewer.header.xml = fewer.header.xml.replace(/<hh:style\b[^>]*name="가상 2수준"[^>]*\/>/, '');
  const before = await endStyledDoc();
  assert.equal(before.orderStylesLike(fewer).changed, false);
});

test('임시 서버: 실시간 저장이 스타일 차례 바꾸기(바탕글 다음으로)를 저장하고, 다시 보내도 새 기록을 만들지 않는다', { timeout: 120000 }, async () => {
  const s = await startServer();
  try {
    const start = await endStyledDoc();
    const meta = await uploadDoc(s.base, s.tokens.a, Buffer.from(await start.save()), 'style-reorder.hwpx');
    const head = await HwpxDoc.load(await start.save());
    moveAfterNormal(head, ['가상 1수준', '가상 2수준']);
    const headers = { Authorization: 'Bearer ' + s.tokens.a, 'Content-Type': 'application/octet-stream' };
    const body = await head.save();
    const first = await fetch(`${s.base}/api/docs/${meta.id}/live?base=1&loaded=1&seq=1`, { method: 'PUT', headers, body });
    const out = await first.json();
    assert.equal(first.status, 200, JSON.stringify(out));
    assert.equal(out.version, 2);
    const file = await fetch(`${s.base}/api/docs/${meta.id}/file?kind=working`, { headers });
    const saved = await HwpxDoc.load(new Uint8Array(await file.arrayBuffer()));
    assert.deepEqual(names(saved), names(head), '저장본도 바탕글 다음 2번째부터');
    assert.equal(paraStyle(saved, 's0/p0'), '&본문제목');
    assert.equal(paraStyle(saved, 's0/p1'), '가상 1수준');
    assert.equal(saved.text('s0/p1'), '둘째 문단');
    const second = await fetch(`${s.base}/api/docs/${meta.id}/live?base=2&loaded=2&seq=2`, { method: 'PUT', headers, body });
    const out2 = await second.json();
    assert.equal(second.status, 200, JSON.stringify(out2));
    assert.equal(out2.version, 2, '같은 문서를 다시 보내면 바꿀 것이 없다');
  } finally { await s.stop(); }
});
