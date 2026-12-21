// [hwpx-cowork 2026-12-02] Google CLI(Gemini CLI · Antigravity `agy -p`)의 개인 로그인과 비대화형 MCP v3 · Office 실행을 기존 문서 작업 실행기에 통합한다.
// 2026-12-03: MCP 는 v3 하나다 — 예전 연결(v1)의 첫 입력·지침과 MCP 없이 JSON 결과를 받던 길(run — 실행기가 propose_* 로 저장)은 지웠다(사본 backups/mcp-v3-only_2026-12-03/)
//  · Antigravity (`agy -p`): 작업 폴더 `.agents/mcp_config.json` + `AGENTS.md` + `--settings`(권한: 배정된 MCP 서버 + 작업 폴더 파일 + 웹 읽기·내려받기 허용, 셸·브라우저 조작 차단)
//    + `--effort low|medium|high|xhigh|max` + `agy models` 실시간 모델 목록(과금 없음).
//  · Gemini CLI (`gemini -p`): 작업 폴더 설정 `.gemini/settings.json`(2026-12-09 — 시스템 설정 경로는 0.66 이 버린다, geminiCliSettings)
//    배정된 MCP 서버 + 작업 폴더 파일 도구 + 웹 도구(google_web_search·web_fetch)만 허용, 개인 MCP·훅·원격 분석 차단
//    + `GEMINI.md` + `--extensions none --allowed-mcp-server-names <name> --approval-mode yolo --output-format stream-json` + 이 폴더만 신뢰(GEMINI_CLI_TRUST_WORKSPACE).
//  · 기존 단일 턴 JSON `run()` 경로도 하위 호환용으로 그대로 유지한다.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { codexEnvironment, runProcess, cleanupRunDirectory } from './codex-ai.js';
import { validateCodexJob } from './codex-mcp.js';
import { MCP_SURFACE } from './tool-profiles.js';
import { taskEditorInstructions, modelBriefText, V3_BRIEF_INTRO } from './editor-instructions.js';
import { officeMcpPrompt, officeSystemInstructions, officeBriefMatches } from './office-agent-prompt.js';
import { readPersonalInstructions, geminiPersonalInstructionsPath, antigravityPersonalInstructionsPath, personalInstructionsAppend, runnerShellOn, runnerShellNote } from './personal-instructions.js';
import { withAiDebug, debugRecord, debugError, currentAiDebug } from './ai-debug.js';

const fault = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
const ABORTED = () => fault('ABORTED', '개인 AI 요청이 취소되었습니다.');
/** [hwpx-cowork 2026-12-02] Antigravity(`agy --effort`) 및 Gemini CLI 공통 추론 강도 옵션(Claude Code 와 동일) */
export const GOOGLE_CLI_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);

const TYPES = {
  'gemini-cli': { command: 'gemini', name: 'Gemini CLI', entry: ['@google', 'gemini-cli', 'dist', 'index.js'] },
  antigravity: { command: 'agy', name: 'Antigravity CLI' },
};

// [hwpx-cowork 2026-12-09] 웹 도구(사용자 결정 '절대 제한을 두지 않는다' — 모든 AI 길이 웹을 찾아 쓴다, 기본으로 켬). 셸·명령은 그대로 없다.
//  · Gemini CLI 0.66 내장 이름(설치된 bundle 의 WEB_SEARCH_TOOL_NAME·WEB_FETCH_TOOL_NAME): google_web_search · web_fetch
//  · Antigravity 1.5.x: search_web · read_url_content — 권한 규칙 read_url(…)·download_url(…)(execute_url = 브라우저 조작은 계속 막는다)
export const GEMINI_WEB_TOOLS = Object.freeze(['google_web_search', 'web_fetch']);
/**
 * [hwpx-cowork 2026-12-09] Gemini CLI 작업 폴더 설정(<작업 폴더>/.gemini/settings.json).
 * tools.core = 켜는 내장 도구 목록이자 정책 허용 목록 — Gemini CLI 0.66 은 core 를 주면 그 밖의 모든 도구를 core 보다 조금 낮은 우선순위로 거절하는데
 * (policy 'Core Tools Allowlist Enforcement'), 그 순위가 MCP 허용(mcp.allowed·trust)보다 높다 → 배정된 MCP 서버의 도구 꼴(mcp_<이름>_*)도 core 에 넣는다.
 * grep 도구 이름은 0.66 에서 grep_search(예전 search_file_content 는 별칭 — core 비교는 별칭을 풀지 않아 둘 다 적는다).
 */
// [hwpx-cowork] 2026-12-15 shell: 본인 요청이면 셸 도구(run_shell_command — 0.66 SHELL_TOOL_NAME)도 core 에(server/personal-instructions.js runnerShellOn)
export const GEMINI_SHELL_TOOL = 'run_shell_command';
export function geminiCliSettings(mcpName, bridge, { shell = false } = {}) {
  return {
    tools: { core: ['read_file', 'write_file', 'replace', 'glob', 'list_directory', 'grep_search', 'search_file_content', ...GEMINI_WEB_TOOLS, ...(shell ? [GEMINI_SHELL_TOOL] : []), `mcp_${mcpName}_*`] },
    mcpServers: { [mcpName]: { command: process.execPath, args: [bridge], trust: true, timeout: 600000 } },
    mcp: { allowed: [mcpName] },
    // 0.66 의 훅 끄기는 hooksConfig.enabled(enableHooks: settings.hooksConfig.enabled) — hooks 는 사건별 배열이라 { enabled:false } 를 주면
    // 'Invalid configuration … hooks.enabled Expected array' 로 설정 오류가 난다(2026-12-09 실제 실행에서 확인)
    hooksConfig: { enabled: false },
    context: { fileName: 'GEMINI.md' },
    telemetry: { enabled: false },
  };
}

const GOOGLE_NOTE = '이 실행에는 셸·명령 실행 도구가 없습니다. 웹 자료는 내장 웹 도구(검색·쪽 읽기)로 찾아 읽고, 웹의 파일(서식·HWPX 등)은 save_result_file 로 가져옵니다(이 PC 에서 받아 첨부로 올린다). 압축(zip 등)은 이 PC 작업 폴더(work/in/web/)에 받아 두기만 하므로(이 실행에는 풀 도구가 없다) 안의 파일을 따로 받는 주소를 찾아 그 주소로 받습니다. 그림·차트·그래프는 edit 의 figure op(svg 로 직접 그린다 — 그린 모습은 preview_figure 로 확인)로 만들고, 결과 파일이 꼭 필요하면 파일 쓰기 도구로 work/out/ 에 글 형식(SVG·CSV·Markdown 등)으로 쓴 뒤 upload_result_file로 올립니다. 파일 도구는 이 작업 폴더 안에서만 씁니다.';

// [hwpx-cowork] 2026-12-15 본인 요청(셸 도구가 켜진 실행)의 안내 — 공통 글은 server/personal-instructions.js runnerShellNote
const GOOGLE_SHELL_NOTE = `${runnerShellNote('셸 명령')} 웹 자료는 내장 웹 도구(검색·쪽 읽기)로 찾아 읽습니다. 파일 도구는 이 작업 폴더 안에서만 씁니다.`;

/** 첫 입력(MCP v3): 요청 내용(brief — task 응답과 같다)만 싣는다(Codex·Claude Code 실행기와 같은 꼴) */
export function googleMcpPrompt(job, brief, { shell = false } = {}) {
  return `hwpx MCP 도구로 배정된 작업 하나를 처리하세요. 문서=${job.docId} 요청=${job.requestId} 시도=${job.attempt}(도구의 doc_id·request_id·expected_attempt 에 이 값을 씁니다).
${V3_BRIEF_INTRO}
받은 내용으로 충분하면 바로 edit 를 부르고, 더 볼 것이 있을 때만 read 로 필요한 범위만 읽습니다. 결과는 edit 의 ops 에 모아 내고(op 꼴은 edit 도구 설명, 자세한 인자는 read(view='guide', id='ops')), 일이 끝나는 호출에 done="공유 요약 1~2문장" 을 줍니다.
${shell ? GOOGLE_SHELL_NOTE : GOOGLE_NOTE} 최종 답변은 처리 사실 한 줄이면 됩니다.
${modelBriefText(brief)}`;
}

export async function resolveGoogleCli(provider, command, env = process.env) {
  const type = TYPES[provider];
  command ||= type?.command;
  if (!type || typeof command !== 'string' || !command.trim() || /[\r\n\0]/.test(command)) throw fault('GOOGLE_CLI_COMMAND', 'Google CLI 실행 파일 경로를 확인하세요.');
  const explicit = path.isAbsolute(command) || /[\\/]/.test(command);
  const envPath = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
  const home = env.USERPROFILE || env.HOME;
  const localAppData = env.LOCALAPPDATA;
  const extraDirs = [
    ...(home ? [path.join(home, '.gemini', 'bin'), path.join(home, '.local', 'bin')] : []),
    ...(provider === 'antigravity' && localAppData ? [path.join(localAppData, 'agy', 'bin')] : []),
  ];
  const folders = explicit ? [''] : [...envPath.split(path.delimiter).filter(Boolean), ...extraDirs];
  const names = process.platform === 'win32' && !path.extname(command) ? [`${command}.exe`, `${command}.cmd`] : [command];
  for (const folder of folders) for (const name of names) {
    const file = path.resolve(folder, name);
    try { if (!(await fs.stat(file)).isFile()) continue; } catch { continue; }
    if (/\.cmd$/i.test(file)) {
      if (!type.entry || path.basename(file).toLowerCase() !== `${type.command}.cmd`) continue;
      const packageDir = path.join(path.dirname(file), 'node_modules', ...type.entry.slice(0, 2));
      const entries = [];
      // npm의 Windows shim은 패키지 bin을 가리킨다. Gemini 0.66부터 dist/index.js 대신 bundle/gemini.js를 쓴다.
      try {
        const manifest = JSON.parse(await fs.readFile(path.join(packageDir, 'package.json'), 'utf8'));
        const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[type.command];
        if (manifest.name === type.entry.slice(0, 2).join('/') && typeof bin === 'string') {
          const entry = path.resolve(packageDir, bin);
          const relative = path.relative(packageDir, entry);
          if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) entries.push(entry);
        }
      } catch { /* 예전 설치의 고정 경로도 확인한다. */ }
      entries.push(path.join(path.dirname(file), 'node_modules', ...type.entry));
      for (const entry of entries) {
        try { if ((await fs.stat(entry)).isFile()) return { file: process.execPath, args: [entry] }; } catch { /* 다음 후보 */ }
      }
      continue;
    }
    if (/\.(bat|ps1)$/i.test(file)) continue;
    return { file, args: [] };
  }
  throw fault('GOOGLE_CLI_NOT_FOUND', `${type.name}를 찾지 못했습니다. 설치 후 ${type.command}로 먼저 로그인하세요. 실행 파일은 --cli-command로 지정할 수 있습니다.`);
}

const EFFORT_SUFFIX_RE = /-(low|medium|high|xhigh|max)$/i;

/** Antigravity 모델 슬러그에 이미 추론 강도가 들어 있거나(예: gemini-4-neon-xhigh) orchestrator 모델이면 충돌하는 --effort 를 생략한다 */
export function antigravityEffortArg(model, effort) {
  if (!effort) return null;
  const m = String(model || '').trim();
  if (!m) return effort;
  if (/orchestrator/i.test(m)) return null;
  const suffix = EFFORT_SUFFIX_RE.exec(m)?.[1]?.toLowerCase();
  if (suffix && suffix !== effort) return null;
  return effort;
}

/** `agy models` 출력(탭 구분 `<id>\t<label>`) → [{ id, label?, efforts?, defaultEffort? }] (과금 없음) */
export async function listAntigravityModels({ command = 'agy', spawn, env = process.env, resolveCommand = resolveGoogleCli, signal } = {}) {
  const launch = await resolveCommand('antigravity', command, env);
  const res = await runProcess(launch, ['models'], { spawn, env: codexEnvironment(env), signal, timeoutMs: 15000, outputLimit: 256 * 1024 });
  if (res.code !== 0) return [];
  const seen = new Set();
  const out = [];
  for (const raw of String(res.stdout || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^id\b|^model\b|^---/i.test(line)) continue;
    const parts = line.split(/\t+|\s{2,}/);
    const id = String(parts[0] || '').trim();
    if (!id || !/^[A-Za-z0-9._:/@-]{1,200}$/.test(id) || id.startsWith('-') || seen.has(id)) continue;
    seen.add(id);
    const label = String(parts[1] || '').trim().slice(0, 80);
    const suffix = EFFORT_SUFFIX_RE.exec(id)?.[1]?.toLowerCase();
    const item = label && label !== id ? { id, label } : { id };
    if (suffix && GOOGLE_CLI_EFFORTS.includes(suffix)) { item.efforts = [suffix]; item.defaultEffort = suffix; }
    out.push(item);
  }
  return out;
}

/**
 * [hwpx-cowork 2026-12-21] Gemini CLI 가 지금 계정에서 고를 수 있는 모델 목록 — 모델을 부르지 않는다(사용자 지시: 코드에 박은 모델 목록을 두지 않는다).
 * ACP 모드(`gemini --acp`)에 initialize · session/new 두 줄을 보내고 입력을 닫으면 CLI 가 두 답을 내고 끝난다(0.66 실측 약 4초).
 * session/new 답의 models.availableModels[{modelId, name}] 를 쓴다. 로그인이 안 됐거나 계정이 이 CLI 를 못 쓰면 [](오류 글은 싣지 않는다).
 * 작업 폴더는 빈 임시 폴더 — 사용자 설정의 MCP·훅을 싣지 않게 그 폴더의 .gemini/settings.json 으로 끈다(실제 실행과 같은 꼴).
 */
export async function listGeminiCliModels({ command = 'gemini', spawn, env = process.env, resolveCommand = resolveGoogleCli, signal, tempRoot = os.tmpdir() } = {}) {
  let launch;
  try { launch = await resolveCommand('gemini-cli', command, env); } catch { return []; }
  let directory = null;
  try {
    directory = await fs.mkdtemp(path.join(tempRoot, 'hwpx-gemini-models-'));
    await fs.mkdir(path.join(directory, '.gemini'), { recursive: true });
    await fs.writeFile(path.join(directory, '.gemini', 'settings.json'), JSON.stringify({ mcpServers: {}, hooksConfig: { enabled: false }, telemetry: { enabled: false } }), 'utf8');
    const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } } }) + '\n'
      + JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: directory, mcpServers: [] } }) + '\n';
    const res = await runProcess(launch, ['--acp'], { spawn, env: { ...codexEnvironment(env), GEMINI_CLI_TRUST_WORKSPACE: 'true' }, cwd: directory, input, signal, timeoutMs: 40000, outputLimit: 1024 * 1024 });
    let available = null;
    for (const line of String(res.stdout || '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let msg; try { msg = JSON.parse(line); } catch { continue; }
      if (msg?.id === 2 && Array.isArray(msg.result?.models?.availableModels)) available = msg.result.models.availableModels;
    }
    const seen = new Set();
    const out = [];
    for (const m of available || []) {
      const id = String(m?.modelId || '').trim();
      if (!id || id.startsWith('-') || !/^[A-Za-z0-9._:/@-]{1,200}$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      const label = String(m?.name || '').trim().slice(0, 80);
      out.push(label && label !== id ? { id, label } : { id });
    }
    return out;
  } catch (e) {
    if (e?.code === 'ABORTED') throw e;
    return [];
  } finally {
    if (directory) await cleanupRunDirectory(directory).catch(() => {});
  }
}

/**
 * [hwpx-cowork 2026-12-02] Google CLI(Antigravity `agy -p --output-format stream-json` · Gemini CLI `--output-format stream-json`) 스트림 파서.
 * 사용량(input·output·cacheRead·modelCalls·toolCalls)·모델명·오류 텍스트를 추출한다.
 */
export function parseGoogleCliStream(stdout = '', provider = 'antigravity') {
  let init = null; let result = null; let model = null; let text = ''; let errorText = '';
  let modelCalls = 0; let toolCalls = 0;
  let input = 0; let output = 0; let cacheRead = 0; let hasUsage = false;
  const count = (v) => (Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  const lines = String(stdout || '').split(/\r?\n/).filter((l) => l.trim());
  for (const line of lines) {
    let ev;
    try { ev = JSON.parse(line); } catch { continue; }
    if (!ev || typeof ev !== 'object') continue;
    if (provider === 'antigravity') {
      if (ev.event === 'init' || ev.type === 'init') {
        init = ev;
        const initModel = ev.init?.model || ev.model;
        if (typeof initModel === 'string' && initModel) model = initModel;
      } else if (ev.event === 'step_update') {
        const step = ev.step_update || ev.step || ev;
        const done = !step?.state || step.state === 'DONE';
        if (done && (step?.step_type === 'tool' || step?.type === 'tool_call' || (!step?.step_type && (step?.tool_name || step?.toolName)))) toolCalls++;
        if (done && (step?.step_type === 'agent_response' || step?.type === 'model_turn' || step?.type === 'planner_response' || step?.role === 'assistant')) modelCalls++;
      } else if (ev.event === 'result') {
        result = ev.result || ev;
        if (typeof result?.model === 'string' && result.model) model = result.model;
        if (typeof result?.response === 'string') text = result.response;
        if (result?.error) errorText = typeof result.error === 'string' ? result.error : JSON.stringify(result.error);
        const u = result?.usage;
        if (u && typeof u === 'object') {
          hasUsage = true;
          input = count(u.input_tokens);
          output = count(u.output_tokens) + count(u.thinking_tokens);
          cacheRead = count(u.cache_read_tokens);
        }
      }
    } else {
      if (ev.type === 'init') {
        init = ev;
        if (typeof ev.model === 'string' && ev.model) model = ev.model;
      } else if (ev.type === 'message' && ev.role === 'assistant') {
        modelCalls++;
        if (typeof ev.content === 'string') text += ev.content;
      } else if (ev.type === 'tool_use') {
        toolCalls++;
      } else if (ev.type === 'result' || ev.response !== undefined || ev.stats !== undefined) {
        result = ev;
        if (typeof ev.response === 'string') text = ev.response;
        if (ev.error) errorText = typeof ev.error === 'string' ? ev.error : JSON.stringify(ev.error);
        const s = ev.stats;
        if (s && typeof s === 'object') {
          if (s.models && typeof s.models === 'object') {
            hasUsage = true;
            for (const [mName, m] of Object.entries(s.models)) {
              if (!model && mName) model = mName;
              input += count(m?.tokens?.input ?? m?.tokens?.prompt);
              output += count(m?.tokens?.candidates ?? m?.tokens?.output);
              cacheRead += count(m?.tokens?.cached);
              if (count(m?.api?.totalRequests) > 0) modelCalls = Math.max(modelCalls, count(m.api.totalRequests));
            }
          } else if (s.input_tokens != null || s.output_tokens != null || s.total_tokens != null) {
            hasUsage = true;
            input = count(s.input_tokens);
            output = count(s.output_tokens);
            cacheRead = count(s.cached);
          }
          if (count(s.tool_calls) > 0) toolCalls = Math.max(toolCalls, count(s.tool_calls));
        }
      }
    }
  }
  const usage = {
    ...(hasUsage ? { input, output, ...(cacheRead ? { cacheRead } : {}) } : {}),
    ...(modelCalls > 0 ? { modelCalls } : { modelCallsUnknown: true }),
    toolCalls,
  };
  return { init, result, model, text, errorText, usage };
}

function checkModel(model) {
  if (model != null && (typeof model !== 'string' || !model.trim() || model.trim().startsWith('-') || model.length > 200 || /[\r\n\0\s]/.test(model.trim()))) {
    throw fault('GOOGLE_CLI_INPUT_INVALID', '모델 ID를 확인하세요.');
  }
}

function checkEffort(effort) {
  if (effort != null && !GOOGLE_CLI_EFFORTS.includes(effort)) {
    throw fault('GOOGLE_CLI_INPUT_INVALID', `추론 강도는 ${GOOGLE_CLI_EFFORTS.join('·')} 중 하나입니다.`);
  }
}

export class GoogleCliProposer {
  constructor({ provider = 'gemini-cli', command, model, effort, timeoutMs = null, mcp = null } = {}, dependencies = {}) {
    if (!TYPES[provider]) throw fault('GOOGLE_CLI_INPUT_INVALID', 'gemini-cli 또는 antigravity를 선택하세요.');
    checkModel(model);
    checkEffort(effort);
    if (timeoutMs != null && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)) throw fault('GOOGLE_CLI_INPUT_INVALID', '응답 제한 시간을 확인하세요.');
    Object.assign(this, { provider, command, model: model?.trim() || undefined, effort: effort || undefined, timeoutMs, enabled: true, agentName: TYPES[provider].name });
    void mcp; this.mcpSurface = MCP_SURFACE;   // MCP v3 하나(2026-12-03) — 예전 값 mcp 1·2 는 받기만 한다
    this.env = dependencies.env || process.env;
    this.spawn = dependencies.spawn;
    this.resolveCommand = dependencies.resolveCommand || resolveGoogleCli;
    this.tempRoot = dependencies.tempRoot || os.tmpdir();
  }

  // 웹의 연결별 모델·추론 강도(server/ai-run.js) — Codex·Claude Code 실행기와 동일한 인터페이스
  get runKind() { return this.provider; }
  get runSettings() { return { model: this.model || null, effort: this.effort || null }; }
  setRunSettings({ model = null, effort = null } = {}) {
    checkModel(model);
    checkEffort(effort);
    this.model = model?.trim() || undefined;
    this.effort = effort || undefined;
  }

  /** 지금 계정에서 쓸 수 있는 모델 목록을 과금 없이 받는다 — Antigravity `agy models`, Gemini CLI ACP session/new(2026-12-21 — 박아 둔 목록 없음) */
  async listModels({ signal } = {}) {
    if (this.provider === 'antigravity') return listAntigravityModels({ command: this.command || 'agy', spawn: this.spawn, env: this.env, resolveCommand: this.resolveCommand, signal });
    return listGeminiCliModels({ command: this.command || 'gemini', spawn: this.spawn, env: this.env, resolveCommand: this.resolveCommand, signal, tempRoot: this.tempRoot });
  }

  async invoke(launch, args, options = {}) {
    try { return await runProcess(launch, args, { spawn: this.spawn, env: codexEnvironment(this.env), ...options }); }
    catch (e) {
      if (e.code === 'ABORTED') throw e;
      const code = e.code === 'CODEX_TIMEOUT' ? 'GOOGLE_CLI_TIMEOUT' : e.code === 'CODEX_OUTPUT_LIMIT' ? 'GOOGLE_CLI_OUTPUT_LIMIT' : 'GOOGLE_CLI_FAILED';
      throw fault(code, 'Google CLI 실행을 완료하지 못했습니다. 설치·로그인·사용 한도를 확인하세요.');
    }
  }

  // 모델 호출 없이 설치·필수 옵션만 확인. 캐시 토큰의 실제 유효성은 첫 요청 때 확인된다.
  async check({ signal } = {}) {
    const state = { installed: false, ready: false, authMode: 'cli-login', loginVerified: false, effortOption: false, reason: '', code: null };
    try {
      const launch = await this.resolveCommand(this.provider, this.command, this.env);
      const result = await this.invoke(launch, ['--help'], { signal, timeoutMs: 60000, outputLimit: 256 * 1024 });
      const help = result.stdout + result.stderr;
      const required = this.provider === 'antigravity'
        ? ['--input-format', '--output-format', '--disable-slash-commands', '--mode', '--settings']
        : ['--prompt', '--output-format', '--extensions', '--allowed-mcp-server-names'];
      if (result.code !== 0 || required.some(flag => !help.includes(flag))) throw fault('GOOGLE_CLI_UNSUPPORTED', 'Google CLI를 업데이트하세요. 필요한 비대화형 실행 옵션이 없습니다.');
      state.installed = true; state.ready = true;
      state.effortOption = this.provider === 'antigravity' && help.includes('--effort');
      state.printOption = this.provider === 'antigravity' && (/\s-p\b|--print\b/.test(help));
      state.yoloOption = this.provider === 'gemini-cli' && help.includes('--approval-mode');
      state.note = `${TYPES[this.provider].command}로 먼저 Google 계정에 로그인하세요. 로그인 유효성·모델 권한은 실제 요청에서 확인됩니다. 이 점검은 모델을 호출하지 않습니다.`;
    } catch (e) {
      if (e.code === 'ABORTED') throw e;
      state.code = e.code || 'GOOGLE_CLI_FAILED'; state.reason = e.message;
    }
    return state;
  }

  /**
   * [hwpx-cowork 2026-12-02] Codex·Claude Code 실행기와 동일한 MCP 도구 직접 실행 경로(HWPX MCP v3 + Office DOCX/PPTX/XLSX).
   * 작업 폴더·MCP 설정·지침 파일(AGENTS.md / GEMINI.md)을 임시 격리 폴더에 생성하고,
   * 토큰은 환경 변수로만 브리지(server/codex-mcp.js)에 전달한다(파일·명령줄 미기록).
   */
  async runMcp(job, { url, token, session, signal, brief, personal = false } = {}) {
    return withAiDebug({ context: { route: this.provider, docId: job?.docId, requestId: job?.requestId, attempt: job?.attempt } },
      () => this._runMcpRecorded(job, { url, token, session, signal, brief, personal }));
  }

  async _runMcpRecorded(job, { url, token, session, signal, brief, personal = false } = {}) {
    validateCodexJob(job);
    const office = job.type === 'office';
    if (job.type !== 'request' && !office) throw fault('GOOGLE_CLI_INPUT_INVALID', `${TYPES[this.provider].name} 실행기는 일반 AI 요청만 처리합니다.`);
    if (office && !officeBriefMatches(job, brief)) throw fault('GOOGLE_CLI_INPUT_INVALID', '요청 내용이 배정된 office 요청과 일치하지 않습니다.');
    if (!office && (!brief || brief.doc_id !== job.docId || brief.request_id !== job.requestId || (brief.attempt ?? 1) !== job.attempt || brief.instruction_hidden || brief.surface !== MCP_SURFACE)) {
      throw fault('GOOGLE_CLI_INPUT_INVALID', '요청 내용이 배정된 요청·시도와 일치하지 않습니다.');
    }
    const endpoint = new URL(url);
    if (!['http:', 'https:'].includes(endpoint.protocol) || !/\/mcp\/?$/.test(endpoint.pathname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !token || !/^[A-Za-z0-9_-]{1,64}$/.test(session || '')) {
      throw fault('GOOGLE_CLI_INPUT_INVALID', '작업의 MCP 연결 정보를 확인하세요.');
    }
    if (signal?.aborted) throw ABORTED();
    const checked = await this.check({ signal });
    if (!checked.ready) throw fault(checked.code || 'GOOGLE_CLI_AUTH_REQUIRED', checked.reason);
    if (signal?.aborted) throw ABORTED();

    const base = await fs.realpath(this.tempRoot);
    const directory = await fs.mkdtemp(path.join(base, 'hwpx-google-cli-'));
    try {
      await fs.chmod(directory, 0o700);
      const work = path.join(directory, 'work');
      for (const sub of ['in', 'out', 'tmp']) await fs.mkdir(path.join(work, sub), { recursive: true });
      const temp = path.join(work, 'tmp');
      const bridge = fileURLToPath(new URL('./codex-mcp.js', import.meta.url));
      const mcpName = office ? job.kind : 'hwpx';
      let instructions = office ? officeSystemInstructions(brief) : taskEditorInstructions(MCP_SURFACE);
      if (personal === true) {
        const pPath = this.provider === 'antigravity' ? antigravityPersonalInstructionsPath(this.env) : geminiPersonalInstructionsPath(this.env);
        const append = personalInstructionsAppend(await readPersonalInstructions(pPath).catch(() => null));
        if (append) instructions = `${instructions}\n\n${append}`;
      }
      // 셸(2026-12-15 — 본인 요청만, runnerShellOn): Gemini CLI 는 core 에 run_shell_command, Antigravity 는 권한 규칙 command(*) 허용
      const shell = runnerShellOn(personal, this.env);
      const prompt = office ? officeMcpPrompt(job, brief) : googleMcpPrompt(job, brief, { shell });
      const launch = await this.resolveCommand(this.provider, this.command, this.env);
      const env = {
        ...codexEnvironment(this.env), TEMP: temp, TMP: temp, TMPDIR: temp,
        HWPX_COWORK_DEBUG_DIR: currentAiDebug()?.directory, HWPX_COWORK_TOKEN: token,
        HWPX_CODEX_JOB: JSON.stringify({
          job: { ...job, agentId: this.agentName }, url, session, filesDir: work,
          ...(this.env.HWPX_COWORK_DESKTOP_PIPE ? { pipe: JSON.parse(this.env.HWPX_COWORK_DESKTOP_PIPE) } : {}),
        }),
      };
      let args; let stdin;
      if (this.provider === 'antigravity') {
        const agentsDir = path.join(directory, '.agents');
        await fs.mkdir(agentsDir, { recursive: true });
        await fs.writeFile(path.join(agentsDir, 'mcp_config.json'), JSON.stringify({
          mcpServers: { [mcpName]: { command: process.execPath, args: [bridge], timeoutSeconds: 600 } },
        }), { encoding: 'utf8', mode: 0o600 });
        await fs.writeFile(path.join(directory, 'AGENTS.md'), instructions, { encoding: 'utf8', mode: 0o600 });
        const settingsFile = path.join(directory, 'settings.json');
        // [hwpx-cowork 2026-12-03] Antigravity CLI 공식 권한 규칙: 'strict' 는 allow 규칙까지 무시하고 매 호출 확인을 요구하므로
        // headless 에서 모든 MCP 호출이 거절된다. 'request-review' + allowNonWorkspaceAccess:false 로 배정된 MCP 와 work 폴더만 허용하고
        // 셸·다른 MCP 는 차단한다(2026-12-09 부터 웹 읽기·내려받기는 허용 — 위 GEMINI_WEB_TOOLS 주석).
        await fs.writeFile(settingsFile, JSON.stringify({
          toolPermission: 'request-review',
          allowNonWorkspaceAccess: false,
          permissions: {
            // [hwpx-cowork 2026-12-09] 웹 읽기·내려받기(read_url·download_url)를 연다 — 셸(command)·브라우저 조작(execute_url)은 그대로 막는다
            // [hwpx-cowork 2026-12-15] 본인 요청이면 셸(command)도 허용(runnerShellOn) — 남의 요청은 그대로 막는다
            allow: [`mcp(${mcpName}/*)`, `read_file(${work})`, `write_file(${work})`, 'read_file(work)', 'write_file(work)', 'read_url(*)', 'download_url(*)', ...(shell ? ['command(*)'] : [])],
            ask: [],
            deny: shell ? ['execute_url(*)'] : ['execute_url(*)', 'command(*)'],
          },
        }), { encoding: 'utf8', mode: 0o600 });
        // [hwpx-cowork 2026-12-03] --input-format stream-json 은 stdin NDJSON 으로 프롬프트를 받으므로 -p 를 함께 넘기지 않는다
        // (-p 가 바로 뒤 '--input-format' 을 프롬프트 문자열로 삼켜 종료 코드 2 로 실패한다).
        args = [
          '--input-format', 'stream-json', '--output-format', 'stream-json',
          '--disable-slash-commands', '--settings', settingsFile,
        ];
        if (this.model) args.push('--model', this.model);
        const effortArg = checked.effortOption ? antigravityEffortArg(this.model, this.effort) : null;
        if (effortArg) args.push('--effort', effortArg);
        stdin = JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n';
      } else {
        await fs.writeFile(path.join(directory, 'GEMINI.md'), instructions, { encoding: 'utf8', mode: 0o600 });
        // [hwpx-cowork 2026-12-09] 설정은 작업 폴더 설정(<작업 폴더>/.gemini/settings.json)으로 준다 — Gemini CLI 0.66 은 시스템 설정
        // (GEMINI_CLI_SYSTEM_SETTINGS_PATH)이 관리자·SYSTEM 소유가 아닌 폴더에 있으면 'Security Warning: Skipping system settings file' 로 통째로 버리고,
        // 신뢰하지 않은 폴더면 headless 실행을 멈춘다('not running in a trusted directory') — 이 PC 에서 가짜 API 로 확인(모델 호출 없음).
        // 신뢰는 이 실행의 환경 변수 GEMINI_CLI_TRUST_WORKSPACE=true 로 이 임시 작업 폴더에만 준다(--skip-trust 와 같은 값 — 사용자 trustedFolders.json 은 건드리지 않음).
        const settingsDir = path.join(directory, '.gemini');
        await fs.mkdir(settingsDir, { recursive: true });
        await fs.writeFile(path.join(settingsDir, 'settings.json'), JSON.stringify(geminiCliSettings(mcpName, bridge, { shell })), { encoding: 'utf8', mode: 0o600 });
        env.GEMINI_CLI_TRUST_WORKSPACE = 'true';
        args = [
          '--prompt', 'Process the assigned document request supplied on stdin using the configured MCP tools and finish with edit(done) or finish.',
          '--output-format', 'stream-json', '--extensions', 'none',
          '--allowed-mcp-server-names', mcpName,
          ...(checked.yoloOption ? ['--approval-mode', 'yolo'] : []),
        ];
        if (this.model) args.push('--model', this.model);
        stdin = prompt;
      }

      const metadata = (usage, actualModel = null) => ({
        usage, model: actualModel || this.model || `${this.provider}-default`, effort: this.effort, execution: 'tool-agent',
      });
      let result;
      try {
        result = await runProcess(launch, args, { spawn: this.spawn, env, cwd: directory, input: stdin, signal, timeoutMs: this.timeoutMs });
      } catch (e) {
        if (e.code === 'ABORTED') throw Object.assign(ABORTED(), metadata({ modelCallsUnknown: true }));
        const code = e.code === 'CODEX_TIMEOUT' ? 'GOOGLE_CLI_TIMEOUT' : e.code === 'CODEX_OUTPUT_LIMIT' ? 'GOOGLE_CLI_OUTPUT_LIMIT' : 'GOOGLE_CLI_FAILED';
        throw Object.assign(fault(code, `${TYPES[this.provider].name} 실행을 완료하지 못했습니다. 설치·로그인·사용 한도를 확인하세요.`), metadata({ modelCallsUnknown: true }));
      }
      const parsed = parseGoogleCliStream(result.stdout, this.provider);
      debugRecord('google-cli.mcp.parsed', parsed, { provider: this.provider, exitCode: result.code });
      const meta = metadata(parsed.usage, parsed.model);
      if (signal?.aborted) throw Object.assign(ABORTED(), meta);
      const statusFailed = this.provider === 'antigravity' && parsed.result && parsed.result.status && parsed.result.status !== 'SUCCESS';
      if (result.code !== 0 || statusFailed || parsed.errorText) {
        const said = `${parsed.errorText || ''} ${result.stderr || ''}`;
        if (/not logged in|login|authenticat|oauth|credential|unauthenticated/i.test(said)) {
          throw fault('GOOGLE_CLI_AUTH_REQUIRED', `${TYPES[this.provider].name} 로그인이 필요합니다. ${TYPES[this.provider].command}를 실행해 본인 Google 계정에 로그인해 주세요.`, meta);
        }
        throw fault('GOOGLE_CLI_FAILED', `${TYPES[this.provider].name}가 작업을 완료하지 못했습니다. ${TYPES[this.provider].command}로 로그인·모델·사용 한도를 확인하세요.`, meta);
      }
      return { directMcp: true, ...meta };
    } finally {
      const resolved = path.resolve(directory);
      if (path.dirname(resolved) !== base || !path.basename(resolved).startsWith('hwpx-google-cli-')) throw new Error('임시 폴더 경로가 올바르지 않습니다.');
      await cleanupRunDirectory(resolved, TYPES[this.provider].name);   // 2026-12-16 시간 안에 끝나는 정리(server/codex-ai.js removeRunDirectory)
    }
  }
}
