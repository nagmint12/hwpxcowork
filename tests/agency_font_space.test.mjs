// '글꼴에 어울리는 빈칸'(글자 모양 useFontSpace)이 새 문서 틀에서 새지 않는가(2026-12-22).
// 운영 확인 문서 W2(학위논문): 예시 문서는 모든 글자 모양이 0 인데, 새 문서 틀의 바탕글(KoPub, 1)에 글꼴만 한양신명조로 바꾼 스타일·표 칸이 1 을 물려받아
// 한/글에서 굵은 표 제목의 낱말이 붙어 보였다(공백 글리프가 없는 HFT 를 굵게 쓰면 한/글 빈칸 = 0.05em — artifacts/fontspace-bold-20261222).
//   · 글꼴을 바꾸면 이 문서의 같은 글꼴 스타일이 쓰는 값을 따른다 — 문서에 없는 글꼴·값이 갈리는 글꼴은 바탕 값 그대로
//   · 표 꼴이 값을 배우고(char.fontSpace) 그대로 입힌다 — 값이 없는 예전 꼴은 묶음의 예시 문서에서 읽는다
//   · 예시 문단으로 지은 스타일도 예시 값 · 평가(예시와 견주기)가 이 값도 본다 · 모델에게는 새 열쇠를 보이지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { defineStyle, formatParagraphs, fontSpaceHabits, inspectFormatting, charShapeProps, charFontSpace, styleDefinitions, validateFormatSpec } from '../engine/formatting.js';
import { extractTableLook, applyTableLook } from '../engine/agency/table-look.js';
import { defineRoleStyles } from '../engine/agency/style-from.js';
import { TableLookSchema, fillLookFontSpace } from '../server/agency-look.js';
import { CharFormatSchema } from '../server/format-schema.js';
import { compareToExample } from '../engine/agency/fidelity.js';
import { docBytesSync } from '../engine/toc.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const charOfStyle = (doc, name) => { const id = styleDefinitions(doc).find((s) => s.name === name).charPrId; return { ...charShapeProps(doc, id), fontSpace: charFontSpace(doc, id) }; };
const HFT = '한양신명조';
const cellChars = (doc, key) => doc.tables().find((t) => t.key === key).cells.flatMap((c) => c.refs).flatMap((r) => inspectFormatting(doc, r).runs.map((x) => ({ ...x.char, fontSpace: charFontSpace(doc, x.charPrId) })));

test('글꼴만 바꾼 새 스타일은 문서의 같은 글꼴 스타일 값을 따른다', () => {
  const doc = blank();
  assert.equal(charOfStyle(doc, '바탕글').fontSpace, true, '새 문서 틀의 바탕글은 1 이다(이 시험의 전제)');
  defineStyle(doc, { name: '예시 본문', format: { char: { font: HFT, sizePt: 11, fontSpace: false } } });
  defineStyle(doc, { name: '표 칸', format: { char: { font: HFT, sizePt: 10, bold: true } } });
  assert.deepEqual([charOfStyle(doc, '표 칸').font, charOfStyle(doc, '표 칸').fontSpace], [HFT, false]);
  defineStyle(doc, { name: '바탕글', update: true, format: { char: { font: HFT } } });
  assert.equal(charOfStyle(doc, '바탕글').fontSpace, false, '스타일 수정(update)도 같다');
});

test('문서에 없는 글꼴·값이 갈리는 글꼴·글꼴을 바꾸지 않은 서식은 바탕 값 그대로', () => {
  const doc = blank();
  defineStyle(doc, { name: '없는 글꼴', format: { char: { font: HFT } } });
  assert.equal(charOfStyle(doc, '없는 글꼴').fontSpace, true);
  defineStyle(doc, { name: '끔', format: { char: { font: '돋움', fontSpace: false } } });
  defineStyle(doc, { name: '켬', format: { char: { font: '돋움', fontSpace: true } } });
  assert.equal(fontSpaceHabits(doc.header.xml).has('돋움'), false);
  defineStyle(doc, { name: '갈림', format: { char: { font: '돋움', sizePt: 9 } } });
  assert.equal(charOfStyle(doc, '갈림').fontSpace, true);
  defineStyle(doc, { name: '크기만', baseStyle: '끔', format: { char: { sizePt: 20 } } });
  assert.equal(charOfStyle(doc, '크기만').fontSpace, false);
});

function exampleTable(fontSpace) {
  const doc = blank();
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['구분', '점검 내용'], ['가 나', '다 라 마'], ['바 사', '아 자']], headerRows: 1 });
  const refs = doc.tables().find((t) => t.key === tableKey).cells.flatMap((c) => c.refs);
  formatParagraphs(doc, refs, { char: { font: HFT, sizePt: 10, bold: true, fontSpace } });
  return { doc, key: tableKey };
}

test('표 꼴은 예시의 빈칸 폭 꼴을 배우고 새 문서 표에 그대로 입힌다', () => {
  for (const fontSpace of [false, true]) {
    const ex = exampleTable(fontSpace);
    const look = TableLookSchema.parse(extractTableLook(ex.doc, ex.key, {}));
    assert.equal(look.body.cells[0].char.fontSpace, fontSpace);
    const doc = blank();
    const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['ㄱ', 'ㄴ'], ['ㄷ ㄹ', 'ㅁ ㅂ']], headerRows: 1 });
    applyTableLook(doc, tableKey, look);
    const chars = cellChars(doc, tableKey);
    assert.ok(chars.length >= 4 && chars.every((c) => c.font === HFT && c.fontSpace === fontSpace), JSON.stringify(chars.map((c) => [c.font, c.fontSpace])));
  }
});

test('값이 없는 예전 꼴은 묶음의 예시 문서에서 읽는다 — 묶음 자료·값이 있는 꼴은 그대로', async () => {
  const ex = exampleTable(false);
  const old = extractTableLook(ex.doc, ex.key, {});
  for (const r of [...old.header, old.body]) for (const c of r.cells) delete c.char.fontSpace;
  const bytes = docBytesSync(ex.doc);
  const archive = { resources: [{ path: 'agency/example-2.hwpx' }], async read(p) { assert.equal(p, 'agency/example-2.hwpx'); return { bytes }; } };
  const looks = { '점검 표': structuredClone(old), '값 있음': { cells: [[{ char: { font: HFT, fontSpace: true } }]] } };
  await fillLookFontSpace(archive, looks, [{ name: '점검 표', example: 2 }]);
  assert.ok([...looks['점검 표'].header, looks['점검 표'].body].flatMap((r) => r.cells).every((c) => c.char.fontSpace === false));
  assert.equal(looks['값 있음'].cells[0][0].char.fontSpace, true);
  const none = { a: structuredClone(old) };
  await fillLookFontSpace({ resources: [], read() { throw new Error('부르지 않는다'); } }, none);
  assert.deepEqual(none.a, old, '예시가 없으면 비워 둔다');
});

test('예시 문단으로 지은 스타일도 예시의 값이다', () => {
  const doc = blank();
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['가 나 다']], headerRows: 0 });
  const at = doc.tables().find((t) => t.key === tableKey).cells[0].refs[0];
  formatParagraphs(doc, [at], { char: { font: HFT, sizePt: 12, fontSpace: false } });
  defineRoleStyles(doc, [{ name: '역할 본문', from: at }]);
  assert.deepEqual([charOfStyle(doc, '역할 본문').font, charOfStyle(doc, '역할 본문').fontSpace], [HFT, false]);
});

test('예시와 견주기는 이 값의 차이도 본다', async () => {
  const a = exampleTable(false); const b = exampleTable(true);
  const same = compareToExample(a.doc, exampleTable(false).doc); const diff = compareToExample(a.doc, b.doc);
  const text = JSON.stringify(diff);
  assert.ok(!JSON.stringify(same).includes('글꼴에 어울리는 빈칸'));
  assert.ok(text.includes('글꼴에 어울리는 빈칸 끔') && text.includes('글꼴에 어울리는 빈칸 켬'), text.slice(0, 600));
});

test('서식 조회 결과의 꼴은 그대로다 — 모델이 읽는 서식 보기·반영 전 제안의 서식 견주기가 함께 쓴다', () => {
  const doc = blank();
  assert.equal('fontSpace' in charShapeProps(doc, '0'), false);
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['가 나']], headerRows: 0 });
  const ref = doc.tables().find((t) => t.key === tableKey).cells[0].refs[0];
  assert.ok(inspectFormatting(doc, ref).runs.every((r) => !('fontSpace' in r.char)));
});

test('모델에게는 새 열쇠를 보이지 않는다', () => {
  assert.equal(CharFormatSchema.safeParse({ font: HFT, fontSpace: false }).success, false);
  assert.throws(() => validateFormatSpec({ char: { nope: 1 } }), (e) => /받는 속성/.test(e.message) && !/fontSpace/.test(e.message));
  assert.throws(() => validateFormatSpec({ char: { fontSpace: 1 } }), /true\/false/);
});
