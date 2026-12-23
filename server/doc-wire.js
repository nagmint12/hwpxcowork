// [hwpx-cowork] 2026-12-22 메인 ↔ 문서 작업자(server/doc-workers.js ↔ doc-worker.js) 사이에 오가는 값의 꼴.
// 구조 복제(postMessage)는 Buffer 를 Uint8Array 로, 오류를 보통 Error 로 바꾼다 — 부른 쪽 코드(instanceof ServiceError·Buffer.isBuffer)가 그대로 돌게 되살린다.
import { ServiceError } from './service-error.js';
import { EngineError } from '../engine/errors.js';

/** 값 안의 바이트 자리(길 배열)를 모은다 — 보내는 쪽(작업자)이 센다. 읽기 전용 */
export function bytePaths(value) {
  const out = []; const seen = new Set();
  const walk = (v, at) => {
    if (v == null || typeof v !== 'object') return;
    if (v instanceof Uint8Array) { out.push(at); return; }
    if (seen.has(v) || ArrayBuffer.isView(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) walk(v[i], [...at, i]); return; }
    if (v instanceof Map || v instanceof Set || v instanceof Date) return;
    for (const k of Object.keys(v)) { const x = v[k]; if (x !== null && typeof x === 'object') walk(x, [...at, k]); }
  };
  walk(value, []);
  return out;
}
const asBuffer = (u) => (Buffer.isBuffer(u) ? u : Buffer.from(u.buffer, u.byteOffset, u.byteLength));
/** bytePaths 로 적은 자리의 Uint8Array 를 Buffer 로(제자리) */
export function reviveBytes(value, paths) {
  for (const at of paths || []) {
    if (!at.length) return asBuffer(value);
    let o = value; for (let i = 0; i < at.length - 1; i++) o = o?.[at[i]];
    const k = at.at(-1); if (o?.[k] instanceof Uint8Array) o[k] = asBuffer(o[k]);
  }
  return value;
}

// [hwpx-cowork] 2026-12-23 서버 AI 실행의 표지(server/service.js API_SERVER_RUN)는 기호 키라 구조 복제에서 빠진다 — 메인 ↔ 작업자 어느 쪽으로 건너든
// 보내는 쪽이 인자 자리와 값을 따로 적고(actorRuns), 받는 쪽이 제 서비스의 기호로 다시 단다(reviveActors). 사용자는 늘 맨 바깥 인자다
/** 실행 표지를 단 인자의 [자리, 값] 목록(없으면 undefined). runOf = (인자) → 값 | null */
export function actorRuns(args, runOf) {
  let out; for (let i = 0; i < args.length; i++) { const run = runOf(args[i]); if (run) (out ||= []).push([i, run]); }
  return out;
}
/** actorRuns 가 적은 자리에 표지를 다시 단다(제자리). mark = (인자, 값) → 표지를 단 인자 */
export function reviveActors(args, runs, mark) { for (const [i, run] of runs || []) args[i] = mark(args[i], run); return args; }

const plain = (v) => { try { return structuredClone(v); } catch { return undefined; } };
export function packError(e) {
  if (!(e instanceof Error)) return { kind: 'value', value: plain(e) };
  const own = {};
  for (const k of Object.keys(e)) { if (k === 'cause') continue; const v = plain(e[k]); if (v !== undefined) own[k] = v; }
  return { kind: e instanceof ServiceError ? 'service' : e instanceof EngineError ? 'engine' : 'error', name: e.name, message: e.message, stack: e.stack, own };
}
export function unpackError(p) {
  if (p?.kind === 'value') return p.value;
  const e = p.kind === 'service' ? new ServiceError(p.own.code, p.message, p.own.status, p.own.extra) : p.kind === 'engine' ? new EngineError(p.own.code, p.message) : new Error(p.message);
  Object.assign(e, p.own);
  if (e.name !== p.name) Object.defineProperty(e, 'name', { value: p.name, configurable: true, writable: true });
  e.stack = p.stack;
  return e;
}

/** 요청·응답 짝 맞추기(양쪽이 함께 쓴다): call(보낼 것) → Promise, settle(답) */
export class Pending {
  constructor() { this.map = new Map(); this.seq = 0; }
  open(info = null) { const n = ++this.seq; let ok, no; const promise = new Promise((a, b) => { ok = a; no = b; }); this.map.set(n, { ok, no, info }); return { n, promise }; }
  settle(m) { const e = this.map.get(m.n); if (!e) return; this.map.delete(m.n); if (m.error) e.no(unpackError(m.error)); else e.ok(reviveBytes(m.value, m.bytes)); }
  failAll(make) { const all = [...this.map.values()]; this.map.clear(); for (const e of all) e.no(make(e.info)); }
}
