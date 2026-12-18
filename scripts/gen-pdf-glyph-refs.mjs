// [hwpx-cowork] 2026-12-18 고침 AD: PDF 윤곽 글자(글자를 채운 경로로 그린 것 — cairo 가 영문·숫자·문장부호를 그렇게 찍는다) 되살리기용 견줌표 생성기.
// 공개 글꼴(나눔명조·나눔고딕 보통·굵게, SIL OFL 1.1)의 ASCII 글자·※ 윤곽을 엔진(glyphtext.js)과 같은 방식으로 격자에 칠해 glyphrefs.js 를 쓴다.
// 글꼴 파일·윤곽은 싣지 않는다(10×10 격자 농도 + 글자 상자·진행 폭(1/1000 em) + 구멍 수만).
// 사용: node gen-pdf-glyph-refs.mjs [--engine <엔진 폴더>] [--fonts <글꼴 폴더>]   (scripts/ — 2026-12-18 AD 반영 때 옮김)
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const engine = path.resolve(arg('--engine', 'engine/pdf2')), fontDir = arg('--fonts', 'C:/Windows/Fonts');
const { parseTTF, polygons } = await import(pathToFileURL(path.join(engine, 'puaglyph.js')).href);
const { glyphFeature, GRID } = await import(pathToFileURL(path.join(engine, 'glyphtext.js')).href);
const FONTS = ['NanumMyeongjo.ttf', 'NanumMyeongjoBold.ttf', 'NanumGothic.ttf', 'NanumGothicBold.ttf'];
const CHARS = [];
for (let c = 0x21; c <= 0x7e; c++) CHARS.push(String.fromCharCode(c));
CHARS.push('※', '·', '‘', '’', '“', '”', '∼', '…');
const out = [];
for (const [fi, f] of FONTS.entries()) {
  const ttf = parseTTF(fs.readFileSync(path.join(fontDir, f)));
  // 진행 폭: hmtx
  const d = fs.readFileSync(path.join(fontDir, f));
  const u16 = o => (d[o] << 8) | d[o + 1], u32 = o => ((d[o] << 24) >>> 0) + (d[o + 1] << 16) + (d[o + 2] << 8) + d[o + 3];
  const tables = {}; for (let i = 0; i < u16(4); i++) { const o = 12 + i * 16; tables[String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3])] = u32(o + 8); }
  const nH = u16(tables.hhea + 34);
  const advOf = g => u16(tables.hmtx + Math.min(g, nH - 1) * 4);
  for (const ch of CHARS) {
    const g = ttf.glyphOf(ch.codePointAt(0));
    if (g == null) continue;
    const polys = polygons(ttf.contoursOf(g)).map(p => p.map(([x, y]) => [x / ttf.upem, y / ttf.upem]));
    if (!polys.length) continue;
    const ft = glyphFeature(polys);
    if (!ft) continue;
    const k = v => Math.round(v * 1000);
    out.push([ch, fi, ft.holes, k(ft.box.x0), k(ft.box.y0), k(ft.box.x1), k(ft.box.y1), k(advOf(g) / ttf.upem), ft.grid.map(v => v.toString(36)).join(''), ft.parts]);
  }
}
const lines = [
  '// 생성물 — 손으로 고치지 않는다(gen-pdf-glyph-refs.mjs). 글자 윤곽 견줌표: [글자, 글꼴, 구멍 수, 상자 x0·y0·x1·y1(1/1000 em, 기준선 y=0 위로 +), 진행 폭, ' + GRID + '×' + GRID + ' 격자 농도(0~16, 36진 한 글자), 덩이 수]',
  '// 근원: ' + FONTS.join('·') + ' (나눔글꼴, SIL Open Font License 1.1) — 윤곽·글꼴 파일은 싣지 않는다.',
  `export const GLYPH_GRID = ${GRID};`, 'export const GLYPH_REFS = [',
  ...out.map(r => '  ' + JSON.stringify(r) + ','), '];', ''];
fs.writeFileSync(path.join(engine, 'glyphrefs.js'), lines.join('\n'));
console.log('glyphrefs', out.length);
