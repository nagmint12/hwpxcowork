// [hwpx-cowork] 2026-12-22 올리는 본문을 메모리에 쌓지 않고 디스크로 바로 받는다(문서 올리기·첨부 — 문서 작업자가 그 파일을 읽는다, docs/DOC_WORKERS.md).
// 받는 자리는 <dataDir>/runtime/uploads(공개 폴더 아님). 응답이 끝나거나 연결이 끊기면 지우고, 서버를 켤 때 남은 것을 지운다.
// 끄기: HWPX_UPLOAD_SPOOL=0(예전처럼 메모리로). 압축해 보낸 본문(Content-Encoding)은 예전 길(express.raw)로 푼다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export function createUploadSpool(dataDir) {
  const dir = path.join(dataDir, 'runtime', 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  for (const n of fs.readdirSync(dir)) if (/^up-[0-9a-f]+\.part$/.test(n)) { try { fs.unlinkSync(path.join(dir, n)); } catch { /* 다음에 */ } }
  const on = process.env.HWPX_UPLOAD_SPOOL !== '0';

  /** 본문 → req.spooled = { file, size, sha256 }. limit 을 넘으면 express.raw 와 같은 꼴의 오류(entity.too.large — server/index.js 가 413 으로 답한다) */
  function receive(req, res, next, limit, fallback) {
    const enc = String(req.headers['content-encoding'] || 'identity').toLowerCase();
    if (!on || enc !== 'identity') return fallback(req, res, next);
    const tooLarge = () => { res.set('Connection', 'close'); return Object.assign(new Error('request entity too large'), { type: 'entity.too.large', status: 413, limit }); };
    if (Number(req.headers['content-length']) > limit) return next(tooLarge());
    const file = path.join(dir, `up-${crypto.randomBytes(12).toString('hex')}.part`);
    const hash = crypto.createHash('sha256'); let size = 0;
    const meter = new Transform({ transform(chunk, _e, cb) { size += chunk.length; if (size > limit) return cb(tooLarge()); hash.update(chunk); return cb(null, chunk); } });
    let closed = false; let received = false;
    const drop = () => { fs.promises.unlink(file).catch(() => {}); };
    // 처리하는 동안(응답 전)에는 파일을 둔다. 연결이 먼저 끊겨도 받은 뒤의 저장은 끝까지 한다(예전 메모리 길과 같다) — req.spooled.done() 이 지운다
    res.once('close', () => { closed = true; if (!received) drop(); });
    return pipeline(req, meter, fs.createWriteStream(file, { flags: 'wx', mode: 0o600 }), { end: true }).then(() => {
      received = true; req.spooled = { file, size, sha256: hash.digest('hex'), done: drop };
      next();
    }, (e) => { drop(); if (!closed || e.type) next(e); });
  }
  return { dir, receive, middleware: (limit, fallback) => (req, res, next) => { receive(req, res, next, limit, fallback); } };
}

/** 받은 본문으로 일하고 임시 파일을 지운다: work({ file } 또는 { bytes }) */
export async function withUpload(req, bodyBytes, work) {
  if (!req.spooled) return work({ bytes: bodyBytes(req) });
  try { return await work({ file: req.spooled.file, sha256: req.spooled.sha256 }); } finally { req.spooled.done(); }
}
