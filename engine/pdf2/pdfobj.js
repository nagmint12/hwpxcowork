// [hwpx-cowork] 2026-12-30 PDF 객체를 바이트에서 직접 읽는다 — pdf.js 가 주지 않는 것(못 푼 그림의 원본 jpx.js · 글꼴 파일의 글자표 cidtext.js)에만 쓴다.
import zlib from 'node:zlib';

const WS = /[\0\t\n\f\r ]/, END = /[\0\t\n\f\r ()<>[\]{}/%]/;
export class Name { constructor(n) { this.n = n; } }
export class Ref { constructor(n) { this.n = n; } }
export class Op { constructor(s) { this.s = s; } }
/** PDF 값 하나(이름·참조·사전·배열·숫자·글) — 글자열은 길이만 건너뛴다 */
export class Lexer {
  constructor(s, i = 0) { this.s = s; this.i = i; }
  ws() { const { s } = this; for (;;) { while (this.i < s.length && WS.test(s[this.i])) this.i++; if (s[this.i] !== '%') return; while (this.i < s.length && s[this.i] !== '\n' && s[this.i] !== '\r') this.i++; } }
  word() { const a = this.i; while (this.i < this.s.length && !END.test(this.s[this.i])) this.i++; return this.s.slice(a, this.i); }
  value(depth = 0) {
    this.ws(); const { s } = this, c = s[this.i];
    if (c === undefined) return undefined;
    if (depth > 60) throw new Error('너무 깊은 값');                       // 자리를 옮기지 않고 돌려주면 배열이 끝없이 찬다
    if (c === '/') { this.i++; return new Name(this.word().replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))); }
    if (c === '<' && s[this.i + 1] === '<') {
      this.i += 2; const d = new Map();
      for (;;) { this.ws(); if (this.i >= s.length) return d; if (s[this.i] === '>') { this.i += 2; return d; } const k = this.value(depth + 1), v = this.value(depth + 1); if (k instanceof Name) d.set(k.n, v); else if (k === undefined) return d; }
    }
    if (c === '<') { const e = s.indexOf('>', this.i); this.i = e < 0 ? s.length : e + 1; return ''; }
    if (c === '[') { this.i++; const a = []; for (;;) { this.ws(); if (this.i >= s.length) return a; if (s[this.i] === ']') { this.i++; return a; } a.push(this.value(depth + 1)); } }
    if (c === '(') { let n = 0; for (; this.i < s.length; this.i++) { const q = s[this.i]; if (q === '\\') this.i++; else if (q === '(') n++; else if (q === ')' && !--n) { this.i++; break; } } return ''; }
    if (/[0-9+\-.]/.test(c)) {
      const w = this.word(), v = Number(w); if (!w) { this.i++; return null; }
      if (/^\d+$/.test(w)) { const r = /^[\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R(?![A-Za-z0-9])/.exec(s.slice(this.i, this.i + 24)); if (r) { this.i += r[0].length; return new Ref(v); } }
      return Number.isFinite(v) ? v : 0;
    }
    const w = this.word(); if (!w) { this.i++; return null; }
    return w === 'true' ? true : w === 'false' ? false : w === 'null' ? null : new Op(w);
  }
}
export const latin1 = b => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1');

export class Objects {
  constructor(bytes) {
    this.bytes = bytes; this.text = latin1(bytes); this.at = new Map(); this.packed = new Map(); this.memo = new Map();
    // 앞에서부터 차례로 훑으며 스트림 속은 건너뛴다(압축하지 않고 붙인 첨부 PDF 의 객체를 이 문서의 것으로 세지 않는다). 같은 번호는 파일에서 나중에 적힌 것이 이긴다 —
    //   이어 저장한 PDF 는 새 객체를 뒤에 붙이며, 새 것이 객체 묶음(ObjStm) 안에 있을 수도 있다(보통 객체를 늘 앞세웠더니 옛 쪽을 읽어 다른 사진을 놓았다)
    const { text } = this, ints = new Map(), found = []; for (const m of text.matchAll(/(?:^|[\r\n ])(\d{1,8}) +\d{1,5} +obj[\0\t\n\f\r ]*(\d{1,10})[\0\t\n\f\r ]*endobj/g)) ints.set(+m[1], +m[2]);
    const re = /(?:^|[\0\t\n\f\r >])(\d{1,8})[ \t\r\n]+\d{1,5}[ \t\r\n]+obj(?![A-Za-z])|stream(?=\r?\n)/g; let m, last = null;
    while ((m = re.exec(text))) {
      if (m[1]) { last = { n: +m[1], from: m.index + m[0].length, end: text.length }; const p = found.at(-1); if (p && p.end === text.length) p.end = m.index; found.push(last); continue; }
      if (!last || last.end !== text.length || text.startsWith('end', m.index - 3)) continue;
      const head = text.slice(Math.max(last.from, m.index - 4000), m.index), q = /\/Length[\0\t\n\f\r ]*(\d+)([\0\t\n\f\r ]+\d+[\0\t\n\f\r ]+R)?/.exec(head), len = q ? (q[2] ? ints.get(+q[1]) : +q[1]) : undefined, from = m.index + (text[m.index + 6] === '\r' ? 8 : 7);
      last.end = Math.min(text.length - 1, m.index + 8);                                        // 사전은 여기서 끝난다
      const to = len != null && /^[\0\t\n\f\r ]*endstream/.test(text.slice(from + len, from + len + 14)) ? from + len : text.indexOf('endstream', from); if (to < 0) break; re.lastIndex = to + 9;
    }
    for (const f of found) this.at.set(f.n, f);
    for (const f of found) {
      if (!/\/ObjStm\b/.test(text.slice(f.from, Math.min(f.end, f.from + 4000)))) continue;
      try {
        const o = this.read(f); if (!(o?.dict?.get('Type')?.n === 'ObjStm')) continue;
        const body = this.data(o); if (!body) continue;
        const t = latin1(body), first = this.val(o.dict.get('First')) || 0, q = new Lexer(t.slice(0, first)), list = [];
        for (let k = this.val(o.dict.get('N')) || 0; k > 0; k--) { const id = q.value(), off = q.value(); if (typeof id !== 'number' || typeof off !== 'number') break; list.push([id, first + off]); }
        const ends = list.map(v => v[1]).sort((a, b) => a - b);
        for (const [id, a] of list) {
          const own = this.at.get(id), old = this.packed.get(id); if ((own && own.from > f.from) || (old && old.pos > f.from)) continue;
          let lo = 0, hi = ends.length; while (lo < hi) { const c = (lo + hi) >> 1; if (ends[c] > a) hi = c; else lo = c + 1; }
          this.packed.set(id, { t, a, b: ends[lo] ?? t.length, pos: f.from });
        }
      } catch { /* 이 묶음은 건너뛴다 */ }
    }
    for (const id of this.packed.keys()) this.at.delete(id);                                      // 묶음 쪽이 나중 것
    this.memo.clear();
  }
  /** 보통 객체 하나 읽기 — 다음 객체를 넘어가지 않는다(닫히지 않은 괄호가 파일 끝까지 훑지 않게) */
  read(f) {
    const s = this.text.slice(f.from, f.end), q = new Lexer(s), v = q.value(); q.ws();
    return v instanceof Map && s.startsWith('stream', q.i) ? { dict: v, from: f.from + q.i + 6 + (s[q.i + 6] === '\r' ? (this.text[f.from + q.i + 7] === '\n' ? 2 : 1) : s[q.i + 6] === '\n' ? 1 : 0) } : v;
  }
  get(n) {
    if (this.memo.has(n)) return this.memo.get(n);
    let out = null; const f = this.at.get(n), p = this.packed.get(n);
    try { out = f ? this.read(f) : p ? new Lexer(p.t.slice(p.a, p.b)).value() : null; } catch { out = null; }
    this.memo.set(n, out ?? null); return out ?? null;
  }
  val(v) { for (let k = 0; v instanceof Ref && k < 20; k++) v = this.get(v.n); return v; }
  raw(o) {
    const len = this.val(o.dict.get('Length')); let end = o.from + (typeof len === 'number' ? len : -1);
    if (!(end >= o.from) || !/^[\0\t\n\f\r ]*endstream/.test(this.text.slice(end, end + 14))) { end = this.text.indexOf('endstream', o.from); if (end < 0) return null; }
    return this.bytes.subarray(o.from, end);
  }
  filters(o) { const f = this.val(o.dict.get('Filter')); return (Array.isArray(f) ? f : f ? [f] : []).map(q => this.val(q)?.n); }
  /** Flate(PNG 예측 포함)만 푼다. 그 밖의 거르개가 섞이면 null */
  data(o, stopAt = null) {
    let b = this.raw(o); if (!b) return null;
    const fs = this.filters(o), ps = this.val(o.dict.get('DecodeParms')), parms = Array.isArray(ps) ? ps : [ps];
    for (let i = 0; i < fs.length; i++) {
      if (fs[i] === stopAt) return b;
      if (fs[i] !== 'FlateDecode' && fs[i] !== 'Fl') return null;
      try { b = zlib.inflateSync(b, { finishFlush: zlib.constants.Z_SYNC_FLUSH }); } catch { return null; }
      const d = this.val(parms[i]), pred = d instanceof Map ? this.val(d.get('Predictor')) || 1 : 1;
      if (pred >= 10) b = unpredict(b, this.val(d.get('Columns')) || 1, this.val(d.get('Colors')) || 1, this.val(d.get('BitsPerComponent')) || 8); else if (pred > 1) return null;
    }
    return stopAt && !fs.includes(stopAt) ? null : b;
  }
}
function unpredict(b, cols, colors, bits) {
  const row = Math.ceil(cols * colors * bits / 8), bpp = Math.max(1, colors * bits >> 3), h = Math.floor(b.length / (row + 1)), out = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < row; x++) {
    const f = b[y * (row + 1)], v = b[y * (row + 1) + 1 + x], L = x >= bpp ? out[y * row + x - bpp] : 0, U = y ? out[(y - 1) * row + x] : 0, C = y && x >= bpp ? out[(y - 1) * row + x - bpp] : 0;
    let p = 0; if (f === 1) p = L; else if (f === 2) p = U; else if (f === 3) p = (L + U) >> 1; else if (f === 4) { const q = L + U - C, a = Math.abs(q - L), u = Math.abs(q - U), c = Math.abs(q - C); p = a <= u && a <= c ? L : u <= c ? U : C; }
    out[y * row + x] = v + p;
  }
  return out;
}
/** PDF 바이트 → 처음 쓸 때 한 번 만드는 객체 읽개. 암호가 걸린 문서는 null(스트림을 풀 수 없다) */
export function lazyObjects(bytes) {
  let objs; const own = new Uint8Array(bytes).slice();
  return () => { if (objs === undefined) { objs = null; try { if (!/\/Encrypt[\0\t\n\f\r ]*(\d|<<)/.test(latin1(own))) objs = new Objects(own); } catch { objs = null; } } return objs; };
}
