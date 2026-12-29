// 서버에 등록한 개인 API 키·서버 공용 AI 도 실행기와 같은 MCP v3 도구를 쓴다. 운영 HTTP를 우회해 인메모리 연결만 만든다.
// 같은 MCP 서버를 도구 범위 core 로 열고(작업 도구 read·edit·finish + 그림·스킬 파일), 끝내는 호출(edit 의 done·finish) 뒤 요청 상태를 requestStatus 로 본다
// (server/api-mcp-tools.js). MCP 는 v3 하나다(2026-12-03 — 예전 연결의 api 프로필·내용·형식 실험 프로필은 지웠다)
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { MCP_SURFACE } from './tool-profiles.js';
import { createMcpServer } from './mcp.js';
import { createApiToolContext } from './api-mcp-tools.js';
import { toolCallOptions } from './client-limits.js';

export async function openServiceApiTools({ service, user, agent, docId, requestId, attempt, assertCurrent, requestStatus }) {
  const server = createMcpServer({ service, user, agentName: agent, session: `api-${requestId}`, toolset: 'core' });
  const client = new Client({ name: 'hwpx-api-agent', version: '0.4.1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(b); await client.connect(a);
    const context = await createApiToolContext({
      docId, requestId, attempt, assertCurrent,
      // 긴 모델 호출 도중에도 요청 상태를 본다(취소되면 받던 응답을 끊고, 살아 있으면 선점 기간이 늘어난다 — server/api-messages-agent.js)
      touch: () => assertCurrent(),
      surface: MCP_SURFACE, requestStatus,
      listTools: () => client.listTools(),
      callTool: (name, args, signal) => client.callTool({ name, arguments: args }, undefined, toolCallOptions({ progress: true, signal })),   // [hwpx-cowork] 2026-12-28 고정 2분 → 진행 알림(같은 프로세스의 서버 — server/client-limits.js)
      uploadFile: (file) => service.addRequestFile(docId, { name: file.name, bytes: file.bytes, sourceFileId: file.sourceFileId, rid: requestId }, user, agent),   // 칸을 골라 넘긴다(2026-12-11 — internal 같은 서버 칸이 섞이지 않게)
    });
    return { context, close: async () => { await client.close().catch(() => {}); await server.close().catch(() => {}); } };
  } catch (e) { await client.close().catch(() => {}); await server.close().catch(() => {}); throw e; }
}
