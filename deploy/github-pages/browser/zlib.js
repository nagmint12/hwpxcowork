import { Buffer } from 'buffer/';
import { deflate, inflate, deflateRaw, inflateRaw } from 'pako';
export const deflateRawSync = (data, options) => Buffer.from(deflateRaw(data, options));
export const inflateRawSync = data => Buffer.from(inflateRaw(data));
export const deflateSync = (data, options) => Buffer.from(deflate(data, options));
export const inflateSync = data => Buffer.from(inflate(data));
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
export default { deflateRawSync, inflateRawSync, deflateSync, inflateSync, crc32 };
