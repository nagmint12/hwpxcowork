// [hwpx-cowork] 2026-12-19 쪽 그림 그리기 보정(server/mcp2/preview-paint.js) — 글자 자리는 엔진 그대로, 칠할 글꼴·합성 굵기만 편집기와 맞춘다.
// ① 판정표 사본이 편집기 원본(studio/build/patches.mjs)과 같다 ② 없는 명조 이름 → Noto Serif KR, 없는 고딕 이름 → 고딕 대체, 있는 글꼴은 그대로
// ③ 굵은 꼴이 없는 굵게 → 같은 색 획(글자 크기 × 0.02), 엔진이 이미 실은 획·자리는 그대로 ④ 실제 resvg 로 굵게가 보통보다 진하다 ⑤ 쪽 그림(renderDocPage) 경로.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { root } from './helpers/server.mjs';
import { coworkSerifFamily, SAME_FACE_ALIASES, FAUX_BOLD_STROKE_EM, prepareSvgForResvg, paintFacts, paintFactsOfFiles, fontFacesOf } from '../server/mcp2/preview-paint.js';
import { previewFonts, renderDocPage } from '../server/mcp2/preview.js';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';

const require = createRequire(import.meta.url);

test('판정표 사본 = 편집기 원본(studio/build/patches.mjs)', (t) => {
  const file = path.join(root, 'studio', 'build', 'patches.mjs');
  if (!fs.existsSync(file)) { t.skip('studio/build 없음'); return; }
  const src = fs.readFileSync(file, 'utf8');
  const fn = /export function coworkSerifFamily\(name: string\): boolean \{\n\s*return (.+);\n\}/.exec(src);
  assert.ok(fn, 'coworkSerifFamily 원본을 찾지 못함');
  assert.equal(fn[1], "(/명조|바탕|궁서|myeong|myung|batang|gungsuh|serif/i.test(name) && !/sans/i.test(name)) || COWORK_HFT_SERIF_LATIN.test(name.trim())");
  assert.match(src, /const COWORK_HFT_SERIF_LATIN = \/\^\(\?:HCI \(\?:Poppy\|Tulip\|Bellflower\|Morning Glory\|Centaurea\)\|Palatino\(\?: Linotype\)\?\)\$\/i;/);
  const table = /COWORK_SAME_FACE_ALIASES[^=]*= Object\.freeze\(\{([\s\S]*?)\}\);/.exec(src)?.[1];
  assert.ok(table, 'COWORK_SAME_FACE_ALIASES 원본을 찾지 못함');
  const orig = {};
  for (const m of table.matchAll(/'([^']+)': \[([^\]]*)\]/g)) orig[m[1]] = [...m[2].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  assert.deepEqual(orig, { ...SAME_FACE_ALIASES });
  for (const [n, want] of [['휴먼명조', true], ['HY신명조', true], ['함초롬바탕', true], ['궁서', true], ['Palatino Linotype', true], ['HCI Poppy', true], ['맑은 고딕', false], ['Noto Sans KR', false], ['HY헤드라인M', false]]) assert.equal(coworkSerifFamily(n), want, n);
});

// 가짜 사실: 명조 대체 Noto Serif KR(굵게 있음) · 고딕 대체 KoPub(굵게 있음) · 함초롬바탕(굵게 없음)
const fakeFacts = () => ({
  families: new Map([['noto serif kr', { name: 'Noto Serif KR', bold: true }], ['kopubworlddotum', { name: 'KoPubWorldDotum', bold: true }], ['hcr batang', { name: 'HCR Batang', bold: false }], ['함초롬바탕', { name: '함초롬바탕', bold: false }]]),
  serif: 'Noto Serif KR', sans: 'KoPubWorldDotum',
});
const ff = (...names) => names.map((n) => (/^(serif|sans-serif)$/.test(n) ? n : `&apos;${n}&apos;`)).join(',');
const textEl = (fam, extra = '') => `<text x="10.5" y="20.25" font-family="${fam}" font-size="20"${extra} fill="#112233">가</text>`;

test('계열 대체: 없는 명조·고딕 이름만 맨 앞에 대체 글꼴, 있는 글꼴·자리는 그대로', () => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg">${[
    textEl(ff('휴먼명조', '한컴바탕', '함초롬바탕', 'serif')),
    textEl(ff('나눔고딕', 'NanumGothic', '함초롬바탕', 'sans-serif')),
    textEl(ff('함초롬바탕', 'HCR Batang', 'serif')),
    textEl(ff('KoPubWorld돋움체', 'Noto Sans KR')),   // 같은 글꼴 다른 이름 표(KoPubWorld돋움체 → KoPubWorldDotum Medium) — 여기서는 실은 이름이 아님
    textEl(ff('Times New Roman', '함초롬바탕', 'serif')),   // 이름에 '명조'가 없어도 엔진이 체인 끝에 'serif' 를 두면 명조 대체
  ].join('\n')}</svg>`;
  const facts = fakeFacts(); facts.families.set('kopubworlddotum medium', { name: 'KoPubWorldDotum Medium', bold: true });
  const r = prepareSvgForResvg(svg, facts);
  const tags = r.svg.match(/<text[^>]*>/g);
  assert.match(tags[0], /font-family="&apos;Noto Serif KR&apos;,&apos;휴먼명조&apos;/);
  assert.match(tags[1], /font-family="&apos;KoPubWorldDotum&apos;,&apos;나눔고딕&apos;/);
  assert.equal(tags[2], svg.match(/<text[^>]*>/g)[2], '실은 글꼴은 그대로');
  assert.equal(tags[3], svg.match(/<text[^>]*>/g)[3], '같은 글꼴 다른 이름이 실려 있으면 그대로');
  assert.match(tags[4], /font-family="&apos;Noto Serif KR&apos;,&apos;Times New Roman&apos;/);
  for (const t of tags) assert.match(t, /x="10\.5" y="20\.25"/, '자리는 그대로');
  assert.equal(r.swapped, 3);
});

test('합성 굵기: 굵은 꼴이 없을 때만 같은 색 획, 엔진 획은 그대로', () => {
  const svg = [
    textEl(ff('함초롬바탕', 'HCR Batang'), ' font-weight="bold"'),
    textEl(ff('함초롬바탕', 'HCR Batang'), ' font-weight="400"'),
    textEl(ff('휴먼명조', '함초롬바탕'), ' font-weight="bold"'),        // 대체 = Noto Serif KR(굵게 있음) → 획 없음
    textEl(ff('휴먼명조', '함초롬바탕'), ' stroke="#112233" stroke-width="0.400"'),   // 엔진 가짜 굵기 획 — 그대로
  ].join('');
  const r = prepareSvgForResvg(svg, fakeFacts());
  const tags = r.svg.match(/<text[^>]*>/g);
  assert.match(tags[0], new RegExp(`stroke="#112233" stroke-width="${(20 * FAUX_BOLD_STROKE_EM).toFixed(3)}"`));
  assert.doesNotMatch(tags[1], /stroke/);
  assert.doesNotMatch(tags[2], /stroke/);
  assert.match(tags[2], /&apos;Noto Serif KR&apos;/);
  assert.equal((tags[3].match(/stroke-width/g) || []).length, 1);
  assert.equal(r.strokes, 1);
  assert.equal(prepareSvgForResvg(svg, null).svg, svg, '사실이 없으면 그대로');
});

/** 실제 resvg 로 그린 어두운 점 수 */
async function darkCount(svg, fontBuffers) {
  const R = await import(pathToFileURL(require.resolve('@resvg/resvg-wasm')).href);
  const api = R.initWasm ? R : R.default;
  try { await api.initWasm(fs.readFileSync(require.resolve('@resvg/resvg-wasm/index_bg.wasm'))); } catch { /* 이미 초기화 */ }
  const r = new api.Resvg(svg, { font: { fontBuffers, defaultFontSize: 16 }, background: 'white', shapeRendering: 2, textRendering: 1 });
  const img = r.render(); const px = img.pixels; let n = 0;
  for (let i = 0; i < px.length; i += 4) if (px[i] + px[i + 1] + px[i + 2] < 3 * 128) n++;
  img.free(); r.free();
  return n;
}

test('실제 resvg: 굵은 꼴이 없는 글꼴의 굵게가 보통보다 진하다 · 없는 명조 이름은 Noto Serif KR 로 칠한다', async (t) => {
  const files = await previewFonts(null);
  const buffers = files.map((f) => new Uint8Array(fs.readFileSync(f)));
  const facts = paintFacts(buffers);
  const noBold = [...facts.families.values()].find((f) => !f.bold);
  if (!noBold) { t.skip('굵은 꼴이 없는 글꼴이 실려 있지 않음'); return; }
  const line = (fam, extra) => `<svg xmlns="http://www.w3.org/2000/svg" width="260" height="40"><text x="4" y="30" font-family="${fam}" font-size="28"${extra} fill="#000000">가나다라마바</text></svg>`;
  const fam = ff(noBold.name, 'serif');
  const normal = await darkCount(prepareSvgForResvg(line(fam, ''), facts).svg, buffers);
  const before = await darkCount(line(fam, ' font-weight="bold"'), buffers);
  const after = await darkCount(prepareSvgForResvg(line(fam, ' font-weight="bold"'), facts).svg, buffers);
  t.diagnostic(`${noBold.name}: 보통 ${normal} · 굵게(고치기 전) ${before} · 굵게(고친 뒤) ${after}`);
  assert.equal(before, normal, 'resvg 는 굵은 꼴이 없으면 합성하지 않는다(고치기 전 사실)');
  assert.ok(after > normal * 1.1, `굵게가 10% 넘게 진해야 한다: ${normal} → ${after}`);
  if (facts.families.has('noto serif kr')) {
    const human = await darkCount(prepareSvgForResvg(line(ff('휴먼명조', '함초롬바탕', 'serif'), ''), facts).svg, buffers);
    const noto = await darkCount(line(ff('Noto Serif KR'), ''), buffers);
    assert.equal(human, noto, '없는 명조(휴먼명조)는 Noto Serif KR 로 칠한다');
  }
});

test('fontFacesOf: 실은 글꼴의 이름·굵기를 읽는다(읽지 못하면 빈 목록)', async () => {
  assert.deepEqual(fontFacesOf(Buffer.from('not a font')), []);
  const files = await previewFonts(null);
  if (!files.length) return;
  const facts = paintFactsOfFiles(files);
  assert.ok(facts.families.size > 0);
  assert.ok(facts.sans || facts.serif);
});

/** 함초롬바탕 보통·굵게 두 줄 문서 */
function boldDoc() {
  const doc = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  let h = doc.header.xml; const ids = {};
  h = h.replace(/<hh:fontface lang="(\w+)" fontCnt="(\d+)">([\s\S]*?)<\/hh:fontface>/g, (all, lang, cnt, body) => {
    ids[lang] = Number(cnt);
    return `<hh:fontface lang="${lang}" fontCnt="${Number(cnt) + 1}">${body}<hh:font id="${cnt}" face="함초롬바탕" type="TTF" isEmbedded="0"><hh:typeInfo familyType="FCAT_UNKNOWN" weight="5" proportion="0" contrast="0" strokeVariation="0" armStyle="0" letterform="0" midline="0" xHeight="0"/></hh:font></hh:fontface>`;
  });
  const cp1 = /<hh:charPr id="1"[\s\S]*?<\/hh:charPr>/.exec(h)[0];
  const n = (h.match(/<hh:charPr /g) || []).length;
  const ref = `<hh:fontRef ${['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'].map((k) => `${k}="${ids[k.toUpperCase()]}"`).join(' ')}/>`;
  const mk = (id, bold) => cp1.replace('id="1"', `id="${id}"`).replace('height="1100"', 'height="2400"').replace(/<hh:fontRef [^>]*\/>/, ref).replace('<hh:underline ', bold ? '<hh:bold/><hh:underline ' : '<hh:underline ');
  h = h.replace(/(<hh:charProperties itemCnt=")(\d+)(")/, (_, a, c, z) => `${a}${Number(c) + 2}${z}`).replace('</hh:charProperties>', `${mk(n, false)}${mk(n + 1, true)}</hh:charProperties>`);
  doc.header.xml = h; doc.container.setText('Contents/header.xml', h);
  const fresh = new HwpxDoc(containerFromBytesSync(docBytesSync(doc)));
  const sec = fresh.sections[0]; const first = sec.bodyParas[0];
  const p = (cp) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${cp}"><hp:t>가나다라마바사아자차</hp:t></hp:run></hp:p>`;
  sec.load(sec.xml.slice(0, first.end) + p(n) + p(n + 1) + sec.xml.slice(first.end));
  return Buffer.from(docBytesSync(fresh));
}

test('쪽 그림(renderDocPage): 함초롬바탕 굵게 줄이 보통 줄보다 진하다', { timeout: 120000 }, async (t) => {
  const files = await previewFonts(null);
  const facts = paintFactsOfFiles(files);
  const hcr = facts.families.get('함초롬바탕') || facts.families.get('hcr batang');
  if (!hcr) { t.skip('함초롬바탕이 실려 있지 않음'); return; }
  const r = await renderDocPage(boldDoc(), { page: 0, widthPx: 800 });
  // 쪽 그림 경로 그대로 보려고 나온 PNG 를 풀어 줄마다 어두운 점을 센다
  const { PNG } = await pngDecoder();
  const img = PNG(r.png);
  const rows = []; // 어두운 점이 있는 가로줄 덩어리
  let cur = null;
  for (let y = 0; y < img.height; y++) {
    let n = 0; for (let x = 0; x < img.width; x++) { const o = (y * img.width + x) * 4; if (img.data[o] + img.data[o + 1] + img.data[o + 2] < 3 * 128) n++; }
    if (n) { if (!cur) rows.push(cur = { from: y, dark: 0 }); cur.dark += n; } else cur = null;
  }
  const lines = rows.filter((b) => b.dark > 50);
  assert.ok(lines.length >= 2, `글 줄 둘을 찾지 못함: ${JSON.stringify(rows)}`);
  t.diagnostic(`보통 ${lines[0].dark} · 굵게 ${lines[1].dark} · 굵은 꼴 ${hcr.bold ? '있음' : '없음(합성)'}`);
  assert.ok(lines[1].dark > lines[0].dark * 1.1, `굵게 줄이 10% 넘게 진해야 한다: ${lines[0].dark} → ${lines[1].dark}`);
});

/** 작은 PNG 풀기(8비트 RGBA·RGB·회색, 필터 0~4) — 시험용 */
async function pngDecoder() {
  const zlib = await import('node:zlib');
  const PNG = (buf) => {
    let o = 8; let w = 0, h = 0, ct = 0; const idat = [];
    while (o < buf.length) {
      const len = buf.readUInt32BE(o); const type = buf.toString('latin1', o + 4, o + 8); const data = buf.subarray(o + 8, o + 8 + len);
      if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); ct = data[9]; assert.equal(data[8], 8, '8비트 PNG 만'); }
      if (type === 'IDAT') idat.push(data);
      o += 12 + len;
    }
    const ch = { 0: 1, 2: 3, 6: 4, 4: 2 }[ct]; const raw = zlib.inflateSync(Buffer.concat(idat)); const stride = w * ch;
    const out = Buffer.alloc(w * h * 4); let prev = Buffer.alloc(stride);
    for (let y = 0; y < h; y++) {
      const f = raw[y * (stride + 1)]; const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
      for (let i = 0; i < stride; i++) {
        const a = i >= ch ? line[i - ch] : 0, b = prev[i], c = i >= ch ? prev[i - ch] : 0;
        const p = a + b - c; const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        line[i] = (line[i] + [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 255;
      }
      for (let x = 0; x < w; x++) { const s = x * ch; const d = (y * w + x) * 4; const g = ch < 3; out[d] = line[s]; out[d + 1] = g ? line[s] : line[s + 1]; out[d + 2] = g ? line[s] : line[s + 2]; out[d + 3] = 255; }
      prev = line;
    }
    return { width: w, height: h, data: out };
  };
  return { PNG };
}
