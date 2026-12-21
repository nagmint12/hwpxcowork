// 모델 목록은 코드에 두지 않고 받아서 보인다(2026-12-21 사용자 지시 '하드코딩 목록이 아예 없도록 하고 목록을 받아서 제시').
// Claude Code = 시작 요청(initialize)의 models, Gemini CLI = ACP session/new 의 models, API = 그 키의 목록.
// 가짜 CLI(spawn)·가짜 fetch 로만 — 실제 CLI·모델·유료 API 는 부르지 않는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { listClaudeModels, ClaudeCodeProposer } from '../server/claude-cli-ai.js';
import { listGeminiCliModels, GoogleCliProposer } from '../server/google-cli-ai.js';
import { AiProposer } from '../server/ai.js';
import { fakeBrief, fakeToolContext } from './helpers/apiv3-fake.mjs';

/** 입력을 받으면 reply(입력) 의 글을 stdout 으로 내고 code 로 끝나는 가짜 프로세스 */
function fakeSpawn(reply, { code = 0 } = {}) {
  const seen = [];
  const spawn = (file, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.pid = 0; child.kill = () => {};
    child.stdin = { on() {}, end(input) {
      seen.push({ file, args, cwd: opts.cwd, env: opts.env, input: String(input || '') });
      setImmediate(() => {
        let out = '';
        try { out = reply(String(input || ''), opts); } catch (e) { child.stderr.emit('data', Buffer.from(String(e.message))); }
        if (out) child.stdout.emit('data', Buffer.from(out));
        child.emit('close', code);
      });
    } };
    return child;
  };
  return { spawn, seen };
}
const resolveFake = async () => ({ file: 'fake-cli', args: [] });
const resolveGoogleFake = async () => ({ file: 'fake-gemini', args: [] });

test('Claude Code 모델 목록 = 시작 요청(initialize)의 models — 모델을 부르지 않고, 별칭·기본·꺼진 것을 가른다', async () => {
  const { spawn, seen } = fakeSpawn((input) => {
    const req = JSON.parse(input.trim());
    assert.equal(req.type, 'control_request'); assert.equal(req.request.subtype, 'initialize');
    return [
      JSON.stringify({ type: 'system', subtype: 'hook' }),
      JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: req.request_id, response: { models: [
        { value: 'default', displayName: 'Default', resolvedModel: 'x' },
        { value: 'opus', displayName: 'Opus', resolvedModel: 'model-o-9', supportsEffort: true, supportedEffortLevels: ['low', 'high', 'ultra'] },
        { value: 'model-o-9', displayName: 'Opus 9', resolvedModel: 'model-o-9', supportsEffort: false, supportedEffortLevels: ['low'] },
        { value: 'gone', displayName: 'Gone', disabled: true },
        { value: 'bad id', displayName: 'Bad' },
        { value: 'opus', displayName: 'dup' },
      ] } } }),
    ].join('\n') + '\n';
  });
  const models = await listClaudeModels({ spawn, resolveCommand: resolveFake, env: {} });
  assert.deepEqual(models, [
    { id: 'opus', label: 'Opus (opus — 최신)', efforts: ['low', 'high'] },
    { id: 'model-o-9', label: 'Opus 9' },
  ]);
  assert.equal(seen.length, 1);
  assert.ok(seen[0].args.includes('--restricted') && seen[0].args.includes('--strict-mcp-config') && seen[0].args.includes('--no-session-persistence'), '사용자 설정·MCP·세션 기록 없이');
  assert.ok(!seen[0].input.includes('"type":"user"'), '모델에 보내는 글이 없다');
  // 답이 없거나 깨지면 빈 목록(실행기는 목록 없이도 일한다)
  assert.deepEqual(await listClaudeModels({ spawn: fakeSpawn(() => 'not json\n').spawn, resolveCommand: resolveFake, env: {} }), []);
  // 실행기(ClaudeCodeProposer)가 같은 길로 알린다
  const ai = new ClaudeCodeProposer({}, { spawn, resolveCommand: resolveFake, env: {} });
  assert.equal((await ai.listModels()).length, 2);
});

test('Gemini CLI 모델 목록 = ACP session/new 의 models — 빈 임시 폴더, MCP·훅 끔, 계정이 못 쓰면 빈 목록', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-gem-models-test-'));
  try {
    let settings = null;
    const { spawn, seen } = fakeSpawn((input, opts) => {
      const [init, session] = input.trim().split('\n').map((l) => JSON.parse(l));
      assert.equal(init.method, 'initialize'); assert.equal(session.method, 'session/new');
      assert.equal(session.params.cwd, opts.cwd); assert.deepEqual(session.params.mcpServers, []);
      settings = JSON.parse(fs.readFileSync(path.join(opts.cwd, '.gemini', 'settings.json'), 'utf8'));
      return [
        JSON.stringify({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } }),
        JSON.stringify({ jsonrpc: '2.0', id: 2, result: { sessionId: 's', models: { currentModelId: 'auto-x', availableModels: [
          { modelId: 'auto-x', name: 'Auto (X)' }, { modelId: 'model-g-pro', name: 'model-g-pro' }, { modelId: '-bad' }, { modelId: 'auto-x' },
        ] } } }),
      ].join('\n') + '\n';
    });
    const models = await listGeminiCliModels({ spawn, resolveCommand: resolveGoogleFake, env: {}, tempRoot });
    assert.deepEqual(models, [{ id: 'auto-x', label: 'Auto (X)' }, { id: 'model-g-pro' }]);
    assert.deepEqual(seen[0].args, ['--acp']);
    assert.equal(seen[0].env.GEMINI_CLI_TRUST_WORKSPACE, 'true');
    assert.deepEqual(settings.mcpServers, {}); assert.equal(settings.hooksConfig.enabled, false);
    assert.deepEqual(fs.readdirSync(tempRoot), [], '임시 폴더를 지운다');
    // 계정이 이 CLI 를 못 쓰면(session/new 오류) 빈 목록 — 오류 글은 싣지 않는다
    const refused = fakeSpawn(() => `${JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} })}\n${JSON.stringify({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'no longer supported' } })}\n`);
    assert.deepEqual(await listGeminiCliModels({ spawn: refused.spawn, resolveCommand: resolveGoogleFake, env: {}, tempRoot }), []);
    assert.deepEqual(await listGeminiCliModels({ resolveCommand: async () => { throw new Error('not found'); }, env: {}, tempRoot }), [], 'CLI 가 없으면 빈 목록');
    // 실행기(GoogleCliProposer)가 같은 길로 알린다
    const ai = new GoogleCliProposer({ provider: 'gemini-cli' }, { spawn, resolveCommand: resolveGoogleFake, env: {}, tempRoot });
    assert.equal((await ai.listModels()).length, 2);
  } finally { fs.rmSync(tempRoot, { recursive: true, force: true }); }
});

test('API: 코드 기본 모델 없음 — 모델 없이 켠 실행기는 목록만 받고, 모델을 고르기 전 요청은 AI_MODEL_REQUIRED', async () => {
  const off = new AiProposer({ ai: { provider: 'anthropic', enabled: true } }, { key: 'k-12345678' });
  assert.equal(off.enabled, false, '예전 Anthropic 기본 모델(코드에 박힌 ID)은 없다');
  assert.match(off.reason, /모델 ID/);
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url: String(url), method: init?.method || 'GET' }); return new Response(JSON.stringify({ data: [{ id: 'm-1', display_name: 'M 1' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } }); };
  const ai = new AiProposer({ ai: { provider: 'anthropic', enabled: true, mcp: 'v3' } }, { key: 'k-12345678', fetch, allowNoModel: true });
  assert.equal(ai.enabled, true);
  assert.deepEqual(await ai.listModels(), [{ id: 'm-1', label: 'M 1' }]);
  assert.equal(calls.at(-1).method, 'GET');
  await assert.rejects(ai.runV2({ brief: fakeBrief({ kind: 'review' }) }, { toolContext: fakeToolContext() }), (e) => e.code === 'AI_MODEL_REQUIRED');
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0, '모델 없이 생성 호출을 하지 않는다');
  // 웹에서 고른 모델(요청마다 setRunSettings)이 들어오면 그 모델로 부른다
  ai.setRunSettings({ model: 'm-1', effort: null });
  assert.equal(ai.runSettings.model, 'm-1');
});
