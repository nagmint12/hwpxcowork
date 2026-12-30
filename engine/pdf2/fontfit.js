// [hwpx-cowork] PDF → HWPX 새 엔진: 대체 글꼴 폭 보정(2026-12-17 사용자 허용 '1.2.3 허용' — 3 = 대체 글꼴이 넓은 만큼 장평을 글꼴마다 정해진 값으로).
// 규칙: PDF 글꼴 하나 → 대상 글꼴(한/글 이름) 하나마다, 언어 칸(한글·영문·한자·일어·기타·기호·사용자)별로 값 하나.
//   칸 비 = 가운데값( 원본 글자 진행 폭(em) ÷ 대상 글꼴 진행 폭(em) )  — 그 칸에 든 원본 글자들에서
//   장평 = 원본 장평(Tz) × 칸 비 (한/글은 정수 % 로 반올림, 50~200)
//   줄마다·문단마다 바꾸지 않는다(줄 폭 끼워 맞추기 아님). 비가 1% 안이거나 글자가 모자라면(12자 미만) 그 칸은 원본 장평 그대로.
// 대상 글꼴 폭 = fontwidths.js(설치된 글꼴 파일의 hmtx 에서 만든 표 — 생성기 analysis-pdftest/fontfit/gen-font-widths.py).
//   한/글 2022 인쇄로 표와 줄 폭이 0.25% 안에서 같음을 확인했다(probe/sum-probe.py, 함초롬돋움·함초롬바탕·맑은 고딕·나눔고딕, 굵게 포함 —
//   굵게도 보통 글꼴의 폭으로 잰다).
// 언어 칸 = 한/글 2022 실측 칸 표(엔진 vendor/rhwp/src/renderer/style_resolver.rs detect_lang_category·is_symbol_slot_char 를 옮김),
//   빈칸·ASCII 문장부호는 앞 글자의 칸(stored_lines_runs.inc.rs is_lang_neutral). 한/글 인쇄로 칸별 장평이 따로 먹는 것을 확인(probe 41번 줄).
import { FONT_WIDTHS as BASE_WIDTHS } from './fontwidths.js';
import { EXTRA_WIDTHS } from './fontnames.js';
const FONT_WIDTHS = { ...EXTRA_WIDTHS, ...BASE_WIDTHS };
// 가변 글꼴의 굵기 이름(파일이 하나) → 그 글꼴의 폭
const widthsOf = face => FONT_WIDTHS[face] || (/^(Noto Sans KR|Bahnschrift|Cascadia (?:Code|Mono)) /.test(face) ? FONT_WIDTHS[face.match(/^(Noto Sans KR|Bahnschrift|Cascadia (?:Code|Mono)) /)[1]] : null);

export const SLOTS = ['hangul', 'latin', 'hanja', 'japanese', 'other', 'symbol', 'user'];
const neutral = cp => cp <= 0x20 || (cp >= 0x21 && cp <= 0x2F) || (cp >= 0x3A && cp <= 0x40) || (cp >= 0x5B && cp <= 0x60) || (cp >= 0x7B && cp <= 0x7F) || cp === 0xA0 || cp === 0xAD;
const latinSym = cp => (cp >= 0xA1 && cp <= 0xAC) || (cp >= 0xAE && cp <= 0xBF) || (cp >= 0x2018 && cp <= 0x201F);
const symExtra = cp => (cp >= 0x391 && cp <= 0x3A1) || (cp >= 0x3A3 && cp <= 0x3A9) || (cp >= 0x3B1 && cp <= 0x3C9) || cp === 0x401 || (cp >= 0x410 && cp <= 0x44F) || cp === 0x451 ||
  cp === 0x2013 || cp === 0x2014 || cp === 0x2017 || (cp >= 0x2020 && cp <= 0x2022) || cp === 0x2025 || cp === 0x2026 || cp === 0x2030 || cp === 0x2032 || cp === 0x2033 ||
  (cp >= 0x2039 && cp <= 0x203C) || cp === 0x203E || cp === 0x2044 || cp === 0x2047 || cp === 0x204E || cp === 0x204F || (cp >= 0x2053 && cp <= 0x205E) ||
  cp === 0x2074 || cp === 0x207F || (cp >= 0x2081 && cp <= 0x2084) || (cp >= 0x2090 && cp <= 0x2094) || cp === 0x20A3 || cp === 0x20A4 || cp === 0x20A7 || cp === 0x20A9 || cp === 0x20AC ||
  [0x2103, 0x2105, 0x2109, 0x2113, 0x2116, 0x2121, 0x2122, 0x2126, 0x212B, 0x212E].includes(cp) || (cp >= 0x213B && cp <= 0x214E) || cp === 0x2153 || cp === 0x2154 || (cp >= 0x215B && cp <= 0x215E) ||
  (cp >= 0x3200 && cp <= 0x321C) || (cp >= 0x3260 && cp <= 0x327B) || cp === 0x327F || (cp >= 0x3380 && cp <= 0x3384) || (cp >= 0x3388 && cp <= 0x33CA) || cp === 0x33CF || cp === 0x33D0 ||
  cp === 0x33D3 || cp === 0x33D6 || cp === 0x33D8 || (cp >= 0x33DB && cp <= 0x33DD);
/** 글자의 언어 칸(0 한글 · 1 영문 · 2 한자 · 3 일어 · 5 기호). 중립 글자는 null(앞 글자 칸) */
export function slotOf(ch) {
  const cp = ch.codePointAt(0);
  if (neutral(cp)) return null;
  if (cp === 0x318D) return 0;
  if ((cp >= 0x3005 && cp <= 0x3006) || (cp >= 0x3012 && cp <= 0x3013) || (cp >= 0x301E && cp <= 0x301F) || (cp >= 0x3231 && cp <= 0x3232) || cp === 0x3239 ||
    (cp >= 0x32A4 && cp <= 0x32A8) || (cp >= 0x32D0 && cp <= 0x337F) || cp === 0x33CD) return 3;
  if ((cp >= 0x2C7 && cp <= 0x2DD) || (cp >= 0x2020 && cp <= 0x205E) || (cp >= 0x2100 && cp <= 0x218B) || (cp >= 0x3200 && cp <= 0x33FF) || (cp >= 0xFF61 && cp <= 0xFFDC) || (cp >= 0xFFE8 && cp <= 0xFFEE)) return 5;
  if (cp === 0x2018 || cp === 0x2019 || cp === 0x201C || cp === 0x201D) return 1;
  if (cp === 0x2024 || cp === 0x2027 || (cp >= 0xFF01 && cp <= 0xFF60) || (cp >= 0xFFE0 && cp <= 0xFFE6) || (cp >= 0x2160 && cp <= 0x2188)) return 5;
  if ((cp >= 0x1100 && cp <= 0x11FF) || (cp >= 0x3130 && cp <= 0x318F) || (cp >= 0xAC00 && cp <= 0xD7AF) || (cp >= 0xA960 && cp <= 0xA97F) || (cp >= 0xD7B0 && cp <= 0xD7FF)) return 0;
  if ((cp >= 0x41 && cp <= 0x5A) || (cp >= 0x61 && cp <= 0x7A) || (cp >= 0x30 && cp <= 0x39) || cp === 0xB1 || (cp >= 0xC0 && cp <= 0x24F) || (cp >= 0x1E00 && cp <= 0x1EFF)) return 1;
  if (latinSym(cp)) return 1;
  if ((cp >= 0x4E00 && cp <= 0x9FFF) || (cp >= 0x3400 && cp <= 0x4DBF) || (cp >= 0xF900 && cp <= 0xFAFF) || (cp >= 0x20000 && cp <= 0x2A6DF)) return 2;
  if ((cp >= 0x3040 && cp <= 0x30FF) || (cp >= 0x31F0 && cp <= 0x31FF)) return 3;
  if ((cp >= 0x2010 && cp <= 0x2017) || (cp >= 0x2020 && cp <= 0x2027) || cp === 0x203B || (cp >= 0x20A0 && cp <= 0x20CF) || (cp >= 0x2190 && cp <= 0x23FF) ||
    (cp >= 0x2500 && cp <= 0x27BF) || (cp >= 0x2460 && cp <= 0x24FF) || (cp >= 0x3000 && cp <= 0x303F) || (cp >= 0x27C0 && cp <= 0x27FF) || (cp >= 0x2900 && cp <= 0x2BFF)) return 5;
  if (symExtra(cp)) return 5;
  return 0;
}
/** 대상 글꼴에서 글자의 진행 폭(1000 = 1em) — 표에 없으면 null */
export function targetAdvance(face, ch) {
  const t = widthsOf(face);
  if (!t) return null;
  const cp = ch.codePointAt(0);
  if (cp >= 0xAC00 && cp <= 0xD7A3) return t.hangul;
  if (cp >= 0x4E00 && cp <= 0x9FFF) return t.hanja;
  return t.chars[ch] ?? null;
}
const MIN_CHARS = 12, SAME = 0.01, LO = 0.75, HI = 1.33;
/**
 * 쪽들(rawPage 결과: chars = {c, w(HU, 자간 뺀 진행 폭), size(HU), hscale(%), font})에서 글꼴·칸별 비를 구한다.
 * faceOf(pdf 글꼴 이름) → 대상 글꼴 이름. 돌려줌 { ratios(font, face, hscale) → 칸별 장평 객체 또는 숫자, report }
 */
export function fontFit(pages, faceOf, { min = MIN_CHARS, lo = LO } = {})   /* [hwpx-cowork] 2026-12-28 min: 디자인 문서는 글자 수가 적은 글꼴도 잰다 */ {
  const acc = new Map();                 // font → [ [ratios…] × 7 ]
  for (const p of pages) {
    let carry = 0, prevFont = null;
    for (const c of p.chars || []) {
      if (c.font !== prevFont) { carry = 0; prevFont = c.font; }
      const ch = c.c;
      if (!ch || [...ch].length !== 1) continue;
      const s = slotOf(ch);
      const slot = s == null ? carry : s;
      if (s != null) carry = s;
      if (c.space || /\s/.test(ch) || !(c.size > 0) || !(c.hscale > 0) || !(c.w > 0)) continue;   // 빈칸 폭은 따로(빈칸 정책) — 비에 넣지 않는다
      if (/^(Type3|g_d\d+_f\d+)$/i.test(String(c.font).replace(/^[A-Z]{6}\+/, ''))) continue;
      const face = faceOf(c.font);
      const t = targetAdvance(face, ch);
      if (!t) continue;
      const a = c.w / (c.size * c.hscale / 100) * 1000;
      if (!acc.has(c.font)) acc.set(c.font, { face, slots: SLOTS.map(() => []) });
      acc.get(c.font).slots[slot].push(a / t);
    }
  }
  const table = new Map(), report = [];
  for (const [font, { face, slots }] of acc) {
    const f = slots.map((v, i) => {
      v.sort((x, y) => x - y);
      // [hwpx-cowork] 2026-12-30 한글은 글자마다 폭이 같으므로 넷만 있어도 비가 흔들리지 않는다(모두 2% 안이면 그 값) — 표지 제목처럼 몇 자뿐인 글꼴이 대체 글꼴 폭 그대로 나와 5mm 짧았다. 끄기: PDF2_FIT_FEW=0
      if (v.length < min && !(i === 0 && process.env.PDF2_FIT_FEW !== '0' && v.length >= 4 && v.at(-1) - v[0] <= 0.02 * v[0])) return { k: 1, n: v.length, why: 'few' };
      const m = v[v.length >> 1];
      if (Math.abs(m - 1) <= SAME) return { k: 1, n: v.length, m, why: 'same' };
      if (m < lo || m > HI) return { k: 1, n: v.length, m, why: 'range' };
      return { k: m, n: v.length, m };
    });
    table.set(font, f);
    report.push({ font: String(font).replace(/^[A-Z]{6}\+/, ''), face, slots: Object.fromEntries(SLOTS.map((s, i) => [s, f[i].n ? { n: f[i].n, ratio: f[i].m ? +f[i].m.toFixed(3) : null, use: +f[i].k.toFixed(3), ...(f[i].why ? { why: f[i].why } : {}) } : null]).filter(e => e[1])) });
  }
  return {
    report,
    /** 이 run 의 장평: 칸 모두 같으면 숫자, 다르면 { hangul, latin, … } (정수 %) */
    ratios(font, face, hscale = 100) {
      const f = table.get(font);
      if (!f || faceOf(font) !== face) return hscale;
      const r = f.map(x => Math.max(50, Math.min(200, Math.round(hscale * x.k))));
      return r.every(v => v === r[0]) ? r[0] : Object.fromEntries(SLOTS.map((s, i) => [s, r[i]]));
    },
  };
}
