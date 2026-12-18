#!/usr/bin/env node
// [hwpx-cowork] 2026-12-10 글꼴 표(font_metrics_local.json)의 글꼴마다 Windows 가 알려 주는 동아시아 문자 집합을 적는다.
//
// 한/글 2022 는 설치 글꼴의 문자 집합(EnumFontFamiliesEx 가 알려 준 lfCharSet 들)으로 언어 슬롯마다 그 TTF 가 '있는지' 정한다
// (한글 = HANGUL_CHARSET, 한자 = SHIFTJIS·GB2312·HANGUL·CHINESEBIG5 중 하나,
// 일어 = SHIFTJIS·GB2312·HANGUL 중 하나, 그 밖 언어 = 설치만 되면). Windows 는 TrueType 글꼴의 문자 집합을
// OS/2 ulCodePageRange1 에서 얻는다: 비트 17 = 932(SHIFTJIS), 18 = 936(GB2312), 19 = 949(HANGUL), 20 = 950(BIG5).
// 실측: Times New Roman 을 문서 대체 글꼴로 둔 사례는 한글·한자·일어 슬롯에서 건너뛴다.
//
// 쓰는 법: node scripts/gen-font-charsets.mjs [--rhwp <rhwp 나무>]
//   그 나무의 src/renderer/font_metrics_local.json 글꼴 차례 그대로 src/renderer/font_charsets_local.rs 를 쓴다
//   (font_metrics_local.rs 의 LOCAL_FONT_FACES 와 같은 차례 — gen-font-metrics 를 다시 돌린 뒤에도 이것을 다시 돌린다).
//   생성물이므로 손으로 고치지 않는다.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--rhwp') { i++; continue; }
  throw new Error(`모르는 인자: ${args[i]}`);
}
const at = args.indexOf('--rhwp');
const RHWP = at >= 0 ? path.resolve(args[at + 1] || '') : path.join(root, 'vendor', 'rhwp');
const JSON_IN = path.join(RHWP, 'src', 'renderer', 'font_metrics_local.json');
const RS_OUT = path.join(RHWP, 'src', 'renderer', 'font_charsets_local.rs');
if (!fs.existsSync(JSON_IN)) throw new Error(`글꼴 표 없음: ${JSON_IN}`);

function faceOffset(buf, index) {
  if (buf.toString('latin1', 0, 4) !== 'ttcf') return 0;
  return buf.readUInt32BE(12 + index * 4);
}
function os2(buf, off) {
  const n = buf.readUInt16BE(off + 4);
  for (let i = 0; i < n; i++) {
    const r = off + 12 + i * 16;
    if (buf.toString('latin1', r, r + 4) === 'OS/2') return { off: buf.readUInt32BE(r + 8), len: buf.readUInt32BE(r + 12) };
  }
  return null;
}

// 비트 차례 = 한/글 문자 집합 표 차례(1 SHIFTJIS · 2 GB2312 · 3 HANGUL · 4 CHINESEBIG5).
const CP_BITS = [[17, 1], [18, 2], [19, 3], [20, 4]];
const faces = JSON.parse(fs.readFileSync(JSON_IN, 'utf8')).faces;
const out = [];
let noRange = 0;
const cache = new Map();
for (const f of faces) {
  let buf = cache.get(f.file);
  if (!buf) { buf = fs.readFileSync(f.file); cache.set(f.file, buf); }
  const t = os2(buf, faceOffset(buf, f.index));
  let bits = 0;
  if (t && t.len >= 86 && buf.readUInt16BE(t.off) >= 1) {
    const range1 = buf.readUInt32BE(t.off + 78);
    for (const [cp, bit] of CP_BITS) if (range1 & (1 << cp)) bits |= 1 << bit;
  } else {
    // OS/2 판 0(코드 페이지 범위 없음): 이 PC 표에 있으면 따로 센다 — 규칙을 지어내지 않고 0(동아시아 없음)으로 둔다.
    noRange++;
  }
  out.push(bits);
}
let rs = '// 자동 생성: node scripts/gen-font-charsets.mjs — 손으로 고치지 않는다.\n';
rs += '// font_metrics_local.rs 의 LOCAL_FONT_FACES 차례마다 OS/2 ulCodePageRange1 의 동아시아 문자 집합\n';
rs += '// (비트 1 SHIFTJIS · 2 GB2312 · 3 HANGUL · 4 CHINESEBIG5 — 한/글 2022 문자 집합 표 차례).\n';
rs += `pub(crate) static LOCAL_FACE_CHARSETS: [u8; ${out.length}] = [\n`;
for (let i = 0; i < out.length; i += 32) rs += `    ${out.slice(i, i + 32).join(', ')},\n`;
rs += '];\n';
fs.writeFileSync(RS_OUT, rs.replace(/\r?\n/g, '\r\n'));
console.log(`[gen-font-charsets] ${out.length}개 글꼴 → ${path.relative(root, RS_OUT)} (코드 페이지 범위 없는 글꼴 ${noRange}개, 한글 ${out.filter((b) => b & 8).length}개)`);
