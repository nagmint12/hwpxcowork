import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { GoogleCliProposer, GEMINI_WEB_TOOLS, GOOGLE_CLI_EFFORTS, antigravityEffortArg, listAntigravityModels, parseGoogleCliStream, resolveGoogleCli, geminiLogin } from '../server/google-cli-ai.js';
import { createApiWorker } from '../server/worker.js';
import { parseWorkerArgs, createWorkerAi, workerAgentName } from '../scripts/ai-worker.mjs';
import { main as setupAgent } from '../scripts/setup-agent.mjs';


test('Windows npm Gemini는 package.json의 bin 경로를 읽어 최신 bundle과 이전 dist 설치를 모두 찾는다', { skip: process.platform !== 'win32' }, async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-google-test-'));
  try {
    const packageDir = path.join(base, 'node_modules', '@google', 'gemini-cli');
    const shim = path.join(base, 'gemini.cmd');
    await fs.mkdir(path.join(packageDir, 'bundle'), { recursive: true });
    await fs.writeFile(shim, '@echo off');
    const bundle = path.join(packageDir, 'bundle', 'gemini.js'); await fs.writeFile(bundle, '');
    await fs.writeFile(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@google/gemini-cli', bin: { gemini: 'bundle/gemini.js' } }));
    assert.deepEqual(await resolveGoogleCli('gemini-cli', shim, {}), { file: process.execPath, args: [bundle] });
    const legacy = path.join(packageDir, 'dist', 'index.js'); await fs.mkdir(path.dirname(legacy)); await fs.writeFile(legacy, '');
    await fs.writeFile(path.join(packageDir, 'package.json'), JSON.stringify({ name: '@google/gemini-cli', bin: { gemini: '../../outside.js' } }));
    await fs.writeFile(path.join(base, 'node_modules', 'outside.js'), '');
    assert.deepEqual(await resolveGoogleCli('gemini-cli', shim, {}), { file: process.execPath, args: [legacy] }, '패키지 밖 bin은 실행하지 않고 이전 설치 경로를 사용');
  } finally {
    assert.equal(path.dirname(base), path.resolve(os.tmpdir())); assert.match(path.basename(base), /^hwpx-google-test-/);
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('Google CLI는 API 키·API 모델 환경과 구분하고 기존 gemini API를 유지한다', () => {
  const env = { HWPX_COWORK_TOKEN: 't', HWPX_COWORK_AI_MODEL: 'api-model', GEMINI_API_KEY: 'api-secret' };
  for (const provider of ['gemini-cli', 'antigravity']) {
    const parsed = parseWorkerArgs(['--provider', provider, '--cli-command', 'custom.exe'], env);
    assert.equal(parsed.model, undefined); assert.equal(parsed.key, undefined); assert.equal(parsed.command, 'custom.exe');
    assert.ok(createWorkerAi(parsed, env) instanceof GoogleCliProposer);
    assert.match(workerAgentName(parsed), /CLI/);
    assert.throws(() => parseWorkerArgs(['--provider', provider, '--gateway', 'baze'], env), /API/);
  }
  const api = parseWorkerArgs(['--provider', 'gemini'], env);
  assert.equal(api.key, 'api-secret'); assert.equal(api.model, 'api-model');
  assert.throws(() => parseWorkerArgs(['--provider', 'codex', '--cli-command', 'custom.exe'], env), /cli-command/);
});

// 2026-12-03: MCP 는 v3 하나 — Google CLI 의 MCP 없는 JSON 결과 길(run·parseGoogleCliResult — 실행기가 결과 JSON 을 propose_* 로 저장)은 지웠다.
// 그 길의 '결과 JSON 검사' 시험은 함께 지우고, 프로세스 경계(stdin·환경 정리·임시 폴더·실패·취소·시간 초과) 시험은 MCP v3 직접 실행(runMcp)으로 옮겼다.
const job = { type: 'request', docId: 'doc1', requestId: 7, attempt: 1, surface: 'v3' };
const brief = { surface: 'v3', doc_id: job.docId, request_id: job.requestId, attempt: job.attempt, status: 'working', kind: 'review', instruction: '표현 확인',
  target: { ref: 's0/p1', whole: true }, context: '<document_context>\n[s0/p1] 검토할 문장입니다.\n</document_context>' };
const connection = { url: 'http://127.0.0.1:8787/mcp', token: 'bridge-token', session: 'sess1', brief };

async function fixture(provider, mode = 'ok') {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-google-test-'));
  const script = path.join(base, 'fake-cli.mjs'); const receipt = path.join(base, 'receipt.json');
  await fs.writeFile(script, `
    import fs from 'node:fs';
    const args = process.argv.slice(2);
    if (args.includes('--help')) { console.log('--prompt --output-format --input-format --extensions --allowed-mcp-server-names --disable-slash-commands --mode --settings --approval-mode'); process.exit(0); }
    let input=''; for await(const chunk of process.stdin) input += chunk;
    const settings = args.includes('--settings') ? args[args.indexOf('--settings')+1] : process.cwd() + '/.gemini/settings.json';
    fs.writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({args,input,env:process.env,cwd:process.cwd(),pid:process.pid,settings:JSON.parse(fs.readFileSync(settings,'utf8'))}));
    if (${JSON.stringify(mode)} === 'slow') await new Promise(r=>setTimeout(r,20000));
    if (${JSON.stringify(mode)} === 'fail') {console.error('private-secret');process.exit(1);}
    console.log(JSON.stringify(${JSON.stringify(provider)} === 'antigravity' ? {event:'result',result:{status:'SUCCESS',response:'done',usage:{input_tokens:3,output_tokens:1}}} : {type:'result',stats:{input_tokens:3,output_tokens:1}}));
  `);
  return { base, receipt, dependencies: { tempRoot: base, env: { ...process.env, HWPX_COWORK_TOKEN: 'private-secret', GEMINI_API_KEY: 'api-secret', NODE_OPTIONS: '--trace-warnings' }, resolveCommand: async () => ({ file: process.execPath, args: [script] }) },
    async cleanup() { assert.equal(path.dirname(base), path.resolve(os.tmpdir())); assert.match(path.basename(base), /^hwpx-google-test-/); await fs.rm(base, { recursive: true, force: true }); } };
}

test('두 CLI는 요청 내용을 stdin으로 전송하고 API 키·바깥 토큰을 차단하며(브리지 토큰만 환경 변수로) 임시 작업공간을 정리한다', async () => {
  for (const provider of ['gemini-cli', 'antigravity']) {
    const f = await fixture(provider);
    try {
      const ai = new GoogleCliProposer({ provider }, f.dependencies);
      const check = await ai.check(); assert.equal(check.ready, true); assert.equal(check.loginVerified, false);
      await assert.rejects(fs.stat(f.receipt), { code: 'ENOENT' }, '준비 점검은 작업 CLI 를 띄우지 않는다');
      assert.equal(typeof ai.run, 'undefined', 'MCP 없는 JSON 결과 길은 없다 — MCP v3 직접 처리만');
      const result = await ai.runMcp(job, connection); assert.equal(result.directMcp, true); assert.equal(result.execution, 'tool-agent');
      const saved = JSON.parse(await fs.readFile(f.receipt, 'utf8'));
      assert.ok(saved.input.includes(brief.instruction) && saved.input.includes('검토할 문장입니다.'), '지시·본문 문맥은 stdin 으로');
      assert.ok(!saved.args.join(' ').includes(brief.instruction), '명령줄에 지시 없음');
      for (const key of ['GEMINI_API_KEY', 'NODE_OPTIONS']) assert.equal(saved.env[key], undefined, key);
      assert.equal(saved.env.HWPX_COWORK_TOKEN, connection.token, '바깥 환경의 토큰이 아니라 이 요청의 브리지 토큰만');
      if (provider === 'antigravity') {
        assert.ok(saved.settings.permissions.deny.includes('command(*)')); assert.equal(JSON.parse(saved.input).event, 'user');
        // 2026-12-09(사용자 결정): 웹 읽기·내려받기 허용, 셸·브라우저 조작(execute_url)은 그대로 막음
        for (const rule of ['read_url(*)', 'download_url(*)']) { assert.ok(saved.settings.permissions.allow.includes(rule), rule); assert.ok(!saved.settings.permissions.deny.includes(rule), rule); }
        assert.ok(saved.settings.permissions.deny.includes('execute_url(*)'));
      }
      else {
        assert.deepEqual(saved.settings.mcp.allowed, ['hwpx']); assert.match(saved.settings.mcpServers.hwpx.args[0], /codex-mcp\.js$/);
        // 2026-12-09: 웹 도구(google_web_search·web_fetch)는 켜고 셸은 없다. 배정된 MCP 도구 꼴도 core 에(없으면 core 허용 목록이 MCP 도구를 거절 — 실제 Gemini CLI 0.66 확인)
        assert.ok(!saved.settings.tools.core.some((t) => /shell|command/i.test(t)), '셸 도구 없음');
        for (const name of [...GEMINI_WEB_TOOLS, 'mcp_hwpx_*']) assert.ok(saved.settings.tools.core.includes(name), name);
        assert.deepEqual(GEMINI_WEB_TOOLS, ['google_web_search', 'web_fetch']);
        // 0.66 의 훅 끄기는 hooksConfig.enabled — hooks 는 사건별 배열이라 {enabled:false} 는 설정 오류(2026-12-09 실제 실행 stderr 'hooks.enabled Expected array')
        assert.equal(saved.settings.hooksConfig?.enabled, false); assert.equal(saved.settings.hooks, undefined);
        // 설정은 작업 폴더 설정 + 그 폴더만 신뢰(시스템 설정 경로는 0.66 이 관리자 소유가 아니면 버린다)
        assert.equal(saved.env.GEMINI_CLI_TRUST_WORKSPACE, 'true'); assert.equal(saved.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH, undefined);
      }
      await assert.rejects(fs.stat(saved.cwd), { code: 'ENOENT' });
      // 배정과 다른 요청 내용·v3 가 아닌 작업은 띄우기 전에 거절
      for (const bad of [null, { ...brief, attempt: 2 }, { ...brief, surface: 'v2' }, { ...brief, instruction_hidden: true }])
        await assert.rejects(ai.runMcp(job, { ...connection, brief: bad }), { code: 'GOOGLE_CLI_INPUT_INVALID' }, JSON.stringify(bad));
      await assert.rejects(ai.runMcp({ ...job, surface: 'v2' }, connection), { code: 'MCP_SCOPE' });
    } finally { await f.cleanup(); }
  }
});

test('CLI 실패·취소·시간 초과는 결과를 저장하지 않고 자식 프로세스를 종료한다', async () => {
  for (const mode of ['fail', 'abort', 'timeout']) {
    const f = await fixture('gemini-cli', mode === 'fail' ? 'fail' : 'slow');
    try {
      const controller = new AbortController();
      const ai = new GoogleCliProposer({ timeoutMs: mode === 'timeout' ? 1000 : 10000 }, f.dependencies);
      const running = ai.runMcp(job, { ...connection, signal: controller.signal });
      const rejected = assert.rejects(running, (e) => e.code === (mode === 'fail' ? 'GOOGLE_CLI_FAILED' : mode === 'abort' ? 'ABORTED' : 'GOOGLE_CLI_TIMEOUT') && !e.message.includes('private-secret'));
      let saved;
      for (let i = 0; i < 200; i++) { try { saved = JSON.parse(await fs.readFile(f.receipt, 'utf8')); break; } catch { await new Promise(r => setTimeout(r, 10)); } }
      assert.ok(saved);
      if (mode === 'abort') controller.abort();
      await rejected;
      assert.throws(() => process.kill(saved.pid, 0));
      await assert.rejects(fs.stat(saved.cwd), { code: 'ENOENT' });
    } finally { await f.cleanup(); }
  }
  await assert.rejects(resolveGoogleCli('antigravity', path.join(os.tmpdir(), 'missing-agy-never.exe')), { code: 'GOOGLE_CLI_NOT_FOUND' });
});

test('Antigravity(agy -p)·Gemini CLI: --effort · --mcp v3 · agy models 목록 · runMcp 격리 실행 + 개인 지침 · setup-agent 다중 클라이언트', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-google-mcp-'));
  try {
    // 1) --effort 및 --mcp 파싱 + officeCapable 동등성 (Codex·Claude Code·Gemini CLI·Antigravity·OpenAI/Claude/Gemini API v3)
    const env = { HWPX_COWORK_TOKEN: 't', OPENAI_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', GEMINI_API_KEY: 'k' };
    for (const provider of ['gemini-cli', 'antigravity']) {
      const opts = parseWorkerArgs(['--provider', provider, '--effort', 'xhigh', '--mcp', '3'], env);
      assert.equal(opts.effort, 'xhigh'); assert.equal(opts.mcp, '3');
      const ai = createWorkerAi(opts, env);
      assert.equal(ai.mcpSurface, 'v3');
      assert.equal(createApiWorker({ url: 'http://127.0.0.1:8787/mcp', token: 't', ai }).officeCapable, true, `${provider}: v3 officeCapable`);
      assert.deepEqual(ai.runSettings, { model: null, effort: 'xhigh' });
      ai.setRunSettings({ model: 'gemini-4-neon-xhigh', effort: 'high' });
      assert.deepEqual(ai.runSettings, { model: 'gemini-4-neon-xhigh', effort: 'high' });
      assert.throws(() => parseWorkerArgs(['--provider', provider, '--effort', 'bogus'], env), /--effort/);
    }
    for (const provider of ['openai', 'anthropic', 'gemini']) {
      const opts = parseWorkerArgs(['--provider', provider, '--model', 'm', '--effort', 'high', '--max-tokens', '64000', '--mcp', '3'], env);
      assert.equal(opts.effort, 'high'); assert.equal(opts.maxTokens, 64000);
      const ai = createWorkerAi(opts, env);
      assert.equal(ai.mcpSurface, 'v3');
      assert.equal(createApiWorker({ url: 'http://127.0.0.1:8787/mcp', token: 't', ai }).officeCapable, true, `${provider} API: v3 officeCapable`);
    }
    assert.deepEqual(GOOGLE_CLI_EFFORTS, ['low', 'medium', 'high', 'xhigh', 'max']);

    // 2) agy models 목록 조회 (과금 없음) + parseGoogleCliStream + antigravityEffortArg
    const modelsScript = path.join(base, 'fake-agy-models.mjs');
    await fs.writeFile(modelsScript, `console.log('gemini-4-neon-xhigh\\tGemini 4 Neon (XHigh)\\nclaude-opus-5-5-high\\tClaude Opus 5.5 (High)\\ngemini-pro-orchestrator\\tOrchestrator (Carbon)\\n');`);
    const models = await listAntigravityModels({ resolveCommand: async () => ({ file: process.execPath, args: [modelsScript] }) });
    assert.deepEqual(models, [
      { id: 'gemini-4-neon-xhigh', label: 'Gemini 4 Neon (XHigh)', efforts: ['xhigh'], defaultEffort: 'xhigh' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High)', efforts: ['high'], defaultEffort: 'high' },
      { id: 'gemini-pro-orchestrator', label: 'Orchestrator (Carbon)' },
    ]);
    assert.equal(antigravityEffortArg('gemini-4-neon-xhigh', 'xhigh'), 'xhigh');
    assert.equal(antigravityEffortArg('gemini-4-neon-xhigh', 'high'), null);
    assert.equal(antigravityEffortArg('gemini-pro-orchestrator', 'high'), null);
    assert.equal(antigravityEffortArg('', 'high'), 'high');
    const agyStream = parseGoogleCliStream(
      JSON.stringify({ event: 'init', init: { model: 'gemini-4-neon-xhigh', permission_mode: 'request-review' } }) + '\n'
      + JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'edit' } }) + '\n'
      + JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'edit' } }) + '\n'
      + JSON.stringify({ event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: '완료' } }) + '\n'
      + JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '완료', usage: { input_tokens: 120, output_tokens: 40, thinking_tokens: 30, cache_read_tokens: 50 } } }),
      'antigravity',
    );
    assert.equal(agyStream.model, 'gemini-4-neon-xhigh');
    assert.deepEqual(agyStream.usage, { input: 120, output: 70, cacheRead: 50, modelCalls: 1, toolCalls: 1 });
    const gemStream = parseGoogleCliStream(
      JSON.stringify({ type: 'init', model: 'gemini-3.5-pro' }) + '\n'
      + JSON.stringify({ type: 'tool_use', name: 'edit' }) + '\n'
      + JSON.stringify({ type: 'message', role: 'assistant', content: '완료' }) + '\n'
      + JSON.stringify({ type: 'result', stats: { input_tokens: 90, output_tokens: 25, cached: 15, tool_calls: 1 } }),
      'gemini-cli',
    );
    assert.equal(gemStream.model, 'gemini-3.5-pro');
    assert.deepEqual(gemStream.usage, { input: 90, output: 25, cacheRead: 15, modelCalls: 1, toolCalls: 1 });

    // 3) runMcp 격리 검증: Antigravity(.agents/mcp_config.json + AGENTS.md + -p + --effort + strict settings) 및 Gemini CLI(GEMINI.md + 작업 폴더 .gemini/settings.json — 2026-12-09)
    const home = path.join(base, 'home');
    await fs.mkdir(path.join(home, '.gemini'), { recursive: true });
    await fs.writeFile(path.join(home, '.gemini', 'GEMINI.md'), '개인 지침: 간결하게 쓰세요.');
    for (const provider of ['antigravity', 'gemini-cli']) {
      const receipt = path.join(base, `mcp-${provider}.json`);
      const script = path.join(base, `fake-mcp-${provider}.mjs`);
      await fs.writeFile(script, `
        import fs from 'node:fs'; import path from 'node:path';
        const args = process.argv.slice(2);
        if (args.includes('--help')) { console.log('-p --print --prompt --input-format --output-format --disable-slash-commands --mode --settings --effort --extensions --allowed-mcp-server-names --approval-mode'); process.exit(0); }
        let input = ''; for await (const c of process.stdin) input += c;
        const cwd = process.cwd();
        const agyMcp = fs.existsSync(path.join(cwd, '.agents', 'mcp_config.json')) ? JSON.parse(fs.readFileSync(path.join(cwd, '.agents', 'mcp_config.json'), 'utf8')) : null;
        const agentsMd = fs.existsSync(path.join(cwd, 'AGENTS.md')) ? fs.readFileSync(path.join(cwd, 'AGENTS.md'), 'utf8') : null;
        const geminiMd = fs.existsSync(path.join(cwd, 'GEMINI.md')) ? fs.readFileSync(path.join(cwd, 'GEMINI.md'), 'utf8') : null;
        const settingsPath = args.includes('--settings') ? args[args.indexOf('--settings') + 1] : path.join(cwd, '.gemini', 'settings.json');
        const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        fs.writeFileSync(${JSON.stringify(receipt)}, JSON.stringify({ args, input, agyMcp, agentsMd, geminiMd, settings, hasTokenEnv: Boolean(process.env.HWPX_COWORK_TOKEN), job: JSON.parse(process.env.HWPX_CODEX_JOB || '{}') }));
        if (${JSON.stringify(provider)} === 'antigravity') console.log(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', model: 'gemini-4-neon-xhigh', response: 'done', usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 200 } } }));
        else console.log(JSON.stringify({ type: 'result', stats: { input_tokens: 10, output_tokens: 5 } }));
      `);
      const ai = new GoogleCliProposer(
        { provider, model: 'gemini-4-neon-high', effort: 'high', mcp: 'v3' },
        { tempRoot: base, env: { ...process.env, HOME: home, USERPROFILE: home }, resolveCommand: async () => ({ file: process.execPath, args: [script] }) },
      );
      const brief = { surface: 'v3', doc_id: 'doc1', request_id: 7, attempt: 1, instruction: '요약해 줘', map: '지도', context: '<document_context>\n본문\n</document_context>', todo: 'edit' };
      const res = await ai.runMcp({ type: 'request', docId: 'doc1', requestId: 7, attempt: 1, surface: 'v3' },
        { url: 'http://127.0.0.1:8787/mcp', token: 'secret-tok', session: 'sess1', brief, personal: true });
      assert.equal(res.directMcp, true);
      assert.deepEqual([res.usage.input, res.usage.output, res.usage.cacheRead ?? 0], provider === 'antigravity' ? [210, 5, 200] : [10, 5, 0], 'agy 의 입력은 캐시를 뺀 값이라 더해서 적는다');
      const saved = JSON.parse(await fs.readFile(receipt, 'utf8'));
      assert.equal(saved.hasTokenEnv, true, '토큰은 브리지용 환경 변수로만 전달');
      assert.ok(!saved.args.join(' ').includes('secret-tok'), '명령줄에 토큰 없음');
      assert.ok(!JSON.stringify(saved.settings).includes('secret-tok'), '설정 파일에 토큰 없음');
      assert.equal(saved.job.job.surface, 'v3');
      if (provider === 'antigravity') {
        assert.ok(!saved.args.includes('-p'), '--input-format stream-json 에는 -p 를 함께 넘기지 않는다');
        assert.ok(saved.args.includes('--input-format') && saved.args.includes('--effort') && saved.args.includes('high'));
        assert.equal(saved.settings.toolPermission, 'request-review');
        assert.ok(saved.agyMcp?.mcpServers?.hwpx?.args?.[0]?.endsWith('codex-mcp.js'));
        assert.ok(saved.settings.permissions.allow.includes('mcp(hwpx/*)'));
        // 2026-12-15 사용자 결정 '내 요청에만': 본인 요청(personal: true)이면 셸(command)도 허용, 브라우저 조작(execute_url)은 그대로 막음
        assert.ok(saved.settings.permissions.allow.includes('command(*)')); assert.ok(!saved.settings.permissions.deny.includes('command(*)'));
        assert.ok(saved.settings.permissions.deny.includes('execute_url(*)'));
        assert.match(saved.agentsMd, /개인 지침: 간결하게 쓰세요/);
      } else {
        assert.ok(saved.args.includes('--approval-mode') && saved.args.includes('yolo'));
        assert.ok(saved.settings.mcpServers?.hwpx?.args?.[0]?.endsWith('codex-mcp.js'));
        assert.deepEqual(saved.settings.mcp.allowed, ['hwpx']);
        assert.match(saved.geminiMd, /개인 지침: 간결하게 쓰세요/);
        assert.ok(saved.settings.tools.core.includes('run_shell_command'), '본인 요청이면 셸 도구도 core 에(2026-12-15)');
      }
      assert.match(saved.input, /요청자 본인의 요청이라 명령·코드 실행 도구\(셸 명령\)/);
    }

    // 4) setup-agent --client all: Claude·Codex·Gemini·Antigravity 작업 공간 설정 동시 생성
    const ws = path.join(base, 'ws');
    const origLog = console.log; console.log = () => {};
    try {
      const code = await setupAgent(['--dir', ws, '--url', 'http://127.0.0.1:9/mcp', '--client', 'all', '--no-claude', '--no-server', '--no-registry'], { ...process.env, HWPX_COWORK_TOKEN: '' });
      assert.equal(code, 0);
    } finally { console.log = origLog; }
    assert.ok(JSON.parse(await fs.readFile(path.join(ws, '.mcp.json'), 'utf8')).mcpServers.hwpx);
    assert.ok(JSON.parse(await fs.readFile(path.join(ws, '.agents', 'mcp_config.json'), 'utf8')).mcpServers.hwpx);
    assert.ok(JSON.parse(await fs.readFile(path.join(ws, '.gemini', 'settings.json'), 'utf8')).mcpServers.hwpx);
    assert.match(await fs.readFile(path.join(ws, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.hwpx\]/);
    assert.ok((await fs.readFile(path.join(ws, 'AGENTS.md'), 'utf8')).length > 100);
    assert.ok((await fs.readFile(path.join(ws, 'GEMINI.md'), 'utf8')).length > 100);
  } finally {
    assert.equal(path.dirname(base), path.resolve(os.tmpdir()));
    await fs.rm(base, { recursive: true, force: true });
  }
});

test('로그인 상태(2026-12-31): Gemini CLI 는 로그인 파일이 있는지, Antigravity 는 login --status 의 끝 코드 — 모르면 null, ready 는 바꾸지 않는다', async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-google-login-'));
  try {
    const dir = path.join(base, '.gemini'); const env = { USERPROFILE: base, HOME: base }; const settings = (v) => fs.writeFile(path.join(dir, 'settings.json'), JSON.stringify(v));
    assert.equal(await geminiLogin(env), false, '처음 쓰는 PC'); await fs.mkdir(dir); await settings({ security: { auth: { selectedType: 'oauth-personal' } } }); assert.equal(await geminiLogin(env), false, '방식만 고르고 로그인하지 않음');
    await fs.writeFile(path.join(dir, 'oauth_creds.json'), 'x'); assert.equal(await geminiLogin(env), true); await settings({ security: { auth: { selectedType: 'vertex-ai' } } }); assert.equal(await geminiLogin(env), null, '다른 인증');
    assert.equal(await geminiLogin({ ...env, GEMINI_FORCE_ENCRYPTED_FILE_STORAGE: 'true' }), null);
    const script = path.join(base, 'agy.mjs');
    for (const [code, login] of [[0, true], [1, false], [2, null], [null, null]]) {   // null = login 명령이 없는 옛 판
      await fs.writeFile(script, `const a = process.argv.slice(2); if (a.includes('--help')) { console.log('--input-format --output-format --disable-slash-commands --mode --settings\\nAvailable subcommands:\\n${code === null ? '' : '  login           Sign in to your account'}'); process.exit(0); } if (a.join(' ') === 'login --status') process.exit(${code}); process.exit(9);`);
      const s = await new GoogleCliProposer({ provider: 'antigravity' }, { env: { ...process.env, ...env }, resolveCommand: async () => ({ file: process.execPath, args: [script] }) }).check();
      assert.deepEqual([s.ready, s.login], [true, login], `끝 코드 ${code}`);
    }
  } finally { await fs.rm(base, { recursive: true, force: true }); }
});
