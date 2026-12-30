// [hwpx-cowork] P8 준비: PDF 글꼴 설명(FontDescriptor)의 굵기 단서를 PDF 바이트에서 직접 읽는다 — pdf.js(unpdf)는 StemV·FontWeight·FontFamily 를
// 글꼴 객체에 주지 않고(fontExtraProperties 에도 없음), 글꼴 자료의 OS/2 굵기는 pdf.js 가 다시 만든 값(CFF 는 늘 500)이라 쓸 수 없다(probe/fontkeys.mjs).
// 압축 안 된 객체와 객체 묶음(/Type /ObjStm, FlateDecode)을 훑어 '/FontName /XXXXXX+이름' 이 든 사전에서 StemV·FontWeight·Flags·FontFamily 를 꺼낸다.
// 돌려줌 Map(PostScript 이름(부분집합 머리 뗌) → { stemV, weight, flags, family })
import zlib from 'node:zlib';

const latin1 = b => Buffer.from(b).toString('latin1');
function pdfString(s) {
  if (!s) return null;
  if (s.startsWith('<')) {                                   // <FEFF…> 16진 글
    const hex = s.slice(1, -1).replace(/\s+/g, '');
    const buf = Buffer.from(hex, 'hex');
    return buf[0] === 0xFE && buf[1] === 0xFF ? buf.subarray(2).swap16().toString('utf16le') : buf.toString('latin1');
  }
  const raw = s.slice(1, -1).replace(/\\([()\\])/g, '$1');
  const buf = Buffer.from(raw, 'latin1');
  return buf[0] === 0xFE && buf[1] === 0xFF ? Buffer.from(buf.subarray(2)).swap16().toString('utf16le') : raw;
}
function scanDicts(text, out) {
  const re = /\/FontName\s*\/([^\s/<>\[\]()]+)/g;
  let m;
  while ((m = re.exec(text))) {
    const a = text.lastIndexOf('<<', m.index), b = text.indexOf('>>', m.index);
    if (a < 0 || b < 0) continue;
    const d = text.slice(a, b + 2);
    if (!/\/Type\s*\/FontDescriptor/.test(d)) continue;
    const name = m[1].replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/^[A-Z]{6}\+/, '');
    const num = k => { const r = new RegExp('/' + k + '\\s+(-?[\\d.]+)').exec(d); return r ? Number(r[1]) : null; };
    const fam = /\/FontFamily\s*(\((?:\\.|[^\\)])*\)|<[0-9a-fA-F\s]*>)/.exec(d);
    if (!out.has(name)) out.set(name, { stemV: num('StemV'), weight: num('FontWeight'), flags: num('Flags'), family: fam ? pdfString(fam[1]) : null });
  }
}
export function fontDescriptors(bytes) {
  const out = new Map();
  const text = latin1(bytes);
  scanDicts(text, out);                                     // 압축 안 된 객체
  const re = /\/Type\s*\/ObjStm[\s\S]{0,400}?stream\r?\n/g;  // 객체 묶음
  let m;
  while ((m = re.exec(text))) {
    const head = text.slice(text.lastIndexOf('<<', m.index), m.index + m[0].length);
    if (!/FlateDecode/.test(head)) continue;
    const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(head);
    const start = m.index + m[0].length;
    const end = len ? start + Number(len[1]) : text.indexOf('endstream', start);
    try { scanDicts(latin1(zlib.inflateSync(bytes.subarray(start, end))), out); } catch { /* 길이가 간접 참조면 endstream 까지 */
      try { scanDicts(latin1(zlib.inflateSync(bytes.subarray(start, text.indexOf('endstream', start)))), out); } catch { /* 무시 */ }
    }
  }
  return out;
}
/** 이름에 굵기가 없는 글꼴의 굵기 추정: FontFamily 의 굵기 낱말 → FontWeight(400 아닐 때) → StemV(≥ 110 이면 굵게, 1000 단위 em 기준). 모르면 null */
export function weightOf(desc) {
  if (!desc) return null;
  const f = desc.family || '';
  if (/(extra|ultra)\s*bold|heavy|black|\bEB\b|\bH\b/i.test(f)) return 800;
  if (/semi\s*bold|demi\s*bold/i.test(f)) return 600;
  if (/bold|\bB\b/i.test(f)) return 700;
  if (/(ultra|extra)\s*light|thin|light/i.test(f)) return 300;
  // 가족 이름이 스스로 보통·중간 굵기라고 적은 글꼴(학교안심 지우개 R 등)은 획이 굵어도 그 가족의 보통이다 — StemV 로 굵게 하지 않는다
  if (/(^|[\s_-])(R|Rg|Regular|M|Md|Medium|Book|Normal)$/i.test(f.trim())) return null;
  if (desc.weight && desc.weight !== 400) return desc.weight;
  if (desc.stemV >= 110) return 700;
  return null;
}

// [hwpx-cowork] 2026-12-29 이름을 지운 글꼴의 진짜 이름: Microsoft Print To PDF 는 글꼴 이름을 'CIDFont+F1' 로 적지만 안에 실은 글꼴 파일의 이름표(name 표)는 그대로 둔다(Times New Roman·맑은 고딕·나눔고딕·KoPubWorld돋움).
//   이름만 보고 고르면 영문 논문이 모두 함초롬바탕이 됐다. 돌려줌 Map(PDF 의 글꼴 이름 → 'ANONAA+PostScript 이름') — 앞머리는 부분집합 표시와 같은 꼴이라 다른 곳에서 저절로 떨어진다
export const NAMELESS = /^(?:[A-Z]{6}\+)?(?:CIDFont\+)?(?:F|T|TT|Font|CID)_?\d+$/i;
function sfntName(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), tag = o => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  let at = 0; if (tag(0) === 'ttcf') at = dv.getUint32(12);
  for (let i = 0, n = dv.getUint16(at + 4); i < n; i++) {
    const r = at + 12 + 16 * i; if (tag(r) !== 'name') continue;
    const o = dv.getUint32(r + 8), base = o + dv.getUint16(o + 4), got = {};
    for (let k = 0, c = dv.getUint16(o + 2); k < c; k++) {
      const q = o + 6 + 12 * k, plat = dv.getUint16(q), id = dv.getUint16(q + 6), len = dv.getUint16(q + 8), p = base + dv.getUint16(q + 10);
      if (id !== 6 && id !== 4) continue;
      const raw = Buffer.from(b.subarray(p, p + len)), t = plat === 1 ? raw.toString('latin1') : Buffer.from(raw).swap16().toString('utf16le');
      if (/^[\x21-\x7e가-힣][\x20-\x7e가-힣]{2,60}$/.test(t)) got[id] ??= t;
    }
    return (got[6] || got[4] || '').replace(/\s+/g, '') || null;
  }
  return null;
}
export function embeddedNames(bytes) {
  const out = new Map(), seen = new Set(), text = latin1(bytes), dicts = [text], until = Date.now() + 3000;   // 일부러 만든 파일에서 제곱으로 느려지지 않게 3초까지만(남은 글꼴은 예전대로 갈래로 고른다)
  if (!/CIDFont\+F\d|\/FontName\s*\/(?:[A-Z]{6}\+)?(?:F|T|TT|Font|CID)_?\d+\b/i.test(text) && !/\/ObjStm/.test(text)) return out;
  const os = /\/Type\s*\/ObjStm[\s\S]{0,400}?stream\r?\n/g; let m;
  while (Date.now() < until && (m = os.exec(text))) { const s = m.index + m[0].length, e = text.indexOf('endstream', s); if (e < 0) break; try { dicts.push(latin1(zlib.inflateSync(bytes.subarray(s, e), { finishFlush: zlib.constants.Z_SYNC_FLUSH }))); } catch { /* 무시 */ } }
  for (const t of dicts) {
    const re = /\/FontName\s*\/([^\s/<>\[\]()]+)/g; let k;
    while (Date.now() < until && (k = re.exec(t))) {
      const name = k[1].replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))); if (!NAMELESS.test(name)) continue;
      const w = Math.max(0, k.index - 4000), a = w + t.slice(w, k.index).lastIndexOf('<<'), z = k.index + t.slice(k.index, k.index + 4000).indexOf('>>'); if (a < w || z < k.index) continue; const ref = /\/FontFile[23]?\s+(\d+)\s+(\d+)\s+R/.exec(t.slice(a, z)); if (!ref || seen.has(ref[1])) continue; seen.add(ref[1]);
      const h = new RegExp('(?:^|[\\r\\n\\s])' + ref[1] + '\\s+' + ref[2] + '\\s+obj\\b').exec(text); if (!h) continue;
      const st = /stream\r?\n/g; st.lastIndex = h.index; const q = st.exec(text); if (!q || q.index - h.index > 2000) continue;
      const head = text.slice(h.index, q.index), from = q.index + q[0].length, len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(head), end = len ? from + Number(len[1]) : text.indexOf('endstream', from);
      try {
        let raw = bytes.subarray(from, end); if (/FlateDecode/.test(head)) raw = zlib.inflateSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); else if (/\/Filter/.test(head)) continue;
        const real = sfntName(raw); if (real && !NAMELESS.test(real)) { const had = out.get(name); if (had !== undefined) { if (had?.slice(7) !== real) out.set(name, null); continue; } const i = out.size; out.set(name, 'ANON' + String.fromCharCode(65 + Math.floor(i / 26) % 26, 65 + i % 26) + '+' + real); }   // 같은 이름으로 다른 글꼴이 둘이면(합친 PDF) 가를 수 없다
      } catch { /* 이름표가 없거나 깨진 글꼴 — 예전대로 갈래로 고른다 */ }
    }
  }
  for (const [k, v] of out) if (v === null) out.delete(k);
  return out;
}
