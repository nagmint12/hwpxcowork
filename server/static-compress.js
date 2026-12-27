// 정적 파일 압축 전달 — 브라우저가 받는다고 하면 br(없으면 gzip) 사본을 보낸다.
// 사본은 처음 요청 때 한 번 만들어 임시 폴더에 두고(원본 경로·크기·수정 시각이 열쇠) 그 뒤로는 그대로 보낸다.
// 사본 파일 = 압축한 바이트 + 그 sha256(끝 32바이트, 보낼 때는 뺀다). 서버가 켜진 뒤 처음 쓸 때 견주어 맞는 것만 보내고, 아니면 다시 만든다.
// 편집기 엔진 wasm 17MB → br 4.3MB(만드는 데 1.5초, 한 번). Range 요청·작은 파일·이미 압축된 형식(woff2·png 등)은 express.static 에 맡긴다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { promisify } from 'node:util';

// Pages 서비스 워커는 로컬 Response를 전달한다. 제공되는 HTTP 코덱만 협상한다.
const brotli = zlib.brotliCompress && promisify(zlib.brotliCompress);
const gzip = zlib.gzip && promisify(zlib.gzip);
const EXTS = new Set(['.js', '.mjs', '.css', '.html', '.htm', '.svg', '.json', '.wasm', '.ttf', '.otf', '.txt', '.xml', '.map']);
const MIN_SIZE = 1024;
const PRUNE_AGE = 14 * 86400000;
const TMP_NAME = /\.\d+\.[0-9a-f]{8}$/;   // 만들다 만 임시 파일(<사본 이름>.<pid>.<무작위>)
const TMP_AGE = 3600000;                  // 다른 서버가 지금 쓰는 중일 수 있어 한 시간 지난 것만 치운다
const DIGEST = 32;
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest();
const pending = new Map();
const checked = new Map();   // 이 프로세스가 견주어 본 사본: 경로 → '크기:수정 시각'
let cacheDir = null;

function dir() {
  if (cacheDir) return cacheDir;
  cacheDir = process.env.HWPX_COWORK_STATIC_CACHE || path.join(os.tmpdir(), 'hwpx-cowork-static');
  fs.mkdirSync(cacheDir, { recursive: true });
  // 오래된 사본(옛 빌드)은 켤 때 지운다 — 아직 쓰는 것이면 다음 요청 때 다시 만든다
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(cacheDir)) {
      const p = path.join(cacheDir, name);
      try { if (now - fs.statSync(p).mtimeMs > (TMP_NAME.test(name) ? TMP_AGE : PRUNE_AGE)) fs.unlinkSync(p); } catch {}
    }
  } catch {}
  return cacheDir;
}

// Accept-Encoding 에서 br > gzip 순으로 고른다(q=0 은 거절로 본다)
export function pickEncoding(header) {
  const ok = new Set();
  for (const part of String(header || '').toLowerCase().split(',')) {
    const [name, ...params] = part.trim().split(';');
    const q = params.map((s) => s.trim()).find((s) => s.startsWith('q='));
    if (q && !(Number(q.slice(2)) > 0)) continue;
    ok.add(name.trim());
  }
  return brotli && ok.has('br') ? 'br' : gzip && ok.has('gzip') ? 'gzip' : null;
}

// 온전한 사본이면 보낼 길이, 없거나 온전하지 않으면 0. 한 번 견준 사본은 크기·수정 시각이 그대로인 동안 다시 읽지 않는다.
// 크기만으로는 모자란다 — 전원이 꺼지면 길이는 맞고 내용이 0 으로 찬 파일도 남는다
async function intactSize(out) {
  try {
    const stat = await fs.promises.stat(out);
    const mark = `${stat.size}:${stat.mtimeMs}`;
    if (checked.get(out) !== mark) {
      const all = await fs.promises.readFile(out);
      if (all.length !== stat.size || all.length <= DIGEST || !sha256(all.subarray(0, -DIGEST)).equals(all.subarray(-DIGEST))) return 0;
      checked.set(out, mark);
    }
    return stat.size - DIGEST;
  } catch { return 0; }
}

async function build(file, stat, enc, out) {
  const src = await fs.promises.readFile(file);
  if (src.length !== stat.size) throw new Error('원본이 바뀌는 중입니다');
  const buf = enc === 'br'
    ? await brotli(src, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 9, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: src.length } })
    : await gzip(src, { level: 9 });
  // 다른 서버(시험)와 같은 폴더를 써도 반쯤 쓴 사본을 읽지 않게 임시 이름으로 쓰고 바꾼다.
  // 바꾸기 전에 내용을 디스크에 내린다(sync) — 안 그러면 전원이 꺼질 때 이름만 남고 내용은 0바이트일 수 있다(2026-12-27 Android)
  const tmp = `${out}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  try {
    const handle = await fs.promises.open(tmp, 'wx');
    try { await handle.writeFile(Buffer.concat([buf, sha256(buf)])); await handle.sync(); } finally { await handle.close(); }
    await fs.promises.rename(tmp, out);
  } catch (error) {
    await fs.promises.unlink(tmp).catch(() => {});
    // 같은 사본을 먼저 놓은 다른 서버 때문에 이름을 못 바꿨으면 그것을 쓴다
    if (!await intactSize(out)) throw error;
  }
}

async function compressedCopy(file, stat, enc) {
  const key = crypto.createHash('sha1').update(`${file}\0${stat.size}\0${stat.mtimeMs}`).digest('hex');
  // '.sum' = 지문이 붙은 꼴. 2026-12-27 앞의 판이 만든 사본(<key>.br·.gzip)은 온전한지 알 근거가 없어 쓰지 않는다(14일 뒤 치워진다)
  const out = path.join(dir(), `${key}.sum.${enc}`);
  if (!pending.has(out)) {
    pending.set(out, (async () => {
      const kept = await intactSize(out);
      if (kept) return kept;
      await build(file, stat, enc, out);
      const size = await intactSize(out);
      if (!size) throw new Error('압축 사본이 온전하지 않습니다');
      return size;
    })().finally(() => pending.delete(out)));
  }
  return { path: out, size: await pending.get(out), key };
}

// rootDir 를 express.static 과 같은 자리에 건다. setHeaders(res, file) 는 express.static 에 주는 것과 같은 것(캐시 정책을 한곳에서)
export function compressedStatic(rootDir, { setHeaders } = {}) {
  const base = path.resolve(rootDir);
  return async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let rel;
    try { rel = decodeURIComponent(req.path); } catch { return next(); }
    if (rel.includes('\0') || rel.split('/').some((s) => s.startsWith('.'))) return next();
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.join(base, rel);
    if (!file.startsWith(base + path.sep) || !EXTS.has(path.extname(file).toLowerCase())) return next();
    let stat;
    try { stat = await fs.promises.stat(file); } catch { return next(); }
    if (!stat.isFile() || stat.size < MIN_SIZE) return next();
    res.vary('Accept-Encoding');
    const enc = pickEncoding(req.headers['accept-encoding']);
    if (!enc || req.headers.range) return next();
    let copy;
    try { copy = await compressedCopy(file, stat, enc); } catch { return next(); }
    setHeaders?.(res, file);
    if (!res.getHeader('Content-Type')) res.type(path.extname(file));
    if (!res.getHeader('Cache-Control')) res.setHeader('Cache-Control', 'public, max-age=0');
    // 꼬리의 2: 0.9.5 까지의 서버가 빈 사본을 이 열쇠의 옛 ETag('-br')로 내보낸 일이 있다 — 그것을 캐시한 브라우저에 304 를 주면 빈 채로 남으므로 옛 ETag 와 맞지 않게 한다(2026-12-27)
    const etag = `"${copy.key.slice(0, 20)}-${enc}2"`;
    res.setHeader('Content-Encoding', enc);
    res.setHeader('ETag', etag);
    res.setHeader('Last-Modified', stat.mtime.toUTCString());
    const inm = req.headers['if-none-match'];
    if (inm && inm.split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) {
      res.removeHeader('Content-Encoding');
      return res.status(304).end();
    }
    res.setHeader('Content-Length', copy.size);
    if (req.method === 'HEAD') return res.end();
    const stream = fs.createReadStream(copy.path, { end: copy.size - 1 });
    stream.on('error', () => res.destroy());
    // 보내는 사이 파일이 짧아졌으면 끝맺지 않고 끊는다 — 받는 쪽이 온전한 응답으로 알고 캐시하지 않게
    stream.on('end', () => { if (stream.bytesRead !== copy.size) res.destroy(); });
    stream.pipe(res);
  };
}
