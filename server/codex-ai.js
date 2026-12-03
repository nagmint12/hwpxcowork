// 개인 ChatGPT 로그인으로 Codex를 실행하고 배정된 문서를 MCP v3 작업 도구로 직접 편집한다(2026-12-03 — 예전 연결 v1·v2 의 첫 입력·지침은 지웠다).
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import { validateCodexJob } from './codex-mcp.js';
import { MCP_SURFACE } from './tool-profiles.js';
import { taskEditorInstructions, modelBriefText, V3_BRIEF_INTRO } from './editor-instructions.js';
import { officeMcpPrompt, officeSystemInstructions, officeBriefMatches } from './office-agent-prompt.js';
import { codexPersonalNote } from './personal-instructions.js';
import { withAiDebug, debugRecord, debugError, debugStream, currentAiDebug } from './ai-debug.js';
import { MODEL_SELECTION_MODES, MODEL_SELECTION_INSTRUCTIONS, selectableCodexModels,
  modelSelectionSchema, modelSelectionPrompt, parseModelSelection, combineCodexUsage } from './codex-model-selection.js';

// 2026-11-17(작업 M): 첫 입력에 싣는 edit op 꼴 — 도구 설명과 같은 글(server/mcp2/ops.js opsBrief('v3'))을 그대로 쓴다(손으로 베끼지 않음).
// 개인 실행기 ZIP(server/worker-package.js)에는 mcp2/ 와 그 엔진 파일이 없다 → 그때는 op 목록 없이 부르는 꼴만 싣는다(그 밖의 import 오류는 그대로 낸다).
let opsBriefFor = null;
try { ({ opsBrief: opsBriefFor } = await import('./mcp2/ops.js')); } catch (cause) { if (cause?.code !== 'ERR_MODULE_NOT_FOUND') throw cause; }
const error = (code, message) => Object.assign(new Error(message), { code });
const MAX_OUTPUT = 16 * 1024 * 1024;
const REQUIRED_FLAGS = ['--strict-config', '--ignore-user-config', '--sandbox', '--skip-git-repo-check', '--json'];
const DISABLED_FEATURES = ['apps', 'plugins', 'remote_plugin'];
// 추론 강도(Codex 모델 목록 `codex debug models` 의 supported_reasoning_levels — 모델마다 일부만 받는다)
export const CODEX_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const CONFIG = ['forced_login_method="chatgpt"', 'model_provider="openai"', 'approval_policy="never"', 'apps._default.enabled=false', 'shell_environment_policy.exclude=["HWPX_COWORK_TOKEN","HWPX_CODEX_JOB"]'];

// 2026-11-17(작업 M, 선택 — 기본 꺼짐): 응답마다 다시 읽는 Codex 내장 도구 설명 중 문서 편집에 쓰지 않는 것을 끈다.
// 0.166 코드 모드 exec 설명 2.8만 자 가운데 web__run 안내 약 1.05만 자 · image_gen 약 2.5천 자 · goal 도구 셋 약 3천 자(artifacts/mcp-round3-20261117/codex/X01 rollout).
// 이름은 설치된 CLI 0.166 에서 확인: `codex --disable goals --disable image_generation -c web_search="disabled" features list` → goals·image_generation false,
// 모르는 기능 이름·잘못된 web_search 값은 CLI 가 거절한다. 켜기: HWPX_COWORK_CODEX_LEAN_TOOLS=1 (또는 CodexProposer 옵션 leanTools:true).
export const CODEX_LEAN_TOOL_ARGS = Object.freeze(['-c', 'web_search="disabled"', '--disable', 'image_generation', '--disable', 'goals']);

// v3(실험 연결) 큰 읽기(2026-11-20 — docs/MCP_REDESIGN_2026-11-16.md §19): Codex 0.166 은 도구 출력을 모델 문맥에 약 1만 6천 토큰까지만 넣는다
// (exec 의 max_output_tokens 를 크게 줘도 — 65쪽 보고서 103,772자를 한 번에 읽히자 가운데 79,000자가 '…tokens truncated…'로 빠졌다).
// tool_output_token_limit 를 올리면 한 번에 들어간다(같은 실험에서 문맥 14k → 89k, 가운데 문단을 맞게 인용). 한글 약 0.72토큰/자 — 10만 토큰 ≈ 13만 9천 자.
// 바꾸기: 환경 HWPX_COWORK_CODEX_TOOL_OUTPUT_TOKENS(정수, 0 = 넘기지 않음)
export const CODEX_V3_TOOL_OUTPUT_TOKENS = 100000;
// 큰 읽기 한 번의 글자 수(서버는 'AI 응답 크기' 한도 − 600 까지만 준다 — 운영 80,000 이면 79,400자). 위 토큰 한도 안에 드는 값
export const CODEX_V3_READ_CHARS = 120000;
export function codexToolOutputTokens(surface = MCP_SURFACE, env = process.env) {
  if (surface != null && surface !== MCP_SURFACE) return null;
  const raw = env.HWPX_COWORK_CODEX_TOOL_OUTPUT_TOKENS;
  if (raw == null || raw === '') return CODEX_V3_TOOL_OUTPUT_TOKENS;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
}

// mcpName: Codex 설정의 MCP 서버 이름(모델에게 보이는 도구 이름 mcp__<이름>__*) — HWPX 는 'hwpx', office 작업은 그 종류(docx·pptx·xlsx — 2026-12-01, HWPX 와 섞지 않음)
export function codexExecArgs({ model, effort, platform = process.platform, instructionsFile, connectMcp = true, leanTools = false, features = null, toolOutputTokens = null, mcpName = 'hwpx' }) {
  const args = ['--no-daemon', 'exec', '--strict-config', '--ignore-user-config', '--skip-git-repo-check', '--sandbox', connectMcp ? 'workspace-write' : 'read-only', '--color', 'never', '--json'];
  for (const feature of DISABLED_FEATURES) args.push('--disable', feature);
  for (const config of CONFIG) args.push('-c', config);
  // --ignore-user-config로 Windows 실행 방식까지 빠지면 workspace-write가 read-only로 내려간다.
  if (platform === 'win32') args.push('-c', 'windows.sandbox="elevated"');
  // 공용 TEMP 전체에 쓰기 ACL을 주지 않는다. 임시 파일은 아래 작업별 폴더에만 둔다.
  args.push('-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true');
  if (model) args.push('--model', model);
  if (effort) args.push('-c', `model_reasoning_effort=${JSON.stringify(effort)}`);
  if (connectMcp && Number.isInteger(toolOutputTokens) && toolOutputTokens > 0) args.push('-c', `tool_output_token_limit=${toolOutputTokens}`);
  if (instructionsFile) args.push('-c', `model_instructions_file=${JSON.stringify(instructionsFile)}`, '-c', 'project_doc_max_bytes=0', '-c', 'skills.include_instructions=false', '-c', 'skills.bundled.enabled=false', '--disable', 'multi_agent', '--disable', 'skill_search');
  if (connectMcp) {
    const bridge = fileURLToPath(new URL('./codex-mcp.js', import.meta.url));
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(mcpName)) throw new Error('MCP 서버 이름이 올바르지 않습니다');
    const m = `mcp_servers.${mcpName}`;
    for (const config of [`${m}.command=${JSON.stringify(process.execPath)}`, `${m}.args=${JSON.stringify([bridge])}`, `${m}.env_vars=["HWPX_COWORK_TOKEN","HWPX_CODEX_JOB"]`, `${m}.required=true`, `${m}.startup_timeout_sec=30`, `${m}.tool_timeout_sec=120`, `${m}.default_tools_approval_mode="auto"`]) args.push('-c', config);
    // 이 CLI 의 features list 에 없는 기능은 넘기지 않는다(모르는 이름이면 CLI 가 실행을 거절한다)
    if (leanTools) for (let i = 0; i < CODEX_LEAN_TOOL_ARGS.length; i += 2) {
      if (CODEX_LEAN_TOOL_ARGS[i] === '--disable' && features && !features.has(CODEX_LEAN_TOOL_ARGS[i + 1])) continue;
      args.push(CODEX_LEAN_TOOL_ARGS[i], CODEX_LEAN_TOOL_ARGS[i + 1]);
    }
  } else {
    // 판단용 실행에는 문서 변경·파일·명령·검색 도구와 HWPX 인증값을 주지 않는다.
    args.push('-c', 'mcp_servers={}', '-c', 'web_search="disabled"', '--disable', 'shell_tool', '--disable', 'unified_exec');
  }
  args.push('-');
  return args;
}

/** 이번 CLI 실행의 공개 JSON 이벤트만 집계한다. CLI turn은 내부 모델 호출 수가 아니다. */
export function codexUsage(stdout) {
  const usage = { input: 0, output: 0, modelCalls: 0, toolCalls: 0, modelCallsUnknown: true, unknownModelTasks: 1 };
  const tools = new Set(); let reportedTokens = false;
  for (const line of stdout.split('\n')) {
    let event; try { event = JSON.parse(line); } catch (cause) { if (line.trim()) debugRecord('codex.stream.line.rejected', line, { validator: 'JSON.parse', error: debugError(cause) }); continue; }
    if (event.type === 'turn.completed' && event.usage) {
      reportedTokens = true;
      usage.input += Number(event.usage.input_tokens) || 0;
      usage.output += Number(event.usage.output_tokens) || 0;
      if (event.usage.cached_input_tokens != null) usage.cacheRead = (usage.cacheRead || 0) + (Number(event.usage.cached_input_tokens) || 0);
    }
    if (event.type === 'item.completed' && ['mcp_tool_call', 'command_execution', 'web_search', 'collab_tool_call'].includes(event.item?.type)) {
      const key = event.item.id || `event-${tools.size}`;
      if (!tools.has(key)) { tools.add(key); usage.toolCalls++; }
    }
  }
  if (!reportedTokens) { delete usage.input; delete usage.output; }
  return usage;
}

/** OS·로그인 저장소·네트워크에 필요한 값만 남긴다. 원래 env 객체는 수정하지 않는다. */
export function codexEnvironment(env = process.env) {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|CODEX_HOME|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_RUNTIME_DIR|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY|LANG|LC_ALL)$/i;
  const clean = Object.fromEntries(Object.entries(env).filter(([key, value]) => allowed.test(key) && typeof value === 'string'));
  clean.NO_COLOR = '1';
  return clean;
}

/** Windows npm의 .cmd를 shell로 실행하지 않고 같은 설치의 공식 JS 진입점을 실행한다. */
export async function resolveCodexCommand(command = 'codex', env = process.env) {
  if (typeof command !== 'string' || !command.trim() || command.length > 4096 || /[\r\n\0]/.test(command)) throw error('CODEX_NOT_FOUND', 'Codex 실행 파일 경로를 확인해 주세요.');
  const absolute = path.isAbsolute(command) || /[\\/]/.test(command);
  const envPath = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
  const folders = absolute ? [''] : envPath.split(path.delimiter).filter(Boolean);
  const names = process.platform === 'win32' && !path.extname(command) ? [`${command}.exe`, `${command}.cmd`] : [command];
  for (const folder of folders) for (const name of names) {
    const file = path.resolve(folder, name);
    try { if (!(await fs.stat(file)).isFile()) continue; } catch { continue; }
    if (/\.cmd$/i.test(file)) {
      if (path.basename(file).toLowerCase() !== 'codex.cmd') continue;
      const entry = path.join(path.dirname(file), 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
      try { if ((await fs.stat(entry)).isFile()) return { file: process.execPath, args: [entry] }; } catch { /* 다른 설치 방식은 직접 exe 경로를 받는다. */ }
      continue;
    }
    if (/\.(bat|ps1)$/i.test(file)) continue;
    return { file, args: [] };
  }
  throw error('CODEX_NOT_FOUND', 'Codex CLI를 찾지 못했습니다. 설치하거나 실행 파일 경로를 지정해 주세요.');
}

function terminate(child) {
  if (!Number.isInteger(child.pid) || child.pid <= 0) return;
  if (process.platform === 'win32') {
    // 이 실행기가 만든 PID와 그 자식만 종료한다. shell을 거치지 않는다.
    const killer = nodeSpawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', shell: false });
    killer.on('error', () => { try { child.kill('SIGKILL'); } catch {} });
  } else {
    try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
  }
}

export function runProcess(launch, args, { spawn = nodeSpawn, env, cwd, input = '', signal, timeoutMs = 15000, outputLimit = MAX_OUTPUT } = {}) {
  if (signal?.aborted) return Promise.reject(error('ABORTED', '개인 AI 요청이 취소되었습니다.'));
  return new Promise((resolve, reject) => {
    debugRecord('cli.input', input, { executable: launch.file, timeoutMs, outputLimit });
    const stdout = debugStream('cli.stdout'), stderr = debugStream('cli.stderr');
    let child; let timer; let fallback; let failure; let finished = false; let bytes = 0;
    const out = []; const err = [];
    const finish = (code) => {
      if (finished) return; finished = true;
      clearTimeout(timer); clearTimeout(fallback); signal?.removeEventListener('abort', abort);
      try {
        stdout.close({ code, failure: failure && debugError(failure) }); stderr.close({ code });
        debugRecord('cli.exit', { code, failure: failure && debugError(failure), receivedBytes: bytes });
      } catch (e) { failure = e; }
      if (failure) { failure.usage = codexUsage(Buffer.concat(out).toString('utf8')); reject(failure); } else resolve({ code, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    };
    const stop = (reason) => {
      if (finished || failure) return;
      failure = reason;
      if (child) terminate(child);
      fallback = setTimeout(() => finish(null), 5000);
    };
    const abort = () => stop(error('ABORTED', '개인 AI 요청이 취소되었습니다.'));
    try {
      child = spawn(launch.file, [...(launch.args || []), ...args], { cwd, env, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { failure = error('CODEX_NOT_FOUND', 'Codex CLI를 시작하지 못했습니다.'); failure.cause = e; finish(null); return; }
    const collect = (list, chunk) => {
      if (finished) return;
      try { (list === out ? stdout : stderr).write(chunk); } catch (e) { stop(e); return; }
      if (finished || failure) return;
      bytes += chunk.length;
      if (bytes > outputLimit) return stop(error('CODEX_OUTPUT_LIMIT', 'Codex 실행 로그의 메모리 보호 한도를 넘었습니다. 문서 길이·작업 범위 제한이 아니며 결과는 서버에서 확인해야 합니다.'));
      list.push(Buffer.from(chunk));
    };
    child.stdout.on('data', chunk => collect(out, chunk)); child.stderr.on('data', chunk => collect(err, chunk));
    child.once('error', () => { failure ||= error('CODEX_NOT_FOUND', 'Codex CLI를 시작하지 못했습니다.'); finish(null); });
    child.once('close', finish);
    child.stdin.on('error', () => { /* 종료 시 EPIPE는 close/error에서 처리한다. */ });
    if (timeoutMs != null) timer = setTimeout(() => stop(error('CODEX_TIMEOUT', '설정한 Codex 응답 제한 시간이 초과되었습니다.')), timeoutMs);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    else child.stdin.end(input);
  });
}

/** 모델을 호출하거나 로그인 흐름을 열지 않는 준비 상태 점검. 비밀정보·원시 stderr는 반환하지 않는다. */
export async function checkCodex({ command = 'codex', spawn = nodeSpawn, env = process.env, resolveCommand = resolveCodexCommand, signal } = {}) {
  const state = { installed: false, authenticated: false, authMode: null, ready: false, version: null, reason: '', code: null };
  try {
    const launch = await resolveCommand(command, env);
    const options = { spawn, env: codexEnvironment(env), signal, outputLimit: 256 * 1024 };
    const version = await runProcess(launch, ['--version'], options);
    if (version.code !== 0) throw error('CODEX_NOT_FOUND', 'Codex CLI 버전을 확인하지 못했습니다.');
    state.installed = true;
    state.version = /codex-cli\s+([\w.+-]+)/i.exec(version.stdout + version.stderr)?.[1] || null;
    const globalHelp = await runProcess(launch, ['--help'], options);
    if (globalHelp.code !== 0 || !(globalHelp.stdout + globalHelp.stderr).includes('--no-daemon')) throw error('CODEX_UNSUPPORTED', 'Codex CLI가 개인 실행기를 독립 프로세스로 실행하는 옵션을 지원하지 않습니다. 버전을 확인해 주세요.');
    const help = await runProcess(launch, ['exec', '--help'], options);
    if (help.code !== 0 || REQUIRED_FLAGS.some(flag => !(help.stdout + help.stderr).includes(flag))) throw error('CODEX_UNSUPPORTED', 'Codex CLI를 업데이트해 주세요. 현재 버전은 개인 자동 처리 옵션을 지원하지 않습니다.');
    const features = await runProcess(launch, ['features', 'list'], options);
    const available = new Set((features.stdout + features.stderr).split('\n').filter(line => !/\bremoved\b/.test(line)).map(line => /^([a-z_]+)\s/.exec(line)?.[1]).filter(Boolean));
    // 2026-11-17(작업 M): 이 CLI 가 아는 기능 이름(선택 기능 끄기 인자를 고를 때 쓴다 — 상태 JSON 에는 싣지 않음)
    Object.defineProperty(state, 'features', { value: available, enumerable: false });
    if (features.code !== 0 || DISABLED_FEATURES.some(feature => !available.has(feature))) throw error('CODEX_UNSUPPORTED', 'Codex CLI가 개인 실행기의 도구 제한 설정을 지원하지 않습니다. 버전을 확인해 주세요.');
    const login = await runProcess(launch, ['login', 'status'], options);
    const text = login.stdout + login.stderr;
    if (login.code !== 0 || !/Logged in (?:using|with) ChatGPT\b/i.test(text)) {
      if (/Logged in.*API\s*key/i.test(text)) { state.authMode = 'api'; throw error('CODEX_API_AUTH', 'API 키 로그인 상태입니다. 개인 ChatGPT 방식은 codex login으로 ChatGPT 로그인한 뒤 사용할 수 있습니다.'); }
      throw error('CODEX_AUTH_REQUIRED', 'codex login으로 본인 ChatGPT 계정에 로그인해 주세요.');
    }
    state.authenticated = true; state.authMode = 'chatgpt'; state.ready = true;
  } catch (e) { state.code = e.code || 'CODEX_FAILED'; state.reason = e.message || 'Codex 준비 상태를 확인하지 못했습니다.'; }
  return state;
}

/**
 * 이 PC 의 ChatGPT 로그인으로 쓸 수 있는 Codex 모델 목록(`codex debug models` — 목록만 읽고 모델을 부르지 않는다)
 * → [{ id, label, efforts, defaultEffort }](숨김 모델은 뺌, Codex 가 정한 차례)
 */
export async function listCodexModels({ command = 'codex', spawn = nodeSpawn, env = process.env, resolveCommand = resolveCodexCommand, signal } = {}) {
  const launch = await resolveCommand(command, env);
  const result = await runProcess(launch, ['debug', 'models'], { spawn, env: codexEnvironment(env), signal, timeoutMs: 60000, outputLimit: 16 * 1024 * 1024 });
  if (result.code !== 0) throw error('CODEX_MODELS', 'Codex 모델 목록을 읽지 못했습니다. Codex CLI 를 업데이트하거나 codex login 을 확인하세요.');
  let catalog; try { catalog = JSON.parse(result.stdout); } catch { throw error('CODEX_MODELS', 'Codex 모델 목록 형식이 올바르지 않습니다.'); }
  return (Array.isArray(catalog?.models) ? catalog.models : [])
    .filter((m) => m && typeof m.slug === 'string' && m.visibility !== 'hide')
    .sort((a, b) => (Number(a.priority) || 0) - (Number(b.priority) || 0))
    .map((m) => ({ id: m.slug, label: m.display_name || m.slug,
      efforts: (m.supported_reasoning_levels || []).map((l) => l?.effort).filter((e) => CODEX_EFFORTS.includes(e)),
      ...(CODEX_EFFORTS.includes(m.default_reasoning_level) ? { defaultEffort: m.default_reasoning_level } : {}) }));
}

export class CodexProposer {
  constructor({ model, effort, modelSelection = 'manual', command = 'codex', timeoutMs = null, mcp = null, leanTools = false } = {}, dependencies = {}) {
    this.leanTools = leanTools === true;
    if (model != null && (typeof model !== 'string' || !model.trim() || model.trim().startsWith('-') || model.length > 200 || /[\r\n\0]/.test(model))) throw error('CODEX_INPUT_INVALID', '모델 ID를 확인해 주세요.');
    if (timeoutMs != null && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)) throw error('CODEX_INPUT_INVALID', '응답 제한 시간은 양의 정수(ms)로 설정해 주세요.');
    if (effort != null && !CODEX_EFFORTS.includes(effort)) throw error('CODEX_INPUT_INVALID', `추론 강도는 ${CODEX_EFFORTS.join('·')} 중 하나입니다.`);
    if (!MODEL_SELECTION_MODES.includes(modelSelection)) throw error('CODEX_INPUT_INVALID', '모델 선택 방식은 manual·auto 중 하나입니다.');
    this.model = model?.trim(); this.effort = effort; this.modelSelection = modelSelection; this.command = command; this.timeoutMs = timeoutMs;
    // MCP v3(server/mcp2.js): 실행기가 짧은 요청 내용(brief)을 받아 넘기고 Codex 는 작업 도구 다섯으로 처리한다. 예전 값 mcp 1·2 는 받기만 한다(늘 v3)
    void mcp; this.mcpSurface = MCP_SURFACE;
    this.spawn = dependencies.spawn || nodeSpawn; this.env = dependencies.env || process.env;
    this.resolveCommand = dependencies.resolveCommand || resolveCodexCommand;
    this.tempRoot = dependencies.tempRoot || os.tmpdir(); this.enabled = true;
    this.provider = 'codex'; this.agentName = '개인 ChatGPT (Codex)';
  }

  check({ signal } = {}) { return checkCodex({ command: this.command, spawn: this.spawn, env: this.env, resolveCommand: this.resolveCommand, signal }); }

  // 웹의 연결별 모델·추론 강도(server/ai-run.js) — 실행기가 요청마다 바꿔 끼운다
  get runKind() { return 'codex'; }
  get runSettings() { return { model: this.model || null, effort: this.effort || null, modelSelection: this.modelSelection }; }
  setRunSettings({ model = null, effort = null, modelSelection = 'manual' } = {}) {
    if (model != null && (typeof model !== 'string' || !model.trim() || model.trim().startsWith('-') || model.length > 200 || /[\r\n\0]/.test(model))) throw error('CODEX_INPUT_INVALID', '모델 ID를 확인해 주세요.');
    if (effort != null && !CODEX_EFFORTS.includes(effort)) throw error('CODEX_INPUT_INVALID', `추론 강도는 ${CODEX_EFFORTS.join('·')} 중 하나입니다.`);
    if (!MODEL_SELECTION_MODES.includes(modelSelection)) throw error('CODEX_INPUT_INVALID', '모델 선택 방식은 manual·auto 중 하나입니다.');
    this.model = model?.trim() || undefined; this.effort = effort || undefined; this.modelSelection = modelSelection;
  }
  listModels({ signal } = {}) { return listCodexModels({ command: this.command, spawn: this.spawn, env: this.env, resolveCommand: this.resolveCommand, signal }); }

  async selectModel(request, { directory, temp, launch, signal }) {
    let fallback = { model: this.model, effort: this.effort }; let usage; let judging = false;
    try {
      const models = selectableCodexModels(await this.listModels({ signal }));
      if (!models.length) throw new Error('선택 가능한 모델이 없습니다.');
      const judge = models.find(m => m.id === this.model) || models[0];
      fallback = { model: judge.id, effort: judge.efforts.includes(this.effort) ? this.effort
        : judge.efforts.includes(judge.defaultEffort) ? judge.defaultEffort : judge.efforts[0] };
      const instructionsFile = path.join(directory, 'model-selection-instructions.txt');
      const schemaFile = path.join(directory, 'model-selection-schema.json');
      await fs.writeFile(instructionsFile, MODEL_SELECTION_INSTRUCTIONS, 'utf8');
      await fs.writeFile(schemaFile, JSON.stringify(modelSelectionSchema(models)), 'utf8');
      // 판단용 모델은 기존 선택을 쓰되 지원되는 가장 낮은 강도로 짧게 판단한다.
      const args = codexExecArgs({ model: judge.id, effort: CODEX_EFFORTS.find(e => judge.efforts.includes(e)), instructionsFile, connectMcp: false });
      args.splice(-1, 0, '--output-schema', schemaFile);
      judging = true;
      const result = await runProcess(launch, args, { spawn: this.spawn,
        env: { ...codexEnvironment(this.env), TEMP: temp, TMP: temp, TMPDIR: temp }, cwd: directory,
        input: modelSelectionPrompt(request, models), signal, timeoutMs: Math.min(this.timeoutMs || 45000, 45000) });
      usage = codexUsage(result.stdout);
      if (result.code !== 0) throw new Error('모델 선택을 완료하지 못했습니다.');
      const chosen = parseModelSelection(result.stdout, models);
      return { ...chosen, usage, selection: { mode: 'auto', fallback: false, judgeModel: judge.id, reason: chosen.reason } };
    } catch (e) {
      const used = combineCodexUsage(usage, judging ? e.usage : undefined);
      if (signal?.aborted || e.code === 'ABORTED') throw Object.assign(error('ABORTED', '개인 AI 요청이 취소되었습니다.'), { usage: used });
      return { ...fallback, usage: used, selection: { mode: 'auto', fallback: true } };
    }
  }

  // personal: 이 요청이 실행기 주인 본인의 것인가(server/worker.js 가 /api/me 와 요청자를 견줘 정한다 — server/personal-instructions.js)
  async runMcp(job, { url, token, session, signal, brief, personal = false } = {}) {
    return withAiDebug({ context: { route: 'codex-cli', docId: job?.docId, requestId: job?.requestId, attempt: job?.attempt } },
      () => this._runMcpRecorded(job, { url, token, session, signal, brief, personal }));
  }

  async _runMcpRecorded(job, { url, token, session, signal, brief, personal = false } = {}) {
    validateCodexJob(job);
    // office 작업(2026-12-01 — server/worker.js 의 office 갈래): 첫 입력·지침은 server/office-agent-prompt.js, 도구는 GenOffice 도구만(server/codex-mcp.js)
    const office = job.type === 'office';
    if (office && !officeBriefMatches(job, brief)) throw error('CODEX_INPUT_INVALID', '요청 내용이 배정된 office 요청과 일치하지 않습니다.');
    // HWPX 요청: 실행기가 받은 MCP v3 요청 내용(brief — task 응답과 같다)이 꼭 있다
    if (!office && (!brief || brief.doc_id !== job.docId || brief.request_id !== job.requestId || (brief.attempt ?? 1) !== job.attempt || brief.instruction_hidden || brief.surface !== MCP_SURFACE)) throw error('CODEX_INPUT_INVALID', '요청 내용이 배정된 요청·시도와 일치하지 않습니다.');
    const endpoint = new URL(url);
    if (!['http:', 'https:'].includes(endpoint.protocol) || !/\/mcp\/?$/.test(endpoint.pathname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !token || !/^[A-Za-z0-9_-]{1,64}$/.test(session || '')) throw error('CODEX_INPUT_INVALID', '작업의 MCP 연결 정보를 확인하세요.');
    if (signal?.aborted) throw error('ABORTED', '개인 AI 요청이 취소되었습니다.');
    const checked = await this.check({ signal });
    if (!checked.ready) throw error(checked.code || 'CODEX_AUTH_REQUIRED', checked.reason);
    if (signal?.aborted) throw error('ABORTED', '개인 AI 요청이 취소되었습니다.');
    const base = await fs.realpath(this.tempRoot);
    const directory = await fs.mkdtemp(path.join(base, 'hwpx-codex-'));
    try {
      await fs.chmod(directory, 0o700);
      await fs.mkdir(path.join(directory, 'work', 'in'), { recursive: true });
      await fs.mkdir(path.join(directory, 'work', 'out'), { recursive: true });
      const temp = path.join(directory, 'work', 'tmp');
      await fs.mkdir(temp, { recursive: true });
      // v3 큰 읽기: CLI 의 tool_output_token_limit 와 첫 입력의 안내가 같은 값을 쓴다(codexToolOutputTokens — 실행기 환경)
      const toolOutputTokens = codexToolOutputTokens(MCP_SURFACE, this.env);
      const prompt = office ? officeMcpPrompt(job, brief, { codexHint: true }) : codexMcpPrompt(job, brief, { toolOutputTokens });
      const instructionsFile = path.join(directory, 'editor-instructions.txt');
      // 개인 지침(2026-12-02): Codex 가 스스로 싣는 $CODEX_HOME/AGENTS.md 를 본인 요청이면 따르게, 남의 요청이면 따르지 않게 알린다
      await fs.writeFile(instructionsFile, (office ? officeSystemInstructions(brief) : taskEditorInstructions(MCP_SURFACE)) + codexPersonalNote(personal === true), 'utf8');
      const launch = await this.resolveCommand(this.command, this.env);
      // 자동 모델 선택: 요청 내용(brief)의 지시·대상·작업량으로 판단한다(예전 연결의 get_request 자료 대신 — selectionRequest)
      const selected = this.modelSelection === 'auto' && job.type === 'request'
        ? await this.selectModel(selectionRequest(brief), { directory, temp, launch, signal }) : { model: this.model, effort: this.effort };
      if (signal?.aborted) throw Object.assign(error('ABORTED', '개인 AI 요청이 취소되었습니다.'), { usage: selected.usage });
      // 2026-11-17(작업 M): 내장 도구 줄이기는 HWPX 요청에서 켰을 때만(기본 꺼짐 — 실제 실험으로 재기 전)
      const leanTools = !office && (this.leanTools || this.env.HWPX_COWORK_CODEX_LEAN_TOOLS === '1');
      const args = codexExecArgs({ model: selected.model, effort: selected.effort, instructionsFile, leanTools, features: checked.features, toolOutputTokens, ...(office ? { mcpName: job.kind } : {}) });
      const env = { ...codexEnvironment(this.env), TEMP: temp, TMP: temp, TMPDIR: temp, HWPX_COWORK_DEBUG_DIR: currentAiDebug()?.directory,
        HWPX_COWORK_TOKEN: token, HWPX_CODEX_JOB: JSON.stringify({ job, url, session, filesDir: path.join(directory, 'work'),
          ...(this.env.HWPX_COWORK_DESKTOP_PIPE ? { pipe: JSON.parse(this.env.HWPX_COWORK_DESKTOP_PIPE) } : {}) }) };
      const result = await runProcess(launch, args, { spawn: this.spawn, env, cwd: directory, input: prompt, signal, timeoutMs: this.timeoutMs })
        .catch(e => { throw Object.assign(e, { usage: combineCodexUsage(selected.usage, e.usage), model: selected.model || 'codex-default', effort: selected.effort, selection: selected.selection, execution: 'tool-agent' }); });
      const usage = combineCodexUsage(selected.usage, codexUsage(result.stdout));
      const metadata = { usage, model: selected.model || 'codex-default', effort: selected.effort, selection: selected.selection, execution: 'tool-agent' };
      if (signal?.aborted) throw Object.assign(error('ABORTED', '개인 AI 요청이 취소되었습니다.'), metadata);
      if (result.code !== 0) throw Object.assign(error('CODEX_FAILED', 'Codex가 검토를 완료하지 못했습니다. 로그인·모델·사용 한도·기관 정책을 확인해 주세요.'), metadata);
      return { directMcp: true, ...metadata };

    } finally {
      // 생성한 임시 폴더만 삭제한다. 실제 data/와 config.json에는 접근하지 않는다.
      const resolved = path.resolve(directory);
      if (path.dirname(resolved) !== base || !path.basename(resolved).startsWith('hwpx-codex-')) throw new Error('Codex 임시 폴더 정리 경로를 확인할 수 없습니다.');
      await fs.rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
}

// 자료 JSON 의 태그 문자(< >)를 JSON 유니코드 이스케이프(역슬래시 + u003c·u003e)로 바꾼다 — 자료 안의 닫는 태그가 document_context 경계를 바꾸지 못하게.
// 역슬래시를 글자 번호(92)로 만든다(소스에 역슬래시-u 꼴을 그대로 적지 않으려고)
export { tagSafeJson as tagSafe } from './editor-instructions.js';

/**
 * 2026-11-17(작업 M): Codex CLI 0.166 은 MCP 도구를 코드 모드 exec 안에서 부르는데, exec 설명에는 MCP 도구 선언이 빠져 있다
 * ("deferred nested tools … listed in ALL_TOOLS"). 그래서 실제 실험 12건 모두 첫 응답 하나를 `ALL_TOOLS.filter(…edit…)` 로
 * edit(·read·finish) 설명을 찾는 데 썼다(artifacts/mcp-round3-20261117/codex/X01·X03·X07 — 짧은 요청도 응답 3회, 그 응답 입력 1.1~1.6만 토큰).
 * 부르는 꼴(이름 mcp__hwpx__* — codexExecArgs 의 mcp_servers.hwpx, 인자 이름은 server/mcp2.js 의 inputSchema)과 op 꼴을 첫 입력에 실어 그 찾기를 없앤다.
 * 코드 모드가 아닌 Codex 에서는 이 몇 줄이 도구 설명과 겹칠 뿐이다.
 */
export function codexCodeModeHint(job, { toolOutputTokens = null, agencySkill = false } = {}) {
  const ids = `doc_id:${JSON.stringify(job.docId)}, request_id:${job.requestId}, expected_attempt:${job.attempt}`;
  // 기관 서식 skill(v3 실험)의 op 줄은 서버가 켰을 때만(요청 내용 brief.agency_skill — 실행기는 서버 설정을 모른다, server/agency-flag.js)
  const brief = opsBriefFor ? opsBriefFor(MCP_SURFACE, { agencySkill }) : null;
  const ops = brief ? `edit의 ops 꼴(상세: read(view='guide', id='ops')):\n${brief}` : "edit 의 ops 꼴은 edit 도구 설명에 있습니다.";
  // v3(2026-11-20 §19): 실행기가 tool_output_token_limit 를 올려 띄우므로 큰 읽기 한 번이 모델에 다 보인다 — 읽기 왕복(65쪽 문서 9~15번)을 1~2번으로
  const big = toolOutputTokens
    ? `\n문서 전체를 봐야 하면 read(view:'text', max_chars:${CODEX_V3_READ_CHARS}) 로 크게 받습니다(서버 한도만큼 오고 남으면 끝의 이어 읽기 cursor). 그 exec 첫 줄에 // @exec: {"max_output_tokens": ${toolOutputTokens}} 를 붙이고 받은 글을 text() 한 번으로 봅니다 — 나눠 출력하지 않는다. 출력에 '…tokens truncated…' 가 보이면 빠진 범위를 at·cursor 로 다시 읽습니다.`
    : '';
  // v3(2026-11-20 after3 실측): 모델이 제안 393건 저장(서버 약 10초)에 yield_time_ms 1000 을 줘 wait 로 세 번 기다렸다 — 기다릴 때마다 대화 전체(약 13만 토큰)를 다시 보낸다
  const wait = "\nedit 은 제안이 많으면 서버에서 10~30초 걸립니다 — 그 exec 에 yield_time_ms 를 짧게 주지 않습니다(기본 30초. 짧으면 wait 로 기다리는 호출마다 대화 전체를 다시 보냅니다).";
  return `코드 모드(exec)는 ALL_TOOLS 검색 없이 바로 호출합니다. 결과는 text(await …):
· await tools.mcp__hwpx__edit({${ids}, ops:[…], done?:"공유 요약", dry_run?:true})
· await tools.mcp__hwpx__read({doc_id:${JSON.stringify(job.docId)}, view?, at?, find?, id?, cursor?, max_chars?})
· await tools.mcp__hwpx__ask({${ids}, question:"…?", options:["…", "…"]})
· await tools.mcp__hwpx__finish({${ids}, summary?, no_changes_reason?, error?})
read·edit의 칸 전체는 at:{table:'s0/p3#t0', row, col}(0부터).${big}${wait}
${ops}`;
}

/**
 * 첫 입력(MCP v3): 일하는 방식은 모델 지침(taskEditorInstructions)과 도구 설명에 있으므로 여기는 요청 내용(brief — task 응답과 같다)만 싣는다.
 * 요청 내용을 함께 줘 모델이 task 를 부르는 한 번을 아낀다. JSON 문자열의 태그 문자는 escape 해 자료 안의 닫는 태그가 경계를 바꾸지 못하게 한다.
 */
export function codexMcpPrompt(job, brief, { toolOutputTokens = null } = {}) {
  return `hwpx MCP 도구로 배정된 작업 하나를 처리하세요. 문서=${job.docId} 요청=${job.requestId} 시도=${job.attempt}(도구의 doc_id·request_id·expected_attempt 에 이 값을 씁니다).
${V3_BRIEF_INTRO}
받은 내용으로 충분하면 바로 edit 를 부르고, 더 볼 것이 있을 때만 read 로 필요한 범위만 읽습니다. 결과는 edit 의 ops 에 모아 내고, 일이 끝나는 호출에 done="공유 요약 1~2문장" 을 줍니다.
그림·파일 작업은 work/ 안에서 하고 결과는 work/out/ 에 저장한 뒤 upload_result_file 로 올립니다. 최종 답변은 처리 사실 한 줄이면 됩니다.
${codexCodeModeHint(job, { toolOutputTokens, agencySkill: brief?.agency_skill === true })}
${modelBriefText(brief)}`;
}

/** 자동 모델 선택(codex-model-selection.js modelSelectionPrompt)의 자료를 요청 내용(brief)에서: 지시·대상·작업량(본문 줄 수·글자 수)·첨부 */
export function selectionRequest(brief) {
  // 문맥 감싸개(<document_context>) 줄은 문단이 아니다. 표(▦ 열쇠)·그림(▣) 수는 문맥 줄에서 센다(예전 판단 자료의 tables·figures 몫)
  const lines = String(brief?.context || '').split('\n').filter((l) => l && !/^<\/?document_context>$/.test(l.trim()));
  const tables = [...new Set(lines.map((l) => /^▦ (\S+)/.exec(l)?.[1]).filter(Boolean))].map((key) => ({ key }));
  const figures = lines.filter((l) => /^\s*▣ /.test(l)).map(() => ({}));
  return { kind: brief?.kind, instruction: brief?.instruction, target: brief?.target, options: brief?.options, followUp: brief?.follow_up,
    contextItems: lines.map((text) => ({ text })), tables, figures, attachments: (brief?.attachments || []).map((a) => ({ name: a.name, kind: a.kind })) };
}
