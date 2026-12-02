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
