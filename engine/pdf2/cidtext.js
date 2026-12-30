// [hwpx-cowork] 2026-12-30 유니코드 표(ToUnicode)에 빠진 글자를 PDF 에 든 글꼴 파일의 글자표(cmap)로 되살린다.
// 웹 디자인 도구가 만든 PDF 는 빈칸을 U+0001 로 적고 쉼표·따옴표·물음표를 표에서 빼 pdf.js 가 U+0000 을 준다 — 제목의 낱말이 모두 붙었다(시험 문서 16·62쪽).
// 부르는 곳은 scene.js show 하나 — 글자가 제어 문자(U+0000~001F)일 때만이라 멀쩡한 글자는 바뀌지 않는다. 트루타입(FontFile2) + Identity-H + CIDToGIDMap Identity(글자 번호 = 글리프 번호)만 본다.
import { Name, latin1 } from './pdfobj.js';

function tables(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), t = {};
  for (let i = 0, n = dv.getUint16(4); i < n; i++) { const r = 12 + 16 * i; t[String.fromCharCode(b[r], b[r + 1], b[r + 2], b[r + 3])] = [dv.getUint32(r + 8), dv.getUint32(r + 12)]; }
  return { dv, t };
}
/** 글꼴 파일 → { char: Map(글리프 번호 → 글자), blank(번호) → 그림 없는 글리프인가 } */
function readFont(b) {
  const { dv, t } = tables(b), char = new Map(); let left = 300000;           // 겹친 구간을 수없이 적은 글꼴에서 멈추지 않게 if (!t.glyf || !t.loca || !t.head) return null;
  const long = dv.getInt16(t.head[0] + 50) === 1, count = t.loca[1] / (long ? 4 : 2) - 1, at = i => (long ? dv.getUint32(t.loca[0] + 4 * i) : 2 * dv.getUint16(t.loca[0] + 2 * i));
  const put = (u, g) => { if (g && u >= 0x20 && !(u >= 0xe000 && u <= 0xf8ff) && !(u >= 0xd800 && u <= 0xdfff) && !char.has(g)) char.set(g, String.fromCodePoint(u)); };
  if (t.cmap) for (let i = 0, n = dv.getUint16(t.cmap[0] + 2); i < n; i++) {
    const r = t.cmap[0] + 4 + 8 * i, plat = dv.getUint16(r), enc = dv.getUint16(r + 2), o = t.cmap[0] + dv.getUint32(r + 4), f = dv.getUint16(o); if (!(plat === 0 || (plat === 3 && (enc === 1 || enc === 10)))) continue;
    if (f === 4) {
      const sc = dv.getUint16(o + 6) / 2, E = o + 14, B = E + 2 * sc + 2, D = B + 2 * sc, R = D + 2 * sc;
      for (let k = 0; k < sc; k++) { const e = dv.getUint16(E + 2 * k), s = dv.getUint16(B + 2 * k), d = dv.getUint16(D + 2 * k), ro = dv.getUint16(R + 2 * k); for (let u = s; u <= e && u < 0xffff && left-- > 0; u++) { let g = ro ? dv.getUint16(R + 2 * k + ro + 2 * (u - s)) : u; if (g || !ro) g = (g + d) & 0xffff; put(u, g); } }
    } else if (f === 12) for (let k = 0, n2 = Math.min(dv.getUint32(o + 12), 20000); k < n2; k++) { const q = o + 16 + 12 * k, s = dv.getUint32(q), e = Math.min(dv.getUint32(q + 4), s + 70000), g = dv.getUint32(q + 8); for (let u = s; u <= e && left-- > 0; u++) put(u, g + u - s); }
  }
  return { char, blank: g => g > 0 && g < count && at(g) === at(g + 1) };
}
/** 객체 읽개(lazyObjects) → (글꼴 이름 'ABCDEF+이름', 글자 번호) → 글자 | null */
export function cidText(objects) {
  let index = null; const fonts = new Map();
  const load = name => {
    const o = objects(); if (!o) return null;
    if (!index) { index = new Map(); for (const n of new Set([...o.at.keys(), ...o.packed.keys()])) { const d = o.get(n); if (d instanceof Map && o.val(d.get('Subtype'))?.n === 'Type0') { const b = o.val(d.get('BaseFont'))?.n; if (b) { if (!index.has(b)) index.set(b, []); index.get(b).push(d); } } } }
    // 같은 이름의 글꼴이 여럿이면(웹 디자인 도구 는 쪽 묶음마다 부분집합을 새로 싣는다 — 글자 번호는 같다) 글자표를 합친다. 한 번호에 다른 글자가 하나라도 있으면 번호가 서로 다른 글꼴이므로 쓰지 않는다
    const all = (index.get(name) || []).map(d => one(o, d)).filter(Boolean); if (!all.length) return null;
    const char = new Map(); for (const f of all) for (const [g, c] of f.char) { if (char.has(g) && char.get(g) !== c) return null; char.set(g, c); }
    return { char, blank: g => all.every(f => f.blank(g)) };
  };
  const one = (o, d) => {
    if (!/^Identity-/.test(o.val(d.get('Encoding'))?.n || '')) return null;
    const c = o.val(o.val(d.get('DescendantFonts'))?.[0]), map = o.val(c?.get?.('CIDToGIDMap')), file = o.val(o.val(c?.get?.('FontDescriptor'))?.get?.('FontFile2'));
    if (!file?.dict || (map != null && !(map instanceof Name && map.n === 'Identity'))) return null;
    const b = o.data(file); return b ? readFont(b) : null;
  };
  // 글꼴 파일의 글자표에도 없는 글자(대체 글리프로 바꿔 쓴 따옴표·물음표·괄호): 크롬 등 는 쪽 내용에 '/Span << /ActualText <FEFF003F> >> BDC … <56DE> Tj EMC' 로 원문을 적는다.
  //   한 글자를 한 글리프로 적은 것만 배운다(쪽마다, 글꼴 이름 + 번호)
  const pages = new Map();
  const spans = no => {
    if (pages.has(no)) return pages.get(no);
    const out = new Map(), o = objects(); pages.set(no, out); const page = o?.get(no); if (!(page instanceof Map)) return out;
    let res = null; for (let d = page, i = 0; d instanceof Map && !res && i < 40; i++) { res = o.val(d.get('Resources')); d = o.val(d.get('Parent')); }
    const fonts = o.val(res?.get?.('Font')), c = o.val(page.get('Contents')), text = (Array.isArray(c) ? c : [page.get('Contents')]).map(v => { const s = o.val(v), b = s?.dict && o.data(s); return b ? latin1(b) : ''; }).join('\n');
    if (!fonts || !text.includes('/ActualText')) return out;
    let face = null;
    for (const m of text.matchAll(/\/([^\s/<>[\]()]+)\s+-?[\d.]+\s+Tf|\/Span\s*<<\s*\/ActualText\s*<FEFF([0-9A-Fa-f]{4})>\s*>>\s*BDC([^<>()]{0,200})<([0-9A-Fa-f]{4})>\s*Tj\s*EMC/g)) {
      const f = m[1] || /\/([^\s/]+)\s+-?[\d.]+\s+Tf/.exec(m[3] || '')?.[1]; if (f) face = o.val(o.val(fonts.get(f))?.get?.('BaseFont'))?.n || null;
      if (m[2] && face) { const u = parseInt(m[2], 16), k = face + '|' + parseInt(m[4], 16); if (u >= 0x20 && !(u >= 0xd800 && u <= 0xf8ff)) out.set(k, out.has(k) && out.get(k) !== String.fromCharCode(u) ? null : String.fromCharCode(u)); }
    }
    return out;
  };
  return (name, cid, pageNo) => {
    if (!name || !(cid > 0)) return null;
    let told = null; try { told = spans(pageNo).get(name + '|' + cid); } catch { told = null; }
    if (told) return told;
    if (!fonts.has(name)) { let f = null; try { f = load(name); } catch { f = null; } fonts.set(name, f); }
    const f = fonts.get(name); return f ? f.char.get(cid) || (f.blank(cid) ? ' ' : null) : null;
  };
}
