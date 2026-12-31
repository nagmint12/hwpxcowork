// [hwpx-cowork 2026-12-19] Mac 판(macOS 12.1 이상) 앱 코드 고침 — Mac 빌드의 사본(desktop-source·payload)에만 넣는다.
// 개발 deploy/desktop 은 Windows 앱의 원본이라 바꾸지 않는다 — Mac 만의 차이는 여기 표에만 둔다.
// 찾을 글이 정확히 한 번 없으면 멈춘다(원본이 바뀌었으면 이 고침을 다시 맞춘다).
import fs from 'node:fs';
import path from 'node:path';

// 지금 판 CLI 의 Mac 실행 파일 최소 OS(2026-12-19 npm 꾸러미의 Mach-O LC_BUILD_VERSION 으로 잼):
//   Codex 0.169.0 = arm64 11.0 · x64 10.12(음성 기능만 14.0 — 실행기는 쓰지 않음), Gemini CLI 0.66.0 = Node 22 위 JS(node-pty 11.0),
//   Claude Code 2.1.323 = 13.0. Antigravity 는 macOS 12 에서 확인하지 않았다.
export const MAC12_BLOCKED_AI = Object.freeze(['claude-code', 'antigravity']);
export const MAC12_AI_MESSAGE = 'macOS 12에서는 Codex·Gemini CLI 실행기를 쓸 수 있습니다. Claude Code는 macOS 13 이상이 필요하고, Antigravity는 macOS 12에서 확인하지 않았습니다.';

const SUPPORT_OLD = `export function desktopAiSupport(platform, darwinRelease = '') {
  const major = Number.parseInt(darwinRelease, 10);
  const available = platform !== 'darwin' || (Number.isFinite(major) && major >= 22);
  return { available, minimumMacos: '13.0', message: available ? '' : 'macOS 12에서는 문서 편집과 개인 서버를 사용할 수 있습니다. 현재 구독 AI 연결은 macOS 13 이상에서 지원합니다.' };
}`;
const SUPPORT_NEW = `// [hwpx-cowork 2026-12-19 Mac 판] macOS 12(darwin 21)에서도 실행 파일 최소 OS 가 맞는 Codex(11.0)·Gemini CLI(Node 22)는 쓴다.
// provider 를 주지 않으면 앱 전체(메뉴·실행기 창)를 켤지 — macOS 12 에서도 켠다. 실행기마다는 provider 로 다시 묻는다.
export function desktopAiSupport(platform, darwinRelease = '', provider = '') {
  const major = Number.parseInt(darwinRelease, 10);
  if (platform !== 'darwin' || (Number.isFinite(major) && major >= 22)) return { available: true, minimumMacos: '12.0', message: '' };
  if (major === 21) {
    const blocked = ${JSON.stringify(MAC12_BLOCKED_AI)}.includes(provider);
    return { available: !blocked, minimumMacos: '12.0', message: blocked ? ${JSON.stringify(MAC12_AI_MESSAGE)} : '' };
  }
  return { available: false, minimumMacos: '12.0', message: '이 macOS에서는 AI 실행기를 쓸 수 없습니다(macOS 12 이상 필요).' };
}`;

/** 고칠 자리 — [파일(앱 코드 기준), 찾을 글, 바꿀 글, 까닭] */
export const DESKTOP_PATCHES = Object.freeze([
  ['package.json', '"distribution": "portable"', '"distribution": "installed"',
    '설치한 앱과 같은 프로필(~/Library/Application Support/Hwpx Cowork)·첫 실행 사용 방식 고르기'],
  ['main.mjs', 'const patchesOn = app.isPackaged && installedProduct &&', "const patchesOn = process.platform !== 'darwin' && app.isPackaged && installedProduct &&",
    'GitHub 패치는 Windows 앱 묶음의 것 — Mac 판에서는 받지 않는다([업데이트 확인…]은 릴리스 페이지를 연다)'],
  ['cli-versions.mjs', SUPPORT_OLD, SUPPORT_NEW, 'macOS 12 에서 실행기마다 판정(Codex·Gemini CLI 켬, Claude Code·Antigravity 막음)'],
  ['host.mjs', 'support: () => ({ available: this.state.aiSupported, message: this.state.aiSupportMessage }),',
    "support: (ai) => (ai ? desktopAiSupport(process.platform, os.release(), ai) : { available: this.state.aiSupported, message: this.state.aiSupportMessage }),",
    '실행기를 켤 때 그 AI 로 판정'],
  ['host.mjs', "  const oldPath = Object.entries(clean).find(", "  if (!clean.USER) { try { clean.USER = os.userInfo().username; } catch { /* 계정 정보 없음 */ } }\n  const oldPath = Object.entries(clean).find(",
    '앱이 띄우는 서버·실행기·로그인 명령이 모두 같은 USER 를 쓰게(2026-12-31) — 로그인과 로그인 확인의 USER 가 다르면 로그인해도 다시 요구한다'],
  ['runners.mjs', 'const support = this.#support() || {};', 'const support = this.#support(runner.ai) || {};', '실행기를 켤 때 그 AI 로 판정'],
  ['desktop-ai.mjs', 'const support = desktopAiSupport(process.platform, os.release());', 'const support = desktopAiSupport(process.platform, os.release(), provider);',
    'CLI 설치·로그인도 그 AI 로 판정'],
]);

function swapOnce(file, from, to) {
  const text = fs.readFileSync(file, 'utf8');
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`Mac 판 고침: ${file} 에서 찾을 글이 ${n}번 있습니다(정확히 한 번이어야 함): ${from.slice(0, 80)}`);
  fs.writeFileSync(file, text.replace(from, () => to));
}

/**
 * desktopSource = Electron 앱 코드 사본(deploy/desktop 복사본), payloadApp = 서버 묶음의 app 폴더(scripts/cli-versions.mjs·desktop-ai.mjs 사본이 있다).
 * 돌려주는 값은 고친 자리 목록(BUILD-INFO 에 적는다).
 */
export function applyMacDesktopPatches({ desktopSource, payloadApp = null }) {
  const done = [];
  for (const [rel, from, to, why] of DESKTOP_PATCHES) {
    swapOnce(path.join(desktopSource, rel), from, to);
    done.push({ file: `desktop-source/${rel}`, why });
  }
  if (payloadApp) {
    // 서버 묶음 쪽 사본(package-macos-personal 이 deploy/desktop 에서 복사한 것) — 같은 고침
    for (const rel of ['cli-versions.mjs', 'desktop-ai.mjs']) {
      const [, from, to, why] = DESKTOP_PATCHES.find(([r]) => r === rel);
      swapOnce(path.join(payloadApp, 'scripts', rel), from, to);
      done.push({ file: `payload/app/scripts/${rel}`, why });
    }
  }
  return done;
}
