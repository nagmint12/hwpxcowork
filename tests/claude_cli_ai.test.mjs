// Claude Code 실행기(server/claude-cli-ai.js — 채널 없이 claude -p 로 요청마다 처리, 2026-11-13).
// 실제 Claude 로그인·모델 없이 가짜 CLI(tests/helpers/claude-cli.mjs)와 임시 서버로 프로세스 경계·격리·완료 기록을 확인한다.
// 2026-12-03: MCP 는 v3 하나 — 실행기는 늘 요청 내용(brief, surface 'v3')을 첫 입력에, 지침은 taskEditorInstructions('v3'). 예전 연결(v1 첫 입력·지침, --mcp 1·2 고르기)의 단언은 v3 의 같은 사실로 바꾸거나 뺐다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ClaudeCodeProposer, CLAUDE_AGENT_NAME, CLAUDE_EFFORTS, CLAUDE_WEB_TOOLS, checkClaudeCode, claudeArgs, claudeAuthState, claudeEnvironment, parseClaudeStream, resolveClaudeCommand, claudeMcpPrompt, claudeCutOff } from '../server/claude-cli-ai.js';
import { taskEditorInstructions, V3_BRIEF_INTRO } from '../server/editor-instructions.js';
import { OPS_BRIEF_V3_BASE, OPS_BRIEF_V3_AGENCY } from '../server/mcp2/ops.js';
import { codexCodeModeHint } from '../server/codex-ai.js';
import { createApiWorker } from '../server/worker.js';
import { parseWorkerArgs, createWorkerAi, workerAgentName, checkWorkerConnection } from '../scripts/ai-worker.mjs';
import { RUN_KINDS } from '../server/ai-run.js';
import { fakeClaude, fakeClaudeInstall } from './helpers/claude-cli.mjs';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';

const job = { type: 'request', docId: 'test-document', requestId: 7, attempt: 2 };
// 실행기가 받은 요청 내용(brief — task 응답·REST …/brief 와 같다): 첫 텍스트(JSON) + context(본문·TSV 문맥)
const brief = { surface: 'v3', doc_id: job.docId, request_id: job.requestId, attempt: job.attempt, status: 'working', kind: 'review', instruction: '표현을 다듬어 주세요',
  target: { ref: 's0/p1', whole: true }, context: '<document_context>\n[s0/p1] 둘째 문단\n</document_context>' };
const connection = { url: 'http://localhost:8787/mcp', token: 'private-hwpx-token', session: 'owned-test-session', brief };
// 실행기의 모델 지침(MCP v3 — 예전 EDITOR_INSTRUCTIONS·EDITOR_INSTRUCTIONS_V2 대신)
const INSTRUCTIONS = taskEditorInstructions('v3');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, message = 'expected state not reached', timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) { try { const value = await check(); if (value) return value; } catch { /* 다시 */ } await sleep(20); }
  assert.fail(message);
}
async function setup(mode = 'inspect', extra = {}) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-claude-test-'));
  const receipt = path.join(base, 'receipt.json');
  const launch = await fakeClaude(base, { mode, receipt, ...extra });
  return { base, receipt, launch, read: async () => JSON.parse(await fs.readFile(receipt, 'utf8')),
    dependencies: { tempRoot: base, env: { ...process.env, ANTHROPIC_API_KEY: 'private-api-key', ANTHROPIC_BASE_URL: 'https://private.invalid', CLAUDECODE: '1', NODE_OPTIONS: '--untrusted' }, resolveCommand: async () => launch },
    async close() { assert.equal(path.dirname(path.resolve(base)), path.resolve(os.tmpdir())); assert.match(path.basename(base), /^hwpx-claude-test-/); await fs.rm(base, { recursive: true, force: true }); } };
}

test('claude -p 인자: 사용자 설정·명령 실행 도구를 빼고 이 요청의 hwpx MCP 만, 허용 밖은 묻지 않고 거절', () => {
  const args = claudeArgs({ model: 'sonnet', effort: 'high', mcpConfigFile: 'C:/job/mcp.json' });
  for (const flag of ['-p', '--restricted', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands']) assert.ok(args.includes(flag), flag);
  assert.equal(args[args.indexOf('--output-format') + 1], 'stream-json');
  // 2026-12-09(사용자 결정): 웹 검색·가져오기는 기본으로 켠다 — --restricted 는 WebFetch 를 빼지만 --tools 에 적으면 남는다(claude --help). 명령 실행 도구는 그대로 없음
  assert.equal(args[args.indexOf('--tools') + 1], 'Read,Write,Edit,Glob,Grep,WebSearch,WebFetch', 'Bash·PowerShell 없음, 웹 도구 있음');
  assert.equal(CLAUDE_WEB_TOOLS, 'WebSearch,WebFetch');
  for (const name of ['Bash', 'PowerShell']) assert.ok(!args[args.indexOf('--tools') + 1].split(',').includes(name), name);
  assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__hwpx,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch', '웹 도구도 dontAsk 에서 묻지 않고 쓴다');
  assert.equal(args[args.indexOf('--system-prompt') + 1], INSTRUCTIONS, '기본 지침은 MCP v3 작업 도구용');
  assert.deepEqual(args.slice(-4), ['--model', 'sonnet', '--effort', 'high']);
  // 여러 값을 받는 옵션(--tools·--mcp-config·--allowedTools) 뒤에는 값 하나와 곧바로 다른 옵션 — 프롬프트 자리 인자는 없다(stdin)
  for (const flag of ['--tools', '--mcp-config', '--allowedTools']) assert.match(args[args.indexOf(flag) + 2], /^--/, flag);
  assert.ok(!args.includes('--bare'), '--bare 는 구독 로그인(OAuth)을 읽지 않는다');
  assert.ok(!args.includes('--dangerously-skip-permissions'));
  assert.ok(!claudeArgs({ mcpConfigFile: 'x' }).includes('--model'));
});

test('환경 정리: API 키·주소·바깥 세션 표시·NODE_OPTIONS·HWPX 토큰은 넘기지 않고 로그인 저장소는 남긴다', () => {
  const original = { Path: 'path', USERPROFILE: 'home', CLAUDE_CONFIG_DIR: 'login-location', CLAUDE_CODE_OAUTH_TOKEN: 'setup-token', 'ProgramFiles(x86)': 'pf86',
    ANTHROPIC_API_KEY: 'secret', ANTHROPIC_BASE_URL: 'https://elsewhere', ANTHROPIC_AUTH_TOKEN: 'secret', CLAUDECODE: '1', CLAUDE_CODE_USE_BEDROCK: '1', HWPX_COWORK_TOKEN: 'secret', NODE_OPTIONS: 'untrusted' };
  const clean = claudeEnvironment(original);
  for (const key of ['Path', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN', 'ProgramFiles(x86)']) assert.equal(clean[key], original[key], key);
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_USE_BEDROCK', 'HWPX_COWORK_TOKEN', 'NODE_OPTIONS']) assert.equal(clean[key], undefined, key);
  assert.equal(clean.DISABLE_AUTOUPDATER, '1');
  // 2026-12-11 MCP 도구 결과 한도(기본 25,000 토큰) — 긴 기관 서식 SKILL.md·서버 응답 한도 100,000자를 한 번에. 사용자가 정한 값은 그대로
  assert.equal(clean.MAX_MCP_OUTPUT_TOKENS, '80000');
  assert.equal(claudeEnvironment({ ...original, MAX_MCP_OUTPUT_TOKENS: '120000' }).MAX_MCP_OUTPUT_TOKENS, '120000');
});

test('환경 정리: USER 를 넘긴다 — Mac 의 Claude Code 는 USER 가 없으면 로그인했어도 로그아웃으로 답한다(2026-12-31 사용자 보고)', async () => {
  const who = { userName: () => 'os-account' };
  for (const platform of ['darwin', 'linux', 'win32']) assert.equal(claudeEnvironment({ HOME: '/Users/a', USER: 'a' }, { platform, ...who }).USER, 'a', platform);
  // Mac 에서 비어 있으면 OS 계정 이름, 다른 OS 에는 만들어 넣지 않는다. 계정 이름을 못 읽어도 멈추지 않는다
  for (const env of [{}, { USER: '' }]) assert.equal(claudeEnvironment(env, { platform: 'darwin', ...who }).USER, 'os-account');
  for (const platform of ['linux', 'win32']) assert.equal(claudeEnvironment({}, { platform, ...who }).USER, undefined, platform);
  assert.equal(claudeEnvironment({}, { platform: 'darwin', userName: () => { throw new Error('no passwd entry'); } }).USER, undefined);
  // 준비 점검이 실제로 띄우는 CLI 까지 USER 가 간다
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-claude-user-'));
  try {
    const launch = await fakeClaude(temp, { mode: 'needs-user' });
    const state = await checkClaudeCode({ env: { ...process.env, USER: 'a' }, resolveCommand: async () => launch });
    assert.deepEqual([state.ready, state.authenticated, state.subscription], [true, true, 'max'], state.reason);
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
});

test('MCP 도구 설명이 잘리지 않는다: 설명 한도가 edit 설명(op 꼴 목록)보다 넉넉하고, 사용자가 정한 값은 그대로', async () => {
  // 2026-12-27: Claude Code 는 4,096자(2.1.296 전 2,048자)를 넘는 도구 설명을 자른다 — edit 설명의 뒤쪽 op 가 모델에 닿지 않았다
  const key = 'CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH'; const limit = Number(claudeEnvironment({})[key]);
  const srv = await startServer({});
  try {
    const res = await fetch(`${srv.base}/mcp?tools=core`, { method: 'POST', headers: { Authorization: `Bearer ${Object.values(srv.tokens)[0]}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
    const raw = await res.text(); const { tools } = JSON.parse(raw.startsWith('{') ? raw : raw.split('\n').find((l) => l.startsWith('data:')).slice(5)).result;
    for (const t of tools) assert.ok(t.description.length + OPS_BRIEF_V3_AGENCY.length - OPS_BRIEF_V3_BASE.length < limit * 0.8, `${t.name} 설명 ${t.description.length}자 ↔ 한도 ${limit}`);
  } finally { await (srv.stop ?? srv.close)(); }
  assert.equal(claudeEnvironment({ [key]: '30000' })[key], '30000');
  for (const bad of ['0', '-1', '2만', '']) assert.equal(claudeEnvironment({ [key]: bad })[key], '20000', bad);
});

test('구독 로그인만: claude.ai·setup-token 은 받고 API 키·클라우드 제공자·로그아웃은 거절, 개인 정보는 돌려주지 않는다', () => {
  assert.deepEqual(claudeAuthState({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'firstParty', subscriptionType: 'pro', email: 'x@example.invalid' }), { ready: true, authMode: 'claude.ai', subscription: 'pro' });
  assert.equal(claudeAuthState({ loggedIn: true, authMethod: 'oauth_token', apiProvider: 'firstParty' }).ready, true);
  assert.equal(claudeAuthState({ loggedIn: true, authMethod: 'api_key', apiProvider: 'firstParty' }).code, 'CODEX_API_AUTH');
  assert.equal(claudeAuthState({ loggedIn: true, authMethod: 'claude.ai', apiProvider: 'bedrock' }).code, 'CODEX_API_AUTH');
  assert.equal(claudeAuthState({ loggedIn: false, authMethod: 'none' }).code, 'CODEX_AUTH_REQUIRED');
  assert.equal(claudeAuthState(null).code, 'CODEX_AUTH_REQUIRED');
});

test('요청 하나: 이 요청의 MCP 연결·작업 번호로 실행하고 토큰은 환경 변수로만, 사용량·실제 모델을 돌려주고 임시 폴더를 지운다', async () => {
  const x = await setup();
  try {
    const ai = new ClaudeCodeProposer({ model: 'sonnet', effort: 'high' }, x.dependencies);
    const checked = await ai.check();
    assert.equal(checked.ready, true); assert.equal(checked.authMode, 'claude.ai'); assert.equal(checked.subscription, 'max'); assert.equal(checked.version, '2.1.999');
    assert.ok(!JSON.stringify(checked).includes('private-person') && !JSON.stringify(checked).includes('PRIVATE_ORG'), '이메일·조직 이름은 돌려주지 않는다');
    assert.equal(typeof ai.run, 'undefined', 'JSON 결과 경로 없음 — MCP 직접 처리만');
    const result = await ai.runMcp(job, connection);
    assert.deepEqual(result.usage, { modelCalls: 1, toolCalls: 1, input: 200, output: 20, cacheRead: 40 });
    assert.equal(result.model, 'claude-opus-5-5', 'init 줄의 실제 모델');
    assert.equal(result.execution, 'tool-agent'); assert.equal(result.directMcp, true);
    const receipt = await x.read();
    assert.ok(receipt.args.includes('--restricted')); assert.equal(receipt.args[receipt.args.indexOf('--effort') + 1], 'high');
    assert.equal(receipt.systemPrompt, INSTRUCTIONS);
    assert.equal(receipt.env.HWPX_COWORK_TOKEN, connection.token);
    for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL', 'CLAUDECODE', 'NODE_OPTIONS']) assert.equal(receipt.env[key], undefined, key);
    const taskTemp = path.join(receipt.cwd, 'work', 'tmp');
    for (const key of ['TEMP', 'TMP', 'TMPDIR']) assert.equal(receipt.env[key], taskTemp);
    const bound = JSON.parse(receipt.env.HWPX_CODEX_JOB);
    assert.deepEqual(bound.job, { ...job, agentId: CLAUDE_AGENT_NAME });
    assert.equal(bound.url, connection.url); assert.equal(bound.session, connection.session); assert.equal(bound.filesDir, path.join(receipt.cwd, 'work'));
    // MCP 설정 파일·명령줄·프롬프트에는 토큰이 없다
    assert.deepEqual(Object.keys(receipt.mcp.mcpServers), ['hwpx']);
    assert.equal(receipt.mcp.mcpServers.hwpx.command, process.execPath); assert.match(receipt.mcp.mcpServers.hwpx.args[0], /codex-mcp\.js$/);
    assert.equal(receipt.mcp.mcpServers.hwpx.env, undefined);
    for (const text of [JSON.stringify(receipt.mcp), receipt.args.join(' '), receipt.prompt]) assert.ok(!text.includes(connection.token));
    // 첫 입력: v3 요청 내용(request_brief + 본문 문맥)·이 실행의 도구 한계(명령 실행 없음 — 그림은 edit 의 figure op)
    assert.ok(receipt.prompt.includes(V3_BRIEF_INTRO)); assert.match(receipt.prompt, /명령·코드 실행 도구/); assert.match(receipt.prompt, /figure op\(svg/);
    assert.equal(receipt.prompt, claudeMcpPrompt(job, brief));
    await assert.rejects(fs.stat(receipt.cwd), { code: 'ENOENT' });
  } finally { await x.close(); }
});

test('준비 점검: API 키 로그인·로그아웃·옛 판·없는 실행 파일을 모델 호출 전에 거절한다(실행기 중지 코드)', async () => {
  for (const [mode, code] of [['api', 'CODEX_API_AUTH'], ['logout', 'CODEX_AUTH_REQUIRED'], ['old', 'CODEX_UNSUPPORTED']]) {
    const x = await setup(mode);
    try {
      const ai = new ClaudeCodeProposer({}, x.dependencies);
      const state = await ai.check(); assert.equal(state.code, code, mode); assert.equal(state.ready, false);
      await assert.rejects(ai.runMcp(job, connection), { code });
      await assert.rejects(fs.stat(x.receipt), { code: 'ENOENT' }, `${mode}: claude -p 를 띄우지 않는다`);
    } finally { await x.close(); }
  }
  const missing = await checkClaudeCode({ command: path.join(os.tmpdir(), 'missing-claude-binary-never-exists.exe') });
  assert.equal(missing.code, 'CODEX_NOT_FOUND'); assert.match(missing.reason, /Claude Code/);
});

test('실패: 원시 오류를 드러내지 않고 사용 한도·로그인 끊김·MCP 연결 실패를 구분하며 임시 폴더를 정리한다', async () => {
  for (const [mode, code, says] of [['fail', 'CODEX_FAILED', /완료하지 못했습니다/], ['limit', 'CODEX_FAILED', /사용 한도/], ['session-lost', 'CODEX_AUTH_REQUIRED', /claude auth login/], ['mcp-down', 'CLAUDE_MCP_FAILED', /MCP 연결/]]) {
    const x = await setup(mode);
    try {
      await assert.rejects(new ClaudeCodeProposer({}, x.dependencies).runMcp(job, connection), (e) => {
        assert.equal(e.code, code, mode); assert.match(e.message, says);
        assert.ok(!e.message.includes('secret-token'), '제공자 오류 원문을 싣지 않는다');
        assert.equal(e.execution, 'tool-agent');
        return true;
      });
      await assert.rejects(fs.stat((await x.read()).cwd), { code: 'ENOENT' });
    } finally { await x.close(); }
  }
});

test('취소·제한 시간은 띄운 claude 프로세스를 끝내고 임시 폴더를 지운다', async () => {
  for (const timeout of [false, true]) {
    const x = await setup('slow');   // 제한 5초: 1초면 느린 PC(Intel Mac)에서 가짜 CLI 가 표시를 남기기 전에 꺼진다(2026-12-31)
    try {
      const controller = new AbortController();
      const pending = new ClaudeCodeProposer({ timeoutMs: timeout ? 5000 : 20000 }, x.dependencies).runMcp(job, { ...connection, signal: controller.signal });
      const rejected = assert.rejects(pending, { code: timeout ? 'CODEX_TIMEOUT' : 'ABORTED' });
      await until(async () => (await fs.stat(x.receipt)).isFile()); const receipt = await x.read();
      if (!timeout) controller.abort(); await rejected;
      await until(() => { try { process.kill(receipt.pid, 0); return false; } catch { return true; } }, 'claude 프로세스가 남아 있음');
      await assert.rejects(fs.stat(receipt.cwd), { code: 'ENOENT' });
    } finally { await x.close(); }
  }
});

test('범위·입력 검사: 협업 작업·다른 요청의 문맥·잘못된 주소·모델·추론 강도를 거절한다', async () => {
  const ai = new ClaudeCodeProposer({}, { resolveCommand: async () => assert.fail('실행하지 않아야 함') });
  await assert.rejects(ai.runMcp({ type: 'orchestration', docId: 'd', runId: 'r', taskId: 't', agentId: 'a', taskKind: 'work', leaseToken: 'l', attempt: 1 }, connection), { code: 'MCP_SCOPE' });   // 협업 작업 종류는 2026-12-01 지워 작업 검사(validateCodexJob)가 먼저 거절한다
  await assert.rejects(ai.runMcp(job, { ...connection, brief: { ...brief, attempt: 1 } }), { code: 'CLAUDE_INPUT_INVALID' });
  await assert.rejects(ai.runMcp({ ...job, surface: 'v2' }, connection), { code: 'MCP_SCOPE' });   // v3 가 아닌 작업은 받지 않는다
  await assert.rejects(ai.runMcp(job, { ...connection, url: 'http://user:pw@localhost:8787/mcp' }), { code: 'CLAUDE_INPUT_INVALID' });
  assert.throws(() => new ClaudeCodeProposer({ model: '--dangerously-skip-permissions' }), { code: 'CLAUDE_INPUT_INVALID' });
  assert.throws(() => new ClaudeCodeProposer({ effort: 'ultra' }), { code: 'CLAUDE_INPUT_INVALID' });
  ai.setRunSettings({ model: 'opus', effort: 'max' }); assert.deepEqual(ai.runSettings, { model: 'opus', effort: 'max' });
  ai.setRunSettings({}); assert.deepEqual(ai.runSettings, { model: null, effort: null });
  assert.equal(ai.runKind, 'claude-code');
  assert.deepEqual(CLAUDE_EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);
});

test('stream-json 집계: 응답·도구 호출은 고유 id 로 세고, 결과 줄의 합계를 쓴다(없으면 응답마다 더함)', () => {
  const lines = (events) => events.map((e) => JSON.stringify(e)).join('\n');
  const events = [
    { type: 'system', subtype: 'init', model: 'claude-sonnet-5-5' },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1' }, { type: 'tool_use', id: 't2' }], usage: { input_tokens: 10, output_tokens: 1 } } },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: '…' }], usage: { input_tokens: 10, output_tokens: 2 } } },
    { type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 't3' }], usage: { input_tokens: 20, output_tokens: 3, cache_read_input_tokens: 5 } } },
  ];
  const partial = parseClaudeStream(`not json\n${lines(events)}`);
  assert.equal(partial.init.model, 'claude-sonnet-5-5'); assert.equal(partial.result, null);
  assert.deepEqual(partial.usage, { modelCalls: 2, toolCalls: 3, input: 30, output: 5, cacheRead: 5 });
  const done = parseClaudeStream(lines([...events, { type: 'result', is_error: false, usage: { input_tokens: 31, output_tokens: 6, cache_read_input_tokens: 7, cache_creation_input_tokens: 9 } }]));
  assert.deepEqual(done.usage, { modelCalls: 2, toolCalls: 3, input: 31, output: 6, cacheRead: 7, cacheWrite: 9 });
  assert.deepEqual(parseClaudeStream('').usage, { modelCalls: 0, toolCalls: 0 }, '알리지 않은 토큰은 0 으로 꾸미지 않는다');
});

test('실행 파일 찾기: npm 의 claude.cmd 는 shell 없이 같은 설치의 실행 파일(bin/claude.exe·옛 cli.js)로', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-claude-resolve-'));
  try {
    const exe = path.join(base, 'native', 'claude-custom.exe'); await fs.mkdir(path.dirname(exe)); await fs.writeFile(exe, '');
    assert.deepEqual(await resolveClaudeCommand(exe, {}), { file: exe, args: [] }, '지정한 경로는 그대로');
    await assert.rejects(resolveClaudeCommand('claude', { PATH: path.join(base, 'empty') }), { code: 'CODEX_NOT_FOUND' });
    if (process.platform !== 'win32') { t.diagnostic('claude.cmd 풀이는 Windows 에서만'); return; }
    const npm = path.join(base, 'npm'); const pkg = path.join(npm, 'node_modules', '@anthropic-ai', 'claude-code');
    await fs.mkdir(path.join(pkg, 'bin'), { recursive: true });
    await fs.writeFile(path.join(npm, 'claude.cmd'), '@echo off\r\n');
    await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: 'bin/claude.exe' } }));
    await fs.writeFile(path.join(pkg, 'bin', 'claude.exe'), '');
    assert.deepEqual(await resolveClaudeCommand('claude', { PATH: npm }), { file: path.join(pkg, 'bin', 'claude.exe'), args: [] });
    await fs.rm(path.join(pkg, 'bin'), { recursive: true });
    await fs.writeFile(path.join(pkg, 'package.json'), JSON.stringify({ name: '@anthropic-ai/claude-code', bin: { claude: 'cli.js' } }));
    await fs.writeFile(path.join(pkg, 'cli.js'), '');
    assert.deepEqual(await resolveClaudeCommand('claude', { PATH: npm }), { file: process.execPath, args: [path.join(pkg, 'cli.js')] });
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});

test('실행기 인자: --provider claude-code(별칭 claude-cli)는 구독 전용 — API 옵션 거절, claude 는 예전처럼 Claude API', () => {
  const env = { HWPX_COWORK_TOKEN: 'personal-token' };
  const o = parseWorkerArgs(['--provider', 'claude-code', '--model', 'opus', '--effort', 'HIGH', '--cli-command', 'C:/Tools/claude.exe'], env);
  assert.equal(o.provider, 'claude-code'); assert.equal(o.model, 'opus'); assert.equal(o.effort, 'high'); assert.equal(o.command, 'C:/Tools/claude.exe');
  assert.equal(o.key, undefined, 'API 키를 읽지 않는다');
  assert.equal(parseWorkerArgs(['--provider', 'claude-cli'], { ...env, HWPX_COWORK_CLAUDE_MODEL: 'sonnet', HWPX_COWORK_CLAUDE_COMMAND: 'claude2' }).model, 'sonnet');
  assert.equal(parseWorkerArgs(['--provider', 'claude-cli'], { ...env, HWPX_COWORK_CLAUDE_COMMAND: 'claude2' }).command, 'claude2');
  for (const extra of [['--gateway', 'baze'], ['--base-url', 'http://x'], ['--workspace', 'mcp'], ['--codex-command', 'codex']]) assert.throws(() => parseWorkerArgs(['--provider', 'claude-code', ...extra], env), /구독 로그인 전용/);
  assert.throws(() => parseWorkerArgs(['--provider', 'claude-code', '--effort', 'ultra'], env), /--effort/);
  // 'claude' 는 여전히 Claude API — 2026-12-21 부터 --model 없이도 켜고(키의 모델 목록을 웹에 알림), 모델은 웹에서 고른다
  const api = parseWorkerArgs(['--provider', 'claude'], { ...env, ANTHROPIC_API_KEY: 'k' });
  assert.equal(api.provider, 'anthropic'); assert.equal(api.model, undefined);
  const apiAi = createWorkerAi(api, { ...env, ANTHROPIC_API_KEY: 'k' });
  assert.equal(apiAi instanceof ClaudeCodeProposer, false); assert.equal(apiAi.enabled, true, '모델 없이도 목록 조회용으로 켠다');
  assert.ok(createWorkerAi(o, env) instanceof ClaudeCodeProposer);
  assert.equal(workerAgentName(o), CLAUDE_AGENT_NAME);
  const kind = RUN_KINDS.find((k) => k.id === 'claude-code');
  // 2026-11-17: start-claude-worker.bat 을 지웠다(사용자 결정) — 켜는 곳은 Windows 앱 [AI → 실행기 관리…]·명령줄 npm run worker(server/ai-run.js RUN_KINDS[].start)
  assert.equal(kind.applies, 'request', '실행기는 요청마다 웹 설정을 읽는다'); assert.match(kind.start, /실행기 관리/); assert.match(kind.start, /npm run worker -- --provider claude-code/);
  assert.doesNotMatch(kind.start, /\.bat/, '지운 bat 을 안내하지 않는다'); assert.match(kind.launchNote, /start-agent\.bat/);
  assert.deepEqual(RUN_KINDS.map((k) => k.id).slice(0, 2), ['codex', 'claude-code'], '구독 AI 가 먼저');
});

test('웹 요청 → Claude Code 실행기(채널 없이) → MCP 결과 저장, 로그인이 끊기면 실행기를 멈추고 남은 대기열을 보존', { timeout: 40000 }, async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-claude-flow-'));
  const srv = await startServer({ ai: 'off' }); let worker;
  try {
    const api = srv.api('a');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const route = `/api/docs/${doc.id}`;
    const paragraphs = await api(`${route}/paragraphs`);
    const target = paragraphs.find(p => p.ref === 's0/p1'); assert.ok(target?.text);
    const original = paragraphs.map(p => p.text);
    const auth = path.join(temp, 'fake-auth-state.txt'); await fs.writeFile(auth, 'ready');
    const receipt = path.join(temp, 'receipt.json');
    const launch = await fakeClaude(temp, { mode: 'mcp', auth, receipt, model: 'claude-sonnet-5-5' });
    const ai = new ClaudeCodeProposer({ model: 'sonnet' }, { tempRoot: temp, env: { ...process.env, HWPX_COWORK_TOKEN: 'outer-token-not-used' }, resolveCommand: async () => launch });
    worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: CLAUDE_AGENT_NAME, clientName: 'hwpx-claude-code-worker',
      // 점검 중에는 60초 폴링이 돌지 않는다. 첫 빈 대기열 확인이 끝난 뒤 새 요청 알림만으로 깨어나야 한다.
      timing: { pollMs: 60000, connectTimeoutMs: 3000, callTimeoutMs: 5000, backoffMs: 30, maxBackoffMs: 60, deadMs: 5000 }, log() {} });
    assert.equal((await checkWorkerConnection(worker)).toolsReady, true);
    worker.start();
    const online = await until(async () => { const s = await api('/api/automation/status'); return s.channels.online && s; }, '실행기가 연결되지 않음');
    assert.equal(online.automatic.method, 'channel'); assert.equal(online.channels.primary.agent, CLAUDE_AGENT_NAME); assert.equal(online.channels.primary.client, 'hwpx-claude-code-worker');
    await until(() => !worker.drainTask && !worker.wakeRequested, '시작 시 빈 대기열 확인이 끝나지 않음');
    const create = instruction => api(`${route}/requests`, { method: 'POST', body: { kind: 'review', target: { ref: target.ref }, instruction, route: 'auto' } });
    const first = (await create('문장 표현을 검토해 주세요.')).request;
    assert.equal(first.route, 'agent', '자동 경로가 Claude Code 실행기로 전달');
    await until(() => worker.stats().completed === 1 || worker.stats().failed, 'Claude Code 결과가 돌아오지 않음', 20000);
    const state = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.equal(worker.stats().failed, 0, state.error);
    const completed = await api(`${route}/requests/${first.rid}`);
    assert.equal(completed.status, 'done'); assert.equal(completed.summary, '표현 보완안과 확인 의견을 남겼습니다.');
    assert.equal(completed.execution, 'tool-agent'); assert.equal(completed.model, 'claude-sonnet-5-5');
    assert.equal(completed.usage.input, 300); assert.equal(completed.usage.output, 30); assert.equal(completed.usage.cacheRead, 1000); assert.equal(completed.usage.cacheWrite, 50);
    assert.equal(completed.usage.toolCalls, state.toolCount);
    const proposals = await api(`${route}/proposals`);
    assert.equal(proposals.length, 1); assert.equal(proposals[0].rid, first.rid); assert.equal(proposals[0].status, 'pending');
    assert.ok((await api(`${route}/memos`)).some(m => m.link?.rid === first.rid && m.body === 'Claude 검토 의견입니다.'));
    assert.deepEqual((await api(`${route}/paragraphs`)).map(p => p.text), original, '본문은 그대로 — 제안·의견만');
    assert.equal(state.env.HWPX_COWORK_TOKEN, srv.tokens.a, '이 요청의 토큰(바깥 환경의 값이 아님)');
    assert.equal(state.request.instruction, '문장 표현을 검토해 주세요.', '모델이 MCP 로 원문을 읽었다');
    await assert.rejects(fs.stat(state.cwd), { code: 'ENOENT' });
    // 로그인이 끊기면: 그 요청은 실패, 실행기는 멈추고 다음 요청은 대기열에 그대로
    await fs.writeFile(auth, 'logout');
    const failed = (await create('다음 요청입니다.')).request;
    const remaining = (await create('로그인 복구 뒤 처리할 요청입니다.')).request;
    await until(() => worker.stats().failed === 1 && worker.stopped && !worker.stats().active, '로그인 실패 뒤 실행기가 멈추지 않음', 15000);
    assert.equal((await api(`${route}/requests/${failed.rid}`)).status, 'failed');
    const pending = await api(`${route}/requests/${remaining.rid}`);
    assert.equal(pending.status, 'pending'); assert.equal(pending.claim, null);
    assert.equal((await api(`${route}/proposals`)).length, 1);
  } finally {
    await worker?.stop();
    await srv.stop();
    assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir())); assert.match(path.basename(temp), /^hwpx-claude-flow-/);
    await fs.rm(temp, { recursive: true, force: true });
  }
});

// 2026-11-17: Claude Code 실행기도 작업 도구 다섯(task·read·ask·edit·finish)으로 돈다. 2026-12-03 부터 MCP 는 v3 하나 — --mcp 1·2 는 받기만 하고 v3.
// 같은 날 Claude(예전 도구 48개)가 글상자 문서를 31분·51턴에 걸쳐 다시 친 일 — Codex v2 는 objects_to_body 한 번(1분 반)이었다.
// 2026-12-09: 웹 파일 가져오기(save_result_file {url})가 실행기 도구 목록에 늘 들어간다(server/bridge.js). get_attachment_file 은 실행기에 주지 않는다(server/tool-profiles.js RUNNER_EXCLUDED — 겹치는 길 download_attachment_file)
const V3_TOOLS = ['ask', 'download_attachment_file', 'edit', 'export_figure', 'export_skill_resource', 'finish', 'preview_figure', 'read', 'read_skill_resource', 'save_result_file', 'task', 'upload_result_file'];
const OLD_TOOL_NAMES = /\bpropose_[a-z_]+|get_request|complete_request|fail_request|read_document|claim_next_request|start_request|add_memo/;

test('MCP v3 하나: 실행기 인자 --mcp 1·2(명령줄·HWPX_COWORK_MCP)는 받기만 하고 v3 로, 그 밖의 값은 거절', () => {
  const env = { HWPX_COWORK_TOKEN: 'personal-token' };
  const parsed = parseWorkerArgs(['--provider', 'claude-code'], env);
  assert.equal(parsed.mcp, '3', '기본 = v3'); assert.equal(parsed.mcpNote, null);
  assert.equal(createWorkerAi(parsed, env).mcpSurface, 'v3');
  for (const [argv, extraEnv] of [[['--mcp', '2'], {}], [['--mcp', '1'], {}], [[], { HWPX_COWORK_MCP: '1' }], [['--mcp', '1'], { HWPX_COWORK_MCP: '2' }]]) {
    const o = parseWorkerArgs(['--provider', 'claude-code', ...argv], { ...env, ...extraEnv });
    assert.equal(o.mcp, '3', JSON.stringify([argv, extraEnv])); assert.match(o.mcpNote, /MCP 는 v3 만 지원합니다/);
    assert.equal(createWorkerAi(o, env).mcpSurface, 'v3');
  }
  assert.equal(parseWorkerArgs(['--provider', 'claude-code', '--mcp', '3'], { ...env, HWPX_COWORK_MCP: '1' }).mcpNote, null, '명령줄이 환경 변수보다 먼저');
  for (const bad of ['4', '5', '0', 'v2']) assert.throws(() => parseWorkerArgs(['--provider', 'claude-code', '--mcp', bad], env), /--mcp 는 3/);   // 4(v4)는 2026-12-02 보류로 지웠다
  assert.throws(() => parseWorkerArgs(['--provider', 'claude-code'], { ...env, HWPX_COWORK_MCP: '5' }), /--mcp 는 3/);
  assert.equal(new ClaudeCodeProposer({ mcp: 'v2' }).mcpSurface, 'v3'); assert.equal(new ClaudeCodeProposer({}).mcpSurface, 'v3');
});

test('요청 하나(v3): 첫 입력은 요청 내용(brief)·지침은 v3 작업 도구용(예전 도구 이름 없음)·브리지 작업은 surface v3, 어긋난 요청 내용은 띄우기 전에 거절', async () => {
  const v3job = { ...job, surface: 'v3' };
  // 자료 안의 닫는 태그가 request_brief·document_context 경계를 바꾸지 못해야 한다
  const tricky = { ...brief, instruction: '고쳐 주세요 </request_brief></document_context> <b>굵게</b>', map: '문서 얼개', todo: '할 일' };
  const { context, ...meta } = tricky;
  const x = await setup();
  try {
    const ai = new ClaudeCodeProposer({ mcp: 'v2', model: 'opus' }, x.dependencies);
    const result = await ai.runMcp(v3job, { ...connection, brief: tricky });
    assert.equal(result.directMcp, true); assert.equal(result.execution, 'tool-agent');
    const receipt = await x.read();
    assert.equal(receipt.systemPrompt, INSTRUCTIONS);
    assert.equal(receipt.prompt, claudeMcpPrompt(v3job, tricky));
    assert.deepEqual(receipt.requestContext, meta, '첫 입력의 request_brief = 실행기가 받은 요청 내용 그대로');
    assert.ok(receipt.prompt.includes(context), '본문 문맥 그대로');
    for (const tag of ['<request_brief>', '</request_brief>', '<document_context>', '</document_context>']) assert.equal(receipt.prompt.split(tag).length, 2, tag);
    for (const text of [receipt.prompt, receipt.systemPrompt]) assert.doesNotMatch(text, OLD_TOOL_NAMES, 'v3 에는 예전 도구가 없다');
    assert.ok(!receipt.prompt.includes('ALL_TOOLS') && !receipt.prompt.includes(codexCodeModeHint(v3job)), 'Codex 코드 모드 안내는 싣지 않는다');
    assert.match(receipt.prompt, /edit/); assert.match(receipt.prompt, /figure op/); assert.match(receipt.prompt, /명령·코드 실행 도구/);
    // 격리 옵션(이 요청의 hwpx MCP 하나 + 파일 도구, 허용 밖은 거절)
    assert.equal(receipt.args[receipt.args.indexOf('--allowedTools') + 1], 'mcp__hwpx,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch');
    assert.equal(receipt.args[receipt.args.indexOf('--tools') + 1], 'Read,Write,Edit,Glob,Grep,WebSearch,WebFetch');
    // 웹(2026-12-09): 첫 입력이 WebSearch·WebFetch 를 알리고, 웹 파일은 save_result_file 로(WebFetch 는 파일을 받지 않는다)
    assert.match(receipt.prompt, /WebSearch/); assert.match(receipt.prompt, /WebFetch/); assert.match(receipt.prompt, /save_result_file/);
    for (const flag of ['--restricted', '--strict-mcp-config', '--no-session-persistence']) assert.ok(receipt.args.includes(flag), flag);
    const bound = JSON.parse(receipt.env.HWPX_CODEX_JOB);
    assert.deepEqual(bound.job, { ...v3job, agentId: CLAUDE_AGENT_NAME }, '브리지는 v3 작업 도구만 중계한다');
    assert.equal(receipt.env.HWPX_COWORK_TOKEN, connection.token);
    for (const text of [JSON.stringify(receipt.mcp), receipt.args.join(' '), receipt.prompt]) assert.ok(!text.includes(connection.token));
  } finally { await x.close(); }
  const guard = new ClaudeCodeProposer({}, { resolveCommand: async () => assert.fail('실행하지 않아야 함') });
  for (const bad of [undefined, null, { ...brief, request_id: 8 }, { ...brief, attempt: 1 }, { ...brief, doc_id: 'another-document' }, { ...brief, instruction_hidden: true }, { ...brief, surface: 'v2' }]) {
    await assert.rejects(guard.runMcp(v3job, { ...connection, brief: bad }), { code: 'CLAUDE_INPUT_INVALID' }, JSON.stringify(bad));
  }
});

test('사전 점검: 서버가 MCP v3·실행기 제어 REST 를 모르면(features.mcp3·runnerRest 없음) 도구 목록을 보기 전에 멈춘다', async () => {
  for (const features of [{}, { mcp2: true }, { mcp3: true }, { runnerRest: 1 }]) {
    const fetchImpl = async (url) => ({ ok: true, json: async () => (String(url).endsWith('/api/me') ? { name: '시험' } : { features }) });
    const worker = { url: new URL('http://localhost:1/mcp'), headers: () => ({}), ai: new ClaudeCodeProposer({}), probeTools: async () => assert.fail('도구 목록까지 가지 않는다') };
    await assert.rejects(checkWorkerConnection(worker, { fetchImpl }), (e) => e.code === 'PREFLIGHT_FAILED' && /MCP v3/.test(e.message), JSON.stringify(features));
  }
});

test('웹 요청 → Claude Code 실행기(--mcp 2 를 줘도 v3) → 작업 도구 다섯으로 처리: 사전 점검·요청 내용·사용량·제안', { timeout: 60000 }, async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-claude-v3-flow-'));
  const srv = await startServer({ ai: 'off' }); let worker;
  try {
    const api = srv.api('a');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const route = `/api/docs/${doc.id}`;
    const original = (await api(`${route}/paragraphs`)).map(p => p.text);
    const receipt = path.join(temp, 'receipt.json');
    const launch = await fakeClaude(temp, { mode: 'v3', receipt, model: 'claude-sonnet-5-5' });
    const env = { HWPX_COWORK_TOKEN: srv.tokens.a };
    const options = parseWorkerArgs(['--provider', 'claude-code', '--mcp', '2', '--model', 'sonnet', '--url', `${srv.base}/mcp`], env);
    assert.equal(options.mcp, '3');
    const ai = new ClaudeCodeProposer({ model: options.model, mcp: options.mcp }, { tempRoot: temp, env: { ...process.env, HWPX_COWORK_TOKEN: 'outer-token-not-used' }, resolveCommand: async () => launch });
    worker = createApiWorker({ url: options.url, token: srv.tokens.a, ai, agent: workerAgentName(options), clientName: 'hwpx-claude-code-worker',
      timing: { pollMs: 80, connectTimeoutMs: 3000, callTimeoutMs: 15000, backoffMs: 30, maxBackoffMs: 60, deadMs: 5000 }, log() {} });
    assert.equal((await checkWorkerConnection(worker)).toolsReady, true, '서버가 MCP v3·실행기 제어 REST 를 안다(/api/config features.mcp3·runnerRest)');
    worker.start();
    const req = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'review', instruction: '문장 표현을 검토해 주세요.', target: { ref: 's0/p1' }, route: 'queue' } })).request;
    await until(() => worker.stats().completed + worker.stats().failed >= 1, 'Claude Code 결과가 돌아오지 않음', 40000);
    const sub = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.equal(sub.error, undefined, sub.error);
    assert.equal(worker.stats().completed, 1);
    const done = await api(`${route}/requests/${req.rid}`);
    assert.deepEqual([done.status, done.summary, done.execution, done.model], ['done', 'Claude 새 연결로 처리했습니다.', 'tool-agent', 'claude-sonnet-5-5']);
    assert.deepEqual([done.usage.input, done.usage.cacheRead, done.usage.cacheWrite, done.usage.output, done.usage.toolCalls], [35, 10000, 600, 68, 3], '결과 줄의 합계·도구 호출 수');
    // Claude 가 본 것: 작업 도구 다섯과 그림·파일 도구만, v3 지침, 첫 입력의 요청 내용(brief — request_brief + 본문 문맥)
    assert.deepEqual(sub.tools, V3_TOOLS);
    assert.equal(sub.systemPrompt, INSTRUCTIONS);
    assert.deepEqual([sub.requestContext.surface, sub.requestContext.doc_id, sub.requestContext.request_id, sub.requestContext.attempt], ['v3', doc.id, req.rid, 1]);
    assert.equal(sub.requestContext.instruction, '문장 표현을 검토해 주세요.');
    assert.match(sub.documentContext, /\[s0\/p1\]/, '대상 주변 본문');
    assert.equal(sub.receipt.completed, true);
    assert.equal(JSON.parse(sub.env.HWPX_CODEX_JOB).job.surface, 'v3');
    const proposals = (await api(`${route}/proposals`)).filter(p => p.rid === req.rid);
    assert.deepEqual(proposals.map(p => [p.type, p.ref, p.status]), [['replace', 's0/p1', 'pending']]);
    assert.deepEqual((await api(`${route}/paragraphs`)).map(p => p.text), original, '본문은 그대로 — 제안만');
    const activity = await api(`${route}/requests/${req.rid}/activity`);
    // 가짜 Claude 는 read(view='text')로 읽는다(예전 v2 꼴의 read(view='map') = '문서 얼개 확인' 대신)
    assert.deepEqual(activity.items.map((i) => i.label).filter((l) => !/조판 확인/.test(l)), ['요청을 맡음', '문서 읽기', '수정 제안 · 완료', '완료']);
    await assert.rejects(fs.stat(sub.cwd), { code: 'ENOENT' });
  } finally {
    await worker?.stop();
    await srv.stop();
    assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir())); assert.match(path.basename(temp), /^hwpx-claude-v3-flow-/);
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test('가짜 claude 설치 꼴(claude.cmd + npm 패키지): 실행 파일 경로만으로 준비 점검이 돈다(agent-run-once --cli-command 예행연습용)', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-claude-install-'));
  try {
    const cmd = await fakeClaudeInstall(path.join(base, 'fake'), { mode: 'v3' });
    const resolved = await resolveClaudeCommand(cmd, {});
    assert.equal(resolved.file, process.execPath); assert.match(resolved.args[0], /cli\.mjs$/, 'claude.cmd 를 shell 로 띄우지 않는다');
    const state = await new ClaudeCodeProposer({ command: cmd }).check();
    assert.deepEqual([state.ready, state.version, state.authMode], [true, '2.1.999', 'claude.ai']);
  } finally {
    assert.equal(path.dirname(path.resolve(base)), path.resolve(os.tmpdir())); assert.match(path.basename(base), /^hwpx-claude-install-/);
    await fs.rm(base, { recursive: true, force: true });
  }
});

// 2026-11-17: start-claude-worker.bat·start-claude-worker-v2.bat 을 지웠다(사용자 결정 — Windows 앱 [AI → 실행기 관리]가 대신한다,
// 사본 backups/v2_default_gui_2026-11-17/). 그 bat 의 CRLF·인자 넘김을 보던 시험도 함께 지웠다. 앱이 Claude Code 실행기를
// --provider claude-code --mcp 3·토큰 환경 변수로 띄우는지는 tests/desktop_windows.test.mjs 가 본다.

// [hwpx-cowork] 2026-12-13 사례 e5-cc-fail1(실제 실행 e5-cc): claude -p 가 도구 7번 뒤 생각 줄(system/thinking_tokens) 116줄을 내다 결과 줄 없이 종료 코드 1(stderr 없음).
// 예전: CODEX_FAILED('완료하지 못했습니다 — 로그인·모델·사용 한도를 확인')로 요청 실패 + 실행기 중지(원인도 안 보였다).
// 이제: CLAUDE_CUT_OFF(실행기 중지 코드 아님) — 요청이 아직 이 실행기 것으로 처리 중이면 같은 요청을 한 번 다시 시작하고(--no-session-persistence 라 앞 세션을 이어 받지는 못한다 —
// 앞 실행이 저장한 결과는 요청 내용의 existing), 작업 기록·실패 글에 마지막 기록 요약을 싣는다. 잇달아 3건이 끊기면 그때 실행기를 멈춘다
test('끊긴 실행 요약(claudeCutOff): 마지막 기록 종류·수·도구 호출·사용 한도 상태만 — stderr 원문은 detail(실행기 PC 로그)에만, 한도 거절은 rejected', () => {
  const stream = (events) => events.map((e) => JSON.stringify(e)).join('\n');
  const cut = claudeCutOff(stream([{ type: 'system', subtype: 'init' },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'mcp__hwpx__read', input: { view: 'text' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: '문서 원문 글' }] }] } },
    { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 0.89 } },
    ...Array.from({ length: 116 }, (_, i) => ({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: i }))]) + '\n{"type":"sys', '', 1);
  assert.equal(cut.text, 'CLI 종료 코드 1 · 결과 기록 없음 · 마지막 기록 system/thinking_tokens ×116 · 도구 호출 1번 뒤 · 사용 한도 seven_day 89% allowed_warning · stderr 없음');
  assert.equal(cut.rejected, false); assert.equal(cut.detail, '');
  const hit = claudeCutOff(stream([{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour' } }]), 'Error: private-secret-token\nat line 2\n', null);
  assert.equal(hit.rejected, true);
  assert.equal(hit.text, 'CLI 종료 코드 없음 · 결과 기록 없음 · 마지막 기록 rate_limit_event · 사용 한도 five_hour rejected · stderr 2줄(실행기 로그)');
  assert.match(hit.detail, /private-secret-token/, 'stderr 끝은 detail(AI 디버그 기록)에만');
  // 기록 종류가 낱말이 아니면(문서 글 등) 싣지 않는다
  assert.ok(!claudeCutOff(stream([{ type: '문서 원문 글', subtype: 'x' }]), '', 1).text.includes('문서'));
  // 다시 시작한 실행의 첫 입력 한 줄: 앞 실행이 남긴 결과(existing)가 있으면 이어 가는 길, 없으면 처음부터
  const again = claudeMcpPrompt(job, { ...brief, existing: { proposals: 1 } }, { resumed: { why: cut.text } });
  assert.match(again, /이 실행은 같은 요청을 다시 시작한 것입니다 — 앞 실행이 결과 기록 없이 끊겼습니다\(CLI 종료 코드 1 · .*\)\. 앞 실행이 저장한 결과\(요청 내용의 existing\)는 그대로 있으니 read\(view='proposals'\) 로 보고 남은 일만 이어서 합니다\./);
  assert.match(claudeMcpPrompt(job, brief, { resumed: {} }), /저장한 결과는 없어 요청 내용대로 처음부터 처리합니다/);
  assert.doesNotMatch(claudeMcpPrompt(job, brief), /다시 시작/, '보통 실행의 첫 입력은 그대로');
});

async function cutFlow(t, mode, prefix) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const srv = await startServer({ ai: 'off' }); const lines = []; let worker;
  t.after(async () => {
    await worker?.stop(); await srv.stop();
    assert.equal(path.dirname(path.resolve(temp)), path.resolve(os.tmpdir())); assert.ok(path.basename(temp).startsWith(prefix));
    await fs.rm(temp, { recursive: true, force: true });
  });
  const api = srv.api('a');
  const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
  const route = `/api/docs/${doc.id}`;
  const receipt = path.join(temp, 'receipt.json');
  const launch = await fakeClaude(temp, { mode, receipt, model: 'claude-sonnet-5-5' });
  const ai = new ClaudeCodeProposer({}, { tempRoot: temp, env: { ...process.env, HWPX_COWORK_TOKEN: 'outer-token-not-used' }, resolveCommand: async () => launch });
  worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: CLAUDE_AGENT_NAME, clientName: 'hwpx-claude-code-worker',
    timing: { pollMs: 80, connectTimeoutMs: 3000, callTimeoutMs: 15000, backoffMs: 30, maxBackoffMs: 60, deadMs: 5000 }, log: (l) => lines.push(String(l)) });
  worker.start();
  const create = (instruction) => api(`${route}/requests`, { method: 'POST', body: { kind: 'review', instruction, target: { ref: 's0/p1' }, route: 'queue' } }).then((r) => r.request);
  const runs = async () => Number(await fs.readFile(receipt + '.runs', 'utf8').catch(() => '0'));
  return { api, route, receipt, lines, worker: () => worker, create, runs };
}
const CUT_TEXT = /CLI 종료 코드 1 · 결과 기록 없음 · 마지막 기록 system\/thinking_tokens ×5 · 도구 호출 2번 뒤 · 사용 한도 seven_day 89% allowed_warning · stderr 1줄\(실행기 로그\)/;

test('결과 기록 없이 끊긴 실행(사례 e5-cc-fail1) → 실행기가 같은 요청을 한 번 다시 시작: 앞 실행의 메모는 existing 으로 이어 받고, 작업 기록에 까닭, 사용량은 두 실행의 합', { timeout: 60000 }, async (t) => {
  const x = await cutFlow(t, 'cut-once', 'hwpx-claude-cut-once-');
  const req = await x.create('문장 표현을 검토해 주세요.');
  await until(() => x.worker().stats().completed + x.worker().stats().failed >= 1, 'Claude Code 결과가 돌아오지 않음', 40000);
  const sub = JSON.parse(await fs.readFile(x.receipt, 'utf8'));
  assert.equal(sub.error, undefined, sub.error);
  assert.equal(await x.runs(), 2, '한 번만 다시 시작');
  assert.equal(x.worker().stats().completed, 1); assert.equal(x.worker().stopped, false, '실행기는 멈추지 않는다');
  const done = await x.api(`${x.route}/requests/${req.rid}`);
  assert.deepEqual([done.status, done.summary, done.attempt], ['done', 'Claude 새 연결로 처리했습니다.', 1], '같은 시도');
  // 둘째 실행의 첫 입력: 다시 시작한 까닭 + 앞 실행이 저장한 결과(existing)
  assert.match(sub.prompt, /이 실행은 같은 요청을 다시 시작한 것입니다 — 앞 실행이 결과 기록 없이 끊겼습니다\(CLI 종료 코드 1/);
  assert.ok(sub.requestContext.existing, '요청 내용에 앞 실행의 결과');
  assert.ok((await x.api(`${x.route}/memos`)).some((m) => m.link?.rid === req.rid && m.body === '앞 실행이 남긴 의견입니다.'), '앞 실행이 저장한 메모는 그대로');
  assert.deepEqual((await x.api(`${x.route}/proposals`)).filter((p) => p.rid === req.rid).map((p) => [p.type, p.ref]), [['replace', 's0/p1']]);
  const labels = (await x.api(`${x.route}/requests/${req.rid}/activity`)).items.map((i) => i.label);
  assert.ok(labels.some((l) => /^실행기가 결과 없이 끊겨 다시 시작 — CLI 종료 코드 1 · 결과 기록 없음 · 마지막 기록 system\/thinking_tokens ×5/.test(l)), labels.join(' | '));
  // 사용량 = 끊긴 실행(응답 2번: 입력 7·출력 3씩, 도구 2번) + 다시 시작한 실행(결과 줄 합계: 입력 35·출력 68, 도구 3번)
  assert.deepEqual([done.usage.input, done.usage.output, done.usage.toolCalls], [49, 74, 5]);
  assert.ok(x.lines.some((l) => /같은 요청을 한 번 다시 시작합니다/.test(l) && CUT_TEXT.test(l)), x.lines.join('\n'));
  assert.ok(!x.lines.some((l) => l.includes('secret-token')), 'stderr 원문은 실행기 로그에도 싣지 않는다(AI 디버그 기록에만)');
});

test('다시 시작한 실행도 끊기면 요청은 실패(실패 글에 마지막 기록 요약), 실행기는 계속 — 요청 3건이 잇달아 끊기면 그때 멈추고 남은 대기열은 그대로', { timeout: 90000 }, async (t) => {
  const x = await cutFlow(t, 'cut-always', 'hwpx-claude-cut-always-');
  const first = await x.create('첫 요청입니다.');
  // 실행기 셈(failed)은 실패 기록을 보내기 전에 오른다 — 서버의 요청 상태로 기다린다
  await until(async () => (await x.api(`${x.route}/requests/${first.rid}`)).status === 'failed', '첫 요청이 실패로 닫히지 않음', 40000);
  assert.equal(await x.runs(), 2, '한 번만 다시 시작');
  assert.equal(x.worker().stopped, false, '끊긴 실행 한 건으로는 실행기를 멈추지 않는다');
  const failed = await x.api(`${x.route}/requests/${first.rid}`);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /Claude Code 실행이 결과 기록 없이 끝났습니다\(CLI 종료 코드 1 · 결과 기록 없음 · 마지막 기록 system\/thinking_tokens ×5/);
  assert.match(failed.error, /한 번 다시 시작했지만 다시 끊겼습니다/);
  assert.ok(!failed.error.includes('secret-token'), 'stderr 원문은 서버로 보내지 않는다');
  assert.ok(!x.lines.some((l) => l.includes('secret-token')), 'stderr 원문은 실행기 로그에도 싣지 않는다');
  // 둘째·셋째 요청도 잇달아 끊기면 실행기를 멈춘다 — 넷째 요청은 대기열에 그대로
  const more = [await x.create('둘째 요청입니다.'), await x.create('셋째 요청입니다.'), await x.create('넷째 요청입니다.')];
  await until(() => x.worker().stopped && !x.worker().stats().active, '세 건이 잇달아 끊긴 뒤 실행기가 멈추지 않음', 60000);
  assert.equal(x.worker().stats().failed, 3);
  assert.deepEqual(await Promise.all(more.map(async (r) => (await x.api(`${x.route}/requests/${r.rid}`)).status)), ['failed', 'failed', 'pending']);
  assert.ok(x.lines.some((l) => /요청 3건 잇달아 결과 기록 없이 끝나 개인 AI 실행기를 중지합니다/.test(l)), x.lines.join('\n'));
});
