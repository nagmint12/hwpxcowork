// [hwpx-cowork] 2026-12-11 사용자 지시 '최대 파일 제한 2기가로 두고 관리자 어딘가에 옵션으로':
// 첨부 한 파일 최대(기본 2GB, 관리자 [기능 설정] 1~2048MB — 재시작 없이 다음 올리기부터) · 받기 예산(한 사람·서버 전체) ·
// 서버가 여는 한도(그보다 큰 첨부는 저장·내려받기만 — 내려받기는 파일에서 흘려 보낸다). server/upload-limits.js, 설계 docs/MCP_REDESIGN_2026-11-16.md §41.3
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { attachMaxBytes, ATTACH_MAX_CEILING, guardLimitsFor, sizeText, openMaxBytes, OPEN_MAX_BYTES } from '../server/upload-limits.js';
import { GUARD_LIMITS } from '../server/upload-guard.js';

const MiB = 1024 * 1024;

test('한도 값: 기본 2GB, 설정은 2GB 안으로, 묶음 검사 한도는 첨부 한도에 맞춰 넓힌다', () => {
  assert.equal(attachMaxBytes({}), 2048 * MiB);
  assert.equal(attachMaxBytes({ attachments: { maxBytes: 10 * MiB } }), 10 * MiB);
  assert.equal(attachMaxBytes({ attachments: { maxBytes: 9e12 } }), ATTACH_MAX_CEILING, '2GB 를 넘는 설정은 2GB');
  assert.equal(attachMaxBytes({ attachments: { maxBytes: -1 } }), 2048 * MiB);
  assert.equal(openMaxBytes({}), OPEN_MAX_BYTES);
  const g = guardLimitsFor({ attachments: { maxBytes: 2048 * MiB } }, GUARD_LIMITS);
  assert.equal(g.entry, 2048 * MiB); assert.equal(g.total, 4096 * MiB);
  assert.equal(g.ratio, GUARD_LIMITS.ratio, '압축률 검사는 그대로');
  const small = guardLimitsFor({ attachments: { maxBytes: 5 * MiB } }, GUARD_LIMITS);
  assert.deepEqual(small, { ...GUARD_LIMITS }, '작은 첨부 한도에서는 기본 묶음 한도 그대로');
  assert.equal(sizeText(2048 * MiB), '2GB'); assert.equal(sizeText(1536 * MiB), '1.5GB'); assert.equal(sizeText(300 * MiB), '300MB');
});

/** 본문을 천천히 보내는 올리기(받기 예산 시험) — 앞부분만 보내고 멈춘 채 연결을 쥔다 */
function slowUpload(base, token, docId, size, name = 'slow.csv') {
  const u = new URL(`/api/docs/${docId}/attachments`, base);
  const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream', 'Content-Length': size, 'x-file-name': encodeURIComponent(name) } });
  const done = new Promise((resolve) => { req.on('response', (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }); req.on('error', () => resolve('error')); });
  req.write(Buffer.alloc(64 * 1024, 0x41));
  return { req, done, finish: () => req.end(Buffer.alloc(size - 64 * 1024, 0x41)) };
}

test('서버: 기본 2GB · 관리자 [기능 설정]에서 바꾸면 재시작 없이 다음 올리기부터 · 받기 예산 · 큰 첨부는 저장·흘려 보내기만', async () => {
  const srv = await startServer({ config: { attachments: { openMaxBytes: MiB } } });
  try {
    const admin = srv.api('admin'); const a = srv.api('a');
    assert.equal((await a('/api/config')).attachments.maxBytes, 2048 * MiB, '설정에 값이 없으면 2GB');
    // 기능 설정: 관리자만, 범위·꼴 검사
    assert.equal((await a.res('/api/admin/features')).status, 403);
    const f0 = await admin('/api/admin/features');
    assert.deepEqual(f0.attachments, { maxMb: 2048, savedMb: null, defaultMb: 2048, openMb: 1, webFetch: false });   // [2026-12-14] 서버가 웹 파일 받기(기본 끔)
    assert.deepEqual(f0.range.attachMaxMb, [1, 2048]);
    for (const bad of [{ maxMb: 0 }, { maxMb: 2049 }, { maxMb: 1.5 }, { maxMb: '10' }, { maxMb: 10, other: 1 }, {}]) {
      const r = await admin.res('/api/admin/features', { method: 'PATCH', body: { features: { attachments: bad }, revision: f0.revision } });
      assert.equal(r.status, 400, JSON.stringify(bad)); assert.equal(r.data.error, 'INVALID_FEATURES');
    }
    assert.equal((await a.res('/api/admin/features', { method: 'PATCH', body: { features: { attachments: { maxMb: 1 } }, revision: f0.revision } })).status, 403);
    // 1MB 로 낮춘다 → 저장되고(config 파일) 바로 적용
    const f1 = await admin('/api/admin/features', { method: 'PATCH', body: { features: { attachments: { maxMb: 1 } }, revision: f0.revision } });
    assert.equal(f1.attachments.maxMb, 1); assert.equal(f1.attachments.savedMb, 1);
    assert.equal(JSON.parse(fs.readFileSync(srv.configPath, 'utf8')).attachments.maxBytes, MiB);
    assert.equal((await a('/api/config')).attachments.maxBytes, MiB);
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('chart_hangul.hwpx'));
    const put = (bytes, name) => a.res(`/api/docs/${doc.id}/attachments`, { method: 'POST', body: bytes, headers: { 'x-file-name': encodeURIComponent(name) } });
    const over = await put(Buffer.alloc(MiB + 10, 0x41), 'big.csv');
    assert.equal(over.status, 413); assert.equal(over.data.error, 'TOO_LARGE'); assert.match(over.data.message, /1MB/);
    assert.equal((await put(Buffer.from('a,b\n1,2\n'), 'ok.csv')).status, 200, '작은 첨부는 받는다');

    // 4MB 로 → 받기 예산: 한 사람은 한꺼번에 4MB 까지, 서버 전체는 8MB(한 파일 최대의 2배)
    const f2 = await admin('/api/admin/features', { method: 'PATCH', body: { features: { attachments: { maxMb: 4 } }, revision: f1.revision } });
    assert.equal(f2.attachments.maxMb, 4);
    const first = slowUpload(srv.base, srv.tokens.a, doc.id, 3 * MiB);
    await new Promise((r) => setTimeout(r, 300));
    const busy = await put(Buffer.alloc(2 * MiB, 0x42), 'second.csv');
    assert.equal(busy.status, 503, '같은 사람이 한꺼번에 한 파일 최대를 넘게 올리면 잠시 뒤 다시'); assert.equal(busy.data.error, 'UPLOAD_BUSY');
    assert.equal(busy.headers.get('retry-after'), '30');
    const other = await srv.api('b').res(`/api/docs/${doc.id}/attachments`, { method: 'POST', body: Buffer.alloc(2 * MiB, 0x43), headers: { 'x-file-name': encodeURIComponent('other.csv') } });
    assert.notEqual(other.status, 503, '다른 사람은 서버 전체 예산 안에서 받는다');
    assert.equal((await put(Buffer.from('x,y\n'), 'tiny.csv')).status, 200, '작은 첨부는 예산과 상관없이');
    first.finish();
    assert.equal(await first.done, 200);
    const again = await put(Buffer.alloc(2 * MiB, 0x44), 'again.csv');
    assert.equal(again.status, 200, '앞 올리기가 끝나면 예산을 돌려받는다');

    // 서버가 여는 한도(이 시험은 1MB) 위의 첨부: 저장만 — 글은 뽑지 않고, 내려받기는 파일 그대로 흘려 보낸다
    const big = again.data; const bigAid = big.aid ?? big.attachment?.aid;
    assert.ok(bigAid, JSON.stringify(big).slice(0, 200));
    const list = await a(`/api/docs/${doc.id}/attachments`);
    const entry = list.find((x) => x.aid === bigAid);
    assert.match(String(entry.error || ''), /커서/);
    const got = await a.res(`/api/docs/${doc.id}/attachments/${bigAid}`);
    assert.equal(got.status, 200); assert.equal(got.data.length, 2 * MiB); assert.equal(got.data[0], 0x44);
    assert.equal(got.headers.get('content-length'), String(2 * MiB));
    assert.equal(got.headers.get('x-content-type-options'), 'nosniff');
    const text = await a.res(`/api/docs/${doc.id}/attachments/${bigAid}/text`);
    assert.match(JSON.stringify(text.data), /커서 서버에서 열지 않습니다/);
  } finally { await srv.stop(); }
});
