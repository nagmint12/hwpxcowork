// Claude Messages API 어댑터: tool_use → MCP → tool_result. 최종 결과는 구조화 출력(output_config.format — 도구와 함께 쓴다).
// 캐시(cache_control): 도구 정의·시스템 지시·첫 사용자 글(문맥·첨부)은 라운드마다 같으므로 고정 표지를 두고, 대화가 늘어나는 끝(가장 최근 사용자 차례의
// 마지막 블록)에는 요청마다 표지를 옮겨 붙인다 — 다음 요청이 앞 요청까지의 대화를 캐시에서 읽는다(아래 withTailCache).
// 새 MCP 연결(toolContext.surface 'v2'): 도구 규칙은 시스템 지시(server/ai.js runV2 — EDITOR_INSTRUCTIONS_API_V2)에 이미 있고, 구조화 출력이 없으며,
// 끝내는 도구 없이 끝난 차례는 nudge 로 다시 부른다(server/api-tool-loop.js).
import { isTaskSurface } from './tool-profiles.js';
import { runToolLoop, toolRules, fail, responseFailure, V2_CONTINUE, TRUNCATED_CALL, LEGACY_MAX_TOKENS, STOP_CODES } from './api-tool-loop.js';
import { mcpClaudeContent } from './api-mcp-tools.js';

const cached = { type: 'ephemeral' };
// 캐시 표지를 붙일 수 있는 블록(생각 블록에는 붙일 수 없다)
const CACHEABLE = new Set(['text', 'image', 'document', 'tool_use', 'tool_result']);
// 긴 생성 동안 요청이 아직 이 실행의 것인지 보는 간격(toolContext.touch — 서버 AI 실행만 준다)
const TOUCH_MS = 20000;

/**
 * [hwpx-cowork 2026-12-01] 대화 끝에 옮겨 붙이는 캐시 표지. 저장해 둔 대화(messages)는 바꾸지 않고 보낼 사본에만 붙인다(표지는 요청마다 4개까지 —
 * 시스템 지시 · 첫 사용자 글 · 대화 끝). 표지 자리까지의 글이 캐시에 쓰이고, 다음 요청은 그 앞부분을 캐시에서 읽는다(쓴 값의 1/20~1/10).
 * 이것이 없던 때에는 고정 머리말(약 1.7만 토큰)만 캐시되고 도구 결과·모델 차례가 쌓인 대화는 호출마다 통째로 다시 계산됐다 — 운영 실행 6건에서
 * 입력 480만 토큰 가운데 캐시에서 읽은 것이 91만뿐이었고, 대화 캐시가 있었다면 입력 쪽 비용이 약 1/4 이다(artifacts/mcp-token-perf-20261201/REPORT.md).
 * 캐시는 5분(요청을 시작한 때부터) 산다 — 한 번의 생성이 5분을 넘으면 다음 요청은 캐시를 못 읽고 그때까지의 대화를 다시 쓴다(그 뒤로는 다시 읽는다).
 */
export function withTailCache(messages) {
  if (messages.length < 2) return messages;
  const last = messages[messages.length - 1];
  if (last?.role !== 'user' || !Array.isArray(last.content) || !last.content.length) return messages;
  const block = last.content[last.content.length - 1];
  if (!block || typeof block !== 'object' || !CACHEABLE.has(block.type) || block.cache_control) return messages;
  // 빈 글에는 표지를 붙일 수 없다
  if (block.type === 'text' && !String(block.text || '').trim()) return messages;
  if (block.type === 'tool_result' && (block.content == null || block.content === '' || (Array.isArray(block.content) && !block.content.length))) return messages;
  return [...messages.slice(0, -1), { ...last, content: [...last.content.slice(0, -1), { ...block, cache_control: cached }] }];
}

export async function runMessagesAgent(ai, input, request, { signal, toolContext, parse, singleTurn = false }) {
  const v2 = isTaskSurface(toolContext?.surface);
  const tools = (toolContext?.tools || []).map(t => ({ name: t.name, description: t.description || '', input_schema: t.parameters }));
  const messages = structuredClone(request.messages);
  let partialText = '', last = [];
  if (tools.length) { const first = messages[0].content; first[first.length - 1] = { ...first.at(-1), cache_control: cached }; }
  const body = { ...request, ...(tools.length ? { tools, system: [{ type: 'text', text: request.system + (v2 ? '' : toolRules(tools.map(t => t.name))), cache_control: cached }] } : {}) };
  const { betas = [], ...nativeBody } = body;
  // SDK의 암묵적 10분 deadline도 두지 않는다. native Messages 형식과 beta 헤더는 그대로 유지한다.
  const headers = { ...(ai.anthropicHeaders?.() ?? { 'x-api-key': ai.key, 'anthropic-version': '2023-06-01' }), ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}) };
  const url = `${ai.baseUrl || 'https://api.anthropic.com'}/v1/messages?beta=true`;
  // 스트리밍으로 받는 길(server/ai.js _messagesRequest)이 있으면 그것으로 — 없으면(시험용 가짜 AI 등) 예전처럼 한 번에 받는다.
  // legacy = 예전 꼴(비스트리밍·예전 응답 한도)로 보내는가, tailCache = 대화 끝 캐시 표지를 붙이는가 — 둘 다 받지 않는 서버를 만나면 이 실행에서 끈다(send)
  let legacy = typeof ai._messagesRequest !== 'function'; let tailCache = tools.length > 0;
  let maxTokens = nativeBody.max_tokens; let answered = false; let sentTail = false;
  const once = (sig) => {
    const sending = tailCache ? withTailCache(messages) : messages;
    sentTail = sending !== messages;
    return (legacy ? ai._jsonRequest : ai._messagesRequest).call(ai, url, { ...nativeBody, max_tokens: maxTokens, messages: sending }, headers, sig);
  };
  /**
   * 요청 한 번. 긴 생성 동안(스트리밍은 몇 분씩 걸릴 수 있다) TOUCH_MS 마다 요청이 아직 이 실행의 것인지 본다 — 취소·다시 요청·선점 바뀜이면 받던 응답을 끊고
   * 그 오류로 멈춘다(끝까지 받은 뒤에야 알면 그 출력 값이 버려진다). 확인할 때마다 서버 AI 의 선점 기간도 늘어난다(server/service.js _assertResultClaim)
   */
  const guarded = async (outer) => {
    if (typeof toolContext?.touch !== 'function') return once(outer);
    const stop = new AbortController(); let stopped = null;
    const timer = setInterval(() => {
      Promise.resolve().then(() => toolContext.touch()).catch((e) => { if (!stopped && STOP_CODES.includes(e?.code)) { stopped = e; stop.abort(); } });
    }, Number(toolContext.touchMs) > 0 ? Number(toolContext.touchMs) : TOUCH_MS);   // touchMs = 시험용 간격
    timer.unref?.();
    try { return await once(AbortSignal.any([outer, stop.signal])); }
    catch (e) { if (stopped) throw stopped; throw e; }
    finally { clearInterval(timer); }
  };
  const adapter = {
    async send(signal) {
      let res;
      for (;;) {
        try { res = await guarded(signal); break; } catch (e) {
          if (signal.aborted) throw new Error(signal.reason?.name === 'TimeoutError' ? 'AI 응답 시간이 초과되었습니다' : 'AI 요청이 취소되었습니다');
          if (STOP_CODES.includes(e?.code)) throw e;
          const rejected = /HTTP 400/.test(e.message);
          if (rejected && ai.needsAnthropicWorkspace) throw fail('API_WORKSPACE_REQUIRED', '이 Claude 키(계정·서비스 계정 연결형)는 워크스페이스 ID가 필요합니다. 내 AI 키에서 워크스페이스 ID(wrkspc_…)를 넣어 주세요.');
          // [hwpx-cowork 2026-12-01] 거절(400)되면 예전에 되던 꼴로 한 번씩 물러난다 — 새 꼴을 받지 않는 모델·호환 서버(게이트웨이)에서도 예전처럼 돈다(거절된 요청은 값이 들지 않는다):
          //  ① 대화 끝 캐시 표지를 붙여 보낸 요청이면 표지 없이 다시 보내고 이 실행에서는 붙이지 않는다
          if (rejected && sentTail) { tailCache = false; continue; }
          //  ② 첫 요청이면(스트리밍이나 큰 응답 한도를 받지 않는 것) 비스트리밍·예전 한도로 다시 보내고 그 꼴로 이어 간다
          if (rejected && !answered && typeof ai._jsonRequest === 'function' && (!legacy || Number(maxTokens) > LEGACY_MAX_TOKENS)) {
            legacy = true; maxTokens = Math.min(Number(maxTokens) || LEGACY_MAX_TOKENS, LEGACY_MAX_TOKENS);
            continue;
          }
          if (tools.length && /HTTP (400|404|422)/.test(e.message)) throw fail('API_TOOLS_UNAVAILABLE', 'API 도구 요청이 거절됐습니다. 모델·게이트웨이의 도구 규격 지원을 확인하세요.');
          throw e;
        }
      }
      answered = true;
      try {
      if (res.stop_reason === 'refusal') throw new Error(`모델이 요청을 거절했습니다${res.stop_details?.category ? ` (${res.stop_details.category})` : ''}`);
      let content = res.content || [];
      // 스트리밍 조립이 인수를 끝까지 못 읽은 도구 호출(server/api-messages-stream.js cutInputs)이 있으면 길이 한도로 끊긴 차례와 같이 다룬다 — 빈 인수로 실행하지 않는다
      const cutInput = Array.isArray(res.cutInputs) && res.cutInputs.length > 0;
      if (res.stop_reason === 'max_tokens' || res.stop_reason === 'pause_turn' || cutInput) {
        const text = content.filter(b => b.type === 'text').map(b => b.text).join('');
        if (res.stop_reason === 'max_tokens') partialText += text;
        // 답할 id 가 없는 도구 호출 조각은 버린다(tool_result 짝 없는 tool_use 는 다음 요청을 거절당한다)
        content = content.filter(b => b.type !== 'tool_use' || (typeof b.id === 'string' && b.id));
        const cut = content.filter(b => b.type === 'tool_use');
        if (cut.length) {
          // [hwpx-cowork 2026-11-30] 끊긴 차례는 생각·글 블록째 assistant 자리로 되돌리고(생각 블록은 바꾸지 않는다) 끊긴 호출마다 실행하지 않았다는 오류 결과로 답한다.
          // 끊긴 응답을 글로 바꿔 사용자 글에 붙이면 생각 블록 signature 가 평문으로 들어가 refusal(reasoning_extraction)이 된다(api-tool-loop.js TRUNCATED_CALL).
          messages.push({ role: 'assistant', content: content.map(b => b.type === 'tool_use' && (!b.input || typeof b.input !== 'object' || Array.isArray(b.input)) ? { ...b, input: {} } : b) });
          messages.push({ role: 'user', content: cut.map(b => ({ type: 'tool_result', tool_use_id: b.id, content: [{ type: 'text', text: TRUNCATED_CALL }], is_error: true })) });
        } else {
          messages.push({ role: 'assistant', content });
          messages.push({ role: 'user', content: [{ type: 'text', text: v2 ? V2_CONTINUE : text && res.stop_reason === 'max_tokens' ? '길이 한도로 끊긴 JSON의 정확한 다음 문자부터 이어 쓰세요. 반복·코드펜스 없이 기존 도구 결과와 전체 목표를 보존하세요.' : '보존된 대화와 실제 도구 결과에서 이어서 전체 작업을 완료하세요.' }] });
        }
        return { calls: [], more: true, text: '', usage: { input: res.usage?.input_tokens, output: res.usage?.output_tokens, cacheRead: res.usage?.cache_read_input_tokens, cacheWrite: res.usage?.cache_creation_input_tokens }, model: res.model };
      }
      const calls = content.filter(b => b.type === 'tool_use');
      // 생각(thinking)·글·도구 호출 블록을 그대로 되돌린다(생각 블록은 바꾸면 안 된다)
      if (calls.length) messages.push({ role: 'assistant', content });
      last = content;
      const usage = res.usage || {};
      return {
        calls: calls.map(b => ({ id: b.id, name: b.name, args: b.input ?? {} })),
        text: partialText + content.filter(b => b.type === 'text').map(b => b.text).join(''),
        usage: { input: usage.input_tokens, output: usage.output_tokens, cacheRead: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens }, model: res.model,
      };
      } catch (e) { throw responseFailure(e, { input: res.usage?.input_tokens, output: res.usage?.output_tokens, cacheRead: res.usage?.cache_read_input_tokens, cacheWrite: res.usage?.cache_creation_input_tokens }, res.model); }
    },
    output: async executed => mcpClaudeContent(executed),
    failure: text => [{ type: 'text', text }],
    // 한 차례의 도구 결과는 모두 한 사용자 메시지에(나눠 보내면 병렬 호출이 줄어든다). 결과가 없는 차례(길이 한도 이어쓰기 — send 가 이어 쓸 글을 이미 넣음)는 빈 메시지를 넣지 않는다
    async reply(results) {
      if (!results.length) return;
      messages.push({ role: 'user', content: results.map(({ call, output, isError }) => ({ type: 'tool_result', tool_use_id: call.id, content: output, ...(isError ? { is_error: true } : {}) })) });
    },
    // 새 연결: 도구 없이 끝난 차례(생각·글 블록 그대로)를 남기고 사용자 글 하나를 잇는다
    async nudge(text) {
      messages.push({ role: 'assistant', content: last.length ? last : [{ type: 'text', text: '(응답 없음)' }] });
      messages.push({ role: 'user', content: [{ type: 'text', text }] });
      partialText = ''; last = [];
    },
    size: () => Buffer.byteLength(JSON.stringify(messages)),
  };
  return runToolLoop(ai, input, adapter, { signal, toolContext, parse, singleTurn });
}
