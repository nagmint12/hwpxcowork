// [hwpx-cowork] 표 꼴(look) — 2026-12-03 사용자 지시(기관 서식 skill 재설계): "장 끼워 넣기를 쓰지 않는다 — 표·그림 서식을 정확히 묘사해 AI 가 그 표를 그리게".
// 꼴 = 예시 표의 모양을 JSON 으로 적은 것(칸 너비·선·배경·높이·세로 정렬·칸 글 모양). 서버가 예시 표에서 뽑고(extractTableLook),
// 새 표를 만들 때 서버가 그 꼴을 입힌다(applyTableLook — AI 는 꼴 이름과 칸 글만 낸다, 수치를 내지 않는다).
// 두 갈래:
//   grid  — 줄 수가 바뀌는 자료 표(예산·일정 표): 머리행·본문·합계 줄 × 열마다 한 모양. 본문 모양은 예시 본문 줄들의 최빈값(줄 맞춤용 손질은 버림)
//   fixed — 모양이 정해진 장식 표(장 머리 띠·제목 상자·요약 상자·참고 상자): 칸마다 그대로, 병합 그대로, 크기가 같아야 한다
// 열 수가 꼴과 다르면(grid): 첫 열 = 꼴 첫 열, 끝 열 = 꼴 끝 열, 가운데 열 = 꼴 가운데 열(가까운 것) — 선·배경·글 모양의 대응이고, 너비는 꼴의 것을 옮기지 않고 새 표의 글 길이로 정한다(표 폭은 꼴 그대로 — 12-25).
import { EngineError, quote, someOf } from '../errors.js';
import { inspectFormatting, formatParagraphs, formatRange, namedStyle, formattingCatalogReadOnly, forcedPageBreak, styleDefinitions, charShapeProps, charFontSpace } from '../formatting.js';
import { tableGeometry, readBorderFill, lineSpec } from '../table-edit.js';
import { sectionTextHeight, columnWidths, tableLines, withoutSpans } from '../table.js';
import { captionPlacement } from '../caption-place.js';
import { fillText, headRowCount } from './head-rows.js';

const MM = 7200 / 25.4;
const SIDES = ['left', 'right', 'top', 'bottom'];
const fail = (code, message) => { throw new EngineError(code, message); };
const r1 = (v) => Math.round(v * 10) / 10;
const r3 = (v) => Math.round(v * 1000) / 1000;   // 칸 너비·표 폭은 mm 셋째 자리(용지 op 와 같이 — 되돌리면 같은 HWPUNIT)
// [hwpx-cowork] 2026-12-04 합계 꼴은 새 표의 합계 행에만 쓴다. '계획'처럼 같은 음절로 시작하는 본문은 제외한다.
const footLabel = (text) => noteLabel(text) && !/^\s*\(\s*주\s*\)/u.test(String(text ?? ''));   // 끝 주석 줄 — '(주)가상산업' 같은 회사 이름은 아니다
const totalLabel = (text) => /^(합\s*계|소\s*계|총\s*계|계)(?![\p{L}\p{N}])/u.test(String(text ?? '').trim());
// [hwpx-cowork] 2026-12-30 표 끝의 주석·자료 줄(전체 폭 한 칸 — '주: …'·'주1) …'·'자료: …'·'※ …')
const noteLabel = (text) => /^[\s(]*(?:주\s*\d*\s*[):：]|(?:자료|출처)(?:\s*출처)?\s*[:：)]|[※*＊]\s*\S)/u.test(String(text ?? ''));
const coord = (r, c) => `${r},${c}`;

/** 선: 'SOLID 0.12 #000000' | 'NONE' | { type, width_mm?, color? } → { type, width_mm, color } */
export function parseLine(v) {
  if (v == null) return null;
  if (typeof v === 'object') return { type: String(v.type || 'SOLID').toUpperCase(), ...(v.width_mm != null ? { width_mm: Number(v.width_mm) } : {}), ...(v.color ? { color: String(v.color).toUpperCase() } : {}) };
  const [type, w, color] = String(v).trim().split(/\s+/);
  return { type: (type || 'SOLID').toUpperCase(), ...(w ? { width_mm: Number(w) } : {}), ...(color ? { color: color.toUpperCase() } : {}) };
}
// 선 없음도 굵기·색까지(보이지 않지만 예시와 같은 테두리 항목을 쓰게 — 한/글이 다시 저장할 때 그 값을 지킨다)
const lineText = (s) => (!s ? 'NONE' : `${s.type || 'NONE'} ${s.width} ${s.color}`);

/** 문단 서식 조회 결과 → 글자 수가 가장 많은 글자 모양(꼴의 char) | null(글 없음) */
function mainChar(doc, f, emptyShapes) {
  const groups = new Map();
  for (const r of f.runs || []) {
    const c = r.char; const space = charFontSpace(doc, r.charPrId); const key = JSON.stringify([c.font, c.sizePt, c.bold, c.italic, c.underline, c.color, c.ratioPct, c.spacingPct, space]);
    const g = groups.get(key) || { c, space, n: 0 }; g.n += Math.max(1, r.end - r.start); groups.set(key, g);
  }
  const top = [...groups.values()].sort((a, b) => b.n - a.n)[0];
  const c = top?.c || emptyShapes.get(f.emptyCharPrId);
  if (!c) return null;
  // [hwpx-cowork] 2026-12-04 대상 표가 굵거나 유색이어도 예시의 보통·검정·기본 자간을 복원한다.
  return { ...(c.font ? { font: c.font } : {}), sizePt: c.sizePt, bold: c.bold, italic: c.italic, underline: c.underline,
    color: c.color, ratioPct: c.ratioPct, spacingPct: c.spacingPct, fontSpace: !!(top ? top.space : charFontSpace(doc, f.emptyCharPrId)) };   // [hwpx-cowork] 2026-12-22 빈칸 폭 꼴(useFontSpace) — 새 문서 틀 바탕글의 값을 물려받지 않게
}

/** 예시 칸 하나 → 칸 꼴 { lines, fill?, valign, height_mm, style?, char?, paragraph? } */
function cellLook(doc, geo, c, cellInfo, roleById, emptyShapes) {
  const bf = readBorderFill(doc.header, geo.borderFillOf(c));
  const lines = Object.fromEntries(SIDES.map((s) => [s, lineText(bf.sides[s])]));
  const out = { lines, ...(bf.fill ? { fill: bf.fill } : {}), valign: geo.vertAlign(c) };
  // [hwpx-cowork] 2026-12-04 칸 안 여백: 칸 자기 여백(hasMargin=1 의 hp:cellMargin), 아니면 표 안 여백(hp:inMargin)을 물려받은 값 — 운영 실측(시험 문서·문체부):
  // 예시 칸이 모두 표 안 여백 0.5mm 를 물려받아 꼴에 여백이 0건이었고 새 표는 엔진 기본 1.8mm 라 '보도시점'이 '보도시/점' 두 줄이 됐다
  const pad = cellPadding(c, /<hp:inMargin\b[^>]*\/>/.exec(geo.head || '')?.[0]);
  if (pad) out.padding_mm = pad;
  const refs = cellInfo?.refs || [];
  const first = refs.find((ref) => doc.text(ref, 'final').trim()) || refs[0];
  if (first) {
    const f = inspectFormatting(doc, first, { fingerprint: false });
    // [hwpx-cowork] 2026-12-04 예시의 빈 입력 칸에도 새 글을 쓸 글자 모양이 있다.
    const ch = mainChar(doc, f, emptyShapes);
    if (ch) out.char = ch;
    // [hwpx-cowork] 2026-12-04 역할 스타일을 아직 들이지 않은 문서에서도 줄 간격·들여쓰기·문단 여백을 지킨다.
    const { align, lineSpacing, indentPt, leftMarginPt, rightMarginPt, spaceBeforePt, spaceAfterPt } = f.paragraph;
    out.paragraph = Object.fromEntries(Object.entries({ align, lineSpacing, indentPt, leftMarginPt, rightMarginPt, spaceBeforePt, spaceAfterPt }).filter(([, value]) => value != null));
    if (roleById.has(f.styleId)) out.style = roleById.get(f.styleId);
  }
  return out;
}

/** 칸의 안 여백(hasMargin="1" 이면 그 칸의 hp:cellMargin, 아니면 표의 hp:inMargin — 한/글이 칸에 쓰는 값) → { left, right, top, bottom }(mm) | null */
function cellPadding(c, inMargin = null) {
  const own = /\shasMargin="1"/.test(c.open) ? (c.kids || []).find((k) => k.name === 'hp:cellMargin')?.xml : null;
  return marginMm(own || inMargin || '');
}
/** hp:inMargin·hp:outMargin·hp:cellMargin 태그 → { left, right, top, bottom }(mm) | null(네 변이 다 없으면) */
function marginMm(tag) {
  const side = (k) => { const v = new RegExp(`\\b${k}="(\\d+)"`).exec(tag || ''); return v ? r3(Number(v[1]) / MM) : null; };
  const out = Object.fromEntries(SIDES.map((s) => [s, side(s)]));
  return SIDES.every((s) => out[s] != null) ? out : null;
}

/** [hwpx-cowork] 2026-12-04 표 자체 모양 → table_box { in_margin_mm?, out_margin_mm?, lines, fill? }(표 borderFill — 한/글 표/셀 속성의 '표' 테두리·배경) */
function tableBox(doc, geo) {
  const head = geo.head || '';
  const inM = marginMm(/<hp:inMargin\b[^>]*\/>/.exec(head)?.[0]); const outM = marginMm(/<hp:outMargin\b[^>]*\/>/.exec(head)?.[0]);
  const id = /\sborderFillIDRef="([^"]*)"/.exec(geo.open || '')?.[1];
  const bf = id && doc.header.block('borderFill', id) ? readBorderFill(doc.header, id) : null;
  return { ...(inM ? { in_margin_mm: inM } : {}), ...(outM ? { out_margin_mm: outM } : {}),
    ...(bf ? { lines: Object.fromEntries(SIDES.map((s) => [s, lineText(bf.sides[s])])), ...(bf.fill ? { fill: bf.fill } : {}) } : {}) };
}

/**
 * [hwpx-cowork] 2026-12-04 칸 안 그림 하나 → { bin, width_mm, height_mm, place? } — 보이는 크기(curSz) 그대로(원본 파일 비율이 아니다: 문체부 로고는 원본 4.51:1 을
 * 예시에서 38.99×9.70mm(4.02:1)로 줄여 썼는데 원본 비율로 다시 재 38.99×8.63 으로 찌그러졌다), 떠 있는 그림이면 배치(place — 글자처럼으로 바꾸지 않게)
 */
function pictureLook(doc, f) {
  const out = { bin: f.binId, width_mm: r3(f.width / MM), height_mm: r3(f.height / MM) };
  const hit = doc._findPicture(f.ref, f.binId, f.n);
  const pos = hit && /<hp:pos\b[^>]*\/>/.exec(hit.pic.head)?.[0];
  if (pos && !['1', 'true'].includes(attrOf(pos, 'treatAsChar'))) {
    const mm = (k) => r3((parseInt(attrOf(pos, k) || '0', 10) || 0) / MM);
    const flag = (k) => ['1', 'true'].includes(attrOf(pos, k));
    out.place = { treat_as_char: false, text_wrap: attrOf(hit.pic.open, 'textWrap') || 'TOP_AND_BOTTOM', text_flow: attrOf(hit.pic.open, 'textFlow') || 'BOTH_SIDES',
      vert_rel_to: attrOf(pos, 'vertRelTo') || 'PARA', horz_rel_to: attrOf(pos, 'horzRelTo') || 'PARA', vert_align: attrOf(pos, 'vertAlign') || 'TOP', horz_align: attrOf(pos, 'horzAlign') || 'LEFT',
      vert_offset_mm: mm('vertOffset'), horz_offset_mm: mm('horzOffset'), flow_with_text: flag('flowWithText'), allow_overlap: flag('allowOverlap') };
    const om = marginMm(/<hp:outMargin\b[^>]*\/>/.exec(hit.pic.head)?.[0]);
    if (om) out.place.out_margin_mm = om;
  }
  // [hwpx-cowork] 2026-12-04 자르기(그림 파일의 일부만 보이는 그림 — imgClip 은 imgDim 단위, orgSz 는 따로): 비율로 적는다(그림 파일 크기와 무관하게)
  const head = hit?.pic.head || '';
  const tag = (t) => new RegExp(`<hp:${t}\\b[^>]*\\/?>`).exec(head)?.[0];
  const num = (t, k) => Number(attrOf(tag(t), k));
  const dw = num('imgDim', 'dimwidth'), dh = num('imgDim', 'dimheight');
  const [l, r, t2, b] = ['left', 'right', 'top', 'bottom'].map((k) => num('imgClip', k));
  if (dw > 0 && dh > 0 && [l, r, t2, b].every(Number.isFinite) && r > l && b > t2 && (l > 0 || t2 > 0 || r < dw || b < dh)) {
    const f = (v) => Math.round(Math.max(0, Math.min(1, v)) * 1e5) / 1e5;
    out.crop = { left: f(l / dw), right: f(r / dw), top: f(t2 / dh), bottom: f(b / dh), org_w: f(num('orgSz', 'width') / dw || 1), org_h: f(num('orgSz', 'height') / dh || 1) };
  }
  return out;
}
/**
 * [hwpx-cowork] 2026-12-30 꼴의 칸 그림이 예시의 내용(그래프·사진)인가 — 로고·엠블럼·화살표 같은 꾸밈이 아니라. 한/글·엑셀이 넣은 그래프(WMF·EMF)는 30×20mm 부터,
 * 그 밖의 그림은 60×30mm 부터. 새 표에 저절로 넣지 않는다(클라우드 실험: 「그림 상자」 꼴로 표를 넣자 예시의 조사 결과 그래프 4개가 새 문서에 들어갔다)
 */
export function contentPicture({ width_mm: w = 0, height_mm: h = 0 } = {}, ext = '') {
  return /^(?:wmf|emf)$/i.test(ext) ? w >= 30 && h >= 20 : w >= 60 && h >= 30;
}
const attrOf = (tag, k) => new RegExp(`\\s${k}="([^"]*)"`).exec(tag || '')?.[1];

const keyOf = (look) => JSON.stringify({ ...look, height_mm: undefined });

// [hwpx-cowork] 2026-12-12 표 꼴이 담지 못하는 칸 안 개체(30쪽 공고문 실험 8 — 「온라인 접수 절차표」 칸 안의 화살표 도형(hp:container)이 꼴에 실리지 않아
// 그 꼴로 그린 표에서 말없이 빠졌다). 꼴은 칸의 선·배경·글 모양과 고정 꼴(fixed)의 칸 안 그림만 담는다 — 도형·묶음 개체·수식·차트·칸 안 표, 자료 표 꼴(grid)의 그림은 담지 못한다.
// 칸 문단에 바로 놓인 개체만 센다(묶음 개체·글상자·칸 안 표 속의 것은 그 바깥 개체 하나로 — 요소 목록은 engine/section.js OBJECT_TAGS + 표).
const LOST_NAMES = { 'hp:tbl': '칸 안 표', 'hp:pic': '그림', 'hp:container': '묶음 도형', 'hp:ole': 'OLE 개체', 'hp:equation': '수식', 'hp:line': '선', 'hp:rect': '사각형', 'hp:ellipse': '타원', 'hp:arc': '호',
  'hp:polygon': '다각형', 'hp:curve': '곡선', 'hp:connectLine': '연결선', 'hp:textart': '글맵시', 'hp:video': '동영상', 'hp:chart': '차트' };
const LOST_SCAN = /<(\/?)(hp:(?:tbl|pic|container|ole|equation|line|rect|ellipse|arc|polygon|curve|connectLine|textart|video|chart|btn|radioBtn|checkBtn|comboBox|edit|listBox|scrollBar))\b[^>]*?(\/?)>/g;
/**
 * 예시 표(key)를 kind('fixed'|'grid') 꼴로 담을 때 빠지는 칸 안 개체 → { total, cells:[{ at:'r0c2', count }], names:[[이름, 수]…](많은 차례) }.
 * total 0 = 빠지는 것 없음.
 */
export function lookLostObjects(doc, key, kind) {
  const { sec, t } = doc._tableTarget(key);
  const geo = tableGeometry(sec.xml.slice(t.start, t.end));
  const cells = []; const names = new Map(); let total = 0;
  for (const c of geo.cells) {
    const sub = (c.kids || []).find((k) => k.name === 'hp:subList')?.xml || '';
    let depth = 0; let count = 0;
    for (const m of sub.matchAll(LOST_SCAN)) {
      if (m[1]) { depth = Math.max(0, depth - 1); continue; }
      if (depth === 0 && !(kind === 'fixed' && m[2] === 'hp:pic')) { count++; const label = LOST_NAMES[m[2]] || '양식 개체'; names.set(label, (names.get(label) || 0) + 1); }
      if (!m[3]) depth++;
    }
    if (count) { cells.push({ at: `r${c.row}c${c.col}`, count }); total += count; }
  }
  return { total, cells, names: [...names].sort((a, b) => b[1] - a[1]) };
}

/**
 * 예시 표 → 꼴(JSON). opts = { kind?: 'grid'|'fixed', header_rows?, total_row?, roleNames?: Set|[] } — kind 를 주지 않으면 3줄 이하·합친 칸이 있는 장식 표는 fixed, 그 밖은 grid.
 * header_rows 를 주지 않으면 표의 머리행 표시(hp:tc header="1")의 수(없으면 grid 는 1). total_row 를 주지 않으면 끝 줄 첫 칸이 합계·소계·계·총계로 시작할 때.
 */
export function extractTableLook(doc, key, opts = {}) {
  const roleNames = new Set(opts.roleNames || []);
  const catalog = formattingCatalogReadOnly(doc);
  const roleById = new Map(catalog.styles.filter((s) => roleNames.has(s.name)).map((s) => [s.id, s.name]));
  const emptyShapes = new Map(catalog.charProperties.map(s => [s.id, s.props]));
  const { sec, t } = doc._tableTarget(key);
  const xml = sec.xml.slice(t.start, t.end);
  const geo = tableGeometry(xml);
  const pub = doc.tables().find((x) => x.key === t.key) || { cells: [] };
  // [hwpx-cowork] 2026-12-04 큰 자료 표에서도 칸마다 표 전체를 다시 훑지 않는다.
  const infoByPos = new Map(pub.cells.map((c) => [coord(c.row, c.col), c]));
  const info = (c) => c && infoByPos.get(coord(c.row, c.col));
  const merged = geo.cells.filter((c) => c.rowSpan > 1 || c.colSpan > 1);
  // [hwpx-cowork] 2026-12-04 앞에서 이어진 머리행만 센다. 본문 중간의 머리 칸 하나가 앞 행 전체를 머리로 바꾸지 않는다.
  // [hwpx-cowork] 2026-12-14 평가 뒤 고침 — 머리행 = 맨 위부터 그 줄에서 시작하는 칸이 모두 머리 칸인 줄(학습 초안 draft.js headRows 와 같은 규칙).
  // 예전에는 머리 칸이 하나만 있어도 그 줄을 머리행으로 세어, 왼쪽 0열만 머리 칸인 표가 모든 줄 = 머리행 → 본문 줄 없음(TABLE_LOOK)으로 저장되지 않았다.
  // 모든 줄이 머리 칸이면(한/글이 표 전체에 머리 칸을 켠 꼴) 머리 표시를 믿지 않고 0
  const isHeadCell = (c) => /\sheader="(?:1|true)"/.test(c.open);
  // [hwpx-cowork] 2026-12-30 단위 줄·두 줄 머리글까지(head-rows.js)
  const headish = opts.header_rows == null ? geo.cells.filter((c) => c.row < 8).map((c) => ({ row: c.row, col: c.col, rowSpan: c.rowSpan, colSpan: c.colSpan, header: isHeadCell(c), text: c.row <= 4 ? info(c)?.text : '', fill: fillText(doc.header, geo.borderFillOf(c)) })) : [];
  const leading = opts.header_rows == null ? headRowCount(headish.length < geo.cells.length && geo.cells.every(isHeadCell) ? [] : headish, geo.rows).rows : 0;
  const dataRows = (opts.header_rows ?? leading) > 0 && (opts.header_rows ?? leading) < geo.rows;
  const kind = opts.kind || (!dataRows && opts.total_row == null && geo.rows <= 3 && (merged.length || geo.rows * geo.cols <= 3) ? 'fixed' : 'grid');
  const host = inspectFormatting(doc, t.ref, { fingerprint: false });
  const pageBreak = forcedPageBreak(doc, t.ref);
  const base = { kind, width_mm: r3(geo.colW.reduce((s, v) => s + v, 0) / MM), col_widths_mm: geo.colW.map((w) => r3(w / MM)), align: host.paragraph.align, ...(pageBreak ? { page_break_before: true } : {}) };
  // [hwpx-cowork] 2026-12-04 문단 정렬과 개체 배치는 별개다. 자기 표의 머리에서 반복·쪽 나눔·캡션 자리만 읽는다.
  const attr = (xml, k) => new RegExp(`\\s${k}="([^"]*)"`).exec(xml)?.[1];
  const posTag = t.parts['hp:pos'] || '';
  const treat = attr(posTag, 'treatAsChar');
  if (treat != null) base.treat_as_char = ['1', 'true'].includes(treat);
  const pb = attr(geo.open, 'pageBreak');
  if (['CELL', 'TABLE', 'NONE'].includes(pb)) base.page_break = pb;
  base.repeat_header = ['1', 'true'].includes(attr(geo.open, 'repeatHeader'));
  // [hwpx-cowork] 2026-12-04 표 자체의 안 여백·바깥 여백·테두리(새 표·있는 표 모두 그 값으로 — applyTableLook·lookEditOps 의 table_box)
  const box = tableBox(doc, geo);
  if (Object.keys(box).length) base.table_box = box;
  if (t.captionTag) {
    const place = captionPlacement(t.captionTag, t.captionSubList?.get('vertAlign'));
    base.caption_position = place.side;
    if (['LEFT', 'RIGHT'].includes(place.side)) {
      base.caption_align = place.align;
      const w = place.width / MM;
      if (w >= 5 && w <= 200) base.caption_width_mm = r3(w);
    }
  }
  const measured = new Map();
  const lookOf = (c) => {
    if (!measured.has(c)) measured.set(c, cellLook(doc, geo, c, info(c), roleById, emptyShapes));
    return measured.get(c);
  };
  if (kind === 'fixed') {
    const figs = doc.figures();
    const cells = Array.from({ length: geo.rows }, () => new Array(geo.cols).fill(null));
    const text = [];
    for (const c of geo.cells) {
      const lk = lookOf(c);
      // [hwpx-cowork] 2026-12-03 칸 안 그림(머리 표·제목 상자의 로고): 그림 파일 번호(bin)와 크기 — 저장할 때 skill 그림 이름으로 바꾼다(server/agency-skill.js)
      const refs = new Set(info(c)?.refs || []);
      // para = 그 칸 안 몇째 문단에 든 그림인가 — 한 문단에 나란히 놓인 그림을 입힐 때도 한 문단에(applyTableLook)
      const order = [...(info(c)?.refs || [])];
      const pics = figs.filter((f) => refs.has(f.ref)).map((f) => ({ ...pictureLook(doc, f), para: Math.max(0, order.indexOf(f.ref)) }));
      if (pics.length) lk.pictures = pics;
      lk.height_mm = r3(geo.rowH.slice(c.row, c.row + c.rowSpan).reduce((s, v) => s + v, 0) / MM);
      cells[c.row][c.col] = lk;
      const tx = String(info(c)?.text || '').trim();
      if (tx) text.push({ at: `r${c.row}c${c.col}`, ...(lk.style ? { style: lk.style } : {}) });
    }
    return { ...base, rows: geo.rows, cols: geo.cols, merges: merged.map((c) => `r${c.row}c${c.col}:r${c.row + c.rowSpan - 1}c${c.col + c.colSpan - 1}`), cells, text_cells: text,
      header_rows: opts.header_rows ?? leading,
      row_heights_mm: geo.rowH.map((h) => r3(h / MM)) };
  }
  // grid
  // [hwpx-cowork] 2026-12-30 끝의 주석 줄은 본문 꼴에 섞지 않고 따로(foot) — 새 표의 주석 줄이 본문처럼 가운데 맞춤으로 놓였다(클라우드 실험)
  const at0 = (r) => geo.cells.find((c) => c.row === r && c.col === 0);
  const foot = geo.rows > 2 && at0(geo.rows - 1)?.colSpan === geo.cols && at0(geo.rows - 1).rowSpan === 1 && geo.cols > 1 && footLabel(info(at0(geo.rows - 1))?.text)
    // 떼고도 본문 줄이 남을 때만(머리·합계·주석뿐인 표는 예전처럼 본문에 섞는다)
    && geo.rows - 1 - (opts.header_rows ?? (leading || 1)) - ((opts.total_row ?? totalLabel(String(info(at0(geo.rows - 2) || {})?.text || '').trim())) ? 1 : 0) >= 1 ? 1 : 0;
  const lastRow = geo.rows - 1 - foot;
  const lastText = String(info(at0(lastRow) || {})?.text || '').trim();
  const total = opts.total_row ?? totalLabel(lastText);
  const bodyFrom = (h) => { const list = []; for (let r = h; r < lastRow + 1 - (total ? 1 : 0); r++) list.push(r); return list; };
  // [hwpx-cowork] 2026-12-04 합친 칸이 덮는 자리도 꼴을 가진다. 반복 본문에서는 같은 열의 독립 칸을 우선한다.
  const cover = geo.cells.reduce((rows, c) => {
    for (let r = c.row; r < c.row + c.rowSpan; r++) rows[r].fill(c, c.col, c.col + c.colSpan);
    return rows;
  }, Array.from({ length: geo.rows }, () => Array(geo.cols)));
  // 묶음은 칸의 틀(선·배경·세로 맞춤·여백·합친 칸)로 찾는다 — 칸 글 모양은 글마다 갈려(굵은 낱말·줄 간격) 같은 틀의 줄도 달라 보인다
  // 본문 첫 줄의 위 변(머리행과 맞대는 변 — 그릴 때 머리행 아래 변으로 맞춘다)·끝 줄의 아래 변(bottom_lines)은 따로 다루므로 견주지 않는다
  const coverKey = (r, col, edge) => {
    const c = cover[r][col]; if (!c) return '-';
    const { lines, fill, valign, padding_mm } = lookOf(c);
    const seen = { ...lines }; if (edge === 'first') delete seen.top; if (edge === 'last') delete seen.bottom;
    return JSON.stringify([c.rowSpan > 1 || c.colSpan > 1 ? `M${c.row === r ? 0 : 1}` : '', seen, fill || '', valign, padding_mm || '']);
  };
  let hr = opts.header_rows ?? (leading || Math.min(1, geo.rows - 1));
  let band = bodyBand(bodyFrom(hr), geo.cols, coverKey);
  // [hwpx-cowork] 2026-12-15 머리 칸 표시가 없어 첫 줄을 머리행으로 어림했는데 그 줄도 본문 묶음 무늬를 그대로 따르면 머리가 아니다
  // (문체부 담당 부서 표: 26줄 모두 '실·국 줄 / 과 줄' 짝 — 첫 줄을 머리로 떼면 짝이 한 줄 밀린다)
  // 틀이 같아도 글자 굵기가 다르면(머리 칸 표시 없이 굵게만 쓴 머리행) 머리행으로 둔다
  const sameWeight = (b) => Array.from({ length: geo.cols }, (_, c) => c).every((c) => { const x = cover[0][c], y = cover[b.k]?.[c]; return !x || !y || !!lookOf(x).char?.bold === !!lookOf(y).char?.bold; });
  if (opts.header_rows == null && !leading && hr === 1) { const b0 = bodyBand(bodyFrom(0), geo.cols, coverKey); if (b0?.firstFits && sameWeight(b0)) { hr = 0; band = b0; } }
  const bodyRows = bodyFrom(hr);
  if (!bodyRows.length) fail('TABLE_LOOK', `표 ${key}: 본문 줄이 없어 자료 표 꼴(grid)을 뽑을 수 없습니다 — kind:'fixed' 로 주세요`);
  const mode = (list) => { const n = new Map(); for (const x of list) { const k = keyOf(x); n.set(k, { x, c: (n.get(k)?.c || 0) + 1 }); } return [...n.values()].sort((a, b) => b.c - a.c)[0]?.x || null; };
  const rowLooks = (rows) => Array.from({ length: geo.cols }, (_, col) => {
    const all = [...new Set(rows.map((r) => cover[r][col]).filter(Boolean))];
    const singles = all.filter((c) => c.colSpan === 1 && c.rowSpan === 1);
    return mode((singles.length ? singles : all).map(lookOf));
  });
  const heightMode = (rows) => { const n = new Map(); for (const r of rows) { const h = r3(geo.rowH[r] / MM); n.set(h, (n.get(h) || 0) + 1); } return [...n].sort((a, b) => b[1] - a[1])[0]?.[0]; };
  const header = []; for (let r = 0; r < hr; r++) header.push({ height_mm: r3(geo.rowH[r] / MM), cells: rowLooks([r]) });
  const body = { height_mm: heightMode(bodyRows), cells: rowLooks(bodyRows) };
  const out = { ...base, cols: geo.cols, header_rows: hr, header, body };
  // [hwpx-cowork] 2026-12-15 사용자 지시 '반복되는 줄 묶음(두 줄 짝)을 그대로 저장하고 그대로 되풀이해 그린다': 본문이 k줄(2~4) 묶음으로 모양이 되풀이되면
  // 묶음의 줄마다 꼴(band.rows)과 묶음 안 병합(band.merges)을 담는다. body 는 예전처럼 본문 전체의 최빈 꼴(앞 판 서버·fixedAsGrid 와 같은 값)
  if (band) {
    const k = band.k;
    out.band = { rows: band.phases.map((rows) => ({ height_mm: heightMode(rows), cells: rowLooks(rows) })) };
    const cycles = Math.floor(bodyRows.length / k); const seen = new Map();
    for (const c of merged) {
      const i = bodyRows.indexOf(c.row); if (i < 0 || c.row + c.rowSpan - 1 > bodyRows.at(-1)) continue;
      const a = i % k; if (a + c.rowSpan > k || i >= cycles * k) continue;
      const s = `r${a}c${c.col}:r${a + c.rowSpan - 1}c${c.col + c.colSpan - 1}`; seen.set(s, (seen.get(s) || 0) + 1);
    }
    const kept = [...seen].filter(([, n]) => n >= 2 && n * 2 >= cycles).map(([s]) => s);
    if (kept.length) out.band.merges = kept;
  }
  const headMerges = merged.filter((c) => c.row + c.rowSpan <= hr);
  if (headMerges.length) out.header_merges = headMerges.map((c) => `r${c.row}c${c.col}:r${c.row + c.rowSpan - 1}c${c.col + c.colSpan - 1}`);
  // 주석 줄에 테두리가 없으면 표의 맨 아래 선은 그 위 줄의 것이다
  const bare = (l) => !l || /^NONE/i.test(typeof l === 'string' ? l : l.type || ''); const floor = foot && cover.at(-1).every((c) => !c || bare(lookOf(c).lines.bottom)) ? cover[lastRow] : cover.at(-1);
  out.bottom_lines = floor.map((c) => c ? lookOf(c).lines.bottom : null);
  if (foot) out.foot = { height_mm: r3(geo.rowH[geo.rows - 1] / MM), cells: rowLooks([geo.rows - 1]), merges: [[0, geo.cols - 1]] };
  if (total) {
    const last = lastRow;
    out.total = { height_mm: r3(geo.rowH[last] / MM), cells: rowLooks([last]) };
    const tm = merged.filter((c) => c.row === last && c.rowSpan === 1).map((c) => [c.col, c.col + c.colSpan - 1]);
    if (tm.length) out.total.merges = tm;
  }
  // [hwpx-cowork] 2026-12-04 머리 칸에는 담당자·연락처도 온다. 새 표를 그리는 데 필요 없는 원문은 꼴·요약에 싣지 않는다.
  return out;
}

/**
 * [hwpx-cowork] 2026-12-15 본문 줄 묶음 찾기 — 본문 줄(rows)의 칸 꼴이 k줄(2~4)마다 되풀이되는가.
 * key(r, col) = 그 자리 칸 꼴의 열쇠. 묶음 안 자리(phase)마다 열별 최빈 꼴과 어긋나는 칸 수(miss)를 세어,
 * 가장 작은 k 를 고른다 — 어긋남이 본문 칸의 10% 이하이고 한 줄 꼴(k=1)의 절반 미만, 또는 20% 이하이고 3분의 1 이하(실제 예시는 선 굵기 0.1/0.12·
 * 사이 빈 줄의 선처럼 몇 칸이 섞여 있다 — 문체부 담당 부서 표 26×6 은 2줄 묶음에서 156칸 중 14칸, 행정안전부 절차표 26×4 는 3줄 묶음에서 104칸 중 13칸이 어긋난다).
 * 묶음이 세 번 이상 되풀이될 때만(2줄 묶음은 본문 6줄부터 — 두 번뿐이면 우연히 다른 한 줄과 가르지 못한다).
 * → { k, phases:[[줄…]…], firstFits(첫 줄이 제 자리 꼴과 맞는가) } | null
 */
function bodyBand(rows, cols, key) {
  if (rows.length < 6 || cols < 1) return null;
  const last = rows.length - 1;
  const edgeOf = (i) => (i === 0 ? 'first' : i === last ? 'last' : '');
  const memo = new Map();
  const K = (i, c, edge) => { const m = `${i},${c},${edge}`; if (!memo.has(m)) memo.set(m, key(rows[i], c, edge)); return memo.get(m); };
  // 줄 i 의 열 c 가 같은 묶음 자리의 다른 줄들의 최빈 꼴과 맞는가 — 맨 앞·맨 끝 줄은 따로 다루는 변(edge)을 다른 줄들에서도 빼고 견준다
  // 묶음 자리(p)·열(c)마다 가운데 줄들의 꼴 수를 한 번만 센다(큰 표에서도 줄 수에 비례)
  const tallies = new Map();
  const tally = (k, p, c) => {
    const m = `${k},${p},${c}`;
    if (!tallies.has(m)) { const n = new Map(); for (let j = p; j < rows.length; j += k) { const x = K(j, c, ''); n.set(x, (n.get(x) || 0) + 1); } tallies.set(m, n); }
    return tallies.get(m);
  };
  const fits = (i, c, k) => {
    const edge = edgeOf(i); const own = K(i, c, edge);
    let n;
    if (edge) { n = new Map(); for (let j = i % k; j < rows.length; j += k) if (j !== i) { const x = K(j, c, edge); n.set(x, (n.get(x) || 0) + 1); } }
    else { n = new Map(tally(k, i % k, c)); n.set(own, n.get(own) - 1); if (!n.get(own)) n.delete(own); }
    if (!n.size) return true;
    const best = Math.max(...n.values());
    return (n.get(own) || 0) === best;
  };
  const miss = (k) => { let m = 0; for (let i = 0; i < rows.length; i++) for (let c = 0; c < cols; c++) if (!fits(i, c, k)) m++; return m; };
  const one = miss(1); const all = rows.length * cols;
  if (!one) return null;   // 본문 줄이 모두 같은 꼴 — 묶음이 아니다
  for (let k = 2; k <= 4 && rows.length >= 3 * k; k++) {
    const m = miss(k);
    if (!((m <= all * 0.1 && m * 2 < one) || (m <= all * 0.2 && m * 3 <= one))) continue;
    const phases = Array.from({ length: k }, (_, p) => rows.filter((_, i) => i % k === p));
    let firstMiss = 0; for (let c = 0; c < cols; c++) if (!fits(0, c, k)) firstMiss++;
    return { k, phases, firstFits: firstMiss <= Math.floor(cols * 0.1) };
  }
  return null;
}

/** grid 꼴의 열 차례 맞추기: 새 표 c → 꼴 열 번호 */
function colMap(L, n) {
  return (c) => (n === L ? c : c === 0 ? 0 : c === n - 1 ? L - 1 : L >= 3 ? Math.min(Math.max(1, c), L - 2) : 0);
}

/**
 * 꼴 + 새 표 크기 → 입힐 것 { widthsMm, heights:[{rows,height_mm}], cells:[{row,col,sides,fill,valign}], formats:[{cells,style?,char?,paragraph?}], merges, pageBreakBefore, align }.
 * 맞닿은 변은 한 값으로(가로선: 위 칸의 아래 변 — 본문 → 합계 경계만 합계 줄의 위 변, 세로선: 왼쪽 칸의 오른쪽 변). 잘못되면 EngineError TABLE_LOOK
 */
/**
 * [hwpx-cowork] 2026-12-04 고정 꼴(장식 표 — 머리 띠·담당 부서 표)을 크기가 다른 '있는 표'에 입힐 때(매크로 [표 꼴 입히기]·table_edit look):
 * 실제 학습(시험 문서들)의 표 꼴은 대부분 고정이라 다른 크기 표에는 하나도 입혀지지 않았다 → 고정 꼴을 자료 표 꼴로 바꿔 입힌다 —
 * 머리행 = 꼴의 첫 줄(꼴에 머리행이 없고 2줄 이상이면 첫 줄), 본문 = 머리행 다음 줄, 칸 너비 비율·선·배경·여백·글 모양은 그 줄의 칸 꼴(병합에 덮인 칸은 덮은 칸 꼴). 그림은 넣지 않는다.
 */
export function fixedAsGrid(look) {
  const rows = look.cells || [];
  const anchor = new Map();
  for (const s of look.merges || []) {
    const m = /^r(\d+)c(\d+):r(\d+)c(\d+)$/.exec(s); if (!m) continue;
    const [r0, c0, r1, c1] = m.slice(1).map(Number);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) anchor.set(`${r},${c}`, [r0, c0]);
  }
  const cellAt = (r, c) => {
    const a = anchor.get(`${r},${c}`);
    const x = a ? rows[a[0]]?.[a[1]] : rows[r]?.[c];
    if (!x) return null;
    const { pictures, height_mm, ...rest } = x;
    return rest;
  };
  const rowLook = (r) => Array.from({ length: look.cols }, (_, c) => cellAt(r, c) || cellAt(r, c - 1) || cellAt(r - 1, c) || { lines: { left: 'SOLID 0.12 #000000', right: 'SOLID 0.12 #000000', top: 'SOLID 0.12 #000000', bottom: 'SOLID 0.12 #000000' } });
  const hr = rows.length > 1 ? Math.max(1, Math.min(rows.length - 1, look.header_rows || 1)) : 0;
  return {
    kind: 'grid', cols: look.cols, col_widths_mm: look.col_widths_mm, ...(look.width_mm ? { width_mm: look.width_mm } : {}), ...(look.table_box ? { table_box: look.table_box } : {}),
    // 줄 높이는 넣지 않는다 — 장식 띠의 낮은 높이를 자료 표에 입히면 글이 칸 밖으로 나간다(실제 행안부 '담당 부서 표' 꼴을 4×3 표에 입혀 봄)
    header_rows: hr, header: Array.from({ length: hr }, (_, r) => ({ cells: rowLook(r) })),
    body: { cells: rowLook(Math.min(hr, rows.length - 1)) },
  };
}

/**
 * [hwpx-cowork] 2026-12-29 한 칸만 적은 줄 = 그 줄의 모든 열에 같은 꼴(네 경로 실험 1라운드 — 세 경로의 표 10개가 '머리행 1칸·본문 3칸', '줄마다 1칸·열 너비 7개' 꼴을 내
 * 막혔다. 모든 줄이 한 칸인 꼴은 전부터 모든 열에 입혔다 — 같은 뜻을 줄마다). 열 수는 두 칸 이상 적은 줄·열 너비·cols 가 말하는 하나의 값이고, 서로 다르면 그대로 두어 아래 검사가 알린다
 */
export function evenLook(look) {
  if (look?.kind !== 'grid' || !look.body?.cells?.length) return look;
  const rows = [look.body, ...(look.header || []), ...(look.total ? [look.total] : []), ...(look.foot ? [look.foot] : []), ...(look.band?.rows || [])];
  const counts = new Set([...rows.map((r) => r?.cells?.length || 0), look.col_widths_mm?.length || 0, look.cols || 0].filter((n) => n > 1));
  if (counts.size !== 1 || !rows.some((r) => r?.cells?.length === 1)) return look;
  const [L] = counts;
  const wide = (r) => (r?.cells?.length === 1 ? { ...r, cells: Array.from({ length: L }, () => r.cells[0]) } : r);
  return { ...look, cols: L, body: wide(look.body), ...(look.header ? { header: look.header.map(wide) } : {}), ...(look.total ? { total: wide(look.total) } : {}), ...(look.foot ? { foot: wide(look.foot) } : {}), ...(look.band ? { band: { ...look.band, rows: look.band.rows.map(wide) } } : {}),
    ...(look.bottom_lines?.length === 1 ? { bottom_lines: Array.from({ length: L }, () => look.bottom_lines[0]) } : {}) };
}

/** 병합 범위('r0c0:r0c1') 안에서 글이 든 칸이 둘 이상인가 — rows = 새 표의 칸 글 */
export function mergeGathersText(range, rows) {
  const [r0, c0, r1, c1] = range.match(/\d+/g).map(Number); let n = 0;
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) if (String(rows?.[r]?.[c] ?? '').trim() && ++n > 1) return true;
  return false;
}

// [hwpx-cowork] 2026-12-30 자료 표 꼴(grid)의 병합은 예시 표의 머리글 짜임이다 — 새 표가 그 자리에 칸마다 글을 주었으면 합치지 않는다(texts 를 줄 때. skipped 로 알린다).
// AI 가 병합 없음(merges:[])을 분명히 적었으면 꼴의 병합도 하지 않는다. 클라우드 실험: 4열 표의 첫 두 머리글이 말없이 한 칸에 '사업/대상'으로 들어갔고 merges:[] 도 소용없었다
export function planTableLook(look, nRows, nCols, { headerRows = null, lastLabel, totalRow, merges: given = null, keepGrid = false, texts = null } = {}) {
  // [hwpx-cowork] 2026-12-11 오류 자리: 받은 값·꼴의 크기·어느 병합 범위인지
  if (!look || typeof look !== 'object') fail('TABLE_LOOK', `표 꼴(look)이 없습니다(받은 ${look === undefined ? '없음' : quote(JSON.stringify(look))})`);
  if (keepGrid && look.kind === 'fixed' && (look.rows !== nRows || look.cols !== nCols) && look.cells?.length) look = fixedAsGrid(look);
  look = evenLook(look);
  if (!['fixed', 'grid'].includes(look.kind)) fail('TABLE_LOOK', `표 꼴의 kind는 fixed 또는 grid입니다(받은 kind ${look.kind === undefined ? '없음' : quote(String(look.kind))})`);
  // [hwpx-cowork] 2026-12-04 좌표 배열을 만들기 전에 v3 표의 지원 크기와 꼴의 행·열 수를 검사한다.
  if (!Number.isInteger(nRows) || !Number.isInteger(nCols) || nRows < 1 || nCols < 1 || nRows > 1000 || nCols > 60) fail('TABLE_LOOK', `표 꼴은 1~1000행, 1~60열에서 쓸 수 있습니다(새 표 ${nRows}×${nCols})`);
  // [hwpx-cowork] 2026-12-04 범위는 실제 표 좌표에서 검증한다. 열 수가 바뀌면 새 열에서 원본 열로 가는 대응을 역으로 찾는다.
  const rangeOf = (s) => {
    const m = /^r(\d+)c(\d+):r(\d+)c(\d+)$/.exec(s);
    if (!m) fail('TABLE_LOOK', `표 꼴의 병합 범위를 읽을 수 없습니다(받은 ${quote(String(s))} — 'r0c0:r1c1' 꼴)`);
    return m.slice(1).map(Number);
  };
  let grid; let merges = []; let widthsMm; let fitMm = null; const heights = [];
  if (look.kind === 'fixed') {
    if (look.rows !== nRows || look.cols !== nCols) fail('TABLE_LOOK', `이 꼴은 ${look.rows}×${look.cols} 고정 모양입니다 — rows 를 ${look.rows}줄 × ${look.cols}칸으로 주세요(지금 ${nRows}×${nCols}). 덮이는 칸·빈 칸은 '' 로`);
    if (look.cells?.length !== nRows || look.cells.some(row => row?.length !== nCols) || (look.row_heights_mm && look.row_heights_mm.length !== nRows)) {
      const bad = look.cells?.length !== nRows ? `cells ${look.cells?.length ?? 0}줄`
        : look.cells.some(row => row?.length !== nCols) ? `cells[${look.cells.findIndex(row => row?.length !== nCols)}] 칸 ${look.cells.find(row => row?.length !== nCols)?.length ?? 0}개`
        : `row_heights_mm ${look.row_heights_mm.length}개`;
      fail('TABLE_LOOK', `고정 꼴의 칸 배열·행 높이 수를 확인하세요(꼴 ${nRows}×${nCols}인데 ${bad})`);
    }
    grid = (r, c) => look.cells[r][c];
    merges = [...(look.merges || [])];
    widthsMm = look.col_widths_mm;
    (look.row_heights_mm || []).forEach((h, r) => heights.push({ rows: [r], height_mm: h }));
  } else {
    const L = look.cols || look.body?.cells?.length;
    if (!L || !look.body?.cells?.length) fail('TABLE_LOOK', `자료 표 꼴(grid)에 본문 줄 모양이 없습니다(body.cells ${look.body?.cells?.length ?? '없음'})`);
    const map = colMap(L, nCols);
    const hr = Math.max(0, Math.min(nRows, headerRows ?? look.header_rows ?? 1));
    const head = look.header || [];
    if ([look.body, ...head, ...(look.total ? [look.total] : [])].some(row => row.cells?.length !== L) || (look.col_widths_mm && look.col_widths_mm.length !== L)) {
      const rows = [['body', look.body], ...head.map((h, i) => [`header[${i}]`, h]), ...(look.total ? [['total', look.total]] : [])];
      const bad = [...rows.filter(([, row]) => row.cells?.length !== L).map(([n, row]) => `${n} ${row.cells?.length ?? 0}칸`), ...(look.col_widths_mm && look.col_widths_mm.length !== L ? [`col_widths_mm ${look.col_widths_mm.length}개`] : [])];
      fail('TABLE_LOOK', `자료 표 꼴의 각 행과 너비 배열은 같은 열 수여야 합니다(한 칸만 적은 줄은 모든 열에 같은 꼴) — 꼴 ${L}열, ${someOf(bad, 5)}`);
    }
    // 새 표의 끝 줄이 주석 글(첫 칸만 채움)이면 예시 주석 줄의 꼴. 합계 줄은 그 위 줄
    const foot = look.foot?.cells?.length && nRows > hr + 1 && footLabel(lastLabel) && !(texts?.[nRows - 1] || []).slice(1).some((v) => String(v ?? '').trim()) ? look.foot : null;
    const end = nRows - 1 - (foot ? 1 : 0);
    const total = end + 1 > hr && (totalRow ?? totalLabel(foot ? texts?.[end]?.[0] : lastLabel)) ? look.total : null;
    // [hwpx-cowork] 2026-12-15 본문 줄 묶음(band — extractTableLook): 본문 줄 r 은 묶음의 (r − 머리행 수) % k 번째 줄 꼴
    const band = Array.isArray(look.band?.rows) && look.band.rows.length >= 2 ? look.band : null;
    if (band?.rows.some((row) => row.cells?.length !== L)) fail('TABLE_LOOK', `자료 표 꼴의 본문 묶음 줄은 꼴과 같은 열 수여야 합니다(꼴 ${L}열 — ${band.rows.map((row, i) => `band.rows[${i}] ${row.cells?.length ?? 0}칸`).join(', ')})`);
    const bodyRow = (r) => (band ? band.rows[(r - hr) % band.rows.length] : look.body);
    const regionOf = (r) => (r < hr ? { cells: (head[Math.min(r, head.length - 1)] || look.body).cells, height: (head[Math.min(r, head.length - 1)] || look.body).height_mm, name: 'header' }
      : foot && r === nRows - 1 ? { cells: foot.cells, height: foot.height_mm, name: 'foot' }
      : total && r === end ? { cells: total.cells, height: total.height_mm, name: 'total' } : { cells: bodyRow(r).cells, height: bodyRow(r).height_mm ?? look.body.height_mm, name: 'body' });
    grid = (r, c) => regionOf(r).cells?.[map(c)] || null;
    grid.region = (r) => regionOf(r).name;
    grid.right = r => regionOf(r).cells.at(-1)?.lines?.right;
    // [hwpx-cowork] 2026-12-04 있는 표에 입힐 때(keepGrid) 꼴과 열 수가 다르면 너비·줄 높이는 그 표 것을 둔다 — 꼴의 너비·높이는 예시 표의
    // 열 구성·글 양에서 나온 값이라 다른 모양의 표에 옮기면 칸이 몇 mm 로 줄고 줄이 수십 mm 로 늘었다(3열 일정표 꼴 → 6열 담당 부서 표: 7.1mm 칸 넷·32.6mm 줄).
    // 선·배경·여백·칸 글 모양은 열 대응(colMap)으로 그대로 입힌다
    const sameShape = !keepGrid || L === nCols;
    if (sameShape) for (let r = 0; r < nRows; r++) { const h = regionOf(r).height; if (h) heights.push({ rows: [r], height_mm: h }); }
    // [hwpx-cowork] 2026-12-29 한 칸 꼴(모든 열에 같은 꼴)인데 병합 가운데 하나라도 둘째 열부터 가리키면 그 꼴의 병합은 모두 새 표의 열이다 — 합계 줄 merges:[[0,6]] 이 '꼴 1열'이라
    // 막혔다(네 경로 실험 2라운드). 모두 첫 열만 가리키면 예전처럼 그 열(= 모든 열)에. 꼴을 새 표 열 수로 넓히지는 않는다: 있는 표에 입힐 때 줄 높이가 바뀌고 끝 줄 아랫선이 첫 열에만 들었다(독립 검증)
    const ownCols = L === 1 && [...(look.header_merges || []), ...(look.band?.merges || [])].map((s) => rangeOf(s)[3]).concat((look.total?.merges || []).map((m) => m[1])).some((b) => b > 0);
    const project = (r0, a, r1, b) => {
      if (a > b || b >= (ownCols ? nCols : L) || r0 > r1) fail('TABLE_LOOK', `예시 표 꼴의 병합 범위가 잘못되었습니다(r${r0}c${a}:r${r1}c${b} — ${ownCols ? `새 표 ${nCols}` : `꼴 ${L}`}열, 0부터)`);
      if (ownCols) { if (r0 !== r1 || a !== b) merges.push(`r${r0}c${a}:r${r1}c${b}`); return; }
      const cols = Array.from({ length: nCols }, (_, c) => c).filter((c) => map(c) >= a && map(c) <= b);
      if (cols.length && (r0 !== r1 || cols.length > 1)) merges.push(`r${r0}c${cols[0]}:r${r1}c${cols.at(-1)}`);
    };
    for (const s of look.header_merges || []) {
      const [r0, a, r1, b] = rangeOf(s);
      if (r1 < hr) project(r0, a, r1, b);
    }
    for (const [a, b] of total?.merges || []) project(end, a, end, b);
    if (foot && nCols > 1) merges.push(`r${nRows - 1}c0:r${nRows - 1}c${nCols - 1}`);
    // [hwpx-cowork] 2026-12-15 묶음 안 병합(예: 묶음마다 첫 열을 두 줄 합침)은 새 표 본문의 온전한 묶음마다
    if (band?.merges?.length) {
      const k = band.rows.length; const lastBody = end - (total ? 1 : 0);
      for (let s = hr; s + k - 1 <= lastBody; s += k) for (const m of band.merges) {
        const [a0, c0, a1, c1] = rangeOf(m);
        if (a1 >= k) fail('TABLE_LOOK', `표 꼴의 본문 묶음 병합이 묶음(${k}줄) 밖으로 나갑니다(band.merges ${quote(m)})`);
        project(s + a0, c0, s + a1, c1);
      }
    }
    const w = sameShape ? look.col_widths_mm || [] : [];
    if (w.length === nCols) widthsMm = w;
    // [hwpx-cowork] 2026-12-25(9) 열 수가 다르면 꼴의 열 너비를 옮기지 않는다 — 예시 표의 열 구성·글 양에서 나온 값이라 긴 글 열이 14.7mm, 짧은 끝 열이 112mm 가 됐다(6차 운영 실험 E1 —
    // 그런 표 17개 중 14개를 AI 가 손으로 고쳤고, 고치지 않은 표 하나는 한 쪽을 넘겼다). 표 폭(fitMm)만 꼴대로 두고 열 너비는 새 표의 글 길이로(applyTableLook — engine/table.js columnWidths)
    else if (w.length) fitMm = look.width_mm || w.reduce((s, v) => s + v, 0);
  }
  if (widthsMm && (widthsMm.length !== nCols || widthsMm.some((w) => !Number.isFinite(w) || w <= 0))) fail('TABLE_LOOK', `새 표에 맞는 양수 열 너비가 필요합니다(새 표 ${nCols}열 — 꼴의 열 너비 ${widthsMm.length}개 ${quote(JSON.stringify(widthsMm), 60)})`);
  const requested = (given || []).map(rangeOf);
  const overlap = ([r,c,y,x], [a,b,d,e]) => r <= d && y >= a && c <= e && x >= b;
  merges = keepGrid || (look.kind === 'grid' && Array.isArray(given) && !given.length) ? [] : merges.filter((s) => !requested.some((m) => overlap(rangeOf(s), m)));
  const skipped = look.kind === 'grid' && texts ? merges.filter((s) => mergeGathersText(s, texts)) : [];
  if (skipped.length) merges = merges.filter((s) => !skipped.includes(s));
  // [hwpx-cowork] 2026-12-04 덮인 격자 칸에는 별도 테두리가 없다. 실제 병합 칸의 바깥 변끼리만 맞춘다.
  const owners = Array.from({ length: nRows }, (_, r) => Array.from({ length: nCols }, (_, c) => ({ r, c, y: r, x: c })));
  const fromOf = new Map();   // 병합 칸 → 그 범위를 준 곳(오류 글)
  const named = [...requested.map((m) => [m, '요청한 merges']), ...merges.map((s) => [rangeOf(s), '표 꼴의 병합'])];
  for (const [[r,c,y,x], src] of named) {
    const at = `r${r}c${c}:r${y}c${x}`;
    if (r > y || c > x || y >= nRows || x >= nCols || (r === y && c === x)) fail('TABLE_LOOK', `새 표에서 병합 범위가 잘못되었습니다(${src} ${at} — 새 표 ${nRows}×${nCols}, 0부터${r === y && c === x ? ', 칸 하나뿐' : ''})`);
    const owner = owners[r][c];
    for (let i = r; i <= y; i++) for (let j = c; j <= x; j++) {
      if (owners[i][j].merged) fail('TABLE_LOOK', `표 꼴의 병합 범위가 겹칩니다(${src} ${at} · ${fromOf.get(owners[i][j])} — 칸 (${i}, ${j}))`);
      owners[i][j] = owner;
    }
    Object.assign(owner, { y, x, merged: true });
    fromOf.set(owner, `${src} ${at}`);
  }
  const bottomMap = colMap(look.cols || look.body?.cells?.length, nCols);
  for (const row of owners) for (const o of row) {
    if (o.lines) continue;
    const lk = grid(o.r, o.c);
    o.lines = Object.fromEntries(SIDES.map((s) => [s, parseLine(lk?.lines?.[s])]));
    o.lines.right = parseLine(grid(o.r, o.x)?.lines?.right) || o.lines.right;
    if (nCols === 1 && grid.right) o.lines.right = parseLine(grid.right(o.r)) || o.lines.right;
    o.lines.bottom = parseLine(grid(o.y, o.c)?.lines?.bottom) || o.lines.bottom;
    const footRow = grid?.region?.(nRows - 1) === 'foot' && look.foot.cells.every((c) => !c?.lines?.bottom || /^NONE/i.test(c.lines.bottom)) ? 1 : 0;   // 테두리 없는 주석 줄이면 맨 아래 선은 그 위 줄에
    if (o.y === nRows - 1 - footRow && look.bottom_lines) o.lines.bottom = parseLine(look.bottom_lines[bottomMap(o.c)]) || o.lines.bottom;
  }
  // 한 긴 변과 마주 보는 짧은 변 여럿도 같은 값이다. NONE은 명시적인 선으로 취급한다.
  function joinEdges(horizontal, boundary, length) {
    const preferNext = horizontal && grid.region?.(boundary) === 'total';
    const end = horizontal ? 'x' : 'y';
    const before = horizontal ? 'bottom' : 'right', after = horizontal ? 'top' : 'left';
    let first = [], second = [];
    for (let i = 0; i < length; i++) {
      const a = horizontal ? owners[boundary - 1][i] : owners[i][boundary - 1];
      const b = horizontal ? owners[boundary][i] : owners[i][boundary];
      if (a === b) continue;
      if (first.at(-1) !== a) first.push(a);
      if (second.at(-1) !== b) second.push(b);
      if (a[end] !== i || b[end] !== i) continue;
      const v = first.find((o) => o.lines[before])?.lines[before];
      const w = second.find((o) => o.lines[after])?.lines[after];
      for (const o of first) o.lines[before] = preferNext ? w || v : v || w;
      for (const o of second) o.lines[after] = preferNext ? w || v : v || w;
      first = []; second = [];
    }
  }
  // [hwpx-cowork] 2026-12-04 고정 꼴을 예시와 같은 격자(같은 병합)에 입히면 칸 네 변을 예시 그대로 둔다 — 맞닿은 칸끼리 맞추기는 서로 다른 예시 줄의
  // 칸이 이웃하게 되는 자료 표(grid)·다른 병합에서만 쓴다. 운영 실측(실문서B 등록표): 예시 r13c1 윗선 0.4mm 와 위 칸들의 아랫선 0.12mm 가 달라
  // '위 칸의 아래 변' 규칙이 0.12mm 로 맞춰 굵은 선이 사라졌다(예시 그대로면 한/글이 예시와 똑같이 그린다)
  const asExample = look.kind === 'fixed' && (() => { const k = (l) => [...new Set(l)].sort().join('|'); return k([...requested.map(([r, c, y, x]) => `r${r}c${c}:r${y}c${x}`), ...merges]) === k(look.merges || []); })();
  if (!asExample) {
    for (let r = 1; r < nRows; r++) joinEdges(true, r, nCols);
    for (let c = 1; c < nCols; c++) joinEdges(false, c, nRows);
  }
  const cells = []; const fmt = new Map();
  for (let r = 0; r < nRows; r++) for (let c = 0; c < nCols; c++) {
    const lk = grid(r, c);
    const o = owners[r][c]; if (o.r !== r || o.c !== c) continue;
    const sides = Object.fromEntries(SIDES.filter((s) => o.lines[s]).map((s) => [s, o.lines[s]]));
    for (const [s, line] of Object.entries(sides)) lineSpec(line, `표 꼴 칸(${r}, ${c}) ${s}`);
    // [hwpx-cowork] 2026-12-15 위아래로 합친 칸: 윗 칸 꼴은 아래 맞춤·아랫 칸 꼴은 위 맞춤(예시가 선 없이 두 줄을 이어 한 칸처럼 보이게 한 꼴 — 글이 두 줄 가운데에
    // 보인다)이면 합친 칸은 가운데 맞춤. 그 밖에는 윗 칸 꼴 그대로
    let valign = lk?.valign;
    if (o.y > r && valign === 'BOTTOM' && grid(o.y, c)?.valign === 'TOP') valign = 'CENTER';
    cells.push({ row: r, col: c, sides, ...(lk && 'fill' in lk ? { fill: lk.fill ?? 'none' } : lk ? { fill: 'none' } : {}), ...(valign ? { valign } : {}), ...(lk?.padding_mm ? { padding_mm: lk.padding_mm } : {}) });
    if (lk && (lk.style || lk.char || lk.paragraph)) {
      const k = JSON.stringify([lk.style || null, lk.char || null, lk.paragraph || null]);
      if (!fmt.has(k)) fmt.set(k, { cells: [], ...(lk.style ? { style: lk.style } : {}), ...(lk.char ? { char: lk.char } : {}), ...(lk.paragraph ? { paragraph: lk.paragraph } : {}) });
      fmt.get(k).cells.push([r, c]);
    }
  }
  return { widthsMm: widthsMm?.length === nCols ? widthsMm : null, totalMm: widthsMm ? r3(widthsMm.reduce((s, v) => s + v, 0)) : null, fitMm: fitMm == null ? null : r3(fitMm), heights, cells, formats: [...fmt.values()], merges, skippedMerges: skipped, pageBreakBefore: !!look.page_break_before, align: look.align || null };
}

/**
 * [hwpx-cowork] 2026-12-04 있는 표(줄·칸·병합 그대로)에 꼴을 입히는 표 고치기 op 목록 — table_edit 의 {op:'look'}(engine/doc.js editTable 이 펼친다).
 * table = { rows, cols, merges:['r0c0:r0c1'…], lastLabel } → [col_widths?, row_height…, cell_looks]. 칸 글 모양(char·paragraph·style)은 싣지 않는다(표 고치기 op 밖)
 */
export function lookEditOps(look, { rows, cols, merges = [], lastLabel = '' } = {}) {
  const plan = planTableLook(look, rows, cols, { merges, keepGrid: true, lastLabel });
  const ops = [];
  if (plan.widthsMm) ops.push({ op: 'col_widths', widths: plan.widthsMm, total_mm: Math.max(10, Math.min(600, plan.totalMm)) });
  const byH = new Map(); for (const h of plan.heights) { if (!(h.height_mm >= 1)) continue; const k = Math.min(300, h.height_mm); if (!byH.has(k)) byH.set(k, []); byH.get(k).push(...h.rows); }
  for (const [h, rs] of byH) ops.push({ op: 'row_height', rows: rs, height_mm: h });
  const box = tableBoxOp(look);
  if (box) ops.push(box);
  ops.push({ op: 'cell_looks', cells: plan.cells });
  return ops;
}

/** [hwpx-cowork] 2026-12-04 꼴의 표 자체 모양(table_box) → 표 고치기 op {op:'table_box', …} | null */
function tableBoxOp(look) {
  const b = look?.table_box; if (!b || typeof b !== 'object') return null;
  const sides = b.lines ? Object.fromEntries(SIDES.filter((s) => b.lines[s]).map((s) => [s, parseLine(b.lines[s])])) : {};
  const op = { op: 'table_box', ...(b.in_margin_mm ? { in_margin_mm: b.in_margin_mm } : {}), ...(b.out_margin_mm ? { out_margin_mm: b.out_margin_mm } : {}),
    ...(Object.keys(sides).length ? { sides } : {}), ...('fill' in b ? { fill: b.fill ?? 'none' } : b.lines ? { fill: 'none' } : {}) };
  return Object.keys(op).length > 1 ? op : null;
}

/**
 * [hwpx-cowork] 2026-12-25(9) 자료 표 꼴(grid)로 만드는 새 표의 열 너비 → { widthsMm, by:'look'|'text', lines?, was? } | null(꼴에 너비가 없다).
 *  · 열 수가 같으면 꼴의 너비(기관 서식이 저장한 값) 그대로 — 다만 그 너비로 두면 줄 합이 글 길이로 나눈 것의 MISFIT 배를 넘고 두 줄 이상 길 때는 글 길이로(예시와 글의 짜임이 다른 표:
 *    '구분' 10mm·'비고' 76mm 에 긴 구분·짧은 비고를 넣어 38줄이 된 것 등 — 운영 실험의 그런 표 34개 중 5개, AI 가 다섯 모두 손으로 고쳤다. 나머지 29개는 이 문턱 아래)
 *  · 열 수가 다르면 꼴의 표 폭 안에서 글 길이로(예시의 열 너비는 다른 열 구성의 것이다)
 * rows = 칸 글(줄 바꿈 포함), merges = 'r0c0:r0c2' 꼴들(여러 열에 걸친 칸의 글은 세지 않는다), ownEm = 꼴에 글자 크기가 없을 때의 칸 글자 크기(HWPUNIT). 본문이 모두 빈 열(손으로 쓸 칸)은 꼴의 너비를 지킨다
 */
const MISFIT = 1.5;
export function lookWidths(look, rows, { headerRows = null, merges = [], ownEm = 1000 } = {}) {
  const w = look?.kind === 'grid' ? look.col_widths_mm : null; if (!w?.length || !rows.length) return null;
  const n = Math.max(...rows.map((r) => r.length)); const grid = withoutSpans(rows.map((r) => Array.from({ length: n }, (_, c) => String(r[c] ?? ''))), merges);
  const cells = look.body?.cells || []; const ch = cells.map((x) => x?.char).find((x) => x?.sizePt); const m = cells.map((x) => x?.padding_mm).find(Boolean) || look.table_box?.in_margin_mm;
  const opt = { em: ch ? ch.sizePt * 100 * ((ch.ratioPct ?? 100) / 100) * (1 + (ch.spacingPct ?? 0) / 100) : ownEm, pad: m ? ((m.left ?? 1.8) + (m.right ?? 1.8)) * MM : 1000 };
  const total = (look.width_mm || w.reduce((s, v) => s + v, 0)) * MM; const out = (list) => list.map((x) => r3(x / MM));
  if (w.length !== n) return { widthsMm: out(columnWidths(grid, Math.round(total), opt)), by: 'text' };
  const hr = Math.max(0, Math.min(grid.length, headerRows ?? look.header_rows ?? 1)); const own = w.map((x) => x * MM);
  const keep = own.map((_, c) => grid.length > hr && grid.slice(hr).every((r) => !r[c].trim())); const open = own.map((_, c) => c).filter((c) => !keep[c]);
  if (open.length < 2) return { widthsMm: w, by: 'look' };
  const part = columnWidths(grid.map((r) => open.map((c) => r[c])), Math.round(open.reduce((s, c) => s + own[c], 0)), opt); const fit = own.slice(); open.forEach((c, i) => { fit[c] = part[i]; });
  const was = tableLines(grid, own, opt); const lines = tableLines(grid, fit, opt);
  return was > lines * MISFIT && was - lines >= 2 ? { widthsMm: out(fit), by: 'text', was, lines } : { widthsMm: w, by: 'look' };
}

/**
 * 문서의 표(key)에 꼴을 입힌다 — 표를 만든 직후(서버 반영 — 변경 추적 없이, 넣은 표와 함께 되돌린다). 칸 글 모양은 스타일(문서에 있으면) + 글자·문단 모양 그대로.
 * opts = { headerRows, merges(사람·AI 가 준 병합 — 주면 꼴 병합 대신), skipPageBreak } → { labels }
 */
export function applyTableLook(doc, key, look, { headerRows = null, merges = null, skipPageBreak = false, totalRow, lastLabel, imageOf, keepGrid = false } = {}) {
  const { sec, t } = doc._tableTarget(key);
  const last = t.cells.find((c) => c.row === t.rows - 1 && c.col === 0)?.paras[0];
  // [hwpx-cowork] 2026-12-04 있는 표에 꼴 입히기(keepGrid — 매크로 [표 꼴 입히기]·table_edit look): 줄·칸·병합·글은 그대로, 선·배경·여백·너비·높이·칸 글 모양만.
  // 표의 배치(글자처럼·쪽 나눔·캡션)·문단 정렬·쪽 나눔·칸 그림은 건드리지 않는다
  if (keepGrid) merges = tableGeometry(sec.xml.slice(t.start, t.end)).cells.filter((c) => c.rowSpan > 1 || c.colSpan > 1).map((c) => `r${c.row}c${c.col}:r${c.row + c.rowSpan - 1}c${c.col + c.colSpan - 1}`);
  const texts = () => { const g = Array.from({ length: t.rows }, () => Array(t.cols).fill('')); for (const c of t.cells) g[c.row][c.col] = c.paras.map((p) => doc.text(p.ref, 'final')).join('\n'); return g; };
  const plan = planTableLook(look, t.rows, t.cols, { headerRows, merges, totalRow, keepGrid, lastLabel: lastLabel ?? (last && doc.text(last.ref, 'final')), texts: !keepGrid && look.kind === 'grid' ? texts() : null });
  const ops = [];
  if (!keepGrid && look.kind === 'grid') {
    const rows = Array.from({ length: t.rows }, () => Array(t.cols).fill('')); for (const c of t.cells) if ((c.colSpan || 1) === 1) rows[c.row][c.col] = c.paras.map((p) => doc.text(p.ref, 'final')).join('\n');
    const p0 = t.cells.find((c) => c.row === t.rows - 1)?.paras[0]; const got = lookWidths(look, rows, { headerRows, merges: plan.merges, ownEm: doc.header.charHeight(p0?.runs?.find((r) => r.charPr != null)?.charPr ?? '0') });
    if (got) { plan.widthsMm = got.widthsMm; plan.totalMm ??= plan.fitMm; }
  }
  for (const s of plan.merges) {
    const [row_from, col_from, row_to, col_to] = s.match(/\d+/g).map(Number);
    ops.push({ op: 'merge', range: { row_from, col_from, row_to, col_to } });
  }
  if (plan.widthsMm) ops.push({ op: 'col_widths', widths: plan.widthsMm, total_mm: Math.max(10, Math.min(600, plan.totalMm)) });
  const byH = new Map(); for (const h of plan.heights) { if (!(h.height_mm >= 1)) continue; const k = Math.min(300, h.height_mm); if (!byH.has(k)) byH.set(k, []); byH.get(k).push(...h.rows); }
  for (const [h, rows] of byH) ops.push({ op: 'row_height', rows, height_mm: h });
  // [hwpx-cowork] 2026-12-04 새 표의 실제 줄 높이로 기존 긴 표 나눔 규칙을 적용한다. 캡션 글과 자동번호는 이번 요청의 것이다.
  const props = {};
  // [hwpx-cowork] 2026-12-04 전체 폭만 묘사한 표도 그 폭을 적용한다.
  if (!plan.widthsMm && look.width_mm != null) props.width_mm = look.width_mm;
  for (const k of ['treat_as_char', 'repeat_header', 'page_break']) if (look[k] != null) props[k] = look[k];
  if (t.captionTag) for (const k of ['caption_position', 'caption_align', 'caption_width_mm']) if (look[k] != null) props[k] = look[k];
  const rowH = tableGeometry(sec.xml.slice(t.start, t.end)).rowH;
  for (const [h, rows] of byH) for (const r of rows) rowH[r] = Math.round(h * MM);
  if (!/\/n\d/.test(t.ref) && rowH.reduce((s, v) => s + v, 0) > sectionTextHeight(sec) * 0.85) Object.assign(props, { treat_as_char: false, page_break: 'CELL' });
  if (Object.keys(props).length && !keepGrid) ops.push({ op: 'table', ...props });
  const box = tableBoxOp(look);
  if (box) ops.push(box);
  ops.push({ op: 'cell_looks', cells: plan.cells });
  // 표 고치기 한 번에 40개까지 — 넘으면 나눠 낸다(줄 높이 갈래가 많은 고정 꼴)
  for (let i = 0; i < ops.length; i += 40) doc.editTable(key, ops.slice(i, i + 40));
  const labels = [`꼴 ${look.kind === 'fixed' ? '(고정 모양)' : '(자료 표)'} — 칸 ${plan.cells.length}개`];
  // [hwpx-cowork] 2026-12-03 고정 꼴의 칸 안 그림(로고): 서버가 묶음에서 푼 바이트(image_data)를 그 칸에 — 칸 안 그림 길(cell_paragraphs {figure}, §29)
  if (look.kind === 'fixed' && !keepGrid) {
    const bytes = new Map(); const cellOps = [];
    const cur = doc.tables().find((x) => x.key === key) || { cells: [] };
    const cellAt = new Map(cur.cells.map(cell => [coord(cell.row, cell.col), cell]));
    for (let r = 0; r < (look.cells || []).length; r++) for (let c = 0; c < (look.cells[r] || []).length; c++) {
      const pics = look.cells[r][c]?.pictures || [];
      if (!pics.length) continue;
      const cell = cellAt.get(coord(r, c)); if (!cell) continue;
      const count = (cell.refs || []).length || 1;
      const keep = String(cell.text || '').trim() ? Array.from({ length: count }, (_, k) => ({ keep: k })) : [];
      const figures = pics.map((p, k) => {
        // [hwpx-cowork] 2026-12-04 새 제안은 첨부를 참조한다. 이미 저장된 제안만 예전 인라인 그림으로도 반영할 수 있다.
        const aid = p.image || `look-${r}-${c}-${k}`;
        if (!bytes.has(aid)) {
          const data = p.image_data ? Buffer.from(p.image_data, 'base64') : imageOf?.(aid);
          if (!data?.length) fail('TABLE_LOOK', `고정 꼴의 칸 그림을 읽지 못했습니다(칸 (${r}, ${c}) 그림 ${k + 1}번째 — ${p.image ? `첨부 ${p.image}` : '꼴 안 그림 자료 없음'})`);
          bytes.set(aid, data);
        }
        // [hwpx-cowork] 2026-12-04 꼴 그림은 예시의 보이는 크기·배치 그대로(look — 칸보다 조금 넓어도 한/글처럼 둔다, engine/doc.js _cellObjectMakers)
        return { para: p.para, figure: { aid, look: true, ...(p.width_mm ? { widthMm: p.width_mm } : {}), ...(p.height_mm ? { heightMm: p.height_mm } : {}), ...(p.place ? { place: p.place } : {}), ...(p.crop ? { crop: p.crop } : {}) } };
      });
      // [hwpx-cowork] 2026-12-04 예시에서 한 문단에 든 그림들(para 가 같다)은 한 문단에 나란히 — 앞 판 꼴(para 없음)은 종전대로 그림마다 문단
      const grouped = [];
      for (const f of figures) {
        const last = grouped.at(-1);
        if (f.para != null && last && last.para === f.para) last.list.push(f.figure); else grouped.push({ para: f.para, list: [f.figure] });
      }
      const entries = grouped.map((g) => ({ figure: g.list.length > 1 ? g.list : g.list[0] }));
      cellOps.push({ op: 'cell_paragraphs', row: r, col: c, count, paragraphs: [...keep, ...entries] });
    }
    for (let i = 0; i < cellOps.length; i += 40) doc.editTable(key, cellOps.slice(i, i + 40), { images: (aid) => bytes.get(aid) });
    if (cellOps.length) labels.push(`칸 안 그림 ${cellOps.length}`);
  }
  // 칸 글 모양: 스타일이 문서에 있으면 스타일, 그리고 글자·문단 모양(값 그대로)
  const tt = doc.tables().find((x) => x.key === key) || { cells: [] };
  const refsAt = new Map(tt.cells.map((c) => [coord(c.row, c.col), c.refs]));
  // [hwpx-cowork] 2026-12-04 새 표의 칸 스타일: 새 표는 칸 모양을 문서의 다른 표(뼈대의 제목 띠 등)에서 빌려 만들어 그 칸의 역할 스타일 이름이 따라왔다
  // (운영 실측: 문체부·시험 문서 연락처 표 칸이 '문체부 표제 요약'). 꼴이 칸 스타일을 주지 않으면 바탕 스타일(바탕글 — Normal, 없으면 0번)로 두고 그 위에 꼴의 글자·문단 값
  // [hwpx-cowork] 2026-12-12 서식 목록 전체(모든 글자·문단 모양 — 30쪽 공고문 머리에서 표마다 29ms)를 만들지 않는다: 스타일 목록과 쓰일 역할 스타일의 글자 모양만.
  // 역할·바탕 글자 모양은 칸 서식을 바꾸기 전에 모두 읽어 둔다(예전 목록과 같은 때의 값 — 서식 바꾸기는 정의를 덧붙이기만 한다)
  const styleList = styleDefinitions(doc);
  const normal = keepGrid ? null : styleList.find((s) => s.engName === 'Normal' && s.type === 'PARA') || styleList.find((s) => s.id === '0' && s.type === 'PARA') || null;
  const roleOf = new Map();
  for (const f of plan.formats) {
    let role;
    if (f.style) { try { const st = namedStyle(doc, f.style, styleList); if (st?.type === 'PARA') role = st; } catch { /* 이름 겹침 — 값으로 적용 */ } }
    roleOf.set(f, role || normal || undefined);
  }
  const roleChars = new Map();
  for (const role of roleOf.values()) if (role && !roleChars.has(role.charPrId) && doc.header.block('charPr', String(role.charPrId))) roleChars.set(role.charPrId, charShapeProps(doc, role.charPrId));   // 없는 모양이면 예전처럼 덧칠 그대로
  const styled = new Set();
  for (const f of plan.formats) {
    const refs = [];
    for (const [r, c] of f.cells) { styled.add(coord(r, c)); refs.push(...(refsAt.get(coord(r, c)) || [])); }
    if (!refs.length) continue;
    const role = roleOf.get(f);
    const char = { ...f.char };
    // [hwpx-cowork] 2026-12-04 같은 한글 글꼴·자간을 덧칠하면 역할 스타일의 언어별 슬롯이 모두 한 값이 된다.
    const base = role && roleChars.get(role.charPrId);
    if (base) for (const k of ['font', 'ratioPct', 'spacingPct']) if (char[k] === base[k]) delete char[k];
    const input = { ...(role ? { styleId: role.id } : {}), ...(Object.keys(char).length ? { char } : {}), ...(f.paragraph ? { paragraph: f.paragraph } : {}) };
    if (Object.keys(input).length) formatParagraphs(doc, refs, input);
  }
  if (normal) {
    // 꼴에 글 모양이 없는 칸(빈 칸·덮인 자리의 꼴이 없는 칸)도 빌린 역할 스타일 대신 바탕 스타일로
    const rest = tt.cells.filter((c) => !styled.has(coord(c.row, c.col))).flatMap((c) => c.refs || [])
      .filter((ref) => { try { return inspectFormatting(doc, ref, { fingerprint: false }).styleId !== normal.id; } catch { return false; } });
    if (rest.length) formatParagraphs(doc, rest, { styleId: normal.id });
  }
  if (plan.pageBreakBefore && !skipPageBreak && !keepGrid && !/\/n\d/.test(t.ref)) {
    const len = inspectFormatting(doc, t.ref, { fingerprint: false }).length;
    formatRange(doc, t.ref, { start: 0, end: len, paragraph: { pageBreakBefore: true } });
    labels.push('새 쪽에서 시작');
  }
  if (plan.align && !keepGrid && !/\/n\d/.test(t.ref)) {
    const f = inspectFormatting(doc, t.ref, { fingerprint: false });
    if (f.paragraph.align !== plan.align) formatRange(doc, t.ref, { start: 0, end: f.length, paragraph: { align: plan.align } });
  }
  return { labels };
}

const wideFirst = (look) => look.header_rows > 1 && look.cols > 1 && (look.header_merges || []).includes(`r0c0:r0c${look.cols - 1}`);
/** 꼴 한 줄 설명(SKILL.md·확인 화면): '자료 표 4열(순번·과제 내용·…) · 머리행 1 · 합계 줄' | '고정 2×1 · 글 칸 r0c0(장 제목) · 새 쪽' */
export function lookSummary(look) {
  if (!look) return '';
  const extra = [look.page_break_before ? '새 쪽에서 시작' : '', look.width_mm ? `폭 ${r1(look.width_mm)}mm` : ''].filter(Boolean);
  if (look.kind === 'fixed') {
    const tc = (look.text_cells || []).map((x) => `${x.at}${x.style ? `(${x.style.replace(/^.*?\s/, '')})` : ''}`).join(', ');
    return [`고정 ${look.rows}×${look.cols}`, tc ? `글 칸 ${tc}` : '글 칸 없음', ...(look.merges?.length ? [`병합 ${look.merges.join(', ')}`] : []), ...extra].join(' · ');
  }
  return [`자료 표 ${look.cols}열`, `머리행 ${look.header_rows}${wideFirst(look) ? '(첫 줄은 전체 폭 한 칸 — 단위 줄 등)' : ''}`, ...(look.band ? [bandSummary(look.band)] : []), ...(look.total ? [`합계 줄${look.total.merges?.length ? `(병합 ${look.total.merges.map(([a, b]) => `c${a}:c${b}`).join(', ')})` : ''}`] : []), ...(look.foot ? ['끝 주석 줄(「주: …」처럼 첫 칸에만 글)'] : []), ...extra].join(' · ');
}

/**
 * [hwpx-cowork] 2026-12-15 본문 묶음 한 줄 설명 — 'rows 를 k줄씩' + 묶음 안 병합 + 묶음 안에서 선 없이 이어지는 열(병합하지 않고 칸 선으로 한 칸처럼 보이게 한 예시 꼴)
 */
function bandSummary(band) {
  const k = band.rows.length;
  const none = (v) => (parseLine(v)?.type || 'NONE') === 'NONE';
  const cols = band.rows[0]?.cells?.length || 0;
  const joined = [];
  for (let c = 0; c < cols; c++) {
    let ok = true;
    for (let i = 0; i + 1 < k && ok; i++) ok = none(band.rows[i].cells[c]?.lines?.bottom) && none(band.rows[i + 1].cells[c]?.lines?.top);
    if (ok) joined.push(`c${c}`);
  }
  return [`본문 ${k}줄 묶음 되풀이(묶음 안 줄마다 모양이 다르다 — rows 는 ${k}줄씩)`,
    ...(band.merges?.length ? [`묶음마다 병합 ${band.merges.join(', ')}(서버가 넣는다)`] : []),
    ...(joined.length ? [`${joined.join('·')} 은 묶음 ${k}줄이 칸 선 없이 이어져 한 칸처럼 보인다(병합 아님)`] : [])].join(' · ');
}
