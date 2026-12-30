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
      if (removed.has(el.getAttributeNS(officeRel, 'id'))) {
        // [hwpx-cowork 2026-12-15] 뺀 관계를 가리키던 목록 항목(notesMasterId 등)을 지우고, 그래서 빈 목록(<p:notesMasterIdLst/>)이 되면 목록째 지운다 —
        // 빈 notesMasterIdLst 가 남은 예시 사본은 PowerPoint 가 열지 못했다(E_FAIL — 노트가 있던 두 기관의 예시, 실제 평가 12-15)
        const list = el.parentNode;
        list?.removeChild(el);
        if (list && /IdLst$/.test(list.localName || '') && !nodes(list, '*').length) list.parentNode?.removeChild(list);
        continue;
      }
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
// [hwpx-cowork 2026-12-16] 매크로 단추 그림 — 예시의 그 장(0부터)과 요소 매크로의 요소 자리(장 비율). 자리를 모르는 요소(레이아웃에서 물려받은 자리 표시자)는 뺀다
export async function pptxMacroView(bytes, spec) {
  const t = transfer(), opened = await t.openPptx(bytes);
  const { index, elements } = selection(opened, spec);
  const size = opened.deck.size;
  const boxes = !spec.elements || !size?.cx ? null : elements.map(frameOf).filter(sized)
    .map((f) => ({ x: f.x / size.cx, y: f.y / size.cy, w: f.cx / size.cx, h: f.cy / size.cy }))
    .map((b) => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, Math.round(v * 10000) / 10000])));
  return { slide: index, count: opened.deck.slides.length, boxes: boxes?.length ? boxes : null };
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
function replaceTxBodyLines(txBody, lines, kept = null) {
  // [hwpx-cowork] 2026-12-20 W-word — 예전: 문단마다 첫 run 의 rPr 하나로 다시 써서 여러 run 문단의 글자 모양이 사라지고(합성 PPTX 실측:
  // '제1장 '(흰 굵은 24pt) + '사업 개요'(14pt 남색)를 바꾸면 모두 흰 굵은 24pt), 쪽 번호·날짜 필드(a:fld)가 든 문단은 필드가 빠졌다.
  // 지금: 줄 i = 원래 문단 i 를 글자별 앞뒤 공통 셈으로 고쳐 쓴다(HWPX engine/codes.js slotShapes · Word hfShapes 와 같은 셈 — pptRewriteParagraph).
  // 남는 줄은 마지막 문단의 꼴로 더하고, 줄보다 많은 문단은 지운다. 문단 모양(pPr)·문단 끝 표지(endParaRPr)는 그대로
  // [hwpx-cowork] 2026-12-21 Q2(사용자 결정 3-A '쪽 번호 필드는 빼지 말고 남김') — 필드(a:fld)는 새 글에 그 글이 없어도 빼지 않는다:
  // 줄마다 제 문단의 필드를 새 글의 그 자리 또는 글 끝에 두고, 남는 줄(마지막 문단의 고치기 전 꼴을 복사)에는 같은 필드를 겹쳐 두지 않으며(먼저 자리를 찾은 줄 하나),
  // 줄보다 많아 지우는 문단의 필드는 남는 글 끝으로 옮긴다. 정말 지우려면 따로 내는 op delete_field. kept = { n } — 글 끝에 남긴 필드 수(영수증 알림)
  const doc = txBody.ownerDocument;
  const origParas = directKids(txBody, 'p');
  let fallbackRPr = null;
  for (const p of origParas) { const r = directKids(p, 'r')[0]; const rp = (r && directKids(r, 'rPr')[0]) || rPrFromEnd(doc, directKids(p, 'endParaRPr')[0]); if (rp) { fallbackRPr = rp; break; } }
  const outLines = lines.length ? lines : [''];
  if (!origParas.length) { const p = doc.createElementNS(A_NS, 'a:p'); txBody.appendChild(p); origParas.push(p); }
  const lastOrig = origParas[origParas.length - 1];
  const proto = lastOrig.cloneNode(true);
  const groups = new Map();   // 필드의 원래 문단 → [{p, line}] (원래 문단이 먼저, 그 꼴의 복사가 뒤)
  let anchor = lastOrig, endP = null;
  outLines.forEach((line, i) => {
    const src = i < origParas.length ? origParas[i] : lastOrig;
    const p = i < origParas.length ? origParas[i] : proto.cloneNode(true);
    if (p !== src) { anchor.parentNode.insertBefore(p, anchor.nextSibling); anchor = p; }
    if (!groups.has(src)) groups.set(src, []);
    groups.get(src).push({ p, line });
    endP = p;
  });
  let n = 0;
  for (const g of groups.values()) n += pptRewriteGroup(g, { fallbackRPr, kept });
  for (const p of origParas.slice(outLines.length)) {
    for (const f of directKids(p, 'fld')) { pptAppendField(endP, f); n++; }
    txBody.removeChild(p);
  }
  if (kept) kept.n += n;
  return n;
}
/** 문단 p 의 글 낱말 — 글자 하나·줄바꿈(a:br)·필드(a:fld — 통째 하나, k = 문단 안 필드 차례) */
function pptTokens(p) {
  const out = []; let k = 0;
  for (const ch of Array.from(p.childNodes)) {
    if (ch.nodeType !== 1) continue;
    if (ch.localName === 'r') { const t = directKids(ch, 't')[0]; if (t) for (const c of Array.from(t.textContent)) out.push({ kind: 'ch', ch: c, node: ch, len: c.length }); }
    else if (ch.localName === 'fld') { const t = directKids(ch, 't')[0]; out.push({ kind: 'fld', text: t ? t.textContent : '', node: ch, len: t ? t.textContent.length : 0, k: k++ }); }
    else if (ch.localName === 'br') out.push({ kind: 'br', ch: '\n', node: ch, len: 1 });
  }
  return out;
}
const pptSame = (o, n) => o.kind === n.kind && (o.kind === 'fld' ? o.node === n.node : o.ch === n.ch);
/** 필드를 문단 끝(문단 끝 표지 앞)에 */
const pptAppendField = (p, f) => p.insertBefore(f, directKids(p, 'endParaRPr')[0] || null);
/** 필드를 같은 모양·같은 글의 보통 run 으로(한 필드가 여러 줄에 자리를 찾았을 때 둘째부터 — 같은 id 의 필드를 겹쳐 두지 않는다) */
function pptFieldToText(f) {
  const doc = f.ownerDocument; const r = doc.createElementNS(A_NS, 'a:r');
  const rPr = directKids(f, 'rPr')[0]; if (rPr) r.appendChild(rPr.cloneNode(true));
  const t = doc.createElementNS(A_NS, 'a:t'); t.appendChild(doc.createTextNode(directKids(f, 't')[0]?.textContent || '')); r.appendChild(t);
  f.parentNode.replaceChild(r, f);
}
/**
 * [hwpx-cowork] 2026-12-21 Q2 — 한 문단에서 나온 문단 묶음(원래 문단 + 그 꼴을 복사한 남는 줄)을 줄마다 고쳐 쓰고 필드를 하나씩만 남긴다.
 * entries[0].p = 원래 문단, 뒤는 고치기 전 꼴의 복사(같은 필드를 같은 차례로 품음). 필드마다 새 글에서 먼저 자리를 찾은 줄이 그 필드를 갖고,
 * 어느 줄에도 자리가 없으면 원래 필드를 묶음의 마지막 줄 끝에 둔다 → 글 끝에 남긴 필드 수
 */
function pptRewriteGroup(entries, opts = {}) {
  const res = entries.map((e) => pptRewriteParagraph(e.p, e.line, { ...opts, ...(e.opts || {}), relocate: false }));
  const seen = new Set();
  for (const r of res) for (const [k, node] of r.placed) { if (seen.has(k)) pptFieldToText(node); else seen.add(k); }
  const end = entries[entries.length - 1].p;
  let n = 0;
  for (const [k, node] of res[0].unplaced) if (!seen.has(k)) { pptAppendField(end, node); n++; }
  if (opts.kept && res.some((r) => r.plain)) opts.kept.plain = (opts.kept.plain || 0) + 1;
  return n;
}
/**
 * [hwpx-cowork] 2026-12-30 바뀐 가운데 글의 글자 모양 — 예시의 강조(색·굵기)가 끝나는 자리를 새 글에서 찾는다.
 * 예전에는 예시의 글자 수로 잘라('핵심 성과'만 빨간 글을 새 글로 바꾸면 새 글의 앞 다섯 글자만 빨강) 낱말 가운데서 색이 바뀌었다. 지금은
 *  ① 바뀐 자리의 예시 모양이 하나면 그 모양 ② 여럿이면 모양이 바뀌는 자리마다 새 글에서 이어지는 자리를 찾는다: 그 토막의 글이 새 글에 그대로 한 번 있거나, 같은 구분 부호(: · - 괄호 …)의
 *  같은 차례, 머리 번호('제1장 '·'1. '·'①'), 숫자 토막은 같은 차례의 숫자 ③ 하나라도 못 찾으면 반쯤 칠하지 않고 문단에서 가장 많은 글자의 모양 하나로(plain — 영수증이 알린다)
 */
const LOOK_SKIP = new Set(['lang', 'altLang', 'dirty', 'err', 'smtClean', 'smtId', 'noProof', 'bmk']);
const lookKey = (rPr) => { if (!rPr) return ''; const c = rPr.cloneNode(true); for (const at of Array.from(c.attributes)) if (LOOK_SKIP.has(at.name)) c.removeAttribute(at.name); return serialize(c).replace(/\sxmlns:\w+="[^"]*"/g, '').replace(/<([\w:]+)([^>]*)><\/\1>/g, '<$1$2/>').replace(/^<a:(?:rPr)\/>$/, ''); };
const LABEL = /^\s*(?:제\s*\d+\s*[장절항편부차기회]|(?:\d+|[IVXivx]+|[A-Za-z가-힣])[.)]|\(\d+\)|\d+(?:-\d+)+|[①-⑳Ⅰ-Ⅻ]\.?)\s*/;
const NUMBER = /[△▲▼+−±-]?\d[\d,.]*[%‰℃]?/g, MARKS = /[:：;,，·•|/\-–—→⇒>()[\]{}「」『』〈〉《》“”"'‘’%!?~=]/;
const WORD = /[\p{L}\p{N}]/u, PARTICLE = /^(?:은|는|이|가|을|를|의|와|과|도|만|로|으로|에|에서|에게|까지|부터|보다|처럼|이며|이고|이다|입니다)$/;
function lookSegments(tokens, rPrOf) {
  const segs = []; let at = 0, text = '', gap = null;   // gap = 앞 토막과 모양이 다른 빈칸 — 뒤 토막과 같은 모양이면 뒤 토막의 것
  for (const t of tokens) {
    const s = t.kind === 'fld' ? t.text : t.ch, last = segs.at(-1);
    if (t.kind === 'ch') {
      const key = lookKey(rPrOf(t));
      if (!last || (last.key !== key && s.trim())) { const start = gap?.key === key ? gap.at : at; if (last) last.end = start; segs.push({ key, rPr: rPrOf(t), start, end: at, n: 0 }); }
      if (s.trim()) { segs.at(-1).n++; gap = null; } else if (last && last.key !== key) { if (gap?.key !== key) gap = { key, at }; } else gap = null;
    }
    at += s.length; text += s; if (segs.length) segs.at(-1).end = at;
  }
  const by = new Map(); for (const s of segs) by.set(s.key, (by.get(s.key) || 0) + s.n);
  const main = segs.find((s) => by.get(s.key) === Math.max(...by.values())) || null;   // 가장 많은 글자의 모양(같으면 앞)
  return { segs, text, main };
}
/** 예시의 토막 글 s 가 새 글에 낱말째 한 번만 있으면 그 자리, 아니면 -1 — 낱말 가운데서 끊지 않는다('성과' 가 '성과급' 에 걸리지 않게): 뒤에 붙은 것이 조사이거나 예시와 같으면 낱말의 끝 */
function onceIn(oldText, line, s, inWord = false) {
  const i = line.indexOf(s); if (i < 0 || line.indexOf(s, i + 1) >= 0) return -1;
  if (!inWord && i > 0 && WORD.test(line[i - 1]) && WORD.test(s[0])) return -1;
  const tail = (from, k) => /^[\p{L}\p{N}]*/u.exec(from.slice(k))[0]; const t = tail(line, i + s.length);
  return !t || !WORD.test(s.at(-1)) || PARTICLE.test(t) || t === tail(oldText, oldText.indexOf(s) + s.length) ? i : -1;
}
/** 예시의 모양 경계(왼쪽 토막 L · 오른쪽 토막 R 사이)에 이어지는 새 글의 자리 — 분명하지 않으면 -1 */
function lookBoundary(oldText, L, R, line) {
  const once = (s, inWord = false) => onceIn(oldText, line, s, inWord);
  const l = oldText.slice(L.start, L.end), r = oldText.slice(R.start, R.end), lt = l.trim(), rt = r.trim();
  const after = (i) => { if (/\s$/.test(l)) while (/\s/.test(line[i] ?? '')) i++; return i; };   // 빈칸은 예시에서 속하던 쪽으로
  const before = (i) => { if (/^\s/.test(r)) while (i > 0 && /\s/.test(line[i - 1])) i--; return i; };
  if (lt.length > 1 && once(lt) >= 0) return after(once(lt) + lt.length);
  const joined = WORD.test(oldText[R.start - 1] ?? ''); if (rt.length > 1 && once(rt, joined) >= 0) return before(once(rt, joined));   // 조사부터 다른 모양인 예시('[성과]를 넓힌다')는 낱말 가운데서 이어진다
  const nth = (s, mark, n) => { let i = -1; for (let k = 0; k <= n; k++) { i = s.indexOf(mark, i + 1); if (i < 0) return -1; } return i; };
  const count = (s, mark) => s.split(mark).length - 1;
  for (const [mark, at, ends] of [[lt.at(-1), L.start + l.trimEnd().length - 1, true], [rt[0], R.start + r.length - r.trimStart().length, false]]) {
    if (!mark || !MARKS.test(mark) || count(oldText, mark) !== count(line, mark)) continue;
    const i = nth(line, mark, count(oldText.slice(0, at), mark)); if (i >= 0) return ends ? after(i + 1) : before(i);
  }
  const head = LABEL.exec(oldText)?.[0], next = LABEL.exec(line)?.[0];
  if (L.start === 0 && head && next && head.trim() === lt) return after(next.trimEnd().length);
  // 숫자(와 붙은 단위 '85점') 토막은 같은 차례의 숫자로 — 단위가 달라졌으면 어디까지인지 분명하지 않다
  const was = [...oldText.matchAll(NUMBER)], now = [...line.matchAll(NUMBER)]; const amount = (s) => { const m = new RegExp(`^(${NUMBER.source})(\\p{L}{0,3})$`, 'u').exec(s); return m && { unit: m[2] }; };
  if (was.length === now.length) {
    const lm = amount(lt), li = lm ? was.findIndex((m) => m.index + m[0].length + lm.unit.length === L.start + l.trimEnd().length) : -1;
    if (li >= 0) { const i = now[li].index + now[li][0].length; if (line.startsWith(lm.unit, i)) return after(i + lm.unit.length); }
    const ri = amount(rt) ? was.findIndex((m) => m.index === R.start + r.length - r.trimStart().length) : -1; if (ri >= 0) return before(now[ri].index);
  }
  return -1;
}
/** → { rPrAt(새 글 자리) | null = 예전 셈 그대로, plain: 한 모양으로 두었나, cut: 함께 그 모양으로 둘 예시 토막들 } */
function lookOfMiddle({ segs, text, main }, a0, a1, line, pos, end) {
  if (segs.length < 2) return { rPrAt: null, plain: false, cut: [] };
  const edges = segs.slice(1).map((s, i) => ({ L: segs[i], R: s })).filter(({ R }) => R.start > a0 && R.start < a1);
  if (!edges.length) {
    // 모양이 바뀌는 바로 그 자리에 글을 끼웠다 — 강조 낱말이 낱말째 남아 있으면 끼운 글은 보통 글, 강조 낱말에 글자가 붙어 새 낱말이 되면('매출'→'매출액') 앞 모양
    const i = a0 === a1 ? segs.findIndex((s, k) => k > 0 && s.start === a0) : -1; if (i < 0) return { rPrAt: null, plain: false, cut: [] };
    const strong = [segs[i - 1], segs[i]].filter((s) => s.key !== main.key); const pick = strong.every((s) => onceIn(text, line, text.slice(s.start, s.end).trim()) >= 0) ? main : segs[i - 1];
    return { rPrAt: () => pick.rPr, plain: false, cut: [] };
  }
  // 강조 낱말이 새 글에 그대로 있으면 자리가 옮겨졌어도 그 낱말만
  const cut = segs.filter((s) => s.key !== main.key && edges.some(({ L, R }) => L === s || R === s));
  const found = cut.map((s) => {
    const raw = text.slice(s.start, s.end), word = raw.trim(); let i = word.length > 1 ? onceIn(text, line, word) : -1, n = word.length; if (i < 0) return { s, i, n };
    if (/\s$/.test(raw)) while (/\s/.test(line[i + n] ?? '')) n++; if (/^\s/.test(raw)) while (i > 0 && /\s/.test(line[i - 1])) { i--; n++; }   // 빈칸은 예시에서 속하던 쪽으로
    return { s, i, n };
  });
  if (found.length && found.every((x) => x.i >= 0)) return { rPrAt: (i) => (found.find((x) => i >= x.i && i < x.i + x.n)?.s || main).rPr, plain: false, cut };
  const at = edges.map(({ L, R }) => lookBoundary(text, L, R, line));
  const cuts = [pos, ...at, end];
  if (at.every((x) => x >= pos && x <= end) && cuts.every((x, i) => i === 0 || (x >= cuts[i - 1] && (i === 1 && pos > 0 || i === cuts.length - 1 && end < line.length || line.slice(cuts[i - 1], x).trim())))) {
    const looks = [edges[0].L, ...edges.map((e) => e.R)];
    return { rPrAt: (i) => looks[at.filter((x) => x <= i).length].rPr, plain: false, cut: [] };
  }
  return { rPrAt: () => main.rPr, plain: true, cut };
}
/**
 * [hwpx-cowork] 2026-12-20 W-word — 문단 p 의 글을 line 으로(\n = a:br). 앞뒤 같은 글은 제 run 모양, 바뀐 가운데는 그 자리 run 모양(넘치면 마지막, 지운 자리면 앞 run).
 * 필드(a:fld)는 글을 넣지 않고 통째로 옮긴다. maxPre·maxSuf = 앞뒤 공통으로 볼 글자 수 상한(찾아 바꾸기의 범위 밖만 제 모양으로 두게). 글이 같으면 그대로
 * [hwpx-cowork] 2026-12-21 Q2(사용자 결정 3-A) — 필드는 빼지 않는다: 앞뒤 공통 셈에서 필드는 그 캐시 글(빈 글이면 늘 맞음)로 맞추어 제자리에 두고,
 * 바뀐 가운데의 필드는 새 가운데 글에서 그 글이 처음 나오는 자리(필드 차례대로), 거기에도 없으면 문단 끝(relocate=false 면 떼어 돌려준다 — 묶음이 정한다).
 * 예전: 새 글 전체를 앞에서부터 훑어 필드 글이 처음 나오는 곳을 필드로 삼아('쪽 ⟨3⟩' → '3장 쪽 3' 이면 앞 '3' 이 필드), 글이 없으면 필드를 뺐다.
 * → { placed: Map(k → 필드 노드), unplaced: Map(k → 필드 노드) }
 */
function pptRewriteParagraph(p, line, { fallbackRPr = null, maxPre = Infinity, maxSuf = Infinity, relocate = true } = {}) {
  const doc = p.ownerDocument;
  const old = pptTokens(p);
  const textOf = (t) => (t.kind === 'fld' ? t.text : t.ch);
  // 앞 공통 — 글자·줄바꿈은 같은 글자, 필드는 그 캐시 글. 캐시 글 없는 필드는 그 뒤 글도 맞을 때만 앞에 둔다(문단이 그 필드뿐이면 글 끝 — 3-A)
  let a = 0, pos = 0;
  while (a < old.length) {
    const s = textOf(old[a]);
    if (pos + s.length > maxPre || !line.startsWith(s, pos)) break;
    if (!s && old[a].kind === 'fld') { let j = a + 1; while (j < old.length && !textOf(old[j])) j++; if (j >= old.length || !line.startsWith(textOf(old[j]), pos) || pos + textOf(old[j]).length > maxPre) break; }
    pos += s.length; a++;
  }
  // 뒤 공통 — 앞 공통과 겹치지 않게
  let b = 0, end = line.length;
  while (b < old.length - a) {
    const s = textOf(old[old.length - 1 - b]);
    if (line.length - end + s.length > maxSuf || end - s.length < pos || line.slice(end - s.length, end) !== s) break;
    end -= s.length; b++;
  }
  const oldMid = old.slice(a, old.length - b), mid = line.slice(pos, end);
  // 바뀐 가운데의 필드 — 새 가운데 글에서 그 글이 처음 나오는 자리(차례대로)
  const marks = []; let cur = 0;
  for (const f of oldMid) {
    if (f.kind !== 'fld' || !f.text) continue;
    const at = mid.indexOf(f.text, cur);
    if (at < 0) continue;
    marks.push({ at, f }); cur = at + f.text.length;
  }
  const neuMid = [];
  for (let i = 0, m = 0; i < mid.length;) {
    while (m < marks.length && marks[m].at < i) m++;
    if (m < marks.length && marks[m].at === i) { const f = marks[m++].f; neuMid.push({ kind: 'fld', node: f.node, text: f.text, len: f.text.length, k: f.k }); i += f.text.length; continue; }
    const c = String.fromCodePoint(mid.codePointAt(i));
    neuMid.push(c === '\n' ? { kind: 'br', ch: c, len: 1 } : { kind: 'ch', ch: c, len: c.length }); i += c.length;
  }
  const neu = [...old.slice(0, a), ...neuMid, ...old.slice(old.length - b)];
  const placed = new Map(), unplaced = new Map();
  for (const t of neu) if (t.kind === 'fld') placed.set(t.k, t.node);
  for (const t of oldMid) if (t.kind === 'fld' && !placed.has(t.k)) unplaced.set(t.k, t.node);
  if (old.length === neu.length && old.every((o, i) => pptSame(o, neu[i]))) return { placed, unplaced, plain: false };
  const om = oldMid.length, nm = neuMid.length;
  const rPrOf = (t) => (t ? directKids(t.node, 'rPr')[0] || null : null);
  const pick = (j) => (om > 0 ? old[a + Math.min(j, om - 1)] : a > 0 ? old[a - 1] : old[a] || null);
  // 모양 원천 — 글 run 을 먼저(필드·줄바꿈이면 그 rPr), 없으면 fallback
  const src = [];
  for (let i = 0; i < a; i++) src.push(rPrOf(old[i]));
  // [hwpx-cowork] 2026-12-30 바뀐 자리에 모양이 여럿이면 글자 수가 아니라 이어지는 자리로 가른다(lookOfMiddle)
  const whole = lookSegments(old, rPrOf); const a0 = old.slice(0, a).reduce((k, t) => k + textOf(t).length, 0), a1 = whole.text.length - old.slice(old.length - b).reduce((k, t) => k + textOf(t).length, 0);
  const look = lookOfMiddle(whole, a0, a1, line, pos, end); let midAt = pos;
  for (let j = 0; j < nm; j++) {
    if (look.rPrAt) { src.push(look.rPrAt(midAt) || fallbackRPr); midAt += neuMid[j].len; continue; }
    let t = pick(j); if (t && t.kind !== 'ch') { const near = oldMid.find((x) => x.kind === 'ch') || old.slice(0, a).reverse().find((x) => x.kind === 'ch') || old.slice(a + om).find((x) => x.kind === 'ch'); if (near) t = near; } src.push(rPrOf(t) || fallbackRPr);
  }
  for (let j = 0; j < b; j++) src.push(rPrOf(old[old.length - b + j]));
  // 글 전체를 바꿀 때: 예시와 우연히 같아 남은 앞뒤 글자도, 다시 자리를 정한 강조 토막의 것이면 새로 정한 모양으로(찾아 바꾸기는 찾은 글 밖을 건드리지 않는다)
  if (look.cut.length && maxPre === Infinity && maxSuf === Infinity) {
    const inCut = (x) => look.cut.some((s) => x >= s.start && x < s.end); let from = 0, to = 0;
    const at = old.map((t) => { const x = from; from += textOf(t).length; return x; });
    neu.forEach((t, i) => { const o = i < a ? i : i >= neu.length - b ? old.length - (neu.length - i) : -1; if (o >= 0 && t.kind === 'ch' && (inCut(at[o]) || look.rPrAt(to) !== whole.main.rPr)) src[i] = look.rPrAt(to); to += textOf(t).length; });
  }
  const anchor = directKids(p, 'endParaRPr')[0] || null;
  for (const t of old) if (t.node.parentNode === p && t.kind !== 'fld') p.removeChild(t.node);
  for (const t of old) if (t.kind === 'fld' && t.node.parentNode === p) p.removeChild(t.node);
  for (const r of directKids(p, 'r')) if (!directKids(r, 't')[0]) p.removeChild(r);   // 글 없는 run 은 이미 낱말이 아니다
  let curRun = null, curPr;
  const flush = () => { if (curRun) { p.insertBefore(curRun.r, anchor); curRun = null; } };
  neu.forEach((t, i) => {
    const pr = src[i];
    if (t.kind === 'fld') { flush(); p.insertBefore(t.node, anchor); return; }
    if (t.kind === 'br') { flush(); const br = doc.createElementNS(A_NS, 'a:br'); if (pr) br.appendChild(pr.cloneNode(true)); p.insertBefore(br, anchor); return; }
    if (!curRun || curPr !== pr) {
      flush(); curPr = pr;
      const r = doc.createElementNS(A_NS, 'a:r'); if (pr) r.appendChild(pr.cloneNode(true));
      const te = doc.createElementNS(A_NS, 'a:t'); r.appendChild(te); curRun = { r, t: te };
    }
    curRun.t.appendChild(doc.createTextNode(t.ch));
  });
  flush();
  if (relocate) for (const node of unplaced.values()) pptAppendField(p, node);
  return { placed, unplaced, plain: look.plain };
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
// [hwpx-cowork 2026-12-15 사용자 지시 'PPT 기관 서식도 HWPX 와 같게 — fill 등 함수의 꼴도 그대로'] fill 항목 = HWPX 와 같은 세 꼴:
//   ① 글 바꾸기 {find, with, occurrence?}(넣은 범위의 글 요소를 차례대로 — occurrence 를 빼면 첫 곳만, 남은 곳은 notes) · {op:'replace_all', find, with}
//   ② edit 의 op 하나 — replace {at:'s_3/e_2'|'e_2', with, find?, occurrence?, row?, col?}(at = 예시 주소, 글자 모양은 그 자리 것) ·
//      deleteElement·setFill·setFont … GenOffice slides op(target = {slide?:'s_3', el:'e_2'} 예시 주소 — 서버가 넣은 자리로 바꾼다)
//   ③ 예전 꼴 {el, text|paragraphs|cells|delete}
const SLIDE_REF = /^(s_[\w-]{1,100})\/(.+)$/;
/** 'e_2' · 's_3/e_2' · {slide, el} → { slide?, el } */
export function fillRef(at) {
  if (at && typeof at === 'object') return { slide: at.slide == null ? null : String(at.slide), el: at.el == null ? '' : String(at.el) };
  const s = String(at ?? '').trim(); const m = SLIDE_REF.exec(s);
  return m ? { slide: m[1], el: m[2] } : { slide: null, el: s };
}
/** fill 항목 하나 → { kind:'el'|'partial'|'find'|'op', slide?, … } */
export function fillItem(f, i, name) {
  const where = `「${name}」 fill[${i}]`;
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw fail(`${where}: fill 항목은 {find, with} · edit 의 op 하나 · {el, text} 꼴의 객체다`);
  const op = f.op == null ? null : String(f.op);
  if (op == null && f.el == null && f.find != null) {
    if (typeof f.find !== 'string' || !f.find) throw fail(`${where}: find 는 비지 않은 글이다`);
    return { kind: 'find', i, find: f.find, with: String(f.with ?? ''), occurrence: f.occurrence == null ? 1 : Number(f.occurrence), all: false };
  }
  if (op === 'replace_all') {
    if (typeof f.find !== 'string' || !f.find) throw fail(`${where}: replace_all 의 find 는 비지 않은 글이다`);
    return { kind: 'find', i, find: f.find, with: String(f.with ?? ''), occurrence: 0, all: true };
  }
  if (op == null) {
    const r = fillRef(f.el);
    return { kind: 'el', i, slide: r.slide, f: { ...f, el: r.el } };
  }
  if (op === 'replace') {
    const r = fillRef(f.at ?? f.target ?? f.el);
    if (!r.el) throw fail(`${where}: replace 의 at 이 없다 — 예시 요소 주소('s_3/e_2' 또는 'e_2')`);
    const text = f.with ?? f.text;
    if (f.find != null && f.find !== '' && !f.whole) {
      if (f.row != null || f.col != null) return { kind: 'partial', i, slide: r.slide, el: r.el, find: String(f.find), with: String(text ?? ''), occurrence: f.occurrence == null ? 1 : Number(f.occurrence), cell: { row: Number(f.row), col: Number(f.col) } };
      return { kind: 'partial', i, slide: r.slide, el: r.el, find: String(f.find), with: String(text ?? ''), occurrence: f.occurrence == null ? 1 : Number(f.occurrence) };
    }
    if (f.row != null || f.col != null) return { kind: 'el', i, slide: r.slide, f: { el: r.el, cells: [{ row: Number(f.row), col: Number(f.col), ...(Array.isArray(f.paragraphs) ? { paragraphs: f.paragraphs } : { text: String(text ?? '') }) }] } };
    return { kind: 'el', i, slide: r.slide, f: { el: r.el, ...(Array.isArray(f.paragraphs) ? { paragraphs: f.paragraphs } : { text: String(text ?? '') }) } };
  }
  if (op === 'delete_field') {
    // [hwpx-cowork] 2026-12-21 Q2(사용자 결정 3-A) — 글을 바꿔도 남는 필드(a:fld — 쪽 번호·날짜)를 정말 지우는 op: {op:'delete_field', at, field?(종류 앞부분 — 'slidenum'·'datetime'), occurrence?(1부터), row?, col?}
    const r = fillRef(f.at ?? f.target ?? f.el);
    if (!r.el) throw fail(`${where}: delete_field 의 at(필드가 든 요소 — 's_3/e_2')이 없다`);
    const cell = f.row != null || f.col != null ? { row: Number(f.row), col: Number(f.col) } : null;
    return { kind: 'field', i, slide: r.slide, el: r.el, field: f.field == null || f.field === '' ? null : String(f.field), occurrence: f.occurrence == null ? 0 : Number(f.occurrence), cell };
  }
  if (op === 'delete' || op === 'deleteElement') {
    const r = fillRef(f.at ?? f.target ?? f.el);
    if (!r.el) throw fail(`${where}: ${op} 의 지울 요소(at 또는 target.el)가 없다`);
    return { kind: 'el', i, slide: r.slide, f: { el: r.el, delete: true } };
  }
  const r = fillRef(f.target ?? f.at ?? null);
  return { kind: 'op', i, slide: r.slide, el: r.el || null, f };
}

/** 요소 안 글(문단 a:p — 표 칸·묶음 안 포함, 문서 차례)에서 find 를 바꾼다. counter.n = 지금까지 본 곳 수(범위 전체), want = 바꿀 차례(0 = 모두) → 바꾼 수 */
function replaceInNode(node, find, withText, want, counter, kept = null) {
  let done = 0;
  for (const p of nodes(node, 'p')) {
    if (p.namespaceURI !== A_NS) continue;
    // [hwpx-cowork] 2026-12-21 Q2 — 글 끝에 남긴 필드의 글(limit 뒤)은 다시 찾지 않는다(replace_all '‹#›' → '' 가 같은 필드를 끝없이 다시 찾던 길)
    for (let from = 0, limit = Infinity; ;) {
      const segs = paraSegs(p), text = segs.map((s) => s.text).join('');
      const at = text.indexOf(find, from);
      if (at < 0 || at + find.length > limit) break;
      counter.n++;
      if (want && counter.n !== want) { from = at + find.length; continue; }
      const moved = spliceParagraph(p, segs, at, at + find.length, withText, text, kept);
      if (moved.n) { if (kept) kept.n += moved.n; const after = paraSegs(p).map((x) => x.text).join(''); limit = after.length - moved.len; }
      done++;
      if (want) return done;
      from = at + withText.length;
      if (!p.parentNode) break;   // 문단째 여러 문단으로 바뀌었다 — 그 뒤는 다음 문단에서
    }
  }
  return done;
}
function paraSegs(p) {
  const out = [];
  for (const ch of Array.from(p.childNodes)) {
    if (ch.nodeType !== 1) continue;
    if (ch.localName === 'r' || ch.localName === 'fld') { const t = directKids(ch, 't')[0]; if (t) out.push({ run: ch, t, text: t.textContent }); }
    else if (ch.localName === 'br') out.push({ br: ch, text: '\n' });
  }
  return out;
}
const setT = (t, s) => { while (t.firstChild) t.removeChild(t.firstChild); t.appendChild(t.ownerDocument.createTextNode(s)); };
/** 문단 p 의 [s, e) 를 w 로 — 글자 모양은 그 자리 run 의 것. 문단 글 전체를 바꾸며 w 에 줄바꿈이 있으면 같은 모양의 문단 여러 개, 아니면 줄바꿈은 a:br */
function spliceParagraph(p, segs, s, e, w, whole, kept = null) {
  // [hwpx-cowork] 2026-12-20 W-word — 예전: 찾은 범위의 첫 run(필드일 수도)에 새 글을 모두 넣었다 — 필드(a:fld)에 글이 들어가고, 범위가 run 을 넘으면 뒤 run 모양을 잃었다.
  // 지금: 문단 글 전체를 새 글로 놓고 pptRewriteParagraph(앞 s 자·뒤 끝 자는 제 모양, 바뀐 가운데는 그 자리 run). 문단 글 전체를 여러 줄로 바꾸면 같은 꼴의 문단 여러 개
  // [hwpx-cowork] 2026-12-21 Q2(3-A) — 필드는 빼지 않는다(여러 줄이면 묶음 — 같은 필드를 복사 문단에 겹쳐 두지 않는다) → { n: 글 끝에 남긴 필드 수, len: 그 필드 글 길이 합(이 문단 끝 — 여러 줄이면 0) }
  void segs;
  const lines = w.split('\n');
  if (s === 0 && e === whole.length && lines.length > 1) {
    const proto = p.cloneNode(true); let anchor = p; const entries = [];
    for (const [k, line] of lines.entries()) {
      const q = k === 0 ? p : proto.cloneNode(true);
      if (k > 0) { anchor.parentNode.insertBefore(q, anchor.nextSibling); anchor = q; }
      entries.push({ p: q, line });
    }
    return { n: pptRewriteGroup(entries, { kept }), len: 0 };
  }
  const r = pptRewriteParagraph(p, whole.slice(0, s) + w + whole.slice(e), { maxPre: s, maxSuf: whole.length - e });
  if (kept && r.plain) kept.plain = (kept.plain || 0) + 1;
  let len = 0; for (const f of r.unplaced.values()) len += directKids(f, 't')[0]?.textContent.length || 0;
  return { n: r.unplaced.size, len };
}
function countIn(node, find) {
  let n = 0;
  for (const p of nodes(node, 'p')) { if (p.namespaceURI !== A_NS) continue; const t = paraSegs(p).map((x) => x.text).join(''); for (let i = t.indexOf(find); i >= 0; i = t.indexOf(find, i + find.length)) n++; }
  return n;
}
/** 요소의 글(문단 사이 \n) — 바꾸기 오류 글에 */
const nodeText = (node) => nodes(node, 'p').filter((p) => p.namespaceURI === A_NS).map((p) => paraSegs(p).map((x) => x.text).join('')).join('\n');

/**
 * 넣은 슬라이드 하나의 fill — DOM 으로 바로(원본 서식 a:pPr·a:rPr·a:endParaRPr 그대로). 묶음 깊이·복사 도형(#2)도 예시 ID 그대로 가리킨다.
 * items = fillItem 결과(이 슬라이드 것), finds = 범위 전체의 글 바꾸기(state.counters 로 범위 전체 차례를 센다)
 * → { applied, remaining(GenOffice 로 넘길 예전 꼴 항목), ops(GenOffice op 꼴 항목), deletedRoots, touched, notes }
 */
function applyDirectFill(slideObj, slideXml, ids, fill, macroName, { items = null, finds = [], state = null } = {}) {
  const empty = { applied: 0, remaining: [], ops: [], deletedRoots: new Set(), touched: new Set(), cells: new Map(), notes: [] };
  if (fill == null && !items) return empty;
  if (!items) {
    if (!Array.isArray(fill)) throw fail(`agency_macro 「${macroName}」의 fill 은 배열이다`);
    const all = fill.map((f, i) => fillItem(f, i, macroName));
    items = all.filter((x) => x.kind !== 'find'); finds = all.filter((x) => x.kind === 'find');
  }
  const remaining = [], ops = [];
  const removed = [];   // [hwpx-cowork] 2026-12-30 지운 요소의 XML — 그 요소만 쓰던 그래프·엑셀·그림을 뺀다(dropElementParts)
  const deletedRoots = new Set(), deleted = new Set();   // deleted = 지운 요소의 예시 주소(묶음 안 포함)
  const touched = new Set();
  const cells = new Map();   // [hwpx-cowork] 2026-12-30 표마다 채운 칸 'r,c' — 미채움 셈(insertPptxMacroMapped)이 fill 의 꼴과 상관없이 같은 것을 본다
  const cellAt = (key, r, c) => { if (!cells.has(key)) cells.set(key, new Set()); cells.get(key).add(`${r},${c}`); };
  let applied = 0, same = 0;
  const kept = { n: 0, plain: 0, where: new Set(), plainWhere: new Set() };   // [hwpx-cowork] 2026-12-30 plain = 강조가 이어지는 자리가 분명하지 않아 한 모양으로 둔 문단
  let plainSeen = 0;   // [hwpx-cowork] 2026-12-21 Q2 — 글 끝에 남긴 필드(3-A) 수·요소
  const keptAt = (key, before) => { if (kept.n > before) kept.where.add(key); if (kept.plain > plainSeen) kept.plainWhere.add(key); plainSeen = kept.plain; };
  // [2026-12-15] 원문과 같은 바꾸기는 건너뛴다(HWPX fill 과 같은 규칙 — 영수증 알림) — 예시 답변(read(view='frame'))을 그대로 내면 예시가 그대로 지어진다(문단 안 run 모양 그대로)
  const sameText = (tx, lines) => !!tx && directKids(tx, 'p').map((p) => paraSegs(p).map((x) => x.text).join('')).join('\n') === lines.join('\n');
  const rootTag = xml(slideXml).documentElement;
  const openWrap = serialize(rootTag.cloneNode(false)).replace(/\s*\/>$/, '>');
  const closeWrap = '</' + rootTag.tagName + '>';
  const doms = new Map();   // root -> { doc, top, nodes: Map(key → node), dirty }
  const domOf = (root) => {
    if (!doms.has(root)) {
      const doc = xml(openWrap + root.anchor.originalXml + closeWrap);
      const top = doc.documentElement.firstChild;
      // 먼저 이 묶음의 모든 대상 DOM 노드를 path 로 확정한다(지우기로 차례가 밀리지 않게)
      const map = new Map();
      for (const [key, m] of ids) {
        if (m.root !== root) continue;
        let cur = top;
        for (const idx of m.path) { cur = directShapeKids(cur)[idx] || null; if (!cur) break; }
        map.set(key, cur);
      }
      doms.set(root, { doc, top, nodes: map, dirty: false });
    }
    return doms.get(root);
  };
  const look = (key, i) => {
    const m = ids.get(String(key || ''));
    if (!m) throw fail(`agency_macro 「${macroName}」 fill[${i}]: 매크로에 요소 ${String(key || '(없음)').slice(0, 40)} 이 없다 — read(view='agency') 의 macro_contents 에 있는 el 을 준다(있는 el: ${[...ids.keys()].slice(0, 20).join(', ')})`);
    return m;
  };
  // [hwpx-cowork] 2026-12-30 creationId 가 붙기 전의 id('e_10' = cNvPr id)도 받는다 — GenOffice op 와 같게(matchesElementRef). 편집기에서 고친 덱은 같은 요소의 id 가 바뀌어 있다
  const alias = (key) => { if (!key || ids.has(String(key))) return key; const hit = [...ids].filter(([, x]) => !x.path.length && x.root?.anchor?.originalXml && transfer().matchesElementRef(x.root, String(key))); return hit.length === 1 ? hit[0][0] : key; };
  items = items.map((it) => (it.kind === 'el' ? { ...it, f: { ...it.f, el: alias(it.f.el) } } : it.el ? { ...it, el: alias(it.el) } : it));
  for (const it of items) {
    const i = it.i;
    if (it.kind === 'op') {
      if (it.el) look(it.el, i);
      // [hwpx-cowork] 2026-12-30 setText·setTableCell 로 채운 글도 채운 것이다 — 예전에는 서버가 바로 바꾼 것만 세어 영수증이 '미채움 예시 글'로 잘못 알렸다
      if (it.el && it.f.op === 'setText') touched.add(it.el);
      if (it.el && it.f.op === 'setTableCell') { touched.add(it.el); cellAt(it.el, it.f.row, it.f.col); }
      ops.push(it); continue;
    }
    if (it.kind === 'field') {
      // [hwpx-cowork] 2026-12-21 Q2(3-A) — delete_field: 요소(표 칸) 안 필드를 종류·차례로 골라 지운다(캐시 글째)
      const m = look(it.el, i);
      if (!m.root?.anchor?.originalXml) throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${it.el} 의 필드를 지울 수 없다`);
      const d = domOf(m.root); let node = d.nodes.get(it.el);
      if (!node) throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${it.el} 을 찾지 못했다`);
      if (it.cell) {
        const tr = directKids(nodes(node, 'tbl')[0] || node, 'tr')[it.cell.row];
        node = tr && directKids(tr, 'tc')[it.cell.col];
        if (!node) throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${it.el} 표 칸 (${it.cell.row}, ${it.cell.col}) 이 없다`);
      }
      const all = nodes(node, 'fld').filter((x) => x.namespaceURI === A_NS);
      const want = it.field ? it.field.toLowerCase() : null;
      const match = all.filter((x) => !want || String(x.getAttribute('type') || '').toLowerCase().startsWith(want));
      const pick = it.occurrence > 0 ? match.slice(it.occurrence - 1, it.occurrence) : match;
      if (!pick.length) throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${it.el} 에 ${want ? `종류 ${it.field} 인 ` : ''}필드${it.occurrence > 0 ? ` ${it.occurrence}번째` : ''}가 없다(이 요소의 필드: ${all.length ? all.map((x) => `${x.getAttribute('type') || '?'}「${clipText(directKids(x, 't')[0]?.textContent ?? '', 20)}」`).join(', ') : '없음'})`);
      for (const x of pick) x.parentNode.removeChild(x);
      d.dirty = true; touched.add(it.el); applied += pick.length;
      continue;
    }
    if (it.kind === 'partial') {
      const m = look(it.el, i);
      if (!m.root?.anchor?.originalXml) throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${it.el} 의 글을 바꿀 수 없다`);
      const d = domOf(m.root); let node = d.nodes.get(it.el);
      if (!node) throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${it.el} 을 찾지 못했다`);
      if (it.cell) {
        const tr = directKids(nodes(node, 'tbl')[0] || node, 'tr')[it.cell.row];
        node = tr && directKids(tr, 'tc')[it.cell.col];
        if (!node) throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${it.el} 표 칸 (${it.cell.row}, ${it.cell.col}) 이 없다`);
      }
      const k0 = kept.n;
      const n = replaceInNode(node, it.find, it.with, Number.isInteger(it.occurrence) && it.occurrence > 0 ? it.occurrence : 1, { n: 0 }, kept);
      keptAt(it.el, k0);
      if (!n) throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${it.el} 에 찾는 글 「${clipText(it.find, 40)}」 이 없다(그 요소의 글: 「${clipText(nodeText(node), 80)}」)`);
      d.dirty = true; touched.add(it.el); applied++;
      continue;
    }
    const f = it.f, key = String(f.el || '');
    const m = look(key, i);
    // [hwpx-cowork 2026-12-05] 글(text·paragraphs)은 글 상자에만, cells 는 표에만 — 표·묶음·그림에 text 를 주면 그 개체 안에
    // 규격 밖 p:txBody 가 생겨 글이 보이지 않은 채 '채움'으로 세어졌다(점검 실측). 오류로 돌려 AI 가 바로잡게 한다.
    if (f.delete !== true) {
      if (Array.isArray(f.cells) && m.type !== 'table') throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${key} 은 표가 아니다(${m.type}) — cells 는 표 요소에만 준다`);
      if (!Array.isArray(f.cells) && !['text', 'shape'].includes(m.type))
        throw fail(`agency_macro 「${macroName}」 fill[${i}]: ${key} 은 ${m.type === 'table' ? '표다 — 표는 {el, cells:[{row,col,text}]} 로 칸마다 준다' : m.type === 'group' ? '묶음이다 — macro_contents 의 children 에 있는 글 요소 el 로 준다' : `글을 넣을 수 없는 요소다(${m.type}) — 쓰지 않으면 delete:true`}`);
    }
    touched.add(key);
    if (Array.isArray(f.cells)) for (const c of f.cells) cellAt(key, c?.row, c?.col);
    const hasRich = Array.isArray(f.paragraphs) && !isSimpleParagraphs(f.paragraphs);
    const hasRichCells = Array.isArray(f.cells) && f.cells.some(c => Array.isArray(c?.paragraphs) && !isSimpleParagraphs(c.paragraphs));
    const canDirect = f.delete === true
      || (Array.isArray(f.cells) ? (m.path.length > 0 || !hasRichCells) : (m.path.length >= 2 || !hasRich));
    if (!canDirect || !m.root?.anchor?.originalXml) { remaining.push(f); continue; }
    if (f.delete === true) deleted.add(key);
    if (f.delete === true && m.path.length === 0) { if (!deletedRoots.has(m.root)) removed.push(m.root.anchor.originalXml); deletedRoots.add(m.root); applied++; continue; }
    if (deletedRoots.has(m.root)) continue;
    const d = domOf(m.root), node = d.nodes.get(key);
    if (!node) { remaining.push(f); continue; }
    if (f.delete === true) {
      removed.push(serialize(node));
      node.parentNode?.removeChild(node);
      applied++; d.dirty = true;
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
        if (sameText(tx, extractLines(c))) { same++; applied++; continue; }
        if (!tx) { tx = d.doc.createElementNS(A_NS, 'a:txBody'); tx.appendChild(d.doc.createElementNS(A_NS, 'a:bodyPr')); tx.appendChild(d.doc.createElementNS(A_NS, 'a:lstStyle')); tc.insertBefore(tx, directKids(tc, 'tcPr')[0] || directKids(tc, 'extLst')[0] || null); }
        const k0 = kept.n;
        replaceTxBodyLines(tx, extractLines(c), kept);
        keptAt(key, k0);
        applied++;
      }
      d.dirty = true;
    } else {
      // 글은 p:sp 에만(선 p:cxnSp·그림·표 틀에는 p:txBody 가 들어갈 수 없다)
      if (node.localName !== 'sp') throw fail(`agency_macro 「${macroName}」: ${f.el} 에는 글을 넣을 수 없다(${node.localName}) — 쓰지 않으면 delete:true`);
      if (sameText(directKids(node, 'txBody')[0], extractLines(f))) { same++; applied++; continue; }
      const k0 = kept.n;
      replaceTxBodyLines(ensureTxBody(node), extractLines(f), kept);
      keptAt(key, k0);
      applied++; d.dirty = true;
    }
  }
  // 글 바꾸기 — 넣은 요소를 차례대로(묶음은 안 요소로). occurrence 는 범위 전체 차례(state.counters — 슬라이드를 넘어 센다)
  for (const fi of finds) {
    const counter = state?.counters?.get(fi.i) || { n: 0, done: 0, total: 0 };
    state?.counters?.set(fi.i, counter);
    const leaves = [...ids].filter(([, m]) => m.type !== 'group' && !deletedRoots.has(m.root) && m.root?.anchor?.originalXml);
    for (const [key, m] of leaves) { const node = domOf(m.root).nodes.get(key); if (node?.parentNode) counter.total += countIn(node, fi.find); }
    if (!fi.all && counter.done) continue;
    for (const [key, m] of leaves) {
      const d = domOf(m.root), node = d.nodes.get(key);
      if (!node || !node.parentNode) continue;
      const k0 = kept.n;
      const n = replaceInNode(node, fi.find, fi.with, fi.all ? 0 : (Number.isInteger(fi.occurrence) && fi.occurrence > 0 ? fi.occurrence : 1), counter, kept);
      keptAt(key, k0);
      if (n) { d.dirty = true; touched.add(key); applied += n; counter.done += n; if (!fi.all) break; }
    }
  }
  // 글 바꾸기로 바뀐 표 칸 — 지금 글이 예시와 다르면 채운 칸
  for (const key of touched) {
    const m = ids.get(key); const node = m?.origCells && doms.get(m.root)?.nodes.get(key); if (!node) continue;
    directKids(nodes(node, 'tbl')[0] || node, 'tr').forEach((tr, r) => directKids(tr, 'tc').forEach((tc, c) => { if (nodeText(tc).replace(/\s+/g, '') !== (m.origCells[r]?.[c] ?? '').replace(/\s+/g, '')) cellAt(key, r, c); }));
  }
  if (deletedRoots.size) {
    slideObj.elements = slideObj.elements.filter(e => !deletedRoots.has(e));
    slideObj.structureDirty = true;
  }
  for (const [rootEl, d] of doms) {
    if (!d.dirty || deletedRoots.has(rootEl)) continue;
    // wrapper(<p:sld xmlns:a=…>) 채로 직렬화한 뒤 껍질을 벗겨 <a:p> 마다 중복 xmlns:a 속성이 붙지 않게 한다
    const wrapped = serialize(d.doc);
    const bodyStart = wrapped.indexOf('>') + 1;
    const bodyEnd = wrapped.lastIndexOf(closeWrap);
    rootEl.anchor.originalXml = bodyStart > 0 && bodyEnd >= bodyStart ? wrapped.slice(bodyStart, bodyEnd) : serialize(d.top);
    slideObj.structureDirty = true;
  }
  const notes = same ? [`「${macroName}」 fill 의 ${same}곳은 예시 글과 같아 그대로 두었다`] : [];
  if (kept.n) notes.push(fieldKeptNote(kept.n, [...kept.where]));
  if (kept.plain) notes.push(plainNote(kept.plain, [...kept.plainWhere]));
  return { applied, remaining, ops, deletedRoots, touched, cells, deleted, removed, notes };
}
/** [hwpx-cowork] 2026-12-21 Q2(3-A) — 글 끝에 남긴 필드 알림(영수증·fill_notes). 범위 넣기는 이 꼴을 슬라이드마다 더한다(FIELD_KEPT) */
const fieldKeptNote = (n, where) => `필드 ${n}개를 글 끝에 남겼다(${where.slice(0, 8).join(', ')}${where.length > 8 ? ' 외' : ''}) — 새 글에 그 필드(쪽 번호·날짜 a:fld)의 글이 없었다. 필드는 글을 바꿔도 남는다 — 지우려면 {op:'delete_field', at, field?}`;
const plainNote = (n, where) => `강조가 새 글의 어디인지 분명하지 않은 문단 ${n}개는 그 문단에서 가장 많은 글자의 모양 하나로 두었다(${where.slice(0, 8).join(', ')}${where.length > 8 ? ' 외' : ''}) — 강조할 낱말이 있으면 그 요소를 setText 의 paragraphs[].runs 로 낸다`;
const PLAIN_KEPT = /^강조가 새 글의 어디인지 분명하지 않은 문단 (\d+)개는 [^(]*\(([^)]*)\)/;
const FIELD_KEPT = /^필드 (\d+)개를 글 끝에 남겼다\(([^)]*)\)/;
/** 범위 전체 글 바꾸기의 끝맺음 — 못 찾은 find 는 오류, 첫 곳만 바꾼 find 의 남은 곳 수는 notes(HWPX fill_notes 와 같은 뜻) */
export function finishFinds(finds, state, name) {
  const notes = [];
  for (const fi of finds) {
    const c = state.counters.get(fi.i) || { n: 0, done: 0, total: 0 };
    if (!c.done) throw fail(`「${name}」 fill[${fi.i}]: 찾는 글 「${clipText(fi.find, 40)}」 이 넣은 범위에 없다 — 예시의 글을 그대로(read(view='agency'|'frame') 가 보인 글) find 에 준다`);
    const left = c.total - c.done;
    if (!fi.all && left > 0) notes.push(`fill[${fi.i}] 「${clipText(fi.find, 30)}」 은 ${left}곳 더 있다 — 첫 곳만 바꿨다(occurrence 로 고르거나 replace_all 로 모두 바꾼다)`);
  }
  return notes;
}

/**
 * [hwpx-cowork] 2026-12-30 setChart op 들이 가리키는 그래프(고치기 전 파일 기준) — 부품 자리·대체 텍스트·GenOffice 가 읽은 값(office-objects.mjs keepPptxCharts 가 쓴다).
 * 못 찾은 것(없는 요소·그래프 아님·GenOffice 가 거절할 것)은 null
 */
export async function resolvePptxCharts(bytes, ops) {
  const t = transfer(), opened = await t.openPptx(bytes), slides = opened.deck.slides;
  const partOf = (slide, target) => (target.startsWith('/') ? posix.normalize(target.slice(1)) : posix.normalize(posix.join(posix.dirname(slide.path), target)));
  const usersOf = (part, own) => slides.filter((s) => s !== own && [...opened.archive.readRels(s.path).values()].some((r) => r.targetMode !== 'External' && /\/chart$/.test(r.type) && partOf(s, r.target) === part)).map((s) => t.slideDurableId(s));
  return ops.map((o) => {
    const ref = o?.target?.slide, slide = typeof ref === 'string' ? slides.find((s) => t.slideDurableId(s) === ref) : slides[ref];
    const el = slide?.elements.find((e) => t.matchesElementRef(e, String(o.target?.el ?? '')));
    const rId = el?.type === 'chart' && o.patch && typeof o.patch === 'object' ? /r:id=["']([^"']+)["']/.exec(el.anchor.originalXml)?.[1] : null;
    const rel = rId && opened.archive.readRels(slide.path).get(rId); if (!rel || rel.targetMode === 'External') return null;
    const chartPath = partOf(slide, rel.target);
    const descr = xml(Buffer.from(`<x xmlns:p="p" xmlns:a="a" xmlns:r="r" xmlns:a16="a16" xmlns:c="c">${/<p:cNvPr\b[^>]*?>/.exec(el.anchor.originalXml)?.[0].replace(/\/?>$/, '/>') || ''}</x>`)).documentElement.firstChild?.getAttribute?.('descr') || '';
    return { patch: o.patch, slidePath: slide.path, rId, chartPath, shared: usersOf(chartPath, slide), descr, model: el.chart };
  });
}

const OWNED_PART = /^ppt\/(?:charts|embeddings|media|drawings|diagrams|ink)\//, BY_ID = /\/(?:chart|chartEx|image|oleObject|package|audio|video|media|diagram\w+)$/;
/**
 * [hwpx-cowork] 2026-12-30 장에서 지운 요소만 쓰던 관계와 그래프·엑셀·그림을 패키지에서 뺀다 — 예시 장을 넣으며 fill 의 deleteElement 로 그래프를 지우면 화면에서는 사라져도
 * 그 장의 관계가 남아 그래프 XML 과 엑셀(예시의 수치)이 결과 파일로 새어 나갔다. removed = 지운 요소의 XML 들(null 이면 이 장의 쓰지 않는 관계 모두 — 예시 장의 다른 요소를 걷고 새로 붙인 장).
 * 다른 장이 같은 부품을 쓰면 남긴다
 */
function dropElementParts(opened, slide, removed) {
  const { archive } = opened; const values = (x) => new Set([...x.matchAll(/\s[\w:.-]+="([^"]*)"/g)].map((m) => m[1]));
  const live = values([slide.bodyPrefix || '', ...slide.elements.map((e) => e.anchor?.originalXml || ''), slide.bodySuffix || ''].join('')); const gone = removed && values(removed.join(''));
  const rels = archive.readRels(slide.path); const drop = [...rels.values()].filter((r) => BY_ID.test(r.type) && !live.has(r.id) && (!gone || gone.has(r.id))); if (!drop.length) return;
  const resolvePart = (from, target) => (target.startsWith('/') ? posix.normalize(target.slice(1)) : posix.normalize(posix.join(posix.dirname(from), target)));
  const write = (part, text) => archive.entries.set(part, Buffer.from(text, 'utf8')); const rp = relPart(slide.path); const ids = new Set(drop.map((r) => r.id));
  write(rp, archive.readText(rp).replace(/<Relationship\b[^>]*?(?:\/>|>\s*<\/Relationship>)/g, (tag) => (ids.has(/\bId="([^"]*)"/.exec(tag)?.[1]) ? '' : tag)));
  const users = new Map(), uses = new Map();
  for (const name of archive.entries.keys()) {
    const m = /^(.*?)_rels\/([^/]*)\.rels$/.exec(name); if (!m) continue; const part = m[1] + m[2];
    const to = [...archive.readRels(part).values()].filter((r) => r.targetMode !== 'External').map((r) => resolvePart(part, r.target)); uses.set(part, to);
    for (const x of to) { if (!users.has(x)) users.set(x, new Set()); users.get(x).add(part); }
  }
  const todo = drop.filter((r) => r.targetMode !== 'External').map((r) => resolvePart(slide.path, r.target)), out = new Set();
  while (todo.length) {
    const part = todo.pop(); if (out.has(part) || !OWNED_PART.test(part) || !archive.entries.has(part) || users.get(part)?.size) continue;
    out.add(part); archive.entries.delete(part); archive.entries.delete(relPart(part));
    for (const x of uses.get(part) || []) { users.get(x)?.delete(part); todo.push(x); }
  }
  if (out.size) write('[Content_Types].xml', archive.readText('[Content_Types].xml').replace(/<Override\b[^>]*?(?:\/>|>\s*<\/Override>)/g, (tag) => (out.has(/\bPartName="\/?([^"]*)"/.exec(tag)?.[1]) ? '' : tag)));
}

export async function openPptxDeck(bytes) { return transfer().openPptx(bytes); }
/** op 의 target 이 가리키는 표의 줄들(표가 아니거나 찾지 못하면 null) */
export function pptxTableRows(opened, target) {
  const t = transfer(); const at = target?.slide; const slide = Number.isInteger(at) ? opened.deck.slides[at] : opened.deck.slides.find((s) => t.slideDurableId(s) === at);
  const el = slide?.elements.find((e) => t.matchesElementRef(e, String(target?.el ?? ''))); return el?.type === 'table' ? el.rows : null;
}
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
      // [2026-12-16] EMU 는 정수만 — 예시와 문서의 장 크기가 조금 다르면 비율로 늘린 틀의 남은 자리(rx·ry)가 0.5 같은 소수가 되어
      // 그 값이 그대로 <a:off x="559630.5…"> 로 들어가 PowerPoint 가 파일을 열지 못했다(UNIST 평가 skill 의 요소 매크로를 같은 장에 다시 넣었을 때)
      const dx = sign * Math.floor(Math.max(0, Math.min(k * step, rx))), dy = sign * Math.floor(Math.max(0, Math.min(k * step, ry)));
      if (!dx && !dy) break;
      if (!clash(dx, dy)) return { dx, dy };
      if (Math.abs(dx) < k * step && Math.abs(dy) < k * step) break;   // 두 방향 모두 장 끝에 닿음
    }
  }
  return { dx: 0, dy: 0 };
}
// [hwpx-cowork 2026-12-16 사용자 지시 '매크로는 새 장에 들어가든 지금 현재 장에 들어가든 적절하게 설정하여 들어가게'] 넣을 자리 dest.place:
//  'auto'(빼면) — 슬라이드 매크로는 현재 장이 비었으면(새 PPT 의 빈 첫 장·글 없는 자리 표시자뿐) 그 장을 바꾸고, 아니면 다음 장에 · 요소 매크로는 현재 장에
//  'after' — 새 장으로(슬라이드 매크로 = 다음 장에 넣기, 요소 매크로 = 예시 장의 레이아웃·배경으로 새 장을 만들어 그 요소만)
//  'replace' — 슬라이드 매크로가 현재 장을 바꾼다(그 자리에 넣고 현재 장은 지움) · 'current' — 요소 매크로를 현재 장에(요소 매크로의 예전 동작)
export const MACRO_PLACES = ['auto', 'after', 'replace', 'current'];
// 빈 장 = 그림·표·차트·선이 없고, 모든 도형이 글 없는 자리 표시자(새 PPT 의 첫 장, 매크로·테마 적용만 한 장)
export function blankSlideXml(x) {
  const tree = String(x || '').match(/<p:spTree\b[\s\S]*<\/p:spTree>/)?.[0] || '';
  if (/<p:(?:pic|graphicFrame|cxnSp|grpSp|contentPart)\b/.test(tree.replace(/^<p:spTree\b[^>]*>/, ''))) return false;
  const shapes = tree.match(/<p:sp\b[\s\S]*?<\/p:sp>/g) || [];
  return shapes.every((sp) => /<p:ph\b/.test(sp) && !/<a:t>[^<]*\S[^<]*<\/a:t>/.test(sp));
}
/** → { bytes?, slide, ids, shift, directFilled, remainingFill, unfilled, target, placement } */
export async function insertPptxMacroMapped(targetBytes, sourceBytes, spec, dest, { fill = null, openedSource = null, openedTarget = null, save = true, items = null, finds = [], state = null } = {}) {
  const t = transfer();
  const source = openedSource || await t.openPptx(sourceBytes);
  const target = openedTarget || await t.openPptx(targetBytes);
  const from = selection(source, spec), to = slideIndex(target.deck, dest?.slide);
  const receiver = dest?.el && selection(target, { slide: dest.slide, elements: [dest.el] }).elements[0];
  if (receiver && (receiver.type !== 'table' || from.elements.length !== 1 || from.elements[0].type !== 'table'))
    throw fail('이 서식을 입힐 표 하나를 선택해 주세요.');
  const srcSize = source.deck.size, dstSize = target.deck.size;
  const fx = dstSize && srcSize ? dstSize.cx / srcSize.cx : 1, fy = dstSize && srcSize ? dstSize.cy / srcSize.cy : 1;
  let pasted, placedSlide = to, placedSlideObj = null, shift = { dx: 0, dy: 0 }, placement = 'current';
  // place 를 주지 않으면 예전 동작(슬라이드 매크로 = 다음 새 장, 요소 매크로 = 현재 장) — 빈 첫 장을 뒤에 지우는 AI 호출이 매크로 장을 지우지 않게.
  // '알맞게'(auto)는 웹 단추처럼 place:'auto' 를 줄 때만
  const place = dest?.place == null || dest.place === '' ? (spec.elements ? 'current' : 'after') : dest.place;
  if (!MACRO_PLACES.includes(place)) throw fail(`넣을 자리 place 는 ${MACRO_PLACES.join('·')} 중 하나다(받은 값 「${clipText(String(place), 20)}」)`);
  const ids = new Map();
  // 예시 장을 그대로 옮길 묶음(레이아웃·마스터 함께) — 장 크기가 다르면 비율로
  const slideBundle = () => {
    const bundle = t.copySlide(source, from.index);
    copyTableStyles(source, target, bundle.slideXml);
    bundle.slideXml = scalePartXml(bundle.slideXml, fx, fy);
    if (bundle.chain && (fx !== 1 || fy !== 1)) {
      for (const part of Object.keys(bundle.chain.parts)) if (/\/slide(?:Masters|Layouts)\/[^/]+\.xml$/.test(part))
        bundle.chain.parts[part] = Buffer.from(scalePartXml(Buffer.from(bundle.chain.parts[part], 'base64').toString(), fx, fy)).toString('base64');
    }
    return bundle;
  };
  if (spec.elements && !receiver && place === 'after') {
    // 요소 매크로를 새 장으로 — 예시 장 사본에서 매크로 요소 밖의 맨 위 요소를 걷는다(레이아웃·배경·자리 표시자 상속은 예시 그대로)
    const bundle = t.copySlide(source, from.index);
    const keep = new Set(from.elements);
    for (const el of from.slide.elements) {
      if (keep.has(el)) continue;
      const piece = el.anchor?.originalXml;
      if (!piece || bundle.slideXml.split(piece).length !== 2) throw fail(`요소 매크로를 새 장으로 넣지 못했습니다(예시 장의 다른 요소를 걷지 못함) — 현재 장에 넣으세요.`);
      bundle.slideXml = bundle.slideXml.replace(piece, '');
    }
    copyTableStyles(source, target, bundle.slideXml);
    bundle.slideXml = scalePartXml(bundle.slideXml, fx, fy);
    if (bundle.chain && (fx !== 1 || fy !== 1)) {
      for (const part of Object.keys(bundle.chain.parts)) if (/\/slide(?:Masters|Layouts)\/[^/]+\.xml$/.test(part))
        bundle.chain.parts[part] = Buffer.from(scalePartXml(Buffer.from(bundle.chain.parts[part], 'base64').toString(), fx, fy)).toString('base64');
    }
    pasted = t.pasteSlide(target, to, bundle, { keepSourceFormatting: true });
    if (pasted) {
      placedSlideObj = pasted; placement = 'new';
      placedSlide = target.deck.slides.indexOf(pasted); if (placedSlide < 0) placedSlide = to + 1;
      zipIds(t, from.slide.elements.filter((el) => keep.has(el)), pasted.elements || [], ids);
    }
  } else if (spec.elements) {
    if (place === 'replace') throw fail('요소 매크로는 현재 장을 바꾸지 않습니다 — 현재 장에(current) 또는 새 장으로(after) 넣으세요.');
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
    if (place === 'current') throw fail('슬라이드 매크로는 장 하나를 통째로 넣습니다 — 현재 장 바꾸기(replace) 또는 새 장으로(after)를 고르세요.');
    const replace = place === 'replace' || (place === 'auto' && blankSlideXml(target.archive.readText(target.deck.slides[to].path)));
    pasted = t.pasteSlide(target, to, slideBundle(), { keepSourceFormatting: true });
    if (pasted) {
      placedSlideObj = pasted; placement = 'after';
      // 현재 장 바꾸기 = 그 다음에 넣고 현재 장을 지운다(장 차례·나머지 장은 그대로)
      if (replace) {
        if (!t.deleteSlide(target, to)) throw fail('현재 장을 바꾸지 못했습니다(지울 수 없는 장)');
        placement = 'replace';
      }
      placedSlide = target.deck.slides.indexOf(pasted);
      if (placedSlide < 0) placedSlide = replace ? to : to + 1;
      zipIds(t, from.slide.elements, pasted.elements || [], ids);
    }
  }
  if (!pasted) throw fail('선택한 위치에 PPT 매크로를 넣지 못했습니다.');
  // [hwpx-cowork 2026-12-15] fill = HWPX 와 같은 꼴(fillItem) — 범위 넣기(insertPptxRangeMapped)는 슬라이드마다 나눈 항목·범위 전체 글 바꾸기를 준다
  let direct, fillNotes = [];
  if (items) direct = applyDirectFill(placedSlideObj, target.archive.readText(placedSlideObj.path), ids, null, spec.name || '', { items, finds, state });
  else if (fill) {
    if (!Array.isArray(fill)) throw fail(`agency_macro 「${spec.name || ''}」의 fill 은 배열이다`);
    const all = fill.map((f, i) => fillItem(f, i, spec.name || ''));
    const st = { counters: new Map() };
    direct = applyDirectFill(placedSlideObj, target.archive.readText(placedSlideObj.path), ids, null, spec.name || '', { items: all.filter((x) => x.kind !== 'find'), finds: all.filter((x) => x.kind === 'find'), state: st });
    fillNotes = finishFinds(all.filter((x) => x.kind === 'find'), st, spec.name || '');
  } else direct = { applied: 0, remaining: [], ops: [], deletedRoots: new Set(), touched: new Set(), cells: new Map(), notes: [] };
  fillNotes = [...(direct.notes || []), ...fillNotes];
  if (direct.removed?.length || placement === 'new') dropElementParts(target, placedSlideObj, placement === 'new' ? null : direct.removed);
  const unfilled = [];
  if (fill != null || items) {
    for (const [key, m] of ids) {
      if (direct.deletedRoots.has(m.root)) continue;
      if (direct.touched.has(key)) {
        // [hwpx-cowork 2026-12-05] 표는 칸 단위로 — 몇 칸만 채우고 남긴 예시 칸도 미채움으로 알린다(점검: 4칸 중 1칸만 채워도 경고 0)
        if (!m.origCells || direct.deleted?.has(key)) continue;
        const done = direct.cells.get(key) || new Set();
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
  return { bytes, slide: placedSlide, ids, shift, directFilled: direct.applied, remainingFill: direct.remaining, fillOps: direct.ops, fillNotes, unfilled, target, sourceSlide: t.slideDurableId(from.slide), placement };
}

// [hwpx-cowork 2026-12-15 사용자 지시 'PPT 기관 서식도 HWPX 와 같게'] 예시 범위 끼워 넣기 — HWPX insert_document {resource, from, to, fill} 와 같은 꼴.
// from·to = 예시 슬라이드 주소(s_n 또는 0부터 차례), after = 이 덱의 슬라이드(그 뒤에 넣는다 — 빼면 끝). 슬라이드마다 예시 서식(레이아웃·마스터) 그대로 옮기고
// fill 항목(fillItem 꼴)을 넣은 사본에 바로 반영한다. 여러 장이면 fill 의 주소에 슬라이드를 적는다('s_3/e_2'), 글 바꾸기 {find, with} 는 범위 전체에서 차례대로 센다
const slideRef = (v) => (Number.isInteger(v) ? v : /^\d+$/.test(String(v ?? '')) ? Number(v) : String(v ?? ''));
export async function insertPptxRangeMapped({ openedSource, openedTarget, from, to = null, after = null, fill = null, name = '예시 범위' }) {
  const t = transfer();
  if (from == null || from === '') throw fail(`insert_document: from(넣을 첫 예시 슬라이드 — s_n 또는 0부터 차례)이 없다`);
  const deck = openedSource.deck;
  const a = slideIndex(deck, slideRef(from)), b = to == null || to === '' ? a : slideIndex(deck, slideRef(to));
  if (b < a) throw fail(`insert_document: to(${to}) 가 from(${from}) 보다 앞이다(예시 차례 ${b} < ${a})`);
  if (b - a + 1 > 200) throw fail(`insert_document: 한 번에 넣는 예시 슬라이드는 200장까지다(${b - a + 1}장)`);
  if (fill != null && !Array.isArray(fill)) throw fail(`insert_document 의 fill 은 배열이다`);
  const all = (fill || []).map((f, i) => fillItem(f, i, name));
  const finds = all.filter((x) => x.kind === 'find');
  const ids = deck.slides.slice(a, b + 1).map((s) => t.slideDurableId(s));
  const per = new Map(ids.map((id) => [id, []]));
  for (const x of all) {
    if (x.kind === 'find') continue;
    if (CUSTOM_IN_FILL.has(x.f?.op)) throw fail(`「${name}」 fill[${x.i}]: ${x.f.op} 은 fill 안에서 쓸 수 없다 — 넣은 뒤에 따로 낸다`);
    let sid = x.slide;
    if (sid != null && /^\d+$/.test(sid)) sid = t.slideDurableId(deck.slides[Number(sid)] || {}) || sid;
    if (!sid) { if (ids.length === 1) sid = ids[0]; else throw fail(`「${name}」 fill[${x.i}]: 여러 장을 넣을 때는 주소에 예시 슬라이드를 적는다 — 'at':'${ids[0]}/e_…'(넣는 범위 ${ids[0]}~${ids.at(-1)})`); }
    if (!per.has(sid)) throw fail(`「${name}」 fill[${x.i}]: ${sid} 는 넣는 범위(${ids[0]}~${ids.at(-1)}) 밖이다`);
    per.get(sid).push(x);
  }
  const state = { counters: new Map() };
  const target = openedTarget.deck;
  let dest = after == null || after === '' || after === 'end' ? target.slides.length - 1 : slideIndex(target, slideRef(after));
  const placed = [];
  for (const sid of ids) {
    const one = await insertPptxMacroMapped(null, null, { slide: sid, name: `${name} ${sid}` }, { slide: dest }, { openedSource, openedTarget, save: false, items: per.get(sid), finds, state });
    dest = one.slide; placed.push(one);
  }
  const sameN = placed.reduce((s, p) => s + (p.fillNotes || []).reduce((k, x) => k + Number(/fill 의 (\d+)곳은 예시 글과 같아/.exec(x)?.[1] || 0), 0), 0);
  // 슬라이드마다 나온 같은 알림을 하나로(주소에 예시 슬라이드를 붙인다)
  const gather = (re) => { let n = 0; const where = []; for (const p of placed) for (const x of p.fillNotes || []) { const m = re.exec(x); if (m) { n += Number(m[1]); where.push(...m[2].split(', ').map((w) => w.replace(/ 외$/, '')).filter(Boolean).map((w) => `${p.sourceSlide}/${w}`)); } } return [n, where]; };
  const [keptN, keptWhere] = gather(FIELD_KEPT), [plainN, plainWhere] = gather(PLAIN_KEPT);
  const notes = [...(sameN ? [`「${name}」 fill 의 ${sameN}곳은 예시 글과 같아 그대로 두었다`] : []), ...(keptN ? [fieldKeptNote(keptN, keptWhere)] : []), ...(plainN ? [plainNote(plainN, plainWhere)] : []), ...finishFinds(finds, state, name)];
  return { placed, notes, first: placed[0].slide, count: placed.length, unfilled: placed.flatMap((p) => p.unfilled.map((u) => ({ ...u, el: `${p.sourceSlide}/${u.el}` }))) };
}
/** fill 안에서 쓸 수 없는 우리 op(넣기·학습 — 넣은 뒤에 따로) */
export const CUSTOM_IN_FILL = new Set(['applyTemplate', 'agency_macro', 'insert_document', 'skill_save', 'skill_update', 'skill_assign', 'merge']);

/**
 * 이 덱의 글 바꾸기(HWPX replace·replace_all 과 같은 꼴 — 글자 모양은 그 자리 run 의 것):
 *  {op:'replace', at:'s_3/e_2', with, find?, occurrence?, row?, col?} · {op:'replace_all', find, with, slide?}
 * → { changed, notes }
 */
export function replacePptxText(opened, op, idx = 0) {
  const t = transfer(), deck = opened.deck;
  const name = `ops[${idx}] ${op.op}`;
  const it = fillItem(op, idx, name);
  const mapOf = (s) => { const m = new Map(); zipIds(t, s.elements, s.elements, m, undefined, true); return m; };
  const notes = [];   // [hwpx-cowork] 2026-12-21 Q2 — applyDirectFill 의 글 끝에 남긴 필드 알림을 영수증으로
  const run = (s, items, finds, state) => {
    const r = applyDirectFill(s, opened.archive.readText(s.path), mapOf(s), null, name, { items, finds, state });
    if (r.remaining.length || r.ops.length) throw fail(`${name}: 이 요소의 글은 replace 로 바꿀 수 없다 — setText 로 낸다`);
    notes.push(...(r.notes || []).filter((x) => FIELD_KEPT.test(x) || PLAIN_KEPT.test(x)));   // 같은 글 알림(fill 꼴 글)은 예전처럼 싣지 않는다
    return r.applied;
  };
  if (it.kind === 'find') {
    const state = { counters: new Map() };
    const slides = op.slide == null ? deck.slides : [deck.slides[slideIndex(deck, slideRef(op.slide))]];
    let changed = 0;
    for (const s of slides) changed += run(s, [], [it], state);
    return { changed, notes: [...notes, ...finishFinds([it], state, name)] };
  }
  if (!it.slide) throw fail(`${name}: at 에 슬라이드를 적는다 — 's_3/e_2'`);
  const s = deck.slides[slideIndex(deck, slideRef(it.slide))];
  const changed = run(s, [it], [], { counters: new Map() });
  return { changed, notes };
}

// ── [hwpx-cowork 2026-12-15 사용자 지시 'PPT 기관 서식도 HWPX 와 같게'] 문서 틀(영역)·예시 답변·학습 초안 ──────────────────────────
// HWPX engine/agency/frame.js·draft.js 와 같은 뜻: 예시 덱(한 줄로 이어진 슬라이드)을 0수준 영역으로 자르고, 영역마다 '그대로 내면 예시가 다시
// 지어지는' insert_document 예시 답변(fill = 예시 글 그대로의 replace)을 만든다. 쓰는 AI 는 그 답변에서 시작해 글만 바꾼다.
const slidesCache = new Map();
const SLIDES_CACHE_MAX = 8;
/** 예시 요소 하나의 fill 예시(글 요소 = replace {at, with} · 표 = 칸마다 replace {at, row, col, with} · 묶음 = 안 요소). 키는 describeElement 와 같은 전위 차례 */
function fillOfElement(t, el, sid, counts, out, stat) {
  const key = allocKey(counts, t.elementDurableId(el) || el.id);
  if (el.type === 'table') {
    stat.tables++;
    (el.rows || []).forEach((row, r) => (row || []).forEach((c, k) => { const s = paraText(c?.text); if (s.trim()) out.push({ op: 'replace', at: `${sid}/${key}`, row: r, col: k, with: s }); }));
  } else if (el.type === 'group') {
    for (const c of el.children || []) fillOfElement(t, c, sid, counts, out, stat);
  } else if (el.type === 'picture') stat.pictures++;
  else if (['text', 'shape'].includes(el.type) && el.text) {
    const s = paraText(el.text);
    if (s.trim()) { out.push({ op: 'replace', at: `${sid}/${key}`, with: s }); if (!stat.title && /title|제목/i.test(String(el.name || ''))) stat.title = s; }
  }
}
/** 예시 덱의 슬라이드 얼개 → [{id, index, layout, title, texts, chars, tables, pictures, fill}] (sha 로 기억 — 고치지 않는다) */
export async function pptxExampleSlides(bytes, { sha = null } = {}) {
  if (sha && slidesCache.has(sha)) return slidesCache.get(sha);
  const t = transfer(); const opened = await t.openPptx(bytes);
  let theme = null;
  try { const th = opened.archive.listFiles?.().find?.((f) => /^ppt\/theme\/theme\d+\.xml$/.test(f)) || 'ppt/theme/theme1.xml'; const s = opened.archive.readText(th); if (s) theme = themeInfo(xml(Buffer.from(s))); } catch { theme = null; }
  const slides = opened.deck.slides.map((s, index) => {
    const id = t.slideDurableId(s);
    let layout = null;
    try { layout = (s.layoutPath && opened.archive.readText(s.layoutPath)?.match(/<p:cSld\b[^>]*\bname="([^"]*)"/)?.[1]) || null; } catch { layout = null; }
    const counts = new Map(); const fill = []; const stat = { tables: 0, pictures: 0, title: '' };
    for (const e of s.elements) fillOfElement(t, e, id, counts, fill, stat);
    const texts = fill.filter((f) => f.row == null);
    const title = clipText(String(stat.title || texts[0]?.with || '').split('\n')[0].trim(), 40);
    return { id, index, layout, title, texts: texts.length, chars: fill.reduce((n, f) => n + f.with.length, 0), tables: stat.tables, pictures: stat.pictures, fill };
  });
  const out = { slides, theme };
  if (sha) { slidesCache.set(sha, out); if (slidesCache.size > SLIDES_CACHE_MAX) slidesCache.delete(slidesCache.keys().next().value); }
  return out;
}
const TOC = /차례|목차|contents|agenda|index/i;
// [hwpx-cowork] 2026-12-30 닫는 장(감사·질의응답·연락처)의 글 — 줄 하나가 통째로 그 말일 때만('연구 질문'·'감사 결과' 같은 본문 제목은 아니다)
const CLOSING = /^[^\p{L}\p{N}]*(?:(?:경청해\s*주셔서\s*|들어\s*주셔서\s*|함께해\s*주셔서\s*)?(?:대단히\s*|정말\s*)?(?:감사(?:합니다|드립니다|의\s*말씀|의\s*글)|고맙습니다)|질의\s*(?:및|와|·|\/)?\s*응답|질문\s*(?:과|및|·)?\s*(?:답변|응답)|질문\s*(?:받겠습니다|있으(?:신가요|십니까))|q\s*(?:&|＆|and)\s*a|questions?|any\s+questions|thank\s*you(?:\s+very\s+much)?|thanks|end\s+of\s+(?:document|presentation)|(?:문의|연락)(?:처|\s*사항|\s*안내|\s*및\s*연락처)?|contact(?:\s+us)?)[^\p{L}\p{N}]*$/iu;
// 제목이 그 말일 때만 — 본문 장의 한 줄('문의처'·'질의응답')은 아니다. 감사 인사만은 제목이 행사 이름이어도 그 장의 주된 글이라 어느 줄이든 본다
const THANKS = /감사(?:합니다|드립니다|의)|고맙습니다|thank/i;
const closing = (s) => !s.tables && s.texts <= 8 && s.chars <= 240 && (CLOSING.test(s.title) || s.fill.some((f) => f.with.split('\n').some((x) => THANKS.test(x) && CLOSING.test(x))));
// [hwpx-cowork] 2026-12-30 질의응답 장 — 감사 인사가 함께 있으면 끝 장이다. 닫는 구간 안에서만 가른다(중간의 '질의응답' 장은 그대로)
const QNA = /^[^\p{L}\p{N}]*(?:질의|질문|q\s*(?:&|＆|and)\s*a|(?:any\s+)?questions)/iu;
const isQna = (s) => QNA.test(s.title) && CLOSING.test(s.title) && !s.fill.some((f) => THANKS.test(f.with));
/** 끝에 이어진 닫는 장이 시작하는 차례(없으면 n) — 맨 끝 장은 글이 거의 없어도 닫는 장으로 본다 */
function closingFrom(slides) {
  const n = slides.length; let i = n;
  while (i > 1 && (closing(slides[i - 1]) || (i === n && slides[i - 1].texts <= 2 && !slides[i - 1].tables))) i--;
  return i;
}
/** 슬라이드 하나의 갈래 어림(학습 초안·틀 없는 예전 묶음용 — AI 가 고친다). tail = closingFrom */
function slideKind(s, i, tail) {
  if (i === 0) return '표지';
  if (i <= 3 && i < tail && TOC.test(s.title)) return '차례';
  if (i >= tail) return isQna(s) ? '질의응답' : '끝 장';
  if (s.texts <= 2 && s.chars <= 60 && !s.tables && !s.pictures) return '간지';
  return '본문';
}
/** 영역 어림: 표지·차례·간지·질의응답·끝 장에서 새 영역, 본문 장(결론 포함 — 본문과 같은 틀이다)은 앞 간지·본문 영역에, 이어진 같은 닫는 장은 한 영역에 붙는다 */
export function guessPptxRegions(slides) {
  const out = [], tail = closingFrom(slides);
  slides.forEach((s, i) => {
    const kind = slideKind(s, i, tail);
    const last = out.at(-1);
    if ((kind === '본문' && last && ['간지', '본문'].includes(last.kind)) || (['질의응답', '끝 장'].includes(kind) && last?.kind === kind)) { last.count++; return; }
    out.push({ from: s.id, kind, name: kind === '간지' ? (s.title || '간지') : kind, count: 1 });
  });
  return out;
}
/**
 * 문서 틀 — regions(학습 때 AI 가 준 {from, to?, name, note?, optional?, varies?, repeat?}, 없으면 어림) → 영역마다 슬라이드 범위·제목·예시 답변 ops.
 * 예시 답변 = insert_document {resource, from, to, after:'end', fill: 예시 글 그대로의 replace} — 그대로 내고 모두 반영하면 예시가 다시 지어진다
 */
export function pptxFrame(ex, regions, { resource = 'pptx/example-1.pptx' } = {}) {
  const { slides } = ex;
  const at = new Map(slides.map((s) => [s.id, s.index]));
  const given = Array.isArray(regions) && regions.length;
  const regs = (given ? regions : guessPptxRegions(slides)).map((r) => ({ ...r, a: at.get(r.from) })).filter((r) => r.a != null).sort((x, y) => x.a - y.a);
  if (!regs.length || regs[0].a !== 0) regs.unshift({ from: slides[0]?.id, name: '앞부분', a: 0 });
  return { basis: given ? 'skill' : 'guess', slides: slides.length, regions: regs.map((r, k) => {
    const end = r.to && at.has(r.to) && at.get(r.to) >= r.a ? at.get(r.to) : (regs[k + 1]?.a ?? slides.length) - 1;
    const ss = slides.slice(r.a, end + 1);
    return { n: k + 1, name: r.name, from: ss[0].id, to: ss.at(-1).id, slides: ss.length,
      ...(r.note ? { note: r.note } : {}), ...(r.optional ? { optional: true } : {}), ...(r.varies ? { varies: true } : {}), ...(r.repeat ? { repeat: true } : {}),
      titles: ss.map((s) => s.title).filter(Boolean).slice(0, 8), layouts: [...new Set(ss.map((s) => s.layout).filter(Boolean))].slice(0, 6),
      ops: [{ op: 'insert_document', resource, from: ss[0].id, to: ss.at(-1).id, after: 'end', fill: ss.flatMap((s) => s.fill) }] };
  }) };
}
/**
 * [hwpx-cowork] 2026-12-30 학습 초안의 서식 이름 — 올린 파일 이름에서. 앞의 임시 해시('e37affdd- 2407 …' · UUID)를 떼고(20241201 같은 날짜는 둔다),
 * 글자가 남지 않거나 첨부 번호·임시 이름뿐이면 fallback 들 가운데 첫 이름(덱 제목 → '발표 서식')
 */
export function draftName(fileName, ...fallback) {
  const usable = (v) => /\p{L}{2}/u.test(v) && !/^(?:[ao]?[0-9a-f]{8,}|(?:attachment|upload|file|work|tmp|temp|document|presentation|example|untitled)[-_ ]?\d*)$/i.test(v);
  const strip = (v) => String(v || '').normalize('NFC').replace(/^\s*(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?!(?:19|20)\d{6})[0-9a-f]{8})(?=[-_\s])[-_\s]+/i, '').trim();
  const name = clipText([strip(fileName), ...fallback.map((x) => String(x || '').trim())].find(usable) || '발표', 30); return /서식$/.test(name) ? name : `${name} 서식`;
}
/** 학습 초안(read(view='skill_draft')) — 영역 어림 · 영역 첫 장 매크로 · 지침 초안(테마·레이아웃 — 예시 글은 싣지 않는다) · skill_save 인자 */
export function pptxSkillDraft(ex, { name = '' } = {}) {
  const { slides, theme } = ex;
  const regions = guessPptxRegions(slides);
  const at = new Map(slides.map((s) => [s.id, s]));
  const macros = []; const seen = new Set();
  for (const r of regions) { if (seen.has(r.kind)) continue; seen.add(r.kind); macros.push({ name: r.kind.endsWith('장') ? r.kind : `${r.kind} 장`, slide: r.from }); }
  const byKind = new Map();
  for (const r of regions) { const k = byKind.get(r.kind) || { layouts: new Set(), slides: 0, regions: 0 }; k.layouts.add(at.get(r.from)?.layout || '(이름 없음)'); k.slides += r.count; k.regions++; byKind.set(r.kind, k); }
  const tail = closingFrom(slides), body = slides.find((s, i) => slideKind(s, i, tail) === '본문');
  const lines = [
    theme && [theme.titleFont && `제목 글꼴 ${theme.titleFont}`, theme.bodyFont && `본문 글꼴 ${theme.bodyFont}`, theme.accents?.length && `강조색 ${theme.accents.join(' ')}`].filter(Boolean).join(' · '),
    ...[...byKind].map(([kind, k]) => `${kind}: 레이아웃 ${[...k.layouts].join(' · ')} · 예시 ${k.slides}장${k.regions > 1 ? `(영역 ${k.regions}곳)` : ''}`),
    body && `본문 장: 글 상자 ${body.texts}개${body.tables ? ` · 표 ${body.tables}개` : ''}${body.pictures ? ` · 그림 ${body.pictures}개` : ''}`,
  ].filter(Boolean);
  return {
    slides: slides.length,
    regions: regions.map((r) => ({ from: r.from, name: r.name, kind: r.kind, slides: r.count, title: at.get(r.from)?.title || '' })),
    skill_save: { op: 'skill_save', name: name || '기관 발표 서식', instructions: [...new Set(lines)].join('\n'), macros, frame: { regions: regions.map((r) => ({ from: r.from, name: r.kind === '간지' ? r.name : r.kind })) }, mask: [] },
  };
}

// ── [hwpx-cowork] 2026-12-30 읽기 결과 보태기 — GenOffice 의 slides_read·slides_audit 결과에 우리 층에서 더한다(엔진은 그대로) ──────────
const PX = 9525, RUNS_CHARS = 6000;
/** 요소 id → 덱 요소(묶음 안까지). 첫 것을 쓴다 */
function elementsById(t, elements, map = new Map()) {
  for (const e of elements || []) { const id = t.elementDurableId(e); if (id && !map.has(id)) map.set(id, e); if (e.type === 'group') elementsById(t, e.children, map); }
  return map;
}
/** 글 하나 → 색·굵기가 둘 이상인 문단만 [{p, runs:[{text, color?, bold?}]}] — setText 의 paragraphs[].runs 와 같은 꼴(글이 길면 앞부분만) */
function mixedRuns(body) {
  const out = [];
  (body?.paragraphs || []).forEach((para, p) => {
    const runs = []; const kinds = new Set();
    for (const r of para.runs || []) {
      if (!r.text) continue; const color = r.color || '', bold = !!r.bold; const last = runs.at(-1);
      if (r.text.trim()) kinds.add(`${color}|${bold}`); else if (last) { last.text += r.text; continue; }
      if (last && last.color === color && last.bold === bold) last.text += r.text; else runs.push({ text: r.text, color, bold });
    }
    if (kinds.size > 1) out.push({ p, runs: runs.map((r) => ({ text: clipText(r.text, 60), ...(r.color ? { color: r.color } : {}), ...(r.bold ? { bold: true } : {}) })) });
  });
  return out;
}
/** read(view='full') — 한 문단에 색·굵기가 섞인 글만 runs 를 단다(표는 칸마다 row·col). 모두 RUNS_CHARS 자까지, 넘으면 몇 요소가 빠졌는지 */
function addRuns(t, opened, detail, maxChars) {
  let room = Math.min(RUNS_CHARS, maxChars > 0 ? maxChars : RUNS_CHARS), omitted = 0;
  const walk = (els, map) => {
    for (const x of els || []) {
      if (x.children) { walk(x.children, map); continue; }
      const el = map.get(x.id); if (!el) continue;
      const runs = el.type === 'table' ? (el.rows || []).flatMap((row, r) => (row || []).flatMap((c, k) => mixedRuns(c?.text).map((m) => ({ row: r, col: k, ...m })))) : mixedRuns(el.text); if (!runs.length) continue;
      const size = JSON.stringify(runs).length; if (size > room) { omitted++; continue; } room -= size; x.runs = runs;
    }
  };
  for (const page of detail.pages || []) { const slide = opened.deck.slides[page.index]; if (slide) walk(page.elements, elementsById(t, slide.elements)); }
  if (omitted) detail.runs_omitted = `색·굵기가 섞인 요소 ${omitted}개의 토막(runs)은 길어서 뺐다 — slide=<0부터 차례> 로 한 장씩 읽는다`;
}
/**
 * 가운데 맞춤 글이 상자보다 넓은 지적의 크기를 바로잡는다 — GenOffice 는 가장 긴 줄의 오른쪽 끝만 재므로(layout-audit.ts) 가운데 맞춤이면 넘친 폭의 절반만 센다.
 * 제안대로 44px 를 넓혀도 다시 절반의 절반(20px)이 남았다 → 넘친 폭을 양쪽으로 세고, 가운데를 지키며 그만큼 넓힌 상자를 제안한다. 슬라이드보다 넓어지면 줄일 글자 비율을 적는다
 */
function fixWidthOverflow(t, opened, detail) {
  const W = opened.deck.size.cx, SLACK = 4 * PX; const maps = new Map(); let touched = false;
  for (const f of detail.issues || []) {
    if (f.code !== 'text_overflow_width' || !(f.overflowPx > 0) || !f.box) continue; const slide = opened.deck.slides[f.slide]; if (!slide) continue;
    if (!maps.has(f.slide)) maps.set(f.slide, elementsById(t, slide.elements)); const el = maps.get(f.slide).get(f.el); if (!el?.text) continue;
    const shown = el.text.paragraphs.filter((p) => p.runs.some((r) => r.text.trim())); const center = el.text.anchorCtr || (shown.length > 0 && shown.every((p) => p.align === 'center'));   // 맞춤이 섞인 상자는 어느 줄이 넘쳤는지 모르므로 엔진의 값 그대로
    const over = f.overflowPx * (center ? 2 : 1), was = f.message; const at = { x: Math.round(f.box.x * PX), y: Math.round(f.box.y * PX), cx: Math.round(f.box.w * PX), cy: Math.round(f.box.h * PX) };
    if (center) {
      f.overflowPx = over; f.message = f.message.replace(/by \d+px/, `by ${over}px (${over / 2}px on each side, centered text)`);
      const cx = at.cx + over * PX + SLACK;
      if (cx > W) delete f.suggest; else { const box = { ...at, ...(f.suggest?.box || {}), x: Math.max(0, Math.min(W - cx, at.x - (cx - at.cx) / 2)), cx }; f.suggest = { op: 'setTransform', target: { slide: t.slideDurableId(slide), el: f.el }, ...(f.suggest || {}), box: { ...box, x: Math.round(box.x), cx: Math.round(cx) } }; }
    }
    if (!f.suggest) { const ins = el.text.insets || { l: 91440, r: 91440 }, inner = at.cx - ins.l - ins.r; if (inner > 0) f.message += ` — the slide is too narrow for a wider box; scale the font to ${Math.floor((inner / (inner + over * PX)) * 100)}% or less`; }
    if (f.message === was) continue; touched = true;
    for (const s of detail.slides || []) if (s.slide === f.slide) s.issues = (s.issues || []).map((x) => (x === was ? f.message : x));
  }
  return touched;
}
/** GenOffice 읽기 결과(env)에 우리 것을 더한다 — slides_read full 의 runs · slides_audit 의 폭. 덱을 못 열면 GenOffice 결과 그대로 */
export async function enrichPptxRead(tool, args, env, readBytes) {
  const d = env?.detail; const full = tool === 'slides_read' && args?.full && d?.pages?.length, wide = tool === 'slides_audit' && d?.issues?.some((f) => f.code === 'text_overflow_width'); if (!full && !wide) return env;
  try { const t = transfer(), opened = await t.openPptx(await readBytes()); if (full) addRuns(t, opened, d, Number(args.max_chars ?? args['max-chars']) || 0); else fixWidthOverflow(t, opened, d); } catch { /* 보태기만 — 읽기는 실패하지 않는다 */ }
  return env;
}
