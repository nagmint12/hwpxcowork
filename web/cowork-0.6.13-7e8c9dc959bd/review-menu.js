// [hwpx-cowork] 2026-12-03 편집기 상단 '검토' 메뉴(한/글 2022 메뉴 > 검토·도구 상자 > 검토·메모)의 웹 앱 쪽 — 편집기(iframe)는
// 편집기 틀(.editorhost)에 단 다리 coworkReview { enabled(cmd), checked(cmd), run(cmd) } 를 부른다(파일 메뉴 coworkFiles 와 같은 꼴 —
// rhwp-studio src/ui/cowork-review-menu.ts·src/command/commands/review.ts). 감사 artifacts/menu-parity-20261202/audit/format-page-review.md §3·§4.
// 동작은 이미 있는 웹 앱 길을 그대로 쓴다: 새 메모 = Ctrl+Alt+M(memoOnSelection), 메모 지우기 = store deleteMemo, 모든 메모 표시 = 문서 옆 메모 보기,
// 변경 내용 추적 = 문서 설정 track(실시간 편집 기록), 변경 적용·취소 = store resolveChange(/changes/resolve — 교체·개체 짝은 묶음째),
// 모두 적용 = /changes/accept-all. 새로 만든 것: 모두 취소(/changes/reject-all — 옛 서버면 /changes/resolve 묶음으로 물러남), 이전/다음 메모·변경 이동.
// 순수 모듈(Vue·DOM 없음) — tests/menu_parity_review.test.mjs 가 Node 에서 바로 부른다. 화면 쪽 동작(메모 창·이동·확인 창)은 deps 로 받는다.
import { paragraphGeo, memoRange, changeRange } from './annotations.js';
import { groupChanges, visibleChanges } from './menumodel.js';

/** 편집기 review:* 명령 id(편집기 REVIEW_HOST_COMMANDS 와 같게) */
export const REVIEW_COMMANDS = Object.freeze([
  'review:memo-new', 'review:memo-delete', 'review:memo-prev', 'review:memo-next', 'review:memo-show-all',
  'review:track-changes',
  'review:change-accept', 'review:change-accept-next', 'review:change-accept-all',
  'review:change-reject', 'review:change-reject-next', 'review:change-reject-all',
  'review:change-prev', 'review:change-next',
]);

const REF_RE = /^s(\d+)\/p(\d+)((?:\/n\d+)*)$/;   // web/…/ui.js cmpRef 와 같은 규칙(ui.js 는 Vue 를 불러 여기서 쓰지 않는다)
function refKey(ref) {
  const m = REF_RE.exec(String(ref || '')); if (!m) return [Infinity];
  return [Number(m[1]), Number(m[2]), ...(m[3] ? m[3].split('/n').slice(1).map(Number) : [])];
}
/** 문단 ref 문서 순서 비교 */
export function cmpRef(a, b) {
  const x = refKey(a); const y = refKey(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { if (x[i] == null) return -1; if (y[i] == null) return 1; if (x[i] !== y[i]) return x[i] - y[i]; }
  return 0;
}
/** (ref, 자리) 차례 비교 */
const cmpPos = (a, b) => cmpRef(a.ref, b.ref) || (a.start ?? 0) - (b.start ?? 0);

/**
 * 편집기 선택(플러그인 getSelection → 지금 기준 ref) → 캐럿 자리 { ref, start, end, refs }.
 * 내가 넣은 문단(기준에 없음)은 그 앞 기준 문단 끝 — 이동은 그 뒤부터. 없거나 사라진 자리면 null
 */
export function caretOf(sel) {
  if (!sel || sel.gone) return null;
  if (sel.inserted) { const ref = sel.afterRef || sel.ref; return ref ? { ref, start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER, refs: [ref] } : null; }
  if (!sel.ref) return null;
  const start = Number(sel.start) || 0;
  const end = sel.collapsed ? start : (sel.end != null ? Number(sel.end) : start);
  const refs = Array.isArray(sel.refs) && sel.refs.length ? sel.refs : [sel.ref];
  return { ref: sel.ref, start, end, refs };
}

/** 범위 r({ ref, start, end, endRef? }) 가 캐럿·선택 c 에 닿는가(끝 자리 포함 — 캐럿이 글 바로 앞·뒤여도 그 메모·변경) */
export function touches(r, c, geo) {
  if (!r || !c) return false;
  const rRefs = r.endRef && r.endRef !== r.ref && geo?.refsBetween ? geo.refsBetween(r.ref, r.endRef) : [r.ref];
  for (let k = 0; k < rRefs.length; k++) {
    const ref = rRefs[k];
    const i = c.refs.indexOf(ref); if (i < 0) continue;
    const lo = i === 0 ? c.start : 0;
    const hi = i === c.refs.length - 1 ? c.end : Infinity;   // 여러 문단 선택이면 end 는 끝 문단 안 자리
    const rs = k === 0 ? (r.start ?? 0) : 0;
    const re = k === rRefs.length - 1 ? (r.end ?? rs) : Infinity;
    if (rs <= hi && re >= lo) return true;
  }
  return false;
}

/** 이동 대상 메모(해결된 메모는 '해결된 것 보기'일 때만) → [{ memo, range }] 문서 차례 */
export function memoStops(s) {
  const geo = paragraphGeo(s.paragraphs || []);
  const out = [];
  for (const m of s.memos || []) {
    if (!m || typeof m.ref !== 'string') continue;
    if ((m.thread?.resolved || m.resolved) && !s.showResolved) continue;   // 해결된 메모(rail.js 와 같은 판정)
    let range; try { range = memoRange(m, geo); } catch { range = { ref: m.ref, start: m.start || 0, end: m.end ?? m.start ?? 0 }; }
    out.push({ memo: m, range });
  }
  return out.sort((a, b) => cmpPos(a.range, b.range) || String(a.memo.id).localeCompare(String(b.memo.id)));
}

/** 변경 묶음(교체 = 지움+넣음, 개체 짝, 문단 나눔 묶음 — 변경 추적 탭과 같은 묶음) → [{ items, ids, range }] 문서 차례. range = 묶음 첫 자리 */
export function changeStops(s) {
  const out = [];
  for (const items of groupChanges(visibleChanges(s.changes || []))) {
    const ranges = items.map((c) => changeRange(c)).sort(cmpPos);
    const first = ranges[0];
    const last = ranges.filter((r) => r.ref === first.ref).reduce((a, r) => (r.end > a.end ? r : a), first);
    out.push({ items, ids: items.map((x) => Number(x.id)), range: { ref: first.ref, start: first.start, end: last.end, endRef: first.ref } });
  }
  return out.sort((a, b) => cmpPos(a.range, b.range));
}

/**
 * 다음/이전 자리: dir 1 = 캐럿(선택 시작)보다 뒤에서 시작하는 첫 것(inclusive 면 같은 자리도), -1 = 앞에서 시작하는 마지막 것. 캐럿이 없으면 1 = 맨 앞, -1 = 맨 끝.
 * 문서 끝·처음에서 돌아가지 않는다(null — 호출하는 쪽이 '없음'을 알린다)
 */
export function stepFrom(stops, caret, dir, { inclusive = false } = {}) {
  if (!stops.length) return null;
  if (!caret) return dir > 0 ? stops[0] : stops[stops.length - 1];
  const at = { ref: caret.ref, start: caret.start };
  if (dir > 0) return stops.find((x) => { const c = cmpPos(x.range, at); return inclusive ? c >= 0 : c > 0; }) ?? null;
  for (let i = stops.length - 1; i >= 0; i--) if (cmpPos(stops[i].range, at) < 0) return stops[i];
  return null;
}

/** 캐럿·선택에 닿는 메모(여럿이면 가장 안쪽 — 시작이 가장 늦은 것, 같으면 짧은 것) */
export function memoAt(s, caret) {
  if (!caret) return null;
  const geo = paragraphGeo(s.paragraphs || []);
  const hits = memoStops(s).filter((x) => touches(x.range, caret, geo));
  hits.sort((a, b) => -cmpPos(a.range, b.range) || ((a.range.end ?? 0) - (a.range.start ?? 0)) - ((b.range.end ?? 0) - (b.range.start ?? 0)));
  return hits[0]?.memo ?? null;
}

/** 캐럿·선택에 닿는 변경 묶음들(한/글처럼 블록 안의 변경은 함께) */
export function changesAt(s, caret) {
  if (!caret) return [];
  const geo = paragraphGeo(s.paragraphs || []);
  return changeStops(s).filter((g) => g.items.some((c) => touches(changeRange(c), caret, geo)));
}

/**
 * 변경 모두 거절. 새 서버는 POST /changes/reject-all(한 번 = 기록 하나). 그 길이 없는 서버(404, 문서 없음 NO_DOC 이 아님)면
 * /changes/resolve 묶음(100개 한도 — 엔진이 번호를 다시 매기므로 묶음마다 목록을 다시 읽는다)으로 물러난다 → 거절한 수
 */
export async function rejectAllChanges(api, base) {
  try {
    const r = await api(`${base}/changes/reject-all`, { method: 'POST' });
    return Number(r?.rejected) || 0;
  } catch (e) {
    if (!(e && e.status === 404 && e.code !== 'NO_DOC' && e.data?.error !== 'NO_DOC')) throw e;
  }
  let n = 0;
  for (let round = 0; round < 1000; round++) {
    const list = await api(`${base}/changes`);
    const ids = [...new Set((Array.isArray(list) ? list : []).map((c) => Number(c.id)))].sort((a, b) => b - a).slice(0, 100);
    if (!ids.length) break;
    await api(`${base}/changes/resolve`, { method: 'POST', body: { ids, mode: 'reject' } });
    n += ids.length;
  }
  return n;
}

/**
 * 다리 만들기. deps:
 *   d            문서 store(d.s·d.base·d.editor·d.canDecide·d.realtime·d.deleteMemo·d.resolveChange·d.patchSettings·d.refresh)
 *   ready()      이 탭이 앞에 있고 편집기가 준비됨
 *   memosOn()·toggleMemos()   문서 옆 메모 보기
 *   newMemo()    지금 선택에 메모 창(Ctrl+Alt+M 과 같은 길)
 *   focus(range) 편집기에서 그 자리로(고름)
 *   activate(a)  { kind:'memo'|'change', id } — 레일·탭 강조
 *   api·toast·toastError·confirm
 */
export function createCoworkReview(deps) {
  const { d } = deps;
  const s = d.s;
  const canDecide = () => (typeof d.canDecide === 'function' ? !!d.canDecide() : true);
  const realtime = () => (typeof d.realtime === 'function' ? !!d.realtime() : s.settings?.editMode === 'realtime');
  const say = (msg, kind) => deps.toast(msg, kind ? { kind } : undefined);
  async function caretNow() {
    let sel = null;
    try { sel = await d.editor?.getSelection?.(); } catch { sel = null; }
    return caretOf(sel ?? s.sel);
  }
  function go(stop, kind) {
    deps.activate?.({ kind, id: String(kind === 'memo' ? stop.memo.id : stop.ids[0]) });
    deps.focus(stop.range);
  }
  async function step(kind, dir, opts) {
    const stops = kind === 'memo' ? memoStops(s) : changeStops(s);
    if (!stops.length) { say(kind === 'memo' ? '문서에 메모가 없습니다' : '문서에 변경 내용이 없습니다'); return false; }
    const next = stepFrom(stops, await caretNow(), dir, opts);
    if (!next) { say(`${dir > 0 ? '다음' : '이전'} ${kind === 'memo' ? '메모가' : '변경 내용이'} 없습니다(문서 ${dir > 0 ? '끝' : '처음'})`); return false; }
    go(next, kind);
    return true;
  }
  async function resolveHere(mode, thenNext) {
    const caret = await caretNow();
    const groups = changesAt(s, caret);
    if (!groups.length) { say('커서 자리에 변경 내용이 없습니다 — 이전/다음 변경 내용으로 옮겨 가세요'); return; }
    await d.resolveChange(groups.flatMap((g) => g.items), mode);
    if (thenNext) await step('change', 1, { inclusive: true });
  }
  async function resolveAll(mode) {
    // [hwpx-cowork] 2026-12-03 건수는 변경 개수 — 이동 자리 수(changeStops: 같은 자리 지움+넣음 = 1)로 세면 4건을 처리하며
    // '3건'이라 묻게 된다(운영 점검 livecheck/RESULT.md 결함 5). 바로 뒤 서버 처리·알림(accepted·k)과 같은 단위.
    const n = (s.changes || []).length || changeStops(s).length;
    if (!n) { say('문서에 변경 내용이 없습니다'); return; }
    const verb = mode === 'accept' ? '적용(수락)' : '취소(거절)';
    if (!deps.confirm(`문서의 변경 내용 ${n}건을 모두 ${verb}할까요?`)) return;
    if (mode === 'accept') {
      const r = await deps.api(`${d.base}/changes/accept-all`, { method: 'POST' });
      await d.refresh();
      say(`변경을 모두 수락했습니다${r?.accepted != null ? ` (${r.accepted}건)` : ''}`);
    } else {
      const k = await rejectAllChanges(deps.api, d.base);
      await d.refresh();
      say(`변경을 모두 거절했습니다 (${k}건)`);
    }
  }
  async function deleteMemoHere() {
    const m = memoAt(s, await caretNow());
    if (!m) { say('커서 자리에 메모가 없습니다'); return; }
    if (!m.editable) { say('내가 단 메모만 지울 수 있습니다', 'error'); return; }
    await d.deleteMemo(m);
  }
  async function toggleTrack() {
    const on = s.settings?.track === 'tracked';
    await d.patchSettings({ track: on ? 'final' : 'tracked' });
    say(on ? '변경 내용 추적을 껐습니다(고친 글만 남깁니다)' : '변경 내용 추적을 켰습니다(고친 곳을 한글 변경 추적으로 남깁니다)');
  }

  const RUN = {
    'review:memo-new': () => deps.newMemo(),
    'review:memo-delete': deleteMemoHere,
    'review:memo-prev': () => step('memo', -1),
    'review:memo-next': () => step('memo', 1),
    'review:memo-show-all': () => deps.toggleMemos(),
    'review:track-changes': toggleTrack,
    'review:change-accept': () => resolveHere('accept', false),
    'review:change-accept-next': () => resolveHere('accept', true),
    'review:change-accept-all': () => resolveAll('accept'),
    'review:change-reject': () => resolveHere('reject', false),
    'review:change-reject-next': () => resolveHere('reject', true),
    'review:change-reject-all': () => resolveAll('reject'),
    'review:change-prev': () => step('change', -1),
    'review:change-next': () => step('change', 1),
  };

  const bridge = {
    /** 메뉴를 열 때마다 부른다 — 마지막 선택(s.sel)으로 가볍게 */
    enabled(cmd) {
      if (!RUN[cmd] || !deps.ready()) return false;
      const caret = caretOf(s.sel);
      switch (cmd) {
        case 'review:memo-new': return !!caret || !!s.sel?.inserted;
        case 'review:memo-delete': return !!memoAt(s, caret)?.editable;
        case 'review:memo-prev': case 'review:memo-next': return memoStops(s).length > 0;
        case 'review:memo-show-all': return true;
        case 'review:track-changes': return !!s.canConfigure && !!s.settings && realtime();
        case 'review:change-accept': case 'review:change-accept-next': case 'review:change-reject': case 'review:change-reject-next':
          return canDecide() && changesAt(s, caret).length > 0;
        case 'review:change-accept-all': case 'review:change-reject-all': return canDecide() && (s.changes || []).length > 0;
        case 'review:change-prev': case 'review:change-next': return changeStops(s).length > 0;
        default: return false;
      }
    },
    checked(cmd) {
      if (cmd === 'review:memo-show-all') return !!deps.memosOn();
      if (cmd === 'review:track-changes') return s.settings?.track === 'tracked';
      return false;
    },
    run(cmd) {
      if (!bridge.enabled(cmd)) return undefined;
      return Promise.resolve().then(() => RUN[cmd]()).catch((e) => deps.toastError(e));
    },
  };
  return bridge;
}
