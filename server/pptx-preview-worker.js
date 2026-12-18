// [hwpx-cowork] 2026-12-16 PPT 쪽 그림 미리보기 작업자 — server/pptx-preview.js 가 띄운다(그 파일 머리 설명).
// 묶은 앱에서도 그대로 파일로 남는다(scripts/bundle-server.mjs 의 *-worker.js) — 서버 모듈을 들이지 않는다(노드 기본 모듈 · resvg · slide-render 묶음만).
// 받는 것: workerData { resvg(컴파일한 WASM), bundle(slide-render.cjs 경로) } · 명령 { type:'render', key, bytes, want, mode:'sheet'|'color', per, lim:{tokens, bytes, ms} }
//   · { type:'one', key, bytes, slide(0부터), width, boxes?:[{x,y,w,h} 장 비율] } — 웹 화면의 장 하나(2026-12-16: [확인·예시] 슬라이드 미리보기·매크로 단추 그림) → { type:'ok', count, png, width, height }
// 돌려주는 것: { type:'ok', count, shown, rest, reason, missing, notes, images:[{png,width,height}] } | { type:'error', code, message }
import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const SHEET = Object.freeze({ tile: 320, cols: 4, gap: 10, label: 20 });
const DETAIL_W = 960;
const MAX_PNG_BYTES = 4 * 1048576;
/** 그림 한 장의 어림 토큰 — server/mcp2/preview.js imageTokens 와 같은 셈(이 파일은 서버 모듈을 들이지 않는다) */
const imageTokens = (w, h) => Math.min(1600, Math.ceil((w * h) / 750));

{
  const { resvg, bundle } = workerData;
  let SR = null; let Resvg = null;
  const decks = new Map();       // key → deck(마지막 둘)
  const faces = new Map();       // 글꼴 이름 → [Uint8Array]
  const init = async () => {
    if (!SR) SR = require(bundle);
    if (!Resvg) {
      const R = await import(pathToFileURL(require.resolve('@resvg/resvg-wasm')).href);
      const api = R.initWasm ? R : R.default;
      await api.initWasm(resvg); Resvg = api.Resvg;
    }
  };
  const facesOf = (family) => { if (!faces.has(family)) faces.set(family, SR.fontFaces(family).map((b) => new Uint8Array(b))); return faces.get(family); };
  const BASE_FAMILIES = ['Malgun Gothic', 'Arial'];
  const fontOpts = (families) => {
    const bufs = []; const seen = new Set();
    for (const f of [...families, ...BASE_FAMILIES]) for (const b of facesOf(f)) { if (!seen.has(b)) { seen.add(b); bufs.push(b); } }
    const base = facesOf('Malgun Gothic').length ? 'Malgun Gothic' : (families[0] || 'Arial');
    return { fontBuffers: bufs, loadSystemFonts: false, defaultFontFamily: base, sansSerifFamily: base, serifFamily: base, defaultFontSize: 16 };
  };
  const toPng = (svg, families, width) => {
    let w = width;
    for (;;) {
      const r = new Resvg(svg, { font: fontOpts(families), fitTo: { mode: 'width', value: w }, background: 'white', shapeRendering: 2, textRendering: 1, imageRendering: 0 });
      const img = r.render(); const png = img.asPng(); const out = { png, width: img.width, height: img.height }; img.free(); r.free();
      if (png.length <= MAX_PNG_BYTES || w < 200) return out;
      w = Math.round(w * 0.75);
    }
  };
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NOIMG = /fill="#eef" stroke="#99f" stroke-dasharray="4 4"/g;   // export-svg 가 그림 자료가 없을 때 그리는 빈 자리
  parentPort.on('message', async (m) => {
    try {
      await init();
      let deck = decks.get(m.key);
      if (!deck) { deck = await SR.openDeck(m.bytes); decks.set(m.key, deck); while (decks.size > 2) decks.delete(decks.keys().next().value); }
      const count = deck.count;
      if (m.type === 'one') {
        if (!(m.slide >= 0 && m.slide < count)) { parentPort.postMessage({ type: 'error', code: 'PAGE_RANGE', message: `${m.slide + 1}번째 장이 없습니다(모두 ${count}장)` }); return; }
        const s = await SR.slideSvg(deck, m.slide, { prefix: 'o_' });
        let svg = s.svg;
        // 매크로 요소 자리 — 나머지를 옅게 덮고 요소 테두리를 굵게(장 비율 좌표)
        if (Array.isArray(m.boxes) && m.boxes.length) {
          const W = s.widthPx, H = s.heightPx, pad = Math.max(2, Math.round(W * 0.004));
          const hole = m.boxes.map((b) => `M${b.x * W - pad},${b.y * H - pad}h${b.w * W + 2 * pad}v${b.h * H + 2 * pad}h${-(b.w * W + 2 * pad)}z`).join('');
          const over = `<path d="M0,0H${W}V${H}H0z${hole}" fill="#fff" fill-opacity="0.72" fill-rule="evenodd"/>` +
            m.boxes.map((b) => `<rect x="${b.x * W - pad}" y="${b.y * H - pad}" width="${b.w * W + 2 * pad}" height="${b.h * H + 2 * pad}" fill="none" stroke="#e0533b" stroke-width="${Math.max(3, Math.round(W * 0.006))}"/>`).join('');
          svg = svg.replace(/<\/svg>\s*$/, over + '</svg>');
        }
        const img = toPng(svg, s.families, Math.max(80, Math.min(1600, m.width || 820)));
        parentPort.postMessage({ type: 'ok', count, png: img.png, width: img.width, height: img.height });
        return;
      }
      let wanted; const missing = [];
      if (m.want.all) wanted = [...Array(count).keys()];
      else {
        const set = new Set(m.want.slides.map((n) => n - 1));
        if (m.want.from != null) for (let i = m.want.from - 1; i < count; i++) set.add(i);
        wanted = [...set].sort((a, b) => a - b).filter((i) => (i < count ? true : (missing.push(i + 1), false)));
      }
      const deadline = Date.now() + m.lim.ms;
      const images = []; const shown = []; const notes = []; let usedT = 0, usedB = 0; let reason = null;
      const slideOf = async (i, prefix) => {
        const s = await SR.slideSvg(deck, i, { prefix });
        const noImage = (s.svg.match(NOIMG) || []).length;
        if (s.hidden || s.plain.length || s.skipped.length || noImage) notes.push({ slide: i, hidden: s.hidden, plain: s.plain, skipped: s.skipped, noImage });
        return s;
      };
      const fits = (t, first) => first || (usedT + t <= m.lim.tokens);
      let k = 0;
      if (m.mode === 'color') {
        for (; k < wanted.length; k++) {
          const i = wanted[k];
          if (Date.now() > deadline && images.length) { reason = 'time'; break; }
          const h = Math.round((DETAIL_W * deck.heightPx) / deck.widthPx);
          if (!fits(imageTokens(DETAIL_W, h), !images.length)) { reason = 'budget'; break; }
          const before = notes.length;   // 이 장의 알림만 되돌린다(알림 없는 장이면 앞 장 알림을 지우지 않게)
          const s = await slideOf(i, `p${i}_`);
          const img = toPng(s.svg, s.families, DETAIL_W);
          if (images.length && usedB + img.png.length > m.lim.bytes) { notes.length = before; reason = 'budget'; break; }
          images.push(img); shown.push(i); usedT += imageTokens(img.width, img.height); usedB += img.png.length;
        }
      } else {
        const tw = SHEET.tile; const th = Math.round((tw * deck.heightPx) / deck.widthPx);
        while (k < wanted.length) {
          if (Date.now() > deadline && images.length) { reason = 'time'; break; }
          const chunk = wanted.slice(k, k + (m.per || 12));
          const cols = Math.min(SHEET.cols, chunk.length); const rows = Math.ceil(chunk.length / cols);
          const W = SHEET.gap + cols * (tw + SHEET.gap); const H = SHEET.gap + rows * (SHEET.label + th + SHEET.gap);
          if (!fits(imageTokens(W, H), !images.length)) { reason = 'budget'; break; }
          const before = notes.length;
          let body = ''; const fams = new Set(BASE_FAMILIES);
          for (let j = 0; j < chunk.length; j++) {
            const i = chunk[j];
            const s = await slideOf(i, `p${i}_`);
            for (const f of s.families) fams.add(f);
            const x = SHEET.gap + (j % cols) * (tw + SHEET.gap); const y = SHEET.gap + Math.floor(j / cols) * (SHEET.label + th + SHEET.gap);
            body += `<text x="${x + 1}" y="${y + 15}" font-family="'Malgun Gothic', Arial, sans-serif" font-size="14" font-weight="700" fill="#333">${i + 1}${s.hidden ? ' (숨김)' : ''}</text>`;
            body += `<rect x="${x - 1}" y="${y + SHEET.label - 1}" width="${tw + 2}" height="${th + 2}" fill="#fff" stroke="#999"/>`;
            body += s.svg.replace(/^<svg\b[^>]*>/, `<svg x="${x}" y="${y + SHEET.label}" width="${tw}" height="${th}" viewBox="0 0 ${s.widthPx} ${s.heightPx}" preserveAspectRatio="none" overflow="hidden">`);
          }
          const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#e6e6e6"/>${body}</svg>`;
          const img = toPng(svg, [...fams], W);
          if (images.length && usedB + img.png.length > m.lim.bytes) { notes.length = before; reason = 'budget'; break; }
          images.push(img); shown.push(...chunk); usedT += imageTokens(img.width, img.height); usedB += img.png.length;
          k += chunk.length;
        }
      }
      const rest = wanted.slice(shown.length);
      // 열린 범위('99-')가 장 수를 넘어 하나도 없으면 그 시작 장도 '없는 장'으로 알린다
      if (!wanted.length && m.want.from != null && m.want.from > count && !missing.length) missing.push(m.want.from);
      parentPort.postMessage({ type: 'ok', count, shown, rest, reason: rest.length ? reason : null, missing, notes, images });
    } catch (e) {
      parentPort.postMessage({ type: 'error', code: e?.code || 'PREVIEW_FAILED', message: `PPT 쪽 그림을 그리지 못했습니다: ${String(e?.message || e).slice(0, 300)}` });
    }
  });
}
