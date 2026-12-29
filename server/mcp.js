// MCP 서버: 각자의 AI 에이전트(Claude·ChatGPT·Codex·Cursor 등)가 편집기에서 사람이 맡긴 AI 작업(요청)을 처리하고, 직접 시키면 문서를 읽고 제안·메모를 남기는 도구 모음.
// 2026-12-03 사용자 지시: MCP 는 v3 하나다 — 작업 도구 다섯(task·read·ask·edit·finish, server/mcp2.js)과 보조 도구(문서 목록·새 문서·메모·변경 요청·그림·스킬·파일 첨부(웹 주소 받기 포함)).
// 예전 연결(v1 — read_document·propose_*·claim_next_request·complete_request 등 50여 개)·문단 보기 연결(v2)·얇은 흐름(lean)은 지웠다
// (원본 사본 backups/mcp-v3-only_2026-12-03/server/mcp.js·mcp2.js·lean.js). 머리글·주소·설정·클라이언트 이름이 예전 연결을 밝혀도 이 서버를 연다.
// 선점 ID는 index.js가 전달한다: 명시한 브리지 세션 > 인증된 OpenAI 작업 ID > HTTP 연결별 ID.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import path from 'node:path';
import { ASK_DESCRIPTION } from './request-question.js';
import { isActivityTool } from './activity.js';
import { SVG_MAX_CHARS } from './figure-svg.js';
import { connectDebugTransport, debugRecord, debugError } from './ai-debug.js';
import { compactToolSchema } from './tool-schema.js';
import { registerTaskTools, keepsTool, taskInstructions } from './mcp2.js';
import { toolErrorCode } from './telemetry.js';
import { resultSizeMeta } from './client-limits.js';
import { startToolProgress } from './tool-progress.js';

export const AGENT_NAMES = { 'claude-ai': 'Claude', 'claude': 'Claude', 'claude-code': 'Claude Code', 'claude-desktop': 'Claude', 'chatgpt': 'ChatGPT', 'openai-mcp': 'ChatGPT', 'cursor': 'Cursor', 'codex': 'Codex', 'gemini-cli': 'Gemini', 'gemini': 'Gemini', 'antigravity': 'Antigravity', 'agy': 'Antigravity' };

/** 요청에서 에이전트 이름 힌트를 찾는다: ?agent= > 경로 > User-Agent */
export function agentFromRequest(req, pathAgent) {
  if (pathAgent) { try { return decodeURIComponent(pathAgent); } catch { return pathAgent; } }
  try { const q = new URL(req.url, 'http://x').searchParams.get('agent'); if (q) return q; } catch { /* ignore */ }
  const ua = String(req.headers['user-agent'] || '').toLowerCase();
  if (/claude/.test(ua)) return 'Claude';
  if (/chatgpt|openai/.test(ua)) return 'ChatGPT';
  if (/cursor/.test(ua)) return 'Cursor';
  if (/codex/.test(ua)) return 'Codex';
  if (/antigravity|\bagy\b/.test(ua)) return 'Antigravity';
  if (/gemini/.test(ua)) return 'Gemini';
  return null;
}

// 이름 정리(에이전트 이름·안내에 넣는 사용자 이름): 제어 문자(C0·C1)·줄/문단 구분자·양방향 제어·BOM 을 빼고 max 글자로.
// 에이전트 이름은 괄호도 뺀다(keepParens 아님) — '사용자(에이전트)' 작성자 표기로 메모·변경 추적·변경 요청 검토에 들어가고,
// 승인·주인 판단은 그 마지막 괄호 앞(사람 이름)으로 하므로 이름 안 괄호가 그 구분을 흐리지 않게
const badCp = (c) => c <= 0x1f || (c >= 0x7f && c <= 0x9f) || c === 0x200e || c === 0x200f || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff;
export function cleanName(s, max = 40, { keepParens = false } = {}) {
  const t = [...String(s ?? '')].filter((ch) => !badCp(ch.codePointAt(0))).join('');
  return [...(keepParens ? t : t.replace(/[()]/g, ' ')).replace(/\s+/g, ' ').trim()].slice(0, max).join('').trim();
}

/** 서버 안내 글자 수 한도: 브리지(--channel)가 채널 안내(약 590자)를 앞에 붙여 2048자 안에 넣는다 → 서버 안내는 1456자 이하(V3 §2.3) */
export const MAX_SERVER_INSTRUCTIONS = 1456;

/**
 * 서버 안내(server/mcp2.js taskInstructions — toolset 'core' 면 직접 시킬 때의 줄을 뺀다). 사용자 이름은 20자까지만.
 * createMcpServer(initialize)와 2026-07-28 어댑터(server/mcp-modern.js 의 server/discover)가 같은 글을 낸다
 */
export function mcpInstructions(userName, _service = null, { toolset = 'all' } = {}) {
  return taskInstructions(cleanName(userName, 20, { keepParens: true }), { toolset });
}

/**
 * agentSession: 머리글 X-Hwpx-Agent-Session(검사된 값) 또는 null(→ '사용자|에이전트'). session 은 예전 이름(같은 뜻).
 * toolset: 'all'(기본 — 웹 AI 커넥터·채널 에이전트) | 'core'(실행기 — 작업 도구 + 그림·스킬 파일). 응답은 들여쓰기 없는 JSON, 도구 스키마는 줄여 싣는다(compactToolSchema).
 * 예전 인자(surface·lean)는 받기만 하고 쓰지 않는다 — 언제나 v3
 */
export function createMcpServer({ service, user, version = '0.2.0', agentName = null, agentSession = null, session = null, trackOperation = (fn) => fn(), toolset = 'all' }) {
  const server = new McpServer({ name: 'hwpx-cowork', version }, { instructions: mcpInstructions(user.name, service, { toolset }) });
  const connect = server.connect.bind(server);
  server.connect = transport => connectDebugTransport({ connect }, transport, {
    directory: service.cfg?.dataDir ? path.join(service.cfg.dataDir, 'runtime', 'ai-debug') : undefined,
    context: { route: 'mcp', agent: agentName, session: agentSession || session }, service,
  });
  const fault = (e) => { debugRecord('mcp.handler.error', debugError(e)); return { content: [{ type: 'text', text: `오류(${e.code || 'ERR'}): ${e.message}` }], isError: true }; };
  // ChatGPT 등 클라이언트가 읽기·결과 작성·본문 변경을 구분할 수 있게 모든 도구에 MCP 표준 힌트를 싣는다.
  // 힌트는 안내이며 실제 인증·권한 검사는 서비스가 계속 수행한다.
  const registerBase = server.registerTool.bind(server);
  const register = (name, config, handler) => {
    if (!keepsTool(name, toolset)) return undefined;   // 도구 범위 core 면 보조 도구 일부를 싣지 않는다
    const readOnly = /^(list_|read_|search_|get_)/.test(name);
    const destructive = /^(delete_|update_)/.test(name);
    // [hwpx-cowork] 2026-12-28 Claude Code 가 결과 글을 파일로 돌리는 문턱(표시 없으면 50,000자)을 서버 응답 한도와 같게 — 한도 안에서 준 글은 그대로 모델에 닿는다
    // (server/client-limits.js · 값은 이 연결이 만들어질 때의 관리 화면 'AI 응답 크기'). 다른 클라이언트는 모르는 _meta 를 무시한다
    return registerBase(name, { ...config, _meta: { ...resultSizeMeta(service.mcpLimit?.()), ...config._meta }, annotations: {
      readOnlyHint: readOnly, destructiveHint: destructive,
      idempotentHint: readOnly, openWorldHint: false, ...config.annotations,
    } }, (args, extra) => trackOperation(async () => {
      // 텔레메트리(server/telemetry.js — 기본 끔): 모든 도구 호출을 접근 거절·오류까지 구간 하나로(finally)
      const t0 = Date.now(); let result; let thrown = null;
      const progressDone = startToolProgress(extra, name);   // [hwpx-cowork] 2026-12-28 오래 걸리는 호출은 20초마다 '처리 중'을 알린다(server/tool-progress.js)
      try {
        // 문서함 접근 문(docs/LIBRARY_SPEC.md): 볼 수 없는 문서는 없는 것처럼
        if (args?.doc_id != null) {
          // PC 폴더의 아직 열지 않은 파일은 처음 부를 때 문서로 등록한다(server/local-folders.js ensure)
          try { if (service.local) await service.local.ensure(args.doc_id, user); service.assertDocRead(args.doc_id, user); } catch (e) { result = fault(e); return result; }
        }
        const started = Date.now();
        result = await handler(args, extra);
        note(name, args, result, Date.now() - started);
        return result;
      } catch (e) { thrown = e; throw e; } finally { progressDone(); trace(name, args, result, thrown, t0); }
    }));
  };
  // AI 작업 진행 기록(server/activity.js): 도구 호출 하나를 그 요청의 기록에 남겨 편집기가 '지금 무슨 일을 하는지' 실시간으로 보이게 한다.
  // 기록이 실패해도 도구 결과는 그대로 돌려준다
  const note = (name, args, result, ms) => {
    try {
      if (!isActivityTool(name) || typeof service.noteActivity !== 'function') return;
      const value = values.get(result) ?? null;
      const first = String(result?.content?.find?.((c) => c.type === 'text')?.text || '').split('\n', 1)[0].slice(0, 200);
      service.noteActivity(args?.doc_id ?? value?.docId ?? value?.doc_id ?? null, {
        rid: args?.request_id ?? (name === 'task' ? value?.request_id ?? null : null), session: sessionId(), user,
        tool: name, args, value, text: first, isError: !!result?.isError, ms,
      });
    } catch { /* 기록은 부가 기능 */ }
  };
  // 텔레메트리(server/telemetry.js): 도구 호출 하나 = 그 요청 시도 추적의 자식 구간. 요청은 인자(request_id·expected_attempt) → 맡기 결과 → 이 세션이 맡은 처리 중 요청
  // (진행 기록과 같은 찾기 — service.telemetryTarget). 꺼져 있으면 아무것도 하지 않고, 실패해도 도구 결과는 그대로
  const surfaceLabel = 'v3';   // 연결은 v3 하나(2026-12-03)
  const trace = (name, args, result, thrown, t0) => {
    const tel = service.telemetry;
    if (!tel?.enabled) return;
    try {
      const value = result ? values.get(result) ?? null : null;
      const docId = args?.doc_id ?? value?.docId ?? value?.doc_id ?? null;
      const rid0 = args?.request_id ?? (name === 'claim_next_request' ? value?.rid ?? null : name === 'task' ? value?.request_id ?? null : null);
      const target = docId != null && typeof service.telemetryTarget === 'function'
        ? service.telemetryTarget(String(docId), { rid: rid0, attempt: args?.expected_attempt ?? null, session: sessionId(), user }) : null;
      const isError = !!thrown || !!result?.isError;
      tel.toolCall({
        docId: docId != null ? String(docId) : null, kind: 'hwpx', rid: target?.rid ?? rid0, attempt: target?.attempt ?? args?.expected_attempt ?? null,
        surface: surfaceLabel, tool: name, start: t0, end: Date.now(), isError,
        code: thrown ? String(thrown.code || 'ERR') : toolErrorCode(result), args, result, session: sessionId(), agent: agent(),
      });
    } catch { /* 부가 기능 */ }
  };

  // 에이전트 이름(?agent=·경로·clientInfo): 작성자 표기 '사용자(에이전트)' 로 문서에 들어가므로 정리한다(cleanName — 비면 'AI')
  const agent = () => {
    if (agentName) return cleanName(agentName) || 'AI';
    try { const ci = server.server.getClientVersion?.(); const n = (ci?.name || '').toLowerCase(); return AGENT_NAMES[n] || cleanName(ci?.name) || 'AI'; } catch { return 'AI'; }
  };
  // 요청 선점 세션 id(§2.2): 머리글 > '사용자|에이전트'
  const headerSession = agentSession || session || null;
  const sessionId = () => headerSession || `${user.name}|${agent()}`;
  // request_id 를 단 도구는 user 사본에 세션을 달아 넘긴다 — 서비스가 제안·메모 경로에서 선점·lease 연장에 쓴다(user.agentSession)
  const actor = (expectedAttempt) => ({ ...user, agentSession: sessionId(), ...(expectedAttempt != null ? { agentAttempt: expectedAttempt } : {}) });
  // 결과 값(객체)을 응답 옆에 기억해 둔다(진행 기록이 JSON 글을 다시 풀지 않게). 응답은 들여쓰기 없이 싣는다
  const values = new WeakMap();
  const text = (s) => {
    const out = { content: [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s) }] };
    if (s && typeof s === 'object') values.set(out, s);
    return out;
  };
  const wrap = (fn) => async (args) => {
    try { return await fn(args); } catch (e) { return fault(e); }
  };
  const expectedAttempt = z.number().int().min(1).optional().describe('task 의 attempt. 다시 요청한 뒤 옛 실행 결과가 섞이지 않도록 같은 시도인지 검사');

  // [hwpx-cowork] 2026-12-28 문서 찾기(사용자 지시 '절대 전체 목록을 보내는 일은 없어야 한다'): 10-22 부터 웹 문서함의 목록(문서마다 23칸)을 개수 제한 없이 그대로 보내
  // 문서 835건에 713,722자가 됐다. 이제 제목으로 찾고 한 번에 20건·네 칸까지만 준다 — 더 받는 길(개수·쪽 넘김 인자)은 두지 않는다(service.findDocuments)
  register('list_documents', { title: '문서 찾기', description: '제목(파일 이름)으로 HWPX 문서를 찾는다. query 의 낱말이 모두 든 문서를 최근 고친 차례로 20건까지 준다(띄어쓰기·대소문자는 가리지 않는다. query 를 빼면 최근 고친 20건). id = 다른 도구의 doc_id, canEdit = 이 사용자의 수정 권한, total = 조건에 맞는 문서 수. 찾는 문서가 보이지 않으면 query 를 제목의 다른 낱말로 바꿔 다시 찾는다',
    inputSchema: { query: z.string().max(200).optional().describe("찾을 제목의 낱말 — 예: '업무계획 2027'") } },
    wrap(async ({ query }) => text(await service.findDocuments(user, { query }))));

  register('create_document', {
    title: '새 한글 문서 만들기',
    description: "사용자가 새 보고서·새 문서 작성을 명시했을 때 빈 HWPX 문서를 만든다. 업로드가 없어도 시작할 수 있다. title과 문서함 위치(space public/private, owner, folderId)는 웹의 새 문서와 동일한 권한을 검사한다. review_required=false(기본)는 이 새 문서만 실시간 편집·AI 자동 반영으로 설정한다. true는 승인 대기로 작성한다. 다른 기존 문서 설정은 바꾸지 않는다. 반환 id로 read(view='styles')로 쓸 스타일을 보고 edit(request_id 없이)로 실제 문단·표·그림·차례를 작성한다.",
    inputSchema: { title: z.string().optional(), space: z.enum(['public', 'private']).optional(), owner: z.string().optional(), folderId: z.string().optional(), review_required: z.boolean().optional() },
  }, wrap(async ({ title, space, owner, folderId, review_required = false }) => {
    const location = space || folderId ? { space, owner, folderId } : null;
    const made = await service.createBlankDocument({ title, user, location });
    await service.patchSettings(made.id, review_required ? { aiApply: 'manual', editMode: 'review' } : { aiApply: 'auto', editMode: 'realtime' }, user);
    return text({ ...made, ...service.docAccess(made.id, user), reviewRequired: review_required,
      howTo: review_required
        ? "read(view='styles')로 쓸 스타일을 보고 edit(request_id 없이)로 실제 제안을 저장한다. 반영은 사람이 한다."
        : "새 초안 작성 지시에 따라 read(view='styles')로 쓸 스타일을 보고 edit(request_id 없이)로 실제 본문을 저장한다. 영수증의 status=applied 면 이미 반영되었으므로 다시 내지 않는다. 바뀐 주소는 read 로 다시 읽고, 차례는 마지막에 edit 의 {op:'toc', create_if_missing:true, after, apply_now:true}로 만든다. 전역 반영 허용과 문서 권한은 그대로 적용된다." });
  }));

  register('update_memo', {
    title: '메모 고치기',
    description: '메모 글을 고친다. AI 작업 기록 메모면 공유 요약, 제안 메모면 사람 메모(note), 그 밖에는 글 전체를 바꾼다. 작성자·요청자·관리자만.',
    inputSchema: { doc_id: z.string(), memo_id: z.string(), text: z.string() },
  }, wrap(async ({ doc_id, memo_id, text: t }) => text(await service.patchMemo(doc_id, memo_id, t, user, agent()))));

  register('delete_memo', { title: '메모 삭제', description: '메모를 지운다(본문 글은 남는다)', inputSchema: { doc_id: z.string(), memo_id: z.string() } },
    wrap(async ({ doc_id, memo_id }) => text({ deleted: await service.deleteMemo(doc_id, memo_id, user, agent()) })));

  register('preview_figure', {
    title: '그림 미리보기',
    // 그림은 edit 의 figure op(svg·attachment_id·preview)로 내고 차트·그래프도 svg 로 직접 그린다 — svg 만 받는다(2026-11-18)
    // [hwpx-cowork] 2026-12-07 미리보기 id(preview): 예전 글('고칠 것이 없으면 같은 svg 로 {op:'figure'} 를 낸다')이 모델에게 미리 본 svg 를 글자 그대로 다시 쓰게 했다
    // (운영 요청 하나에서 SVG 14개·29,786자 — 출력 약 1만 토큰). 이제 미리 본 그림은 id 로 넣는다(server/service.js _rememberFigurePreview, server/mcp2/service.js resolveFigurePreviews)
    description: "edit 의 figure op 에 줄 svg 를 서버가 문서에 넣을 때와 같은 글꼴·본문 폭으로 그려 그림으로 보여 주고 미리보기 id(preview)를 돌려준다(제안·첨부·기록은 만들지 않음, 미리보기는 150dpi). 차트·그래프·도식을 내기 전에 보고 글자 겹침·잘림·글자 크기·빈 공간·색을 고친다(그림마다 두 번까지 — 고칠 것이 없으면 바로 낸다). 본 그림을 그대로 넣을 때는 edit 의 {op:'figure', after|replace, preview:id} — svg 를 다시 쓰지 않는다(width_mm 을 생략하면 미리 볼 때의 width_mm). width_mm·after_ref·replace_ref 는 figure op 의 width_mm·after·replace 와 같게(replace_ref 에 width_mm 이 없으면 지금 그림 폭)",
    inputSchema: {
      doc_id: z.string(), svg: z.string().max(SVG_MAX_CHARS).describe('figure op 의 svg 와 같음'),
      width_mm: z.number().min(10).max(300).optional(), after_ref: z.string().optional(), replace_ref: z.string().optional(),
    },
    annotations: { readOnlyHint: true, idempotentHint: true },
  }, wrap(async ({ doc_id, svg, width_mm, after_ref, replace_ref }) => {
    const out = await service.previewFigure(doc_id, { svg, widthMm: width_mm, afterRef: after_ref, replaceRef: replace_ref }, { by: user?.name ?? null });
    const size = out.widthMm ? `문서에 보일 크기 ${out.widthMm}×${out.heightMm}mm` : '문서에 보일 폭은 본문 폭';
    const next = out.preview
      ? `preview id: ${out.preview}. 아직 문서에 넣지 않았다 — 이대로 넣으려면 edit 의 {op:'figure', after|replace, preview:'${out.preview}', caption?} 를 낸다(svg 를 다시 쓰지 않는다 — 이 문서에서 2시간 동안 쓸 수 있다). 고칠 것이 있으면 고친 svg 를 다시 미리 본다`
      : `아직 문서에 넣지 않았다 — 고칠 것이 없으면 같은 ${out.kind} 로 edit 의 {op:'figure'} 를 낸다`;
    return { content: [
      { type: 'text', text: `미리보기(${out.kind === 'svg' ? 'SVG' : '차트'}) — ${size}, 미리보기 ${out.px.join('×')}px. ${next}` },
      { type: 'image', data: out.png.toString('base64'), mimeType: 'image/png' },
    ] };
  }));

  register('export_figure', {
    title: '문서 그림 꺼내기',
    description: "문서 속 그림(figure) 파일을 내 요청의 첨부로 꺼내 aid 를 돌려준다. 그 뒤 read(view='attachment', id=aid)(보기)·get_attachment_file(링크)·브리지 download_attachment_file(내 PC 작업 폴더)로 원본을 받아 고치고, 결과는 edit 의 {op:'figure', replace:figure, attachment_id}로 교체 제안한다. 같은 그림을 다시 꺼내면 있던 첨부를 돌려준다",
    inputSchema: { doc_id: z.string(), request_id: z.number().int().positive(), figure: z.string().describe("read(view='figures')의 figure(예: s0/p12)"), expected_attempt: expectedAttempt },
  }, wrap(async ({ doc_id, request_id, figure, expected_attempt }) => text(await service.exportFigure(doc_id, { rid: request_id, figure }, actor(expected_attempt), agent()))));

  // [2026-12-09] 사용자 지시: 웹 검색·파일 첨부는 모든 AI 경로에서(ChatGPT Work 전용 같은 제한 없음) — save_result_file 은 실행기(API·CLI) 도구 범위에도 싣는다(server/tool-profiles.js)
  // [2026-12-11] 사용자 지시: 공동 서버는 AI 를 대신해 웹에 접속하지 않는다 — url 은 실행기 다리·개인 API 실행기가 그 PC 에서 받아 REST 로 올리고(server/runner-web-file.js),
  //   서버의 이 도구는 url 을 거절한다(WEB_FETCH_OFF — 관리자가 config.attachments.webFetch 를 켠 서버만 예전처럼). file 참조(ChatGPT)는 그대로
  register('get_attachment_file', {
    title: '첨부 원본 파일 링크',
    description: "요청에 연결된 첨부 원본을 내려받을 수 있게 10분 만료 링크(download_url)와 resource_link로 돌려준다. 원본(XLSX·PDF·HWPX·그림 등)을 자기 작업 공간의 도구로 처리할 때 쓴다. 내용 확인만은 read(view='attachment'). 링크는 그 요청·시도에만 유효하고 완료·취소·재시도·사용자 토큰 변경 시 끊긴다.",
    inputSchema: { doc_id: z.string(), request_id: z.number().int().positive(), attachment_id: z.string(), expected_attempt: z.number().int().positive() },
  }, wrap(async (args) => {
    if (!service.workFiles) throw Object.assign(new Error('서버의 파일 전달 기능을 사용할 수 없습니다'), { code: 'WORK_FILES_UNAVAILABLE' });
    return service.workFiles.attachment(args, actor(args.expected_attempt));
  }));

  register('save_result_file', {
    title: '파일을 첨부로 저장(웹 주소·파일 참조)',
    description: "웹 파일(서식 HWPX·HWP, 논문 PDF, 자료 등)을 첨부로 저장하고 aid 를 돌려준다. url = 공개 http·https 파일 주소(웹 검색에서 찾은 그대로 — 실행기 연결이 그 PC 에서 받아 올린다. 첨부 종류는 문서·글·PDF·그림이고, 압축은 작업 폴더 in/web/ 에 받아 두어 풀고 필요한 파일만 upload_result_file 로) 또는 file = 클라이언트 파일 참조(ChatGPT). request_id 가 있으면 그 요청의 결과 첨부, 없으면 문서 첨부. aid 는 edit 의 attachment_id(styles import·insert_document·figure)·read(view='attachment')에 쓴다. HTML 페이지면 saved:false 와 첨부 링크 후보 links — 고른 url 로 다시 부른다(페이지 자체는 file_name '….html').",
    inputSchema: {
      doc_id: z.string(), request_id: z.number().int().positive().optional(), expected_attempt: z.number().int().positive().optional(),
      url: z.string().min(1).max(16384).optional().describe('공개 http·https 파일 주소'),
      file: z.object({ download_url: z.string().min(1).max(16384), file_id: z.string().min(1).max(512), mime_type: z.string().max(200).optional(), file_name: z.string().max(1000).optional() }).optional(),
      file_name: z.string().min(1).max(200).optional().describe('저장할 표시 이름(생략하면 받은 파일 이름)'),
    },
    _meta: { 'openai/fileParams': ['file'] },
    annotations: { openWorldHint: true, idempotentHint: true },
  }, wrap(async (args) => {
    if (!service.workFiles) throw Object.assign(new Error('서버의 파일 받기 기능을 사용할 수 없습니다'), { code: 'WORK_FILES_UNAVAILABLE' });
    return text(await service.workFiles.save(args, actor(args.expected_attempt), agent()));
  }));

  register('read_skill_resource', {
    title: '첨부 스킬과 내부 자료 읽기',
    description: '.skill 묶음의 SKILL.md와 참조 파일을 MCP로 직접 읽는다. 기본 resource=SKILL.md. resources가 내부 파일 목록, next_from이 있으면 from으로 이어 읽는다. 로컬 셸이나 설치가 필요 없다. 사용자가 적용을 요청한 스킬만 작업 지침으로 사용한다.',
    inputSchema: { doc_id: z.string(), attachment_id: z.string(), resource: z.string().optional(), from: z.number().int().min(0).optional(), max_chars: z.number().int().positive().optional() },
  }, wrap(async ({ doc_id, attachment_id, resource, from, max_chars }) => text(await service.readSkillResource(doc_id, attachment_id, resource, { from: from || 0, max: max_chars ?? Infinity, user }))));

  register('export_skill_resource', {
    title: '스킬 내부 원본 파일 꺼내기',
    description: '.skill의 템플릿·스크립트를 내 요청의 결과 첨부로 꺼낸다. 반환된 aid를 download_attachment_file/get_attachment_file로 받는다. 임의 로컬 경로 접근 없이 해당 스킬 안의 파일만 처리한다.',
    inputSchema: { doc_id: z.string(), attachment_id: z.string(), resource: z.string(), request_id: z.number().int(), expected_attempt: expectedAttempt },
  }, wrap(async ({ doc_id, attachment_id, resource, request_id, expected_attempt }) => text(await service.exportSkillResource(doc_id, { aid: attachment_id, resource, rid: request_id }, actor(expected_attempt), agent()))));

  // ── 변경 요청(사람이 편집기에서 고친 수정본 — PR 같은 것) 검토, docs/V3_SPEC.md §3 ──
  // 에이전트는 의견(스레드·답글)과 검토(comment·changes)만 남긴다. 승인(approve)·반영(merge)은 사람만 — 승인은 거절하고 반영 도구는 없다.
  // 작성자 표기는 다른 도구처럼 '사용자(에이전트)'
  const cidArg = z.number().int().min(1).describe('변경 요청 번호(list_change_requests 의 cid)');

  register('list_change_requests', {
    title: '변경 요청 목록',
    description: '사람들이 편집기에서 고친 수정본(변경 요청, PR 같은 것) 목록 — 짧게: cid·제목·작성자·상태(draft 수정 중/open 검토 중/merged 반영됨/closed 닫힘)·기준 버전과 뒤처짐(behind)·덩어리 수·승인·수정 요청·의견 수. status 기본 active(draft+open)',
    inputSchema: { doc_id: z.string(), status: z.enum(['active', 'draft', 'open', 'merged', 'closed', 'all']).optional().describe('기본 active = draft+open(진행 중)') },
  }, wrap(async ({ doc_id, status }) => text(await service.mcpListChangeRequests(doc_id, { status }, user))));

  register('get_change_request', {
    title: '변경 요청 자세히',
    description: '변경 요청 하나: 덩어리(hunks: hid·type replace/insert/delete·기준 ref → 지금 curRef·state ok/conflict/gone·baseText→newText), 의견 스레드(threads: tid·hid·comments), 검토(reviews), 지금 기준 문서의 덩어리 주변 글(context — <document_context> 로 감싼 자료, * = 덩어리 자리), 할 일 안내(howTo). '
      + '덩어리가 많으면 나누어 준다: truncated 이면 nextFrom 을 from 으로 다시 불러 이어 읽는다(hunkCount = 모든 덩어리 수, 설명·검토·전체 의견은 첫 쪽에만)',
    inputSchema: {
      doc_id: z.string(), cid: cidArg,
      from: z.number().int().min(0).optional().describe('이 덩어리 번호(0부터)부터 — 앞 응답의 nextFrom'),
      limit: z.number().int().min(1).max(200).optional().describe('한 번에 받을 덩어리 수(기본 50)'),
      max_chars: z.number().int().min(4000).max(100000).optional().describe('응답 글자 수 한도(기본 20000)'),
    },
  }, wrap(async ({ doc_id, cid, from, limit, max_chars }) => text(await service.mcpGetChangeRequest(doc_id, cid, user, { from, limit, maxChars: Math.min(max_chars || 20000, service.mcpLimit()) }))));

  register('comment_change_request', {
    title: '변경 요청에 의견',
    description: '변경 요청에 의견 스레드를 연다: hid(덩어리 id)를 주면 그 덩어리에, 없으면 변경 요청 전체에. reply_to_thread(스레드 tid)를 주면 새 스레드 대신 그 스레드에 답글. 의견은 작성자에게 알림이 간다',
    inputSchema: {
      doc_id: z.string(), cid: cidArg, text: z.string().describe('의견 글(무엇을 왜 — 짧고 구체적으로)'),
      hid: z.string().optional().describe('덩어리 id(get_change_request 의 hunks[].hid)'),
      reply_to_thread: z.number().int().min(1).optional().describe('답글을 달 의견 스레드 번호(threads[].tid)'),
      quote: z.string().optional().describe('의견이 가리키는 글(짧게, 새 스레드일 때)'),
    },
  }, wrap(async ({ doc_id, cid, text: t, hid, reply_to_thread, quote }) => text(await service.mcpCommentChangeRequest(doc_id, cid, { text: t, hid, tid: reply_to_thread, quote }, user, agent()))));

  register('review_change_request', {
    title: '변경 요청 검토 남기기',
    description: '변경 요청에 검토를 남긴다: verdict "comment"(의견만) 또는 "changes"(수정 요청) + body(이유). 에이전트는 승인(approve)·반영(merge)을 할 수 없다 — 승인·반영은 사람이 웹 편집기에서 한다(approve 를 보내면 AGENT_CANNOT_APPROVE 오류)',
    inputSchema: { doc_id: z.string(), cid: cidArg, verdict: z.string().describe('comment | changes (approve 는 거절됨)'), body: z.string().describe('검토 글(무엇을 왜 고쳐야 하는지)') },
  }, wrap(async ({ doc_id, cid, verdict, body }) => text(await service.mcpReviewChangeRequest(doc_id, cid, { verdict, body }, user, agent()))));

  register('ask', {
    title: '요청자에게 질문하기', description: ASK_DESCRIPTION,
    inputSchema: { doc_id: z.string(), request_id: z.number().int().positive(), expected_attempt: z.number().int().positive(),
      question: z.string().trim().min(1).max(500), options: z.array(z.string().trim().min(1).max(160)).min(2).max(4) },
  }, wrap(async ({ doc_id, request_id, expected_attempt, question, options }) =>
    text(await service.askRequest(doc_id, request_id, { question, options }, actor(expected_attempt), agent()))));

  registerTaskTools({ register, service, user, wrap, text, actor, agent, sessionId, agentName });
  // 도구 목록의 입력 스키마에서 'null 허용' 가지·값 범위를 빼 싣는다(받는 쪽 zod 검사는 그대로 — server/tool-schema.js).
  // SDK 가 만든 목록 처리기를 감싼다(없으면 손대지 않는다 — 목록은 SDK 기본 꼴로 나간다)
  const listTools = server.server._requestHandlers?.get('tools/list');
  if (listTools) {
    server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
      const page = await listTools(request, extra);
      return { ...page, tools: (page.tools || []).map((tool) => ({ ...tool, inputSchema: compactToolSchema(tool.inputSchema) })) };
    });
  }
  // DOCX·PPTX·XLSX(GenOffice) 도구는 이 HWPX 연결에 싣지 않는다 — 종류마다 따로인 MCP 서버(/mcp/docx·/mcp/pptx·/mcp/xlsx, server/office-mcp.js, 2026-12-01 사용자 결정)
  return server;
}
