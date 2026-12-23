// [hwpx-cowork] 2026-12-16 문단 변화 이력의 체크포인트(사용자 지시 — '서버는 문단 변화 이력을 확인하고 적용한다, AI 가 판단하지 않는다').
// 본문 문단 주소 's0/p3' 은 차례 번호라 누가 문단을 넣거나 지우면 바뀐다. 대기 제안·메모·잠금 주소는 서버가 문단이 들고 날 때마다
// 옮긴다(service._remapSectionsDeep). 여기서는 그 옮기기를 '그 판(version)의 문단 번호 → 지금 번호' 표에도 함께 적어 둔다 —
// AI 가 task·read 로 본 판의 주소로 edit 를 내도(그 사이 남이 문단을 넣거나 지움) 서버가 지금 주소로 옮기고, 지워진 문단이면 막는다.
//
// meta.paraTrail = { points: [{ v, at, secs: { "<옛 구역>": [n, …] } }] }
//   secs[s][i] = 그 판 구역 s 의 본문 문단 i 가 지금 있는 자리(구역 × 1e6 + 번호), 지워졌으면 −1.
// 체크포인트는 그 판의 문서로만 만든다(trailMark — 문서 큐 안에서 지금 판일 때). 옮기기는 _remapSectionsDeep 의 fn 그대로(같은 규칙).
// 꼬리(/n·#t)는 옮기지 않는다 — 본문 문단이 갈라지거나 합쳐질 때만 꼬리가 바뀌고 그 경우는 대기 제안의 길(꼬리까지)에 맡긴다.

export const TRAIL_MAX = 64;                // 체크포인트 수 안전 상한(보통은 기대는 판 + 지금 판만 남는다 — trailCommit)
export const TRAIL_MS = 3 * 60 * 60 * 1000; // 3시간 넘은 체크포인트는 버린다(AI 작업 하나가 그보다 길지 않다)
const K = 1e6;

const enc = (s, i) => s * K + i;
const dec = (n) => [Math.floor(n / K), n % K];

/** 낡은 체크포인트를 버린다(제자리) */
function prune(meta, now = Date.now()) {
  const t = meta.paraTrail;
  if (!t || !Array.isArray(t.points)) return;
  t.points = t.points.filter((p) => p && Date.parse(p.at) > now - TRAIL_MS).slice(-TRAIL_MAX);
}

/**
 * 커밋(_finish) 뒤 이력 손질: 이력은 모든 판 바꿈이 _finish 를 거쳤을 때만 믿는다(through = 마지막으로 손본 판).
 * 그 밖의 길(판 되돌리기·파일 바꾸기 …)로 판이 바뀌었으면 이력을 버린다. keep = 아직 누가(AI) 기대는 판들, active = 기대는 이가 있으면 지금 판도 떠 둔다
 */
export function trailCommit(meta, preVersion, sizes, keep = new Set(), active = false, now = Date.now()) {
  if (meta.paraTrail && meta.paraTrail.through !== preVersion) delete meta.paraTrail;
  if (!active && !meta.paraTrail) return;
  // 이 커밋의 문단 옮기기는 거래 안에서 이미 이력에 실렸다(_remapSectionsDeep → trailRemap) — 지금 판까지 손본 것으로 적고 지금 판을 떠 둔다
  if (meta.paraTrail) meta.paraTrail.through = meta.version;
  if (active) trailMark(meta, sizes, now);
  const t = meta.paraTrail; if (!t) return;
  t.points = (t.points || []).filter((p) => p.v === meta.version || keep.has(p.v));
  prune(meta, now);
  if (!t.points.length) { delete meta.paraTrail; return; }
  t.through = meta.version;
}

/** 이력을 믿을 수 있는가(마지막 판 바꿈까지 _finish 가 손봤다) */
export function trailLive(meta) { return !!meta?.paraTrail && meta.paraTrail.through === meta.version; }

/** 지금 판(meta.version)의 체크포인트가 있는가 */
export function trailHas(meta, v = meta?.version) {
  return !!meta?.paraTrail?.points?.some((p) => p.v === v);
}

/**
 * 지금 판의 체크포인트를 만든다(이미 있으면 그대로). sizes = 지금 문서의 구역마다 본문 문단 수(doc.sectionSizes()).
 * 문서 큐 안(meta 와 문서가 같은 판)에서만 부른다 → 만든 판 번호
 */
export function trailMark(meta, sizes, now = Date.now()) {
  if (!meta.paraTrail || !Array.isArray(meta.paraTrail.points) || (meta.paraTrail.through != null && meta.paraTrail.through !== meta.version)) meta.paraTrail = { points: [] };
  meta.paraTrail.through = meta.version;
  prune(meta, now);
  const v = meta.version;
  if (trailHas(meta, v)) return v;
  const secs = {};
  (sizes || []).forEach((n, s) => { const arr = new Array(Math.max(0, n | 0)); for (let i = 0; i < arr.length; i++) arr[i] = enc(s, i); secs[s] = arr; });
  meta.paraTrail.points.push({ v, at: new Date(now).toISOString(), secs });
  return v;
}

/** 주소 옮기기 하나(_remapSectionsDeep 의 fn: (구역, 번호, 꼬리) → [구역, 번호, 꼬리] | null)를 모든 체크포인트에 적용한다 */
export function trailRemap(meta, fn) {
  const pts = meta?.paraTrail?.points;
  if (!Array.isArray(pts) || !pts.length) return;
  for (const p of pts) {
    for (const arr of Object.values(p.secs || {})) {
      for (let i = 0; i < arr.length; i++) {
        const n = arr[i]; if (n < 0) continue;
        const [s, k] = dec(n);
        const to = fn(s, k, '');
        arr[i] = to ? enc(to[0], to[1]) : -1;
      }
    }
  }
}

/** 판 v 의 체크포인트 사본(구역 → 배열) — 저장 단계 사이 옮기기의 기준(trailBetween) */
export function trailSnapshot(meta, v) {
  const p = meta?.paraTrail?.points?.find((x) => x.v === v);
  if (!p) return null;
  const out = {}; for (const [s, arr] of Object.entries(p.secs || {})) out[s] = arr.slice();
  return out;
}

const BODY = /s(\d+)\/p(\d+)/g;

/**
 * 판 v 의 주소 → 지금 주소 함수. 체크포인트가 없으면 null.
 * 돌려주는 함수: (주소 글) → { ref, moved, gone } — 글 안의 's<구역>/p<번호>' 마다(범위 's0/p3..p9' 의 '..p9' 도) 옮긴다.
 * 그 판에 없던 번호(그 판 문단 수 밖)는 그대로 둔다
 */
export function trailMapper(meta, v) {
  if (!trailLive(meta)) return null;
  const secs = trailSnapshot(meta, v);
  return secs ? mapperOf((s, i) => { const arr = secs[s]; if (!arr || i >= arr.length) return undefined; return arr[i]; }) : null;
}

/**
 * [hwpx-cowork] 2026-12-22 지금 주소 → 판 v 의 주소(그 판에 없던 문단이면 null). 서버가 '그대로 내면 된다'고 알려 주는 주소(서식 점검의 고침)를 AI 가 읽은 판의 주소로 적는다 —
 * AI 의 edit 주소는 서버가 읽은 판 → 지금으로 옮기므로, 지금 주소로 적어 주면 두 번 옮겨진다. 체크포인트가 없으면 null(옮기지 않으니 지금 주소를 그대로 쓴다)
 */
export function trailBack(meta, v) {
  if (!trailLive(meta)) return null;
  const secs = trailSnapshot(meta, v); if (!secs) return null;
  const inv = new Map(); for (const [s, arr] of Object.entries(secs)) arr.forEach((n, i) => { if (n >= 0) inv.set(n, enc(Number(s), i)); });
  return (ref) => {
    const m = /^s(\d+)\/p(\d+)/.exec(String(ref ?? '')); if (!m) return ref;
    const n = inv.get(enc(Number(m[1]), Number(m[2]))); if (n === undefined) return null;
    const [s, i] = dec(n); return `s${s}/p${i}${ref.slice(m[0].length)}`;
  };
}

/**
 * 두 사본 사이(같은 판 v 의 체크포인트를 그때 떠 둔 것 from → 지금 to): 주소 → 지금 주소 함수.
 * from 에서 번호 i 인 문단을 찾아(같은 옛 문단) to 의 자리로. 찾지 못하면 그대로
 */
export function trailBetween(from, to) {
  if (!from || !to) return null;
  const inv = new Map();   // 'from 의 지금 자리 n' → [옛 구역, 옛 번호]
  for (const [s, arr] of Object.entries(from)) arr.forEach((n, i) => { if (n >= 0) inv.set(n, [s, i]); });
  return mapperOf((s, i) => {
    const o = inv.get(enc(s, i)); if (!o) return undefined;
    const arr = to[o[0]]; return arr ? arr[o[1]] : undefined;
  });
}

function mapperOf(look) {
  return (ref) => {
    if (typeof ref !== 'string' || !ref.includes('/p')) return { ref, moved: false, gone: false };
    let moved = false; let gone = false; let lastSec = null;
    const one = (s, i) => {
      const n = look(s, i);
      if (n === undefined) return null;
      if (n < 0) { gone = true; return null; }
      const [s2, i2] = dec(n);
      if (s2 !== s || i2 !== i) moved = true;
      return [s2, i2];
    };
    let out = ref.replace(BODY, (all, s, i) => {
      const to = one(Number(s), Number(i)); lastSec = Number(s);
      return to ? `s${to[0]}/p${to[1]}` : all;
    });
    // 같은 구역 범위의 줄임 꼴 's0/p3..p9'
    out = out.replace(/\.\.p(\d+)/g, (all, i) => {
      if (lastSec == null) return all;
      const to = one(lastSec, Number(i));
      return to ? `..p${to[1]}` : all;
    });
    return { ref: out, moved, gone };
  };
}

// 이 문서의 본문 주소를 싣는 열쇠(server/mcp2/nested-refs.js REF_KEYS + 쪽 구성 op 의 before_ref). 다른 문서(첨부·skill 예시·뼈대)의 주소를 싣는 열쇠는 건너뛴다
const BODY_KEYS = new Set(['ref', 'afterRef', 'beforeRef', 'replaceRef', 'at', 'after', 'before', 'refs', 'code', 'table', 'figure', 'like', 'anchor', 'host', 'same_as', 'before_ref', 'tableKey', 'drop']);
const FOREIGN = new Set(['edits', 'fill', 'codes', 'styles', 'skeletons', 'tables', 'images', 'slots', 'writing_roles', 'sentences', 'macros']);

/** op·저장 단계 안의 이 문서 본문 주소 글마다 fn(주소) → 새 주소(제자리에서 고친다) */
export function walkBodyRefs(value, fn, key = null, foreign = false, depth = 0) {
  if (depth > 16 || value instanceof Uint8Array || Buffer.isBuffer?.(value)) return value;
  if (typeof value === 'string') return key != null && BODY_KEYS.has(key) && !foreign && /^s\d+\/p\d+/.test(value) ? fn(value) : value;
  if (Array.isArray(value)) { for (let i = 0; i < value.length; i++) value[i] = walkBodyRefs(value[i], fn, key, foreign, depth + 1); return value; }
  if (value && typeof value === 'object') {
    const other = foreign || (key === 'like' && value.attachment_id != null) || value.attachment_id != null && key === 'figure';
    for (const k of Object.keys(value)) {
      if (k === 'from' || k === 'to') continue;   // insert_document 의 원본 범위
      value[k] = walkBodyRefs(value[k], fn, k, other || FOREIGN.has(k), depth + 1);
    }
  }
  return value;
}
