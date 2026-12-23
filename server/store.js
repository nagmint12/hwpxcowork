// 문서 저장소: data/docs/<id>/{current.hwpx, meta.json, versions/<n>.hwpx, drafts/c<cid>.hwpx}
// 파일은 원자적으로 쓴다: 같은 폴더의 임시 파일(<file>.tmp-<pid>-<n>)에 다 쓰고 renameSync 로 바꿔 끼운다
// (쓰다가 멈춰도 반쯤 쓴 meta.json·HWPX 가 남지 않는다).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { threadId } from 'node:worker_threads';
import { HwpxDoc } from '../engine/doc.js';
import { removeFile, removeTree } from './fs-safe.js';

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;            // 문서 id(만들 때: base36 시각 + hex) — 경로 조작 막기
const isPosInt = (n) => /^[1-9]\d{0,8}$/.test(String(n));   // 버전·변경 요청 번호: 양의 정수만
/** 문서마다 남기는 제안 되돌리기용 사본 수(writeUndo) */
const UNDO_KEEP = 20;
/** [hwpx-cowork] 2026-12-10 서식 묶음 되돌리기 사본(writeBundleUndo): 문서마다 최근 묶음 수·합 바이트 상한, 열쇠 꼴 */
const BUNDLE_UNDO_KEEP = 3;
const BUNDLE_UNDO_BYTES = 64 * 1024 * 1024;
const BUNDLE_KEY_RE = /^[A-Za-z0-9]{1,40}$/;
const TMP_RE = /\.tmp-\d+-\d+$/;
let tmpSeq = threadId * 1e9;   // [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js) — 메인과 작업자는 프로세스 번호가 같다: 임시 파일 이름이 겹치지 않게
// 기록 파일 정리(V4 §2.6 — v0.4.x 에서 줄임: 실시간 문서는 밀어 넣기마다 기록 파일이 하나씩 생긴다).
// 최근 기록: 언제나 마지막 RECENT_MIN 개 + 지난 RECENT_MS 안의 기록은 VERSIONS_MAX 개까지(여럿이 한창 고칠 때 — 연결이 잠깐 끊긴 창의
// 기준 기록을 예전처럼 200개까지 지킨다). 그보다 오래된 것은 사람용 버전·기록 1 과 묶음마다 마지막 기록(되짚을 자리)만 — 묶음은
// 하루 안 10분, 7일 안 1시간, 그보다 오래되면 하루(UTC). 그런 옛 기록은 CHECKPOINTS_MAX 개까지
export const VERSIONS_MAX = 200;
export const RECENT_MIN = 30;
export const RECENT_MS = 10 * 60 * 1000;
export const CHECKPOINT_MS = 10 * 60 * 1000;
export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
export const CHECKPOINTS_MAX = 400;

/** 나이(ms)에 따른 묶음 크기: 하루 안 10분, 7일 안 1시간, 그 밖 하루 — 큰 묶음이 작은 묶음을 품는다(묶음 끝 기록은 더 큰 묶음에서도 끝 후보) */
export function checkpointSpan(age) { return age < DAY_MS ? CHECKPOINT_MS : age < 7 * DAY_MS ? HOUR_MS : DAY_MS; }

/**
 * 기록 목록 자르기(V4 §2.6): 최근 기록(마지막 RECENT_MIN 개, 지난 RECENT_MS 안이면 VERSIONS_MAX 개까지)은 그대로, 그보다 오래된 것은
 * 사람용 버전(v)·기록 1·묶음(checkpointSpan — 나이에 따라 10분·1시간·하루)마다 마지막 기록만. 남긴 옛 기록(사람용 버전·기록 1 빼고)이
 * CHECKPOINTS_MAX 개를 넘으면 오래된 것부터 버린다. 목록을 제자리에서 고친다. now = 지금 시각(ms, 시험용)
 */
export function trimVersions(meta, now = Date.now()) {
  const list = Array.isArray(meta.versions) ? meta.versions : [];
  if (list.length <= RECENT_MIN) return;
  const atOf = (x) => Date.parse(x?.at) || 0;
  let keepRecent = RECENT_MIN;
  while (keepRecent < VERSIONS_MAX && keepRecent < list.length && atOf(list[list.length - keepRecent - 1]) >= now - RECENT_MS) keepRecent++;
  if (list.length <= keepRecent) return;
  const recent = list.slice(-keepRecent); const old = list.slice(0, list.length - keepRecent);
  const pinned = (x) => x.v != null || x.n === 1;
  // x 가 제 묶음(나이로 정한 크기)의 마지막 기록인가 — 다음 기록이 같은 묶음이면 버린다
  const lastOfBucket = (x, next) => { const span = checkpointSpan(now - atOf(x)); return Math.floor(atOf(x) / span) !== Math.floor(atOf(next) / span); };
  let keep = old.filter((x, i) => pinned(x) || lastOfBucket(x, i + 1 < old.length ? old[i + 1] : recent[0]));
  const loose = keep.filter((x) => !pinned(x));
  if (loose.length > CHECKPOINTS_MAX) { const drop = new Set(loose.slice(0, loose.length - CHECKPOINTS_MAX)); keep = keep.filter((x) => !drop.has(x)); }
  list.splice(0, list.length, ...keep, ...recent);
}

// 읽기 전용 meta 사본(peekMeta — 2026-11-24 문서 열기 속도). 끄기 HWPX_META_CACHE=0(매번 새로 읽는다), 상한 HWPX_META_CACHE_MB(기본 128 — meta.json 크기 합. 읽어 둔 객체는 그 두 배쯤의 메모리를 쓴다)
const META_CACHE_ON = process.env.HWPX_META_CACHE !== '0';
const META_CACHE_MAX = Math.max(8, Number(process.env.HWPX_META_CACHE_MB) || 128) * 1024 * 1024;

// 메모리 문서 캐시(id -> { version, doc }). 지우면(반쯤 고친 문서를 버릴 때 등 — cache.delete) 그 문서를 읽고 있던 작업도 캐시에 넣지 않는다(Store.doc)
// [hwpx-cowork] 2026-12-18 한도(사용자 지시 '문서 캐시 한도 근본 고침') — 예전에는 한도가 없어 한 번 연 문서(HwpxDoc)를 재시작까지 들고 있었고, 큰 문서를
// 많이 연 날 운영 서버가 힙 부족(4GB)으로 죽었다(docs/CLAUDE_HISTORY.md#r20261218-heap-8g). 이제 최근 쓴 차례(Map 차례 = get·set 이 뒤로 옮김)로
// ① 어림 크기 합 ② 문서 수 ③ 쉰 시간 한도를 넘으면 오래 쓰지 않은 문서부터 비운다. 비운 문서는 다음 요청 때 다시 읽는다(Store.doc — 같은 기록이라 내용 같음).
// 경계: 그 문서의 작업 큐가 돌거나(withDoc — 트랜잭션이 같은 객체를 다시 부를 수 있다) 읽는 중(_loading)이면 비우지 않는다(isBusy).
// 비우기는 cache.delete 와 달리 _onDelete 를 부르지 않는다(읽는 중인 것은 애초에 건너뛴다).
// 어림 크기 = 압축 푼 파일 바이트 × 1.5 + 구역·머리 XML 글자 수 × 12 (샘플 HWPX 56개 실측 합 1,035MB ↔ 어림 990MB — artifacts/doc-cache-limit-20261218/README.md).
// 한도: config.server.docCacheMb·docCacheDocs·docCacheIdleMin 또는 HWPX_DOC_CACHE_MB·HWPX_DOC_CACHE_DOCS·HWPX_DOC_CACHE_IDLE_MIN(0 = 그 한도 끔). 끄기 HWPX_DOC_CACHE_LIMIT=0.
export const DOC_CACHE_DEFAULTS = { mb: 2048, docs: 64, idleMin: 30 };
const MB = 1024 * 1024;
export function docWeight(doc) {
  let bytes = 0, chars = 0;
  try { for (const v of doc?.container?.files?.values?.() || []) bytes += v?.byteLength || v?.length || 0; } catch { /* 어림 */ }
  try { for (const s of doc?.sections || []) chars += s?.xml?.length || 0; } catch { /* 어림 */ }
  chars += doc?.header?.xml?.length || 0;
  return Math.round(bytes * 1.5 + chars * 12);
}
function limitNumber(env, conf, fallback) {
  const raw = env != null && env !== '' ? Number(env) : conf != null ? Number(conf) : fallback;
  return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
}
class DocCache extends Map {
  constructor(onDelete, isBusy = () => false) {
    super(); this._onDelete = onDelete; this._isBusy = isBusy;
    this._weights = new Map(); this._used = new Map(); this.weight = 0;
    this.counts = { evicted: 0, evictedIdle: 0, skippedBusy: 0 };
    this.configure();
  }
  /** 한도 정하기(서버 시작 때 config.server 로 — 없으면 환경 변수·기본값) */
  configure(conf = {}, env = process.env) {
    this.on = env.HWPX_DOC_CACHE_LIMIT !== '0';
    this.maxBytes = limitNumber(env.HWPX_DOC_CACHE_MB, conf.docCacheMb, DOC_CACHE_DEFAULTS.mb) * MB;
    this.maxDocs = limitNumber(env.HWPX_DOC_CACHE_DOCS, conf.docCacheDocs, DOC_CACHE_DEFAULTS.docs);
    this.idleMs = limitNumber(env.HWPX_DOC_CACHE_IDLE_MIN, conf.docCacheIdleMin, DOC_CACHE_DEFAULTS.idleMin) * 60 * 1000;
    return this;
  }
  get(id) {
    const e = super.get(id);
    if (e) { super.delete(id); super.set(id, e); this._used.set(id, Date.now()); }
    return e;
  }
  set(id, entry) {
    super.delete(id); super.set(id, entry);
    const w = entry?.doc ? docWeight(entry.doc) : 0;
    this.weight += w - (this._weights.get(id) || 0); this._weights.set(id, w); this._used.set(id, Date.now());
    this.trim(id);
    return this;
  }
  delete(id) { this._onDelete(id); return this._forget(id); }
  clear() { for (const id of [...this.keys()]) this.delete(id); }
  _forget(id) {
    this.weight -= this._weights.get(id) || 0; this._weights.delete(id); this._used.delete(id);
    return super.delete(id);
  }
  /** 한도를 넘은 만큼 오래 쓰지 않은 문서부터 비운다(keep = 방금 넣은 문서 — 비우지 않음). → 비운 수 */
  trim(keep = null, now = Date.now()) {
    if (!this.on) return 0;
    let n = 0;
    for (const id of [...this.keys()]) {
      const over = (this.maxBytes > 0 && this.weight > this.maxBytes) || (this.maxDocs > 0 && this.size > this.maxDocs);
      const idle = this.idleMs > 0 && now - (this._used.get(id) || 0) > this.idleMs;
      if (!over && !idle) continue;
      if (id === keep) continue;
      if (this._isBusy(id)) { this.counts.skippedBusy++; continue; }
      this._forget(id); n++; this.counts.evicted++; if (!over) this.counts.evictedIdle++;
    }
    return n;
  }
  stats() {
    return { on: this.on, docs: this.size, bytes: this.weight, ...this.counts, limits: { bytes: this.maxBytes, docs: this.maxDocs, idleMs: this.idleMs } };
  }
}

function badArg(message) { const e = new Error(message); e.code = 'BAD_ARG'; e.status = 400; return e; }

/** Windows 에서 백신·색인기가 파일을 잠깐 잡고 있으면 rename 이 EPERM/EACCES/EBUSY 로 실패한다 → 조금 쉬었다 다시 */
function renameRetry(from, to) {
  for (let i = 0; ; i++) {
    try { fs.renameSync(from, to); return; } catch (e) {
      if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (i + 1));
    }
  }
}

/** 원자적 쓰기: 임시 파일에 쓰고(fsync) 이름을 바꿔 끼운다. 실패하면 임시 파일을 지우고 던진다 */
export function writeFileAtomic(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${++tmpSeq}`;
  try {
    const fd = fs.openSync(tmp, 'w');
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    renameRetry(tmp, file);
  } catch (e) {
    try { removeFile(tmp); } catch { /* ignore */ }
    throw e;
  }
}

export class Store {
  constructor(dataDir) {
    this.dataDir = dataDir;   // 문서함 폴더 목록(folders.json — server/library.js)도 여기
    this.dir = path.join(dataDir, 'docs');
    fs.mkdirSync(this.dir, { recursive: true });
    this._loading = new Map(); // id -> { version, promise } — 지금 읽고 있는 문서(Store.doc — 같은 문서를 한꺼번에 처음 읽는 요청이 함께 기다린다)
    this.queues = new Map(); // id -> Promise chain (문서별 직렬화)
    // id -> { version, doc } — 한도 있음(DocCache): 작업 큐가 돌거나 읽는 중인 문서는 비우지 않는다
    this.cache = new DocCache((id) => this._loading.delete(id), (id) => this.queues.has(id) || this._loading.has(id));
    // 쉰 문서 비우기(DocCache.trim — 기본 30분 쉰 문서): 5분마다, 프로세스를 붙잡지 않는다
    this._cacheSweep = setInterval(() => { try { this.cache.trim(); } catch { /* 다음에 */ } }, 5 * 60 * 1000);
    this._cacheSweep.unref?.();
    this._peek = new Map(); // id -> { file, mtimeMs, size, ino, meta } — 읽기 전용 meta 사본(peekMeta), 최근 쓴 것이 뒤
    this._peekBytes = 0;
    this._unreadable = new Map(); // id -> 까닭 — 목록을 만들 때 meta.json 을 읽지 못한 문서(_skipUnreadable 이 한 번만 알리게)
    this._sweepTmp();
  }

  /** 문서 폴더. id 는 영문·숫자·_- 만(아니면 던진다 — 호출자는 먼저 readMeta 로 확인한다) */
  _docDir(id) {
    if (!ID_RE.test(String(id))) throw badArg(`문서 id 가 올바르지 않습니다: ${id}`);
    return path.join(this.dir, String(id));
  }

  /** 지난 실행이 쓰다 멈춘 임시 파일(10분 넘은 것)을 지운다 */
  _sweepTmp() {
    const old = Date.now() - 10 * 60 * 1000;
    let ids = [];
    try { ids = fs.readdirSync(this.dir); } catch { return; }
    for (const id of ids) {
      if (!ID_RE.test(id)) continue;
      for (const sub of ['', 'versions', 'drafts', 'undo']) {
        const d = path.join(this.dir, id, sub);
        let names = [];
        try { names = fs.readdirSync(d); } catch { continue; }
        for (const n of names) {
          if (!TMP_RE.test(n)) continue;
          try { const f = path.join(d, n); if (fs.statSync(f).mtimeMs < old) removeFile(f); } catch { /* ignore */ }
        }
      }
    }
  }

  /** 문서별로 작업을 직렬화한다(동시 편집 요청이 겹치지 않게). */
  async withDoc(id, fn) {
    const prev = this.queues.get(id) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => fn());
    this.queues.set(id, run);
    try { return await run; } finally { if (this.queues.get(id) === run) this.queues.delete(id); }
  }

  list() {
    const out = [];
    for (const id of fs.readdirSync(this.dir)) {
      try { const m = this.readMeta(id); if (m) out.push(m); this._unreadable.delete(id); } catch (e) { this._skipUnreadable(id, e); }
    }
    return out.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }

  /**
   * [hwpx-cowork] 2026-12-23 모든 문서를 훑는 길(list·peekList)은 meta.json 하나를 못 읽어도 던지지 않고 그 문서만 뺀다 — 예전에는 깨진 파일 하나(전원 끊김·디스크 오류로 0바이트 등)에
   * 문서함 목록이 모두에게 500 이 되고, 서버를 켤 때(server/index.js listen 뒤)는 켜지자마자 꺼지기를 되풀이했다. 그 문서를 직접 부르는 길(readMeta·peekMeta)은 예전처럼 던진다.
   * 목록은 자주 만들므로 까닭이 바뀔 때 한 번만 적고, 해석 오류의 글에는 문서 정보 조각이 섞이므로 종류만 적는다
   */
  _skipUnreadable(id, e) {
    const why = e.code || e.name;
    if (this._unreadable.get(id) === why) return;
    this._unreadable.set(id, why);
    console.error(`[저장소] 문서 ${id} 의 meta.json 을 읽지 못해 목록에서 뺐습니다(${why}) — 문서 파일(current.hwpx·versions)은 그대로 있습니다`);
  }

  /**
   * [hwpx-cowork] 2026-12-23 목록에서 빠진 문서(_skipUnreadable) 가운데 이 바이트를 지금 파일이나 기록으로 가진 문서, 또는 ids 에 든 문서의 id(없으면 null).
   * PC 파일로 새 문서를 만들기 전에 본다(server/local-folders.js refuseTwin) — '못 읽음'을 '없음'으로 알고 같은 파일의 문서를 하나 더 만들지 않게
   */
  unreadableTwin(bytes, ids = []) {
    for (const id of this._unreadable.keys()) {
      if (!this.has(id)) continue;   // 그사이 지운 문서
      if (ids.includes(id)) return id;
      const dir = this._docDir(id); let records = [];
      try { records = fs.readdirSync(path.join(dir, 'versions')).map((n) => path.join('versions', n)); } catch { /* 기록 없음 */ }
      for (const f of ['current.hwpx', ...records]) {
        try { const p = path.join(dir, f); if (fs.statSync(p).size === bytes.length && fs.readFileSync(p).equals(bytes)) return id; } catch { /* 없는 파일 */ }
      }
    }
    return null;
  }

  /** 그 id 의 문서가 저장소에 있는가(meta 를 읽지 않고 파일만 본다) */
  has(id) {
    return ID_RE.test(String(id)) && fs.existsSync(path.join(this._docDir(id), 'meta.json'));
  }

  readMeta(id) {
    if (!ID_RE.test(String(id))) return null;
    const f = path.join(this.dir, String(id), 'meta.json');
    if (!fs.existsSync(f)) return null;
    return JSON.parse(fs.readFileSync(f, 'utf-8'));
  }

  /**
   * 읽기 전용 meta(공유 사본 — 2026-11-24 문서 열기 속도): meta.json 이 그대로면(수정 시각·크기·파일 번호) 다시 읽지도 해석하지도 않는다.
   * 문서를 열면 문서 API 열몇 개가 저마다 meta.json(제안이 많은 문서는 수 MB)을 두세 번씩 다시 해석해 서버가 그동안 멈췄다.
   * **돌려준 객체는 여러 요청이 함께 본다 — 고치지 않는다.** 고쳐서 저장할 meta 는 readMeta(새 사본)로 읽는다.
   * 이 프로세스의 저장(saveMeta·saveMetaQuiet·remove)은 곧바로 버리고, 다른 프로세스가 파일을 바꿔도 다음 호출이 파일 정보로 알아본다.
   */
  peekMeta(id) {
    if (!ID_RE.test(String(id))) return null;
    if (!META_CACHE_ON) return this.readMeta(id);
    const key = String(id);
    return this._peekFile(key, path.join(this._docDir(key), 'meta.json'));
  }

  /** peekMeta 의 몸통: 그 문서(key)의 meta.json(file)을 파일 정보가 그대로면 기억해 둔 객체로, 아니면 다시 읽어 준다 */
  _peekFile(key, file) {
    const st = fs.statSync(file, { throwIfNoEntry: false });
    if (!st || !st.isFile()) { this.dropPeek(key); return null; }
    const hit = this._peek.get(key);
    if (hit && hit.file === file && hit.mtimeMs === st.mtimeMs && hit.size === st.size && hit.ino === st.ino) {
      this._peek.delete(key); this._peek.set(key, hit);   // 최근 쓴 것을 뒤로(오래 안 쓴 것부터 버린다)
      return hit.meta;
    }
    const meta = JSON.parse(fs.readFileSync(file, 'utf-8'));
    this.dropPeek(key);
    this._peek.set(key, { file, mtimeMs: st.mtimeMs, size: st.size, ino: st.ino, meta });
    this._peekBytes += st.size;
    for (const [k, v] of this._peek) {
      if (this._peekBytes <= META_CACHE_MAX || k === key) break;
      this._peek.delete(k); this._peekBytes -= v.size;
    }
    return meta;
  }

  /** 읽기 전용 meta 사본을 버린다(다음 peekMeta 가 파일을 다시 읽는다) */
  dropPeek(id) {
    const key = String(id);
    const hit = this._peek.get(key);
    if (hit) { this._peek.delete(key); this._peekBytes -= hit.size; }
  }

  /** list() 의 읽기 전용 꼴: 문서마다 peekMeta(공유 사본 — 고치지 않는다). 문서 목록·자동 처리 상태처럼 모든 문서를 훑어보기만 하는 곳이 쓴다 */
  peekList() {
    const out = [];
    for (const id of fs.readdirSync(this.dir)) {
      if (!ID_RE.test(id)) continue;
      // 이 폴더에서 읽은 이름이라 자리를 다시 찾지 않는다(문서마다 파일 정보 한 번만 본다)
      try {
        const m = META_CACHE_ON ? this._peekFile(id, path.join(this.dir, id, 'meta.json')) : this.readMeta(id);
        if (m) out.push(m); this._unreadable.delete(id);
      } catch (e) { this._skipUnreadable(id, e); }
    }
    return out.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  }

  /** 쓰기 직전 손질(있으면 — beforeSaveMeta(meta): 서비스가 큰 되돌리기 자료를 눌러 둔다). 던져도 저장은 그대로 한다 */
  _beforeSave(meta) {
    if (typeof this.beforeSaveMeta !== 'function') return;
    try { this.beforeSaveMeta(meta); } catch (e) { console.error('[저장소] beforeSaveMeta:', e.message); }
  }

  saveMeta(meta) {
    meta.updatedAt = new Date().toISOString();
    this._beforeSave(meta);
    writeFileAtomic(path.join(this._docDir(meta.id), 'meta.json'), JSON.stringify(meta, null, 1));
    this.dropPeek(meta.id);
    return meta;
  }

  /** meta 만 고쳐 쓴다(마지막 수정 시각은 그대로) — PC 파일 맞춤 기록처럼 문서 내용과 상관없는 표시(server/local-folders.js) */
  saveMetaQuiet(meta) {
    this._beforeSave(meta);
    writeFileAtomic(path.join(this._docDir(meta.id), 'meta.json'), JSON.stringify(meta, null, 1));
    this.dropPeek(meta.id);
    return meta;
  }

  /** 새 문서 id(아직 만들지 않음) — [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js) — 맡을 작업자를 만들기 전에 정한다 */
  newId() { return `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`; }

  /**
   * [hwpx-cowork] 2026-12-22 문서 작업자(server/doc-workers.js) — 작업자가 저장 도중 죽었을 때: 커밋은 기록 파일 → current → meta 차례라, current 만 새 내용이고 meta 는 앞 기록일 수 있다.
   * meta 의 기록 파일(versions/<version>.hwpx — 커밋마다 current 와 같은 바이트)로 current 를 맞춘다 → 고쳤으면 true
   */
  repairCurrent(id) {
    const meta = this.readMeta(id); if (!meta) return false;
    const record = this.versionBytes(id, meta.version);
    if (!record || record.equals(this.currentBytes(id))) return false;
    writeFileAtomic(path.join(this._docDir(id), 'current.hwpx'), record);
    return true;
  }

  /** id: 정해 둔 문서 id(PC 폴더 문서 — 파일 자리에서 만든 id). 꼴이 틀리거나 이미 있으면 새로 뽑는다 */
  create({ id: given = null, fileName, title, bytes, by, settings = null, location = null, note = '올림', extra = null }) {
    const free = given != null && ID_RE.test(String(given)) && !fs.existsSync(path.join(this.dir, String(given)));
    const id = free ? String(given) : this.newId();
    const d = this._docDir(id); fs.mkdirSync(path.join(d, 'versions'), { recursive: true });
    writeFileAtomic(path.join(d, 'current.hwpx'), bytes);
    writeFileAtomic(path.join(d, 'versions', '1.hwpx'), bytes);
    const now = new Date().toISOString();
    const meta = {
      id, title: title || fileName.replace(/\.hwpx$/i, ''), fileName, createdAt: now, createdBy: by, updatedAt: now,
      // version = 기록 n(내부 판 — 저장마다 +1), milestones = 사람용 버전 v(이정표, V3 §9.4): 올린 문서가 v1
      version: 1, versions: [{ n: 1, at: now, by, note, v: 1 }],
      milestones: [{ v: 1, n: 1, at: now, by, kind: 'upload', note }],
      proposals: [], requests: [], attachments: [], locks: {}, activity: [{ at: now, by, type: 'create', detail: fileName }],
      changeRequests: [], memoThreads: {},
      seq: { proposal: 0, request: 0, attachment: 0, cr: 0 },
      // 문단 주소가 처음부터 최종 보기 번호(지운 나눔으로 이은 문단 = 하나 — 2026-10-30, service._migrateBreakView 가 옮길 일 없음)
      breakView: 1, memoRefs: 1,   // 12-14 칸 문단 주소의 메모 셈(새 셈) — service._migrateMemoRefs
      cellBreaks: 1,   // 12-21 제안의 칸 글 뜻(줄바꿈 = 칸 안 문단) — service._migrateCellBreaks
      ...(settings ? { settings } : {}),   // v0.4 문서 설정(V4 §1 — 서비스가 기본값을 정해 넘긴다)
      // 문서함 자리(docs/LIBRARY_SPEC.md): { space, spaceOwner?, folderId? } — 없으면 공용 문서함 맨 위(옛 문서와 같음)
      ...(location || {}),
      ...(extra || {}),   // 서비스가 덧붙이는 표시(체험 문서 tutorial: true — server/tutorial.js)
    };
    return this.saveMeta(meta);
  }

  remove(id) { removeTree(this._docDir(id)); this.cache.delete(id); this.dropPeek(id); }

  currentBytes(id) { return fs.readFileSync(path.join(this._docDir(id), 'current.hwpx')); }
  /** n 은 양의 정수만(아니면 null) — '../' 같은 값으로 폴더 밖 파일을 읽지 못하게 */
  versionBytes(id, n) {
    if (!isPosInt(n)) return null;
    const f = path.join(this._docDir(id), 'versions', `${Number(n)}.hwpx`);
    return fs.existsSync(f) ? fs.readFileSync(f) : null;
  }

  /**
   * 제안 되돌리기용 문서 사본(2026-11-10 개체 지우기 제안 — 변경 추적 없이 지운 개체를 되돌릴 때 그 문단의 개체를 다시 옮겨 올 원본):
   * undo/p<pid>.hwpx. 문서마다 최근 UNDO_KEEP 개만 남긴다(그보다 오래된 제안은 되돌리기 대신 이력 복구). meta 에 넣지 않는다(문서 크기만큼 커진다)
   */
  writeUndo(id, pid, bytes) {
    if (!isPosInt(pid)) return false;
    const dir = path.join(this._docDir(id), 'undo'); fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(path.join(dir, `p${Number(pid)}.hwpx`), bytes);
    try {
      const old = fs.readdirSync(dir).filter((n) => /^p[1-9]\d{0,8}\.hwpx$/.test(n)).map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
        .sort((a, b) => b.t - a.t).slice(UNDO_KEEP);
      for (const x of old) removeFile(path.join(dir, x.n));
    } catch { /* 다음에 다시 */ }
    return true;
  }
  undoBytes(id, pid) {
    if (!isPosInt(pid)) return null;
    const f = path.join(this._docDir(id), 'undo', `p${Number(pid)}.hwpx`);
    return fs.existsSync(f) ? fs.readFileSync(f) : null;
  }

  /**
   * [hwpx-cowork] 2026-12-10 서식 묶음 되돌리기 사본(server/format-bundle.js): undo/b<key>.z(반영 직전 문서 — 무압축 ZIP 을 raw deflate, 서식 묶음 모듈이 줄이고 푼다) + undo/b<key>.json(다른 제안·요청의 주소·구성원).
   * meta 에는 열쇠·판만 둔다(문서 크기만큼 커지지 않게 — 독립 검토 1번). 문서마다 BUNDLE_UNDO_KEEP 묶음·합 BUNDLE_UNDO_BYTES 까지(가장 새 것은 늘 남김),
   * 넘으면 오래된 것부터 지운다 → 지운 열쇠 목록(호출자가 meta 의 가리킴을 지운다 — 그 묶음은 구성원별 되돌리기 길)
   */
  writeBundleUndo(id, key, bytes, state) {
    if (!BUNDLE_KEY_RE.test(String(key))) return { ok: false, removed: [] };
    const dir = path.join(this._docDir(id), 'undo'); fs.mkdirSync(dir, { recursive: true });
    writeFileAtomic(path.join(dir, `b${key}.z`), bytes);
    writeFileAtomic(path.join(dir, `b${key}.json`), JSON.stringify(state));
    const removed = [];
    try {
      const all = fs.readdirSync(dir).map((n) => /^b([A-Za-z0-9]{1,40})\.z$/.exec(n)?.[1]).filter(Boolean).map((k) => {
        const size = (f) => { try { return fs.statSync(path.join(dir, f)).size; } catch { return 0; } };
        return { k, t: fs.statSync(path.join(dir, `b${k}.z`)).mtimeMs, size: size(`b${k}.z`) + size(`b${k}.json`) };
      }).sort((a, b) => (a.k === String(key) ? -1 : b.k === String(key) ? 1 : b.t - a.t));
      let sum = 0;
      all.forEach((x, i) => {
        sum += x.size;
        if (i > 0 && (i >= BUNDLE_UNDO_KEEP || sum > BUNDLE_UNDO_BYTES)) { this.removeBundleUndo(id, x.k); removed.push(x.k); }
      });
    } catch { /* 다음에 다시 */ }
    return { ok: true, removed };
  }
  bundleUndo(id, key) {
    if (!BUNDLE_KEY_RE.test(String(key))) return null;
    const dir = path.join(this._docDir(id), 'undo');
    const f = path.join(dir, `b${key}.z`); const j = path.join(dir, `b${key}.json`);
    if (!fs.existsSync(f) || !fs.existsSync(j)) return null;
    try { return { bytes: fs.readFileSync(f), state: JSON.parse(fs.readFileSync(j, 'utf8')) }; } catch { return null; }
  }
  removeBundleUndo(id, key) {
    if (!BUNDLE_KEY_RE.test(String(key))) return;
    const dir = path.join(this._docDir(id), 'undo');
    for (const n of [`b${key}.z`, `b${key}.json`]) { const f = path.join(dir, n); if (fs.existsSync(f)) removeFile(f); }
  }

  async doc(id) {
    // 버전만 본다 — 읽기 전용 사본으로(예전에는 문서를 읽을 때마다 meta.json 을 통째로 다시 해석했다)
    const meta = this.peekMeta(id); if (!meta) return null;
    const version = meta.version;
    const c = this.cache.get(id);
    if (c && c.version === version) return c.doc;
    // 같은 문서·같은 기록을 여럿이 한꺼번에 처음 읽으면 한 번만 읽는다(2026-11-24): 예전에는 요청마다 따로 읽어, 서버를 켠 뒤 문서를 처음 여는
    // 순간(문서 정보·메모·변경·문단 목록·작업본 요청이 함께 온다) 문서를 그 수만큼 통째로 해석했다 — 212쪽 문서 0.4초 × 5 = 2초 넘게 서버가 멈췄다.
    // 읽는 동안 캐시를 지웠거나(cache.delete — 그 뒤에 온 요청은 새로 읽는다) 더 새 기록이 캐시에 들어왔으면 읽은 문서를 캐시에 넣지 않는다.
    const flying = this._loading.get(id);
    if (flying && flying.version === version) return flying.promise;
    const entry = { version, promise: null };
    this._loading.set(id, entry);
    entry.promise = (async () => {
      try {
        const doc = await HwpxDoc.load(this.currentBytes(id));
        const cur = this.cache.get(id);
        if (this._loading.get(id) === entry && !(cur && cur.version > version)) this.cache.set(id, { version, doc });
        return doc;
      } finally {
        if (this._loading.get(id) === entry) this._loading.delete(id);
      }
    })();
    return entry.promise;
  }

  /**
   * 수정된 doc 을 새 기록(내부 판 n)으로 저장. meta 를 주면 그 객체(호출자가 고친 것)에 판을 올린다.
   * milestone({ kind, note, by? })을 주면 새 기록에 사람용 버전(이정표, V3 §9.4)을 붙인다(addMilestone).
   * bytes 를 주면 doc.save() 대신 그 바이트를 그대로 기록한다(doc 은 그 바이트를 읽은 문서).
   * persist(meta)를 주면 파일 교체에 필요한 메타데이터까지 저장하고 나서 기록을 정리하고 커밋을 알린다.
   * afterCommit(id, meta, bytes)(있으면): 기록을 쓴 뒤 부른다(PC 폴더 문서의 파일 맞춤 예약 — 던져도 커밋은 그대로)
   */
  async commit(id, doc, { by, note, meta, milestone = null, bytes: given = null, persist = null }) {
    meta = meta || this.readMeta(id);
    const bytes = given ?? await doc.save();
    const d = this._docDir(id);
    const current = path.join(d, 'current.hwpx');
    const previous = persist ? this.currentBytes(id) : null;
    meta.version += 1;
    const record = path.join(d, 'versions', `${meta.version}.hwpx`);
    // 버전 파일 먼저(중간에 멈추면 current 는 옛 버전 그대로 — 남은 버전 파일은 다음 커밋이 덮어쓴다)
    writeFileAtomic(record, bytes);
    let replaced = false;
    let trim = false;
    try {
      writeFileAtomic(current, bytes);
      replaced = true;
      const at = new Date().toISOString();
      // v0.4 전에 쌓인 기록은 보존한다. 옛 문서는 이 커밋부터 정리할 수 있다.
      if (!Number.isInteger(meta.gcFrom)) meta.gcFrom = meta.version;
      meta.versions.push({ n: meta.version, at, by, note });
      if (milestone) this.addMilestone(meta, { ...milestone, n: meta.version, at, by: milestone.by ?? by });
      trim = !meta.tutorialSession && meta.versions.length > RECENT_MIN;
      if (trim) trimVersions(meta);
      if (persist) persist(meta);
    } catch (error) {
      if (persist) {
        try {
          if (replaced) writeFileAtomic(current, previous);
          removeFile(record);
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], '파일 교체 또는 이전 파일 복원에 실패했습니다');
        }
      }
      throw error;
    }
    // 기록 목록을 자르고(최근 30 — 10분 안이면 200까지 — + 사람용 버전·묶음 기록) 잘려 나간 기록의 파일을 지운다(실시간 문서는 기록이 빨리 쌓인다)
    if (trim) this.gcVersions(id, meta);
    this.cache.set(id, { version: meta.version, doc });
    if (typeof this.afterCommit === 'function') { try { this.afterCommit(id, meta, bytes); } catch (e) { console.error('[저장소] afterCommit:', e.message); } }
    return meta; // 호출자가 saveMeta
  }

  /**
   * 기록 파일 정리(V4 §2.6): meta.versions 에 남지 않은 기록(trimVersions 가 자른 것)의 versions/<n>.hwpx 를 지운다 —
   * 단 기록 1, 사람용 버전(이정표)의 기록, 진행 중(draft·open)·닫힌(closed — 다시 열 수 있음) 변경 요청의 baseVersion,
   * v0.4 전에 쌓인 기록(n < meta.gcFrom)은 남긴다.
   * 폴더를 훑어 정하므로 지우다 실패한 파일은 다음 커밋이 다시 지워 본다(실패해도 커밋은 그대로 — 던지지 않는다). → 지운 파일 수
   */
  gcVersions(id, meta) {
    let removed = 0;
    try {
      const list = Array.isArray(meta.versions) ? meta.versions : [];
      const newest = list.length ? Math.max(...list.map((x) => Number(x.n)).filter(Number.isFinite)) : Number(meta.version);
      const from = Number.isInteger(meta.gcFrom) ? meta.gcFrom : Number(meta.version);
      const keep = new Set([1]);
      for (const x of list) if (Number.isInteger(x?.n)) keep.add(x.n);
      for (const m of meta.milestones || []) if (Number.isInteger(m?.n)) keep.add(m.n);
      // 진행 중(draft·open) 변경 요청의 기준 + 닫힌(closed) 것의 기준도 — 닫힌 변경 요청은 다시 열 수 있고(수정본 파일이 남음), 다시 연 뒤
      // 저장·다시 맞추기·반영이 모두 그 기준 기록 파일을 읽는다(지우면 다시 연 변경 요청이 404 NO_VERSION 으로 막힌다)
      for (const c of meta.changeRequests || []) if ((c?.status === 'draft' || c?.status === 'open' || c?.status === 'closed') && Number.isInteger(c.baseVersion)) keep.add(c.baseVersion);
      const dir = path.join(this._docDir(id), 'versions');
      for (const name of fs.readdirSync(dir)) {
        const m = /^([1-9]\d{0,8})\.hwpx$/.exec(name); if (!m) continue;
        const n = Number(m[1]);
        if (n < from || n > newest || keep.has(n)) continue;
        try { removeFile(path.join(dir, name)); removed++; } catch { /* 다음 커밋이 다시 해 본다 */ }
      }
    } catch { /* 폴더를 못 읽어도 커밋은 그대로 */ }
    return removed;
  }

  /**
   * 사람용 버전(이정표, V3 §9.4) 하나를 기록 n(기본: 지금 판 meta.version)에 붙인다 → 만든 이정표 { v, n, at, by, kind, note }.
   * 마지막 이정표가 이미 그 기록이면 만들지 않는다(null). v 는 늘기만 한다(마지막 v + 1). 500개 넘으면 오래된 것부터 버린다.
   * 그 기록(meta.versions 항목)에도 v 를 적는다. 문서를 바꾸지 않는 일(버전 저장 등)은 커밋 없이 이것만 부른다(호출자가 saveMeta)
   */
  addMilestone(meta, { kind = 'manual', note = '', by = null, at = null, n = null } = {}) {
    if (!Array.isArray(meta.milestones)) meta.milestones = [];
    const list = meta.milestones;
    const num = Number.isInteger(n) ? n : meta.version;
    const last = list[list.length - 1];
    if (last && last.n === num) return null;
    const ms = { v: (last ? Number(last.v) || 0 : 0) + 1, n: num, at: at || new Date().toISOString(), by: by ?? null, kind, note: String(note ?? '') };
    list.push(ms);
    if (list.length > 500) list.splice(0, list.length - 500);
    const rec = (meta.versions || []).find((x) => x.n === num);
    if (rec) rec.v = ms.v;
    return ms;
  }

  log(meta, by, type, detail) {
    meta.activity.push({ at: new Date().toISOString(), by, type, detail });
    if (meta.activity.length > 500) meta.activity.splice(0, meta.activity.length - 500);
  }

  // ───────── 수정본(변경 요청 cid 마다 하나) — docs/V3_SPEC.md §3.1. 덮어쓰기, 버전 만들지 않음 ─────────

  draftPath(id, cid) {
    if (!isPosInt(cid)) throw badArg(`변경 요청 번호가 올바르지 않습니다: ${cid}`);
    return path.join(this._docDir(id), 'drafts', `c${Number(cid)}.hwpx`);
  }

  writeDraft(id, cid, bytes) {
    const f = this.draftPath(id, cid);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    writeFileAtomic(f, bytes);
    return f;
  }

  /** 수정본 바이트(없으면 null) */
  readDraft(id, cid) {
    try { return fs.readFileSync(this.draftPath(id, cid)); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }

  /** 지웠으면 true, 없었으면 false */
  deleteDraft(id, cid) {
    const f = this.draftPath(id, cid);
    if (!fs.existsSync(f)) return false;
    removeFile(f);
    return true;
  }

  /** [{ cid, size, updatedAt }] cid 순 */
  listDrafts(id) {
    const d = path.join(this._docDir(id), 'drafts');
    let names = [];
    try { names = fs.readdirSync(d); } catch { return []; }
    const out = [];
    for (const n of names) {
      const m = /^c([1-9]\d{0,8})\.hwpx$/.exec(n); if (!m) continue;
      try { const st = fs.statSync(path.join(d, n)); out.push({ cid: Number(m[1]), size: st.size, updatedAt: st.mtime.toISOString() }); } catch { /* 방금 지워짐 */ }
    }
    return out.sort((a, b) => a.cid - b.cid);
  }
}
