// [hwpx-cowork] 2026-12-21 관리자 운영 상태 GET /api/admin/health(server/health.js) — 권한·모양·표본 고리 한도·경고 문턱·감독 기록 읽기·features.adminHealth
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers/server.mjs';
import { healthWarnings, restartsFromJournal, readSupervisorRestarts, pushRing, errorCode, THRESHOLDS, TREND_MAX, MIN_FREE_DEFAULT } from '../server/health.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GB = 1024 ** 3;

test('표본 고리: 한도(120개)와 60분 창 밖은 버린다', () => {
  const ring = [];
  const t0 = 1_000_000_000;
  for (let i = 0; i < 500; i++) pushRing(ring, { ms: t0 + i }, { now: t0 + i });
  assert.equal(ring.length, TREND_MAX);
  assert.equal(ring[0].ms, t0 + 500 - TREND_MAX);
  const old = [];
  pushRing(old, { ms: t0 }, { now: t0 });
  pushRing(old, { ms: t0 + 61 * 60_000 }, { now: t0 + 61 * 60_000 });
  assert.deepEqual(old.map((x) => x.ms), [t0 + 61 * 60_000]);
});

test('경고 문턱: 힙·이벤트 루프·디스크·실행기·재시작·PDF', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  const base = { memory: { heapUsedPct: 10, heapUsed: 1, heapLimit: 10 }, eventLoop: { recentMaxMs: 10 }, disk: { freeBytes: 100 * GB, minFreeBytes: 2 * GB }, requests: { pending: 0 }, runners: [], supervisor: { restarts: [] }, pdf: { done: 0, failed: 0, failRate: 0 } };
  assert.deepEqual(healthWarnings(base, { now }), []);
  const codes = (h) => healthWarnings({ ...base, ...h }, { now }).map((w) => `${w.level}:${w.code}`);
  assert.deepEqual(codes({ memory: { heapUsedPct: 80, heapUsed: 8, heapLimit: 10 } }), ['warn:HEAP_HIGH']);
  assert.deepEqual(codes({ memory: { heapUsedPct: 79.9, heapUsed: 8, heapLimit: 10 } }), []);
  assert.deepEqual(codes({ memory: { heapUsedPct: 92, heapUsed: 9, heapLimit: 10 } }), ['danger:HEAP_HIGH']);
  assert.deepEqual(codes({ eventLoop: { recentMaxMs: 5000 } }), ['warn:LOOP_BLOCKED']);
  assert.deepEqual(codes({ eventLoop: { recentMaxMs: 120_000 } }), ['danger:LOOP_BLOCKED']);
  assert.deepEqual(codes({ disk: { freeBytes: 3 * GB, minFreeBytes: 2 * GB } }), ['warn:DISK_LOW']);
  assert.deepEqual(codes({ disk: { freeBytes: 1 * GB, minFreeBytes: 2 * GB } }), ['danger:DISK_LOW']);
  // 실행기: 대기 요청이 있고 모두 10분 넘게 꺼짐일 때만
  assert.deepEqual(codes({ requests: { pending: 2 }, runners: [{ online: false }], runnersOfflineSec: 601 }), ['warn:RUNNERS_OFFLINE']);
  assert.deepEqual(codes({ requests: { pending: 2 }, runners: [{ online: false }], runnersOfflineSec: 599 }), []);
  assert.deepEqual(codes({ requests: { pending: 2 }, runners: [{ online: true }], runnersOfflineSec: 0 }), []);
  assert.deepEqual(codes({ requests: { pending: 0 }, runners: [], runnersOfflineSec: 9999 }), []);
  // 재시작: 계획하지 않은 것만 24시간 3번 이상(정상 재시작·감독 시작은 세지 않는다)
  const at = (h) => new Date(now - h * 3600_000).toISOString();
  assert.deepEqual(codes({ supervisor: { restarts: [{ at: at(1), reason: 'heartbeat' }, { at: at(2), reason: 'crash' }, { at: at(3), reason: 'crash' }] } }), ['warn:RESTARTS']);
  assert.deepEqual(codes({ supervisor: { restarts: [{ at: at(1), reason: 'planned' }, { at: at(2), reason: 'planned' }, { at: at(3), reason: 'start' }, { at: at(4), reason: 'crash' }] } }), []);
  assert.deepEqual(codes({ supervisor: { restarts: [{ at: at(1), reason: 'crash' }, { at: at(2), reason: 'crash' }, { at: at(30), reason: 'crash' }] } }), []);
  // PDF: 시도 4번 이상 + 실패율 50% 이상
  assert.deepEqual(codes({ pdf: { done: 2, failed: 2, failRate: 0.5 } }), ['warn:PDF_FAILING']);
  assert.deepEqual(codes({ pdf: { done: 1, failed: 2, failRate: 0.667 } }), []);
  assert.deepEqual(codes({ runners: [{ kind: 'codex', owner: '홍길동', online: true, consecutiveFailures: 3 }] }), ['warn:RUNNER_FAILING']);
  // 심각한 것부터
  const ws = healthWarnings({ ...base, disk: { freeBytes: 3 * GB, minFreeBytes: 2 * GB }, memory: { heapUsedPct: 95, heapUsed: 9, heapLimit: 10 } }, { now });
  assert.equal(ws[0].level, 'danger');
  assert.equal(THRESHOLDS.heapWarnPct, 80);
  assert.equal(MIN_FREE_DEFAULT, 2 * GB);
});

test('감독 기록 → 재시작 사유', () => {
  const ev = (event, extra = {}) => ({ at: `2026-12-21T0${ev.n = (ev.n || 0) + 1}:00:00.000Z`, event, ...extra });
  const list = restartsFromJournal([
    ev('supervisor-start'), ev('app-ready'),
    ev('drain-start', { reason: 'restart' }), ev('app-shutdown', { reason: 'restart' }), ev('app-exit-observed', { code: 0 }), ev('app-ready'),
    ev('heartbeat-timeout'), ev('app-exit-observed', { code: 1, signal: null }), ev('recovery-scheduled', { reason: 'unexpected-exit' }), ev('app-ready'),
    ev('fatal', { name: 'RangeError' }), ev('app-exit-observed', { code: 134 }), ev('recovery-scheduled', { reason: 'unexpected-exit' }), ev('app-ready'),
    'garbage', null, ev('app-ready'),
  ]);
  assert.deepEqual(list.map((r) => r.reason), ['start', 'planned', 'heartbeat', 'crash', 'unknown']);
  assert.equal(list[2].code, 1);
  assert.equal(list[3].code, 134);
  assert.equal(errorCode('BAD_ARGS: ops[0]'), 'BAD_ARGS');
  assert.equal(errorCode('문서 「비밀 글」을 찾지 못함'), 'FAILED');
});

test('감독 기록 파일: 없음·깨짐이면 빈 목록, 새 것부터 10개', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-health-'));
  try {
    assert.deepEqual(readSupervisorRestarts(path.join(dir, 'none')), []);
    assert.deepEqual(readSupervisorRestarts(null), []);
    fs.writeFileSync(path.join(dir, 'events.jsonl'), '{깨진\n\u0000\u0001\nnot json\n');
    assert.deepEqual(readSupervisorRestarts(dir), []);
    const lines = [];
    for (let i = 0; i < 15; i++) lines.push(JSON.stringify({ at: new Date(Date.UTC(2026, 11, 21, 0, i)).toISOString(), event: 'app-ready' }));
    fs.writeFileSync(path.join(dir, 'events.jsonl'), `${lines.join('\n')}\n{깨진 줄\n`);
    const got = readSupervisorRestarts(dir);
    assert.equal(got.length, 10);
    assert.ok(Date.parse(got[0].at) > Date.parse(got[9].at), '새 것부터');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('GET /api/admin/health: 관리자 200·모양, 편집자 403, 토큰 없음 401, features.adminHealth', { timeout: 120000 }, async () => {
  const srv = await startServer({ env: { HWPX_COWORK_HEALTH_SAMPLE_MS: '250' } });
  try {
    assert.equal(srv.config.features.adminHealth, true);
    const A = srv.api('admin');
    assert.equal((await A.res('/api/admin/health', { token: null })).status, 401);
    assert.equal((await srv.api('a').res('/api/admin/health')).status, 403);
    await sleep(2600);   // 표본 몇 번 + 2초 기억이 지나게
    const h = await A('/api/admin/health');
    for (const k of ['version', 'at', 'instance', 'memory', 'eventLoop', 'connections', 'requests', 'pdf', 'runners', 'supervisor', 'disk', 'caches', 'warnings']) assert.ok(k in h, `열쇠 ${k}`);
    assert.equal(h.version, 1);
    assert.equal(h.instance.id, srv.nonce);
    assert.ok(h.memory.heapLimit > 0 && h.memory.heapUsedPct > 0 && h.memory.heapUsedPct < 100);
    assert.ok(h.memory.trend.length >= 2, `표본 ${h.memory.trend.length}`);
    assert.ok(h.eventLoop.trend.length >= 2);
    for (const k of ['mean', 'p50', 'p99', 'max']) assert.equal(typeof h.eventLoop.delayMs[k], 'number');
    assert.equal(typeof h.connections.ws, 'number');
    assert.equal(h.connections.mcpSessions, 0);
    assert.deepEqual([h.requests.working, h.requests.pending], [0, 0]);
    assert.ok(Array.isArray(h.runners));
    assert.deepEqual(h.supervisor.restarts, [], '감독 없이 띄운 서버 — 감독 기록 없음');
    assert.ok(h.disk.totalBytes > 0 && h.disk.freeBytes > 0);
    assert.equal(h.disk.minFreeBytes, MIN_FREE_DEFAULT);
    assert.ok(h.caches && typeof h.caches === 'object' && 'docCache' in h.caches);
    assert.ok(Array.isArray(h.warnings));
    // 응답에 토큰·데이터 폴더 절대 경로가 없다
    const text = JSON.stringify(h);
    for (const t of Object.values(srv.tokens).filter(Boolean)) assert.ok(!text.includes(t), '토큰');
    assert.ok(!text.includes(srv.dataDir) && !text.includes(srv.dataDir.replaceAll('\\', '\\\\')), '데이터 폴더 경로');
    // 감독 기록이 생기면 읽는다(서버 자식과 감독은 같은 runtime/events.jsonl 에 쓴다)
    const journal = path.join(srv.dataDir, 'runtime', 'events.jsonl');
    fs.mkdirSync(path.dirname(journal), { recursive: true });
    const now = Date.now();
    const e = (dt, event, extra = {}) => `${JSON.stringify({ at: new Date(now - dt).toISOString(), pid: 1, event, ...extra })}\n`;
    fs.appendFileSync(journal, e(5000, 'heartbeat-timeout') + e(4000, 'app-exit-observed', { code: 1 }) + e(3000, 'app-ready') + e(2000, 'app-shutdown', { reason: 'restart' }) + e(1000, 'app-ready'));
    await sleep(2100);
    const h2 = await A('/api/admin/health');
    assert.deepEqual(h2.supervisor.restarts.map((r) => r.reason), ['planned', 'heartbeat']);
    // 옛 경로는 그대로
    const pc = await A('/api/admin/perf-cache');
    assert.ok('docCache' in pc);
  } finally { await srv.stop(); }
});
