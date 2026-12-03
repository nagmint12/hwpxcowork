// 기관 서식 skill 시험지(2026-12-03 — artifacts/agency-skill-macro-20261203 M1): 가상 기관 세 곳의 예시 문서와 정답표를 스크립트로 만든다.
// 실제 기관의 이름·로고를 닮지 않게(이름 '가상기관 A/B/C', 로고 = 직접 그린 고리·마름모 PNG). 바이너리를 저장소에 넣지 않는다 — 시험이 메모리에서 만든다.
// 세 곳은 용지·여백·글꼴·글머리 계층(A = 글로 친 □○-, B = 엔진 글머리 스타일, C = 글로 친 1. 가. 1))·표 모양·제목(상자 / 로고 머리 / 문단)·머리말이 서로 다르다.
// 정답표(truth)는 이 스크립트가 넣은 값 그대로다(분석기 출력이 아니다).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../../engine/toc.js';
import { editPageLayout } from '../../engine/page-layout.js';
import { formatParagraphs, defineStyle, formattingCatalog } from '../../engine/formatting.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const loadDoc = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
export const saveDoc = (doc) => Buffer.from(docBytesSync(doc));
const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const last = (doc) => doc.sections[0].bodyParas.length - 1;
const final = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };

// ── 직접 그린 로고 PNG ──
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); };
export function logoPng(w, h, shape = 'ring', fg = [30, 80, 160], fg2 = [230, 120, 30]) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cx = x - w / 2 + 0.5, cy = y - h / 2 + 0.5, r = Math.hypot(cx, cy), R = Math.min(w, h) / 2;
      let c = [255, 255, 255];
      if (shape === 'ring') { if (r < R * 0.95 && r > R * 0.7) c = fg; else if (r < R * 0.3) c = fg2; }
      else { const d = Math.abs(cx) + Math.abs(cy); if (d < R * 0.9 && d > R * 0.55) c = fg; else if (d < R * 0.35) c = fg2; }
      raw.set(c, y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
export const LOGO_A = logoPng(96, 96, 'ring');
export const LOGO_B = logoPng(120, 60, 'diamond', [20, 120, 60], [200, 40, 40]);

/** 그림 문단을 하나 넣었다 빼서 <hp:pic> XML 만 얻는다 */
function pictureXml(doc, png, widthMm) {
  const at = last(doc);
  doc.insertPictureAfter(0, at, { data: png, widthMm }); final(doc);
  const sec = doc.sections[0]; const p = sec.bodyParas[at + 1];
  const pic = /<hp:pic\b[\s\S]*?<\/hp:pic>/.exec(sec.xml.slice(p.start, p.end))[0];
  sec.load(sec.xml.slice(0, p.start) + sec.xml.slice(p.end));
  return pic;
}
/** 표의 첫 칸 첫 run 앞에 글자처럼 그림을 넣는다(로고 머리·제목 상자) */
// 엔진의 칸 안 그림 길(editTable cell_paragraphs {figure} — 한/글이 칸 안에 만든 그림과 같은 꼴, 2026-12-02 §29)을 쓴다.
// (M1 의 손으로 끼운 그림 XML 은 한/글이 다시 저장할 때 버렸다 — 2026-12-03 실측)
function putPictureInCell(doc, key, png, widthMm) {
  doc.editTable(key, [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: [{ figure: { aid: 'logo', widthMm } }] }], { images: () => png });
  final(doc);
}
/** 문단 글을 넣고 문단 주소를 돌려준다 */
function addLines(doc, texts) { const at = last(doc); doc.insertFinalParagraphsAfter(0, at, texts); final(doc); return texts.map((_, i) => `s0/p${at + 1 + i}`); }
function addTable(doc, rows, headerRows, ops, cellFmt) {
  doc.insertTableAfter(0, last(doc), { rows, headerRows }); final(doc);
  const key = doc.tables().at(-1).key;
  if (ops?.length) doc.editTable(key, ops);
  const t = doc.tables().find((x) => x.key === key);
  if (cellFmt) for (const [pred, fmt] of cellFmt) { const refs = t.cells.filter(pred).flatMap((c) => c.refs); if (refs.length) formatParagraphs(doc, refs, fmt); }
  return key;
}
const fmt = (L, font, extra = {}) => ({ char: { font, sizePt: L.sizePt, bold: !!L.bold, ratioPct: L.ratioPct ?? 100, spacingPct: L.spacingPct ?? 0 },
  paragraph: { align: 'JUSTIFY', leftMarginPt: L.leftMarginPt, indentPt: -L.hangingPt, lineSpacing: { type: 'PERCENT', value: L.lineSpacing }, spaceBeforePt: L.spaceBeforePt ?? 0, spaceAfterPt: 0, ...extra } });

// ── 가상기관 A: 글로 친 □○-·※, 제목 상자(1×1 배경), 위아래만 굵은 자료 표, 머리말 = 글 + 로고, 바탕쪽 그림 ──
function agencyA() {
  const truth = {
    name: '가상기관 A',
    paper: { width_mm: 210, height_mm: 297, margins: { left: 20, right: 20, top: 15, bottom: 15, header: 10, footer: 10, gutter: 0 } },
    font: '휴먼명조',
    levels: [
      { mark: '□', engine: false, sizePt: 15, bold: true, leftMarginPt: 0, hangingPt: 15, lineSpacing: 160, spaceBeforePt: 12, ratioPct: 95, spacingPct: -5 },
      { mark: '○', engine: false, sizePt: 15, bold: false, leftMarginPt: 15, hangingPt: 15, lineSpacing: 160, spaceBeforePt: 6, ratioPct: 95, spacingPct: -5 },
      { mark: '-', engine: false, sizePt: 14, bold: false, leftMarginPt: 30, hangingPt: 10, lineSpacing: 150, spaceBeforePt: 3, ratioPct: 95, spacingPct: -5 },
    ],
    notes: [{ mark: '※', role: 'ref', sizePt: 12, bold: false, leftMarginPt: 30, hangingPt: 12, lineSpacing: 130, spaceBeforePt: 0, ratioPct: 95, spacingPct: -5 }],
    title: { from: 'table', font: '맑은 고딕', sizePt: 20, bold: true, fill: '#DCE6F2', line: 'SOLID 0.4 mm #000000' },
    body: null,
    table: { outer: { top: 'SOLID 0.4 mm #000000', bottom: 'SOLID 0.4 mm #000000', left: 'NONE', right: 'NONE' }, innerH: 'SOLID 0.12 mm #000000', innerV: 'SOLID 0.12 mm #000000', headFill: '#E5E5E5', bodyFill: null, head: { font: '맑은 고딕', sizePt: 12, bold: true }, body: { font: '맑은 고딕', sizePt: 12, bold: false } },
    regions: { headers: [{ hasText: true, pictures: 1 }], footers: [{ hasText: true, pictures: 0 }], pageNumbers: 0, masterPages: [{ pictures: 1 }] },
    snippets: ['title_box'],
  };
  const doc = blank();
  editPageLayout(doc, [{ op: 'paper', section: 0, width_mm: 210, height_mm: 297, orientation: 'portrait', margins: truth.paper.margins }]);
  // 제목 상자: 1×2 표 — 왼쪽 칸 = 로고 그림(글자처럼), 오른쪽 칸 = 제목 20pt, 배경·네 변 0.4mm
  const tk = addTable(doc, [['', '가상기관 A 주간 업무 보고']], 0, [{ op: 'fill', color: truth.title.fill }, { op: 'border', sides: ['all'], line: { type: 'SOLID', width_mm: 0.4 } }, { op: 'col_widths', widths: [1, 5] }],
    [[(c) => c.col === 1, { char: { font: truth.title.font, sizePt: 20, bold: true }, paragraph: { align: 'CENTER' } }]]);
  putPictureInCell(doc, tk, LOGO_A, 14);
  const lines = [[0, '□ 추진 배경'], [1, '○ 시험 운영 결과를 바탕으로 제도 개선 과제를 정리함'], [2, '- 대상 기관 12곳, 기간 3개월'], ['ref', '※ 세부 자료는 붙임 참조'],
    [0, '□ 주요 내용'], [1, '○ 신청 절차를 4단계에서 2단계로 줄임'], [2, '- 온라인 신청 비율 45% → 70% 목표'], [1, '○ 처리 기간 단축'], [2, '- 평균 10일 → 5일'], [0, '□ 향후 계획'], [1, '○ 2026. 7. 1. 전면 시행']];
  const refs = addLines(doc, lines.map(([, t]) => t));
  for (const [lv, L] of [...truth.levels.map((l, i) => [i, l]), ['ref', truth.notes[0]]]) formatParagraphs(doc, refs.filter((_, i) => lines[i][0] === lv), fmt(L, truth.font));
  addTable(doc, [['구분', '현행', '개선'], ['신청 단계', '4단계', '2단계'], ['처리 기간', '10일', '5일'], ['온라인 비율', '45%', '70%']], 1, [
    { op: 'border', sides: ['all'], line: { type: 'SOLID', width_mm: 0.12 } }, { op: 'border', sides: ['left', 'right'], line: { type: 'NONE' } },
    { op: 'border', sides: ['top', 'bottom'], line: { type: 'SOLID', width_mm: 0.4 } }, { op: 'fill', range: { row_from: 0, row_to: 0 }, color: '#E5E5E5' }, { op: 'fill', range: { row_from: 1 }, color: 'none' },
  ], [[(c) => c.row === 0, { char: { font: '맑은 고딕', sizePt: 12, bold: true }, paragraph: { align: 'CENTER' } }], [(c) => c.row > 0, { char: { font: '맑은 고딕', sizePt: 12, bold: false }, paragraph: { align: 'CENTER' } }]]);
  const pic = pictureXml(doc, LOGO_A, 12);
  editPageLayout(doc, [{ op: 'header', section: 0, text: '가상기관 A' }]);
  const sec = doc.sections[0]; const i = sec.xml.indexOf('<hp:header '); const r = sec.xml.indexOf('<hp:run ', i); const close = sec.xml.indexOf('>', r) + 1;
  sec.load(sec.xml.slice(0, close) + pic + sec.xml.slice(close));
  editPageLayout(doc, [{ op: 'footer', section: 0, text: '가상기관 A · 시험 문서' }]);
  editPageLayout(doc, [{ op: 'master_page', section: 0, attachment_id: 'logo-b' }], { attachmentBytes: () => LOGO_B });
  final(doc);
  return { doc, truth: { ...truth, titleTable: tk } };
}

// ── 가상기관 B: 엔진 글머리(스타일 heading ■●-), 로고 머리 2열 표(선 없음, 왼쪽 그림), 문서 제목 문단, 모든 선 있는 자료 표, 쪽 번호만 ──
function agencyB() {
  const truth = {
    name: '가상기관 B',
    paper: { width_mm: 210, height_mm: 297, margins: { left: 25, right: 25, top: 20, bottom: 20, header: 12, footer: 12, gutter: 0 } },
    font: '바탕',
    levels: [
      { mark: '■', engine: true, sizePt: 16, bold: true, leftMarginPt: 0, hangingPt: 16, lineSpacing: 160, spaceBeforePt: 10 },
      { mark: '●', engine: true, sizePt: 14, bold: false, leftMarginPt: 16, hangingPt: 14, lineSpacing: 160, spaceBeforePt: 4 },
      { mark: '-', engine: true, sizePt: 13, bold: false, leftMarginPt: 32, hangingPt: 12, lineSpacing: 150, spaceBeforePt: 2 },
    ],
    notes: [{ mark: '*', role: 'note', sizePt: 11, bold: false, leftMarginPt: 32, hangingPt: 10, lineSpacing: 130, spaceBeforePt: 0 }],
    title: { from: 'paragraph', font: '바탕', sizePt: 22, bold: true, align: 'CENTER' },
    body: { font: '바탕', sizePt: 14, bold: false, leftMarginPt: 0 },
    table: { outer: { top: 'SOLID 0.4 mm #000000', bottom: 'SOLID 0.4 mm #000000', left: 'SOLID 0.4 mm #000000', right: 'SOLID 0.4 mm #000000' }, innerH: 'SOLID 0.12 mm #000000', innerV: 'SOLID 0.12 mm #000000', headFill: '#DDEBF7', bodyFill: null, head: { font: '돋움', sizePt: 11, bold: true }, body: { font: '돋움', sizePt: 11, bold: false } },
    regions: { headers: [], footers: [], pageNumbers: 1, masterPages: [] },
    snippets: ['title_logo'],
  };
  const doc = blank();
  editPageLayout(doc, [{ op: 'paper', section: 0, width_mm: 210, height_mm: 297, orientation: 'portrait', margins: truth.paper.margins }, { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT' }]);
  // 로고 머리: 2열 표, 선 없음, 왼쪽 칸 = 로고 그림, 오른쪽 = 기관 이름 24pt
  const lk = addTable(doc, [['', '가상기관 B']], 0, [{ op: 'border', sides: ['all'], line: { type: 'NONE' } }, { op: 'col_widths', widths: [1, 4] }],
    [[(c) => c.col === 1, { char: { font: '돋움', sizePt: 24, bold: true, color: '#58595B' }, paragraph: { align: 'LEFT' } }]]);
  putPictureInCell(doc, lk, LOGO_A, 15);
  const L = truth.levels; const N = truth.notes[0];
  const styleOf = (name, l, heading) => defineStyle(doc, { name, baseStyle: '바탕글', type: 'PARA', format: { char: { font: truth.font, sizePt: l.sizePt, bold: !!l.bold }, paragraph: { align: 'JUSTIFY', leftMarginPt: l.leftMarginPt, indentPt: -l.hangingPt, lineSpacing: { type: 'PERCENT', value: l.lineSpacing }, spaceBeforePt: l.spaceBeforePt, spaceAfterPt: 0, ...(heading ? { heading } : {}) } } }).id;
  const ids = L.map((l, i) => styleOf(`B 수준${i + 1}`, l, { type: 'BULLET', char: l.mark }));
  const noteId = styleOf('B 주석', N, null);
  const lines = [['title', '가상기관 B 사업 추진 계획'], ['body', '이 문서는 가상기관 B 의 하반기 사업 계획을 정리한 시험 문서입니다.'],
    [0, '사업 개요'], [1, '지원 대상을 넓혀 참여 기관을 늘림'], [2, '대상 확대: 20곳에서 35곳으로'], ['note', '* 기관 수는 2026년 6월 기준'],
    [0, '추진 일정'], [1, '상반기 준비, 하반기 시행'], [2, '세부 일정은 표 참조']];
  const refs = addLines(doc, lines.map(([, t]) => t));
  const sel = (k) => refs.filter((_, i) => lines[i][0] === k);
  formatParagraphs(doc, sel('title'), { char: { font: truth.font, sizePt: 22, bold: true }, paragraph: { align: 'CENTER', lineSpacing: { type: 'PERCENT', value: 150 }, spaceBeforePt: 0, spaceAfterPt: 0 } });
  formatParagraphs(doc, sel('body'), { char: { font: truth.font, sizePt: 14, bold: false }, paragraph: { align: 'JUSTIFY', leftMarginPt: 0, indentPt: 0, lineSpacing: { type: 'PERCENT', value: 160 }, spaceBeforePt: 6 } });
  ids.forEach((id, i) => formatParagraphs(doc, sel(i), { styleId: id }));
  formatParagraphs(doc, sel('note'), { styleId: noteId });
  addTable(doc, [['단계', '기간', '내용', '비고'], ['준비', '1~6월', '대상 선정', ''], ['시행', '7~12월', '지원', '']], 1, [
    { op: 'border', sides: ['all'], line: { type: 'SOLID', width_mm: 0.12 } }, { op: 'border', sides: ['outer'], line: { type: 'SOLID', width_mm: 0.4 } },
    { op: 'fill', range: { row_from: 0, row_to: 0 }, color: '#DDEBF7' }, { op: 'fill', range: { row_from: 1 }, color: 'none' },
  ], [[(c) => c.row === 0, { char: { font: '돋움', sizePt: 11, bold: true }, paragraph: { align: 'CENTER' } }], [(c) => c.row > 0, { char: { font: '돋움', sizePt: 11, bold: false }, paragraph: { align: 'CENTER' } }]]);
  final(doc);
  return { doc, truth: { ...truth, logoTable: lk } };
}

// ── 가상기관 C: 글로 친 1. 가. 1)·※, 문서 제목 문단, 요약 상자(1×1 위아래 선·배경), 점선 안쪽 가로선 자료 표, 머리말 글만 ──
function agencyC() {
  const truth = {
    name: '가상기관 C',
    paper: { width_mm: 210, height_mm: 297, margins: { left: 30, right: 20, top: 20, bottom: 15, header: 15, footer: 10, gutter: 0 } },
    font: '돋움',
    levels: [
      { mark: '1.', engine: false, sizePt: 14, bold: true, leftMarginPt: 0, hangingPt: 14, lineSpacing: 170, spaceBeforePt: 10 },
      { mark: '가.', engine: false, sizePt: 13, bold: false, leftMarginPt: 10, hangingPt: 16, lineSpacing: 170, spaceBeforePt: 4 },
      { mark: '1)', engine: false, sizePt: 12, bold: false, leftMarginPt: 26, hangingPt: 14, lineSpacing: 160, spaceBeforePt: 2 },
    ],
    notes: [{ mark: '※', role: 'ref', sizePt: 11, bold: false, leftMarginPt: 26, hangingPt: 13, lineSpacing: 140, spaceBeforePt: 0 }],
    title: { from: 'paragraph', font: '돋움', sizePt: 20, bold: true, align: 'CENTER' },
    body: { font: '돋움', sizePt: 12, bold: false, leftMarginPt: 0 },
    box: { outer: { top: 'SOLID 0.3 mm #000000', bottom: 'SOLID 0.3 mm #000000', left: 'NONE', right: 'NONE' }, fill: '#F2F2F2' },
    table: { outer: { top: 'SOLID 0.5 mm #000000', bottom: 'SOLID 0.5 mm #000000', left: 'NONE', right: 'NONE' }, innerH: 'DASH 0.12 mm #000000', innerV: 'SOLID 0.12 mm #000000', headFill: null, bodyFill: null, head: { font: '돋움', sizePt: 11, bold: true }, body: { font: '돋움', sizePt: 11, bold: false } },
    regions: { headers: [{ hasText: true, pictures: 0 }], footers: [], pageNumbers: 1, masterPages: [] },
    snippets: ['box'],
  };
  const doc = blank();
  editPageLayout(doc, [{ op: 'paper', section: 0, width_mm: 210, height_mm: 297, orientation: 'portrait', margins: truth.paper.margins }, { op: 'header', section: 0, text: '가상기관 C 내부 검토용' }, { op: 'page_number', section: 0, position: 'BOTTOM_RIGHT', format: 'DIGIT' }]);
  const head = addLines(doc, ['가상기관 C 업무 개선 계획(안)']);
  formatParagraphs(doc, head, { char: { font: truth.font, sizePt: 20, bold: true }, paragraph: { align: 'CENTER', lineSpacing: { type: 'PERCENT', value: 150 }, spaceBeforePt: 0 } });
  addTable(doc, [['◆ 요약: 처리 절차를 줄이고 온라인 신청을 늘린다']], 0, [{ op: 'border', sides: ['all'], line: { type: 'NONE' } }, { op: 'border', sides: ['top', 'bottom'], line: { type: 'SOLID', width_mm: 0.3 } }, { op: 'fill', color: '#F2F2F2' }],
    [[() => true, { char: { font: truth.font, sizePt: 12, bold: false }, paragraph: { align: 'LEFT', leftMarginPt: 0, indentPt: 0, lineSpacing: { type: 'PERCENT', value: 150 } } }]]);
  const lines = [['body', '이 문서는 가상기관 C 의 업무 개선 계획을 담은 시험 문서이다.'],
    [0, '1. 현황'], [1, '가. 신청 절차가 복잡함'], [2, '1) 서류 5종 제출'], ['ref', '※ 2025년 조사 결과'], [0, '2. 개선 방향'], [1, '가. 서류를 2종으로 줄임'], [1, '나. 온라인 신청을 기본으로 함'], [2, '1) 2026. 9. 1.(화)부터 시행']];
  const refs = addLines(doc, lines.map(([, t]) => t));
  const sel = (k) => refs.filter((_, i) => lines[i][0] === k);
  formatParagraphs(doc, sel('body'), { char: { font: truth.font, sizePt: 12, bold: false }, paragraph: { align: 'JUSTIFY', leftMarginPt: 0, indentPt: 0, lineSpacing: { type: 'PERCENT', value: 160 }, spaceBeforePt: 4 } });
  truth.levels.forEach((L, i) => formatParagraphs(doc, sel(i), fmt(L, truth.font)));
  formatParagraphs(doc, sel('ref'), fmt(truth.notes[0], truth.font));
  addTable(doc, [['구분', '현행', '개선', '비고'], ['서류', '5종', '2종', ''], ['신청', '방문', '온라인', '병행']], 1, [
    { op: 'border', sides: ['all'], line: { type: 'NONE' } }, { op: 'border', sides: ['inner_v'], line: { type: 'SOLID', width_mm: 0.12 } }, { op: 'border', sides: ['inner_h'], line: { type: 'DASH', width_mm: 0.12 } },
    { op: 'border', sides: ['top', 'bottom'], line: { type: 'SOLID', width_mm: 0.5 } }, { op: 'fill', color: 'none' },
  ], [[(c) => c.row === 0, { char: { font: '돋움', sizePt: 11, bold: true }, paragraph: { align: 'CENTER' } }], [(c) => c.row > 0, { char: { font: '돋움', sizePt: 11, bold: false }, paragraph: { align: 'CENTER' } }]]);
  final(doc);
  return { doc, truth };
}

const MAKERS = { A: agencyA, B: agencyB, C: agencyC };
export const AGENCIES = Object.keys(MAKERS);
/** 가상 기관 예시 → { bytes, truth } (같은 호출은 같은 바이트) */
export function makeAgency(id) {
  const { doc, truth } = MAKERS[id]();
  return { bytes: saveDoc(doc), truth };
}
export function styleNames(doc) { return formattingCatalog(doc).styles.map((s) => s.name); }
