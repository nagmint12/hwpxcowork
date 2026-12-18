// 엔진 WASM 한 벌 묶음(2026-12-13): 앱 묶음은 편집기의 해시 이름 사본(studio/dist/assets/rhwp_bg-….wasm)을 빼고
// studio/dist/cowork-engine-alias.json 에 이름·sha256 을 적는다. 서버는 그 이름을 물으면 엔진 패키지의 같은 바이트를 보낸다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { startServer } from './helpers/server.mjs';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('편집기의 엔진 WASM 이름을 엔진 패키지 파일로 보낸다(sha256 이 같을 때만)', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-alias-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const studio = path.join(tmp, 'studio'); const pkg = path.join(tmp, 'pkg');
  fs.mkdirSync(path.join(studio, 'assets'), { recursive: true }); fs.mkdirSync(pkg);
  fs.writeFileSync(path.join(studio, 'index.html'), '<!doctype html><title>t</title>');
  const wasm = Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]), crypto.randomBytes(4096), Buffer.alloc(8192, 7)]);
  fs.writeFileSync(path.join(pkg, 'rhwp_bg.wasm'), wasm);
  fs.writeFileSync(path.join(pkg, 'rhwp.js'), 'export default async function init() {}\n');
  fs.writeFileSync(path.join(studio, 'cowork-engine-alias.json'), JSON.stringify({ files: {
    'assets/rhwp_bg-Good1.wasm': sha(wasm),
    'assets/rhwp_bg-Bad22.wasm': sha(Buffer.from('other')),
  } }));
  const srv = await startServer({ env: { HWPX_COWORK_STUDIO_DIR: studio, HWPX_COWORK_ENGINE_PKG: pkg } });
  t.after(() => srv.stop());

  const plain = await fetch(`${srv.base}/studio/assets/rhwp_bg-Good1.wasm`, { headers: { 'accept-encoding': 'identity' } });
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get('content-type'), 'application/wasm');
  assert.match(plain.headers.get('cache-control'), /immutable/);
  assert.equal(sha(Buffer.from(await plain.arrayBuffer())), sha(wasm));

  // br/gzip 사본도 같은 바이트로 풀린다
  const http = await import('node:http');
  const body = await new Promise((resolve, reject) => {
    http.get(`${srv.base}/studio/assets/rhwp_bg-Good1.wasm`, { headers: { 'accept-encoding': 'gzip' } }, (res) => {
      const parts = []; res.on('data', (c) => parts.push(c)); res.on('error', reject);
      res.on('end', () => resolve({ enc: res.headers['content-encoding'], data: Buffer.concat(parts) }));
    }).on('error', reject);
  });
  assert.equal(body.enc, 'gzip');
  assert.equal(sha(zlib.gunzipSync(body.data)), sha(wasm));

  // sha256 이 다른 이름·목록에 없는 이름은 잇지 않는다
  assert.equal((await fetch(`${srv.base}/studio/assets/rhwp_bg-Bad22.wasm`)).status, 404);
  assert.equal((await fetch(`${srv.base}/studio/assets/rhwp_bg-Other.wasm`)).status, 404);

  // studio 폴더에 파일이 그대로 있으면 그 파일을 보낸다(개발·운영 폴더)
  const own = Buffer.from('studio own copy');
  fs.writeFileSync(path.join(studio, 'assets', 'rhwp_bg-Good1.wasm'), own);
  const r = await fetch(`${srv.base}/studio/assets/rhwp_bg-Good1.wasm`, { headers: { 'accept-encoding': 'identity' } });
  assert.equal(Buffer.from(await r.arrayBuffer()).toString(), 'studio own copy');
});
