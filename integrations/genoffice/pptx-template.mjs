// [hwpx-cowork] PPTX 템플릿 적용 — 다른 PPTX(첨부)의 테마·슬라이드 마스터·레이아웃을 이 덱으로 옮기고 슬라이드를 새 레이아웃에 다시 잇는다(2026-12-02).
//
// 왜: 운영 문서 o61374b670cbf 요청 #3 '첨부의 원본 테마 슬라이드 마스터까지 적용해서 해당 ppt 처럼' 이 실패했다. GenOffice 의 슬라이드 op 에는
// 다른 파일의 마스터를 가져오는 op 가 없다(applyTheme 은 색·글꼴만, setSlideLayout 은 이 덱 안의 레이아웃만 — 원본 엔진 pptx-engine 의
// importLayoutChain 은 빈 덱에 슬라이드를 붙일 때만 쓰는 앱 안 길이다). 그래서 사용자 지시(2026-12-02 '도구 추가 및 서버 엔진 변경')로 우리 op 하나를 더했다.
// PowerPoint 의 [디자인 → 테마 찾아보기(다른 프레젠테이션)] 과 같은 뜻이다:
//  1) 이 덱의 슬라이드 마스터·그 레이아웃·그 테마를 빼고(노트·유인물 마스터와 그 테마는 그대로) 원본의 마스터·레이아웃·테마와 그 그림을 새 이름으로 들인다
//  2) 슬라이드 크기도 원본 것으로 바꾼다(2026-12-16 사용자 지시 — 'HWPX 의 용지 크기를 바꾸는 구역 설정과 같다'). 마스터·레이아웃은 원본 그대로,
//     이 덱의 슬라이드 위 내용은 PowerPoint 의 '맞춤 확인'처럼 한 비율로 줄이거나 늘려 새 장 가운데에 둔다(가로세로 비율 그대로 — 그림이 늘어나지 않게).
//     op.slideSize 'keep' 이면 예전처럼 이 덱 크기를 두고 들인 마스터·레이아웃을 비율대로 맞춘다
//  3) 슬라이드마다 새 레이아웃 하나에 다시 잇는다: 지정(slides[i]) > 같은 이름 레이아웃 > 지정 기본(layout) > 원본의 빈(blank) 레이아웃 > 첫 레이아웃
// 슬라이드의 자리 표시자(p:ph)는 새 레이아웃의 같은 종류·번호를 따른다(OOXML 상속 규칙 그대로).
import { promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const T = {
  master: `${REL}/slideMaster`, layout: `${REL}/slideLayout`, theme: `${REL}/theme`,
};
const CT = {
  master: 'application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml',
  layout: 'application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml',
  theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
};
const MEDIA_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', svg: 'image/svg+xml', emf: 'image/x-emf', wmf: 'image/x-wmf', wdp: 'image/vnd.ms-photo', jfif: 'image/jpeg' };

export class TemplateError extends Error {
  constructor(code, message) { super(message); this.name = 'TemplateError'; this.code = code; }
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const unesc = (s) => String(s).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const relsPathFor = (p) => `${path.posix.dirname(p)}/_rels/${path.posix.basename(p)}.rels`;
const resolveTarget = (from, target) => (String(target).startsWith('/') ? path.posix.normalize(String(target)) : path.posix.normalize(path.posix.join(path.posix.dirname(from), target))).replace(/^\/+/, '');
const relTarget = (from, to) => path.posix.relative(path.posix.dirname(from), to);

/** .rels → [{id,type,target,external,raw}] */
function parseRels(xml) {
  const out = [];
  for (const m of String(xml || '').matchAll(/<Relationship\b([^>]*?)\/?>/g)) {
    const a = m[1];
    const get = (k) => { const x = new RegExp(`\\b${k}="([^"]*)"`).exec(a); return x ? unesc(x[1]) : null; };
    out.push({ id: get('Id'), type: get('Type'), target: get('Target'), external: get('TargetMode') === 'External', raw: m[0] });
  }
  return out;
}
const relsXml = (rels) => '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + rels.map((r) => `<Relationship Id="${esc(r.id)}" Type="${esc(r.type)}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('') + '</Relationships>';

async function text(zip, p) { const f = zip.file(p); return f ? f.async('string') : null; }

/** [Content_Types].xml 의 Override·Default */
function parseTypes(xml) {
  const overrides = new Map(); const defaults = new Map();
  // 속성 차례·꼴(<x …/>·<x …></x>)과 상관없이 읽는다 — 다시 쓸 때 빠지는 항목이 없게
  const attr = (s, n) => { const m = new RegExp(`\\b${n}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(s); return m ? unesc(m[1] ?? m[2]) : null; };
  for (const m of xml.matchAll(/<Override\b([^>]*?)\/?>/g)) { const p = attr(m[1], 'PartName'); const c = attr(m[1], 'ContentType'); if (p && c) overrides.set(p.replace(/^\//, ''), c); }
  for (const m of xml.matchAll(/<Default\b([^>]*?)\/?>/g)) { const e = attr(m[1], 'Extension'); const c = attr(m[1], 'ContentType'); if (e && c) defaults.set(e.toLowerCase(), c); }
  return { overrides, defaults };
}
function typesXml({ overrides, defaults }) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + [...defaults].map(([e, c]) => `<Default Extension="${esc(e)}" ContentType="${esc(c)}"/>`).join('')
    + [...overrides].map(([p, c]) => `<Override PartName="/${esc(p)}" ContentType="${esc(c)}"/>`).join('') + '</Types>';
}

const sldSize = (presXml) => {
  const el = /<p:sldSz\b[^>]*>/.exec(presXml)?.[0];
  const cx = Number(/\bcx="(\d+)"/.exec(el || '')?.[1]); const cy = Number(/\bcy="(\d+)"/.exec(el || '')?.[1]);
  return cx > 0 && cy > 0 ? { cx, cy } : null;
};
const layoutName = (xml) => unesc(/<p:cSld\b[^>]*\bname="([^"]*)"/.exec(xml || '')?.[1] ?? '');
const layoutType = (xml) => /<p:sldLayout\b[^>]*\btype="([^"]+)"/.exec(xml || '')?.[1] || null;

/**
 * 마스터·레이아웃 XML 의 자리·크기·글자 크기를 비율대로(fx = 가로, fy = 세로, ff = 글자·선).
 * 무리 좌표계(a:chOff·a:chExt)도 같은 비율이라 안쪽 도형 자리는 그대로 맞는다. 사용자 도형 경로(a:path)는 자기 좌표라 두지 않는다
 */
export function scalePartXml(xml, fx, fy, ff = Math.min(fx, fy)) {
  if (Math.abs(fx - 1) < 1e-6 && Math.abs(fy - 1) < 1e-6) return xml;
  const n = (v, f) => String(Math.round(Number(v) * f));
  const attr = (tag, names, f) => (s) => s.replace(new RegExp(`(<${tag}\\b[^>]*>)`, 'g'), (el) => el.replace(new RegExp(`\\b(${names})="(-?\\d+)"`, 'g'), (all, k, v) => `${k}="${typeof f === 'function' ? f(k, v) : n(v, f)}"`));
  const xy = (k, v) => (/^(x|cx)$/.test(k) ? n(v, fx) : n(v, fy));
  let s = xml;
  s = attr('a:off', 'x|y', xy)(s); s = attr('a:ext', 'cx|cy', xy)(s);
  s = attr('a:chOff', 'x|y', xy)(s); s = attr('a:chExt', 'cx|cy', xy)(s);
  // 글자 크기·자간·간격(1/100pt) — 1pt(100) 아래로는 줄이지 않는다
  // [hwpx-cowork] 2026-12-30 비율로 바뀐 글자 크기는 0.5pt 단위로 내린다(사용자 지시 — 50.80cm 서식의 58pt 가 33.87cm 덱에서 38.67pt 가 됐다 → 38.5pt. 내림이라 상자를 넘지 않는다).
  // 글자 비율이 1(0.1% 안쪽 — 와이드스크린은 파일마다 폭이 12192000·12188825 처럼 조금 다르다)이면 원래 크기(14.6pt 같은 값)를 그대로 둔다.
  // 1.0005 = 그 폭 차이의 몫 — 24pt 의 2/3 이 15.99pt 로 셈해져 15.5pt 로 떨어지지 않게
  const same = Math.abs(ff - 1) < 1e-3;
  const font = (k, v) => (same ? v : String(Math.max(100, k === 'sz' ? Math.floor((Number(v) * ff * 1.0005) / 50) * 50 : Math.round(Number(v) * ff))));
  for (const tag of ['a:rPr', 'a:defRPr', 'a:endParaRPr']) s = attr(tag, 'sz|kern', font)(s);
  for (const tag of ['a:rPr', 'a:defRPr', 'a:endParaRPr']) s = attr(tag, 'spc', (k, v) => String(Math.round(Number(v) * ff)))(s);
  s = attr('a:spcPts', 'val', ff)(s); s = attr('a:buSzPts', 'val', ff)(s);
  s = attr('a:ln', 'w', ff)(s);
  s = attr('a:bodyPr', 'lIns|rIns', fx)(s); s = attr('a:bodyPr', 'tIns|bIns', fy)(s);
  for (let i = 1; i <= 9; i++) s = attr(`a:lvl${i}pPr`, 'marL|indent|defTabSz', fx)(s);
  s = attr('a:pPr', 'marL|indent|defTabSz', fx)(s);
  s = attr('a:tab', 'pos', fx)(s);
  s = attr('a:gridCol', 'w', fx)(s); s = attr('a:tr', 'h', fy)(s);
  // [hwpx-cowork] 2026-12-30 그림자·번짐·입체의 길이와 표 칸 여백도 같은 비율로 — 두면 줄인 장에서 그림자가 상자에 견줘 커진다
  for (const tag of ['a:outerShdw', 'a:innerShdw', 'a:reflection', 'a:prstShdw']) s = attr(tag, 'blurRad|dist', ff)(s);
  for (const tag of ['a:glow', 'a:softEdge', 'a:blur']) s = attr(tag, 'rad', ff)(s);
  for (const tag of ['a:bevel', 'a:bevelT', 'a:bevelB']) s = attr(tag, 'w|h', ff)(s);
  s = attr('a:sp3d', 'extrusionH|contourW|z', ff)(s); s = attr('a:bodyPr', 'spcCol', fx)(s);
  s = attr('a:tcPr', 'marL|marR', fx)(s); s = attr('a:tcPr', 'marT|marB', fy)(s);
  return Math.abs(fx - 1) < 1e-3 && Math.abs(fy - 1) < 1e-3 ? s : defaultInsets(s, fx, fy);
}

/**
 * [hwpx-cowork] 2026-12-30 여백을 적지 않은 글상자·표 칸은 PowerPoint 기본값(좌우 0.1in·위아래 0.05in)이라 비율로 줄여도 그대로 남아 글 자리가 좁아졌다 — 줄인 기본값을 적는다.
 * 레이아웃·마스터에서 물려받는 자리 표시자는 두고(마스터 자신의 것만 적는다), 적힌 여백은 앞에서 비율로 바꿨다
 */
function defaultInsets(xml, fx, fy) {
  const add = (el, sides) => sides.reduce((out, [k, v, f]) => (new RegExp(`\\s${k}="`).test(out) ? out : out.replace(/\s*(\/?)>$/, ` ${k}="${Math.round(v * f)}"$1>`)), el);
  const INS = [['lIns', 91440, fx], ['tIns', 45720, fy], ['rIns', 91440, fx], ['bIns', 45720, fy]], MAR = [['marL', 91440, fx], ['marR', 91440, fx], ['marT', 45720, fy], ['marB', 45720, fy]];
  const master = /<p:sldMaster\b/.test(xml);
  return xml.replace(/<p:sp(?=[\s>])[\s\S]*?<\/p:sp>/g, (sp) => (/<p:ph\b/.test(sp) && !master ? sp : sp.replace(/<a:bodyPr\b[^>]*>/, (el) => add(el, INS))))
    .replace(/<a:tc(?=[\s>])[\s\S]*?<\/a:tc>/g, (tc) => (/<a:tcPr\b/.test(tc) ? tc.replace(/<a:tcPr\b[^>]*>/, (el) => add(el, MAR)) : tc.replace(/(<a:extLst\b[\s\S]*?<\/a:extLst>)?<\/a:tc>$/, (end) => add('<a:tcPr/>', MAR) + end)));
}

/**
 * 슬라이드 XML 의 맨 위 개체(spTree 바로 아래 — 묶음은 묶음 자리만)의 자리를 dx·dy 만큼 옮긴다.
 * 개체 안 무리 좌표(묶음 속 도형)는 묶음의 chOff 를 따르므로 두고, 대체 내용(mc:AlternateContent)의 갈래는 모두 옮긴다
 */
export function shiftTopLevel(xml, dx, dy) {
  if (!dx && !dy) return xml;
  const start = /<p:spTree\b[^>]*>/.exec(xml); if (!start) return xml;
  const SHAPE = /^(p:sp|p:pic|p:graphicFrame|p:grpSp|p:cxnSp|p:contentPart)$/;
  const stack = []; let out = ''; let last = 0;
  const re = /<(\/?)([A-Za-z][\w.:-]*)\b[^>]*?(\/?)>/g; re.lastIndex = start.index + start[0].length;
  for (let m; (m = re.exec(xml));) {
    const [tag, close, name, self] = m;
    if (close) { if (name === 'p:spTree' && !stack.length) break; stack.pop(); continue; }
    if (name === 'a:off' && stack.filter((n) => SHAPE.test(n)).length === 1) {
      const moved = tag.replace(/\b(x|y)="(-?\d+)"/g, (all, k, v) => `${k}="${Math.round(Number(v) + (k === 'x' ? dx : dy))}"`);
      out += xml.slice(last, m.index) + moved; last = m.index + tag.length;
    }
    if (!self && !/^<\?/.test(tag)) stack.push(name);
  }
  return out + xml.slice(last);
}

/** 원본 덱을 연다 — 마스터 차례(presentation.xml 의 sldMasterIdLst)·그 레이아웃 이름·크기 */
export async function readTemplate(bytes) {
  let zip;
  try { zip = await JSZip.loadAsync(bytes); } catch { throw new TemplateError('NOT_PPTX', '템플릿 첨부가 PPTX(zip) 파일이 아닙니다'); }
  const pres = await text(zip, 'ppt/presentation.xml');
  if (!pres) throw new TemplateError('NOT_PPTX', '템플릿 첨부에 ppt/presentation.xml 이 없습니다(PPTX 가 아님)');
  const presRels = parseRels(await text(zip, 'ppt/_rels/presentation.xml.rels'));
  const masterIds = [...pres.matchAll(/<p:sldMasterId\b[^>]*?\br:id="([^"]+)"/g)].map((m) => m[1]);
  const masters = [];
  for (const rid of masterIds) {
    const r = presRels.find((x) => x.id === rid && x.type === T.master);
    if (!r) continue;
    const mp = resolveTarget('ppt/presentation.xml', r.target);
    const mx = await text(zip, mp);
    if (!mx) continue;
    const mrels = parseRels(await text(zip, relsPathFor(mp)));
    const layoutIds = [...mx.matchAll(/<p:sldLayoutId\b[^>]*?\br:id="([^"]+)"/g)].map((m) => m[1]);
    const layouts = [];
    for (const lid of layoutIds) {
      const lr = mrels.find((x) => x.id === lid && x.type === T.layout);
      if (!lr) continue;
      const lp = resolveTarget(mp, lr.target);
      const lx = await text(zip, lp);
      if (lx) layouts.push({ path: lp, name: layoutName(lx), type: layoutType(lx) });
    }
    masters.push({ path: mp, layouts });
  }
  if (!masters.length) throw new TemplateError('NO_MASTER', '템플릿 첨부에 슬라이드 마스터가 없습니다');
  return { zip, pres, presRels, masters, size: sldSize(pres) };
}

/** 덱의 슬라이드 수(presentation.xml 의 sldIdLst) */
export async function pptxSlideCount(file) {
  const zip = await JSZip.loadAsync(await fs.readFile(file));
  return [...String(await text(zip, 'ppt/presentation.xml') || '').matchAll(/<p:sldId\b/g)].length;
}

/** 슬라이드 하나에 이을 원본 레이아웃(경로) 고르기 */
function pickLayout(all, want) {
  if (want == null || want === '') return null;
  if (typeof want === 'number' || /^\d+$/.test(String(want))) return all[Number(want)] || null;
  const w = String(want).trim().toLowerCase();
  return all.find((l) => l.name.toLowerCase() === w) || all.find((l) => (l.type || '').toLowerCase() === w) || null;
}
const defaultLayout = (all) => all.find((l) => l.type === 'blank') || all.find((l) => /blank|빈/i.test(l.name)) || all[0];

/**
 * 검사만(dry_run) — 원본을 열어 레이아웃 이름을 확인하고 계획 줄을 돌려준다
 * @param {Buffer} templateBytes
 * @param {{layout?:string|number, slides?:Array<{slide:number, layout:string|number}>}} op
 * @param {number} slideCount 이 덱의 슬라이드 수(slides[].slide 검사)
 */
export async function planTemplate(templateBytes, op = {}, slideCount = Infinity) {
  const tpl = await readTemplate(templateBytes);
  const all = tpl.masters.flatMap((m) => m.layouts);
  if (!all.length) throw new TemplateError('NO_LAYOUT', '템플릿 첨부의 마스터에 레이아웃이 없습니다');
  const bad = [];
  if (op.layout != null && !pickLayout(all, op.layout)) bad.push(`layout '${op.layout}'`);
  for (const [i, s] of (Array.isArray(op.slides) ? op.slides : []).entries()) {
    if (!Number.isInteger(s?.slide) || s.slide < 0 || s.slide >= slideCount) bad.push(`slides[${i}].slide ${JSON.stringify(s?.slide)}(0부터 슬라이드 차례 — 이 덱은 ${slideCount}장)`);
    else if (!pickLayout(all, s.layout)) bad.push(`slides[${i}].layout '${s?.layout}'`);
  }
  if (bad.length) throw new TemplateError('BAD_LAYOUT', `템플릿에 없는 레이아웃·슬라이드입니다: ${bad.join(', ')} — 쓸 수 있는 레이아웃: ${all.map((l, i) => `${i}:${l.name}${l.type ? `(${l.type})` : ''}`).join(', ')}`);
  return { layouts: all.map((l, i) => ({ index: i, name: l.name, type: l.type })), size: tpl.size };
}

/**
 * 템플릿 적용 — target(파일 경로)을 그 자리에서 고친다.
 * @param {string} targetPath 이 덱(.pptx)
 * @param {Buffer} templateBytes 원본(.pptx)
 * @param {{layout?:string|number, slides?:Array<{slide:number, layout:string|number}>, slideSize?:'template'|'keep'}} op
 * @returns {Promise<{masters:number, layouts:string[], slides:Array<{slide:number, layout:string}>, scale:{x:number,y:number}|null}>}
 */
export async function applyTemplate(targetPath, templateBytes, op = {}) {
  const zip = await JSZip.loadAsync(await fs.readFile(targetPath));
  let pres = await text(zip, 'ppt/presentation.xml');
  if (!pres) throw new TemplateError('NOT_PPTX', '이 문서에 ppt/presentation.xml 이 없습니다');
  await planTemplate(templateBytes, op, [...pres.matchAll(/<p:sldId\b/g)].length);   // 레이아웃 이름·슬라이드 차례 검사(틀리면 아무것도 쓰지 않음)
  const tpl = await readTemplate(templateBytes);
  const presRelsPath = 'ppt/_rels/presentation.xml.rels';
  let presRels = parseRels(await text(zip, presRelsPath));
  const types = parseTypes(await text(zip, '[Content_Types].xml') || '');
  const tTypes = parseTypes(await text(tpl.zip, '[Content_Types].xml') || '');
  const size = sldSize(pres); const tsize = tpl.size;
  // 슬라이드 크기: 기본 = 원본 크기로(이 덱의 슬라이드 내용을 맞춤), slideSize:'keep' = 이 덱 크기 그대로(들인 마스터·레이아웃을 비율대로)
  const resize = op.slideSize !== 'keep' && size && tsize && (size.cx !== tsize.cx || size.cy !== tsize.cy);
  const fx = !resize && size && tsize ? size.cx / tsize.cx : 1; const fy = !resize && size && tsize ? size.cy / tsize.cy : 1;

  // 1) 이 덱의 슬라이드 마스터·레이아웃·마스터 테마를 뺀다(노트·유인물 마스터가 쓰는 테마는 남긴다)
  const keepThemes = new Set();
  for (const r of presRels) {
    if (r.type === T.master) continue;
    const p = resolveTarget('ppt/presentation.xml', r.target);
    if (/notesMaster|handoutMaster/.test(r.type)) for (const x of parseRels(await text(zip, relsPathFor(p)))) if (x.type === T.theme) keepThemes.add(resolveTarget(p, x.target));
  }
  const drop = new Set();
  for (const r of presRels.filter((x) => x.type === T.master)) {
    const mp = resolveTarget('ppt/presentation.xml', r.target);
    drop.add(mp);
    for (const x of parseRels(await text(zip, relsPathFor(mp)))) {
      const p = resolveTarget(mp, x.target);
      if (x.type === T.layout) drop.add(p);
      if (x.type === T.theme && !keepThemes.has(p)) drop.add(p);
    }
  }
  // 슬라이드의 옛 레이아웃 이름(같은 이름 레이아웃으로 잇기)
  const slideOrder = [];
  const sldIds = [...pres.matchAll(/<p:sldId\b[^>]*?\br:id="([^"]+)"/g)].map((m) => m[1]);
  for (const rid of sldIds) {
    const r = presRels.find((x) => x.id === rid);
    if (!r) continue;
    const sp = resolveTarget('ppt/presentation.xml', r.target);
    const srels = parseRels(await text(zip, relsPathFor(sp)));
    const lr = srels.find((x) => x.type === T.layout);
    const oldName = lr ? layoutName(await text(zip, resolveTarget(sp, lr.target))) : '';
    slideOrder.push({ path: sp, oldName });
  }
  for (const p of drop) { zip.remove(p); zip.remove(relsPathFor(p)); types.overrides.delete(p); }

  // 2) 원본 마스터·레이아웃·테마와 그 딸린 파일(그림 등)을 새 이름으로 들인다
  const used = new Set(Object.keys(zip.files));
  const fresh = (dir, base, ext) => { for (let i = 1; ; i++) { const p = `${dir}/${base}${i}${ext}`; if (!used.has(p)) { used.add(p); return p; } } };
  const moved = new Map();   // 원본 경로 → 새 경로
  const queue = [];
  const plan = (src, kind) => {
    if (moved.has(src)) return moved.get(src);
    const ext = path.posix.extname(src); const dir = path.posix.dirname(src);
    let dst;
    if (kind === 'master') dst = fresh('ppt/slideMasters', 'slideMaster', '.xml');
    else if (kind === 'layout') dst = fresh('ppt/slideLayouts', 'slideLayout', '.xml');
    else if (kind === 'theme') dst = fresh('ppt/theme', 'theme', '.xml');
    else if (/^ppt\/media$/.test(dir)) dst = fresh('ppt/media', 'tplimage', ext.toLowerCase());
    else dst = fresh(dir, path.posix.basename(src, ext).replace(/\d+$/, '') || 'part', ext);
    moved.set(src, dst); queue.push({ src, dst, kind });
    return dst;
  };
  const kindOf = (type) => (type === T.master ? 'master' : type === T.layout ? 'layout' : type === T.theme ? 'theme' : 'other');
  for (const m of tpl.masters) plan(m.path, 'master');
  for (let i = 0; i < queue.length; i++) {
    const { src, dst, kind } = queue[i];
    const srcRels = parseRels(await text(tpl.zip, relsPathFor(src)));
    const out = [];
    for (const r of srcRels) {
      if (r.external) { out.push(r); continue; }
      const p = resolveTarget(src, r.target);
      if (!tpl.zip.file(p)) continue;   // 없는 대상은 버린다
      if (r.type.endsWith('/slide') || r.type.endsWith('/notesSlide')) continue;   // 마스터가 슬라이드를 가리키는 일은 없지만 막는다
      const np = plan(p, kindOf(r.type));
      out.push({ ...r, target: relTarget(dst, np) });
    }
    const raw = await tpl.zip.file(src).async('nodebuffer');
    let body = raw;
    if ((kind === 'master' || kind === 'layout') && (fx !== 1 || fy !== 1)) body = Buffer.from(scalePartXml(raw.toString('utf8'), fx, fy), 'utf8');
    zip.file(dst, body);
    if (srcRels.length) zip.file(relsPathFor(dst), relsXml(out));
    // 내용 형식: 원본의 Override(같은 부분) → 원본 Default(확장자) → 알려진 그림
    const ext = path.posix.extname(dst).slice(1).toLowerCase();
    const ct = kind === 'master' ? CT.master : kind === 'layout' ? CT.layout : kind === 'theme' ? CT.theme : tTypes.overrides.get(src) || null;
    if (ct) types.overrides.set(dst, ct);
    else if (!types.defaults.has(ext)) types.defaults.set(ext, tTypes.defaults.get(ext) || MEDIA_MIME[ext] || 'application/octet-stream');
  }

  // 3) presentation.xml — 마스터 목록·관계(옛 마스터 관계를 빼고 새 마스터를 원본 차례로), 덱 테마 관계는 첫 마스터의 테마로
  const firstMasterTheme = parseRels(await text(zip, relsPathFor(moved.get(tpl.masters[0].path)))).find((x) => x.type === T.theme);
  const themeOfMaster = firstMasterTheme ? resolveTarget(moved.get(tpl.masters[0].path), firstMasterTheme.target) : null;
  // 덱 테마 관계는 늘 새 첫 마스터의 테마로(옛 테마를 노트·유인물 마스터가 써서 남겼어도 덱은 새 테마를 가리킨다)
  presRels = presRels.filter((x) => x.type !== T.master && !(x.type === T.theme && (themeOfMaster || drop.has(resolveTarget('ppt/presentation.xml', x.target)))));
  const ids = new Set(presRels.map((r) => r.id));
  const nextRid = () => { for (let i = 1; ; i++) if (!ids.has(`rId${i}`)) { ids.add(`rId${i}`); return `rId${i}`; } };
  const masterEntries = [];
  // 마스터·레이아웃 id(2147483648 이상, 덱 전체에서 겹치지 않음): 원본 값을 그대로 쓴다 — 옛 마스터는 모두 뺐다
  const tplMasterIds = [...tpl.pres.matchAll(/<p:sldMasterId\b([^>]*?)\/?>/g)].map((m) => ({ id: /\bid="(\d+)"/.exec(m[1])?.[1], rid: /\br:id="([^"]+)"/.exec(m[1])?.[1] }));
  for (const m of tpl.masters) {
    const rid = nextRid();
    presRels.push({ id: rid, type: T.master, target: relTarget('ppt/presentation.xml', moved.get(m.path)), external: false });
    const srcRid = tpl.presRels.find((r) => r.type === T.master && resolveTarget('ppt/presentation.xml', r.target) === m.path)?.id;
    const id = tplMasterIds.find((x) => x.rid === srcRid)?.id || String(2147483648 + masterEntries.length * 1000);
    masterEntries.push(`<p:sldMasterId id="${id}" r:id="${rid}"/>`);
  }
  if (themeOfMaster) presRels.push({ id: nextRid(), type: T.theme, target: relTarget('ppt/presentation.xml', themeOfMaster), external: false });
  pres = pres.replace(/<p:sldMasterIdLst\b[^>]*>[\s\S]*?<\/p:sldMasterIdLst>|<p:sldMasterIdLst\b[^>]*\/>/, `<p:sldMasterIdLst>${masterEntries.join('')}</p:sldMasterIdLst>`);
  // [hwpx-cowork 2026-12-16] 원본의 덱 기본 글 모양(defaultTextStyle — 맞춤·글꼴·크기)도 들인다(크기는 마스터와 같은 비율). 마스터·레이아웃·도형의 글 중
  // 맞춤·크기를 주지 않은 글은 이 값을 따른다 — 빼면 원본에서 가운데였던 글상자 글이 새 덱(왼쪽 기본)에서 왼쪽으로 간다(실제 평가: 대학 서식 끝 장 '감사합니다')
  const tplDefault = /<p:defaultTextStyle\b[^>]*>[\s\S]*?<\/p:defaultTextStyle>|<p:defaultTextStyle\b[^>]*\/>/.exec(tpl.pres)?.[0];
  if (tplDefault) {
    const scaled = scalePartXml(tplDefault, fx, fy);
    const had = /<p:defaultTextStyle\b[^>]*>[\s\S]*?<\/p:defaultTextStyle>|<p:defaultTextStyle\b[^>]*\/>/;
    if (had.test(pres)) pres = pres.replace(had, () => scaled);
    else {
      // 자리 = 스키마 차례(kinsoku 뒤, modifyVerifier·extLst 앞)
      const at = /<p:modifyVerifier\b|<p:extLst\b|<\/p:presentation>/.exec(pres);
      if (at) pres = pres.slice(0, at.index) + scaled + pres.slice(at.index);
    }
  }
  let fit = null;
  if (resize) {
    // 크기 요소째 원본 것으로(type="screen4x3" 같은 이름표도 함께)
    const tplSz = /<p:sldSz\b[^>]*\/?>(?:<\/p:sldSz>)?/.exec(tpl.pres)?.[0];
    pres = pres.replace(/<p:sldSz\b[^>]*\/?>(?:<\/p:sldSz>)?/, () => tplSz);
    const f = Math.min(tsize.cx / size.cx, tsize.cy / size.cy);
    const dx = Math.round((tsize.cx - size.cx * f) / 2), dy = Math.round((tsize.cy - size.cy * f) / 2);
    for (const s of slideOrder) {
      const x = await text(zip, s.path); if (x == null) continue;
      zip.file(s.path, shiftTopLevel(scalePartXml(x, f, f), dx, dy));
    }
    fit = { f: Number(f.toFixed(4)), dx, dy };
  }
  zip.file('ppt/presentation.xml', pres);
  zip.file(presRelsPath, relsXml(presRels));

  // 4) 슬라이드마다 새 레이아웃
  const allLayouts = tpl.masters.flatMap((m) => m.layouts).map((l) => ({ ...l, dst: moved.get(l.path) }));
  const base = pickLayout(allLayouts, op.layout) || defaultLayout(allLayouts);
  const per = new Map((Array.isArray(op.slides) ? op.slides : []).map((s) => [s.slide, pickLayout(allLayouts, s.layout)]));
  const linked = [];
  for (const [i, s] of slideOrder.entries()) {
    const l = per.get(i) || allLayouts.find((x) => x.name && x.name === s.oldName) || base;
    const rp = relsPathFor(s.path);
    const rels = parseRels(await text(zip, rp));
    const had = rels.find((x) => x.type === T.layout);
    const target = relTarget(s.path, l.dst);
    let freeId = null;
    if (!had) { const taken = new Set(rels.map((x) => x.id)); for (let k = 1; !freeId; k++) if (!taken.has(`rId${k}`)) freeId = `rId${k}`; }
    const next = had ? rels.map((x) => (x === had ? { ...x, target } : x)) : [...rels, { id: freeId, type: T.layout, target, external: false }];
    zip.file(rp, relsXml(next));
    linked.push({ slide: i, layout: l.name });
  }

  zip.file('[Content_Types].xml', typesXml(types));
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  await fs.writeFile(targetPath, bytes);
  return { masters: tpl.masters.length, layouts: allLayouts.map((l) => l.name), slides: linked, scale: fx !== 1 || fy !== 1 ? { x: Number(fx.toFixed(4)), y: Number(fy.toFixed(4)) } : null,
    size: resize ? { from: size, to: tsize, fit } : null };
}
