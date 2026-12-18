// 브라우저 로그인 세션 만료(2026-12-06, 2026-12-10 활동 없음 만료로): 공용·함께 쓰기 서버에서 서버가 세션 토큰을 발급·검증하고,
// 마지막 활동(touch) 뒤 설정 시간(최대 2시간)이 지나면 REST(401 SESSION_EXPIRED)·WebSocket(4001) 모두 차단한다. 혼자 쓰기는 제외.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { normalizeBrowserSession, browserSessionTtlMs, BROWSER_SESSION_MAX_MS } from '../server/config.js';
import { createBrowserSessions, isSessionToken } from '../server/browser-sessions.js';

test('설정 정규화: 기본 120분, 1~120분 범위, 120분 초과는 120분 상한 고정', () => {
  assert.deepEqual(normalizeBrowserSession(undefined), { ttlMinutes: 120 });
  assert.deepEqual(normalizeBrowserSession({}), { ttlMinutes: 120 });
  assert.deepEqual(normalizeBrowserSession({ ttlMinutes: 0 }), { ttlMinutes: 120 });
  assert.deepEqual(normalizeBrowserSession({ ttlMinutes: -10 }), { ttlMinutes: 120 });
  assert.deepEqual(normalizeBrowserSession({ ttlMinutes: true }), { ttlMinutes: 120 });
  assert.deepEqual(normalizeBrowserSession({ ttlMinutes: 'bad' }), { ttlMinutes: 120 });
  assert.deepEqual(normalizeBrowserSession({ ttlMinutes: 45 }), { ttlMinutes: 45 });
  assert.deepEqual(normalizeBrowserSession({ ttlMinutes: 1 }), { ttlMinutes: 1 });
  assert.deepEqual(normalizeBrowserSession({ ttlMinutes: 120 }), { ttlMinutes: 120 });
  assert.deepEqual(normalizeBrowserSession({ ttlMinutes: 300 }), { ttlMinutes: 120 });

  const cfg = { accounts: { browserSession: { ttlMinutes: 60 } } };
  assert.equal(browserSessionTtlMs(cfg, {}), 60 * 60_000);
  assert.equal(browserSessionTtlMs(cfg, { HWPX_COWORK_BROWSER_SESSION_TTL_MINUTES: '300' }), BROWSER_SESSION_MAX_MS);
  assert.equal(browserSessionTtlMs(cfg, { HWPX_COWORK_BROWSER_SESSION_TTL_MS: String(BROWSER_SESSION_MAX_MS * 2) }), BROWSER_SESSION_MAX_MS);
  assert.equal(browserSessionTtlMs(cfg, { HWPX_COWORK_BROWSER_SESSION_TTL_MS: '1500' }), 1500);
});

test('세션 저장소 단위: 고정 만료·재시작 복원·해시 저장·토큰 변경 무효화·시간 단축 즉시 반영', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-bsess-'));
  try {
    let clock = 1_765_000_000_000;
    const cfg = {
      dataDir: tmp,
      users: [
        { name: '관리자', token: 'admin-secret-1', role: 'admin' },
        { name: '홍길동', token: 'user-secret-1', role: 'editor' },
      ],
      accounts: { browserSession: { ttlMinutes: 120 } },
    };
    const store1 = createBrowserSessions({ config: cfg, now: () => clock, env: {} });
    const issued = store1.issue(cfg.users[1]);
    assert.ok(isSessionToken(issued.token));
    assert.equal(issued.ttlMinutes, 120);

    // 디스크에는 원문 세션 토큰이 아닌 해시만 기록된다
    const diskText = fs.readFileSync(path.join(tmp, 'runtime', 'browser-sessions.json'), 'utf8');
    assert.ok(!diskText.includes(issued.token), '세션 토큰 원문은 디스크에 기록하지 않는다');
    assert.ok(diskText.includes(issued.tokenHash));

    // 1시간 59분 경과: 여전히 유효
    clock += 119 * 60_000;
    const ok1 = store1.resolve(issued.token);
    assert.equal(ok1.user.name, '홍길동');
    assert.equal(ok1.expired, false);

    // 재시작 시뮬레이션: 새 인스턴스가 디스크에서 복원
    const store2 = createBrowserSessions({ config: cfg, now: () => clock, env: {} });
    assert.equal(store2.resolve(issued.token).user.name, '홍길동');

    // 정확히 2시간 도달: 만료
    clock += 60_000;
    const exp = store2.resolve(issued.token);
    assert.equal(exp.user, null);
    assert.equal(exp.expired, true);
    assert.equal(exp.reason, 'SESSION_EXPIRED');

    // 관리자가 만료 시간을 120분 → 30분으로 줄이면, 40분 전 로그인한 기존 세션도 즉시 만료된다
    const s2 = store2.issue(cfg.users[1]);
    clock += 40 * 60_000;
    assert.equal(store2.resolve(s2.token).user.name, '홍길동');
    cfg.accounts.browserSession = { ttlMinutes: 30 };
    const shortened = store2.resolve(s2.token);
    assert.equal(shortened.user, null);
    assert.equal(shortened.expired, true);

    // 자기 토큰 회전 시 기존 세션 만료 상한을 연장하지 않는다
    cfg.accounts.browserSession = { ttlMinutes: 60 };
    const s3 = store2.issue(cfg.users[0]);
    const origExp = Date.parse(s3.expiresAt);
    clock += 20 * 60_000;
    const prev = store2.resolve(s3.token).session;
    cfg.users[0].token = 'admin-secret-2';
    // 이전 세션은 토큰 지문 불일치로 무효
    const rotated = store2.reissueForRotatedToken(cfg.users[0], prev);
    assert.ok(rotated && rotated.token !== s3.token);
    assert.equal(Date.parse(rotated.expiresAt), origExp, '자기 토큰 변경으로 만료 시각이 늘어나면 안 된다');
    assert.equal(store2.resolve(s3.token).user, null);
    assert.equal(store2.resolve(rotated.token).user.name, '관리자');

    // 로그아웃(revoke) 시 즉시 무효화
    assert.equal(store2.revoke(rotated.token), true);
    assert.equal(store2.resolve(rotated.token).user, null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('서버 통합: 세션 발급·연장 차단·MCP 분리·관리자 설정 변경·본인 토큰 교체', async () => {
  const srv = await startServer();
  try {
    const admin = srv.api('admin');
    const anon = srv.api(null);

    const conf = await anon('/api/config');
    assert.equal(conf.features.browserSession, true);
    assert.deepEqual(conf.browserSession, { enabled: true, ttlMinutes: 120, maxTtlMinutes: 120 });

    // 접속 토큰으로 브라우저 세션 발급
    const sRes = await anon('/api/auth/session', { method: 'POST', body: { token: srv.tokens.admin } });
    assert.equal(sRes.mode, 'session');
    assert.ok(isSessionToken(sRes.token));
    assert.equal(sRes.ttlMinutes, 120);
    assert.ok(Date.parse(sRes.expiresAt) > Date.now());

    // 세션 토큰으로 REST API(/api/me) 정상 호출
    const me = await anon('/api/me', { token: sRes.token });
    assert.equal(me.name, '관리자');
    assert.equal(me.authKind, 'session');
    assert.equal(me.session.expiresAt, sRes.expiresAt);

    // 세션 토큰으로 새 세션 연장 시도 → 401 ACCESS_TOKEN_REQUIRED 거절
    const extend = await anon.res('/api/auth/session', { method: 'POST', body: { token: sRes.token } });
    assert.equal(extend.status, 401);
    assert.equal(extend.data.error, 'ACCESS_TOKEN_REQUIRED');

    // 브라우저 세션 토큰은 /mcp 에서 거부되고, 원래 접속 토큰은 그대로 동작한다
    const mcpWithSession = await fetch(`${srv.base}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${sRes.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(mcpWithSession.status, 401);
    const mcpWithAccess = await fetch(`${srv.base}/mcp`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${srv.tokens.admin}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    });
    assert.equal(mcpWithAccess.status, 200);

    // 관리자 [기능 설정]에서 만료 시간 변경(1~120분) + 잘못된 값 거부
    const f0 = await admin('/api/admin/features');
    assert.equal(f0.browserSession.ttlMinutes, 120);
    assert.equal(f0.browserSession.active, true);
    assert.deepEqual(f0.range.browserSessionTtlMinutes, [1, 120]);
    for (const bad of [{ ttlMinutes: 0 }, { ttlMinutes: 121 }, { ttlMinutes: -1 }, { ttlMinutes: 10.5 }, { ttlMinutes: '60' }, { other: 1 }]) {
      const r = await admin.res('/api/admin/features', { method: 'PATCH', body: { features: { browserSession: bad }, revision: f0.revision } });
      assert.equal(r.status, 400, JSON.stringify(bad));
      assert.equal(r.data.error, 'INVALID_FEATURES');
    }
    const f1 = await admin('/api/admin/features', { method: 'PATCH', body: { features: { browserSession: { ttlMinutes: 45 } }, revision: f0.revision } });
    assert.equal(f1.browserSession.ttlMinutes, 45);
    assert.equal((await anon('/api/config')).browserSession.ttlMinutes, 45);
    assert.equal(JSON.parse(fs.readFileSync(srv.configPath, 'utf8')).accounts.browserSession.ttlMinutes, 45);

    // 기존 세션의 /api/me 에도 줄어든 만료 상한이 즉시 반영된다
    const meShort = await anon('/api/me', { token: sRes.token });
    assert.ok(Date.parse(meShort.session.expiresAt) < Date.parse(sRes.expiresAt));

    // 세션 로그인 상태에서 자기 접속 토큰 변경 → 새 세션 반환, 만료 연장 없음, 이전 세션 즉시 폐기
    const users = await anon('/api/admin/users', { token: sRes.token });
    const rotated = await anon(`/api/admin/users/${encodeURIComponent('관리자')}/token`, {
      method: 'POST',
      token: sRes.token,
      body: { revision: users.revision, token: 'rotated-admin-token-999' },
    });
    assert.equal(rotated.issued.token, 'rotated-admin-token-999');
    assert.ok(rotated.session && isSessionToken(rotated.session.token));
    assert.notEqual(rotated.session.token, sRes.token);
    assert.equal(Date.parse(rotated.session.expiresAt), Date.parse(meShort.session.expiresAt));
    assert.equal((await anon.res('/api/me', { token: sRes.token })).status, 401);
    assert.equal((await anon('/api/me', { token: rotated.session.token })).name, '관리자');

    // 로그아웃 시 서버에서 세션 즉시 폐기
    await anon('/api/auth/logout', { method: 'POST', token: rotated.session.token });
    const afterLogout = await anon.res('/api/me', { token: rotated.session.token });
    assert.equal(afterLogout.status, 401);
    assert.equal(afterLogout.data.error, 'SESSION_EXPIRED');
  } finally {
    await srv.stop();
  }
});

test('서버 통합: 만료 시각 경과 시 REST(401 SESSION_EXPIRED)와 열린 WebSocket(4001) 모두 종료', async () => {
  const srv = await startServer({ env: { HWPX_COWORK_BROWSER_SESSION_TTL_MS: '1200' } });
  try {
    const anon = srv.api(null);
    const doc = await uploadDoc(srv.base, srv.tokens.admin, fs.readFileSync(fixture('tool_memo_tracked.hwpx')), 'session-ws.hwpx');
    const docId = doc.id || doc.doc?.id;
    const sRes = await anon('/api/auth/session', { method: 'POST', body: { token: srv.tokens.admin } });
    assert.ok(isSessionToken(sRes.token));

    const wsUrl = srv.base.replace(/^http/, 'ws') + `/ws?token=${encodeURIComponent(sRes.token)}&doc=${encodeURIComponent(docId)}`;
    const wsClosed = await new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => { ws.terminate(); reject(new Error('WebSocket 만료 종료 시간 초과')); }, 6000);
      ws.on('open', () => { /* 연결됨 — 만료를 기다린다 */ });
      ws.on('close', (code, reason) => { clearTimeout(timer); resolve({ code, reason: reason.toString() }); });
      ws.on('error', (err) => { clearTimeout(timer); reject(err); });
    });
    assert.equal(wsClosed.code, 4001);

    const after = await anon.res('/api/me', { token: sRes.token });
    assert.equal(after.status, 401);
    assert.equal(after.data.error, 'SESSION_EXPIRED');

    // 원래 접속 토큰으로는 즉시 다시 로그인 가능
    const again = await anon('/api/auth/session', { method: 'POST', body: { token: srv.tokens.admin } });
    assert.ok(isSessionToken(again.token));
    assert.equal((await anon('/api/me', { token: again.token })).name, '관리자');
  } finally {
    await srv.stop();
  }
});

test('혼자 쓰기(personal.app = true): 브라우저 세션 만료를 적용하지 않는다', async () => {
  const srv = await startServer({ users: [{ name: 'owner', role: 'admin' }], config: { personal: { app: true } } });
  try {
    const anon = srv.api(null);
    const admin = srv.api('admin');
    const conf = await anon('/api/config');
    assert.equal(conf.personal, true);
    assert.equal(conf.browserSession.enabled, false);
    const sRes = await anon('/api/auth/session', { method: 'POST', body: { token: srv.tokens.admin } });
    assert.equal(sRes.mode, 'token');
    assert.equal(sRes.token, srv.tokens.admin);
    assert.equal(sRes.expiresAt, null);
    const f = await admin('/api/admin/features');
    assert.equal(f.browserSession.active, false);
  } finally {
    await srv.stop();
  }
});

// 2026-12-10 사용자 지시: 만료는 마지막 활동 기준(활동이 없으면 설정 시간 뒤) — touch 가 만료를 지금 + 설정 시간으로 민다
test('활동 없음 만료(단위): touch 하면 만료가 밀리고, 활동이 없으면 설정 시간 뒤 만료', () => {
  let t = 1_000_000;
  const cfg = { accounts: { browserSession: { ttlMinutes: 120 } }, users: [{ name: 'a', role: 'admin', token: 'tok-a' }] };
  const bs = createBrowserSessions({ config: cfg, file: null, now: () => t, env: {} });
  const issued = bs.issue(cfg.users[0]);
  const H = 60 * 60_000;
  t += 1.5 * H;                                    // 90분 뒤 활동
  const touched = bs.touch(issued.token);
  assert.equal(touched.session.expiresAt, t + 2 * H);
  t += 1.9 * H;                                    // 발급 3시간 24분 뒤 — 마지막 활동 114분 뒤라 살아 있음
  assert.ok(bs.resolve(issued.token).user);
  t += 0.2 * H;                                    // 마지막 활동 126분 뒤 — 만료
  assert.equal(bs.resolve(issued.token).reason, 'SESSION_EXPIRED');
  assert.equal(bs.touch(issued.token).reason, 'SESSION_EXPIRED');   // 만료된 세션은 touch 로 되살릴 수 없다
  // 옛 기록(lastActiveAt 없음)은 createdAt 기준
  const legacy = createBrowserSessions({ config: cfg, file: null, now: () => t, env: {} });
  const i2 = legacy.issue(cfg.users[0]);
  assert.equal(legacy.resolve(i2.token).session.expiresAt, t + 2 * H);
});

test('서버 통합: /api/auth/session/touch 가 만료를 밀고, touch 가 없으면 만료된다', async () => {
  const srv = await startServer({ env: { HWPX_COWORK_BROWSER_SESSION_TTL_MS: '1500' } });
  try {
    const anon = srv.api(null);
    const sRes = await anon('/api/auth/session', { method: 'POST', body: { token: srv.tokens.admin } });
    // 1.5초 만료를 0.6초마다 touch 하며 3초 넘게 유지
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setTimeout(r, 600));
      const tr = await anon('/api/auth/session/touch', { method: 'POST', token: sRes.token });
      assert.equal(tr.mode, 'session');
      assert.ok(Date.parse(tr.expiresAt) > Date.now());
    }
    assert.equal((await anon('/api/me', { token: sRes.token })).name, '관리자');
    // 일반 요청(/api/me)은 연장하지 않는다 — touch 없이 기다리면 만료
    await new Promise((r) => setTimeout(r, 900));
    await anon('/api/me', { token: sRes.token });
    await new Promise((r) => setTimeout(r, 900));
    const after = await anon.res('/api/me', { token: sRes.token });
    assert.equal(after.status, 401);
    assert.equal(after.data.error, 'SESSION_EXPIRED');
    const late = await anon.res('/api/auth/session/touch', { method: 'POST', token: sRes.token });
    assert.equal(late.status, 401);
    // 영구 접속 토큰의 touch 는 만료 없음
    assert.equal((await anon('/api/auth/session/touch', { method: 'POST', token: srv.tokens.admin })).mode, 'token');
  } finally {
    await srv.stop();
  }
});
