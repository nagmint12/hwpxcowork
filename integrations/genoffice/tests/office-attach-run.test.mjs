// office(DOCX·PPTX·XLSX) 요청의 첨부·모델 설정·실행기 처리(2026-12-01 — 사용자 지시 'HWPX 처럼 첨부·모델 설정, 기계적으로, HWPX MCP 에는 영향 없이').
//  - 첨부: 올리기·문서 보기의 attachments·요청에 붙이기(목록만)·MCP read(view='attachment')(글은 나눠 읽기, 그림은 그대로)·지우면 '지워짐'
//  - 모델 설정: options.runSettings(server/ai-run.js requestSettings 그대로) — Codex·Claude Code·Gemini CLI·Antigravity·API 실행기, 그 종류의 실행기만 맡는다
//  - 실행기(server/worker.js office 갈래): HWPX 대기열이 빈 뒤 REST 로 맡고(요청 내용 brief = 종류별 MCP task 응답과 같은 꼴), 요청 설정을 적용해 모델(가짜)을
//    job.type 'office'·job.kind 로 띄움 → 같은 세션으로 그 종류의 MCP 서버(/mcp/<종류>)에 붙어 첨부를 읽고 finish. 맡은 시간 늘리기·사용량은 REST
//  - 브리지(server/codex-mcp.js) office 정책: 다섯 도구(task·read·ask·edit·finish)만, doc_id·request_id·expected_attempt 고정, 주소는 /mcp/<종류> / HWPX 작업 검사는 그대로
// 실제 server/index.js 를 임시 config(office 켬)·임시 data·빈 포트로. 모델·네트워크 호출 없음.
// 실행: runtime\node.exe --test integrations/genoffice/tests/office-attach-run.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../../../tests/helpers/server.mjs';
import { OFFICE_BLANK, officeBlankAvailable } from '../../../server/office.js';
import { createApiWorker } from '../../../server/worker.js';
import { validateCodexJob, codexToolPolicy, createCodexMcpBridge, officeMcpUrl } from '../../../server/codex-mcp.js';
import { codexExecArgs } from '../../../server/codex-ai.js';
import { claudeArgs } from '../../../server/claude-cli-ai.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { officeMcpPrompt, officeSystemInstructions, officeBriefMatches } from '../../../server/office-agent-prompt.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, message, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(50); }
  assert.fail(message);
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function mcp(srv, who, { session, agent = 'ChatGPT (Codex)', kind = 'docx' } = {}) {
  const url = new URL(`${srv.base}/mcp/${kind}`); url.searchParams.set('agent', agent);
  const client = new Client({ name: 'office-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { Authorization: `Bearer ${srv.tokens[who]}`, ...(session ? { 'X-Hwpx-Agent-Session': session } : {}) } } }));
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    const txt = (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
    return { r, txt, code: /^오류\(([A-Za-z_]+)\)/.exec(txt)?.[1] || null, json: (() => { try { return JSON.parse(txt); } catch { return null; } })() };
  };
  return { client, call };
}

async function setup(t) {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const h = (who) => ({ Authorization: `Bearer ${srv.tokens[who]}` });
  const up = await fetch(`${srv.base}/api/office?space=private`, { method: 'POST', body: await OFFICE_BLANK.docx(), headers: { ...h('a'), 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('보고서.docx') } });
  const doc = await up.json();
  assert.equal(up.status, 201, JSON.stringify(doc));
  const attach = async (name, bytes, who = 'a') => {
    const r = await fetch(`${srv.base}/api/office/${doc.id}/attachments`, { method: 'POST', body: bytes, headers: { ...h(who), 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) } });
    return { status: r.status, body: await r.json() };
  };
  const request = async (body, who = 'a') => {
    const r = await fetch(`${srv.base}/api/office/${doc.id}/requests`, { method: 'POST', body: JSON.stringify(body), headers: { ...h(who), 'Content-Type': 'application/json' } });
    return { status: r.status, body: await r.json() };
  };
  return { srv, doc, h, attach, request, get: () => srv.api('a')(`/api/office/${doc.id}`) };
}

test('office 첨부·모델 설정: 올리기·요청에 붙이기·실행기 종류별 맡기(요청 내용 brief)·첨부 읽기·맡은 시간 늘리기·사용량·끝내기', { skip: officeBlankAvailable('docx') ? false : '빈 문서 생성기 묶음 없음 — 미검증' }, async (t) => {
  const { srv, doc, h, attach, request, get } = await setup(t);
  // 첨부 올리기 → 문서 보기의 attachments
  const memo = 'A'.repeat(50) + '\n첨부 본문 둘째 줄';
  const a1 = await attach('자료.txt', Buffer.from(memo, 'utf8'));
  assert.equal(a1.status, 200, JSON.stringify(a1.body));
  assert.equal(a1.body.name, '자료.txt'); assert.equal(a1.body.kind, 'text'); assert.ok(a1.body.text?.chars > 0);
  const a2 = await attach('그림.png', PNG);
  assert.equal(a2.body.kind, 'image');
  assert.deepEqual((await get()).attachments.map((a) => a.aid), [a1.body.aid, a2.body.aid]);
  assert.equal((await attach('빈.txt', Buffer.alloc(0))).status, 400);
  const dl = await fetch(`${srv.base}/api/office/${doc.id}/attachments/${a1.body.aid}`, { headers: h('a') });
  assert.equal(await dl.text(), memo);
  assert.equal(dl.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await attach('x.txt', Buffer.from('x'), 'b')).status, 404);

  // 요청: 첨부 + 모델 설정(Codex·Claude Code·Gemini CLI·Antigravity·API 실행기). 없는 첨부는 거절
  const run = { kind: 'codex', model: 'gpt-office-test', effort: 'high' };
  const r1 = await request({ text: '자료를 보고 첫 문단을 정리해 주세요', mode: 'edit', attachments: [a1.body.aid, a2.body.aid], options: { runSettings: run } });
  assert.equal(r1.status, 201, JSON.stringify(r1.body));
  assert.deepEqual(r1.body.options, { runSettings: run });
  assert.deepEqual(r1.body.attachments.map((a) => a.name), ['자료.txt', '그림.png']);
  assert.equal((await request({ text: 'x', options: { runSettings: { kind: 'antigravity', model: 'gemini-4-neon-high', effort: 'high' } } })).status, 201);
  assert.equal((await request({ text: 'x', options: { runSettings: { kind: 'gemini-cli', model: 'auto' } } })).status, 201);
  assert.equal((await request({ text: 'x', options: { runSettings: { kind: 'api', model: 'm' } } })).status, 201);
  assert.equal((await request({ text: 'x', options: { runSettings: { kind: 'unknown', model: 'm' } } })).status, 400);
  assert.equal((await request({ text: 'x', attachments: ['a99'] })).status, 404);
  const r2 = await request({ text: '', mode: 'ask', attachments: [a1.body.aid] });
  assert.equal(r2.status, 201, JSON.stringify(r2.body));
  assert.equal((await request({ text: '  ' })).status, 400);

  // 맡기(REST): 종류 없는 맡기는 모델을 지정한 요청을 건너뛴다 → 지정 없는 r2. 응답 = { doc, kind, rid, attempt, expires, run_settings, brief }
  const S1 = 'runnerSessionOne'; const S2 = 'runnerSessionTwo';
  const claim = async (body, session = S1) => (await fetch(`${srv.base}/api/office-agent/claim`, { method: 'POST', body: JSON.stringify({ format: 2, ...body }), headers: { ...h('a'), 'Content-Type': 'application/json', 'X-Hwpx-Agent-Session': session } })).json();
  // 옛 실행기(format 표시 없음 — 12:22 판)는 맡지 않는다(맡아 놓고 처리하지 못해 요청이 묶이지 않게)
  const old = await (await fetch(`${srv.base}/api/office-agent/claim`, { method: 'POST', body: JSON.stringify({ agent: '옛 실행기' }), headers: { ...h('a'), 'Content-Type': 'application/json', 'X-Hwpx-Agent-Session': 'oldRunner' } })).json();
  assert.equal(old.none, true); assert.match(old.update, /다시 켜/);
  assert.equal((await get()).requests.every((r) => r.status === 'pending'), true, '옛 실행기의 맡기는 아무것도 맡지 않는다');
  const t2 = await claim({ agent: '시험 실행기' });
  assert.equal(t2.rid, r2.body.rid); assert.equal(t2.kind, 'docx'); assert.equal(t2.attempt, 1); assert.ok(Date.parse(t2.expires) > Date.now());
  assert.equal(t2.brief.request_id, r2.body.rid); assert.equal(t2.brief.mode, 'ask');
  assert.equal((await claim({ agent: '시험 실행기' })).none, true, '모델을 지정한 요청은 종류 없는 실행기가 맡지 않는다');
  assert.equal((await claim({ run_kind: 'claude-code', agent: '시험 실행기' })).none, true, '다른 종류의 실행기는 맡지 않는다');
  const t1 = await claim({ run_kind: 'codex', agent: '시험 실행기' });
  assert.equal(t1.rid, r1.body.rid);
  assert.deepEqual(t1.run_settings, run);
  const b = t1.brief;
  assert.deepEqual([b.surface, b.kind, b.doc_id, b.request_id, b.attempt, b.instruction], ['office', 'docx', doc.id, r1.body.rid, 1, '자료를 보고 첫 문단을 정리해 주세요']);
  assert.deepEqual(b.attachments.map((a) => [a.id, a.name, a.kind]), [[a1.body.aid, '자료.txt', 'text'], [a2.body.aid, '그림.png', 'image']]);
  assert.ok(b.map && b.todo.includes("read(view='attachment'"), JSON.stringify(b).slice(0, 400));
  assert.equal(JSON.stringify(t1).includes(S1), false, '실행기 세션은 내보내지 않는다');
  assert.equal((await claim({ agent: 'x' }, 'bad session!')).error, 'BAD_SESSION');

  // 같은 실행기 세션의 모델 연결(에이전트 이름이 달라도) = 첨부 읽기·끝내기 됨. 다른 세션은 쓰기에서 NOT_OWNER
  const other = await mcp(srv, 'a', { session: S2 });
  t.after(() => other.client.close());
  assert.equal((await other.call('finish', { doc_id: doc.id, request_id: t1.rid, expected_attempt: 1, summary: 'x' })).code, 'NOT_OWNER');
  const model = await mcp(srv, 'a', { session: S1, agent: 'Claude Code' });
  t.after(() => model.client.close());
  // 2026-12-03 새 파일 만들기 create_file 이 더해졌다(server/office-mcp.js)
  assert.deepEqual((await model.client.listTools()).tools.map((x) => x.name), ['task', 'read', 'ask', 'edit', 'create_file', 'finish', 'save_result_file']);
  assert.deepEqual((await model.call('read', { doc_id: doc.id, view: 'attachments' })).json.map((a) => a.aid), [a1.body.aid, a2.body.aid]);
  const part = await model.call('read', { doc_id: doc.id, view: 'attachment', id: a1.body.aid, max_chars: 20 });
  assert.equal(part.json.text, 'A'.repeat(20)); assert.equal(part.json.next_from, 20);
  const rest = await model.call('read', { doc_id: doc.id, view: 'attachment', id: a1.body.aid, from: part.json.next_from, max_chars: 100000 });
  assert.equal(part.json.text + rest.json.text, memo); assert.equal(rest.json.next_from, null);
  const img = await model.call('read', { doc_id: doc.id, view: 'attachment', id: a2.body.aid });
  assert.equal(img.r.content[0].type, 'image'); assert.equal(img.r.content[0].mimeType, 'image/png');
  assert.equal((await model.call('read', { doc_id: doc.id, view: 'attachment', id: 'a99' })).code, 'NO_ATTACHMENT');

  // 상태·맡은 시간 늘리기(REST — 그 세션만·시도 번호 확인)·사용량·끝내기
  const base = `${srv.base}/api/office-agent/${doc.id}/requests/${t1.rid}`;
  const st = await (await fetch(base, { headers: { ...h('a'), 'X-Hwpx-Agent-Session': S1 } })).json();
  assert.deepEqual(st, { status: 'working', mine: true, attempt: 1 });
  const post = (sub, body, session = S1) => fetch(`${base}/${sub}`, { method: 'POST', body: JSON.stringify(body), headers: { ...h('a'), 'Content-Type': 'application/json', 'X-Hwpx-Agent-Session': session } });
  const renewed = await (await post('renew', { attempt: 1 })).json();
  assert.equal(renewed.status, 'working'); assert.ok(Date.parse(renewed.expires) >= Date.parse(t1.expires));
  assert.equal((await post('renew', { attempt: 1 }, S2)).status, 409, '다른 세션은 늘리지 못한다');
  assert.equal((await post('renew', { attempt: 2 })).status, 409, '시도 번호가 다르면 ATTEMPT_CHANGED');
  const done = await model.call('finish', { doc_id: doc.id, request_id: t1.rid, expected_attempt: 1, summary: '자료를 반영해 정리했습니다' });
  assert.equal(done.json.status, 'done');
  assert.deepEqual(await (await post('usage', { usage: { input: 10, output: 3, cacheRead: 4 }, model: 'gpt-office-test', execution: 'tool-agent' })).json(), { ok: true });
  assert.equal((await post('renew', { attempt: 1 })).status, 409, '끝난 요청은 늘리지 않는다');
  // 실행기 실패 등록: 그 세션이 맡은 처리 중 요청만
  const failAt = (rid, session, error) => fetch(`${srv.base}/api/office-agent/${doc.id}/requests/${rid}/fail`, { method: 'POST', body: JSON.stringify({ error }), headers: { ...h('a'), 'Content-Type': 'application/json', 'X-Hwpx-Agent-Session': session } });
  assert.equal((await failAt(t2.rid, S2, 'x')).status, 409);
  assert.deepEqual(await (await failAt(t2.rid, S1, '모델이 끝내지 않음')).json(), { status: 'failed', changed: true });
  const after = await get();
  const reqs = Object.fromEntries(after.requests.map((r) => [r.rid, r]));
  assert.equal(reqs[r1.body.rid].status, 'done'); assert.equal(reqs[r2.body.rid].status, 'failed'); assert.equal(reqs[r2.body.rid].error, '모델이 끝내지 않음');
  assert.deepEqual(reqs[r1.body.rid].usage, { input: 10, output: 3, cacheRead: 4, attempt: 1 }); assert.equal(reqs[r1.body.rid].model, 'gpt-office-test');
  assert.ok(after.requests.every((r) => r.claim === undefined));

  // 첨부 지우기 → 요청에는 '지워짐'으로
  const del = await fetch(`${srv.base}/api/office/${doc.id}/attachments/${a2.body.aid}`, { method: 'DELETE', headers: h('a') });
  assert.deepEqual(await del.json(), { ok: true });
  const gone = (await get()).requests.find((r) => r.rid === r1.body.rid).attachments.find((a) => a.aid === a2.body.aid);
  assert.equal(gone.deleted, true);
});

test('실행기 office 갈래: HWPX 대기열이 빈 뒤 맡고, 요청 모델 설정을 적용해 office 작업(job.kind)으로 모델을 띄운다(그 종류 MCP 로 첨부 읽기 → finish) · 사용량 기록', { skip: officeBlankAvailable('docx') ? false : '빈 문서 생성기 묶음 없음 — 미검증' }, async (t) => {
  const { srv, doc, attach, request, get } = await setup(t);
  const a1 = await attach('메모.md', Buffer.from('# 지침\n첫 문단을 짧게', 'utf8'));
  const applied = []; const jobs = [];
  // 가짜 Codex 실행기: runMcp 가 받은 작업으로 같은 실행기 세션의 그 종류 MCP 서버에 붙어 첨부를 읽고 끝낸다(모델 호출 없음)
  const ai = {
    runKind: 'codex', mcpSurface: 'v3', provider: 'codex',
    get runSettings() { return { model: null, effort: null, modelSelection: 'manual' }; },
    setRunSettings(run) { applied.push(run); },
    async runMcp(job, { url, token, session, brief }) {
      jobs.push({ job, brief, url });
      if (job.type !== 'office') throw new Error('HWPX 요청은 이 시험에 없다');
      const u = new URL(officeMcpUrl(url, job.kind)); u.searchParams.set('agent', 'ChatGPT (Codex)');
      const client = new Client({ name: 'fake-codex', version: '1' });
      await client.connect(new StreamableHTTPClientTransport(u, { requestInit: { headers: { Authorization: `Bearer ${token}`, 'X-Hwpx-Agent-Session': session } } }));
      try {
        const read = await client.callTool({ name: 'read', arguments: { doc_id: job.docId, view: 'attachment', id: brief.attachments[0].id } });
        const text = JSON.parse(read.content[0].text).text;
        await client.callTool({ name: 'finish', arguments: { doc_id: job.docId, request_id: job.requestId, expected_attempt: job.attempt, summary: `첨부 ${text.length}자를 읽고 끝냄` } });
      } finally { await client.close(); }
      return { directMcp: true, usage: { input: 7, output: 2 }, model: 'gpt-office-test', execution: 'tool-agent' };
    },
  };
  const worker = createApiWorker({ url: `${srv.base}/mcp`, token: srv.tokens.a, ai, agent: '개인 ChatGPT (Codex)',
    timing: { pollMs: 100, backoffMs: 30, maxBackoffMs: 60, connectTimeoutMs: 3000, callTimeoutMs: 5000, deadMs: 3000, modelsMs: 0 }, log() {} });
  t.after(() => worker.stop());
  assert.equal(worker.officeCapable, true);
  const r = await request({ text: '메모대로 고쳐 주세요', mode: 'edit', attachments: [a1.body.aid], options: { runSettings: { kind: 'codex', model: 'gpt-office-test', effort: 'low' } } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  worker.start();
  const fin = await until(async () => { const d = await get(); const x = d.requests.find((q) => q.rid === r.body.rid); return ['done', 'failed'].includes(x?.status) && x.usage ? x : null; }, '실행기가 office 요청을 끝내지 않았습니다');
  assert.equal(fin.status, 'done', JSON.stringify(fin));
  assert.match(fin.aiSummary, /첨부 \d+자를 읽고 끝냄/);
  assert.deepEqual(fin.usage, { input: 7, output: 2, attempt: 1 }); assert.equal(fin.model, 'gpt-office-test');
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].job, { type: 'office', kind: 'docx', docId: doc.id, requestId: r.body.rid, attempt: 1, surface: 'v3' });
  assert.equal(jobs[0].url, `${srv.base}/mcp`, '실행기는 HWPX 주소를 넘기고 브리지가 종류 주소로 바꾼다');
  assert.equal(jobs[0].brief.kind, 'docx'); assert.equal(jobs[0].brief.request_id, r.body.rid);
  assert.ok(applied.some((x) => x.model === 'gpt-office-test' && x.effort === 'low' && x.modelSelection === 'manual'), JSON.stringify(applied));
  assert.equal(worker.stats().completed, 1);
});

test('실제 브리지(server/codex-mcp.js)의 office 작업: 주소 /mcp/<종류>, 목록은 다섯 도구만, 문서·요청·시도는 연결이 채움, 다른 문서는 막힘', { skip: officeBlankAvailable('docx') ? false : '빈 문서 생성기 묶음 없음 — 미검증' }, async (t) => {
  const { srv, doc, h, attach, request, get } = await setup(t);
  const a1 = await attach('자료.csv', Buffer.from('항목,값\n가,1\n', 'utf8'));
  const r = await request({ text: '표를 보고 정리', attachments: [a1.body.aid] });
  const session = 'bridgeOfficeSession';
  const task = await (await fetch(`${srv.base}/api/office-agent/claim`, { method: 'POST', body: JSON.stringify({ format: 2, agent: '개인 ChatGPT (Codex)' }), headers: { ...h('a'), 'Content-Type': 'application/json', 'X-Hwpx-Agent-Session': session } })).json();
  assert.equal(task.rid, r.body.rid);
  const job = { type: 'office', kind: 'docx', docId: doc.id, requestId: r.body.rid, attempt: 1, surface: 'v3' };
  const bridge = await createCodexMcpBridge({ job, url: `${srv.base}/mcp`, token: srv.tokens.a, session, log() {} });
  const client = new Client({ name: 'codex', version: 'office-bridge-test' });
  try {
    const [x, y] = InMemoryTransport.createLinkedPair(); await bridge.server.connect(y); await client.connect(x);
    const names = (await client.listTools()).tools.map((z) => z.name);
    assert.deepEqual(names, ['task', 'read', 'ask', 'edit', 'create_file', 'finish', 'save_result_file']);   // create_file — 2026-12-03
    // doc_id 를 주지 않아도 연결이 채운다
    const read = await client.callTool({ name: 'read', arguments: { view: 'attachment', id: a1.body.aid } });
    assert.match(JSON.parse(read.content[0].text).text, /항목/);
    const wrong = await client.callTool({ name: 'read', arguments: { doc_id: 'o999999999999' } });
    assert.equal(wrong.isError, true);
    const fin = await client.callTool({ name: 'finish', arguments: { summary: '정리했습니다' } });
    assert.equal(JSON.parse(fin.content[0].text).status, 'done');
  } finally { await client.close().catch(() => {}); await bridge.stop(); }
  assert.equal((await get()).requests.find((q) => q.rid === r.body.rid).status, 'done');
});

test('실제 브리지 office 작업 + 작업 폴더(2026-12-02): 파일 도구 둘이 보이고 office 첨부 REST 로 받기·올리기 → DOCX insert_image url:\'attachment:<aid>\' 제안', { skip: officeBlankAvailable('docx') ? false : '빈 문서 생성기 묶음 없음 — 미검증' }, async (t) => {
  const { srv, doc, h, attach, request, get } = await setup(t);
  const a1 = await attach('원본.png', PNG);
  const r = await request({ text: '그림을 넣어', attachments: [a1.body.aid] });
  const session = 'bridgeOfficeFiles';
  const task = await (await fetch(`${srv.base}/api/office-agent/claim`, { method: 'POST', body: JSON.stringify({ format: 2, agent: '개인 ChatGPT (Codex)' }), headers: { ...h('a'), 'Content-Type': 'application/json', 'X-Hwpx-Agent-Session': session } })).json();
  assert.equal(task.rid, r.body.rid);
  const filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-bridge-files-'));
  t.after(() => fs.rmSync(filesDir, { recursive: true, force: true }));
  const job = { type: 'office', kind: 'docx', docId: doc.id, requestId: r.body.rid, attempt: 1, surface: 'v3' };
  const bridge = await createCodexMcpBridge({ job, url: `${srv.base}/mcp`, token: srv.tokens.a, session, filesDir, log() {} });
  const client = new Client({ name: 'codex', version: 'office-bridge-files' });
  const parse = (x) => { assert.ok(!x.isError, x.content?.[0]?.text); return JSON.parse(x.content[0].text); };
  try {
    const [x, y] = InMemoryTransport.createLinkedPair(); await bridge.server.connect(y); await client.connect(x);
    const names = (await client.listTools()).tools.map((z) => z.name);
    assert.deepEqual(names, ['task', 'read', 'ask', 'edit', 'create_file', 'finish', 'save_result_file', 'download_attachment_file', 'upload_result_file']);   // create_file — 2026-12-03
    const got = parse(await client.callTool({ name: 'download_attachment_file', arguments: { attachment_id: a1.body.aid } }));
    assert.deepEqual(fs.readFileSync(got.path), PNG);
    assert.equal(got.name, '원본.png');
    fs.writeFileSync(path.join(got.out_dir, '결과.png'), PNG);
    const up = parse(await client.callTool({ name: 'upload_result_file', arguments: { path: 'out/결과.png' } }));
    assert.equal(up.result, true); assert.equal(up.rid, r.body.rid);
    assert.ok((await get()).attachments.some((z) => z.aid === up.aid && z.result));
    const bad = await client.callTool({ name: 'edit', arguments: { dry_run: true, ops: [{ op: 'insert_image', url: 'attachment:a99' }] } });
    assert.match(bad.content[0].text, /NO_ATTACHMENT/);
    const made = parse(await client.callTool({ name: 'edit', arguments: { ops: [{ op: 'insert_image', url: `attachment:${up.aid}`, afterBlockIndex: 0, maxWidthPx: 100 }], done: '그림을 넣었습니다' } }));
    assert.equal(made.request, 'done');
  } finally { await client.close().catch(() => {}); await bridge.stop(); }
  const d = await get();
  assert.ok(!JSON.stringify(d.proposals).includes(srv.dataDir.replace(/\\/g, '\\\\')), '제안 기록에 서버 경로를 남기지 않는다');
});

test('브리지 office 작업 정책·첫 입력·CLI 설정: 다섯 도구만, doc_id·request_id·expected_attempt 고정, MCP 서버 이름 = 종류 / HWPX 작업 검사는 그대로', async () => {
  const job = { type: 'office', kind: 'pptx', docId: 'o0123456789ab', requestId: 3, attempt: 2, surface: 'v3' };
  assert.equal(validateCodexJob(job), job);
  for (const bad of [{ ...job, surface: 'v2' }, { ...job, surface: undefined }, { ...job, docId: 'mx41b933709b08' }, { ...job, requestId: 0 }, { ...job, workflow: 'content_format' }, { ...job, kind: 'pdf' }, { ...job, kind: undefined }]) assert.throws(() => validateCodexJob(bad), { code: 'MCP_SCOPE' }, JSON.stringify(bad));
  assert.ok(validateCodexJob({ type: 'request', docId: 'mx41b933709b08', requestId: 1, attempt: 1, surface: 'v3' }));
  assert.throws(() => validateCodexJob({ type: 'orchestration', docId: 'd', runId: 'r', taskId: 't', agentId: 'a', taskKind: 'work', leaseToken: 'l', attempt: 1, surface: 'v3' }), { code: 'MCP_SCOPE' });
  assert.equal(officeMcpUrl('http://127.0.0.1:8799/mcp', 'pptx'), 'http://127.0.0.1:8799/mcp/pptx');
  assert.equal(officeMcpUrl('https://h.example/hwpx/mcp/', 'xlsx'), 'https://h.example/hwpx/mcp/xlsx');
  assert.throws(() => officeMcpUrl('http://h/mcp', 'pdf'), { code: 'MCP_SCOPE' });
  const p = codexToolPolicy(job, async () => { throw new Error('office 정책은 가드 호출을 쓰지 않는다'); });
  // 2026-12-02: 로컬 파일 도구 둘(작업 폴더가 있을 때 브리지가 보이는 것 — HWPX 와 같은 뜻)도 office 작업에 허용
  // 2026-12-09: 웹 파일 받기 save_result_file 도 office 작업에 허용(사용자 지시: 웹 검색·웹 파일 첨부는 모든 AI 경로에서) — 요청·시도를 고정한다
  for (const name of ['task', 'read', 'ask', 'edit', 'finish', 'create_file', 'save_result_file', 'download_attachment_file', 'upload_result_file']) assert.equal(p.allows(name), true, name);
  for (const name of ['office_task', 'office_finish', 'slides_apply', 'slides_read', 'guide', 'info', 'get_request', 'get_attachment_file']) assert.equal(p.allows(name), false, name);
  assert.deepEqual(await p.bind('save_result_file', { url: 'https://example.org/a.pptx' }), { url: 'https://example.org/a.pptx', doc_id: job.docId, request_id: 3, expected_attempt: 2 });
  await assert.rejects(p.bind('save_result_file', { url: 'https://example.org/a.pptx', request_id: 9 }), { code: 'MCP_SCOPE' });
  assert.deepEqual(await p.bind('download_attachment_file', { attachment_id: 'a1' }), { attachment_id: 'a1', doc_id: job.docId });
  assert.deepEqual(await p.bind('upload_result_file', { path: 'out/x.png' }), { path: 'out/x.png', doc_id: job.docId, request_id: 3, expected_attempt: 2 });
  await assert.rejects(p.bind('upload_result_file', { path: 'out/x.png', request_id: 9 }), { code: 'MCP_SCOPE' });
  assert.deepEqual(await p.bind('edit', { ops: [] }), { ops: [], doc_id: job.docId, request_id: 3, expected_attempt: 2 });
  assert.deepEqual(await p.bind('read', { view: 'guide', id: 'setText' }), { view: 'guide', id: 'setText', doc_id: job.docId });
  assert.deepEqual(await p.bind('task', {}), { doc_id: job.docId, request_id: 3, expected_attempt: 2 });
  await assert.rejects(p.bind('read', { doc_id: 'o999999999999' }), { code: 'MCP_SCOPE' });
  await assert.rejects(p.bind('finish', { request_id: 9, summary: 'x' }), { code: 'MCP_SCOPE' });
  await assert.rejects(p.bind('edit', { expected_attempt: 1, ops: [] }), { code: 'MCP_SCOPE' });
  // CLI 설정: MCP 서버 이름이 종류(도구 이름 mcp__pptx__*), HWPX 는 그대로 hwpx
  assert.ok(codexExecArgs({ mcpName: 'pptx' }).includes('mcp_servers.pptx.required=true'));
  assert.ok(codexExecArgs({ mcpName: 'pptx' }).includes('mcp_servers.pptx.default_tools_approval_mode="auto"'));
  // office MCP 의 save_result_file(openWorldHint)도 approval_policy=never 에 거절되지 않게(2026-12-09)
  assert.ok(codexExecArgs({ mcpName: 'pptx' }).includes('mcp_servers.pptx.tools.save_result_file.approval_mode="approve"'));
  assert.ok(codexExecArgs({}).includes('mcp_servers.hwpx.required=true'));
  assert.ok(claudeArgs({ mcpConfigFile: 'x.json', mcpName: 'pptx' }).some((a) => a.startsWith('mcp__pptx,')));
  assert.ok(claudeArgs({ mcpConfigFile: 'x.json' }).some((a) => a.startsWith('mcp__hwpx,')));
  // 첫 입력·지침
  const brief = { surface: 'office', kind: 'pptx', doc_id: job.docId, request_id: 3, attempt: 2, title: '발표', mode: 'edit', instruction: '<b>정리</b>', attachments: [{ id: 'a1', name: '자료.txt' }], todo: '주소: 슬라이드 s_<n>' };
  assert.equal(officeBriefMatches(job, brief), true);
  assert.equal(officeBriefMatches(job, { ...brief, doc_id: 'o999999999999' }), false);
  assert.equal(officeBriefMatches(job, { ...brief, attempt: 1 }), false);
  assert.equal(officeBriefMatches(job, { ...brief, kind: 'docx' }), false);
  assert.equal(officeBriefMatches(job, { ...brief, instruction: undefined, instruction_hidden: true }), false);
  const prompt = officeMcpPrompt(job, brief, { codexHint: true });
  assert.match(prompt, /문서=o0123456789ab 요청=3 시도=2/);
  assert.match(prompt, /tools\.mcp__pptx__edit/);
  assert.ok(!/mcp__hwpx|office_/.test(prompt), 'HWPX 도구·옛 office 도구 이름이 없다');
  assert.ok(!prompt.includes('<b>'), '자료 안의 태그 문자는 escape');
  const sys = officeSystemInstructions(brief);
  assert.match(sys, /PPTX\(PowerPoint\)/); assert.match(sys, /task·read·ask·edit·finish/); assert.match(sys, /addComment/);
  // 웹(2026-12-09): 지침이 웹 검색과 웹 파일 받기(save_result_file)를 알리고, Codex 코드 모드 꼴에도 있다
  assert.match(sys, /웹 검색/); assert.match(sys, /save_result_file\(url\)/);
  assert.match(prompt, /tools\.mcp__pptx__save_result_file\(\{doc_id/);
  assert.ok(!/office_/.test(sys));
  assert.match(sys, /되도록 1pt 단위.*0\.5pt 단위/); assert.doesNotMatch(officeSystemInstructions({ ...brief, kind: 'docx' }), /1pt 단위/);
});
