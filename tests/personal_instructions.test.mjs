// 개인 지침(2026-12-02 사용자 결정 — 실행기 주인 본인의 요청에만 개인 지침을 적용한다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isOwnRequest, readPersonalInstructions, claudePersonalInstructionsPath, claudePersonalAppend, codexPersonalNote, PERSONAL_INSTRUCTIONS_MAX_BYTES, runnerShellOn } from '../server/personal-instructions.js';
import { ClaudeCodeProposer, claudeArgs, claudeShellTools, claudeShellEnv } from '../server/claude-cli-ai.js';
import { geminiCliSettings, GEMINI_SHELL_TOOL } from '../server/google-cli-ai.js';
import { CodexProposer } from '../server/codex-ai.js';
import { createApiWorker } from '../server/worker.js';
import { fakeClaude } from './helpers/claude-cli.mjs';
import { fakeCodex } from './helpers/codex-cli.mjs';

const job = { type: 'request', docId: 'test-document', requestId: 7, attempt: 2 };
// 2026-12-03(MCP 는 v3 하나): CLI 실행기는 늘 요청 내용(brief, surface 'v3' — REST …/brief 와 같다)을 받는다
const brief = { surface: 'v3', doc_id: job.docId, request_id: job.requestId, attempt: job.attempt, status: 'working', kind: 'review', instruction: '검토해 주세요',
  target: { ref: 's0/p0', whole: true }, context: '<document_context>\n[s0/p0] 첫 문단\n</document_context>' };
const connection = { url: 'http://localhost:8787/mcp', token: 'private-hwpx-token', session: 'owned-test-session', brief };
const MARK = 'PERSONAL-MARKER-말투는-존댓말';

async function temp(prefix) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  return { base, async close() { assert.equal(path.dirname(path.resolve(base)), path.resolve(os.tmpdir())); await fs.rm(base, { recursive: true, force: true }); } };
}

test('본인 요청 판정: 이름이 같을 때만, 모르면 아니다', () => {
  assert.equal(isOwnRequest('홍길동', '홍길동'), true);
  assert.equal(isOwnRequest('홍길동', '관리자'), false);
  assert.equal(isOwnRequest('홍길동', null), false, '옛 서버(이름을 모름)');
  assert.equal(isOwnRequest(undefined, '홍길동'), false);
  assert.equal(isOwnRequest('', ''), false);
});

test('개인 지침 파일 읽기: 없음·빈 파일은 null, BOM 제거, 큰 파일은 글자 중간에서 자르지 않는다', async () => {
  const t = await temp('hwpx-personal-');
  try {
    assert.equal(await readPersonalInstructions(path.join(t.base, 'none.md')), null);
    await fs.writeFile(path.join(t.base, 'empty.md'), '\uFEFF  \n');
    assert.equal(await readPersonalInstructions(path.join(t.base, 'empty.md')), null);
    await fs.writeFile(path.join(t.base, 'bom.md'), `\uFEFF${MARK}\n`);
    assert.deepEqual(await readPersonalInstructions(path.join(t.base, 'bom.md')), { text: MARK, truncated: false, bytes: Buffer.byteLength(`\uFEFF${MARK}\n`) });
    await fs.writeFile(path.join(t.base, 'big.md'), '가'.repeat(20000));   // 60,000바이트 — 한 글자 3바이트
    const big = await readPersonalInstructions(path.join(t.base, 'big.md'));
    assert.equal(big.truncated, true);
    assert.ok(Buffer.byteLength(big.text) <= PERSONAL_INSTRUCTIONS_MAX_BYTES);
    assert.match(big.text, /^가+$/, '깨진 글자가 끝에 남지 않는다');
    assert.match(claudePersonalAppend(big), /32KB 를 넘어 앞부분만/);
    assert.equal(claudePersonalInstructionsPath({ CLAUDE_CONFIG_DIR: t.base }), path.join(t.base, 'CLAUDE.md'));
    assert.equal(claudePersonalInstructionsPath({ USERPROFILE: t.base }), path.join(t.base, '.claude', 'CLAUDE.md'));
  } finally { await t.close(); }
});

test('덧붙일 글: Claude 는 본인 지침을 작업 규칙 아래에, Codex 는 본인·남의 요청에 맞는 안내', () => {
  assert.equal(claudePersonalAppend(null), null);
  const text = claudePersonalAppend({ text: MARK, truncated: false });
  assert.match(text, /작업 규칙을 따르세요/); assert.ok(text.includes(`<personal_instructions>\n${MARK}\n</personal_instructions>`));
  assert.match(codexPersonalNote(true), /개인 지침입니다/);
  assert.match(codexPersonalNote(false), /적용하지 말고/);
  const args = claudeArgs({ mcpConfigFile: 'x', appendFile: 'C:/job/personal.md', model: 'sonnet' });
  assert.equal(args[args.indexOf('--append-system-prompt-file') + 1], 'C:/job/personal.md');
  assert.ok(args.includes('--restricted'), '사용자 설정 격리는 그대로');
  assert.ok(!claudeArgs({ mcpConfigFile: 'x' }).includes('--append-system-prompt-file'));
});

test('Claude Code 실행: 본인 요청이면 개인 CLAUDE.md 를 덧붙이고, 남의 요청이면 붙이지 않는다', async () => {
  const t = await temp('hwpx-claude-test-');
  try {
    const receipt = path.join(t.base, 'receipt.json');
    const launch = await fakeClaude(t.base, { mode: 'inspect', receipt });
    const config = path.join(t.base, 'claude-config'); await fs.mkdir(config);
    await fs.writeFile(path.join(config, 'CLAUDE.md'), `# 내 지침\n${MARK}\n`);
    const ai = new ClaudeCodeProposer({}, { tempRoot: t.base, env: { ...process.env, CLAUDE_CONFIG_DIR: config }, resolveCommand: async () => launch });
    await ai.runMcp(job, { ...connection, personal: true });
    let r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.ok(r.appendPrompt?.includes(MARK), '개인 지침이 시스템 프롬프트 뒤에 붙는다');
    assert.ok(r.args.includes('--restricted'));
    await assert.rejects(fs.stat(r.cwd), { code: 'ENOENT' }, '덧붙인 파일은 임시 폴더째 지운다');
    await ai.runMcp(job, { ...connection, personal: false });
    r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.equal(r.appendPrompt, null); assert.ok(!r.args.includes('--append-system-prompt-file'));
    await ai.runMcp(job, connection);
    r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.equal(r.appendPrompt, null, '기본은 붙이지 않는다');
    await fs.rm(path.join(config, 'CLAUDE.md'));
    await ai.runMcp(job, { ...connection, personal: true });
    r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.equal(r.appendPrompt, null, '개인 지침 파일이 없으면 붙이지 않는다');
  } finally { await t.close(); }
});

// [hwpx-cowork] 2026-12-15 사용자 결정 '내 요청에만': Claude Code·Gemini CLI·Antigravity 실행기는 본인 요청이면 셸·코드 실행 도구도 켠다
test('셸 실행 도구: 본인 요청이면 켜고, 남의 요청·기본·끄기 환경 변수면 끈다', () => {
  assert.equal(runnerShellOn(true, {}), true);
  for (const [personal, env] of [[false, {}], [undefined, {}], ['true', {}], [true, { HWPX_COWORK_RUNNER_SHELL: '0' }], [true, { HWPX_COWORK_RUNNER_SHELL: ' 0 ' }]]) assert.equal(runnerShellOn(personal, env), false, JSON.stringify([personal, env]));
  assert.equal(runnerShellOn(true, { HWPX_COWORK_RUNNER_SHELL: '1' }), true);
  // Claude Code: --restricted 는 그대로, 명령 실행 도구는 --tools·--allowedTools 끝에(이름을 적으면 남는다 — 가짜 로컬 API 로 모델에 가는 도구 목록 확인)
  const on = claudeArgs({ mcpConfigFile: 'x', shell: true, platform: 'win32' });
  assert.ok(on.includes('--restricted'));
  assert.equal(on[on.indexOf('--tools') + 1], 'Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,Bash,PowerShell');
  assert.equal(on[on.indexOf('--allowedTools') + 1], 'mcp__hwpx,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,Bash,PowerShell');
  assert.equal(claudeShellTools('linux'), 'Bash');
  assert.deepEqual(claudeShellEnv(true, 'win32'), { CLAUDE_CODE_USE_POWERSHELL_TOOL: '1' }, 'PowerShell 도구는 이 환경 변수일 때만 생긴다');
  assert.deepEqual(claudeShellEnv(false, 'win32'), {}); assert.deepEqual(claudeShellEnv(true, 'linux'), {});
  const off = claudeArgs({ mcpConfigFile: 'x', platform: 'win32' });
  for (const name of ['Bash', 'PowerShell']) assert.ok(!off[off.indexOf('--tools') + 1].split(',').includes(name), name);
  // Gemini CLI: core 허용 목록에 run_shell_command(0.66 SHELL_TOOL_NAME — 가짜 로컬 API 로 확인)
  assert.equal(GEMINI_SHELL_TOOL, 'run_shell_command');
  assert.ok(geminiCliSettings('hwpx', 'b.js', { shell: true }).tools.core.includes(GEMINI_SHELL_TOOL));
  assert.ok(!geminiCliSettings('hwpx', 'b.js').tools.core.includes(GEMINI_SHELL_TOOL));
});

test('Claude Code 실행: 본인 요청이면 셸 도구·안내, 남의 요청이면 지금처럼 없음', async () => {
  const t = await temp('hwpx-claude-test-');
  try {
    const receipt = path.join(t.base, 'receipt.json');
    const launch = await fakeClaude(t.base, { mode: 'inspect', receipt });
    const ai = new ClaudeCodeProposer({}, { tempRoot: t.base, env: { ...process.env, HWPX_COWORK_RUNNER_SHELL: '' }, resolveCommand: async () => launch });
    await ai.runMcp(job, { ...connection, personal: true });
    let r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    const tools = r.args[r.args.indexOf('--tools') + 1].split(',');
    assert.ok(tools.includes('Bash'), 'Bash'); assert.ok(r.args.includes('--restricted'));
    assert.match(r.prompt, /요청자 본인의 요청이라 명령·코드 실행 도구/); assert.match(r.prompt, /경계: 명령은 이 PC 에서 사용자 권한으로/);
    assert.equal(r.env.CLAUDE_CODE_USE_POWERSHELL_TOOL, process.platform === 'win32' ? '1' : undefined);
    await ai.runMcp(job, { ...connection, personal: false });
    r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.equal(r.args[r.args.indexOf('--tools') + 1], 'Read,Write,Edit,Glob,Grep,WebSearch,WebFetch', '남의 요청은 지금과 같다');
    assert.match(r.prompt, /명령·코드 실행 도구\(Bash·PowerShell·Python\)가 없습니다/); assert.equal(r.env.CLAUDE_CODE_USE_POWERSHELL_TOOL, undefined);
    const offAi = new ClaudeCodeProposer({}, { tempRoot: t.base, env: { ...process.env, HWPX_COWORK_RUNNER_SHELL: '0' }, resolveCommand: async () => launch });
    await offAi.runMcp(job, { ...connection, personal: true });
    r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.ok(!r.args[r.args.indexOf('--tools') + 1].split(',').includes('Bash'), 'HWPX_COWORK_RUNNER_SHELL=0 이면 본인 요청도 끈다');
  } finally { await t.close(); }
});

test('Codex 실행: 지침 파일 끝에 본인·남의 요청 안내가 붙는다', async () => {
  const t = await temp('hwpx-codex-test-');
  try {
    const receipt = path.join(t.base, 'receipt.json');
    const launch = await fakeCodex(t.base, { mode: 'inspect', receipt });
    const ai = new CodexProposer({}, { tempRoot: t.base, env: { ...process.env }, resolveCommand: async () => launch });
    await ai.runMcp(job, { ...connection, personal: true });
    let r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.ok(r.instructions.endsWith(codexPersonalNote(true)));
    await ai.runMcp(job, { ...connection, personal: false });
    r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.ok(r.instructions.endsWith(codexPersonalNote(false)));
    await ai.runMcp(job, connection);
    r = JSON.parse(await fs.readFile(receipt, 'utf8'));
    assert.ok(r.instructions.endsWith(codexPersonalNote(false)), '기본은 남의 요청처럼');
  } finally { await t.close(); }
});

test('실행기 주인 확인: /api/me 이름과 요청자가 같을 때만 본인 요청, 한 번만 묻고 실패면 아니다', async () => {
  let calls = 0;
  const fetchImpl = async (url, init) => {
    calls++;
    assert.equal(new URL(url).pathname, '/api/me'); assert.equal(init.headers.Authorization, 'Bearer tok');
    return new Response(JSON.stringify({ name: '홍길동', role: 'user' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const worker = createApiWorker({ url: 'http://localhost:1/mcp', token: 'tok', ai: { runMcp: async () => ({}) }, fetchImpl });
  assert.equal(await worker.isPersonal('홍길동'), true);
  assert.equal(await worker.isPersonal('관리자'), false);
  assert.equal(await worker.isPersonal(undefined), false);
  assert.equal(calls, 1, '이름은 한 번만 묻는다');
  const broken = createApiWorker({ url: 'http://localhost:1/mcp', token: 'tok', ai: { runMcp: async () => ({}) }, fetchImpl: async () => { throw new Error('down'); } });
  assert.equal(await broken.isPersonal('홍길동'), false, '이름을 모르면 개인 지침을 쓰지 않는다');
  const denied = createApiWorker({ url: 'http://localhost:1/mcp', token: 'tok', ai: { runMcp: async () => ({}) }, fetchImpl: async () => new Response('{}', { status: 401 }) });
  assert.equal(await denied.isPersonal('홍길동'), false);
});
