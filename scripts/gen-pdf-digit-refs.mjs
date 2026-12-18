// [hwpx-cowork] PDF 네모 번호 되살리기용 숫자 견줌표 생성기 — 공개 글꼴(나눔고딕·나눔명조, SIL OFL 1.1)의 0~9 윤곽을
// engine/pdf2/puaglyph.js 와 같은 방식으로 격자에 칠해 engine/pdf2/digitrefs.js 를 쓴다. 글꼴 파일·윤곽은 싣지 않는다(격자 그림만).
// 사용: node scripts/gen-pdf-digit-refs.mjs [--engine <engine/pdf2 폴더>] [--fonts <글꼴 폴더>]
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const engine = path.resolve(arg('--engine', 'engine/pdf2')), fontDir = arg('--fonts', 'C:/Windows/Fonts');
const { parseTTF, polygons, digitFeature } = await import(pathToFileURL(path.join(engine, 'puaglyph.js')).href);
const { REF_W, REF_H } = await import(pathToFileURL(path.join(engine, 'digitrefs.js')).href);
const FONTS = ['NanumGothic.ttf', 'NanumGothicBold.ttf', 'NanumMyeongjo.ttf', 'NanumMyeongjoBold.ttf'];
const refs = Array.from({ length: 10 }, () => []);
for (const f of FONTS) {
  const ttf = parseTTF(fs.readFileSync(path.join(fontDir, f)));
  for (let d = 0; d <= 9; d++) {
    const f = digitFeature(polygons(ttf.contoursOf(ttf.glyphOf(0x30 + d))));
    refs[d].push([f.holes, f.feat.map(v => v.toString(36)).join('')]);
  }
}
const lines = ['// 생성물 — 손으로 고치지 않는다(scripts/gen-pdf-digit-refs.mjs). 숫자 0~9 의 견줌 격자(가로 ' + REF_W + ' × 세로 ' + REF_H + ' 칸의 칠한 농도 0~16, 36진 한 글자) + 구멍 수.',
  '// 근원: ' + FONTS.join('·') + ' (나눔글꼴, SIL Open Font License 1.1) — 윤곽·글꼴 파일은 싣지 않는다.',
  `export const REF_W = ${REF_W}, REF_H = ${REF_H};`, 'export const DIGIT_REFS = ['];
refs.forEach((r, d) => lines.push(`  [${d}, [\n${r.map(([h, s]) => `    [${h}, '${s}'],`).join('\n')}\n  ]],`));
lines.push('];', '');
fs.writeFileSync(path.join(engine, 'digitrefs.js'), lines.join('\n'));
console.log('digitrefs', refs.map(r => r.length).join(','));
