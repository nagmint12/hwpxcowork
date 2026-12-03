// MCP v3 시험 받침(2026-12-03 — MCP 는 v3 하나): 받침 서버(tests/helpers/server.mjs)에 v3 로 붙어 작업 도구를 부른다.
//   const m = await connectV3(srv, 'a', { agent: 'Claude', session: 'sessA1' });
//   const brief = await m.task(docId, rid);                       // 맡기 — 첫 텍스트(JSON 요청 내용)를 풀어 준다(둘째 텍스트 = 본문·TSV 는 brief.$context)
//   const receipt = await m.edit(docId, [{ op: 'replace', at: 's0/p0', find: '가', with: '나' }], { rid, attempt: 1, done: '요약' });
//   await m.finish(docId, rid, { summary: '…' });                  // 또는 { error } · { no_changes_reason }
//   const text = await m.read(docId, { view: 'memos' });           // 글(문자열) 또는 JSON
//   await m.close();
// 오류 결과(isError)는 던진다 — e.code 는 '오류(CODE)' 의 CODE. 그대로 받으려면 m.raw(name, args)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const textOf = (r) => (r?.content || []).filter((c) => c.type === 'text').map((c) => c.text);
const parse = (t) => { try { return JSON.parse(t); } catch { return t; } };

export async function connectV3(srv, who = 'a', { agent = 'Claude', session = null, tools = null, headers = {}, token = null } = {}) {
  const url = new URL(`${srv.base}/mcp`);
  url.searchParams.set('agent', agent);
  if (tools) url.searchParams.set('tools', tools);
  const client = new Client({ name: 'hwpx-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${token || srv.tokens[who]}`, ...(session ? { 'X-Hwpx-Agent-Session': session } : {}), ...headers } } }));
  const raw = (name, args = {}) => client.callTool({ name, arguments: args });
  const call = async (name, args = {}) => {
    const r = await raw(name, args);
    const [first = '', ...rest] = textOf(r);
    if (r.isError) throw Object.assign(new Error(first), { code: /오류\(([A-Z_]+)\)/.exec(first)?.[1] || 'TOOL_FAILED' });
    const value = parse(first);
    if (value && typeof value === 'object' && rest.length) Object.defineProperty(value, '$context', { value: rest.join('\n'), enumerable: false });
    return value;
  };
  return {
    client, raw, call,
    tools: async () => (await client.listTools()).tools,
    task: (doc_id, request_id, extra = {}) => call('task', { ...(doc_id != null ? { doc_id } : {}), ...(request_id != null ? { request_id } : {}), ...extra }),
    read: (doc_id, args = {}) => call('read', { doc_id, ...args }),
    edit: (doc_id, ops, { rid = null, attempt = null, done = null, dryRun = false } = {}) => call('edit', { doc_id, ops, ...(rid != null ? { request_id: rid } : {}), ...(attempt != null ? { expected_attempt: attempt } : {}), ...(done ? { done } : {}), ...(dryRun ? { dry_run: true } : {}) }),
    finish: (doc_id, request_id, args = {}) => call('finish', { doc_id, request_id, ...args }),
    close: () => client.close().catch(() => {}),
  };
}

/**
 * 실행기 제어 REST(server/routes/documents.js — 2026-12-03): 맡기·늘리기·끝내기. session 은 X-Hwpx-Agent-Session(꼭 있어야 한다)
 *   const r = runnerRest(srv, 'a', 'sessA1'); const got = await r.claim({ run_kind: 'codex' }); await r.finish(doc, rid, { status: 'failed', error: '…' })
 */
export function runnerRest(srv, who = 'a', session = 'runnerTest1', { agent = '시험 실행기' } = {}) {
  const post = async (path, body = {}, method = 'POST') => {
    const res = await fetch(`${srv.base}${path}`, { method, headers: { Authorization: `Bearer ${srv.tokens[who]}`, 'X-Hwpx-Agent-Session': session, 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify({ agent, ...body }) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(data?.message || `HTTP ${res.status}`), { code: data?.error, status: res.status });
    return data;
  };
  return {
    claim: (body = {}) => post('/api/agent/requests/claim', body),
    state: (doc, rid) => post(`/api/docs/${encodeURIComponent(doc)}/requests/${rid}/claim`, {}, 'GET'),
    start: (doc, rid, body = {}) => post(`/api/docs/${encodeURIComponent(doc)}/requests/${rid}/start`, body),
    finish: (doc, rid, body) => post(`/api/docs/${encodeURIComponent(doc)}/requests/${rid}/finish`, body),
  };
}
