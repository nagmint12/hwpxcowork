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
