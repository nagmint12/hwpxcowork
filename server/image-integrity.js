// PNG는 머리의 크기뿐 아니라 모든 청크 CRC·압축 스트림을 검사한다. 원본은 재인코딩하지 않는다.
import { inflateSync } from 'node:zlib';
import { imageInfo, metafileInfo } from '../engine/picture.js';

// [hwpx-cowork] 2026-12-11 오류 자리 — 무엇이 맞지 않았는지(머리·청크 자리·종류)를 괄호에. 파일 이름은 부른 쪽이 붙인다
const bad = (why = '') => Object.assign(new Error(`그림 파일이 손상됐거나 지원하지 않는 형식입니다${why ? `(${why})` : ''}. 원본 파일을 다시 전달해 주세요.`), { code: 'BAD_IMAGE' });
const headHex = (b) => b.subarray(0, 8).toString('hex') || '빈 파일';
const crcTable = Array.from({ length: 256 }, (_, value) => { for (let n = 0; n < 8; n++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0); return value >>> 0; });
const crc32 = bytes => { let crc = 0xffffffff; for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]; return (crc ^ 0xffffffff) >>> 0; };
/**
 * [hwpx-cowork] 2026-12-13 metafile:true = 한/글 문서가 그대로 담은 메타파일 그림(WMF·EMF)도 받는다(실험 agency5 e5-cx-2 — 산업부 공고문 표 칸의 화살표
 * image1.wmf 를 skill_save 가 '머리 0100090000037c0b' 로 거절). 기관 서식 skill 의 예시 그림·표 꼴 그림과 그것을 문서에 넣는 길(칸 그림·figure image)만 켠다 —
 * 그 밖(첨부 올리기·모델에 보내는 그림)은 예전처럼 PNG·JPEG·GIF·BMP. 메타파일은 다시 그리지 않고 레코드 사슬만 본다(잘린 파일·길이가 넘는 레코드·끝 레코드 없음).
 * 돌려준 width·height 가 0 이면 파일 머리에 크기가 없다는 뜻(부르는 쪽이 그림 요소의 크기를 쓴다 — engine/picture.js pictureFileInfo)
 */
export function validateImage(bytes, { metafile = false } = {}) {
  const b = Buffer.from(bytes || []), info = imageInfo(b);
  if (!info && metafile) { const meta = metafileInfo(b); if (meta) return checkMetafile(b, meta); }
  if (!info) throw bad(`머리가 PNG·JPEG·GIF·BMP${metafile ? '·WMF·EMF' : ''} 꼴이 아니거나 크기를 읽지 못함 — 머리 ${headHex(b)}`);
  if (info.ext !== 'png') return info;
  if (!b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) throw bad(`PNG 서명이 맞지 않음 — 머리 ${headHex(b)}`);
  const data = []; let at = 8, ended = false, ihdr = null;
  while (at < b.length) {
    if (at + 12 > b.length) throw bad(`${at}바이트 자리에서 잘림(청크 머리가 없음 — 파일 ${b.length}바이트)`);
    const n = b.readUInt32BE(at), end = at + n + 12;
    const type = b.toString('ascii', at + 4, at + 8);
    if (end > b.length || n > 10 * 1048576) throw bad(`청크 ${JSON.stringify(type)}(${at}바이트 자리)의 길이 ${n} 이 파일 끝을 넘음 — 잘린 파일`);
    if (crc32(b.subarray(at + 4, at + 8 + n)) !== b.readUInt32BE(at + 8 + n)) throw bad(`청크 ${JSON.stringify(type)}(${at}바이트 자리)의 CRC 가 맞지 않음`);
    if (at === 8 && (type !== 'IHDR' || n !== 13)) throw bad(`첫 청크가 IHDR(13바이트)이 아님 — ${JSON.stringify(type)} ${n}바이트`);
    if (type === 'IHDR') { if (ihdr) throw bad(`IHDR 가 둘(${at}바이트 자리)`); ihdr = b.subarray(at + 8, at + 8 + n); }
    if (type === 'IDAT') data.push(b.subarray(at + 8, at + 8 + n));
    if (type === 'IEND') { if (n || end !== b.length) throw bad(`IEND 뒤에 ${b.length - end}바이트가 더 있음`); ended = true; }
    at = end;
  }
  if (!ended || !ihdr || !data.length) throw bad(!ended ? 'IEND 청크가 없음 — 잘린 파일' : !ihdr ? 'IHDR 청크가 없음' : 'IDAT(그림 자료) 청크가 없음');
  try {
    const decoded = inflateSync(Buffer.concat(data), { maxOutputLength: 128 * 1048576 });
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr[9]];
    if (!channels || ![1, 2, 4, 8, 16].includes(ihdr[8]) || ihdr[10] || ihdr[11] || ihdr[12] > 1) throw bad(`IHDR 의 색 형식이 맞지 않음 — 색 종류 ${ihdr[9]}, 비트 깊이 ${ihdr[8]}, 압축 ${ihdr[10]}, 거르기 ${ihdr[11]}, 엇갈림 ${ihdr[12]}`);
    if (!ihdr[12]) {
      const stride = Math.ceil(info.width * channels * ihdr[8] / 8) + 1;
      if (decoded.length !== stride * info.height) throw bad(`풀린 그림 자료 ${decoded.length}바이트가 ${info.width}×${info.height} 크기와 맞지 않음(기대 ${stride * info.height}바이트)`);
      for (let i = 0; i < decoded.length; i += stride) if (decoded[i] > 4) throw bad(`${i / stride}번째 줄의 거르기 종류 ${decoded[i]} 가 0~4 가 아님`);
    }
  } catch (e) { throw e?.code === 'BAD_IMAGE' ? e : bad(`IDAT 압축 자료를 풀지 못함${e?.code ? ` — ${e.code}` : ''}`); }
  return info;
}

/** [hwpx-cowork] 2026-12-13 WMF·EMF 레코드 사슬 검사(e5-cx-2) — 머리 뒤 레코드가 파일 안에서 끝 레코드(WMF META_EOF · EMF EMR_EOF)로 닫히는지만 본다 */
function checkMetafile(b, info) {
  const kind = info.ext.toUpperCase();
  if (info.ext === 'emf') {
    const headerSize = b.readUInt32LE(4), total = b.readUInt32LE(48);
    if (headerSize < 88 || headerSize > b.length) throw bad(`EMF 머리 길이(${headerSize}바이트)가 맞지 않음(파일 ${b.length}바이트)`);
    if (total > b.length) throw bad(`EMF 머리의 파일 길이(${total}바이트)가 실제 ${b.length}바이트보다 김 — 잘린 파일`);
    for (let at = 0, n = 0; ; n++) {
      if (at + 8 > total) throw bad(`EMF 끝 레코드(EMR_EOF)가 없음 — ${at}바이트 자리에서 끝남`);
      const type = b.readUInt32LE(at), size = b.readUInt32LE(at + 4);
      if (size < 8 || size % 4 || at + size > total) throw bad(`EMF ${n}번째 레코드(${at}바이트 자리, 종류 ${type})의 길이(${size}바이트)가 맞지 않음 — 잘린 파일`);
      if (n === 0 && type !== 1) throw bad(`EMF 첫 레코드가 머리(EMR_HEADER)가 아님 — 종류 ${type}`);
      if (type === 14) return info;
      at += size;
    }
  }
  const start = b.readUInt32LE(0) === 0x9ac6cdd7 ? 22 : 0;
  for (let at = start + 18, n = 0; ; n++) {
    if (at + 6 > b.length) throw bad(`${kind} 끝 레코드(META_EOF)가 없음 — ${at}바이트 자리에서 끝남(파일 ${b.length}바이트)`);
    const size = b.readUInt32LE(at) * 2, fn = b.readUInt16LE(at + 4);
    if (size < 6 || at + size > b.length) throw bad(`${kind} ${n}번째 레코드(${at}바이트 자리, 함수 0x${fn.toString(16)})의 길이(${size}바이트)가 파일 끝을 넘음 — 잘린 파일`);
    if (fn === 0) return info;
    at += size;
  }
}
