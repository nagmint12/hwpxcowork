// [hwpx-cowork] 2026-12-30 글꼴 목록의 이름 찾기 — 친 글로 거르고, 한글은 조합 중인 글자(ㅁ → 마 → 말 → 맑)에서도 목록이 비지 않게 한다.

const INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const FINALS = ['', 'ㄱ', 'ㄲ', 'ㄱㅅ', 'ㄴ', 'ㄴㅈ', 'ㄴㅎ', 'ㄷ', 'ㄹ', 'ㄹㄱ', 'ㄹㅁ', 'ㄹㅂ', 'ㄹㅅ', 'ㄹㅌ', 'ㄹㅍ', 'ㄹㅎ', 'ㅁ', 'ㅂ', 'ㅂㅅ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const BASE = 0xac00;

const fold = (text: string): string => text.normalize('NFC').toLowerCase().replace(/[\s_-]+/g, '');
const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const syllables = (initial: string): string => {
  const from = BASE + INITIALS.indexOf(initial) * 588;
  return `[${String.fromCharCode(from)}-${String.fromCharCode(from + 587)}]`;
};

/** 치고 있는 마지막 글자가 될 수 있는 글자들 */
function lastCharPattern(char: string): string {
  if (INITIALS.includes(char)) return `(?:${char}|${syllables(char)})`;
  const code = char.charCodeAt(0) - BASE;
  if (code < 0 || code > 11171) return escape(char);
  const final = code % 28;
  const open = char.charCodeAt(0) - final;
  if (!final) return `[${char}-${String.fromCharCode(open + 27)}]`;
  const parts = FINALS[final];
  // 받침은 더 붙거나(말 → 맑) 다음 글자의 첫소리가 된다(글 → 그림).
  const grown = FINALS.flatMap((value, i) => (i && value.startsWith(parts) ? [String.fromCharCode(open + i)] : []));
  const next = parts.at(-1)!;
  const kept = FINALS.indexOf(parts.slice(0, -1));
  return `(?:[${grown.join('')}]|${String.fromCharCode(open + Math.max(0, kept))}${syllables(next)})`;
}

/** 이름이 친 글과 맞으면 순서(0 = 앞에서부터 맞음, 1 = 가운데), 아니면 -1 */
export function fontNameRank(name: string, query: string): number {
  const typed = fold(query);
  if (!typed) return 0;
  const at = fold(name).search(new RegExp(escape(typed.slice(0, -1)) + lastCharPattern(typed.at(-1)!)));
  return at < 0 ? -1 : at === 0 ? 0 : 1;
}

/**
 * 친 글과 맞는 것만 — 앞에서부터 맞는 이름이 먼저이고, 같은 자리에서는 글꼴이 대표 글꼴 묶음(◆)보다 먼저다
 * ('바탕'을 치고 Enter 면 글꼴 '바탕'). 그 안의 차례는 받은 그대로.
 */
export function filterFontNames<T extends { label: string }>(entries: readonly T[], query: string): T[] {
  if (!fold(query)) return [...entries];
  const groups: T[][] = [[], [], [], []];
  for (const entry of entries) {
    const name = entry.label.replace(/^◆\s*/, '');
    const rank = fontNameRank(name, query);
    if (rank >= 0) groups[rank * 2 + (name === entry.label ? 0 : 1)].push(entry);
  }
  return groups.flat();
}
