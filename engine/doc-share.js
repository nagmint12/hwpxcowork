// [hwpx-cowork] 2026-12-21 E-perf C5 — 문서 사본을 구역 다시 읽기 없이 만든다(= new src.constructor(cloneContainerSync(src)) 와 같은 상태).
// 예시 끼우기(insert_document — engine/page-layout.js) 반영 하나가 기관 서식 예시(30쪽 시행지침 — 머리 280만 자·본문 560만 자)의 사본을 fill 의 op 사본·조각 사본으로
// 둘 떠서 사본마다 머리·구역 글을 다시 풀고(TextDecoder) 처음부터 다시 읽었다 — 반영 하나 0.8~1초의 43%(Section.load 반영당 9.5번, P-time 측정 C5).
// 사본의 묶음(cloneContainerSync — 머리·구역 파일은 지금 글로)은 그대로 만들고, 머리는 같은 글로, 구역은 읽은 상태를 함께 쓴다(engine/section.js Section.shared —
// 함께 쓰는 동안 부분 다시 읽기는 뒤쪽 기록을 사본으로 옮긴다). 만든 뒤 할 일(변경 표식 펼치기·잃은 시작 표식 되살리기)은 생성자와 같이 한다.
// 새로 읽은 것과 같은 상태라고 말할 수 없으면 예전 길(생성자): 구역 이름 목록이 묶음 목록과 다름 · 읽지 않은 구역 · 글을 UTF-8 로 썼다 읽으면 달라지는 글
// (짝 없는 서로게이트 · 맨 앞 BOM — 생성자는 묶음 바이트를 TextDecoder 로 다시 읽는다). 끄기 HWPX_DOC_SHARE=0
import { HwpxContainer } from './container.js';
import { DOC_READ_LIMITS } from './zip-sync.js';
import { Header } from './header.js';
import { Section } from './section.js';

const OFF = typeof process !== 'undefined' && process.env?.HWPX_DOC_SHARE === '0';
/** 셈(측정·시험): shared = 함께 쓴 사본, fresh = 예전 길로 읽은 사본(까닭별 why) */
export const docShareStats = { shared: 0, fresh: 0, why: {} };

// TextEncoder → TextDecoder 를 거쳐도 같은 글인가(짝 없는 서로게이트는 U+FFFD 로, 맨 앞 BOM 은 빠진다)
const roundTrips = (s) => typeof s === 'string' && s.charCodeAt(0) !== 0xFEFF && (typeof s.isWellFormed !== 'function' || s.isWellFormed());

// [hwpx-cowork] 2026-12-21 E-perf C5·C6 — 큰 글(머리·예시 본문 — 256K 자 넘게)의 UTF-8 바이트를 같은 글이면 한 벌로(사본마다 280만·560만 자를 다시 인코딩하고
// 그 바이트를 사본마다 따로 들던 것 — 반영 하나에 사본 둘, 기억 덩이마다 머리 2.8MB). 묶음 파일 바이트는 아무 길도 제자리에서 고치지 않는다(바꿀 때는 setText 가 새 배열 —
// 그림 바이트는 cloneContainerSync 도 이미 함께 쓴다). 열쇠 = 글 자체(같은 글 객체면 바로, 길이가 같은 다른 글이면 내용을 견준다), 6벌·128MB 까지
const BIG_TEXT = 256 << 10;
const encoder = new TextEncoder();
const texts = new Map(); let textBytes = 0;
export const textShareStats = { hits: 0, misses: 0 };
function encodeShared(str) {
  if (str.length < BIG_TEXT) return { bytes: encoder.encode(str), ok: null };
  const hit = texts.get(str);
  if (hit) { texts.delete(str); texts.set(str, hit); textShareStats.hits++; return hit; }
  textShareStats.misses++;
  const e = { bytes: encoder.encode(str), ok: roundTrips(str) };
  texts.set(str, e); textBytes += e.bytes.byteLength;
  for (const [k, v] of texts) { if (texts.size <= 6 && textBytes <= 128 << 20) break; texts.delete(k); textBytes -= v.bytes.byteLength; }
  return e;
}
/** cloneContainerSync(doc) 와 같은 컨테이너(머리·구역 파일 = 지금 글의 UTF-8) — 큰 글의 바이트는 같은 글끼리 한 벌. 돌려주는 ok = 글이 모두 UTF-8 왕복이 되는가(모르면 null) */
export function cloneContainerShared(doc) {
  const files = new Map(doc.container.files); let ok = true;
  const put = (name, str) => { const e = encodeShared(str); files.set(name, e.bytes); if (ok) ok = e.ok ?? roundTrips(str); };
  put('Contents/header.xml', doc.header.xml);
  doc.sections.forEach((s, i) => put(doc.sectionNames[i], s.xml));
  return { container: new HwpxContainer(files, [...doc.container.order]), ok };
}

/**
 * [hwpx-cowork] 2026-12-21 E-perf C6 — readZipSync(writeZipSync(container), DOC_READ_LIMITS)(무압축 ZIP 왕복 — 조각 바이트를 다시 여는 길)와 같은 컨테이너를
 * ZIP 바이트 없이 만들 준비. 돌려주는 것: names(ZIP 차례 = 다시 연 컨테이너의 order) · files(그 이름의 바이트 — 사본 없이 함께 씀) · byteLength(그 ZIP 의 바이트 수 —
 * writeZipSync 의 머리 30 + 중앙 목록 46 + 끝 22 바이트 셈) · make()(새 컨테이너). 왕복이 같다고 말할 수 없으면 null — 바이트가 Uint8Array 가 아님 · 같은 이름 둘 ·
 * 폴더 이름('/' 끝 — readZipSync 가 건너뜀) · UTF-8 로 썼다 읽으면 달라지는 이름 · 자료 수 65535 넘음(끝 목록 16비트) · 열기 한도(DOC_READ_LIMITS)를 넘음(다시 열면 던진다)
 */
export function zipImage(container) {
  const names = ['mimetype', ...container.order.filter((n) => n !== 'mimetype')].filter((n) => container.files.get(n) != null);
  if (names.length > 65535 || names.length > DOC_READ_LIMITS.files) return null;
  const files = new Map(); let len = 22, total = 0;
  for (const n of names) {
    const b = container.files.get(n);
    if (!(b instanceof Uint8Array) || files.has(n) || n.endsWith('/') || !roundTrips(n)) return null;
    const size = b.byteLength;
    if (size > DOC_READ_LIMITS.entry || size > DOC_READ_LIMITS.total - total) return null;
    total += size;
    const nl = Buffer.byteLength(n, 'utf8'); if (nl > 65535) return null;
    len += 30 + nl + size + 46 + nl;
    files.set(n, b);
  }
  return { names, files, byteLength: len, make: () => new HwpxContainer(new Map(files), names.slice()) };
}

/** src 의 사본(새 문서 객체) — 결과는 new src.constructor(cloneContainerSync(src)) 와 같다 */
export function shareDocSync(src) {
  const { container, ok } = cloneContainerShared(src);
  const why = OFF ? 'off' : (sharedWhyNot(src, container) ?? (ok ? null : 'text'));
  if (why) { docShareStats.fresh++; docShareStats.why[why] = (docShareStats.why[why] || 0) + 1; return new src.constructor(container); }
  const doc = Object.create(Object.getPrototypeOf(src));
  doc.container = container;
  doc.header = new Header(container.files.has('Contents/header.xml') ? src.header.xml : '');
  doc.sectionNames = container.sectionNames();
  doc.sections = src.sections.map((s) => Section.shared(s));
  doc.normalized = doc._normalizeChanges();
  doc.repaired = doc._repairLostBegins();
  docShareStats.shared++;
  return doc;
}

function sharedWhyNot(src, container) {
  if (!src?.header || !Array.isArray(src.sections) || !Array.isArray(src.sectionNames) || typeof src._normalizeChanges !== 'function') return 'shape';
  const names = container.sectionNames();
  if (names.length !== src.sections.length || names.some((n, i) => n !== src.sectionNames[i])) return 'names';
  for (const [i, s] of src.sections.entries()) {
    if (!(s instanceof Section) || s.index !== i || !Array.isArray(s.tokens) || !Array.isArray(s.paras) || !Array.isArray(s.bodyParas) || !s._shape) return 'unread';
  }
  return null;   // 글의 UTF-8 왕복은 cloneContainerShared 의 ok(큰 글은 인코딩할 때 한 번 본 값)
}
