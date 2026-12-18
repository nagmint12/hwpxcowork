// [hwpx-cowork] 2026-12-14 틀린 접속 토큰 시도 제한(사용자 지시 '1분에 30회'):
//   한 접속지(아래 clientKey)가 최근 1분에 틀린 토큰을 30번 냈으면, 가장 오래된 실패가 1분을 넘길 때까지 그 접속지의 토큰 확인을 하지 않고 429 로 답한다.
//   세는 것: 사람이 정한 접속 토큰 꼴(짧을 수 있어 대입으로 맞힐 수 있다)이 틀린 경우만.
//   세지도 막지도 않는 것: 브라우저 세션 토큰(hwpxs_…)·AI 앱 연결 토큰(hwpx_at_…) — 서버가 만든 긴 무작위라 대입이 안 되고,
//     막으면 공격 한 번에 로그인해 있던 사람까지 끊긴다(공개 주소는 중계 때문에 접속지가 하나로 보일 수 있다 — clientKey).
//   토큰 없는 요청은 세지 않는다(대입이 아니다).
// 메모리만 쓴다(재시작하면 비워진다). 접속지 수가 많아도 1만 개까지만 기억한다.
import { isSessionToken } from './browser-sessions.js';

export const TOKEN_FAIL_LIMIT = 30;
export const TOKEN_FAIL_WINDOW_MS = 60_000;
const MAX_KEYS = 10_000;

const LOOPBACK = new Set(['127.0.0.1', '::1']);
const bare = (ip) => String(ip || '').replace(/^::ffff:/, '');

/** 대입으로 맞힐 수 있는 토큰인가(서버가 만든 긴 무작위 토큰은 아니다) */
export function guessableToken(token) {
  if (typeof token !== 'string' || !token) return false;
  if (isSessionToken(token)) return false;
  if (token.startsWith('hwpx_at_') && token.length >= 24) return false;
  return true;
}

/** 요청의 접속지: 이 PC 안(중계·Caddy·cloudflared)에서 넘어온 요청이면 넘겨준 쪽이 적은 클라이언트 주소, 아니면 연결 주소.
 *  바깥 연결이 보낸 X-Forwarded-For 는 믿지 않는다(이 PC 안에서 온 요청만). */
export function clientKey(req) {
  const peer = bare(req?.socket?.remoteAddress);
  if (LOOPBACK.has(peer)) {
    const h = req.headers || {};
    const cf = String(h['cf-connecting-ip'] || '').trim();
    if (cf) return `fwd:${bare(cf)}`;
    const xff = String(h['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return `fwd:${bare(xff[xff.length - 1])}`;   // 마지막 = 바로 앞 프록시(Caddy)가 적은 값
    return `direct:${peer}`;
  }
  return `peer:${peer || 'unknown'}`;
}

export function createTokenThrottle({ limit = TOKEN_FAIL_LIMIT, windowMs = TOKEN_FAIL_WINDOW_MS, now = () => Date.now() } = {}) {
  const fails = new Map();   // key → 실패 시각 배열(오래된 것부터)
  const recent = (key, t) => {
    const list = fails.get(key);
    if (!list) return null;
    while (list.length && list[0] <= t - windowMs) list.shift();
    if (!list.length) { fails.delete(key); return null; }
    return list;
  };
  return {
    /** 막혔으면 다시 시도할 수 있을 때까지 남은 초, 아니면 0 */
    retryAfter(key, t = now()) {
      const list = recent(key, t);
      if (!list || list.length < limit) return 0;
      return Math.max(1, Math.ceil((list[list.length - limit] + windowMs - t) / 1000));
    },
    fail(key, t = now()) {
      const list = recent(key, t) || [];
      list.push(t);
      if (list.length > limit) list.splice(0, list.length - limit);   // 판정에는 최근 limit 개면 된다
      fails.delete(key); fails.set(key, list);
      if (fails.size > MAX_KEYS) fails.delete(fails.keys().next().value);
    },
    size: () => fails.size,
  };
}

/** 서버 프로세스 하나에 하나(HWPX /mcp·office /mcp/*·REST·WebSocket 이 함께 센다) */
export const tokenThrottle = createTokenThrottle();

export const throttleMessage = (sec) => `틀린 토큰을 너무 많이 넣었습니다. ${sec}초 뒤 다시 시도해 주세요.`;

/** 토큰을 확인하기 전에 부른다: 막혔으면 { blocked: 초 }, 아니면 { key }.
 *  확인이 실패하면 noteFailure(gate, token) 를 부른다. */
export function tokenGate(req, token, throttle = tokenThrottle) {
  if (!guessableToken(token)) return { key: null, blocked: 0 };
  const key = clientKey(req);
  return { key, blocked: throttle.retryAfter(key) };
}
export function noteFailure(gate, throttle = tokenThrottle) {
  if (gate?.key) throttle.fail(gate.key);
}
