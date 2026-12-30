// [hwpx-cowork] 2026-12-30 흑백 팩스 부호(CCITTFaxDecode — ITU-T T.4·T.6)로 담긴 그림을 풀어 보통 압축(FlateDecode)으로 바꿔 놓는다.
// pdf.js 는 이 부호를 jbig2.wasm 으로 푸는데, 우리가 쓰는 묶음(unpdf)에는 그것을 부르는 코드가 걷혀 있어 그림이 통째로 버려졌다 — 가림(Mask)만 이 부호인
// 색 그림도 함께(시험 문서 18쪽 차트 두 장). PDF 를 pdf.js 에 넘기기 직전에, 푼 개체를 파일 끝에 새 판으로 덧붙인다(PDF 의 '증분 저장' 꼴).
// 이 부호가 없는 PDF 는 받은 바이트를 그대로 돌려준다. 암호 걸린 PDF·읽지 못한 개체는 건드리지 않는다(예전 결과).
import zlib from 'node:zlib';

const W = '00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101 101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010 00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010 00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100'.split(' ');
const WM = '11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011'.split(' ');
const B = '0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000 0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001 000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111 000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111'.split(' ');
const BM = '0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101'.split(' ');
const XM = '00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111'.split(' ');   // 1792 ~ 2560(두 색 공통)
const PASS = 100, HORIZ = 101, MODES = [['1', 0], ['011', 1], ['000011', 2], ['0000011', 3], ['010', -1], ['000010', -2], ['0000010', -3], ['0001', PASS], ['001', HORIZ]];

/** 부호 목록 → n 비트 찾기표(값 = 부호 길이 × 65536 + 뜻 + 200, 없으면 0) */
function table(n, list) {
  const t = new Uint32Array(1 << n);
  for (const [code, v] of list) { const s = parseInt(code, 2) << (n - code.length); t.fill(code.length * 65536 + v + 200, s, s + (1 << (n - code.length))); }
  return t;
}
let T = null;
const tables = () => (T ??= {
  white: table(13, [...W.map((c, i) => [c, i]), ...WM.map((c, i) => [c, 64 * (i + 1)]), ...XM.map((c, i) => [c, 1792 + 64 * i])]),
  black: table(13, [...B.map((c, i) => [c, i]), ...BM.map((c, i) => [c, 64 * (i + 1)]), ...XM.map((c, i) => [c, 1792 + 64 * i])]),
  mode: table(7, MODES),
});

/**
 * 팩스 부호 → { data(한 줄이 바이트에 맞춘 1비트 그림), rows(실제로 읽은 줄 수) }. 기본 값은 PDF 와 같다: K < 0 = T.6(G4), 0 = 1차원(G3), > 0 = 섞음. 0 = 검정(BlackIs1 이면 1 = 검정).
 * 깨진 줄부터는 흰 줄로 둔다.
 */
export function decodeFax(src, { K = 0, Columns = 1728, Rows = 0, BlackIs1 = false, EncodedByteAlign = false } = {}) {
  const { white, black, mode } = tables(), row = (Columns + 7) >> 3, end = src.length * 8, lines = [];
  let pos = 0, ref = [Columns, Columns], rows = 0;
  const peek = n => { const i = pos >> 3; return ((((src[i] || 0) << 24) | ((src[i + 1] || 0) << 16) | ((src[i + 2] || 0) << 8) | (src[i + 3] || 0)) << (pos & 7)) >>> (32 - n); };   // n ≤ 25
  const run = color => {
    for (let sum = 0; ;) { const e = (color ? black : white)[peek(13)]; if (!e) return -1; pos += e >>> 16; const v = (e & 65535) - 200; sum += v; if (v < 64) return sum; }
  };
  const eol = () => {   // 줄 끝 표시(0 열한 개 넘게 + 1) — 앞의 채움 0 까지 넘긴다
    if (peek(11)) return false;
    let p = pos; while (p < end && !((src[p >> 3] >> (7 - (p & 7))) & 1)) p++;
    if (p >= end) { pos = end; return false; }
    pos = p + 1; return true;
  };
  while (pos < end && (!Rows || rows < Rows)) {
    if (EncodedByteAlign) pos = (pos + 7) & ~7;
    let two = K < 0;
    if (K < 0) { if (peek(24) === 0x001001) break; } else {
      let n = 0; while (pos < end && eol()) { n++; if (K > 0) { two = !peek(1); pos++; } if (n >= 2 && !Rows) break; }
      if (n >= 6 || (n >= 2 && !Rows) || pos >= end) break;
      if (!n && K > 0) two = false;
    }
    // cur = 색이 바뀌는 자리(흰 → 검 → 흰 …). a0 = 지금 자리(처음은 줄 앞 −1)
    const cur = []; let a0 = -1, color = 0, ok = true, b = 0;
    if (!two) { let x = 0; while (x < Columns) { const r = run(color); if (r < 0) { ok = false; break; } x = Math.min(Columns, x + r); cur.push(x); color ^= 1; } } else while (a0 < Columns) {
      // b1 = 기준 줄에서 a0 오른쪽의, 지금 색과 반대로 바뀌는 첫 자리
      while (b > 0 && ref[b - 1] > a0) b--;
      while (b < ref.length && (ref[b] <= a0 || (b & 1) !== color)) b++;
      const b1 = ref[b] ?? Columns, b2 = ref[b + 1] ?? Columns, e = mode[peek(7)];
      if (!e) { ok = false; break; }
      pos += e >>> 16; const m = (e & 65535) - 200;
      if (m === PASS) { a0 = b2; continue; }
      if (m === HORIZ) { const r1 = run(color), r2 = r1 < 0 ? -1 : run(color ^ 1); if (r2 < 0) { ok = false; break; } const p = Math.min(Columns, Math.max(a0, 0) + r1), q = Math.min(Columns, p + r2); cur.push(p, q); a0 = q; continue; }
      const a1 = Math.min(Columns, b1 + m); if (a1 < Math.max(a0, 0)) { ok = false; break; }
      cur.push(a1); a0 = a1; color ^= 1;
    }
    if (!ok) break;
    const out = new Uint8Array(row);   // 1 = 검정으로 칠한 뒤 아래에서 뒤집는다
    for (let i = 0; i < cur.length; i += 2) for (let x = cur[i], z = cur[i + 1] ?? Columns; x < z;) { if (!(x & 7) && z - x >= 8) { out[x >> 3] = 255; x += 8; } else { out[x >> 3] |= 128 >> (x & 7); x++; } }
    lines.push(out); rows++;
    ref = cur; while (ref.length < 2 || ref.at(-1) < Columns) ref.push(Columns);
  }
  const h = Rows || rows, data = new Uint8Array(row * h);
  lines.forEach((l, i) => data.set(l, i * row));
  if (!BlackIs1) for (let i = 0; i < data.length; i++) data[i] ^= 255;
  return { data, rows };
}

/** PDF 바이트 → CCITT 그림을 풀어 덧붙인 바이트(바꿀 것이 없으면 받은 그대로) */
export function plainFax(bytes, { limitMs = 60000 } = {}) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (buf.indexOf('/CCITTFaxDecode') < 0) return bytes;
  const text = buf.toString('latin1'), until = Date.now() + limitMs;
  // 마지막 차례표(xref)의 꼬리 사전 — Root 를 이어받는다
  const sx = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(text.slice(-2048)); if (!sx) return bytes;
  const prev = Number(sx[1]), at = text.startsWith('xref', prev) ? text.indexOf('trailer', prev) : prev; if (at < 0 || !/^(xref|\s*\d+\s+\d+\s+obj)/.test(text.slice(prev, prev + 40))) return bytes;
  const tail = text.slice(at, at + 4000).split(/startxref|stream\r?\n/)[0], pick = re => re.exec(tail)?.[0];
  const root = pick(/\/Root\s+\d+\s+\d+\s+R/), size = Number(/\/Size\s+(\d+)/.exec(tail)?.[1]); if (!root || !size || /\/Encrypt\b/.test(tail)) return bytes;
  const made = new Map(), re = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\s*(<<(?:(?!endobj|stream)[\s\S]){0,4000}?\/CCITTFaxDecode(?:(?!endobj|stream)[\s\S]){0,4000}?>>)\s*stream(?:\r\n|\n)/g;
  for (let m; Date.now() < until && (m = re.exec(text));) {
    const [, num, gen, dict] = m, from = m.index + m[0].length, int = k => { const v = new RegExp('/' + k + '\\s+(-?\\d+)(?!\\s+\\d+\\s+R)').exec(dict); return v ? Number(v[1]) : null; };
    const w = int('Width'), h = int('Height'); if (!/\/Subtype\s*\/Image/.test(dict) || !w || !h || w * h > 4e8 || /\/DecodeParms\s*\[?\s*\d+\s+\d+\s+R/.test(dict)) continue;
    const flt = /\/Filter\s*(\/CCITTFaxDecode|\[\s*(\/FlateDecode\s*)?\/CCITTFaxDecode\s*\])/.exec(dict); if (!flt) continue;
    const parms = /\/DecodeParms\s*(<<[^<>]*>>|\[[^\]]*\])/.exec(dict)?.[0] || '', len = int('Length'), on = k => new RegExp('/' + k + '\\s+true').test(parms), num2 = (k, d) => Number(new RegExp('/' + k + '\\s+(-?\\d+)').exec(parms)?.[1] ?? d);
    let stop = len != null && /^\s*endstream/.test(text.slice(from + len, from + len + 20)) ? from + len : text.indexOf('endstream', from); if (stop < 0) continue;
    try {
      let raw = buf.subarray(from, stop); if (flt[2]) raw = zlib.inflateSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH });
      const cols = num2('Columns', 1728); if (((cols + 7) >> 3) !== ((w + 7) >> 3)) continue;
      const r = decodeFax(raw, { K: num2('K', 0), Columns: cols, Rows: h, BlackIs1: on('BlackIs1'), EncodedByteAlign: on('EncodedByteAlign') }); if (!r.rows) continue;
      const z = zlib.deflateSync(r.data, { level: 1 });
      const d = dict.replace(parms || /$^/, '').replace(flt[0], '/Filter/FlateDecode').replace(/\/Length\s+\d+(\s+\d+\s+R)?/, `/Length ${z.length}`);
      made.set(Number(num), { gen: Number(gen), head: `${num} ${gen} obj\n${d}\nstream\n`, z });   // 같은 번호가 또 나오면 뒤의 것(나중에 고쳐 저장한 판)
    } catch { /* 풀지 못한 그림은 예전대로 */ }
  }
  if (!made.size) return bytes;
  const parts = [buf, Buffer.from('\n')], refs = []; let off = buf.length + 1;
  for (const [n, o] of [...made].sort((a, b) => a[0] - b[0])) { const p = Buffer.concat([Buffer.from(o.head, 'latin1'), o.z, Buffer.from('\nendstream\nendobj\n')]); refs.push(`${n} 1\n${String(off).padStart(10, '0')} ${String(o.gen).padStart(5, '0')} n \n`); parts.push(p); off += p.length; }
  const extra = [pick(/\/Info\s+\d+\s+\d+\s+R/), pick(/\/ID\s*\[[^\]]*\]/)].filter(Boolean).join('');
  parts.push(Buffer.from(`xref\n${refs.join('')}trailer\n<</Size ${size}${root}${extra}/Prev ${prev}>>\nstartxref\n${off}\n%%EOF\n`, 'latin1'));
  return new Uint8Array(Buffer.concat(parts));
}
