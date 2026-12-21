// [hwpx-cowork 2026-12-18] Word(DOCX) 패키지 다루기 — 기관 서식(예시 범위 넣기·서식 들이기)과 HWPX 꼴 편집이 함께 쓴다.
// 본문(word/document.xml)은 글 그대로 두고 바꾸는 블록 자리만 잘라 끼운다(손대지 않은 바이트는 그대로 — GenOffice 의 patch-save 와 같은 생각).
// 블록 번호 = GenOffice docs_read 의 index(본문 맨 위 요소 차례, 두 개 넘게 w:p·w:tbl 을 담은 w:sdt 는 그 안 요소마다 한 블록 —
// vendor/genoffice packages/docx-engine/src/scan.ts·parse-sdt.ts splitSdtParts 와 같은 규칙). w:altChunk 는 GenOffice 가 펼치므로 번호가 다를 수 있어 알린다.
// styles·numbering·관계·내용 종류·각주 같은 작은 부품은 DOM 으로 고치고 저장 때 다시 쓴다.
import { posix } from 'node:path';
import { randomBytes } from 'node:crypto';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { readBounded } from '../../server/skill-archive.js';

export const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
export const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const FRAG_NS = 'urn:hwpx-cowork:docx-fragment';
export const REL = {
  doc: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
  styles: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles',
  numbering: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering',
  footnotes: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes',
  endnotes: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/endnotes',
  theme: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme',
  settings: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings',
  header: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header',
  footer: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer',
};
const CT = {
  styles: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
  numbering: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
  footnotes: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
  endnotes: 'application/vnd.openxmlformats-officedocument.wordprocessingml.endnotes+xml',
  settings: 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml',
};
// 따라 옮기지 않는 관계(문서 단위 부품·개인 정보) — 각주·미주는 따로 옮긴다
const NO_COPY_REL = /\/(?:comments|commentsExtended|commentsIds|commentsExtensible|people|styles|numbering|fontTable|settings|webSettings|theme|footnotes|endnotes|glossaryDocument|customXml|stylesWithEffects|core-properties|extended-properties|custom-properties|thumbnail|printerSettings)$/i;
const LIMITS = { files: 6000, total: 1024 * 1048576, entry: 512 * 1048576 };

export class DocxError extends Error { constructor(code, message) { super(message); this.name = 'DocxError'; this.code = code; } }
const fail = (message, code = 'DOCX') => new DocxError(code, message);

// ---------- XML 도우미 ----------
const parser = () => new DOMParser({ onError: (level, msg) => { if (level === 'fatalError') throw fail(`XML 을 읽지 못했다: ${String(msg).slice(0, 160)}`); } });
export const parseXml = (s) => parser().parseFromString(String(s), 'application/xml');
export const serializeXml = (doc) => new XMLSerializer().serializeToString(doc);
export const kids = (el, name = null) => Array.from(el?.childNodes || []).filter((n) => n.nodeType === 1 && (!name || n.localName === name));
export const kid = (el, name) => kids(el, name)[0] || null;
export const all = (el, name) => Array.from(el.getElementsByTagNameNS('*', name));
export const wAll = (el, name) => Array.from(el.getElementsByTagNameNS(W_NS, name));
export const wa = (el, name) => (el ? (el.getAttributeNS(W_NS, name) ?? '') || '' : '');
export function setWa(el, name, value) { el.setAttributeNS(W_NS, 'w:' + name, String(value)); }
export const wEl = (doc, name, attrs = {}) => { const e = doc.createElementNS(W_NS, 'w:' + name); for (const [k, v] of Object.entries(attrs)) setWa(e, k, v); return e; };
export const remove = (n) => n?.parentNode?.removeChild(n);
export function unwrap(el) { const p = el.parentNode; while (el.firstChild) p.insertBefore(el.firstChild, el); p.removeChild(el); }
export const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ECMA-376 차례 — Word 는 차례가 틀린 속성 요소를 '읽을 수 없는 내용'으로 본다
export const ORDER = {
  rPr: ['ins', 'del', 'moveFrom', 'moveTo', 'rStyle', 'rFonts', 'b', 'bCs', 'i', 'iCs', 'caps', 'smallCaps', 'strike', 'dstrike', 'outline', 'shadow', 'emboss', 'imprint', 'noProof', 'snapToGrid', 'vanish', 'webHidden', 'color', 'spacing', 'w', 'kern', 'position', 'sz', 'szCs', 'highlight', 'u', 'effect', 'bdr', 'shd', 'fitText', 'vertAlign', 'rtl', 'cs', 'em', 'lang', 'eastAsianLayout', 'specVanish', 'oMath', 'rPrChange'],
  pPr: ['pStyle', 'keepNext', 'keepLines', 'pageBreakBefore', 'framePr', 'widowControl', 'numPr', 'suppressLineNumbers', 'pBdr', 'shd', 'tabs', 'suppressAutoHyphens', 'kinsoku', 'wordWrap', 'overflowPunct', 'topLinePunct', 'autoSpaceDE', 'autoSpaceDN', 'bidi', 'adjustRightInd', 'snapToGrid', 'spacing', 'ind', 'contextualSpacing', 'mirrorIndents', 'suppressOverlap', 'jc', 'textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'],
  style: ['name', 'aliases', 'basedOn', 'next', 'link', 'autoRedefine', 'hidden', 'uiPriority', 'semiHidden', 'unhideWhenUsed', 'qFormat', 'locked', 'personal', 'personalCompose', 'personalReply', 'rsid', 'pPr', 'rPr', 'tblPr', 'trPr', 'tcPr', 'tblStylePr'],
  sectPr: ['headerReference', 'footerReference', 'footnotePr', 'endnotePr', 'type', 'pgSz', 'pgMar', 'paperSrc', 'pgBorders', 'lnNumType', 'pgNumType', 'cols', 'formProt', 'vAlign', 'noEndnote', 'titlePg', 'textDirection', 'bidi', 'rtlGutter', 'docGrid', 'printerSettings', 'sectPrChange'],
  settings: ['writeProtection', 'view', 'zoom', 'removePersonalInformation', 'removeDateAndTime', 'doNotDisplayPageBoundaries', 'displayBackgroundShape', 'printPostScriptOverText', 'printFractionalCharacterWidth', 'printFormsData', 'embedTrueTypeFonts', 'embedSystemFonts', 'saveSubsetFonts', 'saveFormsData', 'mirrorMargins', 'alignBordersAndEdges', 'bordersDoNotSurroundHeader', 'bordersDoNotSurroundFooter', 'gutterAtTop', 'hideSpellingErrors', 'hideGrammaticalErrors', 'activeWritingStyle', 'proofState', 'formsDesign', 'attachedTemplate', 'linkStyles', 'stylePaneFormatFilter', 'stylePaneSortMethod', 'documentType', 'mailMerge', 'revisionView', 'trackRevisions', 'doNotTrackMoves', 'doNotTrackFormatting', 'documentProtection', 'autoFormatOverride', 'styleLockTheme', 'styleLockQFSet', 'defaultTabStop', 'autoHyphenation', 'consecutiveHyphenLimit', 'hyphenationZone', 'doNotHyphenateCaps', 'showEnvelope', 'summaryLength', 'clickAndTypeStyle', 'defaultTableStyle', 'evenAndOddHeaders', 'bookFoldRevPrinting', 'bookFoldPrinting', 'bookFoldPrintingSheets', 'drawingGridHorizontalSpacing', 'drawingGridVerticalSpacing', 'displayHorizontalDrawingGridEvery', 'displayVerticalDrawingGridEvery', 'doNotUseMarginsForDrawingGridOrigin', 'drawingGridHorizontalOrigin', 'drawingGridVerticalOrigin', 'doNotShadeFormData', 'noPunctuationKerning', 'characterSpacingControl', 'printTwoOnOne', 'strictFirstAndLastChars', 'noLineBreaksAfter', 'noLineBreaksBefore', 'savePreviewPicture', 'doNotValidateAgainstSchema', 'saveInvalidXml', 'ignoreMixedContent', 'alwaysShowPlaceholderText', 'doNotDemarcateInvalidXml', 'saveXmlDataOnly', 'useXSLTWhenSaving', 'saveThroughXslt', 'showXMLTags', 'alwaysMergeEmptyNamespace', 'updateFields', 'hdrShapeDefaults', 'footnotePr', 'endnotePr', 'compat', 'docVars', 'rsids', 'mathPr', 'attachedSchema', 'themeFontLang', 'clrSchemeMapping', 'doNotIncludeSubdocsInStats', 'doNotAutoCompressPictures', 'forceUpgrade', 'captions', 'readModeInkLockDown', 'smartTagType', 'schemaLibrary', 'shapeDefaults', 'doNotEmbedSmartTags', 'decimalSymbol', 'listSeparator'],
};
/** el 을 parent 안 차례(ORDER[kind])에 맞는 자리에 넣는다 — 같은 이름이 있으면 바꾼다 */
export function putOrdered(parent, el, kind) {
  const order = ORDER[kind]; const rank = (n) => { const i = order.indexOf(n.localName); return i < 0 ? order.length : i; };
  const same = kids(parent, el.localName)[0];
  if (same) { parent.replaceChild(el, same); return el; }
  const r = rank(el);
  const after = kids(parent).find((n) => rank(n) > r);
  if (after) parent.insertBefore(el, after); else parent.appendChild(el);
  return el;
}
/** 속성 요소 안 같은 바탕(rPr·pPr) — 없으면 만든다 */
export function ensurePr(parent, name, kind = name) {
  let pr = kid(parent, name);
  if (!pr) { pr = parent.ownerDocument.createElementNS(W_NS, 'w:' + name); if (name === 'pPr' || name === 'rPr' || name === 'tblPr' || name === 'tcPr' || name === 'trPr') parent.insertBefore(pr, parent.firstChild); else parent.appendChild(pr); }
  void kind; return pr;
}
/** 비교용 꼴 — rsid 속성·글자 사이 빈칸을 빼고, 속성 이름 차례를 맞춘다 */
export function canon(el) {
  if (!el) return '';
  const walk = (n) => {
    if (n.nodeType === 3) return n.nodeValue.trim() ? xmlEscape(n.nodeValue) : '';
    if (n.nodeType !== 1) return '';
    const attrs = Array.from(n.attributes || []).filter((a) => !/^rsid/.test(a.localName) && a.prefix !== 'xmlns' && a.name !== 'xmlns').map((a) => `${a.localName}=${a.value}`).sort();
    return `<${n.localName} ${attrs.join(' ')}>${Array.from(n.childNodes).map(walk).join('')}</${n.localName}>`;
  };
  return walk(el);
}

// ---------- 패키지 ----------
const relsPathOf = (part) => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
const absTarget = (part, target) => (target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(posix.dirname(part), target)));
const relTarget = (part, path) => posix.relative(posix.dirname(part), path) || posix.basename(path);

export async function openDocx(bytes, { label = 'DOCX' } = {}) {
  let zip;
  try { zip = await JSZip.loadAsync(bytes); } catch { throw fail(`열 수 있는 ${label} 파일이 필요하다`); }
  const files = Object.values(zip.files).filter((f) => !f.dir);
  if (files.length > LIMITS.files) throw fail(`${label} 안 파일이 너무 많다(${files.length}개)`);
  let total = 0;
  for (const f of files) {
    const name = f.unsafeOriginalName || f.name;
    if (name !== f.name || /(^\/|\\|(^|\/)\.\.?($|\/)|:)/.test(name)) throw fail(`${label} 안 경로가 올바르지 않다: ${name.slice(0, 80)}`);
    total += f._data?.uncompressedSize || 0;
    if (total > LIMITS.total) throw fail(`${label} 를 푼 크기가 너무 크다`);
  }
  const pkg = { zip, label, texts: new Map(), doms: new Map(), dirty: new Set(), binaries: new Map(), removed: new Set() };
  const root = await domOf(pkg, '_rels/.rels');
  const main = root && all(root, 'Relationship').find((r) => r.getAttribute('Type') === REL.doc || /\/officeDocument$/.test(r.getAttribute('Type') || ''));
  pkg.main = main ? absTarget('', main.getAttribute('Target')) : 'word/document.xml';
  if (!zip.file(pkg.main)) throw fail(`${label} 에 본문(document.xml)이 없다`);
  if (!zip.file('[Content_Types].xml')) throw fail(`${label} 에 [Content_Types].xml 이 없다`);
  return pkg;
}
export const hasPart = (pkg, path) => !pkg.removed.has(path) && (pkg.texts.has(path) || pkg.doms.has(path) || pkg.binaries.has(path) || !!pkg.zip.file(path));
export async function partBytes(pkg, path) {
  if (pkg.binaries.has(path)) return pkg.binaries.get(path);
  if (pkg.texts.has(path)) return Buffer.from(pkg.texts.get(path), 'utf8');
  if (pkg.doms.has(path)) return Buffer.from(serializeXml(pkg.doms.get(path)), 'utf8');
  const f = pkg.zip.file(path);
  if (!f || pkg.removed.has(path)) return null;
  if ((f._data?.uncompressedSize || 0) > LIMITS.entry) throw fail(`${pkg.label} 안 ${path} 가 너무 크다`);
  return readBounded(f);
}
export async function partText(pkg, path) {
  if (pkg.texts.has(path)) return pkg.texts.get(path);
  if (pkg.doms.has(path)) return serializeXml(pkg.doms.get(path));
  const b = await partBytes(pkg, path);
  if (!b) return null;
  const s = b.toString('utf8').replace(/^﻿/, '');
  pkg.texts.set(path, s);
  return s;
}
export function setText(pkg, path, s) { pkg.doms.delete(path); pkg.texts.set(path, s); pkg.dirty.add(path); pkg.removed.delete(path); }
export function setBinary(pkg, path, bytes) { pkg.binaries.set(path, bytes); pkg.dirty.add(path); pkg.removed.delete(path); }
export function removePart(pkg, path) { pkg.texts.delete(path); pkg.doms.delete(path); pkg.binaries.delete(path); pkg.dirty.delete(path); pkg.removed.add(path); }
export async function domOf(pkg, path) {
  if (pkg.doms.has(path)) return pkg.doms.get(path);
  const s = await partText(pkg, path);
  if (s == null) return null;
  const d = parseXml(s);
  pkg.texts.delete(path); pkg.doms.set(path, d);
  return d;
}
export function touch(pkg, path) { pkg.dirty.add(path); }
export function newDom(pkg, path, xml) { const d = parseXml(xml); pkg.texts.delete(path); pkg.doms.set(path, d); pkg.dirty.add(path); pkg.removed.delete(path); return d; }
export async function saveDocx(pkg) {
  for (const path of pkg.removed) pkg.zip.remove(path);
  for (const path of pkg.dirty) {
    if (pkg.binaries.has(path)) pkg.zip.file(path, pkg.binaries.get(path));
    else if (pkg.doms.has(path)) pkg.zip.file(path, serializeXml(pkg.doms.get(path)));
    else if (pkg.texts.has(path)) pkg.zip.file(path, pkg.texts.get(path));
  }
  pkg.dirty.clear();
  return pkg.zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
}

// ---------- 관계·내용 종류 ----------
export async function relsOf(pkg, part, create = false) {
  const path = relsPathOf(part);
  let d = await domOf(pkg, path);
  if (!d && create) d = newDom(pkg, path, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PKG_REL_NS}"></Relationships>`);
  return d ? { path, doc: d, list: all(d, 'Relationship').map((r) => ({ id: r.getAttribute('Id'), type: r.getAttribute('Type') || '', target: r.getAttribute('Target') || '', external: r.getAttribute('TargetMode') === 'External', el: r })) } : { path, doc: null, list: [] };
}
/** part 의 관계 중 type 인 것의 부품 경로 */
export async function relPart(pkg, part, type) {
  const r = (await relsOf(pkg, part)).list.find((x) => x.type === type && !x.external);
  return r ? absTarget(part, r.target) : null;
}
export async function addRel(pkg, part, type, target, { external = false } = {}) {
  const rels = await relsOf(pkg, part, true);
  const used = new Set(rels.list.map((r) => r.id));
  let n = rels.list.reduce((m, r) => Math.max(m, Number(/^rId(\d+)$/.exec(r.id)?.[1] || 0)), 0) + 1;
  while (used.has(`rId${n}`)) n++;
  const el = rels.doc.createElementNS(PKG_REL_NS, 'Relationship');
  el.setAttribute('Id', `rId${n}`); el.setAttribute('Type', type); el.setAttribute('Target', external ? target : relTarget(part, target));
  if (external) el.setAttribute('TargetMode', 'External');
  rels.doc.documentElement.appendChild(el);
  touch(pkg, rels.path);
  return `rId${n}`;
}
export async function contentTypeOf(pkg, path) {
  const d = await domOf(pkg, '[Content_Types].xml');
  const over = all(d, 'Override').find((o) => o.getAttribute('PartName') === '/' + path);
  if (over) return { override: over.getAttribute('ContentType') };
  const ext = posix.extname(path).slice(1).toLowerCase();
  const def = all(d, 'Default').find((o) => (o.getAttribute('Extension') || '').toLowerCase() === ext);
  return def ? { ext, def: def.getAttribute('ContentType') } : null;
}
export async function setContentType(pkg, path, ct) {
  const d = await domOf(pkg, '[Content_Types].xml');
  if (!ct) return;
  if (ct.override) {
    if (all(d, 'Override').some((o) => o.getAttribute('PartName') === '/' + path)) return;
    const o = d.createElementNS(CT_NS, 'Override'); o.setAttribute('PartName', '/' + path); o.setAttribute('ContentType', ct.override);
    d.documentElement.appendChild(o);
  } else {
    if (all(d, 'Default').some((o) => (o.getAttribute('Extension') || '').toLowerCase() === ct.ext)) return;
    const o = d.createElementNS(CT_NS, 'Default'); o.setAttribute('Extension', ct.ext); o.setAttribute('ContentType', ct.def);
    const first = kids(d.documentElement, 'Override')[0];
    if (first) d.documentElement.insertBefore(o, first); else d.documentElement.appendChild(o);
  }
  touch(pkg, '[Content_Types].xml');
}
function freeName(pkg, path, taken) {
  if (!hasPart(pkg, path) && !taken.has(path)) return path;
  const dir = posix.dirname(path), ext = posix.extname(path), stem = posix.basename(path, ext).replace(/_h\d+$/, '');
  for (let k = 2; ; k++) { const p = posix.join(dir, `${stem}_h${k}${ext}`); if (!hasPart(pkg, p) && !taken.has(p)) return p; }
}
/**
 * 옮기기 문맥 — 예시(source) 부품 하나(srcPart)의 관계 id 를 대상(target) 부품(dstPart) 관계로 옮긴다(그림·차트·하이퍼링크·개체 …).
 * 같은 원본 부품은 한 번만 복사한다(memo).
 */
/** 머리말·꼬리말 관계 — 바이트 그대로 옮기지 않고 본문처럼 다시 잇는다(prepareStory) */
const STORY_REL = /\/(?:header|footer)$/;
/**
 * @param {{prepareStory?:(dom:Document, srcPath:string, dstPath:string)=>Promise<void>}} [opts]
 *   prepareStory — 머리말·꼬리말 사본의 스타일·번호·관계·책갈피를 대상에 맞게 고친다(DocxImporter.prepare). 없으면 바이트 그대로
 *   (실제 문서 확인 2026-12-18: 바이트 그대로면 머리말이 대상에 없는 스타일 id 를 가리켜 머리말 높이·쪽 수가 달라졌다)
 */
export function partCopier(source, target, opts = {}) {
  const copied = new Map(); const taken = new Set();
  async function copyStory(srcPath) {
    if (!opts.prepareStory) return copyPart(srcPath);
    if (copied.has(srcPath)) return copied.get(srcPath);
    const d = await domOf(source, srcPath);
    if (!d) throw fail(`예시 안 부품 ${srcPath} 가 없다`);
    const dst = freeName(target, srcPath, taken); taken.add(dst);
    copied.set(srcPath, dst);
    const copy = newDom(target, dst, serializeXml(d));
    await opts.prepareStory(copy, srcPath, dst);
    touch(target, dst);
    const ct = await contentTypeOf(source, srcPath);
    if (ct) await setContentType(target, dst, ct);
    return dst;
  }
  async function copyPart(srcPath) {
    if (copied.has(srcPath)) return copied.get(srcPath);
    const bytes = await partBytes(source, srcPath);
    if (!bytes) throw fail(`예시 안 부품 ${srcPath} 가 없다`);
    const dst = freeName(target, srcPath, taken); taken.add(dst);
    copied.set(srcPath, dst);
    const ct = await contentTypeOf(source, srcPath);
    const srcRels = await relsOf(source, srcPath);
    if (srcRels.doc && srcRels.list.length) {
      const out = await relsOf(target, dst, true);
      for (const r of srcRels.list) {
        if (NO_COPY_REL.test(r.type)) continue;
        const el = out.doc.createElementNS(PKG_REL_NS, 'Relationship');
        el.setAttribute('Id', r.id); el.setAttribute('Type', r.type);
        if (r.external) { el.setAttribute('Target', r.target); el.setAttribute('TargetMode', 'External'); }
        else { const sub = await copyPart(absTarget(srcPath, r.target)); el.setAttribute('Target', relTarget(dst, sub)); }
        out.doc.documentElement.appendChild(el);
      }
      touch(target, out.path);
    }
    setBinary(target, dst, bytes);
    if (ct) await setContentType(target, dst, ct);
    return dst;
  }
  const relMemo = new Map();
  /** srcPart 의 rid → dstPart 의 새 rid */
  async function rel(srcPart, rid, dstPart) {
    const key = `${srcPart}|${rid}|${dstPart}`;
    if (relMemo.has(key)) return relMemo.get(key);
    const r = (await relsOf(source, srcPart)).list.find((x) => x.id === rid);
    if (!r) { relMemo.set(key, null); return null; }
    if (NO_COPY_REL.test(r.type)) { relMemo.set(key, null); return null; }
    const id = r.external ? await addRel(target, dstPart, r.type, r.target, { external: true })
      : await addRel(target, dstPart, r.type, await (STORY_REL.test(r.type) ? copyStory : copyPart)(absTarget(srcPart, r.target)));
    relMemo.set(key, id);
    return id;
  }
  return { rel, copyPart, copyStory };
}

// ---------- 본문 블록(글 그대로 훑기) ----------
const TAG = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g;
function topElements(xml, from, to) {
  const out = []; let depth = 0, start = -1, name = '';
  TAG.lastIndex = from;
  let m;
  while ((m = TAG.exec(xml)) && m.index < to) {
    if (!m[2]) continue;
    if (m[1] === '/') { depth--; if (depth === 0) out.push({ name, start, end: m.index + m[0].length }); }
    else if (m[3].endsWith('/')) { if (depth === 0) out.push({ name: m[2], start: m.index, end: m.index + m[0].length }); }
    else { if (depth === 0) { start = m.index; name = m[2]; } depth++; }
  }
  return out;
}
/** w:sdt 의 안 요소 — 안쪽 sdt·sdtContent 는 투명(GenOffice splitSdtParts 와 같게) → 두 개 넘는 w:p·w:tbl 이면 그 범위들 */
function sdtParts(xml, el) {
  const s = xml.slice(el.start, el.end);
  const open = /<w:sdtContent(?:\s[^>]*)?>/.exec(s);
  if (!open) return null;
  const innerStart = open.index + open[0].length, innerEnd = s.lastIndexOf('</w:sdtContent>');
  if (innerEnd <= innerStart) return null;
  const children = []; let depth = 0, start = -1, name = '';
  const re = /<(\/?)([A-Za-z0-9:._-]+)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g;
  re.lastIndex = innerStart;
  let m;
  while ((m = re.exec(s)) && m.index < innerEnd) {
    if (m[2] === 'w:sdt' || m[2] === 'w:sdtContent') continue;
    if (m[1] === '/') { depth--; if (depth === 0) children.push({ name, start, end: m.index + m[0].length }); }
    else if (m[3].endsWith('/')) { if (depth === 0) children.push({ name: m[2], start: m.index, end: m.index + m[0].length }); }
    else { if (depth === 0) { start = m.index; name = m[2]; } depth++; }
  }
  const parts = children.filter((c) => c.name === 'w:p' || c.name === 'w:tbl');
  return parts.length < 2 ? null : parts.map((c) => ({ name: c.name, start: el.start + c.start, end: el.start + c.end, outer: el }));
}
/** document.xml 글 → { blocks:[{name,start,end,outer}], bodyOpenEnd, bodyClose, altChunk } */
export function scanBlocks(xml) {
  const open = /<w:body(?:\s[^>]*)?>/.exec(xml);
  if (!open) throw fail('본문(w:body)이 없다');
  const bodyOpenEnd = open.index + open[0].length, bodyClose = xml.lastIndexOf('</w:body>');
  const tops = topElements(xml, bodyOpenEnd, bodyClose < 0 ? xml.length : bodyClose);
  const blocks = []; let altChunk = false;
  for (const el of tops) {
    if (el.name === 'w:altChunk') altChunk = true;
    const parts = el.name === 'w:sdt' ? sdtParts(xml, el) : null;
    if (parts) blocks.push(...parts); else blocks.push({ ...el, outer: el });
  }
  return { blocks, tops, bodyOpenEnd, bodyClose, altChunk };
}

// ---------- 조각(fragment) — 본문 글의 일부를 DOM 으로 고쳐 다시 끼운다 ----------
/** 맨 위 요소 시작 태그의 이름공간 선언·mc:Ignorable */
export function rootNs(xml) {
  const m = /<([A-Za-z_][\w.-]*:)?document\b((?:"[^"]*"|'[^']*'|[^"'>])*)>/.exec(xml) || /<(?!\?|!)([A-Za-z_][\w.:-]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>/.exec(xml);
  const attrs = m ? m[2] : '';
  const decls = new Map();
  for (const a of attrs.matchAll(/\sxmlns(?::([\w.-]+))?\s*=\s*"([^"]*)"/g)) decls.set(a[1] || '', a[2]);
  const ign = /\s[\w.-]+:Ignorable\s*=\s*"([^"]*)"/.exec(attrs);
  return { decls, ignorable: new Set((ign?.[1] || '').split(/\s+/).filter(Boolean)), tagStart: m ? m.index : -1, tagEnd: m ? m.index + m[0].length : -1 };
}
/** 조각 DOM — decls(이름공간)를 맨 위에 둔 감싸개 안에 xml 조각 */
export function fragmentDoc(decls, inner = '') {
  const attrs = [...decls].filter(([p]) => p).map(([p, u]) => ` xmlns:${p}="${xmlEscape(u)}"`).join('');
  return parseXml(`<hxf:frag xmlns:hxf="${FRAG_NS}"${attrs}>${inner}</hxf:frag>`);
}
export function fragmentXml(doc) {
  const s = serializeXml(doc);
  const m = /^<hxf:frag\b[^>]*?(\/?)>/.exec(s);
  if (!m) throw fail('조각을 다시 쓰지 못했다');
  if (m[1]) return '';
  return s.slice(m[0].length, s.lastIndexOf('</hxf:frag>'));
}
/** 대상 document.xml 맨 위 태그에 없는 이름공간 선언·Ignorable 낱말을 더한다 */
export function mergeRootNs(xml, sourceNs) {
  const now = rootNs(xml);
  if (now.tagStart < 0) return xml;
  let tag = xml.slice(now.tagStart, now.tagEnd);
  const add = [];
  for (const [p, u] of sourceNs.decls) if (p && !now.decls.has(p)) { add.push(` xmlns:${p}="${xmlEscape(u)}"`); now.decls.set(p, u); }
  const ign = [...sourceNs.ignorable].filter((p) => now.decls.has(p) && !now.ignorable.has(p));
  if (!add.length && !ign.length) return xml;
  const close = tag.endsWith('/>') ? '/>' : '>';
  tag = tag.slice(0, tag.length - close.length) + add.join('');
  if (ign.length) {
    const re = /(\s[\w.-]+:Ignorable\s*=\s*")([^"]*)(")/;
    if (re.test(tag)) tag = tag.replace(re, (_, a, b, c) => `${a}${[b.trim(), ...ign].filter(Boolean).join(' ')}${c}`);
    else {
      let mc = [...now.decls].find(([, u]) => u === MC_NS)?.[0];
      if (!mc) { mc = 'mc'; tag += ` xmlns:mc="${MC_NS}"`; }
      tag += ` ${mc}:Ignorable="${ign.join(' ')}"`;
    }
  }
  return xml.slice(0, now.tagStart) + tag + close + xml.slice(now.tagEnd);
}

// ---------- 글 ----------
const TEXT_SKIP = new Set(['del', 'moveFrom', 'delText', 'instrText', 'delInstrText', 'rPr', 'pPr', 'sectPr', 'tblPr', 'trPr', 'tcPr', 'tblGrid', 'sdtPr', 'sdtEndPr', 'fldData', 'drawing', 'pict', 'object', 'footnoteReference', 'endnoteReference', 'commentReference']);
/** 문단 글(탭 '\t', 줄바꿈 '\n') — 지운 변경 추적 글은 빼고 */
export function paraText(p) {
  let s = '';
  const walk = (n) => {
    for (const c of kids(n)) {
      if (c.namespaceURI !== W_NS && c.localName !== 'smartTag') { if (c.localName === 'AlternateContent') { const ch = kid(c, 'Choice') || kid(c, 'Fallback'); if (ch) walk(ch); } continue; }
      if (TEXT_SKIP.has(c.localName)) continue;
      if (c.localName === 't') s += c.textContent;
      else if (c.localName === 'tab' && n.localName === 'r') s += '\t';
      else if ((c.localName === 'br' && wa(c, 'type') !== 'page' && wa(c, 'type') !== 'column') || c.localName === 'cr') s += '\n';
      else if (c.localName === 'noBreakHyphen') s += '-';
      else if (c.localName === 'p' || c.localName === 'tbl') continue;   // 글상자 안 문단 등은 그 문단 글로
      else walk(c);
    }
  };
  walk(p);
  return s;
}
/** 블록 노드(문단·표·sdt)의 글 — 표는 칸을 탭·줄로 */
export function blockText(node) {
  if (node.localName === 'p') return paraText(node);
  if (node.localName === 'tbl') return tableCells(node).map((row) => row.map((c) => c.text.replace(/\n/g, ' ')).join('\t')).join('\n');
  return wAll(node, 'p').filter((p) => !inside(p, 'tbl', node)).map(paraText).join('\n');
}
export function inside(n, name, stop) { for (let x = n.parentNode; x && x !== stop; x = x.parentNode) if (x.localName === name && x.namespaceURI === W_NS) return true; return false; }
/** 표 칸 격자 — [[{tc, col, span, text}]] (세로 병합의 이어진 칸은 빼고, col = 격자 열) */
export function tableCells(tbl) {
  return kids(tbl, 'tr').map((tr) => {
    let col = 0; const row = [];
    const cells = kids(tr).flatMap((c) => (c.localName === 'tc' ? [c] : c.localName === 'sdt' ? wAll(c, 'tc').filter((t) => t.parentNode?.localName !== 'tc') : []));
    const before = kid(kid(tr, 'trPr'), 'gridBefore'); if (before) col += Number(wa(before, 'val')) || 0;
    for (const tc of cells) {
      const pr = kid(tc, 'tcPr');
      const span = Number(wa(kid(pr, 'gridSpan'), 'val')) || 1;
      const vm = kid(pr, 'vMerge');
      if (!(vm && wa(vm, 'val') !== 'restart')) row.push({ tc, col, span, text: kids(tc, 'p').map(paraText).join('\n') });
      col += span;
    }
    return row;
  });
}

// ---------- 번호 매기기·스타일 바탕 ----------
export async function mainParts(pkg) {
  const main = pkg.main;
  return {
    main,
    styles: await relPart(pkg, main, REL.styles),
    numbering: await relPart(pkg, main, REL.numbering),
    footnotes: await relPart(pkg, main, REL.footnotes),
    endnotes: await relPart(pkg, main, REL.endnotes),
    theme: await relPart(pkg, main, REL.theme),
    settings: await relPart(pkg, main, REL.settings),
  };
}
/** 없으면 부품을 만들고 관계·내용 종류를 단다 */
export async function ensureMainPart(pkg, kind) {
  const parts = await mainParts(pkg);
  if (parts[kind]) return parts[kind];
  const path = posix.join(posix.dirname(pkg.main), `${kind}.xml`);
  const root = { styles: 'w:styles', numbering: 'w:numbering', footnotes: 'w:footnotes', endnotes: 'w:endnotes', settings: 'w:settings' }[kind];
  newDom(pkg, path, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<${root} xmlns:w="${W_NS}" xmlns:r="${R_NS}"></${root}>`);
  await addRel(pkg, pkg.main, REL[kind], path);
  await setContentType(pkg, path, { override: CT[kind] });
  return path;
}
export const nsid = () => randomBytes(4).toString('hex').toUpperCase();
/** 테마 글꼴 { major:{latin, ea, hang, cs}, minor } */
export async function themeFonts(pkg) {
  const path = (await mainParts(pkg)).theme;
  const d = path && await domOf(pkg, path);
  const one = (tag) => {
    const g = d && all(d, tag)[0];
    if (!g) return {};
    const face = (name) => kid(g, name)?.getAttribute('typeface') || '';
    return { latin: face('latin'), ea: face('ea'), cs: face('cs'), hang: kids(g, 'font').find((f) => f.getAttribute('script') === 'Hang')?.getAttribute('typeface') || '' };
  };
  return { major: one('majorFont'), minor: one('minorFont') };
}
const sameFonts = (a, b) => JSON.stringify(a) === JSON.stringify(b);
/** rFonts 의 테마 글꼴 → 이름(예시 테마 기준) — 대상 테마가 다를 때만 부른다 */
export function resolveThemeFonts(root, fonts) {
  const pick = (v) => { const g = /^major/.test(v) ? fonts.major : fonts.minor; if (/EastAsia$/.test(v)) return g.hang || g.ea || g.latin; if (/Bidi$/.test(v)) return g.cs || g.latin; return g.latin; };
  for (const rf of wAll(root, 'rFonts')) {
    for (const [themed, plain] of [['asciiTheme', 'ascii'], ['hAnsiTheme', 'hAnsi'], ['eastAsiaTheme', 'eastAsia'], ['cstheme', 'cs']]) {
      const v = wa(rf, themed);
      if (!v) continue;
      const face = pick(v);
      rf.removeAttributeNS(W_NS, themed);
      if (face) setWa(rf, plain, face);
    }
  }
}
export { sameFonts, absTarget, relTarget, relsPathOf };
