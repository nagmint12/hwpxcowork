// [hwpx-cowork 2026-12-18] Word(DOCX) 기관 서식과 HWPX 꼴 편집 — PPT(pptx-agency.mjs, 12-15)와 같은 생각을 Word 에(사용자 지시 2026-12-18
// '워드도 똑같이 hwpx처럼 편집되게, 기관서식기능도 동일하게').
// 주소 = 블록 번호(GenOffice docs_read 의 index, 'b12'·12·'[블록 12]' 다 받는다). 예시 주소는 skill 예시 문서의 블록 번호.
// 서버 op(서버가 사본에 직접 쓴다):
//   insert_document {attachment, resource?, from?, to?, after?, fill?, new_section?}  예시 범위 넣기(서식·번호·그림·각주 함께)
//   applyTemplate {attachment, example?, styles?, page?, header_footer?}              예시 서식 들이기(스타일·용지·머리말·꼬리말)
//   agency_macro {attachment, name, after?, fill?}                                     학습한 예시 범위(매크로) 넣기
//   replace {at, with|text, find?, occurrence?, row?, col?} · insert {after, text|paragraphs, style?} · format {at, style}
// 글자 모양은 그 자리 run 의 것(문단 전체를 바꾸면 그 문단에서 글자가 가장 많은 run 의 모양) — HWPX baseCharPr 와 같은 뜻.
import JSZip from 'jszip';
import {
  W_NS, parseXml, ensureMainPart, kids, kid, all, wAll, wa, setWa, wEl, remove, putOrdered, canon, openDocx, saveDocx, partText, setText, domOf, touch,
  scanBlocks, rootNs, fragmentDoc, fragmentXml, mergeRootNs, paraText, blockText, tableCells, inside, mainParts, relsOf, relPart, REL,
  partBytes, setBinary, contentTypeOf, setContentType, addRel, absTarget, relsPathOf, removePart, serializeXml, DocxError, newDom, ensurePr,
  partCopier,
} from './docx-package.mjs';
import { DocxImporter, idState, acceptRevisions, stripComments, styleName, nameKey } from './docx-import.mjs';

const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const fail = (message, code = 'DOCX_SKILL') => new DocxError(code, message);
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// ---------- 주소 ----------
/** 12 · '12' · 'b12' · '[블록 12]' · '블록 12' → 12 (못 읽으면 null) */
export function blockNo(v) {
  if (typeof v === 'number') return Number.isInteger(v) && v >= 0 ? v : null;
  const m = /^\[?\s*(?:b|블록\s*)?(\d{1,6})\s*\]?$/i.exec(String(v ?? '').trim());
  return m ? Number(m[1]) : null;
}
export const bRef = (i) => `b${i}`;
/** at 목록 — 'b3' · [3,4] · 'b3..b9' · {from,to} → 블록 번호 배열 */
export function blockList(at, where) {
  if (Array.isArray(at)) return at.flatMap((x) => blockList(x, where));
  if (at && typeof at === 'object') { const a = blockNo(at.from), b = blockNo(at.to ?? at.from); if (a == null || b == null || b < a) throw fail(`${where}: at {from,to} 가 블록 번호가 아니다`, 'BAD_OPS'); return Array.from({ length: b - a + 1 }, (_, k) => a + k); }
  const range = /^(.+?)\s*\.\.\s*(.+)$/.exec(String(at ?? ''));
  if (range) { const a = blockNo(range[1]), b = blockNo(range[2]); if (a == null || b == null || b < a) throw fail(`${where}: 범위 「${clip(at, 30)}」 를 읽지 못했다('b3..b9')`, 'BAD_OPS'); return Array.from({ length: b - a + 1 }, (_, k) => a + k); }
  const n = blockNo(at);
  if (n == null) throw fail(`${where}: 블록 주소 「${clip(JSON.stringify(at), 30)}」 를 읽지 못했다 — 블록 번호(12 · 'b12')`, 'BAD_OPS');
  return [n];
}

// ---------- 예시 블록(DOM) ----------
function sdtChildParts(sdt) {
  const acc = [];
  const walk = (n) => { for (const c of kids(n)) { if (c.localName === 'sdt' || c.localName === 'sdtContent') walk(c); else acc.push(c); } };
  const content = kid(sdt, 'sdtContent'); if (content) walk(content);
  return acc.filter((c) => c.localName === 'p' || c.localName === 'tbl');
}
/** 예시 문서 DOM 의 블록 — [{node, sdt?}] (번호 = GenOffice index) */
export function domBlocks(doc) {
  const body = wAll(doc, 'body')[0];
  if (!body) throw fail('예시에 본문이 없다');
  const out = [];
  for (const el of kids(body)) {
    if (el.localName === 'sdt') { const parts = sdtChildParts(el); if (parts.length >= 2) { for (const p of parts) out.push({ node: p, sdt: el }); continue; } }
    out.push({ node: el });
  }
  return out;
}
/**
 * [hwpx-cowork] 2026-12-20 W1 — 여러 블록을 담은 내용 컨트롤(w:sdt)의 앞쪽 조각만 범위에 들면 컨트롤을 남기고 범위 끝에서 닫는다
 * (HWPX 누름틀 남기기 engine/agency/snippet.js dropUnpairedFields {closeClickHere} 와 같은 뜻 — 예전: 컨트롤 없이 블록만 넣었다).
 * sdt 를 통째로 복사한 뒤 범위 밖 조각(과 그 뒤 잎 — 책갈피 끝 등)을 지우고, 안이 빈 안쪽 sdt 를 걷는다. 안쪽 sdt 짜임은 그대로 남는다.
 * → { node: 사본 sdt, parts: 남긴 조각의 사본(원래 조각 차례대로) }
 */
function sdtSlice(frag, sdt, keep) {
  const leaves = (root) => { const acc = []; const walk = (n) => { for (const c of kids(n)) { if (c.localName === 'sdt') { const ct = kid(c, 'sdtContent'); if (ct) walk(ct); } else if (c.localName === 'sdtContent') walk(c); else acc.push(c); } }; const ct = kid(root, 'sdtContent'); if (ct) walk(ct); return acc; };
  const node = frag.importNode(sdt, true);
  const oLeaves = leaves(sdt), cLeaves = leaves(node);
  let lastKept = -1;
  oLeaves.forEach((o, i) => { if (keep.has(o)) lastKept = i; });
  const parts = [];
  oLeaves.forEach((o, i) => { if (keep.has(o)) parts.push(cLeaves[i]); else if (i > lastKept) remove(cLeaves[i]); });
  const prune = (n) => { for (const c of kids(n)) { if (c.localName === 'sdt') { const ct = kid(c, 'sdtContent'); if (ct) prune(ct); if (!ct || !leaves(c).some((x) => x.localName === 'p' || x.localName === 'tbl')) remove(c); } else if (c.localName === 'sdtContent') prune(c); } };
  prune(kid(node, 'sdtContent') || node);
  return { node, parts };
}
/** 남긴 sdt 사본 가운데 fill 로 블록을 모두 잃은 것을 걷는다(빈 sdtContent 를 남기지 않는다) */
const dropEmptySdt = (sdts) => { let n = 0; for (const s of sdts) if (s.parentNode && !wAll(s, 'p').length && !wAll(s, 'tbl').length) { remove(s); n++; } return n; };
const hasObject = (n) => wAll(n, 'drawing').length + wAll(n, 'pict').length + wAll(n, 'object').length > 0;

// ---------- 글 쓰기 ----------
/** 문단의 글 run — 고친 사본 안(글상자 문단·지운 글 밖) */
function textRuns(p) {
  return wAll(p, 'r').filter((r) => !inside(r, 'del', p) && !inside(r, 'moveFrom', p) && !insideNestedP(r, p));
}
function insideNestedP(n, p) { for (let x = n.parentNode; x && x !== p; x = x.parentNode) if (x.localName === 'p' && x.namespaceURI === W_NS) return true; return false; }
const TEXT_KIDS = new Set(['t', 'tab', 'cr', 'sym', 'noBreakHyphen', 'softHyphen', 'fldChar', 'instrText', 'delText', 'delInstrText', 'lastRenderedPageBreak']);
const runChars = (r) => kids(r).reduce((n, c) => n + (c.localName === 't' ? c.textContent.length : c.localName === 'tab' ? 1 : 0), 0);
function dominantRun(runs) { let best = null, n = -1; for (const r of runs) { const k = runChars(r); if (k > n) { n = k; best = r; } } return best; }
function newRun(doc, rPr, text) {
  const r = wEl(doc, 'r');
  if (rPr) r.appendChild(rPr.cloneNode(true));
  let buf = '';
  const flush = () => { if (!buf) return; const t = wEl(doc, 't'); t.setAttributeNS(XML_NS, 'xml:space', 'preserve'); t.appendChild(doc.createTextNode(buf)); r.appendChild(t); buf = ''; };
  for (const ch of String(text)) {
    if (ch === '\t') { flush(); r.appendChild(wEl(doc, 'tab')); } else if (ch === '\n') { flush(); r.appendChild(wEl(doc, 'br')); } else buf += ch;
  }
  flush();
  return r;
}
function dropEmptyHolders(p) {
  for (const h of [...wAll(p, 'hyperlink'), ...wAll(p, 'ins'), ...wAll(p, 'smartTag'), ...wAll(p, 'fldSimple')]) if (!h.parentNode || kids(h).filter((k) => k.localName !== 'rPr' && k.localName !== 'smartTagPr').length === 0) remove(h);
}
/** 문단 글 전체를 text 로 — 그림·각주 표지·쪽 나눔 run 은 남긴다. 글자 모양 = 가장 글자가 많던 run */
export function setParagraphText(p, text) {
  const doc = p.ownerDocument, runs = textRuns(p);
  const dom = dominantRun(runs);
  const rPr = dom && kid(dom, 'rPr') ? kid(dom, 'rPr').cloneNode(true) : null;
  if (rPr) for (const k of kids(rPr)) if (['ins', 'del', 'rPrChange', 'moveFrom', 'moveTo'].includes(k.localName)) remove(k);
  const textRunsNow = runs.filter((r) => kids(r).some((c) => TEXT_KIDS.has(c.localName) || (c.localName === 'br' && !['page', 'column'].includes(wa(c, 'type')))));
  const fresh = newRun(doc, rPr, text);
  const first = textRunsNow[0];
  if (first) first.parentNode.insertBefore(fresh, first);
  else { const after = kids(p).find((c) => c.localName !== 'pPr'); if (after) p.insertBefore(fresh, after); else p.appendChild(fresh); }
  // 글 run 이 하이퍼링크 안에 있었으면 새 run 은 그 링크 안 — 링크는 남는다(첫 run 자리)
  for (const r of textRunsNow) {
    for (const c of kids(r)) if (TEXT_KIDS.has(c.localName) || (c.localName === 'br' && !['page', 'column'].includes(wa(c, 'type')))) remove(c);
    if (!kids(r).some((c) => c.localName !== 'rPr')) remove(r);
  }
  dropEmptyHolders(p);
  return p;
}
/** 글만 담은 같은 꼴 새 문단(문단 모양 + 글자 모양) */
export function bareParagraph(proto, text) {
  const doc = proto.ownerDocument; const p = wEl(doc, 'p');
  const pPr = kid(proto, 'pPr');
  if (pPr) { const c = pPr.cloneNode(true); for (const k of kids(c)) if (['sectPr', 'pPrChange'].includes(k.localName)) remove(k); p.appendChild(c); }
  const dom = dominantRun(textRuns(proto));
  const rPr = dom && kid(dom, 'rPr') ? kid(dom, 'rPr').cloneNode(true) : null;
  if (rPr) for (const k of kids(rPr)) if (['ins', 'del', 'rPrChange'].includes(k.localName)) remove(k);
  p.appendChild(newRun(doc, rPr, text));
  return p;
}
/** 문단 p 를 lines 로 — 첫 줄은 p, 다음 줄은 같은 꼴 새 문단(p 뒤) → 새로 생긴 문단 수 */
function setParagraphLines(p, lines) {
  setParagraphText(p, lines[0] ?? '');
  let at = p;
  for (const line of lines.slice(1)) { const q = bareParagraph(p, line); at.parentNode.insertBefore(q, at.nextSibling); at = q; }
  return lines.length - 1;
}
/** 칸(tc)의 글 — 줄마다 칸 문단 */
function setCellText(tc, text) {
  const lines = String(text).split('\n');
  let ps = kids(tc, 'p');
  if (!ps.length) { const p = wEl(tc.ownerDocument, 'p'); tc.appendChild(p); ps = [p]; }
  ps.forEach((p, k) => { if (k < lines.length) setParagraphText(p, lines[k]); else remove(p); });
  let at = ps[Math.min(ps.length, lines.length) - 1];
  for (const line of lines.slice(ps.length)) { const q = bareParagraph(at, line); at.parentNode.insertBefore(q, at.nextSibling); at = q; }
}
/** 문단 안 [s,e) 를 w 로 — 그 자리 run 의 글자 모양, 줄바꿈이 들면 문단째 다시 쓴다 */
function spliceText(p, s, e, w) {
  const segs = [];
  let pos = 0;
  for (const r of textRuns(p)) for (const c of kids(r)) {
    if (c.localName === 't') { segs.push({ t: c, start: pos, len: c.textContent.length }); pos += c.textContent.length; }
    else if (c.localName === 'tab') { segs.push({ other: true, start: pos, len: 1 }); pos += 1; }
    else if ((c.localName === 'br' && !['page', 'column'].includes(wa(c, 'type'))) || c.localName === 'cr') { segs.push({ other: true, start: pos, len: 1 }); pos += 1; }
  }
  const touched = segs.filter((g) => g.start < e && g.start + g.len > s || (g.len === 0 && g.start === s));
  const startSeg = segs.find((g) => g.t && g.start <= s && s < g.start + g.len) || (s === pos && segs.filter((g) => g.t).at(-1));
  if (/\n/.test(w) || !startSeg || touched.some((g) => g.other)) {
    const text = paraText(p); setParagraphText(p, text.slice(0, s) + w + text.slice(e)); return;
  }
  for (const g of touched) {
    const v = g.t.textContent, a = Math.max(0, s - g.start), b = Math.min(g.len, e - g.start);
    const nv = g === startSeg ? v.slice(0, a) + w + v.slice(b) : v.slice(0, a) + v.slice(b);
    while (g.t.firstChild) g.t.removeChild(g.t.firstChild);
    g.t.appendChild(g.t.ownerDocument.createTextNode(nv));
    g.t.setAttributeNS(XML_NS, 'xml:space', 'preserve');
  }
  if (!touched.includes(startSeg)) { const v = startSeg.t.textContent; while (startSeg.t.firstChild) startSeg.t.removeChild(startSeg.t.firstChild); startSeg.t.appendChild(startSeg.t.ownerDocument.createTextNode(v + w)); }
}
/** node 안 문단들에서 find 를 바꾼다 — counter.n = 지금까지 본 곳, want = 바꿀 차례(0 = 모두) → 바꾼 수 */
function replaceIn(node, find, w, want, counter) {
  let done = 0;
  const paras = node.localName === 'p' ? [node] : wAll(node, 'p');
  for (const p of paras) {
    for (let from = 0; ;) {
      const text = paraText(p); const at = text.indexOf(find, from);
      if (at < 0) break;
      counter.n++;
      if (want && counter.n !== want) { from = at + find.length; continue; }
      spliceText(p, at, at + find.length, w); done++;
      if (want) return done;
      from = at + w.length;
    }
  }
  return done;
}
const countIn = (node, find) => (node.localName === 'p' ? [node] : wAll(node, 'p')).reduce((n, p) => { const t = paraText(p); let k = 0; for (let i = t.indexOf(find); i >= 0; i = t.indexOf(find, i + find.length)) k++; return n + k; }, 0);
/** 표 칸(격자 열) */
function cellAt(tbl, row, col, where) {
  const grid = tableCells(tbl);
  const r = grid[row];
  if (!r) throw fail(`${where}: 표에 ${row}행이 없다(0~${grid.length - 1})`, 'BAD_OPS');
  const c = r.find((x) => x.col <= col && col < x.col + x.span);
  if (!c) throw fail(`${where}: ${row}행에 ${col}열 칸이 없다(병합으로 덮인 칸이면 그 왼쪽 위 칸, 이 행 열: ${r.map((x) => x.col).join(', ')})`, 'BAD_OPS');
  return c;
}

/**
 * 블록(문단·표·sdt) 하나에 replace 꼴 하나 — { changed, added(새 블록 수), same(원문과 같아 그대로) }
 * f = {with|text, find?, occurrence?, row?, col?, whole?}
 */
export function replaceInBlock(node, f, where) {
  const w = String(f.with ?? f.text ?? '');
  if (f.row != null || f.col != null) {
    if (node.localName !== 'tbl') throw fail(`${where}: row·col 은 표 블록에만 준다(이 블록은 ${node.localName === 'p' ? '문단' : node.localName})`, 'BAD_OPS');
    const c = cellAt(node, Number(f.row), Number(f.col), where);
    if (f.find != null && f.find !== '') {
      const counter = { n: 0 }; const done = replaceIn(c.tc, String(f.find), w, f.occurrence == null ? 1 : Number(f.occurrence), counter);
      if (!done) throw fail(`${where}: ${f.row}행 ${f.col}열 칸에 「${clip(f.find, 40)}」 가 없다(칸 글: 「${clip(c.text, 60)}」)`, 'BAD_OPS');
      return { changed: done, added: 0 };
    }
    if (c.text === w) return { changed: 0, added: 0, same: true };
    setCellText(c.tc, w);
    return { changed: 1, added: 0 };
  }
  if (f.find != null && f.find !== '' && !f.whole) {
    const find = String(f.find);
    if (find === w) return { changed: 0, added: 0, same: true };
    const counter = { n: 0 }; const want = f.occurrence == null ? 1 : Number(f.occurrence);
    const done = replaceIn(node, find, w, want, counter);
    if (!done) throw fail(`${where}: 블록에 「${clip(find, 40)}」 가 ${counter.n ? `${want}번째로 ` : ''}없다(블록 글: 「${clip(blockText(node), 80)}」)`, 'BAD_OPS');
    return { changed: done, added: 0, more: countIn(node, find) };
  }
  if (node.localName === 'p') {
    if (paraText(node) === w) return { changed: 0, added: 0, same: true };
    return { changed: 1, added: setParagraphLines(node, w.split('\n')) };
  }
  if (node.localName === 'tbl') throw fail(`${where}: 표 블록 글 전체는 바꿀 수 없다 — 칸을 row·col 로 준다`, 'BAD_OPS');
  const ps = wAll(node, 'p').filter((p) => !inside(p, 'tbl', node));
  if (!ps.length) throw fail(`${where}: 이 블록(${node.localName})에는 글 문단이 없다`, 'BAD_OPS');
  if (ps.map(paraText).join('\n') === w) return { changed: 0, added: 0, same: true };
  const lines = w.split('\n');
  ps.forEach((p, k) => { if (k < lines.length) setParagraphText(p, k === ps.length - 1 ? lines.slice(k).join('\n') : lines[k]); else remove(p); });
  return { changed: 1, added: 0 };
}

// ---------- 대상 본문 고치기 ----------
/** 열린 대상의 본문 — { xml, scan } */
/** GenOffice 번호로 센 블록 수 — 본문 끝 구역 설정(sectPr)은 빼고 센다 */
export const blockCount = (scan) => scan.blocks.filter((b) => b.name !== 'w:sectPr').length;
export async function bodyOf(pkg) { const xml = await partText(pkg, pkg.main); return { xml, scan: scanBlocks(xml) }; }
/**
 * 본문이 표로 끝나면 그 뒤에 빈 문단 하나를 넣는다 — Word 는 본문 끝이 문단이어야 해서 열 때·저장할 때 덧붙이고, GenOffice 도 그 빈 문단을
 * 블록으로 센다(실제 문서 확인 2026-12-18: 표로 끝나는 문서는 GenOffice 158 · 서버 157). 넣어 두면 서버 번호 = GenOffice 번호. 넣었으면 true
 */
export async function ensureTrailingParagraph(pkg) {
  const { xml, scan } = await bodyOf(pkg);
  const end = scan.tops.at(-1)?.name === 'w:sectPr' ? scan.tops.at(-1) : null;
  const last = scan.tops.filter((t) => t !== end).at(-1);
  if (!last || last.name !== 'w:tbl') return false;
  const at = end ? end.start : (scan.bodyClose >= 0 ? scan.bodyClose : xml.length);
  setText(pkg, pkg.main, xml.slice(0, at) + '<w:p/>' + xml.slice(at));
  return true;
}
/** 대상 블록 i(지금 번호)를 조각으로 열어 fn(node, frag) 뒤 다시 끼운다 → fn 의 결과 */
async function withBlock(pkg, i, fn, where) {
  const { xml, scan } = await bodyOf(pkg);
  const b = scan.blocks[i];
  // 본문 끝 구역 설정(sectPr)은 블록이 아니다(GenOffice 번호에 없다)
  if (!b || b.name === 'w:sectPr') throw fail(`${where}: 블록 ${i} 가 없다(이 문서 블록 0~${blockCount(scan) - 1})`, 'BAD_OPS');
  const ns = rootNs(xml);
  const frag = fragmentDoc(ns.decls, xml.slice(b.start, b.end));
  const node = kids(frag.documentElement)[0];
  const out = await fn(node, frag);
  setText(pkg, pkg.main, xml.slice(0, b.start) + fragmentXml(frag) + xml.slice(b.end));
  return out;
}
const isBlankTop = (xml, el) => el.name === 'w:sectPr' || /^w:bookmark(Start|End)$/.test(el.name) || (el.name === 'w:p' && !/<w:t[\s>]|<w:drawing|<w:pict|<w:object|<w:sectPr|<w:fldSimple|<w:tab\b/.test(xml.slice(el.start, el.end)));
/** 빈 문서(글·개체 없음)인가 */
export async function isBlankDocx(pkg) { const { xml, scan } = await bodyOf(pkg); return scan.tops.every((el) => isBlankTop(xml, el)); }

/** 새 문단을 넣을 자리 — after: 'end'|'start'|블록 번호(지금 번호) → 글 위치 */
function insertPos(xml, scan, after) {
  if (after === 'start') return scan.tops[0]?.start ?? scan.bodyOpenEnd;
  if (after == null || after === 'end') { const last = scan.tops.at(-1); return last?.name === 'w:sectPr' ? last.start : (scan.bodyClose >= 0 ? scan.bodyClose : xml.length); }
  const b = scan.blocks[after];
  if (!b) throw fail(`블록 ${after} 가 없다(이 문서 블록 0~${blockCount(scan) - 1})`, 'BAD_OPS');
  if (b.name === 'w:sectPr') return b.start;
  return b.outer.end;
}

/** 스타일 이름·id → 대상 스타일 id(문단 스타일). 없으면 resolveMissing(name) 이 들여 준다 */
export async function styleIdOf(pkg, nameOrId, { resolveMissing = null, type = 'paragraph', where = 'style' } = {}) {
  const sp = (await mainParts(pkg)).styles;
  const d = sp && await domOf(pkg, sp);
  const list = d ? wAll(d, 'style').filter((s) => (wa(s, 'type') || 'paragraph') === type) : [];
  const v = String(nameOrId);
  const hit = list.find((s) => nameKey(styleName(s)) === nameKey(v)) || list.find((s) => wa(s, 'styleId') === v);
  if (hit) return wa(hit, 'styleId');
  if (resolveMissing) { const id = await resolveMissing(v); if (id) return id; }
  throw fail(`${where}: 문서에 문단 스타일 「${clip(v, 40)}」 가 없다 — 있는 스타일: ${list.map(styleName).filter(Boolean).slice(0, 30).join(', ') || '(없음)'}`, 'BAD_OPS');
}
function setPStyle(p, id) {
  const pPr = ensurePr(p, 'pPr');
  putOrdered(pPr, wEl(p.ownerDocument, 'pStyle', { val: id }), 'pPr');
}

// ---------- fill ----------
/** fill 항목 하나 → { kind:'find'|'at'|'delete'|'insert'|'format', … } */
export function fillItemDocx(f, i, name) {
  const where = `「${name}」 fill[${i}]`;
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw fail(`${where}: fill 항목은 {find, with} · {op:'replace', at, with} 꼴의 객체다`, 'BAD_OPS');
  const op = f.op == null ? null : String(f.op);
  if ((op == null && f.find != null && f.at == null) || op === 'replace_all') {
    if (typeof f.find !== 'string' || !f.find) throw fail(`${where}: find 는 비지 않은 글이다`, 'BAD_OPS');
    return { kind: 'find', i, find: f.find, with: String(f.with ?? f.replace ?? ''), occurrence: op === 'replace_all' ? 0 : (f.occurrence == null ? 1 : Number(f.occurrence)), all: op === 'replace_all' };
  }
  if (op == null || op === 'replace') {
    const at = blockNo(f.at ?? f.block);
    if (at == null) throw fail(`${where}: replace 의 at 이 예시 블록 번호가 아니다('b12' 또는 12)`, 'BAD_OPS');
    return { kind: 'at', i, at, f };
  }
  if (op === 'delete' || op === 'deleteBlocks' || op === 'delete_paragraphs') {
    const list = f.at != null ? blockList(f.at, where) : Array.isArray(f.target?.blockIndexes) ? f.target.blockIndexes.map(Number) : null;
    if (!list?.length) throw fail(`${where}: ${op} 의 at 이 없다`, 'BAD_OPS');
    return { kind: 'delete', i, list };
  }
  if (op === 'insert') {
    const after = blockNo(f.after);
    if (after == null) throw fail(`${where}: insert 의 after 가 예시 블록 번호가 아니다`, 'BAD_OPS');
    return { kind: 'insert', i, after, f };
  }
  if (op === 'format') {
    if (f.style == null) throw fail(`${where}: fill 안 format 은 style 만 받는다(글자·문단 세부 모양은 넣은 뒤 setFont·setParagraphFormat 으로)`, 'BAD_OPS');
    return { kind: 'format', i, list: blockList(f.at, where), style: String(f.style) };
  }
  throw fail(`${where}: fill 안에서는 {find,with}·replace·replace_all·delete·insert·format{style} 만 쓴다 — ${op} 는 넣은 뒤 같은 edit 의 다음 op 로 낸다`, 'BAD_OPS');
}
/**
 * 넣은 사본에 fill 을 차례대로 — map = 예시 블록 번호 → 사본 노드, order = 넣은 노드 차례(살아 있는 것)
 * → { filled, notes, touched:Set(예시 번호), sameCount }
 */
async function applyFill(fill, { map, order, name, styleFor }) {
  const items = (fill || []).map((f, i) => fillItemDocx(f, i, name));
  const notes = []; const touched = new Set(); let filled = 0, same = 0;
  const range = [...map.keys()];
  const node = (at, i) => {
    const n = map.get(at);
    if (!n) throw fail(`「${name}」 fill[${i}]: 예시 블록 b${at} 는 넣은 범위(b${range[0]}~b${range.at(-1)}) 밖이다`, 'BAD_OPS');
    if (!n.parentNode) throw fail(`「${name}」 fill[${i}]: 예시 블록 b${at} 는 앞 fill 이 지웠다`, 'BAD_OPS');
    return n;
  };
  const live = () => order.filter((n) => n.parentNode);
  for (const it of items) {
    const where = `「${name}」 fill[${it.i}]`;
    if (it.kind === 'find') {
      if (it.find === it.with) { same++; for (const [k, n] of map) if (n.parentNode && countIn(n, it.find)) touched.add(k); continue; }
      const counter = { n: 0 }; let done = 0;
      for (const n of live()) {
        const before = counter.n;
        const got = replaceIn(n, it.find, it.with, it.all ? 0 : it.occurrence, counter);
        if (got || counter.n > before) for (const [k, m] of map) if (m === n) touched.add(k);
        done += got;
        if (got && !it.all) break;
      }
      if (!done) throw fail(`${where}: 찾는 글 「${clip(it.find, 40)}」 이 넣은 범위에 없다 — 예시의 글을 그대로(read(view='agency'|'frame') 가 보인 글) find 에 준다`, 'BAD_OPS');
      filled += done;
      if (!it.all) { const left = live().reduce((k, n) => k + countIn(n, it.find), 0); if (left) notes.push(`fill[${it.i}] 「${clip(it.find, 30)}」 은 ${left}곳 더 있다 — 첫 곳만 바꿨다(occurrence 로 고르거나 replace_all 로 모두 바꾼다)`); }
    } else if (it.kind === 'at') {
      const n = node(it.at, it.i); touched.add(it.at);
      const r = replaceInBlock(n, it.f, where);
      if (r.same) same++; else filled += r.changed;
    } else if (it.kind === 'delete') {
      for (const at of it.list) { const n = node(at, it.i); touched.add(at); remove(n); }
    } else if (it.kind === 'insert') {
      const n = node(it.after, it.i); touched.add(it.after);
      const texts = Array.isArray(it.f.paragraphs) ? it.f.paragraphs.map((x) => (typeof x === 'string' ? { text: x } : x)) : String(it.f.text ?? it.f.with ?? '').split('\n').map((text) => ({ text, style: it.f.style }));
      let at = n;
      for (const t of texts) {
        const q = n.localName === 'p' ? bareParagraph(n, String(t.text ?? '')) : bareParagraph(wEl(n.ownerDocument, 'p'), String(t.text ?? ''));
        const st = t.style ?? it.f.style;
        if (st != null) { const id = await styleFor(String(st), where); const pPr = kid(q, 'pPr'); if (pPr) remove(pPr); setPStyle(q, id); const r = kid(q, 'r'); const rp = r && kid(r, 'rPr'); if (rp) remove(rp); }
        const idx = order.indexOf(at); at.parentNode.insertBefore(q, at.nextSibling); order.splice(idx + 1, 0, q); at = q;
        filled++;
      }
    } else if (it.kind === 'format') {
      const id = await styleFor(it.style, where);
      for (const at of it.list) { const n = node(at, it.i); touched.add(at); for (const p of n.localName === 'p' ? [n] : wAll(n, 'p')) setPStyle(p, id); }
      filled++;
    }
  }
  if (same) notes.push(`「${name}」 fill 의 ${same}곳은 예시 글과 같아 그대로 두었다`);
  return { filled, notes, touched };
}

// ---------- 예시 범위 넣기 ----------
const sourceDom = async (source) => source.exampleDom || (source.exampleDom = await domOf(source, source.main));
/**
 * 예시(source) 블록 from~to 를 대상(target) 본문 after 뒤에 넣는다.
 * → { count(넣은 맨 위 요소 수), added(늘어난 블록 수), first(첫 블록 지금 번호), blankRemoved(지운 빈 블록 수), filled, notes, unfilled }
 */
/** 대상 패키지 → 마지막으로 넣은 예시 범위 { source, to, xml(넣은 뒤 본문), end(끝에 넣었나) } — 이어 넣기 판정 */
const lastRange = new WeakMap();
export async function insertDocxRange({ source, target, importer, from = null, to = null, after = 'end', fill = null, name = '예시 범위', newSection = false, pageSetup = true }) {
  const sdoc = await sourceDom(source);
  const blocks = domBlocks(sdoc);
  const last = blocks.length - 1 - (blocks.at(-1)?.node.localName === 'sectPr' ? 1 : 0);
  const a = from == null ? 0 : blockNo(from), b = to == null || to === '' ? (from == null ? last : a) : blockNo(to);
  if (a == null || a < 0 || a > last) throw fail(`${name}: from 「${clip(from, 20)}」 이 예시 블록이 아니다(예시 블록 b0~b${last})`, 'BAD_OPS');
  if (b == null || b < a || b > last) throw fail(`${name}: to 「${clip(to, 20)}」 이 from 이후의 예시 블록이 아니다(b${a}~b${last})`, 'BAD_OPS');
  await importer.init();
  const { xml: before, scan } = await bodyOf(target);
  const tNs = rootNs(before), sNs = rootNs(await partText(source, source.main) || '');
  const decls = new Map([...sNs.decls, ...tNs.decls]);
  const frag = fragmentDoc(decls);
  const wrap = frag.documentElement;
  const map = new Map(); const order = []; let sdtDropped = 0, sdtClosed = 0; const keptSdts = [];
  for (let k = a; k <= b; k++) {
    const blk = blocks[k];
    if (blk.node.localName === 'sectPr') continue;
    if (blk.sdt) {
      // [hwpx-cowork] 2026-12-20 W1 — 같은 sdt 의 이어진 조각을 모은다. 컨트롤의 첫 조각이 범위에 들면 컨트롤째(범위 끝에서 닫음),
      // 첫 조각이 범위 앞이면(시작 없는 끝) 예전처럼 컨트롤 없이 — HWPX 의 짝 없는 끝을 남기지 않는 것과 같다
      let m = k; while (m + 1 <= b && blocks[m + 1].sdt === blk.sdt) m++;
      const whole = blocks.filter((x) => x.sdt === blk.sdt);
      if (whole[0] === blk) {
        const keep = new Set(); for (let j = k; j <= m; j++) keep.add(blocks[j].node);
        const { node, parts } = sdtSlice(frag, blk.sdt, keep);
        wrap.appendChild(node); keptSdts.push(node);
        for (let j = k; j <= m; j++) { map.set(j, parts[j - k]); order.push(parts[j - k]); }
        if (m - k + 1 < whole.length) sdtClosed++;
        k = m; continue;
      }
      sdtDropped += m - k + 1;
      for (let j = k; j <= m; j++) { const c = frag.importNode(blocks[j].node, true); wrap.appendChild(c); map.set(j, c); order.push(c); }
      k = m; continue;
    }
    const c = frag.importNode(blk.node, true);
    wrap.appendChild(c); map.set(k, c); order.push(c);
  }
  // 범위 안 구역 나누기(문단의 sectPr — 그 구역의 용지·머리말·단)는 예시 꼴이라 남긴다(실제 문서 확인 2026-12-18: 지우면 9구역 문서가 1구역·10쪽이 7쪽)
  await importer.prepare(kids(wrap), { srcPart: source.main, dstPart: target.main, ids: await idState(target), keepSections: true });
  const innerBreaks = kids(wrap).some((n) => n.localName === 'p' && kid(kid(n, 'pPr'), 'sectPr'));
  // [hwpx-cowork] 2026-12-19 빈 문서의 첫 내용이면 넣은 첫 구역에 그 자리에 유효한 예시 머리말·꼬리말을 세운다(HWPX '빈 문서 기본'과 같은 뜻 —
  // 예시의 뒤 구역이 앞 구역 머리말을 잇는 꼴에서 뒤 영역만 넣으면 머리말이 없어지던 것). 쓴 문서·중간 넣기는 문서 앞 구역의 것을 잇는 Word 규칙 그대로(예시 머리말이 끼어들지 않게),
  // 끄기 insert_document {page_setup:false}. 구역 나누기가 없는 범위는 문서 끝 구역(applyTemplate 이 예시 끝 구역으로 맞춘 것)을 따른다
  let storiesSet = 0;
  const firstContent = (after == null || after === 'end') && scan.tops.every((el) => isBlankTop(before, el));
  if (pageSetup !== false && firstContent && innerBreaks) {
    let firstSect = null, firstK = null;
    for (let k = a; k <= b && !firstSect; k++) { const n = map.get(k); const sp = n && n.localName === 'p' && kid(kid(n, 'pPr'), 'sectPr'); if (sp) { firstSect = sp; firstK = k; } }
    const chain = await withEffectiveStories(source, bodySects(sdoc));
    const at = chain.find((x) => x.index === firstK);
    if (firstSect && at) {
      const has = (kind, type) => kids(firstSect, kind).some((r) => (wa(r, 'type') || 'default') === type);
      const refs = await copyEffectiveStories(importer, at.eff, has);
      for (const r of refs.slice().reverse()) { const el = frag.createElementNS(W_NS, 'w:' + r.name); setWa(el, 'type', r.type); el.setAttributeNS(R_NS_DOC, 'r:id', r.rid); firstSect.insertBefore(el, firstSect.firstChild); }
      storiesSet = refs.length;
    }
  }
  const styleFor = async (st, where) => styleIdOf(target, st, { where, resolveMissing: async (v) => { const sid = exampleStyleId(sdoc, await domOf(source, (await mainParts(source)).styles), v); return sid ? importer.style(sid) : null; } });
  const got = await applyFill(fill, { map, order, name, styleFor });
  const sdtEmptied = dropEmptySdt(keptSdts);
  // 미채움 — 예시 글 그대로 남은(fill 이 손대지 않은) 글 블록
  const unfilled = [];
  for (const [k, n] of map) {
    if (!n.parentNode || got.touched.has(k)) continue;
    const now = blockText(n).trim(), was = blockText(blocks[k].node).trim();
    if (now && now === was && now.replace(/\s/g, '').length >= 2) unfilled.push({ at: bRef(k), text: clip(now, 30) });
  }
  // 빈 문서면 빈 문단을 걷고 넣는다(끝 넣기일 때)
  let xml = before, blankRemoved = 0;
  if ((after == null || after === 'end') && scan.tops.every((el) => isBlankTop(xml, el))) {
    const empties = scan.tops.filter((el) => el.name === 'w:p');
    if (empties.length) {
      for (const el of [...empties].reverse()) xml = xml.slice(0, el.start) + xml.slice(el.end);
      blankRemoved = scan.blocks.filter((bk) => bk.name === 'w:p').length;
    }
  }
  let sc = xml === before ? scan : scanBlocks(xml);
  let pos = insertPos(xml, sc, after);
  // 넣을 자리 앞 문서 글이 넣은 구역 나누기의 용지·머리말을 받지 않게 — 그 앞에서 문서의 구역을 닫는다(문서 구역 설정 사본,
  // 이어서(continuous) · new_section 이면 새 쪽). 앞 블록이 이미 구역 끝이면 그대로
  // 같은 예시의 바로 앞 범위를 이어 넣는 중이면(예시 답변의 영역 차례 — 끝에 이어, 그 사이 문서가 그대로) 앞 글도 예시의 같은 구역이라 닫지 않는다
  const prev = lastRange.get(target);
  const contiguous = !!prev && prev.end && (after == null || after === 'end') && prev.source === source && a === prev.to + 1 && prev.xml === before;
  let closed = false;
  if ((innerBreaks && !contiguous) || newSection) {
    const r = closeTargetSection(xml, sc, pos, newSection ? 'nextPage' : 'continuous');
    if (r) { xml = r.xml; closed = true; sc = scanBlocks(xml); pos = insertPos(xml, sc, after); }
  }
  const firstIdx = sc.blocks.filter((bk) => bk.start < pos).length;
  const piece = fragmentXml(frag);
  xml = mergeRootNs(xml.slice(0, pos) + piece + xml.slice(pos), sNs);
  setText(target, target.main, xml);
  // 표로 끝나게 넣었을 때의 끝 빈 문단은 저장할 때 한 번(office-store flush — 여기서 넣으면 다음 끝 넣기가 그 뒤로 간다)
  lastRange.set(target, { source, to: b, xml, end: after == null || after === 'end' });
  const added = scanBlocks(xml).blocks.length - scan.blocks.length + blankRemoved;
  const notes = [...got.notes];
  if (sdtClosed) notes.push(`내용 컨트롤 ${sdtClosed}개는 넣은 범위 끝에서 닫아 남겼다(범위 밖 뒷부분은 컨트롤에 들지 않는다)`);
  if (sdtDropped) notes.push(`내용 컨트롤의 시작이 넣은 범위 앞에 있어 그 안 블록 ${sdtDropped}개는 컨트롤 없이 넣었다`);
  if (sdtEmptied) notes.push(`fill 로 안 블록을 모두 지운 내용 컨트롤 ${sdtEmptied}개는 걷었다`);
  if (storiesSet) notes.push(`빈 문서의 첫 내용이라 넣은 첫 구역에 그 자리에 유효한 예시 머리말·꼬리말 ${storiesSet}개(예시의 앞 구역에서 잇던 것)를 세웠다 — 끄기 page_setup:false`);
  if (closed) notes.push(newSection ? '넣은 글은 새 쪽·새 구역에서 시작한다(앞 문서 글의 용지·머리말은 그대로)' : '넣은 범위에 예시의 구역 나누기가 있어 앞 문서 글의 구역을 그 앞에서 닫았다(앞 글의 용지·머리말은 그대로)');
  return { count: order.filter((n) => n.parentNode).length, added, first: firstIdx, blankRemoved, filled: got.filled, notes, unfilled, from: a, to: b };
}
/**
 * pos 앞 문서 글의 구역을 닫는다 — 앞 블록(본문 맨 위 요소)이 문단이면 그 pPr 에, 표 등이면 빈 문단을 하나 넣어 그 pPr 에
 * 지금 그 자리를 다스리는 구역 설정(pos 뒤 첫 문단 sectPr, 없으면 본문 끝 sectPr) 사본을 type 만 바꿔 둔다. 앞 글이 없거나
 * 앞 블록이 이미 구역 끝이면 null
 */
function closeTargetSection(xml, scan, pos, type) {
  const before = scan.tops.filter((t) => t.end <= pos && t.name !== 'w:sectPr');
  if (!before.length || before.every((t) => isBlankTop(xml, t))) return null;
  const last = before.at(-1);
  const pSect = (t) => t.name === 'w:p' && /<w:pPr\b[^>]*>[\s\S]*?<w:sectPr\b/.test(xml.slice(t.start, t.end)) && pPrSect(xml.slice(t.start, t.end));
  if (pSect(last)) return null;
  const later = scan.tops.filter((t) => t.start >= pos);
  const gov = later.find((t) => pSect(t));
  const govXml = gov ? pPrSect(xml.slice(gov.start, gov.end)) : (later.find((t) => t.name === 'w:sectPr') || scan.tops.find((t) => t.name === 'w:sectPr'));
  let sect = typeof govXml === 'string' ? govXml : govXml ? xml.slice(govXml.start, govXml.end) : '<w:sectPr/>';
  sect = withSectType(sect, type);
  if (last.name === 'w:p') {
    const p = xml.slice(last.start, last.end);
    let np;
    if (/^<w:p\b[^>]*\/>$/.test(p)) np = p.replace(/\/>$/, `><w:pPr>${sect}</w:pPr></w:p>`);
    else if (/<w:pPr\s*\/>/.test(p)) np = p.replace(/<w:pPr\s*\/>/, `<w:pPr>${sect}</w:pPr>`);
    else if (/<w:pPr\b[^>]*>/.test(p)) {
      const close = p.indexOf('</w:pPr>'); const chg = p.indexOf('<w:pPrChange');
      const at = chg >= 0 && chg < close ? chg : close;
      np = p.slice(0, at) + sect + p.slice(at);
    } else np = p.replace(/^<w:p\b[^>]*>/, (m) => `${m}<w:pPr>${sect}</w:pPr>`);
    return { xml: xml.slice(0, last.start) + np + xml.slice(last.end) };
  }
  return { xml: xml.slice(0, last.end) + `<w:p><w:pPr>${sect}</w:pPr></w:p>` + xml.slice(last.end) };
}
/** 문단 글의 pPr 안 sectPr 글(없으면 null) — 문단 안 다른 곳(글상자 안 문단 등)의 것은 보지 않는다 */
function pPrSect(p) {
  const m = /^<w:p\b[^>]*>\s*<w:pPr\b[^>]*>/.exec(p);
  if (!m) return null;
  const close = p.indexOf('</w:pPr>', m[0].length);
  const inner = p.slice(m[0].length, close);
  const k = inner.search(/<w:sectPr\b/);
  if (k < 0) return null;
  const rest = inner.slice(k);
  const self = /^<w:sectPr\b[^>]*\/>/.exec(rest);
  if (self) return self[0];
  const end = rest.indexOf('</w:sectPr>');
  return end < 0 ? null : rest.slice(0, end + '</w:sectPr>'.length);
}
/** sectPr 글의 구역 시작 종류를 바꾼다(머리말·꼬리말·각주 설정 뒤 자리 — CT_SectPr 차례) */
function withSectType(sect, type) {
  let s = sect.replace(/<w:type\b[^>]*\/>|<w:type\b[^>]*>[\s\S]*?<\/w:type>/g, '');
  if (/^<w:sectPr\b[^>]*\/>$/.test(s)) return s.replace(/\/>$/, `><w:type w:val="${type}"/></w:sectPr>`);
  const open = /^<w:sectPr\b[^>]*>/.exec(s)[0];
  let i = open.length;
  for (;;) {
    const m = /^(?:<w:(?:headerReference|footerReference)\b[^>]*\/>|<w:(?:footnotePr|endnotePr)\b(?:[^>]*\/>|[\s\S]*?<\/w:(?:footnotePr|endnotePr)>))/.exec(s.slice(i));
    if (!m) break;
    i += m[0].length;
  }
  return s.slice(0, i) + `<w:type w:val="${type}"/>` + s.slice(i);
}
/**
 * 문서 설정(settings.xml)의 서식 몫 들이기 (실제 문서 확인 2026-12-18: 빼면 홀짝 머리말·호환 설정이 빠져 10쪽 예시가 11쪽)
 *  - 쪽 꼴(늘): 홀짝 머리말 구분(머리말을 들일 때) · 마주 보는 여백·제본 여백 위치·책 접기(용지를 들일 때)
 *  - 조판 설정(빈 문서에 들일 때만 — 문서 기본값을 예시 것으로 쓰는 때와 같다): 호환 설정 · 문장부호 압축·자간 · 기본 탭 간격 ·
 *    자동 하이픈 · 줄 머리·끝 금칙 · 각주·미주 번호 꼴 · 테마 글꼴 언어. 쓴 문서면 그대로 두고 다르면 알린다
 */
const SETTINGS_PAGE = ['mirrorMargins', 'gutterAtTop', 'bookFoldRevPrinting', 'bookFoldPrinting', 'bookFoldPrintingSheets'];
const SETTINGS_LAYOUT = ['defaultTabStop', 'autoHyphenation', 'consecutiveHyphenLimit', 'hyphenationZone', 'doNotHyphenateCaps', 'noPunctuationKerning', 'characterSpacingControl', 'strictFirstAndLastChars', 'noLineBreaksAfter', 'noLineBreaksBefore', 'compat', 'themeFontLang'];
async function adoptDocxSettings({ source, target, page, header_footer, layout }) {
  const sPath = (await mainParts(source)).settings; const sd = sPath && await domOf(source, sPath);
  if (!sd) return [];
  // [hwpx-cowork 2026-12-19 실제 AI 확인] 대상에 문서 설정 부품이 없으면(GenOffice 가 만든 문서) 빈 설정으로 견주고, 바꿀 것이 있을 때만 부품을 만든다 — 예전에는 조용히 건너뛰어 쪽 설정도 알림도 없었다
  let tPath = (await mainParts(target)).settings; let td = tPath && await domOf(target, tPath);
  const made = !td;
  if (made) td = parseXml(`<w:settings xmlns:w="${W_NS}"/>`);
  const root = td.documentElement; const notes = [];
  let changed = false;
  const take = (name) => { const src = kids(sd.documentElement, name)[0]; const old = kids(root, name)[0];
    if (src) { if (!old || canon(old) !== canon(src)) { putOrdered(root, td.importNode(src, true), 'settings'); changed = true; } }
    else if (old) { remove(old); changed = true; } };
  if (header_footer !== false && kids(sd.documentElement, 'evenAndOddHeaders').length) take('evenAndOddHeaders');
  if (page !== false) for (const name of SETTINGS_PAGE) take(name);
  if (layout) {
    for (const name of SETTINGS_LAYOUT) take(name);
    // 각주·미주 번호 꼴 — 구분선 각주(w:footnote id) 가리킴은 대상 것을 둔다
    for (const name of ['footnotePr', 'endnotePr']) {
      const src = kids(sd.documentElement, name)[0];
      if (!src) continue;
      const el = td.importNode(src, true);
      for (const k of kids(el)) if (k.localName === 'footnote' || k.localName === 'endnote') remove(k);
      const old = kids(root, name)[0];
      if (old) for (const k of kids(old)) if (k.localName === 'footnote' || k.localName === 'endnote') el.appendChild(k.cloneNode(true));
      if (!old || canon(old) !== canon(el)) { putOrdered(root, el, 'settings'); changed = true; }
    }
  } else {
    const differ = SETTINGS_LAYOUT.filter((name) => { const a = kids(sd.documentElement, name)[0], b = kids(root, name)[0]; return (a || b) && (!a || !b || canon(a) !== canon(b)); });
    if (differ.length) notes.push(`문서의 조판 설정(${differ.slice(0, 5).join(', ')})은 그대로 두었다 — 예시와 다르다(쪽 수·줄 나눔이 예시와 다를 수 있다)`);
  }
  if (changed && made) { tPath = await ensureMainPart(target, 'settings'); newDom(target, tPath, serializeXml(td)); }
  else if (changed) touch(target, tPath);
  return notes;
}
/** 예시 스타일 이름·id → 예시 스타일 id */
function exampleStyleId(_doc, stylesDom, v) {
  if (!stylesDom) return null;
  const list = wAll(stylesDom, 'style');
  const hit = list.find((s) => nameKey(styleName(s)) === nameKey(v)) || list.find((s) => wa(s, 'styleId') === v);
  return hit ? wa(hit, 'styleId') : null;
}

// ---------- 서식 들이기(applyTemplate) ----------
// 구역의 쪽 꼴 — 용지·여백·단·격자·세로 맞춤·첫 쪽 다름·쪽 번호·줄 번호·쪽 테두리·글 방향 + 구역 시작 종류·제본 여백 방향·오른쪽에서 왼쪽·미주 없음·각주/미주 번호(실제 문서 확인 2026-12-18)
const PAGE_KIDS = ['pgSz', 'pgMar', 'cols', 'docGrid', 'vAlign', 'titlePg', 'pgNumType', 'lnNumType', 'pgBorders', 'textDirection', 'type', 'rtlGutter', 'bidi', 'noEndnote', 'footnotePr', 'endnotePr', 'paperSrc'];
async function copyStoryPart(importer, srcPath, relType) {
  const { source, target } = importer;
  if (!(await domOf(source, srcPath))) return null;
  // 본문 구역 나누기가 가리키는 같은 머리말과 한 번만 옮긴다(importer.copier 가 기억)
  await importer.init();
  const dst = await importer.copier.copyStory(srcPath);
  return addRel(target, target.main, relType, dst);
}
// [hwpx-cowork] 2026-12-19 구역(쪽 구간)마다의 쪽 설정 — 사용자 지시 '머리말·꼬리말·쪽 번호 시작이 쪽 구간마다 다를 수 있다 — 이런 구간은 영역으로 나눠 다룬다'
// (HWPX 길 engine/agency/page-codes.js 와 같은 뜻). Word 의 구역 설정(sectPr)은 그 구역 끝 블록에 있고, 머리말·꼬리말 참조가 없는 종류는 앞 구역 것을 잇는다.
const R_NS_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STORY_KINDS = ['headerReference', 'footerReference'];
/** 본문 구역 설정 차례 — [{ sect, index(블록 번호), final? }] (문단 끝 sectPr … 본문 끝 sectPr) */
function bodySects(doc) {
  const out = [];
  for (const [index, b] of domBlocks(doc).entries()) {
    const n = b.node;
    if (n.localName === 'sectPr') out.push({ sect: n, index, final: true });
    else if (n.localName === 'p') { const s = kid(kid(n, 'pPr'), 'sectPr'); if (s) out.push({ sect: s, index }); }
  }
  return out;
}
/** 구역마다 유효한 머리말·꼬리말 부품 경로(종류 default·first·even 마다 — 참조가 없으면 앞 구역 것) */
async function withEffectiveStories(pkg, sects) {
  const rels = (await relsOf(pkg, pkg.main)).list;
  const cur = { headerReference: {}, footerReference: {} };
  return sects.map((s) => {
    for (const kind of STORY_KINDS) for (const ref of kids(s.sect, kind)) {
      const rel = rels.find((x) => x.id === ref.getAttributeNS(R_NS_DOC, 'id'));
      cur[kind] = { ...cur[kind], [wa(ref, 'type') || 'default']: rel && !rel.external ? absTarget(pkg.main, rel.target) : null };
    }
    return { ...s, eff: { headerReference: { ...cur.headerReference }, footerReference: { ...cur.footerReference } } };
  });
}
const effKey = (eff) => JSON.stringify(STORY_KINDS.map((k) => Object.entries(eff[k]).sort()));
/** 구역 설정의 비교 꼴 — 머리말·꼬리말 참조의 rId(문서마다 다름)는 빼고 종류만, 변경 기록은 뺀다 */
function sectKey(sect) {
  const c = sect.cloneNode(true);
  const types = [];
  for (const k of kids(c)) if (STORY_KINDS.includes(k.localName)) { types.push(`${k.localName}:${wa(k, 'type') || 'default'}`); remove(k); } else if (k.localName === 'sectPrChange') remove(k);
  return canon(c) + '|' + types.sort().join(',');
}
const pgSzKey = (sect) => { const p = kid(sect, 'pgSz'); return p ? `${wa(p, 'w')}x${wa(p, 'h')}:${wa(p, 'orient') || ''}` : ''; };
/** 예시 구역의 유효한 머리말·꼬리말을 대상에 옮긴다 → [{ name, type, rid }] (같은 부품은 한 번만 — importer.copier 가 기억) */
async function copyEffectiveStories(importer, eff, skip = null) {
  const out = [];
  for (const kind of STORY_KINDS) for (const [type, path] of Object.entries(eff[kind])) {
    if (!path || skip?.(kind, type)) continue;
    const rid = await copyStoryPart(importer, path, kind === 'headerReference' ? REL.header : REL.footer);
    if (rid) out.push({ name: kind, type, rid });
  }
  return out;
}
const sectLabel = (sect) => { const p = kid(sect, 'pgSz'); const w = Number(wa(p, 'w') || 0), h = Number(wa(p, 'h') || 0); return p ? `${wa(p, 'orient') === 'landscape' || w > h ? '가로' : '세로'} ${Math.round(w / 5.67) / 10}×${Math.round(h / 5.67) / 10}mm` : '용지 없음'; };
/** 예시에서 쓰는 스타일 id */
function usedStyleIds(doc) { return new Set([...wAll(doc, 'pStyle'), ...wAll(doc, 'rStyle'), ...wAll(doc, 'tblStyle')].map((n) => wa(n, 'val')).filter(Boolean)); }
/**
 * 예시 서식을 대상에 — styles(true = 예시에 쓰인 스타일 + roles, 배열 = 그 이름만, false = 들이지 않음) · page(용지·여백·단·격자) · header_footer
 * → { styles, page, headers, notes }
 */
export async function applyDocxTemplate({ source, target, importer, styles = true, page = true, header_footer = true, roles = [] }) {
  await importer.init();
  const sdoc = await sourceDom(source);
  const sStylesPath = (await mainParts(source)).styles;
  const sStyles = sStylesPath && await domOf(source, sStylesPath);
  let n = 0;
  if (styles !== false && sStyles) {
    const list = wAll(sStyles, 'style');
    let ids;
    if (Array.isArray(styles)) ids = styles.map((v) => exampleStyleId(sdoc, sStyles, String(v)) || (() => { throw fail(`applyTemplate: 예시에 스타일 「${clip(v, 40)}」 가 없다 — 있는 스타일: ${list.map(styleName).slice(0, 30).join(', ')}`, 'BAD_OPS'); })());
    else ids = [...usedStyleIds(sdoc), ...roles.map((r) => exampleStyleId(sdoc, sStyles, r)).filter(Boolean)];
    for (const id of new Set(ids)) { await importer.style(id); n++; }
  }
  let headers = 0, pageDone = false;
  const sBody = wAll(sdoc, 'body')[0];
  const sSect = sBody && kids(sBody, 'sectPr').at(-1);
  const sectNotes = [];
  if (sSect && (page || header_footer)) {
    // [hwpx-cowork] 2026-12-19 예시 끝 구역의 '유효한' 머리말·꼬리말(참조가 없으면 앞 구역 것) — 예전에는 끝 구역에 적힌 참조만 옮겨, 앞 구역 머리말을 잇는 예시면 머리말이 빠졌다
    const sChain = await withEffectiveStories(source, bodySects(sdoc));
    const sEff = sChain.at(-1)?.eff || { headerReference: {}, footerReference: {} };
    const refs = header_footer ? await copyEffectiveStories(importer, sEff) : [];
    headers = refs.length;
    // 예시에서 넣은 구역(insert_document 가 예시 범위의 구역 나누기를 그대로 넣은 것)을 알아보는 꼴 — 예시의 끝 아닌 구역들
    const exampleKeys = new Set(sChain.filter((x) => !x.final).map((x) => sectKey(x.sect)));
    const xml = await partText(target, target.main);
    const ns = rootNs(xml);
    const tRels = (await relsOf(target, target.main)).list;
    const RE = /<w:sectPr\b(?:[^>]*\/>|[\s\S]*?<\/w:sectPr>)/g;
    const found = [...xml.matchAll(RE)].map((m) => { const frag = fragmentDoc(ns.decls, m[0]); return { m: m[0], at: m.index, frag, sp: kids(frag.documentElement)[0] }; });
    // 대상 구역마다 유효한 머리말·꼬리말(바꾸기 전)
    const cur = { headerReference: {}, footerReference: {} };
    for (const t of found) {
      for (const kind of STORY_KINDS) for (const ref of kids(t.sp, kind)) { const rel = tRels.find((x) => x.id === ref.getAttributeNS(R_NS_DOC, 'id')); cur[kind] = { ...cur[kind], [wa(ref, 'type') || 'default']: rel && !rel.external ? absTarget(target.main, rel.target) : null }; }
      t.eff = { headerReference: { ...cur.headerReference }, footerReference: { ...cur.footerReference } };
    }
    const last = found.at(-1);
    const finalPg = last ? pgSzKey(last.sp) : '', finalEff = last ? effKey(last.eff) : '';
    const putRefs = (frag, sp) => {
      for (const old of [...kids(sp, 'headerReference'), ...kids(sp, 'footerReference')]) remove(old);
      for (const r of refs.slice().reverse()) {
        const el = frag.createElementNS(W_NS, 'w:' + r.name); setWa(el, 'type', r.type);
        el.setAttributeNS(R_NS_DOC, 'r:id', r.rid);
        sp.insertBefore(el, sp.firstChild);
      }
      if (kids(sSect, 'titlePg').length && !kids(sp, 'titlePg').length) putOrdered(sp, frag.importNode(kids(sSect, 'titlePg')[0], true), 'sectPr');
    };
    let fromExample = 0; const keptPage = [], keptStory = [];
    let next = xml, shift = 0;
    for (const [i, t] of found.entries()) {
      const { frag, sp } = t; const isFinal = t === last;
      // [hwpx-cowork] 2026-12-19 예전에는 모든 구역을 예시 끝 구역 하나로 덮었다(가로 구역이 세로로·쪽 번호가 구역마다 1부터·머리말 하나로).
      // 이제: ① 예시에서 넣은 구역은 그 예시 구역 설정 그대로 ② 문서 끝 구역(새 글이 들어오는 곳 — 빈 문서는 이것 하나)은 예시 끝 구역으로
      // ③ 문서가 원래 가진 다른 구역은 끝 구역과 용지가 같으면 용지·여백(쪽 번호 시작은 그 구역 것), 유효한 머리말이 끝 구역과 같으면 머리말 — 다르면 그대로 두고 알림
      if (!isFinal && exampleKeys.has(sectKey(sp))) { fromExample++; continue; }
      const pageOk = isFinal || pgSzKey(sp) === finalPg;
      const storyOk = isFinal || effKey(t.eff) === finalEff;
      let changed = false;
      if (page && pageOk) {
        const ownStart = kid(sp, 'pgNumType') && wa(kid(sp, 'pgNumType'), 'start');
        for (const name of PAGE_KIDS.filter((k) => k !== 'type' || isFinal)) { for (const old of kids(sp, name)) remove(old); for (const src of kids(sSect, name)) putOrdered(sp, frag.importNode(src, true), 'sectPr'); }
        if (!isFinal) {   // 쪽 번호 새로 시작은 그 구역 것(예시 끝 구역의 시작 번호를 문서 중간 구역마다 걸지 않는다)
          const pn = kid(sp, 'pgNumType');
          if (pn) { if (ownStart) setWa(pn, 'start', ownStart); else pn.removeAttributeNS(W_NS, 'start'); if (!pn.attributes.length) remove(pn); }
          else if (ownStart) { const el = wEl(frag, 'pgNumType'); setWa(el, 'start', ownStart); putOrdered(sp, el, 'sectPr'); }
        }
        changed = true;
      } else if (page) keptPage.push(`구역 ${i + 1}(${sectLabel(sp)})`);
      if (header_footer && (refs.length || isFinal)) {
        if (storyOk) { if (refs.length) { putRefs(frag, sp); changed = true; } }
        else keptStory.push(`구역 ${i + 1}`);
      }
      pageDone = pageDone || changed;
      if (!changed) continue;
      const out = fragmentXml(frag);
      next = next.slice(0, t.at + shift) + out + next.slice(t.at + shift + t.m.length);
      shift += out.length - t.m.length;
    }
    if (fromExample) sectNotes.push(`예시에서 넣은 구역 ${fromExample}개는 그 예시 구역의 용지·머리말 그대로 두었다`);
    if (keptPage.length) sectNotes.push(`문서의 ${keptPage.slice(0, 4).join(', ')}${keptPage.length > 4 ? ` 외 ${keptPage.length - 4}개` : ''}: 끝 구역과 용지가 달라 용지·여백을 그대로 두었다`);
    if (keptStory.length) sectNotes.push(`문서의 ${keptStory.slice(0, 4).join(', ')}${keptStory.length > 4 ? ` 외 ${keptStory.length - 4}개` : ''}: 머리말·꼬리말이 끝 구역과 달라 그대로 두었다`);
    if (!found.length) {
      // 대상 본문에 구역 설정이 없으면 예시 것을 본문 끝에
      const frag = fragmentDoc(ns.decls); const sp = frag.importNode(sSect, true);
      for (const k of [...kids(sp, 'headerReference'), ...kids(sp, 'footerReference'), ...kids(sp, 'sectPrChange')]) remove(k);
      for (const r of refs) { const el = frag.createElementNS(W_NS, 'w:' + r.name); setWa(el, 'type', r.type); el.setAttributeNS(R_NS_DOC, 'r:id', r.rid); sp.insertBefore(el, sp.firstChild); }
      frag.documentElement.appendChild(sp);
      const close = next.lastIndexOf('</w:body>');
      next = next.slice(0, close) + fragmentXml(frag) + next.slice(close);
      pageDone = true;
    }
    setText(target, target.main, mergeRootNs(next, ns));
    // 홀짝 머리말 — 본문 끝 구역에 짝수 쪽 머리말이 있으면
    if (header_footer && refs.some((r) => r.type === 'even')) {
      const sp = (await mainParts(target)).settings; const sd = sp && await domOf(target, sp);
      if (sd && !wAll(sd, 'evenAndOddHeaders').length) { putOrdered(sd.documentElement, wEl(sd, 'evenAndOddHeaders'), 'settings'); touch(target, sp); }
    }
  }
  const settingsNotes = await adoptDocxSettings({ source, target, page, header_footer, layout: importer.adoptDefaults });
  return { styles: n, page: page && pageDone, headers, notes: [...importer.report(), ...sectNotes, ...settingsNotes] };
}

// ---------- 대상 문서의 HWPX 꼴 op ----------
/**
 * 편집 문맥 — 한 edit 의 주소는 모두 '읽은 그대로의 문서' 번호다. 앞 op 가 블록을 넣거나 지우면 뒤 op 의 번호를 서버가 옮긴다.
 */
export class DocxEditContext {
  constructor(count) { this.pos = Array.from({ length: count }, (_, i) => i); this.broken = null; }
  /** 원래 번호 → 지금 번호 */
  now(orig, where) {
    if (this.broken) throw fail(`${where}: 같은 edit 의 앞 op(${this.broken})가 블록 수를 알 수 없게 바꿨다 — 이 op 는 다음 edit 에 따로 낸다`, 'BAD_OPS');
    if (!Number.isInteger(orig) || orig < 0 || orig >= this.pos.length) throw fail(`${where}: 블록 ${orig} 가 없다(이 문서 블록 0~${this.pos.length - 1})`, 'BAD_OPS');
    const v = this.pos[orig];
    if (v < 0) throw fail(`${where}: 블록 ${orig} 는 같은 edit 의 앞 op 가 지웠다`, 'BAD_OPS');
    return v;
  }
  inserted(at, k) { if (k) this.pos = this.pos.map((v) => (v >= at ? v + k : v)); }
  deleted(list) { const set = [...new Set(list)].sort((x, y) => y - x); for (const d of set) this.pos = this.pos.map((v) => (v === d ? -1 : v > d ? v - 1 : v)); }
  moved(list, afterNow) {
    // list(지금 번호)를 afterNow(지금 번호) 뒤로 — 차례 배열을 다시 만든다
    const max = Math.max(...this.pos, afterNow, ...list) + 1;
    const seq = Array.from({ length: max }, (_, i) => i).filter((i) => !list.includes(i));
    const at = afterNow < 0 ? 0 : seq.indexOf(afterNow) + 1;
    seq.splice(at, 0, ...[...list].sort((x, y) => x - y));
    const newPos = new Map(seq.map((v, i) => [v, i]));
    this.pos = this.pos.map((v) => (v < 0 ? v : newPos.get(v) ?? v));
  }
}
const OP_WHERE = (op, i) => `ops[${i}] ${op.op}`;
/** replace — at(원래 번호) 블록 */
export async function docxReplace(target, ctx, op, i) {
  const where = OP_WHERE(op, i);
  if (op.at == null) throw fail(`${where}: at(블록 번호)이 없다 — 문서 전체에서 바꾸면 replace_all`, 'BAD_OPS');
  const at = ctx.now(blockNo(op.at) ?? -1, where);
  const r = await withBlock(target, at, async (node) => replaceInBlock(node, op, where), where);
  ctx.inserted(at + 1, r.added);
  return { line: `replace b${blockNo(op.at)}${op.row != null ? ` ${op.row}행 ${op.col}열` : ''} 「${clip(op.find ?? '글 전체', 30)}」 → 「${clip(op.with ?? op.text ?? '', 30)}」${r.same ? ' · 원문과 같아 그대로' : ''}${r.more ? ` · 이 블록에 ${r.more}곳 더 있다(첫 곳만 바꿨다)` : ''}`, same: !!r.same };
}
/** insert — after(원래 번호 · 'end' · 'start') 뒤에 새 문단 */
export async function docxInsert(target, ctx, op, i, { styleFor }) {
  const where = OP_WHERE(op, i);
  const texts = Array.isArray(op.paragraphs) ? op.paragraphs.map((x) => (typeof x === 'string' ? { text: x } : x)) : String(op.text ?? op.with ?? '').split('\n').map((text) => ({ text }));
  if (!texts.length) throw fail(`${where}: 넣을 글(text 또는 paragraphs)이 없다`, 'BAD_OPS');
  const afterNow = op.after === 'end' || op.after == null ? 'end' : op.after === 'start' ? 'start' : ctx.now(blockNo(op.after) ?? -1, where);
  const { xml, scan } = await bodyOf(target);
  const ns = rootNs(xml);
  let proto = null;
  if (typeof afterNow === 'number' && scan.blocks[afterNow]?.name === 'w:p') proto = kids(fragmentDoc(ns.decls, xml.slice(scan.blocks[afterNow].start, scan.blocks[afterNow].end)).documentElement)[0];
  const frag = fragmentDoc(ns.decls);
  for (const t of texts) {
    const style = t.style ?? op.style;
    let q;
    if (style != null) { q = wEl(frag, 'p'); setPStyle(q, await styleFor(String(style), where)); q.appendChild(newRun(frag, null, String(t.text ?? ''))); }
    else q = proto ? frag.importNode(bareParagraph(proto, String(t.text ?? '')), true) : (() => { const p = wEl(frag, 'p'); p.appendChild(newRun(frag, null, String(t.text ?? ''))); return p; })();
    frag.documentElement.appendChild(q);
  }
  const pos = insertPos(xml, scan, afterNow);
  const firstNow = scan.blocks.filter((bk) => bk.start < pos).length;
  setText(target, target.main, xml.slice(0, pos) + fragmentXml(frag) + xml.slice(pos));
  ctx.inserted(firstNow, texts.length);
  return { line: `insert ${texts.length}문단 ${afterNow === 'end' ? '문서 끝' : afterNow === 'start' ? '문서 처음' : `b${blockNo(op.after)} 뒤`}${op.style ? ` · 스타일 「${op.style}」` : ''}` };
}
/** format {at, style} — 문단 스타일 */
export async function docxFormat(target, ctx, op, i, { styleFor }) {
  const where = OP_WHERE(op, i);
  // [hwpx-cowork 2026-12-19 실제 AI 확인] attachment = 서버가 지정 기관 서식 묶음을 채운 칸(server/office-mcp.js docxStyleOp) — 이것까지 거절해 지정한 문서의 format 이 늘 실패했다
  const extra = Object.keys(op).filter((k) => !['op', 'at', 'style', 'reason', 'attachment'].includes(k));
  if (op.style == null || extra.length) throw fail(`${where}: Word 의 format 은 {at, style} 만 받는다(받은 칸: ${extra.join(', ') || '없음'}) — 글자·문단 세부 모양은 setFont·setParagraphFormat(target.blockIndexes) 으로`, 'BAD_OPS');
  const id = await styleFor(String(op.style), where);
  const list = blockList(op.at, where);
  for (const orig of list) await withBlock(target, ctx.now(orig, where), async (node) => { for (const p of node.localName === 'p' ? [node] : wAll(node, 'p')) setPStyle(p, id); }, where);
  return { line: `format ${list.length}블록 · 스타일 「${op.style}」` };
}

// ---------- 머리말·꼬리말 글 고치기 ----------
// [hwpx-cowork] 2026-12-20 W2 — GenOffice set_header_footer 는 한 줄을 그 줄 첫 run 의 글자 모양 하나로 다시 쓴다(합성 문서 실측: 탭 뒤 다른 모양 run 이
// 첫 run 의 흰 글자·음영으로 바뀌고, 문단 끝 표지 모양이 빠진다). HWPX 20:23 고침(engine/codes.js headerSlotEdits — 글 자리만 바꾸고 문단·글자 모양을 지킴)과
// 같은 길: 머리말 부품이 글만 든 문단(run 의 글·탭)으로만 되어 있으면 서버가 글자마다 원래 run 의 모양을 이어 글만 바꾼다(앞뒤 같은 글은 제 run,
// 바뀐 가운데는 그 자리 run). 그 구역에 제 참조가 없으면(앞 구역 것을 잇는 꼴) 유효한 같은 종류 머리말을 본보기로 새 부품을 그 구역에 세운다 —
// GenOffice 와 같은 뜻(resolveSectionHf). 표·그림·필드(쪽 번호)·내용 컨트롤이 든 머리말, 첫 쪽·짝수 쪽 설정을 새로 켜야 하는 경우는 예전대로 GenOffice 에.
const HF_PLAIN_RUN = new Set(['rPr', 't', 'tab']);
const HF_PLAIN_P = new Set(['pPr', 'r', 'proofErr', 'bookmarkStart', 'bookmarkEnd']);
/** 머리말 문단이 글만 든 꼴인가 — run 안은 rPr·t·tab 만 */
function hfPlainPara(p) {
  if (p.localName !== 'p') return false;
  for (const c of kids(p)) {
    if (!HF_PLAIN_P.has(c.localName)) return false;
    if (c.localName === 'r' && kids(c).some((x) => !HF_PLAIN_RUN.has(x.localName))) return false;
    if (c.localName === 'pPr' && kid(c, 'sectPr')) return false;
  }
  return true;
}
/** 문단의 글자 차례 — [{ ch, r(원래 run) }] (탭은 '\t') */
function hfChars(p) {
  const out = [];
  for (const r of kids(p, 'r')) for (const c of kids(r)) { if (c.localName === 't') for (const ch of Array.from(c.textContent)) out.push({ ch, r }); else if (c.localName === 'tab') out.push({ ch: '\t', r }); }
  return out;
}
/** 새 글자마다 원래 run — 앞뒤 같은 글은 제 run, 바뀐 가운데는 그 자리 run(넘치면 마지막, 지운 자리면 앞 run) — HWPX slotShapes 와 같은 셈 */
function hfShapes(old, chars, fallback) {
  const o = old.map((x) => x.ch);
  let a = 0; while (a < o.length && a < chars.length && o[a] === chars[a]) a++;
  let b = 0; while (b < o.length - a && b < chars.length - a && o[o.length - 1 - b] === chars[chars.length - 1 - b]) b++;
  const om = o.length - a - b, nm = chars.length - a - b, out = [];
  for (let i = 0; i < a; i++) out.push(old[i].r);
  for (let j = 0; j < nm; j++) out.push(om > 0 ? old[a + Math.min(j, om - 1)].r : a > 0 ? old[a - 1].r : o.length ? old[a].r : fallback);
  for (let j = 0; j < b; j++) out.push(old[o.length - b + j].r);
  return out;
}
/** 문단 p 의 글을 line 으로 — 문단 모양(pPr·문단 끝 표지 모양)은 그대로, run 은 글자마다 원래 모양 */
function hfSetLine(p, line) {
  const old = hfChars(p);
  const runs = kids(p, 'r');
  const fallback = runs[0] || null;
  const chars = Array.from(line);
  const src = hfShapes(old, chars, fallback);
  const groups = [];
  chars.forEach((ch, i) => { const g = groups.at(-1); if (g && g.r === src[i]) g.text += ch; else groups.push({ r: src[i], text: ch }); });
  const doc = p.ownerDocument;
  const firstOld = kids(p).find((c) => c.localName === 'r' || c.localName === 'proofErr');
  const anchor = firstOld ? firstOld : null;
  const made = groups.map((g) => {
    const r = wEl(doc, 'r');
    const rPr = g.r && kid(g.r, 'rPr'); if (rPr) r.appendChild(rPr.cloneNode(true));
    g.text.split('\t').forEach((seg, k) => {
      if (k) r.appendChild(wEl(doc, 'tab'));
      if (seg) { const t = wEl(doc, 't'); t.setAttributeNS(XML_NS, 'xml:space', 'preserve'); t.textContent = seg; r.appendChild(t); }
    });
    return r;
  });
  for (const r of made) p.insertBefore(r, anchor);
  for (const c of kids(p)) if ((c.localName === 'r' && !made.includes(c)) || c.localName === 'proofErr') remove(c);
}
const hfText = (p) => hfChars(p).map((x) => x.ch).join('');
/**
 * set_header_footer {kind, text, section?, view?} — 글만 든 머리말·꼬리말이면 글 자리만 바꾼다 → { line } · 이 길로 못 하면 null(GenOffice 에 맡긴다)
 */
export async function docxHeaderText(target, op, i) {
  const where = OP_WHERE(op, i);
  const kind = op.kind, view = op.view == null ? 'default' : op.view;
  if ((kind !== 'header' && kind !== 'footer') || !['default', 'first', 'even'].includes(view) || typeof op.text !== 'string') return null;   // 틀린 꼴은 GenOffice 의 안내 오류 그대로
  const text = op.text.includes('\n') ? op.text : op.text.replace(/\\n/g, '\n');
  if (text.length > 2000 || /\{(?:PAGE|NUMPAGES|SECTIONPAGES)\}/.test(text)) return null;   // 쪽 번호 표지는 GenOffice 의 필드 길
  const doc = await domOf(target, target.main);
  const sects = bodySects(doc);
  if (!sects.length) return null;
  const si = op.section == null ? sects.length - 1 : op.section;
  if (!Number.isInteger(si) || si < 0 || si >= sects.length) return null;
  const sect = sects[si].sect;
  if (view === 'first' && !kid(sect, 'titlePg')) return null;
  if (view === 'even') { const sp = (await mainParts(target)).settings; const sd = sp && await domOf(target, sp); if (!sd || !wAll(sd, 'evenAndOddHeaders').length) return null; }
  const refKind = kind === 'header' ? 'headerReference' : 'footerReference';
  const chain = await withEffectiveStories(target, sects);
  const effPath = chain[si].eff[refKind][view];
  if (!effPath) return null;
  const effDom = await domOf(target, effPath);
  if (!effDom) return null;
  const top = kids(effDom.documentElement);
  if (!top.length || !top.every(hfPlainPara)) return null;
  const lines = text.replace(/\n+$/, '').split('\n');
  const slotsOf = (d) => { const ps = kids(d.documentElement, 'p'); const withText = ps.filter((p) => hfText(p) !== ''); return withText.length ? withText : ps.slice(0, 1); };
  const effSlots = slotsOf(effDom);
  if (effSlots.length === lines.length && effSlots.every((p, k) => hfText(p) === lines[k])) return { line: `set_header_footer 구역 ${si + 1} ${kind}(${view}) · 글이 같아 그대로`, same: true };
  // 제 참조가 없는 구역 — 유효한 머리말을 본보기로 새 부품을 세운다(GenOffice 와 같은 뜻: 그 구역부터 새 글, 앞 구역은 그대로)
  const own = kids(sect, refKind).some((r) => (wa(r, 'type') || 'default') === view);
  let partPath = effPath, made = false;
  if (!own) {
    const copier = partCopier(target, target, { prepareStory: async () => {} });
    partPath = await copier.copyStory(effPath);
    const rid = await addRel(target, target.main, kind === 'header' ? REL.header : REL.footer, partPath);
    const el = wEl(doc, refKind); setWa(el, 'type', view); el.setAttributeNS(R_NS_DOC, 'r:id', rid);
    sect.insertBefore(el, sect.firstChild);
    touch(target, target.main);
    made = true;
  }
  const d = await domOf(target, partPath);
  const slots = slotsOf(d);
  const m = slots.length, k = lines.length;
  slots.forEach((p, j) => {
    if (j < k) {
      const mine = j === m - 1 ? lines.slice(j) : [lines[j]];   // 마지막 자리는 남는 줄을 모두 받는다(같은 꼴 문단을 더해)
      hfSetLine(p, mine[0]);
      let at = p;
      for (const ln of mine.slice(1)) { const q = p.cloneNode(true); hfSetLine(q, ln); at.parentNode.insertBefore(q, at.nextSibling); at = q; }
    } else remove(p);
  });
  touch(target, partPath);
  return { line: `set_header_footer 구역 ${si + 1} ${kind}(${view}) 「${clip(text, 40)}」 — 글 자리만 바꿈(문단·글자 모양 그대로)${made ? ' · 이 구역은 앞 구역 것을 이어 받던 꼴이라 그 머리말을 본보기로 이 구역부터 새로 세웠다' : ''}` };
}

// ---------- 예시 얼개(학습·문서 틀) ----------
const viewCache = new Map(); const VIEW_CACHE_MAX = 16;
const HEADING = /^(heading|제목)\s*\d|^title$|^제목$/i;
/** 예시 문서 블록 얼개 → { blocks:[{index, kind, style, level?, text, fill}], page, fonts, styles } */
/** [hwpx-cowork] 2026-12-19 실제 AI 확인 — 예시의 구역(끝 블록·용지 방향·크기·머리말·꼬리말 글). 쓰는 AI 가 구역을 되풀이·누락하지 않게 문서 틀에 싣는다.
 *  머리말·꼬리말 참조가 없는 구역은 앞 구역 것을 잇는다(Word 규칙) — header: null 이면 '앞 구역 것'. */
async function exampleSections(pkg, doc, blocks, tw) {
  // [hwpx-cowork] 2026-12-19 2차: 구역마다 유효한 머리말·꼬리말(앞 구역에서 잇는 것은 '(앞 구역 것) 글'), 첫 쪽·짝수 쪽 머리말, 쪽 번호 시작·꼴, 구역 시작 종류(풀이 붙임)
  const chain = await withEffectiveStories(pkg, bodySects(doc));
  const texts = new Map();
  const storyText = async (path) => {
    if (!path) return null;
    if (!texts.has(path)) { const d = await domOf(pkg, path); texts.set(path, d ? clip(wAll(d, 'p').map((p) => paraText(p)).filter((t) => t.trim()).join(' / '), 40) : ''); }
    return texts.get(path);
  };
  const sPath = (await mainParts(pkg)).settings; const sd = sPath && await domOf(pkg, sPath);
  const evenOdd = !!(sd && kids(sd.documentElement, 'evenAndOddHeaders').length);
  const START = { nextPage: '새 쪽', continuous: '이어서(같은 쪽)', evenPage: '짝수 쪽', oddPage: '홀수 쪽', nextColumn: '다음 단' };
  const story = async (x, kind, type) => {
    const path = x.eff[kind][type]; if (!path) return null;
    const own = kids(x.sect, kind).some((r) => (wa(r, 'type') || 'default') === type);
    const t = await storyText(path);
    return own ? t : `(앞 구역 것) ${t}`;
  };
  const look = async (x, from, to) => {
    const sect = x.sect; const pg = kid(sect, 'pgSz');
    const w = pg ? tw(wa(pg, 'w')) : null, h = pg ? tw(wa(pg, 'h')) : null;
    const orient = wa(pg, 'orient') === 'landscape' || (w && h && w > h) ? '가로' : '세로';
    const out = { from, to, page: w && h ? `${orient} ${w}×${h}mm` : orient };
    const header = await story(x, 'headerReference', 'default'), footer = await story(x, 'footerReference', 'default');
    if (header != null) out.header = header;
    if (footer != null) out.footer = footer;
    if (kid(sect, 'titlePg')) out.first_page = { header: (await story(x, 'headerReference', 'first')) ?? '(빈 머리말)', footer: (await story(x, 'footerReference', 'first')) ?? '(빈 꼬리말)' };
    if (evenOdd) out.even_pages = { header: (await story(x, 'headerReference', 'even')) ?? '(빈 머리말)', footer: (await story(x, 'footerReference', 'even')) ?? '(빈 꼬리말)' };
    const pn = kid(sect, 'pgNumType');
    if (pn && wa(pn, 'start') != null) out.page_number_start = Number(wa(pn, 'start'));
    if (pn && wa(pn, 'fmt')) out.page_number_format = wa(pn, 'fmt');
    const ty = wa(kid(sect, 'type'), 'val') || 'nextPage';
    out.section_start = `${START[ty] || ty}(${ty})`;
    return out;
  };
  const out = []; let from = null;
  for (const b of blocks) {
    if (b.kind === 'section') continue;
    from ??= b.at;
    if (b.section_break) { const x = chain.find((c) => c.index === b.index); if (x) out.push(await look(x, from, b.at)); from = null; }
  }
  const lastX = chain.find((c) => c.final);
  const body = blocks.filter((b) => b.kind !== 'section');
  if (lastX && body.length) out.push({ ...(await look(lastX, from ?? body.at(-1).at, body.at(-1).at)), last: true });
  return out.map((x, i) => ({ n: i + 1, ...x }));
}
export async function docxExampleBlocks(bytes, { sha = null } = {}) {
  if (sha && viewCache.has(sha)) return viewCache.get(sha);
  const pkg = await openDocx(bytes, { label: '예시 DOCX' });
  await ensureTrailingParagraph(pkg);   // 블록 번호 = Word·GenOffice 가 보는 번호(표로 끝나면 끝 빈 문단까지)
  const doc = await domOf(pkg, pkg.main);
  const parts = await mainParts(pkg);
  const sd = parts.styles && await domOf(pkg, parts.styles);
  const styleById = new Map(sd ? wAll(sd, 'style').map((s) => [wa(s, 'styleId'), s]) : []);
  const defP = sd && wAll(sd, 'style').find((s) => (wa(s, 'type') || 'paragraph') === 'paragraph' && ['1', 'true', 'on'].includes(wa(s, 'default')));
  const levelOf = (p) => {
    const own = wa(kid(kid(p, 'pPr'), 'outlineLvl'), 'val');
    if (own !== '') return Number(own) + 1;
    for (let id = wa(kid(kid(p, 'pPr'), 'pStyle'), 'val'), k = 0; id && k < 10; k++) {
      const s = styleById.get(id); if (!s) break;
      const lv = wa(kid(kid(s, 'pPr'), 'outlineLvl'), 'val'); if (lv !== '') return Number(lv) + 1;
      const m = /(\d)$/.exec(styleName(s)); if (HEADING.test(styleName(s)) && m) return Number(m[1]);
      id = wa(kid(s, 'basedOn'), 'val');
    }
    return null;
  };
  const listOf = (p) => { if (wAll(kid(p, 'pPr') || p.ownerDocument.createElement('x'), 'numId').some((n) => wa(n, 'val') !== '0')) return true; const s = styleById.get(wa(kid(kid(p, 'pPr'), 'pStyle'), 'val')); return !!(s && wAll(s, 'numId').some((n) => wa(n, 'val') !== '0')); };
  const blocks = domBlocks(doc).map(({ node }, index) => {
    const ln = node.localName;
    const id = ln === 'p' ? wa(kid(kid(node, 'pPr'), 'pStyle'), 'val') || (defP ? wa(defP, 'styleId') : '') : ln === 'tbl' ? wa(kid(kid(node, 'tblPr'), 'tblStyle'), 'val') : '';
    const style = id ? styleName(styleById.get(id) || { getAttributeNS: () => id, childNodes: [] }) : '';
    const out = { index, at: bRef(index), kind: 'other', style };
    if (ln === 'sectPr') return { ...out, kind: 'section', text: '', fill: [] };
    if (ln === 'tbl') {
      const grid = tableCells(node);
      const fill = grid.flatMap((row, r) => row.filter((c) => c.text.trim()).map((c) => ({ op: 'replace', at: bRef(index), row: r, col: c.col, with: c.text })));
      return { ...out, kind: 'table', rows: grid.length, cols: Math.max(0, ...grid.map((r) => r.reduce((n, c) => Math.max(n, c.col + c.span), 0))), text: clip(blockText(node), 120), fill };
    }
    const text = ln === 'p' ? paraText(node) : blockText(node);
    const pageBreak = ln === 'p' && (wAll(node, 'br').some((b) => wa(b, 'type') === 'page') || !!kid(kid(node, 'pPr'), 'pageBreakBefore'));
    const sect = ln === 'p' && !!kid(kid(node, 'pPr'), 'sectPr');
    const level = ln === 'p' ? levelOf(node) : null;
    const toc = (ln === 'sdt' && wAll(node, 'docPartGallery').some((g) => /Table of Contents/i.test(wa(g, 'val')))) || (ln === 'p' && /\bTOC\b/.test(wAll(node, 'instrText').map((t) => t.textContent).join(''))) || /^toc\s*\d|^목차/i.test(style);
    const kind = toc ? 'toc' : level ? 'heading' : ln === 'p' && listOf(node) ? 'list' : ln === 'p' && !text.trim() ? (hasObject(node) ? 'picture' : 'empty') : ln === 'p' ? 'paragraph' : 'control';
    return { ...out, kind, ...(level ? { level } : {}), ...(pageBreak ? { page_break: true } : {}), ...(sect ? { section_break: true } : {}), text: clip(text, 200), fill: text.trim() ? [{ op: 'replace', at: bRef(index), with: text }] : [] };
  });
  // 용지·글꼴
  const body = wAll(doc, 'body')[0]; const sect = kids(body, 'sectPr').at(-1);
  const tw = (v) => Math.round(Number(v || 0) / 5.67) / 10;   // twip → mm(0.1) — 1mm = 56.7 twip [hwpx-cowork 2026-12-19 고침: 예전 /56.7 은 cm 값을 mm 로 적었다(A4 = 21×29.7mm)]
  const pg = sect && kid(sect, 'pgSz'), mar = sect && kid(sect, 'pgMar');
  const page = pg ? { width_mm: tw(wa(pg, 'w')), height_mm: tw(wa(pg, 'h')), ...(wa(pg, 'orient') ? { orient: wa(pg, 'orient') } : {}), ...(mar ? { margin_mm: { top: tw(wa(mar, 'top')), bottom: tw(wa(mar, 'bottom')), left: tw(wa(mar, 'left')), right: tw(wa(mar, 'right')), header: tw(wa(mar, 'header')), footer: tw(wa(mar, 'footer')) } } : {}) } : null;
  const runLook = (pr) => { const f = kid(pr, 'rFonts'); const sz = wa(kid(pr, 'sz'), 'val'); return { font: f ? (wa(f, 'eastAsia') || wa(f, 'ascii') || wa(f, 'hAnsi')) : '', size_pt: sz ? Number(sz) / 2 : null }; };
  const dd = sd && all(sd, 'docDefaults')[0];
  const fonts = { defaults: dd ? runLook(kid(kid(dd, 'rPrDefault'), 'rPr')) : null, normal: defP ? runLook(kid(defP, 'rPr')) : null };
  const used = new Set([...wAll(doc, 'pStyle'), ...wAll(doc, 'rStyle'), ...wAll(doc, 'tblStyle')].map((n) => wa(n, 'val')));
  const styles = sd ? wAll(sd, 'style').filter((s) => used.has(wa(s, 'styleId')) || ['1', 'true', 'on'].includes(wa(s, 'default'))).map((s) => ({ name: styleName(s), type: wa(s, 'type') || 'paragraph', ...runLook(kid(s, 'rPr')) })).slice(0, 80) : [];
  const sections = await exampleSections(pkg, doc, blocks, tw);
  const out = { blocks, page, fonts, styles, sections, altChunk: wAll(doc, 'altChunk').length > 0 };
  if (sha) { viewCache.set(sha, out); if (viewCache.size > VIEW_CACHE_MAX) viewCache.delete(viewCache.keys().next().value); }
  return out;
}
/** 영역 어림 — 차례·장 제목(가장 높은 제목 수준)·구역 나눔에서 새 영역 */
export function guessDocxRegions(blocks) {
  const body = blocks.filter((b) => b.kind !== 'section');
  if (!body.length) return [];
  // 영역을 가르는 제목 수준 = 가장 높은 수준. 그 수준이 문서 맨 앞 제목 하나뿐이면(문서 제목) 다음 수준(장 제목)
  const heads = body.filter((b) => b.kind === 'heading');
  const levels = [...new Set(heads.map((b) => b.level || 1))].sort((x, y) => x - y);
  let top = levels[0] ?? 9;
  const topHeads = heads.filter((b) => (b.level || 1) === top);
  if (levels.length > 1 && topHeads.length === 1 && body.indexOf(topHeads[0]) === 0) top = levels[1];
  const out = [];
  body.forEach((b, i) => {
    const prev = body[i - 1];
    const start = i === 0 || b.kind === 'toc' && prev?.kind !== 'toc' || (b.kind === 'heading' && b.level === top) || prev?.section_break || (b.page_break && b.kind !== 'empty');
    const last = out.at(-1);
    if (start || !last) { const kind = i === 0 ? '앞부분' : b.kind === 'toc' ? '차례' : '본문'; out.push({ from: b.at, kind, name: kind === '본문' ? clip(b.text, 30) || '본문' : kind, count: 1 }); }
    else last.count++;
  });
  return out;
}
/** 문서 틀 — regions(학습 때 AI 가 준 것, 없으면 어림) → 영역마다 블록 범위·제목·예시 답변 ops */
export function docxFrame(ex, regions, { resource = 'docx/example-1.docx' } = {}) {
  const body = ex.blocks.filter((b) => b.kind !== 'section');
  // [hwpx-cowork] 2026-12-19 구역 — 예시에 구역이 둘 이상이면 틀에 구역 목록과 영역마다 그 안에서 끝나는 구역(끝 블록을 넣으면 그 구역의 용지·머리말이 함께 들어온다)
  const sections = (ex.sections || []).map(({ n, from, to, page, header, footer, first_page, even_pages, page_number_start, page_number_format, section_start, last }) => ({ n, from, to, page, ...(header != null ? { header } : {}), ...(footer != null ? { footer } : {}), ...(first_page ? { first_page } : {}), ...(even_pages ? { even_pages } : {}), ...(page_number_start != null ? { page_number_start } : {}), ...(page_number_format ? { page_number_format } : {}), ...(section_start ? { section_start } : {}), ...(last ? { last: true } : {}) }));
  // 영역 첫 블록이 든 구역 번호(그 영역 시작에 유효한 쪽 설정 = sections[n-1])
  const sectionAt = (atRef) => { const i = body.findIndex((b) => b.at === atRef); return sections.find((x) => body.findIndex((b) => b.at === x.from) <= i && i <= body.findIndex((b) => b.at === x.to))?.n; };
  const sectionEnds = (bs) => {
    if (sections.length < 2) return {};
    const ends = sections.filter((x) => !x.last && bs.some((b) => b.at === x.to)).map((x) => ({ at: x.to, section: x.n, page: x.page, ...(x.header != null ? { header: x.header } : {}) }));
    const n = sectionAt(bs[0].at);
    return { ...(n ? { section: n } : {}), ...(ends.length ? { section_ends: ends } : {}) };
  };
  const at = new Map(body.map((b, i) => [b.at, i]));
  const norm = (v) => { const n = blockNo(v); return n == null ? null : bRef(n); };
  const given = Array.isArray(regions) && regions.length;
  const regs = (given ? regions : guessDocxRegions(ex.blocks)).map((r) => ({ ...r, a: at.get(norm(r.from)) })).filter((r) => r.a != null).sort((x, y) => x.a - y.a);
  if (body.length && (!regs.length || regs[0].a !== 0)) regs.unshift({ from: body[0].at, name: '앞부분', a: 0 });
  return { basis: given ? 'skill' : 'guess', blocks: body.length, regions: regs.map((r, k) => {
    const toI = r.to != null && at.has(norm(r.to)) && at.get(norm(r.to)) >= r.a ? at.get(norm(r.to)) : (regs[k + 1]?.a ?? body.length) - 1;
    const bs = body.slice(r.a, toI + 1);
    return { n: k + 1, name: r.name, from: bs[0].at, to: bs.at(-1).at, blocks: bs.length,
      ...(r.note ? { note: r.note } : {}), ...(r.optional ? { optional: true } : {}), ...(r.varies ? { varies: true } : {}), ...(r.repeat ? { repeat: true } : {}),
      headings: bs.filter((b) => b.kind === 'heading').map((b) => `${'#'.repeat(b.level || 1)} ${clip(b.text, 40)}`).slice(0, 10),
      styles: [...new Set(bs.map((b) => b.style).filter(Boolean))].slice(0, 12),
      ...sectionEnds(bs),
      ops: [{ op: 'insert_document', resource, from: bs[0].at, to: bs.at(-1).at, after: 'end', fill: bs.flatMap((b) => b.fill) }] };
  }), ...(sections.length > 1 ? { sections } : {}) };
}
/** 문단 꼴 열쇠 — 스타일 + 문단 모양(번호 목록 id 는 빼고 수준만) + 주된 글자 모양 */
function lookKey(p) {
  const pPr = kid(p, 'pPr');
  let pp = '';
  if (pPr) { const c = pPr.cloneNode(true); for (const k of kids(c)) if (['rPr', 'sectPr', 'pPrChange'].includes(k.localName)) remove(k); for (const n of wAll(c, 'numId')) remove(n); pp = canon(c); }
  const dom = dominantRun(textRuns(p));
  return `${pp}|${canon(dom && kid(dom, 'rPr'))}`;
}
/** 학습 초안 — 영역 어림 · 역할 스타일 후보 · 영역 매크로 · 지침 초안(예시 글은 싣지 않는다) · skill_save 인자 */
export async function docxSkillDraft(bytes, { name = '' } = {}) {
  const ex = await docxExampleBlocks(bytes);
  const pkg = await openDocx(bytes, { label: '예시 DOCX' });
  const blocks = domBlocks(await domOf(pkg, pkg.main));
  const regions = guessDocxRegions(ex.blocks);
  // 역할 후보 — 같은 꼴 문단 무리(제목·목록·본문)
  const groups = new Map();
  for (const b of ex.blocks) {
    if (!['heading', 'list', 'paragraph'].includes(b.kind)) continue;
    const key = `${b.kind}|${b.level || ''}|${lookKey(blocks[b.index].node)}`;
    const g = groups.get(key) || { kind: b.kind, level: b.level, style: b.style, first: b.at, count: 0 };
    g.count++; groups.set(key, g);
  }
  const roleName = (g, k) => (g.kind === 'heading' ? `제목 ${g.level}` : g.kind === 'list' ? '글머리' : '본문') + (k ? ` ${k + 1}` : '');
  const seen = new Map(); const styles = [];
  for (const g of [...groups.values()].sort((x, y) => y.count - x.count).filter((g) => g.kind === 'heading' || g.count >= 2).slice(0, 12)) {
    const base = roleName(g, 0); const k = seen.get(base) || 0; seen.set(base, k + 1);
    styles.push({ name: k ? `${base} ${k + 1}` : base, from: g.first, count: g.count, example_style: g.style });
  }
  // 매크로 이름은 겹치지 않게(같은 제목 글·이름 없는 영역이 여럿이면 「… 영역 2」) — skill_save 는 같은 이름을 거절한다
  const used = new Map();
  const macros = regions.filter((r) => r.count <= 60).slice(0, 8).map((r) => {
    const base = r.kind === '본문' ? `${clip(r.name, 20)} 영역` : `${r.kind} 영역`;
    const k = (used.get(base) || 0) + 1; used.set(base, k);
    return { name: k > 1 ? `${base} ${k}` : base, from: r.from, to: bRef(blockNo(r.from) + r.count - 1) };
  });
  const p = ex.page, f = ex.fonts;
  const lines = [
    p && `용지 ${p.width_mm}×${p.height_mm}mm${p.margin_mm ? ` · 여백 위 ${p.margin_mm.top} 아래 ${p.margin_mm.bottom} 왼쪽 ${p.margin_mm.left} 오른쪽 ${p.margin_mm.right}mm` : ''}`,
    f?.normal?.font || f?.defaults?.font ? `본문 글꼴 ${f.normal?.font || f.defaults?.font}${(f.normal?.size_pt || f.defaults?.size_pt) ? ` ${f.normal?.size_pt || f.defaults?.size_pt}pt` : ''}` : null,
    ...styles.map((s) => `${s.name}: 예시 스타일 「${s.example_style || '기본'}」 꼴 · 예시 ${s.count}곳`),
  ].filter(Boolean);
  return {
    blocks: ex.blocks.filter((b) => b.kind !== 'section').length,
    regions: regions.map((r) => ({ from: r.from, name: r.name, kind: r.kind, blocks: r.count })),
    skill_save: { op: 'skill_save', name: name || '기관 문서 서식', instructions: lines.join('\n'), styles: styles.map(({ name: n, from }) => ({ name: n, from })), macros, frame: { regions: regions.map((r) => ({ from: r.from, name: r.kind === '본문' ? r.name : r.kind })) }, mask: [] },
  };
}

// ---------- 학습 사본 ----------
const PERSONAL_REL = /\/(?:comments|commentsExtended|commentsIds|commentsExtensible|people|customXml|glossaryDocument|core-properties|extended-properties|custom-properties|thumbnail|printerSettings|attachedTemplate)$/i;
/**
 * 학습 사본 — 메모·개인 정보 부품을 빼고 변경 추적을 받아들이고 가릴 글을 같은 길이 ○ 로, 역할 스타일을 입힌다.
 * mask(text) → 가린 글(같은 길이). roles = [{name, from, peers?}] → { bytes, masked, roles:[{name, styleId, count}], notes }
 */
export async function prepareDocxExample(bytes, { mask = null, roles = [] } = {}) {
  const pkg = await openDocx(bytes, { label: '예시 DOCX' });
  await ensureTrailingParagraph(pkg);   // 표로 끝나는 본문 = Word·GenOffice 가 보는 끝 빈 문단까지(번호를 맞춘다)
  // 닿는 부품만 남긴다(뿌리 관계는 본문 하나)
  const keep = new Set(['[Content_Types].xml', '_rels/.rels']);
  const rootRels = await relsOf(pkg, '');
  for (const r of rootRels.list) if (!/\/officeDocument$/.test(r.type)) { remove(r.el); touch(pkg, rootRels.path); }
  const queue = [pkg.main];
  while (queue.length) {
    const part = queue.shift();
    if (keep.has(part)) continue;
    keep.add(part);
    const rels = await relsOf(pkg, part);
    if (rels.doc) keep.add(relsPathOf(part));
    for (const r of rels.list) {
      if (PERSONAL_REL.test(r.type)) { remove(r.el); touch(pkg, rels.path); continue; }
      if (!r.external) queue.push(absTarget(part, r.target));
    }
  }
  for (const f of Object.values(pkg.zip.files)) if (!f.dir && !keep.has(f.name)) removePart(pkg, f.name);
  const ct = await domOf(pkg, '[Content_Types].xml');
  for (const o of all(ct, 'Override')) if (!keep.has(o.getAttribute('PartName').replace(/^\//, ''))) remove(o);
  touch(pkg, '[Content_Types].xml');
  // 이야기 부품(본문·머리말·꼬리말·각주) — 변경 추적·메모·가리기
  const parts = await mainParts(pkg);
  const stories = [...keep].filter((p) => p === pkg.main || /\/(header|footer|footnotes|endnotes)\d*\.xml$/i.test(p));
  let masked = 0;
  for (const sp of stories) {
    const d = await domOf(pkg, sp); if (!d) continue;
    acceptRevisions(d.documentElement); stripComments(d.documentElement);
    if (mask) for (const p of wAll(d, 'p')) {
      const ts = textRuns(p).flatMap((r) => kids(r, 't'));
      const text = ts.map((t) => t.textContent).join('');
      if (!text) continue;
      const m = mask(text);
      if (m === text || m.length !== text.length) continue;
      let o = 0;
      for (const t of ts) { const v = m.slice(o, o + t.textContent.length); o += t.textContent.length; if (v !== t.textContent) { while (t.firstChild) t.removeChild(t.firstChild); t.appendChild(d.createTextNode(v)); masked++; } }
    }
    touch(pkg, sp);
  }
  // 설정의 개인 자리
  if (parts.settings) { const sd = await domOf(pkg, parts.settings); if (sd) { for (const n of [...wAll(sd, 'attachedTemplate'), ...wAll(sd, 'docVars'), ...wAll(sd, 'rsids'), ...wAll(sd, 'mailMerge')]) remove(n); touch(pkg, parts.settings); } }
  const roleOut = roles.length ? await applyRoleStyles(pkg, roles) : { roles: [], notes: [] };
  return { bytes: await saveDocx(pkg), masked, roles: roleOut.roles, notes: roleOut.notes, blocks: domBlocks(await domOf(pkg, pkg.main)).length };
}
/** 역할 스타일을 예시 사본에 만들고 입힌다(HWPX 학습 때 역할 스타일 입히기와 같은 뜻 — 부분 강조는 글자 모양으로 남긴다) */
async function applyRoleStyles(pkg, roles) {
  const doc = await domOf(pkg, pkg.main);
  const blocks = domBlocks(doc);
  const sPath = (await mainParts(pkg)).styles; const sd = sPath && await domOf(pkg, sPath);
  if (!sd) throw fail('역할 스타일을 만들 스타일 부품이 예시에 없다');
  const defP = wAll(sd, 'style').find((s) => (wa(s, 'type') || 'paragraph') === 'paragraph' && ['1', 'true', 'on'].includes(wa(s, 'default')));
  const notes = []; const out = []; const claimed = new Map();
  const nodeAt = (ref, where) => { const n = blockNo(ref); const b = n != null && blocks[n]; if (!b || b.node.localName !== 'p') throw fail(`${where}: ${clip(JSON.stringify(ref), 20)} 은 예시의 문단 블록이 아니다(예시 블록 b0~b${blocks.length - 1})`, 'BAD_ARGS'); return b.node; };
  const plan = roles.map((r, k) => {
    const where = `styles[${k}] 「${r.name}」`;
    const p = nodeAt(r.from, where);
    const explicit = new Set([p, ...(r.peers || []).flatMap((x) => blockList(x, where).map((n) => nodeAt(n, where)))]);
    for (const q of explicit) claimed.set(q, (claimed.get(q) || 0) + 1);
    return { r, p, explicit, key: lookKey(p), where };
  });
  const byKey = new Map(); for (const x of plan) byKey.set(x.key, (byKey.get(x.key) || 0) + 1);
  let k = 0;
  for (const x of plan) {
    const { r, p } = x;
    const existing = wAll(sd, 'style').find((s) => nameKey(styleName(s)) === nameKey(r.name));
    const cur = wa(kid(kid(p, 'pPr'), 'pStyle'), 'val') || (defP ? wa(defP, 'styleId') : '');
    let id;
    if (existing) {
      if (wa(existing, 'styleId') !== cur) throw fail(`${x.where}: 예시에 이름이 같은 다른 스타일이 있다 — 다른 역할 이름을 준다`, 'BAD_ARGS');
      id = cur;
    } else {
      const ids = new Set(wAll(sd, 'style').map((s) => wa(s, 'styleId')));
      do { k++; id = `HxRole${k}`; } while (ids.has(id));
      const st = wEl(sd, 'style', { type: 'paragraph', customStyle: '1', styleId: id });
      st.appendChild(wEl(sd, 'name', { val: r.name }));
      if (cur) st.appendChild(wEl(sd, 'basedOn', { val: cur }));
      st.appendChild(wEl(sd, 'qFormat'));
      const pPr = kid(p, 'pPr');
      if (pPr) { const c = sd.importNode(pPr, true); for (const n of kids(c)) if (['pStyle', 'rPr', 'sectPr', 'pPrChange'].includes(n.localName)) remove(n); if (kids(c).length) st.appendChild(c); }
      const dom = dominantRun(textRuns(p)); const rPr = dom && kid(dom, 'rPr');
      if (rPr) { const c = sd.importNode(rPr, true); for (const n of kids(c)) if (['rStyle', 'ins', 'del', 'rPrChange'].includes(n.localName)) remove(n); if (kids(c).length) st.appendChild(c); }
      sd.documentElement.appendChild(st);
      touch(pkg, sPath);
    }
    const style = wAll(sd, 'style').find((s) => wa(s, 'styleId') === id);
    // 입힐 문단 — 적은 문단 + 같은 꼴(다른 역할과 꼴이 같지 않을 때만)
    const targets = new Set(x.explicit);
    if (byKey.get(x.key) === 1) { for (const b of blocks) if (b.node.localName === 'p' && !claimed.has(b.node) && paraText(b.node).trim() && lookKey(b.node) === x.key) targets.add(b.node); }
    else notes.push(`「${r.name}」 와 꼴이 같은 다른 역할이 있어 같은 꼴 문단에 넓히지 않았다 — peers 로 적는다`);
    for (const q of targets) stampStyle(q, id, style);
    out.push({ name: r.name, styleId: id, from: bRef(blockNo(r.from)), count: targets.size });
  }
  touch(pkg, pkg.main);
  return { roles: out, notes };
}
/** 문단에 스타일을 입히고 스타일과 같은 직접 모양은 걷는다(다른 것 = 강조는 남긴다) */
function stampStyle(p, id, style) {
  const pPr = ensurePr(p, 'pPr');
  putOrdered(pPr, wEl(p.ownerDocument, 'pStyle', { val: id }), 'pPr');
  const sp = kid(style, 'pPr'), sr = kid(style, 'rPr');
  if (sp) for (const c of kids(pPr)) { if (c.localName === 'pStyle' || c.localName === 'sectPr' || c.localName === 'rPr') continue; const s = kid(sp, c.localName); if (s && canon(s) === canon(c)) remove(c); }
  if (sr) for (const r of textRuns(p)) { const rp = kid(r, 'rPr'); if (!rp) continue; for (const c of kids(rp)) { const s = kid(sr, c.localName); if (s && canon(s) === canon(c)) remove(c); } if (!kids(rp).length) remove(rp); }
}

/** 남은 예시 글 — 대상에 그대로 남은 예시 줄(6글자 넘고 예시에 두 번 이하) */
export async function docxLeftover(targetBytes, exampleBytes, { sha = null } = {}) {
  const ex = await docxExampleBlocks(exampleBytes, { sha });
  const seen = new Map();
  for (const b of ex.blocks) for (const f of b.fill) for (const line of String(f.with).split('\n')) { const v = line.trim(); if (v) seen.set(v, (seen.get(v) || 0) + 1); }
  const lines = new Set([...seen].filter(([v, n]) => n <= 2 && v.length >= 6 && /[가-힣A-Za-z0-9]/.test(v) && !/^[○\s·.,-]+$/.test(v)).map(([v]) => v));
  const cur = await docxExampleBlocks(targetBytes);
  const out = [];
  for (const b of cur.blocks) for (const f of b.fill) for (const line of String(f.with).split('\n')) { const v = line.trim(); if (lines.has(v)) out.push({ at: f.at, ...(f.row != null ? { row: f.row, col: f.col } : {}), text: clip(v, 60) }); }
  return out;
}
export { openDocx, saveDocx, DocxImporter, clip };
export const DOCX_SERVER_OPS = new Set(['insert_document', 'applyTemplate', 'agency_macro', 'replace', 'insert', 'format', 'set_header_footer']);
/** HWPX 꼴 op 중 GenOffice op 로 그대로 옮길 수 있는 것 → GenOffice op(아니면 null) */
export function docxNativeOp(op) {
  if (op?.op === 'replace_all') {
    if (typeof op.find !== 'string' || !op.find) throw fail('replace_all 의 find 는 비지 않은 글이다', 'BAD_OPS');
    // with 를 빠뜨려 찾은 글을 모두 지우지 않게 — 지우려면 with:'' 를 밝혀 준다
    if (op.with == null && op.replace == null) throw fail(`replace_all 에 with 가 없다(받음: find ${JSON.stringify(clip(op.find, 40))}) — 바꿀 글을 with 에, 지우려면 with:''`, 'BAD_OPS');
    return { op: 'findReplace', find: op.find, replace: String(op.with ?? op.replace ?? ''), ...(op.match_case || op.matchCase ? { matchCase: true } : {}), ...(op.at != null ? { target: { blockIndexes: blockList(op.at, 'replace_all') } } : {}) };
  }
  if (op?.op === 'delete_paragraphs') {
    const list = op.at != null ? blockList(op.at, 'delete_paragraphs') : op.from != null ? blockList({ from: op.from, to: op.to ?? op.from }, 'delete_paragraphs') : null;
    if (!list?.length) throw fail('delete_paragraphs 의 at(블록 번호 · 목록 · \'b3..b9\')이 없다', 'BAD_OPS');
    return { op: 'deleteBlocks', target: { blockIndexes: list } };
  }
  if (op?.op === 'move_paragraphs') {
    const list = op.at != null ? blockList(op.at, 'move_paragraphs') : blockList({ from: op.from, to: op.to ?? op.from }, 'move_paragraphs');
    const after = op.after === 'start' ? -1 : blockNo(op.after);
    if (after == null) throw fail(`move_paragraphs 의 after 가 블록 번호가 아니다(받음: ${JSON.stringify(op.after ?? null)}) — 맨 앞은 'start', 문서 끝은 마지막 블록 번호(read 의 blocks)`, 'BAD_OPS');
    return { op: 'moveBlocks', blockIndexes: list, afterBlockIndex: after };
  }
  return null;
}
void JSZip; void partBytes; void setBinary; void addRel; void relPart; void REL;
