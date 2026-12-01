// Claude Messages API 스트리밍(SSE) 응답 → 비스트리밍 응답과 같은 메시지 객체(2026-12-01).
// 왜 스트리밍인가: 응답 한도(max_tokens)를 넉넉히 주려면 한 번의 생성이 몇 분씩 걸릴 수 있는데, 비스트리밍 요청은 생성이 끝날 때까지
// 응답 머리글조차 오지 않아 Node fetch 의 기본 대기 한도(머리글 5분)에 걸린다. 스트리밍은 머리글이 바로 오고 본문 조각이 계속 흐른다.
// 조각을 화면에 흘려보내지 않으므로 본문을 다 받은 뒤 한 번에 조립한다(server/ai.js _messagesRequest).
// 블록은 받은 그대로 되돌려야 한다(생각 블록의 signature·모르는 블록 종류 포함) — 조립은 공식 SDK 의 누적 규칙과 같다:
//   message_start → 틀, content_block_start → 블록, content_block_delta(text·input_json·thinking·signature·citations·compaction) → 블록에 누적,
//   message_delta → stop_reason 등 + usage 덮어쓰기(누적 값).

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
 * 스트림 오류 이벤트·끝나지 않은 스트림은 던진다(code 'API_STREAM_ERROR'·'API_STREAM_INCOMPLETE', type = 제공자가 준 오류 종류 이름).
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
      throw Object.assign(streamFault('API_STREAM_ERROR', `스트리밍 응답이 오류로 끝났습니다(${kind})`), { type: kind });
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
