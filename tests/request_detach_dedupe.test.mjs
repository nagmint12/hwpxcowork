// [hwpx-cowork] 2026-12-20 같은 AI 작업이 두 번 돌던 것(운영 문서 하나의 #1·#2 — 휴대폰에서 서버 AI 요청의 응답이 AI 처리가 끝날 때까지 붙잡혀
// 끊기자 화면이 '요청 실패'로 보고 다시 보내게 했다)의 서버 쪽 고침:
//  ① body.detach — 서버 AI 요청을 만든 뒤 바로 답하고 AI 는 뒤에서 돈다(server/service.js _runAiDetached)
//  ② body.clientKey — 같은 사람이 같은 열쇠로 다시 보내면 새 요청을 만들지 않고 앞 요청을 돌려준다
//  ③ detach 없는 호출자(MCP·옛 웹·시험)는 예전처럼 끝날 때까지 기다린다
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function until(fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('시간 넘김'); await sleep(100); }
}

test('서버 AI 요청: detach 는 바로 답하고, 같은 clientKey 는 앞 요청을 돌려준다', async (t) => {
  const srv = await startServer({ ai: 'mock' });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const up = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
  const D = `/api/docs/${up.id}`;
  const body = { kind: 'instruct', instruction: '문장을 다듬어 줘', route: 'server', target: { ref: 's0/p2' } };

  // ③ 예전 길: 끝날 때까지 기다린다
  const old = await A(`${D}/requests`, { method: 'POST', body });
  assert.equal(old.route, 'server');
  assert.notEqual(old.detached, true);

  // ① detach: 바로 답한다(처리 중) — 뒤에서 끝난다
  const key = 'ckTestKey0001abcd';
  const first = await A(`${D}/requests`, { method: 'POST', body: { ...body, detach: true, clientKey: key } });
  assert.equal(first.detached, true, JSON.stringify(first).slice(0, 300));
  assert.equal(first.route, 'server');
  assert.equal(first.request.status, 'working');
  const rid = first.request.rid;

  // ② 같은 열쇠로 다시: 새 요청 없이 앞 요청
  const again = await A(`${D}/requests`, { method: 'POST', body: { ...body, detach: true, clientKey: key } });
  assert.equal(again.reused, true);
  assert.equal(again.request.rid, rid);

  // 다른 사람이 같은 열쇠를 보내면 제 요청(열쇠는 사람마다)
  const B = srv.api('b');
  const other = await B(`${D}/requests`, { method: 'POST', body: { ...body, detach: true, clientKey: key } });
  assert.notEqual(other.reused, true);
  assert.notEqual(other.request.rid, rid);

  const done = await until(async () => {
    const list = await A(`${D}/requests`);
    const r = (list.requests || list).find((x) => x.rid === rid);
    return r && r.status !== 'working' ? r : null;
  });
  assert.equal(done.status, 'done', JSON.stringify(done).slice(0, 300));
  const list = await A(`${D}/requests`);
  const mine = (list.requests || list).filter((x) => x.by === '홍길동' && x.instruction === body.instruction);
  assert.equal(mine.length, 2, '예전 길 1 + detach 1 — 같은 열쇠의 두 번째는 새 요청이 아니다');

  // [다시 요청]도 detach 면 바로 답한다
  const retry = await A(`${D}/requests/${rid}/retry`, { method: 'POST', body: { detach: true } });
  assert.equal(retry.detached, true);
  assert.equal(retry.request.status, 'working');
  await until(async () => {
    const l = await A(`${D}/requests`);
    const r = (l.requests || l).find((x) => x.rid === rid);
    return r && r.status === 'done';
  });

  // 대화 탭도 detach 면 바로 답한다(차례에 요청 번호가 곧바로 붙는다)
  const chat = await A(`${D}/chat/send`, { method: 'POST', body: { text: '이 문서를 요약해 줘', mode: 'ask', route: 'server', detach: true } });
  assert.equal(chat.request?.status, 'working', JSON.stringify(chat).slice(0, 300));
  const crid = chat.request.rid;
  await until(async () => { const l = await A(`${D}/requests`); const r = (l.requests || l).find((x) => x.rid === crid); return r && r.status === 'done'; });

  // 대화 탭의 차례 열쇠: 같은 열쇠로 다시 보내면 차례·요청을 새로 만들지 않는다(새 대화를 여는 보내기 = thread 없음, 이어 보내기 = thread 있음 둘 다)
  const n0 = (await A(`${D}/requests`)).length;
  const k1 = 'ckChatKey0001abcd';
  const c1 = await A(`${D}/chat/send`, { method: 'POST', body: { text: '새 대화 첫 차례', mode: 'edit', route: 'queue', detach: true, clientKey: k1 } });
  const c1b = await A(`${D}/chat/send`, { method: 'POST', body: { text: '새 대화 첫 차례', mode: 'edit', route: 'queue', detach: true, clientKey: k1 } });
  assert.equal(c1b.reused, true, JSON.stringify(c1b).slice(0, 200));
  assert.equal(c1b.thread.id, c1.thread.id);
  assert.equal(c1b.turn, c1.turn);
  assert.equal(c1b.request?.rid, c1.request?.rid);
  const k2 = 'ckChatKey0002abcd';
  const c2 = await A(`${D}/chat/send`, { method: 'POST', body: { thread: c1.thread.id, text: '이어 보내기', mode: 'edit', route: 'queue', detach: true, clientKey: k2 } });
  const c2b = await A(`${D}/chat/send`, { method: 'POST', body: { thread: c1.thread.id, text: '이어 보내기', mode: 'edit', route: 'queue', detach: true, clientKey: k2 } });
  assert.equal(c2b.reused, true);
  assert.equal(c2b.turn, c2.turn);
  assert.equal((await A(`${D}/requests`)).length, n0 + 2, '같은 열쇠의 두 번째 보내기는 요청을 만들지 않는다');
  const th = c2b.thread.turns.filter((u) => u.text === '새 대화 첫 차례' || u.text === '이어 보내기');
  assert.equal(th.length, 2, '차례도 두 개뿐');
  // 다른 사람이 같은 열쇠: 제 차례
  const otherChat = await srv.api('b')(`${D}/chat/send`, { method: 'POST', body: { text: '새 대화 첫 차례', mode: 'edit', route: 'queue', detach: true, clientKey: k1 } });
  assert.notEqual(otherChat.reused, true);
});
