// 본인 Claude 구독 로그인으로 공식 Claude Code CLI(claude -p)를 실행하고, 배정된 요청을 MCP 도구로 직접 처리한다(2026-11-13).
// 채널 없이 실시간으로 처리하는 Claude Code 실행기 — Codex 실행기(server/codex-ai.js)와 같은 꼴이다:
//   실행기(server/worker.js)가 새 요청 알림·선점·임대 갱신을 맡고, 요청마다 claude -p 를 한 번 띄운다.
//   모델은 이 요청에 묶인 hwpx MCP v3(server/codex-mcp.js — 문서·요청·시도 고정, 본문 반영 도구 없음)로 읽고 edit 로 제안하고 edit(done)·finish 로 끝낸다.
// 허용 범위(docs/SUBSCRIPTION_LOGIN_PLAN_2026-11-10.md §4.2): 수정하지 않은 공식 Claude Code 에 사용자가 자기 구독으로 로그인해
//   자기 요청만 처리한다 — 실행기는 로그인 정보·토큰을 읽거나 Anthropic 을 직접 부르지 않는다. claude -p 사용분은 구독 한도에서 나간다.
// 격리(2026-11-13 가짜 키·이 PC 의 401/400 서버로 확인 — 실제 모델 호출 없음):
//   --restricted  : 사용자·프로젝트·로컬 설정(훅·권한·MCP)과 사용자 CLAUDE.md 를 읽지 않고, 명령·코드 실행 도구를 빼며(웹 가져오기 WebFetch 도 빼지만
//                   --tools 에 이름을 적으면 남긴다 — claude 2.1.327 --help), 파일 도구를 작업 폴더 안에 가둔다. 구독 로그인(OAuth)은 그대로 쓴다.
//   --tools …     : 내장 도구는 파일 도구(Read·Write·Edit·Glob·Grep)와 웹 도구(WebSearch·WebFetch)만 — 명령 실행(Bash·PowerShell) 없음
//                   (2026-12-09 사용자 결정: 모든 AI 길이 웹을 찾아 쓸 수 있게 — 웹 도구는 기본으로 켠다, 그 밖의 격리는 그대로)
//   --strict-mcp-config --mcp-config : 이 요청의 hwpx 브리지 하나만. 브리지는 claude 의 환경 변수(토큰·작업)를 물려받는다 — 토큰을 파일·명령줄에 쓰지 않는다
//   --permission-mode dontAsk + --allowedTools : 허용한 도구 밖은 묻지 않고 거절
// API 키로 돌지 않게: ANTHROPIC_* 환경 변수는 넘기지 않고, 'claude auth status' 가 Claude 구독 로그인(claude.ai·setup-token)일 때만 시작한다.
// MCP 는 v3 하나다(2026-12-03): Codex 실행기와 같이 실행기가 받은 요청 내용(brief)을 첫 입력에 싣고, 지침은 taskEditorInstructions('v3'),
//   브리지는 작업 도구 다섯(task·read·ask·edit·finish)과 그림·파일 도구만 중계한다. 예전 연결(v1)의 첫 입력·지침은 지웠다.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn as nodeSpawn } from 'node:child_process';
import { runProcess, cleanupRunDirectory } from './codex-ai.js';
import { validateCodexJob } from './codex-mcp.js';
import { readPersonalInstructions, claudePersonalInstructionsPath, claudePersonalAppend, runnerShellOn, runnerShellNote } from './personal-instructions.js';
import { withAiDebug, debugRecord, debugError, currentAiDebug } from './ai-debug.js';
import { MCP_SURFACE } from './tool-profiles.js';
import { taskEditorInstructions, modelBriefText, V3_BRIEF_INTRO } from './editor-instructions.js';
import { officeMcpPrompt, officeSystemInstructions, officeBriefMatches } from './office-agent-prompt.js';

const fault = (code, message, extra = {}) => Object.assign(new Error(message), { code }, extra);
// server/worker.js 가 실행기를 멈추는 오류 코드(이름은 Codex 때 지었지만 뜻은 같다 — 설치·판·로그인·실행 실패).
// 멈추면 남은 대기 요청을 실패로 만들지 않고 보존한다.
const STOP = Object.freeze({ notFound: 'CODEX_NOT_FOUND', unsupported: 'CODEX_UNSUPPORTED', auth: 'CODEX_AUTH_REQUIRED', apiAuth: 'CODEX_API_AUTH', failed: 'CODEX_FAILED' });
/** claude --effort 가 받는 값(Claude Code 2.1.x) */
export const CLAUDE_EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
/** 요청·메모·연결 목록에 보이는 이름(웹은 'Claude Code' 로 줄여 보인다 — web/util.js agentEnvName) */
export const CLAUDE_AGENT_NAME = 'Claude Code (실행기)';
const FILE_TOOLS = 'Read,Write,Edit,Glob,Grep';
// 웹 도구(2026-12-09 사용자 결정 — 제한 없이 웹 검색·가져오기). --restricted 는 WebFetch 를 빼지만 --tools 에 적으면 남는다. --allowedTools 에도 넣어 dontAsk 에서 묻지 않고 쓴다
export const CLAUDE_WEB_TOOLS = 'WebSearch,WebFetch';
const BUILTIN_TOOLS = `${FILE_TOOLS},${CLAUDE_WEB_TOOLS}`;
// [hwpx-cowork] 2026-12-15 사용자 결정 '내 요청에만': 실행기 주인 본인이 맡긴 요청(server/worker.js isPersonal — 개인 지침과 같은 판정)이면
// 명령·코드 실행 도구도 켠다. --restricted 는 이 도구를 빼지만 --tools 에 이름을 적으면 남긴다(claude 2.1.327 --help). Windows 는 PowerShell 도구도.
// Claude Code 는 Windows 에 Codex 같은 OS 격리(쓰기를 작업 폴더로 가두는 샌드박스)가 없어 명령이 사용자 권한으로 실행된다 —
// 그래서 남의 요청(공유·튜토리얼)에는 켜지 않는다. 끄기: 실행기 환경 변수 HWPX_COWORK_RUNNER_SHELL=0
export function claudeShellTools(platform = process.platform) { return platform === 'win32' ? 'Bash,PowerShell' : 'Bash'; }
// PowerShell 도구는 환경 변수 CLAUDE_CODE_USE_POWERSHELL_TOOL=1 일 때만 생긴다(claude 2.1.327 — 가짜 로컬 API 로 모델에 보내는 도구 목록을 확인, 모델 호출 없음)
export function claudeShellEnv(shell, platform = process.platform) { return shell && platform === 'win32' ? { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' } : {}; }
// 실행기에 꼭 필요한 옵션 — 없는 판이면 업데이트를 안내한다
const REQUIRED_FLAGS = ['--print', '--output-format', '--mcp-config', '--strict-mcp-config', '--restricted', '--tools', '--allowedTools', '--permission-mode', '--no-session-persistence', '--system-prompt', '--disable-slash-commands'];
const SUBSCRIPTION_AUTH = new Set(['claude.ai', 'oauth_token']);   // claude.ai = 구독 계정 로그인, oauth_token = claude setup-token(구독 전용 장기 토큰)
const ABORTED = () => fault('ABORTED', '개인 AI 요청이 취소되었습니다.');
// 이 실행에는 명령·코드 실행 도구가 없다 — Codex 공통 지시의 'Python 으로 파일' 대신 쓸 길
// 웹(2026-12-09): WebSearch·WebFetch 로 찾아 읽는다. WebFetch 는 쪽 내용을 읽어 줄 뿐 파일을 작업 폴더에 받지 않는다 — 웹의 파일을 들여오는 길은 공통 지침(save_result_file)
// 그림·차트·그래프는 edit 의 figure op(svg 로 직접 그린다 — 2026-11-18, 한/글 차트 개체 chart op 는 숨긴 op: server/mcp2/ops.js HIDDEN_OPS)
const CLAUDE_NOTE = '이 실행(Claude Code 실행기)에는 명령·코드 실행 도구(Bash·PowerShell·Python)가 없습니다. 웹 자료는 WebSearch(검색)·WebFetch(쪽 읽기)로 찾아 읽습니다 — WebFetch 는 파일을 받지 않으므로 웹의 파일(서식·HWPX 등)은 save_result_file 로 가져옵니다(이 PC 에서 받아 첨부로 올린다). 압축(zip 등)은 이 PC 작업 폴더(work/in/web/)에 받아 두기만 하므로(이 실행에는 풀 도구가 없다) 안의 파일을 따로 받는 주소를 찾아 그 주소로 받습니다. 그림·차트·그래프는 edit 의 figure op(svg 로 직접 그린다 — 그린 모습은 preview_figure 로 확인)로 만들고, 결과 파일이 꼭 필요하면 Write 도구로 work/out/ 에 글 형식(SVG·CSV·Markdown 등)으로 쓴 뒤 upload_result_file로 올립니다. 파일 도구는 이 작업 폴더 안에서만 씁니다. Grep 의 pattern 은 ripgrep 정규식 문법입니다 — 앞보기·뒤보기((?=…)·(?!…)·(?<=…))가 필요한 조건은 넓게 찾은 뒤 결과 줄을 읽어 고릅니다.';   // [hwpx-cowork] 2026-12-13 실험 e4-cc: Grep 에 앞보기 정규식을 줘 ripgrep 이 거절
// [hwpx-cowork] 2026-12-15 본인 요청(명령 실행 도구가 켜진 실행)의 안내 — 압축·웹 파일은 Codex 실행기(codexWebNote)처럼 work/ 안에서 풀어 필요한 것만 올린다
const GREP_NOTE = 'Grep 의 pattern 은 ripgrep 정규식 문법입니다 — 앞보기·뒤보기((?=…)·(?!…)·(?<=…))가 필요한 조건은 넓게 찾은 뒤 결과 줄을 읽어 고릅니다.';
const CLAUDE_SHELL_NOTE = (platform = process.platform) => `${runnerShellNote(claudeShellTools(platform).split(',').join('·'))} 웹 자료는 WebSearch(검색)·WebFetch(쪽 읽기)로 찾아 읽습니다. 파일 도구는 이 작업 폴더 안에서만 씁니다. ${GREP_NOTE}`;

/**
 * 첫 입력(MCP v3 — server/mcp2.js). 일하는 방식은 모델 지침(taskEditorInstructions)과 도구 설명(edit 의 op 꼴 포함)에 있으므로
 * 여기는 요청 내용(brief — task 응답과 같다)만 싣는다(Codex 실행기의 codexMcpPrompt 와 같은 꼴, 코드 모드 안내는 없음)
 */
// [hwpx-cowork] 2026-12-13 resumed = { why } — 앞 실행이 결과 기록 없이 끊겨 실행기가 같은 요청을 다시 시작한 실행(server/worker.js restartAfterCutOff, 사례 e5-cc-fail1).
// 앞 실행이 저장한 결과는 요청 내용의 existing 에 있다(server/mcp2/service.js agentBrief) — 그 사실과 이어 가는 길만 한 줄로
export function claudeMcpPrompt(job, brief, { resumed = null, shell = false, platform = process.platform } = {}) {
  const again = resumed ? `\n${resumedLine(resumed, brief)}` : '';
  const note = shell ? CLAUDE_SHELL_NOTE(platform) : CLAUDE_NOTE;
  return `hwpx MCP 도구로 배정된 작업 하나를 처리하세요. 문서=${job.docId} 요청=${job.requestId} 시도=${job.attempt}(도구의 doc_id·request_id·expected_attempt 에 이 값을 씁니다).${again}
${V3_BRIEF_INTRO}
받은 내용으로 충분하면 바로 edit 를 부르고, 더 볼 것이 있을 때만 read 로 필요한 범위만 읽습니다. 결과는 edit 의 ops 에 모아 내고(op 꼴은 edit 도구 설명, 자세한 인자는 read(view='guide', id='ops')), 일이 끝나는 호출에 done="공유 요약 1~2문장" 을 줍니다.
${note} 최종 답변은 처리 사실 한 줄이면 됩니다.
${modelBriefText(brief)}`;
}

/** 다시 시작한 실행의 첫 입력 한 줄(앞 실행이 남긴 결과가 있으면 이어 가는 길, 없으면 처음부터) */
export function resumedLine(resumed, brief) {
  const why = typeof resumed?.why === 'string' && resumed.why ? `(${resumed.why.slice(0, 300)})` : '';
  return brief?.existing
    ? `이 실행은 같은 요청을 다시 시작한 것입니다 — 앞 실행이 결과 기록 없이 끊겼습니다${why}. 앞 실행이 저장한 결과(요청 내용의 existing)는 그대로 있으니 read(view='proposals') 로 보고 남은 일만 이어서 합니다.`
    : `이 실행은 같은 요청을 다시 시작한 것입니다 — 앞 실행이 결과 기록 없이 끊겼습니다${why}. 앞 실행이 저장한 결과는 없어 요청 내용대로 처음부터 처리합니다.`;
}

/**
 * [hwpx-cowork] 2026-12-13 사례 e5-cc-fail1: claude -p 가 결과 줄(result) 없이 끝났을 때(실측 — 도구 7번 뒤 생각 중 system/thinking_tokens 116줄을 내다 종료 코드 1, stderr 없음)
 * 그 실행의 마지막 기록 요약. text = 서버의 요청 실패 글·작업 기록·실행기 로그에 싣는 글(기록 종류·수·종료 코드·사용 한도 상태 — 문서 글·지시·제공자 오류 원문은 싣지 않는다),
 * detail = stderr 끝 줄(AI 디버그 기록 claude.cut_off 에만 — 제공자 오류 원문에는 키·지시가 들 수 있어 서버·실행기 로그로 보내지 않는다, server/worker.js 의 같은 규칙),
 * rejected = 마지막 사용 한도 알림이 '거절'(한도 도달)
 */
export function claudeCutOff(stdout = '', stderr = '', code = null) {
  const events = [];
  for (const line of String(stdout).split('\n')) { if (!line.trim()) continue; try { const e = JSON.parse(line); if (e && typeof e === 'object') events.push(e); } catch { /* 줄이 잘렸으면 건너뛴다 */ } }
  const word = (v) => (typeof v === 'string' && /^[A-Za-z_]{1,40}$/.test(v) ? v : '');
  const kind = (e) => [word(e.type), word(e.subtype)].filter(Boolean).join('/') || '?';
  const last = events.at(-1);
  let run = 0; for (let i = events.length - 1; i >= 0 && kind(events[i]) === kind(last); i--) run++;
  const tools = new Set();
  for (const e of events) if (e.type === 'assistant') for (const b of Array.isArray(e.message?.content) ? e.message.content : []) if (b?.type === 'tool_use') tools.add(b.id || tools.size);
  const rate = events.filter((e) => e.type === 'rate_limit_event').at(-1)?.rate_limit_info;
  const pct = Number.isFinite(Number(rate?.utilization)) ? ` ${Math.round(Number(rate.utilization) * 100)}%` : '';
  const lines = String(stderr).split(/\r?\n/).map((x) => x.trim()).filter(Boolean);
  const text = [`CLI 종료 코드 ${Number.isInteger(code) ? code : '없음'}`, '결과 기록 없음',
    last ? `마지막 기록 ${kind(last)}${run > 1 ? ` ×${run}` : ''}` : '기록 없음', tools.size ? `도구 호출 ${tools.size}번 뒤` : '',
    rate ? `사용 한도 ${word(rate.rateLimitType) || '?'}${pct} ${word(rate.status) || '?'}` : '', lines.length ? `stderr ${lines.length}줄(실행기 로그)` : 'stderr 없음'].filter(Boolean).join(' · ');
  return { text, detail: lines.slice(-3).join(' / ').slice(-400), rejected: rate?.status === 'rejected' };
}

/** OS·로그인 저장소·네트워크에 필요한 값만 남긴다(ANTHROPIC_* 키·주소, 클라우드 제공자 설정, 바깥 Claude Code 세션 표시는 넘기지 않는다) */
export function claudeEnvironment(env = process.env) {
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|USERPROFILE|USERNAME|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|PROGRAMW6432|XDG_CONFIG_HOME|XDG_DATA_HOME|XDG_RUNTIME_DIR|CLAUDE_CONFIG_DIR|CLAUDE_CODE_OAUTH_TOKEN|CLAUDE_CODE_GIT_BASH_PATH|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|HTTP_PROXY|HTTPS_PROXY|NO_PROXY|ALL_PROXY|LANG|LC_ALL)$/i;
  const clean = Object.fromEntries(Object.entries(env).filter(([key, value]) => allowed.test(key) && typeof value === 'string'));
  clean.NO_COLOR = '1';
  clean.DISABLE_AUTOUPDATER = '1';   // 요청을 처리하는 도중 스스로 업데이트하지 않는다(업데이트는 사용자가 claude update)
  // [hwpx-cowork] 2026-12-11 MCP 도구 결과 한도(기본 25,000 토큰 — 넘으면 대화에 싣지 않고 파일로 돌린다): 긴 기관 서식 SKILL.md(140,000자 ≈ 7만 토큰)와
  // 서버 응답 한도(config.limits.mcpResponseChars 기본 100,000자)를 한 번에 받게. 사용자가 이미 정했으면 그 값
  clean.MAX_MCP_OUTPUT_TOKENS = typeof env.MAX_MCP_OUTPUT_TOKENS === 'string' && /^\d+$/.test(env.MAX_MCP_OUTPUT_TOKENS) ? env.MAX_MCP_OUTPUT_TOKENS : '80000';
  return clean;
}

/** claude -p 인자. 프롬프트는 stdin 으로 준다(명령줄에 문서·지시·토큰을 싣지 않는다). 여러 값을 받는 옵션 뒤에는 늘 다른 옵션이 온다 */
// mcpName: MCP 설정의 서버 이름(도구 이름 mcp__<이름>__*) — HWPX 는 'hwpx', office 작업은 그 종류(docx·pptx·xlsx — 2026-12-01)
// appendFile: 개인 지침 파일(본인 요청만 — server/personal-instructions.js). 명령줄에 싣지 않고 파일로(Windows 명령줄 32,767자 한도)
// shell: 명령 실행 도구를 켜는가(본인 요청만 — runnerShellOn). 켜면 --tools·--allowedTools 끝에 claudeShellTools(platform)
export function claudeArgs({ model, effort, mcpConfigFile, systemPrompt = taskEditorInstructions(MCP_SURFACE), mcpName = 'hwpx', appendFile = null, shell = false, platform = process.platform } = {}) {
  const tools = shell ? `${BUILTIN_TOOLS},${claudeShellTools(platform)}` : BUILTIN_TOOLS;
  const args = ['-p', '--output-format', 'stream-json', '--verbose',
    '--restricted', '--tools', tools,
    '--strict-mcp-config', '--mcp-config', mcpConfigFile,
    '--permission-mode', 'dontAsk', '--allowedTools', `mcp__${mcpName},${tools}`,
    '--disable-slash-commands', '--no-session-persistence', '--system-prompt', systemPrompt];
  if (appendFile) args.push('--append-system-prompt-file', appendFile);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  return args;
}

/** Windows npm 의 claude.cmd 는 shell 로 실행하지 않고 같은 설치의 실행 파일(bin/claude.exe — 옛 판은 cli.js)을 바로 띄운다 */
export async function resolveClaudeCommand(command = 'claude', env = process.env) {
  if (typeof command !== 'string' || !command.trim() || command.length > 4096 || /[\r\n\0]/.test(command)) throw fault(STOP.notFound, 'Claude Code 실행 파일 경로를 확인해 주세요.');
  const explicit = path.isAbsolute(command) || /[\\/]/.test(command);
  const envPath = Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] || '';
  const home = env.USERPROFILE || env.HOME;
  // 공식 설치 프로그램(native)은 ~/.local/bin 에 둔다 — PATH 에 없어도 찾는다
  const folders = explicit ? [''] : [...envPath.split(path.delimiter).filter(Boolean), ...(home ? [path.join(home, '.local', 'bin')] : [])];
  const names = process.platform === 'win32' && !path.extname(command) ? [`${command}.exe`, `${command}.cmd`] : [command];
  for (const folder of folders) for (const name of names) {
    const file = path.resolve(folder, name);
    try { if (!(await fs.stat(file)).isFile()) continue; } catch { continue; }
    if (/\.cmd$/i.test(file)) {
      if (path.basename(file).toLowerCase() !== 'claude.cmd') continue;
      const packageDir = path.join(path.dirname(file), 'node_modules', '@anthropic-ai', 'claude-code');
      const entries = [];
      try {
        const manifest = JSON.parse(await fs.readFile(path.join(packageDir, 'package.json'), 'utf8'));
        const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.claude;
        if (manifest.name === '@anthropic-ai/claude-code' && typeof bin === 'string') {
          const entry = path.resolve(packageDir, bin);
          const relative = path.relative(packageDir, entry);
          if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) entries.push(entry);
        }
      } catch { /* 아래 고정 경로도 본다 */ }
      entries.push(path.join(packageDir, 'bin', 'claude.exe'), path.join(packageDir, 'cli.js'));
      for (const entry of entries) {
        try {
          if (!(await fs.stat(entry)).isFile()) continue;
          return /\.(c|m)?js$/i.test(entry) ? { file: process.execPath, args: [entry] } : { file: entry, args: [] };
        } catch { /* 다음 후보 */ }
      }
      continue;
    }
    if (/\.(bat|ps1)$/i.test(file)) continue;
    return { file, args: [] };
  }
  throw fault(STOP.notFound, 'Claude Code를 찾지 못했습니다. 설치한 뒤 claude auth login 으로 로그인하세요. 실행 파일은 --cli-command 로 지정할 수 있습니다.');
}

/** 'claude auth status --json' 결과 → 구독 로그인인가. 이메일·조직 같은 개인 정보는 돌려주지 않는다 */
export function claudeAuthState(status) {
  if (!status || status.loggedIn !== true) return { ready: false, code: STOP.auth, reason: 'claude auth login 으로 본인 Claude 계정(구독)에 로그인해 주세요.' };
  if (status.apiProvider && status.apiProvider !== 'firstParty') return { ready: false, code: STOP.apiAuth, authMode: String(status.apiProvider), reason: 'Bedrock·Vertex 같은 클라우드 연결은 이 실행기에서 쓰지 않습니다. Claude 구독 계정으로 로그인해 주세요.' };
  const method = String(status.authMethod || '');
  if (!SUBSCRIPTION_AUTH.has(method)) return { ready: false, code: STOP.apiAuth, authMode: method || null, reason: 'API 키(사용료 별도) 로그인 상태입니다. 이 실행기는 Claude 구독 로그인만 씁니다 — claude auth login 으로 Claude 계정에 로그인해 주세요.' };
  return { ready: true, authMode: method, subscription: typeof status.subscriptionType === 'string' ? status.subscriptionType : null };
}

/** 모델을 부르지 않는 준비 점검(설치·판·구독 로그인). 비밀 정보·원시 출력은 돌려주지 않는다 */
export async function checkClaudeCode({ command = 'claude', spawn = nodeSpawn, env = process.env, resolveCommand = resolveClaudeCommand, signal } = {}) {
  const state = { installed: false, authenticated: false, authMode: null, subscription: null, ready: false, version: null, effortOption: false, reason: '', code: null };
  try {
    const launch = await resolveCommand(command, env);
    const options = { spawn, env: claudeEnvironment(env), signal, outputLimit: 256 * 1024, timeoutMs: 30000 };
    const version = await runProcess(launch, ['--version'], options);
    if (version.code !== 0) throw fault(STOP.notFound, 'Claude Code 판을 확인하지 못했습니다.');
    state.installed = true;
    state.version = /(\d+\.\d+\.\d+[\w.+-]*)/.exec(version.stdout + version.stderr)?.[1] || null;
    const help = await runProcess(launch, ['--help'], options);
    const text = help.stdout + help.stderr;
    if (help.code !== 0 || REQUIRED_FLAGS.some(flag => !text.includes(flag))) throw fault(STOP.unsupported, 'Claude Code를 업데이트해 주세요(claude update). 지금 판은 실행기에 필요한 격리 옵션(--restricted 등)을 지원하지 않습니다.');
    state.effortOption = text.includes('--effort');
    // 개인 지침 파일로 붙이기(--append-system-prompt-file — 2.1.x 도움말은 '--append-system-prompt[-file]' 꼴로 적는다). 없는 판이면 개인 지침만 건너뛴다
    state.appendFileOption = /--append-system-prompt(?:-file|\[-file\])/.test(text);
    const auth = await runProcess(launch, ['auth', 'status', '--json'], options);
    let status = null; try { status = JSON.parse(auth.stdout); } catch { status = null; }
    const login = claudeAuthState(status);
    state.authMode = login.authMode || null;
    if (!login.ready) throw fault(login.code, login.reason);
    state.authenticated = true; state.subscription = login.subscription; state.ready = true;
  } catch (e) {
    if (e.code === 'ABORTED') throw e;
    state.code = e.code === 'CODEX_TIMEOUT' || e.code === 'CODEX_OUTPUT_LIMIT' ? STOP.failed : e.code || STOP.failed;
    state.reason = e.code?.startsWith?.('CODEX_') && /Codex/.test(e.message || '') ? 'Claude Code 준비 상태를 확인하지 못했습니다.' : e.message || 'Claude Code 준비 상태를 확인하지 못했습니다.';
  }
  return state;
}

/**
 * [hwpx-cowork] 2026-12-21 이 PC 의 Claude Code 가 이 계정으로 쓸 수 있다고 알려 주는 모델 목록 — 모델을 부르지 않는다.
 *  stream-json 입력의 시작 요청(control_request initialize) 하나를 보내고 stdin 을 닫으면 Claude Code 는 응답(control_response)만 쓰고 끝난다
 *  (2.1.327 실측 0.6~1.5초 — 응답의 models[]: value·resolvedModel·displayName·supportedEffortLevels, 목록 명령 `claude models` 는 없다).
 *  사용자 지시 '하드코딩 목록이 아예 없도록 하고 목록을 받아서 제시' — 별칭(opus·sonnet…)도 Claude Code 가 준 것만 싣는다.
 *  → [{ id, label?, efforts?, defaultEffort? }] ('default' 는 웹의 '기본'과 같아 빼고, 쓸 수 없는 모델(disabled)도 뺀다)
 */
export async function listClaudeModels({ command = 'claude', spawn = nodeSpawn, env = process.env, resolveCommand = resolveClaudeCommand, signal } = {}) {
  const launch = await resolveCommand(command, env);
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--restricted', '--tools', 'Read', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--no-session-persistence', '--disable-slash-commands'];
  const input = `${JSON.stringify({ type: 'control_request', request_id: 'hwpx-models', request: { subtype: 'initialize' } })}\n`;
  const res = await runProcess(launch, args, { spawn, env: claudeEnvironment(env), input, signal, timeoutMs: 30000, outputLimit: 1024 * 1024 });
  let reply = null;
  for (const line of String(res.stdout || '').split('\n')) {
    let event; try { event = JSON.parse(line); } catch { continue; }
    if (event?.type === 'control_response' && event.response?.request_id === 'hwpx-models') reply = event.response.response || null;
  }
  if (!reply || !Array.isArray(reply.models)) return [];
  const out = []; const seen = new Set();
  for (const m of reply.models) {
    const id = String(m?.value ?? '').trim();
    if (!id || id === 'default' || m?.disabled || seen.has(id) || !/^[A-Za-z0-9._:/@-]{1,200}$/.test(id) || id.startsWith('-')) continue;
    seen.add(id);
    const name = String(m?.displayName ?? '').replace(/[\u0000-\u001f]/g, '').trim();
    const resolved = String(m?.resolvedModel ?? '').trim();
    // 별칭(opus 등 — 그 PC 의 Claude Code 가 아는 가장 새 모델로 풀린다)은 이름 뒤에 별칭을 적어 고정 ID 와 가른다
    const label = (id !== resolved && name ? `${name} (${id} — 최신)` : name).slice(0, 80);
    const item = label && label !== id ? { id, label } : { id };
    const efforts = Array.isArray(m?.supportedEffortLevels) ? m.supportedEffortLevels.map(String).filter((e) => CLAUDE_EFFORTS.includes(e)) : [];
    if (m?.supportsEffort !== false && efforts.length) item.efforts = [...new Set(efforts)];
    out.push(item);
  }
  return out;
}

/** stream-json 출력 → { init, result, usage }. 사용량은 CLI 가 알린 토큰과 확인한 모델 응답·도구 호출 수만 센다 */
export function parseClaudeStream(stdout = '') {
  let init = null; let result = null;
  const messages = new Map(); const tools = new Set();
  for (const line of String(stdout).split('\n')) {
    let event; try { event = JSON.parse(line); } catch (cause) { if (line.trim()) debugRecord('claude.stream.line.rejected', line, { validator: 'JSON.parse', error: debugError(cause) }); continue; }
    if (event?.type === 'system' && event.subtype === 'init') init = event;
    else if (event?.type === 'result') result = event;
    else if (event?.type === 'assistant' && event.message) {
      const id = event.message.id || `message-${messages.size}`;
      messages.set(id, event.message.usage || messages.get(id) || null);
      for (const block of Array.isArray(event.message.content) ? event.message.content : []) if (block?.type === 'tool_use') tools.add(block.id || `tool-${tools.size}`);
    }
  }
  const count = v => (Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : 0);
  const usage = { modelCalls: messages.size, toolCalls: tools.size };
  // 결과 줄의 usage 는 이번 실행 전체의 합 — 없으면 응답마다 받은 usage 를 더한다
  const totals = result?.usage ? [result.usage] : [...messages.values()].filter(Boolean);
  if (totals.length) {
    usage.input = 0; usage.output = 0; let cacheRead = 0; let cacheWrite = 0;
    for (const u of totals) { usage.input += count(u.input_tokens); usage.output += count(u.output_tokens); cacheRead += count(u.cache_read_input_tokens); cacheWrite += count(u.cache_creation_input_tokens); }
    if (cacheRead) usage.cacheRead = cacheRead;
    if (cacheWrite) usage.cacheWrite = cacheWrite;
  }
  return { init, result, usage };
}

export class ClaudeCodeProposer {
  constructor({ model, effort, command = 'claude', timeoutMs = null, mcp = null } = {}, dependencies = {}) {
    checkModel(model); checkEffort(effort);
    if (timeoutMs != null && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)) throw fault('CLAUDE_INPUT_INVALID', '응답 제한 시간은 양의 정수(ms)로 설정해 주세요.');
    this.model = model?.trim() || undefined; this.effort = effort || undefined; this.command = command || 'claude'; this.timeoutMs = timeoutMs;
    // MCP v3(server/mcp2.js): 실행기(server/worker.js)가 짧은 요청 내용(brief)을 받아 넘기고 Claude 는 작업 도구로 처리한다. 예전 값 mcp 1·2 는 받기만 한다(늘 v3)
    void mcp; this.mcpSurface = MCP_SURFACE;
    this.spawn = dependencies.spawn || nodeSpawn; this.env = dependencies.env || process.env;
    this.resolveCommand = dependencies.resolveCommand || resolveClaudeCommand;
    this.tempRoot = dependencies.tempRoot || os.tmpdir(); this.enabled = true;
    this.provider = 'claude-code'; this.agentName = CLAUDE_AGENT_NAME;
  }

  check({ signal } = {}) { return checkClaudeCode({ command: this.command, spawn: this.spawn, env: this.env, resolveCommand: this.resolveCommand, signal }); }

  // 웹의 연결별 모델·추론 강도(server/ai-run.js 'claude-code') — 실행기가 요청마다 바꿔 끼운다
  get runKind() { return 'claude-code'; }
  get runSettings() { return { model: this.model || null, effort: this.effort || null }; }
  setRunSettings({ model = null, effort = null } = {}) {
    checkModel(model); checkEffort(effort);
    this.model = model?.trim() || undefined; this.effort = effort || undefined;
  }

  /** 이 계정으로 쓸 수 있는 모델 목록(웹 [AI 모델·추론 강도] — server/worker.js reportModels 가 켤 때와 30분마다 알린다, 모델 호출 없음) */
  listModels({ signal } = {}) { return listClaudeModels({ command: this.command, spawn: this.spawn, env: this.env, resolveCommand: this.resolveCommand, signal }); }

  // personal: 이 요청이 실행기 주인 본인의 것인가(server/worker.js 가 정한다) — 그때만 개인 CLAUDE.md 를 붙인다
  // resumed(2026-12-13): 결과 기록 없이 끊긴 실행 뒤 실행기가 같은 요청을 다시 시작할 때 { why } — 첫 입력에 한 줄(claudeMcpPrompt)
  async runMcp(job, { url, token, session, signal, brief, personal = false, resumed = null } = {}) {
    return withAiDebug({ context: { route: 'claude-cli', docId: job?.docId, requestId: job?.requestId, attempt: job?.attempt } },
      () => this._runMcpRecorded(job, { url, token, session, signal, brief, personal, resumed }));
  }

  async _runMcpRecorded(job, { url, token, session, signal, brief, personal = false, resumed = null } = {}) {
    validateCodexJob(job);
    // office 작업(2026-12-01 — server/worker.js 의 office 갈래): 첫 입력·지침은 server/office-agent-prompt.js, 도구는 GenOffice 도구만(server/codex-mcp.js)
    const office = job.type === 'office';
    if (job.type !== 'request' && !office) throw fault('CLAUDE_INPUT_INVALID', 'Claude Code 실행기는 일반 AI 요청만 처리합니다.');
    if (office && !officeBriefMatches(job, brief)) throw fault('CLAUDE_INPUT_INVALID', '요청 내용이 배정된 office 요청과 일치하지 않습니다.');
    // HWPX 요청: 첫 입력은 실행기가 받은 MCP v3 요청 내용(brief) — 배정된 요청·시도와 같아야 한다(Codex 실행기와 같은 검사)
    if (!office && (!brief || brief.doc_id !== job.docId || brief.request_id !== job.requestId || (brief.attempt ?? 1) !== job.attempt || brief.instruction_hidden || brief.surface !== MCP_SURFACE)) throw fault('CLAUDE_INPUT_INVALID', '요청 내용이 배정된 요청·시도와 일치하지 않습니다.');
    const endpoint = new URL(url);
    if (!['http:', 'https:'].includes(endpoint.protocol) || !/\/mcp\/?$/.test(endpoint.pathname) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || !token || !/^[A-Za-z0-9_-]{1,64}$/.test(session || '')) throw fault('CLAUDE_INPUT_INVALID', '작업의 MCP 연결 정보를 확인하세요.');
    if (signal?.aborted) throw ABORTED();
    const checked = await this.check({ signal });
    if (!checked.ready) throw fault(checked.code || STOP.auth, checked.reason);
    if (this.effort && !checked.effortOption) throw fault(STOP.unsupported, 'Claude Code를 업데이트해 주세요(claude update). 지금 판은 추론 강도(--effort)를 지원하지 않습니다.');
    if (signal?.aborted) throw ABORTED();
    const base = await fs.realpath(this.tempRoot);
    const directory = await fs.mkdtemp(path.join(base, 'hwpx-claude-'));
    try {
      await fs.chmod(directory, 0o700);
      const work = path.join(directory, 'work');
      for (const sub of ['in', 'out', 'tmp']) await fs.mkdir(path.join(work, sub), { recursive: true });
      const temp = path.join(work, 'tmp');
      // MCP 설정에는 비밀이 없다 — 브리지는 claude 의 환경 변수(HWPX_COWORK_TOKEN·HWPX_CODEX_JOB)를 물려받는다
      const mcpConfigFile = path.join(directory, 'mcp.json');
      const bridge = fileURLToPath(new URL('./codex-mcp.js', import.meta.url));
      const mcpName = office ? job.kind : 'hwpx';   // office 작업은 그 종류 이름의 MCP 서버(HWPX 와 섞지 않음)
      await fs.writeFile(mcpConfigFile, JSON.stringify({ mcpServers: { [mcpName]: { type: 'stdio', command: process.execPath, args: [bridge] } } }), { encoding: 'utf8', mode: 0o600 });
      const launch = await this.resolveCommand(this.command, this.env);
      // 지침은 MCP v3 작업 도구용. 브리지(server/codex-mcp.js)는 HWPX_CODEX_JOB 의 작업으로 작업 도구만 중계한다
      // 개인 지침(2026-12-02): --restricted 가 사용자 CLAUDE.md 를 읽지 않으므로 본인 요청이면 그 글만 읽어 붙인다(설정·훅·MCP 는 그대로 막음)
      let appendFile = null;
      if (personal === true && checked.appendFileOption) {
        const append = claudePersonalAppend(await readPersonalInstructions(claudePersonalInstructionsPath(this.env)).catch(() => null));
        if (append) { appendFile = path.join(directory, 'personal-instructions.md'); await fs.writeFile(appendFile, append, { encoding: 'utf8', mode: 0o600 }); }
      }
      // 명령 실행 도구(2026-12-15 — 본인 요청만, runnerShellOn)
      const shell = runnerShellOn(personal, this.env);
      const args = claudeArgs({ model: this.model, effort: this.effort, mcpConfigFile, mcpName, appendFile, shell, systemPrompt: office ? officeSystemInstructions(brief) : taskEditorInstructions(MCP_SURFACE) });
      const env = { ...claudeEnvironment(this.env), ...claudeShellEnv(shell), TEMP: temp, TMP: temp, TMPDIR: temp, HWPX_COWORK_DEBUG_DIR: currentAiDebug()?.directory, HWPX_COWORK_TOKEN: token,
        HWPX_CODEX_JOB: JSON.stringify({ job: { ...job, agentId: this.agentName }, url, session, filesDir: work,
          ...(this.env.HWPX_COWORK_DESKTOP_PIPE ? { pipe: JSON.parse(this.env.HWPX_COWORK_DESKTOP_PIPE) } : {}) }) };
      const prompt = office ? officeMcpPrompt(job, brief) : claudeMcpPrompt(job, brief, { resumed, shell });
      const metadata = (usage) => ({ usage, model: this.model || 'claude-code-default', effort: this.effort, execution: 'tool-agent' });
      let result;
      try { result = await runProcess(launch, args, { spawn: this.spawn, env, cwd: directory, input: prompt, signal, timeoutMs: this.timeoutMs }); }
      catch (e) {
        // runProcess 의 문구는 Codex 기준 — 코드는 그대로 두고(실행기 중지 판단) 글만 바꾼다. 중간 출력은 없으니 사용량은 '미확인'
        const message = e.code === 'ABORTED' ? '개인 AI 요청이 취소되었습니다.' : e.code === 'CODEX_TIMEOUT' ? '설정한 Claude Code 응답 제한 시간이 지났습니다.'
          : e.code === 'CODEX_OUTPUT_LIMIT' ? 'Claude Code 실행 기록이 메모리 보호 한도를 넘었습니다. 결과는 서버에서 확인해야 합니다.' : 'Claude Code를 시작하지 못했습니다.';
        throw Object.assign(e, { message }, metadata({ modelCallsUnknown: true, unknownModelTasks: 1 }));
      }
      const parsed = parseClaudeStream(result.stdout);
      debugRecord('claude.stream.parsed', parsed, { exitCode: result.code });
      const meta = { ...metadata(parsed.usage), ...(parsed.init?.model ? { model: String(parsed.init.model).slice(0, 200) } : {}) };
      if (signal?.aborted) throw Object.assign(ABORTED(), meta);
      const hwpx = (parsed.init?.mcp_servers || []).find(s => s?.name === mcpName);
      if (parsed.init && hwpx?.status !== 'connected') throw fault('CLAUDE_MCP_FAILED', `Claude Code가 ${mcpName} MCP 연결을 열지 못했습니다. 서버 주소·토큰을 확인해 주세요.`, meta);
      // [hwpx-cowork] 2026-12-13 사례 e5-cc-fail1: MCP 에 붙어 일하던 실행이 결과 줄 없이 끝났다(종료 코드 1·stderr 없음 — 로그인·한도 문제가 아니다).
      // 예전에는 CODEX_FAILED(실행기 중지 코드)로 실행기째 멈췄다. 이제 CLAUDE_CUT_OFF(중지 코드 아님) + restartable — 요청이 아직 이 실행기 것으로 처리 중이면
      // 실행기가 같은 요청을 한 번 다시 시작한다(server/worker.js restartAfterCutOff — --no-session-persistence 라 앞 세션을 이어 받을 수는 없다, 앞 실행이 저장한 결과는 서버에 있다).
      // 마지막 사용 한도 알림이 '거절'이면 한도 도달로(실행기 중지)
      if (parsed.init && !parsed.result) {
        const cut = claudeCutOff(result.stdout, result.stderr, result.code);
        debugRecord('claude.cut_off', cut);
        if (cut.rejected) throw fault(STOP.failed, `Claude 사용 한도에 도달했습니다(${cut.text}). 한도가 풀린 뒤 실행기를 다시 켜 주세요.`, meta);
        throw fault('CLAUDE_CUT_OFF', `Claude Code 실행이 결과 기록 없이 끝났습니다(${cut.text}).`, { ...meta, cutOff: cut.text, cutOffDetail: cut.detail, restartable: true });
      }
      if (result.code !== 0 || !parsed.result || parsed.result.is_error) {
        const said = String(parsed.result?.result || '');
        if (/not logged in|\/login|log ?in again|authenticat|oauth|credential/i.test(said)) throw fault(STOP.auth, 'Claude 로그인이 끊겼습니다. claude auth login 으로 다시 로그인해 주세요.', meta);
        if (/limit|한도/i.test(said)) throw fault(STOP.failed, 'Claude 사용 한도에 도달했습니다. 한도가 풀린 뒤 실행기를 다시 켜 주세요.', meta);
        // [hwpx-cowork] 2026-12-13 결과 줄도 없으면(시작 줄 전에 끝남) 마지막 기록 요약을 함께 — 실행기 실패 글에 원인이 보이게(server/worker.js)
        const cut = parsed.result ? null : claudeCutOff(result.stdout, result.stderr, result.code);
        throw fault(STOP.failed, `Claude Code가 작업을 완료하지 못했습니다${cut ? `(${cut.text})` : ''}. 로그인·모델·사용 한도를 확인해 주세요.`, { ...meta, ...(cut ? { cutOff: cut.text, cutOffDetail: cut.detail } : {}) });
      }
      return { directMcp: true, ...meta };
    } finally {
      // 만든 임시 폴더만 지운다. 실제 data/·config.json 에는 닿지 않는다
      const resolved = path.resolve(directory);
      if (path.dirname(resolved) !== base || !path.basename(resolved).startsWith('hwpx-claude-')) throw new Error('Claude Code 임시 폴더 정리 경로를 확인할 수 없습니다.');
      await cleanupRunDirectory(resolved, 'Claude Code');   // 2026-12-16 시간 안에 끝나는 정리(server/codex-ai.js removeRunDirectory)
    }
  }
}

function checkModel(model) {
  if (model != null && (typeof model !== 'string' || !model.trim() || model.trim().startsWith('-') || model.length > 200 || /[\r\n\0\s]/.test(model.trim()))) throw fault('CLAUDE_INPUT_INVALID', '모델 ID를 확인해 주세요(예: opus·sonnet 또는 claude-opus-5-5).');
}
function checkEffort(effort) {
  if (effort != null && !CLAUDE_EFFORTS.includes(effort)) throw fault('CLAUDE_INPUT_INVALID', `추론 강도는 ${CLAUDE_EFFORTS.join('·')} 중 하나입니다.`);
}
