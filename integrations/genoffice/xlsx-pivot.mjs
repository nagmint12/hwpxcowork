// [hwpx-cowork] XLSX 피벗 읽기·고치기·새로 고침 — GenOffice 가 화면 없이(CLI·MCP) 못 하는 일을 우리 쪽에서 한다(2026-12-03).
//
// 왜: GenOffice 의 sheet_apply 는 피벗을 새로 만들 수만 있다(op add_pivot). 고치기·새로 고침(refresh_pivot)·지우기(delete_visual)는
// 편집기 안에서만 되고 CLI 는 거절한다. 사용자 지시('피벗 고치기·새로 고침')로 이렇게 한다:
//   1) 피벗 정의를 읽는다 — GenOffice 가 새로 고침에 쓰는 해석기(xlsx-gateway parsePivotDefinition, electron-host/build.mjs pivot
//      → dist/pivot-tools.cjs)로 필드·축·값 집계·보기 방식·필터·그룹을 읽고, add_pivot op 꼴(spec)로 바꾼다
//   2) 바꿀 것(patch)을 얹어 add_pivot op 하나를 만든다 — 자리(targetCell·targetSheet)·이름은 그대로. 다시 만들 수 없는 설정
//      (unsupported)이 있으면 patch 가 그것을 새로 정하지 않는 한 거절한다(조용히 다른 표가 되지 않게)
//   3) 피벗 부분(pivotTable·그 관계·내용 형식, 다른 피벗이 같이 쓰지 않는 캐시)을 빼고 → GenOffice 로 출력 칸을 비우고(clear_range)
//      → GenOffice add_pivot 으로 같은 자리에 다시 만든다. 칸 지우기·다시 만들기를 GenOffice 에 맡겨야 수식 캐시·스타일이 GenOffice 규칙대로 맞는다
// 슬라이서·시간 표시 막대·피벗 차트가 이어진 피벗은 고치지 않는다(PIVOT_LINKED) — 빼고 다시 만들면 그 연결이 끊긴다.
// 모델 호출·네트워크 없음. 원본 GenOffice 코드는 고치지 않는다.
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

export class PivotError extends Error {
  constructor(code, message) { super(message); this.name = 'PivotError'; this.code = code; }
}

let TOOLS = null;
/** GenOffice 피벗 해석기 묶음(dist/pivot-tools.cjs) — 시험 서버가 HWPX_GENOFFICE_HOST_DIST 로 따로 빌드했으면 그쪽을 먼저 본다 */
export function pivotTools() {
  if (TOOLS) return TOOLS;
  const dirs = [process.env.HWPX_GENOFFICE_HOST_DIST && path.resolve(process.env.HWPX_GENOFFICE_HOST_DIST), path.join(HERE, 'electron-host', 'dist')].filter(Boolean);
  const file = dirs.map((d) => path.join(d, 'pivot-tools.cjs')).find((f) => existsSync(f));
  if (!file) throw new PivotError('PIVOT_BUNDLE', `피벗 해석기 묶음이 없습니다(${path.join(dirs.at(-1), 'pivot-tools.cjs')}) — runtime\\node.exe integrations/genoffice/electron-host/build.mjs pivot`);
  TOOLS = require(file);
  return TOOLS;
}

// ------------------------------------------------------------------ 작은 도우미

const unesc = (s) => String(s).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const relsPathFor = (p) => `${path.posix.dirname(p)}/_rels/${path.posix.basename(p)}.rels`;
const resolveTarget = (from, target) => (String(target).startsWith('/') ? path.posix.normalize(String(target)) : path.posix.normalize(path.posix.join(path.posix.dirname(from), String(target)))).replace(/^\/+/, '');
/** 관계 파일 → 그 관계의 주인 부분(xl/worksheets/_rels/sheet1.xml.rels → xl/worksheets/sheet1.xml) */
const ownerOfRels = (relsPath) => relsPath.replace(/(^|\/)_rels\/([^/]+)\.rels$/, '$1$2');
/** 속성 하나(접두어 없는 이름) — 다른 이름 끝과 섞이지 않게 앞은 공백만 */
const attrOf = (attrs, name) => { const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(attrs || ''); return m ? unesc(m[1] ?? m[2]) : null; };
/** 관계 속성(r:id 같은 접두어:id) */
const ridOf = (attrs) => /(?:^|\s)[\w.-]+:id\s*=\s*"([^"]*)"/.exec(attrs || '')?.[1] ?? null;

function parseRels(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<Relationship\b([^>]*?)\/?>(?:\s*<\/Relationship>)?/g)) {
    out.push({ id: attrOf(m[1], 'Id'), type: attrOf(m[1], 'Type') || '', target: attrOf(m[1], 'Target') || '', external: attrOf(m[1], 'TargetMode') === 'External', raw: m[0] });
  }
  return out;
}
async function text(zip, p) { const f = zip.file(p); return f ? f.async('string') : null; }
async function loadZip(file) {
  const bytes = Buffer.isBuffer(file) || file instanceof Uint8Array ? file : await fs.readFile(file);
  try { return await JSZip.loadAsync(bytes); } catch { throw new PivotError('NOT_XLSX', 'XLSX(zip) 파일이 아닙니다'); }
}
const isType = (rel, suffix) => !rel.external && rel.type.endsWith(`/${suffix}`);

// A1 주소(0부터 행·열)
function colIndex(letters) { let n = 0; for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1; }
function colLabel(i) { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; }
function parseCell(a) { const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/.exec(String(a).trim().toUpperCase()); return m ? { row: Number(m[2]) - 1, col: colIndex(m[1]) } : null; }
const cellName = (row, col) => `${colLabel(col)}${row + 1}`;
function parseArea(ref) {
  const [a, b] = String(ref).trim().toUpperCase().split(':');
  const s = parseCell(a); const e = b === undefined ? s : parseCell(b);
  if (!s || !e) return null;
  return { r0: Math.min(s.row, e.row), c0: Math.min(s.col, e.col), r1: Math.max(s.row, e.row), c1: Math.max(s.col, e.col) };
}
const areaRef = (a) => (a.r0 === a.r1 && a.c0 === a.c1 ? cellName(a.r0, a.c0) : `${cellName(a.r0, a.c0)}:${cellName(a.r1, a.c1)}`);
const inArea = (a, row, col) => row >= a.r0 && row <= a.r1 && col >= a.c0 && col <= a.c1;
/** "Data!A1:E9"·"'내 시트'!$A$1:$E$9"·"A1:E9" → { sheet|null, range } */
export function splitSheetRef(ref) {
  const s = String(ref ?? '').trim();
  const m = /^(?:'((?:[^']|'')+)'|([^!']+))!(.+)$/.exec(s);
  const sheet = m ? (m[1] !== undefined ? m[1].replace(/''/g, "'") : m[2].trim()) : null;
  const range = (m ? m[3] : s).replace(/\$/g, '').toUpperCase();
  return { sheet, range };
}

// ------------------------------------------------------------------ 통합 문서·시트·스타일

async function workbookInfo(zip) {
  const wbXml = await text(zip, 'xl/workbook.xml');
  if (!wbXml) throw new PivotError('NOT_XLSX', 'xl/workbook.xml 이 없습니다(XLSX 가 아님)');
  const wbRels = parseRels(await text(zip, 'xl/_rels/workbook.xml.rels'));
  const sheets = [];
  for (const m of wbXml.matchAll(/<(?:[\w.-]+:)?sheet\b([^>]*?)\/?>/g)) {
    const rel = wbRels.find((r) => r.id === ridOf(m[1]) && !r.external);
    if (!rel) continue;
    sheets.push({ name: attrOf(m[1], 'name') ?? '', sheetId: Number(attrOf(m[1], 'sheetId')), part: resolveTarget('xl/workbook.xml', rel.target) });
  }
  return { wbXml, wbRels, sheets };
}

async function sharedStrings(zip) {
  const xml = await text(zip, 'xl/sharedStrings.xml');
  if (!xml) return [];
  return [...xml.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\b[^>]*\/>/g)].map((m) =>
    // 소리 나는 대로 적은 글(rPh)은 빼고 t 만 잇는다
    [...String(m[1] ?? '').replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '').matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((t) => unesc(t[1])).join(''));
}

/** 영역 안 칸들(시트 XML 을 한 번 훑는다) → Map('B4' → { style, text }) */
function cellsIn(sheetXml, area, strings) {
  const out = new Map();
  if (!area) return out;
  for (const m of String(sheetXml || '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
    const r = attrOf(m[1], 'r'); const at = r && parseCell(r);
    if (at && inArea(area, at.row, at.col)) out.set(cellName(at.row, at.col), cellInfo(m[1], m[2] || '', strings));
  }
  return out;
}

function cellInfo(attrs, body, strings) {
  const type = attrOf(attrs, 't');
  let value = null;
  if (type === 'inlineStr') value = [...body.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map((t) => unesc(t[1])).join('');
  else {
    const v = /<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body)?.[1];
    if (v !== undefined) value = type === 's' ? (strings[Number(v)] ?? null) : unesc(v);
  }
  const s = attrOf(attrs, 's');
  return { style: s === null ? 0 : Number(s), text: value, formula: /<(?:w+:)?f/.test(body) };
}

/** 미리 정해진 숫자 서식(ECMA-376 18.8.30) — 14 는 GenOffice 처럼 짧은 날짜 기본 꼴 */
const BUILTIN_NUMFMT = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??',
  14: 'm/d/yyyy', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss', 22: 'm/d/yy h:mm',
  37: '#,##0 ;(#,##0)', 38: '#,##0 ;[Red](#,##0)', 39: '#,##0.00;(#,##0.00)', 40: '#,##0.00;[Red](#,##0.00)', 45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mmss.0', 48: '##0.0E+0', 49: '@',
};
async function stylesInfo(zip) {
  const xml = (await text(zip, 'xl/styles.xml')) || '';
  const custom = new Map();
  for (const m of xml.matchAll(/<(?:\w+:)?numFmt\b([^>]*?)\/?>/g)) custom.set(Number(attrOf(m[1], 'numFmtId')), attrOf(m[1], 'formatCode'));
  const block = /<(?:\w+:)?cellXfs\b[^>]*>([\s\S]*?)<\/(?:\w+:)?cellXfs>/.exec(xml)?.[1] || '';
  const xfs = [...block.matchAll(/<(?:\w+:)?xf\b([^>]*?)(?:\/>|>)/g)].map((m) => Number(attrOf(m[1], 'numFmtId') || 0));
  const code = (id) => (id ? (custom.get(id) ?? BUILTIN_NUMFMT[id] ?? null) : null);
  return { code, ofStyle: (s) => code(xfs[s] ?? 0) };
}

// ------------------------------------------------------------------ 피벗 읽기

const RAW = Symbol('pivotRaw');
const DEFAULT_STYLE = 'PivotStyleLight16';

/** 이 통합 문서의 피벗 부분 목록(시트 관계 차례) */
async function rawPivots(zip, wb) {
  const out = [];
  for (const sh of wb.sheets) {
    const relsPath = relsPathFor(sh.part);
    const rels = parseRels(await text(zip, relsPath));
    for (const r of rels) {
      if (!isType(r, 'pivotTable')) continue;
      const tablePart = resolveTarget(sh.part, r.target);
      const tableXml = await text(zip, tablePart);
      if (!tableXml) continue;
      const tRels = parseRels(await text(zip, relsPathFor(tablePart)));
      const cRel = tRels.find((x) => isType(x, 'pivotCacheDefinition'));
      const cachePart = cRel ? resolveTarget(tablePart, cRel.target) : null;
      const cacheXml = cachePart ? await text(zip, cachePart) : null;
      const recRel = cachePart ? parseRels(await text(zip, relsPathFor(cachePart))).find((x) => isType(x, 'pivotCacheRecords')) : null;
      out.push({ sheet: sh, relsPath, sheetRel: r, tablePart, tableXml, cachePart: cacheXml ? cachePart : null, cacheXml, recordsPart: recRel ? resolveTarget(cachePart, recRel.target) : null });
    }
  }
  return out;
}

/**
 * 다시 만들 수 없는 설정 → 그것을 새로 정하는 patch 칸. 칸이 없으면([]) 어떤 patch 로도 풀 수 없다(늘 거절).
 * GenOffice 해석기의 이유(영어)와 여기서 더한 이유(한국어) 모두 이 표로 가른다 — mergePivotSpec 이 JSON 으로 오간 피벗을 받아도 같은 판단
 */
const BLOCKER_KEYS = [
  // 어떤 patch 로도 그대로 다시 만들 수 없는 것(먼저 본다)
  [/^(?:피벗 정의를 읽지 못|피벗 자리|필드 번호|총합계|계산 항목)/, []],
  // 여기서 더한 이유(한국어) — 낱말이 겹치지 않게 앞에서부터
  [/행 방향/, ['rowFields']],
  [/행 필드가 없는/, ['rowFields']],
  [/보고서 필터/, ['pageFields']],
  [/^행 필드 .*부분합/, ['rowFields']],
  [/^열 필드 .*부분합/, ['columnField']],
  [/손으로 숨긴/, ['filters']],
  [/원본/, ['sourceRange']],
  [/^값 필드/, ['values']],
  // GenOffice 해석기의 이유(영어, xlsx-pivot.ts parsePivotDefinition)
  [/data source/i, ['sourceRange']],
  [/calculated field .*dimension/i, ['rowFields', 'columnField', 'pageFields']],
  [/grouped/i, ['groupings']],
  [/calculated field|formula|show values as|base field|base item|aggregation|no data fields/i, ['values']],
  [/filter/i, ['filters']],
];
export function blockerKeys(reason) {
  for (const [re, keys] of BLOCKER_KEYS) if (re.test(reason)) return keys;
  return [];
}

function locationInfo(tableXml) {
  const loc = /<(?:\w+:)?location\b([^>]*?)\/?>/.exec(tableXml)?.[1] || '';
  return { ref: attrOf(loc, 'ref'), rowPageCount: Number(attrOf(loc, 'rowPageCount') || 0), colPageCount: Number(attrOf(loc, 'colPageCount') || 0) };
}

/** 보고서 필터 칸 자리(본문 위 rowPageCount 줄 + 빈 줄 하나 — Excel 이 그리는 자리). 위로 넘치면 1행까지 */
function pageArea(body, rowPageCount, colPageCount) {
  if (!rowPageCount) return null;
  const r0 = Math.max(0, body.r0 - rowPageCount - 1); const r1 = body.r0 - 2;
  if (r1 < r0) return null;
  return { r0, c0: body.c0, r1, c1: body.c0 + Math.max(1, colPageCount) * 3 - 2 };
}

const AGG_KO = { sum: '합계', count: '개수', average: '평균', max: '최댓값', min: '최솟값', product: '곱', countNums: '숫자 개수', stdDev: '표준 편차', stdDevp: '표준 편차(전체)', var: '분산', varp: '분산(전체)' };

/** 피벗 부분 하나 → 설명(+ add_pivot op 꼴 spec) */
async function describe(zip, raw, ctx) {
  const { parsePivotDefinition, defaultDataFieldCaption, showDataAsIsPercent } = pivotTools();
  const root = /<(?:\w+:)?pivotTableDefinition\b([^>]*)>/.exec(raw.tableXml)?.[1] || '';
  const name = attrOf(root, 'name') ?? '';
  const loc = locationInfo(raw.tableXml);
  const unsupported = []; const notes = [];
  let d = null;
  try { d = parsePivotDefinition(raw.tableXml, raw.cacheXml || '<pivotCacheDefinition/>'); }
  catch (e) { unsupported.push(`피벗 정의를 읽지 못했습니다(${e.message})`); }
  if (!raw.cacheXml) unsupported.push('피벗 캐시(원본 정의)가 없습니다 — 원본 범위를 새로 주어야 합니다');
  const body = parseArea(d?.outputRef || loc.ref || '');
  const page = body ? pageArea(body, loc.rowPageCount, loc.colPageCount) : null;
  const anchor = page ? { r0: page.r0, c0: body.c0 } : body;
  const out = {
    name, sheet: raw.sheet.name,
    location: body ? areaRef(body) : (loc.ref || ''),
    anchor: anchor ? cellName(anchor.r0, anchor.c0) : '',
    source: { sheet: d?.sourceSheet || '', range: d?.sourceRef ? splitSheetRef(d.sourceRef).range : '' },
    rowFields: [], columnFields: [], pageFields: [], values: [],
    tablePart: raw.tablePart, cachePart: raw.cachePart,
    sharedCache: false, linked: false,
  };
  if (d) {
    const fname = (i) => d.fields[i]?.name;
    const bad = (i) => { if (fname(i) === undefined) { unsupported.push(`필드 번호 ${i} 가 캐시에 없습니다`); return true; } return false; };
    if (/(?:^|\s)dataOnRows="(?:1|true)"/.test(root) || d.rowFields.includes(-2)) unsupported.push('값 필드가 행 방향에 놓였습니다(값을 행으로 — add_pivot 은 값을 열로만 만든다)');
    out.rowFields = d.rowFields.filter((i) => i !== -2 && !bad(i)).map(fname);
    out.columnFields = d.colFields.filter((i) => i !== -2 && !bad(i)).map(fname);
    const itemLabel = (field, item) => {
      const it = d.fieldItems[field]?.[item];
      const x = it ? it.x : item;
      const v = x === null || x === undefined ? undefined : d.fields[field]?.sharedItems?.[x];
      return v === undefined || v === null ? undefined : String(v);
    };
    for (const p of d.pageFields) {
      if (bad(p.field)) continue;
      const entry = { field: fname(p.field) };
      if (p.item !== null) {
        const label = itemLabel(p.field, p.item);
        if (label === undefined) unsupported.push(`보고서 필터 '${entry.field}' 의 고른 항목(${p.item})을 읽지 못했습니다`);
        else entry.item = label;
      } else if ((d.fieldItems[p.field] || []).some((it) => it.hidden)) {
        unsupported.push(`보고서 필터 '${entry.field}' 에서 여러 항목을 골랐습니다(add_pivot 은 한 항목 또는 전체만)`);
      }
      out.pageFields.push(entry);
    }
    // 값: 집계·보기 방식·기준·이름·숫자 서식. 숫자 서식은 출력 칸의 서식이 먼저(GenOffice 는 사용자 서식 문자열을 칸에 그대로 쓰고
    // dataField@numFmtId 에는 미리 정해진 번호만 남긴다), 없으면 numFmtId(미리 정해진 것·styles.xml 의 것)
    const dfRaw = [...(/<(?:\w+:)?dataFields\b[^>]*>([\s\S]*?)<\/(?:\w+:)?dataFields>/.exec(raw.tableXml)?.[1] || '').matchAll(/<(?:\w+:)?dataField\b([^>]*?)\/?>/g)].map((m) => m[1]);
    const noColumns = out.columnFields.length === 0;
    // 값 칸(머리글 아래 — 빈 칸이 있을 수 있어 열마다 위에서부터 처음 서식 있는 칸)
    const valueCells = noColumns && body ? cellsIn(ctx.sheetXml, { r0: body.r0 + Math.max(1, d.firstDataRow), c0: body.c0 + d.firstDataCol, r1: body.r1, c1: body.c1 }, ctx.strings) : new Map();
    const styleOfColumn = (col) => {
      for (let r = body.r0 + Math.max(1, d.firstDataRow); r <= body.r1; r++) { const c = valueCells.get(cellName(r, col)); if (c?.style) return c.style; }
      return 0;
    };
    d.dataFields.forEach((df, k) => {
      const isCalc = df.formula !== undefined;
      const field = fname(df.field);
      if (field === undefined) { unsupported.push(`값 필드 '${df.name}' 의 필드(${df.field})가 캐시에 없습니다`); return; }
      const agg = isCalc ? 'sum' : df.subtotal;
      const v = { field, agg };
      if (isCalc) v.formula = df.formula;
      if (df.showDataAs) {
        v.showDataAs = df.showDataAs;
        if (df.baseField !== undefined) v.baseField = fname(df.baseField);
        if (df.baseItem !== undefined) {
          const label = itemLabel(df.baseField, df.baseItem);
          if (label === undefined) unsupported.push(`값 필드 '${df.name}' 의 기준 항목을 읽지 못했습니다`); else v.baseItem = label;
        }
      }
      if (df.name && df.name !== defaultDataFieldCaption(agg, field)) v.name = df.name;
      let fmt = null;
      if (noColumns && body) { const st = styleOfColumn(body.c0 + d.firstDataCol + k); if (st) fmt = ctx.styles.ofStyle(st); }
      if (!fmt) fmt = ctx.styles.code(Number(attrOf(dfRaw[k] || '', 'numFmtId') || 0));
      if (fmt && fmt !== 'General' && !(showDataAsIsPercent(v.showDataAs) && fmt === '0.00%')) v.numFmt = fmt;
      out.values.push(v);
    });
    const groupings = [];
    d.fields.forEach((f, i) => { if (f.grouping) groupings.push({ ...f.grouping, field: f.name, fieldIndex: i }); });
    if (groupings.length) out.groupings = groupings.map(({ fieldIndex: _i, ...g }) => ({ kind: g.kind, field: g.field, ...(g.kind === 'date' ? { dateUnit: g.dateUnit } : { rangeStep: g.rangeStep, ...(g.rangeStart !== undefined ? { rangeStart: g.rangeStart } : {}) }) }));
    if (d.filters.length) {
      out.filters = d.filters.filter((f) => !bad(f.field)).map((f) => (f.kind === 'label'
        ? { kind: 'label', field: fname(f.field), op: f.op, value: f.value }
        : { kind: 'value', field: fname(f.field), valueIndex: f.dataField, op: f.op, ...(f.count !== undefined ? { count: f.count } : {}), ...(f.from !== undefined ? { from: f.from } : {}), ...(f.to !== undefined ? { to: f.to } : {}) }));
    }
    // 필터 없이 손으로 숨긴 항목(행·열 필드) — add_pivot 은 필터로만 숨긴다
    const filtered = new Set(d.filters.map((f) => f.field));
    for (const i of [...d.rowFields, ...d.colFields]) {
      if (i < 0 || filtered.has(i)) continue;
      if ((d.fieldItems[i] || []).some((it) => it.hidden)) unsupported.push(`필드 '${fname(i)}' 에 손으로 숨긴 항목이 있습니다(필터 조건 없이)`);
    }
    // 다시 만들면 달라지는 숫자: 총합계 끔·부분합 끔/바꿈·계산 항목
    if (/(?:^|\s)(?:rowGrandTotals|colGrandTotals)="(?:0|false)"/.test(root)) unsupported.push('총합계를 끈 피벗입니다(add_pivot 은 늘 총합계를 넣는다)');
    if (/<(?:\w+:)?calculatedItems\b/.test(raw.tableXml)) unsupported.push('계산 항목(calculatedItems)이 있습니다');
    const pfs = [...(/<(?:\w+:)?pivotFields\b[^>]*>([\s\S]*?)<\/(?:\w+:)?pivotFields>/.exec(raw.tableXml)?.[1] || '').matchAll(/<(?:\w+:)?pivotField\b([^>]*?)(?:\/>|>)/g)].map((m) => m[1]);
    const subtotalOff = (attrs) => /(?:^|\s)defaultSubtotal="(?:0|false)"/.test(attrs) || /(?:^|\s)(?:sum|count|avg|max|min|product|countA|stdDev|stdDevP|var|varP)Subtotal="(?:1|true)"/.test(attrs);
    d.rowFields.slice(0, -1).forEach((i) => { if (i >= 0 && subtotalOff(pfs[i] || '')) unsupported.push(`행 필드 '${fname(i)}' 의 부분합 설정이 기본과 다릅니다(부분합 끔·바꿈)`); });
    d.colFields.slice(0, -1).forEach((i) => { if (i >= 0 && subtotalOff(pfs[i] || '')) unsupported.push(`열 필드 '${fname(i)}' 의 부분합 설정이 기본과 다릅니다(부분합 끔·바꿈)`); });
    // 모양만 달라지는 것(거절하지 않고 알림)
    const style = attrOf(/<(?:\w+:)?pivotTableStyleInfo\b([^>]*?)\/?>/.exec(raw.tableXml)?.[1] || '', 'name');
    if (style && style !== DEFAULT_STYLE) notes.push(`표 모양 ${style} → 기본 모양(${DEFAULT_STYLE})`);
    if (pfs.some((a) => /(?:^|\s)sortType="(?:ascending|descending)"/.test(a))) notes.push('항목 정렬 → 원본에 나온 차례');
    if (/<(?:\w+:)?items\b[^>]*>[\s\S]*?<(?:\w+:)?item\b[^>]*\sn="/.test(raw.tableXml) || pfs.some((a) => /(?:^|\s)name="/.test(a))) notes.push('바꾼 항목·필드 이름 → 원래 이름');
    if (/<(?:\w+:)?(?:formats|conditionalFormats)\b/.test(raw.tableXml)) notes.push('피벗 영역 서식(formats) → 없어짐');
    // 원본: 다른 통합 문서·없는 시트
    const ws = /<(?:\w+:)?worksheetSource\b([^>]*?)\/?>/.exec(raw.cacheXml || '')?.[1] || '';
    if (ridOf(ws)) unsupported.push('원본이 다른 통합 문서에 있습니다');
    else if (d.sourceSheet && !ctx.wb.sheets.some((s) => s.name === d.sourceSheet)) unsupported.push(`원본 시트 '${d.sourceSheet}' 가 이 통합 문서에 없습니다`);
    if (!out.rowFields.length && !unsupported.some((r) => /행 방향/.test(r))) unsupported.push('행 필드가 없는 피벗입니다(add_pivot 은 행 필드가 하나 이상 있어야 한다)');
    for (const r of d.unsupported) if (!unsupported.includes(r)) unsupported.push(r);
  }
  if (!body) unsupported.push('피벗 자리(location)를 읽지 못했습니다');
  // 칸 차례: 설명 → 다시 만들 수 없는 것·알림 → 부분 → spec(add_pivot op)
  const { tablePart, cachePart, sharedCache, linked, groupings, filters, ...head } = out;
  const result = {
    ...head, ...(groupings?.length ? { groupings } : {}), ...(filters?.length ? { filters } : {}),
    ...(unsupported.length ? { unsupported } : {}), ...(notes.length ? { notes } : {}),
    tablePart, cachePart, sharedCache, linked,
  };
  result.spec = body ? specOf(result, cellName(body.r0, body.c0)) : null;
  // 값 영역(머리글 아래·라벨 열 오른쪽) — 고칠 때 옛 값 열의 숫자 서식을 지우는 자리
  const dataArea = body && d ? { r0: Math.min(body.r1, body.r0 + Math.max(1, d.firstDataRow)), c0: Math.min(body.c1, body.c0 + d.firstDataCol), r1: body.r1, c1: body.c1 } : null;
  return withRaw(result, raw, { body, page, dataArea, cacheId: Number(attrOf(root, 'cacheId')) });
}

function withRaw(out, raw, more) {
  Object.defineProperty(out, RAW, { value: { ...raw, ...more }, enumerable: false });
  return out;
}

/** 설명 → add_pivot op(GenOffice guide 그대로의 칸 이름). sheet = 원본 시트, targetSheet = 피벗이 있는 시트 */
function specOf(p, targetCell) {
  const op = { op: 'add_pivot', sheet: p.source.sheet, sourceRange: p.source.range, targetSheet: p.sheet, targetCell, name: p.name, rowFields: [...p.rowFields] };
  if (p.columnFields.length) op.columnField = p.columnFields.length === 1 ? p.columnFields[0] : [...p.columnFields];
  if (p.pageFields.length) op.pageFields = p.pageFields.map((x) => ({ ...x }));
  op.values = p.values.map((v) => ({ ...v }));
  if (p.groupings?.length) op.groupings = p.groupings.map((g) => ({ ...g }));
  if (p.filters?.length) op.filters = p.filters.map((f) => ({ ...f }));
  return op;
}

/** 이 피벗에 이어진 슬라이서·시간 표시 막대·피벗 차트·다른 부분 → 이유 목록(비면 이어진 것 없음). removeCache = 캐시까지 지울 때 */
export async function findPivotLinks(zip, pivot, { removeCache = !pivot.sharedCache } = {}) {
  const raw = pivot[RAW];
  const wb = await workbookInfo(zip);
  const sheet = wb.sheets.find((s) => s.name === pivot.sheet);
  const lname = pivot.name.toLowerCase();
  const reasons = [];
  // 캐시 번호: 슬라이서·시간 표시 막대는 캐시 정의의 x14 pivotCacheId 로 잇는다(없으면 통합 문서 cacheId — GenOffice xlsx-slicer 와 같은 규칙)
  const ext = raw.cacheXml ? /<extLst\b[\s\S]*$/.exec(raw.cacheXml)?.[0] : null;
  const x14Id = ext ? /<[\w.-]+:pivotCacheDefinition\b[^>]*\spivotCacheId="(\d+)"/.exec(ext)?.[1] : undefined;
  const cacheNo = x14Id !== undefined ? Number(x14Id) : raw.cacheId;
  for (const p of Object.keys(zip.files)) {
    if (zip.files[p].dir) continue;
    const kind = /^xl\/slicerCaches\/[^/]+\.xml$/i.test(p) ? '슬라이서' : /^xl\/timelineCaches\/[^/]+\.xml$/i.test(p) ? '시간 표시 막대' : /^xl\/charts\/[^/]+\.xml$/i.test(p) ? 'chart' : null;
    if (!kind) continue;
    const xml = await text(zip, p);
    if (kind === 'chart') {
      const src = /<(?:[\w.-]+:)?pivotSource\b[\s\S]*?<\/(?:[\w.-]+:)?pivotSource>/.exec(xml)?.[0];
      const ref = src ? /<(?:[\w.-]+:)?name\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?name>/.exec(src)?.[1] : null;
      if (!ref) continue;
      // c:name = '[통합 문서]시트!피벗 이름'(통합 문서 칸은 빌 수 있음 — '[]Sheet!PivotTable1', 시트는 따옴표로 쌀 수 있음)
      const m = /^(.*)!([^!]*)$/.exec(unesc(ref).trim());
      const nm = (m ? m[2] : unesc(ref)).trim().toLowerCase();
      const unquote = (x) => (/^'.*'$/.test(x) ? x.slice(1, -1).replace(/''/g, "'") : x);
      const sh = m ? unquote(unquote(m[1].trim()).replace(/^\[[^\]]*\]/, '')) : null;
      if (nm === lname && (!sh || sh === pivot.sheet)) reasons.push(`피벗 차트(${p})`);
      continue;
    }
    const label = attrOf(/<(?:[\w.-]+:)?(?:slicerCacheDefinition|timelineCacheDefinition)\b([^>]*)>/.exec(xml)?.[1] || '', 'name') || p;
    let hit = false;
    for (const m of xml.matchAll(/<(?:[\w.-]+:)?pivotTable\b([^>]*?)\/?>/g)) {
      const tab = attrOf(m[1], 'tabId');
      if ((attrOf(m[1], 'name') || '').toLowerCase() === lname && (tab === null || !sheet || Number(tab) === sheet.sheetId)) hit = true;
    }
    if (!hit && removeCache) for (const m of xml.matchAll(/\spivotCacheId="(\d+)"/g)) if (Number(m[1]) === cacheNo) hit = true;
    if (hit) reasons.push(`${kind} '${label}'`);
  }
  // 관계로 이 피벗·(지울) 캐시를 가리키는 다른 부분
  for (const relsPath of Object.keys(zip.files).filter((p) => /(^|\/)_rels\/[^/]+\.rels$/.test(p))) {
    const owner = ownerOfRels(relsPath);
    for (const r of parseRels(await text(zip, relsPath))) {
      if (r.external) continue;
      const t = resolveTarget(owner, r.target);
      if (t === raw.tablePart && owner !== raw.sheet.part) reasons.push(`다른 부분(${owner})이 피벗을 가리킴`);
      if (removeCache && raw.cachePart && t === raw.cachePart && owner !== 'xl/workbook.xml' && owner !== raw.tablePart) reasons.push(`다른 부분(${owner})이 피벗 캐시를 가리킴`);
      if (removeCache && raw.recordsPart && t === raw.recordsPart && owner !== raw.cachePart) reasons.push(`다른 부분(${owner})이 피벗 캐시 기록을 가리킴`);
    }
  }
  // 통합 문서 확장(extLst — x14 피벗 캐시 목록 등)이 캐시 관계를 가리키면 그 확장도 이 캐시에 기댄다
  if (removeCache && raw.cachePart) {
    const spans = extSpans(wb.wbXml);
    for (const r of wb.wbRels.filter((x) => isType(x, 'pivotCacheDefinition') && resolveTarget('xl/workbook.xml', x.target) === raw.cachePart)) {
      for (const m of wb.wbXml.matchAll(new RegExp(`\\s[\\w.-]+:id="${r.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'g'))) {
        if (spans.some(([a, b]) => m.index >= a && m.index < b)) { reasons.push('통합 문서 확장(extLst)이 피벗 캐시를 가리킴'); break; }
      }
    }
  }
  return [...new Set(reasons)];
}

function extSpans(xml) {
  const out = [];
  for (const m of xml.matchAll(/<(?:[\w.-]+:)?extLst\b[\s\S]*?<\/(?:[\w.-]+:)?extLst>/g)) out.push([m.index, m.index + m[0].length]);
  return out;
}

async function describeAll(zip) {
  const wb = await workbookInfo(zip);
  const raws = await rawPivots(zip, wb);
  if (!raws.length) return [];
  const strings = await sharedStrings(zip);
  const styles = await stylesInfo(zip);
  const sheetXml = new Map();
  const out = [];
  for (const raw of raws) {
    if (!sheetXml.has(raw.sheet.part)) sheetXml.set(raw.sheet.part, (await text(zip, raw.sheet.part)) || '');
    out.push(await describe(zip, raw, { wb, strings, styles, sheetXml: sheetXml.get(raw.sheet.part) }));
  }
  const uses = new Map();
  for (const p of out) if (p.cachePart) uses.set(p.cachePart, (uses.get(p.cachePart) || 0) + 1);
  for (const p of out) {
    p.sharedCache = (uses.get(p.cachePart) || 0) > 1;
    const links = await findPivotLinks(zip, p);
    p.linked = links.length > 0;
    if (links.length) p.links = links;
  }
  return out;
}

/** 통합 문서의 피벗 모두 — 경로 또는 바이트 */
export async function readPivots(file) {
  return describeAll(await loadZip(file));
}

/** pivot = 이름(대소문자 무시) 또는 피벗 안 칸('H5'·'요약!B3'), sheet = 피벗이 있는 시트(같은 이름·칸이 여러 시트에 있을 때) */
export function findPivot(pivots, pivot, sheet) {
  const where = (p) => `${p.sheet}!${p.location}`;
  const key = String(pivot ?? '').trim();
  if (!key) throw new PivotError('PIVOT_TARGET', `고칠 피벗(pivot = 이름 또는 피벗 안 칸)을 주세요 — 이 통합 문서의 피벗: ${pivots.map((p) => `${p.name}(${where(p)})`).join(', ') || '없음'}`);
  let list = pivots.filter((p) => p.name.toLowerCase() === key.toLowerCase() && (!sheet || p.sheet === sheet));
  if (!list.length) {
    const { sheet: qs, range } = splitSheetRef(key);
    const at = parseCell(range);
    const sh = qs || sheet;
    if (at) list = pivots.filter((p) => (!sh || p.sheet === sh) && p[RAW]?.body && (inArea(p[RAW].body, at.row, at.col) || (p[RAW].page && inArea(p[RAW].page, at.row, at.col))));
  }
  if (!list.length) throw new PivotError('PIVOT_NOT_FOUND', `피벗 '${key}'${sheet ? `(시트 ${sheet})` : ''} 이(가) 없습니다 — 이 통합 문서의 피벗: ${pivots.map((p) => `${p.name}(${where(p)})`).join(', ') || '없음'}`);
  if (list.length > 1) throw new PivotError('PIVOT_AMBIGUOUS', `피벗 '${key}' 이(가) 여럿입니다(${list.map(where).join(', ')}) — sheet 를 함께 주세요`);
  return list[0];
}

// ------------------------------------------------------------------ 고칠 내용 합치기

const PATCH_KEYS = new Set(['rowFields', 'columnField', 'columnFields', 'pageFields', 'values', 'groupings', 'filters', 'sourceRange', 'sourceSheet', 'targetCell', 'targetSheet', 'name']);
const IGNORED_KEYS = new Set(['op', 'pivot', 'sheet']);
const arr = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const pageName = (x) => (typeof x === 'string' ? x : x?.field);

/**
 * 지금 피벗(readPivots 의 항목 또는 add_pivot op) + 바꿀 것 → 온전한 add_pivot op.
 * 배열 칸(rowFields·columnField·pageFields·values·groupings·filters)은 주면 통째로 바뀐다(null·[] = 없앰 — rowFields·values 는 비울 수 없음).
 * 자리(targetCell·targetSheet)·이름은 그대로 — 다른 값을 주면 거절. sourceRange 는 시트를 붙여('Data!A1:E20') 원본 시트까지 바꿀 수 있다.
 * 옮긴 필드는 다른 축(그대로 둔 것)에서 빠지고, 남은 필드에 맞지 않게 된 그대로 둔 그룹·필터는 빠진다 — notes 에 적는다
 */
export function mergePivotSpec(current, patch = {}, { notes = [] } = {}) {
  const base = current?.op === 'add_pivot' ? current : current?.spec;
  const label = current?.name || base?.name || '피벗';
  if (!base) throw new PivotError('PIVOT_UNSUPPORTED', `피벗 '${label}' 의 자리·정의를 읽지 못해 다시 만들 수 없습니다${current?.unsupported?.length ? `: ${current.unsupported.join('; ')}` : ''}`);
  const given = Object.fromEntries(Object.entries(patch || {}).filter(([k, v]) => !IGNORED_KEYS.has(k) && v !== undefined));
  const unknown = Object.keys(given).filter((k) => !PATCH_KEYS.has(k));
  if (unknown.length) throw new PivotError('PIVOT_PATCH', `피벗 고치기에서 모르는 칸: ${unknown.join(', ')} (쓸 수 있는 것: rowFields, columnField, pageFields, values, groupings, filters, sourceRange)`);
  if ('columnFields' in given && !('columnField' in given)) given.columnField = given.columnFields;
  delete given.columnFields;

  // 자리·이름은 그대로
  const cell = (a) => String(a ?? '').replace(/\$/g, '').trim().toUpperCase();
  if ('targetCell' in given && cell(given.targetCell) !== cell(base.targetCell)) throw new PivotError('PIVOT_ANCHOR', `피벗 '${label}' 의 자리(${base.targetSheet}!${base.targetCell})는 옮길 수 없습니다 — 피벗 고치기는 같은 자리에 다시 만든다(다른 자리에 두려면 add_pivot 으로 새로 만든다)`);
  if ('targetSheet' in given && String(given.targetSheet) !== base.targetSheet) throw new PivotError('PIVOT_ANCHOR', `피벗 '${label}' 을(를) 다른 시트(${given.targetSheet})로 옮길 수 없습니다 — 피벗 고치기는 같은 자리(${base.targetSheet}!${base.targetCell})에 다시 만든다`);
  if ('name' in given && String(given.name) !== base.name) throw new PivotError('PIVOT_NAME', `피벗 이름(${base.name})은 피벗 고치기에서 바꾸지 않습니다`);

  // 다시 만들 수 없는 설정: 그것을 새로 정하는 칸을 주지 않았으면 거절
  const blocked = (current?.unsupported || []).filter((r) => !blockerKeys(r).some((k) => k in given));
  if (blocked.length) {
    const how = [...new Set(blocked.flatMap(blockerKeys))];
    throw new PivotError('PIVOT_UNSUPPORTED', `피벗 '${label}' 에 그대로 다시 만들 수 없는 설정이 있어 고치지 않았습니다: ${blocked.join('; ')}${how.length ? ` — 이 설정을 바꾸려면 ${how.join('·')} 를 새로 주세요` : ''}`);
  }

  // 원본
  let srcSheet = base.sheet; let srcRange = base.sourceRange;
  if ('sourceRange' in given) {
    const { sheet, range } = splitSheetRef(given.sourceRange);
    if (!/^[A-Z]{1,3}[1-9][0-9]{0,6}(:[A-Z]{1,3}[1-9][0-9]{0,6})?$/.test(range)) throw new PivotError('PIVOT_PATCH', `sourceRange '${given.sourceRange}' 는 A1:E20 꼴(시트를 붙이면 'Data!A1:E20')이어야 합니다`);
    srcRange = range; if (sheet) srcSheet = sheet;
  }
  if ('sourceSheet' in given) srcSheet = String(given.sourceSheet);
  if (!srcSheet || !srcRange) throw new PivotError('PIVOT_PATCH', `피벗 '${label}' 의 원본을 알 수 없습니다 — sourceRange('시트!A1:E20')를 주세요`);

  // 축: 준 것은 그대로, 그대로 둔 축에서는 새로 옮긴 필드를 뺀다
  const moved = new Set([...('rowFields' in given ? arr(given.rowFields) : []), ...('columnField' in given ? arr(given.columnField) : []), ...('pageFields' in given ? arr(given.pageFields).map(pageName) : [])]);
  const carry = (list, what) => {
    const kept = list.filter((f) => !moved.has(pageName(f)));
    if (kept.length !== list.length) notes.push(`${what}에서 옮긴 필드 뺌: ${list.filter((f) => moved.has(pageName(f))).map(pageName).join(', ')}`);
    return kept;
  };
  const rowFields = 'rowFields' in given ? arr(given.rowFields) : carry(arr(base.rowFields), '행');
  const columnField = 'columnField' in given ? arr(given.columnField) : carry(arr(base.columnField), '열');
  const pageFields = 'pageFields' in given ? arr(given.pageFields) : carry(arr(base.pageFields), '보고서 필터');
  const values = 'values' in given ? arr(given.values) : arr(base.values).map((v) => ({ ...v }));
  if (!rowFields.length) throw new PivotError('PIVOT_PATCH', `피벗 '${label}' 에 행 필드(rowFields)가 하나 이상 있어야 합니다`);
  if (!values.length) throw new PivotError('PIVOT_PATCH', `피벗 '${label}' 에 값(values)이 하나 이상 있어야 합니다`);
  const axis = new Set([...rowFields, ...columnField]);

  // 그룹·필터: 준 것은 그대로, 그대로 둔 것은 지금 축에 맞는 것만
  let groupings = 'groupings' in given ? arr(given.groupings) : arr(base.groupings);
  if (!('groupings' in given)) {
    const drop = groupings.filter((g) => !axis.has(g.field));
    if (drop.length) { notes.push(`행·열에서 빠진 필드의 그룹 뺌: ${drop.map((g) => g.field).join(', ')}`); groupings = groupings.filter((g) => axis.has(g.field)); }
  }
  let filters = 'filters' in given ? arr(given.filters) : arr(base.filters).map((f) => ({ ...f }));
  if (!('filters' in given)) {
    const kept = [];
    for (const f of filters) {
      if (!axis.has(f.field)) { notes.push(`행·열에서 빠진 필드의 필터 뺌: ${f.field}`); continue; }
      if (f.kind === 'value' && 'values' in given) {
        // 값을 새로 주었으면 같은 값(필드·집계·보기 방식)을 찾아 번호를 다시 잇는다 — 없으면 뺀다
        const old = arr(base.values)[f.valueIndex ?? 0];
        const at = old ? values.findIndex((v) => v.field === old.field && v.agg === old.agg && (v.showDataAs ?? null) === (old.showDataAs ?? null)) : -1;
        if (at < 0) { notes.push(`값 필터 뺌(기준 값이 없어짐): ${f.field}`); continue; }
        kept.push({ ...f, valueIndex: at });
        continue;
      }
      kept.push(f);
    }
    filters = kept;
  }

  const op = { op: 'add_pivot', sheet: srcSheet, sourceRange: srcRange, targetSheet: base.targetSheet, targetCell: cell(base.targetCell), name: base.name, rowFields };
  if (columnField.length) op.columnField = columnField.length === 1 ? columnField[0] : columnField;
  if (pageFields.length) op.pageFields = pageFields;
  op.values = values;
  if (groupings.length) op.groupings = groupings;
  if (filters.length) op.filters = filters;
  return op;
}

// ------------------------------------------------------------------ 피벗 빼기

/**
 * 출력 칸 비우기: 본문 + 보고서 필터 줄 중 Excel 이 그린 꼴(왼쪽 칸 = 보고서 필터 필드 이름)인 줄의 이름·값 두 칸만.
 * → { ranges: 범위들(본문이 마지막), cells: 그 안에서 값·수식이 있는 칸 주소들(시트 차례) }
 */
async function clearRangesOf(zip, pivot) {
  const raw = pivot[RAW];
  const ranges = [areaRef(raw.body)];
  const sheetXml = (await text(zip, raw.sheet.part)) || '';
  const strings = await sharedStrings(zip);
  if (raw.page && pivot.pageFields.length) {
    const cells = cellsIn(sheetXml, raw.page, strings);
    const names = new Set(pivot.pageFields.map((p) => String(p.field).toLowerCase()));
    for (let r = raw.page.r0; r <= raw.page.r1; r++) {
      for (let c = raw.page.c0; c <= raw.page.c1; c += 3) {
        const t = cells.get(cellName(r, c))?.text;
        if (t !== null && t !== undefined && names.has(String(t).trim().toLowerCase())) ranges.unshift(areaRef({ r0: r, c0: c, r1: r, c1: c + 1 }));
      }
    }
  }
  const areas = ranges.map(parseArea);
  const span = areas.reduce((u, a) => ({ r0: Math.min(u.r0, a.r0), c0: Math.min(u.c0, a.c0), r1: Math.max(u.r1, a.r1), c1: Math.max(u.c1, a.c1) }));
  const cells = [];
  for (const [addr, c] of cellsIn(sheetXml, span, strings)) {
    if ((c.text === null || c.text === '') && !c.formula) continue;
    const at = parseCell(addr);
    if (areas.some((a) => inArea(a, at.row, at.col))) cells.push(addr);
  }
  return { ranges, cells };
}

/** [Content_Types].xml 에서 부분들의 Override 를 뺀다(그 밖의 글은 그대로) */
function dropOverrides(xml, parts) {
  const want = new Set([...parts].map((p) => p.toLowerCase()));
  return xml.replace(/<Override\b([^>]*?)\/?>(?:\s*<\/Override>)?/g, (all, attrs) => {
    const pn = (attrOf(attrs, 'PartName') || '').replace(/^\//, '');
    let dec = pn; try { dec = decodeURI(pn); } catch { /* 그대로 */ }
    return want.has(pn.toLowerCase()) || want.has(dec.toLowerCase()) ? '' : all;
  });
}

/** 관계 파일에서 Id 들을 뺀다 */
function dropRels(xml, ids) {
  let out = xml;
  for (const r of parseRels(xml)) if (ids.has(r.id)) out = out.replace(r.raw, '');
  return out;
}

/** workbook.xml 본문 <pivotCaches> 에서 관계 id 들의 <pivotCache> 를 뺀다(extLst 안 것은 그대로). 비면 <pivotCaches> 째 */
function dropWorkbookCaches(xml, rids) {
  const spans = extSpans(xml);
  const out = xml.replace(/<([\w.-]+:)?pivotCache\b([^>]*?)(?:\/>|>[\s\S]*?<\/\1?pivotCache>)/g, (all, _pre, attrs, at) => {
    if (spans.some(([a, b]) => at >= a && at < b)) return all;
    return rids.has(ridOf(attrs)) ? '' : all;
  });
  return out.replace(/<([\w.-]+:)?pivotCaches\b[^>]*>\s*<\/\1?pivotCaches>|<(?:[\w.-]+:)?pivotCaches\b[^>]*\/>/g, '');
}

async function writeZip(zip, outFile) {
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  const tmp = `${outFile}.${crypto.randomBytes(4).toString('hex')}.part`;
  await fs.writeFile(tmp, bytes);
  try { await fs.rename(tmp, outFile); } catch (e) { await fs.rm(tmp, { force: true }); throw e; }
}

/**
 * 피벗 하나를 뺀 통합 문서를 outFile 에 쓴다(inFile 은 그대로 — 같은 경로면 바꿔 씀). 출력 칸은 비우지 않는다(GenOffice clear_range 로 — 수식 캐시가 맞게).
 * pivot = 이름 또는 피벗 안 칸, sheet = 피벗이 있는 시트. 슬라이서·시간 표시 막대·피벗 차트가 이어져 있으면 PIVOT_LINKED.
 * → { spec: 지금 피벗의 add_pivot op, clearRange: 보고서 필터 줄까지 덮는 사각형(알림용), clearRanges: 실제로 비울 범위들(본문 + Excel 이 그린
 *     보고서 필터 칸 — 본문이 마지막), clearCells: 그 안에서 값·수식이 있는 칸 주소들, unformatRange: 숫자 서식을 지울 값 영역(값에 숫자 서식이 있던 피벗만, 없으면 null), sheet: 피벗이 있는 시트 }
 */
export async function removePivot(inFile, outFile, { pivot, sheet } = {}) {
  const zip = await loadZip(inFile);
  const pivots = await describeAll(zip);
  const target = findPivot(pivots, pivot, sheet);
  const raw = target[RAW];
  if (target.linked) throw new PivotError('PIVOT_LINKED', `피벗 '${target.name}'(${target.sheet}!${target.location})에 ${target.links.join(', ')} 이(가) 이어져 있어 고치거나 지우지 않습니다 — 그 연결을 먼저 끊어야 합니다(편집기·Excel 에서)`);
  if (!raw.body) throw new PivotError('PIVOT_UNSUPPORTED', `피벗 '${target.name}' 의 자리를 읽지 못했습니다`);
  const { ranges: clearRanges, cells: clearCells } = await clearRangesOf(zip, target);
  const removed = new Set([raw.tablePart]);

  // 1) 피벗 표 부분·그 관계, 시트의 관계
  zip.remove(raw.tablePart); zip.remove(relsPathFor(raw.tablePart));
  zip.file(raw.relsPath, dropRels(await text(zip, raw.relsPath), new Set([raw.sheetRel.id])));
  // 2) 캐시 — 다른 피벗이 같이 쓰지 않을 때만
  if (raw.cachePart && !target.sharedCache) {
    for (const p of [raw.cachePart, raw.recordsPart].filter(Boolean)) { removed.add(p); zip.remove(p); zip.remove(relsPathFor(p)); }
    const wbRelsXml = await text(zip, 'xl/_rels/workbook.xml.rels');
    const rids = new Set(parseRels(wbRelsXml).filter((r) => isType(r, 'pivotCacheDefinition') && resolveTarget('xl/workbook.xml', r.target) === raw.cachePart).map((r) => r.id));
    if (rids.size) {
      zip.file('xl/_rels/workbook.xml.rels', dropRels(wbRelsXml, rids));
      zip.file('xl/workbook.xml', dropWorkbookCaches(await text(zip, 'xl/workbook.xml'), rids));
    }
  }
  const types = await text(zip, '[Content_Types].xml');
  if (types) zip.file('[Content_Types].xml', dropOverrides(types, removed));
  await writeZip(zip, outFile);

  const all = clearRanges.map(parseArea);
  const union = all.reduce((u, a) => ({ r0: Math.min(u.r0, a.r0), c0: Math.min(u.c0, a.c0), r1: Math.max(u.r1, a.r1), c1: Math.max(u.c1, a.c1) }));
  // 옛 값 열에 숫자 서식이 있었으면(값 numFmt·백분율 보기) 그 영역의 숫자 서식도 지울 자리로 알린다 — 다른 값이 그 열에 오면 옛 서식이 남지 않게
  const { showDataAsIsPercent } = pivotTools();
  const formatted = target.values.some((v) => v.numFmt || showDataAsIsPercent(v.showDataAs));
  return { spec: target.spec, clearRange: areaRef(union), clearRanges, clearCells, unformatRange: formatted && raw.dataArea ? areaRef(raw.dataArea) : null, sheet: target.sheet };
}

// ------------------------------------------------------------------ 고치기·새로 고침

/** 임시 사본으로 바꿔 끼운다 — 이름 바꾸기가 막히면(다른 프로그램이 잠깐 연 Windows 파일 등) 덮어쓰기로 */
async function replaceFile(from, to) {
  try { await fs.rename(from, to); } catch (e) {
    if (!['EPERM', 'EBUSY', 'EACCES', 'EXDEV'].includes(e.code)) throw e;
    await fs.copyFile(from, to);
  }
}

const CLEAR_BATCH = 20000;

/** 큰 범위는 GenOffice 한 op 한도(200,000칸) 안으로 줄 단위로 나눈다 */
function splitRange(ref, maxCells = 100000) {
  const a = parseArea(ref);
  const width = a.c1 - a.c0 + 1;
  const rows = Math.max(1, Math.floor(maxCells / width));
  const out = [];
  for (let r = a.r0; r <= a.r1; r += rows) out.push(areaRef({ r0: r, c0: a.c0, r1: Math.min(a.r1, r + rows - 1), c1: a.c1 }));
  return out;
}

const fieldsText = (v) => (arr(v).length ? arr(v).map(pageName).join(' > ') : '없음');
const valuesText = (vs) => arr(vs).map((v) => `${v.name || `${AGG_KO[v.agg] || v.agg} ${v.field}`}${v.showDataAs ? `(${v.showDataAs})` : ''}`).join(', ');

/** 바뀐 것을 사람이 읽을 줄로 */
function changeLines(before, after) {
  const lines = [];
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  if (before.sheet !== after.sheet || before.sourceRange !== after.sourceRange) lines.push(`원본: ${before.sheet}!${before.sourceRange} → ${after.sheet}!${after.sourceRange}`);
  if (!same(arr(before.rowFields), arr(after.rowFields))) lines.push(`행: ${fieldsText(before.rowFields)} → ${fieldsText(after.rowFields)}`);
  if (!same(arr(before.columnField), arr(after.columnField))) lines.push(`열: ${fieldsText(before.columnField)} → ${fieldsText(after.columnField)}`);
  if (!same(arr(before.pageFields), arr(after.pageFields))) lines.push(`보고서 필터: ${fieldsText(before.pageFields)} → ${fieldsText(after.pageFields)}`);
  if (!same(arr(before.values), arr(after.values))) lines.push(`값: ${valuesText(before.values) || '없음'} → ${valuesText(after.values)}`);
  if (!same(arr(before.groupings), arr(after.groupings))) lines.push(`그룹: ${arr(before.groupings).length}개 → ${arr(after.groupings).length}개`);
  if (!same(arr(before.filters), arr(after.filters))) lines.push(`필터: ${arr(before.filters).length}개 → ${arr(after.filters).length}개`);
  return lines;
}

/**
 * 피벗 고치기·새로 고침(op = { op:'edit_pivot', pivot, sheet?, ...바꿀 것 }). 바꿀 것이 없으면 새로 고침(원본을 다시 읽어 같은 모양으로).
 * callTool(name, args) = GenOffice MCP 도구 부르기(봉투를 돌려주거나 던진다). file 은 성공했을 때만 바뀐다(같은 폴더 임시 사본에서 하고 바꿔 끼움).
 * → { plan: [사람이 읽을 줄], record: { op:'edit_pivot', name, sheet, location } }
 */
export async function editPivot(file, op, { callTool } = {}) {
  if (typeof callTool !== 'function') throw new TypeError('editPivot: callTool(name, args) 가 필요합니다');
  const { op: _op, pivot, sheet, ...patch } = op || {};
  const original = await fs.readFile(file);
  const pivots = await describeAll(await JSZip.loadAsync(original).catch(() => { throw new PivotError('NOT_XLSX', 'XLSX(zip) 파일이 아닙니다'); }));
  const target = findPivot(pivots, pivot, sheet);
  if (target.linked) throw new PivotError('PIVOT_LINKED', `피벗 '${target.name}'(${target.sheet}!${target.location})에 ${target.links.join(', ')} 이(가) 이어져 있어 고치지 않습니다 — 그 연결을 먼저 끊어야 합니다(편집기·Excel 에서)`);
  const notes = [];
  const spec = mergePivotSpec(target, patch, { notes });
  const refresh = !Object.keys(patch).some((k) => patch[k] !== undefined && PATCH_KEYS.has(k) && !['targetCell', 'targetSheet', 'name'].includes(k));

  const dir = path.dirname(file);
  const tmp = path.join(dir, `${path.basename(file, path.extname(file))}.pivot-${crypto.randomBytes(5).toString('hex')}.xlsx`);
  try {
    const removed = await removePivot(original, tmp, { pivot: target.name, sheet: target.sheet });
    // 1) 옛 출력 칸 비우기 — 값·수식이 있는 칸만 cells 꼴(value null)로. clear_range op 는 2,000칸이 넘으면 GenOffice 에서
    //    매우 느리다(5,600칸에 59초, cells 꼴은 4초 — 2026-12-03 실측) — 묶음 하나에 CLEAR_BATCH 칸씩
    for (let i = 0; i < removed.clearCells.length; i += CLEAR_BATCH) {
      await callTool('sheet_apply', { file: tmp, cells: removed.clearCells.slice(i, i + CLEAR_BATCH).map((cell) => ({ cell, sheet: removed.sheet, value: null })) });
    }
    // 2) 값 영역의 숫자 서식 지우기(다시 만든 피벗이 값 열의 서식을 다시 쓴다 — 예전 값 열 서식이 다른 값에 남지 않게).
    //    cells 꼴의 style.numberFormat:null 은 GenOffice 가 거절해서(replaceAll of null) format_range op 로
    if (removed.unformatRange) await callTool('sheet_apply', { file: tmp, ops: splitRange(removed.unformatRange).map((range) => ({ op: 'format_range', sheet: removed.sheet, range, format: { numberFormat: null } })) });
    // 3) 같은 자리·이름으로 다시 만들기(원본에 수식이 있으면 GenOffice 가 칸 고치기와 한 묶음을 거절하므로 따로)
    await callTool('sheet_apply', { file: tmp, ops: [spec] });
    // 4) 확인: 피벗 수 그대로, 같은 이름이 같은 자리에
    const after = await readPivots(tmp);
    const made = after.find((p) => p.name === spec.name && p.sheet === spec.targetSheet);
    if (!made || made.spec?.targetCell !== spec.targetCell) throw new PivotError('PIVOT_VERIFY', `피벗 '${spec.name}' 을(를) ${spec.targetSheet}!${spec.targetCell} 에 다시 만들지 못했습니다`);
    if (after.length !== pivots.length) throw new PivotError('PIVOT_VERIFY', `피벗 수가 달라졌습니다(${pivots.length} → ${after.length})`);
    await replaceFile(tmp, file);
    const plan = [
      `피벗 '${spec.name}'(${spec.targetSheet}!${target.location}) ${refresh ? '새로 고침' : '고침'} → ${made.location} · 원본 ${spec.sheet}!${spec.sourceRange}`,
      ...changeLines(target.spec, spec),
      ...notes,
      ...(target.notes || []).map((n) => `모양 바뀜: ${n}`),
    ];
    return { plan, record: { op: 'edit_pivot', name: spec.name, sheet: spec.targetSheet, location: made.location, ...(refresh ? { refresh: true } : {}) } };
  } finally {
    // 뒷정리는 결과를 바꾸지 않는다(바꿔 끼운 뒤 임시 파일 지우기가 잠깐 막혀도 성공은 성공)
    await fs.rm(tmp, { force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
  }
}
