// 로그인 첫 화면을 정한다.
// 2026-12-18 사용자 지시: 튜토리얼을 한 번도 해 보지 않은 사용자(토큰별)에게 '튜토리얼을 해 보시겠어요?'를 간단한 창으로 묻는다 —
// 예전처럼 결과보고서 연습 문서를 강제로 열지 않는다. 요청한 화면은 그대로 열고, 물을지만 함께 돌려준다.
export const TUTORIAL_ASK_KEY = 'hwpx.tutorialAsk';

const keyOf = me => `${TUTORIAL_ASK_KEY}:${me?.name || ''}`;

/** 이번 첫 화면에서 튜토리얼을 물을까 — 서버의 토큰별 '해 본 적 없음'(tutorialAsk)과 이 브라우저의 '다시 묻지 않기'·'나중에' */
export function shouldAskTutorial(me, route = '#/', { local, session } = {}) {
  if (!me?.tutorial) return false;
  // 재시작 전 서버는 tutorialAsk 를 모른다 — 그때는 예전 표지(결과보고서를 아직 마치지 않음)로 묻는다
  const fresh = Object.hasOwn(me, 'tutorialAsk') ? me.tutorialAsk === true : me.tutorialIntroRequired === true;
  if (!fresh) return false;
  if (/^#\/tutorial(?:[/?]|$)/.test(route)) return false;
  try { if (local?.getItem(keyOf(me)) || session?.getItem(keyOf(me))) return false; } catch { /* 저장소를 못 쓰면 묻는다 */ }
  return true;
}

/** '나중에'는 이 창(탭)이 열려 있는 동안, '다시 묻지 않기'는 이 브라우저에서 다시 묻지 않는다 */
export function rememberTutorialAnswer(me, { never = false, local, session } = {}) {
  try { (never ? local : session)?.setItem(keyOf(me), new Date().toISOString()); } catch { /* 저장소를 못 쓰면 다음에 다시 묻는다 */ }
}

export async function prepareTutorialEntry(me, requested = '#/', _request, storage = {}) {
  return { route: requested, ask: shouldAskTutorial(me, requested, storage) };
}
