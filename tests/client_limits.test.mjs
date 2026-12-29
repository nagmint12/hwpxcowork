// 목적: AI 클라이언트(실행기 CLI·브리지)가 스스로 거는 한도에 서버·실행기가 맞추는 값(server/client-limits.js — 2026-12-28)이 실제로 나가는지 본다.
//   ① 도구 목록의 _meta['anthropic/maxResultSizeChars'] = 서버 응답 한도(관리 화면 'AI 응답 크기') — Claude Code 가 50,000자 넘는 결과를 파일로 돌리지 않게
//   ② 도구 호출을 기다리는 시간: 서버가 진행 알림을 보내면 알림이 이어지는 동안(무응답 5분·모두 30분까지), 모르는 서버면 10분 — 브리지·API 실행기·서버 AI 가 같다 · 시간 초과면 '서버가 꺼졌다'가 아니라 무엇을 얼마나 기다렸는지와 먼저 확인할 길을 적은 오류
//   ③ CLI 쪽 도구 시간(Codex tool_timeout_sec · Gemini CLI timeout)은 브리지보다 길게 ④ Claude Code 자동 요약 창(CLAUDE_CODE_AUTO_COMPACT_WINDOW)
// 잰 값: artifacts/runner-limits-20261228/REPORT.md · 실행: node scripts/test-run.mjs tests/client_limits.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { startServer } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RESULT_SIZE_META, CLAUDE_RESULT_INLINE_CHARS, CLAUDE_RESULT_MAX_CHARS, resultSizeMeta, TOOL_CALL_TIMEOUT_MS, TOOL_IDLE_TIMEOUT_MS, TOOL_TOTAL_TIMEOUT_MS, TOOL_PROGRESS_EVERY_MS, CLI_TOOL_TIMEOUT_SEC, CLAUDE_AUTO_COMPACT_WINDOW, toolCallOptions } from '../server/client-limits.js';
import { startToolProgress } from '../server/tool-progress.js';
import { createMcpServer } from '../server/mcp.js';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { createBridge, DEFAULT_TIMING } from '../server/bridge.js';
import { claudeEnvironment } from '../server/claude-cli-ai.js';
import { codexExecArgs } from '../server/codex-ai.js';
import { geminiCliSettings } from '../server/google-cli-ai.js';
import { WORKER_PACKAGE_FILES } from '../server/worker-package.js';

test('결과 문턱 값: 서버 한도를 그대로, 50,000자 아래·500,000자 위는 Claude Code 가 받는 끝값으로', () => {
  assert.deepEqual(resultSizeMeta(100_000), { [RESULT_SIZE_META]: 100_000 });
  assert.deepEqual(resultSizeMeta(300_000), { [RESULT_SIZE_META]: 300_000 });
  assert.equal(resultSizeMeta(5000)[RESULT_SIZE_META], CLAUDE_RESULT_INLINE_CHARS);
  assert.equal(resultSizeMeta(1_000_000)[RESULT_SIZE_META], CLAUDE_RESULT_MAX_CHARS);
  assert.equal(resultSizeMeta(undefined)[RESULT_SIZE_META], CLAUDE_RESULT_INLINE_CHARS);
  assert.equal(RESULT_SIZE_META, 'anthropic/maxResultSizeChars');
  assert.deepEqual([CLAUDE_RESULT_INLINE_CHARS, CLAUDE_RESULT_MAX_CHARS], [50_000, 500_000]);
});

test('임시 서버: 모든 도구가 결과 문턱 = 서버 응답 한도를 알린다(기본 10만 · 관리자가 바꾸면 새 연결부터 그 값) · 다른 _meta 는 그대로', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off', config: { office: { enabled: true } } });
  const open = [];
  try {
    for (const tools of ['core', null]) {
      const m = await connectV3(srv, 'a', { tools }); open.push(m);
      const list = await m.tools();
      assert.ok(list.length >= 5, `도구 ${list.length}개`);
      for (const t of list) assert.equal(t._meta?.[RESULT_SIZE_META], 100_000, `${tools || 'all'} ${t.name}`);
      const save = list.find((t) => t.name === 'save_result_file');
      if (save) assert.deepEqual(save._meta['openai/fileParams'], ['file']);
    }
    const A = srv.api('admin');
    const now = await A('/api/admin/limits');
    await A('/api/admin/limits', { method: 'PATCH', body: { limits: { mcpResponseChars: 300_000 }, revision: now.revision } });
    const m2 = await connectV3(srv, 'a', { tools: 'core' }); open.push(m2);
    for (const t of await m2.tools()) assert.equal(t._meta?.[RESULT_SIZE_META], 300_000, t.name);
    await A('/api/admin/limits', { method: 'PATCH', body: { limits: { mcpResponseChars: 1_000_000 }, revision: (await A('/api/admin/limits')).revision } });
    const m3 = await connectV3(srv, 'a', { tools: 'core' }); open.push(m3);
    assert.equal((await m3.tools())[0]._meta[RESULT_SIZE_META], 500_000, '서버 한도가 더 커도 Claude Code 상한까지만');
    // office(DOCX) 연결도 같은 값을 알린다
    const client = new Client({ name: 'hwpx-test', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp/docx?agent=Claude`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    open.push({ close: () => client.close().catch(() => {}) });
    const office = (await client.listTools()).tools;
    assert.ok(office.some((t) => t.name === 'read'));
    for (const t of office) assert.equal(t._meta?.[RESULT_SIZE_META], 500_000, `docx ${t.name}`);
  } finally { for (const m of open) await m.close(); await srv.stop(); }
});

// 가짜 hwpx 서버(무상태 Streamable HTTP MCP): slow = ms 만큼 기다렸다가 답한다
async function startSlowStub({ beatMs = 0 } = {}) {   // beatMs = 진행 알림을 보내는 서버(그 간격으로)
  const done = [];
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://stub');
    try {
      if (u.pathname === '/mcp' && req.method === 'POST') {
        const mcp = new McpServer({ name: 'stub-hwpx', version: '0.0.1' }, { instructions: '가짜 hwpx 서버' });
        mcp.registerTool('slow', { description: '기다렸다가 답한다(가짜)', inputSchema: { ms: z.number().int() } }, async ({ ms }, extra) => { const stop = beatMs ? startToolProgress(extra, 'slow', { everyMs: beatMs }) : () => {}; await new Promise((r) => setTimeout(r, ms)); stop(); done.push(ms); return { content: [{ type: 'text', text: `끝 ${ms}` }] }; });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
        res.on('close', () => { transport.close().catch(() => {}); mcp.close().catch(() => {}); });
        await mcp.connect(transport);
        return await transport.handleRequest(req, res);
      }
      req.resume();
      if (u.pathname === '/api/config') return json(res, 200, { name: 'hwpx-cowork', version: '0.5.0-stub', features: { mcp2: true, mcp3: true, ...(beatMs ? { toolProgress: 1 } : {}) } });
      if (u.pathname === '/api/me') return json(res, 200, { name: '홍길동', role: 'member' });
      return json(res, u.pathname === '/mcp' ? 405 : 404, { error: 'not_found' });
    } catch (e) { try { if (!res.headersSent) res.writeHead(500); res.end(String(e?.message || e)); } catch { /* 이미 닫힘 */ } }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { done, mcpUrl: `http://127.0.0.1:${server.address().port}/mcp`, stop: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }) };
}
async function bridged(stub, opts = {}) {
  const bridge = await createBridge({ url: stub.mcpUrl, token: 'tok-test', channel: false, log: () => {}, ...opts });
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await bridge.start(serverT);
  const client = new Client({ name: 'claude-code', version: '2.1.999-test' });
  await client.connect(clientT);
  return { client, close: async () => { await client.close().catch(() => {}); await bridge.stop(); } };
}

test('브리지: 도구 호출을 10분 기다린다 · 시간 초과 글은 무엇을 얼마나 기다렸는지와 먼저 확인할 길(서버가 꺼졌다는 말이 아니다)', { timeout: 60000 }, async () => {
  assert.equal(TOOL_CALL_TIMEOUT_MS, 600_000);
  assert.equal(DEFAULT_TIMING.callTimeoutMs, TOOL_CALL_TIMEOUT_MS);
  const stub = await startSlowStub();
  const fast = { instructionsTimeoutMs: 3000, connectTimeoutMs: 3000, listTimeoutMs: 3000 };
  try {
    // 예전 값(2분)이었다면 끊겼을 '서버는 끝까지 처리한 호출' — 여기서는 짧게 줄여 같은 일을 만든다
    const cut = await bridged(stub, { timing: { ...fast, callTimeoutMs: 1000 } });
    try {
      const r = await cut.client.callTool({ name: 'slow', arguments: { ms: 2500 } });
      const text = r.content?.[0]?.text || '';
      assert.equal(r.isError, true);
      assert.match(text, /^오류\(TOOL_TIMEOUT\): hwpx 서버가 1초 안에 slow 의 답을 주지 않았습니다/u);
      assert.match(text, /이미 반영됐을 수 있습니다/u);
      assert.match(text, /같은 호출을 바로 다시 보내지 말고 read 로 지금 상태\(쓰기였으면 view='proposals'\)를 먼저 확인/u);
      assert.doesNotMatch(text, /서버가 켜져 있는지/u, '시간 초과는 꺼진 서버 안내가 아니다');
      // 서버는 받은 호출을 끝까지 처리한다(브리지가 끊은 뒤에도) — 안내 글의 근거
      for (let i = 0; i < 40 && !stub.done.includes(2500); i++) await new Promise((r2) => setTimeout(r2, 100));
      assert.ok(stub.done.includes(2500), '끊긴 호출도 서버에서는 끝났다');
      // 시간 초과 하나가 연결을 버리지 않는다 — 바로 다음 호출은 된다
      const again = await cut.client.callTool({ name: 'slow', arguments: { ms: 10 } });
      assert.equal(again.content[0].text, '끝 10');
    } finally { await cut.close(); }
    // office 작업의 브리지는 그 문서 종류의 read 로 안내한다(view='proposals' 는 HWPX 보기)
    const office = await bridged(stub, { fileApi: 'office', timing: { ...fast, callTimeoutMs: 1000 } });
    try {
      const text = (await office.client.callTool({ name: 'slow', arguments: { ms: 2500 } })).content[0].text;
      assert.match(text, /read 로 지금 문서를 먼저 확인/u); assert.doesNotMatch(text, /proposals/u);
    } finally { await office.close(); }
    // 기본 시간이면 같은 호출이 그대로 돌아온다
    const whole = await bridged(stub, { timing: fast });
    try { assert.equal((await whole.client.callTool({ name: 'slow', arguments: { ms: 2500 } })).content[0].text, '끝 2500'); } finally { await whole.close(); }
    // 꺼진 서버는 예전 안내 그대로
    await stub.stop();
    const down = await bridged({ mcpUrl: stub.mcpUrl }, { timing: fast }).catch((e) => e);
    if (!(down instanceof Error)) { try { const r = await down.client.callTool({ name: 'slow', arguments: { ms: 1 } }); assert.match(r.content[0].text, /hwpx 서버 도구를 부르지 못했습니다/u); } finally { await down.close(); } }
  } finally { await stub.stop().catch(() => {}); }
});

test('진행 알림: 살아 있는 일은 한도보다 오래 걸려도 답을 받고, 아무 신호가 없으면 끊고, 알림이 이어져도 모두의 한도에서 멈춘다 · CLI 가 달라고 한 알림은 넘긴다', { timeout: 60000 }, async () => {
  const fast = { instructionsTimeoutMs: 3000, connectTimeoutMs: 3000, listTimeoutMs: 3000 }; const stub = await startSlowStub({ beatMs: 300 }); const mute = await startSlowStub({ beatMs: 60_000 });
  try {
    const b = await bridged(stub, { timing: { ...fast, idleTimeoutMs: 1000, totalTimeoutMs: 6000 } });
    try {
      const seen = []; const r = await b.client.callTool({ name: 'slow', arguments: { ms: 3000 } }, undefined, { timeout: 30000, onprogress: (p) => seen.push(p) });
      assert.equal(r.content[0].text, '끝 3000', '무응답 한도 1초의 세 배가 걸려도 알림이 이어지면 받는다');
      assert.ok(seen.length >= 5, `알림 ${seen.length}번`); assert.match(seen[0].message, /^slow 처리 중 · \d+초$/u); assert.deepEqual(seen.map((p) => p.progress), seen.map((_, i) => i + 1), '늘어나기만 한다');
      const long = (await b.client.callTool({ name: 'slow', arguments: { ms: 9000 } }, undefined, { timeout: 30000 })); assert.equal(long.isError, true); assert.match(long.content[0].text, /^오류\(TOOL_TIMEOUT\): hwpx 서버가 6초이 지나도|^오류\(TOOL_TIMEOUT\): hwpx 서버가 6초가 지나도/u);
    } finally { await b.close(); }
    const q = await bridged(mute, { timing: { ...fast, idleTimeoutMs: 1000, totalTimeoutMs: 60000 } });
    try { const r = await q.client.callTool({ name: 'slow', arguments: { ms: 4000 } }); assert.equal(r.isError, true); assert.match(r.content[0].text, /slow 을 처리하다가 1초 동안 아무 신호가 없었습니다/u); assert.match(r.content[0].text, /같은 호출을 바로 다시 보내지 말고/u); } finally { await q.close(); }
  } finally { await stub.stop(); await mute.stop(); }
});

test('진행 알림을 보내는 쪽: 달라고 한 호출에만, 20초마다, 끝나면 멈춘다 — 실제 HWPX 도구로', { timeout: 30000 }, async (t) => {
  assert.deepEqual([TOOL_PROGRESS_EVERY_MS, TOOL_IDLE_TIMEOUT_MS, TOOL_TOTAL_TIMEOUT_MS], [20_000, 300_000, 1_800_000]);
  // 토큰이 없거나 보낼 수 없으면 아무것도 하지 않는다
  let sent = 0; startToolProgress({ sendNotification: async () => { sent++; } }, 'x', { everyMs: 5 }); startToolProgress(undefined, 'x', { everyMs: 5 }); await new Promise((r) => setTimeout(r, 40)); assert.equal(sent, 0);
  // 받을 쪽이 없어지면 멈춘다(일은 그대로)
  let tries = 0; startToolProgress({ _meta: { progressToken: 1 }, sendNotification: async () => { tries++; throw new Error('끊김'); } }, 'x', { everyMs: 5 }); await new Promise((r) => setTimeout(r, 60)); assert.equal(tries, 1);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-progress-')); t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const service = new Service({ store: new Store(path.join(tmp, 'store')), hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: {}, verify: { pages: false } }, ai: { enabled: false } });
  let release; service.findDocuments = () => new Promise((r) => { release = () => r({ total: 0, documents: [] }); });
  const server = createMcpServer({ service, user: { name: '홍길동', role: 'admin' }, agentName: 'Claude', agentSession: 's1' }); const [a, b] = InMemoryTransport.createLinkedPair(); const client = new Client({ name: 't', version: '1' });
  await server.connect(b); await client.connect(a); t.mock.timers.enable({ apis: ['setInterval'] });
  const settle = () => new Promise((r) => setTimeout(r, 30)); const seen = [];
  try {
    const call = client.callTool({ name: 'list_documents', arguments: {} }, undefined, { timeout: 25000, onprogress: (p) => seen.push(p.progress) }); await settle();
    t.mock.timers.tick(19_000); await settle(); assert.deepEqual(seen, [], '짧은 호출에는 알림이 없다'); t.mock.timers.tick(1_000); await settle(); assert.deepEqual(seen, [1]); t.mock.timers.tick(40_000); await settle(); assert.deepEqual(seen, [1, 2, 3]);
    release(); assert.equal(JSON.parse((await call).content[0].text).total, 0); t.mock.timers.tick(60_000); await settle(); assert.deepEqual(seen, [1, 2, 3], '끝난 뒤에는 보내지 않는다');
  } finally { t.mock.timers.reset(); await client.close(); await server.close(); }
});

test('기다리는 값은 세 길이 같다 — 브리지 · API 실행기 · 서버 AI, 네 클라이언트 설정(setup-agent)', () => {
  const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const f of ['server/bridge.js', 'server/worker.js', 'server/api-service-tools.js']) { assert.match(src(f), /toolCallOptions\(/, f); assert.doesNotMatch(src(f), /callTimeoutMs: \d|timeout: 120000/, `${f}: 숫자를 따로 적지 않는다`); }
  const p = toolCallOptions({ progress: true }); assert.deepEqual([p.timeout, p.resetTimeoutOnProgress, p.maxTotalTimeout, typeof p.onprogress], [TOOL_IDLE_TIMEOUT_MS, true, TOOL_TOTAL_TIMEOUT_MS, 'function']); assert.deepEqual(toolCallOptions({}), { timeout: TOOL_CALL_TIMEOUT_MS });
  p.onprogress({ progress: 1 }); assert.doesNotThrow(() => toolCallOptions({ progress: true, onProgress() { throw new Error('x'); } }).onprogress({}));
  const setup = src('scripts/setup-agent.mjs'); assert.equal((setup.match(/CLI_TOOL_TIMEOUT_SEC/g) || []).length, 4, 'import 와 Codex·Gemini CLI·Antigravity'); assert.doesNotMatch(setup, /tool_timeout_sec = \d|timeoutSeconds: \d|timeout: 600000/);
  assert.match(src('server/index.js'), /toolProgress: 1/, '서버가 알림을 보낸다고 알린다');
});

test('CLI 쪽 도구 시간은 브리지보다 길다(브리지의 안내 글이 모델에 닿게) — Codex · Gemini CLI', () => {
  assert.ok(CLI_TOOL_TIMEOUT_SEC * 1000 > Math.max(TOOL_CALL_TIMEOUT_MS, TOOL_TOTAL_TIMEOUT_MS));
  const args = codexExecArgs({ instructionsFile: 'policy.txt' });
  assert.ok(args.includes(`mcp_servers.hwpx.tool_timeout_sec=${CLI_TOOL_TIMEOUT_SEC}`), args.filter((a) => /timeout/.test(a)).join(' '));
  assert.ok(!args.some((a) => /tool_timeout_sec=120$/.test(a)));
  assert.equal(geminiCliSettings('hwpx', 'b.js').mcpServers.hwpx.timeout, CLI_TOOL_TIMEOUT_SEC * 1000);
});

test('Claude Code 자동 요약 창: 기본은 모델 창(100만)까지 · 사용자가 정한 값(100000 이상)은 그대로 · 꼴이 아니면 기본', () => {
  const base = { PATH: 'x' };
  assert.equal(CLAUDE_AUTO_COMPACT_WINDOW, 1_000_000);
  assert.equal(claudeEnvironment(base).CLAUDE_CODE_AUTO_COMPACT_WINDOW, '1000000');
  assert.equal(claudeEnvironment({ ...base, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '500000' }).CLAUDE_CODE_AUTO_COMPACT_WINDOW, '500000');
  for (const bad of ['5000', 'abc', '', '0500000', '-1']) assert.equal(claudeEnvironment({ ...base, CLAUDE_CODE_AUTO_COMPACT_WINDOW: bad }).CLAUDE_CODE_AUTO_COMPACT_WINDOW, '1000000', bad);
  // 공식 문서의 꼴(400k·1M)도 사용자가 정한 값이다. 10만 아래는 CLI 가 받지 않는다
  for (const mine of ['400k', '1M', '700K', '250000']) assert.equal(claudeEnvironment({ ...base, CLAUDE_CODE_AUTO_COMPACT_WINDOW: mine }).CLAUDE_CODE_AUTO_COMPACT_WINDOW, mine);
  assert.equal(claudeEnvironment({ ...base, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '99k' }).CLAUDE_CODE_AUTO_COMPACT_WINDOW, '1000000');
  // 함께 두는 다른 한도는 그대로
  assert.equal(claudeEnvironment(base).MAX_MCP_OUTPUT_TOKENS, '80000');
  assert.equal(claudeEnvironment(base).CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH, '20000');
});

test('실행기 ZIP 에 한도 모듈이 들어 있다(빠지면 풀어 놓은 실행기가 시작하지 못한다)', () => {
  assert.ok(WORKER_PACKAGE_FILES.includes('server/client-limits.js'));
});
