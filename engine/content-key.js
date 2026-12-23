// [hwpx-cowork] 2026-12-11 문서 내용 열쇠와 '같은 원본이면 같은 결과' 기억(사용자 지시 — 제안 만들기 1초 안, 보이지 않는 되풀이 없애기).
// 30쪽 공고문을 한 호출로 쓴 dry_run 에서 같은 예시(skill 묶음 agency/example.hwpx)의 같은 범위 조각·같은 본보기 표를 영수증 미리 보기·제안 만들기 검사·반영 흉내에서
// 세 번 처음부터 만들었다(조각마다 예시 전체 사본 읽기, 표마다 예시 전체를 저장했다 다시 읽기). 그 결과는 원본 내용과 op 값만으로 정해지므로
// 내용 열쇠(머리·구역 글·묶음 자료 바이트의 sha256)와 op 값이 같으면 앞서 만든 것을 다시 쓴다.
// 열쇠는 문서 객체마다 한 번 센다(머리·구역 글·자료 목록이 그대로인 동안 — 바뀌면 다시 센다). 기억은 갯수·글자 수 한도 안(오래된 것부터 버림).
// 끄기 HWPX_CONTENT_MEMO=0(예전처럼 늘 새로 — 결과 대조용)
import { createHash } from 'node:crypto';

export const CONTENT_MEMO_OFF = typeof process !== 'undefined' && process.env?.HWPX_CONTENT_MEMO === '0';
const keys = new WeakMap();
const stats = { keys: 0, keyHits: 0 };

/** 문서 객체의 내용 열쇠(sha256 hex) — 머리 글·구역 글(이름과 함께)·그 밖의 묶음 자료(차례·이름·바이트). 꼴을 모르는 객체는 null */
export function docContentKey(doc) {
  if (CONTENT_MEMO_OFF) return null;
  const c = doc?.container;
  if (!doc?.header || typeof doc.header.xml !== 'string' || !Array.isArray(doc.sections) || !(c?.files instanceof Map) || !Array.isArray(c.order)) return null;
  const header = doc.header.xml; const sections = doc.sections.map((s) => s?.xml);
  if (sections.some((x) => typeof x !== 'string')) return null;
  const m = keys.get(doc);
  if (m && m.header === header && m.container === c && m.files === c.files && m.revision === c.revision && m.order === c.order.length
    && m.sections.length === sections.length && m.sections.every((x, i) => x === sections[i])) { stats.keyHits++; return m.key; }
  const names = Array.isArray(doc.sectionNames) ? doc.sectionNames : [];
  const h = createHash('sha256');
  h.update(`hwpx-content-1\0${doc.constructor?.name || ''}\0header ${header.length}\0`).update(header);
  sections.forEach((x, i) => h.update(`\0section ${names[i] ?? i} ${x.length}\0`).update(x));
  // 머리·구역 파일은 위의 지금 글로 센다(묶음 안 옛 글은 저장할 때 지금 글로 바뀐다 — cloneContainerSync 와 같은 셈)
  const own = new Set(['Contents/header.xml', ...names]);
  const listed = new Set(c.order);
  for (const name of [...c.order, ...[...c.files.keys()].filter((n) => !listed.has(n))]) {
    const b = c.files.get(name);
    h.update(`\0file ${listed.has(name) ? 'o' : 'x'} ${name} `);
    if (own.has(name)) h.update('current'); else if (b == null) h.update('none'); else h.update(`${b.length}\0`).update(b);
  }
  const key = h.digest('hex');
  keys.set(doc, { header, container: c, files: c.files, revision: c.revision, order: c.order.length, sections, key });
  stats.keys++;
  return key;
}

/**
 * 갯수·글자 수 한도가 있는 기억(가장 오래 쓰지 않은 것부터 버림) — get/set, 셈은 stats().
 * idleMs(12-22): 그동안 쓰지 않으면 모두 비운다 — 글을 쓰는 몇 분에만 쓸모가 있는데 서버가 한가한 내내 큰 문서 사본을 붙잡아, 메모리 정리가 한 번에 몇 초씩 걸렸다
 */
export class BoundedMemo {
  constructor(name, { entries = 128, chars = 48 << 20, idleMs = 0 } = {}) {
    this.name = name; this.limits = { entries, chars, ...(idleMs ? { idleMs } : {}) }; this.map = new Map(); this.chars = 0;
    this.counts = { hits: 0, misses: 0, evicted: 0, ...(idleMs ? { idle: 0 } : {}) }; this.usedAt = 0; this.timer = null;
    MEMOS.add(this);
  }
  _touch() { if (!this.limits.idleMs) return; this.usedAt = Date.now(); if (!this.timer) this._arm(this.limits.idleMs); }
  _arm(ms) {
    this.timer = setTimeout(() => {
      this.timer = null; if (!this.map.size) return;
      const left = this.usedAt + this.limits.idleMs - Date.now(); if (left > 0) { this._arm(left); return; }
      this.counts.idle += this.map.size; this.map.clear(); this.chars = 0;
    }, ms);
    this.timer.unref?.();
  }
  get(key) {
    if (CONTENT_MEMO_OFF || key == null) return undefined;
    this._touch();
    const hit = this.map.get(key);
    if (hit === undefined) { this.counts.misses++; return undefined; }
    this.map.delete(key); this.map.set(key, hit); this.counts.hits++;
    return hit.value;
  }
  set(key, value, chars = 0) {
    if (CONTENT_MEMO_OFF || key == null) return value;
    this._touch();
    const old = this.map.get(key); if (old) { this.map.delete(key); this.chars -= old.chars; }
    this.map.set(key, { value, chars }); this.chars += chars;
    while (this.map.size > this.limits.entries || (this.chars > this.limits.chars && this.map.size > 1)) {
      const [k, v] = this.map.entries().next().value; this.map.delete(k); this.chars -= v.chars; this.counts.evicted++;
    }
    return value;
  }
  clear() { this.map.clear(); this.chars = 0; for (const k of Object.keys(this.counts)) this.counts[k] = 0; }
  stats() { return { ...this.counts, entries: this.map.size, chars: this.chars, limits: this.limits }; }
}
const MEMOS = new Set();

/** 내용 기억들의 셈(관리자 상태·ai-debug 기록) */
export function contentMemoStats() {
  const out = { off: CONTENT_MEMO_OFF, keys: stats.keys, keyHits: stats.keyHits };
  for (const m of MEMOS) out[m.name] = m.stats();
  return out;
}
/** 시험용 — 내용 기억을 모두 비운다 */
export function clearContentMemos() { for (const m of MEMOS) m.clear(); stats.keys = 0; stats.keyHits = 0; }
