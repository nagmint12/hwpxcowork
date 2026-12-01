// JSON 응답 압축과 기록(버전)마다 한 번만 만드는 응답 본문(2026-11-24 문서 열기 속도).
//  - jsonCompression(): /api 의 res.json 본문이 1KB 를 넘고 브라우저가 받는다고 하면 br(없으면 gzip)로 보낸다. 압축은 zlib 의 스레드 풀에서 돌아
//    서버 스레드를 막지 않는다. 문서를 열 때 받는 문단 목록은 1.7~6.7MB, 제안 목록은 수백 KB 인데 그대로 보내고 있었다(밖에서 접속하면 받는 데만 몇 초).
//  - VersionedPayloads: 기록 번호가 같으면 다시 만들지 않는 본문(문단 목록 JSON)과 그 압축본. 메모리 문서 객체가 같을 때만 쓴다.
// 끄기: HWPX_JSON_COMPRESS=0(압축 안 함) · HWPX_PAYLOAD_CACHE=0(본문을 매번 새로 만든다). 세기: HWPX_JSON_BR_QUALITY(기본 4)·HWPX_JSON_GZIP_LEVEL(기본 4)
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { pickEncoding } from './static-compress.js';

// Pages 서비스 워커는 로컬 Response를 전달한다. 제공되는 HTTP 코덱만 협상한다.
const brotli = zlib.brotliCompress && promisify(zlib.brotliCompress);
const gzip = zlib.gzip && promisify(zlib.gzip);
const int = (v, lo, hi, d) => { const n = Number(v); return Number.isInteger(n) && n >= lo && n <= hi ? n : d; };

export const JSON_COMPRESS_ON = process.env.HWPX_JSON_COMPRESS !== '0';
export const PAYLOAD_CACHE_ON = process.env.HWPX_PAYLOAD_CACHE !== '0';
const MIN_BYTES = 1024;
const BR_QUALITY = int(process.env.HWPX_JSON_BR_QUALITY, 0, 11, 4);
const GZIP_LEVEL = int(process.env.HWPX_JSON_GZIP_LEVEL, 1, 9, 4);

/**
 * 본문의 내용 지문(ETag 에 싣는다 — sha1 앞 16자). ETag 를 기록 번호가 아니라 **내용**으로 정한다: 같은 문서 id 가 같은 기록 번호로 다른 내용을
 * 갖는 일(PC 폴더 문서를 지우고 같은 자리에 다시 만들면 id 가 같고 기록이 1부터다)이 있어도 브라우저가 가진 옛 사본에 304 를 주지 않는다
 */
export function contentTag(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16);
}

/** 요청이 받는 압축(br > gzip). 압축을 껐거나 받지 않으면 null */
export function acceptedEncoding(req) {
  return JSON_COMPRESS_ON ? pickEncoding(req.headers['accept-encoding']) : null;
}

/** buf(글) → 압축 바이트. enc = 'br' | 'gzip' */
export function compressBuffer(buf, enc) {
  return enc === 'br'
    ? brotli(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: BR_QUALITY, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length, [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT } })
    : gzip(buf, { level: GZIP_LEVEL });
}

/**
 * res.json 을 감싼다(app.use('/api', jsonCompression())). 작은 본문·압축을 받지 않는 요청·HEAD 는 원래 res.json 그대로.
 * 큰 본문은 압축이 끝난 뒤 보낸다(res.send 가 ETag·304·Content-Length 를 예전처럼 정한다). 압축이 실패했거나 압축본을 보내다 던지면
 * 원래 res.json 으로(압축 없이) 보낸다
 */
export function jsonCompression() {
  return (req, res, next) => {
    const enc = req.method === 'HEAD' ? null : acceptedEncoding(req);
    if (!enc) return next();
    const json = res.json.bind(res);
    res.json = (value) => {
      if (res.headersSent || res.getHeader('Content-Encoding')) return json(value);
      let body;
      try { body = JSON.stringify(value); } catch { return json(value); }
      if (typeof body !== 'string' || body.length < MIN_BYTES) return json(value);
      const plain = Buffer.from(body, 'utf8');
      const send = (bytes) => {
        if (res.headersSent || res.destroyed) return;
        if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.vary('Accept-Encoding');
        res.setHeader('Content-Encoding', enc);
        res.send(bytes);
      };
      // 물러날 길: 원래 res.json(압축 없이). 그것도 던지면 연결을 닫는다. 이 약속 사슬에서 던진 것이 처리 안 된 rejection 으로 남으면
      // Node 가 프로세스를 끝낸다(처리기는 이미 돌아갔으므로 wrap() 이 받지 못한다)
      const fallback = () => {
        try {
          if (res.destroyed) return;
          if (res.headersSent) { if (!res.writableEnded) res.destroy(); return; }
          res.removeHeader('Content-Encoding');
          json(value);
        } catch (e) { try { res.destroy(e); } catch { /* 이미 닫힘 */ } }
      };
      compressBuffer(plain, enc).then(send).catch(fallback);
      return res;
    };
    next();
  };
}

/** If-None-Match 가 이 ETag(약한 비교 — W/ 는 떼고 견준다)를 담고 있는가 */
export function etagMatches(req, etag) {
  const inm = req.headers['if-none-match'];
  if (!inm || !etag) return false;
  const strip = (t) => t.trim().replace(/^W\//, '');
  const want = strip(etag);
  return inm.split(',').some((t) => strip(t) === want || t.trim() === '*');
}

/**
 * 기록(버전)마다 한 번만 만드는 응답 본문. 열쇠 = 문서 id → { 기록 번호, 그 기록의 메모리 문서(약한 참조), 항목(view 등 → 본문·압축본) }.
 * 기록 번호나 메모리 문서가 바뀌면 그 문서의 항목을 모두 버린다. 문서 수·바이트 합이 넘치면 오래 안 쓴 문서부터 버린다
 */
export class VersionedPayloads {
  constructor({ maxBytes = 192 * 1024 * 1024, maxDocs = 32 } = {}) {
    this.map = new Map(); this.maxBytes = maxBytes; this.maxDocs = maxDocs;
  }

  /** 그 문서·기록·열쇠의 항목 { version, buf, tag(내용 지문), encoded }(없으면 null). guard = 그 기록의 메모리 문서 객체 */
  get(id, version, guard, key) {
    const e = this.map.get(id);
    if (!e || e.version !== version || e.guard.deref() !== guard) return null;
    this.map.delete(id); this.map.set(id, e);   // 최근 쓴 것을 뒤로
    return e.items.get(key) || null;
  }

  put(id, version, guard, key, buf) {
    let e = this.map.get(id);
    if (!e || e.version !== version || e.guard.deref() !== guard) e = { version, guard: new WeakRef(guard), items: new Map() };
    const item = { version, buf, tag: contentTag(buf), encoded: new Map() };
    e.items.set(key, item);
    this.map.delete(id); this.map.set(id, e);
    this._trim(id);
    return item;
  }

  /** 항목의 압축본(br|gzip) — 처음 한 번만 만든다(같은 때의 요청은 같은 작업을 기다린다). 실패하면 던진다(부르는 쪽이 그대로 보낸다) */
  async encoded(item, enc) {
    let hit = item.encoded.get(enc);
    if (!hit) {
      hit = compressBuffer(item.buf, enc);
      item.encoded.set(enc, hit);
      hit.then((out) => { if (item.encoded.get(enc) === hit) item.encoded.set(enc, out); }, () => { if (item.encoded.get(enc) === hit) item.encoded.delete(enc); });
    }
    return hit;
  }

  drop(id) { this.map.delete(id); }

  _bytes(e) {
    let n = 0;
    for (const item of e.items.values()) {
      n += item.buf.length;
      for (const v of item.encoded.values()) if (Buffer.isBuffer(v)) n += v.length;
    }
    return n;
  }

  _trim(keep) {
    let total = 0; for (const e of this.map.values()) total += this._bytes(e);
    for (const [id, e] of this.map) {
      if ((this.map.size <= this.maxDocs && total <= this.maxBytes) || id === keep) break;
      this.map.delete(id); total -= this._bytes(e);
    }
  }
}
