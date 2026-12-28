// 이 PC 의 AI 프로그램(Claude Code · Codex · Antigravity)을 찾고 실행기에 줄 환경을 만든다 — 웹 편집기의 연결 프로그램(host.mjs)과 크롬 확장의 연결 프로그램이 함께 쓴다.
// 찾는 차례: 사람이 지정한 파일 → PATH(지금 것 + 레지스트리의 최신 것) → 공식 설치·패키지 관리자·데스크톱 앱·편집기 확장(server/cli-update.js cliFolders).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawnSync } from 'node:child_process';

export const PROGRAMS = Object.freeze({
  'claude-code': { name: 'Claude Code', command: 'claude', option: '--cli-command' },
  codex: { name: 'Codex', command: 'codex', option: '--codex-command' },
  antigravity: { name: 'Antigravity', command: 'agy', option: '--cli-command' },
});
export const known = ai => Object.hasOwn(PROGRAMS, String(ai));

/** 지금 레지스트리에 적힌 PATH(사용자 → PC). 탐색기·브라우저는 켤 때의 PATH 를 물려주므로, 그 뒤에 설치한 프로그램은 여기에만 있다 */
export function registryPath(env = process.env, run = spawnSync) {
  if (process.platform !== 'win32' || env.HWPX_AI_REGISTRY === '0') return [];
  const reg = env.SystemRoot || env.SYSTEMROOT ? path.join(env.SystemRoot || env.SYSTEMROOT, 'System32', 'reg.exe') : 'reg.exe', value = name => Object.entries(env).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  return ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'].flatMap(key => {
    const out = run(reg, ['query', key, '/v', 'Path'], { windowsHide: true, timeout: 3000 }).stdout; if (!out?.length) return [];
    // 한글 Windows 는 코드 페이지 949 로 적는다(사용자 이름이 한글인 PC)
    let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(out); } catch { text = new TextDecoder('euc-kr').decode(out); }
    return (/\bREG_(?:EXPAND_)?SZ\s+(.*)/.exec(text)?.[1] || '').trim().split(';').map(folder => folder.trim().replace(/%([^%]+)%/g, (whole, name) => value(name) ?? whole)).filter(Boolean);
  });
}

const PRIVATE = /^(HWPX_|ANTHROPIC_|OPENAI_|GEMINI_API_KEY|GOOGLE_API_KEY|BAZE_API_KEY|ELECTRON_|NODE_OPTIONS|NODE_PATH|NPM_CONFIG_(?!PREFIX$)|CLAUDECODE|CLAUDE_CODE_)/i;
/** 실행기에 줄 환경: API 키·다른 세션의 표시는 빼고 PATH 를 채운다 */
export function programEnvironment(source = process.env) {
  const env = Object.fromEntries(Object.entries(source).filter(([key]) => !PRIVATE.test(key)));
  const key = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'Path';
  const all = [...String(env[key] || '').split(path.delimiter), ...registryPath(source), path.dirname(process.execPath), path.join(os.homedir(), '.local', 'bin'),
    ...(process.platform === 'win32' ? (env.APPDATA ? [path.join(env.APPDATA, 'npm')] : []) : ['/usr/local/bin', '/opt/homebrew/bin'])];
  const seen = new Set();
  env[key] = all.filter(folder => { const id = folder.toLowerCase(); return folder && !seen.has(id) && seen.add(id); }).join(path.delimiter);
  return env;
}

// ── 사람이 지정한 자리: 실행 파일을 시작 파일(.cmd) 위로 끌어다 놓으면 기억한다 ──
const chosenFile = home => path.join(home, 'programs.json');
export function chosenPrograms(home) {
  let saved = {}; try { saved = JSON.parse(fs.readFileSync(chosenFile(home), 'utf8')); } catch { /* 없음 */ }
  return Object.fromEntries(Object.keys(PROGRAMS).filter(ai => typeof saved?.[ai] === 'string' && path.isAbsolute(saved[ai]) && fs.existsSync(saved[ai])).map(ai => [ai, saved[ai]]));
}
const answers = file => /\d+\.\d+\.\d+/.test(spawnSync(file, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 20000 }).stdout || '');
/** 받은 파일 이름으로 어느 AI 인지 정한다. 다른 파일이거나 판을 답하지 않으면(깨진 파일·이름이 같은 데스크톱 앱) 오류 */
export function choosePrograms(home, files, works = answers) {
  const saved = chosenPrograms(home), done = [];
  for (const given of files) {
    const file = path.resolve(given), name = path.basename(file).toLowerCase().replace(/\.(exe|cmd)$/, ''), ai = Object.keys(PROGRAMS).find(id => PROGRAMS[id].command === name);
    if (!ai || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw Error(`AI 프로그램의 실행 파일이 아닙니다(claude·codex·agy 만 받습니다): ${file}`);
    if (/\.exe$/i.test(file) && !works(file)) throw Error(`실행해 보니 AI CLI 가 아닙니다. 데스크톱 앱이 아니라 CLI 의 실행 파일을 놓아 주세요: ${file}`);
    saved[ai] = file; done.push(PROGRAMS[ai].name);
  }
  fs.mkdirSync(home, { recursive: true }); fs.writeFileSync(chosenFile(home), JSON.stringify(saved, null, 2) + '\n');
  return done;
}

/** 이 PC 의 AI 프로그램: { 'claude-code': { file, version, option } | null, … }. 찾기는 실행기(worker = ai-worker.mjs)가 한다. 실행기가 답하지 못하면 null */
export async function findPrograms(home, worker, env = programEnvironment()) {
  const chosen = chosenPrograms(home);
  const text = await new Promise(resolve => execFile(process.execPath, [worker, '--programs', JSON.stringify(chosen)], { env, windowsHide: true, timeout: 45000, maxBuffer: 1024 * 1024 }, (_error, stdout) => resolve(stdout)));
  let found; try { found = JSON.parse(text); } catch { return null; }
  return Object.fromEntries(Object.entries(PROGRAMS).map(([ai, program]) => [ai, found[ai] ? { ...found[ai], option: found[ai].chosen ? [program.option, chosen[ai]] : [] } : null]));
}
/** 화면에 알릴 판. 아직 찾는 중이면 null */
export const versions = found => found && Object.fromEntries(Object.entries(found).map(([ai, program]) => [ai, program?.version || null]));

/** 실행기에 줄 지정 인자 — 찾기가 끝나기 전에 켜도 지정한 파일을 쓴다 */
export function programOption(home, ai, found) { const file = found ? null : chosenPrograms(home)[ai]; return found?.[ai]?.option || (file ? [PROGRAMS[ai].option, file] : []); }

/** 로그인 안내에 적힌 명령 이름을, 터미널에서 이름만으로 켜지지 않는 프로그램이면 전체 경로로 바꾼다 */
export function loginHint(line, program, env = process.env) {
  if (!program || !/\b(claude auth login|codex login)\b/.test(line) || !/\.exe$/i.test(program.file)) return line;
  const folders = [...String(Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '').split(path.delimiter), ...registryPath(env)].filter(Boolean);
  if (folders.some(folder => ['.exe', '.cmd'].some(tail => fs.existsSync(path.join(folder, path.basename(program.file, path.extname(program.file)) + tail))))) return line;
  return line.replace(/\b(claude auth login|codex login)\b/, (whole) => `"${program.file}" ${whole.replace(/^\w+ /, '')}`);
}
