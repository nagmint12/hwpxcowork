import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { posix, join, resolve } from 'node:path';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { readBounded, SKILL_ARCHIVE_LIMITS } from '../../server/skill-archive.js';
import { scalePartXml, TemplateError } from './pptx-template.mjs';

const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const P_NS = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const GROUP_CHILD_TAGS = new Set(['sp', 'grpSp', 'graphicFrame', 'pic', 'cxnSp']);
const describeCache = new Map();
const DESCRIBE_CACHE_MAX = 16;

const require = createRequire(import.meta.url);
function transfer() {
  const override = process.env.HWPX_GENOFFICE_HOST_DIST && resolve(process.env.HWPX_GENOFFICE_HOST_DIST, 'pptx-transfer.cjs');
  return require(override && existsSync(override) ? override : join(import.meta.dirname, 'electron-host', 'dist', 'pptx-transfer.cjs'));
}
const fail = message => new TemplateError('PPTX_SKILL', message);
const xml = bytes => new DOMParser().parseFromString(bytes.toString('utf8'), 'application/xml');
const serialize = doc => new XMLSerializer().serializeToString(doc);
const nodes = (doc, name) => Array.from(doc.getElementsByTagNameNS('*', name));
const relPart = part => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
const personalPart = /\/(?:notesSlide|notesMaster|commentAuthors?|comments?|threadedComment|person|tags|customXml|custom-properties|core-properties|extended-properties|thumbnail|printerSettings)$/i;
const officeRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function themeInfo(doc) {
  const font = tag => {
    const group = nodes(doc, tag)[0];
    if (!group) return '';
    const korean = nodes(group, 'font').find(f => f.getAttribute('script') === 'Hang');
    return (korean?.getAttribute('typeface') || nodes(group, 'ea')[0]?.getAttribute('typeface') || nodes(group, 'latin')[0]?.getAttribute('typeface') || '').slice(0, 100);
  };
  const accents = [];
  for (let i = 1; i <= 6; i++) {
    const slot = nodes(doc, 'accent' + i)[0];
    const color = slot && Array.from(slot.childNodes).find(n => n.nodeType === 1);
    const value = color?.getAttribute('lastClr') || color?.getAttribute('val');
    if (/^[\da-f]{6}$/i.test(value || '')) accents.push('#' + value.toUpperCase());
  }
  return { name: (doc.documentElement.getAttribute('name') || '').slice(0, 100), titleFont: font('majorFont'), bodyFont: font('minorFont'), accents };
}

// 학습 사본에는 화면에 쓰이는 패키지 관계만 따라간다. 노트·댓글·작성자·미리보기와 고립된 파일은 따라오지 않는다.
export async function preparePptxExample(bytes, mask) {
  let source;
  try { source = await JSZip.loadAsync(bytes); } catch { throw fail('열 수 있는 PPTX 예시가 필요합니다.'); }
  if (!source.file('ppt/presentation.xml')) throw fail('PPTX 예시에 프레젠테이션이 없습니다.');
  const out = new JSZip(), queue = [''], visited = new Set(queue), themes = [];
  // [hwpx-cowork] 2026-12-05 탐색 중 presentation·master·layout 메타데이터를 바로 모아 ZIP 재파싱(readTemplate)을 제거한다.
  let presXml = '';
  const relMaps = new Map(), masterXmls = new Map(), layoutNames = new Map();
  let inflated = 0, masked = 0;
  const read = async name => {
    const entry = source.file(name);
    if (!entry || entry.unsafeOriginalName !== name) throw fail('PPTX 예시의 부품 경로가 올바르지 않습니다.');
    inflated += entry._data.uncompressedSize;
    if (inflated > 128 * 1048576 || visited.size > 5000) throw fail('PPTX 예시를 푼 크기 또는 부품 수가 한도를 넘습니다.');
    return readBounded(entry);
  };
  for (let i = 0; i < queue.length; i++) {
    const part = queue[i], rp = part ? relPart(part) : '_rels/.rels', removed = new Set();
    if (source.file(rp)) {
      const rels = xml(await read(rp));
      const relList = [];
      for (const r of nodes(rels, 'Relationship')) {
        const type = r.getAttribute('Type'), target = r.getAttribute('Target');
        if (personalPart.test(type) || (!part && !type.endsWith('/officeDocument'))) {
          removed.add(r.getAttribute('Id')); r.parentNode.removeChild(r); continue;
        }
        if (r.getAttribute('TargetMode') === 'External') {
          const safe = mask(target);
          if (safe !== target) { r.setAttribute('Target', safe); masked++; }
          continue;
        }
        const dest = posix.normalize(target.startsWith('/') ? target.slice(1) : posix.join(posix.dirname(part), target));
        if (part) relList.push({ id: r.getAttribute('Id'), type, dest });
        if (!visited.has(dest) && source.file(dest)) { visited.add(dest); queue.push(dest); }
      }
      if (part) relMaps.set(part, relList);
      out.file(rp, serialize(rels));
    }
    if (!part) continue;
    const raw = await read(part);
    if (!/\.xml$/i.test(part)) { out.file(part, raw); continue; }
    const doc = xml(raw);
    for (const el of nodes(doc, '*')) {
      if (removed.has(el.getAttributeNS(officeRel, 'id'))) { el.parentNode?.removeChild(el); continue; }
      for (const attr of ['name', 'descr', 'title']) {
        if (!el.hasAttribute(attr)) continue;
        const value = el.getAttribute(attr), next = mask(value);
        if (value !== next) { el.setAttribute(attr, next); masked++; }
      }
    }
    // 글자 모양이 나뉜 전화번호·이름도 한 문단에서 찾아 원래 run 길이대로 나누어 넣는다.
    for (const p of nodes(doc, 'p')) {
      const runs = nodes(p, 't'), value = runs.map(r => r.textContent).join(''), safe = mask(value);
      if (value === safe) continue;
      let start = 0;
      for (const r of runs) { const end = start + r.textContent.length; r.textContent = safe.slice(start, end); start = end; }
      masked++;
    }
    if (doc.documentElement.localName === 'theme') themes.push(themeInfo(doc));
    const outXml = serialize(doc);
    if (part === 'ppt/presentation.xml') presXml = outXml;
    else if (/^ppt\/slideMasters\/[^/]+\.xml$/i.test(part)) masterXmls.set(part, outXml);
    else if (/^ppt\/slideLayouts\/[^/]+\.xml$/i.test(part)) {
      const cSld = nodes(doc, 'cSld')[0];
      const name = cSld?.getAttribute('name') || doc.documentElement.getAttribute('type') || '레이아웃';
      layoutNames.set(part, name);
    }
    out.file(part, outXml);
  }
  const ct = xml(await read('[Content_Types].xml'));
  for (const el of nodes(ct, 'Override')) if (!visited.has(el.getAttribute('PartName').slice(1))) el.parentNode.removeChild(el);
  out.file('[Content_Types].xml', serialize(ct));
  for (const entry of Object.values(out.files)) entry.date = new Date('2000-01-01T00:00:00Z');
  const copy = await out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  if (copy.length > SKILL_ARCHIVE_LIMITS.entry) throw fail('학습한 예시 한 개는 8MB까지 저장할 수 있습니다.');
  const presRels = relMaps.get('ppt/presentation.xml') || [];
  const layouts = [];
  for (const m of presXml.matchAll(/<p:sldMasterId\b[^>]*?\br:id="([^"]+)"/g)) {
    const mr = presRels.find(r => r.id === m[1] && r.type.endsWith('/slideMaster'));
    const mx = mr && masterXmls.get(mr.dest);
    if (!mx) continue;
    const mrels = relMaps.get(mr.dest) || [];
    for (const lm of mx.matchAll(/<p:sldLayoutId\b[^>]*?\br:id="([^"]+)"/g)) {
      const lr = mrels.find(r => r.id === lm[1] && r.type.endsWith('/slideLayout'));
      if (lr && layoutNames.has(lr.dest)) layouts.push(layoutNames.get(lr.dest));
    }
  }
  return { bytes: copy, info: { slides: [...presXml.matchAll(/<p:sldId\b/g)].length, layouts, themes, masked } };
}

function slideIndex(deck, ref) {
  const i = Number.isInteger(ref) ? ref : deck.slides.findIndex(s => transfer().slideDurableId(s) === ref);
  if (i < 0 || !deck.slides[i]) throw fail('선택한 슬라이드를 찾을 수 없습니다.');
  return i;
}
function selection(opened, spec) {
  const index = slideIndex(opened.deck, spec.slide), slide = opened.deck.slides[index];
  const chosen = new Set((spec.elements || []).map(ref => {
    const el = slide.elements.find(e => transfer().matchesElementRef(e, ref));
    if (!el) throw fail(`슬라이드에서 요소 ${ref}를 찾을 수 없습니다.`);
    return el;
  }));
  return { index, slide, elements: slide.elements.filter(el => chosen.has(el)) };
}
export async function resolvePptxMacros(bytes, specs) {
  const t = transfer(), opened = await t.openPptx(bytes);
  return specs.map(spec => {
    const { slide, elements } = selection(opened, spec);
    return { name: spec.name, example: spec.example, slide: t.slideDurableId(slide),
      ...(elements.length === 1 && elements[0].type === 'table' ? { tableLook: true } : {}),
      ...(elements.length ? { elements: elements.map(el => t.elementDurableId(el) || el.id) } : {}) };
  });
}
// [hwpx-cowork 2026-12-04] 매크로가 넣을 요소의 ID·종류·글 — AI 가 같은 edit 안에서 agency_macro 의 fill 로 새 내용을 채운다.
// [hwpx-cowork 2026-12-05] PowerPoint 에서 복사한 도형은 같은 a16:creationId 를 공유해 durable ID 가 겹쳤다(실측 creative 48줄·boxtable 표지).
// describePptxMacros 와 zipIds 가 동일한 전위 순회로 중복 ID 에 #2·#3 번호를 붙여 모든 도형을 고유하게 가리킨다.
const clipText = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const paraText = (text) => (text?.paragraphs || []).map((p) => (p.runs || []).map((r) => r.text || '').join('')).join('\n');
function allocKey(counts, base) {
  const n = (counts.get(base) || 0) + 1;
  counts.set(base, n);
  return n === 1 ? base : `${base}#${n}`;
}
function describeElement(t, el, group, counts) {
  const key = allocKey(counts, t.elementDurableId(el) || el.id);
  const out = { el: key, type: el.type, ...(group ? { group } : {}), ...(el.name ? { name: clipText(String(el.name), 60) } : {}) };
  if (el.type === 'table') {
    const rCnt = el.rows.length, cCnt = el.rows[0]?.length || 0;
    out.size = `${rCnt}x${cCnt}`;
    out.cells = el.rows.slice(0, 15).map((row) => row.slice(0, 12).map((c) => clipText(paraText(c?.text), 60)));
    if (rCnt > 15 || cCnt > 12) out.truncated = true;
  } else if (el.text) {
    const s = paraText(el.text).trim();
    if (s) out.text = clipText(s, 160);
  }
  if (el.type === 'group') out.children = (el.children || []).map((c) => describeElement(t, c, key, counts)).filter((c) => c.text || c.cells || c.children?.length);
  return out;
}
export async function describePptxMacros(bundle) {
  if (bundle.sha && describeCache.has(bundle.sha)) {
    const hit = describeCache.get(bundle.sha);
    describeCache.delete(bundle.sha); describeCache.set(bundle.sha, hit);
    return structuredClone(hit);
  }
  const t = transfer(), decks = new Map();
  const deck = async (n) => { if (!decks.has(n)) decks.set(n, await t.openPptx(await bundle.example(n))); return decks.get(n); };
  const out = [];
  for (const m of bundle.manifest.macros) {
    const opened = await deck(m.example);
    const s = opened.deck.slides.find((x) => t.slideDurableId(x) === m.slide);
    if (!s) { out.push({ name: m.name, missing: true }); continue; }
    const pick = m.elements ? s.elements.filter((e) => m.elements.some((ref) => t.matchesElementRef(e, ref))) : s.elements;
    // 예시 장의 레이아웃 이름 — 요소 매크로로 새 장을 만들 때 addSlideWithLayout 의 layout(앞 장 레이아웃을 따르는 addBlankSlide 는
    // 표지 레이아웃(짙은 바탕)에 본문 글을 놓게 해 읽히지 않았다 — 2026-12-04 실측)
    let layout = null;
    try { layout = (s.layoutPath && opened.archive.readText(s.layoutPath)?.match(/<p:cSld\b[^>]*\bname="([^"]*)"/)?.[1]) || null; } catch { /* 이름 없음 */ }
    const counts = new Map();
    const described = pick.map((e) => describeElement(t, e, null, counts));
    out.push({ name: m.name, kind: m.elements ? 'elements' : 'slide', ...(layout ? { layout } : {}), ...(m.tableLook ? { tableLook: true } : {}),
      elements: described.filter((e) => e.text || e.cells || e.children?.length || e.type === 'picture') });
  }
  if (bundle.sha) {
    describeCache.set(bundle.sha, structuredClone(out));
    if (describeCache.size > DESCRIBE_CACHE_MAX) describeCache.delete(describeCache.keys().next().value);
  }
  return out;
}

function copyTableStyles(source, target, fragment) {
  const ids = new Set([...fragment.matchAll(/<(?:[\w.-]+:)?tableStyleId\b[^>]*>([^<]+)<\//g)].map(m => m[1].trim()));
  if (!ids.size) return;
  const styles = source.archive.readText('ppt/tableStyles.xml');
  if (styles) for (const def of nodes(xml(styles), 'tblStyle')) {
    const id = def.getAttribute('styleId');
    if (ids.has(id)) transfer().ensureTableStylePart(target, id, serialize(def));
  }
}

// 이미 대상 슬라이드의 관계 ID로 바뀐 표에서 셀 꾸밈만 옮긴다. 셀 병합과 글은 대상 tc에 속한다.
function restyleTable(slide, src, dst, slideXml) {
  const root = xml(slideXml).documentElement;
  const wrap = element => {
    const wrapper = serialize(root.cloneNode(false)).replace(/\s*\/>$/, '>');
    return xml(wrapper + element.anchor.originalXml + '</' + root.tagName + '>');
  };
  const a = nodes(wrap(src), 'tbl')[0], frame = nodes(wrap(dst), 'graphicFrame')[0], b = nodes(frame, 'tbl')[0];
  const direct = (el, name) => Array.from(el.childNodes).filter(n => n.localName === name);
  const replace = (from, to, name) => {
    const existing = direct(to, name)[0], next = direct(from, name)[0];
    if (existing) to.removeChild(existing);
    if (next) to.insertBefore(to.ownerDocument.importNode(next, true), name === 'tblPr' ? to.firstChild : null);
  };
  replace(a, b, 'tblPr');
  const rows = direct(a, 'tr'), destRows = direct(b, 'tr');
  const corresponding = (i, count, sourceCount) => i === count - 1 && count > 1 ? sourceCount - 1 : Math.min(i, sourceCount - 1);
  for (const [i, row] of destRows.entries()) {
    const cells = direct(rows[corresponding(i, destRows.length, rows.length)], 'tc'), destCells = direct(row, 'tc');
    for (const [j, cell] of destCells.entries()) replace(cells[corresponding(j, destCells.length, cells.length)], cell, 'tcPr');
  }
  dst.anchor.originalXml = serialize(frame);
  slide.elements = slide.elements.filter(el => el !== src);
  slide.structureDirty = true;
}
// [hwpx-cowork 2026-12-04] 예시 요소 ID → 넣은 뒤 요소 정보. 요소 매크로는 붙여 넣을 때 creationId 가 새로 생겨 ID 가 바뀐다.
// [hwpx-cowork 2026-12-05] 복사 도형(#2·#3)과 다중 중첩 묶음(root + childPath)까지 정확히 1:1 매핑한다.
function elemOrigText(s) {
  if (!s) return '';
  if (s.type === 'table') return (s.rows || []).flatMap(r => (r || []).map(c => paraText(c?.text).trim())).filter(Boolean).join(' / ');
  return paraText(s.text).trim();
}
function zipIds(t, srcEls, dstEls, map, group, byOrder, ctx = null) {
  const idOf = (e) => t.elementDurableId(e) || e.id;
  const counts = ctx?.counts || new Map();
  const root = ctx?.root || null;
  const path = ctx?.path || [];
  const groupParseId = ctx?.groupParseId || null;
  // 중복 durable ID 가 있는 슬라이드에서도 같은 순서로 짝짓는다.
  const buckets = new Map();
  if (!byOrder) {
    for (const d of dstEls.filter(Boolean)) {
      const k = idOf(d);
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(d);
    }
  }
  srcEls.forEach((s, i) => {
    if (!s) return;
    const srcKey = allocKey(counts, idOf(s));
    const d = byOrder ? dstEls[i] : (buckets.get(idOf(s))?.shift() || dstEls[i]);
    if (!d) return;
    const to = idOf(d);
    const curRoot = root || d;
    const curPath = root ? [...path, i] : [];
    map.set(srcKey, {
      el: to, parseId: d.id, ...(group ? { group, groupParseId } : {}),
      root: curRoot, path: curPath, type: d.type, origText: elemOrigText(s),
      ...(s.type === 'table' ? { origCells: (s.rows || []).map((r) => (r || []).map((c) => paraText(c?.text).trim())) } : {}),
    });
    if (s.type === 'group' && d.type === 'group') {
      zipIds(t, s.children || [], d.children || [], map, to, byOrder, { counts, root: curRoot, path: curPath, groupParseId: d.id });
    }
  });
}

// [hwpx-cowork 2026-12-05] 직접 OOXML 채우기 — 복사 도형(#2·#3)·다중 중첩 묶음·묶음 안 표·일반 텍스트 fill 을
// 원본 서식(a:pPr·a:rPr·a:endParaRPr) 그대로 유지하며 메모리에서 즉시 적용한다(GenOffice RPC·재열기 생략).
const directKids = (el, local) => Array.from(el.childNodes).filter(n => n.nodeType === 1 && n.localName === local);
const directShapeKids = (el) => Array.from(el.childNodes).filter(n => n.nodeType === 1 && GROUP_CHILD_TAGS.has(n.localName));
function isSimpleParagraphs(ps) {
  if (!Array.isArray(ps)) return false;
  for (const p of ps) {
    if (!p || typeof p !== 'object') return false;
    for (const k of Object.keys(p)) if (k !== 'runs') return false;
    if (!Array.isArray(p.runs)) return false;
    for (const r of p.runs) {
      if (!r || typeof r !== 'object') return false;
      for (const k of Object.keys(r)) if (k !== 'text') return false;
      if (typeof r.text !== 'string') return false;
    }
  }
  return true;
}
function extractLines(item) {
  if (Array.isArray(item.paragraphs)) return item.paragraphs.map(p => (p.runs || []).map(r => String(r?.text ?? '')).join(''));
  return String(item.text ?? '').split('\n');
}
function rPrFromEnd(doc, endPr) {
  if (!endPr) return null;
  const rPr = doc.createElementNS(A_NS, 'a:rPr');
  for (const a of Array.from(endPr.attributes || [])) rPr.setAttribute(a.name, a.value);
  for (const ch of Array.from(endPr.childNodes || [])) rPr.appendChild(ch.cloneNode(true));
  return rPr;
}
function replaceTxBodyLines(txBody, lines) {
  const doc = txBody.ownerDocument;
  const origParas = directKids(txBody, 'p');
  // 각 원문 문단의 pPr·rPr·endParaRPr 서식 템플릿을 보존한다
  let fallbackRPr = null, fallbackEndPr = null, fallbackPPr = null;
  const templates = origParas.map(p => {
    const pPr = directKids(p, 'pPr')[0] || null;
    const endPr = directKids(p, 'endParaRPr')[0] || null;
    const firstRun = directKids(p, 'r')[0] || null;
    const rPr = (firstRun && directKids(firstRun, 'rPr')[0]) || rPrFromEnd(doc, endPr) || null;
    if (!fallbackPPr && pPr) fallbackPPr = pPr;
    if (!fallbackRPr && rPr) fallbackRPr = rPr;
    if (!fallbackEndPr && endPr) fallbackEndPr = endPr;
    return { pPr, rPr, endPr };
  });
  for (const p of origParas) txBody.removeChild(p);
  const outLines = lines.length ? lines : [''];
  for (let i = 0; i < outLines.length; i++) {
    const line = outLines[i];
    const tpl = templates[Math.min(i, templates.length - 1)] || {};
    const pPr = tpl.pPr || fallbackPPr;
    const rPr = tpl.rPr || fallbackRPr;
    const endPr = tpl.endPr || fallbackEndPr;
    const pEl = doc.createElementNS(A_NS, 'a:p');
    if (pPr) pEl.appendChild(pPr.cloneNode(true));
    if (line.length) {
      const rEl = doc.createElementNS(A_NS, 'a:r');
      if (rPr) rEl.appendChild(rPr.cloneNode(true));
      const tEl = doc.createElementNS(A_NS, 'a:t');
      tEl.appendChild(doc.createTextNode(line));
      rEl.appendChild(tEl);
      pEl.appendChild(rEl);
    }
    if (endPr) pEl.appendChild(endPr.cloneNode(true));
    txBody.appendChild(pEl);
  }
}
function ensureTxBody(shapeNode) {
  let tx = directKids(shapeNode, 'txBody')[0];
  if (tx) return tx;
  const doc = shapeNode.ownerDocument;
  tx = doc.createElementNS(P_NS, 'p:txBody');
  tx.appendChild(doc.createElementNS(A_NS, 'a:bodyPr'));
  tx.appendChild(doc.createElementNS(A_NS, 'a:lstStyle'));
  shapeNode.insertBefore(tx, directKids(shapeNode, 'extLst')[0] || null); // p:sp 차례: … style → txBody → extLst
  return tx;
}
function applyDirectFill(slideObj, slideXml, ids, fill, macroName) {
  if (fill == null) return { applied: 0, remaining: [], deletedRoots: new Set(), touched: new Set() };
  if (!Array.isArray(fill)) throw fail(`agency_macro 「${macroName}」의 fill 은 배열이다`);
  const remaining = [];
  const byRoot = new Map(); // rootEl -> [{ f, m }]
  const deletedRoots = new Set();
  const touched = new Set();
  let applied = 0;
  for (const [i, f] of fill.entries()) {
    const key = String(f?.el || '');
    const m = f && ids.get(key);
    if (!m) throw fail(`agency_macro 「${macroName}」 fill[${i}]: 매크로에 요소 ${String(f?.el || '(없음)').slice(0, 40)} 이 없다 — read(view='agency') 의 macro_contents 에 있는 el 을 준다(있는 el: ${[...ids.keys()].slice(0, 20).join(', ')})`);
    // [hwpx-cowork 2026-12-05] 글(text·paragraphs)은 글 상자에만, cells 는 표에만 — 표·묶음·그림에 text 를 주면 그 개체 안에
    // 규격 밖 p:txBody 가 생겨 글이 보이지 않은 채 '채움'으로 세어졌다(점검 실측). 오류로 돌려 AI 가 바로잡게 한다.
    if (f.delete !== true) {
      if (Array.isArray(f.cells) && m.type !== 'table') throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${key} 은 표가 아니다(${m.type}) — cells 는 표 요소에만 준다`);
      if (!Array.isArray(f.cells) && !['text', 'shape'].includes(m.type))
        throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${key} 은 ${m.type === 'table' ? '표다 — 표는 {el, cells:[{row,col,text}]} 로 칸마다 준다' : m.type === 'group' ? '묶음이다 — macro_contents 의 children 에 있는 글 요소 el 로 준다' : `글을 넣을 수 없는 요소다(${m.type}) — 쓰지 않으면 delete:true`}`);
    }
    touched.add(key);
    const hasRich = Array.isArray(f.paragraphs) && !isSimpleParagraphs(f.paragraphs);
    const hasRichCells = Array.isArray(f.cells) && f.cells.some(c => Array.isArray(c?.paragraphs) && !isSimpleParagraphs(c.paragraphs));
    const canDirect = f.delete === true
      || (Array.isArray(f.cells) ? (m.path.length > 0 || !hasRichCells) : (m.path.length >= 2 || !hasRich));
    if (!canDirect || !m.root?.anchor?.originalXml) {
      remaining.push(f);
      continue;
    }
    if (f.delete === true && m.path.length === 0) {
      deletedRoots.add(m.root);
      applied++;
      continue;
    }
    if (!byRoot.has(m.root)) byRoot.set(m.root, []);
    byRoot.get(m.root).push({ f, m });
  }
  if (deletedRoots.size) {
    slideObj.elements = slideObj.elements.filter(e => !deletedRoots.has(e));
    slideObj.structureDirty = true;
  }
  if (byRoot.size) {
    const rootTag = xml(slideXml).documentElement;
    const openWrap = serialize(rootTag.cloneNode(false)).replace(/\s*\/>$/, '>');
    const closeWrap = '</' + rootTag.tagName + '>';
    for (const [rootEl, items] of byRoot) {
      if (deletedRoots.has(rootEl)) continue;
      const doc = xml(openWrap + rootEl.anchor.originalXml + closeWrap);
      const topNode = doc.documentElement.firstChild;
      // 먼저 모든 대상 DOM 노드 참조를 path 로 확정한다(삭제 시 인덱스 밀림 방지)
      const resolved = items.map(({ f, m }) => {
        let cur = topNode;
        for (const idx of m.path) {
          const kids = directShapeKids(cur);
          cur = kids[idx] || null;
          if (!cur) break;
        }
        return { f, m, node: cur };
      });
      for (const { f, m, node } of resolved) {
        if (!node) { remaining.push(f); continue; }
        if (f.delete === true) {
          node.parentNode?.removeChild(node);
          applied++;
        } else if (Array.isArray(f.cells)) {
          const tbl = nodes(node, 'tbl')[0];
          if (!tbl) { remaining.push(f); continue; }
          const rows = directKids(tbl, 'tr');
          for (const c of f.cells) {
            const tr = rows[c.row];
            const tc = tr && directKids(tr, 'tc')[c.col];
            if (!tc) throw fail(`agency_macro 「${macroName}」: 표 셀 (${c.row}, ${c.col}) 범위를 벗어났습니다(행 ${rows.length})`);
            let tx = directKids(tc, 'txBody')[0];
            // a:tc 의 차례는 txBody → tcPr — 없던 txBody 는 tcPr 앞에 넣는다
            if (!tx) { tx = doc.createElementNS(A_NS, 'a:txBody'); tx.appendChild(doc.createElementNS(A_NS, 'a:bodyPr')); tx.appendChild(doc.createElementNS(A_NS, 'a:lstStyle')); tc.insertBefore(tx, directKids(tc, 'tcPr')[0] || directKids(tc, 'extLst')[0] || null); }
            replaceTxBodyLines(tx, extractLines(c));
            applied++;
          }
        } else {
          // 글은 p:sp 에만(선 p:cxnSp·그림·표 틀에는 p:txBody 가 들어갈 수 없다)
          if (node.localName !== 'sp') throw fail(`agency_macro 「${macroName}」: ${f.el} 에는 글을 넣을 수 없다(${node.localName}) — 쓰지 않으면 delete:true`);
          replaceTxBodyLines(ensureTxBody(node), extractLines(f));
          applied++;
        }
      }
      // wrapper(<p:sld xmlns:a=…>) 채로 직렬화한 뒤 껍질을 벗겨 <a:p> 마다 중복 xmlns:a 속성이 붙지 않게 한다
      const wrapped = serialize(doc);
      const bodyStart = wrapped.indexOf('>') + 1;
      const bodyEnd = wrapped.lastIndexOf(closeWrap);
      rootEl.anchor.originalXml = bodyStart > 0 && bodyEnd >= bodyStart ? wrapped.slice(bodyStart, bodyEnd) : serialize(topNode);
      slideObj.structureDirty = true;
    }
  }
  return { applied, remaining, deletedRoots, touched };
}

export async function openPptxDeck(bytes) { return transfer().openPptx(bytes); }
export async function savePptxDeck(opened) { return Buffer.from(await transfer().savePptx(opened)); }

export async function insertPptxMacro(targetBytes, sourceBytes, spec, dest) {
  return (await insertPptxMacroMapped(targetBytes, sourceBytes, spec, dest)).bytes;
}

// [hwpx-cowork 2026-12-04 사용자 결정] 요소 매크로를 넣을 자리에 같은 자리·크기의 요소가 이미 있으면(같은 매크로를 또 누름 등)
// PowerPoint 붙여넣기처럼 대각선 아래로 조금씩(장 너비의 1.5%) 밀어 각각 보이게 한다. 겹치지 않으면 예시 위치 그대로(기관 서식의 정확한 자리),
// 장 밖으로 나가면 대각선 위로. 2026-12-04 실측: 표 매크로를 같은 장에 넣자 원래 표가 새 표 밑에 완전히 가려졌다.
const frameOf = (el) => el?.transform?.offset;
const sized = (f) => f && f.cx > 0 && f.cy > 0;
export function macroShift(srcFrames, dstFrames, slideSize) {
  const src = srcFrames.filter(sized), dst = dstFrames.filter(sized);
  if (!src.length || !dst.length || !slideSize?.cx || !slideSize?.cy) return { dx: 0, dy: 0 };
  const tx = slideSize.cx * 0.005, ty = slideSize.cy * 0.005;   // 같은 자리로 볼 허용 차
  const same = (a, b) => Math.abs(a.x - b.x) <= tx && Math.abs(a.y - b.y) <= ty && Math.abs(a.cx - b.cx) <= tx && Math.abs(a.cy - b.cy) <= ty;
  const clash = (dx, dy) => src.some((s) => dst.some((o) => same({ ...s, x: s.x + dx, y: s.y + dy }, o)));
  if (!clash(0, 0)) return { dx: 0, dy: 0 };
  const step = Math.max(1, Math.round(slideSize.cx * 0.015));
  const left = Math.min(...src.map((s) => s.x)), top = Math.min(...src.map((s) => s.y));
  const right = Math.max(...src.map((s) => s.x + s.cx)), bottom = Math.max(...src.map((s) => s.y + s.cy));
  // 대각선 아래를 먼저 계단식으로 — 가로·세로는 따로 장 안에 맞춘다(장 너비 전체인 띠는 아래로만). 둘 다 더 못 가면 대각선 위
  const room = { '1': [slideSize.cx - right, slideSize.cy - bottom], '-1': [left, top] };
  for (const sign of [1, -1]) {
    const [rx, ry] = room[sign];
    for (let k = 1; k <= 30; k++) {
      const dx = sign * Math.max(0, Math.min(k * step, rx)), dy = sign * Math.max(0, Math.min(k * step, ry));
      if (!dx && !dy) break;
      if (!clash(dx, dy)) return { dx, dy };
      if (Math.abs(dx) < k * step && Math.abs(dy) < k * step) break;   // 두 방향 모두 장 끝에 닿음
    }
  }
  return { dx: 0, dy: 0 };
}
/** → { bytes?, slide, ids, shift, directFilled, remainingFill, unfilled, target } */
export async function insertPptxMacroMapped(targetBytes, sourceBytes, spec, dest, { fill = null, openedSource = null, openedTarget = null, save = true } = {}) {
  const t = transfer();
  const source = openedSource || await t.openPptx(sourceBytes);
  const target = openedTarget || await t.openPptx(targetBytes);
  const from = selection(source, spec), to = slideIndex(target.deck, dest?.slide);
  const receiver = dest?.el && selection(target, { slide: dest.slide, elements: [dest.el] }).elements[0];
  if (receiver && (receiver.type !== 'table' || from.elements.length !== 1 || from.elements[0].type !== 'table'))
    throw fail('이 서식을 입힐 표 하나를 선택해 주세요.');
  const srcSize = source.deck.size, dstSize = target.deck.size;
  const fx = dstSize && srcSize ? dstSize.cx / srcSize.cx : 1, fy = dstSize && srcSize ? dstSize.cy / srcSize.cy : 1;
  let pasted, placedSlide = to, placedSlideObj = null, shift = { dx: 0, dy: 0 };
  const ids = new Map();
  if (spec.elements) {
    const items = from.elements.map(el => {
      // 레이아웃에서 물려받은 제목·내용 자리도 단독으로 붙일 때 현재 위치와 크기를 가진다.
      const piece = el.placeholder && !/<a:xfrm\b/.test(el.anchor.originalXml) ? { ...el, anchor: { ...el.anchor }, dirtyTransform: true } : el;
      const item = t.copyElementData(source, from.slide, piece);
      copyTableStyles(source, target, item.xml);
      item.xml = scalePartXml(item.xml, fx, fy);
      return item;
    });
    // 표에 꼴만 입히기(receiver)는 넣은 표를 곧 지우므로 밀지 않는다
    const scaled = (f) => f && { x: f.x * fx, y: f.y * fy, cx: f.cx * fx, cy: f.cy * fy };
    shift = receiver ? { dx: 0, dy: 0 } : macroShift(from.elements.map((el) => scaled(frameOf(el))), target.deck.slides[to].elements.map(frameOf), dstSize);
    pasted = t.pasteElements(target, to, items, shift);
    if (receiver && pasted) {
      placedSlideObj = pasted.slide;
      const src = pasted.slide.elements.find(el => el.id === pasted.elementIds[0]);
      const dst = pasted.slide.elements.find(el => t.matchesElementRef(el, dest.el));
      restyleTable(pasted.slide, src, dst, target.archive.readText(pasted.slide.path));
      zipIds(t, from.elements, [dst], ids, undefined, true);
    } else if (pasted) {
      placedSlideObj = pasted.slide;
      zipIds(t, from.elements, pasted.elementIds.map((id) => pasted.slide.elements.find((el) => el.id === id)), ids, undefined, true);
    }
  } else {
    const bundle = t.copySlide(source, from.index);
    copyTableStyles(source, target, bundle.slideXml);
    bundle.slideXml = scalePartXml(bundle.slideXml, fx, fy);
    if (bundle.chain && (fx !== 1 || fy !== 1)) {
      for (const part of Object.keys(bundle.chain.parts)) if (/\/slide(?:Masters|Layouts)\/[^/]+\.xml$/.test(part))
        bundle.chain.parts[part] = Buffer.from(scalePartXml(Buffer.from(bundle.chain.parts[part], 'base64').toString(), fx, fy)).toString('base64');
    }
    pasted = t.pasteSlide(target, to, bundle, { keepSourceFormatting: true });
    if (pasted) {
      placedSlideObj = pasted;
      placedSlide = target.deck.slides.indexOf(pasted);
      if (placedSlide < 0) placedSlide = to + 1;
      zipIds(t, from.slide.elements, pasted.elements || [], ids);
    }
  }
  if (!pasted) throw fail('선택한 위치에 PPT 매크로를 넣지 못했습니다.');
  const direct = fill ? applyDirectFill(placedSlideObj, target.archive.readText(placedSlideObj.path), ids, fill, spec.name || '') : { applied: 0, remaining: [], deletedRoots: new Set(), touched: new Set() };
  const unfilled = [];
  const filledCells = new Map(), deletedKeys = new Set();
  for (const f of Array.isArray(fill) ? fill : []) {
    const key = String(f?.el || '');
    if (f?.delete === true) deletedKeys.add(key);
    if (Array.isArray(f?.cells)) { const set = filledCells.get(key) || new Set(); for (const c of f.cells) set.add(`${c?.row},${c?.col}`); filledCells.set(key, set); }
  }
  if (fill != null) {
    for (const [key, m] of ids) {
      if (direct.deletedRoots.has(m.root)) continue;
      if (direct.touched.has(key)) {
        // [hwpx-cowork 2026-12-05] 표는 칸 단위로 — 몇 칸만 채우고 남긴 예시 칸도 미채움으로 알린다(점검: 4칸 중 1칸만 채워도 경고 0)
        if (!m.origCells || deletedKeys.has(key)) continue;
        const done = filledCells.get(key) || new Set();
        m.origCells.forEach((row, r) => row.forEach((text, c) => {
          if (unfilled.length < 12 && !done.has(`${r},${c}`) && /[가-힣A-Za-z○]{2,}/.test(text) && text.length >= 3) unfilled.push({ el: `${key}[${r},${c}]`, text: clipText(text, 40) });
        }));
        if (unfilled.length >= 12) break;
        continue;
      }
      if (m.origText && /[가-힣A-Za-z○]{2,}/.test(m.origText) && m.origText.length >= 3) {
        unfilled.push({ el: key, text: clipText(m.origText, 40) });
        if (unfilled.length >= 12) break;
      }
    }
  }
  const bytes = save ? Buffer.from(await t.savePptx(target)) : null;
  return { bytes, slide: placedSlide, ids, shift, directFilled: direct.applied, remainingFill: direct.remaining, unfilled, target };
}
