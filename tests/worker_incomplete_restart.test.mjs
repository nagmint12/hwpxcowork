// [hwpx-cowork] 2026-12-19 W6(2차 작성 평가 14번 첫 작성 — Claude Code 가 dry_run 둘 뒤 task 를 다시 부르고 결과 줄로 끝남: 저장한 것이 없어
// '완료·실패를 등록하지 않았습니다'로 실패, 9.5분 낭비). server/worker.js: Claude Code 실행이 결과 줄은 냈는데 완료(edit 의 done·finish)도 저장한 결과도 없으면
// 같은 요청을 한 번 다시 시작한다(restartAfterCutOff — 작업 기록에 까닭). 저장한 결과가 있으면 예전처럼 실패(CODEX_MCP_INCOMPLETE), Codex 는 다시 시작하지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createApiWorker } from '../server/worker.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timing = { pollMs: 80, backoffMs: 30, maxBackoffMs: 60, connectTimeoutMs: 3000, callTimeoutMs: 5000, deadMs: 3000 };
const NO_CHANGES = '이 시험 검토의 결론은 기존 문서를 고칠 필요가 없다는 것입니다.';
async function until(fn, message, timeout = 20000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(30); }
  assert.fail(message);
}
async function setup(t) {
  const srv = await startServer({ ai: 'off' });
  t.after(() => srv.stop());
  const doc = await (await HwpxDoc.load(fs.readFileSync(fixture('tool_memo_tracked.hwpx')))).flattened();
  const uploaded = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await doc.save()));
  const D = `/api/docs/${uploaded.id}`;
  const create = async (instruction) => (await srv.api('a')(`${D}/requests`, { method: 'POST', body: { kind: 'review', target: { ref: 's0/p1' }, instruction, route: 'queue' } })).request;
  const get = async (rid) => srv.api('a')(`${D}/requests/${rid}`);
  const activity = async (rid) => (await srv.api('a')(`${D}/requests/${rid}/activity`)).items.map((i) => i.label);
  return { srv, create, get, activity };
}
/** runKind 를 가진 가짜 CLI 실행기 — plan[k] = k 번째 실행이 할 일('nothing' | 'finish' | 'save') */
function fakeCli(runKind, plan) {
  let w = null; const calls = [];
  const ai = { runKind, async runMcp(job, { session, signal, brief, resumed }) {
    calls.push({ resumed: resumed || null, existing: brief?.existing || null });
    const what = plan[calls.length - 1] || 'nothing';
    const request = { docId: job.docId, rid: job.requestId, attempt: job.attempt };
    if (what === 'finish') await w.finishRest(request, { status: 'done', no_changes_reason: NO_CHANGES }, signal);
    if (what === 'save') {
      const res = await fetch(`${w.url.origin}/api/docs/${encodeURIComponent(job.docId)}/requests/${job.requestId}/files?attempt=${job.attempt}&agent=${encodeURIComponent(w.agent)}`,
        { method: 'POST', headers: { ...w.headers(), 'X-Hwpx-Agent-Session': session, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent('메모.txt') }, body: Buffer.from('가상 결과 글') });
      assert.ok(res.ok, await res.text());
    }
    return { directMcp: true, usage: { input: 2, output: 1 }, model: 'fake', execution: 'tool-agent' };
  } };
  return { ai, calls, bind: (worker) => { w = worker; return worker; } };
}

test('Claude Code: 결과 줄만 내고 완료·저장 없이 끝난 실행 → 같은 요청을 한 번 다시 시작해 끝낸다(작업 기록에 까닭)', { timeout: 60000 }, async (t) => {
  const { srv, create, get, activity } = await setup(t);
  const f = fakeCli('claude-code', ['nothing', 'finish']);
  const r = await create('검토해 주세요');
  const worker = f.bind(createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai: f.ai, agent: 'Claude Code', timing, log() {} })).start();
  t.after(() => worker.stop());
  await until(async () => (await get(r.rid)).status === 'done', '다시 시작한 실행이 요청을 끝내지 않음');
  assert.equal(f.calls.length, 2);
  assert.match(f.calls[1].resumed?.why || '', /결과 줄은 냈지만 완료\(edit 의 done·finish\)도 저장한 결과도 없이 끝남/u);
  assert.ok((await activity(r.rid)).some((l) => /다시 시작/.test(l)), (await activity(r.rid)).join(' | '));
  assert.equal(worker.stopped, false);
});

test('Claude Code: 저장한 결과가 있으면 다시 시작하지 않고 예전처럼 실패 · Codex 는 다시 시작하지 않는다 · 두 번째 실행도 그러면 한 번만', { timeout: 90000 }, async (t) => {
  const { srv, create, get } = await setup(t);
  const saved = fakeCli('claude-code', ['save']);
  const r1 = await create('첫 요청');
  const w1 = saved.bind(createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai: saved.ai, agent: 'Claude Code', timing, log() {} })).start();
  await until(async () => (await get(r1.rid)).status === 'failed', '저장한 결과가 있는 실행이 실패로 닫히지 않음');
  await w1.stop();
  assert.equal(saved.calls.length, 1, '저장한 결과가 있으면 다시 시작하지 않는다');
  assert.match((await get(r1.rid)).error, /완료·실패를 등록하지 않았습니다/u);

  const codex = fakeCli('codex', ['nothing', 'finish']);
  const r2 = await create('둘째 요청');
  const w2 = codex.bind(createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai: codex.ai, agent: 'Codex', timing, log() {} })).start();
  await until(async () => (await get(r2.rid)).status === 'failed', 'Codex 실행이 실패로 닫히지 않음');
  await w2.stop();
  assert.equal(codex.calls.length, 1, 'Codex 는 다시 시작하지 않는다');

  const twice = fakeCli('claude-code', ['nothing', 'nothing', 'finish']);
  const r3 = await create('셋째 요청');
  const w3 = twice.bind(createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai: twice.ai, agent: 'Claude Code', timing, log() {} })).start();
  t.after(() => w3.stop());
  await until(async () => (await get(r3.rid)).status === 'failed', '두 번째도 완료 없이 끝난 실행이 실패로 닫히지 않음');
  assert.equal(twice.calls.length, 2, '한 번만 다시 시작');
});
