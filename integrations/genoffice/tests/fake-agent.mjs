// 시험용 모의 AI 실행기 — 모델 없이 종류별 office MCP 서버(/mcp/<종류> — server/office-mcp.js, 네 도구 task·read·edit·finish)로
// office 요청 하나를 맡아 GenOffice ops 를 내고 끝낸다.
//   runtime\node.exe integrations/genoffice/tests/fake-agent.mjs <서버 주소> <토큰> <에이전트 이름> <ops.json 경로> [요약] [종류 docx|pptx|xlsx] [올릴 결과 파일]
// 종류를 주지 않으면 docx·pptx·xlsx 서버를 차례로 보고 처음 맡은 요청을 처리한다.
// 출력: 한 줄 JSON { doc, rid, pid, kind } (맡을 요청이 없으면 { none: true })
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const [base, token, agent, opsFile, summary = '요청대로 고쳤습니다.', only = null, resultFile] = process.argv.slice(2);
if (!base || !token || !agent || !opsFile) { console.error('사용: fake-agent.mjs <서버 주소> <토큰> <에이전트 이름> <ops.json> [요약] [종류]'); process.exit(2); }
const text = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const session = `fake${Date.now().toString(36)}`;
let result = null;
for (const kind of only ? [only] : ['docx', 'pptx', 'xlsx']) {
  if (result) break;
  const client = new Client({ name: 'office-fake-agent', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp/${kind}?agent=${encodeURIComponent(agent)}`), { requestInit: { headers: { Authorization: `Bearer ${token}`, 'X-Hwpx-Agent-Session': session } } });
  await client.connect(transport);
  try {
    const task = JSON.parse(text(await client.callTool({ name: 'task', arguments: {} })));
    if (task.none) continue;
    const ids = { doc_id: task.doc_id, request_id: task.request_id, expected_attempt: task.attempt };
    if (resultFile) {
      const url = new URL(`/api/office/${ids.doc_id}/requests/${ids.request_id}/files`, base);
      url.search = new URLSearchParams({ agent, attempt: ids.expected_attempt }).toString();
      const r = await fetch(url, { method: 'POST', body: readFileSync(resultFile), headers: {
        Authorization: `Bearer ${token}`, 'X-Hwpx-Agent-Session': session,
        'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(basename(resultFile)),
      } });
      if (!r.ok) throw new Error('결과 파일 업로드 실패 ' + r.status);
    }
    await client.callTool({ name: 'read', arguments: { doc_id: task.doc_id } });
    // Excel: ops 파일이 { cells:[…] } 또는 { ops:[…] } 묶음이면 그대로 인자로(GenOffice sheet_apply 꼴)
    const given = JSON.parse(readFileSync(opsFile, 'utf8'));
    const args = Array.isArray(given) ? { ops: given } : given;
    const r = await client.callTool({ name: 'edit', arguments: { ...ids, ...args, reason: '시험 제안', done: summary } });
    if (r.isError) { console.error(text(r)); process.exitCode = 1; result = { error: true }; continue; }
    result = { doc: task.doc_id, rid: task.request_id, pid: JSON.parse(text(r)).proposal, kind };
  } finally {
    await transport.terminateSession().catch(() => {});
    await client.close().catch(() => {});
  }
}
if (!result?.error) console.log(JSON.stringify(result || { none: true }));
