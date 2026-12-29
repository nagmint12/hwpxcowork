// [hwpx-cowork] 2026-12-28 긴 도구 호출의 진행 알림(사용자 지시 '긴 작업에 진행 알림 보내기').
//   서버가 도구 하나를 오래 처리하는 동안 MCP 표준 알림 notifications/progress 를 일정 간격으로 보낸다. 받는 쪽(브리지·API 실행기·서버 AI — server/client-limits.js
//   toolCallOptions)은 알림이 올 때마다 기다리는 시계를 되돌리므로, 살아 있는 일은 고정 시간에 끊기지 않고 멈춘 서버는 일찍 알아챈다.
//   · 부른 쪽이 progressToken 을 준 호출에만 보낸다(MCP 규격). 토큰이 없으면 아무것도 하지 않는다
//   · 짧은 호출(대부분 1초 안팎)에는 알림이 나가지 않는다 — 첫 알림이 간격만큼 뒤다
//   · 실제로 재 본 것: 신호 없이 590초 · 알림을 받으며 한도 60초로 590초(test-lab/cases/runner/bridge_long_wait.test.mjs)
import { TOOL_PROGRESS_EVERY_MS } from './client-limits.js';

/**
 * 도구 처리 하나의 진행 알림을 시작한다 → 끝낼 때 부를 함수.
 * extra = MCP SDK 가 도구 처리기에 주는 둘째 인자({ _meta, sendNotification, signal }), label = 도구 이름(알림 글에 — 문서 글·개인정보는 싣지 않는다)
 */
export function startToolProgress(extra, label = '', { everyMs = TOOL_PROGRESS_EVERY_MS } = {}) {
  const token = extra?._meta?.progressToken;
  if (token == null || typeof extra?.sendNotification !== 'function') return () => {};
  const t0 = Date.now(); let n = 0; let stopped = false;
  const stop = () => { stopped = true; clearInterval(timer); };
  const timer = setInterval(() => {
    if (stopped || extra.signal?.aborted) return stop();
    const sec = Math.round((Date.now() - t0) / 1000);
    // progress 는 늘어나기만 해야 한다(규격). 전체 양은 모르므로 total 은 싣지 않는다
    Promise.resolve().then(() => extra.sendNotification({ method: 'notifications/progress', params: { progressToken: token, progress: ++n, message: `${label ? `${label} ` : ''}처리 중 · ${sec}초` } }))
      .catch(stop);   // 받을 쪽이 없어졌다 — 일은 끝까지 한다
  }, everyMs);
  timer.unref?.();
  return stop;
}
