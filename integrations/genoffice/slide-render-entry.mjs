// [hwpx-cowork] 2026-12-16 PPT 쪽 그림 미리보기 — 사용자 지시 'PPT 쪽 그림 미리보기 설계해서 구현해줘'.
// GenOffice 슬라이드 앱이 화면·PDF 내보내기에 쓰는 것을 그대로 묶는다(GenOffice 코드는 고치지 않음 — build.mjs 'slide-render' → dist/slide-render.cjs):
//   배치 = @genoffice/pptx-render buildRenderSlide(슬라이드 앱 메인과 같은 시스템 글꼴 폭 — session-state getFontMetrics)
//   그림 = apps/slides/src/renderer/export-svg.ts renderSlideToSvg(PDF 내보내기의 벡터 길)
// GenOffice CLI 의 slides_render 는 숨은 GenOffice 앱(Electron)을 띄워 PDF 로 인쇄한 뒤 그림으로 바꾼다 — 서버에서는 무겁고 Electron 이 있어야 해서 쓰지 않는다.
// SVG → PNG 는 부르는 쪽(server/pptx-preview.js)이 resvg 로 한다. 모델 호출·네트워크 없음.
import './slide-render-shim.mjs';
import { openPptx } from '@genoffice/pptx-engine';
import { buildRenderSlide, imageSizeFromBytes } from '@genoffice/pptx-render';
import { findSystemFont, isFamilyInstalled } from '@genoffice/font-metrics';
import { getFontMetrics, makeMediaResolver, readSlideMedia } from '../../vendor/genoffice/apps/slides/src/main/session-state.ts';
import { renderSlideToSvg } from '../../vendor/genoffice/apps/slides/src/renderer/export-svg.ts';

/** 슬라이드 px 너비(GenOffice slides_render 의 scale 1 = 16:9 에서 960) — 배치는 이 눈금으로, 그림 크기는 resvg 가 늘린다 */
export const FIT_WIDTH_PX = 960;

/** PPTX 바이트 → { opened, count, widthPx, heightPx, size(EMU), hidden(숨긴 장 번호 0부터) } */
export async function openDeck(bytes) {
  const opened = await openPptx(new Uint8Array(bytes));
  const { cx, cy } = opened.deck.size;
  const heightPx = Math.round((FIT_WIDTH_PX * cy) / Math.max(cx, 1));
  return { opened, count: opened.deck.slides.length, widthPx: FIT_WIDTH_PX, heightPx, size: { cx, cy } };
}

const isData = (s) => typeof s === 'string' && s.startsWith('data:');

/** 그림 자료 URL(앱의 genoffice-slide-media://) → data: URL. 앱이 화면에 보낼 때와 같은 바꾸기(TIFF → PNG, 테마 색 SVG, JPEG 방향) */
function mediaResolver(opened, slidePath) {
  const inner = makeMediaResolver(opened, slidePath);
  const memo = new Map();
  return (ref) => {
    const url = inner(ref);
    if (!url || isData(url)) return url;
    if (memo.has(url)) return memo.get(url);
    const got = readSlideMedia(url);
    const out = got ? `data:${got.mime};base64,${Buffer.from(got.body).toString('base64')}` : undefined;
    memo.set(url, out);
    return out;
  };
}

/** data: URL 의 그림 크기 — PNG·JPEG·GIF·BMP·WebP 는 머리에서, SVG 는 width·height·viewBox 에서. 모르면 null */
function dataUrlSize(url) {
  const comma = url.indexOf(',');
  const head = url.slice(5, comma);
  const bytes = head.endsWith(';base64') ? Buffer.from(url.slice(comma + 1), 'base64') : Buffer.from(decodeURIComponent(url.slice(comma + 1)), 'utf8');
  if (head.startsWith('image/svg')) {
    const t = bytes.toString('utf8', 0, Math.min(bytes.length, 4000));
    const num = (k) => { const m = new RegExp(`\\b${k}="([0-9.]+)`).exec(t); return m ? Number(m[1]) : 0; };
    const vb = /viewBox="[-0-9.]+[ ,]+[-0-9.]+[ ,]+([0-9.]+)[ ,]+([0-9.]+)"/.exec(t);
    const w = num('width') || (vb ? Number(vb[1]) : 0); const h = num('height') || (vb ? Number(vb[2]) : 0);
    return w > 0 && h > 0 ? { w, h } : { w: 300, h: 150 };
  }
  const s = imageSizeFromBytes(new Uint8Array(bytes));   // PNG·JPEG — { w, h }
  if (s && s.w > 0 && s.h > 0) return { w: s.w, h: s.h };
  if (bytes.length >= 10 && bytes.toString('latin1', 0, 4) === 'GIF8') return { w: bytes.readUInt16LE(6), h: bytes.readUInt16LE(8) };
  if (bytes.length >= 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) return { w: Math.abs(bytes.readInt32LE(18)), h: Math.abs(bytes.readInt32LE(22)) };
  if (bytes.length >= 30 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const kind = bytes.toString('latin1', 12, 16);
    if (kind === 'VP8X') return { w: 1 + bytes.readUIntLE(24, 3), h: 1 + bytes.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { w: bytes.readUInt16LE(26) & 0x3fff, h: bytes.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') { const b = bytes.readUInt32LE(21); return { w: 1 + (b & 0x3fff), h: 1 + ((b >> 14) & 0x3fff) }; }
  }
  return null;   // EMF·WMF 등 — 그릴 수 없는 꼴(그 그림만 빈 자리로)
}

/** 배치 나무에 든 그림 자료(data: URL) 모두 → export-svg 가 읽는 그림 대역 */
function collectImages(slide) {
  const images = new Map();
  const seen = new Set();
  const walk = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    for (const x of Array.isArray(v) ? v : Object.values(v)) {
      if (isData(x)) {
        if (!images.has(x)) { const s = dataUrlSize(x); if (s) images.set(x, new globalThis.HTMLImageElement(x, s.w, s.h)); }
      } else if (x && typeof x === 'object') walk(x);
    }
  };
  walk(slide);
  return images;
}

const NODE_LABEL = (node) => ({ id: node.durableId || node.sourceId || node.id, type: node.type });

const EFFECT_KEYS = ['shadow', 'glow', 'softEdgePx', 'reflection', 'fillOverlay', 'clrChange', 'biLevel', 'duotone', 'lum'];
/** 캔버스가 있어야 하는 효과(그림자·빛·흐린 가장자리·반사·그림 색 효과·무늬·바둑판 그림 채우기)를 걷은 사본 */
function plainNode(node) {
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const out = {};
    for (const [k, x] of Object.entries(v)) if (!EFFECT_KEYS.includes(k)) out[k] = walk(x);
    if (out.kind === 'pattern') return { kind: 'solid', color: out.fg || out.bg || '#808080' };
    if (out.kind === 'image') { delete out.tile; delete out.fillRect; out.mode = 'stretch'; }
    if (out.kind === 'gradient' && out.path) { delete out.path; out.radial = true; }
    return out;
  };
  return walk(node);
}

/**
 * 한 장 → { svg, families(그림에 쓴 글꼴 이름 차례), weights, widthPx, heightPx, hidden,
 *   plain(효과를 걷고 그린 요소 [{id,type}]), skipped(그리지 못한 요소 [{id,type}]) }.
 * prefix = 정의 id 앞머리(여러 장을 한 SVG 로 모을 때 겹치지 않게).
 */
export async function slideSvg(deck, index, { prefix = '' } = {}) {
  const { opened } = deck;
  const s = opened.deck.slides[index];
  if (!s) throw new Error(`슬라이드 ${index + 1} 이 없습니다(모두 ${deck.count}장)`);
  const slide = buildRenderSlide(s, opened.deck.size, { fitWidthPx: FIT_WIDTH_PX, media: mediaResolver(opened, s.path), metrics: getFontMetrics(), slideNo: index + 1 });
  const images = collectImages(slide);
  const plain = []; const skipped = [];
  let k = 0;
  // 벡터 길이 그리지 못한 요소(글맵시 휘기·캔버스 효과)는 효과를 걷은 사본을 그 자리 SVG 그림으로 넣는다 — 걷어도 안 되면 그 요소만 빠진다
  const rasterizeNode = async (node) => {
    const mini = { ...slide, background: { kind: 'none' }, nodes: [plainNode(node)] };
    try {
      const page = await renderSlideToSvg(mini, images, { idPrefix: `${prefix}x${k++}_` });
      const body = page.svg.replace(/<rect width="[0-9.]+" height="[0-9.]+" fill="#ffffff"\/>/, '');
      if (!/<(?:path|rect|ellipse|circle|line|polyline|polygon|text|image|use)\b/.test(body.slice(body.indexOf('>') + 1))) throw new Error('empty');
      for (const f of page.fontFamilies) extraFamilies.add(f);
      plain.push(NODE_LABEL(node));
      // SVG 그림(<image href=data:image/svg+xml>)으로 넣으면 resvg 가 그 안의 그림 자료를 그리지 않는다 — 표지만 두고 다 만든 뒤 그 자리에 몸통을 그대로 넣는다
      inline.push(body.replace(/^<svg\b[^>]*>/, '').replace(/<\/svg>$/, ''));
      return { href: `hwpx-inline:${inline.length - 1}`, x: 0, y: 0, w: slide.widthPx, h: slide.heightPx };
    } catch { skipped.push(NODE_LABEL(node)); return null; }
  };
  const extraFamilies = new Set(); const inline = [];
  const page = await renderSlideToSvg(slide, images, { idPrefix: prefix, rasterizeNode });
  const svg = page.svg.replace(/<image href="hwpx-inline:(\d+)"[^>]*\/>/g, (_, i) => `<g>${inline[Number(i)]}</g>`);
  const families = [];
  for (const stack of [...page.fontFamilies, ...extraFamilies]) {
    for (const part of String(stack).split(',')) {
      const name = part.trim().replace(/^['"]|['"]$/g, '');
      if (name && !/^(serif|sans-serif|monospace|cursive|fantasy|system-ui)$/i.test(name) && !families.includes(name)) families.push(name);
    }
  }
  return { svg, families, widthPx: slide.widthPx, heightPx: slide.heightPx, hidden: !!slide.hidden, plain, skipped };
}

/** 글꼴 이름 → 서버 PC 에 설치된 그 글꼴의 면(보통·굵게·기울임·굵은 기울임 — 있는 것만, 같은 면은 한 번) 바이트 목록 — GenOffice @genoffice/font-metrics 그대로 */
export function fontFaces(family) {
  try {
    if (!isFamilyInstalled(family)) return [];
    const out = [];
    for (const style of ['', '-Bold', '-Italic', '-BoldItalic']) {
      const b = findSystemFont(style ? `${family.replace(/\s+/g, '')}${style}` : '', family);
      if (b && !out.some((x) => x.length === b.length && x.equals(b))) out.push(b);
    }
    return out;
  } catch { return []; }
}
