// [hwpx-cowork] 2026-12-30 한/글 문서가 담은 메타파일 그림(WMF·EMF)을 AI 가 볼 수 있는 PNG 로 — read(view='figure').
// 예전에는 '모델에 전달할 수 없는 그림 형식' 으로 막혀 예시의 그래프(한/글·엑셀이 WMF 로 넣은 것)를 볼 수 없었다(클라우드 실험).
// 그리기는 쪽 그림과 같은 편집기 엔진: 빈 문서에 그 그림만 넣어 SVG 로 내고(엔진의 WMF·EMF → SVG), 글꼴을 갖춰 PNG 로 만든다. 문서는 고치지 않는다.
import fs from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { pictureFileInfo } from '../engine/picture.js';
import { editorEngine } from './toc-engine.js';
import { renderSvg, figureFonts } from './figure-svg.js';
import { paintFactsOfFiles, prepareSvgForResvg } from './mcp2/preview-paint.js';

/** bytes(WMF·EMF), size = { width, height }(문서에 보이는 크기 — 비율) → { bytes(PNG), mime } | null(메타파일이 아니거나 그리지 못함) */
export async function metafilePng(bytes, { width = 0, height = 0, cfg = null } = {}) {
  const info = pictureFileInfo(bytes, width > 0 && height > 0 ? { w: width, h: height } : null);
  if (!info?.metafile) return null;
  const doc = new HwpxDoc(containerFromBytesSync(fs.readFileSync(new URL('./templates/blank.hwpx', import.meta.url))));
  doc.insertPictureAfter(0, 0, { data: bytes, widthMm: 150 });
  let page; const e = new (editorEngine().HwpDocument)(new Uint8Array(docBytesSync(doc)));
  try { page = e.renderPageSvg(0); } finally { e.free(); }
  const inner = /<image\b[^>]*\shref="data:image\/svg\+xml;base64,([^"]+)"/.exec(page); if (!inner) return null;
  const svg = Buffer.from(inner[1], 'base64').toString('utf8');
  const facts = paintFactsOfFiles(figureFonts(cfg));
  const out = await renderSvg(prepareSvgForResvg(svg, facts).svg, { widthMm: 150, dpi: 170, cfg });
  return out?.png ? { bytes: Buffer.from(out.png), mime: 'image/png' } : null;
}
