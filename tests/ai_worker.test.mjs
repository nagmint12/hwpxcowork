// 실제 API 호출·사용자 data 없이 개인 worker ↔ 격리 REST/MCP/SSE 서버를 검증한다.
// 2026-12-03: MCP 는 v3 하나 — 실행기는 맡기·늘리기·실패를 실행기 제어 REST 로, 모델(여기서는 가짜 runV2)은 요청 내용(brief)을 받고
// 실행기가 연 v3 작업 도구(edit·finish·read)로 결과를 직접 저장·완료한다. 예전 최종 JSON 길(ai.run → 실행기가 propose_* 로 저장)과
// 그 길의 '같은 결과 다시 저장하지 않기'(stats.duplicated)·workerInput 은 지웠다 — 이어받은 요청은 brief.existing 으로 모델에 알린다
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { createApiWorker } from '../server/worker.js';
import { parseWorkerArgs } from '../scripts/ai-worker.mjs';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { runnerRest } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const timing = { pollMs: 100, backoffMs: 30, maxBackoffMs: 60, connectTimeoutMs: 3000, callTimeoutMs: 5000, deadMs: 3000 };
const NO_CHANGES = '이 시험 검토의 결론은 기존 문서를 고칠 필요가 없다는 것입니다.';
async function until(fn, message, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const value = await fn(); if (value) return value; await sleep(15); }
  assert.fail(message);
}
async function setup(config = {}, prepare = null) {
  const srv = await startServer({ ai: 'off', config });
  const doc = await (await HwpxDoc.load(fs.readFileSync(fixture('tool_memo_tracked.hwpx')))).flattened();
  if (prepare) { await prepare(doc); doc.acceptAll(); }
  const uploaded = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await doc.save()));
  const api = srv.api('a'); const D = `/api/docs/${uploaded.id}`;
  return { srv, api, id: uploaded.id, D, create: async (instruction, over = {}, user = 'a') => (await srv.api(user)(`${D}/requests`, {
    method: 'POST', body: { kind: 'review', target: { ref: 's0/p1' }, instruction, route: 'queue', ...over },
  })).request };
}
function makeWorker(srv, ai, options = {}) {
  return createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: '개인 시험 AI', timing, log() {}, ...options });
}
/**
 * 가짜 API 모델(runV2): script(brief, { call, signal, toolContext }) 가 실행기의 v3 작업 도구를 부른다(call = toolContext.call).
 * 끝내는 호출(edit 의 done·finish)이 없으면 실행기가 API_MCP_INCOMPLETE 로 실패를 알린다
 */
const v3ai = (script, extra = {}) => ({ ...extra, async runV2({ brief }, { signal, toolContext }) {
  const call = (name, args) => toolContext.call(name, args, signal);
  const out = await script(brief, { call, signal, toolContext });
  return { finished: toolContext.finished, usage: { input: 10, output: 5, modelCalls: 1, toolCalls: 1 }, model: 'fake-native-model', execution: 'tool-agent', ...(out || {}) };
} });
const finishNoChanges = (call) => call('finish', { no_changes_reason: NO_CHANGES });
/** 요청 내용의 문맥에서 그 문단 글(모델이 읽는 것과 같은 자료) */
const paraText = (brief, ref) => {
  const line = String(brief.context || '').split('\n').find((l) => l.startsWith(`[${ref}] `));
  return line ? line.slice(ref.length + 3).replace(/^〔[^〕]*〕 /, '') : null;
};
/** 대상 글이 문단에서 몇 번째 등장인지(겹친 등장 포함, 1부터) — 모델이 find 의 occurrence 를 정하는 셈 */
const occurrenceOf = (brief) => {
  const chars = [...paraText(brief, brief.target.ref)]; const find = [...brief.target.text]; let n = 0;
  for (let i = 0; i <= brief.target.start; i++) if (find.every((c, k) => chars[i + k] === c)) n++;
  return n;
};
const readRest = (worker) => (path, body = null) => worker.rest(body ? 'POST' : 'GET', path, body);

test('개인 worker 설정: 명시한 모델·개인 환경키만 사용하고, MCP v3 실행(runMcp·runV2)이 없는 처리자는 거절', () => {
  const opts = parseWorkerArgs(['--provider', 'chatgpt', '--model', 'my-model'], { HWPX_COWORK_TOKEN: 'personal-token', OPENAI_API_KEY: 'personal-api-key' });
  assert.equal(opts.provider, 'openai'); assert.equal(opts.key, 'personal-api-key');
  // 2026-12-21 --model 없이도 켠다 — 켜면 그 키의 모델 목록을 웹에 알리고, 요청마다 웹에서 고른 모델을 쓴다(코드에 모델 ID 없음)
  assert.equal(parseWorkerArgs(['--provider', 'gemini'], { GEMINI_API_KEY: 'x', HWPX_COWORK_TOKEN: 'y' }).model, undefined);
  assert.equal(parseWorkerArgs(['--provider', 'gemini', '--model', 'test'], { HWPX_COWORK_TOKEN: 'y', GOOGLE_API_KEY: 'fallback' }).key, 'fallback');
  assert.throws(() => createApiWorker({ url: 'https://x/mcp?token=secret', token: 'x', ai: v3ai(() => {}) }), /인증정보/);
  // 예전 최종 JSON 길(ai.run 만 있는 처리자)은 2026-12-03 지웠다
  assert.throws(() => createApiWorker({ url: 'https://x/mcp', token: 'x', ai: { run() {} } }), /runMcp 또는 runV2/);
});

test('개인 worker: snapshot·실시간 알림을 합쳐 내 요청만 FIFO 직렬 처리하고 본문 자동반영 없음', { timeout: 20000 }, async () => {
  const { srv, api, D, create } = await setup();
  const gate = deferred(); const inputs = []; let active = 0; let maxActive = 0;
  const ai = v3ai(async (brief, { call }) => {
    inputs.push(brief); active++; maxActive = Math.max(maxActive, active);
    if (inputs.length === 1) await gate.promise;
    active--;
    await call('edit', { ops: [{ op: 'replace', at: brief.target.ref, whole: true, with: `${paraText(brief, brief.target.ref)} 확인`, reason: '표현 보완' }], done: '표현을 보완했습니다.' });
  });
  const worker = makeWorker(srv, ai);
  try {
    const before = (await api(`${D}/paragraphs`)).map((p) => p.text);
    const one = await create('첫째'); const two = await create('둘째'); const other = await create('남의 요청', {}, 'b');
    worker.start();
    await until(() => inputs.length === 1, 'snapshot 첫 요청 실행');
    await until(async () => (await api('/api/agent/status')).me.online, 'worker 채널 접속');
    const three = await create('셋째', { route: 'agent' });
    assert.equal(three.route, 'agent');
    worker.wake(); worker.wake(); worker.wake();
    gate.resolve();
    await until(() => worker.stats().completed === 3, '세 요청 완료');
    assert.deepEqual(inputs.map((i) => i.instruction), ['첫째', '둘째', '셋째']);
    assert.ok(inputs.every((i) => i.surface === 'v3'), '요청 내용은 v3');
    assert.equal(maxActive, 1);
    for (const r of [one, two, three]) assert.equal((await api(`${D}/requests/${r.rid}`)).status, 'done');
    assert.equal((await api(`${D}/requests/${other.rid}`)).status, 'pending');
    const proposals = await api(`${D}/proposals`);
    assert.equal(proposals.length, 3); assert.ok(proposals.every((p) => p.status === 'pending'));
    assert.deepEqual((await api(`${D}/paragraphs`)).map((p) => p.text), before, '작업은 제안으로만 돌아옴');
  } finally { gate.resolve(); await worker.stop(); await srv.stop(); }
});

test('요청별 모델 설정: 지정한 실행기만 맡고 다시 요청에도 같은 값을 사용한다', { timeout: 15000 }, async () => {
  const { srv, api, id, D, create } = await setup();
  const calls = [];
  const codex = makeWorker(srv, v3ai(async function (brief, { call }) { calls.push({ instruction: brief.instruction, ...codexAi.settings }); await finishNoChanges(call); }, {
    runKind: 'codex',
    runSettings: { model: 'gpt-cli', effort: 'low', modelSelection: 'auto' },
    setRunSettings(settings) { this.settings = settings; },
  }));
  const codexAi = codex.ai;
  const other = makeWorker(srv, v3ai(async (brief, { call }) => { calls.push({ instruction: brief.instruction, worker: 'claude-code' }); await finishNoChanges(call); }, {
    runKind: 'claude-code',
    runSettings: { model: 'sonnet', effort: 'low' },
    setRunSettings() {},
  }));
  const runSettings = { kind: 'codex', model: 'gpt-chosen', effort: 'xhigh' };
  try {
    const bad = await api.res(`${D}/requests`, { method: 'POST', body: { kind: 'review', target: { ref: 's0/p1' },
      route: 'server', options: { runSettings } } });
    assert.equal(bad.status, 400);
    other.start();
    await until(async () => (await api('/api/agent/status')).me.sessions.some(s => s.runKind === 'claude-code'), '다른 실행기 연결');
    const chosen = await create('지정 모델', { route: 'auto', options: { runSettings } });
    assert.equal(chosen.route, 'queue');
    assert.deepEqual(chosen.options.runSettings, runSettings);
    // 실행기 제어 REST: 다른 종류의 실행기·종류를 밝히지 않은 예전 실행기는 맡지 못한다
    const rest = readRest(other);
    assert.equal((await rest('/api/agent/requests/claim', { doc_id: id, run_kind: 'claude-code' })).none, true);
    assert.equal((await rest('/api/agent/requests/claim', { doc_id: id })).none, true, '이전 실행기도 건너뜀');
    await assert.rejects(rest(`/api/docs/${id}/requests/${chosen.rid}/start`, { attempt: 1 }), { code: 'AI_RUN_REQUIRED' });

    codex.start();
    await until(() => codex.stats().completed === 1, '지정한 실행기가 대기 요청 완료');
    await until(async () => (await api('/api/agent/status')).me.sessions.some(s => s.runKind === 'codex'), '지정 실행기 연결');
    const delivered = await create('연결된 실행기', { route: 'auto', options: { runSettings } });
    assert.equal(delivered.route, 'agent');
    assert.equal(delivered.delivery.session, codex.session);
    await until(() => codex.stats().completed === 2, '전달된 요청 완료');
    await api(`${D}/requests/${chosen.rid}/retry`, { method: 'POST' });
    await until(() => codex.stats().completed === 3, '재시도 완료');
    assert.deepEqual(calls, ['지정 모델', '연결된 실행기', '지정 모델'].map(instruction => ({
      instruction, model: 'gpt-chosen', effort: 'xhigh', modelSelection: 'manual',
    })));
    assert.deepEqual((await api('/api/me/ai-run')).settings, {});
  } finally { await Promise.all([codex.stop(), other.stop()]); await srv.stop(); }
});

test('개인 worker: 취소 신호가 늦은 AI 결과를 버리고 다음 요청을 처리', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup(); const late = deferred(); const inputs = [];
  const worker = makeWorker(srv, v3ai(async (brief, { call, signal }) => {
    inputs.push({ brief, signal });
    if (inputs.length === 1) { await late.promise; await call('edit', { ops: [{ op: 'memo', at: 's0/p1', text: '늦게 온 결과' }], done: '늦은 결과' }); return; }
    await finishNoChanges(call);
  }));
  try {
    worker.start(); await until(async () => (await api('/api/agent/status')).me.online, 'worker online');
    const first = await create('취소할 요청', { route: 'agent' });
    await until(() => inputs.length === 1, 'AI 시작');
    await api(`${D}/requests/${first.rid}/cancel`, { method: 'POST' });
    await until(() => inputs[0].signal.aborted, 'provider signal 취소');
    late.resolve();
    const next = await create('다음 요청', { route: 'agent' });
    await until(() => worker.stats().completed === 1, '다음 요청 완료');
    assert.equal((await api(`${D}/requests/${first.rid}`)).status, 'cancelled');
    assert.equal((await api(`${D}/requests/${next.rid}`)).status, 'done');
    await sleep(100);
    assert.ok(!(await api(`${D}/memos`)).some((m) => m.text.includes('늦게 온 결과')));
  } finally { late.resolve(); await worker.stop(); await srv.stop(); }
});

// [2026-12-29 사용자 지시 '실제 원인이 보이게 고쳐주고 임의로 변경하지 않도록'] 원문을 버리고 '로그인·API 키·모델을 확인하세요' 로 바꿔 적던 것 → 원문은 요청한 사람·관리자에게만,
// 다른 참여자에게는 사실만(server/provider-error.js). 비밀값은 여전히 저장·로그 어디에도 남기지 않는다
test('개인 worker: API 오류를 실패로 알리고 비밀값은 저장·로그에 남기지 않음 — 오류 원문은 요청한 사람에게만', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup(); const logs = [];
  const secret = `secret-api-key ${srv.tokens.a}`;
  const usage = { input: 123, output: 17, modelCalls: 2, toolCalls: 1 };
  const worker = makeWorker(srv, { async runV2() { throw Object.assign(new Error(`Provider raw private document: ${secret}`), { usage, model: 'failed-native-api-model', execution: 'tool-agent' }); } }, { log: (line) => logs.push(line) });
  try {
    const req = await create('실패 검증'); worker.start();
    const failed = await until(async () => { const view = await api(`${D}/requests/${req.rid}`); return view.status === 'failed' && view; }, '실패 상태 기록');
    assert.match(failed.error, /^실행기 안에서 오류가 났습니다\(Error\) — 원문: Provider raw private document: secret-api-key <키>$/);
    const other = await srv.api('b')(`${D}/requests/${req.rid}`); assert.equal(other.error, '실행기 안에서 오류가 났습니다(Error)'); assert.ok(!JSON.stringify([other, await srv.api('b')(D)]).includes('raw private'), '다른 참여자에게는 원문이 가지 않는다');
    assert.ok(!JSON.stringify(failed).includes(srv.tokens.a)); assert.ok(!logs.join('\n').includes(srv.tokens.a)); assert.match(logs.join('\n'), /개인 AI 처리에 실패했습니다: 실행기 안에서 오류가 났습니다\(Error\)/);
    // 디스크에 남은 문서 기록(meta·이력)에도 토큰이 없다 — AI 디버그 기록(runtime/)은 예전부터 받은 그대로 두는 비공개 자리라 뺀다
    const files = fs.readdirSync(srv.dataDir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && !/[\\/]runtime([\\/]|$)/.test(x.parentPath) && /\.(json|jsonl|log|txt)$/.test(x.name)).map((x) => path.join(x.parentPath, x.name));
    const text = files.map((f) => fs.readFileSync(f, 'utf8')); assert.ok(text.some((x) => x.includes('errorSource')), '원문 칸은 저장된다'); assert.deepEqual(files.filter((_, i) => text[i].includes(srv.tokens.a)), []);
    assert.deepEqual(failed.usage, usage); assert.equal(failed.model, 'failed-native-api-model'); assert.equal(failed.execution, 'tool-agent');
    assert.ok(!JSON.stringify(failed).includes(secret));
    assert.ok(!logs.join('\n').includes(secret));
    await sleep(150); assert.equal(worker.stats().failed, 1, '실패한 요청을 무한 재호출하지 않음');
  } finally { await worker.stop(); await srv.stop(); }
});

test('개인 worker: 첨부 자료는 모델이 read 로 읽고, 이어받은 요청은 요청 내용에 이미 낸 결과를 알린다', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup(); const inputs = []; const reads = [];
  const worker = makeWorker(srv, v3ai(async (brief, { call }) => {
    inputs.push(brief);
    const aid = brief.attachments[0].id;
    reads.push(await call('read', { view: 'attachment', id: aid }));
    // 이미 낸 결과(existing)를 보고 남은 일만 — 같은 제안·의견을 다시 내지 않는다
    reads.push(await call('read', { view: 'proposals' }));
    await call('finish', { summary: '이미 낸 제안과 의견으로 충분합니다.' });
  }));
  try {
    const att = await api(`${D}/attachments`, { method: 'POST', body: Buffer.from('첨부 검증 자료: 123'), headers: { 'x-file-name': encodeURIComponent('근거.txt') } });
    const req = await create('이어받기', { attachments: [att.aid] });
    const text = (await api(`${D}/paragraphs`)).find((p) => p.ref === 's0/p1').text;
    await api(`${D}/proposals`, { method: 'POST', body: { rid: req.rid, ref: 's0/p1', find: text, replace: '이미 제안한 글' } });
    await api(`${D}/memos`, { method: 'POST', body: { rid: req.rid, ref: 's0/p1', text: '근거 확인 필요' } });
    worker.start(); await until(() => worker.stats().completed === 1, '부분 결과 이어받아 완료');
    assert.deepEqual(inputs[0].attachments.map((a) => [a.id, a.name]), [[att.aid, '근거.txt']]);
    assert.match(JSON.stringify(reads[0].content), /첨부 검증 자료: 123/);
    assert.equal(inputs[0].existing.proposals, 1); assert.equal(inputs[0].existing.memos, 1); assert.match(inputs[0].existing.note, /이어받은 요청/);
    assert.match(JSON.stringify(reads[1].content), /이미 제안한 글/);
    assert.equal((await api(`${D}/requests/${req.rid}`)).status, 'done');
    assert.equal((await api(`${D}/proposals`)).filter((p) => p.rid === req.rid).length, 1);
    assert.equal((await api(`${D}/memos`)).filter((m) => m.link?.type === 'comment' && m.link.rid === req.rid).length, 1);
  } finally { await worker.stop(); await srv.stop(); }
});

test('개인 worker: 긴 AI 실행 중 lease를 갱신해 다른 세션의 중복 선점 차단', { timeout: 15000 }, async () => {
  const { srv, api, D, create, id } = await setup({ agents: { leaseMinutes: 0.007, othersCanTake: false } });
  const gate = deferred(); let called = false;
  const worker = makeWorker(srv, v3ai(async (brief, { call }) => { called = true; await gate.promise; await finishNoChanges(call); }));
  try {
    const req = await create('오래 걸리는 작업'); worker.start(); await until(() => called, '실행 시작');
    await sleep(800);
    // 다른 실행기 세션이 같은 요청을 맡으려 하면(실행기 제어 REST) 선점 중이라 거절된다
    await assert.rejects(runnerRest(srv, 'a', 'competingWorker1').start(id, req.rid, { attempt: 1 }), { code: 'CLAIMED' });
    gate.resolve(); await until(() => worker.stats().completed === 1, 'lease 유지한 작업 완료');
    assert.equal((await api(`${D}/requests/${req.rid}`)).status, 'done');
  } finally { gate.resolve(); await worker.stop(); await srv.stop(); }
});

test('개인 worker: 알림 연결이 끊겨도 재접속 snapshot으로 누락된 대기 요청을 복구', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup();
  const worker = makeWorker(srv, v3ai((brief, { call }) => finishNoChanges(call)), { timing: { ...timing, pollMs: 60000, backoffMs: 300 } });
  try {
    worker.start(); await until(async () => (await api('/api/agent/status')).me.online, '첫 SSE 연결');
    worker.sseController.abort();
    await until(async () => !(await api('/api/agent/status')).me.online, 'SSE 연결 끊김');
    const req = await create('끊긴 사이 들어온 요청');
    await until(() => worker.stats().completed === 1, '재접속 snapshot 처리');
    assert.equal((await api(`${D}/requests/${req.rid}`)).status, 'done');
    assert.ok(worker.stats().reconnects >= 1);
  } finally { await worker.stop(); await srv.stop(); }
});

test('개인 worker: 기본은 단일 추천, 명시 비교만 묶음·같은 글의 선택 위치 보존, 재시도에는 이미 낸 묶음을 알린다', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup(); const briefs = [];
  const worker = makeWorker(srv, v3ai(async (brief, { call }) => {
    briefs.push(brief);
    assert.equal(brief.target.text, '낱말');
    if (brief.existing?.proposals) { await call('finish', { summary: '이미 낸 비교안으로 충분합니다.' }); return; }
    const count = brief.options?.count || 1; const occurrence = occurrenceOf(brief);
    const ops = count > 1
      ? [{ op: 'alternatives', at: brief.target.ref, find: brief.target.text, occurrence, options: Array.from({ length: count }, (_, i) => ({ text: `대안${i + 1}`, reason: '서로 다른 문장' })) }]
      : [{ op: 'replace', at: brief.target.ref, find: brief.target.text, occurrence, with: '대안1', reason: '한 가지 추천' }];
    await call('edit', { ops, done: '안을 냈습니다.' });
  }));
  try {
    const text = (await api(`${D}/paragraphs`)).find((p) => p.ref === 's0/p1').text;
    const start = [...text.slice(0, text.lastIndexOf('낱말'))].length;
    const target = { ref: 's0/p1', start, end: start + 2 };
    const compare = await create('비교 세 가지', { kind: 'suggest', target, options: { count: 3 } });
    const single = await create('한 가지 추천', { kind: 'suggest', target });
    worker.start(); await until(() => worker.stats().completed === 2, '비교·단일 요청 완료');
    let proposals = await api(`${D}/proposals`);
    const group = proposals.filter((p) => p.rid === compare.rid);
    assert.equal(group.length, 3); assert.equal(new Set(group.map((p) => p.gid)).size, 1); assert.ok(group[0].gid);
    assert.ok(group.every((p) => p.occurrence === 2), '반복된 문자열의 두 번째 선택 위치');
    const one = proposals.filter((p) => p.rid === single.rid);
    assert.equal(one.length, 1); assert.equal(one[0].gid, undefined); assert.equal(one[0].occurrence, 2);
    await api(`${D}/requests/${compare.rid}/retry`, { method: 'POST' });
    worker.wake(); await until(() => worker.stats().completed === 3, '같은 요청 재시도');
    assert.equal(briefs.at(-1).existing?.proposals, 3, '다시 요청한 시도에는 이미 낸 묶음을 알린다');
    proposals = await api(`${D}/proposals`);
    assert.equal(proposals.filter((p) => p.rid === compare.rid).length, 3, '이미 저장한 비교안 묶음은 다시 만들지 않음');
  } finally { await worker.stop(); await srv.stop(); }
});

test('개인 worker: 문단·표 결과는 제안으로 저장하고, 재시도에는 이미 낸 결과를 알린다', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup(); const briefs = [];
  const worker = makeWorker(srv, v3ai(async (brief, { call }) => {
    briefs.push(brief);
    if (brief.existing?.proposals) { await call('finish', { summary: '이미 낸 결과로 충분합니다.' }); return; }
    await call('edit', { ops: [
      { op: 'insert', after: 's0/p1', text: '새로운 설명 문단', reason: '설명 추가' },
      { op: 'table', after: 's0/p1', rows: [['구분', '값'], ['근거', '12']], caption: '근거 정리', header_rows: 1, reason: '근거 비교' },
    ], done: '설명과 근거표를 냈습니다.' });
  }));
  try {
    const before = (await api(`${D}/paragraphs`)).map((p) => p.text);
    const req = await create('설명과 근거표'); worker.start();
    await until(() => worker.stats().completed === 1, '문단·표 결과 저장');
    let proposals = (await api(`${D}/proposals`)).filter((p) => p.rid === req.rid);
    assert.deepEqual(proposals.map((p) => p.type), ['insert', 'table']);
    assert.ok(proposals.every((p) => p.status === 'pending'));
    assert.deepEqual((await api(`${D}/paragraphs`)).map((p) => p.text), before);
    await api(`${D}/requests/${req.rid}/retry`, { method: 'POST' });
    worker.wake(); await until(() => worker.stats().completed === 2, '재시도 완료');
    assert.equal(briefs.at(-1).existing?.proposals, 2);
    proposals = (await api(`${D}/proposals`)).filter((p) => p.rid === req.rid);
    assert.equal(proposals.length, 2);
  } finally { await worker.stop(); await srv.stop(); }
});

test('개인 worker: 겹쳐 나오는 문자열도 엔진과 같은 등장 순번으로 선택 위치를 보존', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup({}, (doc) => doc.mergeParagraphText('s0/p1', 'aaaa', { author: '시험 준비' }));
  const worker = makeWorker(srv, v3ai(async (brief, { call }) => {
    assert.equal(brief.target.text, 'aa');
    await call('edit', { ops: [{ op: 'replace', at: brief.target.ref, find: brief.target.text, occurrence: occurrenceOf(brief), with: 'bb', reason: '선택한 마지막 두 글자 교체' }], done: '고쳤습니다.' });
  }));
  try {
    const req = await create('선택한 부분만 고치기', { kind: 'suggest', target: { ref: 's0/p1', start: 2, end: 4 } });
    worker.start(); await until(() => worker.stats().completed === 1, '겹친 문자열 제안 완료');
    const proposal = (await api(`${D}/proposals`)).find((p) => p.rid === req.rid);
    assert.equal(proposal.occurrence, 3, 'aaaa 안의 aa는 0·1·2에서 등장하므로 마지막은 세 번째');
    assert.equal((await api(`${D}/paragraphs`)).find((p) => p.ref === 's0/p1').text, 'aaaa');
    await api(`${D}/proposals/${proposal.pid}/apply`, { method: 'POST' });
    assert.equal((await api(`${D}/paragraphs`)).find((p) => p.ref === 's0/p1').text, 'aabb');
  } finally { await worker.stop(); await srv.stop(); }
});

test('개인 worker: 비교안 일부를 저장하지 못하면 완료로 숨기지 않는다 — edit 는 한 호출을 다 저장하거나 하나도 저장하지 않는다', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup(); const receipts = [];
  const worker = makeWorker(srv, v3ai(async (brief, { call }) => {
    receipts.push(await call('edit', { ops: [{ op: 'alternatives', at: brief.target.ref, find: brief.target.text, occurrence: occurrenceOf(brief), options: [
      { text: brief.target.text, reason: '원문과 같아서 저장할 수 없는 안' },
      { text: '저장할 수 있는 첫째 안', reason: '표현 보완' },
      { text: '저장할 수 있는 둘째 안', reason: '다른 표현' },
    ] }], done: '비교안을 냈습니다.' }));
  }));
  try {
    const text = (await api(`${D}/paragraphs`)).find((p) => p.ref === 's0/p1').text;
    const start = [...text.slice(0, text.indexOf('낱말'))].length;
    const req = await create('비교안을 만들어 주세요', { kind: 'suggest', target: { ref: 's0/p1', start, end: start + 2 }, options: { count: 3 } });
    worker.start();
    await until(async () => (await api(`${D}/requests/${req.rid}`)).status === 'failed', '저장 실패를 실패로 표시');
    assert.equal(worker.stats().completed, 0);
    const saved = (await api(`${D}/proposals`)).filter((p) => p.rid === req.rid);
    const receipt = JSON.parse(receipts[0].content[0].text);
    assert.ok(receipt.failed?.length || receipt.apply_failed?.length || receipts[0].isError, `영수증에 실패가 있다: ${receipts[0].content[0].text.slice(0, 300)}`);
    assert.equal(saved.length, 0, '실패한 호출은 아무것도 저장하지 않는다(원자적)');
    assert.match((await api(`${D}/requests/${req.rid}`)).error, /끝내는 도구/);
  } finally { await worker.stop(); await srv.stop(); }
});

test('개인 worker: 취소 알림을 못 받은 뒤 즉시 재시도해도 옛 AI 결과를 새 시도에 쓰지 않음', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup(); const gate = deferred(); let calls = 0;
  const worker = makeWorker(srv, v3ai(async (brief, { call }) => {
    calls++;
    if (calls === 1) { await gate.promise; await call('edit', { ops: [{ op: 'memo', at: 's0/p1', text: '옛 시도의 늦은 결과' }], done: '옛 결과' }); return; }
    await call('edit', { ops: [{ op: 'memo', at: 's0/p1', text: '새 시도의 올바른 결과' }], done: '새 결과' });
  }), { timing: { ...timing, backoffMs: 3000, maxBackoffMs: 3000 } });
  try {
    worker.start(); await until(async () => (await api('/api/agent/status')).me.online, 'SSE online');
    const req = await create('취소 후 다시 요청', { route: 'agent' }); await until(() => calls === 1, '옛 실행 시작');
    worker.sseController.abort(); await until(async () => !(await api('/api/agent/status')).me.online, '취소 알림을 받지 못하는 상태');
    await api(`${D}/requests/${req.rid}/cancel`, { method: 'POST' });
    await api(`${D}/requests/${req.rid}/retry`, { method: 'POST' }); gate.resolve();
    await until(() => worker.stats().completed === 1, '새 시도 완료');
    const comments = (await api(`${D}/memos`)).filter((m) => m.link?.type === 'comment' && m.link.rid === req.rid);
    assert.equal(comments.length, 1); assert.match(comments[0].body, /새 시도의 올바른 결과/);
    assert.equal(calls, 2); assert.equal(worker.stats().cancelled, 1);
  } finally { gate.resolve(); await worker.stop(); await srv.stop(); }
});

test('개인 worker: 저장 직전 취소·재시도 경합도 expected_attempt를 서버 트랜잭션에서 차단', { timeout: 15000 }, async () => {
  const { srv, api, D, create } = await setup(); let calls = 0; let raced = false; let req; let worker;
  const sentAttempts = [];
  const fetchImpl = async (url, options = {}) => {
    const request = typeof options.body === 'string' ? JSON.parse(options.body) : null;
    if (request?.method === 'tools/call' && request.params?.name === 'edit') {
      sentAttempts.push(request.params.arguments.expected_attempt);
      if (!raced) {
        raced = true;
        worker.sseController.abort(); await until(async () => !(await api('/api/agent/status')).me.online, '경합 중 취소 알림 차단');
        await api(`${D}/requests/${req.rid}/cancel`, { method: 'POST' });
        await api(`${D}/requests/${req.rid}/retry`, { method: 'POST' });
      }
    }
    return fetch(url, options);
  };
  worker = makeWorker(srv, v3ai(async (brief, { call }) => {
    calls++;
    await call('edit', { ops: [{ op: 'replace', at: brief.target.ref, whole: true, with: calls === 1 ? '옛 시도 제안' : '새 시도 제안', reason: '경합 시험' }], done: '제안했습니다.' });
  }), { fetchImpl, timing: { ...timing, backoffMs: 3000, maxBackoffMs: 3000 } });
  try {
    req = await create('저장 직전 다시 요청'); worker.start();
    await until(() => worker.stats().completed === 1, '새 시도만 완료');
    const proposals = (await api(`${D}/proposals`)).filter((p) => p.rid === req.rid);
    assert.equal(proposals.length, 1); assert.equal(proposals[0].replace, '새 시도 제안');
    assert.deepEqual(sentAttempts, [1, 2]);
    assert.equal(worker.stats().cancelled, 1); assert.equal(worker.stats().failed, 0);
  } finally { await worker.stop(); await srv.stop(); }
});


test('worker는 빈 결과를 완료로 숨기지 않고 변경 불필요 검토는 명시한 사유로만 완료한다', { timeout: 15000 }, async () => {
  const { srv, api, D, id, create } = await setup();
  let noChangesReason; const outs = [];
  const worker = makeWorker(srv, v3ai(async (brief, { call }) => {
    outs.push(await call('finish', { summary: '보고서 작성을 완료했습니다.', ...(noChangesReason ? { no_changes_reason: noChangesReason } : {}) }));
  }));
  const claim = async () => {
    const got = await worker.rest('POST', '/api/agent/requests/claim', { doc_id: id });
    return { docId: got.doc_id, rid: got.request_id, attempt: Number(got.attempt) || 1, claim: { expires: got.expires ?? null } };
  };
  try {
    const missing = await create('본문과 표, 그림을 실제로 작성해 주세요.', { kind: 'instruct' });
    await worker.process(await claim());
    assert.ok(outs[0].isError, '결과 없는 완료 주장은 서버가 거절');
    const failed = await api(`${D}/requests/${missing.rid}`);
    assert.equal(failed.status, 'failed'); assert.match(failed.error, /끝내는 도구/);
    assert.equal((await api(`${D}/proposals`)).length, 0);
    noChangesReason = '대상 원문의 내용과 서식이 검토 기준을 충족해 변경할 사항이 없습니다.';
    const review = await create('기존 원문을 검토해 변경이 필요한지 확인해 주세요.');
    await worker.process(await claim());
    const done = await api(`${D}/requests/${review.rid}`);
    assert.equal(done.status, 'done'); assert.match(done.summary, /문서 변경 없음/); assert.ok(done.summary.includes(noChangesReason));
    // 2026-12-23: AI 의 답은 지우지 않는다(질문의 답이 사라졌다) — 대신 '문서 변경 없음: 사유'가 늘 함께 남는다
    assert.equal(done.summary, `보고서 작성을 완료했습니다.\n\n(문서 변경 없음: ${noChangesReason})`);
    assert.equal(worker.stats().failed, 1); assert.equal(worker.stats().completed, 1);
  } finally { await worker.stop(); await srv.stop(); }
});
