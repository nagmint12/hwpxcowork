import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { posix, join, resolve } from 'node:path';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { readBounded, SKILL_ARCHIVE_LIMITS } from '../../server/skill-archive.js';
import { readTemplate, scalePartXml, TemplateError } from './pptx-template.mjs';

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
        if (!visited.has(dest) && source.file(dest)) { visited.add(dest); queue.push(dest); }
      }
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
    out.file(part, serialize(doc));
  }
  const ct = xml(await read('[Content_Types].xml'));
  for (const el of nodes(ct, 'Override')) if (!visited.has(el.getAttribute('PartName').slice(1))) el.parentNode.removeChild(el);
  out.file('[Content_Types].xml', serialize(ct));
  for (const entry of Object.values(out.files)) entry.date = new Date('2000-01-01T00:00:00Z');
  const copy = await out.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  if (copy.length > SKILL_ARCHIVE_LIMITS.entry) throw fail('학습한 예시 한 개는 8MB까지 저장할 수 있습니다.');
  const tpl = await readTemplate(copy);
  return { bytes: copy, info: { slides: [...tpl.pres.matchAll(/<p:sldId\b/g)].length,
    layouts: tpl.masters.flatMap(m => m.layouts.map(l => l.name || l.type || '레이아웃')), themes, masked } };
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
// [hwpx-cowork 2026-12-04] 매크로가 넣을 요소의 ID·종류·글 — AI 가 같은 edit 안에서 agency_macro 바로 뒤에 setText·setTableCell 로
// 새 내용을 채우게 한다(2026-12-04 실측: 이 목록이 없어 AI 가 예시 글을 그대로 둔 장만 넣고 끝냈다). 넣은 요소 ID 는 예시와 같다(e_*).
const clipText = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const paraText = (text) => (text?.paragraphs || []).map((p) => (p.runs || []).map((r) => r.text || '').join('')).join('\n');
function describeElement(t, el, group) {
  const out = { el: t.elementDurableId(el) || el.id, type: el.type, ...(group ? { group } : {}), ...(el.name ? { name: clipText(String(el.name), 60) } : {}) };
  if (el.type === 'table') {
    out.size = `${el.rows.length}x${el.rows[0]?.length || 0}`;
    out.cells = el.rows.slice(0, 6).map((row) => row.slice(0, 8).map((c) => clipText(paraText(c?.text), 40)));
  } else if (el.text) {
    const s = paraText(el.text).trim();
    if (s) out.text = clipText(s, 160);
  }
  if (el.type === 'group') out.children = (el.children || []).map((c) => describeElement(t, c, out.el)).filter((c) => c.text || c.cells || c.children?.length);
  return out;
}
export async function describePptxMacros(bundle) {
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
    out.push({ name: m.name, kind: m.elements ? 'elements' : 'slide', ...(layout ? { layout } : {}), ...(m.tableLook ? { tableLook: true } : {}),
      elements: pick.map((e) => describeElement(t, e)).filter((e) => e.text || e.cells || e.children?.length || e.type === 'picture') });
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
// [hwpx-cowork 2026-12-04] 예시 요소 ID → 넣은 뒤 요소 ID. 요소 매크로는 붙여 넣을 때 creationId 가 새로 생겨 ID 가 바뀐다(실측 e_55194c28 → e_b1d1899f) —
// AI 는 넣은 뒤 ID 를 미리 알 수 없으므로 agency_macro 의 fill(예시 ID 기준)을 서버가 이 표로 바꿔 채운다. 묶음 안 요소는 차례로 짝짓는다.
function zipIds(t, srcEls, dstEls, map, group, byOrder) {
  // 요소 매크로(byOrder) = 붙여 넣은 차례가 예시 차례와 같다(pasted.elementIds) — 일부만 새 ID 가 되므로 늘 차례로 짝짓는다(2026-12-04 실측).
  // 슬라이드 매크로 = 장째 옮겨 ID 가 그대로 — 같은 ID 끼리, 없으면 차례로
  const idOf = (e) => t.elementDurableId(e) || e.id;
  const byId = new Map(dstEls.filter(Boolean).map((d) => [idOf(d), d]));
  srcEls.forEach((s, i) => {
    const d = byOrder ? dstEls[i] : (s && byId.get(idOf(s))) || dstEls[i];
    if (!s || !d) return;
    const to = idOf(d);
    map.set(idOf(s), { el: to, ...(group ? { group } : {}) });
    if (s.type === 'group' && d.type === 'group') zipIds(t, s.children || [], d.children || [], map, to, byOrder);
  });
}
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
/** → { bytes, slide: 요소를 넣은(또는 새로 생긴) 장의 0부터 차례, ids: Map(예시 요소 ID → {el, group?}) } */
export async function insertPptxMacroMapped(targetBytes, sourceBytes, spec, dest) {
  const t = transfer(), source = await t.openPptx(sourceBytes), target = await t.openPptx(targetBytes);
  const from = selection(source, spec), to = slideIndex(target.deck, dest?.slide);
  const receiver = dest?.el && selection(target, { slide: dest.slide, elements: [dest.el] }).elements[0];
  if (receiver && (receiver.type !== 'table' || from.elements.length !== 1 || from.elements[0].type !== 'table'))
    throw fail('이 서식을 입힐 표 하나를 선택해 주세요.');
  const srcSize = source.deck.size, dstSize = target.deck.size;
  const fx = dstSize && srcSize ? dstSize.cx / srcSize.cx : 1, fy = dstSize && srcSize ? dstSize.cy / srcSize.cy : 1;
  let pasted, placedSlide = to, shift = { dx: 0, dy: 0 };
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
      const src = pasted.slide.elements.find(el => el.id === pasted.elementIds[0]);
      const dst = pasted.slide.elements.find(el => t.matchesElementRef(el, dest.el));
      restyleTable(pasted.slide, src, dst, target.archive.readText(pasted.slide.path));
      zipIds(t, from.elements, [dst], ids, undefined, true);
    } else if (pasted) {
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
      placedSlide = target.deck.slides.indexOf(pasted);
      if (placedSlide < 0) placedSlide = to + 1;
      zipIds(t, from.slide.elements, pasted.elements || [], ids);
    }
  }
  if (!pasted) throw fail('선택한 위치에 PPT 매크로를 넣지 못했습니다.');
  return { bytes: Buffer.from(await t.savePptx(target)), slide: placedSlide, ids, shift };
}
