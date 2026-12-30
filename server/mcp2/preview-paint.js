// [hwpx-cowork] 2026-12-19 쪽 그림(read(view='preview')) 그리기 보정 — 조판(글자 자리·폭·줄·쪽)은 엔진 SVG 그대로 두고 resvg 가 '무엇으로 칠할지'만 편집기와 맞춘다.
//   ① 글꼴 계열 대체: SVG 의 글꼴 목록 첫 이름(문서 글꼴 — 엔진이 HFT 를 투영하면 그 TTF 이름)이 쪽 그림에 실은 글꼴에 없으면 편집기처럼
//      명조 계열 이름은 Noto Serif KR, 그 밖은 고딕 대체 글꼴을 맨 앞에 둔다(편집기 studio/build/patches.mjs 'noto-sans-kr-for-unavailable-font').
//      예전에는 엔진 체인 뒤쪽의 '함초롬바탕'·'함초롬돋움' 같은 설치 글꼴로 칠해졌다 — HY신명조·휴먼명조의 전각 낫표·따옴표 칸에 함초롬바탕의
//      반각 낫표가 칸 왼쪽에 놓여 '「 공공기관' 처럼 틈이 보였다(12-18 평가 13·15·17·26).
//   ② 합성 굵기: 굵게(font-weight bold·600 이상)인데 칠할 글꼴에 굵은 꼴이 실려 있지 않으면 같은 색 획을 더한다. 두께 = 글자 크기 × 0.02
//      (엔진이 한/글 가짜 굵기 글꼴에 싣는 획과 같은 값 — vendor/rhwp/src/renderer/mod.rs faux_bold_stroke_width, 한/글 2022 PDF 실측).
//      resvg 는 굵은 파일이 없으면 합성하지 않는다(함초롬바탕 굵게가 보통과 점 하나까지 같았다).
//   엔진이 이미 획을 실은 글자(stroke 가 있는 글자)는 건드리지 않는다. 글자 자리(x·y·transform)는 바꾸지 않는다.
import fs from 'node:fs';

// 편집기 판정표 사본 — 원본 studio/build/patches.mjs 의 coworkSerifFamily·COWORK_HFT_SERIF_LATIN·COWORK_SAME_FACE_ALIASES.
// 서버 묶음에는 studio/build 가 없어 읽어 오지 않고 사본을 둔다 — 시험 tests/preview_paint.test.mjs 가 원본과 같은지 견준다(원본을 고치면 함께).
const COWORK_HFT_SERIF_LATIN = /^(?:HCI (?:Poppy|Tulip|Bellflower|Morning Glory|Centaurea)|Palatino(?: Linotype)?)$/i;
/** 명조·바탕·궁서 계열 이름 — 편집기 coworkSerifFamily 와 같은 판정 */
export function coworkSerifFamily(name) {
  return (/명조|바탕|궁서|myeong|myung|batang|gungsuh|serif/i.test(name) && !/sans/i.test(name)) || COWORK_HFT_SERIF_LATIN.test(String(name).trim());
}
/** 같은 글꼴의 다른 설치 이름(편집기 COWORK_SAME_FACE_ALIASES 사본) */
export const SAME_FACE_ALIASES = Object.freeze({
  'KoPub돋움체': ['KoPubDotum Medium'],
  'KoPubDotum': ['KoPubDotum Medium'],
  'KoPub Dotum': ['KoPubDotum Medium'],
  'KoPub바탕체': ['KoPubBatang Medium'],
  'KoPubBatang': ['KoPubBatang Medium'],
  'KoPub Batang': ['KoPubBatang Medium'],
  'KoPubWorld돋움체': ['KoPubWorldDotum Medium'],
  'KoPubWorldDotum': ['KoPubWorldDotum Medium'],
  'KoPubWorld Dotum': ['KoPubWorldDotum Medium'],
  'KoPubWorld바탕체': ['KoPubWorldBatang Medium'],
  'KoPubWorldBatang': ['KoPubWorldBatang Medium'],
  'KoPubWorld Batang': ['KoPubWorldBatang Medium'],
  '한양견명조': ['HY견명조', 'HYMyeongJo-Extra'],
  '한양견고딕': ['HY견고딕', 'HYGothic-Extra'],
  '한양중고딕': ['HY중고딕', 'HYGothic', 'HYGothic-Medium'],
  '한양신명조': ['HYSinMyeongJo', 'HY신명조', 'HYSinMyeongJo-Medium'],
  'HY중고딕': ['HYGothic', 'HYGothic-Medium'],
  'HY신명조': ['HYSinMyeongJo', 'HYSinMyeongJo-Medium'],
  'HY헤드라인M': ['HYHeadLine', 'HYHeadLine-Medium'],
  'HY그래픽M': ['HYGraphic', 'HYGraphic-Medium'],
});

/** 한/글 PDF 실측 가짜 굵기 획(글자 크기 비율) — 엔진 faux_bold_stroke_width 의 HANCOM_FAUX_BOLD_STROKE_EM 과 같은 값 */
export const FAUX_BOLD_STROKE_EM = 0.02;

// ── 글꼴 파일의 이름·굵기(sfnt name·OS/2·head) ──
const u16 = (b, o) => b.readUInt16BE(o);
const u32 = (b, o) => b.readUInt32BE(o);
function tables(b, at) {
  const n = u16(b, at + 4); const out = {};
  for (let i = 0; i < n; i++) { const r = at + 12 + i * 16; out[b.toString('latin1', r, r + 4)] = { off: u32(b, r + 8), len: u32(b, r + 12) }; }
  return out;
}
function faceOf(b, at) {
  const t = tables(b, at); const families = new Set();
  if (t.name) {
    const base = t.name.off; const count = u16(b, base + 2); const strings = base + u16(b, base + 4);
    for (let i = 0; i < count; i++) {
      const r = base + 6 + i * 12;
      const platform = u16(b, r), enc = u16(b, r + 2), id = u16(b, r + 6), len = u16(b, r + 8), off = strings + u16(b, r + 10);
      if (id !== 1 && id !== 16) continue;
      if (off + len > b.length) continue;
      let s = null;
      if (platform === 3 || platform === 0) { const x = Buffer.from(b.subarray(off, off + len)); x.swap16(); s = x.toString('utf16le'); }
      else if (platform === 1 && enc === 0) s = b.toString('latin1', off, off + len);
      if (s && s.trim()) families.add(s.trim());
    }
  }
  let weight = 400;
  if (t['OS/2'] && t['OS/2'].len >= 6) weight = u16(b, t['OS/2'].off + 4) || 400;
  else if (t.head) weight = u16(b, t.head.off + 44) & 1 ? 700 : 400;
  return { families: [...families], weight };
}
/** 글꼴 바이트(TTF·OTF·TTC) → [{ families, weight }] — 읽지 못하면 [] */
export function fontFacesOf(bytes) {
  try {
    const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (b.toString('latin1', 0, 4) === 'ttcf') {
      const n = u32(b, 8); const out = [];
      for (let i = 0; i < n; i++) out.push(faceOf(b, u32(b, 12 + i * 4)));
      return out;
    }
    return [faceOf(b, 0)];
  } catch { return []; }
}

/**
 * 실은 글꼴들 → 칠하기 사실: families(소문자 이름 → { name, bold }) · serif(명조 대체 이름) · sans(고딕 대체 이름).
 * 명조 대체 = Noto Serif KR(편집기와 같다) → 없으면 실은 명조, 고딕 대체 = Noto Sans KR → 없으면 실은 첫 고딕.
 */
export function paintFacts(fontBytesList) {
  // 이름을 함께 쓰는 꼴끼리 한 무리(KoPubWorldDotum Medium·Bold 는 'KoPubWorldDotum' 을 함께 쓴다) — 무리에 굵은 꼴이 있으면 그 이름들은 굵게가 있다
  const faces = fontBytesList.flatMap((bytes) => fontFacesOf(bytes)).filter((f) => f.families.length);
  const group = faces.map((_, i) => i);
  const root = (i) => { while (group[i] !== i) i = group[i] = group[group[i]]; return i; };
  const byName = new Map(); const order = [];
  faces.forEach((f, i) => { for (const n of f.families) { const k = n.toLowerCase(); if (byName.has(k)) group[root(i)] = root(byName.get(k)); else { byName.set(k, i); order.push(n); } } });
  const boldGroup = new Set(faces.map((f, i) => (f.weight >= 600 ? root(i) : -1)).filter((g) => g >= 0));
  const families = new Map();
  for (const n of order) families.set(n.toLowerCase(), { name: n, bold: boldGroup.has(root(byName.get(n.toLowerCase()))) });
  const has = (n) => families.has(n.toLowerCase());
  const serif = ['Noto Serif KR', 'HCR Batang', '함초롬바탕', 'Nanum Myeongjo', '나눔명조', 'Batang', '바탕'].find(has)
    || order.find((n) => coworkSerifFamily(n)) || null;
  // 고딕 대체: 편집기는 Noto Sans KR — 실려 있지 않으면 실은 차례의 첫 고딕(쪽 그림 글꼴 figureFonts 가 맨 앞)
  const sans = (has('Noto Sans KR') ? 'Noto Sans KR' : order.find((n) => !coworkSerifFamily(n))) || null;
  return { families, serif, sans };
}
/** 글꼴 파일 경로들 → paintFacts(읽지 못한 파일은 건너뛴다) */
export function paintFactsOfFiles(files) {
  const list = [];
  for (const f of files) { try { list.push(fs.readFileSync(f)); } catch { /* 없는 파일 */ } }
  return paintFacts(list);
}

const unq = (s) => s.trim().replace(/^(?:&apos;|&quot;|['"])|(?:&apos;|&quot;|['"])$/g, '').trim();
const quote = (n) => (/^(serif|sans-serif|monospace|cursive|fantasy)$/i.test(n) ? n : `&apos;${n.replace(/&/g, '&amp;').replace(/'/g, '&apos;')}&apos;`);
const isBold = (w) => w != null && (/^(bold|bolder)$/i.test(w) || Number(w) >= 600);

/**
 * 엔진 SVG → resvg 로 칠할 SVG. 글자 자리는 그대로, <text> 의 font-family 맨 앞 이름과(없는 글꼴일 때) 합성 굵기 획만 바꾼다.
 * facts = paintFacts(…). → { svg, swapped(대체한 글자 수), strokes(합성 굵기를 더한 글자 수) }
 */
/**
 * [hwpx-cowork] 2026-12-30 그림 속 SVG(엔진이 WMF·EMF 를 바꾼 것 — <image href="data:image/svg+xml;base64,…">)를 쪽 SVG 안으로 편다.
 * resvg 는 그림으로 넣은 SVG 에 글꼴을 넘기지 않아 그래프의 축·범례 글자가 모두 사라졌다(클라우드 실험 — 선과 막대만 남음). 자리·크기·늘림은 <image> 와 같게, id 는 그림마다 앞말을 붙인다
 */
export function inlineSvgImages(svg) {
  if (typeof svg !== 'string' || !svg.includes('data:image/svg+xml;base64,')) return svg;
  let n = 0;
  return svg.replace(/<image\b([^>]*?)\s(?:xlink:)?href="data:image\/svg\+xml;base64,([^"]+)"([^>]*?)(?:\/>|>\s*<\/image>)/g, (all, a, b64, b) => {
    const inner = Buffer.from(b64, 'base64').toString('utf8');
    const m = /<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/.exec(inner); if (!m) return all;
    const attrs = `${a} ${b}`; const get = (s, k) => new RegExp(`(?:^|\\s)${k}="([^"]*)"`).exec(s)?.[1];
    const box = Object.fromEntries(['x', 'y', 'width', 'height'].map((k) => [k, get(attrs, k)]));
    if (box.width == null || box.height == null) return all;
    const w = parseFloat(get(m[1], 'width')), h = parseFloat(get(m[1], 'height'));
    const view = get(m[1], 'viewBox') || (w > 0 && h > 0 ? `0 0 ${w} ${h}` : null); if (!view) return all;
    const id = `im${++n}-`;
    const body = m[2].replace(/(\sid=")([^"]+)"/g, `$1${id}$2"`).replace(/url\((['"]?)#([^)'"]+)\1\)/g, `url(#${id}$2)`).replace(/(\s(?:xlink:)?href=")#([^"]+)"/g, `$1#${id}$2"`);
    const rest = attrs.replace(/\s?(?:^|\b)(?:x|y|width|height|preserveAspectRatio|xlink:href|href)="[^"]*"/g, ' ').trim();
    const nested = `<svg x="${box.x ?? 0}" y="${box.y ?? 0}" width="${box.width}" height="${box.height}" viewBox="${view}" preserveAspectRatio="${get(attrs, 'preserveAspectRatio') || 'xMidYMid meet'}">${body}</svg>`;
    return rest ? `<g ${rest}>${nested}</g>` : nested;
  });
}

// [hwpx-cowork] 2026-12-30 한컴 수식 글꼴(HyhwpEQ·HancomEQN)의 전용 코드 → 보통 글자. 그 글꼴이 실려 있지 않으면 쪽 그림의 수식이 모두 빈 상자였다(운영 서버·클라우드 모두).
// 표의 원본은 엔진 vendor/rhwp/src/renderer/equation/hancom_glyphs.rs glyph(·semantic_fallback_glyph) — 고치면 함께 고친다. italic = 글자 자체가 기울어진 소문자
const EQ_CODES = (() => {
  const m = new Map(); const put = (from, text, italic = false) => [...text].forEach((ch, i) => m.set(from + i, { ch, italic }));
  put(0xe000, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'); put(0xe0e5, 'abcdefghijklmnopqrstuvwxyz', true); put(0xe034, '123456789'); put(0xe03d, '0');
  for (const [code, ch] of [[0xe042, '%'], [0xe044, '('], [0xe045, ')'], [0xe046, '−'], [0xe047, '='], [0xe048, '+'], [0xe04f, ':'], [0xe050, "'"], [0xe052, ','], [0xe055, '<'], [0xe056, '>'], [0xe067, '∑']]) put(code, ch);
  put(0xe085, 'ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ'); put(0xe09d, 'αβγδεζηθικλμνξοπρστυφχψω');
  return m;
})();
const xmlText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export function equationText(svg, families) {
  if (!/font-family="[^"]*(?:HyhwpEQ|HancomEQN)/i.test(svg)) return svg;
  return svg.replace(/<text\b([^>]*\sfont-family="(?:&apos;)?(HyhwpEQ|HancomEQN)[^"]*"[^>]*)>([^<]*)<\/text>/gi, (all, attrs, face, text) => {
    if (families?.has(face.toLowerCase())) return all;
    let italic = false; let hit = false; const out = [...text].map((c) => { const e = EQ_CODES.get(c.codePointAt(0)); if (!e) return c; hit = true; italic ||= e.italic; return xmlText(e.ch); }).join('');
    if (!hit) return all;
    const a = italic ? attrs.replace(/transform="matrix\(([-\d.e]+) 0 (-?[\d.e-]+) ([-\d.e]+) /, (m, x, c, d) => `transform="matrix(${x} 0 ${(Number(c) - 0.2 * Number(d)).toFixed(3)} ${d} `) : attrs;
    return `<text${a}>${out}</text>`;
  });
}

export function prepareSvgForResvg(svg, facts) {
  svg = equationText(inlineSvgImages(svg), facts?.families);
  if (!facts || typeof svg !== 'string' || !svg.includes('<text')) return { svg, swapped: 0, strokes: 0 };
  const { families, serif, sans } = facts;
  const memo = new Map();   // font-family 값 → { value(바꾼 값), family(칠할 이름 소문자) }
  const plan = (value) => {
    let got = memo.get(value);
    if (got) return got;
    const list = value.split(',').map(unq).filter(Boolean);
    const primary = list[0] || '';
    const present = [primary, ...(SAME_FACE_ALIASES[primary] || [])].find((n) => families.has(n.toLowerCase()));
    let out = value; let lead = null;
    if (!present && primary && !/^(serif|sans-serif|monospace)$/i.test(primary)) {
      // 명조 판정 = 편집기 이름 판정 또는 엔진이 체인 끝에 둔 일반 계열 'serif'(엔진 font_fallback 갈래 — Times New Roman 처럼 이름에 '명조'가 없는 명조)
      const generic = list.at(-1)?.toLowerCase();
      lead = coworkSerifFamily(primary) || generic === 'serif' ? serif : sans;
      if (lead) out = [lead, ...list].map(quote).join(',');
    }
    const paint = lead || list.find((n) => families.has(n.toLowerCase())) || null;
    got = { value: out, swapped: out !== value, family: paint ? paint.toLowerCase() : null };
    memo.set(value, got);
    return got;
  };
  let swapped = 0, strokes = 0;
  const out = svg.replace(/<text\b([^>]*)>/g, (tag, attrs) => {
    const fm = /\sfont-family="([^"]*)"/.exec(attrs);
    if (!fm) return tag;
    const p = plan(fm[1]);
    let a = attrs;
    if (p.swapped) { a = a.replace(fm[0], ` font-family="${p.value}"`); swapped++; }
    const w = /\sfont-weight="([^"]*)"/.exec(a)?.[1];
    if (isBold(w) && !/\sstroke=/.test(a)) {
      const face = p.family ? families.get(p.family) : null;
      const fill = /\sfill="([^"]*)"/.exec(a)?.[1];
      const size = Number(/\sfont-size="([^"]*)"/.exec(a)?.[1]);
      if (face && !face.bold && fill && fill !== 'none' && size > 0) {
        a += ` stroke="${fill}" stroke-width="${(size * FAUX_BOLD_STROKE_EM).toFixed(3)}"`;
        strokes++;
      }
    }
    return a === attrs ? tag : `<text${a}>`;
  });
  return { svg: out, swapped, strokes };
}
