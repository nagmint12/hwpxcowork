// [hwpx-cowork] 2026-12-14 도식 표(사용자 지시 — '한/글 문서에서 표는 칸 테두리를 칠하거나 비워 다이어그램으로 쓰기도 한다. 학습 때 도식 표라는 것을 skill 에
// 남기고, 쓰는 AI 는 표 기능으로 새 도식 표를 그리거나 그림(figure)으로 낸다').
//   · isDiagramTable — 예시 표가 도식 표(빈 자리 칸·선 없는 변이 많고 글 상자가 여럿 — 추진 체계·관계도·절차도)인가
//   · diagramOf     — 예시 표 → 도식 꼴 { cols_mm, rows_mm, boxes:[{at, text, line|lines, fill, align, valign, style, char}], lines:[{v|h, …}] }
//   · diagramTable  — 도식 꼴 → 새 표 op 의 { rows, merges, look(고정 꼴) } (server/mcp2/ops.js 가 table {diagram} 을 이것으로 푼다)
// 도식 꼴은 '격자 위의 상자와 연결선'이다: 상자 = 합친 칸(글·배경·테두리), 연결선 = 칸 경계선의 한 토막, 나머지 칸 = 선 없는 빈 자리.
import { EngineError, quote, someOf } from '../errors.js';
import { tableGeometry, readBorderFill } from '../table-edit.js';
import { extractTableLook } from './table-look.js';
import { cellShownText } from '../table.js';

const fail = (msg) => { throw new EngineError('TABLE_DIAGRAM', msg); };
const SIDES = ['top', 'bottom', 'left', 'right'];
const DEFAULT_LINE = 'SOLID 0.12 #000000';
const r2 = (v) => Math.round(Number(v) * 100) / 100;
/** 화살표·연결 기호만 든 글(▼ · → · ⇩ …) */
export const ARROW_ONLY = /^[\s▼▲▶◀►◄→←↑↓⇒⇐⇔↔⬇⬆➡⬅⇩⇧⇨⇦▽△▷◁│─┃━⋮·]+$/u;
export const DIAGRAM_LIMITS = { rows: 120, cols: 40, boxes: 400, lines: 600, text: 4000 };

/** 칸 borderFill → 네 변이 선인가 */
function sidesOn(header, c) {
  const bf = readBorderFill(header, /\bborderFillIDRef="(\d+)"/.exec(c.open)?.[1] || '1');
  const on = {};
  for (const s of SIDES) { const x = bf.sides[s]; on[s] = !!x && x.type !== 'NONE'; }
  return { on, fill: bf.fill && bf.fill !== '#FFFFFF' ? bf.fill : null };
}

/**
 * 표 하나의 도식 셈 — { diagram, cells, texts, arrows, boxes, connectors, spacers, noneShare }.
 * 도식 표 = 글 칸이 4개 이상 · 빈 칸이 30% 이상 · (선 없는 변이 30% 이상 또는 화살표 칸 2개 이상) · (상자(세 변 이상이 선이거나 배경) 2개 이상 또는 연결선 칸 2개 이상 또는 화살표).
 * 한두 칸짜리 안내 상자(【주요 내용】)·자료 표(선 없는 변이 거의 없다)·선 없는 표지 배치 표(상자·연결선이 없다)는 아니다.
 */
export function diagramStats(doc, key, pubTable = null) {
  const { sec, t } = doc._tableTarget(key);
  const geo = tableGeometry(sec.xml.slice(t.start, t.end));
  const pub = pubTable && pubTable.key === t.key ? pubTable : doc.tables().find((x) => x.key === t.key);
  const textAt = new Map((pub?.cells || []).map((c) => [`${c.row},${c.col}`, String(c.text || '').trim()]));
  let texts = 0, arrows = 0, boxes = 0, connectors = 0, spacers = 0, none = 0, sides = 0;
  for (const c of geo.cells) {
    const { on, fill } = sidesOn(doc.header, c);
    const n = SIDES.filter((s) => on[s]).length;
    none += 4 - n; sides += 4;
    const tx = textAt.get(`${c.row},${c.col}`) || '';
    if (tx && ARROW_ONLY.test(tx)) arrows++;
    if (tx) texts++;
    if (n >= 3 || fill) boxes++;
    else if (!tx && n >= 1) connectors++;
    else if (!tx && !n) spacers++;
  }
  const cells = geo.cells.length;
  const empty = cells - texts;
  const noneShare = sides ? none / sides : 0;
  const diagram = cells >= 6 && texts - arrows >= 4 && empty / cells >= 0.3 && (noneShare >= 0.3 || arrows >= 2) && (boxes >= 2 || connectors >= 2 || arrows >= 1);
  return { diagram, rows: geo.rows, cols: geo.cols, cells, texts, arrows, boxes, connectors, spacers, noneShare: r2(noneShare) };
}

/** 문서의 도식 표 목록 → [{ key, ref, top(본문 문단), nested(칸 안 표), size, stats }] — tables = doc.tables() 를 이미 읽었으면 그것 */
export function diagramTables(doc, { tables = null } = {}) {
  const out = [];
  for (const t of tables || doc.tables()) {
    if (t.hidden || t.rows * t.cols < 6) continue;
    let st; try { st = diagramStats(doc, t.key, t); } catch { continue; }
    if (st.diagram) out.push({ key: t.key, ref: t.ref, top: /^s\d+\/p\d+/.exec(t.ref)?.[0] || t.ref, ...(/\/n\d/.test(t.ref) ? { nested: true } : {}), size: `${t.rows}×${t.cols}`, stats: st });
  }
  return out;
}

/** 선 글 → 같은 꼴로(굵기 소수 둘째 자리) — 'SOLID 0.12 #000000' */
const lineKey = (v) => { const s = String(v || 'NONE').trim(); if (/^NONE\b/u.test(s)) return 'NONE'; const [ty, w, col] = s.split(/\s+/u); return `${ty} ${r2(parseFloat(w) || 0.12)} ${(col || '#000000').toUpperCase()}`; };

/**
 * 예시 표 → 도식 꼴. 상자 = 글·배경이 있거나 네 변이 모두 선인 칸(합친 칸이면 그 범위), 연결선 = 상자가 아닌 칸의 선(상자 변과 겹치지 않는 토막을 이어 붙인다).
 * texts = { max?: 상자 글자 수 상한 } — 학습 보기(outline)에는 짧게, 그대로 다시 그릴 꼴에는 온전히
 */
export function diagramOf(doc, key, { roleNames = [] } = {}) {
  const look = extractTableLook(doc, key, { kind: 'fixed', roleNames });
  const { t } = doc._tableTarget(key);
  const pub = doc.tables({ cellTexts: true }).find((x) => x.key === t.key) || { cells: [] };
  // [hwpx-cowork] 2026-12-20 상자 글: 칸 안 문단 경계 = '\n', 문단 안 줄바꿈 = ⏎(engine/table.js cellShownText — 다시 그릴 때 table {diagram} 이 같은 뜻으로 받는다)
  const textAt = new Map(pub.cells.map((c) => [`${c.row},${c.col}`, cellShownText(c).replace(/\s+$/u, '')]));
  const spans = new Map(pub.cells.map((c) => [`${c.row},${c.col}`, [c.rowSpan || 1, c.colSpan || 1]]));
  const R = look.rows, C = look.cols;
  // 가장 흔한 상자 선을 기본 선으로(상자마다 되풀이하지 않게)
  const tally = new Map();
  const cellsOf = [];
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    const lk = look.cells[r][c]; if (!lk) continue;
    const [rs, cs] = spans.get(`${r},${c}`) || [1, 1];
    const lines = Object.fromEntries(SIDES.map((s) => [s, lineKey(lk.lines?.[s])]));
    const text = textAt.get(`${r},${c}`) || '';
    const on = SIDES.filter((s) => lines[s] !== 'NONE').length;
    const box = !!text.trim() || !!lk.fill || on === 4;
    cellsOf.push({ r, c, rs, cs, lk, lines, text, box });
    if (box) for (const s of SIDES) if (lines[s] !== 'NONE') tally.set(lines[s], (tally.get(lines[s]) || 0) + 1);
  }
  const base = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] || DEFAULT_LINE;
  const boxes = []; const owner = Array.from({ length: R }, () => new Array(C).fill(null));
  for (const x of cellsOf) {
    if (!x.box) continue;
    const at = x.rs > 1 || x.cs > 1 ? `r${x.r}c${x.c}:r${x.r + x.rs - 1}c${x.c + x.cs - 1}` : `r${x.r}c${x.c}`;
    const same = new Set(SIDES.map((s) => x.lines[s]));
    const b = { at, text: x.text };
    if (same.size === 1) { const v = [...same][0]; if (v !== base) b.line = v; }
    else b.lines = Object.fromEntries(SIDES.filter((s) => x.lines[s] !== base).map((s) => [s, x.lines[s]]));
    if (x.lk.fill) b.fill = x.lk.fill;
    const align = x.lk.paragraph?.align; if (align && align !== 'CENTER') b.align = align;
    if (x.lk.valign && x.lk.valign !== 'CENTER') b.valign = x.lk.valign;
    if (x.lk.style) b.style = x.lk.style;
    if (x.lk.char) {
      const { font, sizePt, bold, italic, color, ratioPct, spacingPct } = x.lk.char;
      b.char = { ...(font ? { font } : {}), ...(sizePt ? { sizePt } : {}), ...(bold ? { bold: true } : {}), ...(italic ? { italic: true } : {}), ...(color && color !== '#000000' ? { color } : {}),
        ...(ratioPct && ratioPct !== 100 ? { ratioPct } : {}), ...(spacingPct ? { spacingPct } : {}) };
      if (!Object.keys(b.char).length) delete b.char;
    }
    // 내어쓰기·왼쪽 여백(글머리 줄 '￭ [2-1] …' 의 둘째 줄) — 줄 간격·문단 위아래 간격은 새 표 칸 스타일을 따른다
    const pp = x.lk.paragraph || {};
    if (pp.indentPt || pp.leftMarginPt) b.paragraph = { ...(pp.indentPt ? { indentPt: r2(pp.indentPt) } : {}), ...(pp.leftMarginPt ? { leftMarginPt: r2(pp.leftMarginPt) } : {}) };
    boxes.push(b);
    for (let r = x.r; r < x.r + x.rs; r++) for (let c = x.c; c < x.c + x.cs; c++) owner[r][c] = b;
  }
  // 연결선: 상자가 아닌 칸의 선 → 칸 경계 토막(가로 h = 줄 경계 y · 칸 k, 세로 v = 칸 경계 x · 줄 k). 상자 변에 닿은 토막은 상자 변이 그린다
  const hSeg = new Map(); const vSeg = new Map();
  const boxSide = (y, k, horizontal) => {
    const a = horizontal ? (y > 0 ? owner[y - 1][k] : null) : (y > 0 ? owner[k][y - 1] : null);
    const b = horizontal ? (y < R ? owner[y][k] : null) : (y < C ? owner[k][y] : null);
    return !!(a || b);
  };
  for (const x of cellsOf) {
    if (x.box) continue;
    for (const s of SIDES) {
      const v = x.lines[s]; if (v === 'NONE') continue;
      if (s === 'top' || s === 'bottom') { const y = s === 'top' ? x.r : x.r + x.rs; for (let k = x.c; k < x.c + x.cs; k++) if (!boxSide(y, k, true)) hSeg.set(`${y},${k}`, v); }
      else { const xx = s === 'left' ? x.c : x.c + x.cs; for (let k = x.r; k < x.r + x.rs; k++) if (!boxSide(xx, k, false)) vSeg.set(`${xx},${k}`, v); }
    }
  }
  const lines = [];
  const runs = (segs, horizontal) => {
    const keys = [...segs.keys()].map((k) => k.split(',').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let cur = null;
    const close = () => { if (!cur) return; const l = horizontal ? { h: cur.at, cols: [cur.a, cur.b] } : { v: cur.at, rows: [cur.a, cur.b] }; if (cur.line !== base) l.line = cur.line; lines.push(l); cur = null; };
    for (const [at, k] of keys) {
      const v = segs.get(`${at},${k}`);
      if (cur && cur.at === at && cur.b === k - 1 && cur.line === v) cur.b = k;
      else { close(); cur = { at, a: k, b: k, line: v }; }
    }
    close();
  };
  runs(hSeg, true); runs(vSeg, false);
  // 틀(frame): 칸 범위를 두른 선 — 한/글 칸 묶음(hp:cellzone)의 테두리. 바깥 표의 머리(첫 hp:tr 앞)만 읽는다(칸 안 표의 묶음은 그 표의 것)
  const { sec } = doc._tableTarget(key);
  const head = sec.xml.slice(t.start, t.end).split('<hp:tr')[0];
  const frames = [];
  for (const m of head.matchAll(/<hp:cellzone\b[^>]*>/g)) {
    const a = (n) => Number(new RegExp(`\\b${n}="(\\d+)"`).exec(m[0])?.[1]);
    const [r0, c0, r1, c1] = ['startRowAddr', 'startColAddr', 'endRowAddr', 'endColAddr'].map(a);
    const bf = readBorderFill(doc.header, /\bborderFillIDRef="(\d+)"/.exec(m[0])?.[1] || '0');
    const sides = Object.fromEntries(SIDES.map((s) => [s, bf.sides[s] && bf.sides[s].type !== 'NONE' ? lineKey(`${bf.sides[s].type} ${bf.sides[s].width} ${bf.sides[s].color}`) : 'NONE']));
    if (![r0, c0, r1, c1].every(Number.isInteger) || SIDES.every((s) => sides[s] === 'NONE')) continue;
    const f = { at: `r${r0}c${c0}:r${r1}c${c1}` };
    const same = new Set(SIDES.map((s) => sides[s]));
    if (same.size === 1) f.line = [...same][0]; else f.lines = sides;
    frames.push(f);
  }
  return { width_mm: look.width_mm, cols_mm: look.col_widths_mm, rows_mm: look.row_heights_mm, line: base, boxes, lines, ...(frames.length ? { frames } : {}) };
}

/** 도식 꼴의 상자 글 차례(위 → 아래, 왼쪽 → 오른쪽) — 학습 보기·요약용 */
export function diagramOutline(spec, { max = 60 } = {}) {
  const pos = (at) => /^r(\d+)c(\d+)/.exec(at).slice(1).map(Number);
  return spec.boxes.filter((b) => String(b.text || '').trim()).map((b) => ({ b, p: pos(b.at) })).sort((x, y) => x.p[0] - y.p[0] || x.p[1] - y.p[1])
    .map(({ b }) => { const t = String(b.text).replace(/\s+/gu, ' ').trim(); return [...t].length > max ? `${[...t].slice(0, max - 1).join('')}…` : t; });
}

const RANGE = /^r(\d{1,3})c(\d{1,2})(?::r(\d{1,3})c(\d{1,2}))?$/u;
const lineOk = (v, where) => {
  const s = String(v ?? '').trim();
  if (/^NONE$/iu.test(s)) return 'NONE';
  const m = /^([A-Z_]+)\s+(\d+(?:\.\d+)?)(?:\s+(#[0-9a-fA-F]{6}))?$/u.exec(s);
  if (!m) fail(`${where}: 선은 'SOLID 0.12 #000000' 꼴(종류 굵기mm 색) 또는 'NONE' 입니다(받은 ${quote(s)})`);
  return `${m[1]} ${r2(m[2])} ${(m[3] || '#000000').toUpperCase()}`;
};

/**
 * 도식 꼴 → 새 표 op 의 칸 글·병합·고정 꼴. 맞닿은 변은 한 값으로(상자 변이 먼저, 다음 연결선, 나머지는 선 없음).
 * 오류는 TABLE_DIAGRAM — 자리(boxes[i]·lines[j])와 받은 값을 싣는다
 */
export function diagramTable(spec, { where = 'diagram' } = {}) {
  if (!spec || typeof spec !== 'object') fail(`${where}: {cols_mm, rows_mm, boxes, lines?} 꼴이 필요합니다`);
  const colsMm = spec.cols_mm, rowsMm = spec.rows_mm;
  // [hwpx-cowork] 2026-12-14 검증 지적 — 칸 너비·줄 높이 위 한도(고정 꼴 look 의 한도와 같게: 칸 600mm·줄 300mm), 숫자만
  if (!Array.isArray(colsMm) || !colsMm.length || colsMm.some((w) => typeof w !== 'number' || !(w > 0) || w > 600)) fail(`${where}.cols_mm: 칸마다 너비(mm, 0보다 크고 600 이하) 배열이 필요합니다(받은 ${quote(JSON.stringify(colsMm ?? null))})`);
  if (!Array.isArray(rowsMm) || !rowsMm.length || rowsMm.some((h) => typeof h !== 'number' || !(h >= 0) || h > 300)) fail(`${where}.rows_mm: 줄마다 높이(mm, 0~300 — 최소 높이, 글이 많으면 늘어난다) 배열이 필요합니다(받은 ${quote(JSON.stringify(rowsMm ?? null))})`);
  const R = rowsMm.length, C = colsMm.length;
  if (R > DIAGRAM_LIMITS.rows || C > DIAGRAM_LIMITS.cols) fail(`${where}: 도식 격자는 ${DIAGRAM_LIMITS.rows}줄 × ${DIAGRAM_LIMITS.cols}칸까지입니다(받은 ${R}×${C})`);
  for (const k of ['boxes', 'lines', 'frames']) if (spec[k] != null && !Array.isArray(spec[k])) fail(`${where}.${k}: 배열이 필요합니다(받은 ${quote(JSON.stringify(spec[k]))})`);
  if (spec.width_mm != null && !(typeof spec.width_mm === 'number' && spec.width_mm > 0 && spec.width_mm <= 600)) fail(`${where}.width_mm: 표 폭(mm, 0보다 크고 600 이하)입니다(받은 ${quote(JSON.stringify(spec.width_mm))})`);
  const boxes = Array.isArray(spec.boxes) ? spec.boxes : [];
  const lines = Array.isArray(spec.lines) ? spec.lines : [];
  if (!boxes.length) fail(`${where}.boxes: 상자가 하나 이상 필요합니다`);
  if (boxes.length > DIAGRAM_LIMITS.boxes || lines.length > DIAGRAM_LIMITS.lines) fail(`${where}: 상자 ${DIAGRAM_LIMITS.boxes}개·연결선 ${DIAGRAM_LIMITS.lines}개까지입니다(받은 ${boxes.length}·${lines.length})`);
  const base = spec.line != null ? lineOk(spec.line, `${where}.line`) : DEFAULT_LINE;
  const owner = Array.from({ length: R }, () => new Array(C).fill(-1));
  const parsed = boxes.map((b, i) => {
    const w = `${where}.boxes[${i}]`;
    const m = RANGE.exec(String(b?.at ?? ''));
    if (!m) fail(`${w}.at: 'r0c0' 또는 'r0c0:r1c3' 꼴입니다(받은 ${quote(String(b?.at ?? ''))})`);
    const r0 = +m[1], c0 = +m[2], r1 = m[3] != null ? +m[3] : r0, c1 = m[4] != null ? +m[4] : c0;
    if (r1 < r0 || c1 < c0) fail(`${w}.at ${b.at}: 범위가 거꾸로입니다(왼쪽 위 → 오른쪽 아래)`);
    if (r1 >= R || c1 >= C) fail(`${w}.at ${b.at}: 격자 밖입니다(격자 ${R}줄 × ${C}칸 — 0부터 r${R - 1}c${C - 1} 까지)`);
    for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) {
      if (owner[r][c] >= 0) fail(`${w}.at ${b.at}: boxes[${owner[r][c]}] ${boxes[owner[r][c]].at} 와 칸 r${r}c${c} 에서 겹칩니다 — 상자는 겹치지 않게`);
      owner[r][c] = i;
    }
    if (b.text != null && typeof b.text !== 'string' && typeof b.text !== 'number') fail(`${w}.text: 글(문자열)입니다 — 칸 안 문단은 \\n, 문단 안 줄바꿈은 ⏎ 로(받은 ${quote(JSON.stringify(b.text))})`);
    if (b.style != null && typeof b.style !== 'string') fail(`${w}.style: 스타일 이름(문자열)입니다(받은 ${quote(JSON.stringify(b.style))})`);
    for (const k of ['char', 'paragraph', 'lines']) if (b[k] != null && (typeof b[k] !== 'object' || Array.isArray(b[k]))) fail(`${w}.${k}: {…} 꼴입니다(받은 ${quote(JSON.stringify(b[k]))})`);
    const text = String(b.text ?? '');
    if ([...text].length > DIAGRAM_LIMITS.text) fail(`${w}.text: ${DIAGRAM_LIMITS.text}자까지입니다(받은 ${[...text].length}자)`);
    const one = b.line != null ? lineOk(b.line, `${w}.line`) : base;
    const sides = Object.fromEntries(SIDES.map((s) => [s, b.lines?.[s] != null ? lineOk(b.lines[s], `${w}.lines.${s}`) : one]));
    if (b.lines && typeof b.lines === 'object') for (const k of Object.keys(b.lines)) if (!SIDES.includes(k)) fail(`${w}.lines: 변 이름은 top·bottom·left·right 입니다(받은 ${quote(k)})`);
    return { i, r0, c0, r1, c1, text, sides, b };
  });
  // 칸 경계 토막의 선: 가로 h[y][k](y = 0..R), 세로 v[x][k](x = 0..C)
  const h = Array.from({ length: R + 1 }, () => new Array(C).fill(null));
  const v = Array.from({ length: C + 1 }, () => new Array(R).fill(null));
  for (const [j, l] of lines.entries()) {
    const w = `${where}.lines[${j}]`;
    const line = l?.line != null ? lineOk(l.line, `${w}.line`) : base;
    const span = (arr, n, name) => {
      if (!Array.isArray(arr) || arr.length !== 2 || !arr.every((x) => Number.isInteger(x))) fail(`${w}.${name}: [첫, 끝] 번호 둘입니다(받은 ${quote(JSON.stringify(arr ?? null))})`);
      const [a, b] = arr[0] <= arr[1] ? arr : [arr[1], arr[0]];
      if (a < 0 || b >= n) fail(`${w}.${name} [${arr}]: 0~${n - 1} 안이어야 합니다`);
      return [a, b];
    };
    if (l?.h != null && l?.v != null) fail(`${w}: h(가로선)와 v(세로선) 가운데 하나만 줍니다 — 둘이면 연결선을 둘로(받은 ${quote(JSON.stringify(l))})`);
    if (Number.isInteger(l?.h)) {
      if (l.h < 0 || l.h > R) fail(`${w}.h ${l.h}: 가로 경계는 0(맨 위)~${R}(맨 아래)입니다`);
      const [a, b] = span(l.cols, C, 'cols');
      for (let k = a; k <= b; k++) {
        const up = l.h > 0 ? owner[l.h - 1][k] : -1; const dn = l.h < R ? owner[l.h][k] : -1;
        if (up >= 0 && up === dn) fail(`${w}: 가로선 h ${l.h} 가 칸 ${k} 에서 상자 boxes[${up}] ${boxes[up].at} 안을 지납니다 — 연결선은 상자 밖 칸 경계에`);
        h[l.h][k] = line;
      }
    } else if (Number.isInteger(l?.v)) {
      if (l.v < 0 || l.v > C) fail(`${w}.v ${l.v}: 세로 경계는 0(맨 왼쪽)~${C}(맨 오른쪽)입니다`);
      const [a, b] = span(l.rows, R, 'rows');
      for (let k = a; k <= b; k++) {
        const lf = l.v > 0 ? owner[k][l.v - 1] : -1; const rt = l.v < C ? owner[k][l.v] : -1;
        if (lf >= 0 && lf === rt) fail(`${w}: 세로선 v ${l.v} 가 줄 ${k} 에서 상자 boxes[${lf}] ${boxes[lf].at} 안을 지납니다 — 연결선은 상자 밖 칸 경계에`);
        v[l.v][k] = line;
      }
    } else fail(`${w}: {h: 가로 경계 번호, cols:[첫 칸, 끝 칸]} 또는 {v: 세로 경계 번호, rows:[첫 줄, 끝 줄]} 꼴입니다(받은 ${quote(JSON.stringify(l ?? null))})`);
  }
  // 상자 변이 먼저(두 상자가 맞닿으면 선이 있는 쪽)
  const put = (arr, a, k, val) => { const cur = arr[a][k]; arr[a][k] = cur == null || cur === 'NONE' ? val : val === 'NONE' ? cur : val; };
  for (const p of parsed) {
    for (let k = p.c0; k <= p.c1; k++) { put(h, p.r0, k, p.sides.top); put(h, p.r1 + 1, k, p.sides.bottom); }
    for (let k = p.r0; k <= p.r1; k++) { put(v, p.c0, k, p.sides.left); put(v, p.c1 + 1, k, p.sides.right); }
  }
  // 틀: 칸 범위를 두른 선(상자 변보다 나중 — 한/글 칸 묶음 테두리처럼 덮는다). 상자 안을 지나는 토막은 그리지 않는다
  const frames = Array.isArray(spec.frames) ? spec.frames : [];
  if (frames.length > 100) fail(`${where}.frames: 100개까지입니다(받은 ${frames.length})`);
  for (const [j, f] of frames.entries()) {
    const w = `${where}.frames[${j}]`;
    const m = RANGE.exec(String(f?.at ?? ''));
    if (!m) fail(`${w}.at: 'r0c0:r3c5' 꼴입니다(받은 ${quote(String(f?.at ?? ''))})`);
    const r0 = +m[1], c0 = +m[2], r1 = m[3] != null ? +m[3] : r0, c1 = m[4] != null ? +m[4] : c0;
    if (r1 < r0 || c1 < c0 || r1 >= R || c1 >= C) fail(`${w}.at ${f.at}: 격자 ${R}줄 × ${C}칸 안의 왼쪽 위 → 오른쪽 아래 범위여야 합니다`);
    const one = f.line != null ? lineOk(f.line, `${w}.line`) : base;
    const sd = Object.fromEntries(SIDES.map((s) => [s, f.lines?.[s] != null ? lineOk(f.lines[s], `${w}.lines.${s}`) : one]));
    const inside = (a, b) => a >= 0 && a === b;
    const set = (arr, a, k, val, x, y) => { if (val !== 'NONE' && !inside(x, y)) arr[a][k] = val; };
    for (let k = c0; k <= c1; k++) {
      set(h, r0, k, sd.top, r0 > 0 ? owner[r0 - 1][k] : -1, owner[r0][k]);
      set(h, r1 + 1, k, sd.bottom, owner[r1][k], r1 + 1 < R ? owner[r1 + 1][k] : -1);
    }
    for (let k = r0; k <= r1; k++) {
      set(v, c0, k, sd.left, c0 > 0 ? owner[k][c0 - 1] : -1, owner[k][c0]);
      set(v, c1 + 1, k, sd.right, owner[k][c1], c1 + 1 < C ? owner[k][c1 + 1] : -1);
    }
  }
  const at = (arr, a, k) => arr[a][k] || 'NONE';
  const cells = Array.from({ length: R }, () => new Array(C).fill(null));
  const rows = Array.from({ length: R }, () => new Array(C).fill(''));
  const merges = [];
  for (const p of parsed) {
    const b = p.b;
    // 상자 변 = 그 변 토막 가운데 첫 값(상자 변이 넣은 값 — 맞닿은 상자가 선을 줬으면 그 선)
    const lines = { top: at(h, p.r0, p.c0), bottom: at(h, p.r1 + 1, p.c0), left: at(v, p.c0, p.r0), right: at(v, p.c1 + 1, p.r0) };
    const para = b.paragraph && typeof b.paragraph === 'object' ? Object.fromEntries(['indentPt', 'leftMarginPt', 'rightMarginPt', 'spaceBeforePt', 'spaceAfterPt', 'lineSpacing'].filter((k) => b.paragraph[k] != null).map((k) => [k, b.paragraph[k]])) : {};
    const look = { lines, valign: ['TOP', 'CENTER', 'BOTTOM'].includes(b.valign) ? b.valign : 'CENTER', paragraph: { ...para, align: ['LEFT', 'RIGHT', 'CENTER', 'JUSTIFY', 'DISTRIBUTE'].includes(b.align) ? b.align : 'CENTER' } };
    if (b.fill != null && b.fill !== 'none') look.fill = b.fill;
    if (b.style) look.style = String(b.style);
    if (b.char && typeof b.char === 'object') look.char = b.char;
    if (b.padding_mm) look.padding_mm = b.padding_mm;
    cells[p.r0][p.c0] = look;
    rows[p.r0][p.c0] = p.text;
    if (p.r1 > p.r0 || p.c1 > p.c0) merges.push(`r${p.r0}c${p.c0}:r${p.r1}c${p.c1}`);
  }
  // 빈 자리 칸: 네 변 = 경계 토막 값(선 없음이 기본). 글이 없으니 작은 글자로 — 낮은 연결 줄이 글 높이 때문에 커지지 않게
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    if (owner[r][c] >= 0) continue;
    cells[r][c] = { lines: { top: at(h, r, c), bottom: at(h, r + 1, c), left: at(v, c, r), right: at(v, c + 1, r) }, char: { sizePt: 4 }, padding_mm: { left: 0, right: 0, top: 0, bottom: 0 } };
  }
  const look = { kind: 'fixed', rows: R, cols: C, col_widths_mm: colsMm.map(Number), row_heights_mm: rowsMm.map(Number), merges, cells, header_rows: 0 };
  if (spec.width_mm != null && Number(spec.width_mm) > 0) look.width_mm = Number(spec.width_mm);
  // owners = 상자 칸(왼쪽 위) → 상자 번호(look 검사 오류를 boxes[i] 자리로 옮길 때)
  return { rows, merges, look, size: `${R}×${C}`, boxes: parsed.length, lines: lines.length, owners: Object.fromEntries(parsed.map((p) => [`${p.r0},${p.c0}`, p.i])) };
}

/**
 * [hwpx-cowork] 2026-12-15 사용자 지시 '빈 줄에 대해서 추가' — 상자 없는 빈 줄(위아래 상자를 띄우는 간격)을 사실로.
 *   운영 실험(mxn86f3a188c5b r5 다시 하기 — Claude Code·Codex 모두): 민간단체 두 줄을 지우며 그 위 2.5mm 빈 줄을 남겨, 가려져 있던 ▼ 칸 윗선이
 *   따로 한 줄로 보였다. 보기가 줄 높이 목록만 주어 어느 줄이 간격인지 몰랐다 — 빈 줄의 자리·높이·위아래 상자를 한 줄씩 준다(이어진 빈 줄은 한 덩이).
 *   연결선이 지나는 빈 줄은 그 사실도(간격만이 아니다)
 */
export function diagramGaps(spec) {
  const R = Array.isArray(spec?.rows_mm) ? spec.rows_mm.length : 0;
  if (!R) return [];
  const boxes = (Array.isArray(spec.boxes) ? spec.boxes : []).map((b) => {
    const m = RANGE.exec(String(b?.at || '')); if (!m) return null;
    const r0 = Number(m[1]), c0 = Number(m[2]);
    return { b, r0, c0, r1: m[3] != null ? Number(m[3]) : r0 };
  }).filter(Boolean);
  const used = new Array(R).fill(false);
  for (const x of boxes) for (let r = x.r0; r <= Math.min(x.r1, R - 1); r++) used[r] = true;
  const name = (b) => { const t = String(b.text || '').replace(/\s+/gu, ' ').trim(); return t ? `「${[...t].length > 14 ? `${[...t].slice(0, 13).join('')}…` : t}」` : b.at; };
  const near = (pick) => { const xs = boxes.filter(pick).sort((a, b) => a.c0 - b.c0); return xs.slice(0, 3).map((x) => name(x.b)).join('·') + (xs.length > 3 ? ` 외 ${xs.length - 3}` : ''); };
  const out = [];
  for (let r = 0; r < R; r++) {
    if (used[r]) continue;
    let e = r; while (e + 1 < R && !used[e + 1]) e++;
    const mm = r2(spec.rows_mm.slice(r, e + 1).reduce((a, h) => a + (Number(h) || 0), 0));
    const above = near((x) => x.r1 === r - 1), below = near((x) => x.r0 === e + 1);
    const C = Array.isArray(spec.cols_mm) ? spec.cols_mm.length : 0;
    // 표 바깥 세로 변(v = 0·C)은 표 둘레라 연결선으로 세지 않는다
    const crossing = (Array.isArray(spec.lines) ? spec.lines : []).some((l) => l && l.v != null && Number(l.v) > 0 && Number(l.v) < C && Array.isArray(l.rows) && Number(l.rows[0]) <= e && Number(l.rows[1]) >= r);
    out.push(`${r === e ? `r${r}` : `r${r}~r${e}`} ${mm}mm 빈 줄 — 위 ${above || '표 맨 위'}, 아래 ${below || '표 맨 아래'}${crossing ? ' · 세로 연결선이 지난다' : ''}`);
    r = e;
  }
  return out;
}

/** 도식 꼴 요약 한 줄(영수증·보기) */
export function diagramSummary(spec) {
  const R = spec.rows_mm?.length || 0, C = spec.cols_mm?.length || 0;
  const arrows = (spec.boxes || []).filter((b) => ARROW_ONLY.test(String(b.text || '')) && String(b.text || '').trim()).length;
  return `격자 ${R}×${C} · 상자 ${(spec.boxes || []).length - arrows}${arrows ? ` · 화살표 ${arrows}` : ''}${spec.lines?.length ? ` · 연결선 ${spec.lines.length}` : ''}${spec.frames?.length ? ` · 틀 ${spec.frames.length}` : ''}`;
}

export { someOf };
