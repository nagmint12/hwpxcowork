// OOXML 그림은 한 미디어 파일을 여러 위치에서 참조할 수 있다. 개체 조회와 교체는 사용된 위치의 관계를 따른다.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { validateImage } from '../../server/image-integrity.js';
import { imageForModel } from '../../server/image-convert.js';

const posix = path.posix;
const serializer = new XMLSerializer();
const children = (el, name) => Array.from(el?.getElementsByTagNameNS('*', name) || []);
const first = (el, name) => el?.getElementsByTagNameNS('*', name).item(0);
const attr = (el, name) => el?.getAttribute(name) || '';
const relAttribute = (el, name) => Array.from(el?.attributes || []).find((a) => a.localName === name && a.namespaceURI?.endsWith('/relationships'));
const relsPart = (part) => posix.join(posix.dirname(part), '_rels', posix.basename(part) + '.rels');
function targetPart(zip, part, target) {
  const name = posix.resolve('/', posix.dirname(part), target).slice(1);
  if (!name.includes('%') || zip.file(name)) return name;
  try { return decodeURI(name); } catch { return name; }
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const problem = (code, message) => Object.assign(new Error(message), { code });

async function xml(zip, part) {
  const entry = zip.file(part);
  if (!entry) return null;
  return new DOMParser().parseFromString(await entry.async('string'), 'application/xml');
}

async function relationships(zip, part) {
  const doc = await xml(zip, relsPart(part));
  const byId = new Map(children(doc, 'Relationship').map((r) => [attr(r, 'Id'), r]));
  return { doc, byId };
}

async function workbookSheets(zip) {
  const part = 'xl/workbook.xml';
  const doc = await xml(zip, part);
  const { byId } = await relationships(zip, part);
  const sheets = new Map();
  for (const sheet of children(doc, 'sheet')) {
    const rel = byId.get(relAttribute(sheet, 'id')?.value);
    if (rel && attr(rel, 'TargetMode') !== 'External') sheets.set(attr(sheet, 'name'), targetPart(zip, part, attr(rel, 'Target')));
  }
  return { sheets, byId };
}

async function sheetsOfDrawings(zip) {
  const out = new Map();
  const { sheets } = await workbookSheets(zip);
  for (const [name, part] of sheets) {
    const { byId } = await relationships(zip, part);
    for (const rel of byId.values()) {
      if (!attr(rel, 'Type').endsWith('/drawing') || attr(rel, 'TargetMode') === 'External') continue;
      const drawing = targetPart(zip, part, attr(rel, 'Target'));
      if (!out.has(drawing)) out.set(drawing, []);
      out.get(drawing).push(name);
    }
  }
  return out;
}

function drawingParts(zip, types, kind) {
  return children(types, 'Override').filter((entry) => {
    const type = attr(entry, 'ContentType');
    if (kind === 'docx') return /wordprocessingml\.(?:document\.main|header|footer|footnotes|endnotes)\+xml$/.test(type);
    return type === (kind === 'pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.slide+xml' : 'application/vnd.openxmlformats-officedocument.drawing+xml');
  }).map((entry) => targetPart(zip, '', attr(entry, 'PartName')));
}

function ancestor(node, names) {
  for (let n = node.parentNode; n; n = n.parentNode) if (names.includes(n.localName)) return n;
  return null;
}

function sheetAnchor(node) {
  const from = first(ancestor(node, ['twoCellAnchor', 'oneCellAnchor']), 'from');
  if (from) return { row: Number(first(from, 'row')?.textContent) + 1, column: Number(first(from, 'col')?.textContent) + 1 };
}

// 그림 번호는 해당 문서 판의 XML 파트 안에서 실제 사용된 순서다.
async function pictures(zip, kind) {
  const types = await xml(zip, '[Content_Types].xml');
  const sheets = kind === 'xlsx' ? await sheetsOfDrawings(zip) : null;
  const out = [];
  for (const part of drawingParts(zip, types, kind)) {
    const doc = await xml(zip, part);
    const rels = await relationships(zip, part);
    for (const [index, pic] of children(doc, 'pic').entries()) {
      const blip = first(first(pic, 'blipFill'), 'blip');
      const embed = relAttribute(blip, 'embed') || relAttribute(blip, 'link');
      const rel = rels.byId.get(embed?.value);
      if (!rel || !attr(rel, 'Type').endsWith('/image')) continue;
      const nv = first(pic, 'cNvPr');
      const id = part + '#picture-' + (index + 1);
      const info = { id, part, name: attr(nv, 'name'), description: attr(nv, 'descr') };
      if (kind === 'pptx') info.target = slideTarget(part, nv);
      if (sheets) { info.sheets = sheets.get(part) || []; info.anchor = sheetAnchor(pic); }
      if (kind === 'docx') {
        const label = first(ancestor(pic, ['inline', 'anchor']), 'docPr');
        info.name = attr(label, 'name') || info.name;
        info.description = attr(label, 'descr') || info.description;
      }
      out.push({ info, part, doc, rels, rel, blip, embed });
    }
  }
  return out;
}

function addElement(parent, name, fields) {
  const doc = parent.ownerDocument;
  const el = doc.createElementNS(parent.namespaceURI, parent.prefix ? parent.prefix + ':' + name : name);
  for (const [key, value] of Object.entries(fields)) el.setAttribute(key, value);
  parent.appendChild(el);
  return el;
}

export async function replaceOfficePicture(file, kind, picture, bytes) {
  const type = validateImage(bytes);
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  const p = (await pictures(zip, kind)).find((x) => x.info.id === picture);
  if (!p) throw problem('NO_PICTURE', '교체할 그림이 없습니다. read(view="pictures")에서 현재 그림 id를 확인하세요.');
  const mime = type.ext === 'jpg' ? 'image/jpeg' : type.mime;
  const prefix = kind === 'docx' ? 'word' : 'xl';
  // 고유한 새 내부 관계로 이 위치만 연결한다. 다른 위치와 관계·미디어를 공유하는 문서도 지원한다.
  const stem = prefix + '/media/cowork-' + digest(bytes);
  let media = stem + '.' + type.ext;
  for (let i = 1; zip.file(media) && !(await zip.file(media).async('nodebuffer')).equals(bytes); i++) media = stem + '-' + i + '.' + type.ext;
  zip.file(media, bytes);
  const types = await xml(zip, '[Content_Types].xml');
  if (!children(types, 'Override').some((e) => attr(e, 'PartName') === '/' + media)
      && !children(types, 'Default').some((e) => attr(e, 'Extension').toLowerCase() === type.ext && attr(e, 'ContentType') === mime)) {
    addElement(types.documentElement, 'Override', { PartName: '/' + media, ContentType: mime });
    zip.file('[Content_Types].xml', serializer.serializeToString(types));
  }
  let rid = 1;
  while (p.rels.byId.has('rId' + rid)) rid++;
  const id = 'rId' + rid;
  addElement(p.rels.doc.documentElement, 'Relationship', {
    Id: id, Type: attr(p.rel, 'Type'), Target: posix.relative(posix.dirname(p.part), media),
  });
  const ns = p.embed.namespaceURI;
  p.blip.removeAttributeNS(ns, 'link');
  p.blip.setAttributeNS(ns, p.embed.prefix + ':embed', id);
  // SVG 확장 그림이 있으면 Office가 기존 SVG를 우선 표시한다. 이 그림의 확장 참조만 정리한다.
  for (const svg of children(p.blip, 'svgBlip')) {
    const ext = svg.parentNode;
    if (ext.localName === 'ext') ext.parentNode.removeChild(ext);
    else ext.removeChild(svg);
  }
  zip.file(p.part, serializer.serializeToString(p.doc));
  zip.file(relsPart(p.part), serializer.serializeToString(p.rels.doc));
  await fs.writeFile(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return p.info;
}

function slideTarget(part, nv) {
  const number = /slide(\d+)\.xml$/.exec(part)?.[1];
  const guid = attr(first(nv, 'creationId'), 'id').match(/^\{?([\da-f]{8})-[\da-f-]+\}?$/i)?.[1];
  return { slide: 's_' + (number || part.replace(/[^a-z\d]/gi, '_')), el: 'e_' + (guid?.toLowerCase() || attr(nv, 'id')) };
}

async function chartLocations(zip, types, kind, readBlocks) {
  const locations = new Map();
  const bodyCharts = [];
  let simpleBody = true;
  const sheets = kind === 'xlsx' ? await sheetsOfDrawings(zip) : null;
  for (const part of drawingParts(zip, types, kind)) {
    const refs = children(await xml(zip, part), 'chart');
    if (!refs.length) continue;
    const rels = await relationships(zip, part);
    for (const ref of refs) {
      const rel = rels.byId.get(relAttribute(ref, 'id')?.value);
      if (!rel || attr(rel, 'TargetMode') === 'External' || !attr(rel, 'Type').endsWith('/chart')) continue;
      const chartPart = targetPart(zip, part, attr(rel, 'Target'));
      const location = { part };
      if (kind === 'pptx') {
        const nv = first(ancestor(ref, ['graphicFrame']), 'cNvPr');
        if (nv) Object.assign(location, { target: slideTarget(part, nv), name: attr(nv, 'name') });
      } else if (kind === 'xlsx') {
        location.sheets = sheets.get(part) || [];
        location.anchor = sheetAnchor(ref);
      } else {
        const p = ancestor(ref, ['p']);
        if (p?.parentNode?.localName === 'body' && children(p, 'chart').length === 1) bodyCharts.push(location);
        else if (ancestor(ref, ['body'])) simpleBody = false;
      }
      if (!locations.has(chartPart)) locations.set(chartPart, []);
      locations.get(chartPart).push(location);
    }
  }
  // Word의 위치 인자는 편집기 블록 번호다. 직접 본문 차트의 순서와 엔진이 노출한 차트가 대응할 때만 연결한다.
  if (simpleBody && bodyCharts.length && readBlocks) {
    const blocks = (await readBlocks()).filter((b) => b.kind === 'chart');
    if (blocks.length === bodyCharts.length) bodyCharts.forEach((loc, i) => { loc.blockIndex = blocks[i].index; });
  }
  return locations;
}

export async function readOfficeObjects(file, kind, view, id, { from = 0, maxRows = 100, readBlocks } = {}) {
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  if (view === 'pictures') {
    const all = await pictures(zip, kind);
    if (!id) return { pictures: all.map((p) => p.info) };
    const p = all.find((x) => x.info.id === id);
    if (!p) throw problem('NO_PICTURE', '현재 문서에 해당 그림이 없습니다.');
    if (attr(p.rel, 'TargetMode') === 'External') throw problem('NO_FILE', '문서에 포함된 그림 데이터가 없는 외부 연결입니다.');
    const asset = targetPart(zip, p.part, attr(p.rel, 'Target'));
    const entry = zip.file(asset);
    if (!entry) throw problem('NO_FILE', '문서에 그림 데이터가 없습니다.');
    const ext = posix.extname(asset).slice(1).toLowerCase();
    const image = imageForModel(await entry.async('nodebuffer'), 'image/' + (ext === 'jpg' ? 'jpeg' : ext));
    if (!image) throw problem('BAD_IMAGE', '이 형식의 그림은 미리 볼 수 없습니다.');
    return { picture: p.info, image: { type: 'image', mimeType: image.mime, data: image.bytes.toString('base64') } };
  }
  const types = await xml(zip, '[Content_Types].xml');
  const charts = [];
  const locations = await chartLocations(zip, types, kind, readBlocks);
  const start = Math.max(0, Math.trunc(Number(from)) || 0);
  const limit = Math.max(1, Math.min(1000, Math.trunc(Number(maxRows)) || 100));
  for (const e of children(types, 'Override')) {
    if (attr(e, 'ContentType') !== 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml') continue;
    const part = targetPart(zip, '', attr(e, 'PartName'));
    if (id && id !== part) continue;
    const chart = first(await xml(zip, part), 'chart');
    if (!chart) continue;
    const plot = first(chart, 'plotArea');
    const title = Array.from(chart.childNodes).find((n) => n.localName === 'title');
    const series = children(plot, 'ser').map((s) => {
      const cat = first(s, 'cat') || first(s, 'xVal'), val = first(s, 'val') || first(s, 'yVal');
      const categories = children(cat, 'pt'), values = children(val, 'pt');
      const page = (pts) => pts.slice(start, start + limit).map((p) => ({ index: Number(attr(p, 'idx')), value: first(p, 'v')?.textContent ?? '' }));
      return {
        index: Number(attr(first(s, 'idx'), 'val')), type: s.parentNode.localName,
        name: first(first(s, 'tx'), 'v')?.textContent || '', nameRef: first(first(s, 'tx'), 'f')?.textContent,
        categoriesRef: first(cat, 'f')?.textContent, valuesRef: first(val, 'f')?.textContent,
        categories: page(categories), values: page(values),
        ...(Math.max(categories.length, values.length) > start + limit ? { next_from: start + limit } : {}),
      };
    });
    charts.push({ part, locations: locations.get(part) || [], title: children(title, 't').map((t) => t.textContent).join('') || first(title, 'v')?.textContent || '', series });
  }
  if (id && !charts.length) throw problem('NO_CHART', '현재 문서에 해당 차트가 없습니다.');
  return { charts };
}

// XLSX의 차트는 원본 셀 참조와 표시용 캐시를 함께 가진다. sheet_apply가 바꾼 셀만 캐시에 전파한다.
function rangeOf(formula) {
  const m = /^(?:'((?:[^']|'')+)'|([^'![\]]+))!\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/i.exec(formula);
  if (!m) return null;
  const column = (letters) => Array.from(letters.toUpperCase()).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  const col = column(m[3]), row = Number(m[4]), lastCol = column(m[5] || m[3]), lastRow = Number(m[6] || m[4]);
  if ((col !== lastCol && row !== lastRow) || lastCol < col || lastRow < row || row < 1 || lastRow > 1048576 || lastCol > 16384) return null;
  return { sheet: (m[1]?.replace(/''/g, "'") || m[2]).toLowerCase(), col, row, lastCol, lastRow, length: lastCol - col + lastRow - row + 1 };
}

async function sheetReader(zip) {
  const { sheets: entries, byId } = await workbookSheets(zip);
  const parts = new Map([...entries].map(([name, part]) => [name.toLowerCase(), part]));
  const sheets = new Map();
  let shared;
  async function sharedStrings() {
    if (shared) return shared;
    const rel = [...byId.values()].find((r) => attr(r, 'Type').endsWith('/sharedStrings'));
    const strings = rel && await xml(zip, targetPart(zip, 'xl/workbook.xml', attr(rel, 'Target')));
    return shared = children(strings, 'si').map((si) => children(si, 't').map((t) => t.textContent).join(''));
  }
  return async (range) => {
    const part = parts.get(range.sheet);
    if (!part) return null;
    if (!sheets.has(part)) {
      const doc = await xml(zip, part);
      const cells = new Map();
      for (const c of children(first(doc, 'sheetData'), 'c')) {
        const address = attr(c, 'r');
        const m = /^([A-Z]+)(\d+)$/.exec(address);
        if (!m) continue;
        const type = attr(c, 't');
        let value = first(c, 'v')?.textContent;
        if (type === 's' && value != null) value = (shared || await sharedStrings())[Number(value)];
        if (type === 'inlineStr') value = children(first(c, 'is'), 't').map((t) => t.textContent).join('');
        if (type === 'e') value = null;
        const col = Array.from(m[1]).reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
        cells.set((Number(m[2]) - 1) * 16384 + col, { col, row: Number(m[2]), value });
      }
      sheets.set(part, cells);
    }
    const out = new Map();
    const cells = sheets.get(part);
    if (range.length < cells.size) {
      const start = (range.row - 1) * 16384 + range.col;
      const step = range.row === range.lastRow ? 1 : 16384;
      for (let i = 0; i < range.length; i++) {
        const v = cells.get(start + i * step)?.value;
        if (v != null) out.set(i, v);
      }
    } else {
      for (const { col, row, value } of cells.values()) {
        if (col >= range.col && col <= range.lastCol && row >= range.row && row <= range.lastRow && value != null) out.set(col - range.col + row - range.row, value);
      }
    }
    return out;
  };
}

function refreshCache(ref, before, after, count) {
  const numeric = ref.localName === 'numRef';
  const value = (map, i) => {
    const v = map.get(i);
    return v == null || (numeric && (v === '' || !Number.isFinite(Number(v)))) ? null : String(v);
  };
  const changed = [...new Set([...before.keys(), ...after.keys()])].filter((i) => value(before, i) !== value(after, i));
  if (!changed.length) return false;
  const name = numeric ? 'numCache' : 'strCache';
  const direct = (el, n) => Array.from(el.childNodes).find((x) => x.localName === n);
  const appendBeforeExt = (el, n, fields) => {
    const added = addElement(el, n, fields);
    const ext = direct(el, 'extLst');
    if (ext) el.insertBefore(added, ext);
    return added;
  };
  const existing = direct(ref, name);
  const cache = existing || appendBeforeExt(ref, name, {});
  const ext = direct(cache, 'extLst') || null;
  const pts = new Map(children(cache, 'pt').map((p) => [Number(attr(p, 'idx')), p]));
  let ptCount = direct(cache, 'ptCount');
  if (!ptCount) {
    ptCount = addElement(cache, 'ptCount', {});
    cache.insertBefore(ptCount, pts.values().next().value || ext);
  }
  ptCount.setAttribute('val', String(count));
  // 새 점만 알맞은 위치에 끼운다. 값만 바뀐 큰 차트에서 수천 개의 기존 점을 다시 배치하지 않는다.
  const indices = [...new Set([...pts.keys(), ...(existing ? changed : after.keys())])].sort((a, b) => b - a);
  const edits = existing ? new Set(changed) : after;
  let next = ext;
  for (const i of indices) {
    const point = pts.get(i);
    if (!edits.has(i)) { if (point) next = point; continue; }
    const v = value(after, i);
    if (v == null) { if (point) cache.removeChild(point); continue; }
    const target = point || addElement(cache, 'pt', { idx: String(i) });
    if (!point && target.nextSibling !== next) cache.insertBefore(target, next);
    (direct(target, 'v') || addElement(target, 'v', {})).textContent = v;
    next = target;
  }
  return true;
}

export async function refreshWorkbookCharts(input, output) {
  const zip = await JSZip.loadAsync(await fs.readFile(output));
  const parts = Object.keys(zip.files).filter((p) => /^xl\/charts\/[^/]+\.xml$/.test(p));
  if (!parts.length) return;
  let beforeCells, afterCells, touched = false;
  for (const part of parts) {
    const doc = await xml(zip, part);
    let changed = false;
    for (const ref of [...children(doc, 'numRef'), ...children(doc, 'strRef')]) {
      const range = rangeOf(first(ref, 'f')?.textContent || '');
      if (!range) continue;
      beforeCells ||= await sheetReader(await JSZip.loadAsync(input));
      afterCells ||= await sheetReader(zip);
      const before = await beforeCells(range), after = await afterCells(range);
      if (before && after && refreshCache(ref, before, after, range.length)) changed = true;
    }
    if (changed) { zip.file(part, serializer.serializeToString(doc)); touched = true; }
  }
  if (touched) await fs.writeFile(output, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

// GenOffice의 slides_read는 그림/차트의 본문 text를 주지 않는다. 같은 고정 ID의 실제 개체와 관계 대상 데이터로 충돌을 판정한다.
export async function pptxVisualFingerprints(file, pages, targets) {
  const map = new Map();
  const selected = pages.filter((p) => targets.some((t) => (t.slide === p.id || t.slide === String(p.index))
    && p.elements.some((e) => ['picture', 'chart'].includes(e.type) && (e.id === t.el || /^e_\d+$/.test(t.el)))));
  if (!selected.length) return map;
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  const hashes = new Map();
  async function partHash(part) {
    if (!hashes.has(part)) {
      const entry = zip.file(part);
      hashes.set(part, entry ? digest(await entry.async('nodebuffer')) : '');
    }
    return hashes.get(part);
  }
  for (const page of selected) {
    const part = 'ppt/slides/slide' + page.id.slice(2) + '.xml';
    const owner = await xml(zip, part);
    const rels = await relationships(zip, part);
    for (const el of [...children(owner, 'pic'), ...children(owner, 'graphicFrame')]) {
      const chart = first(el, 'chart');
      if (!chart && el.localName !== 'pic') continue;
      const nv = first(el, 'cNvPr');
      const guid = attr(first(nv, 'creationId'), 'id').replace(/[{}]/g, '').slice(0, 8).toLowerCase();
      const ids = ['e_' + attr(nv, 'id')];
      if (guid) ids.push('e_' + guid);
      if (!targets.some((t) => ids.includes(t.el))) continue;
      const hash = createHash('sha256').update(serializer.serializeToString(el));
      for (const n of [el, ...children(el, '*')]) {
        for (const a of Array.from(n.attributes || [])) {
          if (!a.namespaceURI?.endsWith('/relationships')) continue;
          const rel = rels.byId.get(a.value);
          if (!rel) continue;
          const target = attr(rel, 'Target');
          hash.update(target);
          if (attr(rel, 'TargetMode') === 'External') continue;
          const asset = targetPart(zip, part, target);
          hash.update(await partHash(asset));
          if (chart && attr(rel, 'Type').endsWith('/chart')) {
            for (const dep of (await relationships(zip, asset)).byId.values()) {
              if (attr(dep, 'TargetMode') !== 'External') hash.update(await partHash(targetPart(zip, asset, attr(dep, 'Target'))));
            }
          }
        }
      }
      const signature = hash.digest('hex');
      for (const slide of [page.id, page.index]) for (const id of ids) map.set(slide + '/' + id, signature);
    }
  }
  return map;
}

// ── [hwpx-cowork] 2026-12-30 PPTX setChart — 바꾸라고 한 것만 바꾼다 ─────────────────────────────────────────────────
// GenOffice 는 setChart 를 받으면 그래프 XML 을 새로 만들어(chart-insert.ts buildChartSpaceXml) 글자 크기·축·범례·값 이름표·숫자 꼴·계열 채움·간격·눈금선 모양을 버린다.
// 그래서 GenOffice 가 op 를 검사하고 쓴 뒤, 고치기 전 그래프 XML 에 patch 가 말한 것만 넣은 것으로 바꿔 놓는다(office-store.mjs — CLI·웹판·플러그인이 모두 거친다).
// 그래프 종류(kind)를 바꾸면 GenOffice 가 새로 만든 것을 그대로 쓴다. 값을 바꾸면 안에 든 엑셀도 같은 값·같은 숫자 꼴로 다시 만들고, 값을 바꾸지 않으면 원래 엑셀을 그대로 둔다
const C_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const A_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const kids = (el, name) => Array.from(el?.childNodes || []).filter((n) => n.nodeType === 1 && (name == null || n.localName === name));
const kid = (el, name) => kids(el, name)[0] || null;
const valOf = (el, name) => attr(kid(el, name), 'val');
const drop = (el) => el?.parentNode?.removeChild(el);
// 스키마 차례 — 새 자식은 이 차례에서 제 뒤에 올 첫 형제 앞에 넣는다
const ORDER = {
  chartSpace: ['date1904', 'lang', 'roundedCorners', 'AlternateContent', 'style', 'clrMapOvr', 'pivotSource', 'protection', 'chart', 'spPr', 'txPr', 'externalData', 'printSettings', 'userShapes', 'extLst'],
  chart: ['title', 'autoTitleDeleted', 'pivotFmts', 'view3D', 'floor', 'sideWall', 'backWall', 'plotArea', 'legend', 'plotVisOnly', 'dispBlanksAs', 'showDLblsOverMax', 'extLst'],
  axis: ['axId', 'scaling', 'delete', 'axPos', 'majorGridlines', 'minorGridlines', 'title', 'numFmt', 'majorTickMark', 'minorTickMark', 'tickLblPos', 'spPr', 'txPr', 'crossAx'],
  plot: ['barDir', 'grouping', 'varyColors', 'ser', 'dLbls', 'gapWidth', 'gapDepth', 'overlap', 'shape', 'serLines', 'dropLines', 'hiLowLines', 'upDownBars', 'marker', 'smooth', 'firstSliceAng', 'holeSize', 'axId', 'extLst'],
  ser: ['idx', 'order', 'tx', 'spPr', 'invertIfNegative', 'pictureOptions', 'marker', 'explosion', 'dPt', 'dLbls', 'trendline', 'errBars', 'cat', 'xVal', 'val', 'yVal', 'shape', 'smooth', 'bubbleSize', 'bubble3D', 'extLst'],
  dPt: ['idx', 'invertIfNegative', 'marker', 'bubble3D', 'explosion', 'spPr', 'pictureOptions', 'extLst'],
  spPr: ['xfrm', 'custGeom', 'prstGeom', 'noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill', 'ln', 'effectLst', 'effectDag', 'scene3d', 'sp3d', 'extLst'],
  ln: ['noFill', 'solidFill', 'gradFill', 'pattFill', 'prstDash', 'custDash', 'round', 'bevel', 'miter', 'headEnd', 'tailEnd', 'extLst'],
  legend: ['legendPos', 'legendEntry', 'layout', 'overlay', 'spPr', 'txPr', 'extLst'],
  title: ['tx', 'layout', 'overlay', 'spPr', 'txPr', 'extLst'],
  marker: ['symbol', 'size', 'spPr', 'extLst'],
  dLbls: ['dLbl', 'delete', 'numFmt', 'spPr', 'txPr', 'dLblPos', 'showLegendKey', 'showVal', 'showCatName', 'showSerName', 'showPercent', 'showBubbleSize', 'separator', 'showLeaderLines', 'leaderLines', 'extLst'],
};
function place(parent, node, order) {
  const at = order.indexOf(node.localName);
  const next = kids(parent).find((n) => order.indexOf(n.localName) > at) || null;
  return parent.insertBefore(node, next);
}
const cEl = (doc, name, attrs = {}) => { const p = doc.documentElement.prefix; const el = doc.createElementNS(C_NS, p ? `${p}:${name}` : name); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v)); return el; };
const aEl = (doc, name, attrs = {}) => { const el = doc.createElementNS(A_NS, `a:${name}`); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v)); return el; };
const withText = (el, s) => { el.appendChild(el.ownerDocument.createTextNode(String(s))); return el; };
const setVal = (parent, name, val, order) => { const el = kid(parent, name) || place(parent, cEl(parent.ownerDocument, name), order); el.setAttribute('val', String(val)); return el; };
const FILLS = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill'];
function solid(parent, color, order) {
  for (const n of kids(parent)) if (FILLS.includes(n.localName)) parent.removeChild(n);
  if (color == null) return;
  const fill = aEl(parent.ownerDocument, 'solidFill');
  fill.appendChild(aEl(parent.ownerDocument, 'srgbClr', { val: String(color).replace('#', '').slice(0, 6).toUpperCase() }));
  place(parent, fill, order);
}
const LINE_PLOTS = /^(?:line|line3D|scatter|radar|stock)Chart$/;
const PIE_PLOTS = /^(?:pie|pie3D|doughnut|ofPie)Chart$/;
const BAR_PLOTS = /^bar(?:3D)?Chart$/;
const VARY_PLOTS = /^(?:bar|bar3D|line|line3D|area|area3D|radar|scatter|bubble)Chart$/;
const isPlot = (n) => n.nodeType === 1 && /Chart$/.test(n.localName);
const colLetter = (i) => { let s = ''; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
const cacheOf = (el) => { const ref = kid(el, 'numRef') || kid(el, 'strRef'); return ref ? kid(ref, 'numCache') || kid(ref, 'strCache') : kid(el, 'numLit') || kid(el, 'strLit'); };
function pointsOf(cache) {
  const pts = kids(cache, 'pt').map((p) => [Number(attr(p, 'idx')), kid(p, 'v')?.textContent ?? '']);
  const n = Math.max(Number(valOf(cache, 'ptCount')) || 0, ...pts.map(([i]) => i + 1), 0);
  const out = new Array(Math.min(n, 1048576)).fill(null);
  for (const [i, v] of pts) if (i >= 0 && i < out.length) out[i] = v;
  return out;
}
const numeric = (v) => (v == null || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v));

/** GenOffice 가 읽는 차례(막대 → 영역 → 꺾은선 → 주식, 값이 든 계열만 — chart.ts parseChartXml)의 계열 요소. patch 의 계열 차례가 이것이다 */
function seriesInOrder(plotArea) {
  const rank = (p) => { const i = ['barChart', 'bar3DChart', 'areaChart', 'area3DChart', 'lineChart', 'line3DChart', 'stockChart'].indexOf(p.localName); return i < 0 ? 9 : Math.floor(i / 2); };
  const plots = kids(plotArea).filter(isPlot).map((p, i) => ({ p, i })).sort((a, b) => rank(a.p) - rank(b.p) || a.i - b.i).map((x) => x.p);
  return { plots, sers: plots.flatMap((p) => kids(p, 'ser').filter((s) => pointsOf(cacheOf(kid(s, 'val') || kid(s, 'yVal'))).length)) };
}
/** 지금 그래프의 종류를 setChart 의 kind 이름으로(GenOffice editChartElement 의 derivedKind 와 같게) */
export function chartKindOf(m) {
  if (m.kind === 'bar') return m.series.some((s) => s.plotKind === 'line') ? 'comboBarLine' : m.grouping === 'percentStacked' ? 'barPercentStacked' : m.grouping === 'stacked' ? 'barStacked' : m.pseudo3D ? 'bar3D' : 'bar';
  if (m.kind === 'pie') return (m.holePct ?? 0) > 0 ? 'doughnut' : m.pseudo3D ? 'pie3D' : 'pie';
  return m.kind;
}

/** 제목(그래프·축)의 글만 바꾼다 — 글자 모양은 있던 첫 run·문단 기본 모양. 글이 비면 지운다 */
function setTitle(owner, text, order, vertical = false) {
  const doc = owner.ownerDocument;
  let title = kid(owner, 'title');
  if (!text) { drop(title); return; }
  if (!title) { title = place(owner, cEl(doc, 'title'), order); title.appendChild(cEl(doc, 'overlay', { val: 0 })); }
  const tx = kid(title, 'tx') || place(title, cEl(doc, 'tx'), ORDER.title);
  let rich = kid(tx, 'rich');
  if (!rich) {
    for (const n of kids(tx)) tx.removeChild(n);
    rich = tx.appendChild(cEl(doc, 'rich'));
    const from = kid(title, 'txPr');   // 자동 제목·칸에 이은 제목의 모양은 txPr 에 있다
    if (from) { for (const n of kids(from)) rich.appendChild(n.cloneNode(true)); drop(from); }
    if (!kid(rich, 'bodyPr')) rich.insertBefore(aEl(doc, 'bodyPr', vertical ? { rot: '-5400000', vert: 'horz' } : {}), rich.firstChild);
    if (!kid(rich, 'lstStyle')) rich.insertBefore(aEl(doc, 'lstStyle'), kid(rich, 'bodyPr').nextSibling);
  }
  const paras = kids(rich, 'p');
  const proto = paras.find((p) => kid(p, 'r')) || paras[0] || aEl(doc, 'p');
  const lines = String(text).split('\n').map((line) => {
    const p = proto.cloneNode(true); const rPr = kid(kid(p, 'r'), 'rPr') || kid(p, 'endParaRPr');
    const r = aEl(doc, 'r');
    if (rPr) { const own = aEl(doc, 'rPr'); for (const a of Array.from(rPr.attributes)) own.setAttribute(a.name, a.value); for (const n of kids(rPr)) own.appendChild(n.cloneNode(true)); r.appendChild(own); }
    r.appendChild(withText(aEl(doc, 't'), line));
    const end = kid(p, 'endParaRPr');
    for (const n of kids(p)) if (!['pPr', 'endParaRPr'].includes(n.localName)) p.removeChild(n);
    p.insertBefore(r, end);
    return p;
  });
  for (const p of paras) rich.removeChild(p);
  for (const p of lines) rich.appendChild(p);
}
const SHOWS = ['showLegendKey', 'showVal', 'showCatName', 'showSerName', 'showPercent', 'showBubbleSize'];
const labelsOn = (d) => !!d && valOf(d, 'delete') !== '1' && ['showVal', 'showCatName', 'showSerName', 'showPercent'].some((k) => valOf(d, k) === '1');
/** 값 이름표 켜기·끄기 — 있던 이름표의 글자·숫자 꼴·자리는 두고 보이기 표지만 바꾼다 */
function setLabels(plots, on) {
  for (const plot of plots) {
    const own = [plot, ...kids(plot, 'ser')].map((el) => kid(el, 'dLbls')).filter(Boolean);
    if (on && !kid(plot, 'dLbls') && kids(plot, 'ser').some((s) => !kid(s, 'dLbls'))) own.push(place(plot, cEl(plot.ownerDocument, 'dLbls'), ORDER.plot));
    for (const d of own) {
      if (!on) for (const n of kids(d, 'dLbl')) d.removeChild(n);
      if (on ? labelsOn(d) : valOf(d, 'delete') === '1') continue;
      drop(kid(d, 'delete'));
      const tail = kids(d).find((n) => ['separator', 'showLeaderLines', 'leaderLines', 'extLst'].includes(n.localName)) || null;
      for (const k of SHOWS) { const el = kid(d, k) || cEl(d.ownerDocument, k); if (on ? k === 'showVal' || !el.getAttribute('val') : true) el.setAttribute('val', on && k === 'showVal' ? '1' : '0'); d.insertBefore(el, tail); }
      if (!on) for (const n of children(d, 'showDataLabelsRange')) n.setAttribute('val', '0');
    }
  }
}
function setPoint(ser, idx, color) {
  let pt = kids(ser, 'dPt').find((p) => Number(valOf(p, 'idx')) === idx);
  if (color == null) {
    if (!pt) return;
    const sp = kid(pt, 'spPr'); if (sp) { solid(sp, null, ORDER.spPr); if (!kids(sp).length) pt.removeChild(sp); }
    if (!['spPr', 'explosion', 'marker'].some((k) => kid(pt, k))) ser.removeChild(pt);
    return;
  }
  const doc = ser.ownerDocument;
  if (!pt) {
    pt = cEl(doc, 'dPt'); pt.appendChild(cEl(doc, 'idx', { val: idx }));
    if (!LINE_PLOTS.test(ser.parentNode.localName)) pt.appendChild(cEl(doc, 'bubble3D', { val: 0 }));
    const next = kids(ser, 'dPt').find((p) => Number(valOf(p, 'idx')) > idx);
    if (next) ser.insertBefore(pt, next); else place(ser, pt, ORDER.ser);
  }
  // 음수 막대는 뒤집기(invertIfNegative)가 켜져 있거나 적혀 있지 않으면 PowerPoint 가 흰색으로 그린다 — 계열에 0 이 있어도 점에 없으면 그렇다(2026-12-30 PowerPoint 16 실측). 색을 정한 점은 그 색으로
  if (BAR_PLOTS.test(ser.parentNode.localName)) setVal(pt, 'invertIfNegative', 0, ORDER.dPt);
  solid(kid(pt, 'spPr') || place(pt, cEl(doc, 'spPr'), ORDER.dPt), color, ORDER.spPr);
}
/** 막대·조각마다 모두 제 색이 있으면 계열 색을 바꿔도 보이지 않는다(원형 팔레트에서 바꾼 막대) — 그 점 색을 걷는다. 몇 개만 강조한 색은 남긴다(2026-12-30) */
function clearPoints(ser) {
  if (LINE_PLOTS.test(ser.parentNode.localName)) return;
  const n = pointsOf(cacheOf(kid(ser, 'val'))).length, own = kids(ser, 'dPt').filter((p) => Number(valOf(p, 'idx')) < n && FILLS.some((f) => kid(kid(p, 'spPr'), f)));
  if (n && own.length >= n) for (const p of own) setPoint(ser, Number(valOf(p, 'idx')), null);
}
function setSeriesColor(ser, color) {
  const doc = ser.ownerDocument; const plot = ser.parentNode.localName; const sp = kid(ser, 'spPr') || place(ser, cEl(doc, 'spPr'), ORDER.ser);
  if (!LINE_PLOTS.test(plot)) {
    solid(sp, color, ORDER.spPr);
    if (BAR_PLOTS.test(plot) && !kid(ser, 'invertIfNegative')) setVal(ser, 'invertIfNegative', 0, ORDER.ser);   // 적지 않은 것만(위와 같은 까닭) — 켜 둔 뒤집기는 그대로
    return;
  }
  const ln = kid(sp, 'ln') || place(sp, aEl(doc, 'ln', { w: 28575 }), ORDER.spPr);
  if (!kid(ln, 'noFill')) solid(ln, color, ORDER.ln);   // 선 없이 점만 찍는 분산형은 선을 켜지 않는다
  const mark = kid(kid(ser, 'marker'), 'spPr');
  if (mark) { if (!kid(mark, 'noFill')) solid(mark, color, ORDER.spPr); const ml = kid(mark, 'ln'); if (ml && !kid(ml, 'noFill')) solid(ml, color, ORDER.ln); }
  // 색을 적지 않은 점은 선과 다른 테마 색으로 남는다 → 점도 그 색으로. 점을 끈 계열(symbol none·묶음의 marker 0)과 점이 없는 3차원 꺾은선은 그대로
  else if (plot !== 'line3DChart' && valOf(kid(ser, 'marker'), 'symbol') !== 'none' && valOf(ser.parentNode, 'marker') !== '0') {
    const m = kid(ser, 'marker') || place(ser, cEl(doc, 'marker'), ORDER.ser); const own = place(m, cEl(doc, 'spPr'), ORDER.marker); solid(own, color, ORDER.spPr);
    if (!kid(ln, 'noFill')) solid(place(own, aEl(doc, 'ln', { w: 9525 }), ORDER.spPr), color, ORDER.ln);
  }
}

/** 날짜 범주('2025-03'·'2025.3.1')를 엑셀 날짜 수로 — 아니면 null */
function dateSerial(s, date1904) {
  const m = /^(\d{4})[-./](\d{1,2})(?:[-./](\d{1,2}))?$/.exec(String(s).trim()); if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3] || 1)], t = Date.UTC(y, mo - 1, d), back = new Date(t);
  // 없는 날짜('2025-13-45'·'2025-02-30')는 다른 날로 넘어간다 — 날짜로 보지 않고 글 범주로
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d ? t / 86400000 + (date1904 ? 24107 : 25569) : null;
}

/**
 * 날짜 축의 범주가 날짜 차례와 다르게 저장됐을 때 GenOffice 가 늘어놓은 차례 → order[보이는 차례] = 저장된 차례(같으면 null).
 * slides_read·patch 는 보이는 차례로 말하지만 점 색(dPt)·이름표(dLbl)의 idx 는 저장된 차례다(chart.ts sortByDate 와 같은 조건)
 */
function dateOrder(sers, model) {
  if (!model.catAxis?.isDate || model.categoryGroups) return null;
  const raw = pointsOf(cacheOf(kid(sers[0], 'cat'))).map(numeric); if (raw.length !== model.categories.length || raw.some((v) => v == null)) return null;
  const order = raw.map((_, i) => i).sort((a, b) => raw[a] - raw[b]); return order.every((x, k) => x === k) ? null : order;
}
/**
 * 값·범주·계열을 patch 대로 — 계열마다 있던 계열 요소의 꼴(채움·선·표식·이름표·숫자 꼴)을 그대로 쓰고 이름·범주·값 자리만 새로 쓴다.
 * → 새 엑셀에 쓸 열 [{ values, format }](첫 열부터 A, B …)
 */
function setData(root, plotArea, patch, model, order) {
  const doc = root.ownerDocument; const notes = [];
  const { sers } = seriesInOrder(plotArea);
  const scatter = ['scatterChart', 'bubbleChart'].includes(sers[0]?.parentNode.localName);
  const date1904 = !!kid(root, 'date1904') && valOf(root, 'date1904') !== '0';
  let cats = (patch.categories ?? model.categories).map((c) => String(c ?? ''));
  let want = patch.series ? patch.series.map((s) => ({ name: String(s?.name ?? ''), values: Array.from(s?.values || [], numeric) })) : model.series.map((s) => ({ name: s.name ?? '', values: [...s.values] }));
  const catChanged = !!patch.switchRowCol || (patch.categories != null && (cats.length !== model.categories.length || cats.some((c, i) => c !== model.categories[i])));
  if (patch.switchRowCol) { const names = want.map((s) => s.name); want = cats.map((name, i) => ({ name, values: want.map((s) => s.values[i] ?? null) })); cats = names; }
  const n = cats.length;
  for (const s of want) s.values = Array.from({ length: n }, (_, i) => s.values[i] ?? null);
  const before = model.series.map((s) => ({ name: s.name ?? '', values: s.values }));
  const many = kids(plotArea).filter((p) => isPlot(p) && kids(p, 'ser').length > 1);
  // 계열 짝짓기: 새 이름이 모두 있던 이름이거나(빼거나 차례만 바꿈) 있던 이름이 모두 남아 있으면(더하기만 함) 이름으로, 아니면 차례로(해가 바뀌어 '2025→2026' 이 되어도 첫 계열은 첫 계열의 색)
  const names = before.map((s) => s.name);
  const byName = !patch.switchRowCol && new Set(names).size === names.length && new Set(want.map((s) => s.name)).size === want.length && want.every((s) => s.name) && (want.every((s) => names.includes(s.name)) || names.every((x) => x && want.some((s) => s.name === x)));
  const from = want.map((s, k) => (byName ? names.indexOf(s.name) : k < sers.length ? k : -1));
  const reordered = from.some((x, k) => x !== k) || want.length !== sers.length;
  const catCache = cacheOf(kid(sers[0], 'cat')); const catFmt = kid(catCache, 'formatCode')?.textContent || '';
  const isDate = catCache?.localName !== 'strCache' && /[ymd]/i.test(catFmt) && !/[#0?]/.test(catFmt);
  // 범주: 바꾸지 않았으면 있던 것(여러 수준·숫자·날짜) 그대로, 바꿨으면 글(있던 것이 숫자·날짜이고 새 것도 모두 그러면 그 꼴로)
  const columns = []; const addColumn = (values, format) => { columns.push({ values, format: format && format !== 'General' ? format : null }); return colLetter(columns.length - 1); };
  const range = (col) => `Sheet1!$${col}$2:$${col}$${n + 1}`;
  const cache = (name, values, format) => {
    const c = cEl(doc, name); if (name === 'numCache') c.appendChild(withText(cEl(doc, 'formatCode'), format || 'General'));
    c.appendChild(cEl(doc, 'ptCount', { val: values.length }));
    values.forEach((v, i) => { if (v == null || v === '') return; const pt = cEl(doc, 'pt', { idx: i }); pt.appendChild(withText(cEl(doc, 'v'), v)); c.appendChild(pt); });
    return c;
  };
  const ref = (kind, f, c) => { const r = cEl(doc, kind); r.appendChild(withText(cEl(doc, 'f'), f)); r.appendChild(c); return r; };
  let writeCat = () => {};
  const numRef = (col, values, format) => ref('numRef', range(col), cache('numCache', values, format));
  if (!scatter) {
    const multi = kid(kid(kid(sers[0], 'cat'), 'multiLvlStrRef'), 'multiLvlStrCache');
    const levels = !catChanged && multi ? kids(multi, 'lvl') : [];
    if (levels.length > 1) {
      const cols = levels.map((l) => { const v = new Array(n).fill(null); for (const p of kids(l, 'pt')) v[Number(attr(p, 'idx'))] = kid(p, 'v')?.textContent ?? ''; return v; }).reverse().map((v) => addColumn(v, null));
      writeCat = () => { const r = cEl(doc, 'multiLvlStrRef'); r.appendChild(withText(cEl(doc, 'f'), `Sheet1!$${cols[0]}$2:$${cols.at(-1)}$${n + 1}`)); r.appendChild(multi.cloneNode(true)); return r; };
    } else {
      let nums = null;
      if (catCache && catCache.localName !== 'strCache' && catCache.localName !== 'strLit') {
        const stored = pointsOf(catCache).map(numeric), raw = order ? order.map((i) => stored[i]) : stored; const known = new Map();   // raw = model.categories 와 같은 차례
        if (isDate) raw.forEach((v, i) => known.set(model.categories[i], v));
        const got = !catChanged && raw.length === n ? raw : cats.map((c) => (isDate ? known.get(c) ?? dateSerial(c, date1904) : numeric(c)));
        if (got.length && got.every((v) => v != null)) nums = got;
      }
      const blank = cats.every((c) => c === ''); const col = addColumn(nums || cats, nums ? catFmt : null);
      writeCat = () => (blank ? null : nums ? numRef(col, nums, catFmt) : ref('strRef', range(col), cache('strCache', cats)));
      // 날짜 축에 글 범주가 들어오면 보통 항목 축으로(날짜 축은 글을 날짜 1·2·3 으로 읽는다)
      if (!nums && !blank) for (const ax of kids(plotArea, 'dateAx')) {
        const next = cEl(doc, 'catAx');
        for (const x of Array.from(ax.childNodes)) if (!/^(?:baseTimeUnit|majorUnit|majorTimeUnit|minorUnit|minorTimeUnit)$/.test(x.localName || '')) next.appendChild(x);
        ax.parentNode.replaceChild(next, ax);
      }
    }
  }
  // 더하는 계열은 첫 묶음(막대+꺾은선이면 막대)의 마지막 계열을 본뜬다 — 꺾은선 묶음은 대개 비율 같은 다른 단위의 보조 축이다
  const last = sers.filter((s) => s.parentNode === sers[0].parentNode).at(-1); const mixed = new Set(sers.map((s) => s.parentNode)).size > 1; const extra = [];
  let nextIdx = Math.max(-1, ...children(plotArea, 'ser').map((s) => Number(valOf(s, 'idx')) || 0)) + 1;
  const xCols = new Map(); const oldNameRefs = new Map();
  const made = want.map((s, k) => {
    const src = sers[from[k]]; let el = src;
    if (!el) {
      // 있던 계열보다 많은 계열 — 그 꼴로 더하되 색은 테마 차례의 자동 색
      extra.push(s.name || `${k + 1}번째`);
      el = last.cloneNode(true); el.getElementsByTagNameNS(C_NS, 'idx').item(0).setAttribute('val', String(nextIdx++));
      for (const x of [...kids(el, 'dPt'), ...kids(el, 'trendline'), ...kids(el, 'errBars'), ...kids(kid(el, 'dLbls'), 'dLbl'), ...kids(el, 'extLst')]) drop(x);
      const sp = kid(el, 'spPr'), ln = kid(sp, 'ln');
      if (LINE_PLOTS.test(last.parentNode.localName)) { if (ln && !kid(ln, 'noFill')) solid(ln, null, ORDER.ln); drop(kid(kid(el, 'marker'), 'spPr')); } else drop(sp);
      last.parentNode.insertBefore(el, kids(last.parentNode, 'ser').at(-1).nextSibling);
    }
    return { el, was: src ? before[from[k]] : null, s };
  });
  if (extra.length && mixed) {
    const plot = last.parentNode, ids = kids(plot, 'axId').map((x) => attr(x, 'val')), ax = kids(plotArea, 'valAx').find((x) => ids.includes(valOf(x, 'axId'))); const kind = { barChart: '막대', bar3DChart: '막대', areaChart: '영역', area3DChart: '영역', lineChart: '꺾은선', line3DChart: '꺾은선' }[plot.localName] || plot.localName;
    notes.push(`더한 계열 ${extra.map((x) => `「${x}」`).join('·')}은 ${kind} 묶음(${{ l: '왼쪽', r: '오른쪽', b: '아래쪽', t: '위쪽' }[valOf(ax, 'axPos')] || '첫'} 값 축)에 넣었다`);
  }
  for (const el of sers) if (!made.some((m) => m.el === el)) drop(el);
  if (reordered) {
    for (const plot of new Set(made.map((m) => m.el.parentNode))) { const mine = made.filter((m) => m.el.parentNode === plot); const end = kids(plot, 'ser').at(-1).nextSibling; for (const m of mine) plot.insertBefore(m.el, end); }
    made.forEach((m, k) => setVal(m.el, 'order', k, ORDER.ser));
    // 계열이 하나도 남지 않은 묶음(막대+꺾은선에서 꺾은선을 뺌)과 그 묶음만 쓰던 축
    for (const plot of kids(plotArea).filter(isPlot)) if (!kid(plot, 'ser') && kids(plotArea).filter(isPlot).length > 1) {
      const ids = kids(plot, 'axId').map((x) => attr(x, 'val')); drop(plot);
      const left = new Set(kids(plotArea).filter(isPlot).flatMap((p) => kids(p, 'axId').map((x) => attr(x, 'val'))));
      for (const ax of kids(plotArea).filter((x) => /Ax$/.test(x.localName))) if (ids.includes(valOf(ax, 'axId')) && !left.has(valOf(ax, 'axId'))) drop(ax);
    }
  }
  // [hwpx-cowork] 2026-12-30 계열을 여럿에서 하나로 줄이면 varyColors(없으면 켬)가 그제야 먹어 막대마다 다른 색·항목마다 범례가 된다 → 끈다. 처음부터 계열 하나이던 묶음은 둔다
  for (const plot of many) if (VARY_PLOTS.test(plot.localName) && kids(plot, 'ser').length === 1) setVal(plot, 'varyColors', 0, ORDER.plot);
  for (const [k, { el, was, s }] of made.entries()) {
    const vName = scatter ? 'yVal' : 'val', cName = scatter ? 'xVal' : 'cat';
    if (scatter) {
      const xs = catChanged ? cats.map((c, i) => numeric(c) ?? i + 1) : pointsOf(cacheOf(kid(el, 'xVal')) || cacheOf(kid(sers[0], 'xVal'))).map((v, i) => numeric(v) ?? i + 1);
      const x = Array.from({ length: n }, (_, i) => xs[i] ?? i + 1); const fmt = kid(cacheOf(kid(el, 'xVal')), 'formatCode')?.textContent; const key = JSON.stringify(x);
      if (!xCols.has(key)) xCols.set(key, addColumn(x, fmt));
      const c = cEl(doc, cName); c.appendChild(numRef(xCols.get(key), x, fmt)); drop(kid(el, cName)); place(el, c, ORDER.ser);
    } else { drop(kid(el, cName)); const body = writeCat(); if (body) { const c = cEl(doc, cName); c.appendChild(body); place(el, c, ORDER.ser); } }
    const format = numFmtOf(patch, k) || kid(cacheOf(kid(el, vName)), 'formatCode')?.textContent; const col = addColumn(s.values, format); columns.at(-1).name = s.name;
    const v = cEl(doc, vName); v.appendChild(numRef(col, s.values, format)); drop(kid(el, vName)); place(el, v, ORDER.ser);
    const oldRef = first(kid(el, 'tx'), 'f')?.textContent; if (oldRef && was) oldNameRefs.set(oldRef, { f: `Sheet1!$${col}$1`, name: s.name });
    drop(kid(el, 'tx'));
    if (s.name !== '') { const tx = cEl(doc, 'tx'); tx.appendChild(ref('strRef', `Sheet1!$${col}$1`, cache('strCache', [s.name]))); place(el, tx, ORDER.ser); }
    const size = kid(el, 'bubbleSize');
    if (size) { const z = pointsOf(cacheOf(size)).map(numeric); const v2 = Array.from({ length: n }, (_, i) => z[i] ?? 1); const f = kid(cacheOf(size), 'formatCode')?.textContent; for (const x of kids(size)) size.removeChild(x); size.appendChild(numRef(addColumn(v2, f), v2, f)); }
    // 점마다 준 꼴: 없어진 점의 것은 빼고, 손으로 적은 이름표 글은 그 점의 값·범주·이름이 바뀌었으면 뺀다(예시의 수치가 남지 않게 — 이름표 모양은 둔다)
    const swap = !!patch.switchRowCol;
    for (const x of [...kids(el, 'dPt'), ...kids(kid(el, 'dLbls'), 'dLbl')]) if (swap || Number(valOf(x, 'idx')) >= n) drop(x);
    for (const x of kids(kid(el, 'dLbls'), 'dLbl')) {
      const i = Number(valOf(x, 'idx')); if (!kid(x, 'tx') || (was && was.values[i] === s.values[i] && was.name === s.name && model.categories[i] === cats[i])) continue;
      drop(kid(x, 'tx')); drop(kid(x, 'extLst'));
      if (!kid(x, 'showVal') && !kid(x, 'delete')) drop(x);
    }
    // 칸 글로 단 이름표·숨긴 계열(확장)은 옛 엑셀의 값을 품고 있다
    for (const x of children(kid(el, 'extLst'), 'ext')) if (!children(x, 'uniqueId').length || children(x, '*').some((y) => /datalabelsRange|filtered/i.test(y.localName))) drop(x);
    if (kid(el, 'extLst') && !kid(kid(el, 'extLst'), 'ext')) drop(kid(el, 'extLst'));
    for (const x of children(kid(el, 'dLbls'), 'showDataLabelsRange')) x.setAttribute('val', '0');
    // 사용자 지정 오차 막대는 옛 엑셀 칸을 가리킨다 — 값은 두고 칸 연결만 끊는다
    for (const bar of kids(el, 'errBars')) for (const side of [...kids(bar, 'plus'), ...kids(bar, 'minus')]) { const r = kid(side, 'numRef'); if (!r) continue; const lit = cEl(doc, 'numLit'); for (const x of kids(kid(r, 'numCache'))) lit.appendChild(x.cloneNode(true)); if (!kid(lit, 'ptCount')) lit.appendChild(cEl(doc, 'ptCount', { val: 0 })); side.replaceChild(lit, r); }
  }
  for (const plot of kids(plotArea).filter(isPlot)) for (const x of children(kid(plot, 'extLst'), 'ext')) if (children(x, '*').some((y) => /^filtered/.test(y.localName))) drop(x);
  for (const plot of kids(plotArea).filter(isPlot)) if (kid(plot, 'extLst') && !kid(kid(plot, 'extLst'), 'ext')) drop(kid(plot, 'extLst'));
  // 계열 이름 칸에 이은 제목은 새 자리로
  for (const f of children(root, 'f')) { const to = f.parentNode.parentNode?.parentNode?.localName === 'title' ? oldNameRefs.get(f.textContent) : null; if (!to) continue; f.textContent = to.f; const v = first(f.parentNode, 'v'); if (v) v.textContent = to.name; }
  // 없어진 계열(원형은 조각)의 범례 표시 고침
  const legend = kid(kid(root, 'chart'), 'legend'); const entries = PIE_PLOTS.test(made[0]?.el.parentNode.localName || '') ? n : made.length;
  for (const x of kids(legend, 'legendEntry')) if (Number(valOf(x, 'idx')) >= entries) drop(x);
  return { columns, notes, n };
}
/** 고정 최댓값·최솟값 밖으로 나간 값이 있는 값 축 → Map(축 요소 → { over, under }) */
function axesOut(plotArea) {
  const out = new Map();
  for (const ax of kids(plotArea, 'valAx')) {
    const scaling = kid(ax, 'scaling'), max = numeric(valOf(scaling, 'max')), min = numeric(valOf(scaling, 'min')); if (max == null && min == null) continue;
    const id = valOf(ax, 'axId'); const seen = [];
    for (const plot of kids(plotArea).filter((p) => isPlot(p) && kids(p, 'axId').some((x) => attr(x, 'val') === id))) {
      const grouping = valOf(plot, 'grouping'); if (grouping === 'percentStacked') continue;
      const isX = ['scatterChart', 'bubbleChart'].includes(plot.localName) && attr(kid(plot, 'axId'), 'val') === id;
      const rows = kids(plot, 'ser').map((s) => pointsOf(cacheOf(kid(s, isX ? 'xVal' : 'val') || kid(s, 'yVal'))).map(numeric));
      if (grouping !== 'stacked') { seen.push(...rows.flat().filter((v) => v != null)); continue; }
      for (let i = 0; i < Math.max(0, ...rows.map((r) => r.length)); i++) { const at = rows.map((r) => r[i]).filter((v) => v != null); const up = at.filter((v) => v >= 0), down = at.filter((v) => v < 0); if (up.length) seen.push(up.reduce((x, y) => x + y, 0)); if (down.length) seen.push(down.reduce((x, y) => x + y, 0)); }
    }
    const over = max != null && seen.some((v) => v > max), under = min != null && seen.some((v) => v < min); if (over || under) out.set(ax, { over, under });
  }
  return out;
}
/** 새 값이 축의 고정 범위를 새로 벗어났으면 그 고정을 푼다(막대가 잘려 값이 틀리게 보인다). 고치기 전에도 벗어나 있던 축은 일부러 자른 것이니 둔다 → 푼 축 수 */
function freeAxis(plotArea, was) {
  let freed = 0;
  for (const [ax, { over, under }] of axesOut(plotArea)) {
    if (was.has(ax)) continue;
    const scaling = kid(ax, 'scaling'); if (over) drop(kid(scaling, 'max')); if (under) drop(kid(scaling, 'min'));
    drop(kid(ax, 'majorUnit')); drop(kid(ax, 'minorUnit')); freed++;
  }
  return freed;
}
const escapeXml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
/** 새 엑셀의 styles.xml — 칸 꼴 0 = 보통, 1부터 formats 차례 */
const bookStyles = (formats) => `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${formats.length ? `<numFmts count="${formats.length}">${formats.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${escapeXml(f)}"/>`).join('')}</numFmts>` : ''}<fonts count="1"><font><sz val="11"/><name val="맑은 고딕"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${formats.length + 1}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${formats.map((f, i) => `<xf numFmtId="${164 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
/** 그래프 안에 넣을 엑셀 — 첫 줄 계열 이름, 아래 값(숫자 꼴도 — PowerPoint 의 [데이터 편집]이 그 꼴을 다시 읽는다) */
async function chartWorkbook(columns, n) {
  const x = escapeXml;
  const formats = [...new Set(columns.map((c) => c.format).filter(Boolean))]; const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const strings = []; const at = (s) => { let i = strings.indexOf(s); if (i < 0) i = strings.push(s) - 1; return i; };
  const cell = (col, row, v, format) => (v == null || v === '' ? '' : typeof v === 'number' ? `<c r="${col}${row}"${format ? ` s="${formats.indexOf(format) + 1}"` : ''}><v>${v}</v></c>` : `<c r="${col}${row}" t="s"><v>${at(String(v))}</v></c>`);
  const rows = [columns.map((c, k) => cell(colLetter(k), 1, c.name ?? null)).join('')];
  for (let i = 0; i < n; i++) rows.push(columns.map((c, k) => cell(colLetter(k), i + 2, c.values[i], c.format)).join(''));
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main', type = 'application/vnd.openxmlformats-officedocument.spreadsheetml', rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', pkg = 'http://schemas.openxmlformats.org/package/2006';
  const zip = new JSZip(); const date = new Date('2000-01-01T00:00:00Z'); const put = (name, body) => zip.file(name, head + body, { date, createFolders: false });
  put('[Content_Types].xml', `<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="${type}.sharedStrings+xml"/></Types>`);
  put('_rels/.rels', `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  put('xl/workbook.xml', `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  put('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/><Relationship Id="rId3" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/></Relationships>`);
  put('xl/worksheets/sheet1.xml', `<worksheet xmlns="${main}"><sheetData>${rows.map((r, i) => `<row r="${i + 1}">${r}</row>`).join('')}</sheetData></worksheet>`);
  put('xl/styles.xml', bookStyles(formats));
  put('xl/sharedStrings.xml', `<sst xmlns="${main}" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${x(s)}</t></si>`).join('')}</sst>`);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

// ── [hwpx-cowork] 2026-12-30 setChart patch.numFmt — 숫자 꼴('0.0'·'#,##0', 계열마다 다르면 배열). GenOffice 에 없는 칸이라 여기서 이름표·축·캐시·엑셀에 넣는다(엔진에는 빼고 넘긴다 — office-store.mjs)
/** 엑셀 숫자 꼴 하나를 확인해 바르게 — 따옴표 없는 한글(0.0점)은 따옴표로 싼다. 엑셀이 못 읽는 꼴이면 던진다(꼴 하나가 틀리면 PowerPoint 의 [데이터 편집]이 열리지 않는다) */
function cleanNumFmt(v) {
  const tokens = typeof v === 'string' && v.trim() && v.length <= 200 ? v.match(/"[^"]*"|\\.|[_*].|\[[^\]]*\]|[^\x00-\x7f]+|./gs) : null; let bare = '';
  const out = (tokens || []).map((t) => { if (t.length === 1 && t.charCodeAt(0) < 128) bare += t; return /^[^\x00-\x7f]/.test(t) && !/^[₩€£¥]+$/.test(t) ? `"${t}"` : t; }).join('');
  // 대괄호 안은 엑셀이 아는 것만(색·조건·지난 시간·통화·DBNum) — 모르는 말이면 안쪽 엑셀 파일이 열리지 않는다
  const known = /^\[(?:black|blue|cyan|green|magenta|red|white|yellow|color ?(?:[1-9]|[1-4]\d|5[0-6])|h+|m+|s+|dbnum[1-4]|\$[^\]]*|(?:[<>]=?|=|<>)-?\d+(?:\.\d+)?)\]$/i;
  if (!tokens || tokens.some((t) => t[0] === '[' && t.length > 1 && !known.test(t)) || /[\x00-\x1f]/.test(v) || (bare.match(/;/g) || []).length > 3 || !/^(?:General|[ymdhs]|E[+-]|AM\/PM|A\/P|[0-9#?.,%$+\-()\/:;@ !&'~{}<>=^])+$/i.test(bare)) throw problem('BAD_OPS', `setChart 의 patch.numFmt 는 엑셀 숫자 꼴이다('0.0' · '#,##0' · '0.0%' · '0"건"', 계열마다 다르면 배열) — 받은 값: ${String(JSON.stringify(v)).slice(0, 80)}`);
  return out;
}
/** patch.numFmt → 문자열 또는 계열 차례 배열(null = 그 계열은 그대로). 없으면 null */
export function chartNumFmt(v) {
  if (v == null) return null;
  if (!Array.isArray(v)) return cleanNumFmt(v);
  return v.map((x) => (x == null ? null : cleanNumFmt(x)));
}
const numFmtOf = (patch, k) => { const f = chartNumFmt(patch.numFmt); return (Array.isArray(f) ? f[k] : f) || null; };
/** 값 캐시·값 이름표·값 축의 숫자 꼴. 백분율만 보이는 이름표와 100% 누적의 축(0~1 을 %로 보임)은 % 꼴을 줄 때만 */
function setNumFmt(plotArea, patch) {
  const { sers } = seriesInOrder(plotArea); const byPlot = new Map(), axes = new Set();
  const code = (el, f) => { const n = kid(el, 'numFmt'); if (n) n.setAttribute('formatCode', f); };
  const labels = (d, f) => { for (const x of [d, ...kids(d, 'dLbl')]) if (x && (/%/.test(f) || valOf(x, 'showPercent') !== '1' || valOf(x, 'showVal') === '1')) code(x, f); };
  sers.forEach((ser, k) => {
    const f = numFmtOf(patch, k); if (!f) return; if (!byPlot.has(ser.parentNode)) byPlot.set(ser.parentNode, f);
    const cache = cacheOf(kid(ser, 'val') || kid(ser, 'yVal'));
    if (cache && /^num/.test(cache.localName)) { const c = kid(cache, 'formatCode') || cache.insertBefore(cEl(ser.ownerDocument, 'formatCode'), cache.firstChild); c.textContent = f; }
    labels(kid(ser, 'dLbls'), f);
  });
  for (const [plot, f] of byPlot) {
    labels(kid(plot, 'dLbls'), f); if (valOf(plot, 'grouping') === 'percentStacked' && !/%/.test(f)) continue;
    const ids = kids(plot, 'axId').map((x) => attr(x, 'val')); const mine = kids(plotArea, 'valAx').filter((x) => ids.includes(valOf(x, 'axId')));
    const ax = ['scatterChart', 'bubbleChart'].includes(plot.localName) ? mine.find((x) => valOf(x, 'axId') === ids[1]) : mine[0]; if (!ax || axes.has(ax)) continue; axes.add(ax);
    if (kid(ax, 'numFmt')) code(ax, f); else place(ax, cEl(ax.ownerDocument, 'numFmt', { formatCode: f, sourceLinked: 1 }), ORDER.axis);
  }
}
/** 그래프가 가리키는 안쪽 엑셀 칸의 숫자 꼴만 바꾼다(값·다른 시트·칸 모양은 그대로) — PowerPoint 의 [데이터 편집]이 칸의 꼴을 다시 읽는다. 엑셀이 없거나 못 읽는 꼴이면 그대로 둔다 */
async function formatChartBook(zip, chartPath, doc, patch) {
  const id = relAttribute(kid(doc.documentElement, 'externalData'), 'id')?.value, rel = (await relationships(zip, chartPath)).byId.get(id); if (!rel || attr(rel, 'TargetMode') === 'External') return;
  const part = targetPart(zip, chartPath, attr(rel, 'Target')); if (!/\.xls[xm]$/i.test(part) || !zip.file(part)) return;
  const book = await JSZip.loadAsync(await zip.file(part).async('nodebuffer'));
  if (!book.file('xl/styles.xml')) {   // GenOffice 가 만든 엑셀에는 styles.xml 이 없다
    const { doc: rels } = await relationships(book, 'xl/workbook.xml'), types = await xml(book, '[Content_Types].xml'); if (!rels || !types) return;
    const add = (d, name, attrs) => { const e = d.documentElement.appendChild(d.createElementNS(d.documentElement.namespaceURI, name)); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); };
    add(rels, 'Relationship', { Id: 'rIdNumFmt', Type: R_NS + '/styles', Target: 'styles.xml' }); add(types, 'Override', { PartName: '/xl/styles.xml', ContentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml' });
    book.file('xl/styles.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' + bookStyles([])); book.file(relsPart('xl/workbook.xml'), serializer.serializeToString(rels)); book.file('[Content_Types].xml', serializer.serializeToString(types));
  }
  const styles = await xml(book, 'xl/styles.xml'), xfs = kid(styles.documentElement, 'cellXfs'); if (!xfs) return;
  const { sheets } = await workbookSheets(book); const root = styles.documentElement, ns = root.namespaceURI; const made = new Map(), docs = new Map(); const el = (name) => styles.createElementNS(ns, root.prefix ? `${root.prefix}:${name}` : name);
  const styleOf = (was, f) => {
    const key = `${was}|${f}`; if (made.has(key)) return made.get(key);
    let list = kid(root, 'numFmts'); if (!list) list = root.insertBefore(el('numFmts'), root.firstChild);
    let no = 0; if (f !== 'General') { const had = kids(list, 'numFmt').find((n) => attr(n, 'formatCode') === f); no = had ? Number(attr(had, 'numFmtId')) : Math.max(163, ...kids(list, 'numFmt').map((n) => Number(attr(n, 'numFmtId')) || 0)) + 1; if (!had) { const n = list.appendChild(el('numFmt')); n.setAttribute('numFmtId', String(no)); n.setAttribute('formatCode', f); } }
    if (kids(list).length) list.setAttribute('count', String(kids(list).length)); else drop(list);
    const xf = xfs.appendChild((kids(xfs, 'xf')[was] || kids(xfs, 'xf')[0]).cloneNode(true)); xf.setAttribute('numFmtId', String(no)); xf.setAttribute('applyNumberFormat', '1');
    const n = kids(xfs, 'xf').length; xfs.setAttribute('count', String(n)); made.set(key, n - 1); return n - 1;
  };
  const col = (s) => [...s].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
  for (const [k, ser] of seriesInOrder(kid(kid(doc.documentElement, 'chart'), 'plotArea')).sers.entries()) {
    const f = numFmtOf(patch, k); const m = f && /^(?:'((?:[^']|'')+)'|([^'!,()]+))!\$?([A-Z]{1,3})\$?(\d+)(?::\$?([A-Z]{1,3})\$?(\d+))?$/.exec(kid(kid(kid(ser, 'val') || kid(ser, 'yVal'), 'numRef'), 'f')?.textContent || ''); if (!m) continue;
    const sheet = sheets.get(m[1] ? m[1].replaceAll("''", "'") : m[2]); if (!sheet || !book.file(sheet)) continue; if (!docs.has(sheet)) docs.set(sheet, await xml(book, sheet));
    const [c0, r0, c1, r1] = [col(m[3]), Number(m[4]), col(m[5] || m[3]), Number(m[6] || m[4])];
    for (const c of children(docs.get(sheet), 'c')) { const a = /^([A-Z]+)(\d+)$/.exec(attr(c, 'r')); if (a && col(a[1]) >= c0 && col(a[1]) <= c1 && Number(a[2]) >= r0 && Number(a[2]) <= r1) c.setAttribute('s', String(styleOf(Number(attr(c, 's')) || 0, f))); }
  }
  if (!made.size) return;
  book.file('xl/styles.xml', serializer.serializeToString(styles)); for (const [name, d] of docs) book.file(name, serializer.serializeToString(d));
  zip.file(part, await book.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

// ── [hwpx-cowork] 2026-12-30 setChart patch.fontSize — 글자 크기(pt). GenOffice 에 없는 칸이라 여기서 넣는다(엔진에는 빼고 넘긴다 — office-store.mjs). 크기만 바꾸고 글꼴·굵기·색은 그대로다
const FONT_PARTS = ['all', 'title', 'catAxis', 'valAxis', 'axisTitle', 'legend', 'labels'];
/** patch.fontSize → { all?, title?, … }(1/100 pt). 수 하나는 all 과 같다. 없으면 null */
export function chartFontSize(v) {
  if (v == null) return null;
  const given = typeof v === 'number' ? { all: v } : v; const list = given && typeof given === 'object' && !Array.isArray(given) ? Object.entries(given) : [];
  if (!list.length || list.some(([k, n]) => !FONT_PARTS.includes(k) || typeof n !== 'number' || !(n >= 1 && n <= 400))) throw problem('BAD_OPS', `setChart 의 patch.fontSize 는 포인트 수(14) 또는 {${FONT_PARTS.join(', ')}} 가운데 바꿀 것만 적은 것이다(1~400) — 받은 값: ${String(JSON.stringify(v)).slice(0, 80)}`);
  return Object.fromEntries(list.map(([k, n]) => [k, Math.round(n * 100)]));
}
/** 글 상자(c:txPr · c:rich)의 문단·토막 크기 */
function sizeText(box, size) {
  const doc = box.ownerDocument; const put = (at, name, before) => kid(at, name) || at.insertBefore(aEl(doc, name), before); if (!kid(box, 'p')) box.appendChild(aEl(doc, 'p'));
  // 제목에 defRPr 이 하나도 없으면 PowerPoint 는 보통 굵기로, 있으면(비어 있어도) 굵게 읽는다(PowerPoint 16 실측 12-30) — 새로 만들 때 굵기를 적어 크기만 바뀌게 한다
  const plain = box.localName === 'rich' && box.parentNode?.parentNode?.localName === 'title' && !kids(box, 'p').some((p) => kid(kid(p, 'pPr'), 'defRPr'));
  for (const p of kids(box, 'p')) {
    const pPr = put(p, 'pPr', p.firstChild), def = put(pPr, 'defRPr', kid(pPr, 'extLst')); def.setAttribute('sz', String(size)); if (plain) def.setAttribute('b', '0');
    for (const r of kids(p)) if (['r', 'fld', 'br'].includes(r.localName)) put(r, 'rPr', r.firstChild).setAttribute('sz', String(size));
    if (attr(kid(p, 'endParaRPr'), 'sz')) kid(p, 'endParaRPr').setAttribute('sz', String(size));
  }
}
/** 그 요소의 txPr 에 크기를 — 없으면 만든다(적지 않은 글꼴·색은 그래프 전체의 것을 잇는다) */
function sizeOwn(owner, order, size) {
  const doc = owner.ownerDocument; let box = kid(owner, 'txPr');
  if (!box) { box = cEl(doc, 'txPr'); box.appendChild(aEl(doc, 'bodyPr')); box.appendChild(aEl(doc, 'lstStyle')); box.appendChild(aEl(doc, 'p')).appendChild(aEl(doc, 'endParaRPr', { lang: 'ko-KR' })); place(owner, box, order); }
  sizeText(box, size);
}
/** 글자 크기를 넣는다 → 그래프에 없는 것을 가리켰을 때의 알림 */
function setChartFonts(root, sizes) {
  const notes = []; const chart = kid(root, 'chart'), plotArea = kid(chart, 'plotArea'), legend = kid(chart, 'legend');
  const axes = kids(plotArea).filter((x) => /Ax$/.test(x.localName)); const xs = new Set(kids(plotArea).filter((p) => /^(?:scatter|bubble)Chart$/.test(p.localName)).map((p) => attr(kid(p, 'axId'), 'val')));   // 분산형의 가로축도 valAx 다
  const isVal = (x) => x.localName === 'valAx' && !xs.has(valOf(x, 'axId')), shown = (list) => list.filter((x) => valOf(x, 'delete') !== '1');
  const title = (t, size) => { const rich = kid(kid(t, 'tx'), 'rich'); if (rich) sizeText(rich, size); if (!rich || kid(t, 'txPr')) sizeOwn(t, ORDER.title, size); };
  if (sizes.all) { for (const x of [...children(root, 'txPr'), ...children(root, 'rich')]) sizeText(x, sizes.all); for (const x of children(root, 'title')) title(x, sizes.all); sizeOwn(root, ORDER.chartSpace, sizes.all); }
  const part = (key, list, apply, none) => { if (!sizes[key]) return; if (list.length) list.forEach((x) => apply(x, sizes[key])); else notes.push(`fontSize.${key} 는 넣을 곳이 없다 — ${none}`); };
  part('title', [kid(chart, 'title')].filter(Boolean), title, '그래프 제목이 없다(title 을 함께 준다)');
  part('catAxis', shown(axes.filter((x) => !isVal(x))), (x, n) => sizeOwn(x, ORDER.axis, n), '보이는 항목 축이 없다');
  part('valAxis', shown(axes.filter(isVal)), (x, n) => sizeOwn(x, ORDER.axis, n), '보이는 값 축이 없다');
  part('axisTitle', axes.map((x) => kid(x, 'title')).filter(Boolean), title, '축 제목이 없다(catAxisTitle·valAxisTitle 을 함께 준다)');
  part('legend', [legend].filter(Boolean), (x, n) => { sizeOwn(x, ORDER.legend, n); for (const y of kids(x, 'legendEntry')) if (kid(y, 'txPr')) sizeText(kid(y, 'txPr'), n); }, '범례가 없다(legendPos 를 함께 준다)');
  // 값 이름표 — 묶음(dLbls)이 꺼져 있어도 점 하나의 이름표(dLbl)만 켠 그래프가 있다
  part('labels', children(plotArea, 'dLbls').filter((d) => labelsOn(d) || kids(d, 'dLbl').some(labelsOn)), (d, n) => {
    if (valOf(d, 'delete') !== '1') sizeOwn(d, ORDER.dLbls, n);
    for (const x of kids(d, 'dLbl')) { if (kid(x, 'txPr')) sizeText(kid(x, 'txPr'), n); const rich = kid(kid(x, 'tx'), 'rich'); if (rich) sizeText(rich, n); }
  }, '값 이름표가 꺼져 있다(dataLabels:true 를 함께 준다)');
  return notes;
}

/** 고치기 전 그래프 문서에 patch 만 넣는다 → { data: 새 엑셀 재료 또는 null, notes } */
function patchChart(doc, patch, model) {
  const root = doc.documentElement, chart = kid(root, 'chart'), plotArea = kid(chart, 'plotArea'); const notes = [];
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const series = patch.series && !(patch.series.length === model.series.length && patch.series.every((s, i) => String(s?.name ?? '') === (model.series[i].name ?? '')
    && same(Array.from({ length: model.categories.length }, (_, k) => numeric(s?.values?.[k])), Array.from({ length: model.categories.length }, (_, k) => model.series[i].values[k] ?? null))));
  const categories = patch.categories && !same(patch.categories.map((c) => String(c ?? '')), model.categories);
  let data = null;
  let order = seriesInOrder(plotArea).sers.length ? dateOrder(seriesInOrder(plotArea).sers, model) : null;
  if (order && !categories && !patch.switchRowCol) {
    // 거꾸로 저장된 날짜 축: 범주를 그대로 두면 저장된 차례도 그대로 — 보이는 차례로 온 값·점 색을 저장된 차례로 옮긴다(점 색·이름표가 다른 달로 가지 않게)
    const back = (list) => { const out = Array.from(list || []); order.forEach((i, k) => { out[i] = list?.[k]; }); return out; };
    patch = { ...patch, categories: undefined, ...(patch.series ? { series: patch.series.map((s) => ({ ...s, values: back(s?.values) })) } : {}),
      ...(patch.pointColors ? { pointColors: Object.fromEntries(Object.entries(patch.pointColors).map(([si, pts]) => [si, Object.fromEntries(Object.entries(pts || {}).map(([pi, c]) => [order[pi] ?? pi, c]))])) } : {}) };
    model = { ...model, categories: back(model.categories), series: model.series.map((s) => ({ ...s, values: back(s.values) })) }; order = null;
  } else if (order) {
    // 범주를 새로 주면 새 차례로 저장한다 — 점 색·이름표의 idx 를 AI 가 본 차례로 함께 옮긴다
    for (const ser of children(plotArea, 'ser')) for (const owner of [ser, kid(ser, 'dLbls')]) {
      const pts = kids(owner, owner === ser ? 'dPt' : 'dLbl').filter((x) => order.includes(Number(valOf(x, 'idx')))); if (!pts.length) continue; const end = pts.at(-1).nextSibling;
      for (const x of pts) kid(x, 'idx').setAttribute('val', String(order.indexOf(Number(valOf(x, 'idx')))));
      for (const x of pts.sort((a, b) => Number(valOf(a, 'idx')) - Number(valOf(b, 'idx')))) owner.insertBefore(x, end);
    }
  }
  if (series || categories || patch.switchRowCol) {
    if (!seriesInOrder(plotArea).sers.length) return null;   // 값이 하나도 없던 그래프 — 되살릴 계열 꼴이 없어 GenOffice 가 만든 것을 쓴다
    const out = axesOut(plotArea); data = setData(root, plotArea, patch, model, order); notes.push(...data.notes);
    if (freeAxis(plotArea, out)) notes.push('새 값이 고정된 축 범위를 넘어 그 축의 최댓값·최솟값을 자동으로 두었다');
  }
  const { plots, sers } = seriesInOrder(plotArea);
  const axes = kids(plotArea).filter((x) => /Ax$/.test(x.localName)); const byId = new Map(axes.map((x) => [valOf(x, 'axId'), x]));
  const main = kids(plots[0], 'axId').map((x) => byId.get(attr(x, 'val'))).filter(Boolean); const scatter = /^(?:scatter|bubble)Chart$/.test(plots[0]?.localName || '');
  const catAx = scatter ? main[0] : main.find((x) => x.localName !== 'valAx'), valAx = scatter ? main[1] : main.find((x) => x.localName === 'valAx');
  if (patch.title !== undefined && (patch.title ?? '') !== (model.title ?? '')) { setTitle(chart, patch.title, ORDER.chart); setVal(chart, 'autoTitleDeleted', patch.title ? 0 : 1, ORDER.chart); }
  for (const [ax, text, had] of [[catAx, patch.catAxisTitle, model.catAxis?.title], [valAx, patch.valAxisTitle, model.valAxis?.title]]) if (ax && text !== undefined && (text ?? '') !== (had ?? '')) setTitle(ax, text, ORDER.axis, ['l', 'r'].includes(valOf(ax, 'axPos')));
  if (patch.legendPos !== undefined) {
    const legend = kid(chart, 'legend');
    if (patch.legendPos === 'none' || patch.legendPos == null) drop(legend);
    else if (!legend) { const l = place(chart, cEl(doc, 'legend'), ORDER.chart); l.appendChild(cEl(doc, 'legendPos', { val: patch.legendPos })); l.appendChild(cEl(doc, 'overlay', { val: 0 })); }
    else if ((valOf(legend, 'legendPos') || 'r') !== patch.legendPos) { setVal(legend, 'legendPos', patch.legendPos, ORDER.legend); drop(kid(legend, 'layout')); }
  }
  if (patch.dataLabels !== undefined && !!patch.dataLabels !== !!model.dataLabels) setLabels(plots, !!patch.dataLabels);
  if (patch.gridlines === false) for (const ax of axes) { if (ax.localName === 'valAx') { drop(kid(ax, 'majorGridlines')); drop(kid(ax, 'minorGridlines')); } }
  else if (patch.gridlines && valAx && !kid(valAx, 'majorGridlines')) place(valAx, cEl(doc, 'majorGridlines'), ORDER.axis);
  if (patch.gapWidthPct != null) for (const p of plots) if (/^bar(?:3D)?Chart$/.test(p.localName)) setVal(p, 'gapWidth', Math.max(0, Math.min(500, Math.round(patch.gapWidthPct))), ORDER.plot);
  if (patch.holeSizePct != null) for (const p of plots) if (p.localName === 'doughnutChart') setVal(p, 'holeSize', Math.max(1, Math.min(90, Math.round(patch.holeSizePct))), ORDER.plot);
  if (patch.barDir && chartKindOf(model) !== 'comboBarLine') {
    const bars = plots.filter((p) => /^bar(?:3D)?Chart$/.test(p.localName) && valOf(p, 'barDir') !== patch.barDir);
    for (const p of bars) { setVal(p, 'barDir', patch.barDir, ORDER.plot); for (const x of kids(p, 'axId')) {
      const ax = byId.get(attr(x, 'val')); const at = { l: 'b', b: 'l', r: 't', t: 'r' }[valOf(ax, 'axPos')]; if (!ax || !at || ax.localName === 'serAx') continue; setVal(ax, 'axPos', at, ORDER.axis);
      const body = first(kid(ax, 'title'), 'bodyPr'); if (!body) continue; if (['l', 'r'].includes(at)) { body.setAttribute('rot', '-5400000'); body.setAttribute('vert', 'horz'); } else { body.removeAttribute('rot'); body.removeAttribute('vert'); }
    } }
  }
  if (Array.isArray(patch.colorScheme) && patch.colorScheme.length) {
    const pie = PIE_PLOTS.test(plots[0]?.localName || '') && valOf(plots[0], 'varyColors') !== '0' && patch.colorScheme.length > 1; const color = (i) => patch.colorScheme[i % patch.colorScheme.length];
    // 원형·도넛은 조각마다(계열 색 하나로 칠하면 모든 조각이 같은 색이 된다)
    if (pie) for (const s of sers) pointsOf(cacheOf(kid(s, 'val'))).forEach((_, i) => setPoint(s, i, color(i))); else sers.forEach((s, i) => { clearPoints(s); setSeriesColor(s, color(i)); });
  }
  for (const [si, pts] of Object.entries(patch.pointColors || {})) for (const [pi, c] of Object.entries(pts || {})) if (sers[si]) setPoint(sers[si], Number(pi), c);
  if (patch.numFmt != null) setNumFmt(plotArea, patch);
  return { data, notes };
}

/**
 * GenOffice 가 setChart 를 적용한 파일(file)에서, 종류를 바꾸지 않은 그래프를 '고치기 전 XML + patch' 로 되돌려 쓴다.
 * @param {Buffer} before 고치기 전 파일  @param {Array<{patch, slidePath, rId, chartPath, model}>} sites 그래프마다 하나(pptx-agency.mjs resolvePptxCharts)
 * @returns {Promise<string[]>} 영수증 알림
 */
export async function keepPptxCharts(file, before, sites) {
  const old = await JSZip.loadAsync(before), zip = await JSZip.loadAsync(await fs.readFile(file)); const notes = []; let touched = false;
  let types = await zip.file('[Content_Types].xml').async('string'); const oldTypes = await old.file('[Content_Types].xml').async('string');
  const typeOf = (part) => new RegExp(`<Override\\b[^>]*PartName="/${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*?(?:/>|></Override>)`).exec(oldTypes)?.[0];
  for (const s of sites) {
    // GenOffice 는 고친 그래프의 대체 텍스트를 제 표지(aislides-chart)로 덮는다 — 원래 글로
    const slide = zip.file(s.slidePath) && await xml(zip, s.slidePath);
    const nv = first(ancestor(children(slide, 'chart').find((c) => relAttribute(c, 'id')?.value === s.rId) || {}, ['graphicFrame']), 'cNvPr');
    if (nv && attr(nv, 'descr') === 'aislides-chart' && s.descr !== 'aislides-chart') { if (s.descr) nv.setAttribute('descr', s.descr); else nv.removeAttribute('descr'); zip.file(s.slidePath, serializer.serializeToString(slide)); touched = true; }
    // 글자 크기(fontSize)는 어느 길로 만든 그래프든 마지막에 넣는다. 여러 그래프를 한 번에 고치면 알림에 어느 그래프인지 적는다
    const setFonts = (d) => { const sizes = chartFontSize(s.patch.fontSize); if (sizes) notes.push(...setChartFonts(d.documentElement, sizes).map((n) => (sites.length > 1 ? `s_${/(\d+)\.xml$/.exec(s.slidePath)?.[1]}${s.model?.title ? ` 「${String(s.model.title).slice(0, 20)}」` : ''} 의 ${n}` : n))); };
    // GenOffice 가 새로 만든 그래프를 그대로 쓸 때(종류를 바꿈 등)도 숫자 꼴·글자 크기는 넣는다
    const formatNew = async () => {
      const { numFmt, fontSize } = s.patch; const d = (numFmt != null || fontSize != null) && await xml(zip, s.chartPath), area = d && kid(kid(d.documentElement, 'chart'), 'plotArea'); if (!area) return;
      if (numFmt != null) setNumFmt(area, s.patch); setFonts(d); zip.file(s.chartPath, serializer.serializeToString(d)); if (numFmt != null) await formatChartBook(zip, s.chartPath, d, s.patch); touched = true;
    };
    if (s.patch.kind != null && s.patch.kind !== chartKindOf(s.model)) { await formatNew(); continue; }
    const doc = old.file(s.chartPath) && await xml(old, s.chartPath);
    if (!doc || doc.documentElement.localName !== 'chartSpace' || !kid(kid(doc.documentElement, 'chart'), 'plotArea') || !zip.file(s.chartPath)) continue;
    const made = patchChart(doc, s.patch, s.model); if (!made) { await formatNew(); continue; }
    const { data } = made; notes.push(...made.notes); setFonts(doc);
    if (s.shared?.length) notes.push(`이 그래프는 다른 장(${s.shared.join(', ')})도 함께 쓴다(복제한 장) — 고친 내용이 그 장에도 보인다`);
    const now = await relationships(zip, s.chartPath), was = await relationships(old, s.chartPath); const internal = (r) => r && attr(r, 'TargetMode') !== 'External';
    if (data) {
      const id = relAttribute(kid((await xml(zip, s.chartPath)).documentElement, 'externalData'), 'id')?.value; const rel = now.byId.get(id);
      if (internal(rel)) zip.file(targetPart(zip, s.chartPath, attr(rel, 'Target')), await chartWorkbook(data.columns, data.n));
      let ext = kid(doc.documentElement, 'externalData');
      if (!ext) { ext = place(doc.documentElement, cEl(doc, 'externalData'), ORDER.chartSpace); ext.appendChild(cEl(doc, 'autoUpdate', { val: 0 })); }
      const had = relAttribute(ext, 'id'); ext.setAttributeNS(had?.namespaceURI || R_NS, had?.name || 'r:id', id);
    } else {
      // 값을 바꾸지 않았다 — 엑셀과 관계를 고치기 전 것으로(GenOffice 는 이때도 엑셀을 새로 쓰고 빈칸을 0 으로 만든다)
      const keep = new Set([...was.byId.values()].filter(internal).map((r) => targetPart(old, s.chartPath, attr(r, 'Target'))));
      for (const r of now.byId.values()) if (internal(r)) { const part = targetPart(zip, s.chartPath, attr(r, 'Target')); if (!keep.has(part) && !old.file(part)) zip.remove(part); }
      for (const part of keep) if (old.file(part)) { zip.file(part, await old.file(part).async('nodebuffer')); const t = typeOf(part); if (t && !types.includes(`PartName="/${part}"`)) types = types.replace('</Types>', () => t + '</Types>'); }
      const rp = relsPart(s.chartPath); if (old.file(rp)) zip.file(rp, await old.file(rp).async('nodebuffer')); else zip.remove(rp);
      if (s.patch.numFmt != null) await formatChartBook(zip, s.chartPath, doc, s.patch);
    }
    zip.file(s.chartPath, serializer.serializeToString(doc)); touched = true;
  }
  zip.file('[Content_Types].xml', types);
  if (touched) await fs.writeFile(file, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return notes;
}

// ── [hwpx-cowork] 2026-12-30 PPTX applyTheme — 말한 테마 색·글꼴만 바꾼다 ─────────────────────────────────────────────
// GenOffice 의 applyTheme 은 테마를 고친 뒤 슬라이드에 직접 지정한 색까지 새 팔레트로 옮긴다(pptx-engine theme-apply.ts remapDeckColors — 무채색은 dk·lt 로, 나머지는 색상 무리로).
// 강조색 하나만 바꿔도 #212121·#636B76 글이 #000000 이 됐다. PowerPoint 는 테마를 따르는 색만 바뀐다 → 테마 부품만 새 것을 쓰고 나머지는 고치기 전 파일로 되돌린다
const THEME_PART = /^ppt\/theme\/theme\d+\.xml$/;
/** 옛 테마 색과 같은 색을 직접 지정한 곳 — 테마를 따르지 않아 옛 색으로 남는다 → 알림 한 줄(없으면 []) */
export async function themeColorNotes(before, colors) {
  const zip = await JSZip.loadAsync(before); const old = new Map(), seen = new Map(); const hex = (v) => String(v || '').trim().replace(/^#/, '').toUpperCase();
  for (const part of Object.keys(zip.files).filter((n) => /^ppt\/slideMasters\/_rels\/[^/]+\.rels$/.test(n))) for (const m of (await zip.file(part).async('string')).matchAll(/theme\/(theme\d+\.xml)"/g)) {
    const scheme = first(await xml(zip, `ppt/theme/${m[1]}`), 'clrScheme');
    for (const [key, to] of Object.entries(colors || {})) { const c = kids(kid(scheme, key))[0]; const was = hex(attr(c, 'lastClr') || attr(c, 'val')); if (/^[0-9A-F]{6}$/.test(was) && was !== hex(to)) old.set(was, key); }
  }
  if (!old.size) return [];
  const slides = Object.keys(zip.files).map((n) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(n)).filter(Boolean).sort((a, b) => a[1] - b[1]);
  for (const [part, no] of slides) for (const m of (await zip.file(part).async('string')).matchAll(/<a:srgbClr\b[^>]*?\bval="([0-9A-Fa-f]{6})"/g)) { const c = m[1].toUpperCase(); if (!old.has(c)) continue; const s = seen.get(c) || { n: 0, at: new Set() }; s.n++; s.at.add('s_' + no); seen.set(c, s); }
  return seen.size ? [`직접 지정한 색은 그대로 두었다 — 옛 테마 색과 같은 색을 직접 지정한 곳: ${[...seen].map(([c, s]) => `${old.get(c)} #${c} ${s.n}곳(${[...s.at].slice(0, 6).join(', ')}${s.at.size > 6 ? ' 외' : ''})`).join(' · ')}. 함께 바꾸려면 그 요소의 색을 고친다`] : [];
}
/** GenOffice 가 applyTheme 을 적용한 파일(file)에서 테마 부품만 남기고 나머지는 고치기 전(before)으로 */
export async function keepPptxTheme(file, before) {
  const old = await JSZip.loadAsync(before), now = await JSZip.loadAsync(await fs.readFile(file));
  for (const part of Object.keys(now.files).filter((n) => THEME_PART.test(n))) if (old.file(part)) old.file(part, await now.file(part).async('nodebuffer'));
  await fs.writeFile(file, await old.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}
