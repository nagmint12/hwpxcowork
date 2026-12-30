// MCP(v3) 끝점 — server/index.js handleMcp 와 같은 세션 규칙을 Request → Response 로. 사용자는 한 명(이 브라우저의 주인)뿐이다.
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { createMcpServer, agentFromRequest } from '../../../server/mcp.js';
import { mcpToolset } from '../../../server/mcp2.js';

const IDLE_MS = 30 * 60 * 1000, MAX = 64;
const fault = (status, code, message) => Response.json({ jsonrpc: '2.0', error: { code, message }, id: null }, { status });

/** serve = 다른 도구 서버를 이 끝점의 세션 규칙으로 낸다(office.js 의 /mcp/pptx) — 없으면 HWPX 도구 */
export function createMcp({ service, user, version, trackOperation, serve = createMcpServer }) {
  const sessions = new Map();
  const close = id => { const entry = sessions.get(id); sessions.delete(id); entry?.server.close().catch(() => {}); };
  return async function mcp(request) {
    const headers = Object.fromEntries(request.headers);
    const req = { headers, url: new URL(request.url).pathname + new URL(request.url).search };
    const owner = headers['x-hwpx-agent-session']?.trim() || null;
    if (owner && !/^[A-Za-z0-9_-]{1,64}$/.test(owner)) return fault(400, -32602, 'X-Hwpx-Agent-Session 은 영문·숫자·_- 로 64자 이하여야 합니다');
    const id = headers['mcp-session-id'];
    if (!id && request.method !== 'POST') return fault(405, -32000, 'Method not allowed (without MCP session: POST only)');
    for (const [key, entry] of sessions) if (Date.now() - entry.lastSeen > IDLE_MS) close(key);
    if (id) {
      const entry = sessions.get(id);
      if (!entry) return fault(404, -32001, 'Session not found');
      if (owner && owner !== entry.agentSession) return fault(400, -32602, 'Agent session does not match the initialized session');
      entry.lastSeen = Date.now();
      return entry.transport.handleRequest(request);
    }
    let body; try { body = await request.clone().json(); } catch { return fault(400, -32700, 'Parse error'); }
    const options = { service, user, version, agentName: agentFromRequest(req, null), trackOperation, toolset: mcpToolset(req) };
    if (!isInitializeRequest(body)) {   // initialize 없는 한 번짜리 호출
      const server = serve({ ...options, agentSession: owner });
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      await server.connect(transport);
      try { return await transport.handleRequest(request, { parsedBody: body }); } finally { server.close().catch(() => {}); }
    }
    while (sessions.size >= MAX) close([...sessions].reduce((a, b) => (a[1].lastSeen <= b[1].lastSeen ? a : b))[0]);
    const sessionId = crypto.randomUUID(), agentSession = owner || crypto.randomUUID();
    const server = serve({ ...options, agentSession });
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: () => sessionId, onsessionclosed: () => { sessions.delete(sessionId); } });
    sessions.set(sessionId, { server, transport, agentSession, lastSeen: Date.now() });
    try { await server.connect(transport); const response = await transport.handleRequest(request, { parsedBody: body }); if (!transport.sessionId) close(sessionId); return response; } catch (error) { close(sessionId); throw error; }
  };
}
