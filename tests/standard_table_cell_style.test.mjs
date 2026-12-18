// node --test tests/standard_table_cell_style.test.mjs — 표가 없는 문서에 넣는 새 표의 칸·캡션 스타일(2026-12-10)
// 운영 문서 mxgxfrahebcb07: 표준서식 스타일이 다 든 새 문서(server/templates/blank.hwpx)에 AI 가 넣은 표 2개의 칸이 '&표내용__' 대신 바탕글,
// 캡션이 '&표제목' 대신 표 앞 문단 스타일('&󰋪' — 글머리를 뗀 모양)로 들어갔다. 서식명세(skill/hwpx-standard-report/reference/서식명세.md §3·§4):
// 표 칸(머리·본문) = '&표내용__', 표 캡션 = '&표제목', 그림 캡션 = '&그림제목'. 그 스타일이 없는 문서는 예전처럼 바탕글 모양.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const DATE = new Date('2026-12-10T00:00:00Z');
const blank = () => loadDoc(fs.readFileSync(BLANK));
const styleName = (doc, id) => (new RegExp(`<hh:style id="${id}"[^>]*name="([^"]*)"`).exec(doc.header.xml) || [])[1];
const styleIdOf = (doc, name) => (new RegExp(`<hh:style id="(\\d+)"[^>]*name="${name}"`).exec(doc.header.xml) || [])[1];
const block = (doc, tag, id) => new RegExp(`<hh:${tag} id="${id}"[\\s\\S]*?</hh:${tag}>`).exec(doc.header.xml)?.[0] || '';

/** 구역 0 의 표마다 { cells: [{styleName, align, charPr}], caption: {styleName, heading} } */
function tablesOf(doc) {
  const xml = doc.sections[0].xml;
  return [...xml.matchAll(/<hp:tbl\b[\s\S]*?<\/hp:tbl>/g)].map((m) => {
    const t = m[0];
    const cap = /<hp:caption\b[\s\S]*?<\/hp:caption>/.exec(t)?.[0] || '';
    const body = t.replace(/<hp:caption\b[\s\S]*?<\/hp:caption>/, '');
    const cells = [...body.matchAll(/<hp:tc\b[\s\S]*?<\/hp:tc>/g)].map((c) => {
      const [, pp, st] = /paraPrIDRef="(\d+)" styleIDRef="(\d+)"/.exec(c[0]);
      return { styleName: styleName(doc, st), align: (/horizontal="(\w+)"/.exec(block(doc, 'paraPr', pp)) || [])[1], charPr: /<hp:run charPrIDRef="(\d+)"/.exec(c[0])[1], header: /\bheader="1"/.test(c[0]) };
    });
    const cp = cap ? /paraPrIDRef="(\d+)" styleIDRef="(\d+)"/.exec(cap) : null;
    return { cells, caption: cp ? { styleName: styleName(doc, cp[2]), heading: (/<hh:heading type="(\w+)"/.exec(block(doc, 'paraPr', cp[1])) || [])[1] } : null };
  });
}

/** 운영 문서와 같은 꼴: 글머리표 문단 뒤 캡션 표, 그 뒤 또 캡션 표(둘째 표는 첫 표를 본보기로 삼는다) */
function twoTables(prepare = () => {}) {
  const doc = blank();
  prepare(doc);
  doc.insertFinalParagraphsAfter(0, 0, ['글머리표 본문 문단']);
  doc.formatParagraphs(['s0/p1'], { styleId: 1 });
  doc.insertTableAfter(0, 1, { rows: [['구분', '내용', '값'], ['가', '설명', '12'], ['나', '설명', '3,400']], headerRows: 1, caption: '첫 표' }, { author: 't', date: DATE });
  doc.insertTableAfter(0, 2, { rows: [['구분', '내용'], ['다', '설명']], headerRows: 1, caption: '둘째 표' }, { author: 't', date: DATE });
  return { doc, tables: tablesOf(doc) };
}

test("표준서식 스타일이 있는 문서: 새 표 칸은 '&표내용__', 캡션은 '&표제목' — 둘째 표도 같다", () => {
  const { doc, tables } = twoTables();
  assert.equal(tables.length, 2);
  const cellStyle = styleIdOf(doc, '&amp;표내용__');
  assert.ok(cellStyle, '시험 전제: blank.hwpx 에 &표내용__ 이 있다');
  const cellCharPr = (/charPrIDRef="(\d+)"/.exec(new RegExp(`<hh:style id="${cellStyle}"[^>]*>`).exec(doc.header.xml)[0]) || [])[1];
  for (const [i, t] of tables.entries()) {
    for (const c of t.cells) assert.equal(c.styleName, '&amp;표내용__', `표 ${i} 칸: ${JSON.stringify(c)}`);
    assert.deepEqual(t.caption, { styleName: '&amp;표제목', heading: 'NONE' }, `표 ${i} 캡션`);
    // 본문 칸 글자 모양 = 스타일의 글자 모양(머리행만 굵게 바꾼 모양)
    for (const c of t.cells.filter((x) => !x.header)) assert.equal(c.charPr, cellCharPr, `표 ${i} 본문 칸 글자 모양`);
  }
  // 정렬(서식명세 §4): 머리 가운데, 첫 열 왼쪽, 숫자 열 오른쪽, 나머지 가운데
  const first = tables[0].cells;
  assert.deepEqual(first.slice(0, 3).map((c) => c.align), ['CENTER', 'CENTER', 'CENTER']);
  assert.deepEqual(first.slice(3, 6).map((c) => c.align), ['LEFT', 'CENTER', 'RIGHT']);
});

test("'&표내용__'·'&표제목' 이 없는 문서: 칸은 예전처럼 바탕글 모양, 캡션은 표 앞 문단 모양에서 머리를 뗀다", () => {
  const { tables } = twoTables((doc) => {
    doc.header.xml = doc.header.xml.replace('name="&amp;표내용__"', 'name="다른 칸 이름"').replace('name="&amp;표제목"', 'name="다른 제목 이름"');
  });
  for (const t of tables) {
    for (const c of t.cells) assert.equal(c.styleName, '바탕글', JSON.stringify(c));
    assert.equal(t.caption.heading, 'NONE');
    assert.notEqual(t.caption.styleName, '다른 제목 이름');
  }
});
