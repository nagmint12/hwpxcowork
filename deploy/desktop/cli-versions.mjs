// Current CLI isolation flags are required by the server; older CLI versions
// cannot replace them. Monterey keeps editing/server features without local AI.
export function desktopAiSupport(platform, darwinRelease = '') {
  const major = Number.parseInt(darwinRelease, 10);
  const available = platform !== 'darwin' || (Number.isFinite(major) && major >= 22);
  return { available, minimumMacos: '13.0', message: available ? '' : 'macOS 12에서는 문서 편집과 개인 서버를 사용할 수 있습니다. 현재 구독 AI 연결은 macOS 13 이상에서 지원합니다.' };
}
// 2026-12-23 판을 고정하지 않는다 — 고정하면 새 모델이 앱을 새로 배포할 때까지 나오지 않는다. 설치 뒤에는 실행기가 쉬는 동안 올린다
// (server/cli-update.js — Claude Code·Codex. Gemini CLI 는 아직 없음)
export function desktopCliPackages() {
  return {
    codex: '@openai/codex@latest',
    'claude-code': '@anthropic-ai/claude-code@latest',
    'gemini-cli': '@google/gemini-cli@latest',
  };
}
/** Android 는 공식 실행 파일의 로더를 고쳐 쓴다(deploy/android/host/claude-install.mjs) — 확인한 판만 */
export const ANDROID_CLAUDE_VERSION = '2.1.323';
/** [hwpx-cowork 2026-12-02] Antigravity CLI(`agy`) 공식 설치 스크립트 주소(npm 패키지 대신 공식 바이너리 설치기 사용) */
export const ANTIGRAVITY_INSTALLERS = Object.freeze({
  win32: 'https://antigravity.google/cli/install.ps1',
  posix: 'https://antigravity.google/cli/install.sh',
});
