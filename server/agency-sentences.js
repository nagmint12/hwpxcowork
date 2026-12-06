// [hwpx-cowork] 2026-12-06 기관 서식 skill 의 문장 본보기(예시 문서의 실제 문장) — 요청 지침에 붙일 짧은 글.
// skill 지침(SKILL.md)에는 넣지 않는다: 문서 설정(문장 본보기 켬)일 때만 server/chat.js 가 요청 지침 끝에 붙인다.
// 무거운 server/agency-skill.js 를 chat.js 가 불러오지 않게 따로 둔다.

/** 요청에 붙는 문장 본보기 글의 상한(글자) — 지침 전체 상한 안에서 작게 */
export const SENTENCE_BUDGET = 1600;

/** 문장 본보기 → 요청 지침 끝에 붙일 짧은 글(SENTENCE_BUDGET 자 안 — 넘치면 역할마다 앞 줄부터 고르게) */
export function sentencesBlock(sentences = []) {
  const list = (Array.isArray(sentences) ? sentences : []).filter(s => s && Array.isArray(s.lines) && s.lines.length);
  if (!list.length) return '';
  const head = '## 문장 본보기(예시 문서의 실제 문장 — 문체·어미·길이만 참고한다. 내용·수치·고유 이름은 옮겨 쓰지 않는다)';
  const label = (s) => `- ${s.role}${s.note ? ` (${s.note})` : ''}`;
  const picked = list.map(() => 0); let used = [...head].length;
  // 한 바퀴에 역할마다 한 줄씩 — 예산 안에서 고르게
  for (let round = 0, added = true; added; round++) {
    added = false;
    list.forEach((s, i) => {
      if (picked[i] !== round || round >= s.lines.length) return;
      const extra = (round === 0 ? [...`\n${label(s)}`].length : 0) + [...`\n  · ${s.lines[round]}`].length;
      if (used + extra > SENTENCE_BUDGET) return;
      used += extra; picked[i]++; added = true;
    });
  }
  const out = [head];
  list.forEach((s, i) => { if (picked[i]) out.push(label(s), ...s.lines.slice(0, picked[i]).map(l => `  · ${l}`)); });
  return out.length > 1 ? out.join('\n') : '';
}
