// 실시간 수정(docs/V4_SPEC.md §2.2·§2.3): 편집기가 보낸 문서(HWPX — 편집기 내보내기)를 그 편집기의 기준 기록과 비교해
// 지금 공유 기준 문서에 곧바로 넣는다(밀어 넣기, PUT /api/docs/:id/live?base=<n>&seq=<k>). 수정본·변경 요청·승인 없이 기록 하나.
//  - 덩어리 = diffDocs(기준 기록 최종본, 보낸 문서)(수정본 저장과 같은 엔진 — 본문·표 칸·문단 추가·지움·서식, 그림 속성(크기·배치)·조판 부호
//    (자동 번호·새 번호 등)·표·도형(선·사각형·글상자·타원·호·다각형·곡선·연결선·묶음 — 옮김·크기·지움·넣음, engine/shapes.js)의 'object'
//    덩어리 — 글맵시는 2026-11-24 부터; 서버가 옮기지 못하는 개체(수식·동영상 등)의 추가·삭제는 unsupported 로 알리고 반영 안 함)
//  - object 덩어리는 그 문단의 그림 속성·도형·조판 부호를 보낸 문서 것으로 옮긴다(copyObjectsFrom — 겹치면 보낸 쪽이 이긴다). 서식처럼
//    formatting 커밋이라 다른 창은 파일을 다시 연다(글만 맞추기로는 그림·부호가 따라오지 않는다). 보낸 창은 응답의 formatVersion 으로 다시 열지 않는다.
//    '변경 추적으로' 문서(service._objectTracking)는 넣고 지운 표·그림·차트·도형을 변경 추적으로 남긴다(copyObjectsTracked·removeOwnObjectsTracked —
//    작업본에서는 지운 개체가 안 보이고, 한/글로 저장(변경 추적 포함)에서 보인다). 그림·표 문단 지우기도 글 문단처럼 앞 문단 끝에 붙인다
//  - 덩어리마다 지금 문서 자리로 옮겨(_refMap + _place — 변경 요청 반영과 같은 규칙) 글을 정한다: 지금 글 == 기준 글이면 보낸 글, 다르면
//    merge3(기준, 보낸 것, 지금)(글자 단위). 겹쳐 합칠 수 없으면 보낸 글이 이긴다(마지막에 친 사람 — conflicts + 그 문단을 고친 다른 사람에게
//    WS live-overwrite). 그 문단이 지금 없으면(남이 지움) 건너뛴다(skipped GONE).
//  - 글 적용은 서비스 applyLiveText(작성자 = 친 사람; 고친 글만 = 곧바로 수락, 변경 추적으로 = 사람마다 그 문단 변경 하나),
//    문단 추가 = insertParagraphAfter(뒤에서부터), 문단 지움 = 그 본문 문단을 지운다(메모가 달렸거나 표·개체·첫 문단이면 글만 지움). 변경 추적으로면
//    글 전체를 지우는 변경을 남기고(이 사람의 처리 안 된 변경은 거둠) 남은 것(지운 글)이 있으면 그 문단을 앞 문단 끝에 붙이고(joinBodyParagraph —
//    최종본에 빈 줄이 남지 않게), 없으면(빈 문단·내가 넣은 문단) 문단째 지운다. 문단 넣기·지우기는 _remapRefs 를 지난다(제안·요청 ref·liveTouch 가 따라감).
//    (2026-10-30) 엔진이 문단 나눔 변경 추적(한/글 paraend="1")을 하면(service._breakTracking) 붙이는 대신 앞 문단 끝의 나눔을 지움 표식으로 남긴다
//    (deleteBreakAfter — 문단은 따로, 최종본에서는 앞 문단과 한 문단; 거절하면 제 문단으로 돌아옴), 문단 넣기는 나눔에 넣음 표식(trackBreak —
//    거절하면 빈 줄 없이 사라짐). 지울 문단의 글·개체는 구조를 바꾸기 전에 모두 지우고(1차) 나눔은 뒤에서부터(2차)
// 모두 서비스 _tx 한 번 = 기록 하나(note '실시간 편집', 이정표 없음). 바꿀 것이 없으면 커밋하지 않는다.
// 옛 기준에서 다시 보낸 문서(편집기는 치는 동안 기준을 옮기지 않는다 §2.4-1 · 응답을 못 받은 재시도)는 같은 고침을 또 담고 있다 — 덩어리를 그대로
// 다시 넣으면 문단이 두 번 들어가거나(문단 추가), 남이 그새 바로 옆에 친 글이 지워지거나, 같은 글(빈 문단 등)이 여럿인 곳에서 다른 문단에 들어간다.
// 그래서 liveTouch[ref] 에 ins = { by, win, base, text, v }(넣은 문단)·pushed[사람] = { base, ref: 기준 ref, h: 보낸 글 지문 }(보낸 문단)를 적어 두고
// (30분, 문단 넣기·지우기를 따라감) 기준 뒤에 넣은 문단은 기준 문단의 짝에서 빼며(newSince·freshAwareMap), 같은 창이 넣은 문단은 그 문단에 맞추고,
// 같은 기준에서 같은 글을 다시 보낸 문단은 건너뛴다. (2026-11-03) 옛 기준 뒤 기록이 모두 이 창(seq 천 단위 머리 = 편집기 창)의 앞선 밀어 넣기면
// 그 마지막 기록을 기준으로 본다(ownBase — 전체를 잘라 낸 뒤 같은 글을 다시 붙인 글이 '바뀐 것 없음'으로 버려지던 것). 남는 한계: 그 사이에
// 남의 기록이 끼면 그 뒤로는 예전 규칙이라, 그때 자기가 앞서 보낸 고침을 되돌린 것은 실리지 않는다(맞춘 뒤 다시 고치면 된다).
// (2026-12-19) 그래서 같은 창이 같은 옛 기준에서 다시 보낸 문단은 그 창이 마지막에 보낸 글을 3-way 의 기준으로 합친다 — 옛 기준 글로 합치면
// 앞서 보낸 내 글이 '남이 같은 자리에 넣은 글'로 잡혀 keepInserts(12-16)가 둘 다 남겼다(남의 기록이 다른 문단에 하나만 끼어도 치는 동안 친 글이
// 두 번 들어감). 같은 사람의 다른 창은 남처럼(옛 기준) 본다. 몫 sent[사람][창] = { base, ref: 기준 ref, v: 그 기록, at: 그 기록의 주소, h: 보낸 글
// 지문, d?: 기록 글 → 보낸 글 편집 목록(JSON 글), t?: 보낸 글 } — 기준이 낡은 밀어 넣기(n ≠ 지금 판)만 적는다(기준이 지금 판이면 그 기록이 기준 바로 뒤라 다음
// 밀어 넣기는 ownBase 가 그 기록까지 기준으로 보아 보낸 글이 기준 글에 이미 들어 있다). 보낸 글은 meta 에 두지 않고 그 기록 파일(versions/v)의 그 주소
// 글에서 다시 얻는다 — 그 밀어 넣기가 남의 고침과 합쳐져 기록 글이 보낸 글과 다를 때만 d(남의 고침만큼 작다, 크면 t)를 붙인다(meta.json 이 커지지
// 않게 — 보낸 글을 늘 적던 판은 400자 문단 300개 붙여넣기에 1KB → 463KB). 3-way 기준이 이 사람이 그 문단에 마지막에 보낸 글이면
// (다시 보냄 · ownBase 로 옮긴 기준 · 내가 넣은 문단) 같은 자리 넣기는 내 글 먼저 — 이어 친 낱말이 남이 그새 같은 끝에 친 글 사이로 갈라지지 않게.
// (2026-11-03) '변경 추적으로' 문서의 큰 지우기·붙여넣기는 엔진 묶음 함수(clearParagraphsTracked·deleteBreaksTracked·
// insertTrackedParagraphsAfter)로 구역을 한 번만 다시 읽는다 — 하나씩 한 것과 같은 XML(tests/live_track_batch.test.mjs). 흉내 낼 수 없는
// 문단(부호가 든 문단·표·그림 문단 넣기)은 예전처럼 하나씩, 차례는 그대로. 큰 밀어 넣기는 보낸 창에 진행(WS live progress)을 알린다.
import crypto from 'node:crypto';
import { masterTextChanges } from '../engine/master-text.js';
import { HwpxDoc } from '../engine/doc.js';
import { sameFormatting } from '../engine/formatting.js';
import { TextBatch } from '../engine/text-batch.js';
import { charOps, merge3, planBody, joinPlan, splitPoints, renewed } from '../engine/diff.js';
import { ServiceError, remapProposalStyleIds } from './service.js';
import * as MT from './memotext.js';

/** 실시간 글 마지막 작성자 기억(meta.liveTouch) 기간 — 덮어쓰기 알림(§2.3)은 이 안에 그 문단을 친 다른 사람에게만 */
export const LIVE_TOUCH_MS = 30 * 60 * 1000;

const BODY_RE = /^s(\d+)\/p(\d+)$/;
const NESTED_RE = /^s(\d+)\/p(\d+)((?:\/n\d+)+)$/;
/** [hwpx-cowork] 2026-12-21 표 칸 XML 통째 복원(다른 칸 동시 Enter)에서 제외할 복합 태그 — 순수 글 문단 칸만 XML 로 옮긴다 */
const UNSAFE_CELL_XML_RE = /<(?:hp:fieldBegin|hp:fieldEnd|hp:insertBegin|hp:insertEnd|hp:deleteBegin|hp:deleteEnd|hp:tbl|hp:pic|hp:equation|hp:rect|hp:container)\b|<\/hp:subList>/;
const EMPTY_APPLIED = () => ({ changed: [], inserted: [], deleted: [] });
/** 이벤트 루프에 한 번 차례를 내준다(문서 큐는 그대로 쥔 채 — 다른 문서 요청·WebSocket·감시 신호가 돌게) */
const turn = () => new Promise((resolve) => setImmediate(resolve));
/** 문단 글 지문(liveTouch pushed — 같은 글인지만 본다; meta 가 커지지 않게 글 대신. 3-way 기준 글은 창마다 sent 에 — SENT_WINDOWS) */
const textPrint = (s) => crypto.createHash('sha1').update(String(s ?? ''), 'utf8').digest('base64').slice(0, 16);
/** [hwpx-cowork] 2026-12-19 liveTouch[ref].sent[사람] 에 남기는 창 수(가장 나중에 보낸 창부터) — 넘치면 가장 오래 보낸 창은 예전 규칙(옛 기준 글)으로 합친다 */
const SENT_WINDOWS = 8;
/** [hwpx-cowork] 2026-12-19 sent 몫에 붙이는 글(d = 기록 글 → 보낸 글 편집 목록의 JSON 글, 아니면 t = 보낸 글)이 meta.json 에서 차지하는 바이트:
 *  밀어 넣기 하나에 BUDGET, 문서 전체에 TOTAL 까지(d·t 는 글 하나라 meta 를 들여 써도 늘지 않는다 — 센 바이트 그대로). 넘쳐 글을 못 붙인 몫은
 *  지문만(그 기록 글이 보낸 글과 같을 때만 쓰인다). 몫 수는 문서 전체에 ENTRIES_MAX 까지 — 넘치면 몫이 가장 많은 사람의 가장 오래 보낸 몫부터
 *  지운다(큰 붙여넣기가 남이 치던 문단의 몫을 밀어내지 않게, 지운 몫으로 다시 보내면 예전 규칙) */
const SENT_TEXT_BUDGET = 32 * 1024;
const SENT_TEXT_TOTAL = 128 * 1024;
const SENT_ENTRIES_MAX = 1000;
/** 글 하나가 meta.json 에 적힐 때의 바이트(따옴표·이스케이프 포함) */
const jsonBytes = (s) => Buffer.byteLength(JSON.stringify(s));
/** sent 몫에 붙은 글의 바이트 */
const sentBytes = (e) => (typeof e?.t === 'string' ? jsonBytes(e.t) : 0) + (typeof e?.d === 'string' ? jsonBytes(e.d) : 0);
/**
 * [hwpx-cowork] 2026-12-19 글에 charOps(engine/diff.js) 편집 목록을 적용한 글 — 같은 자리면 넣기가 범위보다 앞(engine/diff.js applyOps 와 같은 규칙).
 * 목록이 글 범위를 벗어나거나 겹치면 null(sent 몫의 d 를 기록 글에 적용할 때 — 맞지 않으면 그 몫을 쓰지 않는다)
 */
function applyCharOps(text, ops) {
  const cp = Array.from(String(text ?? ''));
  const list = [...ops].sort((x, y) => (x.start - y.start) || ((x.end - x.start) - (y.end - y.start)));
  let out = ''; let pos = 0;
  for (const o of list) {
    if (!Number.isInteger(o?.start) || !Number.isInteger(o?.end) || o.start < pos || o.end < o.start || o.end > cp.length || typeof o.text !== 'string') return null;
    out += cp.slice(pos, o.start).join('') + o.text; pos = o.end;
  }
  return out + cp.slice(pos).join('');
}

// ── merge3 의 충돌 규칙(engine/diff.js 안쪽 함수의 사본 — 엔진을 고치지 않으려고 여기 둔다. 규칙을 바꾸면 두 곳을 같이) ──
const sameOp = (x, y) => x.start === y.start && x.end === y.end && x.text === y.text;
function clash(x, y) {
  const xi = x.start === x.end; const yi = y.start === y.end;
  if (xi && yi) return x.start === y.start;
  if (xi) return y.start < x.start && x.start < y.end;
  if (yi) return x.start < y.start && y.start < x.end;
  return x.start < y.end && y.start < x.end;
}
function applyOps(cp, from, to, ops) {
  const list = [...ops].sort((x, y) => (x.start - y.start) || ((x.end - x.start) - (y.end - y.start)));
  let out = ''; let pos = from;
  for (const o of list) { out += cp.slice(pos, o.start).join(''); out += o.text; pos = Math.max(pos, o.end); }
  return out + cp.slice(pos, to).join('');
}

/**
 * 겹친 3-way 합치기에서 보낸 쪽(mine)이 이기는 글: 보낸 편집은 모두 넣고, 지금 글(theirs)의 편집 중 보낸 편집과 겹치지 않는 것만 남긴다
 * (같은 편집은 한 번). 겹치지 않은 남의 고침은 지키고 겹친 자리만 마지막에 친 사람 글로 — §2.2-3 '겹치면 보낸 글이 이긴다'
 */
export function mergePreferMine(base, mine, theirs) {
  base = String(base ?? ''); mine = String(mine ?? ''); theirs = String(theirs ?? '');
  const M = charOps(base, mine); const T = charOps(base, theirs);
  const keepT = T.filter((t) => !M.some((m) => sameOp(m, t) || clash(m, t)));
  const cp = Array.from(base);
  return applyOps(cp, 0, cp.length, [...M, ...keepT]);
}

/**
 * [hwpx-cowork] 실시간 반영 뒤에도 남은 차이(clean 이 아님)를 종류별 문단 수로 센다 — 문서 글 없이 수·종류만(2026-11-12 편집 보존: 편집기에서 바꾼
 * 값이 서버에서 조용히 사라지던 것이 다시 생기면 서버 기록에 보이게). 구역·문단 수가 달라 짝지을 수 없으면 paras 만.
 * → { paras, text, format, object, picMore, secDef, tableHead } (object = 판 2 개체 지문, 나머지 셋 = 덧지문의 갈래)
 */
export function liveDrift(a, b) {
  b = b.inFormattingUnitsOf(a);
  const out = { paras: 0, text: 0, format: 0, object: 0, picMore: 0, secDef: 0, tableHead: 0 };
  const masterChanges = masterTextChanges(a, b).length;
  if (masterChanges) out.masterText = masterChanges;
  const A = a.bodyEntries(); const B = b.bodyEntries();
  for (const s of Object.keys(A)) {
    const x = A[s]; const y = B[s];
    if (!y || x.length !== y.length) { out.paras++; continue; }
    for (let i = 0; i < x.length; i++) {
      const r = `s${s}/p${i}`;
      if (x[i].text !== y[i].text) out.text++;
      if (!sameFormatting(a, r, b, r)) out.format++;   // (2026-12-27) 값으로 견준다 — 지문을 만들지 않는다
      if (a.objectPrint(r, true) !== b.objectPrint(r, true)) out.object++;
      else if (a.objectPrintFull(r, true) !== b.objectPrintFull(r, true)) {
        const oa = a._objectInfo(r); const ob = b._objectInfo(r);
        const j = (o, f) => JSON.stringify(f(o));
        if (j(oa, (o) => o.pics.map((p) => p.more)) !== j(ob, (o) => o.pics.map((p) => p.more))) out.picMore++;
        if (j(oa, (o) => o.codes.filter((c) => c.secDef).map((c) => c.key)) !== j(ob, (o) => o.codes.filter((c) => c.secDef).map((c) => c.key))) out.secDef++;
        if (j(oa, (o) => o.tables.map((t) => t.head)) !== j(ob, (o) => o.tables.map((t) => t.head))) out.tableHead++;
      }
    }
  }
  if (Object.keys(B).length !== Object.keys(A).length) out.paras++;
  return out;
}

/** clean 판정 + clean 이 아니면 남은 차이의 종류·수를 서버 기록(console)에 남긴다(문서 글·지시 없음 — 문서 id·기록 판·수만) */
function cleanOrLog(id, doc, head, committed) {
  const clean = sameBodyTexts(doc, head);
  if (!clean) {
    try { console.warn(`[live] 반영 뒤 남은 차이 doc=${id} committed=${committed ? 1 : 0} ${JSON.stringify(liveDrift(doc, head))}`); } catch (e) { console.warn(`[live] 남은 차이 세기 실패 doc=${id}: ${e.message}`); }
  }
  return clean;
}

/** 두 문서의 본문·칸 글(최종본, 메모 본문 제외 — bodyEntries)·서식·그림 속성/조판 부호가 똑같은가(§2.2-5 clean) */
export function sameBodyTexts(a, b) {
  b = b.inFormattingUnitsOf(a);
  if (masterTextChanges(a, b).length) return false;
  const A = a.bodyEntries(); const B = b.bodyEntries();
  const ka = Object.keys(A); if (ka.length !== Object.keys(B).length) return false;
  for (const s of ka) {
    const x = A[s]; const y = B[s];
    if (!y || x.length !== y.length) return false;
    for (let i = 0; i < x.length; i++) {
      if (x[i].text !== y[i].text || x[i].nested.length !== y[i].nested.length) return false;
      if (!sameFormatting(a, `s${s}/p${i}`, b, `s${s}/p${i}`)) return false;   // (2026-12-27) 지문을 만들지 않고 값으로 — 답은 같다(engine/formatting.js)
      // [hwpx-cowork] 덧지문(그림 선·효과, 구역 정의 내용, 표 순서·보호)까지 견준다(objectPrintFull — 2026-11-12 편집 보존)
      if (a.objectPrintFull(`s${s}/p${i}`, true) !== b.objectPrintFull(`s${s}/p${i}`, true)) return false;
      for (let k = 0; k < x[i].nested.length; k++) {
        if (x[i].nested[k].text !== y[i].nested[k].text) return false;
        if (!sameFormatting(a, x[i].nested[k].ref, b, y[i].nested[k].ref)) return false;
        if (a.objectPrintFull(x[i].nested[k].ref, true) !== b.objectPrintFull(y[i].nested[k].ref, true)) return false;
      }
    }
  }
  return true;
}

/** ref 의 본문 번호를 fn 으로 옮긴다(그 구역일 때만) */
function shiftRef(ref, sec, fn) {
  const m = /^s(\d+)\/p(\d+)(.*)$/.exec(String(ref || ''));
  if (!m || Number(m[1]) !== sec) return ref;
  return `s${sec}/p${fn(Number(m[2]))}${m[3]}`;
}

/** 문서 순서 비교 */
function cmpRef(a, b) {
  const key = (r) => { const m = /^s(\d+)\/p(\d+)((?:\/n\d+)*)$/.exec(String(r || '')); return m ? [Number(m[1]), Number(m[2]), ...(m[3] ? m[3].split('/n').slice(1).map(Number) : [])] : [Infinity]; };
  const x = key(a); const y = key(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { if (x[i] == null) return -1; if (y[i] == null) return 1; if (x[i] !== y[i]) return x[i] - y[i]; }
  return 0;
}

/**
 * 기준 기록(n) 뒤에 실시간으로 넣은 문단(지금 문서 번호, 구역 → Set) — liveTouch[ref].ins = { by, win, base, text, v }(넣은 사람·창·그때 편집기 기준 기록·
 * 그 사람이 마지막에 보낸 글·그 문단을 넣은 기록)로 알아본다(30분 — liveTouch 와 같이 잊음).
 *  - fresh: ins.v > n — 기준(n)에 없는 문단이라 기준 문단의 짝이 될 수 없다. planBody 는 바뀐 덩어리에서 수가 같으면 차례로 짝지으므로, 빼지 않으면
 *    이미 지워진 기준 문단(남이 지움·이 창이 앞서 지움)의 덩어리가 그 자리에 남이 새로 넣은 문단에 짝지어 그 문단을 지우거나 덮어쓴다
 *  - own: 그중 이 창이 같은 기준(n)에서 넣은 것(by·win·base) — 편집기는 치는 동안 기준을 옮기지 않으므로(§2.4-1 — clean 이 아닌 응답 뒤 맞추기 전,
 *    응답을 못 받은 재시도도) 다시 보낸 문서에도 그 문단이 '새 문단'으로 들어 있다 → 다시 넣지 않고 그 문단에 맞춘다
 */
function newSince(touch, ce, by, n, win = null) {
  const fresh = new Map(); const own = new Map();
  const add = (map, s, j) => { if (!map.has(s)) map.set(s, new Set()); map.get(s).add(j); };
  for (const [k, v] of Object.entries(touch || {})) {
    const m = BODY_RE.exec(k); const ins = v?.ins;
    if (!m || !ins) continue;
    // [hwpx-cowork] 2026-12-28 같은 사람의 다른 창이 넣은 문단은 남의 것이다 — 사람만 보면 둘째 창의 새 문단이 첫 창의 문단에 맞춰져 그 글을 덮었다.
    // 창을 모르는 것(win 없는 옛 표식 · seq 없는 밀어 넣기)은 전처럼 사람으로 본다
    const mine = ins.by === by && ins.base === n && (win == null || ins.win == null || ins.win === win);
    if (!mine && !(Number.isInteger(ins.v) && ins.v > n)) continue;
    const s = Number(m[1]); const j = Number(m[2]);
    if (!ce[s]?.[j]) continue;
    add(fresh, s, j); if (mine) add(own, s, j);
  }
  return { fresh, own };
}

/**
 * [hwpx-cowork] 2026-12-21 본문 문단 안 중첩 목록([{ref, text, sig}])을 연속된 같은 sig 묶음(칸·캡션 슬롯)으로 묶는다.
 * 같은 표의 칸 문단 수만 바뀌고(칸 안 Enter·Backspace) 표 격자(행·열·개체 구조)가 그대로면 양쪽 문서의 슬롯 sig 차례가 같다.
 */
function nestedSlots(nested) {
  const out = [];
  for (const item of nested || []) {
    const prev = out[out.length - 1];
    if (prev && prev.sig === item.sig) prev.items.push(item);
    else out.push({ sig: item.sig, items: [item] });
  }
  return out;
}
const sameSlotSig = (a, b) => a.length > 0 && a.length === b.length && a.every((g, i) => g.sig === b[i].sig);
/** 슬롯(한 칸) 안 문단 짝짓기: 문단 수가 같으면 줄 번호 1:1, 다르면 글 정렬(planBody) */
function alignSlot(baseItems, targetItems) {
  if (baseItems.length === targetItems.length) return baseItems.map((_, k) => [k, k]);
  return planBody(baseItems.map((x) => x.text), targetItems.map((x) => x.text)).pairs;
}
/** 본문 문단 하나의 현재 중첩 목록({ref, text, sig}) — 엔진 _nestedItems(메모 본문 제외) */
function nestedOf(svc, doc, ref) {
  try {
    return svc._engine(() => {
      const { sec, p } = doc.resolve(ref);
      return doc._nestedItems(sec, p).map(({ ref: r, text, sig }) => ({ ref: r, text, sig }));
    });
  } catch { return []; }
}
/**
 * [hwpx-cowork] 2026-12-21 표 칸 문단 수가 그사이 바뀐 문서에서도 기준 중첩 ref(s0/p1/nK)를 지금 문서의 같은 칸 대응 문단으로 매핑한다.
 * crs._refMap 은 중첩 길이가 다르면 null 을 돌려주어(A 가 표 칸에서 Enter 한 뒤 B 가 같은 표의 같은 칸·다른 칸 글을 밀어 넣으면 GONE 유실),
 * 표 격자(슬롯 sig 차례)가 같을 때만 슬롯 단위로 짝지어 A→B 동시 편집이 3-way 병합으로 정상 반영되게 한다.
 */
function cellAwareMap(baseMap, be, ce) {
  const cache = new Map();
  return {
    bodyIdx: (s, i) => baseMap.bodyIdx(s, i),
    insertAfter: (afterRef, sec0) => baseMap.insertAfter(afterRef, sec0),
    ref: (r) => {
      const direct = baseMap.ref(r);
      if (direct != null) return direct;
      const m = NESTED_RE.exec(String(r ?? ''));
      if (!m) return null;
      const s = Number(m[1]); const i = Number(m[2]);
      const j = baseMap.bodyIdx(s, i);
      if (j == null) return null;
      const key = `${s}:${i}:${j}`;
      let map = cache.get(key);
      if (map === undefined) {
        map = null;
        const bSlots = nestedSlots(be[s]?.[i]?.nested);
        const cSlots = nestedSlots(ce[s]?.[j]?.nested);
        if (sameSlotSig(bSlots, cSlots)) {
          map = new Map();
          for (let g = 0; g < bSlots.length; g++) {
            const bi = bSlots[g].items; const ci = cSlots[g].items;
            for (const [a, b] of alignSlot(bi, ci)) map.set(bi[a].ref, ci[b].ref);
          }
        }
        cache.set(key, map);
      }
      return map ? (map.get(r) ?? null) : null;
    },
  };
}
/** 순수 글 문단 칸(메모·변경 추적·중첩 개체 없음)의 <hp:p>...</hp:p> 원문 XML — 다른 칸 동시 Enter 복원용 */
function safeCellParasXml(svc, doc, items) {
  if (!items?.length) return null;
  try {
    return svc._engine(() => {
      const first = doc.resolve(items[0].ref);
      const last = doc.resolve(items[items.length - 1].ref);
      if (first.sec !== last.sec || first.p.parent !== last.p.parent || first.p.container !== 'hp:tbl' || last.p.container !== 'hp:tbl') return null;
      if (!(first.p.start < last.p.end)) return null;
      const xml = first.sec.xml.slice(first.p.start, last.p.end);
      if (!xml.startsWith('<hp:p') || !xml.endsWith('</hp:p>') || UNSAFE_CELL_XML_RE.test(xml)) return null;
      return xml;
    });
  } catch { return null; }
}

/**
 * 기준 기록 → 지금 문서 지도(crs._refMap 과 같은 모양 { ref, bodyIdx, insertAfter })인데 기준 뒤에 넣은 문단(skip — newSince 의 fresh)은 빼고
 * 짝짓는다. 돌려주는 번호·ref 는 지금 문서(빼기 전) 번호
 */
function freshAwareMap(crs, be, ce, skipBySec) {
  const ceF = {}; const back = {};
  for (const k of Object.keys(ce)) {
    const skip = skipBySec.get(Number(k));
    ceF[k] = []; back[k] = [];
    ce[k].forEach((e, j) => { if (skip?.has(j)) return; ceF[k].push(e); back[k].push(j); });
  }
  const mf = crs._refMap(be, ceF);
  const real = (s, j) => (j == null ? null : back[s]?.[j] ?? null);
  return {
    bodyIdx: (s, i) => real(s, mf.bodyIdx(s, i)),
    ref: (r) => {
      const x = mf.ref(r); const m = x ? BODY_RE.exec(x) : null;   // 중첩 ref 는 항목의 ref(빼기 전 번호) 그대로
      if (!m) return x;
      const j = real(Number(m[1]), Number(m[2]));
      return j == null ? null : `s${m[1]}/p${j}`;
    },
    insertAfter: (afterRef, sec0) => {
      const at = mf.insertAfter(afterRef, sec0);
      return !at || at.after < 0 ? at : { ...at, after: real(at.sec, at.after) };
    },
  };
}

/** ?base= 값: 양의 정수(기록 n)만, 아니면 400 BAD_BASE */
function parseBase(v) {
  const s = String(v ?? '').trim();
  if (!/^[1-9]\d{0,8}$/.test(s)) throw new ServiceError('BAD_BASE', `편집기 기준(base)이 올바르지 않습니다: ${MT.clip(s, 20) || '(없음)'}`);
  return Number(s);
}
/** ?seq= 값(진단용 — 이 창의 밀어 넣기 차례): 0 이상 정수면 그 수, 아니면 null(오류 아님) */
const parseSeq = (v) => (/^\d{1,9}$/.test(String(v ?? '').trim()) ? Number(String(v).trim()) : null);

/**
 * [hwpx-cowork] (2026-11-03) 옛 기준(n)에서 보낸 밀어 넣기의 실제 기준: n 뒤 기록이 모두 이 창의 앞선 밀어 넣기(같은 사람, seq 천 단위 머리 =
 * 편집기 창 — web/editor.js seqBase, 이번 seq 보다 앞)로 이어지면 그 마지막 기록. 편집기는 clean 이 아닌 응답 뒤 맞추기 전까지 기준을 옮기지
 * 않으므로, 그 사이 친 글은 옛 기준으로 온다 — 옛 기준과 견주면 '앞서 보낸 고침을 되돌린 글'(전체를 잘라 낸 뒤 같은 글을 다시 붙임)이
 * 바뀐 것 없음이 되어 커밋되지 않고, 편집기가 서버 판으로 맞추며 그 글이 사라졌다. 자기 기록까지 기준으로 보면 그 글이 고침으로 실린다.
 * 남의 기록이 끼면 거기서 멈춘다(그 뒤는 예전처럼 옛 기준 규칙)
 */
function ownBase(meta, n, seq, by) {
  if (seq == null || n >= meta.version) return n;
  const win = Math.floor(seq / 1000);
  const recs = new Map((meta.versions || []).map((v) => [v.n, v]));
  let m = n;
  while (m < meta.version) {
    const v = recs.get(m + 1);
    if (!v || v.by !== by || !Number.isSafeInteger(v.seq) || Math.floor(v.seq / 1000) !== win || v.seq >= seq) break;
    m++;
  }
  return m;
}

// ── [hwpx-cowork] 실시간 밀어 넣기의 메모 맞추기 ──
// 메모는 글 비교(덩어리)에 나타나지 않는다. 메모 id(부호의 ID 인자 — 편집기 내보내기에도 그대로)로 기준·보낸 문서·지금 문서를 견준다.

const memoMap = (doc) => { try { return new Map(doc.memos().filter((m) => m.id).map((m) => [m.id, m])); } catch { return new Map(); } };

/** memoKnown 이 편집기 메모를 알 수 없을 때(연 판의 기록 파일이 정리됨) — 지우지 않는다 */
const MEMO_UNKNOWN = Symbol('memo-unknown');

/**
 * → { gone: 지금 문서에서 지울 메모(편집기 문서에 있었고 보낸 문서에 없음), back: 보낸 문서에서 들여올 메모(편집기 문서에 없었고 지금 문서에도 없음 —
 *     되돌리기로 돌아옴), movable: 보낸 문서에 있는 메모 id(그 메모가 든 문단은 지울 수 있다 — 메모는 옮긴다), head: 보낸 문서 메모(id → 메모), parked: [] }
 * known = 편집기 문서가 기준에서 가졌던 메모 id(LiveEditor._memoKnown). 없으면(옛 편집기·?loaded 없이 보낸 것) 기준 문서의 메모.
 * 기준 뒤에 남이 단 메모(편집기 문서에 없음)는 건드리지 않는다.
 * [hwpx-cowork] 2026-11-04 편집기는 메모만 바뀐 새 판(남이 단·지운 메모, AI 작업 메모)을 다시 열지 않고 기준만 옮긴다(web/editor.js
 * quietAdvance·맞추기) — 그래서 '기준 판의 메모'가 편집기 문서의 메모가 아니다. 종전처럼 기준 판으로 견주면 남이 단 메모가 다음 밀어 넣기에서
 * 지워지고(서식 커밋 → 다른 창 다시 열기 — test:ui:studio [13g]) 남이 지운 메모는 되살아났다. 그래서 편집기가 연 판(?loaded)에서 센다
 */
function liveMemoPlan(svc, baseDoc, src, doc, known = null) {
  const B = svc._engine(() => memoMap(baseDoc)); const H = svc._engine(() => memoMap(src)); const C = svc._engine(() => memoMap(doc));
  const K = known === MEMO_UNKNOWN ? new Set([...B.keys()].filter((k) => H.has(k))) : known instanceof Set ? known : new Set(B.keys());
  return {
    gone: [...C.values()].filter((m) => K.has(m.id) && !H.has(m.id)),
    back: [...H.values()].filter((m) => !K.has(m.id) && !C.has(m.id) && m.endRef === m.ref),
    movable: new Set(H.keys()), head: H, parked: [], headerFooters: [],
  };
}

/** [hwpx-cowork] 2026-12-15 구역 sec 의 본문 문단 lo..hi 안에서 시작해 그 안 다른 문단에서 닫히는 메모가 있는가(planBreaks physical) */
function memoSpans(doc, sec, lo, hi) {
  const at = (r) => { const m = /^s(\d+)\/p(\d+)$/.exec(String(r || '')); return m && Number(m[1]) === sec ? Number(m[2]) : null; };
  let list; try { list = doc.memos(); } catch { return false; }
  return list.some((m) => { const a = at(m.ref); const b = at(m.endRef); return a != null && b != null && a !== b && a >= lo && b <= hi; });
}

/**
 * [hwpx-cowork] 2026-12-15 구역 sec 의 본문 문단 lo..hi 안에서 시작해 그 안 다른 문단에서 닫히는 필드(누름틀·하이퍼링크·책갈피 영역 등 — 시작·끝
 * 표지 hp:fieldBegin/hp:fieldEnd)가 있는가(planBreaks physical). 누름틀 안 Enter 는 한/글처럼 필드를 두 문단에 걸쳐 가르므로(save-cmp h-all p11 k3)
 * 그 Enter 를 되돌리는(Backspace·Ctrl+Z 합치기) 밀어 넣기도 메모처럼 물리로 붙여야 한다 — 기본 규칙은 뒤 문단의 끝 표지를 앞 문단에 한 번 더 넣고
 * 시작 표지를 문단 끝으로 밀었다(실시간 저장 대조, 판 3 clean:false)
 */
function fieldSpans(doc, sec, lo, hi) {
  const s = doc.sections?.[sec];
  if (!s) return false;
  const begin = new Map(); const end = new Map();
  for (let k = lo; k <= hi; k++) {
    const p = s.bodyParas[k];
    if (!p) continue;
    for (const a of p.anchors) {
      if (a.kind !== 'ctrl' || a.name !== 'hp:ctrl') continue;
      if (a.inner === 'hp:fieldBegin') begin.set(a.innerAttrs?.get('id') ?? '', k);
      else if (a.inner === 'hp:fieldEnd') end.set(a.innerAttrs?.get('beginIDRef') ?? '', k);
    }
  }
  for (const [id, k] of begin) if (id && end.has(id) && end.get(id) !== k) return true;
  return false;
}

/**
 * [hwpx-cowork] 2026-12-15 구역 sec 의 본문 문단 lo..hi 에 필드 시작·끝 표지(책갈피 영역·날짜 코드·누름틀 등 — 메모 빼고)가 있는가(planBreaks physical).
 * 기본 규칙(앞 문단 지우기 + 뒤 문단 글 바꾸기)은 글만 옮겨 지운 문단의 필드 표지를 잃었다 — 책갈피 영역 문단 뒤 문단 머리 Backspace 가 서버 저장본에서
 * 책갈피를 지웠다(save-cmp codes_hangul_fields p32 k0 bs — 책갈피 영역 표지는 조판 부호 덩어리로 옮기지 않아 글 비교만 남는다). 물리로 붙이면 제자리
 */
function fieldCodes(doc, sec, lo, hi) {
  const s = doc.sections?.[sec];
  if (!s) return false;
  let types = null;
  for (let k = lo; k <= hi; k++) {
    const p = s.bodyParas[k];
    if (!p) continue;
    for (const a of p.anchors) {
      if (a.kind !== 'ctrl' || a.name !== 'hp:ctrl' || (a.inner !== 'hp:fieldBegin' && a.inner !== 'hp:fieldEnd')) continue;
      if (a.inner === 'hp:fieldBegin' && a.innerAttrs?.get('type') === 'MEMO') continue;
      if (a.inner === 'hp:fieldEnd') {
        types ??= doc._fieldTypes?.() ?? null;
        if (types?.get?.(a.innerAttrs?.get('beginIDRef') ?? '') === 'MEMO') continue;
      }
      return true;
    }
  }
  return false;
}

/** [hwpx-cowork] 2026-12-15 문단의 조판 부호(필드 시작·끝(메모 빼고)·숨은 설명·찾아보기 표시·쪽 번호 등 본문 문단 run 의 hp:ctrl·덧말·글자 겹침 —
 * 구역·단 정의는 빼고)와 그 앞 최종본 글자 수 — physical 가름 판정(sameCodeMarks) */
function codeMarks(doc, p, shift = 0) {
  const types = doc._fieldTypes?.() ?? new Map();
  const fin = [0]; for (const ch of p.chars) fin.push(fin[fin.length - 1] + (ch.del ? 0 : 1));
  const out = [];
  for (const a of p.anchors) {
    if (a.kind !== 'ctrl' || a.del || a.name === 'hp:secPr' || (a.name === 'hp:ctrl' && a.inner === 'hp:colPr')) continue;
    let tag = `${a.name}|${a.inner ?? ''}`;
    if (a.name === 'hp:ctrl' && (a.inner === 'hp:fieldBegin' || a.inner === 'hp:fieldEnd')) {
      const id = a.inner === 'hp:fieldBegin' ? a.innerAttrs?.get('id') : a.innerAttrs?.get('beginIDRef');
      if ((a.inner === 'hp:fieldBegin' ? a.innerAttrs?.get('type') : types.get(id ?? '')) === 'MEMO') continue;
      tag += `#${id ?? ''}`;
    }
    out.push(`${tag}@${shift + fin[Math.min(a.pos, fin.length - 1)]}`);
  }
  return { marks: out, len: fin[fin.length - 1] };
}

/** 기준 문단(doc s·k)의 조판 부호와 그 자리가 보낸 문단들(src hs·ks — 가른 부분)을 이은 것과 같은가(부호가 하나라도 있을 때만) */
function sameCodeMarks(doc, s, k, src, hs, ks) {
  const bp = doc.sections?.[s]?.bodyParas[k]; const ss = src.sections?.[hs];
  if (!bp || !ss) return false;
  const base = codeMarks(doc, bp).marks;
  if (!base.length) return false;
  const sent = []; let shift = 0;
  for (const kk of ks) {
    const sp = ss.bodyParas[kk]; if (!sp) return false;
    const r = codeMarks(src, sp, shift); sent.push(...r.marks); shift += r.len;
  }
  return base.length === sent.length && base.every((m, i) => m === sent[i]);
}

/** 본문 문단 ref 의 메모가 모두 같은 문단에서 닫히고 보낸 문서에 있는가(옮길 수 있다) */
function memosMovable(doc, ref, movable) {
  if (!movable) return false;
  let list; try { list = doc.memos(); } catch { return false; }
  const body = (r) => (/^(s\d+\/p\d+)/.exec(String(r || '')) || [])[1] || null;
  const mine = list.filter((m) => body(m.ref) === ref || (m.endRef && body(m.endRef) === ref));
  return mine.every((m) => m.ref === ref && m.endRef === ref && movable.has(m.id));
}

/**
 * [hwpx-cowork] 문단 합침·가름 알아보기(2026-10-30 문단 나눔 변경 추적 2단계 — 한/글 실측 꼴). 이웃 덩어리를 묶는다:
 *  - 합침(뒤 문단 머리에서 Backspace·앞 문단 끝에서 Delete): 잇닿은 기준 문단들이 바꿈 하나 + 지움(들)이고 이은 글로 보는 편이 싸면(joinPlan) →
 *    { kind: 'join', sec, at(지금 첫 번호), count(지울 나눔 수), key, order, target(합친 문단 글), headRef, hid, baseRef, dels: [hid] } — 나눔만 지움
 *    표식(P{-¶-}), 글은 지우고 다시 넣지 않는다(이은 글에 charOps 만)
 *  - 가름(가운데 Enter): 기준 문단 하나의 바꿈 + 바로 뒤(또는 앞) 틈의 넣기들이고 이은 글로 보는 편이 싸면(splitPoints) →
 *    { kind: 'split', sec, at, key, order, offsets(지금 글 = 기준 글의 코드포인트 자리), parts: [{ text, headRef, hid, insert, baseRef }] } — P머리{+¶+} / P꼬리
 * 지금 문단이 기준 글 그대로(그새 남이 고치지 않음)이고 지금 번호가 잇닿았으며 글만 든 본문 문단(중첩·그림·표·도형 없음, 합칠 뒤 문단은 메모·구역
 * 나누기도 없음)일 때만 — 아니면 그 덩어리들은 기본 규칙(글 바꿈 + 문단 지우기/넣기). → { used: Set(덩어리 차례), steps }
 */
// [hwpx-cowork] 2026-12-15 physical: 문단 나눔을 추적하지 않는 '고친 글만' 문서에서 다른 문단에서 닫히는 메모·필드(시작·끝이 합칠 문단들에 걸침 — fieldSpans)가 든
// 합침만 고른다 — 기본 규칙(앞 문단 지우기 + 뒤 문단 글 바꾸기)은 걸친 메모의 시작을 지운 문단에 남겨 빈 메모 문단이 생겼다(한/글 2022 save-cmp p7:
// 메모 안 Enter 뒤 Backspace = 한 문단, 메모 그대로). 이 합침은 문단을 물리로 붙인다(joinBodyParagraph — 부호는 제자리)
function planBreaks(svc, crs, doc, ce, map, hunks, { physical = false, src = null, track = false } = {}) {
  // [hwpx-cowork] 2026-12-15 codes = 조판 부호가 든 합침·가름도 짠다(physical = 최종본 실시간 — 물리로 붙이고 가름은 곧 수락, track = 문단 나눔을 추적하는
  // 문서 — 같은 짝·부호 규칙에 나눔 표식은 그대로). 예전 추적 길은 부호 덩어리가 있는 문단을 합침·가름에서 빼 기본 규칙(뒤 문단 지우기 + 앞 문단 넣기 +
  // 부호 덩어리)으로 보냈고, 지운 문단의 필드 표지가 이웃 문단에 빈 필드로 남거나 [끝] 표지를 잃었다(scratchpad allsplit·allmrg 추적 쓸기)
  const codes = physical || (track && !!src);
  const used = new Set(); const steps = [];
  const places = new Map();
  const place = (i) => { if (!places.has(i)) places.set(i, crs._place(hunks[i], map, doc, null)); return places.get(i); };
  const idxOf = (r) => { const m = BODY_RE.exec(String(r || '')); return m ? [Number(m[1]), Number(m[2])] : null; };
  const refOf = (s, k) => `s${s}/p${k}`;
  const busy = new Set();     // 개체·서식 덩어리가 있는 기준 문단(합침·가름으로 보지 않음)
  const byBase = new Map();   // 기준 본문 ref → 바꿈·지움 덩어리 차례
  const gaps = new Map();     // 틈(앞 기준 ref, 구역 첫머리는 '^구역') → 넣기 덩어리 차례들(문서 차례)
  // [hwpx-cowork] 2026-12-15 physical 이면 조판 부호 덩어리(object)는 걸친 필드 합침에서만 받는다(objAt — 누름틀 표지 자리가 바뀐 것도 부호 덩어리라
  // 이것을 막으면 걸친 누름틀 합침이 기본 규칙으로 빠진다). 합친 뒤 부호가 보낸 문단과 다르면 그 자리에서 맞춘다(join 의 objSync)
  const objAt = new Map(); const structured = new Set();
  hunks.forEach((h, i) => {
    if (h.type === 'object' && codes) { if (!objAt.has(h.ref)) objAt.set(h.ref, []); objAt.get(h.ref).push(i); return; }
    if (h.type === 'object' || h.type === 'format') { busy.add(h.ref); return; }
    if (h.type === 'insert') {
      // [hwpx-cowork] 2026-12-15 physical 가름은 부호가 든 넣기도 받는다(필드 안 Enter — 앞쪽 반에 필드 시작이 남는다, 부호는 가른 뒤 objSync 로 맞춤)
      if (h.objects && !codes) return;
      const key = h.afterRef ?? `^${idxOf(h.ref)?.[0] ?? 0}`;
      if (!gaps.has(key)) gaps.set(key, []);
      gaps.get(key).push(i);
      return;
    }
    if ((h.type === 'replace' || h.type === 'delete') && !h.objects && !h.structure && !h.cell && BODY_RE.test(h.ref)) byBase.set(h.ref, i);
    // [hwpx-cowork] 2026-12-15 physical 가름은 안 문단 구조가 바뀐 바꿈(숨은 설명이 뒤 문단으로 간 Enter)도 받는다 — 합침에는 쓰지 않는다(structured)
    else if (codes && h.type === 'replace' && h.structure && !h.objects && !h.cell && BODY_RE.test(h.ref)) { byBase.set(h.ref, i); structured.add(i); }
    // [hwpx-cowork] 2026-12-15 track 합침은 그림·도형이 든 문단의 지움도 받는다(합친 문단의 부호 자리가 같을 때만 — 아래 nested·sameCodeMarks)
    else if (codes && !physical && h.type === 'delete' && h.objects && !h.cell && BODY_RE.test(h.ref)) byBase.set(h.ref, i);
  });
  // 지금 문단이 기준 글 그대로·글만 든 본문 문단이면 지금 [구역, 번호] | null (tail = 합칠 뒤 문단: 메모·구역 나누기도 없어야)
  // (nested = physical 가름: 숨은 설명처럼 안 문단을 가진 부호도 — 가름은 그 꼬리 주소를 _applyParaLog split 으로 옮긴다. 표·그림·도형·주석은 그대로 뺀다)
  // (objects = track 합침: 표·그림·도형·수식·주석이 든 문단도 — 부를 쪽이 부호 자리가 같을 때만 쓴다)
  const curOk = (i, tail = false, nested = false, objects = false) => {
    const h = hunks[i]; if (busy.has(h.ref)) return null;
    const p = place(i);
    if (!p?.curRef || p.currentText !== h.baseText) return null;
    const c = idxOf(p.curRef); if (!c) return null;
    const e = ce[c[0]]?.[c[1]]; if (!e || (e.nested?.length && !nested)) return null;
    try {
      const oi = doc._objectInfo(p.curRef);
      if (!objects && (oi.pics.length || oi.tables.length || oi.shapes.length || oi.eqs.length || oi.notes.length)) return null;
      if (tail && ((!physical && svc._paraHasMemo(doc, p.curRef)) || doc.hasSectionBreak(p.curRef))) return null;
    } catch { return null; }
    return c;
  };
  // 합침: 바꿈 하나 + 바로 뒤(또는 앞)의 잇닿은 지움들
  for (const [bref, ri] of byBase) {
    if (used.has(ri) || hunks[ri].type !== 'replace' || structured.has(ri)) continue;
    const [s, b] = idxOf(bref);
    const delAt = (k) => { const i = byBase.get(refOf(s, k)); return i != null && !used.has(i) && hunks[i].type === 'delete' ? i : null; };
    let lo = b; while (lo > 0 && delAt(lo - 1) != null) lo--;
    let hi = b; while (delAt(hi + 1) != null) hi++;
    if (lo === hi) continue;
    for (const [x, y] of [[b, hi], [lo, b], [lo, hi]]) {
      if (y <= x) continue;
      const idx = []; for (let k = x; k <= y; k++) idx.push(k === b ? ri : delAt(k));
      // (physical 에 더한 부호 든 넣기는 가름 몫 — 합침 판정은 종전대로 세지 않는다)
      let gapIns = false; for (let k = x; k < y; k++) if ((gaps.get(refOf(s, k)) || []).some((g) => !used.has(g) && !hunks[g].objects)) gapIns = true;
      if (gapIns) continue;
      // (track: 숨은 설명·머리말처럼 안 문단을 가진 부호·표·그림·도형이 든 문단도 — 아래 부호 자리가 같을 때만. 합침은 그 꼬리 주소를 _applyParaLog merge 로 옮긴다)
      const nest = codes && !physical;
      const cur = idx.map((i, j) => curOk(i, j > 0, nest, nest));
      if (cur.some((c) => !c) || cur.some((c, j) => c[0] !== cur[0][0] || c[1] !== cur[0][1] + j)) continue;
      if (!joinPlan(idx.map((i) => hunks[i].baseText), MT.xmlSafe(hunks[ri].newText)).join) continue;
      const objs = codes ? idx.flatMap((i) => objAt.get(hunks[i].ref) || []) : [];
      const nested = nest && cur.some((c) => {
        if (ce[c[0]]?.[c[1]]?.nested?.length) return true;
        try { const oi = doc._objectInfo(refOf(c[0], c[1])); return !!(oi.pics.length || oi.tables.length || oi.shapes.length || oi.eqs.length || oi.notes.length); } catch { return true; }
      });
      // (track: 부호 덩어리가 없는 글 문단 합침은 예전 그대로 — 부호가 든 합침만 걸친 필드·필드 부호가 있을 때)
      if (physical || objs.length || nested) {
        const lo = cur[0][1]; const hi = lo + (y - x); const hr = idxOf(hunks[ri].headRef);
        // [hwpx-cowork] 2026-12-15 track: 합친 문단의 부호 자리가 기준 문단들을 이은 것과 같으면(부호만 든 문단을 합친 Backspace·Delete — 쪽 번호 감추기·
        // 머리말·글자 겹침·찾아보기 표시) 나눔만 지운다. 기본 규칙은 뒤 문단 부호를 앞 문단에 추적 넣음으로 한 벌 더 넣고 지운 문단의 부호는 남겨 두 벌이 됐다
        const same = !physical && !!hr && sameCodeMarks(src, hr[0], hr[1], doc, cur[0][0], Array.from({ length: hi - lo + 1 }, (_, j) => lo + j));
        if (nested && !same) continue;
        const fs = fieldSpans(doc, cur[0][0], lo, hi) || fieldCodes(doc, cur[0][0], lo, hi) || same;
        if (!fs && (objs.length || !memoSpans(doc, cur[0][0], lo, hi))) continue;
      }
      steps.push({
        kind: 'join', ...(physical ? { physical } : {}), sec: cur[0][0], at: cur[0][1], count: y - x, key: cur[0][1] + (y - x), order: ri, target: MT.xmlSafe(hunks[ri].newText),
        headRef: hunks[ri].headRef || null, hid: hunks[ri].hid, baseRef: bref, dels: idx.filter((i) => i !== ri).map((i) => hunks[i].hid),
        ...(objs.length ? { objSync: true } : {}),
      });
      idx.forEach((i) => used.add(i));
      objs.forEach((i) => used.add(i));
      break;
    }
  }
  const trailing = (sp) => sp.anchors.filter((a) => a.kind === 'ctrl' && a.pos === sp.chars.length && !a.del && a.name !== 'hp:secPr'
    && !(a.name === 'hp:ctrl' && a.inner === 'hp:colPr')).length;
  if (codes) {
    // [hwpx-cowork] 2026-12-15 physical 가름 — 조판 부호가 든 문단의 Enter(보낸 문단에 걸친 필드 또는 기준 문단의 부호). 기본 규칙(글이 긴 쪽만 짝, 짧은 쪽은
    // 새 문단 넣기 + 부호 덩어리)은 필드 시작을 새 문단에 복사하고 옛 문단의 필드 시작을 지우며 그 끝까지 지웠다(하이퍼링크·계산식·사용자 정보·메일 머지
    // 안 Enter 뒤 서버 저장본의 필드 끝 없음 — save-cmp allsplit), 책갈피 영역(부호 덩어리 아님)은 표지가 다른 쪽 문단에 붙었다. 물리로 가르면(나눔
    // 넣음 표식을 곧 수락) 부호가 제자리에 남는다 — 가름 자리의 부호는 보낸 앞쪽 문단의 꼬리 부호 수만큼 앞에(lead), 나머지는 objSync 로 맞춘다
    for (const [bref, ri] of byBase) {
      if (used.has(ri) || hunks[ri].type !== 'replace' || !src) continue;
      const [s, b] = idxOf(bref);
      const after = (gaps.get(bref) || []).filter((g) => !used.has(g));
      const before = (gaps.get(b > 0 ? refOf(s, b - 1) : `^${s}`) || []).filter((g) => !used.has(g));
      if (!after.length && !before.length) continue;
      const c = curOk(ri, false, true); if (!c) continue;
      for (const order of [after.length ? [ri, ...after] : null, before.length ? [...before, ri] : null]) {
        if (!order) continue;
        const hr = order.map((i) => idxOf(hunks[i].headRef));
        if (hr.some((h) => !h) || hr.some((h, j) => h[0] !== hr[0][0] || h[1] !== hr[0][1] + j)) continue;
        // 보낸 문단에 걸친 필드면 늘, 아니면 보낸 문단들의 부호 자리(글자 자리 + 앞 부분 글 길이)가 기준과 같을 때만(가르기만 한 밀어 넣기 — 부호 덩어리가
        // 아닌 책갈피 영역·숨은 설명 앞 Enter(한/글 h-fx p5: 앞 문단 '가나', 숨은 설명은 뒤 문단) 등도 제자리. 글을 함께 고쳤으면 기본 규칙)
        if (!fieldSpans(src, hr[0][0], hr[0][1], hr[hr.length - 1][1]) && !sameCodeMarks(doc, c[0], c[1], src, hr[0][0], hr.map((h) => h[1]))) continue;
        const heads = order.map((i) => MT.xmlSafe(hunks[i].newText));
        const offsets = splitPoints(hunks[ri].baseText, heads);
        if (!offsets) continue;
        const ss = src.sections?.[hr[0][0]];
        const leads = offsets.map((_, j) => { const sp = ss?.bodyParas[hr[0][1] + j]; return sp ? trailing(sp) : null; });
        const objs = [...new Set([...(objAt.get(bref) || []), ...order.flatMap((i) => objAt.get(hunks[i].ref) || [])])];
        steps.push({
          kind: 'split', ...(physical ? { physical: true } : {}), sec: c[0], at: c[1], key: c[1], order: ri, offsets, leads, objSync: true,
          parts: order.map((i, j) => ({ text: heads[j], headRef: hunks[i].headRef || null, hid: hunks[i].hid, insert: i !== ri, baseRef: i === ri ? bref : null })),
        });
        order.forEach((i) => used.add(i));
        objs.forEach((i) => used.add(i));
        break;
      }
    }
    if (physical) return { used, steps };
  }
  // 가름: 바꿈 하나 + 바로 뒤 틈(먼저)·바로 앞 틈의 넣기들
  for (const [bref, ri] of byBase) {
    if (used.has(ri) || hunks[ri].type !== 'replace') continue;
    const [s, b] = idxOf(bref);
    const after = (gaps.get(bref) || []).filter((g) => !used.has(g));
    const before = (gaps.get(b > 0 ? refOf(s, b - 1) : `^${s}`) || []).filter((g) => !used.has(g));
    if (!after.length && !before.length) continue;
    // (track 의 부호 덩어리·부호가 든 넣기는 위 부호 가름의 몫 — 남았으면 예전처럼 기본 규칙으로: 여기서 가르면 부호를 잃는다)
    if ((objAt.get(bref) || []).some((i) => !used.has(i))) continue;
    const c = curOk(ri); if (!c) continue;
    for (const order of [after.length ? [ri, ...after] : null, before.length ? [...before, ri] : null]) {
      if (!order) continue;
      if (order.some((i) => hunks[i].objects)) continue;
      const heads = order.map((i) => MT.xmlSafe(hunks[i].newText));
      const offsets = splitPoints(hunks[ri].baseText, heads);
      if (!offsets) continue;
      // [hwpx-cowork] 2026-12-15 track: 가름 자리의 부호(메모 시작 등 — 부호 덩어리가 아닌 것)를 보낸 앞쪽 문단의 꼬리 부호 수만큼 앞에(위 부호 가름과 같은
      // lead). 예전은 늘 앞 문단에 두어 메모 앞 Enter 뒤 메모가 앞 문단에 남았다(편집기·한/글은 뒤 문단 — scratchpad allsplit 추적 p7 k2 g0)
      const hr = order.map((i) => idxOf(hunks[i].headRef));
      const ss = codes && hr.every((h) => h && h[0] === hr[0][0]) && hr.every((h, j) => h[1] === hr[0][1] + j) ? src.sections?.[hr[0][0]] : null;
      const leads = ss ? offsets.map((_, j) => { const sp = ss.bodyParas[hr[0][1] + j]; return sp ? trailing(sp) : null; }) : null;
      steps.push({
        kind: 'split', sec: c[0], at: c[1], key: c[1], order: ri, offsets, ...(leads ? { leads } : {}),
        parts: order.map((i, j) => ({ text: heads[j], headRef: hunks[i].headRef || null, hid: hunks[i].hid, insert: i !== ri, baseRef: i === ri ? bref : null })),
      });
      order.forEach((i) => used.add(i));
      break;
    }
  }
  return { used, steps };
}

/** 본문 문단 ref 가 가진 직접 중첩 문단('/n'·'/d')·표('#t'·'#d') 수 — 합칠 때 뒤 문단 꼬리 주소를 옮기는 데(엔진 _partCounts, 없으면 0) */
function partCounts(doc, ref) {
  try {
    if (typeof doc._partCounts === 'function') {
      const { sec, p } = doc.resolve(ref);
      const c = doc._partCounts(sec, p, Infinity, null);
      return { n: c.n | 0, d: c.d | 0, m: c.m | 0, t: c.t | 0, td: c.td | 0 };
    }
  } catch { /* 0 */ }
  return { n: 0, d: 0, m: 0, t: 0, td: 0 };
}

/** 지울 문단 ref 의 메모 중 보낸 문서에 있는 것을 빼 둔다(memoSync.parked — 부호 XML·뺀 자리) */
function parkMemos(svc, ctx, ref, memoSync) {
  const { doc } = ctx;
  const m = BODY_RE.exec(ref); if (!m) return;
  const list = svc._engine(() => doc.memos()).filter((x) => x.ref === ref && x.endRef === ref && memoSync.movable.has(x.id));
  for (const x of list) {
    const parts = svc._engine(() => doc.memoParts(x.id));
    if (!parts) continue;
    svc._memoEdit(ctx, ref, () => svc._engine(() => doc.deleteMemo(x.id)));
    memoSync.parked.push({ id: x.id, parts, sec: Number(m[1]), at: Number(m[2]) });
  }
}

/**
 * 빼 둔 메모·들여올 메모를 보낸 문서(src)의 자리에 넣는다 — 본문 문단은 지금 문서와 보낸 문서의 짝(본문 글이 같으면 같은 번호, 아니면
 * planBody 짝)으로 옮긴다. 짝이 없으면 빼 둔 메모는 뺀 자리 앞 문단 끝으로(잃지 않게), 들여올 메모는 넣지 않는다
 */
/** 보낸 문서(src) 본문 ref → 지금 문서 ref(본문 글이 같으면 같은 번호, 아니면 planBody 짝) — 짝이 없으면 null */
function headToCurrent(svc, doc, src) {
  const cb = svc._engine(() => doc.bodyEntries()); const hb = svc._engine(() => src.bodyEntries());
  const maps = new Map();
  const mapOf = (sec) => {
    if (!maps.has(sec)) {
      const c = cb[sec] || []; const h = hb[sec] || [];
      const same = c.length === h.length && c.every((e, i) => (e?.text ?? e) === (h[i]?.text ?? h[i]));
      maps.set(sec, same ? null : new Map(planBody(c, h).pairs.map(([i, j]) => [j, i])));
    }
    return maps.get(sec);
  };
  const toCur = (ref) => {
    const m = /^s(\d+)\/p(\d+)(.*)$/.exec(String(ref || '')); if (!m) return null;
    const sec = Number(m[1]); const map = mapOf(sec);
    const i = map ? map.get(Number(m[2])) : Number(m[2]);
    return i == null || !(cb[sec] || [])[i] ? null : `s${sec}/p${i}${m[3]}`;
  };
  return { toCur };
}

/**
 * 빼 둔 머리말·꼬리말을 보낸 문서에서 같은 열쇠(종류·적용 쪽)를 가진 문단의 짝인 지금 문단 끝에 넣는다(그 문단에 같은 열쇠가 모자랄 때).
 * 자리를 못 찾으면 뺀 자리 앞 문단 끝(잃지 않게)
 */
function placeHeaderFooters(svc, ctx, src, memoSync) {
  const { doc } = ctx;
  const { toCur } = headToCurrent(svc, doc, src);
  const cb = svc._engine(() => doc.headerFooterKeys()); const hb = svc._engine(() => src.headerFooterKeys());
  const count = (keys, k) => (keys || []).filter((x) => x === k).length;
  const want = new Map();   // 지금 ref → 넣을 [{ key, xml }]
  for (const park of memoSync.headerFooters) {
    for (const item of park.list) {
      let ref = null;
      for (const [sec, list] of Object.entries(hb)) {
        for (let j = 0; j < list.length && !ref; j++) {
          if (!count(list[j], item.key)) continue;
          const r = toCur(`s${sec}/p${j}`); const m = r && BODY_RE.exec(r);
          if (!m) continue;
          const have = count(cb[m[1]]?.[Number(m[2])], item.key) + (want.get(r) || []).filter((x) => x.key === item.key).length;
          if (have < count(list[j], item.key)) ref = r;
        }
        if (ref) break;
      }
      // 모자란 문단이 없으면 버린다 — 같은 밀어 넣기의 object 덩어리(머리말·꼬리말도 조판 부호)가 이미 옮겼거나, 편집기에서 지운 것
      if (!ref) continue;
      if (!want.has(ref)) want.set(ref, []);
      want.get(ref).push(item);
    }
  }
  for (const [ref, list] of want) svc._engine(() => doc.putHeaderFooters(ref, list));
  ctx.dirty = true; ctx.formatting = true;
}

function placeMemos(svc, ctx, src, memoSync, memoEvents) {
  const { doc, meta } = ctx;
  const { toCur } = headToCurrent(svc, doc, src);
  const put = (ref, hm, parts) => {
    try { svc._memoEdit(ctx, ref, () => svc._engine(() => doc.putMemo(ref, hm.start, hm.end ?? hm.start, parts))); return true; } catch { return false; }
  };
  for (const p of memoSync.parked) {
    const hm = memoSync.head.get(p.id);
    const ref = hm ? toCur(hm.ref) : null;
    if (ref && put(ref, hm, p.parts)) continue;
    // 잃지 않게: 뺀 자리 앞 문단 끝(붙은 글 없는 메모로)
    const prev = `s${p.sec}/p${Math.max(0, p.at - 1)}`;
    put(prev, { start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER }, p.parts);
  }
  const alreadyImported = svc._engine(() => memoMap(doc));
  for (const hm of memoSync.back) {
    const ref = toCur(hm.ref);
    const present = alreadyImported.get(hm.id);
    // A newly copied table/picture already carries its nested memo XML. Restore
    // only memos not brought in with that object; keep reply/trash restoration.
    if (!present || present.ref !== ref || present.start !== hm.start || present.end !== hm.end) {
      const parts = ref ? svc._engine(() => src.memoParts(hm.id)) : null;
      if (!parts || !put(ref, hm, parts)) continue;
    }
    // 편집기에서 지웠다 되돌린 메모 — 답글 기록이 남아 있으면 돌려준다
    const key = svc._memoKey(hm);
    const kept = meta.memoTrash?.[key];
    if (kept?.thread && meta.memoThreads && !meta.memoThreads[key]) meta.memoThreads[key] = kept.thread;
    if (meta.memoTrash) delete meta.memoTrash[key];
    memoEvents.push({ action: 'add', memoId: hm.id });
  }
  ctx.dirty = true; ctx.formatting = true;
}

/**
 * [hwpx-cowork] 2026-12-03 메모 자리 맞추기(실시간 '고친 글만' 문서). 글 적용(applyLiveText → 엔진 mergeParagraphText)은 메모 부호와 맞닿은 자리에
 * 넣는 글을 늘 한쪽(시작 부호 앞·끝 부호 안)에 둔다. 편집기는 캐럿 자리대로 넣으므로 같은 글이 되어도 메모 자리가 갈렸다 — 메모만 든 빈 첫 줄에
 * 다음 줄을 합치면 편집기는 메모가 문단 머리, 서버는 그 줄 끝(운영 문서 mx6vo412bcbc0c 판 2 → 3), 메모 시작 자리·빈 메모 틈·메모만 든 빈 줄에
 * 친 글, 붙은 글 끝 자리 뒤에 이어 붙인 문단 글도 같다(시험 tests/memo_live_merge.test.mjs).
 * 이 밀어 넣기가 글을 바꾼(touched — 이 밀어 넣기의 changed·inserted·글만 지운 문단, 지금 주소) 본문 문단의 메모 중 보낸 문서에도 같은 id 로 있고,
 * 같은 문단에서 닫히며, 그 문단(보낸 문단의 짝 — headToCurrent)의 지금 최종본 글이 보낸 문단 글과 같은데 자리([start,end])만 다른 것을 보낸 자리로
 * 옮긴다 — memoParts(서버 부호 XML 그대로: 메모 글·fieldId·답글 열쇠 그대로) → deleteMemo → putMemo. 다른 문단으로는 옮기지 않는다(그 일은
 * parkMemos·placeMemos). 그새 남이 그 문단 글을 고쳤으면(글이 다름) 자리를 견줄 수 없어 그대로 둔다. → 옮긴 메모 수
 */
function alignMemos(svc, ctx, src, memoSync, touched) {
  const { doc } = ctx;
  if (!touched.size || !memoSync.head.size) return 0;
  const bodyOf = (r) => (/^(s\d+\/p\d+)/.exec(String(r || '')) || [])[1] || null;
  const C = svc._engine(() => memoMap(doc));
  const cand = [];
  for (const [mid, cm] of C) {
    const hm = memoSync.head.get(mid);
    if (!hm || cm.hidden || hm.hidden || cm.endRef !== cm.ref || hm.endRef !== hm.ref || cm.end == null || hm.end == null) continue;
    if (!touched.has(bodyOf(cm.ref))) continue;
    if (cm.start === hm.start && cm.end === hm.end) continue;
    cand.push({ cm, hm });
  }
  if (!cand.length) return 0;
  const { toCur } = headToCurrent(svc, doc, src);
  let moved = 0;
  for (const { cm, hm } of cand) {
    if (toCur(hm.ref) !== cm.ref) continue;
    let same = false;
    try { same = svc._engine(() => doc.text(cm.ref, 'final')) === svc._engine(() => src.text(hm.ref, 'final')); } catch { same = false; }
    if (!same) continue;
    const parts = svc._engine(() => doc.memoParts(cm.id));
    if (!parts) continue;
    let ok = true;
    svc._memoEdit(ctx, cm.ref, () => svc._engine(() => {
      doc.deleteMemo(cm.id);
      // 못 옮기면 제자리로 다시 넣는다(잃지 않게 — 그것도 못 하면 던져 이 밀어 넣기를 버린다: _tx 가 문서를 버린다)
      try { doc.putMemo(cm.ref, hm.start, hm.end, parts); } catch { ok = false; doc.putMemo(cm.ref, cm.start, cm.end, parts); }
    }));
    if (ok) moved++;
  }
  if (moved) ctx.dirty = true;
  return moved;
}

/**
 * [hwpx-cowork] 2026-12-15 다른 문단에서 닫히는 메모의 부호를 편집기 자리로(메모 안에서 Enter — 한/글 2022 실측 save-cmp p7: [메모 시작] 뒤에서
 * 가르면 시작은 앞 문단 끝, 메모 글 가운데서 가르면 끝은 뒤 문단). 서버의 가름(splitParagraphTracked)은 글 자리만 알아 부호를 한쪽에 둔다.
 * 이 밀어 넣기가 글을 바꾼 문단의 걸친 메모 중, 보낸 문서의 시작(끝) 문단의 짝이 지금 시작(끝) 문단이나 그 바로 앞·뒤 문단이고 그 문단 글이 보낸
 * 문단과 같을 때만 엔진 moveMemoAnchor 로 옮긴다(한 문단 안 메모는 alignMemos 몫). → 옮긴 부호 수
 */
function hopMemos(svc, ctx, src, touched) {
  const { doc } = ctx;
  if (!touched.size) return 0;
  const bodyOf = (r) => (/^(s\d+\/p\d+)$/.exec(String(r || '')) || [])[1] || null;
  const list = svc._engine(() => doc.memos()).filter((m) => !m.hidden && m.endRef && (touched.has(bodyOf(m.ref)) || touched.has(bodyOf(m.endRef))));
  if (!list.length) return 0;
  const { toCur } = headToCurrent(svc, doc, src);
  let moved = 0;
  for (const m of list) {
    const h = svc._engine(() => src.memoSpan(m.id));
    if (!h || !bodyOf(h.ref) || !bodyOf(h.endRef)) continue;
    const c0 = svc._engine(() => doc.memoSpan(m.id));
    // 두 쪽 모두 한 문단 안 메모면 alignMemos 몫
    if (!c0 || (c0.ref === c0.endRef && h.ref === h.endRef)) continue;
    // 끝을 먼저(시작을 뒤로 옮길 때 끝이 앞에 있으면 막힌다 — 가름 뒤 끝이 앞 문단에 남은 꼴), 그다음 시작
    for (const which of ['end', 'begin']) {
      const c = svc._engine(() => doc.memoSpan(m.id));
      if (!c || !bodyOf(c.ref) || !bodyOf(c.endRef)) break;
      const hRef = which === 'begin' ? h.ref : h.endRef; const hAt = which === 'begin' ? h.start : h.end;
      const cAt = which === 'begin' ? c.start : c.end;
      const to = toCur(hRef); const from = which === 'begin' ? c.ref : c.endRef;
      if (!to || (to === from && hAt === cAt)) continue;
      let ok = false;
      try { ok = svc._engine(() => doc.text(to, 'final')) === svc._engine(() => src.text(hRef, 'final')); } catch { ok = false; }
      if (!ok) continue;
      let hop = false;
      const keep = svc._keepRefs(ctx, [from, to]);   // 두 문단 안 중첩 주소(meta)를 지킨다(_memoEdit 와 같은 길)
      try { hop = svc._engine(() => doc.moveMemoAnchor(m.id, which, to, hAt)); } finally { keep.restore(); }
      if (hop) moved++;
    }
  }
  if (moved) ctx.dirty = true;
  return moved;
}

/**
 * [hwpx-cowork] 2026-12-15 부호 자리 맞추기(실시간 '고친 글만' 문서). 글 적용(mergeParagraphText)은 부호와 맞닿은 자리에 넣는 글을 늘 부호 뒤에 둔다 —
 * 편집기는 캐럿이 선 틈 자리대로 넣으므로(조판 부호 보기에서 [쪽 번호 위치]·[새 번호] 등 앞에 친 글, 한/글 2022 와 같음) 같은 글이 되어도 서버 저장본의
 * 부호 자리가 갈렸다(조판 부호 저장 대조 artifacts/caret-codes-20261215/save-cmp). 이 밀어 넣기가 글을 바꾼(touched) 본문 문단 중 보낸 문단(짝)과
 * 최종본 글이 같고 부호 종류 차례도 같은데 글 사이 자리만 다른 문단의 부호를 보낸 자리로 옮긴다(엔진 alignInlineCodes — 메모는 alignMemos 몫).
 * 그새 남이 그 문단 글을 고쳤으면(글이 다름) 견줄 수 없어 그대로 둔다. → 옮긴 문단 수
 */
function alignCodes(svc, ctx, src, touched) {
  const { doc } = ctx;
  if (!touched.size || process.env.HWPX_CODE_ALIGN === '0') return 0;
  // 옮길 부호가 있는 문단만(대부분의 밀어 넣기는 여기서 끝 — 짝 지도를 만들지 않는다)
  const has = [...touched].filter((r) => { try { return svc._engine(() => doc.resolve(r).p.anchors.some((a) => a.kind === 'ctrl' && a.name !== 'hp:secPr' && a.inner !== 'hp:colPr')); } catch { return false; } });
  if (!has.length) return 0;
  const want = new Set(has);
  const { toCur } = headToCurrent(svc, doc, src);
  const hb = svc._engine(() => src.bodyEntries());
  let moved = 0;
  for (const si of Object.keys(hb)) {
    for (let j = 0; j < (hb[si] || []).length; j++) {
      const href = `s${si}/p${j}`; const cref = toCur(href);
      if (!cref || !want.has(cref)) continue;
      let n = 0;
      try { n = svc._engine(() => doc.alignInlineCodes(cref, src, href)); } catch { n = 0; }
      if (n) moved++;
    }
  }
  if (moved) { ctx.dirty = true; ctx.formatting = true; }
  return moved;
}

// [hwpx-cowork] 2026-12-16 실시간: 같은 자리에 두 사람이 친 글은 둘 다 남긴다(engine/diff.js merge3 keepInserts)
const KEEP_INSERTS = { keepInserts: true };
/** [hwpx-cowork] 2026-12-19 base = 이 사람이 그 문단에 마지막에 보낸 글인 3-way — 같은 자리 넣기는 내 글 먼저(이어 친 글이 앞서 보낸 내 글에 붙게, engine/diff.js merge3) */
const KEEP_INSERTS_MINE = { keepInserts: true, mineFirst: true };

export class LiveEditor {
  /** @param {{ service, crs }} o  crs = server/crs.js ChangeRequests(기록 문서·정렬 지도·덩어리 자리 — 변경 요청 반영과 같은 것을 쓴다) */
  constructor({ service, crs }) {
    this.service = service; this.crs = crs;
    // (2026-11-03) 변경 추적 문서의 큰 지우기·넣기를 엔진 묶음 함수로(구역 한 번 다시 읽기 — 하나씩 한 것과 같은 결과). 시험이 끄고 견준다
    this.batch = true;
    this.textStats = { batched: 0, single: 0, commits: 0 };   // 2026-12-27 _applyTexts 가 한꺼번에·하나씩 한 문단 수(시험이 본다)
    // (2026-11-04) 창마다 편집기 문서가 가진 메모 id(문서·사람·창 → { loaded, ids, at }) — 밀어 넣은 뒤 편집기 문서 = 보낸 문서라 그 메모로 둔다.
    // 메모리에만(서버를 다시 띄우면 첫 밀어 넣기가 연 판의 기록 파일에서 다시 센다)
    this.memoKnown = new Map();
  }

  /**
   * [hwpx-cowork] 2026-12-27 여러 문단의 글 적용(문단 수 그대로): items [{ ref, target }] 를 svc.applyLiveText 로 차례로 한 것과 같은 문서로 만든다.
   * 문단마다 구역을 다시 읽지 않게 engine/text-batch.js 로 모아 한꺼번에 쓴다 — 규칙은 applyLiveText 그대로(문단 하나만 든 작은 문서에서 부른다).
   * 묶을 수 없는 문단(메모·개체가 든 문단, 남의 변경과 얽힌 문단 등)은 예전처럼 하나씩: 변경이 남지 않는 '고친 글만'은 묶음 뒤에 몰아서,
   * 변경이 남는 방식은 변경 번호가 같은 차례로 매겨지게 그 자리에서(앞에 모은 것을 먼저 쓴다). 30ms 마다 이벤트 루프에 차례를 내준다.
   */
  async _applyTexts(ctx, items, by, tick = () => {}) {
    const svc = this.service; const { doc, meta } = ctx;
    const one = async (e) => { svc.applyLiveText(ctx, e.ref, e.target, by); await turn(); };
    if (!this.batch || items.length < 2) { for (const e of items) { await one(e); tick(); } return; }
    let last = performance.now();
    const pause = async () => { if (performance.now() - last < 30) return; await turn(); last = performance.now(); };
    const final = svc._textMode(meta) === 'final'; const later = [];
    const boxMeta = { ...meta, proposals: [] }; const late = new Set();
    let batch = null;
    const open = () => {
      // 제안이 기억하는 변경 번호를 지우게 되는 문단은 예전 길로(지우기 전에 제안에 글 자리를 적는다 — service._noteAppliedRanges)
      const keep = new Set((meta.proposals || []).flatMap((p) => [...(p.changeIds || []), ...(p.split?.changeIds || [])]).map(Number));
      return new TextBatch(doc, { keep });
    };
    const flush = async () => {
      const b = batch; batch = null;
      if (!b?.size) return;
      if (await b.commit(pause)) ctx.dirty = true;
      if (b.removed.size) svc._syncChangeIds(meta, doc);
      this.textStats.batched += b.size; this.textStats.commits++;
    };
    for (const e of items) {
      if (batch?.has(e.ref)) await flush();   // 같은 문단이 또 오면 앞의 것을 쓴 뒤에
      if (late.has(e.ref)) { later.push(e); tick(); continue; }   // 앞 고침이 뒤로 밀린 문단 — 차례를 지킨다
      batch ??= open();
      if (!batch.run(e.ref, (box, ref) => svc.applyLiveText({ ...ctx, doc: box, meta: boxMeta, changed: new Set() }, ref, e.target, by))) {
        if (final) { later.push(e); late.add(e.ref); }
        else { await flush(); await one(e); this.textStats.single++; }
      }
      tick();
      await pause();
    }
    await flush();
    for (const e of later) { await one(e); this.textStats.single++; }
  }

  /**
   * 편집기 문서가 기준에서 가진 메모 id(Set) — liveMemoPlan 의 known. 편집기는 메모만 바뀐 판을 다시 열지 않으므로(남이 단 메모는 편집기 문서에
   * 없다) 연 판(loaded)의 메모에 이 창이 밀어 넣어 바꾼 메모를 더한 것이다 = 이 창이 지난번 밀어 넣은 문서의 메모(같은 loaded 일 때), 처음이면
   * 연 판의 메모. loaded 가 없으면(옛 편집기·시험의 직접 밀어 넣기) null(= 기준 판의 메모, 종전), 연 판의 기록 파일이 없으면 MEMO_UNKNOWN(지우지 않음)
   */
  async _memoKnown(id, { loaded, win, by, n, baseDoc }) {
    if (!loaded || loaded > n) return null;
    const kept = win != null ? this.memoKnown.get(`${id}\u0000${by}\u0000${win}`) : null;
    if (kept && kept.loaded === loaded) return kept.ids;
    let ldoc = null;
    if (loaded === n) ldoc = baseDoc;
    else { try { ldoc = await this.crs._versionDoc(id, loaded); } catch { ldoc = null; } }
    return ldoc ? new Set(this.service._engine(() => memoMap(ldoc)).keys()) : MEMO_UNKNOWN;
  }

  /** 밀어 넣은 뒤: 이 창의 편집기 문서 메모 = 보낸 문서 메모(다음 밀어 넣기의 known). 하루 지난 창은 잊는다 */
  _rememberMemos(id, { loaded, win, by, head }) {
    if (!loaded || win == null || !head) return;
    const now = Date.now();
    if (this.memoKnown.size > 500) for (const [k, v] of this.memoKnown) if (v.at < now - 24 * 3600 * 1000) this.memoKnown.delete(k);
    this.memoKnown.set(`${id}\u0000${by}\u0000${win}`, { loaded, ids: new Set(head.keys()), at: now });
  }

  /** 실시간 문서가 아니면 409 NOT_REALTIME, 수정 권한이 없으면 403 FORBIDDEN */
  _gate(meta, user) {
    if (!this.service.isRealtime(meta)) throw new ServiceError('NOT_REALTIME', '실시간 수정 문서가 아닙니다(문서 설정: 승인 후 반영) — 내 수정본에 저장하고 변경 요청으로 반영하세요', 409);
    this.service._assertCanEdit(user, meta);
  }

  /**
   * 문단을 통째로 지워도 되는가: 첫 문단(구역 속성) 아님·글/빈 문단이거나 그 밖의 것이 제 그림·표뿐(글상자 등 없음 — 편집기에서 그림·표
   * 문단을 지운 것)·메모가 달리지 않음(메모를 앞 문단 끝으로 옮기지 못하므로 그때는 글만 지우고 빈 문단을 남긴다 — §2.2-4).
   * objects(그림·표 문단 지우기)면 메모가 그 문단 안에서 시작·끝나는 것(표 칸에 단 메모 등)은 표와 함께 지운다(편집기에서도 함께 사라졌다)
   */
  _removable(doc, ce, ref, { objects = false, movable = null } = {}) {
    const m = BODY_RE.exec(ref); if (!m) return false;
    const sec = Number(m[1]); const at = Number(m[2]);
    if (at === 0) return false;
    if (!ce[sec]?.[at]) return false;
    let ok = false; try { ok = doc.plainOrObjectParagraph(ref); } catch { ok = false; }
    if (!ok) return false;
    // [hwpx-cowork] 메모가 든 문단: 메모가 모두 보낸 문서의 다른 자리로 옮겨 갔으면(편집기에서 빈 줄을 합침) 지운다 — 메모는 지우기 전에
    // 빼 두었다가(parkMemos) 끝에 보낸 자리로 다시 넣는다
    if (!objects) return !this.service._paraHasMemo(doc, ref) || memosMovable(doc, ref, movable);
    const body = `s${sec}/p${at}`; const bodyOf = (r) => (/^(s\d+\/p\d+)/.exec(String(r || '')) || [])[1] || null;
    let memos = []; try { memos = doc.memos(); } catch { return false; }
    return !memos.some((x) => (bodyOf(x.ref) === body) !== (x.endRef ? bodyOf(x.endRef) === body : bodyOf(x.ref) === body));
  }

  /**
   * [hwpx-cowork] 2026-12-16 POST /api/docs/:id/live/undo { win, redo? } — 내 작업만 되돌리기(사용자 지시 '실행 취소는 본인의 작업 영역만, 겹치면 마지막 사람만').
   * 편집기 Ctrl+Z 가 편집기 안에서 되돌릴 것이 없을 때(남의 글이 들어와 편집기 되돌리기 목록이 비었을 때) 부른다.
   *  - 되돌리기: 이 창(win = 밀어 넣기 차례 seq 의 천 단위)이 만든 내 실시간 기록 가운데 아직 되돌리지 않은 마지막 것 n 을, 기록 n → n−1 의 차이(내 고침만)를
   *    지금 문서에 거꾸로 얹어 되돌린다(같은 밀어 넣기 길 — 남이 그 뒤 고친 다른 자리는 그대로). 남이 그 뒤 같은 자리를 고쳤거나 그 문단을 지웠으면 409 UNDO_CONFLICT
   *  - 다시 실행(redo): 이 창의 마지막 되돌리기 기록을 같은 방법으로 거꾸로(그 뒤 이 창에서 새로 고친 것이 있으면 다시 실행할 것이 없다)
   * → 밀어 넣기 응답 + { undone: n } | { redone: n }. 되돌릴 기록이 없거나 그 기록 파일이 정리됐으면 409 NOTHING_TO_UNDO
   */
  async undoMine(id, { win, redo = false, user } = {}) {
    const svc = this.service;
    const w = Number(win);
    if (!Number.isSafeInteger(w) || w <= 0) throw new ServiceError('BAD_ARGS', '이 창의 번호(win)가 필요합니다', 400);
    const meta = svc._metaView(id);
    const mine = (meta.versions || []).filter((v) => v.by === user.name && (v.win === w || (Number.isSafeInteger(v.seq) && Math.floor(v.seq / 1000) === w)));
    let pick = null; let kind = 'undo';
    if (!redo) pick = [...mine].reverse().find((v) => !v.undone && !v.undoOf) || null;
    else {
      kind = 'redo';
      const last = mine[mine.length - 1];
      // 다시 실행은 이 창의 마지막 기록이 되돌리기일 때만(그 뒤 새로 고쳤으면 다시 실행 목록은 비었다 — 보통 편집기와 같다)
      if (last && last.undoOf && !last.redone) pick = last;
    }
    const nothing = () => new ServiceError('NOTHING_TO_UNDO', redo ? '다시 실행할 내 작업이 없습니다' : '되돌릴 내 작업이 없습니다(이 창에서 고친 것만 되돌립니다)', 409);
    if (!pick) throw nothing();
    const before = svc.store.versionBytes(id, pick.n - 1);
    if (!before || !svc.store.versionBytes(id, pick.n)) throw new ServiceError('NOTHING_TO_UNDO', '그 작업의 기록이 정리되어 되돌릴 수 없습니다', 409);
    const vBefore = meta.version;
    const res = await this.push(id, before, { base: pick.n, user, undo: { of: pick.n, kind, win: w } });
    // push 의 응답에는 committed 칸이 없다 — 판이 올랐는지로 가른다
    if (!(Number(res.version) > vBefore)) {
      // 되돌릴 차이가 지금 문서에 이미 없다(같은 글로 다시 고쳤거나 이미 거꾸로 됨): 기록은 남기지 않고 그 기록만 되돌린 것으로 표시한다
      // (다음 Ctrl+Z 가 같은 기록을 되풀이해 고르지 않게 — 그 앞 기록으로 넘어간다)
      await svc._tx(id, async () => {
        const meta = svc._meta(id); const t = (meta.versions || []).find((v) => v.n === pick.n);
        if (!t) return;
        if (kind === 'redo') t.redone = meta.version; else t.undone = meta.version;
        (svc.store.saveMetaQuiet || svc.store.saveMeta).call(svc.store, meta);
      });
      return { ...res, noop: true, ...(kind === 'redo' ? { redone: pick.n } : { undone: pick.n }) };
    }
    return { ...res, ...(kind === 'redo' ? { redone: pick.n } : { undone: pick.n }) };
  }

  /**
   * PUT /api/docs/:id/live?base=<n>&seq=<k>(본문 HWPX) →
   *   { version, clean, applied: { changed, inserted, deleted }(지금 ref), skipped: [{ hid, reason: 'GONE' }], conflicts: [{ ref, by, to }],
   *     unsupported(수), seq }
   * 검사 차례: 404 NO_DOC → 409 NOT_REALTIME → 403 FORBIDDEN → 400 BAD_BASE(정수 아님) → 400 EMPTY·BAD_FILE → (문서 큐 안에서 한 번 더 방식·권한)
   * → 400 BAD_BASE(지금 기록보다 큼) → 409 STALE_BASE { baseVersion: 지금 기록 }(기준 기록 파일이 정리됨).
   * conflicts: 겹쳐 보낸 글이 이긴 문단 — by = 덮어쓴 사람(보낸 사람), to = 그 문단의 지금 글을 쓴 사람(30분 안 실시간 기록, 다른 사람일 때만, 아니면 null).
   * clean = 커밋 뒤(바꿀 것이 없으면 지금) 문서의 본문·칸 글이 보낸 문서와 똑같은가
   */
  async push(id, bytes, { base, seq = null, loaded = null, user, undo = null } = {}) {
    const svc = this.service; const crs = this.crs;
    this._gate(svc._meta(id), user);
    let n = parseBase(base);
    if (!bytes || !bytes.length) throw new ServiceError('EMPTY', '보낸 문서가 비었습니다');
    let head;
    try { head = await HwpxDoc.load(bytes); } catch (e) { throw new ServiceError('BAD_FILE', `보낸 문서(HWPX)를 읽지 못했습니다: ${e.message}`); }
    if (!head.sections?.length) throw new ServiceError('BAD_FILE', '구역(section)이 없는 파일입니다');
    const by = user.name; const seqNo = parseSeq(seq);
    // ?loaded= 편집기 문서를 연 판(메모 맞추기 — _memoKnown), win = 이 창(seq 의 천 단위 — ownBase 와 같음)
    const loadedV = parseSeq(loaded) || null; const win = seqNo != null ? Math.floor(seqNo / 1000) : null;
    // 넣은 문단의 임자(ins.win — newSince)로 볼 창. 되돌리기·다시 실행은 seq 가 없어 그 창 번호를 undo.win 으로 받는다(sent 몫·메모는 전처럼 win)
    const insBy = win ?? undo?.win ?? null;
    let memoHead = null;

    const out = await svc._tx(id, async () => {
      const { doc, meta } = await svc._load(id);
      this._gate(meta, user);
      // A recovered practice session must not merge an old tab's buffered edits back into its restored document.
      // Check the original base before ownBase advances it, and the version of the document actually opened by the editor.
      const restoredAt = meta.tutorialRestoreVersion;
      if (meta.tutorialSession && Number.isInteger(restoredAt) && (n < restoredAt || (loadedV !== null && loadedV < restoredAt))) {
        throw new ServiceError('TUTORIAL_RESTORED', '연습 문서를 이 단계의 시작 상태로 되돌렸습니다. 현재 문서를 다시 열어 계속하세요.', 409,
          { baseVersion: meta.version, restoreVersion: restoredAt, reload: true });
      }
      svc._assertFileVersion(meta, n, loadedV);
      if (n > meta.version) throw new ServiceError('BAD_BASE', '보낸 기준(base)이 지금 문서보다 새것입니다 — 편집기를 다시 여세요');
      // 빈 문서가 붙여넣은 원본의 판본을 채택할 수 있다. 저장·재전송·clean 판정은
      // 모두 서버 문서의 단위로 읽되, 그 문서나 편집기가 보낸 원본은 변경하지 않는다.
      head = head.inFormattingUnitsOf(doc);
      const sentBase = n;
      n = ownBase(meta, n, seqNo, by);
      let baseDoc = doc;
      if (n !== meta.version) {
        try { baseDoc = await crs._versionDoc(id, n); } catch (e) {
          if (e instanceof ServiceError && e.code === 'NO_VERSION') {
            throw new ServiceError('STALE_BASE', '편집기의 기준 기록이 정리되어 이 창의 글을 맞출 수 없습니다 — 지금 문서를 열고 이 창에서 고친 글을 옮겨 넣으세요', 409, { baseVersion: meta.version });
          }
          throw e;
        }
      }
      // 문서 큐 안이고 보낸 문서는 이 밀어 넣기만 쓴다 — 견주는 동안 40ms 마다 다른 요청에 차례를 내준다(개체 수천 개 문서에서 1초 넘게 막혔다 —
      // 아래 큰 단계 사이에도 turn() 으로 내준다, 2026-11-10)
      const diff = await crs._diff(baseDoc, head, { flat: true, anchorFirst: true, yieldEvery: 40 });
      await turn();
      const { hunks, unsupported } = diff;
      // [hwpx-cowork] 구역 수가 바뀐 밀어 넣기(구역을 넘는 지우기·구역 나누기를 실은 붙여넣기 — docs/SECTIONS.md): diffDocs 가 두 문서를 구역 0
      // 하나로 이어 견줬다(덩어리 ref·headRef = 이은 번호, 구역 나누기 = 파일 안 secPr 조판 부호). 아래 3) 뒤까지 지금 문서·meta 주소도 이어서
      // 같은 규칙을 쓰고, 끝에 보낸 문서의 구역 경계에서 구역 파일로 다시 나눈다. 글·서식·그림을 옮겨 올 문서(src)도 이은 사본이다
      const secs = diff.sections || null;
      const src = secs ? diff.flatHead : head;
      const ctx = svc._ctx(id, doc, meta, by);
      // A pasted document may introduce styles that its current paragraphs do
      // not reference (character styles and next-style chains included).
      const styleCopy = await doc.copyStyleDefinitionsFrom(src);
      if (styleCopy.changed) {
        ctx.dirty = true; ctx.formatting = true;
        // [hwpx-cowork] 2026-12-07 편집기가 새 스타일을 목록 가운데(기관 서식 = 바탕글 다음)에 넣었으면 서버도 그 자리로 옮기고 번호를 다시 매긴다
        // (덧붙이기만 하면 다시 열 때 끝으로 돌아간다). 저장해 둔 제안의 스타일 번호도 함께 옮긴다
        const placed = svc._engine(() => doc.placeStylesLike(src, styleCopy.added));
        if (placed.changed) remapProposalStyleIds(meta, placed.map);
      }
      // [hwpx-cowork] 2026-12-09 스타일 차례만 바뀐 것(리본 [기관 서식 스타일] — 역할 스타일을 바탕글 다음부터)도 편집기 차례로 옮긴다
      // (이름 묶음이 같을 때만 — engine/formatting.js orderStylesLike). 저장해 둔 제안의 스타일 번호도 함께 옮긴다
      const ordered = svc._engine(() => doc.orderStylesLike(src));
      if (ordered.changed) { ctx.dirty = true; ctx.formatting = true; remapProposalStyleIds(meta, ordered.map); }
      await turn();
      const mode = svc._textMode(meta);   // 'final' | 'tracked'(실시간 문서)
      // 표·그림·차트·도형 변경도 변경 추적으로(2026-10-30 — '변경 추적으로' 문서, 엔진에 추적판이 있을 때): 넣음 = Insert 로 감쌈, 지움 = Delete 로
      // 감쌈(제가 추적으로 넣은 것은 그 넣음을 거절 = 바로 지움). 작성자 = 친 사람
      const trk = svc._objectTracking(meta, doc);
      // 문단 나눔도 변경 추적으로(2026-10-30 — '변경 추적으로' 문서, 엔진에 deleteBreakAfter 가 있을 때): 문단 넣기 = 앞 문단 끝 나눔에 넣음 표식,
      // 문단 지우기 = 앞 문단 끝 나눔에 지움 표식(문단은 따로 남고 최종본에서는 앞 문단과 한 문단) — 거절하면 제 문단으로 돌아오고 넣은 문단은 빈 줄 없이
      const brk = svc._breakTracking(meta, doc);
      const now = Date.now(); const at = new Date(now).toISOString();
      const objOpt = { author: by, date: new Date(now) };
      // 실시간 글 마지막 작성자: 30분 넘은 것은 잊는다
      let touch = meta.liveTouch && typeof meta.liveTouch === 'object' ? meta.liveTouch : {};
      for (const k of Object.keys(touch)) if (!(Date.parse(touch[k]?.at) > now - LIVE_TOUCH_MS)) delete touch[k];
      meta.liveTouch = touch;
      // ownBase 로 기준을 옮겼으면: 이 창이 그 사이 기록(보낸 기준 < v ≤ n)에서 넣은 문단의 개체·서식만의 차이는 서버가 옮기며 고친 꼴(표 테두리
      // 번호 등)이다 — 옛 기준 길처럼(같은 창이 넣은 문단은 글만 맞춤) 다시 옮기지 않는다(밀어 넣기마다 표를 다시 들여와 커밋이 쌓이지 않게)
      const ownInserted = (ref) => {
        const ins = n > sentBase && ref ? touch[ref]?.ins : null;
        return !!ins && ins.by === by && Number.isInteger(ins.v) && ins.v > sentBase && ins.v <= n;
      };
      const skipped = [];
      // clean(§2.2-5): 문서 큐 안에서 — 커밋한 문서(바꿀 것이 없으면 지금 문서) 글 == 보낸 문서 글
      const untouched = () => ({ version: meta.version, committed: false, clean: cleanOrLog(id, doc, head, false), skipped, unsupported: unsupported.length });
      // [hwpx-cowork] 메모: 편집기에서 지운 메모(기준에 있고 보낸 문서에 없음 — 메모가 붙은 글을 지움·메모 부호 지우기)는 서버에서도 지운다
      // (답글·연결 정리, 답글 기록은 하루 동안 memoTrash). 문단을 합쳐 다른 문단으로 옮겨 간 메모는 3)에서 빼 두었다가 끝에 다시 넣고,
      // 되돌리기로 돌아온 메모(보낸 문서에만 있음)는 보낸 문서의 메모 부호를 들여온다. 메모만 바뀐 밀어 넣기도 커밋한다(덩어리 없음)
      const known = await this._memoKnown(id, { loaded: loadedV, win, by, n, baseDoc });
      const memoSync = liveMemoPlan(svc, baseDoc, src, doc, known);
      memoHead = memoSync.head;
      const memoEvents = [];
      for (const m of memoSync.gone) {
        svc._memoEdit(ctx, m.ref, () => svc._engine(() => doc.deleteMemo(m.id)));
        svc._forgetMemo(ctx, m, m.id, by, { keep: true });
        svc.store.log(meta, by, 'memo.delete', `${m.id}(편집기에서 지움)`);
        memoEvents.push({ action: 'delete', memoId: m.id });
        ctx.dirty = true; ctx.formatting = true;
      }
      if (!hunks.length && !memoSync.back.length && !ctx.dirty) return untouched();
      // 구역을 이었다가 실패하면 meta 주소를 되돌린다(문서는 _tx 가 버린다)
      const metaBackup = secs ? structuredClone(meta) : null;
      const flat = secs ? svc._flattenLive(doc, meta) : null;
      if (flat) { touch = meta.liveTouch; await turn(); }
      let recs = [];
      const rescued = [];   // [hwpx-cowork] 2026-12-16 건진 글의 제안 번호(아래 rescues)
      try {

      // 1) 덩어리마다 자리·글 정하기(아직 문서는 그대로)
      const ce = doc.bodyEntries();
      const be = n === meta.version ? ce : secs ? diff.flatBase.bodyEntries() : await crs._versionEntries(id, n);
      // 옛 기준에서 보낸 문서: 기준 뒤에 넣은 문단은 기준 문단의 짝에서 빼고(fresh), 같은 창이 앞서 넣은 문단(own)은 다시 넣지 않고 그 문단을
      // 고친다(아니면 문단이 두 번 들어간다)
      const { fresh, own } = n === meta.version ? { fresh: new Map(), own: new Map() } : newSince(touch, ce, by, n, insBy);
      const map = cellAwareMap(fresh.size ? freshAwareMap(crs, be, ce, fresh) : crs._refMap(be, ce), be, ce);
      const imgs = new Map();   // 구역 → 기준 문단의 짝인 지금 번호(오름차순) — 문단 넣을 틈의 끝
      const gapEnd = (sec, after) => {
        if (!imgs.has(sec)) {
          const arr = []; (be[sec] || []).forEach((_, i) => { const j = map.bodyIdx(sec, i); if (j != null) arr.push(j); });
          imgs.set(sec, arr.sort((a, b) => a - b));
        }
        const nx = imgs.get(sec).find((j) => j > after);
        return nx == null ? (ce[sec]?.length ?? 0) : nx;
      };
      const used = new Set(); const anchors = new Map(); const ownSeen = []; const shadows = [];
      // 이 사람이 이 기준(n)에서 보낸 기준 문단의 지금 자리: 기준 ref → { ref: 지금 ref, h: 보낸 글 지문 } · 지금 ref → 기준 ref(본문 문단만 — 중첩 ref 는
      // 메모 쓰기로 번호가 밀려도 liveTouch 열쇠가 따라가지 않으므로 자리로 쓰지 않는다)
      const shadowIdx = new Map(); const claimed = new Map();
      // [hwpx-cowork] 2026-12-19 이 창이 이 기준(n)에서 마지막에 보낸 문단 글: 기준 ref → { ref: 지금 ref, t: 보낸 글 } — 다시 보낸 문단의 3-way 기준
      // (아래 from). 창 = seq 의 천 단위(ownBase 와 같음). 창을 모르는 밀어 넣기(되돌리기 등)는 쓰지 않는다
      const sentIdx = new Map();
      if (n !== meta.version) {
        for (const [k, v] of Object.entries(touch)) {
          const w = win != null ? v?.sent?.[by]?.[win] : null;
          if (w && w.base === n && typeof w.ref === 'string' && (typeof w.t === 'string' || typeof w.h === 'string')) {
            sentIdx.set(w.ref, { ref: k, t: typeof w.t === 'string' ? w.t : null, h: w.h ?? null, v: w.v, at: w.at, d: typeof w.d === 'string' ? w.d : null });
          }
          const s = v?.pushed?.[by];
          if (!s || s.base !== n || typeof s.ref !== 'string') continue;
          shadowIdx.set(s.ref, { ref: k, h: s.h });
          if (BODY_RE.test(k) && BODY_RE.test(s.ref)) claimed.set(k, s.ref);
        }
        // 보낸 글(t)을 적지 않은 몫: 지금 글이 보낸 글이면(지문) 지금 글, 아니면 그 기록 파일(versions/v)의 그 주소 글에 d(기록 글 → 보낸 글 편집 —
        // 그 밀어 넣기가 남의 고침과 합쳐져 기록 글이 보낸 글과 다를 때 적음)를 적용한 글 — 지문이 맞지 않으면(기록 파일이 정리됨·주소가 어긋남)
        // 쓰지 않는다(예전 규칙 — 옛 기준 글). 기록 파일은 기록 차례로 읽는다(_versionDoc 은 셋만 기억)
        const byFile = [];
        for (const [bref, e] of sentIdx) {
          if (e.t != null) continue;
          let t = null;
          try { t = doc.text(e.ref, 'final'); } catch { t = null; }
          if (t != null && textPrint(t) === e.h) e.t = t;
          else if (Number.isInteger(e.v) && typeof e.at === 'string') byFile.push([bref, e]);
          else sentIdx.delete(bref);
        }
        byFile.sort((x, y) => x[1].v - y[1].v);
        for (const [bref, e] of byFile) {
          let t = null;
          try { t = (await crs._versionDoc(id, e.v)).text(e.at, 'final'); } catch { t = null; }
          if (t != null && e.d != null) { let ops = null; try { ops = JSON.parse(e.d); } catch { ops = null; } t = Array.isArray(ops) ? applyCharOps(t, ops) : null; }
          if (t != null && textPrint(t) === e.h) e.t = t; else sentIdx.delete(bref);
        }
      }
      const edits = []; const structural = []; const formats = []; const objects = [];
      // [hwpx-cowork] 2026-12-16 사람 글 건지기(사용자 지시 — '사용자가 바꾼 내용이 지워지면 안 된다'): 이 밀어 넣기 때문에(또는 이 밀어 넣기가)
      // 사라질 사람 글 — ① 남이 지운 문단에 내가 친 글 ② 내가 지운 문단에 남이 그새 친 글 ③ 내가 통째로 새로 쓴 문단에 남이 그새 고친 글.
      // 문서는 예전 규칙 그대로 두고(지움·새로 씀이 이김), 그 글을 대상을 잃은 '요청 없는 넣기 제안'으로 남긴다 — 사람이 [새 문단으로 넣기]를 누르면
      // 그 문단이 있던 자리(문단 변화 이력)에 새 문단으로 들어간다
      const rescues = [];
      const rescue = (who, text, anchor, why) => {
        const t = String(text ?? ''); if (!t.trim() || !who) return;
        rescues.push({ who, text: MT.xmlSafe(t), anchor, why });
      };
      // [hwpx-cowork] 2026-12-16 내 작업 되돌리기(undoLive — undo = { of, kind }): 남이 그 뒤 같은 자리를 고쳤거나 그 문단을 지웠으면 되돌리지 않는다(마지막 사람만)
      const undoBlock = (ref, why) => { throw new ServiceError('UNDO_CONFLICT', `${undo.kind === 'redo' ? '다시 실행' : '되돌리기'}할 수 없습니다 — 그 뒤 다른 사람이 같은 자리(${ref || '문단'})를 ${why}. 그 부분은 마지막에 고친 사람만 바꿀 수 있습니다`, 409, { ref: ref || null }); };
      const curBefore = (ref) => { const m = BODY_RE.exec(String(ref || '')); if (!m) return null; const i = Number(m[2]); return i > 0 ? `s${m[1]}/p${i - 1}` : null; };
      // 문단 합침·가름(2단계 — 문단 나눔을 추적하는 문서): 이웃 덩어리를 나눔 변경 하나로(합침 = 나눔 지움, 가름 = 나눔 넣음 + 꼬리 옮김). 옛 기준에서
      // 다시 보낸 문서(같은 창이 넣은 문단·보낸 글 기억)는 기본 규칙으로만 — 짝을 알 수 없다
      const bpOk = n === meta.version || (!fresh.size && !shadowIdx.size && !sentIdx.size);
      const bp = brk && bpOk ? planBreaks(svc, crs, doc, ce, map, hunks, { track: true, src })
        : !brk && bpOk && mode === 'final' ? planBreaks(svc, crs, doc, ce, map, hunks, { physical: true, src }) : null;
      if (bp) structural.push(...bp.steps);
      hunks.forEach((h, order) => {
        if (bp?.used.has(order)) return;
        const p = crs._place(h, map, doc, null);
        if (h.type === 'masterText') {
          if (p.state === 'gone') { skipped.push({ hid: h.hid, reason: 'GONE' }); return; }
          if (p.kind === 'skip') return;
          const disputed = p.kind === 'conflict';
          const target = disputed ? mergePreferMine(h.baseText, MT.xmlSafe(h.newText), p.currentText) : p.target;
          if (doc.writeMasterText(p.address, target, src, h.master)) {
            ctx.dirty = true;
            ctx.formatting = true;
            ctx.changed.add(p.curRef);
            ownSeen.push({ ref: p.curRef, kind: 'changed', clashed: disputed, prev: touch[p.curRef] || null });
          }
          return;
        }
        if (h.type === 'object') {
          // 그새 남이 같은 그림·부호를 바꿨어도(conflict) 보낸 쪽이 이긴다(글 겹침과 같은 규칙). 문단이 없으면 건너뛴다
          if (p.curRef == null || p.kind === 'skip' || ownInserted(p.curRef)) return;
          objects.push({ ref: p.curRef, headRef: h.headRef, baseRef: h.ref, hid: h.hid });
          return;
        }
        if (h.type === 'format' && ownInserted(p.curRef)) return;
        if ((h.type === 'format' || (h.type === 'replace' && h.formatting)) && !ownInserted(p.curRef)) {
          if (p.kind === 'skip') return;
          if (p.kind !== 'edit') throw new ServiceError('FORMAT_CONFLICT', p.message || '서식 변경이 현재 문서와 충돌합니다.', 409, { ref: p.curRef });
          formats.push({ ref: p.curRef, target: p.target, headRef: h.headRef, hid: h.hid });
          return;
        }
        if (h.type === 'insert') {
          if (p.kind !== 'insert') { if (undo) undoBlock(h.headRef, '지웠습니다'); skipped.push({ hid: h.hid, reason: 'GONE' }); return; }
          // 같은 틈(앞 짝 문단 뒤 ~ 다음 짝 문단 앞)에 이 창이 앞서 넣은 문단이 있으면 차례대로 그 문단에 맞춘다 — 그 문단 글 =
          // 3-way(이 창이 마지막에 보낸 글, 지금 보낸 글, 지금 글: 그새 남이 고친 곳은 남긴다). 짝이 없는 새 문단은 그 틈에서 맞춘 문단 뒤에
          const ownSec = own.get(p.sec); const gap = `${p.sec}:${p.after}`;
          if (ownSec?.size) {
            const end = gapEnd(p.sec, p.after);
            let j = -1;
            for (let k = Math.max(0, p.after + 1); k < end; k++) if (ownSec.has(k) && !used.has(`${p.sec}/${k}`)) { j = k; break; }
            if (j >= 0) {
              used.add(`${p.sec}/${j}`); anchors.set(gap, j);
              const ref = `s${p.sec}/p${j}`; const mine = p.text;
              const t = touch[ref]; const was = String(t?.ins?.text ?? '');
              let cur; try { cur = doc.text(ref, 'final'); } catch { cur = mine; }
              let target = mine; let clashed = false;
              if (cur !== mine && cur !== was) {
                // [hwpx-cowork] 2026-12-19 was = 이 창이 이 문단에 마지막에 보낸 글 — 같은 자리 넣기는 내 글 먼저(아래 바꾼 문단과 같은 규칙)
                const m = merge3(was, mine, cur, KEEP_INSERTS_MINE);
                if (m.ok) target = m.text; else { target = mergePreferMine(was, mine, cur); clashed = true; }
              }
              if (target === cur) ownSeen.push({ ref, kind: 'touch', insText: mine });
              else edits.push({ ref, target, kind: 'changed', hid: h.hid, clashed, prev: clashed ? (t || null) : null, insText: mine });
              return;
            }
          }
          const a = anchors.get(gap);
          const after = a != null ? a : p.after;
          structural.push({ kind: 'insert', sec: p.sec, after, key: Math.max(0, after) + 0.5, text: p.text, order, hid: h.hid, headRef: h.headRef, objects: !!h.objects });
          return;
        }
        // 이 사람이 이 기준(n)에서 이 기준 문단(h.ref)에 보낸 적이 있으면(liveTouch[ref].pushed[사람] = { base, ref: 기준 ref, h: 보낸 글 지문 })
        // 그 문단이 지금 어디 있는지 안다(문단 넣기·지우기를 따라 옮겨진 열쇠). 본문 문단이면 글 정렬(planBody — 같은 글·빈 문단이 여럿이면 옛 기준과
        // 지금 사이에서 다른 짝을 고를 수 있다) 대신 그 자리를 쓰고, 정렬이 그 자리를 다른 기준 문단의 짝으로 주면 믿지 않는다(GONE).
        // 보낸 글이 그때와 같으면(응답을 못 받은 재시도 · 옛 기준 창이 그 뒤 손대지 않은 문단) 다시 합치지 않는다 — 옛 기준과 3-way 를 또 하면
        // 그새 남이 바로 옆에 친 글이 내 앞 고침과 한 덩어리 편집으로 잡혀 겹침(보낸 글이 이김)으로 지워질 수 있다. 같은 글인지만 보므로 같은
        // 사람의 다른 창이어도 틀리지 않는다
        const mineText = h.type === 'delete' ? '' : MT.xmlSafe(h.newText);
        const shAt = shadowIdx.get(h.ref);
        let curRef = p.curRef; let cur = p.currentText;
        if (shAt && BODY_RE.test(h.ref) && shAt.ref !== curRef) {
          let t = null; try { t = doc.text(shAt.ref, 'final'); } catch { t = null; }
          if (t != null) { curRef = shAt.ref; cur = t; }
        } else if (!shAt && curRef && claimed.has(curRef) && claimed.get(curRef) !== h.ref) { curRef = null; cur = null; }
        if (curRef == null || cur == null) {
          if (undo && h.type === 'replace') undoBlock(h.ref, '지웠습니다');
          if (h.type === 'replace') {
            skipped.push({ hid: h.hid, reason: 'GONE' });
            // ① 남이 지운 문단(또는 표 칸 문단)에 내가 친 글 — 그 문단 바로 앞에서 남은 문단 뒤가 넣을 자리
            const m = /^s(\d+)\/p(\d+)/.exec(String(h.ref || ''));
            if (m && mineText !== h.baseText) {
              const ia = map.insertAfter?.(Number(m[2]) > 0 ? `s${m[1]}/p${Number(m[2]) - 1}` : null, Number(m[1]));
              rescue(by, mineText, ia && ia.after >= 0 ? `s${ia.sec}/p${ia.after}` : null, 'gone');
            }
          }
          return;
        }   // 지울 문단이 이미 없으면 할 일 없음
        if (shAt && shAt.ref === curRef && shAt.h === textPrint(mineText)) return;
        const shadow = { ref: curRef, kind: 'shadow', baseRef: h.ref, shText: mineText };
        // [hwpx-cowork] 2026-12-19 3-way 기준: 이 창이 같은 기준에서 이 문단에 앞서 보낸 글이 있으면 그 글(지금 글과 견주면 그 뒤 남이 고친 것만 남는다).
        // 옛 기준 글로 합치면 앞서 보낸 내 글을 남이 같은 자리에 넣은 글로 읽어 keepInserts 가 내 글을 한 번 더 넣었다(ui_studio [13c] —
        // 치는 동안 두 번째 밀어 넣기, 그 사이 남의 기록이 다른 문단에 하나). 없으면 예전처럼 옛 기준 글
        const sent = sentIdx.get(h.ref);
        const resent = !!sent && sent.ref === curRef;
        const from = resent ? sent.t : h.baseText;
        // 같은 자리 넣기의 차례: 3-way 기준이 이 사람이 이 문단에 마지막에 보낸 글이면(다시 보냄 · ownBase 가 내 기록까지 옮긴 기준 —
        // pushed 지문으로 안다) 새로 친 글은 앞서 친 내 글에 잇는다(내 글 먼저). 아니면 먼저 들어온 글 먼저(12-16)
        const how = resent || textPrint(from) === touch[curRef]?.pushed?.[by]?.h ? KEEP_INSERTS_MINE : KEEP_INSERTS;
        let target; let clashed = p.reason === 'OBJECT';
        if (h.type === 'delete') {
          if (cur === from) target = '';
          else {
            const m = merge3(from, '', cur, how);
            if (m.ok) target = m.text;
            else if (undo) undoBlock(curRef, '고쳤습니다');
            else {
              target = mergePreferMine(from, '', cur); clashed = true;
              // ② 내가 지운 문단에 남이 그새 친 글 — 지움은 그대로(마지막 사람), 남의 글은 건져 둔다
              const who = touch[curRef]?.by; if (who && who !== by) rescue(who, cur, curBefore(curRef), 'deleted');
            }
          }
        } else if (cur === mineText) { shadows.push(shadow); return; }   // 이미 같은 글
        else if (cur === from) target = mineText;
        else {
          const m = merge3(from, mineText, cur, how);
          if (m.ok) target = m.text;
          else if (undo) undoBlock(curRef, '고쳤습니다');
          else {
            target = mergePreferMine(from, mineText, cur); clashed = true;   // 겹침 — 보낸 글(마지막에 친 사람)이 이긴다
            // ③ 내가 통째로 새로 쓴 문단(남은 글자 30% 미만)에 남이 그새 고친 글 — 새로 쓴 글이 이기고, 남의 판은 건져 둔다
            const who = touch[curRef]?.by;
            if (who && who !== by && renewed(from, mineText)) rescue(who, cur, curBefore(curRef), 'rewritten');
          }
        }
        const prev = clashed ? (touch[curRef] || null) : null;
        if (h.type === 'delete' && target === '') {
          const m = BODY_RE.exec(curRef);
          // 그림 문단(h.objects)은 개체를 추적하지 않는 문서면 남길 글이 없다 — 문단째 지운다(못 지우면 그림만).
          // 변경 추적(tracked) 글 문단도 문단은 없앤다(track) — 글은 3)에서 지우는 변경으로 남기고 앞 문단 끝에 붙인다. 문단을 남기면 최종본에
          // 빈 줄이 남고, 빈 문단은 남길 변경이 없어 아무것도 바뀌지 않아 편집기에서 지운 문단이 맞추기로 되살아난다.
          // 개체를 추적하는 문서(trk)면 그림·표 문단도 같다: 개체는 지우는 변경으로 감싸 앞 문단 끝에 붙인다(objects)
          if (m && this._removable(doc, ce, curRef, { objects: !!h.objects, movable: memoSync.movable })) structural.push({ kind: 'remove', sec: Number(m[1]), at: Number(m[2]), key: Number(m[2]), order, hid: h.hid, clashed, prev, track: mode === 'tracked' && (!h.objects || trk), objects: !!h.objects });
          else {
            if (cur !== '') edits.push({ ref: curRef, target: '', kind: 'deleted', hid: h.hid, clashed, prev });
            if (h.objects) objects.push({ ref: curRef, remove: true, hid: h.hid });
            shadows.push(shadow);
          }
          return;
        }
        shadows.push(shadow);
        if (target === cur) return;
        edits.push({ ref: curRef, target, kind: 'changed', hid: h.hid, clashed, prev });
      });

      // 건진 글 = 대상을 잃은 넣기 제안(메모 없이). 넣을 자리는 지금 문서 주소 — 아래 넣기·지우기가 _remapSectionsDeep 로 따라 옮긴다
      const flushRescues = () => {
        for (const r of rescues.splice(0, rescues.length)) {
          const sec = Number(/^s(\d+)/.exec(String(r.anchor || ''))?.[1] ?? 0);
          const afterRef = r.anchor || `s${sec}/p0`;
          const why = { gone: '다른 사람이 지운 문단에 친 글', deleted: '다른 사람이 지운 문단의 글', rewritten: '다른 사람이 새로 쓴 문단의 앞 글' }[r.why];
          try {
            const p = svc._proposeCore(ctx, { type: 'insert', afterRef, text: r.text, reason: `${why} — 지워지지 않게 남김([새 문단으로 넣기]로 그 자리에 넣는다)`, memo: false }, r.who);
            p.lost = true; p.lostAfter = r.anchor; p.lostWhy = r.why; p.lostAt = new Date().toISOString(); p.rescue = { why: r.why, by };
            rescued.push(p.pid);
          } catch (e) { if (!(e instanceof ServiceError) && !e?.code) throw e; }
        }
      };
      flushRescues();
      // (2026-11-03) 큰 밀어 넣기의 진행 — 보낸 창(seq 로 알아봄)의 상태 칩 '반영 중 n/m'. 1초에 한 번만 WS 로
      const prog = { done: 0, at: Date.now(), total: edits.length + formats.length + objects.length + structural.length
        + (brk ? structural.filter((s) => s.kind === 'remove' && s.track).length : 0) };
      const tick = (k = 1) => {
        prog.done += k;
        if (seqNo == null || Date.now() - prog.at < 1000) return;
        prog.at = Date.now();
        svc.hub.broadcast(id, { type: 'live', action: 'progress', seq: seqNo, by, done: Math.min(prog.done, prog.total), total: prog.total });
      };

      // 2) 글 적용(문단 수 그대로) — 작성자 = 친 사람
      // 'touch' = 이 창이 앞서 넣은 문단인데 글이 그대로, 'shadow' = 이 밀어 넣기가 보낸 문단 글(4)에서 pushed 로 적음) — 둘 다 보고하지 않는다
      recs = [...ownSeen, ...shadows, ...edits.map((e) => ({ ...e }))];
      await this._applyTexts(ctx, edits, by, tick);
      // [hwpx-cowork] 표 셀(/n) 하나가 섞여도 전체 일괄 처리를 끄지 않는다.
      // 각 문단의 자체 태그·run만 바꾸므로 부모와 셀 문단도 함께 준비할 수 있다.
      const formatRef = /^s\d+\/p\d+(?:\/n\d+)*$/;
      const batchFormats = this.batch && formats.length > 1 && formats.every(e => formatRef.test(e.ref) && formatRef.test(e.headRef)) && new Set(formats.map(e => e.ref)).size === formats.length;
      // [hwpx-cowork] 2026-12-27 서식을 한꺼번에 옮길 때는 글도 먼저 한꺼번에(서식 옮기기는 글을 모두 맞춘 뒤에 한다 — 차례는 예전과 같다)
      if (batchFormats) await this._applyTexts(ctx, formats.filter((e) => doc.text(e.ref, 'final') !== e.target), by);
      for (const e of formats) {
        if (!batchFormats && doc.text(e.ref, 'final') !== e.target) svc.applyLiveText(ctx, e.ref, e.target, by);
        if (!batchFormats) svc._engine(() => crs._copyFormatting(doc, src, e.headRef, e.ref));
        ctx.dirty = true; ctx.formatting = true; ctx.changed.add(e.ref);
        recs.push({ ref: e.ref, kind: 'changed', hid: e.hid });
        tick();
        // 대량 서식의 구역 재해석 사이에도 HTTP·IPC 생존 신호를 처리한다.
        // 문서 쓰기 큐는 계속 소유하므로 다른 쓰기와 섞이지 않는다.
        await new Promise(resolve => setImmediate(resolve));
      }
      if (batchFormats) await crs._copyFormattingBatch(doc, src, formats.map(e => ({ sourceRef: e.headRef, targetRef: e.ref })));
      // 그림 속성·조판 부호(문단 수 그대로 — 넣기·지우기 전에). 서식처럼 formatting 커밋(다른 창은 파일을 다시 연다).
      // 개체를 추적하는 문서(trk)는 넣고 지운 개체를 변경 추적으로(옮김·크기·속성은 그대로 고침 — 엔진 OBJECT_TRACK.modify)
      const objectStep = (e) => {
        if (trk) return e.remove ? doc.removeOwnObjectsTracked(e.ref, { ...objOpt, wholeParagraph: true }).count > 0 : doc.copyObjectsTracked(src, e.headRef, e.ref, objOpt).changed;
        return e.remove ? doc.removeOwnObjects(e.ref, { wholeParagraph: true }) > 0 : doc.copyObjectsFrom(src, e.headRef, e.ref);
      };
      for (const e of objects) {
        // [hwpx-cowork] 2026-12-21 B→A 표 칸 동시 편집 보존 + A 표 교체 시 바꾼 칸 작성자 기록:
        //   ① 기준 n 뒤에 다른 변경이 있었으면 표 통째 교체(copyObjectsFrom/Tracked) 전에 현재 문서의 표 칸 글·작성자(·순수 칸 XML)를 스냅샷해 두고,
        //      교체 직후 칸 단위 3-way 로 B 의 변경을 되살린다.
        //   ② A 가 같은 옛 기준에서 2연타 Enter+타이핑을 보내 doc 과 src 의 칸 문단 수가 이미 같아져 objectStep 이 false 를 돌려준 경우에도
        //      src 의 바뀐 칸 글을 doc 의 대응 칸 문단에 3-way 로 반영한다.
        //   ③ 표 교체(changed)로 A 가 실제로 글을 바꾼 칸 문단의 작성자(lt[mItem.ref])도 남겨 뒤이은 A→B 충돌 알림의 to 가 정확히 잡히게 한다.
        const bm = !e.remove && e.baseRef ? BODY_RE.exec(String(e.baseRef)) : null;
        const baseSlots = bm ? nestedSlots(be[Number(bm[1])]?.[Number(bm[2])]?.nested) : [];
        let cellSnap = null;
        if (bm && n !== meta.version && baseSlots.length) {
          const cSlots = nestedSlots(nestedOf(svc, doc, e.ref));
          if (sameSlotSig(baseSlots, cSlots)) {
            const dirtySlots = [];
            for (let g = 0; g < baseSlots.length; g++) {
              const bi = baseSlots[g].items; const ci = cSlots[g].items;
              const same = bi.length === ci.length && bi.every((x, k) => x.text === ci[k].text);
              if (same) continue;
              const xml = !trk && mode === 'final' && bi.length !== ci.length ? safeCellParasXml(svc, doc, ci) : null;
              dirtySlots.push({
                g, bItems: bi, xml,
                cItems: ci.map((x) => ({ ...x, touch: touch[x.ref] ? { ...touch[x.ref] } : null })),
              });
            }
            if (dirtySlots.length) cellSnap = { bSlots: baseSlots, cSlots, dirtySlots, parentTouch: touch[e.ref] ? { ...touch[e.ref] } : null };
          }
        }
        const changed = svc._engine(() => objectStep(e));
        tick();
        await new Promise((resolve) => setImmediate(resolve));
        if (!changed) {
          // A 가 같은 옛 기준에서 2연타를 보내 표 문단 수가 현재 doc 과 이미 같아 copyObjectsFrom 이 건너뛴 경우:
          // src 에서 바뀐 칸 글만 doc 의 같은 칸 문단에 3-way 로 반영(그사이 B 가 고친 다른 줄은 그대로 지킨다).
          if (cellSnap && e.headRef) {
            const sSlots = nestedSlots(nestedOf(svc, src, e.headRef));
            const curSlots = cellSnap.cSlots;
            if (sameSlotSig(cellSnap.bSlots, sSlots) && sameSlotSig(curSlots, sSlots)) {
              for (let g = 0; g < sSlots.length; g++) {
                const bItems = cellSnap.bSlots[g].items;
                const cItems = curSlots[g].items;
                const sItems = sSlots[g].items;
                if (cItems.length !== sItems.length) continue;
                const bPairs = alignSlot(bItems, cItems);
                const bOfC = new Map(bPairs.map(([bi, ci]) => [ci, bi]));
                for (let ci = 0; ci < cItems.length; ci++) {
                  const tText = cItems[ci].text;
                  const mText = sItems[ci].text;
                  if (mText === tText) continue;
                  const curTouch = touch[cItems[ci].ref] ? { ...touch[cItems[ci].ref] } : null;
                  const bi = bOfC.get(ci);
                  if (bi != null) {
                    const bText = bItems[bi].text;
                    const sent = sentIdx.get(bItems[bi].ref);
                    const resent = !!sent && sent.ref === cItems[ci].ref;
                    const from = resent ? sent.t : bText;
                    if (mText === from) continue;   // A 는 이 줄을 안 바꿨고 B 만 바꾼 글 → 그대로 둔다
                    let target; let clashed = false;
                    if (tText === from) target = mText;
                    else {
                      const how = resent || textPrint(from) === curTouch?.pushed?.[by]?.h ? KEEP_INSERTS_MINE : KEEP_INSERTS;
                      const merged = merge3(from, mText, tText, how);
                      if (merged.ok) target = merged.text;
                      else if (undo) undoBlock(cItems[ci].ref, '고쳤습니다');
                      else { target = mergePreferMine(from, mText, tText); clashed = true; }
                    }
                    if (target !== tText) {
                      svc.applyLiveText(ctx, cItems[ci].ref, target, by);
                      ctx.dirty = true; ctx.changed.add(cItems[ci].ref);
                      recs.push({ ref: cItems[ci].ref, kind: 'changed', hid: e.hid, clashed, prev: clashed ? curTouch : null });
                    }
                  } else {
                    // 기준에 없던 추가 문단(예: A 의 1차 Enter 새 줄에 2차 타이핑): 작성자가 A(또는 부모 표 작성자가 A)면 새 글로 갱신
                    const who = curTouch?.by || cellSnap.parentTouch?.by;
                    if (!who || who === by) {
                      svc.applyLiveText(ctx, cItems[ci].ref, mText, by);
                      ctx.dirty = true; ctx.changed.add(cItems[ci].ref);
                      recs.push({ ref: cItems[ci].ref, kind: 'changed', hid: e.hid });
                    }
                  }
                }
              }
            }
          }
          continue;
        }
        ctx.dirty = true; ctx.formatting = true; ctx.changed.add(e.ref);
        recs.push({ ref: e.ref, kind: 'changed', hid: e.hid });
        const mSlots = baseSlots.length ? nestedSlots(nestedOf(svc, doc, e.ref)) : [];
        const slotsMatch = baseSlots.length > 0 && sameSlotSig(baseSlots, mSlots);
        // 표 교체로 A 가 실제로 글을 바꾼 칸 문단(또는 새로 넣은 문단)의 작성자를 기록(뒤이은 A→B 충돌 알림의 to 가 정확히 잡히게)
        if (slotsMatch) {
          for (let g = 0; g < baseSlots.length; g++) {
            const bItems = baseSlots[g].items; const mItems = mSlots[g].items;
            const mPairs = alignSlot(bItems, mItems);
            const bOfM = new Map(mPairs.map(([bi, mi]) => [mi, bi]));
            for (let mi = 0; mi < mItems.length; mi++) {
              const bi = bOfM.get(mi);
              if (bi == null || mItems[mi].text !== bItems[bi].text) {
                recs.push({ ref: mItems[mi].ref, kind: 'cellTouch', hid: e.hid });
              }
            }
          }
        }
        if (cellSnap && slotsMatch) {
          const xmlRestores = [];
          for (const slot of cellSnap.dirtySlots) {
            const { g, bItems, cItems, xml } = slot;
            const mItems = mSlots[g].items;
            const mineUntouched = mItems.length === bItems.length && mItems.every((x, k) => x.text === bItems[k].text);
            // 케이스 I: B 가 이 칸에서 Enter/Backspace 로 문단 수를 바꿨고 A 는 이 칸을 안 건드림(예: 서로 다른 칸에서 Enter) → 뒤에서 칸 XML 복원
            if (xml && mineUntouched) {
              xmlRestores.push({ g, mItems, cItems, xml });
              continue;
            }
            // 케이스 II: 칸 문단 단위 3-way 병합(B 만 글 수정 / A·B 같은 줄 동시 수정 / A 의 2연타 재전송 포함)
            const curPairs = alignSlot(bItems, cItems);
            const minePairs = alignSlot(bItems, mItems);
            const cOfB = new Map(curPairs);
            const mOfB = new Map(minePairs);
            for (let bi = 0; bi < bItems.length; bi++) {
              const ci = cOfB.get(bi);
              if (ci == null) continue;
              const bText = bItems[bi].text;
              const tText = cItems[ci].text;
              const curTouch = cItems[ci].touch;
              const mi = mOfB.get(bi);
              if (mi == null) {
                // A 가 이 줄을 지웠는데 그사이 B 가 고침 → B 의 글을 건져 둔다
                if (tText !== bText && (!curTouch?.by || curTouch.by !== by)) rescue(curTouch?.by || cellSnap.parentTouch?.by || by, tText, curBefore(e.ref), 'deleted');
                continue;
              }
              const mItem = mItems[mi];
              const mText = mItem.text;
              const sent = sentIdx.get(bItems[bi].ref);
              const resent = !!sent && sent.ref === cItems[ci].ref;
              const from = resent ? sent.t : bText;
              if (tText === from || mText === tText) continue;
              if (mText === from) {
                // A 는 이 줄을 안 고치고 다른 줄에서 Enter/속성 변경만 함 → B 의 수정 그대로 복원(작성자도 B 유지)
                const keepBy = curTouch?.by || cellSnap.parentTouch?.by || by;
                svc.applyLiveText(ctx, mItem.ref, tText, keepBy);
                ctx.changed.add(mItem.ref);
                recs.push({ ref: mItem.ref, kind: 'cellTouch', hid: e.hid, keepAuthor: keepBy, keepAt: curTouch?.at || at, keepTouch: curTouch });
                continue;
              }
              // A 와 B 둘 다 이 줄을 고침 → 글자 단위 3-way(겹치면 보낸 글이 이기고 덮어쓰기 알림)
              const how = resent || textPrint(from) === curTouch?.pushed?.[by]?.h ? KEEP_INSERTS_MINE : KEEP_INSERTS;
              const merged = merge3(from, mText, tText, how);
              let target; let clashed = false;
              if (merged.ok) target = merged.text;
              else if (undo) undoBlock(mItem.ref, '고쳤습니다');
              else { target = mergePreferMine(from, mText, tText); clashed = true; }
              if (target !== mText) svc.applyLiveText(ctx, mItem.ref, target, by);
              ctx.changed.add(mItem.ref);
              recs.push({ ref: mItem.ref, kind: 'changed', hid: e.hid, clashed, prev: clashed ? (curTouch || null) : null });
              if (clashed && curTouch?.by && curTouch.by !== by && renewed(from, mText)) rescue(curTouch.by, tText, curBefore(e.ref), 'rewritten');
            }
            // 그사이 다른 사람(B)이 이 칸에 새로 넣은 문단이 A 의 표 교체로 빠지면 rescue 로 건진다(A 자신의 2연타 문단은 제외)
            const matchedC = new Set(curPairs.map(([, ci]) => ci));
            const mTextSet = new Set(mItems.map((x) => x.text));
            for (let ci = 0; ci < cItems.length; ci++) {
              if (matchedC.has(ci)) continue;
              const who = cItems[ci].touch?.by || cellSnap.parentTouch?.by;
              if (!who || who === by) continue;
              if (cItems[ci].text && !mTextSet.has(cItems[ci].text)) rescue(who, cItems[ci].text, curBefore(e.ref), 'deleted');
            }
          }
          // 케이스 I XML 복원: 뒤 슬롯부터 적용해야 앞 슬롯의 /nK 번호가 흔들리지 않는다
          for (let k = xmlRestores.length - 1; k >= 0; k--) {
            const { mItems, cItems, xml } = xmlRestores[k];
            try {
              svc._engine(() => {
                const first = doc.resolve(mItems[0].ref);
                const last = doc.resolve(mItems[mItems.length - 1].ref);
                if (first.sec !== last.sec || first.p.parent !== last.p.parent || first.p.container !== 'hp:tbl' || last.p.container !== 'hp:tbl') return;
                first.sec.load(first.sec.xml.slice(0, first.p.start) + xml + first.sec.xml.slice(last.p.end));
              });
            } catch { /* XML 복원 실패 시 무시하지 않고 아래에서 건진다 */
              for (const c of cItems) if (c.text && c.touch?.by && c.touch.by !== by) rescue(c.touch.by, c.text, curBefore(e.ref), 'deleted');
            }
          }
          if (xmlRestores.length) {
            const afterSlots = nestedSlots(nestedOf(svc, doc, e.ref));
            if (sameSlotSig(cellSnap.bSlots, afterSlots)) {
              for (const { g, cItems } of xmlRestores) {
                const restored = afterSlots[g].items;
                for (let idx = 0; idx < restored.length && idx < cItems.length; idx++) {
                  const t = cItems[idx].touch;
                  if (t?.by) recs.push({ ref: restored[idx].ref, kind: 'cellTouch', hid: e.hid, keepAuthor: t.by, keepAt: t.at || at, keepTouch: t });
                }
              }
            }
          }
        }
      }
      flushRescues();
      // 제가 추적으로 넣은 개체를 지우면 그 넣음을 거절한다(번호가 다시 매겨짐) — 제안의 changeIds 를 맞춘다
      if (trk && objects.length) svc._syncChangeIds(meta, doc);
      // 3) 문단 넣기·지우기: 뒤에서부터(앞 번호가 흔들리지 않게 — 같은 자리 넣기는 문서 차례가 지켜지게 큰 차례부터)
      structural.sort((a, b) => a.sec - b.sec || b.key - a.key || b.order - a.order);
      const date = new Date();
      // 합친·가른 문단의 글자·문단 모양이 보낸 문단과 다르면 옮긴다(서식 커밋 — 같으면 손대지 않음)
      const syncFormat = (ref, headRef) => {
        if (!headRef) return;
        let same = true; try { same = sameFormatting(doc, ref, src, headRef); } catch { same = true; }   // (2026-12-27) 값으로 — 지문을 만들지 않는다
        if (same) return;
        svc._engine(() => crs._copyFormatting(doc, src, headRef, ref)); ctx.formatting = true;
      };
      // 문단 나눔을 추적하는 문서(brk): 지울 문단의 글·개체 지우기를 구조를 바꾸기 전에 모두 한다(1차 — 아직 문단이 따로 있어 ref 가 그대로다.
      // 앞 문단과 묶은 뒤에 하면 묶음 안 문단마다 다시 거절·다시 지우기가 되풀이돼 연속 지우기가 O(m²) — DESIGN §4-6). 남은 것이 있는지(keep —
      // 지운 글·지운 개체·남의 변경 표식)도 이때 적어 둔다. 나눔 지우기(2차)는 아래 고리에서 뒤에서부터
      if (brk) {
        const clears = structural.filter((s) => s.kind === 'remove' && s.track);
        // (2026-11-03) 구역마다 한 번에(clearParagraphsTracked — 엔진이 흉내 낼 수 있는 문단뿐일 때, 하나씩 한 것과 같은 XML). 아니면 하나씩
        // 흉내 낼 수 없는 문단(머리말·감추기·필드 등 부호가 든 문단)이 끼면 그 문단만 하나씩 — 차례(큰 번호부터)는 그대로라 머리 항목 차례도 같다
        const clearOne = async (s) => {
          const ref = `s${s.sec}/p${s.at}`;
          svc.applyLiveText(ctx, ref, '', by);
          if (trk) { svc._engine(() => doc.removeOwnObjectsTracked(ref, { ...objOpt, wholeParagraph: true })); svc._syncChangeIds(meta, doc); }
          s.keep = svc._engine(() => doc.text(ref, 'markup') !== '' || doc.changes().some((c) => c.ref === ref));
          s.cleared = true;
          tick();
          // (2026-11-03) 하나씩이면 문단마다 구역을 다시 읽는다 — 쉬지 않으면 큰 잘라내기 동안 서버 전체(다른 문서·WebSocket·로그)가
          // 멈췄다(전체 583문단 15초). 문서 쓰기 큐는 계속 쥐므로 다른 쓰기와 섞이지 않는다
          await new Promise((resolve) => setImmediate(resolve));
        };
        for (const sec of new Set(clears.map((s) => s.sec))) {
          const items = clears.filter((s) => s.sec === sec);
          for (let i = 0; i < items.length;) {
            let j = i;
            if (this.batch && trk) while (j < items.length && doc.canClearTracked(sec, items[j].at)) j++;
            const run = items.slice(i, j);
            const keep = run.length > 1
              ? svc._engine(() => doc.clearParagraphsTracked(sec, run.map((s) => s.at), { author: by, date: new Date(), objectDate: objOpt.date })) : null;
            if (keep) {
              for (const s of run) { s.keep = keep.get(s.at); s.cleared = true; s.batched = true; }
              ctx.dirty = true;
              svc._syncChangeIds(meta, doc);
              tick(run.length);
              await new Promise((resolve) => setImmediate(resolve));
              i = j;
              continue;
            }
            const end = Math.max(j, i + 1);
            for (const s of items.slice(i, end)) await clearOne(s);
            i = end;
          }
        }
      }
      for (let structuralIndex = 0; structuralIndex < structural.length; structuralIndex++) {
        const s = structural[structuralIndex];
        // [hwpx-cowork] 최종본의 같은 틈에 붙여넣은 문단은 생성·서식을 구역마다 한 번에
        // 처리한다. 추적/문서 맨 앞/다른 구조 연산은 기존 경로를 유지한다. 그림·표·도형은
        // 기존 copyObjectsFrom을 기존 내림차순으로 호출해 자산·ID·필드 규칙을 보존한다.
        if (mode === 'final' && !brk && !trk && s.kind === 'insert' && s.after >= 0
            && s.after < doc.sections[s.sec]?.bodyParas.length && BODY_RE.test(s.headRef || '')) {
          let end = structuralIndex + 1;
          while (end < structural.length) {
            const next = structural[end];
            if (next.kind !== 'insert' || next.sec !== s.sec || next.after !== s.after || !BODY_RE.test(next.headRef || '')) break;
            end++;
          }
          if (end - structuralIndex > 1) {
            const group = structural.slice(structuralIndex, end);
            const ordered = [...group].reverse();
            // 기존 삽입→수락 경로가 남기는 작성자/추적 설정은 보존하되 임시 변경 항목은 만들지 않는다.
            if (group.some(item => item.text)) {
              doc.header.ensureAuthor(by || '?');
              if (!doc.header.trackingEnabled()) doc.header.setTracking(true);
            }
            const refs = svc._engine(() => doc.insertFinalParagraphsAfter(s.sec, s.after, ordered.map(item => item.text)));
            await crs._copyFormattingBatch(doc, src, ordered.map((item, i) => ({ sourceRef: item.headRef, targetRef: refs[i] })));
            const first = s.after + 1; const count = refs.length;
            const shift = i => i >= first ? i + count : i;
            svc._remapRefs(meta, s.sec, shift);
            for (const record of recs) record.ref = shiftRef(record.ref, s.sec, shift);
            for (let i = 0; i < group.length; i++) {
              const item = group[i]; const ref = refs[count - i - 1];
              if (item.objects) svc._engine(() => doc.copyObjectsFrom(src, item.headRef, ref));
              recs.push({ ref, kind: 'inserted', hid: item.hid, insText: item.text });
              if (i % 8 === 7) await new Promise(resolve => setImmediate(resolve));
            }
            ctx.dirty = true; ctx.formatting = true;
            tick(end - structuralIndex);
            structuralIndex = end - 1;
            continue;
          }
        }
        // (2026-11-03) 변경 추적 문서: 1차를 묶음으로 지운 문단이 잇달아 있으면 2차(앞 문단 끝 나눔 지움)도 한 번에(deleteBreaksTracked —
        // 하나씩 deleteBreakAfter 한 것과 같은 XML). 자리 옮김·기록은 아래 하나씩 길과 같다
        if (this.batch && s.kind === 'remove' && s.batched) {
          let end = structuralIndex + 1;
          while (end < structural.length && structural[end].kind === 'remove' && structural[end].batched && structural[end].sec === s.sec) end++;
          const run = structural.slice(structuralIndex, end);
          if (run.length > 1 && svc._engine(() => doc.deleteBreaksTracked(s.sec, run.map((x) => x.at), objOpt))) {
            for (let i = 0; i < run.length; i++) {
              const x = run[i];
              svc._syncChangeIds(meta, doc);
              svc._remapRefs(meta, x.sec, (j) => (j === x.at ? -1 : j > x.at ? j - 1 : j));
              for (const r of recs) r.ref = shiftRef(r.ref, x.sec, (j) => (j > x.at ? j - 1 : j));
              recs.push({ ref: `s${x.sec}/p${x.at}`, kind: 'deleted', removed: true, hid: x.hid, clashed: x.clashed, prev: x.prev });
              if (i % 32 === 31) await new Promise((resolve) => setImmediate(resolve));
            }
            ctx.dirty = true;
            tick(run.length);
            structuralIndex = end - 1;
            await new Promise((resolve) => setImmediate(resolve));
            continue;
          }
        }
        // (2026-11-03) 변경 추적 문서의 같은 틈에 붙여넣은 글 문단(개체 없음)은 한 번에(insertTrackedParagraphsAfter + 서식 묶음 —
        // 하나씩 insertParagraphAfter(trackBreak)·_copyFormatting 한 것과 같은 XML). 개체 문단은 아래 하나씩 길(같은 차례)로
        const bulkTracked = (x) => x.kind === 'insert' && !x.objects && x.after >= 0 && BODY_RE.test(x.headRef || '');
        if (this.batch && brk && trk && mode === 'tracked' && bulkTracked(s)) {
          let end = structuralIndex + 1;
          while (end < structural.length && bulkTracked(structural[end]) && structural[end].sec === s.sec && structural[end].after === s.after) end++;
          const group = structural.slice(structuralIndex, end);
          const refs = group.length > 1 ? svc._engine(() => doc.insertTrackedParagraphsAfter(s.sec, s.after, group.map((x) => x.text), { author: by, date })) : null;
          if (refs) {
            await crs._copyFormattingBatch(doc, src, group.map((x, i) => ({ sourceRef: x.headRef, targetRef: refs[i] })));
            ctx.formatting = true;
            const nb = s.after + 1; const fn = (j) => (j >= nb ? j + 1 : j);
            for (let i = 0; i < group.length; i++) {
              svc._remapRefs(meta, s.sec, fn);
              for (const r of recs) r.ref = shiftRef(r.ref, s.sec, fn);
              recs.push({ ref: `s${s.sec}/p${nb}`, kind: 'inserted', hid: group[i].hid, insText: group[i].text });
              if (i % 32 === 31) await new Promise((resolve) => setImmediate(resolve));
            }
            ctx.dirty = true;
            tick(group.length);
            structuralIndex = end - 1;
            await new Promise((resolve) => setImmediate(resolve));
            continue;
          }
        }
        if (s.kind === 'insert') {
          // 문단 나눔을 추적하는 문서면 넣은 문단의 나눔도 넣음 표식으로(trackBreak — 거절하면 앞 문단과 합쳐져 빈 줄이 남지 않는다)
          const newRef = svc._engine(() => doc.insertParagraphAfter(s.sec, s.after, s.text, { author: by, date, atStart: s.after < 0, ...(brk ? { trackBreak: true } : {}) }));
          if (s.headRef) { svc._engine(() => crs._copyFormatting(doc, src, s.headRef, newRef)); ctx.formatting = true; }
          // 넣은 문단의 그림·조판 부호(그림 문단·그림이 든 글 문단). 개체를 추적하는 문서면 넣은 개체를 Insert 로 감싼다
          if (s.headRef && s.objects) {
            svc._engine(() => (trk ? doc.copyObjectsTracked(src, s.headRef, newRef, objOpt) : doc.copyObjectsFrom(src, s.headRef, newRef)));
            if (trk) svc._syncChangeIds(meta, doc);
          }
          const nb = Number(/\/p(\d+)$/.exec(newRef)[1]);
          const fn = (i) => (i >= nb ? i + 1 : i);
          svc._remapRefs(meta, s.sec, fn);
          for (const r of recs) r.ref = shiftRef(r.ref, s.sec, fn);
          if (mode === 'final') svc._resolveIds(ctx, doc.changes().filter((c) => c.ref === newRef).map((c) => c.id), 'accept');
          recs.push({ ref: newRef, kind: 'inserted', hid: s.hid, insText: s.text });
        } else if (s.kind === 'join') {
          // 합침(2단계): 뒤에서부터 나눔만 지움 표식(deleteBreakAfter — 제가 넣은 나눔이면 그 넣음 거절 = 물리로 합침). 글은 지우고 다시 넣지 않는다 —
          // 합친 최종 문단 글을 보낸 글로(charOps 만: 순수 Backspace 면 할 일 없음). meta·recs 주소는 합침 규칙(_applyParaLog merge)으로
          for (let j = s.count - 1; j >= 0; j--) {
            const r0 = `s${s.sec}/p${s.at + j}`;
            const cnt = partCounts(doc, r0);
            // [hwpx-cowork] 2026-12-15 physical(planBreaks) — 나눔 표식 없이 뒤 문단을 붙인다(걸친 메모 부호 제자리)
            if (s.physical) svc._engine(() => doc.joinBodyParagraph(s.sec, s.at + j + 1));
            else svc._engine(() => doc.deleteBreakAfter(r0, objOpt));
            svc._syncChangeIds(meta, doc, recs);
            svc._applyParaLog(meta, { sec: s.sec, op: 'merge', at: s.at + j, ...cnt }, recs);
          }
          const ref = `s${s.sec}/p${s.at}`;
          if (svc._engine(() => doc.text(ref, 'final')) !== s.target) svc.applyLiveText(ctx, ref, s.target, by);
          syncFormat(ref, s.headRef);
          // [hwpx-cowork] 2026-12-15 걸친 필드를 물리로 붙인 뒤 부호가 보낸 문단과 다르면 맞춘다(planBreaks objSync — 받은 부호 덩어리 몫)
          if (s.objSync && s.headRef && svc._engine(() => objectStep({ ref, headRef: s.headRef }))) { ctx.dirty = true; ctx.formatting = true; ctx.changed.add(ref); }
          recs.push({ ref, kind: 'changed', hid: s.hid }, { ref, kind: 'shadow', baseRef: s.baseRef, shText: s.target });
          for (const hid of s.dels) recs.push({ ref: `s${s.sec}/p${s.at + 1}`, kind: 'deleted', removed: true, hid });
        } else if (s.kind === 'split') {
          // 가름(2단계): 뒤 자리부터 가르고(splitParagraphTracked — P머리{+¶+}, 꼬리는 추적 없이 새 문단으로) 각 부분을 보낸 글로(순수 Enter 면 할 일 없음).
          // meta·recs 주소는 가름 규칙(_applyParaLog split — 꼬리 쪽 중첩 주소도). 새 부분은 넣은 문단으로 적는다(liveTouch ins — 옛 기준 다시 보내기)
          const ref0 = `s${s.sec}/p${s.at}`;
          for (let j = s.offsets.length - 1; j >= 0; j--) {
            const r = svc._engine(() => doc.splitParagraphTracked(ref0, s.offsets[j], s.leads ? { ...objOpt, lead: s.leads[j] ?? null } : objOpt));
            // [hwpx-cowork] 2026-12-15 physical 가름 — 넣은 나눔을 곧 수락(물리 문단 둘, 나눔 표식 없음)
            if (s.physical && r?.id) svc._resolveIds(ctx, [r.id], 'accept');
            svc._syncChangeIds(meta, doc, recs);
            svc._applyParaLog(meta, { sec: s.sec, op: 'split', at: s.at, n: r?.n | 0, d: r?.d | 0, m: r?.m | 0, t: r?.t | 0, td: r?.td | 0 }, recs);
          }
          s.parts.forEach((part, j) => {
            const ref = `s${s.sec}/p${s.at + j}`;
            if (svc._engine(() => doc.text(ref, 'final')) !== part.text) svc.applyLiveText(ctx, ref, part.text, by);
            syncFormat(ref, part.headRef);
            // [hwpx-cowork] 2026-12-15 physical 가름 뒤 부호가 보낸 문단과 다르면 맞춘다(필드 시작·끝 자리 — copyObjectsFrom)
            if (s.objSync && part.headRef && svc._engine(() => objectStep({ ref, headRef: part.headRef }))) { ctx.dirty = true; ctx.formatting = true; ctx.changed.add(ref); }
            if (part.insert) recs.push({ ref, kind: 'inserted', hid: part.hid, insText: part.text });
            else recs.push({ ref, kind: 'changed', hid: part.hid }, { ref, kind: 'shadow', baseRef: part.baseRef, shText: part.text });
          });
        } else {
          const ref = `s${s.sec}/p${s.at}`;
          // 변경 추적: 글 전체를 지우는 변경(이 사람의 처리 안 된 변경은 먼저 거둠 — 내가 넣은 문단·글이면 그것으로 끝)을 남긴 뒤, 남은 것(지운 글·
          // 남의 변경 표식)이 있으면 그 문단을 앞 문단 끝에 붙이고(최종본은 앞 문단 그대로, 한글 변경 추적에는 지운 글로 보임), 없으면 문단째 지운다
          let join = false; let broke = false;
          const keep = () => svc._engine(() => doc.text(ref, 'markup') !== '' || doc.changes().some((c) => c.ref === ref));
          if (s.cleared) {
            // 2차(문단 나눔 추적 — 글·개체는 1차에서 지움): 앞 문단 끝의 나눔을 지움 표식으로(deleteBreakAfter — 제가 넣은 나눔이면 그 넣음을 거절해
            // 물리로 합치고, 남이 넣은 나눔은 수락한 뒤 지운다). 문단은 따로 남아 한/글에서는 제 줄의 지운 글로 보이고, 최종본에서는 앞 문단과
            // 한 문단(빈 줄 없음) — 나눔 지움을 거절하면 제 문단으로 돌아온다. 남은 것이 없는 문단(빈 줄)도 '문단 나눔 지움'으로 남는다(한/글처럼).
            // 그런 문단의 보낸 문서 다른 자리로 옮겨 간 메모·머리말은 옛 길처럼 빼 두었다가 옮긴다. 마지막 문단·구역 나누기 문단
            // (LAST_PARAGRAPH·SECTION_BREAK — 드물게 이미 지운 나눔 BREAK_STATE)이면 옛 길(붙이기·문단째 지우기)
            if (!s.keep) {
              parkMemos(svc, ctx, ref, memoSync);
              const hfs = svc._engine(() => doc.takeHeaderFooters(ref));
              if (hfs.length) memoSync.headerFooters.push({ list: hfs, sec: s.sec, at: s.at });
            }
            try { doc.deleteBreakAfter(`s${s.sec}/p${s.at - 1}`, objOpt); broke = true; } catch (e) {
              if (!['LAST_PARAGRAPH', 'SECTION_BREAK', 'BREAK_STATE'].includes(e?.code)) svc._engine(() => { throw e; });
            }
            join = !broke && s.keep;
          } else if (s.track) {
            svc.applyLiveText(ctx, ref, '', by);
            // 개체를 추적하는 문서: 그 문단의 보이는 개체도 지우는 변경으로 감싼다(제가 추적으로 넣은 개체는 그 넣음 거절 = 바로 지움).
            // 지운 개체가 남으면(keep — 개체 변경도 changes() 에 그 문단 ref 로 나온다) 문단을 앞 문단 끝에 붙인다(한/글에서 지운 표로 보임)
            if (trk) { svc._engine(() => doc.removeOwnObjectsTracked(ref, { ...objOpt, wholeParagraph: true })); svc._syncChangeIds(meta, doc); }
            join = keep();
          } else if (mode === 'tracked' && svc._engine(() => doc.changes().some((c) => c.ref === ref))) {
            // (개체를 추적하지 않는 엔진) 그림·표 문단에 변경 추적이 있으면(같은 밀어 넣기에서 함께 지운 뒤 문단의 지운 글이 붙어 옴 등) 그 기록을
            // 잃지 않게 그림·표만 지우고 글은 지우는 변경으로 남겨 앞 문단에 붙인다
            svc._engine(() => doc.removeOwnObjects(ref, { wholeParagraph: true }));
            svc.applyLiveText(ctx, ref, '', by); join = keep();
          }
          if (broke) { /* 나눔 지움 표식으로 묶음 — 문단은 따로 남음 */ }
          else if (join) svc._engine(() => doc.joinBodyParagraph(s.sec, s.at));
          else {
            // 지운 문단(그림·표 문단)의 그림 파일은 아무도 안 쓰면 거둔다
            let bins = []; let goneXml = ''; try { const { sec: S0, p: P0 } = doc.resolve(ref); goneXml = S0.xml.slice(P0.start, P0.end); bins = [...goneXml.matchAll(/binaryItemIDRef="([^"]+)"/g)].map((x) => x[1]); } catch { bins = []; }
            // 보낸 문서의 다른 문단으로 옮겨 간 메모는 빼 두었다가 아래에서 다시 넣는다(문단째 지우면 메모도 사라진다)
            parkMemos(svc, ctx, ref, memoSync);
            // 머리말·꼬리말이 든 줄을 앞 줄로 합쳤으면(보낸 문서에서 그 머리말이 다른 문단에) 머리말째 빼 두었다가 옮긴다
            const hfs = svc._engine(() => doc.takeHeaderFooters(ref));
            if (hfs.length) memoSync.headerFooters.push({ list: hfs, sec: s.sec, at: s.at });
            svc._engine(() => doc.removeBodyParagraph(s.sec, s.at));
            for (const b of bins) doc.removeUnusedBinary(b);
            // [hwpx-cowork] 지운 문단의 차트 부분(Chart/chartN.xml)도 아무도 안 쓰면 거둔다(engine/chart-parts.js)
            if (goneXml.includes('chartIDRef=')) doc._releaseShapeParts(goneXml);
          }
          svc._syncChangeIds(meta, doc);
          const fn = (i) => (i === s.at ? -1 : i > s.at ? i - 1 : i);
          svc._remapRefs(meta, s.sec, fn);
          for (const r of recs) r.ref = shiftRef(r.ref, s.sec, (i) => (i > s.at ? i - 1 : i));
          // 지운 문단의 ref = 그 자리(지금은 다음 문단이 차지)
          recs.push({ ref: `s${s.sec}/p${s.at}`, kind: 'deleted', removed: true, hid: s.hid, clashed: s.clashed, prev: s.prev });
        }
        ctx.dirty = true;
        tick();
        // Let health checks, WebSockets and the supervisor heartbeat run while
        // a large paste still holds this document's write lock.
        await new Promise(resolve => setImmediate(resolve));
      }
      // [hwpx-cowork] 빼 둔 메모·되돌리기로 돌아온 메모를 보낸 문서의 자리로(구역을 이었으면 이은 번호 그대로 — 다시 나누기 전에)
      if (memoSync.parked.length || memoSync.back.length) placeMemos(svc, ctx, src, memoSync, memoEvents);
      if (memoSync.headerFooters.length) placeHeaderFooters(svc, ctx, src, memoSync);
      // [hwpx-cowork] 2026-12-03 글을 바꾼 문단의 메모를 편집기 자리로(alignMemos — 메모 부호와 맞닿은 자리에 넣은 글). 변경 추적 문서는 옮기지 않는다:
      // 거기서는 메모가 지운 글(변경 추적) 쪽에 남는 꼴이 있고, 넣은 글 표식 안으로 옮긴 뒤의 수락·거절 동작을 확인하지 않았다(종전 그대로)
      if (mode === 'final') {
        const bodyOf = (r) => (/^(s\d+\/p\d+)/.exec(String(r || '')) || [])[1] || null;
        const touched = new Set(recs.filter((r) => !r.removed && (r.kind === 'changed' || r.kind === 'inserted' || r.kind === 'deleted')).map((r) => bodyOf(r.ref)).filter(Boolean));
        alignMemos(svc, ctx, src, memoSync, touched);
        hopMemos(svc, ctx, src, touched);
        alignCodes(svc, ctx, src, touched);
      }
      // [hwpx-cowork] 이었던 구역을 다시 구역 파일로 — 고쳤으면 보낸 문서의 구역 경계(보낸 문서 구역 첫 문단과 짝인 지금 문단 중 구역 나누기
      // 문단)에서, 아무것도 안 바꿨으면 원래 경계에서. meta·recs 주소도 구역별로 돌아간다
      if (flat) {
        let starts = [];
        let off = 0; const bounds = flat.sizes.map((nn) => { const b = off; off += nn; return b; });
        if (ctx.dirty) {
          off = 0; const headBounds = secs.head.map((nn) => { const b = off; off += nn; return b; });
          const pairs = planBody(doc.bodyEntries()[0] || [], diff.flatHead.bodyEntries()[0] || []).pairs;
          // 구역 나누기 맞추기: 짝 문단의 구역 나누기 유무가 보낸 문서와 다르면(구역 첫 문단에 짝지은 문단 — 그때는 첫 문단이라 덩어리로
          // 옮기지 못했다 — 등) 보낸 문단의 부호를 다시 옮긴다. 문서 첫 문단의 구역 정의는 늘 그대로
          for (const [i, j] of pairs) {
            if (i === 0) continue;
            const want = diff.flatHead.hasSectionBreak(`s0/p${j}`);
            if (doc.hasSectionBreak(`s0/p${i}`) !== want) svc._engine(() => doc.copyObjectsFrom(src, `s0/p${j}`, `s0/p${i}`));
          }
          const back = new Map(pairs.map(([i, j]) => [j, i]));
          starts = headBounds.map((j) => back.get(j)).filter((i) => i != null);
        } else starts = bounds;
        svc._unflattenLive(doc, meta, flat, starts, recs);
        // 구역 구조가 바뀐 커밋 — 다른 창은 구역 수가 달라 글만 맞출 수 없으니 서식 커밋처럼 다시 열게 한다(보낸 창은 formatVersion 으로 넘긴다)
        if (ctx.dirty) ctx.formatting = true;
      }
      } catch (e) {
        if (metaBackup) { for (const k of Object.keys(meta)) delete meta[k]; Object.assign(meta, metaBackup); }
        throw e;
      }
      if (!ctx.dirty) {
        if (rescued.length) { svc.store.saveMeta(meta); return { ...untouched(), rescued }; }
        return untouched();
      }

      // 4) 마지막 작성자 기억(§2.3) — 글이 남은 문단만(통째로 지운 문단의 것은 _remapRefs 가 버렸다). 이 창이 넣은(또는 다시 맞춘) 문단은
      //    ins = { by, win, base, text, v }(v = 그 문단을 넣은 기록 — 이 커밋이 만들 기록은 meta.version + 1; newSince), 남이 넣은 문단을 고치면 그 ins 는 그대로
      const lt = meta.liveTouch || (meta.liveTouch = {});
      const made = meta.version + 1;
      for (const r of recs) {
        if (r.removed || r.kind === 'shadow') continue;
        const old = lt[r.ref] || r.keepTouch;
        const who = r.keepAuthor || by;
        const when = r.keepAt || at;
        const insWin = who === by ? insBy : old?.ins?.win;
        const insOf = () => ({ by: who, ...(insWin != null ? { win: insWin } : {}), base: n, text: r.insText, v: r.kind === 'inserted' ? made : (Number.isInteger(old?.ins?.v) ? old.ins.v : made) });
        if (r.kind === 'touch') { if (old) lt[r.ref] = { ...old, ins: insOf() }; continue; }
        const ins = r.insText != null ? insOf() : old?.ins;
        lt[r.ref] = { by: who, at: when, ...(ins ? { ins } : {}), ...(old?.pushed ? { pushed: old.pushed } : {}), ...(old?.sent ? { sent: old.sent } : {}) };
      }
      // 이 사람이 이 기준에서 보낸 문단 글(지문) — 같은 기준에서 같은 글을 다시 보내면 건너뛴다(위 1)
      // [hwpx-cowork] 2026-12-19 그 글은 이 창(win)의 몫으로도 — 같은 창이 같은 기준에서 다시 보내면 그 글이 3-way 기준(위 1)의 from).
      // 기준이 낡은 밀어 넣기(n ≠ 지금 판 — 이 기록이 기준 바로 뒤에 붙지 않는다)만: 기준이 지금 판이면 같은 창의 다음 밀어 넣기는 ownBase 가
      // 이 기록까지 기준으로 보아 보낸 글이 기준 글에 들어 있다(그 창의 옛 몫은 지운다). v = 이 커밋이 만들 기록, at = 그 기록에서 이 문단 주소
      // (recs 는 문단 넣기·지우기를 따라 옮겨진 주소), h = 보낸 글 지문. 보낸 글은 그 기록 파일에서 다시 얻는다 — 이 커밋 뒤 그 문단 글이 보낸 글과
      // 같으면 몫은 지문만, 다르면(남의 고침과 합쳐짐 — 기록에는 합친 글) d = 기록 글 → 보낸 글 편집(charOps, 남의 고침만큼 작다), d 가 보낸 글보다
      // 크면 t = 보낸 글. d·t 는 밀어 넣기 하나에 SENT_TEXT_BUDGET·문서 전체에 SENT_TEXT_TOTAL 바이트까지(넘친 몫은 지문만 — 기록 글이 보낸 글과
      // 달라 쓰이지 않고 예전 규칙). 가장 오래 보낸 창부터 SENT_WINDOWS 넘는 것을 버리고, 문서 전체 몫은 SENT_ENTRIES_MAX 까지
      const stale = n !== meta.version;
      let textBudget = SENT_TEXT_BUDGET;
      // 문서 전체에 남은 d·t 바이트 — 이 밀어 넣기가 바꿀 몫은 아래에서 뺀다
      let textTotal = 0;
      if (stale) for (const v of Object.values(lt)) for (const ws of Object.values(v?.sent || {})) for (const e of Object.values(ws || {})) textTotal += sentBytes(e);
      for (const r of recs) {
        if (r.kind !== 'shadow') continue;
        const o = lt[r.ref] || { by, at };
        const h = textPrint(r.shText);
        const next = { ...o, pushed: { ...(o.pushed || {}), [by]: { base: n, ref: r.baseRef, h } } };
        if (win != null && typeof r.shText === 'string' && (stale || o.sent?.[by]?.[win])) {
          const mine = { ...(o.sent?.[by] || {}) };
          if (stale) {
            textTotal -= sentBytes(mine[win]);
            const e = { base: n, ref: r.baseRef, v: made, at: r.ref, h };
            let back = null; try { back = doc.text(r.ref, 'final'); } catch { back = null; }
            if (back !== r.shText) {
              const d = back != null ? JSON.stringify(charOps(back, r.shText)) : null;
              const dSize = d != null ? jsonBytes(d) : Infinity;
              const tSize = jsonBytes(r.shText);
              const room = (size) => size <= textBudget && textTotal + size <= SENT_TEXT_TOTAL;
              if (dSize < tSize && room(dSize)) { e.d = d; textBudget -= dSize; textTotal += dSize; }
              else if (room(tSize)) { e.t = r.shText; textBudget -= tSize; textTotal += tSize; }
            }
            mine[win] = e;
          } else delete mine[win];
          const keep = Object.entries(mine).sort((a, b) => (Number(b[1]?.v) || 0) - (Number(a[1]?.v) || 0)).slice(0, SENT_WINDOWS);
          const sent = { ...(o.sent || {}) };
          if (keep.length) sent[by] = Object.fromEntries(keep); else delete sent[by];
          if (Object.keys(sent).length) next.sent = sent; else delete next.sent;
        }
        lt[r.ref] = next;
      }
      // 문서 전체 sent 몫 수의 상한(SENT_ENTRIES_MAX) — 넘치면 몫이 가장 많은 사람의 가장 오래 보낸 몫부터
      if (stale) {
        const groups = new Map(); let count = 0;
        for (const [k, v] of Object.entries(lt)) for (const [who, ws] of Object.entries(v?.sent || {})) for (const [w, e] of Object.entries(ws || {})) {
          if (!groups.has(who)) groups.set(who, { who, list: [], i: 0 });
          groups.get(who).list.push({ k, w, v: Number(e?.v) || 0 }); count++;
        }
        if (count > SENT_ENTRIES_MAX) {
          for (const g of groups.values()) g.list.sort((x, y) => x.v - y.v);
          const drop = new Map();
          for (let over = count - SENT_ENTRIES_MAX; over > 0; over--) {
            let top = null;
            for (const g of groups.values()) if (g.i < g.list.length && (!top || g.list.length - g.i > top.list.length - top.i)) top = g;
            const x = top.list[top.i++];
            if (!drop.has(x.k)) drop.set(x.k, []);
            drop.get(x.k).push([top.who, x.w]);
          }
          for (const [k, pairs] of drop) {
            const sent = { ...(lt[k].sent || {}) };
            for (const [who, w] of pairs) { const ws = { ...(sent[who] || {}) }; delete ws[w]; if (Object.keys(ws).length) sent[who] = ws; else delete sent[who]; }
            const next = { ...lt[k] };
            if (Object.keys(sent).length) next.sent = sent; else delete next.sent;
            lt[k] = next;
          }
        }
      }
      // (같은 문단의 글·서식·그림/부호가 함께 바뀌면 기록이 여럿이다 — 한 번씩)
      const refsOf = (k) => [...new Set(recs.filter((r) => r.kind === k).map((r) => r.ref))].sort(cmpRef);
      const applied = { changed: refsOf('changed'), inserted: refsOf('inserted'), deleted: refsOf('deleted') };
      const conflicts = recs.filter((r) => r.clashed).map((r) => ({ ref: r.ref, by, to: r.prev && r.prev.by !== by ? r.prev.by : null }));
      svc.store.log(meta, by, 'edit.live', `${applied.changed.length}문단 변경, ${applied.inserted.length} 추가, ${applied.deleted.length} 삭제${conflicts.length ? `, 겹침 ${conflicts.length}` : ''}`);
      // 서식·그림·부호 커밋의 WS(formatting — 다른 창은 다시 연다)에 이 밀어 넣기 차례를 싣는다 — 보낸 창은 제 차례로 알아보고 넘긴다
      if (seqNo != null) {
        ctx.liveSeq = seqNo;
        // 이 기록을 만든 창의 차례(ownBase — 같은 창의 다음 밀어 넣기가 옛 기준으로 와도 이 기록까지 기준으로 본다)
        ctx.beforeSave = () => { const rec = meta.versions[meta.versions.length - 1]; if (rec && rec.n === meta.version) rec.seq = seqNo; };
      }
      ctx.skipVerify = true; // 편집기에서 사람이 한 편집 — 그 파일이 기준이라 편집 뒤 검증(server/edit-verify.js)으로 막지 않는다
      if (undo) {
        // 되돌리기·다시 실행 기록: 새 기록에 무엇을 되돌렸는지(undoOf·redoOf)와 창(win)을, 대상 기록에 되돌림 표시를
        const prevSave = ctx.beforeSave;
        ctx.beforeSave = (c) => {
          prevSave?.(c);
          const rec = meta.versions[meta.versions.length - 1];
          const target = meta.versions.find((v) => v.n === undo.of);
          if (rec && rec.n === meta.version) { rec.win = undo.win; if (undo.kind === 'redo') rec.redoOf = undo.of; else rec.undoOf = undo.of; }
          if (target) { if (undo.kind === 'redo') target.redone = meta.version; else target.undone = meta.version; }
        };
      }
      const version = await svc._finish(ctx, '실시간 편집');
      return {
        version, committed: true, clean: cleanOrLog(id, ctx.doc, head, true), applied, skipped, conflicts, unsupported: unsupported.length, memoEvents, rescued,
        ...(ctx.formatting ? { formatVersion: meta.formatVersion } : {}),
      };
    });
    this._rememberMemos(id, { loaded: loadedV, win, by, head: memoHead });

    const res = {
      version: out.version, clean: out.clean, applied: out.applied || EMPTY_APPLIED(), skipped: out.skipped || [], conflicts: out.conflicts || [],
      unsupported: out.unsupported ?? 0, ...(seqNo != null ? { seq: seqNo } : {}), ...(out.formatVersion != null ? { formatVersion: out.formatVersion } : {}),
    };
    // [hwpx-cowork] 2026-12-16 건진 글(대상을 잃은 넣기 제안)이 생겼다 — 열린 창의 제안 목록을 다시 읽게
    for (const pid of out.rescued || []) svc.hub.broadcast(id, { type: 'proposal', action: 'created', pid, by, rescued: true, version: out.version });
    if (out.rescued?.length) res.rescued = out.rescued;
    if (out.committed) {
      const a = res.applied;
      svc.hub.broadcast(id, { type: 'doc', action: 'changed', version: out.version, by, live: true, changed: a.changed, inserted: a.inserted, deleted: a.deleted, ...(seqNo != null ? { seq: seqNo } : {}) });
      for (const c of res.conflicts) if (c.to) svc.hub.broadcast(id, { type: 'doc', action: 'live-overwrite', ref: c.ref, by, to: c.to });
      for (const e of out.memoEvents || []) svc.hub.broadcast(id, { type: 'memo', ...e, by, version: out.version });
    }
    return res;
  }
}
