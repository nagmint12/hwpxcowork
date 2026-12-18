// 브라우저 로그인 세션 관리(2026-12-06): 공용·함께 쓰기 서버에서 웹 브라우저가 접속 토큰으로 로그인하면
// 세션 토큰(hwpxs_...)을 발급·검증한다. 2026-12-10 사용자 지시: 만료는 마지막 활동 기준(활동이 없으면 설정 시간 — 최대 2시간 — 뒤 만료)이다.
// 활동 = 웹이 사용자 입력(키·마우스·터치)이 있을 때만 보내는 touch(POST /api/auth/session/touch) — 자동 폴링·WebSocket 은 연장하지 않는다.
// 원래 사용자 접속 토큰은 MCP·AI 실행기·OAuth·직접 REST 호출에 그대로 유지되며,
// 브라우저 localStorage 에는 만료되는 세션 토큰만 저장되어 시간이 지나면 서버와 브라우저 모두에서 로그인이 풀린다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BROWSER_SESSION_TTL_RANGE, browserSessionTtlMs, browserSessionEnabled } from './config.js';

export const SESSION_TOKEN_PREFIX = 'hwpxs_';
const sha256 = (value) => crypto.createHash('sha256').update(String(value ?? '')).digest('hex');
const randomSessionToken = () => `${SESSION_TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;

export const isSessionToken = (token) => typeof token === 'string' && token.startsWith(SESSION_TOKEN_PREFIX) && token.length >= SESSION_TOKEN_PREFIX.length + 16;

function readSessionsFile(file, fsImpl) {
  if (!file) return [];
  try {
    if (!fsImpl.existsSync(file)) return [];
    const raw = JSON.parse(fsImpl.readFileSync(file, 'utf8'));
    return Array.isArray(raw?.sessions) ? raw.sessions.filter((s) => s && typeof s === 'object' && typeof s.tokenHash === 'string') : [];
  } catch {
    return [];
  }
}

function writeSessionsFile(file, records, fsImpl) {
  if (!file) return;
  const dir = path.dirname(file);
  try {
    fsImpl.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, `.${path.basename(file)}.${crypto.randomBytes(8).toString('hex')}.tmp`);
    const payload = `${JSON.stringify({ version: 1, sessions: records }, null, 2)}\n`;
    fsImpl.writeFileSync(tmp, payload, { mode: 0o600 });
    fsImpl.renameSync(tmp, file);
  } catch {
    // 디스크 쓰기 실패 시에도 메모리 세션 맵은 일관되게 유지한다
  }
}

/**
 * 브라우저 세션 저장소 생성.
 * - token 원문은 디스크에 쓰지 않고 SHA-256 해시(tokenHash)만 기록한다.
 * - 각 세션은 발급 시점 사용자 토큰의 지문(tokenFingerprint)을 함께 묶어,
 *   사용자가 삭제되거나 접속 토큰이 바뀌면 기존 브라우저 세션도 즉시 무효가 된다.
 * - 만료 시각 = 마지막 활동(lastActiveAt, 없으면 createdAt) + 지금 설정 시간(활동 없음 만료, 2026-12-10).
 *   관리자가 만료 시간을 줄이면 기존 세션에도 즉시 적용된다. rec.expiresAt 은 기록·호환용(최근 계산값)이다.
 */
export function createBrowserSessions({ config, file = null, fsImpl = fs, now = Date.now, env = process.env } = {}) {
  const storeFile = file ?? (config?.dataDir ? path.join(config.dataDir, 'runtime', 'browser-sessions.json') : null);
  const sessions = new Map(); // tokenHash -> record

  for (const rec of readSessionsFile(storeFile, fsImpl)) {
    if (typeof rec.userName === 'string' && typeof rec.tokenFingerprint === 'string' && Number.isFinite(rec.createdAt) && Number.isFinite(rec.expiresAt)) {
      sessions.set(rec.tokenHash, { ...rec });
    }
  }

  const persist = () => writeSessionsFile(storeFile, [...sessions.values()], fsImpl);

  const effectiveTtlMs = () => browserSessionTtlMs(config, env);
  const lastActive = (rec) => (Number.isFinite(rec.lastActiveAt) ? rec.lastActiveAt : rec.createdAt);
  const effectiveExpiresAt = (rec, ttlMs = effectiveTtlMs()) => lastActive(rec) + ttlMs;
  const findValidUser = (rec) => {
    const user = (config?.users || []).find((u) => u && u.name === rec.userName && u.token);
    if (!user) return null;
    if (sha256(user.token) !== rec.tokenFingerprint) return null;
    return user;
  };

  function prune(t = now()) {
    const ttlMs = effectiveTtlMs();
    const removed = new Set();
    for (const [hash, rec] of sessions.entries()) {
      const exp = effectiveExpiresAt(rec, ttlMs);
      if (t >= exp || !findValidUser(rec)) {
        sessions.delete(hash);
        removed.add(hash);
      }
    }
    if (removed.size) persist();
    return removed;
  }

  // 시작 시 이미 만료된 세션을 정리한다
  prune();

  function issue(user, { capExpiresAt = null, preserveCreatedAt = null, lastActiveAt = null } = {}) {
    if (!user || !user.name || !user.token) throw new Error('유효한 사용자 정보가 필요합니다');
    const t = now();
    prune(t);
    const ttlMs = effectiveTtlMs();
    const createdAt = Number.isFinite(preserveCreatedAt) ? Math.min(preserveCreatedAt, t) : t;
    const active = Number.isFinite(lastActiveAt) ? Math.min(Math.max(lastActiveAt, createdAt), t) : t;
    let expiresAt = active + ttlMs;
    if (Number.isFinite(capExpiresAt)) expiresAt = Math.min(expiresAt, capExpiresAt);
    if (expiresAt <= t) return null;
    const token = randomSessionToken();
    const tokenHash = sha256(token);
    const rec = {
      tokenHash,
      userName: user.name,
      tokenFingerprint: sha256(user.token),
      createdAt,
      lastActiveAt: active,
      expiresAt,
      ttlMinutes: Math.max(BROWSER_SESSION_TTL_RANGE[0], Math.min(BROWSER_SESSION_TTL_RANGE[1], Math.ceil(ttlMs / 60_000))),
    };
    sessions.set(tokenHash, rec);
    persist();
    return {
      token,
      tokenHash,
      createdAt: new Date(createdAt).toISOString(),
      expiresAt: new Date(expiresAt).toISOString(),
      ttlMs: Math.max(0, expiresAt - t),
      ttlMinutes: rec.ttlMinutes,
    };
  }

  function resolve(token, t = now()) {
    if (!isSessionToken(token)) return null;
    const tokenHash = sha256(token);
    const rec = sessions.get(tokenHash);
    if (!rec) return { user: null, expired: true, reason: 'SESSION_EXPIRED' };
    const ttlMs = effectiveTtlMs();
    const exp = effectiveExpiresAt(rec, ttlMs);
    if (t >= exp) {
      sessions.delete(tokenHash);
      persist();
      return { user: null, expired: true, reason: 'SESSION_EXPIRED' };
    }
    const user = findValidUser(rec);
    if (!user) {
      sessions.delete(tokenHash);
      persist();
      return { user: null, expired: true, reason: 'TOKEN_REVOKED' };
    }
    return {
      user,
      expired: false,
      session: {
        tokenHash,
        userName: user.name,
        createdAt: rec.createdAt,
        lastActiveAt: lastActive(rec),
        expiresAt: exp,
        createdAtIso: new Date(rec.createdAt).toISOString(),
        expiresAtIso: new Date(exp).toISOString(),
        ttlMs,
        ttlMinutes: Math.max(BROWSER_SESSION_TTL_RANGE[0], Math.min(BROWSER_SESSION_TTL_RANGE[1], Math.round(ttlMs / 60_000) || 1)),
      },
    };
  }

  /** 사용자 활동 알림: 살아 있는 세션의 마지막 활동 시각을 지금으로 — 만료가 지금 + 설정 시간으로 밀린다. 만료·무효면 resolve 와 같은 답 */
  function touch(token, t = now()) {
    const res = resolve(token, t);
    if (!res?.user) return res;
    const rec = sessions.get(res.session.tokenHash);
    const ttlMs = effectiveTtlMs();
    rec.lastActiveAt = t;
    rec.expiresAt = t + ttlMs;
    persist();
    return resolve(token, t);
  }

  function isSessionValid(sessionInfo, t = now()) {
    if (!sessionInfo?.tokenHash) return true;
    const rec = sessions.get(sessionInfo.tokenHash);
    if (!rec) return false;
    const exp = effectiveExpiresAt(rec);
    if (t >= exp) {
      sessions.delete(sessionInfo.tokenHash);
      persist();
      return false;
    }
    if (!findValidUser(rec)) {
      sessions.delete(sessionInfo.tokenHash);
      persist();
      return false;
    }
    return true;
  }

  function revoke(token) {
    if (!isSessionToken(token)) return false;
    const tokenHash = sha256(token);
    const had = sessions.delete(tokenHash);
    if (had) persist();
    return had;
  }

  function revokeByHash(tokenHash) {
    if (!tokenHash) return false;
    const had = sessions.delete(tokenHash);
    if (had) persist();
    return had;
  }

  function revokeUser(userName, { keepTokenHash = null } = {}) {
    if (!userName) return 0;
    let count = 0;
    for (const [hash, rec] of sessions.entries()) {
      if (rec.userName === userName && hash !== keepTokenHash) {
        sessions.delete(hash);
        count++;
      }
    }
    if (count) persist();
    return count;
  }

  /**
   * 사용자가 자신의 접속 토큰을 바꿨을 때 현재 브라우저 세션이 끊기지 않도록
   * 기존 세션의 createdAt·마지막 활동·만료 시각을 유지하면서 새 접속 토큰 지문에 묶인 새 세션을 발급한다.
   * (토큰 바꾸기 자체는 활동 연장이 아니다 — 만료는 그대로.)
   */
  function reissueForRotatedToken(user, prevSession) {
    if (!user || !prevSession) return null;
    const issued = issue(user, { preserveCreatedAt: prevSession.createdAt, lastActiveAt: prevSession.lastActiveAt, capExpiresAt: prevSession.expiresAt });
    revokeByHash(prevSession.tokenHash);
    return issued;
  }

  const enabled = () => browserSessionEnabled(config);
  const ttlMs = () => effectiveTtlMs();
  const listActive = (t = now()) => {
    prune(t);
    const curTtl = effectiveTtlMs();
    return [...sessions.values()].map((rec) => ({
      tokenHash: rec.tokenHash,
      userName: rec.userName,
      createdAt: new Date(rec.createdAt).toISOString(),
      expiresAt: new Date(effectiveExpiresAt(rec, curTtl)).toISOString(),
    }));
  };

  return { issue, resolve, touch, isSessionValid, revoke, revokeByHash, revokeUser, reissueForRotatedToken, prune, enabled, ttlMs, listActive };
}
