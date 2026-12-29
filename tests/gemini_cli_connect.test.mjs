// Gemini CLI 에 우리 문서 도구가 실제로 붙는가 — 설치된 CLI + 진짜 브리지 + 임시 서버 + 가짜 모델(AI 호출 없음)
// 목적: 2026-12-28 에 Gemini CLI 0.66 이 이름에 TOKEN 이 든 환경 변수를 도구 서버에 넘기지 않아 문서 도구가 0개였던 것이 되풀이되지 않게 한다
//   (그때 단위 시험은 가짜 CLI 라 CLI 와 브리지 사이에서 토큰이 빠지는 것을 보지 못했다). CLI 가 없으면 건너뛴다
// 추가: Claude 세션 50dd80e7
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { runGemini, geminiSkip } from './helpers/gemini-wire.mjs';
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { geminiCliSettings, parseGoogleCliStream } from '../server/google-cli-ai.js';
import { CLI_TOOL_TIMEOUT_SEC, GEMINI_PART_BYTES, splitTextParts } from '../server/client-limits.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docTools = (r) => (r.declared || []).filter((n) => n.startsWith('mcp_hwpx_')).map((n) => n.slice('mcp_hwpx_'.length));

test('실행기 설정: 맡은 요청의 문서 도구가 모두 붙고, 읽기 결과가 모델에 닿는다', { skip: geminiSkip, timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'off' }); t.after(() => srv.stop());
  const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx')); const session = crypto.randomUUID();
  const post = async (url, body, headers = {}) => (await fetch(srv.base + url, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) })).json();
  await post(`/api/docs/${doc.id}/requests`, { kind: 'review', target: { ref: 's0/p1' }, instruction: '시험', route: 'queue' });
  const claimed = await post('/api/agent/requests/claim', { doc_id: doc.id }, { 'X-Hwpx-Agent-Session': session });
  const job = { type: 'request', docId: doc.id, requestId: claimed.request_id, attempt: claimed.attempt, agentId: 'Gemini CLI' };
  const env = (work) => ({ HWPX_COWORK_TOKEN: srv.tokens.a, HWPX_CODEX_JOB: JSON.stringify({ job, url: `${srv.base}/mcp`, session, filesDir: work, web: false }) });
  const settings = geminiCliSettings('hwpx', path.join(ROOT, 'server/codex-mcp.js'), { shell: false, web: false });
  assert.ok(!JSON.stringify(settings).includes(srv.tokens.a), '토큰 값은 설정 파일에 적지 않는다');
  const r = await runGemini({ settings, env, call: { name: 'mcp_hwpx_read', args: { doc_id: doc.id, view: 'text' } } });
  const names = docTools(r); for (const n of ['task', 'read', 'ask', 'edit', 'finish']) assert.ok(names.includes(n), `${n} 없음 — 붙은 도구: ${names.join(', ') || '없음'} · ${r.stderr}`);
  assert.match(String(r.response), /s0\/p/, '읽은 주소가 모델에 닿는다');
  // 대조: 그 칸이 없으면 하나도 붙지 않는다(이 시험이 그 결함을 실제로 잡는지)
  const without = await runGemini({ settings: { ...settings, security: {} }, env }); assert.deepEqual(docTools(without), []);
});

test('사람이 쓰는 작업 공간(setup-agent 의 .gemini/settings.json)에서도 붙는다', { skip: geminiSkip, timeout: 120000 }, async (t) => {
  const srv = await startServer({ ai: 'off' }); t.after(() => srv.stop());
  const entry = { command: process.execPath, args: [path.join(ROOT, 'server/mcp-stdio.js'), '--v3', '--url', `${srv.base}/mcp`], env: { HWPX_COWORK_TOKEN: '$HWPX_COWORK_TOKEN' }, timeout: CLI_TOOL_TIMEOUT_SEC * 1000 };
  const r = await runGemini({ settings: { mcpServers: { hwpx: entry } }, env: { HWPX_COWORK_TOKEN: srv.tokens.a }, call: { name: 'mcp_hwpx_list_documents', args: {} } });
  const names = docTools(r); assert.ok(names.includes('read') && names.includes('edit'), `붙은 도구: ${names.join(', ') || '없음'} · ${r.stderr}`); assert.match(String(r.response), /볼 수 있는 문서가 없다/);
});

// 2026-12-29 사용자 지시 'Gemini CLI 에 남은 네 차이' — 결과 잘림 · 사용량 0 · 추론 강도 · (멈춤 규칙은 tests/worker_codex_failed.test.mjs)
test('긴 결과 나누기: 줄 끝에서 나누고 이으면 원문, 긴 한 줄은 글자 사이에서, 그림·짧은 글은 그대로', () => {
  const text = Array.from({ length: 3000 }, (_, i) => `${i}줄 가나다라마바사😀`).join('\n'); const parts = splitTextParts([{ type: 'text', text }, { type: 'image', data: 'x' }, { type: 'text', text: '짧은 글' }]);
  assert.ok(parts.length > 4); assert.equal(parts.at(-2).type, 'image'); assert.equal(parts.at(-1).text, '짧은 글'); const cut = parts.slice(0, -2).map((p) => p.text); assert.equal(cut.join('\n'), text); for (const p of cut) assert.ok(Buffer.byteLength(p) <= GEMINI_PART_BYTES);
  const one = splitTextParts([{ type: 'text', text: '가😀'.repeat(20000) }]).map((p) => p.text); assert.ok(one.length > 3 && one.every((p) => p.isWellFormed() && Buffer.byteLength(p) <= GEMINI_PART_BYTES)); assert.equal(one.join(''), '가😀'.repeat(20000));
  assert.equal(splitTextParts(undefined), undefined); assert.deepEqual(splitTextParts([{ type: 'text', text: '' }]), [{ type: 'text', text: '' }]);
});

test('실제 CLI: 우리 브리지를 거친 한글 6만 자 결과가 모두 모델에 닿고, 사용량을 읽는다', { skip: geminiSkip, timeout: 120000 }, async (t) => {
  const text = Array.from({ length: 2000 }, (_, i) => `${String(i).padStart(4, '0')} 가나다라마바사아자차카타파하 업무계획 시험 줄입니다`).join('\n');
  // 운영 서버와 같은 꼴의 가짜 서버: initialize 때 세션을 만들고 그 뒤 호출은 그 세션으로
  const sessions = new Map(); const json = (res, body) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body)); };
  const srv = http.createServer(async (req, res) => {
    if (!req.url.startsWith('/mcp')) { req.resume(); return json(res, req.url.startsWith('/api/config') ? { name: 'hwpx-cowork', version: 'stub', features: { mcp2: true, mcp3: true } } : { name: '시험', user: { name: '시험' } }); }
    const known = sessions.get(req.headers['mcp-session-id']); if (known) return known.handleRequest(req, res); if (req.method !== 'POST') { res.statusCode = 405; return res.end(); }
    const mcp = new McpServer({ name: 'stub', version: '1' }); mcp.registerTool('read', { description: 'long text' }, async () => ({ content: [{ type: 'text', text }] }));
    const id = crypto.randomUUID(); const tr = new StreamableHTTPServerTransport({ sessionIdGenerator: () => id }); sessions.set(id, tr); await mcp.connect(tr); return tr.handleRequest(req, res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => { srv.closeAllConnections(); srv.close(); });
  const entry = { command: process.execPath, args: [path.join(ROOT, 'server/mcp-stdio.js'), '--v3', '--url', `http://127.0.0.1:${srv.address().port}/mcp`], env: { HWPX_COWORK_TOKEN: '$HWPX_COWORK_TOKEN' }, timeout: 60000 };
  const r = await runGemini({ settings: { mcpServers: { hwpx: entry } }, env: { HWPX_COWORK_TOKEN: 'wire-test-token' }, call: { name: 'mcp_hwpx_read', args: {} } });
  for (const line of text.split('\n')) if (!String(r.response).includes(line)) assert.fail(`빠진 줄: ${line.slice(0, 20)} · 받은 ${String(r.response).length}자 / ${text.length}자`);
  const usage = parseGoogleCliStream(r.stdout, 'gemini-cli').usage; assert.deepEqual([usage.input, usage.output, usage.modelCalls, usage.toolCalls], [20, 10, 2, 1], JSON.stringify(usage));
});

test('실제 CLI: 고른 추론 강도가 모델 요청에 실린다(3 계열 thinkingLevel · 2.5 계열 thinkingBudget · CLI 가 모르는 새 모델)', { skip: geminiSkip, timeout: 120000 }, async () => {
  const see = async (model, effort) => { const { modelConfigs } = geminiCliSettings('hwpx', 'b.js', { model, effort }); return (await runGemini({ settings: { ...(modelConfigs ? { modelConfigs } : {}) }, model })).thinking; };
  const [low, medium, high, budget, fresh, none] = await Promise.all([see('gemini-3-pro-preview', 'low'), see('gemini-3-pro-preview', 'medium'), see('gemini-3-pro-preview', 'xhigh'), see('gemini-2.5-pro', 'low'), see('gemini-9-new', 'medium'), see('gemini-3-pro-preview', null)]);
  assert.deepEqual([low.thinkingLevel, medium.thinkingLevel, high.thinkingLevel, fresh.thinkingLevel, none.thinkingLevel], ['LOW', 'MEDIUM', 'HIGH', 'MEDIUM', 'HIGH']);
  assert.equal(budget.thinkingBudget, 1024); assert.equal(budget.thinkingLevel, undefined, '2.5 계열에는 수준을 싣지 않는다');
});
