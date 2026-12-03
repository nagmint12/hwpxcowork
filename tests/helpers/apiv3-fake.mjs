// API 실행기 시험 받침(2026-12-03 — MCP 는 v3 하나): 가짜 fetch 가 돌려줄 제공자별 한 차례 응답과, 보낸 요청에서 도구 결과·첫 입력 꺼내기.
// 모델은 v3 작업 도구(read·ask·edit·finish·preview_figure·export_figure·read_skill_resource·export_skill_resource)를 부른다. 유료 API 는 부르지 않는다.
// 응답은 JSON 으로 준다 — 서버의 스트리밍 요청(_sseRequest)은 JSON 응답(content-type application/json)도 그대로 읽는다.

export const jsonResponse = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });

/** calls = [[name, args, id?]…] — id 를 주지 않으면 차례로 c1, c2 … */
const norm = (calls) => calls.map(([name, args, id], i) => ({ name, args: args ?? {}, id: id ?? `c${i + 1}` }));

/** OpenAI Responses 한 차례(도구 호출 또는 글) */
export function openaiTurn(calls = [], { usage = { input_tokens: 1, output_tokens: 1 }, model, text, status = 'completed', extra = [] } = {}) {
  const output = [...extra, ...norm(calls).map((c) => ({ type: 'function_call', call_id: c.id, name: c.name, arguments: typeof c.args === 'string' ? c.args : JSON.stringify(c.args) }))];
  if (text != null) output.push({ type: 'message', content: [{ type: 'output_text', text }] });
  return { status, output, usage, ...(model ? { model } : {}) };
}

/** Claude Messages 한 차례 */
export function anthropicTurn(calls = [], { usage = { input_tokens: 1, output_tokens: 1 }, model = 'claude-fake', text, id = 'msg_fake' } = {}) {
  const content = [...(text != null ? [{ type: 'text', text }] : []), ...norm(calls).map((c) => ({ type: 'tool_use', id: `toolu_${c.id}`, name: c.name, input: c.args }))];
  return { id, type: 'message', role: 'assistant', model, stop_reason: calls.length ? 'tool_use' : 'end_turn', content, usage };
}

/** Gemini generateContent 한 차례 */
export function geminiTurn(calls = [], { usage = { promptTokenCount: 1, candidatesTokenCount: 1 }, model, text } = {}) {
  const parts = [...(text != null ? [{ text }] : []), ...norm(calls).map((c) => ({ functionCall: { id: c.id, name: c.name, args: c.args } }))];
  return { candidates: [{ finishReason: 'STOP', content: { role: 'model', parts } }], usageMetadata: usage, ...(model ? { modelVersion: model } : {}) };
}

/** 제공자 이름으로 고른 한 차례. usage 는 { input, output } 으로 주면 제공자 꼴로 바꾼다 */
export function turn(provider, calls = [], { usage, ...rest } = {}) {
  const u = usage ? { input: usage.input ?? 0, output: usage.output ?? 0 } : null;
  if (provider === 'openai') return openaiTurn(calls, { ...rest, ...(u ? { usage: { input_tokens: u.input, output_tokens: u.output } } : {}) });
  if (provider === 'gemini') return geminiTurn(calls, { ...rest, ...(u ? { usage: { promptTokenCount: u.input, candidatesTokenCount: u.output } } : {}) });
  return anthropicTurn(calls, { ...rest, ...(u ? { usage: { input_tokens: u.input, output_tokens: u.output } } : {}) });
}

/** 보낸 요청 본문의 도구 결과(앞 차례들 모두) → [{ id, name?, text }] */
export function toolOutputs(provider, body) {
  if (provider === 'openai') return (body.input || []).filter((i) => i.type === 'function_call_output')
    .map((i) => ({ id: i.call_id, text: typeof i.output === 'string' ? i.output : (i.output || []).map((c) => c.text || '').join('\n') }));
  if (provider === 'gemini') return (body.contents || []).flatMap((c) => c.parts || []).filter((p) => p.functionResponse)
    .map((p) => ({ id: p.functionResponse.id, name: p.functionResponse.name, text: String(p.functionResponse.response?.result ?? p.functionResponse.response?.error ?? '') }));
  return (body.messages || []).flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === 'tool_result')
    .map((b) => ({ id: String(b.tool_use_id).replace(/^toolu_/, ''), text: (Array.isArray(b.content) ? b.content : [{ text: b.content }]).map((c) => c.text || '').join('\n'), isError: !!b.is_error }));
}

/** 첫 사용자 입력의 글(요청 내용 — brief 와 문맥) */
export function firstUserText(provider, body) {
  if (provider === 'openai') { const m = (body.input || []).find((x) => x.role === 'user'); return (Array.isArray(m?.content) ? m.content : [{ text: m?.content }]).map((c) => c.text || '').join('\n'); }
  if (provider === 'gemini') return (body.contents?.[0]?.parts || []).map((p) => p.text || '').join('\n');
  const m = body.messages?.[0]; return (Array.isArray(m?.content) ? m.content : [{ text: m?.content }]).map((c) => c.text || '').join('\n');
}

/** 시스템 지시 글 */
export function systemText(provider, body) {
  if (provider === 'openai') return String(body.instructions || '');
  if (provider === 'gemini') return (body.systemInstruction?.parts || []).map((p) => p.text || '').join('\n');
  return Array.isArray(body.system) ? body.system.map((b) => b.text || '').join('\n') : String(body.system || '');
}

/** 보낸 도구 정의 이름들 */
export function toolNames(provider, body) {
  if (provider === 'openai') return (body.tools || []).filter((t) => t.type === 'function').map((t) => t.name);
  if (provider === 'gemini') return (body.tools || []).flatMap((t) => t.functionDeclarations || []).map((t) => t.name);
  return (body.tools || []).map((t) => t.name);
}

/** runV2 의 첫 입력(요청 내용 — task 응답·REST …/brief 와 같은 꼴)의 가짜 */
export const fakeBrief = (extra = {}) => ({ surface: 'v3', doc_id: 'doc', request_id: 1, attempt: 1, status: 'working', kind: 'instruct', instruction: '검토해 줘', target: { ref: 's0/p0' }, ...extra });

/**
 * MCP v3 도구 연결 흉내(createApiToolContext 대신 — 서버 없이 어댑터·runV2 만 볼 때). finish 나 done 이 있는 edit 를 부르면 요청이 끝난 것으로.
 * onCall(name, args) → MCP 결과(없으면 '{}' 글 하나). calls 에 부른 차례가 쌓인다
 */
export function fakeToolContext(names = ['read', 'edit', 'finish'], onCall = null) {
  const calls = [];
  const context = { surface: 'v3', finished: null, calls, tools: names.map((name) => ({ name, description: '', parameters: { type: 'object', properties: {} } })),
    async call(name, args) {
      calls.push([name, args]);
      const out = (onCall && await onCall(name, args)) || { content: [{ type: 'text', text: '{}' }] };
      if (name === 'finish' || (name === 'edit' && args?.done)) context.finished = { status: 'done', tool: name };
      return out;
    } };
  return context;
}

/** 도구 결과 글에서 JSON 하나 꺼내기(edit 영수증 등) — JSON 이 아니면 null */
export const parseOut = (text) => { try { return JSON.parse(text); } catch { return null; } };
