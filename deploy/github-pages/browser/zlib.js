import { Buffer } from 'buffer/';
import { deflate, deflateRaw, inflateRaw, ungzip, Inflate } from 'pako';
export const deflateRawSync = (data, options) => Buffer.from(deflateRaw(data, options));
// 2026-12-12 서식 묶음 되돌리기 사본(server/format-bundle.js)이 promisify(zlib.deflateRaw) 를 쓴다 — 콜백 꼴로 같은 결과
const deflateRawCallback = (data, options, done) => { if (typeof options === 'function') { done = options; options = undefined; } let out, err = null; try { out = deflateRawSync(data, options); } catch (e) { err = e; } queueMicrotask(() => done(err, out)); };
export { deflateRawCallback as deflateRaw };
// 2026-12-12 들어오는 파일 검사(server/upload-guard.js inflateWithin)가 ZIP 자료를 실제로 풀며 크기를 센다 — data·error·end 만 내는 흐름
export function createInflateRaw() {
  const on = { data: [], error: [], end: [] };
  let stopped = false;
  const emit = (ev, v) => { for (const fn of on[ev]) fn(v); };
  return {
    on(ev, fn) { (on[ev] ||= []).push(fn); return this; },
    destroy() { stopped = true; },
    end(data) {
      queueMicrotask(() => {
        const inf = new Inflate({ raw: true });
        inf.onData = chunk => { if (stopped) throw inf; emit('data', Buffer.from(chunk)); };
        try { inf.push(data, true); }
        catch (e) { if (e === inf) return; return emit('error', e); }
        if (stopped) return;
        if (inf.err || !inf.ended) return emit('error', new Error(inf.msg || 'invalid deflate data'));
        emit('end');
      });
    },
  };
}
export const deflateSync = (data, options) => Buffer.from(deflate(data, options));
const capOf = options => (Number.isFinite(options?.maxOutputLength) ? options.maxOutputLength : null);
export const constants = { Z_NO_FLUSH: 0, Z_SYNC_FLUSH: 2, Z_FINISH: 4 };
// 2026-12-30 Node 와 같은 inflateSync: ① finishFlush: Z_SYNC_FLUSH 면 끝이 잘린 자료도 풀린 데까지 준다 ② 자료 뒤에 붙은 남는 바이트(PDF 의 줄바꿈)는 무시한다.
// PDF 엔진(jpx·ccitt·pdfobj·pdfdesc)이 이 꼴로 부른다 — constants 가 없던 때는 오류가 조용히 삼켜져 JPEG 2000 그림이 웹판에서만 빠졌다.
// pako 는 zlib 꼴에서 남는 바이트를 다음 묶음으로 읽어 오류를 내므로, 머리와 확인값은 여기서 보고 가운데(raw)만 맡긴다
const zlibError = (code, message) => Object.assign(new Error(message), { code });
export function inflateSync(data, options) {
  const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength), partial = options?.finishFlush === constants.Z_SYNC_FLUSH;
  const cut = out => { if (partial) return out; throw zlibError('Z_BUF_ERROR', 'unexpected end of file'); };
  if (bytes.length < 2) return cut(Buffer.alloc(0));
  if ((bytes[0] & 15) !== 8 || bytes[0] >> 4 > 7 || (bytes[0] * 256 + bytes[1]) % 31) throw zlibError('Z_DATA_ERROR', 'incorrect header check');
  if (bytes[1] & 32) throw zlibError('Z_NEED_DICT', 'Missing dictionary');
  const inflator = new Inflate({ raw: true }), chunks = [], max = capOf(options); let size = 0;
  inflator.onData = chunk => { size += chunk.length; if (max != null && size > max) throw Object.assign(new RangeError(`Cannot create a Buffer larger than ${max} bytes`), { code: 'ERR_BUFFER_TOO_LARGE' }); chunks.push(chunk); };
  inflator.push(bytes.subarray(2), true);
  if (inflator.err) throw zlibError('Z_DATA_ERROR', inflator.msg || `zlib error ${inflator.err}`);
  const { strm } = inflator;
  if (!inflator.ended) { if (strm.next_out && strm.avail_out) inflator.onData(strm.output.subarray(0, strm.next_out)); return cut(Buffer.concat(chunks)); }
  const out = Buffer.concat(chunks), at = 2 + strm.next_in;
  if (bytes.length < at + 4) return cut(out);
  let a = 1, b = 0;
  for (let i = 0; i < out.length;) { const end = Math.min(i + 3800, out.length); while (i < end) { a += out[i++]; b += a; } a %= 65521; b %= 65521; }
  if (a !== bytes[at + 2] * 256 + bytes[at + 3] || b !== bytes[at] * 256 + bytes[at + 1]) throw zlibError('Z_DATA_ERROR', 'incorrect data check');
  return out;
}
// 2026-12-09 압축 첨부 풀기(server/archive.js)가 부르는 꼴 — Node 의 { maxOutputLength } 와 같게: 풀린 크기가 한도를 넘으면
// RangeError(code ERR_BUFFER_TOO_LARGE)를 던진다. 조각마다 세어 넘는 순간 멈추므로 압축 폭탄을 끝까지 풀지 않는다.
// 한도를 주지 않은 호출(engine/zip-sync.js 등)은 예전과 같은 길이다.
function inflateCapped(data, max, options) {
  const inflator = new Inflate(options);
  const chunks = [];
  let size = 0;
  inflator.onData = (chunk) => {
    size += chunk.length;
    if (size > max) {
      const error = new RangeError(`Cannot create a Buffer larger than ${max} bytes`);
      error.code = 'ERR_BUFFER_TOO_LARGE';
      throw error;
    }
    chunks.push(Buffer.from(chunk));
  };
  inflator.push(data, true);
  if (inflator.err) throw new Error(inflator.msg || `zlib error ${inflator.err}`);
  return Buffer.concat(chunks, size);
}
export const inflateRawSync = (data, options) => {
  const max = capOf(options);
  return max == null ? Buffer.from(inflateRaw(data)) : inflateCapped(data, max, { raw: true });
};
// gzip 풀기(Node zlib.gunzipSync) — .gz·.tar.gz·.tgz 첨부
export const gunzipSync = (data, options) => {
  const max = capOf(options);
  return max == null ? Buffer.from(ungzip(data)) : inflateCapped(data, max, {});
};
// 2026-12-04 Node 22.2+ 의 zlib.crc32(data, value = 0)와 같은 꼴(engine/zip-sync.js·server/image-convert.js·server/agency-skill.js 가 부름) —
// 표준 CRC-32(다항식 0xEDB88320), 글은 UTF-8 바이트, value 로 이어 셈, 결과는 부호 없는 32비트
const table = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  table[n] = c >>> 0;
}
export function crc32(data, value = 0) {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data)
    : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  let c = (value ^ 0xFFFFFFFF) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = table[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
export default { constants, createInflateRaw, deflateRaw: deflateRawCallback, deflateRawSync, inflateRawSync, deflateSync, inflateSync, gunzipSync, crc32 };
