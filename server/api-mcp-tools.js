// API 모델에도 MCP v3 도구를 그대로 준다(범위 = server/tool-profiles.js 의 api 프로필 — read·ask·edit·finish + 그림·스킬 파일). 문서·요청·시도는 실행기가 고정하며 파일 바이트는 모델을 거치지 않는다.
// MCP 도구 정의(zod → JSON Schema)가 단일 출처 — 여기서는 고정할 값만 떼고 { name, description, parameters } 로 넘기며, 제공자 꼴은 각 어댑터가 씌운다.
// 2026-12-03: MCP 는 v3 하나다 — 예전 연결의 api 프로필(propose_*·read_document 등 26개)·내용·형식 실험 프로필·영수증 줄이기(lean)는 지웠다
import { MCP_SURFACE, TOOL_PROFILES, isWriteTool } from './tool-profiles.js';
import { compactToolSchema } from './tool-schema.js';

const BOUND = ['doc_id', 'request_id', 'expected_attempt', 'image_base64'];
const fault = (code, message) => Object.assign(new Error(message), { code });
// 도구 결과가 이 오류면 모델에 되돌리지 않고 실행을 멈춘다(취소·다시 요청·선점 잃음). 그 밖의 오류 글(틀린 find 등)은 모델이 보고 고친다
const STOP_CODES = new Set(['ATTEMPT_CHANGED', 'REQUEST_CLOSED', 'CLAIMED', 'CLAIM_REQUIRED', 'NOT_OWNER']);
const errorCode = result => /오류\(([A-Z_]+)\)/.exec((result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n'))?.[1];
const canonical = value => value && typeof value === 'object' ? Array.isArray(value) ? value.map(canonical) : Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;

// 끝내는 도구: edit 의 done(공유 요약) 또는 finish — 그 호출 뒤 요청이 완료·실패로 닫혔으면 실행이 끝난다(api-tool-loop)
const finishing = (name, args) => name === 'finish' || (name === 'edit' && args?.done != null && String(args.done).trim() !== '' && args.dry_run !== true);
const jsonOf = result => { try { return JSON.parse((result.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n')); } catch { return null; } };

/**
 * 실행기는 api 프로필(TOOL_PROFILES.api)을 native 도구로 전달한다. 문서·요청·시도 바인딩을 맡는다.
 * 결과는 서버가 edit 에서 바로 제안·메모로 저장하고 모델이 edit 의 done·finish 로 요청을 끝낸다 — 그 호출 뒤 requestStatus()(요청 상태만 — { status })가
 * 완료·실패면 finished 에 적는다(api-tool-loop 가 멈춘다). 같은 쓰기(첨부 꺼내기 등)를 같은 실행에서 다시 부르면 처음 영수증을 돌려준다
 */
export async function createApiToolContext({ listTools, callTool, assertCurrent, uploadFile, docId, requestId, attempt, requestStatus = null, touch = null, extraTools = [] }) {
  if (typeof requestStatus !== 'function') throw fault('API_TOOL_UNSUPPORTED', 'MCP v3 도구 연결에는 요청 상태 확인(requestStatus)이 필요합니다.');
  // extraTools = 그 연결에만 있는 도구를 더 넘길 때(office 종류별 MCP 의 create_file — 2026-12-03, server/worker.js officeApiTools). HWPX 연결은 그대로
  const allowed = new Set([...TOOL_PROFILES.api, ...extraTools]);
  const page = await listTools(), selected = (page.tools || page).filter(t => allowed.has(t.name));
  const tools = selected.map(t => {
    // 모델에 주는 스키마는 'null 허용' 가지·값 범위를 뺀다(server/tool-schema.js — 받는 쪽 zod 검사는 그대로, 라운드마다 다시 보내는 글자 수를 줄인다)
    const parameters = compactToolSchema(structuredClone(t.inputSchema || {}));
    parameters.type = 'object'; parameters.properties ||= {};
    for (const key of BOUND) delete parameters.properties[key];
    parameters.required = (parameters.required || []).filter(k => !BOUND.includes(k));
    parameters.additionalProperties = false;
    return { name: t.name, description: t.description || '', parameters };
  });
  const names = new Set(tools.map(t => t.name)); const receipts = new Map(); const savedFiles = []; let finished = null;
  return {
    tools,
    /** 연결 종류 — 언제나 'v3'(어댑터·반복문이 지침·끝 판정을 이것으로 고른다) */
    surface: MCP_SURFACE,
    get savedFiles() { return savedFiles; },
    /** 모델의 edit(done)·finish 로 요청이 닫혔으면 { status: 'done'|'failed', tool } (ask 로 질문하면 'awaiting_answer') */
    get finished() { return finished; },
    // [hwpx-cowork 2026-12-01] 긴 생성 도중의 요청 상태 확인(준 실행만 — 서버 AI: server/api-service-tools.js). 요청이 끝났거나 취소·다시 요청·선점 바뀜이면 던진다.
    // 어댑터(server/api-messages-agent.js)가 받던 응답을 끊는 데 쓴다. 개인 API 실행기는 제 타이머로 선점을 잇고 끊으므로(server/worker.js) 주지 않는다
    ...(typeof touch === 'function' ? { touch: async () => { if (!finished) await touch(); } } : {}),
    async call(name, args, signal) {
      signal?.throwIfAborted();
      if (!names.has(name) || !args || typeof args !== 'object' || Array.isArray(args)) throw fault('API_TOOL_SCOPE', '허용하지 않은 API 도구입니다.');
      for (const [key, value] of [['doc_id', docId], ['request_id', requestId], ['expected_attempt', attempt]]) {
        if (args[key] != null && String(args[key]) !== String(value)) throw fault('API_TOOL_SCOPE', '다른 문서·요청에는 API 도구를 사용할 수 없습니다.');
      }
      if ('image_base64' in args) throw fault('API_TOOL_SCOPE', '인코딩 문자열 대신 실제 파일이나 차트 자료를 전달하세요.');
      if (finished) throw fault('REQUEST_CLOSED', '이 요청은 이미 끝났습니다.');
      await assertCurrent(signal);
      signal?.throwIfAborted();
      // 같은 실행 안에서 같은 쓰기를 다시 부르면(모델의 재시도 등) 처음 영수증을 돌려준다 — 첨부가 두 번 생기지 않게
      const write = isWriteTool(name), key = JSON.stringify([name, canonical(args)]);
      if (write && receipts.has(key)) return receipts.get(key);
      const tool = selected.find(t => t.name === name);
      const bound = { ...args, doc_id: docId };
      if (tool.inputSchema?.properties?.request_id) bound.request_id = requestId;
      if (tool.inputSchema?.properties?.expected_attempt) bound.expected_attempt = attempt;
      const result = await callTool(name, bound, signal);
      if (name === 'ask' && !result.isError && jsonOf(result)?.status === 'awaiting_answer') {
        finished = { status: 'awaiting_answer', tool: name };
      }
      // 멈춤: 오류 글(isError)은 아래 공통 검사, edit 의 영수증 stopped(저장 중 취소·다시 요청·선점 바뀜 — server/mcp2/service.js agentEdit)는 여기서
      const stopped = name === 'edit' && !result.isError ? jsonOf(result)?.stopped : null;
      if (stopped && STOP_CODES.has(stopped)) throw fault(stopped, '요청이 취소·다시 요청되었거나 선점이 바뀌었습니다.');
      if (!result.isError && finishing(name, args)) {
        // 끝내는 호출 뒤에는 요청 상태를 직접 본다(영수증 꼴에 기대지 않는다): 완료·실패 = 끝, 취소 = 멈춤, 처리 중 = 완료가 막힘(영수증의 complete_note 를 모델이 보고 고친다)
        const state = await requestStatus(signal);
        if (state?.status === 'done' || state?.status === 'failed') finished = { status: state.status, tool: name };
        else if (state?.status === 'cancelled') throw fault('REQUEST_CLOSED', '요청이 취소되었습니다.');
      }
      if (result.isError && STOP_CODES.has(errorCode(result))) throw fault(errorCode(result), '요청이 취소·다시 요청되었거나 선점이 바뀌었습니다.');
      if (write && !result.isError) receipts.set(key, result);
      return result;
    },
    async saveFile(file, signal) {
      signal?.throwIfAborted(); await assertCurrent(signal); signal?.throwIfAborted();
      const saved = await uploadFile(file, signal);
      if (saved?.aid) savedFiles.push({ aid: saved.aid, name: saved.name || file.name });
      return saved;
    },
  };
}

/** MCP 결과 → OpenAI Responses function_call_output */
export function mcpOutput(result) {
  const content = (result.content || []).flatMap(c => c.type === 'text' ? [{ type: 'input_text', text: c.text }]
    : c.type === 'image' ? [{ type: 'input_image', image_url: `data:${c.mimeType};base64,${c.data}` }]
      : c.type === 'resource_link' ? [{ type: 'input_text', text: JSON.stringify({ name: c.name, uri: c.uri }) }] : []);
  return content.some(c => c.type === 'input_image') ? content : content.map(c => c.text).join('\n');
}

/** MCP 결과 → Claude tool_result content(그림은 Claude 가 받는 PNG·JPEG·GIF·WebP 만 — read_attachment 가 BMP 를 PNG 로 바꿔 준다) */
export function mcpClaudeContent(result) {
  const content = (result.content || []).flatMap(c => c.type === 'text' ? [{ type: 'text', text: c.text }]
    : c.type === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(c.mimeType || '') ? [{ type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } }]
      : c.type === 'resource_link' ? [{ type: 'text', text: JSON.stringify({ name: c.name, uri: c.uri }) }] : []);
  return content.length ? content : [{ type: 'text', text: '(빈 결과)' }];
}
