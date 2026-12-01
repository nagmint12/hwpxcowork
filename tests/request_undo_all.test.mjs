// AI 작업 하나의 반영 모두 되돌리기(2026-11-30 — [모두 반영]의 짝, server/service.js undoRequest · POST /requests/:rid/undo).
// 임시 서버(AI 끔) + MCP v3 로 바꿈·문단 넣기 제안을 만들고, 관리자가 모두 반영(문서에 바로 적용) → 편집자가 모두 되돌리기 → 본문이 처음과 같다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';

const textOf = (result) => (result.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (result) => { assert.ok(!result.isError, textOf(result)); return JSON.parse((result.content || []).find((c) => c.type === 'text').text); };

test('임시 서버: 요청의 반영·거절 모두 되돌리기 — 처음(대기)으로 돌아가 다시 고른다', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  const client = new Client({ name: 'undo-all', version: '1' });
  try {
    const A = srv.api('a'); const B = srv.api('b'); const ADMIN = srv.api('admin');
    assert.equal(srv.config.features.undoRequest, 'reopen', "/api/config features.undoRequest = 'reopen'(되돌리고 대기로 다시 연다)");
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const D = `/api/docs/${doc.id}`;
    const paras = async () => (await A(`${D}/paragraphs`)).filter((p) => /^s\d+\/p\d+$/.test(p.ref)).map((p) => p.text);
    const before = await paras();
    const p0 = (await A(`${D}/paragraphs`)).find((p) => p.ref === 's0/p0');
    const word = [...p0.text].slice(0, 2).join('');
    const r = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '고쳐 줘', route: 'queue', target: { scope: 'document' } } })).request;
    await client.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}` } } }));
    const call = (name, args) => client.callTool({ name, arguments: args });
    json(await call('task', { doc_id: doc.id, request_id: r.rid }));
    const ed = json(await call('edit', { doc_id: doc.id, request_id: r.rid, expected_attempt: 1, done: '고쳤습니다.',
      ops: [{ op: 'replace', at: 's0/p0', find: word, with: `${word}(고침)` }, { op: 'insert', after: 's0/p0', paragraphs: [{ text: '새로 넣은 문단' }] }] }));
    assert.ok(ed.saved?.length >= 2 || ed.completed, JSON.stringify(ed));
    // 아직 반영한 것이 없으면 되돌릴 것도 없다
    assert.equal((await A.res(`${D}/requests/${r.rid}/undo`, { method: 'POST' })).status, 409);
    // 관리자가 남은 제안을 문서에 바로 적용(모두 반영)
    await ADMIN(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    const applied = await paras();
    assert.notDeepEqual(applied, before); assert.ok(applied.includes('새로 넣은 문단')); assert.ok(applied.some((t) => t.includes('(고침)')));
    const props = (await A(`${D}/proposals`)).filter((p) => p.rid === r.rid);
    assert.ok(props.length >= 2 && props.every((p) => p.status === 'applied'));
    // 편집자(문서 수정 권한)가 모두 되돌리기 → 반영한 글이 빠지고 제안은 다시 대기(반영·거절을 다시 고른다)
    const out = await A(`${D}/requests/${r.rid}/undo`, { method: 'POST' });
    assert.equal(out.undone.length, props.length); assert.deepEqual(out.skipped, []);
    assert.deepEqual(out.undone, [...out.undone].sort((a, b) => b - a), '반영한 반대 차례(같은 버전이면 큰 번호부터)');
    assert.deepEqual([...out.reopened].sort(), props.map((p) => p.pid).sort(), '되돌린 제안을 모두 다시 연다');
    assert.deepEqual(await paras(), before, '본문이 처음과 같다');
    const statusOf = async () => (await A(`${D}/proposals`)).filter((p) => p.rid === r.rid).map((p) => p.status);
    assert.ok((await statusOf()).every((st) => st === 'pending'), '모두 대기 — [반영]·[거절]이 다시 보인다');
    const req = (await A(`${D}/requests`)).find((x) => x.rid === r.rid);
    assert.ok(req.log.some((l) => l.action === 'undo-all'), '요청 기록에 모두 되돌림');
    // 모두 반영을 잘못 눌렀다 → 되돌림 → 이번엔 모두 거절
    await A(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { reject: 'rest' } });
    assert.ok((await statusOf()).every((st) => st === 'rejected'));
    assert.deepEqual(await paras(), before, '거절은 본문을 바꾸지 않는다');
    // 거절을 잘못 눌렀다 → 되돌림 → 대기 → 모두 반영
    const out2 = await A(`${D}/requests/${r.rid}/undo`, { method: 'POST' });
    assert.deepEqual([out2.undone.length, out2.rejected, out2.reopened.length], [0, props.length, props.length]);
    assert.ok((await statusOf()).every((st) => st === 'pending'));
    await ADMIN(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    assert.ok((await statusOf()).every((st) => st === 'applied'));
    assert.deepEqual(await paras(), applied, '다시 고른 반영이 처음 반영과 같은 글');
    // 하나만 거절하고 나머지는 반영한 섞인 결정도 모두 처음으로(하나씩 정한 것까지)
    await A(`${D}/requests/${r.rid}/undo`, { method: 'POST' });
    await A(`${D}/proposals/${props[0].pid}/reject`, { method: 'POST' });
    await ADMIN(`${D}/requests/${r.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    const out3 = await A(`${D}/requests/${r.rid}/undo`, { method: 'POST' });
    assert.deepEqual([out3.undone.length, out3.rejected], [props.length - 1, 1]);
    assert.ok((await statusOf()).every((st) => st === 'pending')); assert.deepEqual(await paras(), before);
    // 정한 것이 없으면 409 · 없는 요청은 404
    assert.equal((await A.res(`${D}/requests/${r.rid}/undo`, { method: 'POST' })).status, 409);
    assert.equal((await A.res(`${D}/requests/9999/undo`, { method: 'POST' })).status, 404);
    // 문서 수정 권한이 없으면 403(보기만 역할) — 편집자 b 는 같은 문서함 권한이 없으면 404/403
    const bRes = await B.res(`${D}/requests/${r.rid}/undo`, { method: 'POST' });
    assert.ok([403, 404, 409].includes(bRes.status), `다른 편집자: ${bRes.status}`);
  } finally {
    await client.close().catch(() => {});
    await srv.stop();
  }
});
