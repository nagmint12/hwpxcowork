// 틀린 접속 토큰 시도 제한(2026-12-14 사용자 지시 '1분에 30회' — server/token-throttle.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { createTokenThrottle, clientKey, guessableToken, TOKEN_FAIL_LIMIT } from '../server/token-throttle.js';
import { startServer } from './helpers/server.mjs';

test('1분에 30번 틀리면 막히고, 가장 오래된 실패가 1분을 넘기면 풀린다', () => {
  let t = 1_000_000;
  const th = createTokenThrottle({ now: () => t });
  for (let i = 0; i < 29; i++) { th.fail('k'); t += 1000; }
  assert.equal(th.retryAfter('k'), 0, '29번까지는 막지 않는다');
  th.fail('k');
  const sec = th.retryAfter('k');
  assert.ok(sec >= 1 && sec <= 60, `30번째에 막힘(${sec}초)`);
  assert.equal(th.retryAfter('other'), 0, '다른 접속지는 그대로');
  t = 1_000_000 + 60_000;   // 첫 실패가 창 밖으로
  assert.equal(th.retryAfter('k'), 0, '29번만 남으면 다시 시도할 수 있다');
});

test('세는 토큰과 접속지', () => {
  assert.equal(guessableToken('abc123'), true);
  assert.equal(guessableToken('hwpxs_' + 'x'.repeat(40)), false, '브라우저 세션 토큰은 세지 않는다');
  assert.equal(guessableToken('hwpx_at_' + 'y'.repeat(40)), false, 'AI 앱 연결 토큰은 세지 않는다');
  assert.equal(guessableToken(null), false);
  const req = (ip, headers = {}) => ({ socket: { remoteAddress: ip }, headers });
  assert.equal(clientKey(req('::ffff:127.0.0.1')), 'direct:127.0.0.1');
  assert.equal(clientKey(req('127.0.0.1', { 'x-forwarded-for': '9.9.9.9, 1.2.3.4' })), 'fwd:1.2.3.4', '이 PC 안 프록시가 적은 마지막 값');
  assert.equal(clientKey(req('5.6.7.8', { 'x-forwarded-for': '1.2.3.4' })), 'peer:5.6.7.8', '바깥 연결의 X-Forwarded-For 는 믿지 않는다');
});

test('서버: REST·MCP 가 함께 세고, 막힌 동안 맞는 토큰도 429, 다른 접속지는 그대로', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const hit = (path, token, ip, init = {}) => fetch(srv.base + path, {
    ...init, headers: { authorization: `Bearer ${token}`, 'x-forwarded-for': ip, ...(init.headers || {}) },
  });
  const good = srv.tokens.a;
  // 틀린 토큰 29번(REST 20 + MCP 9) — 아직 막히지 않음
  for (let i = 0; i < 20; i++) assert.equal((await hit('/api/me', `wrong${i}`, '10.0.0.1')).status, 401);
  for (let i = 0; i < 9; i++) {
    const r = await hit('/mcp', `bad${i}`, '10.0.0.1', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }) });
    assert.equal(r.status, 401);
  }
  assert.equal((await hit('/api/me', good, '10.0.0.1')).status, 200, '29번 틀린 뒤 맞는 토큰은 들어간다');
  assert.equal((await hit('/api/me', 'wrong-last', '10.0.0.1')).status, 401, '30번째 실패');
  const blocked = await hit('/api/me', good, '10.0.0.1');
  assert.equal(blocked.status, 429, '막힌 동안은 맞는 토큰도 확인하지 않는다');
  assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  assert.equal((await blocked.json()).error, 'TOO_MANY_TOKEN_ATTEMPTS');
  const login = await fetch(srv.base + '/api/auth/session', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.0.0.1' }, body: JSON.stringify({ token: good }) });
  assert.equal(login.status, 429, '로그인 창도 막힌다');
  assert.equal((await hit('/api/me', good, '10.0.0.2')).status, 200, '다른 접속지는 그대로');
  assert.equal((await fetch(srv.base + '/api/me', { headers: { 'x-forwarded-for': '10.0.0.1' } })).status, 401, '토큰 없는 요청은 막힘과 무관(401)');
});
