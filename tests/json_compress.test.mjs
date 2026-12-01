// JSON 응답 압축과 기록마다 한 번만 만드는 응답 본문(server/json-compress.js — 2026-11-24 문서 열기 속도).
//  - jsonCompression(): 큰 res.json 본문을 br·gzip 으로, 작은 본문·압축을 받지 않는 요청·HEAD 는 그대로. 압축본을 보내다 던져도 프로세스가 죽지 않는다
//    (처리 안 된 rejection 없음 — Node 22+ 는 그것으로 프로세스를 끝낸다).
//  - etagMatches(): If-None-Match 약한 비교.
//  - VersionedPayloads: 기록·메모리 문서가 같을 때만 다시 쓰고, 압축본은 한 번만 만든다.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import express from 'express';
import { jsonCompression, etagMatches, VersionedPayloads, acceptedEncoding, compressBuffer } from '../server/json-compress.js';

const BIG = { items: Array.from({ length: 400 }, (_, i) => ({ ref: `s0/p${i}`, text: `문단 ${i} — 같은 글이 되풀이되는 본문입니다.` })) };
const SMALL = { ok: true };

function request(base, p, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(p, base), { method, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}
const plain = (r) => { const e = r.headers['content-encoding']; return e === 'br' ? zlib.brotliDecompressSync(r.body) : e === 'gzip' ? zlib.gunzipSync(r.body) : r.body; };

async function withApp(fn) {
  const app = express();
  app.use('/api', jsonCompression());
  app.get('/api/big', (req, res) => res.json(BIG));
  app.get('/api/small', (req, res) => res.json(SMALL));
  app.get('/api/typed', (req, res) => { res.setHeader('Content-Type', 'application/problem+json'); res.status(409).json(BIG); });
  // 압축본을 보내려는 첫 res.send 가 던진다 → 원래 res.json 으로 물러난다
  app.get('/api/send-throws-once', (req, res) => {
    const send = res.send.bind(res); let n = 0;
    res.send = (b) => { if (n++ === 0) throw new Error('시험: 보내다 던짐'); return send(b); };
    res.json(BIG);
  });
  // 물러난 길도 던진다 → 연결을 닫는다(프로세스는 산다)
  app.get('/api/send-throws', (req, res) => { res.send = () => { throw new Error('시험: 늘 던짐'); }; res.json(BIG); });
  // 처리기가 먼저 답을 보낸 뒤 res.json 을 또 부른다 → 둘째는 버린다
  app.get('/api/twice', (req, res) => { res.json(BIG); res.status(200).type('text/plain').end('먼저 보낸 답'); });
  app.get('/outside', (req, res) => res.json(BIG));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  try { return await fn(base); } finally { await new Promise((r) => server.close(r)); }
}

test('jsonCompression: 큰 본문은 br·gzip, 작은 본문·받지 않는 요청·HEAD·/api 밖은 그대로', async () => {
  const unhandled = []; const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    await withApp(async (base) => {
      const br = await request(base, '/api/big', { headers: { 'Accept-Encoding': 'gzip, deflate, br' } });
      assert.equal(br.status, 200);
      assert.equal(br.headers['content-encoding'], 'br');
      assert.match(br.headers['content-type'], /^application\/json/);
      assert.match(String(br.headers.vary), /Accept-Encoding/i);
      assert.deepEqual(JSON.parse(plain(br)), BIG);
      assert.ok(br.body.length < JSON.stringify(BIG).length / 3, `압축본이 충분히 작다(${br.body.length}B)`);
      assert.ok(br.headers.etag, 'ETag 는 예전처럼 res.send 가 단다');

      const gz = await request(base, '/api/big', { headers: { 'Accept-Encoding': 'gzip' } });
      assert.equal(gz.headers['content-encoding'], 'gzip');
      assert.deepEqual(JSON.parse(plain(gz)), BIG);

      for (const headers of [{}, { 'Accept-Encoding': 'identity' }, { 'Accept-Encoding': 'br;q=0, gzip;q=0' }]) {
        const none = await request(base, '/api/big', { headers });
        assert.equal(none.headers['content-encoding'], undefined, JSON.stringify(headers));
        assert.deepEqual(JSON.parse(none.body), BIG);
      }

      const small = await request(base, '/api/small', { headers: { 'Accept-Encoding': 'br' } });
      assert.equal(small.headers['content-encoding'], undefined, '1KB 아래는 그대로');
      assert.deepEqual(JSON.parse(small.body), SMALL);

      const head = await request(base, '/api/big', { method: 'HEAD', headers: { 'Accept-Encoding': 'br' } });
      assert.equal(head.status, 200); assert.equal(head.body.length, 0); assert.equal(head.headers['content-encoding'], undefined);

      const outside = await request(base, '/outside', { headers: { 'Accept-Encoding': 'br' } });
      assert.equal(outside.headers['content-encoding'], undefined, '/api 밖은 감싸지 않는다');

      // 처리기가 정한 상태·Content-Type 은 그대로
      const typed = await request(base, '/api/typed', { headers: { 'Accept-Encoding': 'br' } });
      assert.equal(typed.status, 409);
      assert.match(typed.headers['content-type'], /^application\/problem\+json/);
      assert.equal(typed.headers['content-encoding'], 'br');
      assert.deepEqual(JSON.parse(plain(typed)), BIG);

      // 같은 본문·같은 압축이면 ETag 가 같고, 그 ETag 로 다시 물으면 304
      const again = await request(base, '/api/big', { headers: { 'Accept-Encoding': 'gzip, deflate, br', 'If-None-Match': br.headers.etag } });
      assert.equal(again.status, 304); assert.equal(again.body.length, 0);
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(unhandled, [], '처리 안 된 rejection 이 없다');
  } finally { process.off('unhandledRejection', onUnhandled); }
});

test('jsonCompression: 압축본을 보내다 던지면 원래 res.json 으로, 그것도 던지면 연결만 닫는다 — 처리 안 된 rejection 없음', async () => {
  const unhandled = []; const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    await withApp(async (base) => {
      const once = await request(base, '/api/send-throws-once', { headers: { 'Accept-Encoding': 'br' } });
      assert.equal(once.status, 200);
      assert.equal(once.headers['content-encoding'], undefined, '물러난 답은 압축 없이');
      assert.deepEqual(JSON.parse(once.body), BIG);

      await assert.rejects(request(base, '/api/send-throws', { headers: { 'Accept-Encoding': 'br' } }), '연결이 닫힌다');

      const twice = await request(base, '/api/twice', { headers: { 'Accept-Encoding': 'br' } });
      assert.equal(twice.status, 200);
      assert.equal(twice.body.toString('utf8'), '먼저 보낸 답');

      // 서버는 살아 있다
      const ok = await request(base, '/api/small');
      assert.deepEqual(JSON.parse(ok.body), SMALL);
    });
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(unhandled, [], '처리 안 된 rejection 이 없다');
  } finally { process.off('unhandledRejection', onUnhandled); }
});

test('acceptedEncoding·etagMatches', () => {
  const req = (headers) => ({ headers });
  assert.equal(acceptedEncoding(req({ 'accept-encoding': 'gzip, br' })), 'br');
  assert.equal(acceptedEncoding(req({ 'accept-encoding': 'gzip' })), 'gzip');
  assert.equal(acceptedEncoding(req({ 'accept-encoding': 'br;q=0, gzip' })), 'gzip');
  assert.equal(acceptedEncoding(req({})), null);

  const tag = 'W/"p12-final-1-abcd"';
  assert.equal(etagMatches(req({ 'if-none-match': tag }), tag), true);
  assert.equal(etagMatches(req({ 'if-none-match': '"p12-final-1-abcd"' }), tag), true, '약한 비교 — W/ 는 떼고 견준다');
  assert.equal(etagMatches(req({ 'if-none-match': 'W/"x", W/"p12-final-1-abcd"' }), tag), true);
  assert.equal(etagMatches(req({ 'if-none-match': '*' }), tag), true);
  assert.equal(etagMatches(req({ 'if-none-match': 'W/"p13-final-1-abcd"' }), tag), false);
  assert.equal(etagMatches(req({}), tag), false);
  assert.equal(etagMatches(req({ 'if-none-match': tag }), ''), false);
});

test('VersionedPayloads: 기록·메모리 문서가 같을 때만 다시 쓴다, 압축본은 한 번만 만든다, 넘치면 오래 안 쓴 문서부터 버린다', async () => {
  const cache = new VersionedPayloads({ maxBytes: 5000, maxDocs: 2 });
  const docA = {}; const docA2 = {}; const docB = {}; const docC = {};
  const buf = Buffer.from(Buffer.from(JSON.stringify(BIG)).subarray(0, 2000));   // 꼭 2000바이트
  const item = cache.put('a', 3, docA, 'final|1', buf);
  assert.equal(cache.get('a', 3, docA, 'final|1'), item);
  assert.equal(cache.get('a', 3, docA, 'markup|1'), null, '다른 보기');
  assert.equal(cache.get('a', 4, docA, 'final|1'), null, '다른 기록');
  assert.equal(cache.get('a', 3, docA2, 'final|1'), null, '다른 메모리 문서(같은 기록 번호라도 다시 읽은 문서)');
  assert.equal(cache.get('x', 3, docA, 'final|1'), null);

  // 압축본: 같은 때의 요청은 같은 작업을 기다리고, 끝난 뒤에는 같은 바이트를 준다
  const [e1, e2] = await Promise.all([cache.encoded(item, 'br'), cache.encoded(item, 'br')]);
  assert.equal(e1, e2);
  assert.equal(await cache.encoded(item, 'br'), e1);
  assert.ok(zlib.brotliDecompressSync(e1).equals(buf));
  assert.ok(zlib.gunzipSync(await cache.encoded(item, 'gzip')).equals(buf));
  assert.ok((await compressBuffer(buf, 'br')).equals(e1), '같은 본문의 압축은 늘 같은 바이트(ETag 가 흔들리지 않는다)');

  // 기록이 바뀌면 그 문서의 예전 항목은 모두 버린다
  cache.put('a', 3, docA, 'markup|1', buf);
  const next = cache.put('a', 4, docA, 'final|1', buf);
  assert.equal(cache.get('a', 4, docA, 'final|1'), next);
  assert.equal(cache.get('a', 3, docA, 'markup|1'), null);

  // 문서 수 상한 2: a 를 다시 쓰고 c 를 넣으면 가장 오래 안 쓴 b 가 나간다
  cache.put('b', 1, docB, 'final|1', buf);
  assert.ok(cache.get('a', 4, docA, 'final|1'));
  cache.put('c', 1, docC, 'final|1', buf);
  assert.equal(cache.get('b', 1, docB, 'final|1'), null);
  assert.ok(cache.get('a', 4, docA, 'final|1')); assert.ok(cache.get('c', 1, docC, 'final|1'));

  // 바이트 상한 5000: 2000B 항목 셋은 못 든다 — 방금 넣은 문서는 남긴다
  const one = new VersionedPayloads({ maxBytes: 5000, maxDocs: 10 });
  for (const id of ['p', 'q', 'r']) one.put(id, 1, docA, 'final|1', buf);
  assert.equal(one.get('p', 1, docA, 'final|1'), null);
  assert.ok(one.get('q', 1, docA, 'final|1')); assert.ok(one.get('r', 1, docA, 'final|1'));
  const huge = new VersionedPayloads({ maxBytes: 100, maxDocs: 10 });
  huge.put('only', 1, docA, 'final|1', buf);
  assert.ok(huge.get('only', 1, docA, 'final|1'), '상한보다 큰 것 하나는 남는다(방금 넣은 것)');

  cache.drop('a');
  assert.equal(cache.get('a', 4, docA, 'final|1'), null);
});
