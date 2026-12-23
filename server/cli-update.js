// [hwpx-cowork] 2026-12-23 실행기가 쉬는 동안 이 PC 의 공식 CLI(Claude Code·Codex)를 새 판으로 올린다(사용자 지시 — 새 모델마다 실행기를 배포하지 않게).
// 모델 목록은 설치된 CLI 가 알려 주므로(claude-cli-ai.js listClaudeModels · codex-ai.js listCodexModels) CLI 가 옛 판이면 새 모델이 웹에 나오지 않는다.
// 부르는 곳은 server/worker.js 의 drain 하나 — 맡은 요청이 없을 때만, 끝날 때까지 새 요청을 맡지 않는다.
//   npm 설치  : 실행기가 실제로 쓰는 그 설치 폴더(prefix)에 npm 으로 새 판을 넣는다
//   공식 설치 : claude update(Claude Code 만 — npm 이 아닌 Codex 는 건드리지 않는다)
//   설치 뒤 실행기의 준비 점검(check)을 다시 해서 실행되지 않거나 실행기에 필요한 옵션이 빠진 판이면 앞 판으로 되돌리고, 그 판은 다시 넣지 않는다
//   그 밖(앱 안에 든 것·패키지 관리자·Android·직접 둔 파일)은 건드리지 않는다
// 끄기: HWPX_COWORK_CLI_UPDATE=0, 또는 ~/.claude/settings.json 의 env 에 DISABLE_AUTOUPDATER·DISABLE_UPDATES, Codex 는 config.toml 의 check_for_update_on_startup = false.
//   실행기의 환경 변수 DISABLE_AUTOUPDATER 는 보지 않는다 — Claude 앱이 제 하위 프로세스에 늘 넣어, 거기서 띄운 실행기가 물려받는다.
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from './codex-ai.js';

const PRODUCTS = Object.freeze({
  'claude-code': Object.freeze({ scope: '@anthropic-ai', name: 'claude-code', command: 'claude', label: 'Claude Code' }),
  codex: Object.freeze({ scope: '@openai', name: 'codex', command: 'codex', label: 'Codex' }),
});
// 준비 점검이 이 코드면 새 판을 쓸 수 없다(로그인·통신 문제는 판 탓이 아니므로 되돌리지 않는다)
const BROKEN = new Set(['CODEX_UNSUPPORTED', 'CODEX_NOT_FOUND']);
const rejected = new Map();   // 되돌린 판 — 더 새 판이 나올 때까지 건너뛴다
const STEP_MS = 60 * 1000;
const INSTALL_MS = 10 * 60 * 1000;
const LOCK_STALE_MS = 25 * 60 * 1000;   // 설치 + 되돌리기의 시간 한도보다 길게
const versionOf = (text) => /(\d+\.\d+\.\d+)/.exec(String(text || ''))?.[1] || null;
const isOn = (v) => v === true || (v != null && !['', '0', 'false', 'no', 'off'].includes(String(v).trim().toLowerCase()));

/** a 가 b 보다 새 판인가(숫자 세 자리) */
export function newerVersion(a, b) {
  const x = String(a).split('.').map(Number); const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** 실행기가 띄우는 파일 → 설치 방식 { kind: 'npm', prefix } | { kind: 'native' } | { kind: 'other' } */
export async function cliInstallKind(product, launch, { env = process.env, platform = process.platform } = {}) {
  const { scope, name, command } = PRODUCTS[product];
  if (env.ANDROID_ROOT) return { kind: 'other' };   // Android 앱은 실행 파일을 고쳐 감싼다(deploy/android/host/claude-install.mjs)
  let file = launch.args?.[0] && /\.(c|m)?js$/i.test(launch.args[0]) ? launch.args[0] : launch.file;
  const home = env.USERPROFILE || env.HOME || '';
  const same = (a, b) => (platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  const atLocalBin = !!home && same(path.dirname(path.resolve(file)), path.join(path.resolve(home), '.local', 'bin'));
  try { file = await fs.realpath(file); } catch { return { kind: 'other' }; }
  const parts = file.split(path.sep);
  const at = parts.findIndex((p, i) => p === 'node_modules' && parts[i + 1] === scope && parts[i + 2] === name);
  if (at > 0) {
    // npm -g 의 자리: Windows <prefix>/node_modules, 그 밖 <prefix>/lib/node_modules. 프로젝트의 node_modules 등은 건드리지 않는다
    if (platform !== 'win32' && parts[at - 1] !== 'lib') return { kind: 'other' };
    const prefix = parts.slice(0, platform === 'win32' ? at : at - 1).join(path.sep);
    const shim = platform === 'win32' ? path.join(prefix, `${command}.cmd`) : path.join(prefix, 'bin', command);
    return prefix && existsSync(shim) ? { kind: 'npm', prefix, folder: parts.slice(0, at + 3).join(path.sep) } : { kind: 'other' };
  }
  const native = product === 'claude-code' && atLocalBin && existsSync(path.join(home, '.local', 'share', 'claude', 'versions'));
  return { kind: native ? 'native' : 'other' };
}

/** 사용자가 업데이트를 껐는가 */
export async function updateTurnedOff(product, env = process.env) {
  if (env.HWPX_COWORK_CLI_UPDATE != null && env.HWPX_COWORK_CLI_UPDATE !== '' && !isOn(env.HWPX_COWORK_CLI_UPDATE)) return true;
  const home = env.USERPROFILE || env.HOME;
  if (product === 'codex') {
    const dir = env.CODEX_HOME || (home ? path.join(home, '.codex') : null);
    try { return !!dir && /^\s*check_for_update_on_startup\s*=\s*false\b/m.test(await fs.readFile(path.join(dir, 'config.toml'), 'utf8')); } catch { return false; }
  }
  const dir = env.CLAUDE_CONFIG_DIR || (home ? path.join(home, '.claude') : null);
  if (!dir) return false;
  try {
    const set = JSON.parse(await fs.readFile(path.join(dir, 'settings.json'), 'utf8'))?.env || {};
    return isOn(set.DISABLE_AUTOUPDATER) || isOn(set.DISABLE_UPDATES);
  } catch { return false; }
}

/** npm 을 셸 없이 띄우는 꼴. Node 와 함께 있거나 PATH 에 있는 npm-cli.js. 없으면 null */
export function npmLaunch(env = process.env, execPath = process.execPath) {
  const envPath = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
  for (const dir of [path.dirname(execPath), ...envPath.split(path.delimiter).filter(Boolean)]) {
    for (const rel of ['node_modules/npm/bin/npm-cli.js', '../lib/node_modules/npm/bin/npm-cli.js']) {
      const file = path.resolve(dir, rel);
      if (existsSync(file)) return { file: execPath, args: [file] };
    }
  }
  return null;
}

/** Windows 에서 돌고 있는 실행 파일은 쓰기로 열리지 않는다 → 누가 쓰는 중이면 npm 이 폴더를 바꾸지 못하므로 미룬다 */
async function inUse(file) {
  let handle;
  try { handle = await fs.open(file, 'r+'); return false; }
  catch (e) { return ['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY'].includes(e.code); }
  finally { await handle?.close().catch(() => {}); }
}

/** 설치 폴더 안의 실행 파일(Codex 는 node 가 띄우는 codex.js 뒤에 실제 .exe 가 따로 있다) 가운데 쓰는 중인 것이 있는가 */
async function packageInUse(folder) {
  for (const e of await fs.readdir(folder, { recursive: true, withFileTypes: true })) if (e.isFile() && /\.exe$/i.test(e.name) && await inUse(path.join(e.parentPath, e.name))) return true;
  return false;
}

const lockFile = (dir, product) => path.join(dir, `hwpx-cowork-${product}-update.lock`);
/** 이 PC 의 다른 실행기가 CLI 를 바꾸는 중인가 — 그동안은 요청을 맡지 않는다(CLI 가 잠깐 없을 수 있다) */
export async function cliUpdateRunning(product, { lockDir = os.tmpdir() } = {}) {
  try { return Date.now() - (await fs.stat(lockFile(lockDir, product))).mtimeMs < LOCK_STALE_MS; } catch { return false; }
}
async function takeLock(dir, product) {
  if (!await cliUpdateRunning(product, { lockDir: dir })) await fs.unlink(lockFile(dir, product)).catch(() => {});   // 끊긴 실행이 남긴 것
  try { await fs.writeFile(lockFile(dir, product), String(process.pid), { flag: 'wx' }); return true; } catch { return false; }
}

/**
 * 새 판이 있으면 올린다. 던지지 않는다.
 *  resolve() → 실행기가 쓰는 { file, args } · env = 걸러 낸 환경(claudeEnvironment) · userEnv = 끄기 설정을 볼 원래 환경
 *  verify() → 실행기 준비 점검 { ready, code }(claude-cli-ai.js checkClaudeCode · codex-ai.js checkCodex)
 *  signal 은 확인 단계에만 쓴다 — 설치를 중간에 끊으면 CLI 가 깨진 채 남는다
 *  → { status: 'updated'|'current'|'busy'|'off'|'unsupported'|'failed', from?, to?, reason? }
 */
export async function updateCli(product, { resolve, verify, env, userEnv = process.env, spawn, signal, platform = process.platform, lockDir = os.tmpdir(), npm = npmLaunch(userEnv) } = {}) {
  const { scope, name, label } = PRODUCTS[product]; const PACKAGE = `${scope}/${name}`;
  if (await updateTurnedOff(product, userEnv)) return { status: 'off' };
  const childEnv = { ...env }; delete childEnv.DISABLE_AUTOUPDATER;
  const run = (launch, args, timeoutMs = STEP_MS, stop = signal) => runProcess(launch, args, { spawn, env: childEnv, signal: stop, timeoutMs, outputLimit: 1024 * 1024 });
  const installed = async () => {
    try { const r = await run(await resolve(), ['--version'], STEP_MS, null); return r.code === 0 ? versionOf(r.stdout) : null; } catch { return null; }
  };
  const usable = async () => { const s = await verify?.(); return !BROKEN.has(s?.code); };
  let locked = false; let from = null;
  try {
    const launch = await resolve();
    const kind = await cliInstallKind(product, launch, { env: userEnv, platform });
    if (kind.kind === 'other') return { status: 'unsupported' };
    // claude update 는 늘 최신을 받으므로, 되돌린 뒤에는 실행기를 다시 켤 때까지 쉰다
    if (kind.kind === 'native' && rejected.has(product)) return { status: 'current' };
    if (kind.kind === 'npm' && !npm) return { status: 'unsupported', reason: 'npm 을 찾지 못했습니다' };
    from = await installed();
    if (!from) return { status: 'failed', reason: '지금 판을 확인하지 못했습니다' };
    let to = null;
    if (kind.kind === 'npm') {
      const view = await run(npm, ['view', `${PACKAGE}@latest`, 'version', '--json']);
      to = view.code === 0 ? /^\s*"?(\d+\.\d+\.\d+)"?\s*$/.exec(view.stdout)?.[1] || null : null;   // 시험판(-alpha 등)은 받지 않는다
      if (!to) return { status: 'failed', from, reason: '새 판을 확인하지 못했습니다' };
      if (!newerVersion(to, from) || rejected.get(product) === to) return { status: 'current', from };
    }
    if (signal?.aborted) return { status: 'busy', from };
    if (kind.kind === 'npm' && platform === 'win32' && await packageInUse(kind.folder)) return { status: 'busy', from, to };
    locked = await takeLock(lockDir, product);
    if (!locked) return { status: 'busy', from, to };
    if (kind.kind === 'native') {
      const res = await run(launch, ['update'], INSTALL_MS, null);
      const now = await installed();
      if (now && newerVersion(now, from)) {
        if (await usable()) return { status: 'updated', from, to: now };
        rejected.set(product, now);
        await run(launch, ['install', from], INSTALL_MS, null).catch(() => null);
        return { status: 'failed', from, to: now, reason: `새 판(${now})이 이 실행기와 맞지 않아 ${await installed() || '?'} 판을 씁니다` };
      }
      return res.code === 0 && now ? { status: 'current', from } : { status: 'failed', from, reason: 'claude update 가 끝나지 못했습니다' };
    }
    const install = (version) => run(npm, ['install', '--global', '--prefix', kind.prefix, '--no-audit', '--no-fund', `${PACKAGE}@${version}`], INSTALL_MS, null).catch(() => null);
    await install(to);
    let now = await installed();
    if (now === to && await usable()) return { status: 'updated', from, to };
    if (now !== from) { if (now === to) rejected.set(product, to); await install(from); now = await installed(); }
    return { status: 'failed', from, to, reason: now ? `새 판(${to}) 대신 ${now} 판을 씁니다` : `${label} 가 실행되지 않습니다. npm install -g ${PACKAGE} 로 다시 설치해 주세요` };
  } catch (e) {
    return { status: e?.code === 'ABORTED' ? 'busy' : 'failed', from, reason: e?.code === 'ABORTED' ? undefined : '업데이트를 확인하지 못했습니다' };
  } finally { if (locked) await fs.unlink(lockFile(lockDir, product)).catch(() => {}); }
}
