// API 도구 반복문(제공자 중립): 모델 → 도구 호출 → MCP v3(createApiToolContext) → 결과 → 모델 … → 모델이 edit(done)·finish 로 요청을 끝내면 멈춘다.
// 제공자별 메시지 꼴은 어댑터가 맡는다 — OpenAI Responses(api-responses-agent)·Claude Messages(api-messages-agent)·Gemini generateContent(api-gemini-agent).
// docs/MCP_TOOLSET_PLAN_2026-11-03.md §10. 2026-12-03: MCP 는 v3 하나 — 예전 연결의 최종 JSON(parse·형식 재요청·도구 규칙 toolRules·결과 중복 빼기)은 지웠다
import { isTaskSurface } from './tool-profiles.js';
import { debugRecord, debugError } from './ai-debug.js';

export const fail = (code, message) => Object.assign(new Error(message), { code });
// 응답을 받은 뒤 파싱/파일 회수에 실패해도 숫자 사용량만 오류에 보존한다.
export function responseFailure(error, usage = {}, model) {
  error.usage = { ...Object.fromEntries(['input', 'output', 'cacheRead', 'cacheWrite'].filter(k => Number.isSafeInteger(usage[k]) && usage[k] >= 0).map(k => [k, usage[k]])), modelCalls: 1 };
  if (typeof model === 'string' && model.length <= 200) error.model = model;
  return error;
}
// 이 오류는 모델에 되돌리지 않고 실행을 멈춘다(취소·다시 요청·범위 밖)
const STOP = ['ABORTED', 'ATTEMPT_CHANGED', 'REQUEST_CLOSED', 'CLAIMED', 'CLAIM_REQUIRED', 'NOT_OWNER', 'API_TOOL_SCOPE', 'EDIT_SOURCE_CHANGED'];
/** 어댑터가 긴 생성 도중 요청 상태를 볼 때(toolContext.touch) 같은 기준으로 멈추게 내보낸다 */
export const STOP_CODES = Object.freeze([...STOP]);
/** 예전(비스트리밍) 응답 길이 한도 — OpenAI·Gemini 길의 값이자, 큰 한도를 거절하는 Claude 모델·호환 서버에 다시 보낼 때의 값(server/ai.js claudeMaxTokens) */
export const LEGACY_MAX_TOKENS = 16000;
const callId = value => value == null || (typeof value === 'string' && value.length <= 200 && !/[\x00-\x1f]/.test(value));

// MCP v3(toolContext.surface 'v3'): 최종 JSON 이 없다. 결과는 edit 가 바로 저장하고, 모델이 edit 의 done·finish 로 요청을 끝내면
// (toolContext.finished) 그 자리에서 실행을 멈춘다 — 끝낸 뒤 모델을 한 번 더 부르지 않는다(Codex·Claude Code 실행기는 이 한 번이 더 든다).
// 끝내는 도구 없이 글로만 답하면 그 글을 대화에 남기고 V2_NUDGES 번까지 다시 부른다. 그래도 끝내지 않으면 API_MCP_INCOMPLETE(저장된 결과는 남는다)
export const V2_NUDGES = 2;
export function v2NudgeText(n) {
  return n > 1
    ? '요청이 아직 열려 있습니다. 이번 응답에서 반드시 도구로 끝내세요: 결과를 저장했으면 finish(summary=공유 요약 — 못 한 것은 요약에 적음), 저장할 것이 남았으면 edit(ops, done=공유 요약), 고칠 것이 정말 없으면 finish(no_changes_reason), 쓸 만한 결과를 하나도 못 냈으면 finish(error=짧은 사유).'
    : '요청이 아직 끝나지 않았습니다(글로 답한 것은 결과·완료가 아닙니다). 남은 일이 있으면 도구로 이어 하고, 일이 끝났으면 edit 의 done(공유 요약 1~2문장) 또는 finish 로 요청을 끝내세요.';
}
/** 새 연결: 응답 길이 한도로 끊긴 글(도구 호출 없음) 다음에 보내는 글 — 예전 연결의 'JSON 을 이어 쓰라' 대신 */
export const V2_CONTINUE = '응답 길이 한도로 끊겼습니다. 보존된 대화와 실제 도구 결과에서 이어서 남은 작업을 하고, 끝나면 edit 의 done 또는 finish 로 요청을 끝내세요.';
/**
 * 응답 길이 한도로 끊긴 도구 호출에 돌려주는 오류 결과(세 어댑터 공통). 끊긴 차례는 생각·추론 항목째 모델 자리로 되돌리고,
 * 끊긴 호출마다 이 결과로 답한다 — 호출은 실행하지 않는다.
 * [hwpx-cowork 2026-11-30] 예전에는 끊긴 응답 전체를 JSON 글로 바꿔 사용자 글에 붙였다. 그 안에 든 생각 블록(signature)·
 * 암호화된 추론이 사용자 글에 평문으로 들어가, 운영 요청 하나가 다음 호출에서 Anthropic API 의 refusal(reasoning_extraction)로 끝났다.
 */
export const TRUNCATED_CALL = JSON.stringify({ error: 'OUTPUT_LIMIT', message: '응답 길이 한도로 이 도구 호출의 인수가 끝까지 오지 않아 실행하지 않았습니다. 같은 내용을 더 작은 호출 여러 번으로 나눠(한 호출에 담는 ops·글을 줄여) 다시 내고 남은 작업을 계속하세요.' });

/**
 * adapter — 제공자 한 곳의 메시지 꼴:
 *   init?(signal)
 *   send(signal) → { calls: [{ id, name, args(객체 또는 JSON 글) }], more?(도구 호출 없이 한 번 더), text, refusal?, usage: { input, output, cacheRead?(캐시에서 읽은 입력), cacheWrite?(캐시에 쓴 입력) }, model }
 *   output(MCP 결과, signal) → 이 제공자의 도구 결과 · failure(오류 글) → 이 제공자의 도구 오류 결과
 *   reply([{ call, output, isError }], signal) — 모델 차례(도구 호출)와 결과를 대화에 잇는다
 *   nudge?(글, signal) — 도구 없이 끝난 모델 차례를 대화에 남기고 사용자 글 하나를 잇는다(끝내는 도구를 부르게)
 *   size() → 대화 바이트 · close?()
 * → { finished: { status, tool }, model, usage, execution } — toolContext 는 MCP v3 연결(surface 'v3')이어야 한다
 */
export async function runToolLoop(ai, input, adapter, { signal, toolContext }) {
  if (!isTaskSurface(toolContext?.surface)) throw fail('API_TOOL_UNSUPPORTED', 'API 실행에는 MCP v3 작업 도구 연결이 필요합니다.');
  const total = { input: 0, output: 0 }; let cacheRead = 0, cacheWrite = 0, modelCalls = 0, toolCalls = 0, model = ai.cfg.model, failure;
  let nudges = 0;
  const addUsage = usage => { total.input += Number(usage?.input) || 0; total.output += Number(usage?.output) || 0; cacheRead += Number(usage?.cacheRead) || 0; cacheWrite += Number(usage?.cacheWrite) || 0; };
  const usage = () => ({ ...total, ...(cacheRead ? { cacheRead } : {}), ...(cacheWrite ? { cacheWrite } : {}), modelCalls, toolCalls });
  const combined = signal || new AbortController().signal;
  const stopped = () => { if (combined.aborted) throw fail('ABORTED', 'AI 요청이 취소되었습니다'); };
  try {
    // 준비(작업공간 파일 올리기)가 없는 어댑터는 기다리지 않고 바로 첫 요청을 보낸다
    if (adapter.init) await adapter.init(combined);
    while (true) {
      stopped();
      let turn;
      try { turn = await adapter.send(combined); }
      catch (e) { if (e.usage) { addUsage(e.usage); modelCalls += Number(e.usage.modelCalls) || 0; } if (e.model) model = e.model; throw e; }
      modelCalls++; addUsage(turn.usage); model = turn.model || model;
      debugRecord('model.turn', turn, { modelCalls, toolCalls, model });
      stopped();
      if (turn.calls.length || turn.more) {
        const results = [];
        for (const call of turn.calls) {
          const raw = typeof call.args === 'string' ? call.args : JSON.stringify(call.args ?? {});
          if (!callId(call.id) || typeof call.name !== 'string') throw fail('API_TOOL_INPUT', 'API 도구 호출 입력을 확인하세요.');
          toolCalls++;
          try {
            // [hwpx-cowork] 2026-12-11 오류 자리: 인수 JSON 을 못 읽은 것은 그 사실·자리를 모델에 알린다(아래 catch — 오류 코드는 그대로 TOOL_FAILED)
            let args; try { args = JSON.parse(raw); } catch (pe) { throw Object.assign(new Error(String(pe?.message || pe).slice(0, 160)), { argsJson: true }); }
            const executed = await toolContext.call(call.name, args, combined);
            debugRecord('tool.result', executed, { tool: call.name, callId: call.id });
            // 모델이 edit(done)·finish 로 요청을 끝냈다 — 같은 차례의 남은 호출은 하지 않고 모델도 다시 부르지 않는다
            if (toolContext.finished) {
              debugRecord('v2.finished', toolContext.finished, { modelCalls, toolCalls, model, skippedCalls: turn.calls.length - turn.calls.indexOf(call) - 1 });
              return { finished: { ...toolContext.finished }, model, usage: usage(), execution: 'tool-agent' };
            }
            results.push({ call, output: await adapter.output(executed, combined), isError: !!executed.isError });
          } catch (e) {
            debugRecord('tool.error', raw, { tool: call.name, callId: call.id, error: debugError(e) });
            if (combined.aborted || STOP.includes(e.code)) throw e;
            // [hwpx-cowork] 2026-12-11 오류 자리: 도구 입력 꼴 검사(MCP -32602 — 어느 칸이 틀렸는지 zod 경로가 든다)와 코드가 붙은 서버·엔진 오류는 그 글을 그대로 보인다
            // (모델에게 주려고 쓴 글이다). 그 밖의 내부 오류(연결 끊김 등)만 일반 문구 — 서버 경로는 가린다
            const shown = (e?.code === -32602 || (typeof e?.code === 'string' && /^[A-Z][A-Z0-9_]+$/u.test(e.code) && !e.syscall && !('errno' in e) && !/^(UND_ERR|ERR_|ABORT_ERR)/u.test(e.code))) && typeof e?.message === 'string'
              ? e.message.replace(/^MCP error -?\d+:\s*/u, '').replace(/[A-Za-z]:[\\/][^\s'"]+|\/(?:home|Users|tmp|var|opt)\/[^\s'"]+/gu, '<경로>').slice(0, 1200) : null;
            const message = e.argsJson ? `${call.name} 호출의 인수 JSON 을 읽지 못했습니다(${e.message}) — 인수를 올바른 JSON 객체 하나로 다시 내세요(긴 글은 호출을 나눠서)`
              : shown ? `${call.name} 호출 오류: ${shown}` : '도구 실행에 실패했습니다. 입력·지원 범위를 확인하고 같은 실패를 반복하지 마세요.';
            results.push({ call, isError: true, output: adapter.failure(JSON.stringify({ error: e.code || 'TOOL_FAILED', message })) });
          }
        }
        await adapter.reply(results, combined);
        continue;
      }
      if (turn.refusal) throw fail('API_REFUSAL', '모델이 요청을 처리하지 못했습니다.');
      // 최종 JSON 은 없다 — 끝내는 도구(edit 의 done·finish) 없이 글로만 답했으면 그 글을 남기고 다시 부른다
      debugRecord('v3.unfinished', turn.text, { modelCalls, toolCalls, model, nudges });
      if (nudges < V2_NUDGES && typeof adapter.nudge === 'function') { nudges++; await adapter.nudge(v2NudgeText(nudges), combined); continue; }
      throw fail('API_MCP_INCOMPLETE', 'AI가 요청을 끝내는 도구(edit 의 done 또는 finish)를 부르지 않고 멈췄습니다. 저장된 부분 결과를 확인한 뒤 다시 요청해 주세요.');
    }
  } catch (e) { failure = e; e.usage = usage(); if (model) e.model = model; debugRecord('loop.error', debugError(e), { modelCalls, toolCalls, model }); throw e; }
  finally { try { await adapter.close?.(); } catch (e) { if (!failure) { e.usage = usage(); if (model) e.model = model; throw e; } } }
}
