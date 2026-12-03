// 사용량·선점 계약(2026-12-03 — MCP 는 v3 하나): 실행기 제어 REST(…/finish)가 완료·실패의 사용량을 보존·검사하고(예전 complete_request·fail_request 의 몫),
// 요청에 묶인 메모 답글(edit 의 memo reply_to)은 취소·재시도·선점을 잃은 이전 실행이 문서를 바꾸지 못한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { runnerRest } from './helpers/mcp3.mjs';

async function call(srv, session, name, args) {
  const response = await fetch(`${srv.base}/mcp?agent=MetricsTest`, { method: 'POST', headers: {
    Authorization: `Bearer ${srv.tokens.a}`, 'X-Hwpx-Agent-Session': session,
    'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
  }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  assert.equal(response.status, 200);
  const raw = await response.text(), event = raw.split(/\r?\n/).find(x => x.startsWith('data:'));
  const rpc = JSON.parse(event ? event.slice(5) : raw);
  return rpc.error ? { isError: true, content: [{ type: 'text', text: JSON.stringify(rpc.error) }] } : rpc.result;
}
const value = result => { assert.ok(!result.isError, JSON.stringify(result)); const t = result.content.find(c => c.type === 'text').text; try { return JSON.parse(t); } catch { return t; } };
// 거절: 오류 결과(isError) 또는 아무것도 저장하지 않은 edit 영수증(failed — 저장 중 멈춤이면 stopped 에 그 오류 이름, server/mcp2/service.js agentEdit)
const rejected = (result, pattern) => {
  const t = result.content?.find(c => c.type === 'text')?.text || '';
  let receipt = null; try { receipt = JSON.parse(t); } catch { receipt = null; }
  assert.ok(result.isError === true || (receipt && !receipt.saved?.length && receipt.failed?.length), JSON.stringify(result));
  if (pattern) assert.match(JSON.stringify(result), pattern);
};

test('실행기 REST: 완료·실패 사용량 보존, 불명확한 모델 횟수 표시와 잘못된 사용량 거절', { timeout: 20000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  try {
    const api = srv.api('a'), doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const D = `/api/docs/${doc.id}`;
    const runner = runnerRest(srv, 'a', 'metrics');
    for (const status of ['done', 'failed']) {
      const request = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'review', route: 'queue', target: { ref: 's0/p0' } } })).request;
      await runner.start(doc.id, request.rid, { attempt: 1 });
      const finish = status === 'failed' ? { status, error: '모의 생성 실패' } : { status, summary: '검토 완료', no_changes_reason: '본문을 검토했으며 추가 수정이 필요하지 않습니다.' };
      for (const usage of [{ modelCallsUnknown: 1 }, { unknownModelTasks: -1 }, { unknownModelTasks: 1.5 }, { modelCalls: '2' }, { input: 1e12 + 1 }, { unexpected: 1 }]) {
        await assert.rejects(runner.finish(doc.id, request.rid, { attempt: 1, ...finish, usage }), (e) => e.status === 400, JSON.stringify(usage));
        const unchanged = await api(`${D}/requests/${request.rid}`);
        assert.equal(unchanged.status, 'working'); assert.equal(unchanged.usage, undefined);
      }
      for (const bad of [{ model: '' }, { model: 'x'.repeat(201) }, { execution: 'other' }]) {
        await assert.rejects(runner.finish(doc.id, request.rid, { attempt: 1, ...finish, ...bad }), (e) => e.status === 400, JSON.stringify(bad));
      }
      const usage = { input: 120, output: 30, modelCalls: 2, toolCalls: 3, modelCallsUnknown: true, unknownModelTasks: 1 };
      const finished = await runner.finish(doc.id, request.rid, { attempt: 1, ...finish, usage, model: 'fixture-model', execution: 'progressive-edit' });
      assert.equal(finished.status, status);
      const stored = await api(`${D}/requests/${request.rid}`);
      assert.deepEqual(stored.usage, usage); assert.equal(stored.model, 'fixture-model'); assert.equal(stored.execution, 'progressive-edit');
    }
  } finally { await srv.stop(); }
});

test('요청에 묶인 메모 답글(edit memo reply_to): 성공, 취소·재시도·선점 이전 실행은 문서를 바꾸지 못함', { timeout: 20000 }, async () => {
  const srv = await startServer({ ai: 'off', config: { agents: { leaseMinutes: 0.02 } } });
  try {
    const api = srv.api('a'), doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const D = `/api/docs/${doc.id}`;
    const memo = await api(`${D}/memos`, { method: 'POST', body: { ref: 's0/p0', text: '작업 근거 메모' } });
    const request = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'review', route: 'queue', target: { ref: 's0/p0' } } })).request;
    const args = { doc_id: doc.id, request_id: request.rid, expected_attempt: 1 };
    value(await call(srv, 'old', 'task', { doc_id: doc.id, request_id: request.rid }));
    const reply = (text, extra = {}) => ({ ...args, ...extra, ops: [{ op: 'memo', reply_to: memo.id, text }] });
    const readMemo = async () => (await api(`${D}/memos`)).find(m => m.id === memo.id);
    value(await call(srv, 'old', 'edit', reply('유효한 답글')));
    const before = await readMemo();
    assert.equal(before.thread.replies.at(-1).text, '유효한 답글');
    await api(`${D}/requests/${request.rid}/cancel`, { method: 'POST' });
    rejected(await call(srv, 'old', 'edit', reply('취소 후 답글')), /REQUEST_CLOSED/);
    assert.deepEqual(await readMemo(), before);
    await api(`${D}/requests/${request.rid}/retry`, { method: 'POST' });
    rejected(await call(srv, 'old', 'edit', reply('옛 시도 답글')), /ATTEMPT_CHANGED/);
    assert.deepEqual(await readMemo(), before);
    value(await call(srv, 'old', 'task', { doc_id: doc.id, request_id: request.rid, expected_attempt: 2 }));
    const started = await api(`${D}/requests/${request.rid}`);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(started.claim.expires) - Date.now()) + 40));
    rejected(await call(srv, 'old', 'edit', reply('만료된 선점 답글', { expected_attempt: 2 })), /CLAIM_REQUIRED/);
    assert.deepEqual(await readMemo(), before);
    value(await call(srv, 'new', 'task', { doc_id: doc.id, request_id: request.rid, expected_attempt: 2 }));
    rejected(await call(srv, 'old', 'edit', reply('선점 잃은 답글', { expected_attempt: 2 })), /CLAIMED/);
    assert.deepEqual(await readMemo(), before);
    value(await call(srv, 'new', 'edit', reply('현재 실행 답글', { expected_attempt: 2 })));
    assert.equal((await readMemo()).thread.replies.length, before.thread.replies.length + 1);
  } finally { await srv.stop(); }
});
