// Gemini generateContent 어댑터: functionCall → MCP v3 → functionResponse. 최종 JSON 은 없다 — 모델이 edit(done)·finish 로 요청을 끝낸다.
// Gemini 함수 선언은 JSON Schema 의 일부만 받으므로 투영 때 다듬는다(값 범위·패턴 빼기, oneOf → anyOf, const → enum).
// 구조화 출력이 없으므로(server/ai.js runV2) 400 은 곧 도구 거절이다. 도구 규칙은 시스템 지시에 이미 있다.
// 2026-12-03: MCP 는 v3 하나 — 예전 연결의 구조화 출력(responseJsonSchema)·도구 규칙(toolRules)·JSON 이어쓰기 길은 지웠다
// 2026-12-09: 웹 검색(googleSearch)·URL 읽기(urlContext)를 함수 선언과 함께 늘 싣는다(사용자 결정 — 모든 AI 길이 웹을 찾아 쓴다).
//   기본 제공 도구와 함수 호출을 함께 쓰려면 toolConfig.includeServerSideToolInvocations 가 있어야 하고, 이 꼴에서는 함수 호출 방식 AUTO 를 받지 않는다(기본 VALIDATED).
//   응답의 서버 쪽 도구 부분(toolCall·toolResponse — thoughtSignature 포함)은 받은 그대로 model 차례로 되돌린다(Gemini API 문서 'Tool combination', 2026-12-09 확인).
import { runToolLoop, fail, responseFailure, V2_CONTINUE, TRUNCATED_CALL, LEGACY_MAX_TOKENS, STOP_CODES } from './api-tool-loop.js';
import { errorSource, keepFirst } from './provider-error.js';
import { withoutBounds } from './format-schema.js';

const TOUCH_MS = 20000;
/** [2026-12-09] 함수 선언 뒤에 붙이는 기본 제공 웹 도구 — tools[0] 은 늘 함수 선언 묶음이다 */
const WEB_TOOLS = Object.freeze([{ googleSearch: {} }, { urlContext: {} }]);
/** [2026-12-09] 응답 하나의 웹 도구 사용 수 — 진단 기록(model.turn)에만 싣는다(사용량 칸 server/edit-usage.js 에는 아직 칸이 없다) */
function webUse(candidate) {
  const calls = (candidate?.content?.parts || []).filter(p => p?.toolCall).map(p => String(p.toolCall.toolType || ''));
  const search = calls.filter(t => /SEARCH/i.test(t)).length || (Array.isArray(candidate?.groundingMetadata?.webSearchQueries) ? candidate.groundingMetadata.webSearchQueries.length : 0);
  const fetch = calls.filter(t => /URL/i.test(t)).length || (Array.isArray(candidate?.urlContextMetadata?.urlMetadata) ? candidate.urlContextMetadata.urlMetadata.length : 0);
  return search || fetch ? { web: { ...(search ? { search } : {}), ...(fetch ? { fetch } : {}) } } : {};
}

function geminiSchema(node) {
  if (Array.isArray(node)) return node.map(geminiSchema);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === '$schema') continue;
    if (key === 'oneOf') out.anyOf = geminiSchema(value);
    else if (key === 'const') out.enum = [value];
    else if (key === 'properties') out.properties = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, geminiSchema(item)]));
    else out[key] = geminiSchema(value);
  }
  return out;
}

export async function runGeminiAgent(ai, input, request, { signal, toolContext }) {
  const declarations = (toolContext?.tools || []).map(t => ({ name: t.name, description: t.description || '', parametersJsonSchema: withoutBounds(geminiSchema(t.parameters)) }));
  const contents = structuredClone(request.contents);
  const url = `${ai.baseUrl}/models/${encodeURIComponent(request.model)}:generateContent`;
  const headers = ai._authHeaders({ 'x-goog-api-key': ai.key });
  const generation = { ...request.generationConfig };
  // [hwpx-cowork 2026-12-02] Claude 어댑터와 동일하게 스트리밍(_geminiStreamRequest) + 64K + thinkingConfig + 400/404 폴백 + toolContext.touch() 선점 감시.
  let partialText = '', last = [];
  let legacy = typeof ai._geminiStreamRequest !== 'function';
  let maxTokens = generation.maxOutputTokens;
  let useThinking = !!generation.thinkingConfig;
  let answered = false;
  // [2026-12-09] 웹 도구를 싣는가 — 함수 선언이 있는 실행에만. 첫 요청이 거절되면 빼 보고, 다른 꼴로 물러날 때마다 되살려 다시 본다(send)
  const webTop = declarations.length > 0; let web = webTop;
  const generationConfig = () => {
    const cfg = { ...generation };
    if (maxTokens != null) cfg.maxOutputTokens = maxTokens;
    if (!useThinking) delete cfg.thinkingConfig;
    return cfg;
  };
  const body = () => ({
    systemInstruction: { parts: [{ text: request.system }] },
    contents,
    ...(declarations.length ? (web
      ? { tools: [{ functionDeclarations: declarations }, ...WEB_TOOLS.map(t => ({ ...t }))], toolConfig: { includeServerSideToolInvocations: true } }
      : { tools: [{ functionDeclarations: declarations }], toolConfig: { functionCallingConfig: { mode: 'AUTO' } } }) : {}),
    generationConfig: generationConfig(),
  });
  const once = (sig) => (legacy ? ai._jsonRequest : ai._geminiStreamRequest).call(ai, url, body(), headers, sig);
  const guarded = async (outer) => {
    if (typeof toolContext?.touch !== 'function') return once(outer);
    const stop = new AbortController(); let stopped = null;
    const timer = setInterval(() => {
      Promise.resolve().then(() => toolContext.touch()).catch((e) => { if (!stopped && STOP_CODES.includes(e?.code)) { stopped = e; stop.abort(); } });
    }, Number(toolContext.touchMs) > 0 ? Number(toolContext.touchMs) : TOUCH_MS);
    timer.unref?.();
    try { return await once(AbortSignal.any([outer, stop.signal])); }
    catch (e) { if (stopped) throw stopped; throw e; }
    finally { clearInterval(timer); }
  };
  const adapter = {
    async send(signal) {
      let res; let first = null;   // first = 이 차례의 맨 처음 거절(원문)
      for (;;) {
        try { res = await guarded(signal); break; } catch (e) {
          if (signal?.aborted) throw new Error(signal.reason?.name === 'TimeoutError' ? 'AI 응답 시간이 초과되었습니다' : 'AI 요청이 취소되었습니다');
          if (STOP_CODES.includes(e?.code)) throw e;
          const rejected = /HTTP 400/.test(e.message); first ??= e.source || null;
          const streamMissing = !legacy && /HTTP 404/.test(e.message);
          // ⓪ [2026-12-09] 기본 제공 웹 도구 + 함수 호출을 함께 받지 않는 모델(Gemini 3 이전 등)·게이트웨이 → 웹 도구를 빼고 다시(첫 요청에서만 — 대화가 쌓인 뒤 도구 목록을 바꾸지 않는다)
          if (rejected && !answered && web) { web = false; continue; }
          // ① thinkingConfig 미지원 모델·게이트웨이 → thinkingConfig 제거 후 재시도(웹 도구는 되살려 그 꼴에서 다시 본다)
          if (rejected && !answered && useThinking) { useThinking = false; web = webTop; continue; }
          // ② 스트리밍(:streamGenerateContent) 또는 64K 거절 → 비스트리밍(:generateContent)·16,000으로 폴백(웹 도구는 되살려 다시 본다)
          if ((rejected || streamMissing) && !answered && typeof ai._jsonRequest === 'function' && (!legacy || Number(maxTokens) > LEGACY_MAX_TOKENS)) {
            legacy = true; maxTokens = Math.min(Number(maxTokens) || LEGACY_MAX_TOKENS, LEGACY_MAX_TOKENS);
            web = webTop;
            continue;
          }
          // [2026-12-29] 종류 이름(실행기를 멈추는 것 — 남은 요청이 차례로 실패하지 않게)만 붙이고, 글과 원문은 회사가 보낸 그대로 둔다. 예전에는 '도구 규격 지원을 확인하세요' 로 바꿔 적어 까닭을 가렸다
          if (declarations.length && /HTTP (400|404|422)/.test(e.message)) e.code = 'API_TOOLS_UNAVAILABLE';
          throw keepFirst(e, first);
        }
      }
      answered = true;
      try {
      const candidate = res.candidates?.[0];
      if (!candidate || res.promptFeedback?.blockReason || (candidate.finishReason && !['STOP', 'MAX_TOKENS'].includes(candidate.finishReason))) {
        const blocked = res.promptFeedback?.blockReason; const source = errorSource({ who: 'Gemini API', type: blocked || candidate?.finishReason, message: blocked ? res.promptFeedback?.blockReasonMessage : candidate?.finishMessage });
        throw Object.assign(new Error(blocked ? `Gemini API가 요청을 막았습니다(${blocked})` : `Gemini API 응답이 끝나지 않았습니다(${candidate?.finishReason || '답 없음'})`), source ? { source } : {});
      }
      const parts = candidate.content?.parts || [];
      if (candidate.finishReason === 'MAX_TOKENS') {
        const text = parts.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('');
        partialText += text;
        const cut = parts.filter(p => p.functionCall && typeof p.functionCall.name === 'string' && p.functionCall.name);
        if (cut.length) {
          // [hwpx-cowork 2026-11-30] 끊긴 차례는 생각 서명(thoughtSignature)이 붙은 부분까지 model 자리로 그대로 되돌리고, 끊긴 호출마다 실행하지 않았다는 오류 결과로 답한다.
          // 끊긴 응답을 글로 바꿔 사용자 글에 붙이면 생각 서명이 평문으로 들어간다(api-tool-loop.js TRUNCATED_CALL). 이름 없는 호출 조각은 짝 지을 수 없어 뺀다.
          contents.push({ role: 'model', parts: parts.filter(p => !p.functionCall || cut.includes(p)) });
          contents.push({ role: 'user', parts: cut.map(p => ({ functionResponse: { name: p.functionCall.name, ...(p.functionCall.id ? { id: p.functionCall.id } : {}), response: { error: TRUNCATED_CALL } } })) });
        } else {
          contents.push({ role: 'model', parts });
          contents.push({ role: 'user', parts: [{ text: V2_CONTINUE }] });
        }
        return { calls: [], more: true, text: '', usage: { input: res.usageMetadata?.promptTokenCount, output: res.usageMetadata?.candidatesTokenCount, cacheRead: res.usageMetadata?.cachedContentTokenCount }, model: res.modelVersion || request.model, ...webUse(candidate) };
      }
      const calls = parts.filter(p => p.functionCall);
      // 생각 서명(thoughtSignature)이 붙은 부분까지 그대로 되돌린다. 서버 쪽 웹 도구 부분(toolCall·toolResponse)도 그대로(2026-12-09)
      if (calls.length) contents.push({ role: 'model', parts });
      last = parts;
      const text = parts.filter(p => !p.thought && typeof p.text === 'string').map(p => p.text).join('');
      const usage = res.usageMetadata || {};
      return {
        calls: calls.map(p => ({ id: p.functionCall.id ?? null, name: p.functionCall.name, args: p.functionCall.args ?? {} })),
        text: partialText + text,
        usage: { input: usage.promptTokenCount || 0, output: usage.candidatesTokenCount || 0, cacheRead: usage.cachedContentTokenCount }, model: res.modelVersion || request.model, ...webUse(candidate),
      };
      } catch (e) { throw responseFailure(e, { input: res.usageMetadata?.promptTokenCount, output: res.usageMetadata?.candidatesTokenCount, cacheRead: res.usageMetadata?.cachedContentTokenCount }, res.modelVersion || request.model); }
    },
    output: async executed => executed,
    failure: text => ({ isError: true, content: [{ type: 'text', text }] }),
    // 도구 없이 끝난 차례(생각 서명 포함 그대로)를 남기고 사용자 글 하나를 잇는다
    async nudge(text) {
      contents.push({ role: 'model', parts: last.length ? last : [{ text: '(응답 없음)' }] });
      contents.push({ role: 'user', parts: [{ text }] });
      partialText = ''; last = [];
    },
    // 결과 글은 functionResponse 로, 그림(read_attachment 등)은 같은 차례의 inlineData 로. 결과가 없는 차례(길이 한도 이어쓰기)는 빈 차례를 넣지 않는다
    async reply(results) {
      if (!results.length) return;
      const parts = [], images = [];
      for (const { call, output } of results) {
        const text = (output.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
        parts.push({ functionResponse: { name: call.name, ...(call.id ? { id: call.id } : {}), response: output.isError ? { error: text } : { result: text } } });
        for (const c of output.content || []) if (c.type === 'image' && /^image\/(png|jpeg|webp)$/.test(c.mimeType || '')) images.push({ inlineData: { mimeType: c.mimeType, data: c.data } });
      }
      contents.push({ role: 'user', parts: [...parts, ...images] });
    },
    size: () => Buffer.byteLength(JSON.stringify(contents)),
  };
  return runToolLoop(ai, input, adapter, { signal, toolContext });
}
