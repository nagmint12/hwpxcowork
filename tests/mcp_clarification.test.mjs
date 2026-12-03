import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { createApiWorker } from '../server/worker.js';

async function model(t, srv, path, session = 'askTest') {
  const client = new Client({ name: 'clarification-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(srv.base + path), {
    requestInit: { headers: { Authorization: `Bearer ${srv.tokens.a}`, 'X-Hwpx-Agent-Session': session, 'X-Hwpx-Mcp': '3' } },
  });
  await client.connect(transport);
  t.after(() => client.close().catch(() => {}));
  const call = (name, args) => client.callTool({ name, arguments: args });
  const ok = async (name, args) => {
    const result = await call(name, args);
    assert.ok(!result.isError, result.content[0]?.text);
    return JSON.parse(result.content[0].text);
  };
  return { client, call, ok };
}

async function waitFor(get, predicate) {
  const end = Date.now() + 15000;
  let current;
  do {
    current = await get();
    if (predicate(current)) return current;
    assert.notEqual(current.status, 'failed', current.error);
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < end);
  assert.fail('실행기 상태 전환 시간 초과: ' + current.status);
}

for (const kind of ['hwpx', 'docx']) {
  test(`${kind} 개인 CLI 실행기는 질문 후 비워지고 답을 받으면 같은 요청을 자동으로 맡는다`, { timeout: 45000 }, async t => {
    const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
    const api = srv.api('a');
    const post = body => ({ method: 'POST', body });
    const hw = kind === 'hwpx';
    const doc = hw ? await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'))
      : await api('/api/office/new', post({ kind, title: '개인 실행기 시험' }));
    const base = `/api/${hw ? 'docs' : 'office'}/${doc.id}`;
    const runs = [];
    const ai = {
      runKind: 'codex', provider: 'codex', mcpSurface: 'v3',
      async runMcp(job, { session, brief }) {
        runs.push(job.attempt);
        const bridge = await model(t, srv, hw ? '/mcp?v=3' : '/mcp/' + kind, session);
        const ids = { doc_id: doc.id, request_id: job.requestId, expected_attempt: job.attempt };
        if (job.attempt === 1) {
          await bridge.ok('ask', { ...ids, question: '어떤 결과물이 필요하세요?', options: ['요약', '표'] });
        } else {
          assert.equal(brief.clarifications[0].answer, '표');
          await bridge.ok('finish', { ...ids, no_changes_reason: '표의 구성 방향을 확인했습니다' });
        }
        return { directMcp: true, usage: { input: 12, output: 4 }, model: 'fake-cli', execution: 'tool-agent' };
      },
    };
    const worker = createApiWorker({ url: srv.base + '/mcp', token: srv.tokens.a, ai, agent: '개인 시험 AI', log() {}, timing: { pollMs: 100, modelsMs: 0 } });
    t.after(async () => { await worker.stop(); await srv.stop(); });
    const created = await api(base + '/requests', post(hw ? { kind: 'instruct', instruction: '정리해 주세요', target: { scope: 'document' }, route: 'queue' } : { text: '정리해 주세요', mode: 'ask' }));
    const rid = (created.request || created).rid, path = base + '/requests/' + rid;
    const get = () => hw ? api(path) : api(base).then(d => d.requests.find(r => r.rid === rid));
    worker.start();
    const waiting = await waitFor(get, r => r.status === 'awaiting_answer' && r.usagePast?.length === 1);
    assert.equal(waiting.usagePast[0].usage.input, 12);
    assert.equal(worker.stats().completed, 0);
    await api(path + '/answer', post({ questionId: waiting.clarifications[0].id, choice: '표' }));
    const done = await waitFor(get, r => r.status === 'done' && r.usage?.input === 12);
    assert.equal(done.rid, rid);
    assert.deepEqual(runs, [1, 2]);
    assert.equal(done.usagePast.length, 1);
  });
}

for (const kind of ['hwpx', 'docx', 'pptx', 'xlsx']) {
  test(`${kind} 작업에서 요청자 질문, 선택·직접 입력, 중복 응답과 취소`, { timeout: 60000 }, async t => {
    const srv = await startServer({ config: { office: { enabled: true } } });
    t.after(() => srv.stop());
    const api = srv.api('a'), other = srv.api('b');
    const post = body => ({ method: 'POST', body });
    const hw = kind === 'hwpx';
    const doc = hw ? await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'))
      : await api('/api/office/new', post({ kind, title: '질문 시험', space: 'public' }));
    const base = `/api/${hw ? 'docs' : 'office'}/${doc.id}`;
    const body = hw ? { kind: 'instruct', instruction: '정리해 주세요', target: { scope: 'document' }, route: 'queue' } : { text: '정리해 주세요', mode: 'ask' };
    const made = await api(base + '/requests', post(body));
    const rid = (made.request || made).rid, req = base + '/requests/' + rid;
    const path = hw ? '/mcp?v=3' : '/mcp/' + kind;
    const m = await model(t, srv, path);
    const stranger = await model(t, srv, path, 'otherDevice');
    const ids = { doc_id: doc.id, request_id: rid, expected_attempt: 1 };
    assert.ok((await m.client.listTools()).tools.some(x => x.name === 'ask'));
    await m.ok('task', ids);
    const q = { ...ids, question: '어떤 결과물이 필요한가요?', options: ['요약', '표'] };
    assert.equal((await stranger.call('ask', q)).isError, true);
    assert.equal((await m.call('ask', { ...q, options: ['같음', '같음'] })).isError, true);
    const asked = await m.ok('ask', q);
    assert.equal(asked.status, 'awaiting_answer');
    assert.equal((await m.ok('ask', q)).question_id, asked.question_id);
    assert.equal((await m.ok('task', {})).none, true);
    assert.equal((await m.call('finish', { ...ids, no_changes_reason: '기다리는 중' })).isError, true);
    const get = async api => hw ? api(req) : (await api(base)).requests.find(x => x.rid === rid);
    assert.equal((await get(api)).status, 'awaiting_answer');
    assert.equal((await get(api)).clarifications.length, 1);
    assert.equal((await get(other)).clarifications, undefined);
    const answer = { questionId: asked.question_id, choice: '표' };
    assert.equal((await other.res(req + '/answer', post(answer))).status, 403);
    assert.equal((await api.res(req + '/answer', post({ ...answer, choice: '없는 보기' }))).status, 400);
    assert.equal((await api.res(req + '/answer', post({ ...answer, questionId: 'stale' }))).status, 409);
    await Promise.all([api(req + '/answer', post(answer)), api(req + '/answer', post(answer))]);
    assert.equal((await get(api)).attempt, 2);
    assert.equal((await stranger.call('task', ids)).isError, true, '지난 시도의 연결이 답변 후 작업을 선점할 수 없다');
    const next = { ...ids, expected_attempt: 2 };
    assert.deepEqual((await m.ok('task', next)).clarifications, [{ question: q.question, answer: '표' }]);
    assert.equal((await m.call('ask', q)).isError, true);
    const q2 = await m.ok('ask', { ...q, ...next, question: '누가 읽을까요?', options: ['팀원', '신입'] });
    await api(req + '/answer', post({ questionId: q2.question_id, text: '외부 심사위원' }));
    const third = { ...ids, expected_attempt: 3 };
    assert.equal((await m.ok('task', third)).clarifications[1].answer, '외부 심사위원');
    assert.equal((await m.ok('finish', { ...third, no_changes_reason: '외부 심사위원용 비교표 방향을 확인했습니다' })).status, 'done');
    assert.equal((await get(api)).rid, rid);
    const last = await api(base + '/requests', post(body));
    const lastIds = { ...ids, request_id: (last.request || last).rid };
    await m.ok('task', lastIds);
    const lastQ = await m.ok('ask', { ...q, ...lastIds });
    const lastPath = base + '/requests/' + lastIds.request_id;
    await api(lastPath + '/cancel', post({}));
    assert.equal((await api.res(lastPath + '/answer', post({ questionId: lastQ.question_id, choice: '표' }))).status, 409);
  });
}
