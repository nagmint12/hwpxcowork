// [hwpx-cowork] 2026-12-09 표 칸·글상자 문단 주소(/n)의 메모 밀림 바로잡기 — docs/MCP_REDESIGN_2026-11-16.md §38.
// 본문 문단 바로 아래 중첩 문단 번호 's0/p0/nK' 는 그 본문 문단에 달린 메모(hp:fieldBegin 그릇)의 문단도 함께 센다. 문서 전체 요청의 작업 기록 메모는
// 글이 든 본문 문단이 없으면 첫 본문 문단에 달리는데, 표지·양식 문서는 그 문단이 표를 품는다 — 메모가 표 사이에 생기거나 줄 수가 바뀌면 뒤 칸 문단의 번호가 밀린다.
// 운영 실측(2026-12-09, 학위논문 표지): 한 호출에서 쪽 구성 제안이 먼저 저장되자 메모 문단이 생겨, 같은 호출의 뒤 칸 바꿈 12건이 '찾지 못했습니다'로 실패했고
// 모델이 같은 호출을 네 번 되풀이했다. 여기서는
//  ① 한 호출 안의 저장 단계 사이에서 주소를 다시 맞춘다(nestedSnapshot·remapNested — 메모를 뺀 차례가 같은 문단, 정확한 셈)
//  ② 앞선 읽기의 주소가 낡았을 때(planNestedHeal): 그 호출의 바꿈(find 가 있는 replace)들이 **메모 덩이 하나의 문단 수 변화**로 한꺼번에 설명될 때만 옮긴다.
//     설명되지 않으면 옮기지 않고 그 글이 든 문단을 후보로 알린다(모델이 find 를 잘못 적었을 수 있다 — 가까운 칸에 같은 글이 있다고 그리로 옮기지 않는다).
// 2026-12-14 §5.6 안 1: 엔진이 메모 안 문단을 '/m' 으로 따로 센다(engine/section.js) — '/n' 은 메모로 밀리지 않으므로 ①은 늘 그대로(번호표가 같다),
// ②는 메모 덩이가 없어 옮기지 않고 후보만 알린다(낡은 주소·잘못 적은 find 에 같은 글이 든 칸을 알리는 쓰임만 남는다)

const NESTED = /^(s\d+\/p\d+)\/n(\d+)(.*)$/;
const DEPTH1 = /^(s\d+\/p\d+)\/n(\d+)$/;
const RANGE_TAIL = /^\.\.(?:(s\d+\/p\d+)\/)?n(\d+)$/;
// 주소를 싣는 열쇠(글·값 열쇠 find·with·text·rows … 는 보지 않는다 — 글이 주소처럼 생겨도 고치지 않게). replaceRef = 그림 바꾸기 단계의 그림 주소('s0/p0/n2#1')
const REF_KEYS = new Set(['ref', 'afterRef', 'beforeRef', 'replaceRef', 'at', 'after', 'before', 'refs', 'code', 'table', 'figure', 'like', 'anchor', 'host', 'same_as']);   // same_as: 2026-12-10 format 의 같은 꼴 선택자
// 다른 문서(첨부·skill 예시·뼈대 HWPX)의 주소나 글을 싣는 자리 — 이 문서의 번호표로 고치지 않는다(codes = 뼈대 안 조판 부호의 자리·새 문단의 부호)
export const FOREIGN_KEYS = new Set(['edits', 'fill', 'codes', 'styles', 'skeletons', 'tables', 'images', 'slots', 'writing_roles', 'sentences', 'macros']);
// 메모가 줄어든 쪽(결과 줄이 빠짐 등)으로 낡은 주소: 메모 한 건의 줄 수 변화는 한두 줄이다
const BACK = 2;

export const isMemoChild = (c) => c?.container === 'hp:fieldBegin';
// '/n' 차례의 자식만(지운 개체 안 '/d'·메모 안 '/m' 은 번호를 따로 센다 — 섞으면 nested 번호가 겹친다). 지금 엔진의 메모 문단은 c.memo 라 여기서 빠지고
// (그래서 아래 메모 덩이가 없어 옮기지 않는다), 예전 셈의 꼴(메모 그릇 문단이 '/n' 차례 안 — 순수 함수 시험의 가짜 문서)은 그대로 다룬다
const visibleKids = (p) => (p.children || []).filter((c) => !c.hidden && !c.memo).sort((a, b) => a.nested - b.nested);

/** 본문 문단(hosts)마다 중첩 번호표: Map(host → { neutral: [K → 메모를 뺀 차례 | null(메모 문단)], index: [차례 → K], memo: 메모 문단 수 }) */
export function nestedSnapshot(doc, hosts) {
  const out = new Map();
  for (const host of hosts || []) {
    let p; try { p = doc.resolve(host).p; } catch { continue; }
    const neutral = []; const index = []; let memo = 0;
    for (const c of visibleKids(p)) { if (isMemoChild(c)) { neutral[c.nested] = null; memo++; continue; } neutral[c.nested] = index.length; index.push(c.nested); }
    out.set(host, { neutral, index, memo });
  }
  return out;
}

function mapOne(ref, before, now) {
  const m = NESTED.exec(ref); if (!m) return ref;
  const a = before.get(m[1]); const b = now.get(m[1]); if (!a || !b) return ref;
  const move = (k) => { const j = a.neutral[k]; const k2 = j == null ? null : b.index[j]; return k2 == null ? k : k2; };
  const k = Number(m[2]); const k2 = move(k);
  const tail = RANGE_TAIL.exec(m[3]);
  if (tail && (!tail[1] || tail[1] === m[1])) {
    const e = Number(tail[2]); const e2 = move(e);
    return k2 === k && e2 === e ? ref : `${m[1]}/n${k2}..${tail[1] ? `${tail[1]}/` : ''}n${e2}`;
  }
  return k2 === k ? ref : `${m[1]}/n${k2}${m[3]}`;
}

// [hwpx-cowork] 2026-12-13 op 안의 이 문서 주소 글마다 fn(주소) → 새 주소(op 를 제자리에서 고친다 — server/fill-refs.js 가 fill 의 op 주소를 옮길 때)
export const walkRefs = (value, fn) => walk(value, fn);
function walk(value, fn, key = null, foreign = false, depth = 0) {
  if (depth > 16 || value instanceof Uint8Array) return value;   // 그림 바이트 등은 훑지 않는다
  if (typeof value === 'string') return key != null && REF_KEYS.has(key) && !foreign ? fn(value) : value;
  if (Array.isArray(value)) { for (let i = 0; i < value.length; i++) value[i] = walk(value[i], fn, key, foreign, depth + 1); return value; }
  if (value && typeof value === 'object') {
    // 첨부·skill 예시를 가리키는 객체(like:{attachment_id, table} 등)의 주소는 그 문서의 것이다. op 자체(op·type 을 가진 객체)는 after·at 이 이 문서 주소다
    const other = foreign || (key === 'like' && value.attachment_id != null);
    for (const k of Object.keys(value)) {
      if (k === 'from' || k === 'to') continue;   // insert_document 의 원본 범위
      value[k] = walk(value[k], fn, k, other || FOREIGN_KEYS.has(k), depth + 1);
    }
  }
  return value;
}

/** steps(준비된 저장 단계들)에 실린 중첩 주소의 본문 문단들 → Set('s0/p0', …) */
export function nestedHosts(steps) {
  const hosts = new Set();
  walk(steps, (s) => { const m = NESTED.exec(s); if (m) hosts.add(m[1]); return s; });
  return hosts;
}

/** 한 단계(step)·op 의 중첩 주소를 before(그 주소를 읽은 때의 번호표) → now(지금 문서의 번호표)로 옮긴다(제자리에서 고친다) → 옮긴 주소 수 */
export function remapNested(target, before, now) {
  let moved = 0;
  walk(target, (s) => { const t = mapOne(s, before, now); if (t !== s) moved++; return t; });
  return moved;
}

/** 번호표가 달라졌는가(메모가 생기거나 줄 수가 바뀜) */
export function nestedChanged(before, now) {
  for (const [host, a] of before) {
    const b = now.get(host); if (!b) continue;
    if (a.index.length !== b.index.length || a.index.some((k, j) => b.index[j] !== k)) return true;
  }
  return false;
}

/**
 * 앞선 읽기의 낡은 주소 바로잡기 계획. parsed = 이 호출의 op 들 [{ index, name, op }].
 * 근거는 find 가 있는 replace(주소가 본문 문단 바로 아래 중첩 문단 's0/p0/nK' 인 것)뿐이다 — 칸 좌표 {table,row,col} 는 밀리지 않으므로 보지 않는다.
 * 본문 문단(host)마다: 그 주소에 find 가 없는 바꿈(낡은 것)이 있고, 그 문단의 메모 문단이 **한 덩이**이며, 그 덩이의 문단 수가 읽은 뒤 s 만큼 달라졌다고 보면
 * (앞으로 1..덩이 문단 수, 뒤로 1..BACK) 그 문단의 근거 바꿈이 **모두** 맞아떨어지는 s 가 **하나뿐**일 때만 옮긴다:
 *   덩이 앞 주소는 그대로 글이 있어야 하고, 덩이 뒤 주소는 +s 자리에 글이 있어야 한다. 덩이 뒤 근거가 하나뿐이면 그 글이 그 문단 안에서 하나뿐이어야 한다.
 * → { before, now(remapNested 에 줄 번호표 — 읽은 때 → 지금), shifts:[{ host, shift, evidence, first }], errors:[{ index, host, at, find, hits[] }] }
 *   errors = 낡았지만 설명되지 않은 바꿈 가운데 그 글이 같은 문단 안 다른 자리에 있는 것(후보를 알린다 — 없으면 보통 길의 오류에 맡긴다)
 */
export function planNestedHeal(doc, parsed) {
  const byHost = new Map();
  for (const x of parsed || []) {
    const op = x?.op;
    if (x?.name !== 'replace' || typeof op?.at !== 'string' || typeof op.find !== 'string' || op.find === '' || op.whole) continue;
    const m = DEPTH1.exec(op.at); if (!m) continue;
    if (!byHost.has(m[1])) byHost.set(m[1], []);
    byHost.get(m[1]).push({ index: x.index, at: op.at, k: Number(m[2]), find: op.find, occurrence: op.occurrence || 1 });
  }
  const before = new Map(); const shifts = []; const errors = [];
  for (const [host, list] of byHost) {
    let p; try { p = doc.resolve(host).p; } catch { continue; }
    const kids = visibleKids(p);
    const byK = new Map(kids.map((c) => [c.nested, c]));
    const memoAt = kids.filter(isMemoChild).map((c) => c.nested);
    const has = (k, it) => { const c = byK.get(k); if (!c || isMemoChild(c)) return false; try { return !!doc.find(c.ref, it.find, it.occurrence); } catch { return false; } };
    const stale = list.filter((it) => !has(it.k, it));
    if (!stale.length) continue;
    const hitsOf = (it) => kids.filter((c) => !isMemoChild(c) && has(c.nested, it)).map((c) => c.ref);
    const giveUp = () => { for (const it of stale) { const hits = hitsOf(it); if (hits.length) errors.push({ index: it.index, host, at: it.at, find: it.find, hits }); } };
    const m = memoAt.length; const M = memoAt[0];
    const oneBlock = m > 0 && memoAt.every((k, i) => k === M + i);
    if (!oneBlock) { giveUp(); continue; }
    const fits = [];
    for (let s = -BACK; s <= m; s++) {
      if (!s) continue;
      const m0 = m - s;   // 읽은 때의 메모 덩이 문단 수(s<0 이면 그때가 더 길었다)
      let after = 0; let ok = true;
      for (const it of list) {
        if (it.k < M) { if (!has(it.k, it)) { ok = false; break; } continue; }   // 덩이 앞: 밀리지 않는다
        if (it.k < M + m0) { ok = false; break; }                                 // 읽은 때 메모 문단 자리 — 칸 주소일 수 없다
        if (!has(it.k + s, it)) { ok = false; break; }
        after++;
      }
      if (ok && after) fits.push({ s, m0, after });
    }
    if (fits.length !== 1) { giveUp(); continue; }
    const { s, m0, after } = fits[0];
    if (after === 1) {   // 근거가 하나뿐이면 그 글이 이 문단 안에서 하나뿐이어야 한다
      const only = list.find((it) => it.k >= M + m0);
      if (hitsOf(only).length !== 1) { giveUp(); continue; }
    }
    const neutral = [];
    const top = (kids.at(-1)?.nested ?? 0) + Math.max(m0, m) + 4;
    for (let k = 0; k <= top; k++) neutral[k] = k < M ? k : k < M + m0 ? null : k - m0;
    before.set(host, { neutral, index: [], memo: m0 });
    shifts.push({ host, shift: s, evidence: after, first: Math.min(...list.map((it) => it.index)) });
  }
  return { before, now: before.size ? nestedSnapshot(doc, before.keys()) : new Map(), shifts, errors };
}
