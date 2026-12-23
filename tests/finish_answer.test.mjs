// 문서를 고치지 않은 요청의 답이 사라지지 않는다(2026-12-23). 모델을 부르지 않는다 — 임시 서버·MCP v3.
//  사례 mxyv0o7c18c147 #2·#3: AI 작업 탭의 질문에 AI 가 finish({ summary: 답, no_changes_reason: 사유 })로 답했는데 서버가 답을 사유로 덮어
//  화면에 '문서 변경 없음: …'만 남았고, 다음 대화 차례의 AI 도 덮인 글을 앞 대화로 읽어 '답을 빠뜨렸다'고 사과했다
//   node --test tests/finish_answer.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { noChangeSummary } from '../server/service.js';

const textOf = (result) => (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const ANSWER = '답: 다른 문서에서는 스스로 찾을 수 없습니다.\n(가) 이 문서를 첨부하고 "첨부 문서의 방법대로"라고 요청하세요.';
const REASON = '질문에 대한 답이라 문서는 고치지 않았습니다.';

test('순수 함수: 답은 그대로, 문서 변경 없음 표시는 늘', () => {
  assert.equal(noChangeSummary(ANSWER, REASON), `${ANSWER}\n\n(문서 변경 없음: ${REASON})`);
  for (const s of [undefined, null, ' ', REASON, '문서 변경 없음', '문서 변경 없음.', `문서 변경 없음: ${REASON}`]) assert.equal(noChangeSummary(s, REASON), `문서 변경 없음: ${REASON}`);
  // 짧은 답이 사유 글 안에 우연히 들어 있어도 지우지 않는다
  assert.equal(noChangeSummary('예', '예전 결과를 확인했습니다'), '예\n\n(문서 변경 없음: 예전 결과를 확인했습니다)');
  const once = noChangeSummary(ANSWER, REASON); assert.equal(noChangeSummary(once, REASON), once, '두 번 붙이지 않는다');
});

test('질문의 답이 요청·대화·다음 AI 가 읽는 앞 대화에 남는다', { timeout: 30000 }, async () => {
  const srv = await startServer({ ai: 'off' }); let client;
  try {
    const api = srv.api('a'); const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx')); const D = `/api/docs/${doc.id}`;
    client = new Client({ name: 'finish-answer', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = async (name, args) => { const r = await client.callTool({ name, arguments: { doc_id: doc.id, ...args } }); assert.ok(!r.isError, textOf(r)); return textOf(r); };

    // AI 작업 탭의 질문(대화 차례가 아님)
    const { request } = await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '다른 문서에서도 찾을 수 있니?', route: 'queue', target: { scope: 'document' } } });
    await call('task', { request_id: request.rid });
    const finish = { request_id: request.rid, summary: ANSWER, no_changes_reason: REASON };
    await call('finish', finish);
    const done = await api(`${D}/requests/${request.rid}`);
    assert.equal(done.status, 'done'); assert.equal(done.aiSummary, `${ANSWER}\n\n(문서 변경 없음: ${REASON})`); assert.equal(done.summary, done.aiSummary);
    assert.equal(done.noChangesReason, REASON);
    // 응답을 잃어 같은 완료를 다시 보내면 이력·버전을 더 만들지 않는다
    const before = await api(`${D}/history`); await call('finish', finish);
    assert.deepEqual(await api(`${D}/history`), before); assert.equal((await api(`${D}/requests/${request.rid}`)).aiSummary, done.aiSummary);

    // 다음 대화 차례: AI 가 read(view='chat')로 앞 대화를 읽으면 답이 온다
    const sent = await api(`${D}/chat/send`, { method: 'POST', body: { thread: 'main', text: '결과는 왜 안 알려줘?', route: 'queue' } });
    const rid = sent.request?.rid ?? sent.turn?.rid; assert.ok(rid, JSON.stringify(sent).slice(0, 300));
    await call('task', { request_id: rid });
    const earlier = await call('read', { view: 'chat', id: String(rid) });
    assert.ok(earlier.includes('다른 문서에서는 스스로 찾을 수 없습니다'), earlier); assert.ok(earlier.includes('(가) 이 문서를 첨부하고'), earlier);
    // 대화 차례의 답은 예전처럼 답만
    await call('finish', { request_id: rid, summary: '위 답과 같습니다.', no_changes_reason: REASON });
    assert.equal((await api(`${D}/requests/${rid}`)).aiSummary, '위 답과 같습니다.');
  } finally { await client?.close().catch(() => {}); await srv.stop(); }
});
