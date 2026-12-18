// 그림(hp:pic) 읽기와 새 그림 XML 만들기.
// 읽기: 구역의 그림마다 주인 문단·캡션 문단·그림 파일 id(binaryItemIDRef)를 모은다.
// 만들기: 한글이 저장한 그림과 같은 요소 차례(offset … imgDim, hc:img, effects, sz, pos, outMargin, caption) — 문단 조립은 doc.js insertPictureAfter.
import { escapeAttr } from './xmlscan.js';

/** 그림 픽셀 → HWPUNIT(96dpi: 1px = 75) — 표준서식 생성기(skill/hwpx-standard-report)와 같은 환산 */
export const PX = 75;
/** 1mm = 7200/25.4 HWPUNIT */
export const MM = 7200 / 25.4;

/**
 * 그림 파일 종류·픽셀 크기(파일 머리만 읽는다). PNG·JPEG·GIF·BMP 만 — 한글이 넣을 수 있는 흔한 꼴.
 * @returns {{ ext: string, mime: string, width: number, height: number } | null} mime 은 한글 매니페스트 꼴(jpg 는 image/jpg)
 */
export function imageInfo(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const be16 = (i) => (u[i] << 8) | u[i + 1];
  const be32 = (i) => ((u[i] << 24) >>> 0) + (u[i + 1] << 16) + (u[i + 2] << 8) + u[i + 3];
  const le16 = (i) => u[i] | (u[i + 1] << 8);
  const le32 = (i) => (u[i] | (u[i + 1] << 8) | (u[i + 2] << 16) | (u[i + 3] << 24));
  const ok = (r) => (r.width > 0 && r.height > 0 && r.width <= 30000 && r.height <= 30000 ? r : null);
  if (u.length > 24 && u[0] === 0x89 && u[1] === 0x50 && u[2] === 0x4e && u[3] === 0x47) return ok({ ext: 'png', mime: 'image/png', width: be32(16), height: be32(20) });
  if (u.length > 4 && u[0] === 0xff && u[1] === 0xd8) {
    // 표지(marker)를 따라가 SOFn(크기)을 찾는다 — DHT(C4)·JPG(C8)·DAC(CC)는 SOF 가 아니다
    let i = 2;
    while (i + 9 < u.length) {
      if (u[i] !== 0xff) { i++; continue; }
      const mk = u[i + 1];
      if (mk === 0xff) { i++; continue; }
      if (mk === 0x01 || (mk >= 0xd0 && mk <= 0xd8)) { i += 2; continue; }
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return ok({ ext: 'jpg', mime: 'image/jpg', width: be16(i + 7), height: be16(i + 5) });
      i += 2 + be16(i + 2);
    }
    return null;
  }
  if (u.length > 10 && u[0] === 0x47 && u[1] === 0x49 && u[2] === 0x46) return ok({ ext: 'gif', mime: 'image/gif', width: le16(6), height: le16(8) });
  if (u.length > 26 && u[0] === 0x42 && u[1] === 0x4d) return ok({ ext: 'bmp', mime: 'image/bmp', width: le32(18), height: Math.abs(le32(22)) });
  return null;
}

/**
 * [hwpx-cowork] 2026-12-13 메타파일 그림(WMF·EMF) — 한/글은 이것을 HWPX 그림 파일로 그대로 담는다(실험 agency5 e5-cx-2: 산업부 공고문 「평가 절차 흐름표」 칸의
 * 화살표 BinData/image1.wmf 를 skill_save 가 'PNG·JPEG·GIF·BMP 꼴이 아님'으로 거절). imageInfo 와 따로 둔다 — imageInfo 는 '브라우저·AI 모델에 보낼 수 있는
 * 그림'(PNG·JPEG·GIF·BMP) 판정에도 쓰여, 거기에 넓히면 모델에 WMF 를 보내게 된다. 머리 판정은 편집기 엔진(rhwp image_resolver detect_image_mime_type)과 같은 꼴
 * (자리 표시 WMF D7CDC69A · 표준 WMF 01/02 00 09 00 · EMF 레코드 1 + 40바이트 자리 ' EMF').
 * 크기(imageInfo 와 같은 96dpi 픽셀 — ×75 = HWPUNIT): 자리 표시 WMF = 경계 상자 × 96 ÷ inch, EMF = rclFrame(0.01mm), 머리에 크기가 없는 표준 WMF =
 * 첫 SetWindowExt 레코드(논리 단위 — 한/글이 그 그림의 orgSz 로 잰 값과 같은 비율: e5 의 image1.wmf 263×626 → orgSz 19740×46980), 그것도 없으면 0(모름 — 부르는 쪽이
 * 그림 요소의 크기를 준다, pictureFileInfo)
 * mime 은 한/글 2022 가 저장한 content.hpf 꼴(e5 예시: media-type="image/wmf" — imageInfo 의 'image/jpg' 처럼 한/글 이름)
 * @returns {{ ext: 'wmf'|'emf', mime: string, width: number, height: number, metafile: true } | null}
 */
export function metafileInfo(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const le16 = (i) => u[i] | (u[i + 1] << 8);
  const s16 = (i) => (le16(i) << 16) >> 16;
  const le32 = (i) => (u[i] | (u[i + 1] << 8) | (u[i + 2] << 16) | (u[i + 3] << 24)) >>> 0;
  const s32 = (i) => le32(i) | 0;
  const px = (v) => (Number.isFinite(v) && v >= 0.5 && v <= 30000 ? Math.max(1, Math.round(v)) : 0);
  const sized = (r, w, h) => ({ ...r, width: w && h ? w : 0, height: w && h ? h : 0, metafile: true });
  if (u.length >= 88 && le32(0) === 1 && u[40] === 0x20 && u[41] === 0x45 && u[42] === 0x4d && u[43] === 0x46) {
    const mm = (a, b) => (s32(b) - s32(a)) / 100;   // rclFrame(0.01mm, 24~39바이트)
    return sized({ ext: 'emf', mime: 'image/emf' }, px((mm(24, 32) / 25.4) * 96), px((mm(28, 36) / 25.4) * 96));
  }
  let at = 0, w = 0, h = 0;
  if (u.length >= 22 + 18 && le32(0) === 0x9ac6cdd7) {
    const inch = le16(14);
    if (inch > 0) { w = px((Math.abs(s16(10) - s16(6)) * 96) / inch); h = px((Math.abs(s16(12) - s16(8)) * 96) / inch); }
    at = 22;
  }
  if (u.length < at + 18) return null;
  const type = le16(at), headerWords = le16(at + 2), version = le16(at + 4);
  if (!((type === 1 || type === 2) && headerWords === 9 && (version === 0x0100 || version === 0x0300))) return null;
  if (!(w && h)) {
    w = 0; h = 0;
    for (let i = at + 18, n = 0; i + 6 <= u.length && n < 4096; n++) {
      const size = le32(i) * 2, fn = le16(i + 4);
      if (size < 6 || fn === 0) break;
      if (fn === 0x020c && size >= 10 && i + 10 <= u.length) { h = px(Math.abs(s16(i + 6))); w = px(Math.abs(s16(i + 8))); break; }   // META_SETWINDOWEXT = (y, x)
      i += size;
    }
  }
  return sized({ ext: 'wmf', mime: 'image/wmf' }, w, h);
}

/**
 * [hwpx-cowork] 2026-12-13 새 그림·칸 그림을 만들 때의 그림 파일 정보 = imageInfo(래스터) 또는 metafileInfo(WMF·EMF). 메타파일 머리에 크기가 없으면
 * fallback(그림 요소의 크기 — HWPUNIT {w, h}: 기관 서식 표 꼴 그림은 예시의 보이는 크기)으로 잰다 → null(그림이 아니거나 크기를 정하지 못함)
 */
export function pictureFileInfo(bytes, fallback = null) {
  const raster = imageInfo(bytes);
  if (raster) return raster;
  const meta = metafileInfo(bytes);
  if (!meta) return null;
  if (meta.width > 0 && meta.height > 0) return meta;
  const w = Number(fallback?.w), h = Number(fallback?.h);
  if (!(w > 0 && h > 0)) return null;
  return { ...meta, width: Math.min(30000, Math.max(1, Math.round(w / PX))), height: Math.min(30000, Math.max(1, Math.round(h / PX))), sizeFrom: 'element' };
}

/**
 * 구역의 그림 목록(문서 순서). 주인 = 그림을 품은 가장 안쪽 문단, body = 주인이 본문 문단인가, cap = 캡션 문단(그림 안 첫 문단) | null
 * @returns {{ start, end, owner, body: boolean, cap, binId: string|null, open: string, head: string }[]} head = 캡션 앞까지의 그림 XML
 */
export function scanPictures(sec) {
  const out = [];
  const bodySet = new Set(sec.bodyParas);
  // [hwpx-cowork] 2026-12-10 문단을 시작 자리 차례로 한 번 늘어놓고 그림마다 이분 탐색한다(예전: 그림마다 모든 문단 — 그림 수 × 문단 수).
  // 결과는 예전과 같다: owner = 그림을 품은 문단 가운데 시작이 가장 늦은 것, cap = 그림 안에서 시작하는 첫 문단(캡션 — 그림 안에서 시작한 문단은 그림 안에서 끝난다)
  const paras = sec.paras.map((p, i) => ({ p, i })).sort((a, b) => a.p.start - b.p.start || a.i - b.i).map((x) => x.p);
  const lastBefore = (at) => { let lo = 0, hi = paras.length - 1, k = -1; while (lo <= hi) { const mid = (lo + hi) >> 1; if (paras[mid].start < at) { k = mid; lo = mid + 1; } else hi = mid - 1; } return k; };
  for (const m of sec.xml.matchAll(/<hp:pic\b[^>]*>/g)) {
    const start = m.index; const close = sec.xml.indexOf('</hp:pic>', start);
    if (close < 0) continue;
    const end = close + '</hp:pic>'.length;
    let owner = null; let cap = null;
    const k = lastBefore(start);
    for (let j = k; j >= 0; j--) if (end <= paras[j].end) { owner = paras[j]; break; }
    const nx = paras[k + 1];
    if (nx && nx.start > start && nx.end < end) cap = nx;
    const xml = sec.xml.slice(start, end);
    const capAt = xml.indexOf('<hp:caption');
    out.push({
      start, end, owner, body: !!owner && bodySet.has(owner), cap, open: m[0],
      binId: (/\bbinaryItemIDRef="([^"]*)"/.exec(xml) || [])[1] ?? null, head: capAt < 0 ? xml : xml.slice(0, capAt),
    });
  }
  return out;
}

/**
 * 새 그림 XML(hp:pic 하나).
 * @param {object} o { id, instid, zOrder, attrs(Map — 여는 태그 속성), binId, org {w,h}(원본 HWPUNIT), cur {w,h}(보이는 크기), pos, outMargin, captionXml, numbering('PICTURE'|'NONE') }
 */
// [hwpx-cowork] 2026-12-04 dim·clip(선택): 그림 파일의 일부만 보이는 그림(한/글 자르기 — imgClip 은 imgDim 단위, orgSz·imgRect 는 따로). 주지 않으면 종전 그대로(전체)
export function pictureXml({ id, instid, zOrder, attrs, binId, org, cur, pos, outMargin, captionXml = '', numbering = 'NONE', dim = org, clip = null }) {
  const a = new Map(attrs);
  a.set('id', String(id)); a.set('zOrder', String(zOrder)); a.set('numberingType', numbering); a.set('instid', String(instid));
  const attrStr = [...a].map(([k, v]) => `${k}="${escapeAttr(String(v))}"`).join(' ');
  const s = (n) => String(Number(n.toFixed(5)));
  return `<hp:pic ${attrStr}><hp:offset x="0" y="0"/><hp:orgSz width="${org.w}" height="${org.h}"/><hp:curSz width="${cur.w}" height="${cur.h}"/>`
    + '<hp:flip horizontal="0" vertical="0"/>'
    + `<hp:rotationInfo angle="0" centerX="${Math.floor(cur.w / 2)}" centerY="${Math.floor(cur.h / 2)}" rotateimage="1"/>`
    + '<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/>'
    + `<hc:scaMatrix e1="${s(cur.w / org.w)}" e2="0" e3="0" e4="0" e5="${s(cur.h / org.h)}" e6="0"/>`
    + '<hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>'
    + `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="${org.w}" y="0"/><hc:pt2 x="${org.w}" y="${org.h}"/><hc:pt3 x="0" y="${org.h}"/></hp:imgRect>`
    + (clip ? `<hp:imgClip left="${clip.left}" right="${clip.right}" top="${clip.top}" bottom="${clip.bottom}"/>` : `<hp:imgClip left="0" right="${dim.w}" top="0" bottom="${dim.h}"/>`) + '<hp:inMargin left="0" right="0" top="0" bottom="0"/>'
    + `<hp:imgDim dimwidth="${dim.w}" dimheight="${dim.h}"/><hc:img binaryItemIDRef="${escapeAttr(binId)}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:effects/>`
    + `<hp:sz width="${cur.w}" widthRelTo="ABSOLUTE" height="${cur.h}" heightRelTo="ABSOLUTE" protect="0"/>${pos}${outMargin}${captionXml}</hp:pic>`;
}
