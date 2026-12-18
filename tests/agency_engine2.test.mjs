// 기관 서식 skill 엔진 갈래 2차(2026-12-04 — 운영 5기관 실측 artifacts/agency-skill-macro-20261203/private/compare-20261204/SUMMARY.md 'B 엔진·서버 문제').
// 실제 기관 문서는 쓰지 않는다 — 같은 구조를 빈 문서에서 만든다(칸 안 여백 0.5mm 표, 칸보다 조금 넓은 그림, 원본과 비율이 다른 보이는 크기, 떠 있는 그림 …).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadDoc, saveDoc, logoPng } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';
import { extractTableLook, applyTableLook, lookEditOps } from '../engine/agency/table-look.js';
import { defineRoleStyles, paragraphStyleFormat } from '../engine/agency/style-from.js';
import { formattingCatalog, inspectFormatting, defineStyle, formatParagraphs } from '../engine/formatting.js';
import { editPageLayout } from '../engine/page-layout.js';
import { TableLookSchema } from '../server/agency-look.js';

const MM = 7200 / 25.4;
const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const tableXml = (doc, key) => { const { sec, t } = doc._tableTarget(key); return sec.xml.slice(t.start, t.end); };
const pics = (xml) => [...xml.matchAll(/<hp:pic\b[\s\S]*?<\/hp:pic>/g)].map((m) => {
  const p = m[0]; const g = (re) => re.exec(p);
  return { open: p.slice(0, p.indexOf('>') + 1), cur: g(/<hp:curSz width="(\d+)" height="(\d+)"/).slice(1).map(Number), pos: g(/<hp:pos\b[^>]*\/>/)[0] };
});
const attr = (tag, k) => new RegExp(`\\s${k}="([^"]*)"`).exec(tag)?.[1];
const SOLID = { left: 'SOLID 0.12 #000000', right: 'SOLID 0.12 #000000', top: 'SOLID 0.12 #000000', bottom: 'SOLID 0.12 #000000' };
const pad = (v) => ({ left: v, right: v, top: v, bottom: v });

// 머리띠 꼴(교육부·문체부 보도자료와 같은 구조 — 값은 가상): 1×3, 칸 안 여백 0.5mm, 왼쪽 칸 = 떠 있는 로고(보이는 크기 비율 ≠ 원본),
// 오른쪽 칸 = 칸 안쪽(53.091mm)보다 조금 넓은 그림(53.22mm)
const BAND = {
  kind: 'fixed', rows: 1, cols: 3, col_widths_mm: [47.103, 67.07, 54.091], row_heights_mm: [10.562], merges: [], text_cells: [],
  table_box: { in_margin_mm: pad(0.5), out_margin_mm: pad(1), lines: SOLID },
  cells: [[
    { lines: SOLID, valign: 'CENTER', padding_mm: pad(0.5), height_mm: 10.562, pictures: [{ image: '로고', width_mm: 38.989, height_mm: 9.698,
      place: { treat_as_char: false, text_wrap: 'IN_FRONT_OF_TEXT', text_flow: 'BOTH_SIDES', vert_rel_to: 'PARA', horz_rel_to: 'PARA', vert_align: 'TOP', horz_align: 'LEFT', vert_offset_mm: 0, horz_offset_mm: 3.358, flow_with_text: true, allow_overlap: false } }] },
    { lines: SOLID, valign: 'CENTER', padding_mm: pad(0.5), height_mm: 10.562 },
    { lines: SOLID, valign: 'CENTER', padding_mm: pad(0.5), height_mm: 10.562, pictures: [{ image: '띠', width_mm: 53.22, height_mm: 11.285 }] },
  ]],
};
const IMAGES = { 로고: logoPng(180, 40), 띠: logoPng(150, 32, 'diamond') };

test('꼴 칸 그림: 칸 안쪽보다 조금 넓어도 예시 크기 그대로, 보이는 크기의 비율 그대로, 떠 있는 그림은 떠 있게', () => {
  assert.ok(TableLookSchema.safeParse(BAND).success, '꼴 계약(서버 TableLookSchema)이 place·table_box 를 받는다');
  const doc = blank();
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['', '', '']], headerRows: 0 });
  applyTableLook(doc, tableKey, BAND, { imageOf: (name) => IMAGES[name] });   // 종전: TABLE_SPEC '그림 폭(53.2mm)이 칸 안쪽 폭(53.0mm)보다 넓습니다'
  const [logo, band] = pics(tableXml(doc, tableKey));
  assert.ok(logo && band, '두 그림이 모두 칸에 들어갔다');
  const near = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1, `${msg}: ${a} ≈ ${b}`);
  near(band.cur[0], Math.round(53.22 * MM), '띠 그림 폭 = 예시');
  near(band.cur[1], Math.round(11.285 * MM), '띠 그림 높이 = 예시');
  near(logo.cur[0], Math.round(38.989 * MM), '로고 폭');
  near(logo.cur[1], Math.round(9.698 * MM), '로고 높이 = 예시 보이는 크기(원본 파일 비율 180:40 로 다시 재지 않는다)');
  assert.equal(attr(logo.pos, 'treatAsChar'), '0', '떠 있는 로고는 떠 있게');
  assert.equal(attr(logo.open, 'textWrap'), 'IN_FRONT_OF_TEXT');
  near(Number(attr(logo.pos, 'horzOffset')), 952, '가로 오프셋 = 예시');
  assert.equal(attr(band.pos, 'treatAsChar'), '1', '글자처럼 그림은 글자처럼');
  // 저장·다시 읽어도 같은 그림 둘
  assert.equal(pics(tableXml(loadDoc(saveDoc(doc)), tableKey)).length, 2);
});

test('꼴 칸 그림: 칸 안쪽보다 훨씬 넓어도 줄이거나 막지 않는다(2026-12-04 사용자 지시 — 작은 칸에 큰 그림은 한/글 관례)', () => {
  const doc = blank();
  const look = structuredClone(BAND);
  look.cells[0][2].pictures = [{ image: '띠', width_mm: 80, height_mm: 20 }];
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['', '', '']], headerRows: 0 });
  applyTableLook(doc, tableKey, look, { imageOf: (name) => IMAGES[name] });
  const band = pics(tableXml(doc, tableKey))[1];
  assert.ok(Math.abs(band.cur[0] - Math.round(80 * MM)) <= 2, `폭 = 꼴 그대로 80mm (${band.cur[0]})`);
  assert.ok(Math.abs(band.cur[0] / band.cur[1] - 4) < 0.01, `비율 4:1 그대로 (${band.cur})`);
});

test('꼴: 칸이 물려받은 표 안 여백도 padding_mm, 표 자체 안 여백·바깥 여백·테두리(table_box) — 새 표에 그대로', () => {
  const ex = blank();
  const { tableKey } = ex.insertTableAfter(0, 0, { rows: [['보도시점', '2026. 12. 4.(목) 12:00', '배포', '2026. 12. 4.(목)']], headerRows: 0 });
  // 예시 표: 칸은 자기 여백 없이(hasMargin=0) 표 안 여백 0.5mm 를 물려받고, 표 바깥 여백 1mm
  ex.editTable(tableKey, [{ op: 'table_box', in_margin_mm: pad(0.5), out_margin_mm: pad(1) }]);
  const xml = tableXml(ex, tableKey);
  assert.ok(![...xml.matchAll(/<hp:tc\b[^>]*>/g)].some((m) => /hasMargin="1"/.test(m[0])), '예시 칸은 hasMargin=0');
  assert.match(xml, /<hp:inMargin left="142" right="142" top="142" bottom="142"\/>/);
  const look = extractTableLook(ex, tableKey, { kind: 'fixed' });
  for (const c of look.cells[0]) assert.deepEqual(c.padding_mm, pad(0.501), '물려받은 여백(0.5mm = 142HU)도 칸 꼴에');
  assert.deepEqual(look.table_box.in_margin_mm, pad(0.501));
  assert.deepEqual(look.table_box.out_margin_mm, pad(0.998), '1mm = 283HU');
  assert.ok(look.table_box.lines?.top, '표 테두리');
  assert.ok(TableLookSchema.safeParse(look).success);
  // 새 표(엔진 기본 안 여백 1.8mm)에 입히면 칸·표 여백이 0.5mm
  const doc = blank();
  const res = doc.insertTableAfter(0, 0, { rows: [['보도시점', '값', '배포', '값']], headerRows: 0 });
  assert.match(tableXml(doc, res.tableKey), /<hp:inMargin left="510"/, '새 표 기본은 1.8mm');
  applyTableLook(doc, res.tableKey, look);
  const out = tableXml(doc, res.tableKey);
  assert.match(out, /<hp:inMargin left="142" right="142" top="142" bottom="142"\/>/, '표 안 여백 = 예시');
  assert.match(out, /<hp:outMargin left="283" right="283" top="283" bottom="283"\/>/, '표 바깥 여백 = 예시');
  const margins = [...out.matchAll(/<hp:tc\b[^>]*hasMargin="1"[^>]*>[\s\S]*?<hp:cellMargin left="(\d+)"/g)].map((m) => +m[1]);
  assert.deepEqual(margins, [142, 142, 142, 142], '칸 안 여백 = 예시');
  // 있는 표에 꼴 입히기(table_edit look)도 표 자체 여백까지
  const doc2 = blank();
  const r2 = doc2.insertTableAfter(0, 0, { rows: [['a', 'b', 'c', 'd']], headerRows: 0 });
  doc2.editTable(r2.tableKey, [{ op: 'look', look }]);
  assert.match(tableXml(doc2, r2.tableKey), /<hp:inMargin left="142"/);
});

test('고정 꼴을 예시와 같은 격자에 입히면 칸 네 변을 예시 그대로(위 칸 아랫선 0.12mm · 아래 합친 칸 윗선 0.4mm)', () => {
  const thick = { ...SOLID, top: 'SOLID 0.4 #000000' };
  const look = { kind: 'fixed', rows: 2, cols: 2, col_widths_mm: [40, 40], row_heights_mm: [8, 8], merges: ['r1c0:r1c1'], text_cells: [],
    cells: [[{ lines: SOLID }, { lines: SOLID }], [{ lines: thick }, null]] };
  const doc = blank();
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['a', 'b'], ['c', '']], headerRows: 0 });
  applyTableLook(doc, tableKey, look);   // 종전: 위 칸의 아래 변(0.12mm)으로 맞춰 굵은 윗선이 사라졌다(실문서B 등록표 r13c1)
  const xml = tableXml(doc, tableKey);
  const bf = [...xml.matchAll(/<hp:tc\b[^>]*borderFillIDRef="(\d+)"[^>]*>[\s\S]*?<hp:cellAddr colAddr="(\d+)" rowAddr="(\d+)"/g)].find((m) => m[2] === '0' && m[3] === '1')[1];
  assert.match(doc.header.block('borderFill', bf), /<hh:topBorder type="SOLID" width="0.4 mm"/);
});

test('table_edit: 같은 ops 의 delete_rows 뒤 look 은 지운 뒤 격자로 펼친다', () => {
  const doc = blank();
  const { tableKey } = doc.insertTableAfter(0, 0, { rows: [['머리', '값'], ['지울 줄', 'x'], ['본문', 'y']], headerRows: 1 });
  const grid = { kind: 'grid', cols: 2, col_widths_mm: [30, 90], header_rows: 1,
    header: [{ cells: [{ lines: SOLID, fill: '#DDDDDD' }, { lines: SOLID, fill: '#DDDDDD' }] }], body: { cells: [{ lines: SOLID }, { lines: SOLID }] } };
  // 종전: 지우기 전 3줄 격자로 펼쳐 '칸(2, 0)이 표 밖' — 영등포 실측
  const res = doc.editTable(tableKey, [{ op: 'delete_rows', rows: [1] }, { op: 'look', look: grid }]);
  assert.equal(res.rows, 2);
  assert.equal(doc.tables().find((t) => t.key === tableKey).rows, 2);
  // 줄을 넣은 뒤의 look 도 새 줄까지 입힌다
  const res2 = doc.editTable(tableKey, [{ op: 'insert_rows', row: 1, count: 2 }, { op: 'look', look: grid }]);
  assert.equal(res2.rows, 4);
  const looks = lookEditOps(grid, { rows: 4, cols: 2 }).find((o) => o.op === 'cell_looks').cells;
  assert.equal(looks.length, 8, '네 줄 모두');
});

test('새 표 칸: 꼴이 칸 스타일을 주지 않으면 다른 표의 역할 스타일을 빌리지 않고 바탕 스타일', () => {
  const doc = blank();
  // 문서의 첫 표(뼈대 띠 같은) 칸에 역할 스타일 — 새 표는 이 표의 칸 모양을 본보기로 만든다
  const { id } = defineStyle(doc, { name: '가상 표제 요약', baseStyle: '바탕글', format: { char: { sizePt: 15, bold: true } } });
  const first = doc.insertTableAfter(0, 0, { rows: [['요약']], headerRows: 0 });
  formatParagraphs(doc, doc.tables()[0].cells[0].refs, { styleId: id });
  const res = doc.insertTableAfter(0, 1, { rows: [['담당 부서', '홍길동', '02-000-0000']], headerRows: 0 });
  const t = doc.tables().find((x) => x.key === res.tableKey);
  assert.equal(inspectFormatting(doc, t.cells[0].refs[0]).styleId, id, '시험 전제: 새 표 칸이 첫 표의 역할 스타일을 빌렸다');
  const look = { kind: 'fixed', rows: 1, cols: 3, col_widths_mm: [20, 40, 40], row_heights_mm: [6], merges: [], text_cells: [],
    cells: [[{ lines: SOLID, char: { sizePt: 10 } }, { lines: SOLID }, { lines: SOLID, char: { sizePt: 10 }, paragraph: { align: 'CENTER' } }]] };
  applyTableLook(doc, res.tableKey, look);
  const normal = formattingCatalog(doc).styles.find((s) => s.engName === 'Normal' || s.id === '0');
  const now = doc.tables().find((x) => x.key === res.tableKey);
  for (const c of now.cells) for (const ref of c.refs) assert.equal(inspectFormatting(doc, ref).styleId, normal.id, `${ref} 은 바탕 스타일`);
  assert.equal(inspectFormatting(doc, now.cells[0].refs[0]).runs[0].char.sizePt, 10, '꼴의 글자 값은 그 위에');
  assert.equal(inspectFormatting(doc, first.tableKey.replace(/#t\d+$/, '') + '/n0').styleId, id, '첫 표 칸은 그대로');
});

test('역할 스타일 언어 슬롯: 대표 문단의 영문 글꼴이 그 한글 글꼴 글자의 다수 짝이면(95% 미만이어도) 그대로', () => {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['가'.repeat(93), '나'.repeat(7)]);
  const fonts = formattingCatalog(doc).fonts;
  const f1 = doc.inspectFormatting('s0/p1').runs[0];
  const hangul = f1.char.font;
  const other = fonts.find((x) => x.lang === 'LATIN' && x.name !== hangul);
  const sameLatin = fonts.find((x) => x.lang === 'LATIN' && x.name === hangul);
  assert.ok(other && sameLatin, '시험 전제: 영문 글꼴 둘');
  const setLatin = (ref, fid) => {
    const r = doc.inspectFormatting(ref).runs[0]; const xml = doc.header.block('charPr', r.charPrId);
    const nid = doc.header.addItem('charProperties', 'charPr', xml.replace(/(<hh:fontRef\b[^>]*\slatin=")\d+(")/, (_, a, b) => a + fid + b));
    doc.formatRange(ref, { start: 0, end: doc.inspectFormatting(ref).length, charPrId: nid });
  };
  setLatin('s0/p1', other.id);       // 93% — 다수 짝(종전 95% 규칙으로는 따르지 않았다: 실문서B 굴림체/바탕 93%)
  setLatin('s0/p2', sameLatin.id);   // 7%
  const [r] = defineRoleStyles(doc, [{ name: '가상 본문', from: 's0/p1' }]);
  const cat = formattingCatalog(doc); const st = cat.styles.find((s) => s.id === r.id);
  assert.equal(cat.charProperties.find((s) => s.id === st.charPrId).props.fonts.latin, other.name, '영문 = 대표 문단 영문');
  assert.equal(r.languages?.latin?.sample, true);
  // 소수(7%) 쪽 문단을 대표로 고르면 따르지 않는다(한 문단만 다른 짝 — 12-03 사용자 결정)
  const [r2] = defineRoleStyles(doc, [{ name: '가상 소수', from: 's0/p2' }]);
  const cat2 = formattingCatalog(doc); const st2 = cat2.styles.find((s) => s.id === r2.id);
  assert.equal(cat2.charProperties.find((s) => s.id === st2.charPrId).props.fonts.latin, hangul);
});

test('역할 문단 모양: 같은 글머리 문단들의 최빈값(대표 문단 하나의 고유 정렬·줄 간격이 역할 값이 되지 않게)', () => {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['□ 대표 문단', '□ 둘째 문단', '□ 셋째 문단']);
  doc.formatRange('s0/p1', { start: 0, end: 7, paragraph: { align: 'RIGHT', lineSpacing: { type: 'PERCENT', value: 180 } } });
  for (const ref of ['s0/p2', 's0/p3']) doc.formatRange(ref, { start: 0, end: 7, paragraph: { align: 'LEFT', lineSpacing: { type: 'PERCENT', value: 160 } } });
  const peers = ['s0/p1', 's0/p2', 's0/p3'];
  const out = paragraphStyleFormat(doc, 's0/p1', { peers });
  assert.equal(out.format.paragraph.align, 'LEFT');
  assert.deepEqual(out.format.paragraph.lineSpacing, { type: 'PERCENT', value: 160 });
  // 표본이 하나면 대표 문단 값 그대로
  assert.equal(paragraphStyleFormat(doc, 's0/p1').format.paragraph.align, 'RIGHT');
});

test('스타일 들여오기: 기관 서식 묶음 HWPX 는 역할 스타일만(예시 템플릿의 다른 스타일은 들이지 않는다), 다른 원본은 종전처럼 전부', () => {
  const src = blank();
  defineStyle(src, { name: '가상 역할 본문', baseStyle: '바탕글', format: { char: { sizePt: 13 } } });
  defineStyle(src, { name: '가상 템플릿 주석', baseStyle: '바탕글', format: { char: { sizePt: 9 } } });
  const names = (d) => formattingCatalog(d).styles.map((s) => s.name);
  const op = { op: 'styles', import: { attachment_id: 'a1', resource: 'agency/example.hwpx' } };
  const doc = blank();
  editPageLayout(doc, [op], { documentOf: () => Object.assign(loadDoc(saveDoc(src)), { agencyRoleStyles: new Set(['가상 역할 본문']) }) });
  assert.ok(names(doc).includes('가상 역할 본문'));
  assert.ok(!names(doc).includes('가상 템플릿 주석'), '예시 템플릿 스타일은 들이지 않는다');
  const doc2 = blank();
  editPageLayout(doc2, [{ op: 'styles', import: { attachment_id: 'a1' } }], { documentOf: () => loadDoc(saveDoc(src)) });
  assert.ok(names(doc2).includes('가상 템플릿 주석'), '역할 목록이 없는 원본(첨부 HWPX)은 종전처럼 전부');
});
