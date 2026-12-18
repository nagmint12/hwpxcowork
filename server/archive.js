// [hwpx-cowork] 2026-12-09 압축 첨부 풀기(zip·tar·tar.gz·tgz·gz) — 순수 함수(파일 시스템에 쓰지 않는다).
// 사람이 올리거나 AI 가 save_result_file 로 받은 압축을 서버가 풀어 안의 파일을 보통 첨부로 더한다(server/archive-service.js).
// 새 npm 패키지·외부 프로그램 없이 node:zlib 만 쓴다(사용자 결정 — 알집 ALZ·EGG·7z·rar 는 다루지 않는다).
// 안전: 결과 이름은 표시용일 뿐 디스크 경로로 쓰지 않는다(첨부는 aid 로 저장된다). 그래도 절대 경로·'..'·제어 문자 이름은 건너뛴다 —
// 목록 글·내려받기 이름에 엉뚱한 경로가 보이지 않게. 압축 폭탄은 풀면서 막는다(maxOutputLength — 머리의 크기 값만 믿지 않는다).
import zlib from 'node:zlib';

/** 기본 한도(config.attachments.archive 로 덮는다 — archiveLimits). 파일 하나 한도는 첨부 한도(config.attachments.maxBytes)와 같다 */
export const ARCHIVE_DEFAULTS = Object.freeze({ maxFiles: 200, maxTotalBytes: 300 * 1048576, maxFileBytes: 52428800, maxDepth: 1 });

export function archiveLimits(cfg = {}) {
  const a = cfg.attachments || {}; const o = a.archive || {};
  const pos = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : d);
  return {
    maxFiles: pos(o.maxFiles, ARCHIVE_DEFAULTS.maxFiles),
    maxTotalBytes: pos(o.maxTotalBytes, ARCHIVE_DEFAULTS.maxTotalBytes),
    maxFileBytes: pos(o.maxFileBytes, pos(a.maxBytes, ARCHIVE_DEFAULTS.maxFileBytes)),
    maxDepth: ARCHIVE_DEFAULTS.maxDepth,
  };
}

// ───────── 이름으로 가리기 ─────────

/** 압축으로 보는 이름의 종류(확장자만 — 바이트는 archiveKind 가 본다). .hwpx·.docx·.pptx·.xlsx·.skill 은 ZIP 꼴이지만 문서라 여기 들지 않는다 */
export function archiveNameKind(name) {
  const s = String(name || '').toLowerCase();
  if (s.endsWith('.tar.gz') || s.endsWith('.tgz')) return 'tgz';
  if (s.endsWith('.zip')) return 'zip';
  if (s.endsWith('.tar')) return 'tar';
  if (s.endsWith('.gz')) return 'gz';
  return null;
}
export const isArchiveName = (name) => archiveNameKind(name) != null;

const isZipHead = (b) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && ((b[2] === 3 && b[3] === 4) || (b[2] === 5 && b[3] === 6) || (b[2] === 7 && b[3] === 8));
const isGzipHead = (b) => b.length >= 10 && b[0] === 0x1f && b[1] === 0x8b && b[2] === 8;

/** 확장자와 머리 바이트가 함께 맞을 때만 'zip'|'tar'|'gzip', 아니면 null */
export function archiveKind(name, bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const k = archiveNameKind(name);
  if (k === 'zip') return isZipHead(b) ? 'zip' : null;
  if (k === 'tar') return tarHeaderOk(b, 0) ? 'tar' : null;
  if (k === 'tgz' || k === 'gz') return isGzipHead(b) ? 'gzip' : null;
  return null;
}

// ───────── 이름 해독·안전 ─────────

let ksTable = null;   // KS X 1001 두 바이트(A1A1~FEFE) → 글자(Node TextDecoder 'euc-kr' 로 한 번 만든다)
let uhcExt = null;    // CP949 확장(통합형 한글) 두 바이트 → 한글 음절
/**
 * CP949(통합형 한글 — Windows 한국어 압축 프로그램이 이름에 쓰는 꼴) 해독.
 * Node 24 의 TextDecoder('euc-kr')는 KS X 1001(완성형 2,350자)만 풀고 확장 영역(0x81~0xC6 — '똠'·'햏'·'갂' 등 8,822자)은
 * 깨뜨린다(이 PC 실측: 0x8C63 → U+008C 'c'). 확장 영역은 KS X 1001 에 없는 한글 음절을 유니코드 차례대로 늘어놓은 것이라
 * (lead 0x81~0xA0 × trail 41~5A·61~7A·81~FE 178자, lead 0xA1~0xC6 × trail 41~5A·61~7A·81~A0 84자, 마지막 C652 = '힣')
 * 표를 들고 다니지 않고 셈으로 만든다.
 */
export function decodeCp949(buf) {
  if (!ksTable) buildCp949();
  let out = '';
  for (let i = 0; i < buf.length; i++) {
    const c = buf[i];
    if (c < 0x80) { out += String.fromCharCode(c); continue; }
    const t = buf[i + 1];
    if (t == null) { out += '�'; break; }
    const code = (c << 8) | t;
    const ch = ksTable.get(code) ?? uhcExt.get(code);
    if (ch) { out += ch; i++; } else out += '�';
  }
  return out;
}

function buildCp949() {
  ksTable = new Map(); uhcExt = new Map();
  const pairs = [];
  for (let l = 0xA1; l <= 0xFE; l++) for (let t = 0xA1; t <= 0xFE; t++) pairs.push(l, t);
  const dec = new TextDecoder('euc-kr');
  const ksHangul = new Set();
  for (let i = 0; i < pairs.length; i += 2) {
    const ch = dec.decode(Buffer.from([pairs[i], pairs[i + 1]]));
    if (ch.length === 1 && ch !== '�') {
      ksTable.set((pairs[i] << 8) | pairs[i + 1], ch);
      const cp = ch.codePointAt(0);
      if (cp >= 0xAC00 && cp <= 0xD7A3) ksHangul.add(cp);
    }
  }
  // Windows CP949 가 나중에 더한 두 글자(€·®) — Node 의 euc-kr 표에는 없다(.NET 949 와 대조, 2026-12-09)
  if (!ksTable.has(0xA2E6)) ksTable.set(0xA2E6, '€');
  if (!ksTable.has(0xA2E7)) ksTable.set(0xA2E7, '®');
  const trails = (lead) => {
    const t = [];
    for (let x = 0x41; x <= 0x5A; x++) t.push(x);
    for (let x = 0x61; x <= 0x7A; x++) t.push(x);
    for (let x = 0x81; x <= (lead <= 0xA0 ? 0xFE : 0xA0); x++) t.push(x);
    return t;
  };
  const codes = [];
  for (let lead = 0x81; lead <= 0xC6; lead++) for (const t of trails(lead)) codes.push((lead << 8) | t);
  let k = 0;
  for (let cp = 0xAC00; cp <= 0xD7A3 && k < codes.length; cp++) {
    if (ksHangul.has(cp)) continue;
    uhcExt.set(codes[k++], String.fromCharCode(cp));
  }
}

/** 이름 바이트: 엄격한 UTF-8 → 깨지면 CP949 */
export function decodeName(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return decodeCp949(b); }
}

/** 건너뛴 항목의 목록 표시 이름('\' → '/', 제어 문자 → '?', 200자) */
const shownName = (nm) => [...String(nm ?? '').replace(/\\/g, '/').replace(/[\u0000-\u001f\u007f]/g, '?')].slice(0, 200).join('');

const JUNK_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
/**
 * 압축 안 이름 → { path } | { skip: '사유' } | { junk: true } | { dir: true }.
 * '\' 를 '/' 로 맞추고 './'·빈 조각을 걷는다. 절대 경로(/…·C:…)·'..'·제어 문자·빈 이름은 건너뛴다(사유와 함께),
 * __MACOSX/·.DS_Store·Thumbs.db·desktop.ini·._* 는 군더더기(목록에도 싣지 않는다), '/' 로 끝나는 이름은 폴더
 */
export function entryPath(raw) {
  const s = String(raw ?? '').replace(/\\/g, '/');
  if (!s.trim()) return { skip: '이름이 비어 있음' };
  if (/[\u0000-\u001f\u007f]/.test(s)) return { skip: '이름에 제어 문자가 있음' };
  if (s.startsWith('/') || /^[A-Za-z]:/.test(s)) return { skip: '절대 경로라 건너뜀' };
  const parts = s.split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..')) return { skip: "'..' 가 든 경로라 건너뜀" };
  if (s.endsWith('/')) return { dir: true };
  if (!parts.length) return { skip: '이름이 비어 있음' };
  const base = parts[parts.length - 1];
  if (parts.some((p) => p === '__MACOSX') || JUNK_NAMES.has(base.toLowerCase()) || base.startsWith('._')) return { junk: true };
  return { path: parts.join('/') };
}

// ───────── 풀기 ─────────

const ZIP_METHODS = { 1: 'shrink', 2: 'reduce', 3: 'reduce', 4: 'reduce', 5: 'reduce', 6: 'implode', 9: 'deflate64', 10: 'PKWARE implode', 12: 'bzip2', 14: 'lzma', 18: 'IBM TERSE', 19: 'IBM LZ77', 20: 'zstd', 93: 'zstd', 94: 'mp3', 95: 'xz', 96: 'jpeg', 97: 'wavpack', 98: 'ppmd' };
const REASON = {
  encrypted: '암호가 걸려 풀지 못함',
  broken: '손상됨',
  files: (n) => `파일 수 한도(${n}개)를 넘어 건너뜀`,
  file: (n) => `파일 하나 크기 한도(${mb(n)})를 넘어 건너뜀`,
  total: (n) => `풀린 크기 합계 한도(${mb(n)})를 넘어 건너뜀`,
  dup: '같은 경로가 앞에 있어 건너뜀',
  work: '풀기 작업 한도를 넘어 뒤 항목은 풀지 않음',
  special: '보통 파일이 아님(링크·장치)',
};
const mb = (n) => `${Math.round(n / 1048576)}MB`;
const SKIPPED_MAX = 300;   // 건너뜀 목록이 끝없이 길어지지 않게(수십만 항목짜리 압축) — 넘친 수는 omitted 로

/**
 * 압축 풀기. name = 압축 이름(종류·gz 의 안 파일 이름에 씀), bytes = 압축 바이트.
 * → { kind:'zip'|'tar'|'gzip'|null, entries:[{ path, name, size, bytes, nested? }], skipped:[{ path, reason, size? }], omitted, error? }
 *   entries 의 nested = 파일로 두는 압축(깊이 한도 {} — 압축 안의 압축은 한 단계만 더 푼다, 또는 열지 못함 { error }).
 *   error = 압축 전체를 열지 못한 사유(손상·꼴이 다름) — 그래도 던지지 않는다(올리기를 실패시키지 않게)
 */
export function unpackArchive(name, bytes, limits = ARCHIVE_DEFAULTS) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes || []);
  const lim = { ...ARCHIVE_DEFAULTS, ...limits };
  // work = 성공·실패와 무관하게 처리한 바이트(풀기·검사합) — workMax 를 넘으면 그 뒤 항목은 풀지 않는다(같은 자료를 가리키는 항목을 끝없이 풀게 하는 압축 막기)
  const ctx = { lim, entries: [], skipped: [], omitted: 0, files: 0, total: 0, seen: new Set(), work: 0, workMax: lim.maxTotalBytes * 2 + lim.maxFileBytes, exhausted: false };
  const kind = archiveKind(name, buf);
  if (!kind) return { kind: null, entries: [], skipped: [], omitted: 0, error: '압축 꼴이 아님(이름의 종류와 머리 바이트가 맞지 않음)' };
  const error = unpackInto(ctx, kind, name, buf, '', 0);
  return { kind, entries: ctx.entries, skipped: ctx.skipped, omitted: ctx.omitted, ...(error ? { error } : {}) };
}

function skip(ctx, path, reason, size) {
  if (ctx.skipped.length >= SKIPPED_MAX) { ctx.omitted++; return; }
  ctx.skipped.push({ path, reason, ...(size != null ? { size } : {}) });
}

/** 이번 항목에 쓸 수 있는 풀린 크기(파일 하나 한도와 남은 합계 중 작은 것) */
function room(ctx) { return Math.min(ctx.lim.maxFileBytes, Math.max(0, ctx.lim.maxTotalBytes - ctx.total)); }
/** 크기 한도 사유: 남은 합계가 파일 한도보다 작아 걸렸으면 합계, 아니면 파일 하나 */
function sizeReason(ctx) { return ctx.lim.maxTotalBytes - ctx.total < ctx.lim.maxFileBytes ? REASON.total(ctx.lim.maxTotalBytes) : REASON.file(ctx.lim.maxFileBytes); }

/** 꺼낸 파일 하나를 넣는다(수·크기 한도, 같은 경로, 압축 안의 압축은 한 단계 더) */
function addEntry(ctx, path, data, depth) {
  if (ctx.seen.has(path)) { skip(ctx, path, REASON.dup, data.length); return; }
  if (data.length > ctx.lim.maxFileBytes) { skip(ctx, path, REASON.file(ctx.lim.maxFileBytes), data.length); return; }
  if (ctx.total + data.length > ctx.lim.maxTotalBytes) { skip(ctx, path, REASON.total(ctx.lim.maxTotalBytes), data.length); return; }
  const base = path.split('/').pop();
  const inner = archiveKind(base, data);
  let nested = inner ? {} : null;   // 파일로 두는 안쪽 압축(깊이 한도 — 또는 열지 못함: error)
  if (inner && depth < ctx.lim.maxDepth) {
    // 안쪽 압축은 그 안 파일로 바꿔 넣는다(경로 = 바깥 경로/안 경로). 열지 못하면 파일로 둔다
    const mark = { entries: ctx.entries.length, skipped: ctx.skipped.length, omitted: ctx.omitted, files: ctx.files, total: ctx.total, seen: new Set(ctx.seen) };
    const err = unpackInto(ctx, inner, base, data, `${path}/`, depth + 1);
    if (!err) { ctx.seen.add(path); return; }
    ctx.entries.length = mark.entries; ctx.skipped.length = mark.skipped; ctx.omitted = mark.omitted; ctx.files = mark.files; ctx.total = mark.total; ctx.seen = mark.seen;
    nested = { error: err };
  }
  if (ctx.files >= ctx.lim.maxFiles) { skip(ctx, path, REASON.files(ctx.lim.maxFiles), data.length); return; }
  ctx.seen.add(path); ctx.files++; ctx.total += data.length;
  ctx.entries.push({ path, name: base, size: data.length, bytes: data, ...(nested ? { nested } : {}) });
}

function unpackInto(ctx, kind, name, buf, prefix, depth) {
  try {
    if (kind === 'zip') return unzip(ctx, buf, prefix, depth);
    if (kind === 'tar') return untar(ctx, buf, prefix, depth);
    if (kind === 'gzip') return ungzip(ctx, name, buf, prefix, depth);
  } catch (e) { return `${REASON.broken}(${String(e?.message || e).slice(0, 120)})`; }
  return '모르는 압축 종류';
}

// ── zip ──

function findEocd(buf) {
  const min = Math.max(0, buf.length - 22 - 0xFFFF);
  for (let i = buf.length - 22; i >= min; i--) if (buf.readUInt32LE(i) === 0x06054b50) return i;
  return -1;
}
const u64 = (buf, off) => { const v = buf.readBigUInt64LE(off); if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('크기 값이 너무 큼'); return Number(v); };

function unzip(ctx, buf, prefix, depth) {
  const eocd = findEocd(buf);
  if (eocd < 0) return `${REASON.broken}(zip 끝 목록을 찾지 못함)`;
  let count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOff = buf.readUInt32LE(eocd + 16);
  if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOff === 0xFFFFFFFF) {
    // zip64: EOCD 바로 앞 locator(20바이트) → zip64 EOCD
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== 0x07064b50) return `${REASON.broken}(zip64 끝 목록 위치를 찾지 못함)`;
    const z = u64(buf, loc + 8);
    if (z + 56 > buf.length || buf.readUInt32LE(z) !== 0x06064b50) return `${REASON.broken}(zip64 끝 목록이 올바르지 않음)`;
    count = u64(buf, z + 32); cdSize = u64(buf, z + 40); cdOff = u64(buf, z + 48);
  }
  if (cdOff + cdSize > buf.length) return `${REASON.broken}(목록 위치가 파일 밖)`;
  let p = cdOff;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) { skip(ctx, `${prefix}…`, `${REASON.broken}(목록이 중간에 끊김 — 남은 ${count - n}개)`); break; }
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16);
    let csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    let local = buf.readUInt32LE(p + 42);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen);
    const extra = buf.subarray(p + 46 + nameLen, p + 46 + nameLen + extraLen);
    p += 46 + nameLen + extraLen + commentLen;
    let uniName = null; let aes = false;
    for (let e = 0; e + 4 <= extra.length;) {
      const id = extra.readUInt16LE(e), len = extra.readUInt16LE(e + 2), d = extra.subarray(e + 4, e + 4 + len);
      if (id === 0x0001) {   // zip64 확장: 0xFFFFFFFF 인 칸만 차례대로
        let q = 0;
        if (usize === 0xFFFFFFFF && q + 8 <= d.length) { usize = u64(d, q); q += 8; }
        if (csize === 0xFFFFFFFF && q + 8 <= d.length) { csize = u64(d, q); q += 8; }
        if (local === 0xFFFFFFFF && q + 8 <= d.length) { local = u64(d, q); q += 8; }
      } else if (id === 0x7075 && d.length >= 5 && d[0] === 1) {   // Info-ZIP 유니코드 경로: 원래 이름의 CRC 가 맞을 때만
        if ((zlib.crc32(rawName) >>> 0) === d.readUInt32LE(1)) uniName = d.subarray(5).toString('utf8');
      } else if (id === 0x9901) aes = true;
      e += 4 + len;
    }
    const nm = flags & 0x800 ? rawName.toString('utf8') : uniName ?? decodeName(rawName);
    const ep = entryPath(nm);
    if (ep.dir || ep.junk) continue;
    if (ep.skip) { skip(ctx, prefix + shownName(nm), ep.skip); continue; }
    const path = prefix + ep.path;
    if ((flags & 1) || method === 99 || aes) { skip(ctx, path, REASON.encrypted, usize); continue; }
    if (method !== 0 && method !== 8) { skip(ctx, path, `지원하지 않는 압축 방식(${ZIP_METHODS[method] || `방식 ${method}`})`, usize); continue; }
    if (ctx.files >= ctx.lim.maxFiles) { skip(ctx, path, REASON.files(ctx.lim.maxFiles), usize); continue; }   // 풀기 전에(남은 항목을 헛되이 풀지 않게)
    if (usize > ctx.lim.maxFileBytes) { skip(ctx, path, REASON.file(ctx.lim.maxFileBytes), usize); continue; }
    if (ctx.total + usize > ctx.lim.maxTotalBytes) { skip(ctx, path, REASON.total(ctx.lim.maxTotalBytes), usize); continue; }   // 머리의 크기로 먼저(풀지 않고)
    if (ctx.exhausted || ctx.work >= ctx.workMax) { ctx.exhausted = true; skip(ctx, path, REASON.work, usize); if (ctx.skipped.length >= SKIPPED_MAX) { ctx.omitted += Math.max(0, count - n - 1); break; } continue; }
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) { skip(ctx, path, REASON.broken, usize); continue; }
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + csize > buf.length) { skip(ctx, path, REASON.broken, usize); continue; }
    const raw = buf.subarray(start, start + csize);
    let data;
    if (method === 0) { data = raw; ctx.work += raw.length; }
    else {
      const cap = room(ctx);
      if (cap <= 0) { skip(ctx, path, sizeReason(ctx), usize); continue; }
      try { data = zlib.inflateRawSync(raw, { maxOutputLength: cap }); ctx.work += data.length; }
      catch (e) {
        ctx.work += cap;   // 실패한 풀기도 작업으로 센다
        if (e?.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) skip(ctx, path, sizeReason(ctx), usize);
        else skip(ctx, path, REASON.broken, usize);
        continue;
      }
    }
    if (data.length !== usize || (zlib.crc32(data) >>> 0) !== crc) { skip(ctx, path, REASON.broken, usize); continue; }
    addEntry(ctx, path, Buffer.from(data), depth);   // 원본 압축 버퍼를 붙잡지 않게 사본
  }
  return null;
}

// ── tar ──

function tarChecksum(buf, off) {
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : buf[off + i];
  return sum;
}
function tarNum(field) {
  if (field[0] & 0x80) {   // base-256(GNU — 8GB 넘는 크기)
    let v = BigInt(field[0] & 0x7f);
    for (let i = 1; i < field.length; i++) v = (v << 8n) | BigInt(field[i]);
    if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('크기 값이 너무 큼');
    return Number(v);
  }
  const s = field.toString('latin1').replace(/\0.*$/s, '').trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) return NaN;
  return parseInt(s, 8);
}
function tarHeaderOk(buf, off) {
  if (off + 512 > buf.length) return false;
  let zero = true; for (let i = 0; i < 512; i++) if (buf[off + i]) { zero = false; break; }
  if (zero) return false;
  const want = tarNum(buf.subarray(off + 148, off + 156));
  return Number.isFinite(want) && want === tarChecksum(buf, off);
}
const cstr = (b) => { const z = b.indexOf(0); return z < 0 ? b : b.subarray(0, z); };
/** pax 기록 "길이 열쇠=값\n" 들 */
function paxRecords(data) {
  const out = {}; let p = 0;
  while (p < data.length) {
    const sp = data.indexOf(0x20, p); if (sp < 0) break;
    const len = parseInt(data.subarray(p, sp).toString('latin1'), 10);
    if (!Number.isFinite(len) || len <= 0 || p + len > data.length) break;
    const rec = data.subarray(sp + 1, p + len - 1).toString('utf8');
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    p += len;
  }
  return out;
}

function untar(ctx, buf, prefix, depth) {
  let off = 0; let longName = null; let pax = {}; const global = {};
  if (!tarHeaderOk(buf, 0)) return `${REASON.broken}(tar 머리가 올바르지 않음)`;
  while (off + 512 <= buf.length) {
    let zero = true; for (let i = 0; i < 512; i++) if (buf[off + i]) { zero = false; break; }
    if (zero) break;   // 끝 표시(빈 블록)
    if (!tarHeaderOk(buf, off)) { skip(ctx, `${prefix}…`, `${REASON.broken}(tar 머리 검사합이 맞지 않아 뒤를 읽지 않음)`); break; }
    const h = buf.subarray(off, off + 512);
    const type = String.fromCharCode(h[156] || 0x30);
    let size = tarNum(h.subarray(124, 136));
    const opts = { ...global, ...pax };
    if (opts.size != null && /^\d+$/.test(opts.size)) size = Number(opts.size);
    if (!Number.isFinite(size) || size < 0) { skip(ctx, `${prefix}…`, `${REASON.broken}(크기 값이 올바르지 않음)`); break; }
    const dataStart = off + 512, dataEnd = dataStart + size;
    off = dataStart + Math.ceil(size / 512) * 512;
    if (dataEnd > buf.length) { skip(ctx, `${prefix}…`, `${REASON.broken}(파일이 중간에 끊김)`); break; }
    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'L') { longName = cstr(data); continue; }   // GNU 긴 이름(다음 항목의 이름)
    if (type === 'K') continue;                               // GNU 긴 링크 이름(링크는 풀지 않는다)
    if (type === 'x') { pax = paxRecords(data); continue; }   // pax 확장 머리(다음 항목 하나)
    if (type === 'g') { Object.assign(global, paxRecords(data)); continue; }   // pax 전역 머리(뒤 항목 모두)
    let nm;
    if (opts.path) nm = opts.path;
    else if (longName) nm = decodeName(longName);
    else {
      const base = cstr(h.subarray(0, 100));
      const ustar = h.subarray(257, 262).toString('latin1') === 'ustar';
      const pre = ustar ? cstr(h.subarray(345, 500)) : Buffer.alloc(0);
      nm = decodeName(pre.length ? Buffer.concat([pre, Buffer.from('/'), base]) : base);
    }
    longName = null; pax = {};
    if (type === '5') continue;   // 폴더
    const ep = entryPath(nm);
    if (ep.dir || ep.junk) continue;
    if (ep.skip) { skip(ctx, prefix + shownName(nm), ep.skip); continue; }
    const path = prefix + ep.path;
    if (!['0', '\0', '7'].includes(type)) { skip(ctx, path, REASON.special); continue; }
    if (ctx.files >= ctx.lim.maxFiles) { skip(ctx, path, REASON.files(ctx.lim.maxFiles), size); continue; }
    if (ctx.exhausted || ctx.work >= ctx.workMax) { ctx.exhausted = true; skip(ctx, path, REASON.work, size); break; }
    ctx.work += data.length;
    addEntry(ctx, path, Buffer.from(data), depth);
  }
  return null;
}

// ── gzip ──

/** gzip 머리의 FNAME(없으면 null) */
function gzipName(buf) {
  const flg = buf[3]; let p = 10;
  if (flg & 0x04) { if (p + 2 > buf.length) return null; p += 2 + buf.readUInt16LE(p); }
  if (!(flg & 0x08)) return null;
  const end = buf.indexOf(0, p);
  if (end < 0) return null;
  return decodeName(buf.subarray(p, end));
}

function ungzip(ctx, name, buf, prefix, depth) {
  // 풀린 크기 상한: tar 이면 합계 한도(+머리 블록 여유), 파일 하나면 아래에서 파일 한도로 다시 본다
  const cap = Math.max(0, ctx.lim.maxTotalBytes - ctx.total) + 1048576;
  if (ctx.exhausted || ctx.work >= ctx.workMax) { ctx.exhausted = true; return REASON.work; }
  let data;
  try { data = zlib.gunzipSync(buf, { maxOutputLength: cap }); ctx.work += data.length; }
  catch (e) {
    ctx.work += cap;   // 실패한 풀기도 작업으로 센다
    if (e?.code === 'ERR_BUFFER_TOO_LARGE' || e instanceof RangeError) return REASON.total(ctx.lim.maxTotalBytes).replace('건너뜀', '풀지 않음');
    return `${REASON.broken}(gzip 을 풀지 못함)`;
  }
  if (tarHeaderOk(data, 0)) return untar(ctx, data, prefix, depth);
  const fallback = String(name || 'file').split(/[\\/]/).pop().replace(/\.tgz$/i, '.tar').replace(/\.gz$/i, '') || 'file';
  let inner = gzipName(buf);
  let ep = inner != null ? entryPath(inner) : null;
  if (!ep?.path) ep = entryPath(fallback);
  if (!ep?.path) ep = { path: 'file' };
  addEntry(ctx, prefix + ep.path.split('/').pop(), Buffer.from(data), depth);
  return null;
}
