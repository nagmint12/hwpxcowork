// MCP 도구 노출 범위(프로필) — 실행기 허용 목록의 단일 출처(docs/MCP_TOOLSET_PLAN_2026-11-03.md §4.7·§10.3).
// 2026-12-03 사용자 지시: MCP 는 v3 하나다(예전 연결 v1·새 연결 v2·얇은 흐름 lean 은 지웠다 — 사본 backups/mcp-v3-only_2026-12-03/).
// API 실행기(OpenAI·Claude·Gemini API — 개인 실행기·서버 개인 키·서버 공용 AI)와 CLI 실행기(Codex·Claude Code·Gemini CLI·Antigravity)가 같은 목록을 읽는다.
// 실행기는 문서·요청·시도를 고정(bind)하고, 사람이 정할 일(반영·수락·거절·되돌리기)은 맡지 않는다.

/** MCP 연결은 하나 — v3(작업 도구 task·read·ask·edit·finish, 표는 TSV). 예전 이름(v1·v2·lean)을 밝혀도 이것으로 연다 */
export const MCP_SURFACE = 'v3';
/** 작업 도구 연결인가 — 이제 'v3' 하나(그 밖의 값은 연결이 아니다) */
export const isTaskSurface = surface => surface === MCP_SURFACE;

/** 개인 브리지(--files-dir)의 내 PC 작업 폴더 파일 도구 */
export const LOCAL_FILES = Object.freeze(['download_attachment_file', 'upload_result_file']);

/**
 * API 실행기의 도구(server/mcp2.js 의 tools=core 에서 task 를 뺀 것): 작업 도구(read·ask·edit·finish)와 그림·스킬 파일 도구.
 * task(맡기 + 요청 내용)는 주지 않는다 — 실행기가 맡고 요청 내용(brief)을 첫 입력에 싣는다. 서버 AI 의 선점(서버 실행 표)은 task 로 맡을 수 없다(CLAIMED).
 * download_attachment_file·upload_result_file 은 내 PC 브리지 도구라 API 에는 없다(만든 파일은 실행기가 결과 첨부로 저장 — api-responses-agent).
 * [2026-12-09] save_result_file(웹 주소 → 첨부)은 모든 실행기에 준다 — 사용자 지시: 모든 경로에서 웹 검색·파일 첨부, ChatGPT Work 전용 같은 제한 없음
 * 이름은 server/mcp2.js(TASK_TOOLS·CORE_KEEP)와 같아야 한다 — 개인 실행기 ZIP 에 mcp2.js 가 없어 여기 적는다(tests/api_mcp_v2.test.mjs 가 대조)
 */
export const API_TOOLS = Object.freeze(['read', 'ask', 'edit', 'finish', 'preview_figure', 'export_figure', 'read_skill_resource', 'export_skill_resource', 'save_result_file']);
/** CLI 실행기(브리지 — server/codex-mcp.js): 요청을 고정하지 않는 읽기 도구와 요청·시도를 고정하는 도구 */
export const CLI_READ = Object.freeze(['read', 'preview_figure', 'read_skill_resource', 'download_attachment_file']);
export const CLI_REQUEST = Object.freeze(['task', 'ask', 'edit', 'finish', 'export_figure', 'export_skill_resource', 'upload_result_file', 'save_result_file']);

export const TOOL_PROFILES = Object.freeze({
  // API 실행기: 요청 내용은 실행기가 첫 입력에 싣고, 쓰기·완료는 edit(done)·finish 가 한다
  api: API_TOOLS,
  // CLI 실행기: 같은 작업 도구 + task(맡은 시간 늘리기·요청 내용 다시 받기) + 내 PC 작업 폴더 파일
  cli: Object.freeze([...CLI_READ, ...CLI_REQUEST]),
});

/**
 * 실행기에 주지 않는 v3 도구와 그 까닭. 새 MCP 도구는 프로필 또는 여기 중 한 곳에 넣는다(tests/api_tool_providers.test.mjs 가 빠진 도구를 잡는다)
 */
export const RUNNER_EXCLUDED = Object.freeze({
  create_document: '배정 문서 외 새 문서 생성 — 사용자 명시 요청용',
  list_documents: '다른 문서',
  update_memo: '남의 메모 고치기', delete_memo: '메모 지우기',
  // 2026-12-09: 'ChatGPT 전용'이라서가 아니라 겹치는 길이 있어서 — 실행기는 첨부를 read(view='attachment')·브리지 download_attachment_file 로 받는다
  get_attachment_file: '첨부 링크 — 실행기는 read(view=attachment)·download_attachment_file 로 받는다',
  list_change_requests: '요청 밖 작업(변경 요청 검토)', get_change_request: '요청 밖 작업(변경 요청 검토)', comment_change_request: '요청 밖 작업(변경 요청 검토)', review_change_request: '요청 밖 작업(변경 요청 검토)',
});

/** 시각화·그림을 맡긴 지시인지(그림 없이 끝나면 이유를 남긴다 — api-tool-loop) */
export const visualRequest = instruction => /시각화|그래프|차트|도식|다이어그램|흐름도|순서도|개념도|구조도|모식도|인포그래픽|그림.*(?:그려|생성|만들|작성|수정|바꿔|바꾸|변환|교체|옮겨)|(?:그려|생성|만들|작성|수정|교체).*그림|그림으로|visuali[sz]|plot|chart|diagram/i.test(instruction || '');

/** 같은 실행 안의 같은 호출은 한 번만 저장하는 쓰기(첨부 꺼내기·결과 파일) — edit 는 서버가 한 호출을 다 저장하거나 하나도 저장하지 않는다 */
export const isWriteTool = name => ['export_figure', 'export_skill_resource', 'upload_result_file', 'create_file', 'save_result_file'].includes(name);
