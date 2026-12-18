// 엔진 API가 공통으로 사용하는 오류. 서버는 코드별 사용자 메시지로 변환한다.
export class EngineError extends Error {
  constructor(code, message, extra = {}) { super(message); this.code = code; Object.assign(this, extra); }
}

// [hwpx-cowork] 2026-12-11 오류 글에 문제 자리를 정확히 싣는다(사용자 지시 — AI 가 하나씩 빼 보며 찾지 않게).
// 글 값은 「…」로 감싸고 길면 줄인다(줄바꿈·연속 빈칸은 하나로).
export const quote = (value, max = 40) => {
  const s = String(value ?? '').replace(/\s+/gu, ' ');
  return `「${s.length > max ? `${s.slice(0, max)}…` : s}」`;
};
// 목록은 앞의 n개와 남은 수('a · b · c 외 5개').
export const someOf = (list, n = 8, fmt = String) => {
  const a = [...(list ?? [])];
  const shown = a.slice(0, n).map(fmt).join(' · ');
  return a.length > n ? `${shown} 외 ${a.length - n}개` : shown;
};
// 안쪽 함수가 던진 오류에 바깥이 아는 자리를 앞에 붙인다(코드·종류·덧붙인 값은 그대로).
// 예: catch (e) { throw withWhere(e, `paragraphs[${k}]`); }
export const withWhere = (error, where) => {
  if (where && error && typeof error === 'object' && typeof error.message === 'string' && !error.message.startsWith(`${where}: `)) error.message = `${where}: ${error.message}`;
  return error;
};
