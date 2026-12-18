// [hwpx-cowork] 2026-12-16 실행기가 끝난 요청의 마무리에 붙잡혀 다음 요청을 맡지 않던 것(server/worker.js settle) — 서버에서 요청이 끝난 뒤
// settleMs 가 지나도 처리(마무리)가 끝나지 않으면 넘어가 다음 요청을 맡는다. 처리 중(working)인 긴 실행은 기다린다(모델 실행 시간은 제한하지 않음)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createApiWorker } from '../server/worker.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timing = { pollMs: 100, backoffMs: 30, maxBackoffMs: 60, connectTimeoutMs: 3000, callTimeoutMs: 5000, deadMs: 3000, settleMs: 300, settleCheckMs: 100 };
const NO_CHANGES = '이 시험 검토의 결론은 기존 문서를 고칠 필요가 없다는 것입니다.';

async function until(fn, message, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await fn(); if (value) return value; await sleep(20); }
  assert.fail(message);
}

async function setup() {
  const srv = await startServer({ ai: 'off' });
  const doc = await (await HwpxDoc.load(fs.readFileSync(fixture('tool_memo_tracked.hwpx')))).flattened();
  const uploaded = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await doc.save()));
  const D = `/api/docs/${uploaded.id}`;
  const create = async (instruction) => (await srv.api('a')(`${D}/requests`, { method: 'POST', body: { kind: 'review', target: { ref: 's0/p1' }, instruction, route: 'queue' } })).request;
  const status = async (rid) => (await srv.api('a')(`${D}/requests/${rid}`)).status;
  return { srv, create, status };
}

test('끝난 요청의 마무리가 멈춰도 다음 요청을 맡는다', async (t) => {
  const { srv, create, status } = await setup();
  t.after(() => srv.stop());
  const r1 = await create('첫 요청 — 끝낸 뒤 마무리가 멈춘다');
  const r2 = await create('둘째 요청');
  const lines = [];
  let calls = 0;
  const ai = { async runV2({ brief }, { signal, toolContext }) {
    calls++;
    await toolContext.call('finish', { no_changes_reason: NO_CHANGES }, signal);
    // 첫 요청: 서버에는 끝냈다고 알렸지만 마무리가 끝나지 않는다(남은 파일에 막힌 정리 같은 꼴 — 멈춤 신호도 듣지 않는다)
    if (brief.request_id === r1.rid) await new Promise(() => {});
    return { finished: toolContext.finished, usage: { input: 1, output: 1 }, model: 'fake', execution: 'tool-agent' };
  } };
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: '시험 실행기', timing, log: (l) => lines.push(l) }).start();
  t.after(() => worker.stop());
  await until(async () => (await status(r2.rid)) === 'done', '둘째 요청이 처리되지 않았다');
  assert.equal(await status(r1.rid), 'done');
  assert.equal(calls, 2);
  assert.equal(worker.stats().abandoned, 1);
  assert.ok(lines.some((l) => /마무리를 멈추고 다음 요청으로 넘어갑니다/.test(l)), lines.join('\n'));
});

test('처리 중(working)인 긴 실행은 넘어가지 않고 기다린다', async (t) => {
  const { srv, create, status } = await setup();
  t.after(() => srv.stop());
  const r1 = await create('오래 걸리는 요청');
  const ai = { async runV2(input, { signal, toolContext }) {
    await sleep(1200);   // settleMs(300)의 네 배 — 그동안 요청은 working
    await toolContext.call('finish', { no_changes_reason: NO_CHANGES }, signal);
    return { finished: toolContext.finished, usage: { input: 1, output: 1 }, model: 'fake', execution: 'tool-agent' };
  } };
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: '시험 실행기', timing, log() {} }).start();
  t.after(() => worker.stop());
  await until(async () => (await status(r1.rid)) === 'done', '요청이 끝나지 않았다');
  await sleep(100);
  assert.equal(worker.stats().abandoned, undefined);
  assert.equal(worker.stats().completed, 1);
});
