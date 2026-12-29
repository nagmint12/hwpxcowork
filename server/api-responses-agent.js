import crypto from 'node:crypto';
import { validateImage } from './image-integrity.js';
import { imageInfo } from '../engine/picture.js';
import { mcpOutput } from './api-mcp-tools.js';
import { runToolLoop, fail, responseFailure, V2_CONTINUE, TRUNCATED_CALL, LEGACY_MAX_TOKENS, STOP_CODES } from './api-tool-loop.js';
import { errorSource, httpFailure, keepFirst } from './provider-error.js';

/** 파일 주고받기의 거절 → 상태와 회사가 보낸 원문(짐작한 까닭은 적지 않는다 — 2026-12-29) */
const fileFailure = async (ai, response, code, what) => { const e = httpFailure(ai.apiName || 'OpenAI API', response.status, await response.text().catch(() => ''), { secrets: [ai.key] }); return Object.assign(e, { code, message: `${what}(${e.message})` }); };

const MAX_BYTES = 10 * 1048576;
const TOUCH_MS = 20000;
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value);
// 대화에 되돌릴 항목. 웹 검색 호출(web_search_call — id·status·action)은 받은 그대로 되돌린다(store:false 에서도 Codex 처럼 접두어 있는 id 를 유지, 2026-12-09)
const replayItem = o => (o.type === 'image_generation_call' && o.id ? { type: o.type, id: o.id } : o);
/** [2026-12-09] 응답 하나의 웹 검색 호출 수 — 진단 기록(model.turn)에만 싣는다(사용량 칸 server/edit-usage.js 에는 아직 칸이 없다) */
const webUse = output => { const n = output.filter(o => o?.type === 'web_search_call').length; return n ? { web: { search: n } } : {}; };

/**
 * OpenAI Responses 어댑터: function calling + provider 생성 파일 회수(hosted 작업공간). BAZE도 같은 API 규격을 지원할 때 사용한다.
 * MCP v3: 도구 규칙은 시스템 지시(server/ai.js runV2)에 이미 있고 최종 JSON 형식이 없다. 만든 파일은 edit 의 figure op(attachment_id)로 넣게 알린다.
 * 2026-12-03: 예전 연결의 도구 규칙(toolRules)·최종 JSON 형식 재요청(repair)·단일 판단(singleTurn)·파일만 실행(fileOnly)은 지웠다
 */
export async function runResponsesAgent(ai, input, body, { signal, toolContext, allowHosted = true, imageGeneration = false }) {
  const tools = (toolContext?.tools || []).map(t => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters, strict: false }));
  // [hwpx-cowork 2026-12-09] 웹 검색(Responses 의 기본 제공 도구 {type:'web_search'} — 검색·페이지 열기·페이지 안 찾기)을 MCP 도구와 함께 늘 싣는다(사용자 결정).
  // 첫 요청이 거절되면(그 모델·추론 강도 minimal·게이트웨이가 받지 않음) 이 실행에서는 빼고 다시 보낸다(send). 결과 항목 web_search_call 은 그대로 되돌린다
  const webTop = tools.length > 0; let web = webTop;
  const hosted = allowHosted && ai.cfg.workspace === 'hosted';
  if (hosted) tools.push({ type: 'code_interpreter', container: { type: 'auto' } });
  if (imageGeneration) tools.push({ type: 'image_generation' });
  const messages = structuredClone(body.input), saved = new Set(), uploaded = new Set(), inputFiles = new Map();
  const fetchImpl = ai._fetch || fetch;
  let fresh = [], partialText = '', last = [];
  // [hwpx-cowork 2026-12-02] Claude 어댑터와 동일하게 스트리밍(_responsesRequest) + 64K + 400 폴백 + toolContext.touch() 선점 감시.
  let legacy = typeof ai._responsesRequest !== 'function';
  let maxTokens = body.max_output_tokens; let answered = false;
  const once = (sig) => {
    const sendTools = web ? [...tools, { type: 'web_search' }] : tools;
    return (legacy ? ai._jsonRequest : ai._responsesRequest).call(ai, `${ai.baseUrl}/responses`, {
      ...body, max_output_tokens: maxTokens,
      instructions: body.instructions, input: messages,
      // 한 응답에 도구 여럿(문단·표·그림을 한 번에) — 반복문이 받은 차례대로 하나씩 실행하고 결과를 모두 돌려준다(api-tool-loop).
      ...(sendTools.length ? { tools: sendTools, parallel_tool_calls: true, include: ['reasoning.encrypted_content'] } : {}),
    }, { Authorization: `Bearer ${ai.key}` }, sig);
  };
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
  // 원본 이미지/PDF를 API 작업공간에 파일로 올린다. 모델은 인코딩 문자열을 다시 작성하지 않는다.
  const upload = async (bytes, name, signal) => {
    const digest = crypto.createHash('sha256').update(bytes).digest('hex');
    if (inputFiles.has(digest)) return inputFiles.get(digest);
    const form = new FormData(); form.set('purpose', 'user_data'); form.set('file', new Blob([bytes]), name);
    const response = await fetchImpl(`${ai.baseUrl}/files`, { method: 'POST', body: form, headers: { Authorization: `Bearer ${ai.key}` }, redirect: 'error', signal });
    if (!response.ok) throw await fileFailure(ai, response, 'API_FILE_UPLOAD', 'API 작업공간에 원본 파일을 전달하지 못했습니다');
    const file = await response.json();
    if (!id(file.id)) throw fail('API_FILE_INVALID', 'API 원본 파일 참조가 올바르지 않습니다.');
    uploaded.add(file.id);
    inputFiles.set(digest, file.id);
    return file.id;
  };
  const adapter = {
    init: hosted ? async signal => {
      const fileIds = [];
      for (const a of input.attachments || []) if (a.base64) {
        const bytes = Buffer.from(a.base64, 'base64');
        if (!bytes.length || bytes.length > 32 * 1048576) throw fail('API_FILE_SIZE', 'API 원본 파일은 32MB 이하로 전달하세요.');
        // 그림은 실제 형식의 확장자로(BMP 는 보기용 PNG 로 바뀌어 온다)
        const ext = a.kind === 'image' ? imageInfo(bytes)?.ext : null;
        fileIds.push(await upload(bytes, ext ? `${String(a.name || 'input').replace(/.[A-Za-z0-9]{1,8}$/, '')}.${ext}` : a.name || (a.kind === 'pdf' ? 'input.pdf' : 'input.png'), signal));
      }
      if (fileIds.length) tools.find(t => t.type === 'code_interpreter').container.file_ids = fileIds;
    } : null,
    async send(signal) {
      fresh = [];
      let res; let first = null;   // first = 이 차례의 맨 처음 거절(원문)
      for (;;) {
        try { res = await guarded(signal); break; } catch (e) {
          if (signal?.aborted) throw new Error(signal.reason?.name === 'TimeoutError' ? 'AI 응답 시간이 초과되었습니다' : 'AI 요청이 취소되었습니다');
          if (STOP_CODES.includes(e?.code)) throw e;
          const rejected = /HTTP 400/.test(e.message); first ??= e.source || null;
          // [2026-12-09] 첫 요청이 거절되면 웹 검색을 먼저 빼 본다(모델·추론 강도 minimal·게이트웨이가 받지 않는 경우) — 대화가 쌓인 뒤에는 도구 목록을 바꾸지 않는다
          if (rejected && !answered && web) { web = false; continue; }
          // 비스트리밍·예전 한도로 물러날 때는 웹 검색을 되살려 그 꼴에서 다시 한 번 본다(거절 까닭이 웹 검색이 아니었을 수 있다)
          if (rejected && !answered && typeof ai._jsonRequest === 'function' && (!legacy || Number(maxTokens) > LEGACY_MAX_TOKENS)) {
            legacy = true; maxTokens = Math.min(Number(maxTokens) || LEGACY_MAX_TOKENS, LEGACY_MAX_TOKENS);
            web = webTop;
            continue;
          }
          // [2026-12-29] 종류 이름(실행기를 멈추는 것 — 남은 요청이 차례로 실패하지 않게)만 붙이고, 글과 원문은 회사가 보낸 그대로 둔다. 예전에는 '도구 규격 지원을 확인하세요' 로 바꿔 적어 까닭을 가렸다
          if (tools.length && /HTTP (400|404|422)/.test(e.message)) e.code = 'API_TOOLS_UNAVAILABLE';
          throw keepFirst(e, first);
        }
      }
      answered = true;
      try {
      const output = res.output || [];
      const continuation = res.status === 'incomplete' && res.incomplete_details?.reason === 'max_output_tokens';
      if (res.status && res.status !== 'completed' && !continuation) {
        const source = errorSource({ who: 'OpenAI API', type: res.error?.code, message: res.error?.message });
        throw Object.assign(fail('API_INCOMPLETE', `OpenAI API 응답이 끝나지 않았습니다(${[res.status, res.incomplete_details?.reason, res.error?.code].filter((x) => typeof x === 'string' && x).join(' · ')})`), source ? { source } : {});
      }
      if (continuation) {
        const text = output.filter(o => o.type === 'message').flatMap(o => o.content || []).filter(b => b.type === 'output_text').map(b => b.text).join('');
        partialText += text;
        // 완성되지 않은 도구 인수는 실행하지 않는다. 답할 call_id 가 없는 호출 조각은 버린다(짝 없는 function_call 은 다음 요청을 거절당한다).
        const items = output.filter(o => o.type !== 'function_call' || id(o.call_id));
        const cut = items.filter(o => o.type === 'function_call');
        if (cut.length) {
          // [hwpx-cowork 2026-11-30] 끊긴 차례는 추론 항목째 그 자리로 되돌리고(추론 항목은 바꾸지 않는다) 끊긴 호출마다 실행하지 않았다는 오류 결과로 답한다.
          // 끊긴 인수는 JSON 이 아닐 수 있으므로 '{}' 로 둔다. 끊긴 응답을 글로 바꿔 사용자 글에 붙이면 암호화된 추론이 평문으로 들어간다(api-tool-loop.js TRUNCATED_CALL).
          messages.push(...items.map(o => o.type === 'function_call' ? { type: 'function_call', ...(o.id ? { id: o.id } : {}), call_id: o.call_id, name: o.name, arguments: '{}' } : replayItem(o)));
          messages.push(...cut.map(o => ({ type: 'function_call_output', call_id: o.call_id, output: TRUNCATED_CALL })));
        } else {
          messages.push(...items);
          messages.push({ role: 'user', content: V2_CONTINUE });
        }
        return { calls: [], more: true, text: '', usage: { input: res.usage?.input_tokens, output: res.usage?.output_tokens, cacheRead: res.usage?.input_tokens_details?.cached_tokens }, model: res.model, ...webUse(output) };
      }
      const calls = output.filter(o => o.type === 'function_call');
      const fileRefs = output.filter(o => o.type === 'message').flatMap(o => o.content || []).flatMap(c => c.annotations || []).filter(a => a.type === 'container_file_citation');
      const images = output.filter(o => o.type === 'image_generation_call' && o.result);
      for (const ref of fileRefs) {
        if (!id(ref.container_id) || !id(ref.file_id)) throw fail('API_FILE_INVALID', 'API 생성 파일 참조가 올바르지 않습니다.');
        const key = `${ref.container_id}/${ref.file_id}`;
        if (saved.has(key)) continue;
        if (!toolContext) throw fail('API_FILE_UNSUPPORTED', '생성 파일을 저장할 MCP 연결이 없습니다.');
        // provider가 준 임의 URL에는 인증 키를 보내지 않는다. 설정한 API 주소의 파일 경로만 요청한다.
        const response = await fetchImpl(`${ai.baseUrl}/containers/${ref.container_id}/files/${ref.file_id}/content`, { headers: { Authorization: `Bearer ${ai.key}` }, signal, redirect: 'error' });
        if (!response.ok) throw await fileFailure(ai, response, 'API_FILE_DOWNLOAD', 'API 생성 파일을 받지 못했습니다');
        const bytes = await readBytes(response, signal);
        const file = await save(bytes, ref.filename || 'result.png', `api:${key}`, toolContext, signal);
        saved.add(key); fresh.push(file);
      }
      for (const img of images) {
        const key = img.id || crypto.createHash('sha256').update(img.result).digest('hex');
        if (saved.has(key)) continue;
        if (typeof img.result !== 'string' || img.result.length > 14000000 || !/^[A-Za-z0-9+/]*={0,2}$/.test(img.result)) throw fail('API_FILE_INVALID', 'API 이미지 결과가 올바르지 않습니다.');
        const bytes = Buffer.from(img.result, 'base64');
        const file = await save(bytes, 'result.png', `api:image:${key}`, toolContext, signal);
        saved.add(key); fresh.push(file);
      }
      // store:false에서도 추론·도구 호출 항목을 빠짐없이 다음 요청에 되돌린다.
      if (calls.length || fresh.length) messages.push(...output.map(replayItem));
      last = calls.length || fresh.length ? [] : output;
      const blocks = output.filter(o => o.type === 'message').flatMap(o => o.content || []);
      return {
        calls: calls.map(c => ({ id: id(c.call_id) ? c.call_id : '\u0000', name: c.name, args: typeof c.arguments === 'string' ? c.arguments : '' })), more: fresh.length > 0,
        refusal: blocks.some(b => b.type === 'refusal'), text: partialText + blocks.filter(b => b.type === 'output_text').map(b => b.text).join(''),
        usage: { input: res.usage?.input_tokens, output: res.usage?.output_tokens, cacheRead: res.usage?.input_tokens_details?.cached_tokens, cacheWrite: res.usage?.input_tokens_details?.cache_write_tokens }, model: res.model, ...webUse(output),
      };
      } catch (e) { throw responseFailure(e, { input: res.usage?.input_tokens, output: res.usage?.output_tokens, cacheRead: res.usage?.input_tokens_details?.cached_tokens, cacheWrite: res.usage?.input_tokens_details?.cache_write_tokens }, res.model); }
    },
    async output(executed, signal) {
      if (hosted) for (const image of (executed.content || []).filter(c => c.type === 'image')) {
        const bytes = Buffer.from(image.data, 'base64'); const info = validateImage(bytes);
        await upload(bytes, `attachment.${info.ext}`, signal);
        tools.find(t => t.type === 'code_interpreter').container.file_ids = [...uploaded];
      }
      return mcpOutput(executed);
    },
    failure: text => text,
    async reply(results) {
      for (const { call, output } of results) messages.push({ type: 'function_call_output', call_id: call.id, output });
      if (fresh.length) messages.push({ role: 'user', content: `실행기가 실제 생성 파일을 결과 첨부로 저장했습니다: ${JSON.stringify(fresh)}. 그림 파일은 이 attachment_id로 edit 의 {op:'figure', after|replace, attachment_id} 를 내 삽입·교체 제안을 남기고, 일이 끝나면 done 으로 요청을 끝내세요. 이 자료는 파일 저장 결과입니다.` });
    },
    // 도구 없이 끝난 차례(추론·글 항목 그대로)를 남기고 사용자 글 하나를 잇는다
    async nudge(text) {
      messages.push(...(last.length ? last.map(replayItem) : [{ role: 'assistant', content: '(응답 없음)' }]), { role: 'user', content: text });
      partialText = ''; last = [];
    },
    size: () => Buffer.byteLength(JSON.stringify(messages)),
    // 이번 실행기가 새로 올린 입력 사본만 정리한다. provider가 생성한 원본 결과 파일은 삭제하지 않는다.
    async close() { await Promise.allSettled([...uploaded].map(fileId => fetchImpl(`${ai.baseUrl}/files/${fileId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${ai.key}` }, redirect: 'error', signal: AbortSignal.timeout(5000) }))); },
  };
  return runToolLoop(ai, input, adapter, { signal, toolContext });
}

async function readBytes(response, signal) {
  if (Number(response.headers.get('content-length')) > MAX_BYTES) throw fail('API_FILE_SIZE', 'API 생성 파일은 10MB 이하로 전달하세요.');
  const parts = []; let size = 0;
  for await (const part of response.body) { signal.throwIfAborted(); size += part.length; if (size > MAX_BYTES) throw fail('API_FILE_SIZE', 'API 생성 파일은 10MB 이하로 전달하세요.'); parts.push(part); }
  return Buffer.concat(parts);
}
async function save(bytes, name, sourceFileId, context, signal) {
  if (!context || !bytes.length || bytes.length > MAX_BYTES) throw fail('API_FILE_INVALID', 'API 결과 파일을 저장할 수 없습니다.');
  const isImage = /\.(png|jpe?g|gif|bmp)$/i.test(name);
  if (isImage) validateImage(bytes);
  const file = await context.saveFile({ bytes, name, sourceFileId }, signal);
  return { attachment_id: file.aid, file_name: file.name, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), image: isImage };
}
