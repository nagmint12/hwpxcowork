// [hwpx-cowork] 2026-12-28 AI 클라이언트(실행기 CLI·브리지)가 스스로 거는 한도에 서버·실행기가 맞추는 값 한곳.
//   사용자 지시: '질문과 답변의 크기·서버가 가질 수 있는 프롬프트 한도 등의 수치가 너무 작게 설정돼 나는 오류를 재확인·검토 → 기능개선'
//   잰 값·출처: artifacts/runner-limits-20261228/REPORT.md
//   실행기 넷(Claude Code·Codex·Gemini CLI·Antigravity)과 API 실행기·서버 AI 가 모두 이 파일의 값을 쓴다 — 한 곳에만 다른 수를 적지 않는다.

// ── Claude Code: 도구 결과 글을 대화에 싣는 문턱 ──
// 표시가 없는 도구의 결과 글이 50,000자를 넘으면 대화에 싣지 않고 파일로 돌리고 2KB 미리보기만 모델에 준다(MAX_MCP_OUTPUT_TOKENS 를 올려도 같다 —
// CLI 2.1.358 실측: 50,000자는 그대로, 50,001자는 파일). 도구 목록 항목의 _meta['anthropic/maxResultSizeChars'] 로 도구마다 문턱을 올린다(상한 500,000자).
// 실제 실행 215건에서 기본 read(view='frame') 61~74KB · read(view='skill_draft') 80~89KB · 기관 서식 manifest 87~110KB 가 파일로 돌아가
// 모델이 Bash·python 으로 그 파일을 잘라 읽었다. 문턱을 서버 응답 한도(관리 화면 'AI 응답 크기' — limits.mcpResponseChars)와 같게 맞춘다:
// 서버가 한도 안에서 준 글은 그대로 모델에 닿고, 한도를 넘긴 글만 Claude Code 가 파일로 돌린다. 다른 클라이언트는 모르는 _meta 를 무시한다.
export const RESULT_SIZE_META = 'anthropic/maxResultSizeChars';
export const CLAUDE_RESULT_INLINE_CHARS = 50_000;   // 표시가 없을 때의 문턱(Claude Code 기본)
export const CLAUDE_RESULT_MAX_CHARS = 500_000;     // 표시로 올릴 수 있는 상한
/** 도구 목록 항목에 실을 _meta — limit = 서버 응답 한도(자) */
export function resultSizeMeta(limit) {
  const n = Math.floor(Number(limit));
  return { [RESULT_SIZE_META]: Math.min(CLAUDE_RESULT_MAX_CHARS, Math.max(CLAUDE_RESULT_INLINE_CHARS, Number.isFinite(n) ? n : 0)) };
}

// ── 도구 호출 하나를 기다리는 시간(실행기 넷이 함께 쓰는 브리지 · API 실행기 · 서버 AI + CLI 쪽 값) ──
// 2분이던 때: 긴 문서의 큰 edit 이 서버에서는 끝났는데(12-18 ops 160개 178.9초 · 12-19 137개 123.7초) 브리지가 먼저 끊어 모델이
// '서버가 켜져 있는지 확인' 오류를 받고 같은 일을 다시 했다(Codex 는 CLI 의 tool_timeout_sec=120 으로 같은 일 — 기록 37건, 그중 35건은 옛 edit_workspace).
//
// 진행 알림(server/tool-progress.js): 서버는 일하는 동안 20초마다 '아직 일하는 중'을 알린다. 받는 쪽은 알림이 올 때마다 시계를 되돌려
//   · 살아 있는 일은 끝까지(모두 30분까지) 기다리고
//   · 아무 신호가 없으면 5분 뒤에 끊는다(서버가 한 문서를 붙들고 오래 계산하면 그동안 알림도 못 보낸다 — 기록의 최대가 178.9초라 5분이면 그보다 넉넉하다).
// 알림을 모르는 앞 판 서버에는(features.toolProgress 없음) 고정 10분.
export const TOOL_PROGRESS_EVERY_MS = 20_000;
export const TOOL_IDLE_TIMEOUT_MS = 300_000;
export const TOOL_CALL_TIMEOUT_MS = 600_000;
export const TOOL_TOTAL_TIMEOUT_MS = 1_800_000;
// CLI 쪽 값은 브리지보다 조금 길게 둔다 — 시간 초과가 나면 브리지의 안내 글(반영됐을 수 있으니 먼저 읽어 보라)이 모델에 닿게.
export const CLI_TOOL_TIMEOUT_SEC = TOOL_TOTAL_TIMEOUT_MS / 1000 + 30;

/**
 * MCP SDK 클라이언트의 callTool 옵션 — 도구를 부르는 모든 길(브리지·API 실행기·서버 AI)이 이것을 쓴다.
 * progress = 서버가 진행 알림을 보내는가(/api/config 의 features.toolProgress). onProgress = 받은 알림을 넘길 곳(없어도 시계는 되돌린다).
 * timing 으로 값을 바꾼다(시험): { callTimeoutMs, idleTimeoutMs, totalTimeoutMs }
 */
export function toolCallOptions({ progress = false, signal, onProgress = null, timing = {} } = {}) {
  const base = signal ? { signal } : {};
  if (!progress) return { ...base, timeout: timing.callTimeoutMs ?? TOOL_CALL_TIMEOUT_MS };
  return { ...base, timeout: timing.idleTimeoutMs ?? TOOL_IDLE_TIMEOUT_MS, resetTimeoutOnProgress: true, maxTotalTimeout: timing.totalTimeoutMs ?? TOOL_TOTAL_TIMEOUT_MS,
    onprogress: (p) => { try { onProgress?.(p); } catch { /* 알림 넘기기는 부가 기능 — 도구 호출은 그대로 */ } } };
}

// ── Gemini CLI: 도구 결과 글 한 덩이를 모델에 보이는 문턱 ──
// 0.66 은 글이 한 덩이뿐이고 4만 자를 넘으면 앞 8천·뒤 3.2만 자만 남기고, 덩이마다 64KB(한글만이면 약 2.2만 자)를 넘는 뒤를 버린다(설정으로 바꿀 수 없는 상수 —
// 실제 CLI + 가짜 모델: 한글 39,000자 → 21,764자, 네 덩이로 나누면 61,360자 모두. test-lab/cases/runner/gemini_cli_wire.test.mjs).
// CLI 는 덩이들을 줄바꿈으로 이어 모델에 주므로, 줄 끝에서 나누면 모델이 읽는 글은 나누기 전과 같다(server/bridge.js 가 Gemini CLI 에만 쓴다)
export const GEMINI_PART_BYTES = 39_000;   // 바이트로 재면 4만 자와 64KB 를 함께 지킨다
/** 글 덩이를 bytes 아래 여러 덩이로 — 줄 끝에서 나누고(그 줄바꿈은 뺀다), 한 줄이 그보다 길면 글자 사이에서 나눈다. 그림 같은 다른 덩이는 그대로 */
export function splitTextParts(content, bytes = GEMINI_PART_BYTES) {
  if (!Array.isArray(content)) return content;
  return content.flatMap((part) => {
    if (part?.type !== 'text' || typeof part.text !== 'string' || Buffer.byteLength(part.text) <= bytes) return [part];
    const out = []; let lines = []; let size = 0; const flush = () => { if (lines.length) out.push(lines.join('\n')); lines = []; size = 0; };
    for (const line of part.text.split('\n')) {
      const n = Buffer.byteLength(line);
      if (n > bytes) { flush(); let piece = ''; let m = 0; for (const ch of line) { const c = Buffer.byteLength(ch); if (m + c > bytes) { out.push(piece); piece = ''; m = 0; } piece += ch; m += c; } lines = [piece]; size = m; continue; }
      if (lines.length && size + 1 + n > bytes) flush();
      size += n + (lines.length ? 1 : 0); lines.push(line);
    }
    flush();
    return out.map((text) => ({ ...part, text }));
  });
}

// ── Claude Code: 자동 요약(auto-compact)을 재는 창 ──
// CLI 2.1.334 부터 100만 토큰 모델(Opus 4.7 이후·Fable·Sonnet 5 이후)의 기본이 40만 토큰이라 약 36.7만 토큰에서 대화를 요약으로 바꾼다(문서에 적힌 까닭: 긴 세션의 비용).
// 기관 서식 학습+작성은 30만~75만 토큰까지 가서(12-19 실측) 일하는 도중 지시문·skill·문서 틀이 요약됐다(12-24 실측 370,973 → 14,537 토큰 · 12-28 369,259 → 15,498 토큰).
// CLAUDE_CODE_AUTO_COMPACT_WINDOW 로 모델 창까지 쓰게 한다(값은 모델의 실제 창으로 눌린다 — 20만 창 모델은 그대로).
export const CLAUDE_AUTO_COMPACT_WINDOW = 1_000_000;
/** 사용자가 정한 창 값: Claude Code 가 받는 꼴(숫자 · 400k · 1M)이고 10만 이상이면 그대로, 아니면 null */
export function autoCompactWindow(value) {
  const m = typeof value === 'string' ? /^([1-9]\d*)(k|m)?$/i.exec(value.trim()) : null;
  if (!m) return null;
  const n = Number(m[1]) * ({ k: 1000, m: 1_000_000 }[(m[2] || '').toLowerCase()] || 1);
  return Number.isSafeInteger(n) && n >= 100_000 ? value.trim() : null;
}
// 이어 쓰는 대화를 요청 사이에 미리 요약하는 기능은 두지 않는다(2026-12-29 사용자 결정).
