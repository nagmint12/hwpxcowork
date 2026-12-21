// [hwpx-cowork] 2026-12-21 P3 시험 받침 — 받침 서버(tests/helpers/server.mjs)에만 NODE_OPTIONS=--import 로 싣는다(운영 코드는 그대로).
// SLOW_APPLY_MS(기본 60ms): 제안 하나 반영·되돌리기(_applyCore·_undoCore — 반영 흉내 ctx.preview 는 빼고)마다 동기 일을 더해
//   큰 문서의 무거운 반영을 흉내 낸다(운영 18번 결과 문서: 예시 넣기 제안 하나 0.4~1.2초). tests/resolve_event_loop.test.mjs 가 쓴다
// SLOW_SIM_MS(기본 0 = 끔): 사본 반영 흉내(_simulateAll) 한 번마다 그만큼 기다린다(이벤트 루프는 막지 않음) — 흉내를 다시 하는지 시간으로 가른다
//   (tests/dry_run_stop_memo.test.mjs). 이때 SLOW_APPLY_MS 는 0 으로 준다
import { Service } from '../../server/service.js';

const ms = Number(process.env.SLOW_APPLY_MS ?? 60);
const busy = () => { const end = Date.now() + ms; while (Date.now() < end) { /* 무거운 반영 흉내 */ } };
if (ms > 0) {
  for (const name of ['_applyCore', '_undoCore']) {
    const f = Service.prototype[name];
    Service.prototype[name] = function (ctx, ...rest) { if (!ctx?.preview) busy(); return f.call(this, ctx, ...rest); };
  }
}
const simMs = Number(process.env.SLOW_SIM_MS || 0);
if (simMs > 0 && typeof Service.prototype._simulateAll === 'function') {
  const f = Service.prototype._simulateAll;
  Service.prototype._simulateAll = async function (...args) { await new Promise((r) => setTimeout(r, simMs)); return f.apply(this, args); };
}
