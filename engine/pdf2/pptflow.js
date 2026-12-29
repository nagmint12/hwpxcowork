// [hwpx-cowork] 2026-12-29 PowerPoint 가 글을 놓는 규칙 — 이 PC 의 PowerPoint 인쇄(PDF)를 잰 값. 재현: artifacts/pdf-answer-20261229/tools/{cal_make,cal2_make,cal2_read,flowsim}.py
//  1) 고정 줄 간격(spcPts)과 문단 앞 간격(spcBef)은 정수 pt 로 반올림된다(22.4 → 22, 15.5 → 16, 앞 간격 7.3 → 7).
//  2) 비율 줄 간격(spcPct)은 반올림이 없다: 줄 간격 = 1.2 × 글자 크기 × 정수 % — 글꼴 19가지가 모두 같다(글꼴의 높이 값과 무관).
//  3) 줄 위 ~ 기준선: 고정 간격은 0.75 × 간격(글자 크기 ÷ 간격이 0.8 을 넘으면 글꼴마다 다르다), 비율 간격은 0.9 × 크기 × %. KoPubWorld 만 다르다(아래 표).
//  4) 줄바꿈: 문단 속성 latinLnBrk 가 0 이면 낱말(빈칸)에서만, 1 이면 한글 글자 사이에서도 나눈다. 실제 문단 279개의 줄 나눔을 아래 breakLines 가 88% 그대로 맞힌다.
import { targetAdvance } from './fontfit.js';

const R8 = [.4, .5, .55, .6, .65, .7, .75, .8, .85, .9, .95, 1.0, 1.1];
const flat = (...t) => R8.map((r, i) => [r, i < 8 ? .75 : t[i - 8]]);
const WORLD = R8.map((r, i) => [r, [.718, .710, .706, .702, .697, .733, .715, .696, .681, .676, .673, .669, .661][i]]);
const BASE = [
  [/^KoPubWorld/, WORLD], [/^KoPub/, flat(.768, .756, .75, .75, .75)], [/^(Pretendard|나눔|Noto Sans)/, flat(.796, .784, .772, .76, .75)],
  [/^함초롬/, flat(.82, .81, .798, .789, .768)], [/^맑은 고딕/, flat(.816, .804, .792, .783, .76)], [/^휴먼/, flat(.81, .801, .789, .777, .756)],
  [/^(바탕|돋움|굴림|궁서|HY)/, flat(.855, .846, .84, .831, .813)],
];
const OTHER = flat(.807, .798, .786, .775, .753);
const PCT_WORLD = [[60, .48], [90, .727], [100, .817], [107, .9], [113, .974], [122, 1.08], [130, 1.088], [139, 1.17], [150, 1.268], [164, 1.394], [180, 1.538], [200, 1.718], [215, 1.854], [300, 2.62]];
const PCT = [[60, .55], [90, .85], [100, .97], [107, .972], [113, 1.02], [300, 2.7]];
const lerp = (t, x) => { if (x <= t[0][0]) return t[0][1]; for (let i = 1; i < t.length; i++) if (x <= t[i][0]) return t[i - 1][1] + (t[i][1] - t[i - 1][1]) * (x - t[i - 1][0]) / (t[i][0] - t[i - 1][0]); return t.at(-1)[1]; };
/** 고정 줄 간격 L(pt)에서 줄 위 ~ 기준선(pt) */
export const baseFixed = (face, size, L) => L * lerp((BASE.find(([re]) => re.test(face)) || [0, OTHER])[1], size / L);
export const basePercent = (face, size, pct) => size * lerp(/^KoPubWorld/.test(face) ? PCT_WORLD : PCT, pct);

/**
 * 문단들의 줄 간격·앞 간격을 정한다(모두 pt). paras = [{ y0(첫 기준선), n(줄 수), pitch(여러 줄일 때 줄 간격), size, face, even(줄마다 가장 큰 글자가 같다) }]
 * 돌려줌 { top(첫 줄 위), H(글 높이), list: [{ xml(간격 XML), before }] }. room 이 있으면 글 높이가 그 안에 들게 간격을 비율로 줄인다(표 칸 — 넘치면 PowerPoint 가 행을 키운다)
 */
export function stack(paras, { room = Infinity, trim = false } = {}) {
  const lay = q => {
    let top = 0, H = 0, sim = 0, tail = 0; const list = [];
    paras.forEach((p, i) => {
      const nat = p.n > 1 ? p.pitch : 1.2 * p.size, pct = Math.round(nat * q / (1.2 * p.size) * 100); let L, b, sp;
      if (p.even && pct >= 60 && pct <= 300 && (q < 1 || p.n > 1 && Math.abs(p.pitch - Math.round(p.pitch)) * (p.n - 1) > 0.5)) {
        const v = q < 1 ? Math.max(60, Math.floor(nat * q / (1.2 * p.size) * 100)) : pct;
        L = 1.2 * p.size * v / 100; b = basePercent(p.face, p.size, v); sp = `<a:spcPct val="${v * 1000}"/>`;
      } else {
        L = Math.max(1, q < 1 ? Math.floor(nat * q) : Math.round(nat));
        const d = p.y0 - sim - tail; if (i && p.n === 1) while (L > 0.85 * p.size && d - baseFixed(p.face, p.size, L) < -0.5) L--;
        // 칸 아래 변에 바짝 붙은 마지막 줄: 줄 간격의 남는 아래쪽만 줄인다(기준선은 앞 간격으로 지킨다)
        if (trim && i === paras.length - 1 && p.n === 1) while (L > p.size && Math.round(L) > 1 && H + (i ? Math.max(0, Math.round(d - baseFixed(p.face, p.size, L))) : 0) + L > room) L--;
        b = baseFixed(p.face, p.size, L); sp = `<a:spcPts val="${L * 100}"/>`;
      }
      const gap = i ? p.y0 - sim - tail - b : 0, before = i ? Math.max(0, q < 1 ? Math.floor(gap * q) : Math.round(gap)) : 0;
      if (!i) { top = p.y0 - b; sim = p.y0; } else sim += tail + before + b;
      sim += L * (p.n - 1); tail = L - b; H += before + L * p.n; list.push({ xml: sp, before });
    });
    return { top, H, list };
  };
  let r = lay(1);
  if (trim) return r;
  for (let k = 0, q = 1; r.H > room && k < 6; k++) { q *= Math.max(0.6, room / r.H) * (k ? 0.985 : 1); const t = lay(q); t.top = r.top; r = t; r.squeezed = true; }
  return r;
}

// Pretendard 굵은체는 보통체와 숫자·영문 폭이 다르다(글꼴 파일의 값) — 폭 표(fontwidths.js)에는 보통체만 있다
const PRET_BOLD = { ' ': 230, 0: 628, 1: 469, 2: 610, 3: 640, 4: 648, 5: 622, 6: 638, 7: 574, 8: 635, 9: 638, '.': 280, ',': 280, '%': 890 };
/** 대상 글꼴에서 글자의 진행 폭(1000 = 1em). 모르면 null */
export const naturalAdvance = (face, bold, ch) => (bold && face === 'Pretendard' && PRET_BOLD[ch]) || targetAdvance(face, ch === '\u00a0' ? ' ' : ch);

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
