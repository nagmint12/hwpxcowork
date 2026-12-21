// [hwpx-cowork] 2026-12-11 사용자 지시('공동 서버에 개인이 이상한 AI 로 요청해 서버가 폭파되는 것을 막는다' — 보안 설계는 맡김):
// 서버 밖에서 들어오는 파일(사람 첨부·AI 결과 파일·office 첨부·문서 올리기)이 서버에서 처음 열리기 전에 한 번 본다.
//   ① 종류: 이름의 확장자가 올릴 수 있는 종류인가(server/file-types.js)
//   ② 내용: 바이트의 머리가 그 확장자의 꼴인가(실행 파일·압축에 문서 이름만 붙인 것은 거절 — 다른 사람이 받아 열 파일이다)
//   ③ 묶음(HWPX·DOCX·PPTX·XLSX·.skill 은 ZIP): 중앙 목록을 읽어 자료 수·풀린 크기·압축률 한도, 암호·경로 넘김·같은 이름 거절,
//      그리고 자료마다 실제로 풀어 보며(스트림 — 풀린 바이트를 모으지 않는다) 기록한 크기를 넘으면 거절(크기를 속인 압축 폭탄).
//      이 검사를 지난 파일은 뒤에서 어느 파서가 열어도 풀린 크기가 한도 안이다. Office 매크로(vbaProject.bin)가 든 .docx·.pptx·.xlsx 도 거절.
//   ④ 저장 공간: 받은 뒤에도 서버 디스크에 남는 공간이 하한(기본 2GB)을 넘을 때만.
// 이 모듈은 파일을 열어 해석하지 않는다(글 뽑기·HWP 바꾸기는 server/attach-parse.js 가 떨어진 작업자에서 한다).
import fs from 'node:fs';
import zlib from 'node:zlib';
import { attachRefusal, extOfName } from './file-types.js';
import { sniffExt } from './file-names.js';
import { quote } from '../engine/errors.js';
// [hwpx-cowork] 2026-12-14 사용자 지시: '실제 파일이 아무런 확장자라고 할지라도 hwp·hwpx·ppt·pdf·xlsx 등의 문서로 확인되면 첨부가 가능하게' —
//   ①·②에서 이름과 내용이 맞지 않아 거절될 때(BAD_FILE_TYPE)만 바이트로 실제 문서 종류를 찾고(realDocumentExt), 찾으면 확장자를 그 종류로 바꾼 이름으로
//   ②·③ 검사를 처음부터 다시 한다(묶음 한도·실제 풀림·매크로는 그대로 — 바꾼 이름은 결과의 name, 부른 쪽은 그 이름으로 저장한다).
//   압축 폭탄·암호·경로 넘김(UNSAFE_FILE)은 이름을 바꿔 다시 보지 않는다. 문서가 아닌 내용(실행 파일·압축·웹 페이지)은 예전처럼 거절.

const MiB = 1024 * 1024;
/** 묶음 한도 — 첨부 크기 한도(50MB)의 문서가 정상으로 풀리는 크기보다 넉넉하고, 서버 메모리를 위협하지 않는 값 */
export const GUARD_LIMITS = Object.freeze({ entries: 10000, entry: 256 * MiB, total: 512 * MiB, ratio: 200, ratioFloor: 32 * MiB });
export const MIN_FREE_BYTES = 2 * 1024 * MiB;

export class GuardError extends Error {
  constructor(code, message, status) { super(message); this.code = code; this.status = status; }
}
// [hwpx-cowork] 2026-12-11 오류 자리 — 꼴이 맞지 않으면 실제로 받은 것이 무엇인지(웹 페이지면 그 제목)를 함께 알린다(b 를 줄 때).
//   실측(12-11): 웹 주소를 짐작한 실행기가 HTML 오류 페이지를 .hwpx 로 8번 올렸는데 글이 'ZIP 묶음이 아님'뿐이라 같은 꼴을 되풀이했다
const typeFail = (name, ext, why, b = null) => {
  const look = b ? looksAs(b) : null;
  const tail = look?.html ? '파일 대신 웹 페이지(오류·안내 화면)가 왔다 — 그 주소는 파일을 직접 가리키지 않는다' : '확장자를 바꾼 파일은 받지 않습니다';
  return new GuardError('BAD_FILE_TYPE', `「${String(name || '').slice(0, 80)}」의 내용이 ${ext} 파일 꼴이 아닙니다(${why}${look ? ` — 받은 내용은 ${look.text}` : ''}) — ${tail}`, 415);
};
const unsafe = (name, why) => new GuardError('UNSAFE_FILE', `「${String(name || '').slice(0, 80)}」은 받지 않습니다 — ${why}`, 422);

const ZIP_KIND = { '.hwpx': 'hwpx', '.docx': 'docx', '.docm': 'docx', '.pptx': 'pptx', '.pptm': 'pptx', '.xlsx': 'xlsx', '.xlsm': 'xlsx', '.skill': 'skill' };
const MACRO_FREE = new Set(['.docx', '.pptx', '.xlsx']);
const TEXT_EXT = new Set(['.csv', '.tsv', '.txt', '.md', '.json', '.html', '.htm']);
const head = (b, s, at = 0) => b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s;
const IMAGE = {
  '.png': (b) => b.length > 8 && b[0] === 0x89 && head(b, 'PNG', 1),
  '.jpg': (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  '.gif': (b) => head(b, 'GIF87a') || head(b, 'GIF89a'),
  '.bmp': (b) => head(b, 'BM'),
  '.webp': (b) => head(b, 'RIFF') && head(b, 'WEBP', 8),
};
IMAGE['.jpeg'] = IMAGE['.jpg'];
export const isZipBytes = (b) => head(b, 'PK\u0003\u0004') || head(b, 'PK\u0005\u0006');
export const isOleBytes = (b) => b.length >= 8 && b.readUInt32BE(0) === 0xd0cf11e0 && b.readUInt32BE(4) === 0xa1b11ae1;
const isPdf = (b) => b.subarray(0, 1024).includes('%PDF-');
const isRtf = (b) => head(b, '{\\rtf');
/** 글 파일: NUL 바이트가 없다(UTF-16 은 BOM 이 있을 때만) — 실행 파일·묶음은 NUL 을 품는다 */
const isText = (b) => (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) || !b.includes(0);

/** [2026-12-11] 바이트가 실제로 무엇인지(오류 글용 — 머리만 본다) → { text, html? } */
function looksAs(b) {
  if (!b.length) return { text: '빈 파일' };
  const top = b.subarray(0, 2048).toString('latin1').replace(/^\xEF\xBB\xBF/, '').trimStart().toLowerCase();
  if (/^<(?:!doctype\s+html|html[\s>]|head[\s>]|body[\s>])/.test(top) || (/^<!--/.test(top) && /<html[\s>]/.test(top))) {
    // 제목(UTF-8 로 풀릴 때만 — 이 모듈은 웹 받기 모듈을 들이지 않는다: GitHub Pages 묶음이 service.js 를 거쳐 이 파일을 싣는다)
    const s = b.subarray(0, 65536).toString('latin1'); const m = /<title\b[^>]{0,200}>([^<]{1,600})/i.exec(s);
    let t = ''; try { t = m ? new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(m[1], 'latin1')).replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim() : ''; } catch { /* 제목 없이 */ }
    return { text: `웹 페이지(HTML${t ? `, 제목 ${quote(t, 50)}` : ''})`, html: true };
  }
  if (isZipBytes(b)) return { text: 'ZIP 묶음' };
  if (isOleBytes(b)) return { text: 'OLE 문서(HWP·DOC·XLS·PPT 꼴)' };
  if (isPdf(b)) return { text: 'PDF' };
  if (isRtf(b)) return { text: 'RTF 글' };
  for (const [e, f] of Object.entries(IMAGE)) if (f(b)) return { text: `그림(${e})` };
  if (head(b, 'MZ')) return { text: '실행 파일(MZ)' };
  if (b[0] === 0x1f && b[1] === 0x8b) return { text: 'gzip 압축' };
  if (isText(b)) return { text: /^<\?xml|^<svg/.test(top) ? 'XML 글' : /^[{[]/.test(top) ? 'JSON 꼴 글' : '글(텍스트)' };
  return { text: `알 수 없는 바이트(머리 ${b.subarray(0, 8).toString('hex')})` };
}

/** ZIP 중앙 목록 읽기(ZIP64 포함). 반환 [{ name, method, csize, size, dataAt }] — 구조가 깨졌으면 typeFail, 한도·위험은 unsafe */
function zipEntries(b, name, ext, limits) {
  const fail = (why) => typeFail(name, ext, why);
  let e = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (b.readUInt32LE(i) === 0x06054b50) { e = i; break; }
  if (e < 0) throw fail('ZIP 끝 목록이 없음');
  let count = b.readUInt16LE(e + 10); let cdOff = b.readUInt32LE(e + 16);
  if (count === 0xffff || cdOff === 0xffffffff) {
    const loc = e - 20;
    if (loc < 0 || b.readUInt32LE(loc) !== 0x07064b50) throw fail('ZIP64 위치 기록이 없음');
    const z = Number(b.readBigUInt64LE(loc + 8));
    if (z + 56 > b.length || b.readUInt32LE(z) !== 0x06064b50) throw fail('ZIP64 끝 목록이 깨짐');
    count = Number(b.readBigUInt64LE(z + 32)); cdOff = Number(b.readBigUInt64LE(z + 48));
  }
  if (count > limits.entries) throw unsafe(name, `묶음 안 자료가 너무 많습니다(${count}개 — 한도 ${limits.entries}개)`);
  const out = []; const seen = new Set(); let total = 0; let p = cdOff;
  for (let k = 0; k < count; k++) {
    if (p + 46 > b.length || b.readUInt32LE(p) !== 0x02014b50) throw fail('ZIP 중앙 목록이 깨짐');
    const flags = b.readUInt16LE(p + 8); const method = b.readUInt16LE(p + 10);
    let csize = b.readUInt32LE(p + 20); let size = b.readUInt32LE(p + 24);
    const nlen = b.readUInt16LE(p + 28); const xlen = b.readUInt16LE(p + 30); const clen = b.readUInt16LE(p + 32);
    let off = b.readUInt32LE(p + 42);
    const entryName = b.toString(flags & 0x800 ? 'utf8' : 'latin1', p + 46, p + 46 + nlen);
    if (size === 0xffffffff || csize === 0xffffffff || off === 0xffffffff) {
      for (let x = p + 46 + nlen; x + 4 <= p + 46 + nlen + xlen;) {
        const id = b.readUInt16LE(x); const sz = b.readUInt16LE(x + 2);
        if (id === 1) {
          let q = x + 4;
          if (size === 0xffffffff) { size = Number(b.readBigUInt64LE(q)); q += 8; }
          if (csize === 0xffffffff) { csize = Number(b.readBigUInt64LE(q)); q += 8; }
          if (off === 0xffffffff) { off = Number(b.readBigUInt64LE(q)); }
          break;
        }
        x += 4 + sz;
      }
    }
    p += 46 + nlen + xlen + clen;
    if (flags & 1) throw unsafe(name, '암호를 건 묶음입니다');
    if (/(^|[\\/])\.\.([\\/]|$)/.test(entryName) || /^([\\/]|[A-Za-z]:)/.test(entryName)) throw unsafe(name, `묶음 안 경로가 밖을 가리킵니다(${entryName.slice(0, 60)})`);
    if (seen.has(entryName)) throw unsafe(name, `묶음 안에 같은 이름이 둘 있습니다(${entryName.slice(0, 60)})`);
    seen.add(entryName);
    if (entryName.endsWith('/') && !size) continue;
    if (method !== 0 && method !== 8) throw fail(`지원하지 않는 압축 방식 ${method}`);
    if (size > limits.entry) throw unsafe(name, `묶음 안 자료 하나가 풀면 너무 큽니다(${Math.round(size / MiB)}MB — 한도 ${Math.round(limits.entry / MiB)}MB)`);
    total += size;
    if (total > limits.total) throw unsafe(name, `묶음을 풀면 너무 큽니다(한도 ${Math.round(limits.total / MiB)}MB)`);
    if (off + 30 > b.length || b.readUInt32LE(off) !== 0x04034b50) throw fail('ZIP 자료 머리가 깨짐');
    const dataAt = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28);
    if (dataAt + csize > b.length) throw fail('ZIP 자료가 잘림');
    if (method === 0 && csize !== size) throw fail('무압축 자료의 크기가 맞지 않음');
    out.push({ name: entryName, method, csize, size, dataAt });
  }
  if (total > limits.ratioFloor && total / Math.max(1, b.length) > limits.ratio) throw unsafe(name, `압축률이 비정상입니다(풀면 ${Math.round(total / MiB)}MB — 압축 폭탄 꼴)`);
  return { entries: out, names: seen, total };
}

/** 자료 하나를 실제로 풀어 보며(모으지 않고 센다) 기록한 크기를 넘는지 */
function inflateWithin(raw, max, name) {
  return new Promise((resolve, reject) => {
    const z = zlib.createInflateRaw(); let n = 0; let done = false;
    const end = (err, value) => { if (done) return; done = true; if (err) { z.destroy(); reject(err); } else resolve(value); };
    z.on('data', (c) => { n += c.length; if (n > max) end(unsafe(name, '묶음 안 자료가 기록보다 크게 풀립니다(크기를 속인 압축 폭탄 꼴)')); });
    z.on('error', () => end(new GuardError('BAD_FILE_TYPE', `「${String(name || '').slice(0, 80)}」의 묶음 자료가 깨졌습니다`, 415)));
    z.on('end', () => end(null, n));
    z.end(raw);
  });
}

// [hwpx-cowork] 2026-12-19 배포용(암호화) HWPX(기관 서식 샘플 21-1 — 받은 뒤 서버가 문단 0개로 읽어 학습에서 's0/p0 — 본문 문단은 p0~p-1' 오류):
// 매니페스트(META-INF/manifest.xml)에 암호화 표지(encryption-data)가 있고 본문(Contents/section*.xml)의 첫 바이트가 XML 이 아니면 올릴 때 거절한다.
// 표지만 있고 본문이 XML 인 문서는 받는다(읽을 수 있다). 자료는 앞부분만 푼다(매니페스트 1MB·본문 4KB — 크기는 위 검사가 이미 한도 안으로 봤다)
const ENTRY_HEAD = (b, en, max) => {
  const raw = b.subarray(en.dataAt, en.dataAt + en.csize);
  if (en.method === 0) return raw.subarray(0, max);
  try { return zlib.inflateRawSync(raw.subarray(0, Math.min(raw.length, max)), { finishFlush: zlib.constants.Z_SYNC_FLUSH }).subarray(0, max); } catch { return null; }   // 풀리지 않는 본문 = XML 이 아니다
};
function encryptedHwpx(b, entries, name) {
  const man = entries.find((e) => e.name === 'META-INF/manifest.xml');
  if (!man) return;
  const text = ENTRY_HEAD(b, man, 1 << 20);
  if (!text || !/encryption-data/i.test(text.toString('latin1'))) return;
  const sec = entries.find((e) => /^Contents\/section\d+\.xml$/i.test(e.name) && e.size > 0);
  if (!sec) return;
  const h = ENTRY_HEAD(b, sec, 4096);
  const t = h ? h.toString('latin1').replace(/^\xEF\xBB\xBF/, '').trimStart() : '';
  if (t.startsWith('<')) return;
  throw unsafe(name, '배포용(암호화) 문서라 서버가 본문을 읽을 수 없습니다 — 한/글에서 배포용 문서를 해제하거나 일반 문서로 다시 저장한 뒤 올려 주세요');
}

/** ZIP 꼴 파일 검사(구조·한도·실제 풀림·종류별 필수 자료·매크로) */
async function inspectZip(b, name, ext, limits) {
  const { entries, names, total } = zipEntries(b, name, ext, limits);
  for (const en of entries) if (en.method === 8) await inflateWithin(b.subarray(en.dataAt, en.dataAt + en.csize), en.size, name);
  const kind = ZIP_KIND[ext] || (ext === '.hwp' ? 'hwpx' : null);
  const list = [...names];
  const has = (re) => list.some((n) => re.test(n));
  const need = {
    hwpx: [/^Contents\//, 'HWPX 의 Contents/ 가 없음'],
    docx: [/^word\//, 'word/ 가 없음'], pptx: [/^ppt\//, 'ppt/ 가 없음'], xlsx: [/^xl\//, 'xl/ 가 없음'],
    skill: [/(^|\/)SKILL\.md$/, 'SKILL.md 가 없음'],
  }[kind];
  if (need && !has(need[0])) throw typeFail(name, ext, need[1]);
  if (kind === 'hwpx') encryptedHwpx(b, entries, name);
  if ((kind === 'docx' || kind === 'pptx' || kind === 'xlsx') && !names.has('[Content_Types].xml')) throw typeFail(name, ext, '[Content_Types].xml 이 없음');
  if (MACRO_FREE.has(ext) && has(/(^|\/)vbaProject\.bin$/i)) throw unsafe(name, `매크로가 든 Office 파일입니다(${ext} 는 매크로를 담지 않는 꼴)`);
  return { form: 'zip', entries: entries.length, unpacked: total };
}

/** [2026-12-14] 바이트가 실제로 어떤 문서인지(이름과 내용이 맞지 않을 때만 부른다) → '.hwpx'·'.docx'… 또는 null(문서가 아님) */
function realDocumentExt(b, name, limits) {
  if (isZipBytes(b)) {
    let list;
    try { list = [...zipEntries(b, name, '.zip', limits).names]; }
    catch { return null; }   // 깨지거나 위험한 묶음은 문서로 보지 않는다 — 처음 거절 글 그대로(문서 이름이었으면 위험 글은 처음 검사에서 이미 났다)
    const has = (re) => list.some((n) => re.test(n));
    if (list.includes('Contents/header.xml') && (list.includes('Contents/content.hpf') || list.includes('mimetype'))) return '.hwpx';   // HWPX 짜임이 있을 때만(Contents/ 하나만 넣은 압축이 .hwpx 로 들어오던 것 — 검증 지적)
    if (!list.includes('[Content_Types].xml')) return null;
    if (has(/^word\//)) return '.docx';
    if (has(/^xl\//)) return '.xlsx';
    if (has(/^ppt\//)) return '.pptx';
    return null;
  }
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return '.pdf';   // 이름을 바꿀 때는 맨 앞만(isPdf 의 1KB 너그러움은 .pdf 이름에만 — 실행 파일 머리 뒤 %PDF- 를 받지 않게)
  const s = sniffExt(b);   // OLE: HWP·DOC·XLS·PPT(server/file-names.js — 스트림 이름으로)
  return ['.hwp', '.doc', '.xls', '.ppt'].includes(s) ? s : null;
}
/** [2026-12-14] OLE 인데 스트림 이름으로 다른 종류임이 드러나면(예: Word 문서를 .hwp 이름으로) 거절 → inspectUpload 가 실제 종류 이름으로 다시 본다. 모르는 OLE 는 그대로 받는다(예전처럼) */
function otherOle(b, name, ext) {
  const s = sniffExt(b);
  if (s && s !== ext && ['.hwp', '.doc', '.xls', '.ppt'].includes(s)) throw typeFail(name, ext, `${s.slice(1).toUpperCase()} 문서(OLE)`);
}
/** 이름의 확장자를 바꾼다(확장자가 없으면 붙인다) */
export function withExt(name, ext) {
  const s = String(name || '').trim(); const old = extOfName(s);
  return `${(old ? s.slice(0, -old.length) : s) || 'file'}${ext}`;
}

/**
 * 들어오는 파일 한 개 검사. 통과하면 { name, ext, form, …, renamedFrom? }, 아니면 GuardError(code·status·한국어 글).
 * name = 저장할 이름 — 이름과 내용이 맞지 않아도 실제 문서(HWP·HWPX·DOC·DOCX·XLS·XLSX·PPT·PPTX·PDF)면 확장자를 그 종류로 바꾼 이름(2026-12-14).
 * names:false = 이름 목록은 부른 쪽이 따로 정했다(office 문서 올리기 — 그 종류 목록) → 내용 꼴만 본다(바꾼 이름이 그 목록 밖이면 부른 쪽이 거절한다).
 */
export async function inspectUpload(name, bytes, { limits = GUARD_LIMITS, names = true } = {}) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  let first;
  try { return { name, ...(await inspectNamed(name, b, { limits, names })) }; }
  catch (e) { if (!(e instanceof GuardError) || e.code !== 'BAD_FILE_TYPE') throw e; first = e; }
  const real = realDocumentExt(b, name, limits);
  const ext = extOfName(name);
  if (!real || real === ext) throw first;
  const renamed = withExt(name, real);
  return { name: renamed, renamedFrom: ext || null, ...(await inspectNamed(renamed, b, { limits, names: true })) };
}

async function inspectNamed(name, b, { limits, names }) {
  if (names) { const refused = attachRefusal(name); if (refused) throw new GuardError('BAD_FILE_TYPE', refused, 415); }
  const ext = extOfName(name);
  try {
    if (ZIP_KIND[ext]) {
      if (!isZipBytes(b)) throw typeFail(name, ext, 'ZIP 묶음이 아님', b);
      return { ext, ...(await inspectZip(b, name, ext, limits)) };
    }
    if (ext === '.hwp') {
      if (isOleBytes(b)) { otherOle(b, name, ext); return { ext, form: 'ole' }; }
      if (isZipBytes(b)) return { ext, ...(await inspectZip(b, name, ext, limits)) };   // HWPX 를 .hwp 이름으로 둔 것
      throw typeFail(name, ext, '한/글 5 문서(OLE)가 아님', b);
    }
    if (ext === '.ppt') { if (isOleBytes(b)) { otherOle(b, name, ext); return { ext, form: 'ole' }; } throw typeFail(name, ext, 'OLE 문서가 아님', b); }
    if (ext === '.doc' || ext === '.xls') {
      // 웹에서 받는 .doc·.xls 는 RTF·HTML 표를 그 이름으로 내보낸 것이 흔하다(공공 누리집의 '엑셀 받기') — 글 꼴은 받는다
      if (isOleBytes(b)) { otherOle(b, name, ext); return { ext, form: 'ole' }; }
      if (ext === '.doc' && isRtf(b)) return { ext, form: 'rtf' };
      if (isText(b) && !isZipBytes(b)) return { ext, form: 'text' };
      throw typeFail(name, ext, 'OLE 문서도 글도 아님', b);
    }
    if (ext === '.pdf') { if (isPdf(b)) return { ext, form: 'pdf' }; throw typeFail(name, ext, '%PDF 머리가 없음', b); }
    if (IMAGE[ext]) { if (IMAGE[ext](b)) return { ext, form: 'image' }; throw typeFail(name, ext, '그림 머리가 맞지 않음', b); }
    if (ext === '.svg') { if (isText(b) && /<svg[\s>]/i.test(b.toString('utf8', 0, Math.min(b.length, 65536)))) return { ext, form: 'text' }; throw typeFail(name, ext, '<svg 요소가 없음', b); }
    if (TEXT_EXT.has(ext) || !names) { if (isText(b)) return { ext, form: 'text' }; throw typeFail(name, ext || '글', '글이 아닌 바이트(NUL)가 있음', b); }
    return { ext, form: 'other' };
  } catch (e) {
    if (e instanceof GuardError) throw e;
    throw typeFail(name, ext, `구조를 읽지 못함 — ${String(e?.message || e).slice(0, 60)}`);   // 범위 밖 읽기 등 — 깨진 파일
  }
}

/** 받은 뒤에도 dir 의 디스크에 minFree 이상 남는가(Node 가 statfs 를 모르면 넘어간다) */
export function checkDiskRoom(dir, need, minFree = MIN_FREE_BYTES) {
  let free;
  try { const s = fs.statfsSync(dir); free = Number(s.bavail) * Number(s.bsize); } catch { return; }
  if (free - need < minFree) throw new GuardError('NO_SPACE', `서버 저장 공간이 모자라 파일을 받지 않습니다(남은 공간 ${Math.round(free / MiB)}MB) — 관리자에게 알려 주세요`, 507);
}
