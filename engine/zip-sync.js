// [hwpx-cowork] 동기 ZIP 읽기·쓰기 — 서버가 문서 큐 안(동기 제안 적용 _applyCore)에서 편집기 엔진(rhwp WASM)과 HWPX 를 주고받을 때 쓴다.
// 쓰기는 무압축(STORE — rhwp·한/글 모두 읽는다), 읽기는 무압축·deflate 항목만. 큰 파일(ZIP64)·암호는 다루지 않는다.
import zlib from 'node:zlib';
import { HwpxContainer, DOC_ZIP_LIMITS } from './container.js';
import { quote } from './errors.js';   // [hwpx-cowork] 2026-12-11 오류 자리 — 문제 자료 이름·한도

const u16 = (b, o) => b.readUInt16LE(o);
const u32 = (b, o) => b.readUInt32LE(o);

/**
 * HwpxContainer → ZIP 바이트(mimetype 먼저, 기본은 모두 STORE).
 * [hwpx-cowork] 2026-12-20 { deflate:true } = 오래 두는 사본(기관 서식 skill 묶음의 예시·뼈대)용 — mimetype·version.xml·빈 자료는 STORE, 나머지는 deflate(level 6)
 * 하되 줄지 않는 자료(JPEG·PNG 등)는 STORE. 읽기(readZipSync·JSZip·rhwp)는 두 꼴 모두 읽는다. 편집기 엔진에 바로 넣는 길은 예전처럼 STORE(빠르다)
 */
export function writeZipSync(container, { deflate = false } = {}) {
  const names = ['mimetype', ...container.order.filter((n) => n !== 'mimetype')].filter((n) => container.files.get(n) != null);
  const local = []; const central = []; let offset = 0;
  for (const name of names) {
    const data = Buffer.from(container.files.get(name));
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = zlib.crc32(data) >>> 0;
    let body = data; let method = 0;
    if (deflate && data.length && name !== 'mimetype' && name !== 'version.xml') {
      const packed = zlib.deflateRawSync(data, { level: 6 });
      if (packed.length < data.length) { body = packed; method = 8; }
    }
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(method, 8);
    h.writeUInt16LE(0, 10); h.writeUInt16LE(0x21, 12); h.writeUInt32LE(crc, 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22);
    h.writeUInt16LE(nameBuf.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, nameBuf, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(method, 10);
    c.writeUInt16LE(0, 12); c.writeUInt16LE(0x21, 14); c.writeUInt32LE(crc, 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24);
    c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + body.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(names.length, 8); end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, cd, end]);
}

/** [2026-12-11] 문서 열기의 한도(HwpxContainer.load 와 같은 값 — 경로 이름은 보지 않는다) */
export const DOC_READ_LIMITS = Object.freeze({ ...DOC_ZIP_LIMITS, paths: false });

/** ZIP 바이트 → HwpxContainer(파일 차례 = 중앙 목록 차례) */
export function readZipSync(bytes, limits = null) {
  const b = Buffer.from(bytes.buffer ? bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) : bytes);
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (u32(b, i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('ZIP 끝 목록을 찾지 못했습니다');
  const count = u16(b, eocd + 10); let p = u32(b, eocd + 16);
  const files = new Map(); const order = [];
  let total = 0;
  for (let k = 0; k < count; k++) {
    if (u32(b, p) !== 0x02014b50) throw new Error('ZIP 중앙 목록이 깨졌습니다');
    const method = u16(b, p + 10); const csize = u32(b, p + 20); const nlen = u16(b, p + 28); const xlen = u16(b, p + 30); const clen = u16(b, p + 32);
    const at = u32(b, p + 42); const name = b.toString('utf8', p + 46, p + 46 + nlen);
    const size = u32(b, p + 24);
    p += 46 + nlen + xlen + clen;
    if (name.endsWith('/')) continue;
    // [hwpx-cowork] 2026-12-04 기관 서식은 동기 반영에서도 해제 전에 자료 수·경로·용량을 확인한다.
    if (limits) {
      if (files.size >= limits.files || size > limits.entry || size > limits.total - total) {
        const why = files.size >= limits.files ? `자료 수 ${files.size + 1}개, 한도 ${limits.files}개` : size > limits.entry ? `자료 ${quote(name, 60)} ${size}바이트, 한도 ${limits.entry}바이트` : `풀린 크기 합 ${total + size}바이트(${quote(name, 60)} 까지), 한도 ${limits.total}바이트`;
        throw new Error(`묶음의 자료 수 또는 해제 용량이 한도를 넘습니다(${why})`);
      }
      // paths:false = 문서 열기(풀어 디스크에 두지 않는다 — 크기 한도만, 경로 이름은 예전처럼 받는다)
      if (limits.paths !== false && (files.has(name) || /(^\/|\\|(^|\/)\.\.?($|\/)|:)/.test(name))) throw new Error(`묶음 안에 중복되거나 안전하지 않은 경로가 있습니다: ${quote(name, 60)}`);
    }
    const dataAt = at + 30 + u16(b, at + 26) + u16(b, at + 28);
    const raw = b.subarray(dataAt, dataAt + csize);
    let data;
    if (method === 0) data = raw;
    else if (method === 8) {
      try { data = zlib.inflateRawSync(raw, limits ? { maxOutputLength: Math.max(1, size) } : undefined); }
      catch (e) { if (limits && (e?.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError)) throw new Error(`묶음 자료가 기록한 크기보다 크게 풀립니다(한도): ${quote(name, 60)} 기록 ${size}바이트`); throw e; }
    }
    else throw new Error(`지원하지 않는 ZIP 압축 방식입니다: ${method}(${quote(name, 60)})`);
    if (limits && data.length !== size && (limits.paths !== false || data.length > size)) throw new Error(`묶음 자료의 실제 크기가 기록과 다릅니다: ${quote(name, 60)} 기록 ${size}바이트 · 실제 ${data.length}바이트`);
    total += data.length;
    files.set(name, new Uint8Array(data)); order.push(name);
  }
  return new HwpxContainer(files, order);
}
