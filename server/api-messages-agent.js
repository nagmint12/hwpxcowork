// Claude Messages API 어댑터: tool_use → MCP v3 → tool_result. 최종 JSON 은 없다 — 모델이 edit(done)·finish 로 요청을 끝낸다.
// 캐시(cache_control): 도구 정의·시스템 지시·첫 사용자 글(문맥·첨부)은 라운드마다 같으므로 고정 표지를 두고, 대화가 늘어나는 끝(가장 최근 사용자 차례의
// 마지막 블록)에는 요청마다 표지를 옮겨 붙인다 — 다음 요청이 앞 요청까지의 대화를 캐시에서 읽는다(아래 withTailCache).
// 도구 규칙은 시스템 지시(server/ai.js runV2 — taskEditorInstructions)에 이미 있고, 끝내는 도구 없이 끝난 차례는 nudge 로 다시 부른다(server/api-tool-loop.js).
// 2026-12-03: MCP 는 v3 하나 — 예전 연결의 도구 규칙(toolRules)·최종 JSON 이어쓰기 길은 지웠다
// 2026-12-09: 웹 검색·웹 페이지 읽기(Anthropic 서버 도구 web_search·web_fetch)를 MCP 도구와 함께 늘 싣는다(사용자 결정 — 모든 AI 길이 웹을 찾아 쓴다).
//   서버 도구 블록(server_tool_use·web_search_tool_result·web_fetch_tool_result·인용 citations — encrypted_content 포함)은 받은 그대로 되돌리고,
//   서버 쪽 반복이 한도에 닿아 멈춘 차례(stop_reason 'pause_turn')는 사용자 글 없이 그 차례를 되돌려 이어 가게 한다.
import { runToolLoop, fail, responseFailure, V2_CONTINUE, TRUNCATED_CALL, LEGACY_MAX_TOKENS, STOP_CODES } from './api-tool-loop.js';
import { errorSource, keepFirst } from './provider-error.js';
import { mcpClaudeContent } from './api-mcp-tools.js';

const cached = { type: 'ephemeral' };
// 캐시 표지를 붙일 수 있는 블록(생각 블록·서버 도구 블록에는 붙이지 않는다)
const CACHEABLE = new Set(['text', 'image', 'document', 'tool_use', 'tool_result']);
// 긴 생성 동안 요청이 아직 이 실행의 것인지 보는 간격(toolContext.touch — 서버 AI 실행만 준다)
const TOUCH_MS = 20000;

/**
 * [hwpx-cowork 2026-12-09] 웹 도구 정의(이름은 둘 다 web_search·web_fetch, beta 머리글 없음).
 *   새 동적판 _20260318(2026-12-25) — 동적판과 같고 response_inclusion 을 받는다. 코드 실행이 다 쓴 web_fetch 결과는 응답에서 뺀다('excluded'): 모델은 코드의 출력을 읽으므로
 *     토큰·답은 그대로이고, 되돌려 보낼 원본만 없어진다. 받은 그대로 되돌리던 때에는 한 차례에 628번 연 원본(PDF base64 등 137MB)이 다음 요청에 실려 140MB 로 HTTP 413(한도 128MB)
 *     이었다(운영 my1nh03m8081a5). **web_search 결과는 빼지 않는다** — web_fetch 는 대화에 나온 주소만 열 수 있어(url_not_in_prior_context) 검색 결과를 빼면 다음 요청에서 그 주소를
 *     못 연다(검색 결과는 같은 실행에서 3MB). 되돌릴 블록을 우리가 지우지 않는다: 지난 차례를 고치면 생각 블록이 무효가 되어 거절된다.
 *   동적 거르기판 _20260209 — Claude 4.6 이후(Fable·Mythos·Opus 5.5/5/4.8/4.7/4.6·Sonnet 5.5/5/4.6): 모델이 코드로 결과를 걸러 문맥에 싣는다.
 *   기본판 web_search_20250305·web_fetch_20250910 — 그 밖의 모델(Haiku·Opus 4.5 등)·동적판을 거절한 서버(Vertex·Azure Foundry 는 기본판만).
 * 근거: Claude API 문서 web search / web fetch tool(2026-12-09 확인, Response inclusion 2026-12-25)·claude-api 스킬 shared/tool-use-concepts.md.
 */
export const WEB_TOOLS = Object.freeze({
  lean: Object.freeze([{ type: 'web_search_20260318', name: 'web_search' }, { type: 'web_fetch_20260318', name: 'web_fetch', response_inclusion: 'excluded' }]),
  dynamic: Object.freeze([{ type: 'web_search_20260209', name: 'web_search' }, { type: 'web_fetch_20260209', name: 'web_fetch' }]),
  basic: Object.freeze([{ type: 'web_search_20250305', name: 'web_search' }, { type: 'web_fetch_20250910', name: 'web_fetch' }]),
});
/**
 * [hwpx-cowork 2026-12-25] 코드 실행 안에서 부를 수 있는 우리 도구(Claude API 의 프로그램 방식 도구 호출 — allowed_callers).
 * 운영 실험 12-24·25: 서버 AI 가 코드로 그린 SVG 여러 장을 그 코드 안에서 `await preview_figure({"svg": s, "width_mm": 150})` 로 미리 보려다 NameError 를 받았다(11건 가운데 3건 — 그 뒤
 * SVG 를 출력해 받아 도구 인자로 글자 그대로 다시 썼다). 문서가 말하는 꼴 그대로라 받는다: 도구 정의에 allowed_callers 를 달고 코드 실행 도구를 함께 싣으면, 그 호출은
 * caller.type 이 code_execution_… 인 tool_use 로 오고(stop_reason tool_use) 우리가 tool_result 로 답하면 멈춰 있던 코드가 이어 돈다. 결과는 모델 문맥이 아니라 코드로 간다.
 * 제약(문서): 그 답은 tool_result 블록만 든 사용자 메시지 · 내용은 글만(그림 불가) · container ID 필수 · 같은 도구 목록 · 약 4분 안. 답 블록에는 캐시 표지·is_error 를 달지 않는다(문서에 없다).
 * 답의 글은 코드가 읽으므로 JSON 글자열(codeCallText), 도구 설명 끝에 그 꼴을 적는다(CODE_CALL_NOTE) — 12-25 운영 실행에서 요청 꼴·답 꼴 모두 실제 API 가 받았다(400 없음).
 * 새 동적판 웹 도구와 함께일 때만 켠다(웹 도구가 있으면 코드 실행에 따로 값이 들지 않는다). 첫 요청이 거절되면 끄고 예전 꼴로 다시 보낸다.
 * 근거: Claude API 문서 programmatic tool calling·code execution tool·server tools(2026-12-25 확인). 실제 API 에서의 동작은 운영 실행 기록으로 본다
 */
export const CODE_CALLER = 'code_execution_20260120';
export const CODE_CALL_TOOLS = Object.freeze(['preview_figure', 'read']);
// [hwpx-cowork] 2026-12-29 read — 첨부한 자료(CSV·표)를 코드가 바로 읽는다. 코드 실행 컨테이너에는 문서의 첨부가 없어, 서버 AI 가 조사 자료 240줄을 읽은 뒤 코드에 한 줄씩 다시 적었고
// (네 경로 실험 1라운드 — 생성·수정 두 번 모두 '막힌 점'으로 적었다) 실행기 경로의 AI 는 파일을 내려받아 그대로 썼다. 첫 요청이 거절되면 read 부터 빼고 다시 보낸다(단계 — 0 없음·1 그림·2 read 까지)
const CODE_CALL_STEPS = Object.freeze([Object.freeze([]), Object.freeze(['preview_figure']), CODE_CALL_TOOLS]);
const CODE_EXECUTION_TOOL = Object.freeze({ type: 'code_execution_20260120', name: 'code_execution' });
const fromCode = (block) => typeof block?.caller?.type === 'string' && block.caller.type.startsWith('code_execution');
/**
 * 코드 안 호출에 돌려줄 글 — 코드가 읽는 값이라 JSON 글자열로 준다(2026-12-25(4)).
 * 실제 실행(운영 4차 E2 — 회귀분석 그림 셋): 모델 코드가 `json.loads(await preview_figure({…}))` 로 읽다가 우리 안내 글(사람 말)에서 JSONDecodeError 로 멈췄고, 결과의 꼴을 알아보는 호출과
 * 정규식으로 id 를 뽑는 호출을 더 했다(그 뒤 미리보기 id 셋으로 그림을 냄 — SVG 를 다시 쓰지 않았다). Claude API 문서도 코드가 읽을 결과의 꼴을 도구 설명에 적으라고 한다(아래 CODE_CALL_NOTE).
 * 꼴: {ok:true, …그 도구의 값(CODE_CALL_FIELDS), text:도구가 돌려준 글, image?:그림이 빠진 까닭} · 실패는 {ok:false, error}. 값은 도구의 글에서 읽는다(읽지 못한 칸은 뺀다 — text 에 원문이 그대로 있다)
 */
const CODE_CALL_FIELDS = {
  preview_figure: (text) => {
    const id = /preview id: (pv[0-9a-z]+)/i.exec(text)?.[1]; const mm = /(\d+(?:\.\d+)?)×(\d+(?:\.\d+)?)mm/.exec(text); const px = /(\d+)×(\d+)px/.exec(text);
    return { ...(id ? { preview: id } : {}), ...(mm ? { width_mm: Number(mm[1]), height_mm: Number(mm[2]) } : {}), ...(px ? { px: [Number(px[1]), Number(px[2])] } : {}) };
  },
  // 첨부 읽기(view='attachment')는 감싼 줄을 벗긴 글을 data 로(같은 글을 text 에 되풀이하지 않는다), 남은 글이 있으면 이어 읽을 cursor. 다른 보기는 text 그대로
  read: (text) => {
    const m = /^<attachment name="(.*)" kind="([^"\n]*)">\n([\s\S]*)\n<\/attachment>(?:\n([\s\S]*))?$/.exec(text); if (!m) return {};
    const next = /cursor='([^']+)'/.exec(m[4] || '')?.[1];
    return { name: m[1], kind: m[2], data: m[3], ...(next ? { cursor: next } : {}) };
  },
};
/** 코드 안에서 부를 수 있게 낸 도구의 설명 끝에 붙이는 글 — 부르는 꼴과 결과의 꼴(사실만) */
export const CODE_CALL_NOTE = Object.freeze({
  preview_figure: " 코드 실행 안에서도 부를 수 있다: r = json.loads(await preview_figure({\"svg\": s, \"width_mm\": 150})) — 결과는 JSON 글자열 {\"ok\": true, \"preview\": \"pv…\", \"width_mm\", \"height_mm\", \"px\": [가로, 세로], \"text\": 안내 글}, 실패하면 {\"ok\": false, \"error\": 까닭}. 그림은 도구 호출로 직접 부를 때 함께 온다.",
  read: " 코드 실행 안에서도 부를 수 있다 — 첨부한 자료를 옮겨 적지 않고 계산할 때: r = json.loads(await read({\"view\": \"attachment\", \"id\": \"a1\"})) — 결과는 JSON 글자열 {\"ok\": true, \"name\", \"kind\", \"data\": 첨부의 글(표 파일은 시트마다 '## 시트: 이름 (행×열)' 줄 다음부터 탭으로 나눈 줄), \"cursor\": 남은 글이 있을 때만 — 같은 인자에 더해 이어 읽는다}, 다른 보기는 {\"ok\": true, \"text\"}, 실패하면 {\"ok\": false, \"error\": 까닭}. 코드 실행은 한 번에 하나만 돈다 — 한 응답에 둘 이상 부르면 뒤의 것은 돌지 않으니 한 코드로 합치고, 자료 여럿은 그 안에서 asyncio.gather 로 함께 읽는다.",
});
export function codeCallText(name, output, isError) {
  const blocks = Array.isArray(output) ? output : [{ type: 'text', text: String(output ?? '') }];
  const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') || '(빈 결과)';
  if (isError) return JSON.stringify({ ok: false, error: text });
  const image = blocks.some((b) => b?.type === 'image') ? { image: "코드 실행 안에서 부른 호출이라 그림은 싣지 않았다 — 눈으로 보려면 문서에 넣은 뒤 read(view='preview') 의 쪽 그림으로 보거나 이 도구를 도구 호출로 직접 부른다" } : {};
  const fields = CODE_CALL_FIELDS[name]?.(text) || {};
  return JSON.stringify({ ok: true, ...fields, ...('data' in fields ? {} : { text }), ...image });
}
/** 동적 거르기판 웹 도구를 받는 모델인가(모델 ID 안의 이름으로 — 날짜 꼬리·지역 접두어·게이트웨이 접두어가 붙어도) */
export function dynamicWebModel(model) {
  return /claude-(fable|mythos)\b|claude-opus-(4-[6-9]|5)(\b|-)|claude-sonnet-(4-6|5)(\b|-)/i.test(String(model || ''));
}
/** 웹 도구 단계: 3 = 새 동적판, 2 = 동적판, 1 = 기본판, 0 = 없음 */
const webToolsAt = (level) => (level >= 3 ? WEB_TOOLS.lean : level === 2 ? WEB_TOOLS.dynamic : level === 1 ? WEB_TOOLS.basic : []).map((t) => ({ ...t }));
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
 * [hwpx-cowork] 2026-12-29 겹친 코드 실행 — 모델이 한 차례에 코드 실행을 둘 이상 부르면 API 는 하나만 돌린다: 첫 코드(A)가 우리 도구를 부르고 멈춘 사이 나머지(B…)는
 * 'This code didn't run because an earlier code_execution call … hadn't finished' 결과로 바로 닫혀, 응답이 [A, B, 도구호출(A), B의 결과] 로 온다(server_tool_use 는 앞 차례에 있기도 하다).
 * 문서에는 되돌리는 법이 없고(2026-12-29 세 쪽 확인), 실제 API 의 답은 이렇다(운영 실행 기록 — 네 경로 실험 3라운드 수정 두 번, abcd 실험):
 *   받은 그대로            → 400 '`tool_use` ids were found without `tool_result` blocks immediately after'
 *   B 의 결과만 호출 앞으로 → 400 'This model does not support assistant message prefill. The conversation must end with a user message.'(끝의 코드가 닫힌 것으로 본다)
 * 그래서 닫힌 짝(B, B의 결과)을 멈춘 코드 A 앞으로 옮긴다('pairs'). 저장해 둔 대화(messages)는 받은 그대로 두고 보낼 사본에서만, 블록의 내용은 바꾸지 않는다.
 * 거절되면 다음 꼴로(send): 'raw' 받은 그대로 → 'without' 돌지 않은 짝을 뺀 것 → 그래도 안 되면 그 코드들을 물리고 모델에 하나씩 다시 부르게 한다(abandonCode)
 */
export const CODE_ORDERS = Object.freeze(['pairs', 'raw', 'without']);
const isServerResult = (b) => /_tool_result$/.test(b?.type || '');
/** 도구 호출 뒤에 다른 코드의 결과가 온 자리들 → [{ at(메시지), result, pending(멈춘 코드 id) }] */
export function crossedResults(messages) {
  const out = [];
  messages.forEach((m, at) => {
    if (m?.role !== 'assistant' || !Array.isArray(m.content)) return;
    const first = m.content.findIndex((b) => b?.type === 'tool_use' && fromCode(b)); if (first < 0) return;
    const pending = m.content[first].caller.tool_id;
    for (const b of m.content.slice(first)) if (isServerResult(b) && b.tool_use_id !== pending) out.push({ at, result: b, pending });
  });
  return out;
}
export function orderCode(messages, order = 'pairs') {
  const crossed = order === 'raw' ? [] : crossedResults(messages); if (!crossed.length) return messages;
  const copy = messages.map((m) => (Array.isArray(m?.content) && m.role === 'assistant' ? { ...m, content: [...m.content] } : m));
  for (const { at, result, pending } of crossed) {
    const home = copy.findLastIndex((m, i) => i <= at && m.role === 'assistant' && Array.isArray(m.content) && m.content.some((b) => b.type === 'server_tool_use' && b.id === result.tool_use_id)); if (home < 0) continue;
    const call = copy[home].content.find((b) => b.type === 'server_tool_use' && b.id === result.tool_use_id);
    copy[at].content = copy[at].content.filter((b) => b !== result); copy[home].content = copy[home].content.filter((b) => b !== call); if (order === 'without') continue;
    const before = copy[home].content.findIndex((b) => b.type === 'server_tool_use' && b.id === pending);
    copy[home].content.splice(before < 0 ? copy[home].content.length : before, 0, call, result);
  }
  return copy;
}
/** 겹친 코드들을 물린다: 멈춘 코드와 그 코드가 부른 호출·답, 돌지 않은 짝을 대화에서 빼고 사용자 글로 까닭을 알린다. 생각·글과 직접 부른 호출은 그대로 → 물렸으면 true */
export function abandonCode(messages) {
  const crossed = crossedResults(messages).filter((c) => c.at === messages.length - 2); if (!crossed.length || messages.at(-1)?.role !== 'user') return false;
  const gone = new Set([crossed[0].pending, ...crossed.map((c) => c.result.tool_use_id)]); const calls = new Set();
  for (const m of messages) if (m.role === 'assistant' && Array.isArray(m.content)) { for (const b of m.content) if (b.type === 'tool_use' && gone.has(b.caller?.tool_id)) calls.add(b.id); m.content = m.content.filter((b) => !(b.type === 'server_tool_use' && gone.has(b.id)) && !(isServerResult(b) && gone.has(b.tool_use_id)) && !calls.has(b.id)); }
  const last = messages.at(-1); last.content = [...last.content.filter((b) => !calls.has(b.tool_use_id)), { type: 'text', text: ABANDONED(gone.size) }];
  const left = messages.at(-2).content; if (!left.length || /thinking$/.test(left.at(-1).type)) left.push({ type: 'text', text: '(코드 실행을 함께 불렀다)' });   // 빈 차례·생각으로 끝나는 차례는 API 가 받지 않는다
  return true;
}
const ABANDONED = (n) => `함께 부른 코드 실행 ${n}개는 한 번에 하나만 돌 수 있어 끝나지 못했고 결과가 없습니다. 새 작업 공간에서 이어 갑니다(앞의 변수·파일이 없습니다). 필요한 일을 코드 하나로 합쳐 한 응답에 하나만 다시 부르세요.`;

/**
 * [hwpx-cowork 2026-12-01] 대화 끝에 옮겨 붙이는 캐시 표지. 저장해 둔 대화(messages)는 바꾸지 않고 보낼 사본에만 붙인다(표지는 요청마다 4개까지 —
 * 시스템 지시 · 첫 사용자 글 · 대화 끝). 표지 자리까지의 글이 캐시에 쓰이고, 다음 요청은 그 앞부분을 캐시에서 읽는다(쓴 값의 1/20~1/10).
 * 이것이 없던 때에는 고정 머리말(약 1.7만 토큰)만 캐시되고 도구 결과·모델 차례가 쌓인 대화는 호출마다 통째로 다시 계산됐다 — 운영 실행 6건에서
 * 입력 480만 토큰 가운데 캐시에서 읽은 것이 91만뿐이었고, 대화 캐시가 있었다면 입력 쪽 비용이 약 1/4 이다(artifacts/mcp-token-perf-20261201/REPORT.md).
 * 캐시는 5분(요청을 시작한 때부터) 산다 — 한 번의 생성이 5분을 넘으면 다음 요청은 캐시를 못 읽고 그때까지의 대화를 다시 쓴다(그 뒤로는 다시 읽는다).
 */
export function withTailCache(messages, isCodeReply = null) {
  if (messages.length < 2) return messages;
  // 가장 최근 사용자 차례 — 보통 맨 끝이고, 서버 도구 반복이 멈춘 차례(pause_turn)를 이어 보낼 때만 그 뒤에 모델 차례가 붙어 있다(2026-12-09).
  // 모델 차례의 블록(생각·서버 도구 결과)에는 표지를 붙이지 않는다
  // [2026-12-25] 코드 안 호출에 답한 사용자 차례(isCodeReply — tool_result 만, 표지를 달지 않는다)는 건너뛰고 그 앞 사용자 차례에 둔다 — 앞 요청이 쓴 캐시를 그대로 읽는다
  const skip = (m) => typeof isCodeReply === 'function' && isCodeReply(m);
  const at = messages.findLastIndex((m) => m?.role === 'user' && !skip(m));
  if (at < 1 || messages.slice(at + 1).some((m) => m?.role !== 'assistant' && !skip(m))) return messages;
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
  // [hwpx-cowork 2026-12-09] 웹 도구 단계(3 새 동적판·2 동적판·1 기본판·0 없음) — MCP 도구가 있는 실행에만 싣는다. 도구 정의 뒤에 붙여 캐시 앞부분(도구·시스템 지시)은 차례마다 같다
  const webTop = tools.length ? (dynamicWebModel(nativeBody.model) ? 3 : 1) : 0;
  let web = webTop;
  // [hwpx-cowork 2026-12-25] 코드 실행 컨테이너를 이 실행 동안 이어 쓴다. 동적판 웹 도구와 함께 API 가 코드 실행을 마련해 주고(모델이 첨부 자료의 통계·그림을 그 안에서
  // 계산한다 — 웹 도구와 함께면 따로 값이 들지 않는다), 요청은 앞 응답의 container.id 를 돌려줄 때만 같은 컨테이너에서 돈다. 돌려주지 않던 때에는 요청마다 새 컨테이너라
  // 앞 차례에 만든 파일·변수가 사라졌다(운영 실험 12-24 E2 — 쓰기 차례의 코드 실행 7번 가운데 4번이 NameError·FileNotFoundError, 자료 120줄을 코드에 다시 적었다).
  // 응답에 container 가 없는 차례에는 가진 ID 를 그대로 둔다. 근거: Claude API 문서 code execution tool 'Container reuse'·server tools 'Keep the container'(2026-12-24 확인)
  let container = null; let sentContainer = false; let containerOff = false;
  // [hwpx-cowork 2026-12-25] 코드 안에서 부를 수 있는 도구(위 CODE_CALL_TOOLS) — 새 동적판 웹 도구와 그 도구가 함께 있을 때만. 첫 요청이 거절되면 끈다(send)
  let codeCalls = webTop >= 3 && tools.some((x) => x.name === 'preview_figure') ? CODE_CALL_STEPS.length - 1 : 0; const codeReplies = new WeakSet();
  let codeOrder = 0;   // 겹친 코드 실행을 되돌리는 꼴(CODE_ORDERS) — 받아들여진 꼴을 이 실행 동안 그대로 쓴다
  const once = (sig) => {
    const ordered = orderCode(messages, CODE_ORDERS[codeOrder]);
    const sending = tailCache ? withTailCache(ordered, (m) => codeReplies.has(m)) : ordered;
    sentTail = sending !== ordered;
    const inCode = web >= 3 ? CODE_CALL_STEPS[codeCalls] : []; const callable = inCode.length > 0;
    const sendTools = web ? [...(callable ? tools.map((x) => (inCode.includes(x.name) ? { ...x, ...(CODE_CALL_NOTE[x.name] && typeof x.description === 'string' ? { description: x.description + CODE_CALL_NOTE[x.name] } : {}), allowed_callers: ['direct', CODE_CALLER] } : x)) : tools), ...webToolsAt(web), ...(callable ? [{ ...CODE_EXECUTION_TOOL }] : [])] : tools;
    sentContainer = !!container && !containerOff;
    return (legacy ? ai._jsonRequest : ai._messagesRequest).call(ai, url, { ...nativeBody, ...(sentContainer ? { container } : {}), ...(sendTools.length ? { tools: sendTools } : {}), max_tokens: maxTokens, messages: sending }, headers, sig);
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
      let res; let first = null;   // first = 이 차례의 맨 처음 거절(원문) — 꼴을 바꿔 다시 보낸 뒤의 거절이 처음 까닭을 가리지 않게
      for (;;) {
        try { res = await guarded(signal); break; } catch (e) {
          if (signal.aborted) throw new Error(signal.reason?.name === 'TimeoutError' ? 'AI 응답 시간이 초과되었습니다' : 'AI 요청이 취소되었습니다');
          if (STOP_CODES.includes(e?.code)) throw e;
          const rejected = /HTTP 400/.test(e.message); first ??= e.source || null;
          if (rejected && ai.needsAnthropicWorkspace) throw Object.assign(fail('API_WORKSPACE_REQUIRED', '이 Claude 키(계정·서비스 계정 연결형)는 워크스페이스 ID가 필요합니다. 내 AI 키에서 워크스페이스 ID(wrkspc_…)를 넣어 주세요.'), e.source ? { source: e.source } : {});
          // [hwpx-cowork 2026-12-01] 거절(400)되면 예전에 되던 꼴로 한 번씩 물러난다 — 새 꼴을 받지 않는 모델·호환 서버(게이트웨이)에서도 예전처럼 돈다(거절된 요청은 값이 들지 않는다):
          //  ⓪ [2026-12-25] 컨테이너 ID 를 실어 보낸 요청이 거절되면(만료된 컨테이너·그 칸을 모르는 호환 서버) 컨테이너 없이 다시 보내고 이 실행에서는 싣지 않는다 —
          //     새 컨테이너에서 이어 간다(고치기 전과 같은 동작). 캐시 표지보다 먼저 본다: 표지를 끄면 남은 실행 내내 대화 캐시를 못 쓴다
          //  ⓪-1 [2026-12-29] 겹친 코드 실행이 든 대화면 되돌리는 꼴을 바꿔 다시 보낸다 — 다 안 되면 그 코드들을 물리고 새 컨테이너에서 잇는다(실행 전체가 실패하지 않게)
          if (rejected && crossedResults(messages).length) {
            if (codeOrder < CODE_ORDERS.length - 1) { codeOrder += 1; continue; }
            if (abandonCode(messages)) { codeOrder = 0; container = null; continue; }
          }
          const waiting = messages.at(-1)?.role === 'user' && codeReplies.has(messages.at(-1));   // 멈춘 코드에 주는 답 — 컨테이너 ID 없이는 받지 않는다(문서)
          if (sentContainer && !waiting && /HTTP (400|404|410|422)/.test(e.message)) { containerOff = true; continue; }
          //  ⓪-2 [2026-12-25] 첫 요청이면 코드 안 도구 호출(allowed_callers·코드 실행 도구)을 한 단계씩 줄여(read → 모두) 다시 보낸다 — 그 꼴을 모르는 모델·게이트웨이에서도 고치기 전과 같은 요청이 된다
          if (rejected && !answered && codeCalls) { codeCalls -= 1; continue; }
          //  ① 대화 끝 캐시 표지를 붙여 보낸 요청이면 표지 없이 다시 보내고 이 실행에서는 붙이지 않는다
          if (rejected && sentTail) { tailCache = false; continue; }
          //  ①-2 [2026-12-09] 첫 요청이면 웹 도구를 한 단계씩 낮춘다(새 동적판 → 동적판 → 기본판 → 없음) — 그 판을 모르는 모델·게이트웨이, 조직에서 웹 도구를 끈 키.
          //      첫 요청에서만: 대화에 생각 블록이 쌓인 뒤 도구 목록을 바꾸면 그 블록이 무효가 되어 거절된다
          if (rejected && !answered && web > 0) { web -= 1; continue; }
          //  ② 첫 요청이면(스트리밍이나 큰 응답 한도를 받지 않는 것) 비스트리밍·예전 한도로 다시 보내고 그 꼴로 이어 간다 —
          //     거절 까닭이 웹 도구가 아니었을 수 있으므로 웹 도구는 기본판으로 되살려 그 꼴에서 다시 한 번 낮춰 본다(2026-12-09)
          if (rejected && !answered && typeof ai._jsonRequest === 'function' && (!legacy || Number(maxTokens) > LEGACY_MAX_TOKENS)) {
            legacy = true; maxTokens = Math.min(Number(maxTokens) || LEGACY_MAX_TOKENS, LEGACY_MAX_TOKENS);
            web = Math.min(webTop, 1);
            continue;
          }
          // [2026-12-29] 종류 이름(실행기를 멈추는 것 — 남은 요청이 차례로 실패하지 않게)만 붙이고, 글과 원문은 회사가 보낸 그대로 둔다. 예전에는 '도구 규격 지원을 확인하세요' 로 바꿔 적어 까닭을 가렸다
          if (tools.length && /HTTP (400|404|422)/.test(e.message)) e.code = 'API_TOOLS_UNAVAILABLE';
          throw keepFirst(e, first);
        }
      }
      answered = true;
      if (typeof res?.container?.id === 'string' && res.container.id) container = res.container.id;
      try {
      if (res.stop_reason === 'refusal') { const source = errorSource({ who: 'Claude API', type: res.stop_details?.category, message: res.stop_details?.explanation }); throw Object.assign(new Error(`모델이 요청을 거절했습니다${res.stop_details?.category ? ` (${res.stop_details.category})` : ''}`), source ? { source } : {}); }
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
        calls: calls.map(b => ({ id: b.id, name: b.name, args: b.input ?? {}, ...(fromCode(b) ? { fromCode: true } : {}) })),   // fromCode = 코드 실행 안에서 부른 호출(2026-12-25)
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
      // [2026-12-25] 코드 안에서 부른 호출의 답은 글만(그 코드가 받는다) — 그런 호출이 하나라도 있으면 이 사용자 차례에는 끝 캐시 표지를 달지 않는다(withTailCache)
      const message = { role: 'user', content: results.map(({ call, output, isError }) => (call.fromCode
        ? { type: 'tool_result', tool_use_id: call.id, content: codeCallText(call.name, output, isError) }
        : { type: 'tool_result', tool_use_id: call.id, content: output, ...(isError ? { is_error: true } : {}) })) };
      if (results.some(({ call }) => call.fromCode)) codeReplies.add(message);
      messages.push(message);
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
