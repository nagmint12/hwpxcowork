// 문서별 첨부함: data/docs/<id>/attachments/<aid><ext> 에 원본을, <aid>.text.txt 에 뽑은 글을 둔다.
// 사용자가 준 파일 이름은 표시용으로만 쓰고 경로에는 절대 쓰지 않는다(aid + 안전한 확장자).
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { removeFile } from './fs-safe.js';
import { skillText } from './skill-archive.js';
import { archiveKind } from './archive.js';
import { wordDocText } from './word-doc.js';
import { parseUntrusted } from './attach-parse.js';   // [2026-12-11] 글 뽑기·HWP 바꾸기는 떨어진 작업자에서
import { openMaxBytes, sizeText } from './upload-limits.js';   // [2026-12-11] 서버가 메모리에 올려 여는 첨부의 최대(그보다 큰 첨부는 저장·내려받기만)

const KIND_BY_EXT = {
  '.skill': 'skill',
  '.xlsx': 'sheet', '.xlsm': 'sheet', '.csv': 'sheet', '.tsv': 'sheet',
  '.txt': 'text', '.md': 'text', '.json': 'text', '.svg': 'text',   // SVG 는 글(원문)로 — 그림 제안(svg)의 원문·내려받기는 octet-stream
  '.docx': 'doc', '.pptx': 'doc', '.hwpx': 'doc',
  '.doc': 'doc',   // [2026-12-09] Word 97–2003 바이너리 — 본문 글은 server/word-doc.js
  '.pdf': 'pdf',
  '.png': 'image', '.jpg': 'image', '.jpeg': 'image', '.gif': 'image', '.webp': 'image', '.bmp': 'image',
  // [2026-12-09] 압축 — 서버가 풀어 안의 파일을 따로 첨부로 더한다(server/archive-service.js). 머리 바이트가 맞지 않으면 'other'(save)
  '.zip': 'archive', '.tar': 'archive', '.gz': 'archive', '.tgz': 'archive',
};
const MIME_BY_EXT = {
  '.skill': 'application/zip',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
  '.csv': 'text/csv', '.tsv': 'text/tab-separated-values', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.hwpx': 'application/vnd.hancom.hwpx', '.pdf': 'application/pdf',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.doc': 'application/msword',
  '.zip': 'application/zip', '.tar': 'application/x-tar', '.gz': 'application/gzip', '.tgz': 'application/gzip',
};

/** 확장자: 영문·숫자 1~8자만, 아니면 '' */
export function safeExt(name) {
  const m = /\.([A-Za-z0-9]{1,8})$/.exec(String(name || ''));
  return m ? `.${m[1].toLowerCase()}` : '';
}
export function kindOf(ext) { return KIND_BY_EXT[ext] || 'other'; }
export function mimeOf(ext) { return MIME_BY_EXT[ext] || 'application/octet-stream'; }

/** 표시용 이름: 경로 조각·제어 문자 제거, 200자 */
export function displayName(name) {
  let s = String(name || '').replace(/[\u0000-\u001f\u007f]/g, '').split(/[\\/]/).pop().trim();
  if (!s || s === '.' || s === '..') s = 'file';
  return [...s].slice(0, 200).join('');
}

export class Attachments {
  constructor({ docsDir, cfg, docDir = null }) {
    this.docsDir = docsDir;
    this.docDir = docDir;
    this.cfg = cfg || null;
  }

  /** [2026-12-11] 이 크기를 넘는 첨부는 서버가 열지 않는다(글 뽑기·HWP 바꾸기·그림 넣기·AI 에 보내기 — 내려받기는 파일에서 흘려 보낸다) */
  get openMax() { return openMaxBytes(this.cfg); }
  tooBig(entry, size) {
    return Object.assign(new Error(`「${String(entry?.name || '').slice(0, 80)}」(${sizeText(size)})은 커서 서버에서 열지 않습니다(${sizeText(this.openMax)}까지) — 내려받아 쓰세요`), { code: 'ATTACH_TOO_BIG', status: 413 });
  }

  dir(docId) { return path.join(this.docDir ? this.docDir(docId) : path.join(this.docsDir, docId), 'attachments'); }
  filePath(docId, entry) { return path.join(this.dir(docId), path.basename(entry.file)); }
  textPath(docId, entry) { return path.join(this.dir(docId), `${path.basename(entry.aid)}.text.txt`); }
  /** [2026-12-11] HWP 첨부를 올릴 때 작업자가 바꿔 둔 HWPX(곁 파일) — 서버 본 프로세스는 HWP 를 다시 바꾸지 않는다 */
  convPath(docId, entry) { return path.join(this.dir(docId), `${path.basename(entry.aid)}.conv.hwpx`); }

  /** 원본 저장 + 글 뽑기. 반환: meta.attachments 항목(by/at 은 호출자가 채움) */
  async save(docId, aid, name, bytes) {
    const ext = safeExt(name); let kind = kindOf(ext);
    // 이름만 압축이고 바이트가 압축이 아니면 보통 파일(풀지 않는다 — 확장자와 머리 바이트가 함께 맞을 때만 압축)
    if (kind === 'archive' && !archiveKind(String(name || ''), bytes)) kind = 'other';
    const entry = { aid, name: displayName(name), size: bytes.length, mime: mimeOf(ext), kind, file: `${aid}${ext}`, text: null };
    fs.mkdirSync(this.dir(docId), { recursive: true });
    fs.writeFileSync(this.filePath(docId, entry), bytes);
    // [2026-12-11] 큰 첨부(서버가 여는 한도 위)는 저장만 — 작업자로 옮기는 것만으로도 메모리를 그만큼 더 쓴다
    if (bytes.length > this.openMax) {
      entry.error = `파일이 커서(${sizeText(bytes.length)}) 글을 뽑지 않았습니다 — 내려받아 쓰세요`;
      if (ext === '.hwp') entry.converted = 'failed';
      return entry;
    }
    try {
      // [hwpx-cowork] 2026-12-11 밖에서 들어온 파일을 여는 일은 떨어진 작업자에서(server/attach-parse.js — 이상한 파일이 서버 본 프로세스를 멈추지 않게).
      // HWP 는 작업자가 HWPX 로 바꾼 것을 곁 파일로 둔다(엔진 보기·문서 끼워 넣기가 이것을 읽는다 — engineBytes). 못 바꾸면 'failed' 표시
      const { out: r, hwpx, convertFailed } = await parseUntrusted(bytes, ext, { name: entry.name });
      if (hwpx) { fs.writeFileSync(this.convPath(docId, entry), hwpx); entry.converted = 'hwpx'; }
      else if (convertFailed) entry.converted = 'failed';
      if (r && r.text != null) {
        fs.writeFileSync(this.textPath(docId, entry), r.text, 'utf-8');
        entry.text = { chars: r.text.length, truncated: !!r.truncated };
        if (r.sheets) entry.text.sheets = r.sheets;
      }
      if (r && r.error) entry.error = r.error;
    } catch (e) {
      entry.error = `글을 뽑지 못했습니다: ${e.message}`;
      if (ext === '.hwp') entry.converted = 'failed';   // 작업자가 시간·메모리 한도로 멈춘 HWP — 본 프로세스에서 다시 바꾸지 않는다
    }
    return entry;
  }

  /**
   * [2026-12-11] 엔진이 열 바이트: HWP 첨부는 올릴 때 바꿔 둔 HWPX. { bytes, converted, failed } —
   * failed = 올릴 때 바꾸지 못한 HWP(부르는 쪽이 거절), 곁 파일도 표시도 없는 HWP = 12-11 전에 올린 첨부(부르는 쪽이 예전처럼 바꾼다)
   */
  engineBytes(docId, entry) {
    if (entry.converted === 'hwpx') { try { return { bytes: fs.readFileSync(this.convPath(docId, entry)), converted: true, failed: false }; } catch { /* 곁 파일이 없으면 원본 */ } }
    return { bytes: this.bytes(docId, entry), converted: false, failed: entry.converted === 'failed' };
  }

  bytes(docId, entry) {
    const file = this.filePath(docId, entry);
    const size = fs.statSync(file).size;   // 없으면 ENOENT — 부르는 쪽이 '첨부 파일이 없습니다'로
    if (size > this.openMax) throw this.tooBig(entry, size);
    return fs.readFileSync(file);
  }

  /** [2026-12-09] 뽑은 글 자리에 글을 쓴다(압축 첨부의 안 파일 목록 — 풀고 aid 를 정한 뒤). entry.text 를 채운다 */
  writeText(docId, entry, text) {
    fs.mkdirSync(this.dir(docId), { recursive: true });
    fs.writeFileSync(this.textPath(docId, entry), text, 'utf-8');
    entry.text = { chars: text.length, truncated: false };
    return entry;
  }

  /** 뽑아 둔 글(없으면 null). 호출자가 명시한 max만 적용한다. */
  readText(docId, entry, max) {
    if (!entry.text) return { text: null, truncated: false };
    let text;
    try { text = fs.readFileSync(this.textPath(docId, entry), 'utf-8'); } catch { return { text: null, truncated: false }; }
    const lim = max == null ? Infinity : Math.max(1, Number(max) || Infinity);
    const cut = text.length > lim;
    return { text: cut ? text.slice(0, lim) : text, truncated: cut || !!entry.text.truncated };
  }

  /** 과거에 잘린 캐시는 원본에서 복원한다. 조회 중 원본·캐시·메타데이터를 쓰지 않는다. */
  async fullText(docId, entry) {
    const cached = this.readText(docId, entry);
    if (cached.text != null && !cached.truncated) return { ...cached, ...(entry.text?.sheets ? { sheets: structuredClone(entry.text.sheets) } : {}) };
    if (Number(entry.size) > this.openMax) return { text: null, truncated: false, error: this.tooBig(entry, entry.size).message };
    try {
      // [2026-12-11] 다시 뽑기도 작업자에서(바꿔 둔 HWPX 가 있으면 그것에서)
      const src = this.engineBytes(docId, entry);
      const { out: result } = await parseUntrusted(src.bytes, src.converted ? '.hwpx' : safeExt(entry.file || entry.name), { maxChars: Infinity, name: entry.name });
      return { ...result, text: result?.text ?? null, truncated: !!result?.truncated };
    } catch (error) {
      return { text: null, truncated: false, error: `글을 뽑지 못했습니다: ${error.message}` };
    }
  }

  remove(docId, entry) {
    for (const f of [this.filePath(docId, entry), this.textPath(docId, entry), this.convPath(docId, entry)]) { try { removeFile(f); } catch { /* ignore */ } }
  }
}

// ───────── 글 뽑기 ─────────

/** 반환: { text, truncated, sheets? } | { text:null, error? } */
export async function extractText(bytes, ext, { maxChars = Infinity, name = '' } = {}) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let out;
  switch (ext) {
    case '.skill': out = await skillText(buf); break;
    case '.xlsx': case '.xlsm': out = await fromXlsx(buf); break;
    case '.csv': out = fromDelimited(decodeText(buf), ',', name); break;
    case '.tsv': out = fromDelimited(decodeText(buf), '\t', name); break;
    case '.txt': case '.md': case '.json': case '.svg': out = { text: decodeText(buf) }; break;
    case '.docx': out = await fromDocx(buf); break;
    case '.pptx': out = await fromPptx(buf); break;
    case '.hwpx': out = await fromHwpx(buf); break;
    case '.hwp': out = await fromHwp(buf); break;   // [2026-12-09] 웹에서 받은 HWP 서식·자료도 읽게(편집기 엔진으로 HWPX 로 바꿔 읽는다)
    case '.doc': out = wordDocText(buf); break;     // [2026-12-09] Word 97–2003 — 본문 글만(server/word-doc.js)
    case '.pdf': out = await fromPdf(buf); break;
    default: return { text: null };
  }
  if (!out || out.text == null) return out || { text: null };
  let text = out.text.replace(/\r\n?/g, '\n');
  let truncated = false;
  if (text.length > maxChars) { text = text.slice(0, maxChars); truncated = true; }
  return { ...out, text, truncated };
}

/** UTF-8(BOM 처리) → 깨지면 EUC-KR */
export function decodeText(buf) {
  if (buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF) return new TextDecoder('utf-8').decode(buf.subarray(3));
  if (buf[0] === 0xFF && buf[1] === 0xFE) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xFE && buf[1] === 0xFF) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { /* EUC-KR 재시도 */ }
  return new TextDecoder('euc-kr').decode(buf);
}

const pad2 = (n) => String(n).padStart(2, '0');
function ymd(d) { return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; }
function num(n) { return Number.isInteger(n) ? String(n) : String(Math.round(n * 1e10) / 1e10); }

function cellText(v) {
  if (v == null) return '';
  if (v instanceof Date) return ymd(v);
  if (typeof v === 'number') return num(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'object') {
    if ('result' in v || 'formula' in v || 'sharedFormula' in v) return cellText(v.result);
    if (Array.isArray(v.richText)) return v.richText.map((r) => r.text || '').join('');
    if ('text' in v) return cellText(v.text);
    if ('error' in v) return String(v.error);
    return '';
  }
  return String(v);
}

const tsvCell = (s) => String(s).replace(/[\t\r\n]+/g, ' ');

function sheetBlock(name, grid) {
  // 끝의 빈 행·열은 뺀다
  let rows = grid.length; while (rows > 0 && !grid[rows - 1].some((c) => c !== '')) rows--;
  let cols = 0; for (let r = 0; r < rows; r++) { let c = grid[r].length; while (c > 0 && grid[r][c - 1] === '') c--; cols = Math.max(cols, c); }
  const lines = [`## 시트: ${name} (${rows}×${cols})`];
  for (let r = 0; r < rows; r++) { const row = grid[r].slice(0, cols); let c = row.length; while (c > 0 && row[c - 1] === '') c--; lines.push(row.slice(0, c).map(tsvCell).join('\t')); }
  return { text: lines.join('\n'), info: { name, rows, cols } };
}

async function fromXlsx(buf) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf);
  const blocks = []; const sheets = [];
  for (const ws of wb.worksheets) {
    const grid = [];
    ws.eachRow({ includeEmpty: false }, (row, rn) => {
      const cells = [];
      row.eachCell({ includeEmpty: false }, (cell, cn) => {
        if (cell.isMerged && cell.master && cell.master.address !== cell.address) return; // 합친 셀은 첫 칸에만
        cells[cn - 1] = cellText(cell.value);
      });
      grid[rn - 1] = Array.from(cells, (x) => x ?? '');
    });
    const full = Array.from(grid, (r) => r || []);
    const b = sheetBlock(ws.name, full); blocks.push(b.text); sheets.push(b.info);
  }
  return { text: blocks.join('\n\n'), sheets };
}

/** CSV/TSV → 시트 하나 */
function fromDelimited(text, delim, name) {
  const rows = parseDelimited(text, delim);
  const sheetName = String(name || '').replace(/\.[^.]+$/, '') || (delim === ',' ? 'CSV' : 'TSV');
  const b = sheetBlock(sheetName, rows);
  return { text: b.text, sheets: [b.info] };
}

export function parseDelimited(text, delim = ',') {
  const rows = []; let row = []; let cell = ''; let q = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') { q = true; continue; }
    if (ch === delim) { row.push(cell); cell = ''; continue; }
    if (ch === '\r') continue;
    if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; continue; }
    cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e]));
}

/** docx: 문단 + 표(탭 구분) */
async function fromDocx(buf) {
  const zip = await JSZip.loadAsync(buf);
  const f = zip.file('word/document.xml'); if (!f) return { text: null, error: 'word/document.xml 이 없습니다' };
  const xml = await f.async('string');
  const out = []; const tables = []; let para = null; let inRun = 0; let inT = false;
  const cellOf = () => { const t = tables[tables.length - 1]; return t && t.cell; };
  const re = /<(\/?)(w:p|w:r|w:t|w:tab|w:br|w:cr|w:tbl|w:tr|w:tc)(?=[\s/>])[^>]*?(\/?)>|<[^>]*>|([^<]+)/g;
  let m;
  while ((m = re.exec(xml))) {
    const [, close, name, self, txt] = m;
    if (txt != null) { if (inT && para !== null) para += unescapeXml(txt); continue; }
    if (!name) continue;
    const opening = !close; const selfClose = !!self;
    switch (name) {
      case 'w:p':
        if (opening && !selfClose) para = '';
        else if (!opening || selfClose) {
          const p = selfClose ? '' : (para ?? '');
          const cell = cellOf();
          if (cell) cell.push(p); else out.push(p);
          para = null;
        }
        break;
      case 'w:r': if (opening && !selfClose) inRun++; else if (!opening) inRun = Math.max(0, inRun - 1); break;
      case 'w:t': if (opening && !selfClose) inT = true; else if (!opening) inT = false; break;
      case 'w:tab': if (inRun && para !== null) para += cellOf() ? ' ' : '\t'; break;
      case 'w:br': case 'w:cr': if (inRun && para !== null) para += cellOf() ? ' ' : '\n'; break;
      case 'w:tbl':
        if (opening && !selfClose) tables.push({ rows: [], row: null, cell: null });
        else if (!opening) {
          const t = tables.pop();
          const lines = t.rows.map((r) => r.map(tsvCell).join('\t'));
          const parent = cellOf();
          if (parent) parent.push(lines.join(' / ')); else { out.push(...lines); }
        }
        break;
      case 'w:tr': { const t = tables[tables.length - 1]; if (!t) break; if (opening && !selfClose) t.row = []; else if (!opening && t.row) { t.rows.push(t.row); t.row = null; } break; }
      case 'w:tc': { const t = tables[tables.length - 1]; if (!t) break; if (opening && !selfClose) t.cell = []; else if (!opening && t.cell) { (t.row || (t.row = [])).push(t.cell.filter((x) => x !== '').join(' ')); t.cell = null; } break; }
      default: break;
    }
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

/** pptx: 슬라이드별 글 */
async function fromPptx(buf) {
  const zip = await JSZip.loadAsync(buf);
  const names = Object.keys(zip.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)[1]) - Number(/(\d+)\.xml$/.exec(b)[1]));
  const blocks = [];
  for (const n of names) {
    const xml = await zip.file(n).async('string');
    const paras = [];
    for (const pm of xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)) {
      let s = '';
      for (const tm of pm[1].matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/>/g)) s += tm[1] != null ? unescapeXml(tm[1]) : '\n';
      if (s.trim()) paras.push(s);
    }
    blocks.push(`## 슬라이드 ${/(\d+)\.xml$/.exec(n)[1]}\n${paras.join('\n')}`);
  }
  return { text: blocks.join('\n\n') };
}

/** [2026-12-09] hwp(한/글 5 바이너리): 편집기 엔진으로 HWPX 로 바꿔 같은 길로 읽는다(못 읽으면 글 없음 + 까닭) */
async function fromHwp(buf) {
  try { const { hwpToHwpxInEngine } = await import('./toc-engine.js'); return await fromHwpx(hwpToHwpxInEngine(buf)); }
  catch (e) { return { text: null, error: `HWP 를 읽지 못했습니다: ${String(e?.message || e).slice(0, 200)}` }; }
}

/** hwpx: 엔진으로 문단 글(표는 탭 구분 행) */
async function fromHwpx(buf) {
  const { HwpxDoc } = await import('../engine/doc.js');
  const doc = await HwpxDoc.load(buf);
  const paras = doc.paragraphs({ view: 'final', nested: true });
  let tables = [];
  try { tables = typeof doc.tables === 'function' ? doc.tables() : []; } catch { tables = []; }
  const byRef = new Map();
  for (const t of tables) { if (!byRef.has(t.ref)) byRef.set(t.ref, []); byRef.get(t.ref).push(t); }
  const inTable = new Set(tables.flatMap((t) => [...(t.cells || []).flatMap((c) => c.refs || []), ...(t.caption ? [t.caption.ref] : [])]));
  const lines = [];
  for (const p of paras) {
    if (inTable.has(p.ref)) continue;
    if (p.where === '본문' || !tables.length) { if (p.text.trim() || p.where === '본문') lines.push(p.text); }
    for (const t of byRef.get(p.ref) || []) {
      if (t.caption?.text) lines.push(t.caption.text);
      const grid = Array.from({ length: t.rows || 0 }, () => Array(t.cols || 0).fill(''));
      for (const c of t.cells || []) if (grid[c.row] && c.col < grid[c.row].length) grid[c.row][c.col] = c.text || '';
      for (const r of grid) lines.push(r.map(tsvCell).join('\t'));
    }
  }
  return { text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() };
}

/** pdf: unpdf(pdf.js) 로 쪽별 글. 글이 없으면(스캔본) text=null */
async function fromPdf(buf) {
  let mod;
  try { mod = await import('unpdf'); } catch { return { text: null, error: 'PDF 글 뽑기 모듈(unpdf)이 없습니다' }; }
  try {
    const pdf = await mod.getDocumentProxy(new Uint8Array(buf));
    const r = await mod.extractText(pdf, { mergePages: false });
    const pages = Array.isArray(r.text) ? r.text : [String(r.text || '')];
    if (!pages.some((t) => t.trim())) return { text: null, error: 'PDF 에서 글을 찾지 못했습니다(스캔본일 수 있음)' };
    return { text: pages.map((t, i) => `## 쪽 ${i + 1}\n${t.trim()}`).join('\n\n') };
  } catch (e) { return { text: null, error: `PDF 를 읽지 못했습니다: ${e.message}` }; }
}
