// [hwpx-cowork] PDF U+F000 글자 되살리기 표 생성기 — 한/글 2022 가 찍은 시험 PDF(글자마다 원래 코드를 표지로 단 문서)에서
// 엔진과 같은 길(pdf.js + engine/pdf2/puaglyph.js printOf)로 뽑은 '윤곽 지문 → 코드' 짝(pua-extract 결과 rows.json)으로 engine/pdf2/puatable.js 를 쓴다.
// 지문은 윤곽 점을 해시한 값(되돌릴 수 없음) — 글꼴 파일·윤곽은 싣지 않는다. 같은 지문에 코드가 여럿(같은 모양의 다른 글자)이면
// 싣지 않는다(U+F000 그대로) — 틀린 글자로 바꾸는 것이 남겨 두는 것보다 나쁘다(시험 문서 110쪽: 같은 숫자 모양에 F0293·F02C4 가 함께 걸림).
// 사용: node scripts/gen-pdf-pua-table.mjs <rows.json> [--engine engine/pdf2]
import fs from 'node:fs'; import path from 'node:path';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const rows = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')), engine = path.resolve(arg('--engine', 'engine/pdf2'));
const byFp = new Map();
// 싣는 범위: 한컴 평면 15 사용자 영역 + 이모지(U+1F000~1FFFF). 확장 B 한자 등은 시험 표본뿐이라 싣지 않는다.
const inScope = c => { const v = parseInt(c, 16); return v >= 0xF0000 || (v >= 0x1F000 && v <= 0x1FFFF); };
for (const r of rows) if (r.pdf === 'f000' && r.fp && inScope(r.code)) { if (!byFp.has(r.fp)) byFp.set(r.fp, new Set()); byFp.get(r.fp).add(r.code); }
const pairs = []; let dropped = 0;
for (const [fp, set] of [...byFp].sort()) {
  if (set.size === 1) pairs.push([fp, parseInt([...set][0], 16)]); else dropped++;
}
// 9바이트 한 짝(지문 6 + 코드 3) → base64
const buf = Buffer.alloc(pairs.length * 9);
pairs.forEach(([fp, cp], i) => { buf.write(fp, i * 9, 6, 'hex'); buf.writeUIntBE(cp, i * 9 + 6, 3); });
const b64 = buf.toString('base64').replace(/.{1,120}/g, s => `  '${s}' +\n`);
fs.writeFileSync(path.join(engine, 'puatable.js'), `// 생성물 — 손으로 고치지 않는다(scripts/gen-pdf-pua-table.mjs). 한/글 2022 가 찍은 PDF 의 U+F000 글자 윤곽 지문(engine/pdf2/puaglyph.js glyphPrint) → 원래 코드.
// ${pairs.length}짝(같은 모양에 코드가 여럿이라 버린 지문 ${dropped}). 한 짝 = 지문 6바이트 + 코드 3바이트. 글꼴 파일·윤곽은 싣지 않는다.
export const PUA_TABLE_B64 =\n${b64}  '';\n`);
console.log('짝', pairs.length, '버림', dropped, '바이트', buf.length);
