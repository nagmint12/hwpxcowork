// [hwpx-cowork] 2026-12-11 마스터 캐시(사용자 지시 — 제안 만들기 1초 안, 관리자·개발자에게 보이지 않던 되풀이 없애기).
// 기관 서식 skill 묶음(.skill 첨부)의 예시·뼈대와 표준서식 틀은 바뀌지 않는 원본인데, 쪽 구성 op 를 해 볼 때마다(영수증 미리 보기·제안 만들기 검사·
// 반영 흉내 — 30쪽 공고문 dry_run 한 번에 21번) 묶음 ZIP 을 통째로 풀고(skillResourceSync) 예시 HWPX 를 다시 읽었다(예시 하나 25ms 남짓).
// 여기서는 그것을 묶음 sha256·자료 경로·뼈대 이름으로 한 번 읽어 메모리에 둔다.
//  - 자료(resource): skillResourceSync 결과(자료 바이트·자리 목록·역할 스타일) — 묶음 바이트의 sha256 이 열쇠(묶음이 바뀌면 열쇠가 바뀐다)
//  - 문서(doc): 처음 연 자료 목록(pristine — 손대지 않음)과 읽기 전용 마스터 HwpxDoc 하나
//      · readOnly(엔진이 읽기만 하는 쓰임 — 스타일 들여오기·범위 떼기·표 본보기·쪽 설정 원본, engine/page-layout.js sourceOf) = 마스터를 함께 쓴다
//      · 그 밖(고치는 쓰임 — 뼈대 채우기·통째 넣기) = 처음 자료 목록에서 새로 세운 사본(예전처럼 새로 읽은 것과 같은 내용 — 묶음 풀기는 건너뜀)
//    마스터가 바뀌었으면(엔진이 읽기만 한다는 약속을 어김) 쓰기 전에 알아채 버리고 새로 세운다(stats.mutated — 0 이어야 한다).
//  - 한도: 자료·문서 갯수와 바이트 합(둘을 통틀어 오래 쓰지 않은 것부터 버림). 셈은 stats() — 관리자 상태(GET /api/admin/perf-cache).
//  - 미리 데움: 서버 시작 = 표준서식, skill 지정·요청 맡기·skill 저장 = 그 skill 의 예시·뼈대(warmBundle — 서식 들이기 원본 셈까지).
// 끄기 HWPX_MASTER_CACHE=0(예전처럼 부를 때마다 풀고 읽기 — 결과 대조용)
import crypto from 'node:crypto';
import { HwpxContainer } from '../engine/container.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { readZipSync } from '../engine/zip-sync.js';
import { warmFormatSource } from '../engine/formatting.js';
import { docContentKey } from '../engine/content-key.js';
import { SKILL_ARCHIVE_LIMITS } from './skill-archive.js';

export const MASTER_CACHE_OFF = process.env.HWPX_MASTER_CACHE === '0';
const DEFAULT_LIMITS = Object.freeze({ resources: 48, docs: 32, bytes: 192 << 20 });
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

export class MasterDocs {
  constructor({ HwpxDoc, limits = {} } = {}) {
    this.HwpxDoc = HwpxDoc;
    this.limits = { ...DEFAULT_LIMITS, ...limits };
    this.resources = new Map();   // 열쇠 → { value, bytes }
    this.docs = new Map();        // 열쇠 → { pristine: {files, order}, master, stamp, decorate, bytes }
    this.bytes = 0;
    this.clock = 0;               // 쓴 차례 — 자료와 문서를 한 줄로 세워 오래 쓰지 않은 것부터 버린다(_use)
    this.counts = { resourceHits: 0, resourceMisses: 0, zipHits: 0, zipMisses: 0, sharedHits: 0, sharedMisses: 0, copies: 0, opened: 0, mutated: 0, evicted: 0, warmed: 0 };
    this.recent = new Map();      // 열쇠 → 이번에 연 횟수(시험·디버그 — 같은 원본을 몇 번 새로 읽었는가)
  }

  /** 묶음 바이트의 열쇠(sha256) — 같은 Buffer 를 되풀이해 셈하지 않게 객체마다 기억 */
  bundleKey(bytes) {
    this._keys ??= new WeakMap();
    if (bytes && typeof bytes === 'object') { const k = this._keys.get(bytes); if (k && k.length === bytes.length) return k.key; }
    const key = sha(bytes);
    if (bytes && typeof bytes === 'object') this._keys.set(bytes, { key, length: bytes.length });
    return key;
  }

  /** skill 묶음 자료(read = skillResourceSync) — 같은 묶음·자료·뼈대 이름이면 앞서 푼 결과 */
  resource(bundle, resource, skeletonName, read) {
    if (MASTER_CACHE_OFF) return read();
    const key = `${this.bundleKey(bundle)}|${resource}|${skeletonName ?? ''}`;
    const hit = this.resources.get(key);
    if (hit) { this._use(this.resources, key, hit); this.counts.resourceHits++; return hit.value; }
    this.counts.resourceMisses++;
    const value = read();   // 오류는 기억하지 않는다(늘 새로 해서 같은 오류)
    const bytes = value?.bytes?.length || 0;
    this._use(this.resources, key, { value, bytes }); this.bytes += bytes; this._trim();
    return value;
  }

  /**
   * 풀어 둔 skill 묶음(readZipSync 결과 — 자료 목록은 읽기만 한다). 자료 열쇠마다 묶음 전체(예시 HWPX 수 MB)를 다시 풀던 것.
   * 오류는 기억하지 않는다(부른 쪽이 같은 글로 감싼다). 묶음은 자료 목록과 같은 한도(오래 쓰지 않은 것부터)
   */
  bundleZip(bundle, limits) {
    if (MASTER_CACHE_OFF) return readZipSync(bundle, limits);
    const key = `zip|${this.bundleKey(bundle)}`;
    const hit = this.resources.get(key);
    if (hit) { this._use(this.resources, key, hit); this.counts.zipHits++; return hit.value; }
    this.counts.zipMisses++;
    const value = readZipSync(bundle, limits);
    let bytes = 0; for (const b of value.files.values()) bytes += b?.length || 0;
    this._use(this.resources, key, { value, bytes }); this.bytes += bytes; this._trim();
    return value;
  }

  /**
   * 문서 바이트 → 문서. key = 열쇠(없으면 바이트 sha256), decorate(doc) = 문서에 붙일 값(자리 목록 등 — 마스터·사본 모두).
   * readOnly = 함께 쓰는 마스터(고치지 않는 쓰임만), 아니면 새 사본
   */
  doc(bytes, { key = null, readOnly = false, decorate = null } = {}) {
    if (MASTER_CACHE_OFF) { const d = new this.HwpxDoc(containerFromBytesSync(bytes)); decorate?.(d); this._opened(key || 'off'); return d; }
    const k = key || `doc|${sha(bytes)}`;
    let e = this.docs.get(k);
    if (e) this._use(this.docs, k, e);
    else {
      const c = containerFromBytesSync(bytes);
      e = { pristine: { files: c.files, order: c.order }, master: null, stamp: null, decorate, bytes: bytes.length };
      this._use(this.docs, k, e); this.bytes += e.bytes; this._trim();
    }
    if (!readOnly) { this.counts.copies++; return this._fresh(e, k); }
    if (e.master && !this._unchanged(e)) { this.counts.mutated++; e.master = null; }
    if (e.master) { this.counts.sharedHits++; return e.master; }
    this.counts.sharedMisses++;
    e.master = this._fresh(e, k); e.stamp = this._stampOf(e.master);
    return e.master;
  }

  /** 처음 자료 목록에서 새 문서(새로 읽은 것과 같은 내용 — 자료 바이트는 고치지 않으므로 함께 쓴다) */
  _fresh(e, k) {
    const d = new this.HwpxDoc(new HwpxContainer(new Map(e.pristine.files), [...e.pristine.order]));
    e.decorate?.(d); this._opened(k);
    return d;
  }
  _opened(k) { this.counts.opened++; this.recent.set(k, (this.recent.get(k) || 0) + 1); if (this.recent.size > 256) this.recent.delete(this.recent.keys().next().value); }
  _stampOf(d) { return { header: d.header, headerXml: d.header.xml, sections: [...d.sections], xml: d.sections.map((s) => s.xml), container: d.container, files: d.container.files, revision: d.container.revision, names: [...d.sectionNames] }; }
  /** 마스터가 처음 세운 그대로인가(글은 같은 문자열 객체 — 견주기가 싸다) */
  _unchanged(e) {
    const d = e.master; const s = e.stamp;
    return d.header === s.header && d.header.xml === s.headerXml && d.container === s.container && d.container.files === s.files && d.container.revision === s.revision
      && d.sections.length === s.sections.length && d.sections.every((x, i) => x === s.sections[i] && x.xml === s.xml[i])
      && d.sectionNames.length === s.names.length && d.sectionNames.every((n, i) => n === s.names[i]);
  }

  /**
   * 미리 데움: skill 묶음의 예시(agency/example*.hwpx)·뼈대(agency/skeletons/*.hwpx)를 마스터로 세우고 서식 들이기 원본 셈(뜻 꼴)·내용 열쇠까지 해 둔다.
   * open(resource, skeletonName) = 그 자료의 문서를 여는 함수(서버 _layoutDocument 와 같은 길 — 같은 열쇠). → 데운 문서 수
   */
  warmBundle(bundle, open) {
    if (MASTER_CACHE_OFF || !bundle?.length) return 0;
    // 같은 묶음을 이미 데웠고 그 문서가 아직 있으면 다시 하지 않는다(요청마다 맡을 때 부른다 — 묶음 목록 풀기도 아낀다)
    const bk = this.bundleKey(bundle);
    this.warmedBundles ??= new Map();
    const done = this.warmedBundles.get(bk);
    if (done && done.every((k) => this.docs.get(k)?.master)) return 0;
    let names;
    if (bundle.length > 16 * 1048576) return 0;   // 묶음 한도는 skillResourceSync 와 같게(쓸 때 그쪽이 같은 오류를 낸다)
    try { names = [...this.bundleZip(bundle, SKILL_ARCHIVE_LIMITS).files.keys()]; } catch { return 0; }
    const main = names.find((n) => /(^|\/)SKILL\.md$/i.test(n)); if (!main) return 0;
    const root = main.slice(0, main.lastIndexOf('/') + 1);
    let n = 0; const keys = [];
    for (const name of names) {
      if (!name.startsWith(root)) continue;
      const resource = name.slice(root.length);
      if (!/^agency\/example(-\d+)?\.hwpx$/.test(resource)) continue;   // 뼈대는 넣을 때마다 고치는 사본이라 열 때 데운다(뼈대 이름이 있어야 연다)
      try { const d = open(resource); if (d) { warmFormatSource(d); docContentKey(d); n += 1; keys.push(`skill|${bk}|${resource}|`); } } catch { /* 데우기 실패는 넘긴다 — 쓸 때 같은 오류 */ }
    }
    this.warmedBundles.delete(bk); this.warmedBundles.set(bk, keys);
    if (this.warmedBundles.size > this.limits.docs) this.warmedBundles.delete(this.warmedBundles.keys().next().value);
    this.counts.warmed += n;
    return n;
  }

  /** 방금 쓴 것으로(그 목록의 맨 뒤 + 차례 번호) */
  _use(list, k, e) { list.delete(k); e.at = ++this.clock; list.set(k, e); }

  _trim() {
    const oldest = (list) => list.entries().next().value;   // 그 목록에서 가장 오래 쓰지 않은 것 [열쇠, 값]
    const evict = (list) => { const [k, v] = oldest(list); list.delete(k); this.bytes -= v.bytes; this.counts.evicted++; };
    while (this.docs.size > this.limits.docs) evict(this.docs);
    while (this.resources.size > this.limits.resources) evict(this.resources);
    // [hwpx-cowork] 2026-12-22 바이트 합이 넘치면 자료·문서를 통틀어 가장 오래 쓰지 않은 것부터 — 방금 넣은 하나는 남긴다.
    // (문서부터 버리던 것: 풀어 둔 묶음이 한도를 채운 뒤로는 방금 연 예시까지 버려, 재시작할 때까지 부를 때마다 예시를 새로 읽었다 — 운영에서 한 요청이 457번)
    while (this.bytes > this.limits.bytes && this.docs.size + this.resources.size > 1) evict((oldest(this.docs)?.[1].at ?? Infinity) < (oldest(this.resources)?.[1].at ?? Infinity) ? this.docs : this.resources);
  }

  stats() {
    // opens = 열쇠(종류|묶음 sha256|자료|뼈대 이름)마다 문서를 세운 수(최근 256 열쇠 — 같은 원본을 되풀이해 읽는지 보는 데)
    return { off: MASTER_CACHE_OFF, ...this.counts, resources: this.resources.size, docs: this.docs.size, masters: [...this.docs.values()].filter((e) => e.master).length, bytes: this.bytes, limits: this.limits,
      opens: Object.fromEntries(this.recent) };
  }
  /** 시험용 — 같은 원본을 연 횟수 기록을 비운다 */
  resetRecent() { this.recent.clear(); }
}
