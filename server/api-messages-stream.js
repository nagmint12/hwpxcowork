// Claude Messages API 스트리밍(SSE) 응답 → 비스트리밍 응답과 같은 메시지 객체(2026-12-01).
// 왜 스트리밍인가: 응답 한도(max_tokens)를 넉넉히 주려면 한 번의 생성이 몇 분씩 걸릴 수 있는데, 비스트리밍 요청은 생성이 끝날 때까지
// 응답 머리글조차 오지 않아 Node fetch 의 기본 대기 한도(머리글 5분)에 걸린다. 스트리밍은 머리글이 바로 오고 본문 조각이 계속 흐른다.
// 조각을 화면에 흘려보내지 않으므로 본문을 다 받은 뒤 한 번에 조립한다(server/ai.js _messagesRequest).
// 블록은 받은 그대로 되돌려야 한다(생각 블록의 signature·모르는 블록 종류 포함) — 조립은 공식 SDK 의 누적 규칙과 같다:
//   message_start → 틀, content_block_start → 블록, content_block_delta(text·input_json·thinking·signature·citations·compaction) → 블록에 누적,
//   message_delta → stop_reason 등 + usage 덮어쓰기(누적 값).
// 서버 도구(웹 검색·읽기, 2026-12-09): server_tool_use 는 빈 input 으로 시작해 input_json_delta 로 인수가 오고(도구 호출과 같이 조립),
//   결과 블록(web_search_tool_result·web_fetch_tool_result)은 content_block_start 에 통째로 온다 — 둘 다 받은 그대로 둔다(encrypted_content 포함).

/** SSE 글 → [{ event, data }] (data 줄 여럿은 줄바꿈으로 잇는다) */
export function sseEvents(text) {
  const out = [];
  for (const chunk of String(text ?? '').split(/\r?\n\r?\n/)) {
    let event = ''; const data = [];
    for (const line of chunk.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
    }
    if (event || data.length) out.push({ event, data: data.join('\n') });
  }
  return out;
}

const streamFault = (code, message) => Object.assign(new Error(message), { code });

/**
 * SSE 본문 글 → 메시지 객체({ id, model, role, content, stop_reason, stop_details?, usage … }).
 * 길이 한도로 끊겨 JSON 이 끝나지 않은 도구 호출 인수는 비스트리밍 응답과 같게 input: {} 로 두고, 그 블록의 id 를 숨은 속성 cutInputs 에 남긴다
 * (열거되지 않아 대화에 되돌릴 때 실리지 않는다).
 * 스트림 오류 이벤트·끝나지 않은 스트림은 던진다(code 'API_STREAM_ERROR'·'API_STREAM_INCOMPLETE', type = 제공자가 준 오류 종류 이름, detail = 제공자가 적은 글 그대로).
 */
export function messageFromSse(text) {
  let message = null; let stopped = false;
  const partial = new Map(); const cut = [];
  const closeInput = (index) => {
    if (!partial.has(index)) return;
    const raw = partial.get(index); partial.delete(index);
    const block = message.content[index];
    if (!block) return;
    if (!raw.trim()) { block.input = block.input ?? {}; return; }
    try { block.input = JSON.parse(raw); } catch { block.input = {}; if (typeof block.id === 'string') cut.push(block.id); }
  };
  for (const { event, data } of sseEvents(text)) {
    if (!data) continue;
    let ev;
    try { ev = JSON.parse(data); } catch { continue; }
    const type = ev?.type || event;
    if (type === 'error') {
      const kind = String(ev.error?.type || 'error').replace(/[^a-z_]/gi, '').slice(0, 40) || 'error';
      throw Object.assign(streamFault('API_STREAM_ERROR', `스트리밍 응답이 오류로 끝났습니다(${kind})`), { type: kind, detail: ev.error?.message });
    }
    if (type === 'message_start') {
      message = { ...ev.message, content: Array.isArray(ev.message?.content) ? [...ev.message.content] : [], usage: { ...(ev.message?.usage || {}) } };
      continue;
    }
    if (!message) continue;
    if (type === 'content_block_start') message.content[ev.index] = structuredClone(ev.content_block);
    else if (type === 'content_block_delta') {
      const block = message.content[ev.index]; const d = ev.delta || {};
      if (!block) continue;
      if (d.type === 'text_delta') block.text = (block.text || '') + (d.text || '');
      else if (d.type === 'input_json_delta') partial.set(ev.index, (partial.get(ev.index) || '') + (d.partial_json || ''));
      else if (d.type === 'thinking_delta') block.thinking = (block.thinking || '') + (d.thinking || '');
      else if (d.type === 'signature_delta') block.signature = d.signature;
      else if (d.type === 'citations_delta') { if (!Array.isArray(block.citations)) block.citations = []; block.citations.push(d.citation); }
      else if (d.type === 'compaction_delta') block.content = d.content;
    } else if (type === 'content_block_stop') closeInput(ev.index);
    else if (type === 'message_delta') {
      Object.assign(message, ev.delta || {});
      for (const [key, value] of Object.entries(ev.usage || {})) if (value != null) message.usage[key] = value;
      if (ev.context_management !== undefined) message.context_management = ev.context_management;
    } else if (type === 'message_stop') stopped = true;
  }
  if (!message || (!stopped && message.stop_reason == null)) throw streamFault('API_STREAM_INCOMPLETE', '스트리밍 응답이 끝나기 전에 끊겼습니다');
  for (const index of [...partial.keys()]) closeInput(index);   // 블록 닫기 이벤트 없이 끊긴 도구 호출
  message.content = message.content.filter((block) => block != null);
  // 서버 쪽 대체 실행(fallbacks — 요청 모델이 응답 도중 거절돼 다른 모델이 이어 쓴 차례): 스트리밍은 거절되기 전 조각을 content 에 그대로 두고 그 뒤에
  // fallback 블록을 둔다(비스트리밍은 그 조각을 통째로 뺀다). 마지막 fallback 블록 앞에서는 글(text)과 fallback 블록만 남긴다 — 그 앞의 생각·도구 호출은
  // 거절된 시도가 쓰다 만 것이라 실행하면 안 되고, 대화에 되돌리면 API 가 거절한다(fallback 블록은 제자리에 둬야 한다)
  const boundary = message.content.findLastIndex((block) => block.type === 'fallback');
  if (boundary > 0) message.content = message.content.filter((block, i) => i >= boundary || block.type === 'text' || block.type === 'fallback');
  const kept = new Set(message.content.map((block) => block.id).filter((id) => typeof id === 'string'));
  Object.defineProperty(message, 'cutInputs', { value: cut.filter((id) => kept.has(id)), enumerable: false });
  return message;
}

/**
 * [hwpx-cowork 2026-12-02] OpenAI Responses API 스트리밍(SSE) 본문 → 비스트리밍 응답과 같은 response 객체.
 * Claude 와 마찬가지로 64,000 토큰 긴 생성에서 5분 머리글 대기 한도에 걸리지 않게 스트리밍으로 받고 한 번에 조립한다.
 * response.completed / response.incomplete 가 오면 그 response 객체를 쓰고(출력 항목이 비었으면 누적 항목으로 보충),
 * error / response.failed 는 API_STREAM_ERROR, 완료 이벤트 없이 끊기면 API_STREAM_INCOMPLETE 를 던진다.
 */
export function responseFromSse(text) {
  let finalResponse = null; let baseResponse = null;
  const items = new Map();
  const ensureItem = (idx) => items.get(idx);
  for (const { event, data } of sseEvents(text)) {
    if (!data || data === '[DONE]') continue;
    let ev;
    try { ev = JSON.parse(data); } catch { continue; }
    const type = ev?.type || event;
    if (type === 'error' || type === 'response.failed') {
      const err = ev?.error || ev?.response?.error || ev;
      const kind = String(err?.code || err?.type || 'error').replace(/[^a-z0-9_]/gi, '').slice(0, 40) || 'error';
      throw Object.assign(streamFault('API_STREAM_ERROR', `스트리밍 응답이 오류로 끝났습니다(${kind})`), { type: kind, detail: err?.message });
    }
    if (type === 'response.created' || type === 'response.in_progress') {
      if (ev.response && typeof ev.response === 'object') baseResponse = structuredClone(ev.response);
    } else if (type === 'response.output_item.added' && Number.isInteger(ev.output_index) && ev.item) {
      items.set(ev.output_index, structuredClone(ev.item));
    } else if (type === 'response.content_part.added' && Number.isInteger(ev.output_index) && Number.isInteger(ev.content_index) && ev.part) {
      const item = ensureItem(ev.output_index);
      if (item) { if (!Array.isArray(item.content)) item.content = []; item.content[ev.content_index] = structuredClone(ev.part); }
    } else if (type === 'response.output_text.delta' && Number.isInteger(ev.output_index)) {
      const item = ensureItem(ev.output_index);
      if (item) {
        if (!Array.isArray(item.content)) item.content = [];
        const ci = Number.isInteger(ev.content_index) ? ev.content_index : 0;
        if (!item.content[ci]) item.content[ci] = { type: 'output_text', text: '' };
        item.content[ci].text = (item.content[ci].text || '') + (ev.delta || '');
      }
    } else if (type === 'response.output_text.done' && Number.isInteger(ev.output_index) && typeof ev.text === 'string') {
      const item = ensureItem(ev.output_index);
      if (item) {
        if (!Array.isArray(item.content)) item.content = [];
        const ci = Number.isInteger(ev.content_index) ? ev.content_index : 0;
        if (!item.content[ci]) item.content[ci] = { type: 'output_text', text: '' };
        item.content[ci].text = ev.text;
      }
    } else if (type === 'response.refusal.delta' && Number.isInteger(ev.output_index)) {
      const item = ensureItem(ev.output_index);
      if (item) {
        if (!Array.isArray(item.content)) item.content = [];
        const ci = Number.isInteger(ev.content_index) ? ev.content_index : 0;
        if (!item.content[ci]) item.content[ci] = { type: 'refusal', refusal: '' };
        item.content[ci].refusal = (item.content[ci].refusal || '') + (ev.delta || '');
      }
    } else if (type === 'response.function_call_arguments.delta' && Number.isInteger(ev.output_index)) {
      const item = ensureItem(ev.output_index);
      if (item) item.arguments = (item.arguments || '') + (ev.delta || '');
    } else if (type === 'response.function_call_arguments.done' && Number.isInteger(ev.output_index) && typeof ev.arguments === 'string') {
      const item = ensureItem(ev.output_index);
      if (item) item.arguments = ev.arguments;
    } else if (type === 'response.output_item.done' && Number.isInteger(ev.output_index) && ev.item) {
      items.set(ev.output_index, structuredClone(ev.item));
    } else if (type === 'response.completed' || type === 'response.incomplete') {
      finalResponse = ev.response && typeof ev.response === 'object' ? structuredClone(ev.response) : { ...(baseResponse || {}), status: type === 'response.completed' ? 'completed' : 'incomplete' };
    }
  }
  if (!finalResponse) throw streamFault('API_STREAM_INCOMPLETE', '스트리밍 응답이 끝나기 전에 끊겼습니다');
  if ((!Array.isArray(finalResponse.output) || !finalResponse.output.length) && items.size) {
    finalResponse.output = [...items.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  }
  return finalResponse;
}

/**
 * [hwpx-cowork 2026-12-02] Gemini streamGenerateContent(?alt=sse) 본문 → 비스트리밍 generateContent 와 같은 응답 객체.
 * thought · thoughtSignature · functionCall · inlineData 블록을 손실 없이 보존하고, 순수 인접 텍스트 조각만 합친다.
 */
export function geminiResponseFromSse(text) {
  let sawChunk = false;
  let modelVersion = null;
  let usageMetadata = null;
  let promptFeedback = null;
  let finishReason = null; let finishMessage = null;
  let role = 'model';
  // [2026-12-09] 웹 검색·URL 읽기의 근거 정보(후보 단위 — 대화에 되돌리지 않고 사용 수 셈·진단에만 쓴다)
  let groundingMetadata = null, urlContextMetadata = null;
  const parts = [];
  const plainText = (p) => p && typeof p === 'object' && typeof p.text === 'string' && !p.thoughtSignature && !p.functionCall && !p.inlineData && !p.executableCode && !p.codeExecutionResult && !p.toolCall && !p.toolResponse;
  for (const { data } of sseEvents(text)) {
    if (!data || data === '[DONE]') continue;
    let ev;
    try { ev = JSON.parse(data); } catch { continue; }
    if (ev?.error) {
      const kind = String(ev.error?.status || ev.error?.code || 'error').replace(/[^a-z0-9_]/gi, '').slice(0, 40) || 'error';
      throw Object.assign(streamFault('API_STREAM_ERROR', `스트리밍 응답이 오류로 끝났습니다(${kind})`), { type: kind, detail: ev.error?.message });
    }
    sawChunk = true;
    if (typeof ev.modelVersion === 'string' && ev.modelVersion) modelVersion = ev.modelVersion;
    if (ev.usageMetadata && typeof ev.usageMetadata === 'object') usageMetadata = { ...(usageMetadata || {}), ...ev.usageMetadata };
    if (ev.promptFeedback && typeof ev.promptFeedback === 'object') promptFeedback = ev.promptFeedback;
    const cand = ev.candidates?.[0];
    if (!cand) continue;
    if (cand.content?.role) role = cand.content.role;
    if (cand.finishReason) finishReason = cand.finishReason;
    if (typeof cand.finishMessage === 'string') finishMessage = cand.finishMessage;   // 멈춘 까닭을 회사가 적은 글(2026-12-29 — 실패 글의 원문)
    if (cand.groundingMetadata && typeof cand.groundingMetadata === 'object') groundingMetadata = structuredClone(cand.groundingMetadata);
    if (cand.urlContextMetadata && typeof cand.urlContextMetadata === 'object') urlContextMetadata = structuredClone(cand.urlContextMetadata);
    for (const part of cand.content?.parts || []) {
      if (!part || typeof part !== 'object') continue;
      const prev = parts[parts.length - 1];
      if (plainText(prev) && plainText(part) && Boolean(prev.thought) === Boolean(part.thought)) {
        prev.text += part.text;
      } else {
        parts.push(structuredClone(part));
      }
    }
  }
  if (!sawChunk || (!finishReason && !promptFeedback?.blockReason)) {
    throw streamFault('API_STREAM_INCOMPLETE', '스트리밍 응답이 끝나기 전에 끊겼습니다');
  }
  const out = {};
  if (modelVersion) out.modelVersion = modelVersion;
  if (usageMetadata) out.usageMetadata = usageMetadata;
  if (promptFeedback) out.promptFeedback = promptFeedback;
  if (parts.length || finishReason) out.candidates = [{ ...(finishReason ? { finishReason } : {}), ...(finishMessage ? { finishMessage } : {}), content: { role, parts }, ...(groundingMetadata ? { groundingMetadata } : {}), ...(urlContextMetadata ? { urlContextMetadata } : {}) }];
  return out;
}
