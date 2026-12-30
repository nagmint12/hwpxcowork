// [hwpx-cowork] 2026-12-29 PowerPoint 가 글을 놓는 규칙 — 이 PC 의 PowerPoint 인쇄(PDF)를 잰 값. 재현: artifacts/pdf-answer-20261229/tools/{cal_make,cal2_make,cal2_read,flowsim}.py
//  1) 고정 줄 간격(spcPts)과 문단 앞 간격(spcBef)은 정수 pt 로 반올림된다(22.4 → 22, 15.5 → 16, 앞 간격 7.3 → 7).
//  2) 비율 줄 간격(spcPct)은 반올림이 없다: 줄 간격 = 1.2 × 글자 크기 × 정수 % — 글꼴 19가지가 모두 같다(글꼴의 높이 값과 무관).
//  3) 줄 위 ~ 기준선: 고정 간격은 0.75 × 간격(글자 크기 ÷ 간격이 0.8 을 넘으면 글꼴마다 다르다), 비율 간격은 0.9 × 크기 × %. KoPubWorld 만 다르다(아래 표).
//  4) 줄바꿈: 문단 속성 latinLnBrk 가 0 이면 낱말(빈칸)에서만, 1 이면 한글 글자 사이에서도 나눈다. 실제 문단 279개의 줄 나눔을 아래 breakLines 가 88% 그대로 맞힌다.
import { targetAdvance } from './fontfit.js';
import { EXTRA_BOLD } from './fontnames.js';

const R8 = [.4, .5, .55, .6, .65, .7, .75, .8, .85, .9, .95, 1.0, 1.1];
const flat = (...t) => R8.map((r, i) => [r, i < 8 ? .75 : t[i - 8]]);
const WORLD = R8.map((r, i) => [r, [.718, .710, .706, .702, .697, .733, .715, .696, .681, .676, .673, .669, .661][i]]);
const BASE = [
  // [hwpx-cowork] 2026-12-30 실측(글자 'H' 의 아래끝 − 그 글꼴의 H 가 기준선 아래로 내려간 몫): 내림이 큰 글꼴은 1.2배 이하에서도 비율이 그대로다
  [/^Courier New/, R8.map(r => [r, .735])], [/^나눔바른고딕/, R8.map(r => [r, .737])], [/^나눔스퀘어/, flat(.765, .75, .75, .75, .75)],
  [/^KoPubWorld/, WORLD], [/^KoPub/, flat(.768, .756, .75, .75, .75)], [/^(Pretendard|나눔|Noto Sans)/, flat(.796, .784, .772, .76, .75)],
  [/^함초롬/, flat(.82, .81, .798, .789, .768)], [/^맑은 고딕/, flat(.816, .804, .792, .783, .76)], [/^휴먼/, flat(.81, .801, .789, .777, .756)],
  [/^(바탕|돋움|굴림|궁서|HY)/, flat(.855, .846, .84, .831, .813)],
];
const OTHER = flat(.807, .798, .786, .775, .753);
const PCT_WORLD = [[60, .48], [90, .727], [100, .817], [107, .9], [113, .974], [122, 1.08], [130, 1.088], [139, 1.17], [150, 1.268], [164, 1.394], [180, 1.538], [200, 1.718], [215, 1.854], [300, 2.62]];
const PCT = [[60, .55], [90, .85], [100, .97], [107, .972], [113, 1.02], [300, 2.7]];
const lerp = (t, x) => { if (x <= t[0][0]) return t[0][1]; for (let i = 1; i < t.length; i++) if (x <= t[i][0]) return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * (x - t[i - 1][0]) / (t[i][0] - t[i - 1][0]); return t.at(-1)[1]; };
/** 고정 줄 간격 L(pt)에서 줄 위 ~ 기준선(pt) */
// [hwpx-cowork] 2026-12-30 두 규칙의 경계는 간격 = 글자 크기 × 1.2 이고 이어지지 않는다: 1.2배 이하이면 간격 − 글꼴마다의 내림 × 크기, 넘으면 0.75 × 간격(글꼴 11가지 × 크기 3 × 간격 5 를 그림으로 내보내 잼 — tools/basecal.py).
//   표의 .8 과 .85 사이를 이어 읽으면 경계 바로 위(303pt 글자에 364pt 간격)에서 6% 틀려 포스터의 큰 제목이 20pt 떠 앞줄과 겹쳤다. 경계는 내보내는 크기(0.01pt)로 가른다. KoPubWorld 는 경계가 다른 자리라 표 그대로
export const baseFixed = (face, size, L) => {
  const t = (BASE.find(([re]) => re.test(face)) || [0, OTHER])[1], r = size / L; if (t === WORLD || r <= 0.8 || r >= 0.85) return L * lerp(t, r);
  return L * (L > 1.2 * Math.round(size * 100) / 100 + 1e-6 ? lerp(t, 0.8) : 2 * lerp(t, 0.85) - lerp(t, 1.7 - r));
};
export const basePercent = (face, size, pct) => size * lerp(/^KoPubWorld/.test(face) ? PCT_WORLD : PCT, pct);

/**
 * 문단들의 줄 간격·앞 간격을 정한다(모두 pt). paras = [{ y0(첫 기준선), n(줄 수), pitch(여러 줄일 때 줄 간격), size, face, even(줄마다 가장 큰 글자가 같다) }]
 * 돌려줌 { top(첫 줄 위), H(글 높이), list: [{ xml(간격 XML), before }] }. room 이 있으면 글 높이가 그 안에 들게 간격을 비율로 줄인다(표 칸 — 넘치면 PowerPoint 가 행을 키운다)
 */
export function stack(paras, { room = Infinity, trim = false } = {}) {
  const lay = (q, even = false) => {
    let top = 0, H = 0, sim = 0, tail = 0, was = 0; const list = [], rate = [];   // rate = 줄 사이마다 우리 간격 ÷ 원본 간격
    paras.forEach((p, i) => {
      const y0 = even ? paras[0].y0 + (p.y0 - paras[0].y0) * q : p.y0;
      const nat = p.n > 1 ? p.pitch : 1.2 * p.size, pct = Math.round(nat * q / (1.2 * p.size) * 100); let L, b, sp;
      if (p.even && pct >= 60 && pct <= 300 && (q < 1 || p.n > 1 && Math.abs(p.pitch - Math.round(p.pitch)) * (p.n - 1) > 0.5)) {
        const v = q < 1 ? Math.max(60, Math.floor(nat * q / (1.2 * p.size) * 100)) : pct;
        L = 1.2 * p.size * v / 100; b = basePercent(p.face, p.size, v); sp = `<a:spcPct val="${v * 1000}"/>`;
      } else {
        L = Math.max(1, q < 1 ? Math.floor(nat * q) : Math.round(nat));
        const d = y0 - sim - tail; if (i && p.n === 1) while (L > 0.85 * p.size && d - baseFixed(p.face, p.size, L) < -0.5) L--;
        // 칸 아래 변에 바짝 붙은 마지막 줄: 줄 간격의 남는 아래쪽만 줄인다(기준선은 앞 간격으로 지킨다)
        if (trim && i === paras.length - 1 && p.n === 1) while (L > p.size && Math.round(L) > 1 && H + (i ? Math.max(0, Math.round(d - baseFixed(p.face, p.size, L))) : 0) + L > room) L--;
        b = baseFixed(p.face, p.size, L); sp = `<a:spcPts val="${L * 100}"/>`;
      }
      const gap = i ? y0 - sim - tail - b : 0, before = i ? Math.max(0, q < 1 ? Math.floor(even ? gap : gap * q) : Math.round(gap)) : 0;
      if (!i) { top = p.y0 - b; sim = p.y0; } else { const old = sim; sim += tail + before + b; if (p.y0 - was > 1) rate.push((sim - old) / (p.y0 - was)); }
      if (p.n > 1) rate.push(L / p.pitch); was = p.y0 + (p.n > 1 ? p.pitch * (p.n - 1) : 0);
      sim += L * (p.n - 1); tail = L - b; H += before + L * p.n; list.push({ xml: sp, before });
    });
    return { top, H, list, rate };
  };
  let r = lay(1);
  if (trim) return r;
  const fit = even => { let v = r; for (let k = 0, q = 1; v.H > room && k < 6; k++) { q *= Math.max(0.6, room / v.H) * (k ? 0.985 : 1); const t = lay(q, even); t.top = r.top; v = t; v.squeezed = true; } return v; };
  const near = fit(false);
  // [hwpx-cowork] 2026-12-30 문단마다 원래 자리를 따라잡게 줄이면 앞줄은 좁고 뒤 문단 앞에 틈이 몰리는 칸이 있다(시험 문서 27쪽: 32·31·31·46px). 간격 비가 0.25 넘게 갈리면 문단 자리도 같은 비율로 줄여 고르게 한다
  return near.squeezed && near.rate.length > 1 && Math.max(...near.rate) - Math.min(...near.rate) > 0.25 ? fit(true) : near;
}

// Pretendard 굵은체는 보통체와 숫자·영문 폭이 다르다(글꼴 파일의 값) — 폭 표(fontwidths.js)에는 보통체만 있다
const PRET_BOLD = { ' ': 230, 0: 628, 1: 469, 2: 610, 3: 640, 4: 648, 5: 622, 6: 638, 7: 574, 8: 635, 9: 638, '.': 280, ',': 280, '%': 890 };
// [hwpx-cowork] 2026-12-30 맑은 고딕 굵은체의 영문·숫자·기호(글자 32~126 — 글꼴 파일의 값, tools/bold_widths.py). 보통체로 셈하면 'Instruction Tuning' 이 5% 짧아 한 줄에 든다고 보고 이어 흐르게 두었다가
//   PowerPoint 에서 한 줄이 더 접혀 아래 글과 겹쳤다(시험 문서 26쪽). 함초롬바탕·함초롬돋움·나눔고딕·나눔명조는 굵은체와 보통체의 폭이 같다(같은 도구로 잼)
const MAL_BOLD = [352,323,476,608,580,875,857,282,358,358,456,719,262,414,262,439,580,580,580,580,580,580,580,580,580,580,262,262,719,719,719,452,979,704,637,639,746,539,524,722,770,310,431,645,512,964,798,776,615,776,654,566,583,731,671,1010,653,606,611,358,764,358,719,426,309,543,626,487,626,550,373,626,607,274,279,555,274,923,608,620,626,626,394,462,384,608,537,795,539,536,483,358,309,358,719];
/** 굵은체의 폭을 아는 글꼴인가(보통체와 폭이 다른데 표가 없는 글꼴이면 거짓) */
export const boldKnown = face => !/^(나눔바른고딕|나눔스퀘어$|Noto Sans|Calibri|Cambria|Georgia|Segoe UI|Tahoma|Verdana)/.test(face);
/** 대상 글꼴에서 글자의 진행 폭(1000 = 1em). 모르면 null */
export const naturalAdvance = (face, bold, ch) => (bold && face === 'Pretendard' && PRET_BOLD[ch]) || targetAdvance(face, ch === '\u00a0' ? ' ' : ch);
/** PowerPoint 쪽(pptx.js)만 쓰는 값: 맑은 고딕 굵은체까지. HWPX 변환은 naturalAdvance 를 그대로 쓴다 — 한/글에서 재 보지 않은 값으로 자간을 바꾸지 않는다 */
// [hwpx-cowork] 2026-12-30 굵은체가 없는 OTF 를 PowerPoint 가 굵게 그릴 때 글자마다 넓어지는 폭(1000 = 1em, PowerPoint PDF 의 글자 그림을 잼). 한/글은 넓히지 않으므로 HWPX 는 쓰지 않는다
const SYNTH = { 'Pretendard Thin': 15, 'Pretendard ExtraLight': 15, 'Pretendard Light': 15, 'Pretendard Medium': 15, 'KoPub돋움체_Pro Medium': 24, 나눔고딕OTF: 24, '나눔바른고딕OTF Light': 24, '나눔바른고딕OTF UltraLight': 24, 'Formal 436': 20, ExocetBlizzardMixedCapsOTMedium: 21 };
export const pptAdvance = (face, bold, ch) => { const a = pptWidth(face, bold, ch), s = bold ? SYNTH[face] : 0; return s && a != null ? a + s : a; };
const pptWidth = (face, bold, ch) => (bold && face === '맑은 고딕' && MAL_BOLD[ch.codePointAt(0) - 32]) || (bold && EXTRA_BOLD[face]?.[ch.codePointAt(0) - 32]) || naturalAdvance(face, bold, ch);

const NOSTART = new Set('!%),.:;?]}¢°\'"’”′″℃〉》」』】〕…、。―～〜＂％）．，：；？］｝！'), NOEND = new Set('([{‘“〈《「『【〔$£¥＄（［｛￦￥');
const cjk = c => /[가-힣ㄱ-ㅎ\u4e00-\u9fff\u3000-\u33ff\uff00-\uffef]/.test(c);
/** 자연 줄바꿈 흉내: items = [{ ch, w }], width·marL·first(첫 줄 시작) 는 같은 단위. 돌려줌 = 줄마다의 글 */
export function breakLines(items, { width, marL = 0, first = 0, word = true, strict = false }) {
  const out = []; let i = 0, x0 = first;
  while (i < items.length) {
    let x = x0, j = i, last = -1;
    while (j < items.length) {
      const { ch, w } = items[j];
      if (ch !== ' ' && x + w > width && j > i) break;
      x += w; j++;
      if (j >= items.length) break;
      const n = items[j].ch; let ok = ch === ' ' && n !== ' ';
      if (!ok && !word && ch !== ' ' && n !== ' ' && (cjk(ch) || cjk(n))) ok = !NOSTART.has(n) && !NOEND.has(ch) && !(strict && /[A-Za-z0-9]/.test(ch + n));
      if (ok) last = j;
    }
    if (j >= items.length) { out.push(items.slice(i).map(t => t.ch).join('')); break; }
    if (last <= i) last = j;
    out.push(items.slice(i, last).map(t => t.ch).join('')); i = last; x0 = marL;
  }
  return out;
}
/** 이어 흐르게 두어도 원본 줄이 지켜지나: 폭을 조금 넓히고 좁혀도, 숫자·영문과 한글 사이를 나누든 안 나누든 줄이 모두 같을 때만 참(아니면 줄 끝마다 줄바꿈을 넣는 편이 안전하다) */
export function flowsAs(items, want, opt) {
  const bare = t => t.replace(/\s+/g, '');
  return [[1, false], [1, true], [1.004, false], [0.996, true]].every(([f, strict]) => { const got = breakLines(items, { ...opt, width: opt.width * f, strict }).map(bare); return got.length === want.length && got.every((t, i) => t === want[i]); });
}

// [hwpx-cowork] 2026-12-29 이름을 모르는 글꼴의 영문·숫자를 대신하는 세 글꼴의 진행 폭(1000 = 1em, 글자 32~126) — 글꼴 파일에서 읽은 값(tools/latin_widths.py). 한글 대체 글꼴의 영문 폭으로 재면 자간이 15% 어긋난다
const LATIN = {
  Arial: [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584],
  ArialB: [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584],
  Times: [250,333,408,500,500,833,778,180,333,333,500,564,250,333,250,278,500,500,500,500,500,500,500,500,500,500,278,278,564,564,564,444,921,722,667,667,722,611,556,722,722,333,389,722,611,889,722,722,556,722,667,556,611,722,722,944,722,722,611,333,278,333,469,500,333,444,500,444,500,444,333,500,500,278,278,500,278,778,500,500,500,500,333,389,278,500,500,722,500,500,444,480,200,480,541],
  TimesB: [250,333,555,500,500,1000,833,278,333,333,500,570,250,333,250,278,500,500,500,500,500,500,500,500,500,500,333,333,570,570,570,500,930,722,667,722,722,667,611,778,778,389,500,778,667,944,722,778,611,778,722,556,667,722,722,1000,722,722,667,333,278,333,581,500,333,500,556,444,556,444,333,500,556,278,333,556,278,833,556,500,556,556,444,389,333,556,500,722,500,500,444,394,220,394,520],
};
/** 영문 대체 글꼴에서 글자의 진행 폭. 표에 없는 글자는 null */
export const latinAdvance = (face, bold, ch) => { const i = ch.codePointAt(0) - 32; if (i < 0 || i > 94) return null; if (face === 'Courier New') return 600; const t = LATIN[(face === 'Times New Roman' ? 'Times' : 'Arial') + (bold ? 'B' : '')]; return t[i]; };
