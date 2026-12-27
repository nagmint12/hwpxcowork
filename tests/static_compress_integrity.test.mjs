// 목적: 전원이 꺼지는 등으로 망가진 압축 사본(server/static-compress.js)을 서버가 계속 내보내 편집기가 뜨지 않던 결함(2026-12-27, Android)이 다시 생기지 않게 한다
// 압축 사본의 온전함 — 빈·끊긴·0 으로 찬 사본, 만들다 만 임시 파일, 옛 꼴 사본이 있어도 br·gzip 응답은 늘 온전해야 한다.
// 견줄 모듈은 환경 변수 HWPX_TEST_STATIC_COMPRESS(파일 경로)로 바꿀 수 있다(기본 ../server/static-compress.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import express from 'express';

const MODULE = process.env.HWPX_TEST_STATIC_COMPRESS
  ? pathToFileURL(path.resolve(process.env.HWPX_TEST_STATIC_COMPRESS)).href : new URL('../server/static-compress.js', import.meta.url).href;
const YEAR = 'public, max-age=31536000, immutable';
const ENCODINGS = ['br', 'gzip'];
const unpack = { br: zlib.brotliDecompressSync, gzip: zlib.gunzipSync };
let boots = 0;

function get(port, headers = {}, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', path: '/engine.wasm', method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c)); res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject); req.end();
  });
}

/** 임시 원본·사본 폴더. boot() = 서버를 새로 켠 것과 같다(모듈의 기억이 비어 있다) */
async function rig(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-static-ok-'));
  const root = path.join(tmp, 'root'); const cache = path.join(tmp, 'cache');
  fs.mkdirSync(root); fs.mkdirSync(cache);
  const file = path.join(root, 'engine.wasm');
  const text = Buffer.from(Array.from({ length: 6000 }, (_, i) => `${i} 엔진 ${(i * 7919) % 1013}\n`).join(''));
  fs.writeFileSync(file, text);
  const old = process.env.HWPX_COWORK_STATIC_CACHE;
  process.env.HWPX_COWORK_STATIC_CACHE = cache;
  const servers = [];
  t.after(async () => {
    for (const s of servers) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
    if (old === undefined) delete process.env.HWPX_COWORK_STATIC_CACHE; else process.env.HWPX_COWORK_STATIC_CACHE = old;
    await fs.promises.rm(tmp, { recursive: true, force: true });
  });
  const boot = async () => {
    const { compressedStatic } = await import(`${MODULE}?boot=${++boots}`);
    const opts = { setHeaders: (res) => res.setHeader('Cache-Control', YEAR) };
    const app = express();
    app.use(compressedStatic(root, opts), express.static(root, opts));
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    servers.push(server);
    return server.address().port;
  };
  const copies = () => fs.readdirSync(cache).map((n) => path.join(cache, n));
  const stat = fs.statSync(file);
  const key = crypto.createHash('sha1').update(`${file}\0${stat.size}\0${stat.mtimeMs}`).digest('hex');
  return { boot, cache, copies, file, key, text };
}

const whole = (r, enc, text, where) => {
  assert.equal(r.status, 200, where);
  assert.equal(Number(r.headers['content-length']), r.body.length, where);
  assert.ok(r.body.length > 0, `${where}: 빈 본문(Cache-Control ${r.headers['cache-control']})`);
  const body = r.headers['content-encoding'] ? unpack[enc](r.body) : r.body;
  assert.ok(body.equals(text), `${where}: 푼 내용이 원본과 다르다`);
};

// 사본이 0바이트·반 토막·끝만 잘림·길이는 맞고 0 으로 참(전원 차단 뒤 흔한 꼴) — 서버를 다시 켠 뒤에도, 켜 둔 채로도 온전한 응답이 나가고 사본이 고쳐진다
const DAMAGE = {
  '0바이트': () => Buffer.alloc(0),
  '반 토막': (b) => b.subarray(0, b.length >> 1),
  '끝 한 바이트 잘림': (b) => b.subarray(0, -1),
  '길이는 맞고 0 으로 참': (b) => Buffer.alloc(b.length),
};
for (const [name, spoil] of Object.entries(DAMAGE)) {
  test(`망가진 사본(${name}): 온전한 응답을 보내고 다시 만든다`, async (t) => {
    const x = await rig(t);
    const first = await x.boot();
    for (const enc of ENCODINGS) whole(await get(first, { 'accept-encoding': enc }), enc, x.text, `${enc} 처음`);
    const good = new Map(x.copies().map((p) => [p, fs.readFileSync(p)]));
    assert.equal(good.size, 2);
    for (const again of [true, false]) {
      for (const [p, bytes] of good) { fs.writeFileSync(p, spoil(bytes)); fs.utimesSync(p, new Date(), new Date(Date.now() - 5000)); }
      const port = again ? await x.boot() : first;
      const where = again ? '다시 켠 뒤' : '켜 둔 채';
      for (const enc of ENCODINGS) whole(await get(port, { 'accept-encoding': enc }), enc, x.text, `${enc} ${where}`);
      for (const [p, bytes] of good) assert.ok(fs.readFileSync(p).equals(bytes), `${where}: 사본이 고쳐지지 않았다`);
    }
  });
}

// 2026-12-27 앞의 판이 만든 꼴(<열쇠>.br·.gzip, 지문 없음)이 0바이트로 남은 설치 — 새 코드로 올리면 스스로 풀린다
test('옛 판이 남긴 0바이트 사본이 있어도 온전한 응답을 보낸다', async (t) => {
  const x = await rig(t);
  for (const enc of ENCODINGS) fs.writeFileSync(path.join(x.cache, `${x.key}.${enc}`), '');
  const port = await x.boot();
  for (const enc of ENCODINGS) whole(await get(port, { 'accept-encoding': enc }), enc, x.text, enc);
});

// 이름을 바꾸기 전에 내용을 디스크에 내린다(sync) — 이것이 없어 전원 차단 뒤 이름만 있고 내용이 빈 사본이 남았다
test('사본은 디스크에 내린 뒤에만 제자리 이름을 얻는다', async (t) => {
  const x = await rig(t);
  const probe = await fs.promises.open(x.file, 'r'); const proto = Object.getPrototypeOf(probe); await probe.close();
  const seen = [];
  const { sync } = proto; const { rename } = fs.promises;
  proto.sync = async function patched() { await sync.call(this); seen.push('sync'); };
  fs.promises.rename = async (a, b) => { seen.push('rename'); return rename.call(fs.promises, a, b); };
  t.after(() => { proto.sync = sync; fs.promises.rename = rename; });
  whole(await get(await x.boot(), { 'accept-encoding': 'br' }), 'br', x.text, 'br');
  assert.deepEqual(seen, ['sync', 'rename']);
});

// 만들다 만 임시 파일: 오래된 것은 켤 때 치우고, 다른 서버가 지금 쓰는 중일 수 있는 새것은 둔다. 응답에는 쓰이지 않는다
test('남은 임시 파일: 오래된 것만 치우고 응답은 온전하다', async (t) => {
  const x = await rig(t);
  const stale = path.join(x.cache, `${x.key}.br.4242.0123abcd`); const fresh = path.join(x.cache, `${x.key}.br.4243.4567cdef`);
  fs.writeFileSync(stale, 'half'); fs.writeFileSync(fresh, 'half');
  const past = new Date(Date.now() - 2 * 3600000); fs.utimesSync(stale, past, past);
  whole(await get(await x.boot(), { 'accept-encoding': 'br' }), 'br', x.text, 'br');
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(fresh), true);
});

// 이름을 바꾸지 못하면(Windows 에서 다른 프로세스가 붙들고 있음) 원본을 그대로 보내고 임시 파일을 남기지 않는다
test('이름 바꾸기가 실패하면 원본을 보내고 임시 파일을 지운다', async (t) => {
  const x = await rig(t);
  const { rename } = fs.promises;
  fs.promises.rename = async () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); };
  t.after(() => { fs.promises.rename = rename; });
  const r = await get(await x.boot(), { 'accept-encoding': 'br' });
  assert.equal(r.headers['content-encoding'], undefined);
  whole(r, 'br', x.text, '원본');
  assert.deepEqual(x.copies(), []);
});

// 서버 둘이 같은 폴더에서 같은 사본을 동시에 만들어도 모두 온전하고, 임시 파일이 남지 않는다
test('두 서버의 동시 요청: 모두 온전하고 사본은 하나', async (t) => {
  const x = await rig(t);
  const ports = [await x.boot(), await x.boot()];
  const all = await Promise.all(Array.from({ length: 16 }, (_, i) => get(ports[i % 2], { 'accept-encoding': 'br' })));
  for (const r of all) whole(r, 'br', x.text, '동시');
  assert.equal(x.copies().length, 1);
});

// 0.9.5 까지의 서버에서 빈 본문을 캐시한 브라우저는 그때의 ETag('-br')로 되묻는다 — 304 를 받으면 빈 채로 남으므로 온전한 본문을 새로 보낸다
test('옛 ETag 로 되물으면 304 가 아니라 온전한 본문을 보낸다', async (t) => {
  const x = await rig(t);
  const port = await x.boot();
  for (const enc of ENCODINGS) whole(await get(port, { 'accept-encoding': enc, 'if-none-match': `"${x.key.slice(0, 20)}-${enc}"` }), enc, x.text, enc);
});

// 정상 사본의 응답 — ETag 꼬리 말고는 바이트·머리가 처음(12-18)과 같다(지문은 응답에 실리지 않는다)
test('정상 사본: 바이트·ETag·캐시 머리·HEAD·304·Range', async (t) => {
  const x = await rig(t);
  const c = zlib.constants;
  const want = {
    br: zlib.brotliCompressSync(x.text, { params: { [c.BROTLI_PARAM_QUALITY]: 9, [c.BROTLI_PARAM_SIZE_HINT]: x.text.length } }),
    gzip: zlib.gzipSync(x.text, { level: 9 }),
  };
  for (const port of [await x.boot(), await x.boot()]) for (const enc of ENCODINGS) {
    const etag = `"${x.key.slice(0, 20)}-${enc}2"`;
    const headers = {
      'content-encoding': enc, 'content-length': String(want[enc].length), 'content-type': 'application/wasm', 'cache-control': YEAR,
      etag, 'last-modified': fs.statSync(x.file).mtime.toUTCString(), vary: 'Accept-Encoding',
    };
    const r = await get(port, { 'accept-encoding': enc });
    assert.ok(r.body.equals(want[enc]), enc);
    const head = await get(port, { 'accept-encoding': enc }, 'HEAD');
    assert.equal(head.body.length, 0);
    for (const [k, v] of Object.entries(headers)) { assert.equal(r.headers[k], v, k); assert.equal(head.headers[k], v, `HEAD ${k}`); }
    const same = await get(port, { 'accept-encoding': enc, 'if-none-match': etag });
    assert.equal(same.status, 304);
    assert.equal(same.headers['content-encoding'], undefined);
    const range = await get(port, { 'accept-encoding': enc, range: 'bytes=0-9' });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-encoding'], undefined);
    assert.ok(range.body.equals(x.text.subarray(0, 10)));
  }
});
