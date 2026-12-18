// Claude Messages API 어댑터: tool_use → MCP v3 → tool_result. 최종 JSON 은 없다 — 모델이 edit(done)·finish 로 요청을 끝낸다.
// 캐시(cache_control): 도구 정의·시스템 지시·첫 사용자 글(문맥·첨부)은 라운드마다 같으므로 고정 표지를 두고, 대화가 늘어나는 끝(가장 최근 사용자 차례의
// 마지막 블록)에는 요청마다 표지를 옮겨 붙인다 — 다음 요청이 앞 요청까지의 대화를 캐시에서 읽는다(아래 withTailCache).
// 도구 규칙은 시스템 지시(server/ai.js runV2 — taskEditorInstructions)에 이미 있고, 끝내는 도구 없이 끝난 차례는 nudge 로 다시 부른다(server/api-tool-loop.js).
// 2026-12-03: MCP 는 v3 하나 — 예전 연결의 도구 규칙(toolRules)·최종 JSON 이어쓰기 길은 지웠다
// 2026-12-09: 웹 검색·웹 페이지 읽기(Anthropic 서버 도구 web_search·web_fetch)를 MCP 도구와 함께 늘 싣는다(사용자 결정 — 모든 AI 길이 웹을 찾아 쓴다).
//   서버 도구 블록(server_tool_use·web_search_tool_result·web_fetch_tool_result·인용 citations — encrypted_content 포함)은 받은 그대로 되돌리고,
//   서버 쪽 반복이 한도에 닿아 멈춘 차례(stop_reason 'pause_turn')는 사용자 글 없이 그 차례를 되돌려 이어 가게 한다.
import { runToolLoop, fail, responseFailure, V2_CONTINUE, TRUNCATED_CALL, LEGACY_MAX_TOKENS, STOP_CODES } from './api-tool-loop.js';
import { mcpClaudeContent } from './api-mcp-tools.js';

const cached = { type: 'ephemeral' };
// 캐시 표지를 붙일 수 있는 블록(생각 블록·서버 도구 블록에는 붙이지 않는다)
const CACHEABLE = new Set(['text', 'image', 'document', 'tool_use', 'tool_result']);
// 긴 생성 동안 요청이 아직 이 실행의 것인지 보는 간격(toolContext.touch — 서버 AI 실행만 준다)
const TOUCH_MS = 20000;

/**
 * [hwpx-cowork 2026-12-09] 웹 도구 정의(이름은 둘 다 web_search·web_fetch, beta 머리글 없음).
 *   동적 거르기판 _20260209 — Claude 4.6 이후(Fable·Mythos·Opus 5.5/5/4.8/4.7/4.6·Sonnet 5.5/5/4.6): 모델이 코드로 결과를 걸러 문맥에 싣는다.
 *   기본판 web_search_20250305·web_fetch_20250910 — 그 밖의 모델(Haiku·Opus 4.5 등)·동적판을 거절한 서버(Vertex·Azure Foundry 는 기본판만).
 * 근거: Claude API 문서 web search / web fetch tool(2026-12-09 확인)·claude-api 스킬 shared/tool-use-concepts.md.
 */
export const WEB_TOOLS = Object.freeze({
  dynamic: Object.freeze([{ type: 'web_search_20260209', name: 'web_search' }, { type: 'web_fetch_20260209', name: 'web_fetch' }]),
  basic: Object.freeze([{ type: 'web_search_20250305', name: 'web_search' }, { type: 'web_fetch_20250910', name: 'web_fetch' }]),
});
/** 동적 거르기판 웹 도구를 받는 모델인가(모델 ID 안의 이름으로 — 날짜 꼬리·지역 접두어·게이트웨이 접두어가 붙어도) */
export function dynamicWebModel(model) {
  return /claude-(fable|mythos)\b|claude-opus-(4-[6-9]|5)(\b|-)|claude-sonnet-(4-6|5)(\b|-)/i.test(String(model || ''));
}
/** 웹 도구 단계: 2 = 동적판, 1 = 기본판, 0 = 없음 */
const webToolsAt = (level) => (level >= 2 ? WEB_TOOLS.dynamic : level === 1 ? WEB_TOOLS.basic : []).map((t) => ({ ...t }));
/** 응답 하나의 웹 도구 사용 수(usage.server_tool_use) — 진단 기록(model.turn)에만 싣는다. 사용량 칸(server/edit-usage.js)에는 아직 칸이 없다 */
function webUse(usage) {
  const s = usage?.server_tool_use;
  const search = Number(s?.web_search_requests) || 0, fetch = Number(s?.web_fetch_requests) || 0;
  return search || fetch ? { web: { ...(search ? { search } : {}), ...(fetch ? { fetch } : {}) } } : {};
}
/**
 * 길이 한도로 끊긴 차례의 서버 도구 호출 가운데 결과 블록이 없는 것(인수가 끊겨 실행되지 않은 것)은 뺀다 — 짝 없는 server_tool_use 뒤에 사용자 글을 이으면
 * 다음 요청이 거절된다. 결과가 함께 온 호출·결과 블록·생각 블록은 그대로 둔다.
 */
function withoutOrphanServerCalls(content) {
  const answered = new Set(content.filter((b) => typeof b?.tool_use_id === 'string' && b.type !== 'tool_result').map((b) => b.tool_use_id));
  return content.filter((b) => b?.type !== 'server_tool_use' || answered.has(b.id));
}

/**
 * [hwpx-cowork 2026-12-01] 대화 끝에 옮겨 붙이는 캐시 표지. 저장해 둔 대화(messages)는 바꾸지 않고 보낼 사본에만 붙인다(표지는 요청마다 4개까지 —
 * 시스템 지시 · 첫 사용자 글 · 대화 끝). 표지 자리까지의 글이 캐시에 쓰이고, 다음 요청은 그 앞부분을 캐시에서 읽는다(쓴 값의 1/20~1/10).
 * 이것이 없던 때에는 고정 머리말(약 1.7만 토큰)만 캐시되고 도구 결과·모델 차례가 쌓인 대화는 호출마다 통째로 다시 계산됐다 — 운영 실행 6건에서
 * 입력 480만 토큰 가운데 캐시에서 읽은 것이 91만뿐이었고, 대화 캐시가 있었다면 입력 쪽 비용이 약 1/4 이다(artifacts/mcp-token-perf-20261201/REPORT.md).
 * 캐시는 5분(요청을 시작한 때부터) 산다 — 한 번의 생성이 5분을 넘으면 다음 요청은 캐시를 못 읽고 그때까지의 대화를 다시 쓴다(그 뒤로는 다시 읽는다).
 */
export function withTailCache(messages) {
  if (messages.length < 2) return messages;
  // 가장 최근 사용자 차례 — 보통 맨 끝이고, 서버 도구 반복이 멈춘 차례(pause_turn)를 이어 보낼 때만 그 뒤에 모델 차례가 붙어 있다(2026-12-09).
  // 모델 차례의 블록(생각·서버 도구 결과)에는 표지를 붙이지 않는다
  const at = messages.findLastIndex((m) => m?.role === 'user');
  if (at < 1 || messages.slice(at + 1).some((m) => m?.role !== 'assistant')) return messages;
  const last = messages[at];
  if (!Array.isArray(last.content) || !last.content.length) return messages;
  const block = last.content[last.content.length - 1];
  if (!block || typeof block !== 'object' || !CACHEABLE.has(block.type) || block.cache_control) return messages;
  // 빈 글에는 표지를 붙일 수 없다
  if (block.type === 'text' && !String(block.text || '').trim()) return messages;
  if (block.type === 'tool_result' && (block.content == null || block.content === '' || (Array.isArray(block.content) && !block.content.length))) return messages;
  return [...messages.slice(0, at), { ...last, content: [...last.content.slice(0, -1), { ...block, cache_control: cached }] }, ...messages.slice(at + 1)];
}

export async function runMessagesAgent(ai, input, request, { signal, toolContext }) {
  const tools = (toolContext?.tools || []).map(t => ({ name: t.name, description: t.description || '', input_schema: t.parameters }));
  const messages = structuredClone(request.messages);
  let partialText = '', last = [];
  if (tools.length) { const first = messages[0].content; first[first.length - 1] = { ...first.at(-1), cache_control: cached }; }
  const body = { ...request, ...(tools.length ? { tools, system: [{ type: 'text', text: request.system, cache_control: cached }] } : {}) };
  const { betas = [], ...nativeBody } = body;
  // SDK의 암묵적 10분 deadline도 두지 않는다. native Messages 형식과 beta 헤더는 그대로 유지한다.
  const headers = { ...(ai.anthropicHeaders?.() ?? { 'x-api-key': ai.key, 'anthropic-version': '2023-06-01' }), ...(betas.length ? { 'anthropic-beta': betas.join(',') } : {}) };
  const url = `${ai.baseUrl || 'https://api.anthropic.com'}/v1/messages?beta=true`;
  // 스트리밍으로 받는 길(server/ai.js _messagesRequest)이 있으면 그것으로 — 없으면(시험용 가짜 AI 등) 예전처럼 한 번에 받는다.
  // legacy = 예전 꼴(비스트리밍·예전 응답 한도)로 보내는가, tailCache = 대화 끝 캐시 표지를 붙이는가 — 둘 다 받지 않는 서버를 만나면 이 실행에서 끈다(send)
  let legacy = typeof ai._messagesRequest !== 'function'; let tailCache = tools.length > 0;
  let maxTokens = nativeBody.max_tokens; let answered = false; let sentTail = false;
  // [hwpx-cowork 2026-12-09] 웹 도구 단계(2 동적판·1 기본판·0 없음) — MCP 도구가 있는 실행에만 싣는다. 도구 정의 뒤에 붙여 캐시 앞부분(도구·시스템 지시)은 차례마다 같다
  const webTop = tools.length ? (dynamicWebModel(nativeBody.model) ? 2 : 1) : 0;
  let web = webTop;
  const once = (sig) => {
    const sending = tailCache ? withTailCache(messages) : messages;
    sentTail = sending !== messages;
    const sendTools = web ? [...tools, ...webToolsAt(web)] : tools;
    return (legacy ? ai._jsonRequest : ai._messagesRequest).call(ai, url, { ...nativeBody, ...(sendTools.length ? { tools: sendTools } : {}), max_tokens: maxTokens, messages: sending }, headers, sig);
  };
  // 모델 차례를 대화에 잇는다 — 바로 앞이 멈춘 차례(pause_turn)를 되돌린 모델 차례면 그 차례에 이어 붙인다(같은 모델 차례의 뒷부분이다)
  const pushAssistant = (content) => {
    const prev = messages[messages.length - 1];
    if (prev?.role === 'assistant' && Array.isArray(prev.content)) prev.content.push(...content);
    else messages.push({ role: 'assistant', content: [...content] });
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
          //  ①-2 [2026-12-09] 첫 요청이면 웹 도구를 한 단계씩 낮춘다(동적판 → 기본판 → 없음) — 그 판을 모르는 모델·게이트웨이, 조직에서 웹 도구를 끈 키.
          //      첫 요청에서만: 대화에 생각 블록이 쌓인 뒤 도구 목록을 바꾸면 그 블록이 무효가 되어 거절된다
          if (rejected && !answered && web > 0) { web -= 1; continue; }
          //  ② 첫 요청이면(스트리밍이나 큰 응답 한도를 받지 않는 것) 비스트리밍·예전 한도로 다시 보내고 그 꼴로 이어 간다 —
          //     거절 까닭이 웹 도구가 아니었을 수 있으므로 웹 도구는 기본판으로 되살려 그 꼴에서 다시 한 번 낮춰 본다(2026-12-09)
          if (rejected && !answered && typeof ai._jsonRequest === 'function' && (!legacy || Number(maxTokens) > LEGACY_MAX_TOKENS)) {
            legacy = true; maxTokens = Math.min(Number(maxTokens) || LEGACY_MAX_TOKENS, LEGACY_MAX_TOKENS);
            web = Math.min(webTop, 1);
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
      const turnUsage = { input: res.usage?.input_tokens, output: res.usage?.output_tokens, cacheRead: res.usage?.cache_read_input_tokens, cacheWrite: res.usage?.cache_creation_input_tokens };
      // [hwpx-cowork 2026-12-09] 서버 도구(웹 검색·읽기) 반복이 한도(요청당 기본 10번)에 닿아 멈춘 차례 — 받은 블록을 그대로 모델 차례로 되돌려 다시 보내면
      // 서버가 멈춘 곳부터 잇는다. '계속하라'는 사용자 글을 덧붙이지 않는다(API 가 끝의 server_tool_use 를 보고 스스로 잇는다).
      // 서버 도구 반복 안에서는 우리 도구(tool_use)를 부를 수 없어(부르면 stop_reason 이 tool_use) 멈춘 차례에는 답할 호출이 없다 — 있으면 보통 차례처럼 처리한다
      if (res.stop_reason === 'pause_turn' && !cutInput && !content.some(b => b.type === 'tool_use')) {
        partialText += content.filter(b => b.type === 'text').map(b => b.text).join('');
        pushAssistant(content);
        return { calls: [], more: true, text: '', usage: turnUsage, model: res.model, ...webUse(res.usage) };
      }
      if (res.stop_reason === 'max_tokens' || cutInput) {
        const text = content.filter(b => b.type === 'text').map(b => b.text).join('');
        if (res.stop_reason === 'max_tokens') partialText += text;
        // 답할 id 가 없는 도구 호출 조각은 버린다(tool_result 짝 없는 tool_use 는 다음 요청을 거절당한다). 결과 없이 끊긴 서버 도구 호출도 뺀다(2026-12-09)
        content = withoutOrphanServerCalls(content.filter(b => b.type !== 'tool_use' || (typeof b.id === 'string' && b.id)));
        const cut = content.filter(b => b.type === 'tool_use');
        if (cut.length) {
          // [hwpx-cowork 2026-11-30] 끊긴 차례는 생각·글 블록째 assistant 자리로 되돌리고(생각 블록은 바꾸지 않는다) 끊긴 호출마다 실행하지 않았다는 오류 결과로 답한다.
          // 끊긴 응답을 글로 바꿔 사용자 글에 붙이면 생각 블록 signature 가 평문으로 들어가 refusal(reasoning_extraction)이 된다(api-tool-loop.js TRUNCATED_CALL).
          pushAssistant(content.map(b => b.type === 'tool_use' && (!b.input || typeof b.input !== 'object' || Array.isArray(b.input)) ? { ...b, input: {} } : b));
          messages.push({ role: 'user', content: cut.map(b => ({ type: 'tool_result', tool_use_id: b.id, content: [{ type: 'text', text: TRUNCATED_CALL }], is_error: true })) });
        } else {
          pushAssistant(content);
          messages.push({ role: 'user', content: [{ type: 'text', text: V2_CONTINUE }] });
        }
        return { calls: [], more: true, text: '', usage: turnUsage, model: res.model, ...webUse(res.usage) };
      }
      const calls = content.filter(b => b.type === 'tool_use');
      // 생각(thinking)·글·도구 호출 블록을 그대로 되돌린다(생각 블록은 바꾸면 안 된다). 서버 도구 블록(웹 검색·읽기 호출과 결과·암호화된 내용)도 그대로(2026-12-09)
      if (calls.length) pushAssistant(content);
      last = content;
      return {
        calls: calls.map(b => ({ id: b.id, name: b.name, args: b.input ?? {} })),
        text: partialText + content.filter(b => b.type === 'text').map(b => b.text).join(''),
        usage: turnUsage, model: res.model, ...webUse(res.usage),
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
    // 도구 없이 끝난 차례(생각·글 블록 그대로)를 남기고 사용자 글 하나를 잇는다
    async nudge(text) {
      pushAssistant(last.length ? last : [{ type: 'text', text: '(응답 없음)' }]);
      messages.push({ role: 'user', content: [{ type: 'text', text }] });
      partialText = ''; last = [];
    },
    size: () => Buffer.byteLength(JSON.stringify(messages)),
  };
  return runToolLoop(ai, input, adapter, { signal, toolContext });
}
