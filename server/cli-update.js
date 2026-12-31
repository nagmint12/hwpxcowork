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
import { spawn as nodeSpawn } from 'node:child_process';
import syncFs, { existsSync } from 'node:fs';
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
const LOCK_ORPHAN_MS = 60 * 1000;
const alive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return true; try { process.kill(pid, 0); return true; } catch (e) { return e.code !== 'ESRCH'; } };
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

// ── CLI 찾기(2026-12-28 — 다른 PC 에서 PATH 에 없는 데스크톱 앱의 Codex 를 '설치되지 않음'으로 본 것) ──
// 실행기 셋(codex-ai·claude-cli-ai·google-cli-ai)과 웹 편집기·크롬 확장의 연결 프로그램이 모두 이 자리 목록을 쓴다.
const FOUND_BY = Object.freeze({
  claude: { npm: '@anthropic-ai/claude-code', extension: /^anthropic\.claude-code-/i, inside: ['resources', 'native-binary'] },
  codex: { npm: '@openai/codex', extension: /^openai\.chatgpt-/i, inside: ['bin', /^windows-/i] },
  gemini: { npm: '@google/gemini-cli' },
  agy: {},
});
const listed = folder => { try { return syncFs.readdirSync(folder); } catch { return []; } };
/** 글(그대로)과 정규식(그 이름의 폴더 모두)으로 적은 자리 → 폴더들 */
const spread = (base, ...steps) => steps.reduce((all, step) => all.flatMap(at => (typeof step === 'string' ? [path.join(at, step)] : listed(at).filter(name => step.test(name)).map(name => path.join(at, name)))), base ? [base] : []);
function npmrcPrefix(home, env) {
  let text = ''; try { text = syncFs.readFileSync(path.join(home, '.npmrc'), 'utf8'); } catch { return null; }
  const raw = /^\s*prefix\s*=\s*(.+?)\s*$/m.exec(text)?.[1]; if (!raw) return null;
  return raw.replace(/^(["'])(.*)\1$/, '$2').replace(/\$\{(\w+)\}/g, (_, key) => env[key] || '').replace(/^~(?=[\\/])/, () => home);
}

/**
 * claude·codex·agy·gemini 실행 파일이 있을 만한 폴더를 차례로 꺼낸다 — PATH, 공식 설치, npm 등 패키지 관리자, 데스크톱 앱, 편집기 확장.
 * 판마다 바뀌는 폴더 이름(앱의 해시·판 번호)은 적지 않고 훑으며, 여럿이면 실행 파일이 가장 새것부터. 이름이 다른 명령은 PATH 와 공식 설치 자리만 본다.
 */
export function* cliFolders(command, env = process.env, platform = process.platform) {
  const get = name => Object.entries(env).find(([key]) => key.toLowerCase() === name)?.[1] || '';
  yield* get('path').split(path.delimiter).map(folder => folder.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);
  const name = String(command).replace(/\.(exe|cmd)$/i, '').toLowerCase();
  const from = Object.hasOwn(FOUND_BY, name) ? FOUND_BY[name] : null;
  const windows = platform === 'win32', files = windows ? [name + '.exe', name + '.cmd'] : [name];
  const newest = folders => folders.map(folder => ({ folder, time: Math.max(-1, ...files.map(file => { try { const s = syncFs.statSync(path.join(folder, file)); return s.isFile() ? s.mtimeMs : -1; } catch { return -1; } })) }))
    .filter(x => x.time >= 0).sort((a, b) => b.time - a.time).map(x => x.folder);
  const home = get('userprofile') || get('home'), local = get('localappdata'), roaming = get('appdata'), any = /./, version = /^v?\d/;
  const prefixes = [get('npm_config_prefix'), home && npmrcPrefix(home, env)].filter(Boolean);
  // 공식 설치
  if (name !== 'claude' && name !== 'codex') yield* newest(spread(home, '.gemini', 'bin'));
  yield* newest(spread(home, '.local', 'bin'));
  if (name === 'agy' || !from) yield* newest(spread(local, 'agy', 'bin'));
  if (!from) return;
  if (!windows) {
    yield* newest([...prefixes.map(at => path.join(at, 'bin')), '/opt/homebrew/bin', '/usr/local/bin', '/home/linuxbrew/.linuxbrew/bin',
      ...[['.npm-global', 'bin'], ['.bun', 'bin'], ['.volta', 'bin'], ['Library', 'pnpm'], ['.local', 'share', 'pnpm'], ['.nvm', 'versions', 'node', version, 'bin']].flatMap(steps => spread(home, ...steps))]);
    return;
  }
  if (name === 'codex') yield* newest(spread(local, 'Programs', 'OpenAI', 'Codex', 'bin'));
  // 패키지 관리자
  if (from.npm) yield* newest([...prefixes, ...spread(roaming, 'npm')]);
  yield* newest([...[get('nvm_symlink'), get('pnpm_home'), get('volta_home') && path.join(get('volta_home'), 'bin')].filter(Boolean), ...spread(get('programfiles'), 'nodejs'), ...spread(get('nvm_home') || (roaming && path.join(roaming, 'nvm')), version),
    ...spread(get('fnm_dir') || (roaming && path.join(roaming, 'fnm')), 'node-versions', version, 'installation'), ...(from.npm ? spread(local, 'Volta', 'tools', 'image', 'packages', ...from.npm.split('/')) : []), ...spread(local, 'pnpm'),
    ...spread(local, 'Yarn', 'Data', 'global', 'node_modules', '.bin'), ...spread(home, '.bun', 'bin'), ...spread(home, 'scoop', 'shims'), ...spread(home, 'scoop', 'persist', /^nodejs/i, 'bin'),
    ...spread(local, 'Microsoft', 'WinGet', 'Links'), ...spread(get('programdata'), 'chocolatey', 'bin')]);
  // 데스크톱 앱 — 로그인은 앱마다 다르다(Codex 는 CLI 와 함께 쓴다). 자리는 2026-12-28 이 PC 에서 확인
  if (name === 'codex') yield* newest([...spread(local, 'OpenAI', 'Codex', 'bin'), ...spread(local, 'OpenAI', 'Codex', 'bin', any), ...spread(local, 'Packages', /^OpenAI\.Codex_/i, 'LocalCache', 'Local', 'OpenAI', 'Codex', 'bin', any)]);
  if (name === 'claude') {
    const apps = [...spread(local, 'Claude-Data', /^claude_/i, 'claude-code'), ...spread(roaming, 'Claude', 'claude-code'), ...spread(local, 'Packages', /^Claude_/i, 'LocalCache', 'Roaming', 'Claude', 'claude-code')];
    yield* newest(apps.flatMap(at => [...spread(at, version), ...spread(at, version, any)]));
  }
  // 편집기 확장에 든 것
  if (from.extension) yield* newest(spread(home, /^\.(vscode|vscode-insiders|cursor|windsurf|antigravity)$/i, 'extensions', from.extension, ...from.inside));
}

/** npm·pnpm·Yarn 이 만든 <이름>.cmd 가 띄우는 그 패키지의 파일(js·exe). 셸로 돌리지 않고 이 파일을 바로 띄운다 */
export function shimEntry(file, packageName) {
  let text = ''; try { text = syncFs.readFileSync(file, 'utf8'); } catch { return null; }
  for (const [, raw] of text.matchAll(/"([^"\r\n]+\.(?:[cm]?js|exe))"/gi)) {
    const entry = path.resolve(path.dirname(file), raw.replace(/^%(?:~dp0|dp0%)[\\/]*/i, ''));
    if (!/%/.test(entry) && entry.split(path.sep).join('/').includes(`/${packageName}/`) && existsSync(entry)) return entry;
  }
  return null;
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

/** 직접 띄울 수 있는 파일인가. Mac·Linux 는 실행 권한까지 본다(2026-12-31 — 권한이 없는 파일이 PATH 앞에 있으면 뒤의 정상 설치를 두고 EACCES 로 실패했다). Android 는 제 방식으로 띄우므로 파일인지만 */
export async function runnableFile(file, { platform = process.platform, env = process.env } = {}) {
  try {
    if (!(await fs.stat(file)).isFile()) return false;
    if (platform !== 'win32' && !env.ANDROID_ROOT) await fs.access(file, fs.constants.X_OK);
    return true;
  } catch { return false; }
}

const lockFile = (dir, product) => path.join(dir, `hwpx-cowork-${product}-update.lock`);
/** 이 PC 의 다른 실행기가 CLI 를 바꾸는 중인가 — 그동안은 요청을 맡지 않는다(CLI 가 잠깐 없을 수 있다) */
export async function cliUpdateRunning(product, { lockDir = os.tmpdir() } = {}) {
  try {
    const file = lockFile(lockDir, product); const age = Date.now() - (await fs.stat(file)).mtimeMs;
    if (age >= LOCK_STALE_MS) return false;
    // 2026-12-31 업데이트하던 실행기가 강제로 꺼졌으면 잠금만 남는다 — 25분을 기다리지 않는다. 잠금에는 실행기와 그가 띄운 설치 프로그램(npm·claude update)의 번호가 한 줄씩 있고, 하나라도 살아 있으면 바꾸는 중이다
    return age < LOCK_ORPHAN_MS || (await fs.readFile(file, 'utf8')).trim().split(/\s+/).some((pid) => alive(Number(pid)));
  } catch { return false; }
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
  const childEnv = { ...env }; delete childEnv.DISABLE_AUTOUPDATER; let locked = false;
  // 잠근 동안 띄운 프로그램의 번호를 잠금에 덧붙인다 — 실행기가 먼저 죽어도 남은 설치가 끝날 때까지 잠겨 있게(2026-12-31)
  const tracked = (...a) => { const c = (spawn || nodeSpawn)(...a); if (locked && c?.pid) { try { syncFs.appendFileSync(lockFile(lockDir, product), `\n${c.pid}`); } catch { /* 잠금이 없어졌다 */ } } return c; };
  const run = (launch, args, timeoutMs = STEP_MS, stop = signal) => runProcess(launch, args, { spawn: tracked, env: childEnv, signal: stop, timeoutMs, outputLimit: 1024 * 1024 });
  const installed = async () => {
    try { const r = await run(await resolve(), ['--version'], STEP_MS, null); return r.code === 0 ? versionOf(r.stdout) : null; } catch { return null; }
  };
  const usable = async () => { const s = await verify?.(); return !BROKEN.has(s?.code); };
  let from = null;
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
