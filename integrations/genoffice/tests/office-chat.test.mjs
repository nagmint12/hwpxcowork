// office 문서 대화 시험 — 실제 server/index.js(임시 config·office 켬·빈 포트), server/chat.js 그대로 + office 어댑터. 모델 호출 없음(종류별 MCP /mcp/docx 의 네 도구로 모의 AI).
// 실행: runtime\node.exe --test integrations/genoffice/tests/office-chat.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer } from '../../../tests/helpers/server.mjs';
import { genofficeAvailable } from '../runtime.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIMPLE_DOCX = path.resolve(HERE, '..', '..', '..', 'vendor', 'genoffice', 'apps', 'docs', 'tests', 'pagination-corpus', 'docx', 'simple.docx');
const skip = genofficeAvailable() ? false : 'GenOffice CLI 번들 없음 — 미검증';
const textOf = (r) => (r.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const json = (r) => { assert.ok(!r.isError, textOf(r)); return JSON.parse(textOf(r)); };

const codeOf = (r) => /^오류\(([A-Za-z_]+)\)/.exec(textOf(r))?.[1] || null;

async function connect(srv, who, agent) {
  const client = new Client({ name: 'office-chat-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp/docx?agent=${encodeURIComponent(agent)}`), { requestInit: { headers: { Authorization: `Bearer ${srv.tokens[who]}` } } });
  await client.connect(transport);
  return { call: (name, args = {}) => client.callTool({ name, arguments: args }), close: async () => { await transport.terminateSession().catch(() => {}); await client.close().catch(() => {}); } };
}

test('office 문서 대화: 보내기 → 요청 → MCP(맥락·앞 대화) → 답 · 모드(질문·검토) · 멈추기·다시 · AI 작업 요청도 문서 대화에 · 남의 지시 숨김', { skip }, async (t) => {
  const srv = await startServer({ config: { mcp: {}, office: { enabled: true } } });
  t.after(() => srv.stop());
  const A = srv.api('a'); const B = srv.api('b');
  const a = srv.users.a.name;
  // 공용 문서함에 올린다(b 도 읽을 수 있게 — 남의 지시 숨김을 보려고)
  const up = await fetch(`${srv.base}/api/office?space=public`, { method: 'POST', body: await fs.readFile(SIMPLE_DOCX), headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('공용.docx') } });
  const doc = await up.json();
  assert.equal(up.status, 201, JSON.stringify(doc));
  const C = `/api/office/${doc.id}/chat`;

  // 개요: 문서 대화(main) 하나
  const ov = await A(C);
  assert.deepEqual(ov.threads.map((x) => x.id), ['main']);

  // 문서 대화로 보내기(편집)
  const sent = await A(`${C}/send`, { method: 'POST', body: { thread: 'main', text: '첫 문단을 한국어로 바꿔 줘', mode: 'edit' } });
  assert.equal(sent.request.status, 'pending');
  const rid1 = sent.request.rid;
  let view = await A(`/api/office/${doc.id}`);
  assert.equal(view.requests[0].chat.thread, 'main');
  assert.equal(view.requests[0].mode, 'edit');

  const m = await connect(srv, 'a', 'Claude');
  t.after(() => m.close());
  const tk1 = json(await m.call('task'));
  assert.equal(tk1.request_id, rid1);
  assert.equal(tk1.chat.mode, 'edit');
  assert.equal(tk1.chat.earlier, undefined, '앞 대화가 없으면 칸을 싣지 않는다');
  assert.equal(tk1.mode, 'edit');
  const ids = (rid) => ({ doc_id: doc.id, request_id: rid, expected_attempt: 1 });
  json(await m.call('edit', { ...ids(rid1), ops: [{ op: 'findReplace', find: '第一段', replace: '첫째 문단' }] }));
  json(await m.call('finish', { ...ids(rid1), summary: '첫 문단을 바꿨습니다.' }));
  let main = await A(`${C}/threads/main`);
  const turn1 = main.turns.find((u) => u.rid === rid1);
  assert.equal(turn1.text, '첫 문단을 한국어로 바꿔 줘');
  assert.equal(turn1.request.reply, '첫 문단을 바꿨습니다.');
  assert.equal(turn1.request.results.proposals, 1);

  // 새 대화(따로) 두 차례 — 둘째 차례는 앞 대화 함께 보내기
  const s2 = await A(`${C}/send`, { method: 'POST', body: { text: '이 문서의 제목이 뭐야?', mode: 'ask' } });
  const tid = s2.thread.id;
  assert.notEqual(tid, 'main');
  const tk2 = json(await m.call('task'));
  assert.equal(tk2.request_id, s2.request.rid);
  assert.equal(tk2.chat.mode, 'ask');
  assert.match(tk2.todo, /질문 요청/);
  const blocked = await m.call('edit', { ...ids(s2.request.rid), ops: [{ op: 'findReplace', find: '标题', replace: 'x' }] });
  assert.equal(codeOf(blocked), 'ASK_MODE');
  json(await m.call('finish', { ...ids(s2.request.rid), summary: '제목은 标题 입니다.' }));
  const s3 = await A(`${C}/send`, { method: 'POST', body: { thread: tid, text: '그 제목을 한국어로 하면?', mode: 'ask', history: true } });
  const tk3 = json(await m.call('task'));
  assert.equal(tk3.chat.history.length, 2, '앞 대화를 켠 차례는 앞 차례(사람·AI)를 함께 받는다');
  assert.match(tk3.chat.history[1].text, /标题/);
  const hist = json(await m.call('read', { doc_id: doc.id, view: 'chat', id: String(s3.request.rid) }));
  assert.match(hist.text, /이 문서의 제목이 뭐야\?/);
  json(await m.call('finish', { ...ids(s3.request.rid), summary: '"제목" 입니다.' }));

  // 검토 모드: 본문 고치기는 거절, 메모만 바로 남긴다(제안 아님)
  const s4 = await A(`${C}/send`, { method: 'POST', body: { thread: 'main', text: '검토 의견을 메모로 남겨 줘', mode: 'review' } });
  const tk4 = json(await m.call('task'));
  assert.equal(tk4.mode, 'review'); assert.match(tk4.todo, /검토 요청/);
  const rv = await m.call('edit', { ...ids(s4.request.rid), ops: [{ op: 'findReplace', find: '第二段', replace: 'x' }] });
  assert.equal(codeOf(rv), 'REVIEW_MODE');
  const memo = json(await m.call('edit', { ...ids(s4.request.rid), ops: [{ op: 'add_comment', blockIndex: 2, comment: '근거를 붙여 주세요' }] }));
  assert.equal(memo.memos, 1); assert.equal(memo.proposal, undefined);
  const comments = json(await m.call('read', { doc_id: doc.id, comments: true }));
  assert.match(JSON.stringify(comments.detail), /근거를 붙여 주세요/);
  json(await m.call('finish', { ...ids(s4.request.rid), summary: '메모 1건을 남겼습니다.' }));
  view = await A(`/api/office/${doc.id}`);
  assert.equal(view.proposals.length, 1, '메모는 제안을 만들지 않는다');
  main = await A(`${C}/threads/main`);
  assert.equal(main.turns.find((u) => u.rid === s4.request.rid).request.results.memos, 1);

  // AI 작업 칸에서 맡긴 요청도 문서 대화의 차례로(origin ai)
  const viaTab = await A(`/api/office/${doc.id}/requests`, { method: 'POST', body: { text: '표 정리', mode: 'edit' } });
  main = await A(`${C}/threads/main`);
  const tabTurn = main.turns.find((u) => u.rid === viaTab.rid);
  assert.equal(tabTurn.origin, 'ai');
  assert.equal(tabTurn.text, '표 정리');

  // 멈추기·다시
  const stopped = await A(`${C}/threads/main/turns/${tabTurn.id}/stop`, { method: 'POST' });
  assert.equal(stopped.turns.find((u) => u.rid === viaTab.rid).request.status, 'cancelled');
  const again = await A(`${C}/threads/main/turns/${tabTurn.id}/retry`, { method: 'POST' });
  assert.equal(again.request.status, 'pending');

  // 남(b): 문서 대화는 보이지만 a 의 지시는 숨김, AI 답은 보인다. b 의 실행기는 a 의 요청을 맡지 않는다
  const mainB = await B(`${C}/threads/main`);
  const t1b = mainB.turns.find((u) => u.rid === rid1);
  assert.equal(t1b.hidden, true);
  assert.equal(t1b.text, null);
  assert.equal(t1b.request.reply, '첫 문단을 바꿨습니다.');
  const viewB = await B(`/api/office/${doc.id}`);
  assert.equal(viewB.requests[0].text, null);
  assert.equal(viewB.requests[0].textHidden, true);
  const mb = await connect(srv, 'b', 'Codex');
  t.after(() => mb.close());
  assert.equal(json(await mb.call('task')).none, true);
  const forbidden = await mb.call('read', { doc_id: doc.id, view: 'chat', id: String(s3.request.rid) });
  assert.equal(codeOf(forbidden), 'FORBIDDEN');
  // a 의 따로 대화는 b 에게 없다
  assert.ok(!(await B(C)).threads.some((x) => x.id === tid));
  assert.equal((await B.res(`${C}/threads/${tid}`)).status, 404);
  // 볼 수 없는 문서(개인 문서함)의 대화 경로는 404
  const priv = await fetch(`${srv.base}/api/office?space=private`, { method: 'POST', body: await fs.readFile(SIMPLE_DOCX), headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent('개인.docx') } });
  const pdoc = await priv.json();
  assert.equal((await B.res(`/api/office/${pdoc.id}/chat`)).status, 404);
  assert.equal((await B.res(`/api/office/${pdoc.id}/chat/send`, { method: 'POST', body: { text: 'x' } })).status, 404);
  void a;
});
