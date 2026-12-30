// [hwpx-cowork] 2026-12-30 JPEG 2000(JPXDecode) 그림 풀기.
// unpdf 가 묶은 pdf.js 에는 해독기 모듈이 빠져 있어(_getModule 이 늘 null — 'JpxError: OpenJPEG failed to initialize') 이런 그림은 통째로 사라졌다
//   (인터넷에서 모은 시험 문서 8~12쪽: 항공 사진·현장 사진 36장). pdf.js 는 못 푼 그림의 원본 바이트를 주지 않으므로 PDF 에서 직접 읽는다.
// 부르는 곳은 scene.js getImage 하나 — pdf.js 가 그림을 돌려주지 못했을 때만이라, JPEG 2000 이 없는 문서는 아무것도 달라지지 않는다.
// 해독기 openjpeg.js 는 pdfjs-dist(6.2.108)의 wasm/openjpeg_nowasm_fallback.js 그대로다(순수 JS — 파일·주소 없이 앱·서비스 워커에서도 같다. 사용 조건은 openjpeg.LICENSE.txt).
import { Lexer, Name, Op, Ref, latin1 } from './pdfobj.js';

/** 쪽 내용에서 그림을 부르는 차례('/이름 Do', 폼 안까지) → [{ n(객체 번호), w, h }] */
function drawOrder(objs, pageNo) {
  const out = [], inherit = (d, k) => { for (let i = 0; d instanceof Map && i < 40; i++) { const v = objs.val(d.get(k)); if (v != null) return v; d = objs.val(d.get('Parent')); } return null; };
  const page = objs.get(pageNo); if (!(page instanceof Map)) return null;
  const texts = new Map(), open = new Set(); let steps = 0, size = 0;
  const body = o => { if (!o?.dict) return null; if (!texts.has(o)) { const b = objs.data(o); texts.set(o, b && latin1(b)); } return texts.get(o); };
  const run = (text, res, depth) => {
    if ((size += text.length) > 64e6) throw new Error('너무 긴 쪽 내용');       // 같은 폼을 거듭 부르는 쪽
    const xs = objs.val(res?.get?.('XObject')), q = new Lexer(text); let last = null;
    for (;;) {
      if (++steps > 4e6) throw new Error('너무 긴 쪽 내용');
      const v = q.value(); if (v === undefined) return;
      if (!(v instanceof Op)) { if (v !== null) last = v; continue; }
      if (v.s === 'ID') { const e = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ])/g; e.lastIndex = q.i; const m = e.exec(text); if (!m) return; q.i = m.index + 3; continue; }
      if (v.s !== 'Do' || !(last instanceof Name)) continue;
      const r = xs?.get?.(last.n), o = objs.val(r), kind = objs.val(o?.dict?.get('Subtype'))?.n;
      if (kind === 'Image') out.push({ n: r instanceof Ref ? r.n : 0, w: objs.val(o.dict.get('Width')), h: objs.val(o.dict.get('Height')) });
      else if (kind === 'Form' && depth < 12) { if (open.has(o)) continue; const b = body(o); if (b == null) throw new Error('폼을 풀지 못함'); open.add(o); run(b, objs.val(o.dict.get('Resources')) || res, depth + 1); open.delete(o); }   // 자기를 부르는 폼은 한 번만
    }
  };
  const c = objs.val(page.get('Contents')), parts = (Array.isArray(c) ? c : [page.get('Contents')]).map(v => body(objs.val(v)));
  if (parts.some(b => b == null)) return null;
  run(parts.join('\n'), inherit(page, 'Resources'), 0);
  return out;
}

let decoder = null;
async function decode(bytes) {
  const M = await (decoder ||= (async () => (await import('./openjpeg.js')).default({ warn() {} }))());
  const p = M._malloc(bytes.length);
  try {
    M.writeArrayToMemory(bytes, p);
    if (M._jp2_decode(p, bytes.length, 0, 0, 0, 0)) { const e = M.errorMessages; delete M.errorMessages; throw new Error(e || 'JPEG 2000 해독 실패'); }
    const d = M.imageData; M.imageData = null; return d;
  } finally { M._free(p); }
}
/** 해독기는 그림 크기를 돌려주지 않는다 — 부호열 머리(SIZ)에서 읽는다 */
function sizeOf(b) {
  for (let i = 0; i + 40 < b.length; i++) if (b[i] === 0xFF && b[i + 1] === 0x4F && b[i + 2] === 0xFF && b[i + 3] === 0x51) {
    const v = new DataView(b.buffer, b.byteOffset + i + 4), w = v.getUint32(4) - v.getUint32(12), h = v.getUint32(8) - v.getUint32(16); return { w, h, n: v.getUint16(36) };
  }
  return null;
}
async function gray(objs, o) {                                               // 투명 가림(SMask) → 8비트 한 겹
  const w = objs.val(o.dict.get('Width')), h = objs.val(o.dict.get('Height')), j = objs.data(o, 'JPXDecode');
  if (j) { const s = sizeOf(j), d = await decode(j), n = d.length / (s.w * s.h); return { w: s.w, h: s.h, at: i => d[i * n] }; }
  const d = objs.data(o); return d && (objs.val(o.dict.get('BitsPerComponent')) || 8) === 8 && d.length >= w * h && !o.dict.get('Decode') ? { w, h, at: i => d[i] } : null;
}
async function image(objs, n) {
  const o = objs.get(n), b = o?.dict && objs.data(o, 'JPXDecode'); if (!b) return null;
  // 값을 뒤집거나(Decode) 색으로 가리는(Mask) 그림은 풀지 않는다 — 틀린 색보다 '못 풂'으로 알린다
  const dec = objs.val(o.dict.get('Decode')); if (o.dict.get('Mask') != null || (Array.isArray(dec) && dec.some((v, i) => objs.val(v) !== i % 2))) return null;
  const s = sizeOf(b); if (!s || s.w * s.h > 1e8) return null;
  const d = await decode(b), px = s.w * s.h, k = d.length / px, data = new Uint8ClampedArray(px * 4); if (![1, 2, 3, 4].includes(k)) return null;
  let cs = objs.val(o.dict.get('ColorSpace')); if (Array.isArray(cs)) cs = objs.val(cs[0]); if (cs?.n === 'Indexed' || cs?.n === 'Separation' || cs?.n === 'DeviceN' || cs?.n === 'Lab') return null;   // 색 표가 따로 있는 꼴은 풀지 않는다(틀린 색보다 '못 풂'으로 알린다)
  const cmyk = k === 4 && s.n === 4 && (cs?.n === 'DeviceCMYK' || cs?.n === 'ICCBased');
  for (let i = 0; i < px; i++) {
    const a = i * k, q = i * 4;
    if (k < 3) { data[q] = data[q + 1] = data[q + 2] = d[a]; data[q + 3] = 255; } else if (cmyk) { const K = 255 - d[a + 3]; for (let c = 0; c < 3; c++) data[q + c] = (255 - d[a + c]) * K / 255; data[q + 3] = 255; } else { data[q] = d[a]; data[q + 1] = d[a + 1]; data[q + 2] = d[a + 2]; data[q + 3] = 255; }
  }
  const mo = objs.val(o.dict.get('SMask'));
  if (mo?.dict) { const g = await gray(objs, mo).catch(() => null); if (!g) return null; for (let y = 0; y < s.h; y++) for (let x = 0; x < s.w; x++) data[(y * s.w + x) * 4 + 3] = g.at(Math.min(g.h - 1, Math.floor((y + 0.5) * g.h / s.h)) * g.w + Math.min(g.w - 1, Math.floor((x + 0.5) * g.w / s.w))); }
  return { width: s.w, height: s.h, kind: 3, data };
}

/**
 * 객체 읽개(lazyObjects) → 못 푼 그림을 다시 읽는 함수 (쪽 객체 번호, 그 쪽 그림 명령 차례 [{ id, w, h }], 못 푼 그림 id) → { width, height, kind, data } | null.
 * pdf.js 의 그림 이름과 PDF 객체는 이름으로 이어지지 않는다 — 같은 크기의 그림끼리 '처음 나온 차례'로 잇고, 가짓수가 다르면 잇지 않는다(틀린 그림을 놓지 않는다).
 */
export function jpxReader(objects) {
  const pages = new Map(), kept = new Map();                                 // 한 쪽에서 되풀이해 쓰는 그림은 한 번만 푼다(가장 새 것 6장, 한 장 6백만 화소까지)
  const once = async (objs, n) => {
    if (kept.has(n)) return kept.get(n);
    const v = await image(objs, n); if (!v || v.width * v.height <= 6e6) { kept.set(n, v); if (kept.size > 6) kept.delete(kept.keys().next().value); } return v;
  };
  return async (pageNo, seq, id) => {
    const objs = objects();
    if (!objs) return null;
    if (!pages.has(pageNo)) { let d = null; try { d = drawOrder(objs, pageNo); } catch { d = null; } pages.set(pageNo, d); }
    const own = seq.find(q => q.id === id), order = pages.get(pageNo); if (!own || !order) return null;
    const same = q => q.w === own.w && q.h === own.h, ids = [...new Set(seq.filter(same).map(q => q.id))], ns = [...new Set(order.filter(same).map(q => q.n))];
    return ids.length === ns.length ? once(objs, ns[ids.indexOf(id)]) : null;
  };
}
