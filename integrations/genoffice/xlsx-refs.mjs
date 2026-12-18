// [hwpx-cowork] XLSX 칸 참조 추적 — '이 숫자는 어디서 오나(선행 참조)·이 칸을 쓰는 곳(종속 참조)'을
// Excel 의 [선행 참조 추적]·[종속 참조 추적]처럼 시트를 넘어 찾는다(2026-12-03).
// GenOffice 에는 이 도구가 없고(sheet_links 는 바깥 통합 문서 연결), sheet_read 는 500×100 칸까지라 .xlsx 를 직접 읽는다:
// 작은 파트(workbook·rels·표)는 xmldom, 큰 파트(시트 칸·공유 문자열)는 정규식 훑기(수식 10만 개도 1초 안팎).
//  - 수식 참조 읽기는 Excel 수식 해석기 전체가 아니라 '참조'만 맞게 읽는다: A1·범위·열/행 전체·$·시트 이름(따옴표·'')·
//    3-D(Sheet1:Sheet3!A1)·정의된 이름(시트 범위 이름 포함)·표 구조 참조(Table1[열])·바깥 통합 문서([1]Sheet!A1 — 따라가지 않음)·
//    INDIRECT·OFFSET(실행 때 정해지는 참조 — 'dynamic'). 문자열 글·함수 이름(LOG10·ATAN2)·배열 상수는 참조가 아니다.
//  - 공유 수식(t="shared")은 주인 칸 수식의 상대 참조를 칸 차이만큼 옮겨 펼친다($ 부분은 그대로 — OOXML 18.3.1.40,
//    GenOffice xlsx-sidecar shared_formulas.rs 와 같은 규칙: 시트 밖으로 밀리면 #REF!). 배열 수식(t="array")은 ref 범위 전체의
//    수식, 데이터 표(t="dataTable")는 추적하지 않는다(알림만).
//  - 종속 참조는 부를 때마다 통합 문서 전체의 역색인을 한 번 만든다(같은 파일·같은 mtime 이면 잠시 기억 — 아래 CACHE).
//    범위 참조는 열마다 묶어(폭 32열 이하) 칸이 든 범위를 찾는다 — C1:C100 을 쓰는 수식은 C50 의 종속 참조.
//  - 조건부 서식·데이터 유효성·차트·피벗이 쓰는 칸은 세지 않는다(칸 수식만).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

const posix = path.posix;
const MAX_ROW = 1048576;
const MAX_COL = 16384;
const KEYS = MAX_ROW * MAX_COL; // 2^34 — 칸 열쇠 공간. 수식 id = 시트 번호 × KEYS + 칸 열쇠
const WIDE = 32; // 이보다 넓은 범위 참조는 열 묶음 대신 '넓은 범위' 목록에
const VALUE_CHARS = 200;
const FORMULA_CHARS = 300;
const SAMPLE = 3;

const keyOf = (r, c) => (r - 1) * MAX_COL + (c - 1);
const rowOf = (k) => Math.floor(k / MAX_COL) + 1;
const colOf = (k) => (k % MAX_COL) + 1;
const problem = (code, message) => Object.assign(new Error(message), { code });
const clip = (s, n) => (s.length > n ? s.slice(0, n) + '…' : s);

export function colNum(letters) {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}
export function colName(n) {
  let s = '';
  while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s;
}

// ───────────────────────── 수식 참조 읽기 ─────────────────────────

const WORD = /[$\p{L}\p{N}_.\\?]+/uy; // 이름·칸 주소·시트 이름(따옴표 없는) 한 낱말
const WORD_START = /[$\p{L}_\\]/u;
const NUMBER = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
const ROWS = /(\$?)(\d+):(\$?)(\d+)/y;
const EXT = /\[(\d+)\]/y;
const ERRORS = /#(?:REF!|NULL!|DIV\/0!|VALUE!|NAME\?|NUM!|N\/A|GETTING_DATA|SPILL!|CALC!|FIELD!|BLOCKED!|CONNECT!|BUSY!|UNKNOWN!|EXTERNAL!|PYTHON!)/iy;
const CELL = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})$/;
const COL = /^(\$?)([A-Za-z]{1,3})$/;
const ROW = /^(\$?)(\d{1,7})$/;
const DYNAMIC = new Set(['INDIRECT', 'OFFSET']);
const fnName = (w) => w.toUpperCase().replace(/^(?:_XLFN\.|_XLWS\.|_XLL\.)+/, '');

function cellPoint(w) {
  const m = CELL.exec(w);
  if (!m) return null;
  const col = colNum(m[2]), row = Number(m[4]);
  if (col > MAX_COL || row < 1 || row > MAX_ROW) return null;
  return { col, colAbs: !!m[1], row, rowAbs: !!m[3] };
}
function colPoint(w) {
  const m = COL.exec(w);
  if (!m) return null;
  const col = colNum(m[2]);
  return col <= MAX_COL ? { col, colAbs: !!m[1] } : null;
}
function rowPoint(w) {
  const m = ROW.exec(w);
  if (!m) return null;
  const row = Number(m[2]);
  return row >= 1 && row <= MAX_ROW ? { row, rowAbs: !!m[1] } : null;
}
/** 한 낱말(또는 'a:b')이 칸·범위·열 전체·행 전체면 그 꼴 */
function areaOf(w, w2) {
  if (w2 === undefined) { const p = cellPoint(w); return p && { a: p }; }
  const p = cellPoint(w), q = cellPoint(w2);
  if (p && q) return { a: p, b: q };
  const c1 = colPoint(w), c2 = colPoint(w2);
  if (c1 && c2) return { a: c1, b: c2, whole: 'cols' };
  const r1 = rowPoint(w), r2 = rowPoint(w2);
  if (r1 && r2) return { a: r1, b: r2, whole: 'rows' };
  return null;
}

/** 따옴표 글(" 또는 ')의 끝 다음 자리 — 겹 따옴표("" '')는 글 안의 따옴표 */
function skipQuoted(f, i, q) {
  for (let j = i + 1; j < f.length; j++) {
    if (f[j] !== q) continue;
    if (f[j + 1] === q) { j++; continue; }
    return j + 1;
  }
  return f.length;
}
/** 배열 상수 {1,2;"a",3} 의 끝 다음 자리 */
function skipArray(f, i) {
  for (let j = i + 1; j < f.length; j++) {
    if (f[j] === '"') { j = skipQuoted(f, j, '"') - 1; continue; }
    if (f[j] === '}') return j + 1;
  }
  return f.length;
}
/** 표 구조 참조의 [ … ] 끝 다음 자리 — 겹 괄호와 ' 이스케이프('[ '] '# '') */
function bracketEnd(f, i) {
  let depth = 0;
  for (let j = i; j < f.length; j++) {
    const ch = f[j];
    if (ch === "'") { j++; continue; }
    if (ch === '[') depth++;
    else if (ch === ']' && --depth === 0) return j + 1;
  }
  return f.length;
}
/** 함수 호출 ( … ) 의 끝 다음 자리 */
function parenEnd(f, open) {
  let depth = 0;
  for (let j = open; j < f.length; j++) {
    const ch = f[j];
    if (ch === '"' || ch === "'") { j = skipQuoted(f, j, ch) - 1; continue; }
    if (ch === '{') { j = skipArray(f, j) - 1; continue; }
    if (ch === '[') { j = bracketEnd(f, j) - 1; continue; }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return j + 1;
  }
  return f.length;
}
/** 따옴표 시트 머리 안쪽: '[1]Sheet', 'Sheet1:Sheet3', 'C:\dir\[Book.xlsx]Sheet' */
function prefixOf(inner) {
  let book, rest = inner;
  const m = /^(.*)\[([^\]]*)\](.*)$/s.exec(inner);
  if (m) { book = m[2] === '0' ? undefined : m[2]; rest = m[3]; }
  const colon = rest.indexOf(':'); // 시트 이름에는 : 가 들어갈 수 없다
  const pre = colon >= 0 ? { sheet1: rest.slice(0, colon), sheet2: rest.slice(colon + 1) } : { sheet1: rest };
  if (book !== undefined) pre.book = book;
  if (pre.sheet1 === '') delete pre.sheet1;
  return pre;
}

/** '!' 뒤의 참조 몸 — 칸·범위·열/행·이름·#REF! */
function readBody(f, j, pre, start, toks) {
  if (f[j] === '#') {
    ERRORS.lastIndex = j;
    const m = ERRORS.exec(f);
    if (!m) return j + 1;
    if (/^#REF!$/i.test(m[0])) toks.push({ type: 'error', ...pre, start, end: j + m[0].length });
    return j + m[0].length;
  }
  WORD.lastIndex = j;
  const m = WORD.exec(f);
  if (!m) return j;
  const w = m[0], k = j + w.length;
  if (f[k] === ':') {
    WORD.lastIndex = k + 1;
    const m2 = WORD.exec(f);
    const area = m2 && areaOf(w, m2[0]);
    if (area) {
      const end = k + 1 + m2[0].length;
      toks.push({ type: 'ref', ...area, ...pre, start, end, aStart: j, aEnd: end });
      return end;
    }
  }
  const area = areaOf(w);
  if (area) { toks.push({ type: 'ref', ...area, ...pre, start, end: k, aStart: j, aEnd: k }); return k; }
  if (f[k] === '(') return k; // 바깥 통합 문서의 사용자 함수 [1]!Func( — 참조 아님
  toks.push({ type: 'name', name: w, ...pre, start, end: k });
  return k;
}

/**
 * 수식 글에서 참조 낱말을 찾는다(자리 포함 — 공유 수식 펼치기가 칸 주소 부분만 바꿔 쓴다).
 * type: ref(a, b?, whole?, sheet1?, sheet2?, book?) · name(name, sheet1?, book?) · table(table, spec) · error(#REF!) · call(name, fn, dynamic?)
 */
export function scanFormula(f) {
  const toks = [];
  const n = f.length;
  let i = 0;
  while (i < n) {
    const ch = f[i];
    if (ch === '"') { i = skipQuoted(f, i, '"'); continue; }
    if (ch === '{') { i = skipArray(f, i); continue; }
    if (ch === '#') {
      ERRORS.lastIndex = i;
      const m = ERRORS.exec(f);
      if (!m) { i++; continue; } // A1# (넘친 범위 연산자)
      if (/^#REF!$/i.test(m[0])) toks.push({ type: 'error', start: i, end: i + m[0].length });
      i += m[0].length;
      continue;
    }
    if (ch === "'") {
      const end = skipQuoted(f, i, "'");
      if (f[end] === '!') i = readBody(f, end + 1, prefixOf(f.slice(i + 1, end - 1).replace(/''/g, "'")), i, toks);
      else i = end;
      continue;
    }
    if (ch === '[') {
      EXT.lastIndex = i;
      const m = EXT.exec(f);
      if (m) { // 바깥 통합 문서 [1]Sheet1!A1 · [1]!Name · [0]!Name(이 통합 문서)
        const pre = m[1] === '0' ? {} : { book: m[1] };
        let j = i + m[0].length;
        if (f[j] === '!') { i = readBody(f, j + 1, pre, i, toks); continue; }
        WORD.lastIndex = j;
        const w = WORD.exec(f);
        if (!w) { i = j; continue; }
        let k = j + w[0].length;
        pre.sheet1 = w[0];
        if (f[k] === ':') {
          WORD.lastIndex = k + 1;
          const w2 = WORD.exec(f);
          if (w2 && f[k + 1 + w2[0].length] === '!') { pre.sheet2 = w2[0]; k += 1 + w2[0].length; }
        }
        if (f[k] === '!') { i = readBody(f, k + 1, pre, i, toks); continue; }
        toks.push({ type: 'name', name: w[0], ...(pre.book && { book: pre.book }), start: i, end: k });
        i = k;
        continue;
      }
      const end = bracketEnd(f, i); // 표 이름 없는 구조 참조 [@열] — 그 칸이 든 표
      toks.push({ type: 'table', table: '', spec: f.slice(i + 1, end - 1), start: i, end });
      i = end;
      continue;
    }
    if ((ch >= '0' && ch <= '9') || (ch === '.' && f[i + 1] >= '0' && f[i + 1] <= '9')) {
      ROWS.lastIndex = i;
      const r = ROWS.exec(f);
      if (r && !WORD_START.test(f[i + r[0].length] || '')) {
        const area = areaOf(r[1] + r[2], r[3] + r[4]);
        if (area) toks.push({ type: 'ref', ...area, start: i, end: i + r[0].length, aStart: i, aEnd: i + r[0].length });
        i += r[0].length;
        continue;
      }
      NUMBER.lastIndex = i;
      const m = NUMBER.exec(f);
      i += m ? m[0].length : 1;
      continue;
    }
    if (WORD_START.test(ch)) {
      WORD.lastIndex = i;
      const w = WORD.exec(f)[0];
      const j = i + w.length;
      const next = f[j];
      if (next === '(') {
        const fn = fnName(w);
        const tok = { type: 'call', name: w, fn, start: i, end: j };
        if (DYNAMIC.has(fn)) { tok.dynamic = true; tok.end = parenEnd(f, j); }
        toks.push(tok);
        i = j; // 인수 안의 참조도 읽는다
        continue;
      }
      if (next === '!') { i = readBody(f, j + 1, { sheet1: w }, i, toks); continue; }
      if (next === '[') {
        const end = bracketEnd(f, j);
        toks.push({ type: 'table', table: w, spec: f.slice(j + 1, end - 1), start: i, end });
        i = end;
        continue;
      }
      if (next === ':') {
        WORD.lastIndex = j + 1;
        const m2 = WORD.exec(f);
        if (m2) {
          const k = j + 1 + m2[0].length;
          if (f[k] === '!') { i = readBody(f, k + 1, { sheet1: w, sheet2: m2[0] }, i, toks); continue; }
          const area = areaOf(w, m2[0]);
          if (area) { toks.push({ type: 'ref', ...area, start: i, end: k, aStart: i, aEnd: k }); i = k; continue; }
        }
      }
      const area = areaOf(w);
      if (area) toks.push({ type: 'ref', ...area, start: i, end: j, aStart: i, aEnd: j });
      else if (!/^(?:TRUE|FALSE)$/i.test(w) && !/^_xlpm\./i.test(w) && w[0] !== '$') toks.push({ type: 'name', name: w, start: i, end: j });
      i = j;
      continue;
    }
    i++;
  }
  return toks;
}

/** 참조 낱말의 사각형(1부터, r1≤r2·c1≤c2) */
function rectOf(t) {
  if (t.whole === 'cols') return { r1: 1, c1: Math.min(t.a.col, t.b.col), r2: MAX_ROW, c2: Math.max(t.a.col, t.b.col) };
  if (t.whole === 'rows') return { r1: Math.min(t.a.row, t.b.row), c1: 1, r2: Math.max(t.a.row, t.b.row), c2: MAX_COL };
  const b = t.b || t.a;
  return { r1: Math.min(t.a.row, b.row), c1: Math.min(t.a.col, b.col), r2: Math.max(t.a.row, b.row), c2: Math.max(t.a.col, b.col) };
}
function areaText({ r1, c1, r2, c2 }) {
  if (r1 === 1 && r2 === MAX_ROW) return colName(c1) + ':' + colName(c2);
  if (c1 === 1 && c2 === MAX_COL) return r1 + ':' + r2;
  const a = colName(c1) + r1;
  return r1 === r2 && c1 === c2 ? a : a + ':' + colName(c2) + r2;
}

/**
 * 수식의 참조 목록(시험·확인용). 이름·표는 풀지 않고 그대로 돌려준다(풀기는 traceCells 가 통합 문서를 읽고 한다).
 * kind: cell · range(whole: 'cols'|'rows' 이면 열·행 전체) · name · table · external · dynamic · error
 */
export function parseRefs(formula, { sheet } = {}) {
  const f = String(formula ?? '').replace(/^\s*=/, '');
  const out = [];
  for (const t of scanFormula(f)) {
    const text = f.slice(t.start, t.end);
    if (t.type === 'ref') {
      const rect = rectOf(t);
      const single = rect.r1 === rect.r2 && rect.c1 === rect.c2 && !t.whole;
      const r = { kind: t.book ? 'external' : single ? 'cell' : 'range', text, sheet: t.book ? t.sheet1 : t.sheet1 ?? sheet };
      if (t.sheet2) r.sheetEnd = t.sheet2;
      if (t.book) r.book = t.book;
      Object.assign(r, { ref: areaText(rect), ...rect });
      if (t.whole) r.whole = t.whole;
      out.push(r);
    } else if (t.type === 'name') {
      const r = { kind: t.book ? 'external' : 'name', text, name: t.name };
      if (t.sheet1) r.sheet = t.sheet1;
      if (t.book) r.book = t.book;
      out.push(r);
    } else if (t.type === 'table') out.push({ kind: 'table', text, table: t.table, spec: t.spec });
    else if (t.type === 'error') out.push({ kind: 'error', text });
    else if (t.type === 'call' && t.dynamic) out.push({ kind: 'dynamic', fn: t.fn, text });
  }
  return out;
}

// ───────────────────────── 상대 참조 옮기기 ─────────────────────────

function shiftAxis(v, abs, d, max, wrap) {
  if (v === undefined || abs || !d) return v;
  const x = v + d;
  if (wrap) return ((((x - 1) % max) + max) % max) + 1;
  return x < 1 || x > max ? null : x;
}
function shiftPoint(p, dr, dc, wrap) {
  if (!p) return p;
  const col = shiftAxis(p.col, p.colAbs, dc, MAX_COL, wrap);
  const row = shiftAxis(p.row, p.rowAbs, dr, MAX_ROW, wrap);
  if (col === null || row === null) return null;
  return { ...p, col, row };
}
/** 참조 낱말의 상대 부분을 (dr, dc)만큼 옮긴 사본 — 시트 밖이면 #REF!(wrap 이면 Excel 처럼 감아 돎 — 이름 정의용) */
function shiftTok(t, dr, dc, wrap) {
  if (t.type !== 'ref' || (!dr && !dc)) return t;
  const a = shiftPoint(t.a, dr, dc, wrap), b = t.b ? shiftPoint(t.b, dr, dc, wrap) : undefined;
  if (!a || b === null) return { type: 'error', start: t.start, end: t.end, shifted: true };
  return { ...t, a, b };
}
const pointSrc = (p) => (p.col !== undefined ? (p.colAbs ? '$' : '') + colName(p.col) : '') + (p.row !== undefined ? (p.rowAbs ? '$' : '') + p.row : '');
const areaSrc = (t) => pointSrc(t.a) + (t.b ? ':' + pointSrc(t.b) : '');
const hasRelative = (t) => t.type === 'ref' && [t.a, t.b].some((p) => p && ((p.col !== undefined && !p.colAbs) || (p.row !== undefined && !p.rowAbs)));

/** 공유 수식 따름 칸의 수식 글 — 주인 수식의 상대 참조를 칸 차이만큼 옮김 */
export function translateFormula(f, dr, dc) {
  if (!dr && !dc) return f;
  let out = '', pos = 0;
  for (const t of scanFormula(f)) {
    if (t.type !== 'ref') continue;
    const s = shiftTok(t, dr, dc, false);
    out += f.slice(pos, t.aStart) + (s.type === 'ref' ? areaSrc(s) : '#REF!');
    pos = t.aEnd;
  }
  return out + f.slice(pos);
}

// ───────────────────────── XML 읽기 ─────────────────────────

const children = (el, name) => Array.from(el?.getElementsByTagNameNS('*', name) || []);
const first = (el, name) => el?.getElementsByTagNameNS('*', name).item(0);
const attr = (el, name) => el?.getAttribute(name) || '';
const relId = (el) => Array.from(el?.attributes || []).find((a) => a.localName === 'id' && a.namespaceURI?.endsWith('/relationships'))?.value || attr(el, 'r:id');
const relsPart = (part) => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
function targetPart(zip, part, target) {
  const name = posix.resolve('/', posix.dirname(part), target).slice(1);
  if (!name.includes('%') || zip.file(name)) return name;
  try { return decodeURI(name); } catch { return name; }
}
async function xmlDoc(zip, part) {
  const entry = zip.file(part);
  if (!entry) return null;
  return new DOMParser({ onError: () => {} }).parseFromString(await entry.async('string'), 'application/xml');
}
async function rels(zip, part) {
  const doc = await xmlDoc(zip, relsPart(part));
  return children(doc, 'Relationship').map((r) => ({ id: attr(r, 'Id'), type: attr(r, 'Type'), target: attr(r, 'Target'), external: attr(r, 'TargetMode') === 'External' }));
}

const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function decode(s) {
  if (s.indexOf('&') < 0) return s;
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, (_, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e]));
}
/** 문자열 칸 글 — XML 글자 + OOXML 의 _xHHHH_ 이스케이프 */
const decodeText = (s) => decode(s).replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
const ATTR = new Map();
function attrVal(s, name) {
  let re = ATTR.get(name);
  if (!re) ATTR.set(name, (re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)));
  const m = re.exec(s);
  return m ? m[1] ?? m[2] : undefined;
}
const T_RE = /<(?:[\w.-]+:)?t\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?t>)/g;
const RPH_RE = /<(?:[\w.-]+:)?rPh\b[\s\S]*?<\/(?:[\w.-]+:)?rPh>/g;
function richText(inner) {
  let s = '';
  for (const m of inner.replace(RPH_RE, '').matchAll(T_RE)) s += m[1] ? decodeText(m[1]) : '';
  return s;
}
function rectFromRef(ref) {
  if (!ref) return null;
  const [a, b] = ref.split(':');
  const area = areaOf(a, b);
  return area ? rectOf(area) : null;
}

const TAG = /<([\w.-]+:)?(row|c)\b([^>]*?)(\/?)>/g;
const F_RE = /<(?:[\w.-]+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?f>)/;
const V_RE = /<(?:[\w.-]+:)?v\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?v>)/;
const IS_RE = /<(?:[\w.-]+:)?is\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?is>/;

/**
 * 시트 칸 훑기. 값은 칸마다 짧은 글 하나(첫 글자 = 종류: s 공유 문자열 번호 · n 숫자 · b 참/거짓 · e 오류 · t 글),
 * 수식은 { text } · 공유 { si, master? } · 배열 { text, array } · 데이터 표 { dataTable, array }.
 */
function scanSheet(xml, sh) {
  const open = /<(?:[\w.-]+:)?sheetData\b[^>]*?(\/?)>/g.exec(xml);
  if (!open || open[1]) return;
  const closeRe = /<\/(?:[\w.-]+:)?sheetData>/g;
  closeRe.lastIndex = open.index;
  const close = closeRe.exec(xml);
  const end = close ? close.index : xml.length;
  TAG.lastIndex = open.index + open[0].length;
  let row = 0, col = 0, m;
  while ((m = TAG.exec(xml)) && m.index < end) {
    const attrs = m[3];
    if (m[2] === 'row') { const r = attrVal(attrs, 'r'); row = r ? Number(r) : row + 1; col = 0; continue; }
    let inner = '';
    if (!m[4]) {
      const tag = '</' + (m[1] || '') + 'c>';
      const ci = xml.indexOf(tag, TAG.lastIndex);
      inner = xml.slice(TAG.lastIndex, ci < 0 ? end : ci);
      if (ci >= 0) TAG.lastIndex = ci + tag.length;
    }
    const r = attrVal(attrs, 'r');
    const p = r && cellPoint(r);
    if (p) { row = p.row; col = p.col; } else col++;
    if (row < 1 || col < 1 || row > MAX_ROW || col > MAX_COL) continue;
    const key = keyOf(row, col);
    if (!inner) continue;
    const t = attrVal(attrs, 't') || 'n';
    const vm = V_RE.exec(inner);
    const raw = vm ? vm[1] ?? '' : undefined;
    let val;
    if (t === 's') { if (raw) val = 's' + raw; }
    else if (t === 'inlineStr') { const is = IS_RE.exec(inner); val = 't' + (is ? richText(is[1]) : ''); }
    else if (t === 'str' || t === 'd') { if (raw !== undefined) val = 't' + decodeText(raw); }
    else if (t === 'b') { if (raw) val = 'b' + raw; }
    else if (t === 'e') { if (raw) val = 'e' + decode(raw); }
    else if (raw) val = 'n' + raw;
    if (val !== undefined) sh.vals.set(key, val);
    const fm = inner.indexOf('f') >= 0 ? F_RE.exec(inner) : null;
    if (!fm) continue;
    const fa = fm[1];
    const ft = attrVal(fa, 't') || 'normal';
    const text = fm[2] ? decode(fm[2]) : '';
    if (ft === 'shared') {
      const si = attrVal(fa, 'si');
      if (si === undefined) continue;
      if (text && !sh.shared.has(si)) { sh.shared.set(si, { row, col, text, toks: null }); sh.forms.set(key, { si, master: true }); }
      else sh.forms.set(key, { si });
    } else if (ft === 'array') {
      if (!text) continue;
      const rect = rectFromRef(attrVal(fa, 'ref')) || { r1: row, c1: col, r2: row, c2: col };
      sh.forms.set(key, { text, array: rect });
      if (rect.r1 !== rect.r2 || rect.c1 !== rect.c2) sh.arrays.push({ key, ...rect });
    } else if (ft === 'dataTable') {
      const rect = rectFromRef(attrVal(fa, 'ref')) || { r1: row, c1: col, r2: row, c2: col };
      sh.forms.set(key, { dataTable: { r1: attrVal(fa, 'r1') || '', r2: attrVal(fa, 'r2') || '' }, array: rect });
      sh.arrays.push({ key, ...rect });
    } else if (text) sh.forms.set(key, { text });
  }
}

function parseStrings(xml) {
  const out = [];
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?si\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?si>)/g)) out.push(m[1] ? richText(m[1]) : '');
  return out;
}

// ───────────────────────── 통합 문서 ─────────────────────────

const PLAIN_SHEET = /^[\p{L}_][\p{L}\p{N}_.]*$/u;
function quoteSheet(name) {
  const refLike = /^[A-Za-z]{1,3}\d+$/.test(name) || /^R\d*C?\d*$/i.test(name) || /^C\d*$/i.test(name);
  return PLAIN_SHEET.test(name) && !refLike ? name : "'" + name.replace(/'/g, "''") + "'";
}
function quoteSheets(a, b) {
  const plain = quoteSheet(a) === a && quoteSheet(b) === b;
  return plain ? a + ':' + b : "'" + (a + ':' + b).replace(/'/g, "''") + "'";
}

class Workbook {
  constructor(zip) {
    this.zip = zip;
    this.sheets = []; // { name, part, kind, vals, forms, shared, arrays, tables, loading }
    this.byName = new Map();
    this.names = new Map(); // 소문자 이름 → { global, local: Map<시트 번호, 정의> }
    this.tables = new Map(); // 소문자 표 이름 → 표
    this.externals = new Map(); // '1' → 바깥 통합 문서 파일 이름
    this.active = 0;
    this.sstPart = null;
    this.sst = null;
    this.index = null;
  }

  static async open(bytes) {
    let zip;
    try { zip = await JSZip.loadAsync(bytes); } catch { throw problem('BAD_FILE', 'XLSX 파일을 열 수 없습니다(zip 꼴이 아님)'); }
    const wb = new Workbook(zip);
    const root = (await rels(zip, '')).find((r) => r.type.endsWith('/officeDocument'));
    const part = root ? targetPart(zip, '', root.target) : 'xl/workbook.xml';
    const doc = await xmlDoc(zip, part);
    if (!doc || !first(doc, 'sheets')) throw problem('BAD_FILE', 'XLSX 통합 문서(workbook.xml)를 찾을 수 없습니다 — .xlsb·.xls 는 읽지 않습니다');
    const wbRels = await rels(zip, part);
    const byId = new Map(wbRels.map((r) => [r.id, r]));
    for (const el of children(doc, 'sheet')) {
      const rel = byId.get(relId(el));
      const kind = !rel ? 'missing' : rel.type.endsWith('/worksheet') ? 'worksheet' : rel.type.replace(/^.*\//, '');
      const sh = { name: attr(el, 'name'), part: rel && !rel.external ? targetPart(zip, part, rel.target) : null, kind, vals: new Map(), forms: new Map(), shared: new Map(), arrays: [], tables: [], loading: null, colIdx: null };
      wb.byName.set(sh.name.toLowerCase(), wb.sheets.length);
      wb.sheets.push(sh);
    }
    const active = Number(attr(first(doc, 'workbookView'), 'activeTab') || 0);
    wb.active = wb.sheets[active]?.kind === 'worksheet' ? active : Math.max(0, wb.sheets.findIndex((s) => s.kind === 'worksheet'));
    for (const el of children(doc, 'definedName')) {
      const name = attr(el, 'name');
      const formula = (el.textContent || '').trim().replace(/^=/, '');
      if (!name || !formula) continue;
      const local = el.getAttribute('localSheetId');
      const def = { name, formula, toks: null, cache: null };
      const slot = wb.names.get(name.toLowerCase()) || { global: null, local: new Map() };
      if (local !== null && local !== '' && Number.isInteger(Number(local))) slot.local.set(Number(local), def);
      else slot.global = def;
      wb.names.set(name.toLowerCase(), slot);
    }
    for (const [n, el] of children(doc, 'externalReference').entries()) {
      const rel = byId.get(relId(el));
      if (!rel) continue;
      const linkPart = targetPart(zip, part, rel.target);
      const target = (await rels(zip, linkPart)).find((r) => r.external)?.target;
      if (target) wb.externals.set(String(n + 1), decodeURIComponent(target.replace(/\\/g, '/').split('/').pop() || target));
    }
    const sst = wbRels.find((r) => r.type.endsWith('/sharedStrings'));
    if (sst) wb.sstPart = targetPart(zip, part, sst.target);
    for (const [s, sh] of wb.sheets.entries()) {
      if (sh.kind !== 'worksheet' || !sh.part) continue;
      for (const r of await rels(zip, sh.part)) {
        if (!r.type.endsWith('/table') || r.external) continue;
        const t = await xmlDoc(zip, targetPart(zip, sh.part, r.target));
        const el = first(t, 'table');
        const rect = rectFromRef(attr(el, 'ref'));
        if (!el || !rect) continue;
        const headerAttr = el.getAttribute('headerRowCount');
        const table = {
          name: attr(el, 'displayName') || attr(el, 'name'), s, ...rect,
          header: headerAttr === null || headerAttr === '' ? 1 : Number(headerAttr),
          totals: Number(attr(el, 'totalsRowCount') || 0),
          columns: children(el, 'tableColumn').map((c) => attr(c, 'name')),
        };
        sh.tables.push(table);
        wb.tables.set(table.name.toLowerCase(), table);
      }
    }
    return wb;
  }

  sheetIdx(name) { return this.byName.get(String(name).toLowerCase()) ?? -1; }
  sheetList() { return this.sheets.map((s) => s.name); }

  ensureSheet(s) {
    const sh = this.sheets[s];
    if (!sh.loading) {
      sh.loading = (async () => {
        const entry = sh.kind === 'worksheet' && sh.part && this.zip.file(sh.part);
        if (entry) scanSheet(await entry.async('string'), sh);
      })();
    }
    return sh.loading;
  }
  async ensureAll() { await Promise.all(this.sheets.map((_, s) => this.ensureSheet(s))); }
  async ensureStrings() {
    if (this.sst || !this.sstPart) return;
    const entry = this.zip.file(this.sstPart);
    this.sst = entry ? parseStrings(await entry.async('string')) : [];
  }

  label(s, { r1, c1, r2, c2 }) { return quoteSheet(this.sheets[s].name) + '!' + areaText({ r1, c1, r2, c2 }); }
  cellLabel(s, key) { const r = rowOf(key), c = colOf(key); return this.label(s, { r1: r, c1: c, r2: r, c2: c }); }

  value(s, key) {
    const v = this.sheets[s].vals.get(key);
    if (v === undefined) return undefined;
    const kind = v[0], raw = v.slice(1);
    if (kind === 'n') { const n = Number(raw); return Number.isFinite(n) ? n : raw; }
    if (kind === 'b') return raw === '1' || raw.toLowerCase() === 'true';
    if (kind === 's') return clip(this.sst?.[Number(raw)] ?? '', VALUE_CHARS);
    return clip(raw, VALUE_CHARS);
  }

  /** 칸의 수식 기록 — 배열 수식 안의 칸은 그 배열 수식(주인 칸 열쇠와 함께) */
  formAt(s, key) {
    const sh = this.sheets[s];
    const F = sh.forms.get(key);
    if (F) return { F, owner: key };
    if (!sh.arrays.length) return null;
    const r = rowOf(key), c = colOf(key);
    for (const a of sh.arrays) if (r >= a.r1 && r <= a.r2 && c >= a.c1 && c <= a.c2) return { F: sh.forms.get(a.key), owner: a.key };
    return null;
  }
  formulaText(s, key, F) {
    if (F.dataTable) return `TABLE(${F.dataTable.r1},${F.dataTable.r2})`;
    if (F.text !== undefined) return F.text;
    const master = this.sheets[s].shared.get(F.si);
    if (!master) return null;
    return translateFormula(master.text, rowOf(key) - master.row, colOf(key) - master.col);
  }
  /** 수식의 참조 낱말 — 공유 수식 따름 칸은 주인 낱말을 옮겨서(글을 다시 읽지 않음) */
  tokensOf(s, key, F) {
    if (F.dataTable) return [];
    if (F.text !== undefined) return scanFormula(F.text);
    const master = this.sheets[s].shared.get(F.si);
    if (!master) return [];
    master.toks ||= scanFormula(master.text);
    const dr = rowOf(key) - master.row, dc = colOf(key) - master.col;
    return dr || dc ? master.toks.map((t) => shiftTok(t, dr, dc, false)) : master.toks;
  }

  lookupName(name, s, qualifier) {
    const slot = this.names.get(name.toLowerCase());
    if (!slot) return null;
    if (qualifier !== undefined) { const q = this.sheetIdx(qualifier); return (q >= 0 && slot.local.get(q)) || slot.global; }
    return slot.local.get(s) || slot.global;
  }
  tableAt(s, row, col) {
    return this.sheets[s].tables.find((t) => row >= t.r1 && row <= t.r2 && col >= t.c1 && col <= t.c2) || null;
  }

  /**
   * 참조 낱말 → 대상 목록.
   * { area, s, r1, c1, r2, c2, via? } · { multi: [area], label } · { external, book? } · { dynamic } · { broken } ·
   * { unknown, what } · { constName, formula }
   */
  resolve(s, row, col, toks, f, seen = null) {
    const out = [];
    for (const t of toks) {
      const text = f && !t.shifted ? f.slice(t.start, t.end) : '';
      if (t.type === 'ref') {
        if (t.book) { out.push({ external: text || areaSrc(t), book: this.externals.get(t.book) }); continue; }
        const rect = rectOf(t);
        if (t.sheet1 === undefined) { out.push({ area: true, s, ...rect }); continue; }
        const a = this.sheetIdx(t.sheet1), b = t.sheet2 !== undefined ? this.sheetIdx(t.sheet2) : a;
        if (a < 0 || b < 0) { out.push({ unknown: text || t.sheet1, what: 'sheet' }); continue; }
        if (a === b) { out.push({ area: true, s: a, ...rect }); continue; }
        const multi = [];
        for (let i = Math.min(a, b); i <= Math.max(a, b); i++) multi.push({ area: true, s: i, ...rect });
        out.push({ multi, label: quoteSheets(this.sheets[a].name, this.sheets[b].name) + '!' + areaText(rect) });
      } else if (t.type === 'name' || (t.type === 'call' && !t.dynamic)) {
        if (t.book) { out.push({ external: text || t.name, book: this.externals.get(t.book) }); continue; }
        const def = this.lookupName(t.name, s, t.sheet1);
        if (def) out.push(...this.resolveName(def, s, row, col, seen));
        else if (t.type === 'name') out.push({ unknown: t.name, what: 'name' });
      } else if (t.type === 'call') out.push({ dynamic: clip(text || t.fn, 120), fn: t.fn });
      else if (t.type === 'table') out.push(this.resolveTable(t, s, row, col, text));
      else if (t.type === 'error') out.push({ broken: text || '#REF!' });
    }
    return out;
  }

  /** 정의된 이름 → 대상(via = 이름). 상대 참조 이름은 A1 기준으로 저장되므로 쓰는 칸만큼 감아 옮긴다(Excel 저장 꼴) */
  resolveName(def, s, row, col, seen) {
    if (seen?.has(def)) return [];
    if (def.cache?.has(s)) return def.cache.get(s);
    def.toks ||= scanFormula(def.formula);
    const relative = def.toks.some((t) => hasRelative(t) || t.type === 'table');
    const toks = relative ? def.toks.map((t) => shiftTok(t, row - 1, col - 1, true)) : def.toks;
    const inner = new Set(seen || []);
    inner.add(def);
    const targets = this.resolve(s, row, col, toks, def.formula, inner).map((t) => ({ ...t, via: def.name }));
    const out = targets.length ? targets : [{ constName: def.name, formula: '=' + def.formula }];
    if (!relative) (def.cache ||= new Map()).set(s, out);
    return out;
  }

  resolveTable(t, s, row, col, text) {
    const table = t.table ? this.tables.get(t.table.toLowerCase()) : this.tableAt(s, row, col);
    if (!table) return { unknown: text || t.table, what: 'table' };
    const spec = tableSpec(t.spec);
    const dataFrom = table.r1 + table.header, dataTo = table.r2 - table.totals;
    const ranges = [];
    const specials = spec.specials.length ? spec.specials : ['#data'];
    for (const sp of specials) {
      if (sp === '#all') ranges.push([table.r1, table.r2]);
      else if (sp === '#data') ranges.push([dataFrom, dataTo]);
      else if (sp === '#headers' && table.header) ranges.push([table.r1, table.r1 + table.header - 1]);
      else if (sp === '#totals' && table.totals) ranges.push([table.r2 - table.totals + 1, table.r2]);
      else if (sp === '#this row' && row >= dataFrom && row <= dataTo) ranges.push([row, row]);
    }
    let c1 = table.c1, c2 = table.c2;
    if (spec.cols) {
      const idx = spec.cols.map((n) => table.columns.findIndex((x) => x.toLowerCase() === n.toLowerCase()));
      if (idx.some((i) => i < 0)) return { unknown: text || t.table, what: 'table' };
      c1 = table.c1 + Math.min(...idx); c2 = table.c1 + Math.max(...idx);
    }
    if (!ranges.length || ranges.some(([a, b]) => b < a)) return { broken: text || t.table };
    return { area: true, s: table.s, r1: Math.min(...ranges.map((r) => r[0])), c1, r2: Math.max(...ranges.map((r) => r[1])), c2, via: text || table.name };
  }

  // ── 범위 요약 ──
  colIndex(s) {
    const sh = this.sheets[s];
    if (sh.colIdx) return sh.colIdx;
    const build = (keys) => {
      const by = new Map();
      for (const k of keys) { const c = colOf(k); let a = by.get(c); if (!a) by.set(c, (a = [])); a.push(rowOf(k)); }
      for (const [c, a] of by) { a.sort((x, y) => x - y); by.set(c, Int32Array.from(new Set(a))); }
      return by;
    };
    sh.colIdx = { any: build([...sh.vals.keys(), ...sh.forms.keys()]), forms: build(sh.forms.keys()) };
    return sh.colIdx;
  }
  /** 범위 안 채운 칸 수·수식 수·수식 칸 보기(앞 몇 개) */
  summary(s, rect) {
    const { any, forms } = this.colIndex(s);
    const cols = (by) => (rect.c2 - rect.c1 + 1 > by.size ? [...by.keys()].filter((c) => c >= rect.c1 && c <= rect.c2).sort((a, b) => a - b) : range(rect.c1, rect.c2).filter((c) => by.has(c)));
    const count = (by) => { let n = 0; for (const c of cols(by)) { const a = by.get(c); n += upper(a, rect.r2) - lower(a, rect.r1); } return n; };
    const out = { filled: count(any), formulas: count(forms) };
    const sample = [];
    for (const c of cols(forms)) {
      const a = forms.get(c);
      for (let i = lower(a, rect.r1); i < a.length && a[i] <= rect.r2 && sample.length < SAMPLE; i++) {
        const key = keyOf(a[i], c);
        const F = this.sheets[s].forms.get(key);
        const item = { ref: this.cellLabel(s, key), formula: '=' + clip(this.formulaText(s, key, F) ?? '', FORMULA_CHARS) };
        const v = this.value(s, key);
        if (v !== undefined) item.value = v;
        sample.push(item);
      }
      if (sample.length >= SAMPLE) break;
    }
    if (sample.length) out.sample = sample;
    return out;
  }

  // ── 종속 참조 역색인 ──
  dependentsIndex() {
    if (this.index) return this.index;
    const idx = this.sheets.map(() => ({ singles: new Map(), cols: new Map(), wide: { r1: [], c1: [], r2: [], c2: [], e: [] } }));
    let dynamic = 0;
    const add = (a, entry) => {
      const I = idx[a.s];
      if (a.r1 === a.r2 && a.c1 === a.c2) {
        const k = keyOf(a.r1, a.c1);
        const list = I.singles.get(k);
        if (list) list.push(entry); else I.singles.set(k, [entry]);
      } else if (a.c2 - a.c1 < WIDE) {
        for (let c = a.c1; c <= a.c2; c++) {
          let b = I.cols.get(c);
          if (!b) I.cols.set(c, (b = { r1: [], r2: [], e: [] }));
          b.r1.push(a.r1); b.r2.push(a.r2); b.e.push(entry);
        }
      } else { const w = I.wide; w.r1.push(a.r1); w.c1.push(a.c1); w.r2.push(a.r2); w.c2.push(a.c2); w.e.push(entry); }
    };
    for (const [s, sh] of this.sheets.entries()) {
      for (const [key, F] of sh.forms) {
        const toks = this.tokensOf(s, key, F);
        if (!toks.length) continue;
        const id = s * KEYS + key;
        let dyn = false;
        for (const t of this.resolve(s, rowOf(key), colOf(key), toks, F.text ?? '')) {
          if (t.dynamic) dyn = true;
          else if (t.area) add(t, t.via || t.r1 !== t.r2 || t.c1 !== t.c2 ? [id, t] : id);
          else if (t.multi) for (const a of t.multi) add(a, [id, { ...a, via: t.via || t.label }]);
        }
        if (dyn) dynamic++;
      }
    }
    this.index = { idx, dynamic };
    return this.index;
  }
  /** 이 범위(칸)를 쓰는 수식들 — id 차례(시트·행·열). anyBut 을 주면 그 id 말고 하나라도 있는지만(있으면 [하나]) */
  dependentsOf(s, rect, anyBut) {
    const I = this.dependentsIndex().idx[s];
    const found = new Map();
    const FOUND = {};
    const put = (e) => {
      const [id, t] = typeof e === 'number' ? [e, null] : e;
      if (anyBut !== undefined) { if (id !== anyBut) { found.set(id, t); throw FOUND; } return; }
      if (!found.has(id) || (found.get(id) && !t)) found.set(id, t);
    };
    try { this._collect(I, rect, put); } catch (e) { if (e !== FOUND) throw e; }
    return [...found].sort((a, b) => a[0] - b[0]).map(([id, t]) => ({ s: Math.floor(id / KEYS), key: id % KEYS, t }));
  }
  _collect(I, rect, put) {
    const area = (rect.r2 - rect.r1 + 1) * (rect.c2 - rect.c1 + 1);
    if (area <= 4096) {
      for (let r = rect.r1; r <= rect.r2; r++) for (let c = rect.c1; c <= rect.c2; c++) for (const e of I.singles.get(keyOf(r, c)) || []) put(e);
    } else {
      for (const [k, list] of I.singles) { const r = rowOf(k), c = colOf(k); if (r >= rect.r1 && r <= rect.r2 && c >= rect.c1 && c <= rect.c2) list.forEach(put); }
    }
    const cols = rect.c2 - rect.c1 + 1 > I.cols.size ? [...I.cols.keys()].filter((c) => c >= rect.c1 && c <= rect.c2) : range(rect.c1, rect.c2);
    for (const c of cols) {
      const b = I.cols.get(c);
      if (!b) continue;
      for (let i = 0; i < b.e.length; i++) if (b.r1[i] <= rect.r2 && b.r2[i] >= rect.r1) put(b.e[i]);
    }
    const w = I.wide;
    for (let i = 0; i < w.e.length; i++) if (w.r1[i] <= rect.r2 && w.r2[i] >= rect.r1 && w.c1[i] <= rect.c2 && w.c2[i] >= rect.c1) put(w.e[i]);
  }
}

function range(a, b) { const out = []; for (let i = a; i <= b; i++) out.push(i); return out; }
function lower(a, v) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < v) lo = m + 1; else hi = m; } return lo; }
function upper(a, v) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= v) lo = m + 1; else hi = m; } return lo; }

/** 표 구조 참조 대괄호 안: '열' · '#All' · '@열' · '@[열]' · '[#Headers],[열1]:[열2]' */
function tableSpec(raw) {
  const unescape = (x) => x.replace(/'(.)/g, '$1').trim();
  const s = raw.trim();
  if (!s) return { specials: [], cols: null };
  if (s[0] === '#') return { specials: [s.toLowerCase().replace(/\s+/g, ' ')], cols: null };
  if (s[0] === '@') {
    const rest = s.slice(1).trim();
    const col = rest.startsWith('[') ? unescape(rest.slice(1, -1)) : unescape(rest);
    return { specials: ['#this row'], cols: col ? [col] : null };
  }
  if (s[0] !== '[') return { specials: [], cols: [unescape(s)] };
  const groups = [];
  let pendingRange = false;
  for (let i = 0; i < s.length;) {
    if (s[i] === '[') {
      const e = bracketEnd(s, i);
      const inner = s.slice(i + 1, e - 1);
      if (pendingRange && groups.length) groups[groups.length - 1].to = inner; else groups.push({ from: inner });
      pendingRange = false;
      i = e;
    } else { if (s[i] === ':') pendingRange = true; i++; }
  }
  const specials = groups.filter((g) => g.from.trim().startsWith('#')).map((g) => g.from.trim().toLowerCase().replace(/\s+/g, ' '));
  const cols = groups.filter((g) => !g.from.trim().startsWith('#')).flatMap((g) => (g.to ? [g.from, g.to] : [g.from])).map(unescape);
  return { specials, cols: cols.length ? cols : null };
}

// ───────────────────────── 파일 기억 ─────────────────────────

const CACHE = new Map(); // 경로 → { stamp, wb, at }
const CACHE_MAX = 2;
const CACHE_MS = 10 * 60 * 1000;
let sweep = null;
function sweepLater() {
  if (sweep) return;
  sweep = setTimeout(() => {
    sweep = null;
    const now = Date.now();
    for (const [k, v] of CACHE) if (now - v.at > CACHE_MS) CACHE.delete(k);
    if (CACHE.size) sweepLater();
  }, CACHE_MS);
  sweep.unref?.();
}
async function openWorkbook(file) {
  if (typeof file !== 'string') return Workbook.open(file);
  const st = await fs.stat(file).catch(() => null);
  if (!st) throw problem('BAD_FILE', 'XLSX 파일이 없습니다');
  const stamp = `${st.mtimeMs}:${st.size}`;
  const hit = CACHE.get(file);
  if (hit && hit.stamp === stamp) { hit.at = Date.now(); return hit.wb; }
  const wb = await Workbook.open(await fs.readFile(file));
  CACHE.delete(file);
  CACHE.set(file, { stamp, wb, at: Date.now() });
  while (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value);
  sweepLater();
  return wb;
}
export function clearXlsxRefsCache() { CACHE.clear(); }

// ───────────────────────── 추적 ─────────────────────────

function parseCellArg(wb, cell, sheet) {
  const bad = (m) => { throw problem('BAD_CELL', m); };
  const raw = String(cell ?? '').trim().replace(/^=/, '');
  if (!raw) bad("칸 주소가 없습니다 — 예: cell='Sheet1!B12' 또는 cell='B12' 와 sheet='Sheet1'");
  let name = null, addr = raw;
  if (raw[0] === "'") {
    const end = skipQuoted(raw, 0, "'");
    if (raw[end] !== '!') bad(`칸 주소를 읽을 수 없습니다: ${clip(raw, 60)} — 예: 'My Sheet'!B12`);
    name = raw.slice(1, end - 1).replace(/''/g, "'");
    addr = raw.slice(end + 1);
  } else {
    const bang = raw.lastIndexOf('!');
    if (bang >= 0) { name = raw.slice(0, bang); addr = raw.slice(bang + 1); }
  }
  if (name === null && sheet !== undefined && sheet !== null && sheet !== '') name = String(sheet);
  let s = wb.active;
  if (name !== null) {
    s = wb.sheetIdx(name);
    if (s < 0) bad(`'${clip(name, 60)}' 시트가 없습니다 — 시트: ${clip(wb.sheetList().join(', '), 400)}`);
  }
  if (wb.sheets[s]?.kind !== 'worksheet') bad(`'${wb.sheets[s]?.name ?? name}' 은(는) 칸이 없는 시트(차트 시트 등)입니다`);
  addr = addr.trim();
  if (addr.includes(':')) bad(`한 칸만 줄 수 있습니다(받음: ${clip(addr, 40)}) — 범위의 출처는 그 안의 칸 하나씩`);
  const p = cellPoint(addr);
  if (!p) bad(`칸 주소를 읽을 수 없습니다: ${clip(addr, 40)} — 예: B12`);
  return { s, key: keyOf(p.row, p.col) };
}

const NOTE = {
  dynamic: 'INDIRECT·OFFSET 처럼 실행 때 정해지는 참조는 따라가지 않았습니다(그 인수 칸만 보임)',
  external: '다른 통합 문서를 가리키는 참조는 따라가지 않았습니다',
  broken: '깨진 참조(#REF!)가 있습니다',
  more: 'more:true 인 칸은 깊이 한도로 더 펼치지 않았습니다 — 그 칸으로 다시 읽으면 이어서 볼 수 있습니다',
  repeat: 'repeat:true 는 위에서 이미 펼친 칸입니다',
  cycle: 'cycle:true 는 순환 참조입니다(자기 위 칸으로 돌아감)',
};

/** 대상 하나 → 선행 참조 마디 */
function targetNode(wb, t, notes) {
  let node;
  if (t.area) {
    const single = t.r1 === t.r2 && t.c1 === t.c2;
    node = { ref: wb.label(t.s, t) };
    if (single) {
      const key = keyOf(t.r1, t.c1);
      const fa = wb.formAt(t.s, key);
      const v = wb.value(t.s, key);
      if (v !== undefined) node.value = v; else if (!fa) node.value = null;
      if (fa) {
        node.formula = '=' + clip(wb.formulaText(t.s, fa.owner, fa.F) ?? '', FORMULA_CHARS);
        if (fa.F.array && (fa.F.array.r1 !== fa.F.array.r2 || fa.F.array.c1 !== fa.F.array.c2)) node.array = wb.label(t.s, fa.F.array);
      }
    } else node.cells = wb.summary(t.s, t);
  } else if (t.multi) {
    const sum = { filled: 0, formulas: 0 };
    const sample = [];
    for (const a of t.multi) {
      const x = wb.summary(a.s, a);
      sum.filled += x.filled; sum.formulas += x.formulas;
      for (const y of x.sample || []) if (sample.length < SAMPLE) sample.push(y);
    }
    if (sample.length) sum.sample = sample;
    node = { ref: t.label, cells: sum };
  } else if (t.external) { node = { ref: t.external, external: true }; if (t.book) node.book = t.book; notes.add(NOTE.external); }
  else if (t.dynamic) { node = { ref: t.dynamic, dynamic: true }; notes.add(NOTE.dynamic); }
  else if (t.broken) { node = { ref: t.broken, error: '#REF!' }; notes.add(NOTE.broken); }
  else if (t.constName) node = { ref: t.constName, name: true, formula: t.formula };
  else {
    node = { ref: t.unknown, unknown: t.what };
    notes.add(t.what === 'sheet' ? `없는 시트를 가리키는 참조: ${t.unknown}` : t.what === 'table' ? `찾지 못한 표 참조: ${t.unknown}` : `정의되지 않은 이름: ${t.unknown}`);
  }
  if (t.via && t.via !== node.ref) node.via = t.via;
  return node;
}
const targetKey = (t) => (t.area ? `${t.s}:${t.r1}:${t.c1}:${t.r2}:${t.c2}` : t.multi ? t.label : t.constName ? 'name:' + t.constName : JSON.stringify(t));

function isAncestor(item, id) {
  for (let x = item; x; x = x.parent) if (x.id === id) return true;
  return false;
}
function prune(list) {
  for (const n of list) {
    if (!n.children) continue;
    prune(n.children);
    if (!n.children.length) delete n.children;
  }
  return list;
}

async function tracePrecedents(wb, root, depth, budget, notes) {
  const list = [];
  const expanded = new Set([root.s * KEYS + root.owner]);
  const queue = [{ s: root.s, key: root.owner, F: root.F, d: 0, list, parent: null, id: root.s * KEYS + root.owner, node: null }];
  let omittedRoot = 0;
  for (let q = 0; q < queue.length; q++) {
    const item = queue[q];
    if (budget.left <= 0) { budget.truncated = true; if (item.node) { item.node.more = true; delete item.node.children; } continue; }
    if (item.F.dataTable) { notes.add(`데이터 표(가상 분석) 수식은 추적하지 않습니다: ${wb.label(item.s, item.F.array)}`); continue; }
    const text = wb.formulaText(item.s, item.key, item.F) ?? '';
    const seen = new Set();
    const targets = wb.resolve(item.s, rowOf(item.key), colOf(item.key), scanFormula(text), text).filter((t) => {
      const k = targetKey(t);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    for (const [i, t] of targets.entries()) {
      for (const a of t.area ? [t] : t.multi || []) await wb.ensureSheet(a.s);
      if (budget.left <= 0) {
        budget.truncated = true;
        if (item.node) item.node.omitted = targets.length - i; else omittedRoot = targets.length - i;
        break;
      }
      const node = targetNode(wb, t, notes);
      budget.left--;
      item.list.push(node);
      if (!t.area || t.r1 !== t.r2 || t.c1 !== t.c2) continue;
      const fa = wb.formAt(t.s, keyOf(t.r1, t.c1));
      if (!fa || fa.F.dataTable) continue;
      const id = t.s * KEYS + fa.owner;
      if (isAncestor(item, id)) { node.cycle = true; notes.add(NOTE.cycle); continue; }
      if (expanded.has(id)) { node.repeat = true; notes.add(NOTE.repeat); continue; }
      if (item.d + 1 >= depth) {
        const text = wb.formulaText(t.s, fa.owner, fa.F) ?? '';
        if (wb.resolve(t.s, rowOf(fa.owner), colOf(fa.owner), scanFormula(text), text).length) { node.more = true; notes.add(NOTE.more); }
        continue;
      }
      expanded.add(id);
      node.children = [];
      queue.push({ s: t.s, key: fa.owner, F: fa.F, d: item.d + 1, list: node.children, parent: item, id, node });
    }
  }
  if (queue.some((x) => x.node?.more)) notes.add(NOTE.more);
  return { list: prune(list), omitted: omittedRoot };
}

async function traceDependents(wb, root, depth, budget, notes) {
  await wb.ensureAll();
  const { dynamic } = wb.dependentsIndex();
  if (dynamic) notes.add(`이 통합 문서의 INDIRECT·OFFSET 수식 ${dynamic}개는 어느 칸을 쓰는지 미리 알 수 없어 종속 참조에서 빠졌을 수 있습니다`);
  const list = [];
  const rootId = root.s * KEYS + root.key;
  const expanded = new Set([rootId]);
  const rect0 = { r1: rowOf(root.key), c1: colOf(root.key), r2: rowOf(root.key), c2: colOf(root.key) };
  const queue = [{ s: root.s, rect: rect0, d: 0, list, parent: null, id: rootId, node: null }];
  let omittedRoot = 0;
  const arrayRect = (F) => (F.array && (F.array.r1 !== F.array.r2 || F.array.c1 !== F.array.c2) ? F.array : null);
  for (let q = 0; q < queue.length; q++) {
    const item = queue[q];
    if (budget.left <= 0) { budget.truncated = true; if (item.node) { item.node.more = true; delete item.node.children; } continue; }
    const deps = wb.dependentsOf(item.s, item.rect);
    for (const [i, dep] of deps.entries()) {
      if (budget.left <= 0) {
        budget.truncated = true;
        if (item.node) item.node.omitted = deps.length - i; else omittedRoot = deps.length - i;
        break;
      }
      const F = wb.sheets[dep.s].forms.get(dep.key);
      const node = { ref: wb.cellLabel(dep.s, dep.key) };
      const v = wb.value(dep.s, dep.key);
      if (v !== undefined) node.value = v;
      node.formula = '=' + clip(wb.formulaText(dep.s, dep.key, F) ?? '', FORMULA_CHARS);
      const arr = arrayRect(F);
      if (arr) node.array = wb.label(dep.s, arr);
      if (dep.t) { const via = dep.t.via || wb.label(dep.t.s, dep.t); if (via !== node.ref) node.via = via; }
      budget.left--;
      item.list.push(node);
      const id = dep.s * KEYS + dep.key;
      if (isAncestor(item, id)) { node.cycle = true; notes.add(NOTE.cycle); continue; }
      if (expanded.has(id)) { node.repeat = true; notes.add(NOTE.repeat); continue; }
      const rect = arr || { r1: rowOf(dep.key), c1: colOf(dep.key), r2: rowOf(dep.key), c2: colOf(dep.key) };
      if (item.d + 1 >= depth) {
        if (wb.dependentsOf(dep.s, rect, id).length) { node.more = true; notes.add(NOTE.more); }
        continue;
      }
      expanded.add(id);
      node.children = [];
      queue.push({ s: dep.s, rect, d: item.d + 1, list: node.children, parent: item, id, node });
    }
  }
  if (queue.some((x) => x.node?.more)) notes.add(NOTE.more);
  return { list: prune(list), omitted: omittedRoot };
}

/**
 * 칸 하나의 선행·종속 참조를 나무로.
 * @param {string|Buffer|Uint8Array} file .xlsx 경로(같은 mtime·크기면 읽은 통합 문서를 잠시 기억) 또는 바이트
 * @param {{ cell: string, sheet?: string, direction?: 'precedents'|'dependents'|'both', depth?: number, limit?: number }} opts
 *   cell = 'Sheet1!B12' · "'My Sheet'!B12" · 'B12'(sheet, 없으면 활성 시트 — sheet_read 와 같은 기본)
 *   depth = 펼칠 단계(1 = 바로 앞·뒤만, 기본 2, 최대 10) · limit = 전체 마디 상한(기본 200, 최대 2000; both 면 반씩 나눠 시작)
 * @returns {{ cell, value?, formula?, array?, precedents?, dependents?, truncated?, precedentsOmitted?, dependentsOmitted?, notes? }}
 *   마디 = { ref, value?(한 칸 — 빈 칸은 null, 계산값 없는 수식은 없음), formula?, array?, cells?{filled, formulas, sample?}(범위),
 *           via?(이름·표·범위를 거쳐 닿음), children?, more?(깊이 한도), repeat?, cycle?, omitted?(상한으로 못 보인 아래 마디 수),
 *           external?, book?, dynamic?, error?, unknown?, name? }
 */
export async function traceCells(file, { cell, sheet, direction = 'precedents', depth = 2, limit = 200 } = {}) {
  if (!['precedents', 'dependents', 'both'].includes(direction)) throw problem('BAD_ARG', `direction 은 precedents · dependents · both 중 하나입니다(받음: ${clip(String(direction), 30)})`);
  const wb = await openWorkbook(file);
  const root = parseCellArg(wb, cell, sheet);
  await wb.ensureSheet(root.s);
  await wb.ensureStrings();
  const int = (x, def, max) => (Number.isFinite(Number(x)) && x !== null && x !== '' ? Math.min(max, Math.max(1, Math.trunc(Number(x)))) : def);
  const d = int(depth, 2, 10);
  const cap = int(limit, 200, 2000);
  const out = { cell: wb.cellLabel(root.s, root.key) };
  const v = wb.value(root.s, root.key);
  const fa = wb.formAt(root.s, root.key);
  if (v !== undefined) out.value = v; else if (!fa) out.value = null;
  if (fa) {
    out.formula = '=' + (wb.formulaText(root.s, fa.owner, fa.F) ?? '');
    if (fa.F.array && (fa.F.array.r1 !== fa.F.array.r2 || fa.F.array.c1 !== fa.F.array.c2)) out.array = wb.label(root.s, fa.F.array);
  }
  const notes = new Set();
  const both = direction === 'both';
  const budget = { left: both ? Math.ceil(cap / 2) : cap, truncated: false };
  if (direction !== 'dependents') {
    if (!fa) { out.precedents = []; notes.add('수식이 없는 칸이라 선행 참조가 없습니다'); }
    else {
      const r = await tracePrecedents(wb, { s: root.s, owner: fa.owner, F: fa.F }, d, budget, notes);
      out.precedents = r.list;
      if (r.omitted) out.precedentsOmitted = r.omitted;
    }
  }
  if (direction !== 'precedents') {
    if (both) budget.left += cap - Math.ceil(cap / 2);
    const r = await traceDependents(wb, root, d, budget, notes);
    out.dependents = r.list;
    if (r.omitted) out.dependentsOmitted = r.omitted;
  }
  if (budget.truncated) { out.truncated = true; notes.add(`마디 한도 ${cap}개에서 멈췄습니다 — limit 을 늘리거나 아래 칸으로 다시 읽으세요`); }
  if (notes.size) out.notes = [...notes];
  return out;
}
