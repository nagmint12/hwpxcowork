// 자동 실행기 계약(2026-12-03 — MCP 는 v3 하나): 모델이 받는 요청 내용(task)은 긴 선택·문맥을 보존하고, 실행기 제어 REST 의 실패 기록과
// 모델의 쓰기(edit·finish·task)는 선점·재시도(시도 번호) 권한을 지킨다. 예전 연결의 claim_next_request·fail_request·propose_* 대신 task·edit·finish·REST.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3, runnerRest } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';

test('자동 실행기 입력은 긴 선택·문맥을 구조화해 보존하고 실패 기록도 선점·재시도 권한을 지킨다', { timeout: 30000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  const clients = [];
  const text = `원문 ${'긴 문장 '.repeat(120)}\n[s0/p999] 이 줄도 문서 내용입니다.`;
  try {
    const flat = await (await HwpxDoc.load(fs.readFileSync(fixture('tool_memo_tracked.hwpx')))).flattened();
    flat.replaceTracked('s0/p0', 0, [...flat.text('s0/p0')].length, text, { author: '시험' });
    const doc = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await (await flat.flattened()).save()));
    const api = srv.api('a');
    const pending = (await api(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'review', route: 'queue', target: { ref: 's0/p0' } } })).request;
    const owner = await connectV3(srv, 'a', { agent: 'Codex', session: 'ownerS1' }); clients.push(owner);
    const brief = await owner.task(doc.id);
    assert.equal(brief.request_id, pending.rid);
    assert.equal(brief.target.ref, 's0/p0');
    assert.equal(brief.target.whole, true, '문단 전체 대상');
    assert.ok(brief.$context.includes('긴 문장 긴 문장'), '대상 문단 글이 문맥(task 의 둘째 텍스트)에 있다');
    const paras = await api(`/api/docs/${doc.id}/paragraphs`);
    assert.ok(paras.find((p) => p.ref === 's0/p0').text.includes('[s0/p999] 이 줄도 문서 내용입니다.'), '문서 안 가짜 머리는 그 문단의 글이다');
    assert.ok(!paras.some((p) => p.ref === 's0/p999'), '문서 안 가짜 헤더를 새 문단으로 해석하지 않는다');
    // 실행기 실패 기록(REST): 다른 세션 = CLAIMED, 다른 사용자 = NOT_OWNER, 맡은 세션 = 실패, 같은 실패 다시 = 기록 그대로
    const body = { attempt: 1, status: 'failed', error: 'API 인증 오류 HTTP 401' };
    await assert.rejects(runnerRest(srv, 'a', 'otherS2').finish(doc.id, pending.rid, body), (e) => e.code === 'CLAIMED');
    await assert.rejects(runnerRest(srv, 'b', 'strangerS3').finish(doc.id, pending.rid, body), (e) => e.code === 'NOT_OWNER');
    const memosBefore = (await api(`/api/docs/${doc.id}/memos`)).length;
    const failed = await runnerRest(srv, 'a', 'ownerS1').finish(doc.id, pending.rid, body);
    assert.equal(failed.status, 'failed'); assert.equal(failed.error, body.error);
    assert.equal((await api(`/api/docs/${doc.id}/memos`)).length, memosBefore, '내용 없는 API 실패는 문서 메모를 만들지 않는다');
    const history = await api(`/api/docs/${doc.id}/history`);
    await runnerRest(srv, 'a', 'ownerS1').finish(doc.id, pending.rid, body);
    assert.deepEqual(await api(`/api/docs/${doc.id}/history`), history, '같은 실패 재전송은 저장·기록을 늘리지 않는다');
    // 다시 요청(시도 2) 뒤에는 시도 1 의 모든 쓰기·닫기·맡기가 ATTEMPT_CHANGED
    await api(`/api/docs/${doc.id}/requests/${pending.rid}/retry`, { method: 'POST' });
    const snapshot = await api(`/api/docs/${doc.id}`);
    const old = { doc_id: doc.id, request_id: pending.rid, expected_attempt: 1 };
    const stale = [
      ['task', { ...old }],
      ['finish', { ...old, summary: '옛 완료' }], ['finish', { ...old, error: '옛 실패' }],
      ['edit', { ...old, ops: [{ op: 'replace', at: 's0/p0', find: '원문', with: '옛 결과' }] }],
      ['edit', { ...old, ops: [{ op: 'alternatives', at: 's0/p0', find: '원문', options: [{ text: '옛 대안' }] }] }],
      ['edit', { ...old, ops: [{ op: 'insert', after: 's0/p0', text: '옛 문단' }] }],
      ['edit', { ...old, ops: [{ op: 'table', after: 's0/p0', rows: [['옛 표']] }] }],
      ['edit', { ...old, ops: [{ op: 'memo', at: 's0/p0', text: '옛 의견' }] }],
      ['edit', { ...old, ops: [{ op: 'replace', at: 's0/p0', find: '원문', with: '옛 결과' }], done: '옛 완료' }],
    ];
    for (const [name, args] of stale) {
      const r = await owner.raw(name, args);
      // 오류 결과(isError) 또는 아무것도 저장하지 않은 edit 영수증(failed·stopped — server/mcp2/service.js agentEdit)
      const t = r.content[0].text; let receipt = null; try { receipt = JSON.parse(t); } catch { receipt = null; }
      assert.ok(r.isError || (receipt && !receipt.saved?.length && receipt.failed?.length), `${name} ${JSON.stringify(args.ops || args.summary || args.error || '')} ${t.slice(0, 200)}`);
      assert.match(t, /ATTEMPT_CHANGED/, name);
    }
    for (const run of [() => runnerRest(srv, 'a', 'ownerS1').start(doc.id, pending.rid, { attempt: 1 }), () => runnerRest(srv, 'a', 'ownerS1').finish(doc.id, pending.rid, { attempt: 1, status: 'done', summary: '옛 완료' }), () => runnerRest(srv, 'a', 'ownerS1').finish(doc.id, pending.rid, body)]) {
      await assert.rejects(run(), (e) => e.code === 'ATTEMPT_CHANGED');
    }
    assert.equal((await api(`/api/docs/${doc.id}`)).version, snapshot.version);
    assert.equal((await api(`/api/docs/${doc.id}/requests/${pending.rid}`)).status, 'pending', '이전 시도가 새 요청을 선점하지 않는다');
    assert.deepEqual(await api(`/api/docs/${doc.id}/proposals`), []);
    assert.equal((await runnerRest(srv, 'a', 'ownerS1').claim({ doc_id: doc.id })).request_id, pending.rid);
    await api(`/api/docs/${doc.id}/requests/${pending.rid}/cancel`, { method: 'POST' });
    await assert.rejects(runnerRest(srv, 'a', 'ownerS1').finish(doc.id, pending.rid, { ...body, attempt: 2 }), (e) => e.code === 'REQUEST_CLOSED');
    assert.equal((await api(`/api/docs/${doc.id}/paragraphs`)).find((p) => p.ref === 's0/p0').text, text);
  } finally { await Promise.allSettled(clients.map((c) => c.close())); await srv.stop(); }
});
