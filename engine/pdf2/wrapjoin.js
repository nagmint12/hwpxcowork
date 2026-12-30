// [hwpx-cowork] 2026-12-29 한/글 문단의 줄 나눔 되살리기 — 줄 끝이 낱말 경계인지, 문단이 글자 단위로 나뉘는지.
// ⚠ HWPX 의 breakNonLatinWord 는 이름과 뜻이 반대다(한/글 2022 실측): KEEP_WORD = 글자 단위('연구|개발원'), BREAK_WORD = 어절 단위.
//   예전에는 이름대로 써서, 글자 단위 문단을 바로 알아보고도 어절 단위로 나가 줄과 쪽이 밀렸다. 정답 HWPX 12개의 긴 문단 270개 가운데 249개가 KEEP_WORD(글자 단위)다.
// 한/글 PDF 는 줄 끝 빈칸을 싣지 않는다. 글자 단위 문단의 줄 끝은 낱말 가운데일 수도 낱말 사이일 수도 있어 자리로는 가를 수 없다 — 그 문서에 나온 낱말과 조사·어미로 정한다.
const strip = t => t.replace(/^[('"‘“「『<\[{]+|[)'"’”」』>\]},.;:!?]+$/g, '');
/** 문서의 낱말 표: 줄의 첫·끝 낱말(잘렸을 수 있다)은 빼고 센다. lines = 모든 글 줄 */
export function vocabulary(lines) {
  const v = new Map();
  for (const l of lines) { const t = l.segs.map(s => s.text).join(' ').trim().split(/\s+/); for (const w of t.slice(1, -1)) { const k = strip(w); if (k) v.set(k, (v.get(k) || 0) + 1); } }
  return v;
}
// 홀로 서지 못하는 조사·어미로만 된 도막 — 앞 낱말에 붙는다
const TAIL = /^(은|는|을|를|의|에|에서|에서는|에서의|에게|에는|에도|에만|으로|으로는|로|로는|로서|로써|으로서|으로써|와|과|와의|과의|까지|부터|보다|처럼|만을|라고|라는|라도|이라고|이라는|이며|이고|이다|이나|이란|이라|이었다|입니다|하고|하고자|하여|하여야|하는|하며|하면|하지|하였다|하였으며|하였음|하였고|하기|하도록|하게|하거나|한다|합니다|했다|했으며|했음|되고|되어|되는|되며|되지|된다|됩니다|되었다|되었으며|되었음|되도록|되거나|될|됨|함|시키고|시키는|시켜|시킨|적으로|적인|적이고|적|들이|들을|들은|들의|들에게|들|니다|습니다|십시오|시오|세요|다|며|고|서|서는|서의|서도|요|던|면|음|임)(?=$|[,.)(·'"’”」\]:;~])/;
const HEADEND = /(은|는|을|를|의|에|에서|으로|로|와|과|도|및|등|하고|하여|하는|하며|한|된|할|될|되는|되어|위해|위한|통해|통한|따라|따른|대한|대해|있는|있어|있도록|또는|이며|부터|까지|관련|경우|때문에|함께|모든|각|이|그)$/;
/** 줄 끝 낱말 a 와 다음 줄 첫 낱말 b 사이에 빈칸이 있었나(글자 단위 문단) */
export function spaceBetween(a, b, vocab) {
  if (!a || !b) return true;
  const A = strip(a), B = strip(b), has = w => vocab.get(w) || 0;
  if (A && B && has(A + B)) return false;
  if (/^(및|또는|혹은|그리고|등)($|[,.)]|(?<=등)[의을이은])/.test(b) && !/[·･(]$/.test(a)) return true;      // 앞 낱말에 붙여 쓰지 않는 말
  if (/[)\]」』”’'"]$/.test(a) && TAIL.test(b)) return false;            // '정(+)|의'
  if (/[,.;:!?)\]}」』”’…]$/.test(a) && !(/\d[.,]$/.test(a) && /^\d/.test(b))) return true;
  if (/^[(\[<「『‘“,.)」』’”%·･~]/.test(b)) return false;
  if (/[·･~(\[「『‘“\/-]$/.test(a)) return false;
  const la = /[A-Za-z0-9]$/.test(a), lb = /^[A-Za-z0-9]/.test(b);
  if (la && lb) return true;                                             // 영문·숫자 낱말은 가운데에서 나누지 않는다
  if (TAIL.test(b)) return false;
  if (la) return false;                                                  // '12|월'
  if (lb) return HEADEND.test(A) || !!has(A);
  if (has(A) && has(B)) return true;
  if ([...A].length >= 2 && HEADEND.test(A)) return true;
  if ([...A].length >= 3 && /(적|적인)$/.test(A)) return true;              // '전략적|국제공동연구'
  return false;
}
/**
 * [hwpx-cowork] 2026-12-29 줄 끝 맞추기 — 한/글 2022 의 줄 나눔 식(우리 HWPX 15개와 그 한/글 인쇄본의 줄 961개로 구함, artifacts/pdf-answer-20261229/tools/hwp_*.py):
 *   글자 폭 = 글꼴 파일의 폭 × 크기 × 장평 × (1 + 자간)  (글자마다 오차 0.0015em 이하), 빈칸 = 0.5em(글꼴 빈칸이면 그 글꼴의 빈칸) × 장평 × (1 + 자간), 문단 폭은 ±3 HU 로 맞는다.
 *   줄 폭 ≤ 문단 폭인 동안 넣는다. 넘어가는 단위는 한글 한 자(어절 단위 문단이면 어절)·영문 낱말이고, 줄 머리에 못 오는 부호는 앞 글자와, 줄 끝에 못 오는 부호는 뒤 글자와 함께 간다.
 *   원본은 낱말마다 자간을 손본 문단이 있어(우리는 run 마다 정수 % 하나) 같은 줄에 한 자가 더 들거나 넘친다. 그런 줄만 자간을 ±4% 안에서 옮긴다(양쪽 맞춤이라 보이는 자리는 거의 그대로다).
 * measure(줄, 더할 자간) → 글자마다 { ch, w } 또는 null(폭을 모르는 글꼴). 돌려줌 { more: 줄마다 더할 자간(소수), sure: 모든 줄이 원본과 같은 자리에서 나뉜다고 계산되었나 }
 */
const HEAD_NO = new Set('!%),.:;?]}¢°\'"’”′″℃〉》」』】〕…、。―～〜＂％）．，：；？］｝！'), TAIL_NO = new Set('([{‘“〈《「『【〔$£¥＄（［｛￦￥'), LATIN = c => c > ' ' && c < '\x7f';
export function breakUnit(chars, wordWrap = false) {
  let i = 0; const n = chars.length; if (!n) return 0;
  if (wordWrap) while (i < n && chars[i] !== ' ') i++;
  else if (LATIN(chars[0]) && !TAIL_NO.has(chars[0])) while (i < n && LATIN(chars[i])) i++;
  else { i = 1; while (i < n && TAIL_NO.has(chars[i - 1])) i++; if (i > 1 && LATIN(chars[i - 1])) while (i < n && LATIN(chars[i])) i++; }   // 여는 괄호 뒤가 영문이면 그 낱말째('『Journal')
  while (i < n && HEAD_NO.has(chars[i])) i++;
  return i;
}
/**
 * [hwpx-cowork] 2026-12-30 최소 공백(문단 condense, %)을 줄 나눔으로 고른다: 줄마다 '들어간 글이 필요로 한 빈칸 비'(in)와 '한 단위 더 넣었을 때의 비'(out)를 셈해, in ≥ 1−c 이고 out < 1−c 인 줄이 가장 많은 c.
 *   가장 많이 줄어든 줄 하나로 정하면 그 줄만의 사정(반올림·자간)이 문서 전체에 걸려, 넣지 않은 낱말이 들어올 것으로 잘못 셈했다. paras = [{ lines, end }], measure 는 wrapGuard 와 같다. 고를 근거가 없으면 null
 */
export function fitCondense(paras, { measure, wordWrap = false }) {
  const rows = [], add = (v, sp) => v.reduce((a, q) => a + ((q.ch === ' ') === sp ? q.w : 0), 0), trim = m => { let i = 0; while (i < m.length && m[i].ch === ' ') i++; return m.slice(i); };
  for (const { lines, end } of paras) for (let k = 0; k + 1 < lines.length && rows.length < 400; k++) {
    const l = lines[k], a = measure(l, 0), b = measure(lines[k + 1], 0); if (!a || !b) continue;
    const x = trim(a), y = trim(b), u = y.slice(0, breakUnit(y.map(q => q.ch), wordWrap)), sp = add(x, true), n = x.filter(q => q.ch === ' ').length; if (n < 3 || !u.length) continue;
    const gap = l.endSpace || (LATIN(x.at(-1).ch) && LATIN(u[0].ch)) ? sp / n : 0, W = end - l.x0, i = (W - add(x, false)) / sp, o = (W - add(x, false) - add(u, false)) / (sp + gap);
    if (i > 0.4 && o < 1.6 && i < 3) rows.push([i, o]);
  }
  if (rows.length < 5) return null;
  let best = null; for (let c = 0; c <= 50; c += 5) { const r = 1 - c / 100, n = rows.filter(([i, o]) => i >= r - 0.02 && o < r + 0.02).length; if (!best || n > best.n) best = { c, n }; }
  return best.n >= 0.6 * rows.length ? best.c : null;
}
/** 한/글이 줄 머리에 두지 않는 부호로 시작하는 줄 — 원본이 그렇게 나뉘었으면(마침표만 다음 줄) 자동 줄바꿈으로는 되살릴 수 없다 */
export const orphanMark = (l, prev) => /^\s*(?:[.,](?!\d)|[)\]}!?:;%」』”’〉》】〕])/u.test(l.segs[0]?.text || '') ||
  (!!prev && /[A-Za-z]-$/.test(prev.segs.at(-1)?.text || '') && /^[A-Za-z]/.test(l.segs[0]?.text || ''));   // 붙임표에서 나뉜 영문 낱말('AI-' / 'generated') — 한/글은 낱말째 넘긴다
export function wrapGuard(lines, { end, starts = null, joins, wordWrap, tight = 0, measure, ragged = false }) {   // ragged: 왼쪽 맞춤 — 늘어난 줄이 없어 자간을 바꾼 만큼 줄 길이가 달라 보이므로 가장 조금만 바꾼다
  // tight = 최소 공백: 양쪽 맞춤 문단은 빈칸을 이만큼 줄여서라도 넣는다
  const out = lines.map(() => 0); let sure = true; const sum = v => v.reduce((a, q) => a + q.w * (q.ch === ' ' ? 1 - tight : 1), 0);
  for (let k = 0; k + 1 < lines.length; k++) {
    // 줄 시작: 문단 왼쪽(+ 들여쓰기)에서 줄 머리의 빈칸까지 센다. 글머리표 문단은 글 시작 자리(x0)에서 — 그때 줄 머리의 빈칸은 세지 않는다
    const trim = m => { let i = 0; while (i < m.length && m[i].ch === ' ') i++; return m.slice(i); };
    const l = lines[k], size = l.size, tail = measure(lines[k + 1], 0), at = d => { const m = measure(l, d); return m && (starts ? end - starts[k] - sum(k ? trim(m) : m) : end - l.x0 - sum(trim(m))); }, room = at(0); if (room == null || !tail) { sure = false; continue; }
    if (joins[k + 1] === '\n') { const need0 = 0.12 * size; if (room < -1.5 * size) sure = false; else if (room < need0) { const d = [-0.01, -0.02, -0.03, -0.04].find(q => at(q) >= need0); if (d) out[k] = d; else sure = false; } continue; }   // 강제로 나눈 줄은 넘치지만 않으면 된다
    const next = trim(tail), u = next.slice(0, breakUnit(next.map(q => q.ch), wordWrap)), gap = joins[k + 1] ? measure({ ...l, segs: [{ runs: [{ ...l.segs.at(-1).runs.at(-1), text: ' ' }] }] }, 0)?.[0]?.w ?? 0 : 0, need = sum(u) + gap * (1 - tight);
    // [hwpx-cowork] 2026-12-30 한/글은 줄 끝 글자를 음수 자간을 빼지 않은 제 폭으로 잰다 — 자간이 많이 좁으면(−12% 아래) 그만큼 더 남아야 한다('반려동물 친화시설' −15%: 6 HU 넘쳐 '설'이 다음 줄로 갔다)
    const m0 = measure(l, 0)?.at(-1)?.w, m1 = measure(l, 0.01)?.at(-1)?.w, tuck = m0 > 0 && m1 > m0 ? Math.max(0, (m1 - m0) / 0.01 - m0) : 0;
    const pad = Math.min(Math.max(0.12 * size, tuck > 0.11 * size ? tuck + 0.03 * size : 0), 0.25 * need);                           // 이만큼 안쪽이면 원본과 같은 자리에서 나뉜다(한/글 인쇄 773줄에서 식과 다른 15줄이 모두 경계 0.1em 안이었다)
    if (room >= (ragged ? 0.02 * size : pad) && room < need - (ragged ? 0.02 * size : pad)) continue;   // 왼쪽 맞춤은 식이 넘친다고 할 때만 손댄다 — 넉넉히 잡으면 멀쩡한 줄이 1% 짧아진다
    if (room < -1.5 * size || room > need + 1.5 * size) { sure = false; continue; }             // 식이 이 줄에 맞지 않는다(탭·개체 등) — 건드리지 않는다
    // ±4% 안에서 창의 가운데에 가장 가까운 값(같으면 작은 쪽)
    let best = null; for (const d of [0.01, -0.01, 0.02, -0.02, 0.03, -0.03, 0.04, -0.04]) { const r = at(d); if (r < pad || r >= need - pad) continue; const off = ragged ? Math.abs(d) * 1000 : Math.abs(r - need / 2) + 20 * Math.abs(d) * size * 0.1; if (!best || off < best.off - 1) best = { d, off }; if (tuck > 0.11 * size) break; }
    if (best) out[k] = best.d; else sure = false;
  }
  // 마지막 줄: 줄이 하나 늘지 않게 넘칠 때만 줄인다
  const z = lines.length - 1, l = lines[z], left = d => { const m = measure(l, d); return m && end - (starts ? starts[z] : l.x0) - sum(m.slice(m.findIndex(q => q.ch !== ' '))); }, r0 = left(0);
  if (r0 == null || r0 < -1.5 * l.size) sure = false;
  else if (r0 < (ragged ? 0.02 : 0.12) * l.size) { const d = [-0.01, -0.02, -0.03, -0.04].find(q => left(q) >= 0.12 * l.size); if (d) out[z] = d; else sure = false; }
  return { more: out, sure };
}
const HAN = /[가-힣]/, NOSTART = /^[),.:;!?\]}」』”’%·…]/;
/** 양쪽 맞춤 문단의 줄 끝 자리들(한 문서에 몇 가지 — 본문, 상자 안 등). 두 줄뿐인 문단이 어느 끝에서 꺾였는지 고르는 데 쓴다 */
export const wrapEdges = paras => { const n = new Map(); for (const p of paras) if (p.lines.length > 2 && p.align === 'JUSTIFY') { const k = Math.round(p.rightEdge / 60); n.set(k, (n.get(k) || 0) + 1); } return [...n.keys()].map(k => k * 60); };
/**
 * 줄 끝마다 남은 자리(양쪽 맞춤으로 늘린 빈칸은 제 폭으로 되돌려 센다)로 가른다. 글자 단위로 나뉜 줄 끝에는
 *   낱말 가운데면 다음 글자 하나(w)보다 좁게, 낱말 사이면 빈칸 + 다음 글자(sp + w)보다 좁게 남는다. 그래서 w 를 넘으면 빈칸이 있던 자리고, sp + w 를 넘으면 어절 단위 문단이다.
 * 돌려줌 { seen, word: 어절 단위 증거 수, spaces: Set(빈칸이 있던 것이 확실한 줄 번호) }
 */
export function wrapEvidence(p, regionEdge, edges, ownSpace) {
  let seen = 0, word = 0; const spaces = new Set(), xs = p.lines.slice(0, -1).map(l => l.x1), top = Math.max(...xs);
  const edge = p.align === 'JUSTIFY' && xs.length > 1 ? top : edges.find(e => Math.abs(e - top) <= 60) != null ? top : Math.max(top, regionEdge);
  for (let k = 1; k < p.lines.length; k++) {
    const a = p.lines[k - 1], b = p.lines[k], c = b.segs[0].chars?.find(q => !q.space), at = a.segs.at(-1).text?.trim() || '', bt = b.segs[0].text?.trim() || '';
    if (!c || !HAN.test(bt[0] || '') || NOSTART.test(bt) || !/[가-힣,.)]/.test(at.at(-1) || '')) continue;
    const own = ownSpace(a), gaps = a.spaceFit || [], nominal = gaps.map(([, half, o]) => (own ? o : half)), sp = nominal.length ? nominal[nominal.length >> 1] : 0.5 * a.size;
    const stretch = gaps.reduce((n, [adv], i) => n + Math.max(0, adv - nominal[i]), 0), room = edge - (a.x1 - stretch), w = (c.lw ?? c.w) * (1 + (c.sp ?? 0));
    seen++; if (room >= 1.08 * w) spaces.add(k); if (room >= 1.12 * (w + sp)) word++;
  }
  return { seen, word, spaces };
}
