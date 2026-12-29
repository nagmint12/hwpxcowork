// [hwpx-cowork] 2026-12-19 Codex 실행기 멈춤(12-18 20:22 — Codex CLI 가 세션을 만들기 전에 0 아닌 코드로 끝남 → CODEX_FAILED 한 번으로 실행기 중지, stderr 를 남기지 않아 원인 미확인).
//  · server/codex-ai.js: 실패 오류에 종료 코드·stderr 줄 수(cutOff — 실행기 로그·서버 실패 글), stderr 끝(경로·토큰은 가림)은 AI 디버그 기록 codex.failed 에만
//    (12-13 규칙 — 지휘자 결정 12-19: 서버·실행기 로그로 보내지 않는다). 로그인이 풀린 꼴은 CODEX_AUTH_REQUIRED
//  · server/worker.js stopOnFailure: CODEX_FAILED 는 잇달아 2번일 때만 멈춘다(사이에 끝까지 돈 실행이 있으면 셈을 비운다). 고칠 수 없는 오류는 예전처럼 바로
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withAiDebug } from '../server/ai-debug.js';
import { CodexProposer } from '../server/codex-ai.js';
import { fakeCodex } from './helpers/codex-cli.mjs';
import { createApiWorker } from '../server/worker.js';
import { stderrTail, CODEX_AUTH_LOST } from '../server/codex-ai.js';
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
  return { srv, create, get };
}
const failed = () => Object.assign(new Error('Codex가 검토를 완료하지 못했습니다.'), { code: 'CODEX_FAILED', cutOff: 'CLI 종료 코드 2 · stderr 1줄(AI 디버그 기록)' });
function events(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return events(file);
    if (entry.name !== 'events.jsonl') return [];
    return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => ({ ...JSON.parse(line), folder: dir }));
  });
}

test('Codex 실패: 오류의 cutOff 는 종료 코드·줄 수만, 가린 stderr 끝은 AI 디버그 기록(codex.failed)에만', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-codex-failed-'));
  t.after(() => { assert.equal(path.dirname(dir), os.tmpdir()); fs.rmSync(dir, { recursive: true, force: true }); });
  const work = path.join(dir, 'work'); fs.mkdirSync(work);
  const launch = await fakeCodex(dir, { mode: 'fail' });
  const ai = new CodexProposer({ model: 'test' }, { tempRoot: work, resolveCommand: async () => launch });
  let err = null;
  try {
    await withAiDebug({ directory: path.join(dir, 'debug'), context: { docId: 'd', requestId: 7, attempt: 2 } }, () => ai.runMcp({ type: 'request', docId: 'd', requestId: 7, attempt: 2, surface: 'v3' },
      { url: 'http://localhost:8787/mcp', token: 'fake-token', session: 'test-session', brief: { surface: 'v3', doc_id: 'd', request_id: 7, attempt: 2, status: 'working', instruction: '실패 재현' } }));
  } catch (e) { err = e; }
  assert.equal(err?.code, 'CODEX_FAILED');
  assert.match(err.cutOff, /^CLI 종료 코드 2 · stderr 1줄\(AI 디버그 기록\)$/u);
  assert.equal(err.detail, undefined, 'stderr 원문은 오류에 싣지 않는다');
  assert.ok(!JSON.stringify({ m: err.message, c: err.cutOff }).includes('secret-token'));
  const rec = events(path.join(dir, 'debug')).find((e) => e.kind === 'codex.failed');
  assert.ok(rec, '디버그 기록 codex.failed');
  const body = JSON.stringify(rec) + (rec.file ? fs.readFileSync(path.join(rec.folder, rec.file), 'utf8') : '');
  assert.match(body, /private provider secret-token/u, '가린 stderr 끝은 디버그 기록에');
});

test('stderrTail: 마지막 줄 몇 개 · 경로·토큰·메일 가림 · 300자 · 로그인 풀림 꼴', () => {
  const t = stderrTail('시작\nError: at C:\\Users\\someone\\x.js line 3\nAuthorization: Bearer abcdefgh12345678\nmail a.b@c.org key sk-abcdefghijklmnop\n끝 줄');
  assert.equal(t, 'Error: at <경로> line 3 ⏎ Authorization: <토큰> ⏎ mail <메일> key <토큰> ⏎ 끝 줄');
  assert.ok(!/someone|abcdefgh|a\.b@c/.test(t));
  assert.ok([...stderrTail('가'.repeat(2000))].length <= 301);
  assert.equal(stderrTail(''), '');
  assert.ok(CODEX_AUTH_LOST.test('Error: 401 Unauthorized')); assert.ok(CODEX_AUTH_LOST.test('Please log in again')); assert.ok(!CODEX_AUTH_LOST.test('Error: model not found'));
});

test('CODEX_FAILED 한 번으로는 멈추지 않는다 — 잇달아 2번이면 멈추고 남은 대기열은 그대로 · 실패 글·실행기 로그에 종료 코드·줄 수만', { timeout: 60000 }, async (t) => {
  const { srv, create, get } = await setup(t);
  const lines = []; let calls = 0;
  const ai = { async runV2() { calls++; throw failed(); } };
  const r1 = await create('첫 요청'); const r2 = await create('둘째 요청'); const r3 = await create('셋째 요청');
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: '시험 실행기', timing, log: (l) => lines.push(String(l)) }).start();
  t.after(() => worker.stop());
  await until(async () => (await get(r1.rid)).status === 'failed', '첫 요청이 실패로 닫히지 않음');
  await until(() => worker.stopped && !worker.stats().active, '두 번 잇달아 실패한 뒤 실행기가 멈추지 않음');
  assert.equal(calls, 2);
  assert.deepEqual([(await get(r1.rid)).status, (await get(r2.rid)).status, (await get(r3.rid)).status], ['failed', 'failed', 'pending']);
  const e1 = (await get(r1.rid)).error;
  assert.match(e1, /CLI 종료 코드 2 · stderr 1줄\(AI 디버그 기록\)/u, e1);
  assert.ok(lines.some((l) => /잇달아 1번\) — 다음 요청은 계속 처리합니다/.test(l)), lines.join('\n'));
  assert.ok(lines.some((l) => /CLI 종료 코드 2 · stderr 1줄\(AI 디버그 기록\)/.test(l)), '실행기 로그에는 종료 코드·줄 수 ' + lines.join('\n'));
  assert.ok(!lines.some((l) => /stderr 끝/.test(l)), '실행기 로그에 stderr 원문을 싣지 않는다');
  assert.ok(lines.some((l) => /개인 AI 실행기를 중지합니다/.test(l)), lines.join('\n'));
});

test('사이에 끝까지 돈 실행이 있으면 셈을 비운다(실패 → 성공 → 실패 = 계속) · 로그인 풀림(CODEX_AUTH_REQUIRED)은 바로 멈춘다', { timeout: 60000 }, async (t) => {
  const { srv, create, get } = await setup(t);
  let n = 0;
  const ai = { async runV2(input, { signal, toolContext }) {
    n++;
    if (n === 2) { await toolContext.call('finish', { no_changes_reason: NO_CHANGES }, signal); return { finished: toolContext.finished, usage: { input: 1, output: 1 }, model: 'fake', execution: 'tool-agent' }; }
    if (n === 4) throw Object.assign(new Error('로그인'), { code: 'CODEX_AUTH_REQUIRED' });
    throw failed();
  } };
  const rs = [await create('1'), await create('2'), await create('3'), await create('4'), await create('5')];
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: '시험 실행기', timing, log() {} }).start();
  t.after(() => worker.stop());
  await until(() => worker.stopped && !worker.stats().active, '로그인 풀림 뒤 실행기가 멈추지 않음');
  assert.equal(n, 4);
  assert.deepEqual(await Promise.all(rs.map(async (r) => (await get(r.rid)).status)), ['failed', 'done', 'failed', 'failed', 'pending']);
});

test('구글 쪽(GOOGLE_CLI_FAILED)도 잇달아 2번 실패하면 멈추고 남은 대기열은 그대로 — 사용 한도에 걸렸을 때 요청을 모두 태우지 않게', { timeout: 60000 }, async (t) => {
  const { srv, create, get } = await setup(t); let calls = 0; const lines = [];
  const ai = { async runV2() { calls++; throw Object.assign(new Error('Antigravity가 작업을 완료하지 못했습니다.'), { code: 'GOOGLE_CLI_FAILED' }); } };
  const rs = [await create('첫 요청'), await create('둘째 요청'), await create('셋째 요청')];
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: '시험 실행기', timing, log: (l) => lines.push(String(l)) }).start(); t.after(() => worker.stop());
  await until(() => worker.stopped && !worker.stats().active, '두 번 잇달아 실패한 뒤 실행기가 멈추지 않음'); assert.equal(calls, 2);
  assert.deepEqual([(await get(rs[0].rid)).status, (await get(rs[1].rid)).status, (await get(rs[2].rid)).status], ['failed', 'failed', 'pending']);
  assert.ok(lines.some((l) => /잇달아 1번\) — 다음 요청은 계속 처리합니다/.test(l)), lines.join('\n'));
});
