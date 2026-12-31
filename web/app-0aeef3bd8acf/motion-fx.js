// 반영·거절 모션(2026-11-27 — 설계·시안: artifacts/apply-reject-motion-20261127/report-v2.html).
// 문서 동작에는 끼어들지 않는다: store 가 시작(start)과 결과(ok·fail)를, 편집기가 맞추기(syncing·synced)와 다시 열기(reopening·reopened)를 알리면
// 여기서는 그리기만 한다. 이 파일이 없거나 오류가 나도 반영·거절은 그대로 된다(store 가 동적 import 로 읽고, 부를 때마다 try/catch).
//  · 모션 강도는 둘: 풀 모션(기본) / 동작 줄이기 — [문서 옵션] → 화면 표시, 또는 문서 메뉴 [보기]에서 고른다(localStorage hwpx.motion = 'full' | 'reduced', 'off' 면 끔). 기기 설정은 따르지 않는다
//    — 브라우저·기기의 '동작 줄이기'·터치 화면·좁은 창과 관계없이 풀 모션이면 커서가 늘 움직인다(2026-11-28 사용자 지시. 예전에는 터치·768px 미만 창에서 커서를 뺐다)
//  · 반영이 편집기의 '문서 다시 열기'로 이어지면(그림·표·각주, 승인 방식의 모든 반영 — 2026-11-28): 그동안 지금 화면(쪽 그림 + 모션 층)을 멈춰 보이고
//    (편집기가 1쪽으로 뛰었다 돌아오는 모습을 가린다), 다시 열린 문서의 새 자리에 덮개를 씌운 뒤 멈춘 화면을 걷는다. 다시 여는 동안은 시간 제한으로 끊지 않는다
//  · 한 화면에 그리는 수를 묶는다: 틀·덮개는 동시에 12개, 커서는 8개까지. 여러 건을 한꺼번에 정하면 지금 화면에 보이는 제안만 그리고 나머지는 알림 하나로 모은다
//  · 틀·덮개·알림표는 편집기 iframe 의 #scroll-content 안 층(.cowork-fx)에 문서 좌표로 붙는다 → 휠로 넘기면 글과 함께 움직인다
//  · 제안마다 묶음 하나가 따로 돈다(서로 기다리지 않는다). 다른 제안이 반영돼 줄이 밀리면 묶음의 기준점만 다시 잰다
//  · 커서는 누른 자리(문서 옆 메모·[반영] 단추·우클릭 메뉴)에서 출발한다. 날아가는 동안만 바깥 화면에 있고 도착하면 문서 층으로 옮겨 붙는다
//  · 커서는 판정이 난 뒤에만 출발한다. 실패면 틀이 주황으로 흔들리고 알림표만 뜬다(커서 없음). 거절은 커서 없이 가로 취소선 한 줄
//  · 튜토리얼에서도 그린다(예시 답변의 반영·거절 — 2026-11-27 사용자 지시). 그동안 튜토리얼이 안내 카드·초점 테두리·가상 커서를 숨긴다:
//    튜토리얼(web/tutorial.js)이 playing() 으로 도는지 묻고, shown(제안 번호) 로 그 자리를 화면에서 보여 줬는지 물어 반영 뒤 본문 깜빡임을 되풀이하지 않는다
//  · 자리(3차, 11-27 저녁 — 실제 브라우저에서 글·표의 자리와 대조: artifacts/apply-reject-motion-20261127/work/check_regions.py):
//    - 승인 방식의 바꿈(내 수정본에 바로 넣음)은 기준 범위가 새 글을 가리키지 못한다 → 바뀌지 않은 앞·뒤 글의 자리로 새 글의 줄을 잘라 낸다(clipNew)
//    - 새로 생기는 자리(문단 넣기)는 다음 문단이 내려간 만큼으로 잰다(createdRegion). 넣기 전 자리는 글이 바뀌기 전에(첫 await 전에) 재 둔다
//    - 표·그림은 그 개체의 조판 영역(rangeRects object) + 캡션까지. 문서를 다시 여는 반영도 새 자리에 덮개 → 커서 → 걷어내기
import { proposalPlace, appliedRange } from './proposal-place.js';

const LS_KEY = 'hwpx.motion';
import { AI_RGB, cp, union, wait, play, FADE } from './motion-themes/geometry.js';
import { FRAME_CSS, TOP_CSS, createBrush } from './motion-themes/basic/theme.js';
import { activeTheme, activeOptions, resolveTheme, decorate, classify, memoryStrength, documentOrder, scaleMs } from './motion-themes/runtime.js';
import { editorServices } from './motion-themes/editor-viewport.js';
import { editorTocRows, observeEditorToc } from './motion-themes/editor-toc.js';
import { editorTextLayout, editorGlyphs, captureGlyphRuns, editorNoteRects } from './motion-themes/editor-text.js';
import { matchGlyphs, prepareTextTransition, textFocus, typingFromFinal } from './motion-themes/text-transition.js';
import { prefetchObjectSvg, prepareObjectDrawStage } from './motion-themes/object-draw.js';
import { createPreVeil, engineSnapshot } from './motion-themes/pre-veil.js';
const MAX_ACTIVE = 12;         // 한 화면에서 동시에 그리는 제안 수(틀·덮개) — 넘치는 것은 그리지 않고 알림 하나로 모은다
const CURSOR_CAP = 8;          // 동시에 띄우는 커서 수 — 넘치면 커서 없이 걷어내기만
const STAGGER = 85;            // 한꺼번에 반영할 때 커서 출발 간격(ms)
const WATCHDOG = 15000;        // 묶음 하나가 이보다 오래 남으면 지운다
const SYNC_WAIT = 30000;       // 일반 맞추기의 여유 시간. 파일을 여는 중에는 reopened 알림을 기다린다.
const FREEZE_MAX = 30000;      // 멈춘 화면을 이보다 오래 두지 않는다
const FREEZE_CSS = `.cfx-freeze { position: fixed; overflow: hidden; pointer-events: none; z-index: 8985; }
.cfx-freeze > canvas { position: absolute; }
.cfx-freeze > .cowork-fx { position: absolute; pointer-events: none; }
`;

// ── 누른 자리(커서의 출발점): 단추·메뉴 항목이면 그 가운데, 아니면 누른 점. 바깥 화면 client 좌표 ──
let lastPointer = null;
const CLICKABLE = 'button, [role="button"], [role="menuitem"], .md-item, a, .cw-mark';
const CARD = '[data-pid], .rs-item, .rc-in, .rc, .alt';
function pointerFrom(target, x, y, frame) {
  const el = target && target.closest ? target.closest(CLICKABLE) : null;
  const r = el ? el.getBoundingClientRect() : null;
  let px = r && r.width ? r.left + r.width / 2 : x; let py = r && r.height ? r.top + r.height / 2 : y;
  if (frame) { const f = frame.getBoundingClientRect(); px += f.left; py += f.top; }
  const card = !frame && target && target.closest ? target.closest(CARD) : null;
  return { x: px, y: py, t: performance.now(), card };
}
let topHooked = false;
function hookTop() {
  if (topHooked) return; topHooked = true;
  addEventListener('pointerdown', (e) => { lastPointer = pointerFrom(e.target, e.clientX, e.clientY, null); }, true);
  addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const a = document.activeElement; if (!a || a === document.body || !a.getBoundingClientRect) return;
    const r = a.getBoundingClientRect(); if (r.width && r.height) lastPointer = pointerFrom(a, r.left + r.width / 2, r.top + r.height / 2, null);
  }, true);
}
const hookedDocs = new WeakSet();

/** PPT 문서의 반영 모션(web/motion-office.js)이 같은 출발점·바깥 층을 쓴다 */
export { hookTop, topLayer };
export const pointerOrigin = () => (lastPointer && performance.now() - lastPointer.t < 6000 ? lastPointer : null);

function topLayer() {
  if (!document.getElementById('cowork-fx-top-style')) { const st = document.createElement('style'); st.id = 'cowork-fx-top-style'; st.textContent = TOP_CSS; document.head.append(st); }
  let l = document.getElementById('cowork-fx-fly');
  if (!l) { l = document.createElement('div'); l.id = 'cowork-fx-fly'; l.setAttribute('aria-hidden', 'true'); document.body.append(l); }
  return l;
}
/** 모션 강도: 'full'(기본) | 'reduced' | 'off' */
export function motionStyle() {
  let v = ''; try { v = localStorage.getItem(LS_KEY) || ''; } catch { v = memoryStrength(); }
  // 기본은 풀 모션 — 기기의 '동작 줄이기' 설정은 따르지 않는다(사용자 결정 11-27). 문서 메뉴 [보기]의 선택이 이 값을 쓴다
  return v === 'off' || v === 'reduced' ? v : 'full';
}

export function createMotion(d) {
  // 브라우저가 아니면(시험이 Node 에서 store 를 읽을 때) 만들지 않는다
  if (typeof document === 'undefined' || typeof addEventListener !== 'function') return null;
  hookTop();
  const sessions = new Map();   // 제안 번호 → 묶음
  const editorTocId = -1;  // 편집기 자체 명령의 표시 자리. 서버 제안 번호는 양수다.
  let tocSubscription = null, tocDocument = null;
  let engineViewportSubs = [], engineViewportDoc = null;
  const waiters = new Set();    // 맞추기·다시 열기를 기다리는 곳
  let cursors = 0;
  const wake = () => { for (const fn of [...waiters]) { waiters.delete(fn); try { fn(); } catch { /* 없음 */ } } };
  const nextEvent = (ms) => new Promise(resolve => {
    const finish = () => { clearTimeout(timer); waiters.delete(finish); resolve(); };
    const timer = setTimeout(finish, ms);
    waiters.add(finish);
  });

  function env() {
    try {
      const ed = d.editor; const frame = ed && ed.frame ? ed.frame() : null; const doc = frame ? frame.contentDocument : null;
      const content = doc ? doc.getElementById('scroll-content') : null; const box = doc ? doc.getElementById('scroll-container') : null;
      if (!ed || ed.ready === false || !frame || !doc || !content || !box) return null;
      return { ed, frame, doc, content, box };
    } catch { return null; }
  }
  /** 문서 층(#scroll-content 안). 문서를 다시 열면 편집기가 비우므로 쓸 때마다 확인해 다시 붙인다 */
  function layer(v) {
    if (!v.doc.getElementById('cowork-fx-style')) { const st = v.doc.createElement('style'); st.id = 'cowork-fx-style'; st.textContent = FRAME_CSS; v.doc.head.append(st); }
    let l = null; for (const n of v.content.children) if (n.classList && n.classList.contains('cowork-fx')) { l = n; break; }
    if (!l) { l = v.doc.createElement('div'); l.className = 'cowork-fx'; l.setAttribute('aria-hidden', 'true'); v.content.append(l); }
    if (!hookedDocs.has(v.doc)) {
      hookedDocs.add(v.doc);
      v.doc.addEventListener('pointerdown', (e) => { const f = env(); if (f) lastPointer = pointerFrom(e.target, e.clientX, e.clientY, f.frame); }, true);
    }
    if (tocDocument !== v.doc || !tocSubscription) {
      tocSubscription?.();
      tocDocument = v.doc;
      try { tocSubscription = observeEditorToc(editorServices(v.frame), fields => startEditorToc(v, fields)); }
      catch { tocSubscription = null; } // 예전 편집기에서도 제안 효과는 독립적으로 그린다.
    }
    if (engineViewportDoc !== v.doc) {
      for (const fn of engineViewportSubs) { try { fn(); } catch { /* 없음 */ } }
      engineViewportSubs = [];
      engineViewportDoc = v.doc;
      try {
        const bus = editorServices(v.frame)?.eventBus;
        if (bus?.on) {
          const u1 = bus.on('zoom-changed', () => { const cur = env(); if (cur) onEngineZoomOrResize(cur, 'zoom'); });
          const u2 = bus.on('viewport-resize', () => { const cur = env(); if (cur) onEngineZoomOrResize(cur, 'resize'); });
          if (typeof u1 === 'function') engineViewportSubs.push(u1);
          if (typeof u2 === 'function') engineViewportSubs.push(u2);
        }
      } catch { /* 예전 편집기 */ }
    }
    return l;
  }
  // 반영을 화면에서 보여 준 제안(제안 번호 → 때). 튜토리얼이 반영 뒤 본문 보여 주기(깜빡임)를 되풀이할지 정할 때 묻는다
  const shownAt = new Map();
  /** 끝 표시(초록 밑줄·틀)가 편집기의 보이는 영역 안에 그려졌으면 보여 준 것으로 적는다 */
  function noteShown(s) {
    if (s.kind === 'editor-toc') return;
    try {
      const v = env(); if (!v || !s.g) return;
      const b = v.box.getBoundingClientRect();
      for (const n of s.g.querySelectorAll('.cfx-done, .cfx-lock.cfx-ok')) {
        const r = n.getBoundingClientRect();
        const x1 = Math.max(r.left,b.left), x2 = Math.min(r.right,b.right);
        const y1 = Math.max(r.top,b.top), y2 = Math.min(r.bottom,b.bottom);
        if (x2 <= x1 || y2 <= y1) continue;
        const frame = v.frame.getBoundingClientRect();
        if (document.elementFromPoint(frame.left+(x1+x2)/2,frame.top+(y1+y2)/2) === v.frame) {
          shownAt.set(s.pid, performance.now()); break;
        }
      }
      for (const [pid, t] of shownAt) if (performance.now() - t > 60000) shownAt.delete(pid);
    } catch { /* 없음 */ }
  }
  // ── 다시 열기 동안 멈춘 화면(2026-11-28): 편집기가 문서를 다시 열면 1쪽 미리보기로 뛰었다가 제자리로 돌아온다. 그리던 반영이 있으면
  //    지금 보이는 쪽 그림(캔버스 복사)과 모션 층(대기 틀·덮개)을 바깥 화면의 같은 자리에 멈춰 두고, 다시 열린 문서의 새 자리에
  //    덮개·틀이 다시 그려지면(또는 잠깐 뒤) 걷어 낸다. 문서 보기 칸만 덮으므로 편집기 위쪽의 '새 버전으로 여는 중…' 알림은 그대로 보인다 ──
  let reopenBusy = 0;   // 다시 열기 중(편집기 openBody 가 알린 수 — 시작·끝이 짝)
  let frozen = null;    // { el, cap }
  // 대량 반영의 '다시 고르기'(pickAfter)가 남았다 — 그동안은 멈춘 화면을 걷지 않는다(새 글이 덮개 없이 보이는 틈을 막는다)
  let picking = 0;
  function holdPick() {
    picking++;
    let held = true;
    const cap = setTimeout(() => release(), SYNC_WAIT + FREEZE_MAX);
    function release() {
      if (!held) return; held = false; clearTimeout(cap);
      picking = Math.max(0, picking - 1);
      if (frozen && !picking) { if (![...sessions.values()].some((x) => !x.dead)) thaw(); else maybeThaw(); }
    }
    return release;
  }
  function freeze() {
    if (frozen) return;
    const v = env(); if (!v) return;
    try {
      if (!document.getElementById('cowork-fx-freeze-style')) { const st = document.createElement('style'); st.id = 'cowork-fx-freeze-style'; st.textContent = FREEZE_CSS + FRAME_CSS; document.head.append(st); }
      const f = v.frame.getBoundingClientRect(); const b = v.box.getBoundingClientRect();
      const el = document.createElement('div'); el.className = 'cfx-freeze'; el.setAttribute('aria-hidden', 'true');
      const bg = getComputedStyle(v.box).backgroundColor;
      Object.assign(el.style, { left: `${f.left + b.left}px`, top: `${f.top + b.top}px`, width: `${b.width}px`, height: `${b.height}px`, background: bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent' ? bg : '#e9ecef' });
      // 200%·고밀도 화면에서 거대한 쪽 비트맵을 층마다 복제하면 문서 열기와 커서 출발이 함께 늦어진다.
      // 실제 보이는 픽셀만 하나의 화면 크기 캔버스에 쌓는다.
      const snapshot = document.createElement('canvas');
      const density = Math.min(2,v.doc.defaultView.devicePixelRatio || 1);
      snapshot.width = Math.ceil(b.width*density); snapshot.height = Math.ceil(b.height*density);
      Object.assign(snapshot.style,{left:'0',top:'0',width:b.width+'px',height:b.height+'px'});
      const ctx = snapshot.getContext('2d');
      let pages = 0;
      const sources = [...v.content.querySelectorAll('canvas')].filter(cv => !cv.closest('.cowork-fx'))
        .sort((a,z) => Number(a.style.zIndex)-Number(z.style.zIndex));
      for (const cv of sources) {
        const r = cv.getBoundingClientRect();
        if (!(r.width > 0 && r.height > 0 && cv.width > 0 && cv.height > 0) || r.bottom <= b.top || r.top >= b.bottom || r.right <= b.left || r.left >= b.right) continue;
        const x=Math.max(r.left,b.left), y=Math.max(r.top,b.top);
        const w=Math.min(r.right,b.right)-x, h=Math.min(r.bottom,b.bottom)-y;
        try {
          ctx.drawImage(cv,(x-r.left)*cv.width/r.width,(y-r.top)*cv.height/r.height,w*cv.width/r.width,h*cv.height/r.height,
            (x-b.left)*density,(y-b.top)*density,w*density,h*density);
          pages++;
        } catch { /* 보존할 수 없는 층 */ }
      }
      if (!pages) return;   // 쪽 그림을 얻지 못했다(다른 그리기 방식 등) — 멈추지 않는다(예전처럼)
      el.append(snapshot);
      let fx = null; for (const n of v.content.children) if (n.classList && n.classList.contains('cowork-fx')) { fx = n; break; }
      if (fx) {
        const cl = v.content.getBoundingClientRect(); const copy = fx.cloneNode(true);
        for (const n of [...copy.querySelectorAll('.cfx-cur, .cfx-stamp')]) n.remove();   // 커서·알림표는 다시 열린 뒤 새로 온다
        Object.assign(copy.style, { left: `${cl.left - b.left}px`, top: `${cl.top - b.top}px`, width: `${cl.width}px`, height: `${cl.height}px` });
        el.append(copy);
      }
      document.body.append(el);
      frozen = { el, cap: setTimeout(() => thaw(), FREEZE_MAX) };
    } catch { /* 멈춤 없이 예전처럼 */ }
  }
  function thaw() {
    const fz = frozen; if (!fz) return;
    frozen = null; clearTimeout(fz.cap);
    play(fz.el, FADE, { duration: 160, easing: 'ease-out' }).then(() => { try { fz.el.remove(); } catch { /* 없음 */ } });
  }
  /** 다시 열린 뒤: 그리던 반영이 모두 새 자리에 다시 그려졌거나(덮개·틀) 끝났으면 멈춘 화면을 걷는다 */
  function maybeThaw() {
    if (!frozen || reopenBusy > 0 || picking > 0) return;
    for (const s of sessions.values()) {
      if (s.dead || s.idle || s.kind !== 'apply' || !s.reopened) continue;
      if (!(s.g && s.g.isConnected && s.g.childElementCount)) return;
    }
    requestAnimationFrame(() => thaw());
  }
  // 편집기 안에서 누른 자리(우클릭 메뉴·여백 표식)도 출발점이 되게 — 편집기가 준비되면 한 번 건다
  let tries = 0;
  const hookTimer = setInterval(() => {
    const v = env();
    if (v) layer(v);
    if (tocSubscription || ++tries > 90) clearInterval(hookTimer);
  }, 500);

  // ── 제안 → 문서 범위 ──
  function preRange(p) {
    const type = p.type || 'replace';
    if (type === 'replace' || type === 'format') {
      if (Number.isInteger(p.start) && Number.isInteger(p.end) && p.end > p.start) return { ref: p.ref, start: p.start, end: p.end };
      const t = String(d.textOf ? d.textOf(p.ref) : ''); const find = String(p.find ?? '');
      if (find) {
        let at = -1; let from = 0;
        for (let k = 0; k < (p.occurrence || 1); k++) { at = t.indexOf(find, from); if (at < 0) break; from = at + 1; }
        if (at >= 0) { const s0 = cp(t.slice(0, at)); return { ref: p.ref, start: s0, end: s0 + cp(find) }; }
      }
      return p.ref ? { ref: p.ref } : null;
    }
    const place = proposalPlace(p);
    if (!place.ref) return null;
    // 표 고치기·그림 교체: 글이 아니라 그 개체의 실제 영역
    if (!place.after && !place.endRef) { const o = objectOf(p, place.ref); if (o) return o; }
    return { ref: place.ref, ...(place.endRef ? { endRef: place.endRef } : {}), ...(place.after ? { after: true } : {}) };
  }
  /** 표·그림·그림 캡션 제안이 가리키는 개체(편집기에 '이 문단의 n번째 표·그림'으로 묻는다). 그 밖의 제안은 null */
  function objectOf(p, ref) {
    const type = p.type || 'replace';
    if (type === 'figure') return { ref, object: 'image', objectIndex: Math.max(0, (Number(p.figure && p.figure.replace && p.figure.replace.n) || 1) - 1) };
    if (type === 'table' || type === 'table_edit') {
      const key = /^(s\d+\/p\d+(?:\/n\d+)*)#t(\d+)$/.exec(String(p.tableKey || p.ref || ''));
      return { ref: type === 'table_edit' && key ? key[1] : ref, object: 'table', objectIndex: key ? Number(key[2]) : 0 };
    }
    if (type === 'page_layout') {
      const fig = (p.pageLayout?.ops || []).find((op) => op?.op === 'figure_edit' && op.figure);
      const fm = fig && /^(s\d+\/p\d+(?:\/[nd]\d+)*)#(\d+)$/.exec(String(fig.figure));
      if (fm) return { ref: fm[1], object: 'image', objectIndex: Math.max(0, Number(fm[2]) - 1) };
    }
    return null;
  }
  function zoomOf(v) {
    try {
      const z = Number(editorServices(v?.frame)?.getViewportManager()?.getZoom());
      return Number.isFinite(z) && z > 0.1 ? Math.max(0.25, Math.min(4, z)) : 1;
    } catch { return 1; }
  }
  function isNoteRef(ref) {
    try {
      const c = d.byRef?.(ref)?.container;
      return c === 'hp:footNote' || c === 'hp:endNote';
    } catch { return false; }
  }
  function captionRefsFor(hostRef, explicit = null) {
    const out = [];
    const seen = new Set();
    const push = (r) => { if (r && !seen.has(r) && (!d.byRef || d.byRef(r))) { seen.add(r); out.push(r); } };
    if (explicit) push(explicit);
    const list = Array.isArray(d.s?.paragraphs) ? d.s.paragraphs : [];
    for (const para of list) {
      if (!para?.ref || para.parent !== hostRef) continue;
      if (para.container === 'hp:caption' || /캡션/.test(String(para.where || ''))) push(para.ref);
    }
    return out;
  }
  /** 문단 내 개체(표·그림·도형·차트)의 실제 조판 사각형 — delete_objects·figure_edit 보조 측정용 */
  function controlRects(v, ref, kinds = null) {
    try {
      const m = /^s(\d+)\/p(\d+)$/.exec(String(ref || ''));
      if (!m) return [];
      const sec = Number(m[1]), para = Number(m[2]);
      const svc = editorServices(v.frame);
      const vm = svc?.getViewportManager(), vs = svc?.getInputHandler()?.virtualScroll, wasm = svc?.wasm;
      if (!vm || !vs || !wasm?.getPageControlLayout) return [];
      const z = zoomOf(v), cw = v.content.clientWidth;
      const allow = Array.isArray(kinds) && kinds.length ? new Set(kinds.map((k) => (k === 'figure' ? 'image' : k))) : null;
      const out = [];
      for (let page = 0; page < wasm.pageCount; page++) {
        const left = vs.getPageLeftResolved(page, cw), top = vs.getPageOffset(page);
        for (const c of wasm.getPageControlLayout(page).controls || []) {
          if (c.secIdx !== sec || c.paraIdx !== para || c.cellIdx != null || c.noteRef || c.headerFooter) continue;
          if (allow && !allow.has(c.type) && !(allow.has('shape') && !['table', 'image'].includes(c.type))) continue;
          if (!(c.w > 0.5) || !(c.h > 0.5)) continue;
          out.push({ x: left + c.x * z, y: top + c.y * z, w: c.w * z, h: c.h * z });
        }
      }
      return out;
    } catch { return []; }
  }
  function pageBandOf(v, where = 'top') {
    try {
      const c = v.content.getBoundingClientRect();
      const b = v.box.getBoundingClientRect();
      const midY = (b.top + b.bottom) / 2;
      let hit = null, best = Infinity;
      for (const cv of v.content.querySelectorAll('canvas')) {
        if (cv.closest('.cowork-fx')) continue;
        const r = cv.getBoundingClientRect();
        if (r.width < 120 || r.height < 120) continue;
        const dist = Math.abs((r.top + r.bottom) / 2 - midY);
        if (dist < best) { best = dist; hit = r; }
      }
      if (!hit) return [];
      const x = hit.left - c.left + hit.width * 0.08;
      const w = hit.width * 0.84;
      const h = Math.max(18, Math.min(44, hit.height * 0.065));
      if (where === 'bottom') return [{ x, y: hit.bottom - c.top - h - Math.max(14, hit.height * 0.03), w, h }];
      if (where === 'page') return [{ x: hit.left - c.left + hit.width * 0.06, y: hit.top - c.top + hit.height * 0.06, w: hit.width * 0.88, h: hit.height * 0.88 }];
      return [{ x, y: hit.top - c.top + Math.max(14, hit.height * 0.03), w, h }];
    } catch { return []; }
  }
  /** 다음 문단의 주소(본문이면 다음 본문 문단, 칸·글상자 안이면 그 안의 다음 문단). 없으면 null */
  function nextRefOf(ref, step = 1) {
    const m = /^(.*[pn])(\d+)$/.exec(String(ref || '')); if (!m) return null;
    const next = `${m[1]}${Number(m[2]) + step}`;
    if (Number(m[2]) + step < 0) return null;
    try { return !d.byRef || d.byRef(next) ? next : null; } catch { return null; }
  }
  /** 반영 뒤의 자리 — store 가 다시 읽은 제안으로(아직이면 null) */
  function postRange(p0) {
    const p = (d.proposal && d.proposal(p0.pid)) || p0;
    if (p.status !== 'applied') return null;
    if ((p.type || 'replace') === 'replace' && p.appliedRange) {
      const r = appliedRange(p, d.byRef ? d.byRef(p.appliedRange.ref) : null, d.s && d.s.paraVersion);
      if (r && (r.end > r.start || isNoteRef(r.ref) || p.replace === '')) return r;
    }
    const place = proposalPlace(p, d.editor?.baseVersion);
    return place.ref && !place.gone ? { ref: place.ref, ...(place.endRef ? { endRef: place.endRef } : {}), ...(place.after ? { after: true } : {}) } : null;
  }
  /** 맞추기 직후(store 가 아직 다시 읽기 전) 새 글의 자리를 어림한다 — 한 줄 바꿈만 */
  function guessPost(s) {
    const p = s.p; const r = s.range;
    if ((p.type || 'replace') === 'replace' && r && r.start != null && typeof p.replace === 'string' && !p.replace.includes('\n') && p.replace) return { ref: r.ref, start: r.start, end: r.start + cp(p.replace) };
    return r;
  }
  /**
   * 편집기에 묻는 자리 → #scroll-content 좌표 사각형(스크롤해도 값이 변하지 않는다). 같은 시각 줄(글씨 크기가 섞인 줄 포함)은 하나로 합친다.
   * 편집기는 부르는 그 순간의 조판으로 답한다(await 는 답을 받는 것뿐) — 글이 바뀌기 전의 자리는 바뀌기 전에 불러 둔다
   */
  async function rawRects(v, q) {
    let rs = [];
    try {
      if (typeof v.ed.rangeRects === 'function') rs = await v.ed.rangeRects(q);
      else { const cw = v.frame.contentWindow && v.frame.contentWindow.rhwpCowork; rs = cw && cw.rangeRects ? await cw.rangeRects(q) : []; }
    } catch { rs = []; }
    const z = zoomOf(v);
    const c = v.content.getBoundingClientRect();
    const out = [];
    for (const r of Array.isArray(rs) ? rs : []) {
      if (!r || !(r.w > 0.5) || !(r.h > 0.5)) continue;
      const b = { x: r.x - c.left, y: r.y - c.top, w: r.w, h: r.h };
      const last = out[out.length - 1];
      if (last) {
        const lastBot = last.y + last.h, bBot = b.y + b.h;
        const overlap = Math.min(lastBot, bBot) - Math.max(last.y, b.y);
        const minH = Math.min(last.h, b.h);
        const sameLine = (Math.abs(last.y - b.y) < Math.max(3, 3 * z) && Math.abs(last.h - b.h) < Math.max(6, 6 * z))
          || (overlap > minH * 0.25 && Math.abs(lastBot - bBot) <= Math.max(7 * z, minH * 0.7) && b.x >= last.x - 4 * z);
        if (sameLine) {
          const x1 = Math.min(last.x, b.x), x2 = Math.max(last.x + last.w, b.x + b.w);
          const y1 = Math.min(last.y, b.y), y2 = Math.max(lastBot, bBot);
          last.x = x1; last.y = y1; last.w = x2 - x1; last.h = y2 - y1;
          continue;
        }
      }
      out.push(b);
    }
    return out;
  }
  /** 글·개체가 실제로 차지하는 사각형인가(배율 비례 기준 — 50% 배율 10pt 글줄도 정상 인식하고 2px 캐럿은 걸러낸다) */
  const big = (rs, z = 1) => rs.some((r) => r.w >= Math.max(4, 10 * z) && r.h >= Math.max(3.5, 7 * z));
  /** 각주·미주 범위 보강: 미주나 0폭 각주 캐럿도 실제 쪽 조판 런에서 글줄 사각형을 복원한다 */
  async function expandNoteRects(v, out, range, hintText = '', z = 1) {
    if (big(out, z)) return out;
    if (out.length) {
      const recovered = editorNoteRects(v, out[0], hintText || (d.textOf ? d.textOf(range.ref) : ''), z);
      if (recovered.length) return recovered;
      return [{ x: out[0].x, y: out[0].y, w: Math.max(24 * z, out[0].h * 1.4), h: out[0].h }];
    }
    if (range.start != null || range.end != null) {
      const whole = await rawRects(v, { ref: range.ref });
      if (whole.length) return expandNoteRects(v, whole, { ref: range.ref }, hintText, z);
    }
    const parent = d.byRef?.(range.ref)?.parent;
    if (parent) {
      const host = await rawRects(v, { ref: parent });
      if (host.length) return host;
    }
    return [];
  }
  /** 범위 → 사각형. 개체 범위는 그 개체의 조판 영역, after 범위는 그 문단 아래의 가는 선 */
  async function measure(v, range, hintText = '') {
    if (!range || !range.ref) return [];
    const z = zoomOf(v);
    if (range.after) { const pr = await probeAround(v, range.ref); return pr.a.length ? [stripOf(pr)] : []; }
    if (range.object) {
      const o = await rawRects(v, { ref: range.ref, object: range.object, objectIndex: range.objectIndex || 0 });
      if (big(o, z)) return o;   // 못 찾으면(칸 안 표 등) 그 문단 자리로
    }
    const q = { ref: range.ref };
    if (range.start != null) q.start = range.start;
    if (range.end != null) q.end = range.end;
    if (range.endRef && range.endRef !== range.ref) { q.endRef = range.endRef; if (q.end == null) q.end = cp(d.textOf ? d.textOf(range.endRef) : ''); }
    const out = await rawRects(v, q);
    if (isNoteRef(range.ref)) return expandNoteRects(v, out, range, hintText, z);
    // 개체만 있는 문단 전체(글 사각형이 캐럿 크기): 그 문단의 표·그림·도형 영역으로
    if (range.start == null && range.end == null && !range.endRef && !range.object && !big(out, z)) {
      const o = await objectRects(v, range.ref);
      if (o) return o;
    }
    return out;
  }
  /** 그 문단의 첫 표(없으면 첫 그림, 없으면 컨트롤 레이아웃)의 조판 영역 */
  async function objectRects(v, ref, kinds = null) {
    const z = zoomOf(v);
    const list = Array.isArray(kinds) && kinds.length
      ? [...new Set(kinds.map((k) => (k === 'figure' ? 'image' : k)).filter((k) => k === 'table' || k === 'image'))]
      : ['table', 'image'];
    for (const object of list) { const o = await rawRects(v, { ref, object, objectIndex: 0 }); if (big(o, z)) return o; }
    const ctrl = controlRects(v, ref, kinds);
    return big(ctrl, z) ? ctrl : null;
  }
  /** MCP 특수 제안(캡션 추가·이동·제거, page_layout, edit_batch, delete_objects)의 실제 조판 영역 측정 */
  async function measureSpecial(v, p, applied, preAbs = null) {
    const z = zoomOf(v);
    const type = p?.type || 'replace';
    if (type === 'table_edit') {
      const ops = Array.isArray(p.tableEdit?.ops) ? p.tableEdit.ops : [];
      const capOp = ops.some((o) => o?.op === 'table' && (o.caption != null || o.caption_position != null || o.caption_align != null || o.caption_width_mm != null));
      const spec = objectOf(p, p.ref);
      let base = spec ? await rawRects(v, spec) : [];
      if (!big(base, z) && p.tableKey && Array.isArray(d.s?.paragraphs)) {
        // 칸 안 표(중첩 표): 칸 문단들의 조판 사각형을 합쳐 표 영역을 복원한다
        const cells = d.s.paragraphs.filter((x) => x?.cell?.table === p.tableKey).slice(0, 12);
        const got = (await Promise.all(cells.map((x) => rawRects(v, { ref: x.ref })))).flat();
        if (got.length) base = [union(got)];
      }
      if (capOp) {
        const host = spec?.ref || p.ref;
        const caps = captionRefsFor(host, p.captionRef);
        const capRects = (await Promise.all(caps.map((r) => rawRects(v, { ref: r })))).flat();
        const combined = [...capRects, ...base].filter(Boolean);
        if (combined.length) return { abs: [union(combined)], set: 'object', range: spec || { ref: host } };
      }
      if (big(base, z)) return { abs: base, set: 'object', range: spec };
      return null;
    }
    if (type === 'page_layout') {
      const ops = Array.isArray(p.pageLayout?.ops) ? p.pageLayout.ops : [];
      const figOp = ops.find((o) => o?.op === 'figure_edit' && o.figure);
      if (figOp) {
        const spec = objectOf(p, p.ref);
        const figRects = spec ? await rawRects(v, spec) : [];
        const caps = captionRefsFor(spec?.ref || p.ref, p.captionRef);
        const capRects = (await Promise.all(caps.map((r) => rawRects(v, { ref: r })))).flat();
        const all = [...figRects, ...capRects];
        if (all.length) return { abs: [union(all)], set: 'object', range: spec || { ref: p.ref } };
      }
      const restyles = ops.filter((o) => o?.op === 'restyle' && Array.isArray(o.at));
      if (restyles.length) {
        const targets = [];
        for (const op of restyles) {
          for (const a of op.at) {
            if (targets.length >= 6) break;
            if (typeof a === 'string') {
              const rng = /^(s\d+\/p\d+)\.\.(?:s\d+\/)?(p\d+)$/.exec(a);
              if (rng) { const sec = rng[1].split('/')[0]; targets.push({ ref: rng[1], endRef: `${sec}/${rng[2]}` }); }
              else if (/^s\d+\/p\d+(?:\/n\d+)*#t\d+$/.test(a)) {
                const km = /^(.+)#t(\d+)$/.exec(a);
                targets.push({ ref: km[1], object: 'table', objectIndex: Number(km[2]) });
              } else if (/^s\d+\/p\d+/.test(a)) targets.push({ ref: a });
            } else if (a && typeof a === 'object' && a.table) {
              const km = /^(.+)#t(\d+)$/.exec(String(a.table));
              if (km) targets.push({ ref: km[1], object: 'table', objectIndex: Number(km[2]) });
            }
          }
        }
        const rs = (await Promise.all(targets.map((t) => measure(v, t)))).flat();
        if (rs.length) return { abs: rs, set: rs.length <= 3 ? 'line' : 'block', range: targets[0] };
      }
      const insDoc = ops.find((o) => o?.op === 'insert_document' && o.after);
      if (insDoc) {
        if (!applied) {
          const abs = await measure(v, { ref: insDoc.after, after: true });
          if (abs.length) return { abs, set: 'insert', range: { ref: insDoc.after, after: true } };
        } else {
          const next = nextRefOf(insDoc.after);
          if (next) {
            const abs = await measure(v, { ref: next });
            if (abs.length) return { abs, set: 'block', range: { ref: next }, created: true };
          }
        }
      }
      if (ops.some((o) => o?.op === 'header')) {
        const band = pageBandOf(v, 'top');
        if (band.length) return { abs: band, set: 'block', range: null };
      }
      if (ops.some((o) => o?.op === 'footer' || o?.op === 'page_number')) {
        const band = pageBandOf(v, 'bottom');
        if (band.length) return { abs: band, set: 'block', range: null };
      }
      if (p.ref) {
        const abs = await measure(v, { ref: p.ref });
        if (big(abs, z)) return { abs, set: abs.length <= 3 ? 'line' : 'block', range: { ref: p.ref } };
      }
      const pageBand = pageBandOf(v, 'page');
      if (pageBand.length) return { abs: pageBand, set: 'block', range: null };
      return null;
    }
    if (type === 'delete') {
      if (!applied) {
        const o = await objectRects(v, p.ref, p.delete?.kinds);
        if (o?.length) return { abs: o, set: 'object', range: { ref: p.ref } };
      } else {
        if (preAbs?.length) return { abs: preAbs, set: 'remove', range: null };
        const pr = await probeAround(v, p.ref);
        if (pr.a.length) return { abs: [stripOf(pr)], set: 'remove', range: { ref: p.ref, after: true } };
      }
      return null;
    }
    if (type === 'edit_batch') {
      const refs = [...new Set([...(Array.isArray(p.batch?.targets) ? p.batch.targets : []), p.ref].filter(Boolean))].slice(0, 4);
      const rs = [];
      for (const r of refs) {
        const km = /^(.+)#t(\d+)$/.exec(String(r));
        const got = km ? await rawRects(v, { ref: km[1], object: 'table', objectIndex: Number(km[2]) }) : await measure(v, { ref: r });
        if (got.length) rs.push(...got);
      }
      if (rs.length) return { abs: rs, set: rs.length <= 3 ? 'line' : 'block', range: refs[0] && !/#t\d+$/.test(refs[0]) ? { ref: refs[0] } : null };
      const pageBand = pageBandOf(v, 'page');
      if (pageBand.length) return { abs: pageBand, set: 'block', range: null };
      return null;
    }
    return null;
  }

  // ── 새로 생기는 자리(문단·표·그림 넣기): 앞 문단과 다음 문단 사이가 얼마나 벌어졌는지로 잰다 ──
  /** 기준 문단(ref)·다음 문단·둘레 문단을 한꺼번에 잰다 → { a 기준 문단, n 다음 문단, col 본문 단의 좌우 } */
  function probeAround(v, ref, nextOf = ref) {
    const nref = nextRefOf(nextOf);
    const near = [-6, -5, -4, -3, -2, -1].map((k) => nextRefOf(ref, k)).concat([1, 2, 3, 4, 5].map((k) => (nref ? nextRefOf(nref, k) : null))).filter(Boolean);
    // 기준 문단이 표·그림뿐이면 그 개체의 영역이 문단 자리다(기준 문단은 넣어도 움직이지 않으니 나중에 재도 같다)
    const z = zoomOf(v);
    const pa = rawRects(v, { ref }).then(async (a) => (big(a, z) ? a : (await objectRects(v, ref)) || a));
    const pn = nref ? rawRects(v, { ref: nref }) : Promise.resolve([]);
    const pc = Promise.all(near.map((r) => rawRects(v, { ref: r })));
    return Promise.all([pa, pn, pc]).then(([a, n, c]) => ({ a, n, col: columnOf(a, [n, ...c], /\/n\d+$/.test(ref) ? null : pageOf(v, a), z) }));
  }
  /** 그 사각형들이 놓인 쪽의 가로 범위(#scroll-content 좌표). 그 쪽이 화면에 그려져 있지 않으면 null */
  function pageOf(v, rs) {
    if (!rs.length) return null;
    try {
      const c = v.content.getBoundingClientRect(); const y = rs[0].y + rs[0].h / 2;
      for (const cv of v.content.querySelectorAll('canvas')) {
        const r = cv.getBoundingClientRect(); const top = r.top - c.top;
        if (r.width > 120 && y >= top && y <= top + r.height) return { x: r.left - c.left, w: r.width };
      }
    } catch { /* 없음 */ }
    return null;
  }
  /**
   * 본문 단의 좌우: 기준 문단과 같은 단에 있는(가로로 겹치는) 둘레 문단의 줄까지 넓힌다.
   * 둘레에 꽉 찬 줄이 없으면 단이 좁게 잡힌다 — 한 단짜리 본문이면(둘레 문단이 모두 가로로 겹침) 쪽의 왼쪽 여백만큼 오른쪽도 남긴 자리까지 넓힌다
   */
  function columnOf(a, others, page, z = 1) {
    if (!a.length) return null;
    const u = union(a); let x1 = u.x; let x2 = u.x + u.w; let single = true;
    for (const list of others) for (const r of list) {
      if (r.w < Math.max(4, 12 * z) || Math.abs(r.y - u.y) > 1400 * z) continue;
      if (r.x < x2 + 8 * z && r.x + r.w > x1 - 8 * z) { x1 = Math.min(x1, r.x); x2 = Math.max(x2, r.x + r.w); } else single = false;
    }
    if (single && page && x1 > page.x) { const right = page.x + page.w - (x1 - page.x); if (right > x2 && right - x1 > 60 * z) x2 = right; }
    return { x: x1, w: Math.max(30 * z, x2 - x1) };
  }
  /** 넣을 자리의 가는 선: 기준 문단과 다음 문단 사이, 본문 단 폭으로 */
  function stripOf(pr) {
    const A = union(pr.a); const N = pr.n.length ? union(pr.n) : null; const col = pr.col || { x: A.x, w: Math.max(A.w, 40) };
    const bottom = A.y + A.h; const gap = N && N.y >= bottom - 1 && N.y - bottom < 80 ? N.y - bottom : 0;
    return { x: col.x, y: bottom + gap / 2 - 1.5, w: col.w, h: 3 };
  }
  /**
   * 새로 생긴 자리. pre = 넣기 전(없으면 null), post = 넣은 뒤의 probeAround 결과, text = 넣은 글(높이 어림용).
   * 다음 문단이 내려간 만큼이 새로 생긴 높이다 — 기준 문단 뒤에 먼저 넣어 둔 내 문단이 있어도 새 문단은 그 아래에 놓인다
   */
  function createdRegion(pre, post, text) {
    if (!post || !post.a.length) return null;
    const A1 = union(post.a); const N1 = post.n.length ? union(post.n) : null;
    const col = post.col || (pre && pre.col) || { x: A1.x, w: Math.max(A1.w, 40) };
    const lineH = post.a[post.a.length - 1].h; const bottom = A1.y + A1.h;
    // 글로 어림한 높이(쪽이 넘어가 사이를 잴 수 없을 때, 그리고 잰 값이 터무니없는지 볼 때)
    const perLine = Math.max(4, col.w / Math.max(6, lineH * 0.62));
    const lines = String(text || '').split('\n').reduce((n, t) => n + Math.max(1, Math.ceil(cp(t) / perLine)), 0);
    const est = Math.max(lineH, lines * lineH);
    if (N1 && N1.y - bottom > 4 && N1.y - bottom < 3000) {
      const g1 = N1.y - bottom;
      if (pre && pre.a.length && pre.n.length) {
        const A0 = union(pre.a); const N0 = union(pre.n); const g0 = N0.y - (A0.y + A0.h); const delta = g1 - g0;
        if (g0 > -2 && delta > 4 && (!text || delta < est * 2.5 + 60)) {
          const sp = g0 < lineH * 0.8 ? Math.max(0, g0) : 0;   // 문단 사이 간격(앞서 넣어 둔 문단이 없을 때만 안다)
          const h = delta - sp;
          if (h > 4) return { x: col.x, y: N1.y - delta, w: col.w, h };
        }
      } else if (!text || g1 < est * 2.5 + 60) return { x: col.x, y: bottom + 1, w: col.w, h: g1 - 2 };
    }
    if (!text) return null;
    return { x: col.x, y: bottom + Math.min(6, lineH * 0.3), w: col.w, h: est };
  }
  /**
   * 승인 방식의 바꿈(내 수정본에 바로 넣음): 기준 범위는 바뀐 글을 가리키지 못한다 — 바뀌지 않은 앞·뒤 글의 자리로 새 글의 줄을 잘라 낸다
   */
  async function clipNew(v, s) {
    const r = s.range; if (!r || r.start == null || r.end == null || r.endRef) return null;
    const len = cp(d.textOf ? d.textOf(r.ref) : '');
    const [all, before, after] = await Promise.all([
      rawRects(v, { ref: r.ref }),
      r.start > 0 ? rawRects(v, { ref: r.ref, start: 0, end: r.start }) : [],
      r.end < len ? rawRects(v, { ref: r.ref, start: r.end, end: len }) : [],
    ]);
    const z = zoomOf(v);
    if (!big(all, z)) return null;
    const same = (a, b) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > Math.min(a.h, b.h) * 0.25;
    const b0 = big(before, z) ? before[before.length - 1] : null; const a0 = big(after, z) ? after[0] : null;
    const out = [];
    for (const L of all) {
      let x1 = L.x; let x2 = L.x + L.w;
      if (b0) { if (same(L, b0)) x1 = Math.max(x1, b0.x + b0.w); else if (L.y < b0.y) continue; }
      if (a0) { if (same(L, a0)) x2 = Math.min(x2, a0.x); else if (L.y > a0.y) continue; }
      if (x2 - x1 > 1.5) out.push({ x: x1, y: L.y, w: x2 - x1, h: L.h });
    }
    if (out.length) return out;
    // 글을 지우기만 한 바꿈: 이어 붙은 자리에 짧게
    const j = b0 ? { x: b0.x + b0.w, y: b0.y, h: b0.h } : a0 ? { x: a0.x, y: a0.y, h: a0.h } : null;
    return j ? [{ x: j.x - 7, y: j.y, w: 14, h: j.h }] : null;
  }
  const byDoc = (a, b) => { const k = (r) => { const m = /^s(\d+)\/p(\d+)/.exec(String(r || '')); return m ? Number(m[1]) * 1e7 + Number(m[2]) : Infinity; }; return k(a) - k(b); };
  /**
   * 반영 뒤 그릴 자리 → { abs, set, range(다시 잴 수 있으면), thin(자리를 몰라 가는 선만), created(새로 생긴 자리) }.
   * how = 'local'(승인 방식 — 내 수정본에 바로 넣음) | 'synced' | 'reopened' | 'timeout', pre = 넣기 전에 재 둔 둘레(넣기 제안만)
   */
  /** 표·그림 본체(o) + 캡션(captionRef) + 같은 문단 안 인라인 주석(extraLayout.notes='inline' 등) + 추가 문단(extraRefs) */
  async function objectParts(v, p, spec, o, z) {
    const parts = [...o];
    const base = union(o);
    for (const cr of captionRefsFor(spec.ref, p.captionRef)) {
      const crRs = await rawRects(v, { ref: cr });
      if (crRs.length) parts.push(...crRs);
    }
    const inlineRs = await rawRects(v, { ref: spec.ref });
    for (const ir of inlineRs) {
      if (ir.w > 2 && ir.h > 2 && ir.y >= base.y - 120 * z && ir.y + ir.h <= base.y + base.h + 180 * z) {
        parts.push(ir);
      }
    }
    for (const er of Array.isArray(p.extraRefs) ? p.extraRefs.slice(0, 4) : []) {
      const erRs = await rawRects(v, { ref: er });
      if (erRs.length) parts.push(...erRs);
    }
    return parts;
  }
  async function locatePost(v, s, how, pre) {
    const z = zoomOf(v);
    s.zoom = z;
    const type = s.p.type || 'replace';
    const p = (d.proposal && d.proposal(s.pid)) || s.p;
    const adds = ['insert', 'table', 'figure'].includes(type) && !(s.p.figure && s.p.figure.replace);
    const shape = (r) => (r.h <= Math.max(34, 44 * z) ? 'line' : 'block');
    if (['table_edit', 'page_layout', 'delete', 'edit_batch'].includes(type)) {
      const sp = await measureSpecial(v, p, true, s.preAbs);
      if (sp?.abs?.length) return sp;
    }
    if (how === 'local' && s.range) {
      if (type === 'insert') {
        const r = createdRegion(pre, await probeAround(v, s.range.ref), String(s.p.text || ''));
        if (r) {
          if (s.textEffect || s.pack.manifest?.painting.draftInsert === 'lines') {
            // 승인 방식에서는 새 문단의 기준 ref가 없다. 양옆 기준 문단 사이에서 실제 줄만 취한다.
            const next = nextRefOf(s.range.ref);
            const between = next ? await rawRects(v, { ref:s.range.ref, start:cp(d.textOf(s.range.ref)), endRef:next, end:0 }) : [];
            const lines = between.filter(b => b.w > 2 && b.y + b.h / 2 >= r.y && b.y + b.h / 2 <= r.y + r.h);
            if (lines.length) return { abs:lines, set:'line', range:null, created:true };
            s.approximate = true;
          }
          return { abs: [r], set: shape(r), range: null, created: true };
        }
      } else if (type === 'replace') {
        const rr = await clipNew(v, s);
        if (rr && rr.length) return { abs: rr, set: rr.length <= 3 ? 'line' : 'block', range: null };
      }
    }
    const exact = how === 'timeout' ? null : postRange(s.p);
    if (exact && !exact.after) {
      const spec = objectOf(p, exact.ref);
      // 넣은 것 전체가 놓인 자리(기준 문단과 넣은 것 다음 문단 사이) — 표·그림의 캡션·단위 줄까지 담는다
      const gap = async () => {
        const refs = [p.insertedRef, ...(p.split && Array.isArray(p.split.refs) ? p.split.refs : []), ...(Array.isArray(p.extraRefs) ? p.extraRefs : [])].filter(Boolean).sort(byDoc);
        // 기준 문단은 '넣은 첫 문단의 바로 앞'으로 다시 잡는다 — 같이 반영된 다른 제안이 문단을 넣어 반영 전 주소(afterRef)가 밀렸을 수 있다
        const before = nextRefOf(refs[0] || exact.ref, -1);
        return before ? createdRegion(null, await probeAround(v, before, refs[refs.length - 1] || exact.ref), type === 'insert' ? String(s.p.text || '') : '') : null;
      };
      if (spec) {
        const o = await rawRects(v, spec);
        if (big(o, z)) {
          s.objectAbs = o;
          if (adds && o.length === 1 && s.range) {
            const parts = await objectParts(v, p, spec, o, z);
            if (parts.length > 1) return { abs: [union(parts)], set: 'object', range: null, created: true };
            // 새 표·그림: 개체의 가로 폭 그대로, 세로는 캡션까지(사이가 개체보다 터무니없이 크면 개체만)
            const r = o[0]; const g = await gap();
            if (g && g.y < r.y + r.h && g.y + g.h > r.y && g.h < r.h + 180 * z) { const y1 = Math.min(g.y, r.y); const y2 = Math.max(g.y + g.h, r.y + r.h); return { abs: [{ x: r.x, y: y1, w: r.w, h: y2 - y1 }], set: 'object', range: null, created: true }; }
          }
          return { abs: o, set: 'object', range: spec, created: adds };
        }
      }
      // 여러 문단 범위 끝에는 문단 부호 폭도 들어간다. 타자 효과는 각 새 문단의 실제 글 범위만 잰다.
      const lines = String(type === 'insert' ? p.text || '' : p.replace || '').split(/\r?\n/);
      const refs = [...new Set([exact.ref, ...(p.split?.refs || [])].filter(Boolean))];
      if ((s.textEffect || s.pack.manifest?.painting.text === 'lines') && ['insert','replace'].includes(type) && refs.length > 1 && refs.length === lines.length) {
        const ranges = refs.map((ref, i) => {
          const start = !i && type === 'replace' ? s.range?.start || 0 : 0;
          return { ref, start, end:start + cp(lines[i]) };
        });
        if (ranges.every((r,i) => Array.from(String(d.textOf?.(r.ref) || '')).slice(r.start,r.end).join('') === lines[i])) {
          const measured = await Promise.all(ranges.map(r => rawRects(v,r)));
          if (measured.every(rs => rs.length)) return { abs:measured.flat(), set:'line', range:exact, created:adds };
        }
      }
      const hintText = type === 'replace' ? (p.replace || p.find || '') : type === 'insert' ? (p.text || '') : '';
      const abs = await measure(v, exact, hintText);
      // 글 삭제(캡션 글 비우기·각주/미주 문구 삭제 등): 반영 후 0폭이 된 자리는 삭제 직전 영역이나 캐럿 띠로 보여 준다.
      if (type === 'replace' && p.replace === '' && !big(abs, z)) {
        if (abs.length) {
          const c = abs[0];
          return { abs: [{ x: Math.max(0, c.x - 10 * z), y: c.y, w: Math.max(20 * z, c.h * 1.1), h: c.h }], set: 'remove', range: exact };
        }
        if (s.preAbs?.length) return { abs: s.preAbs, set: 'remove', range: null };
      }
      if (big(abs, z) || (isNoteRef(exact.ref) && abs.length) || (!spec && s.textEffect && exact.end > exact.start && abs.length))
        return { abs, set: spec ? 'object' : setOf(s.p, abs, exact), range: exact, created: adds };
      if (adds && s.range) {
        // 글 사각형이 없는 넣기(개체를 못 찾음·빈 문단)
        if (type === 'insert' && !String(p.text || '').trim()) {
          // 빈 줄(여백 문단) 넣기가 직전 표·그림 캡션까지 gap()으로 덮어쓰지 않게 자신의 줄 자리만 쓴다
          if (abs.length && abs[0].h > 2) {
            const c = abs[0];
            return { abs: [{ x: c.x, y: c.y, w: Math.max(20 * z, c.w), h: c.h }], set: 'line', range: exact, created: true };
          }
          return { abs: [], set: 'line', range: null };
        }
        const r = await gap();
        if (r) return { abs: [r], set: spec ? 'object' : shape(r), range: null, created: true };
      }
      if (abs.length) return { abs, set: setOf(s.p, abs, exact), range: exact };
    } else if (exact) {
      const abs = await measure(v, exact);
      if (abs.length) return { abs, set: setOf(s.p, abs, exact), range: exact, thin: true };
    }
    // 반영 뒤 자리를 모른다(store 가 아직 다시 읽지 않았거나 편집기 글이 아직 그대로): 한 줄 바꿈은 어림, 넣기는 넣을 자리의 선
    const range = how === 'timeout' ? s.range : guessPost(s);
    const abs = await measure(v, range);
    return { abs, set: setOf(s.p, abs, range), range, thin: !!(range && range.after) };
  }
  /** 표준 세트(대상의 꼴): line 줄 훑기 · block 블록 커튼 · insert 펼침 · object 개체 틀 · list 목록 연쇄 · remove 지움 */
  function setOf(p, rects, range) {
    const type = p.type || 'replace';
    if (range && range.after) return type === 'delete' || type === 'para_delete' ? 'remove' : 'insert';
    if (type === 'toc') return 'list';
    if (type === 'table' || type === 'figure' || type === 'table_edit') return 'object';
    if (type === 'page_layout' && (p.pageLayout?.ops || []).some((o) => o?.op === 'figure_edit')) return 'object';
    if (type === 'delete' || type === 'para_delete') return 'block';
    if (type === 'insert') return 'block';
    return rects.length <= 3 ? 'line' : 'block';
  }
  const perLine = (set) => set === 'line' || set === 'list';
  /** 줄 사각형들을 덩어리로: 쪽이 넘어가면(배율 비례 세로 간격 초과) 덩어리를 나눈다 — 틀·덮개가 쪽 사이 빈 곳을 덮지 않게 */
  const blocks = (rr, z = 1) => {
    const out = [];
    const maxGap = Math.max(24, 48 * z);
    for (const r of rr) { const g = out[out.length - 1]; const u = g ? union(g) : null; if (u && r.y - (u.y + u.h) < maxGap && r.y >= u.y - 2 * z) g.push(r); else out.push([r]); }
    return out.map(union);
  };
  /** 틀: 줄 세트는 줄마다, 개체는 개체 사각형(쪽마다), 그 밖은 덩어리 */
  const frames = (set, rr) => { const v = env(); return set === 'line' || set === 'object' ? rr : blocks(rr, v ? zoomOf(v) : 1); };
  /** 덮개: 줄·목록은 줄마다, 개체는 개체 사각형, 그 밖은 덩어리 */
  const shapes = (set, rr) => { const v = env(); return perLine(set) || set === 'object' ? rr : blocks(rr, v ? zoomOf(v) : 1); };

  // ── 묶음(제안 하나의 모션 전부): 문서 좌표의 기준점에 붙어 있고, 자식은 기준점에서의 상대 좌표 ──
  function place(s, abs) {
    const v = env(); if (!v) return null;
    const l = layer(v);
    s.zoom = zoomOf(v);
    if (!s.g || !s.g.isConnected) { s.g = v.doc.createElement('div'); s.g.className = 'cfx-g'; s.g.style.setProperty('--cfx-rgb', s.rgb); decorate(s.g, s); l.append(s.g); }
    s.g.style.setProperty('--cfx-zoom', String(s.zoom));
    s.o = { x: abs[0].x, y: abs[0].y };
    const eng = engineSnapshot(v);
    if (eng?.hasPages) {
      const pg = eng.pageAtPoint(s.o.x + (abs[0].w || 0) / 2, s.o.y + (abs[0].h || 0) / 2);
      s.originSpace = pg >= 0 ? { page: pg, px: (s.o.x - eng.pageLeft(pg, eng.cw)) / eng.zoom, py: (s.o.y - eng.pageTop(pg)) / eng.zoom } : null;
    } else {
      s.originSpace = null;
    }
    s.g.style.transform = `translate(${s.o.x}px,${s.o.y}px)`;
    return abs.map((r) => ({ x: r.x - s.o.x, y: r.y - s.o.y, w: r.w, h: r.h }));
  }
  const box = (s, cls, r, tag = 'i') => { const b = s.g.ownerDocument.createElement(tag); b.className = cls; Object.assign(b.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` }); s.g.append(b); return b; };
  const wipe = (s, sel) => { if (s.g) for (const n of [...s.g.querySelectorAll(sel)]) n.remove(); };
  function dropCursor(s) { if (s.cur) { try { s.cur.remove(); } catch { /* 없음 */ } s.cur = null; } if (s.hasCursor) { s.hasCursor = false; cursors = Math.max(0, cursors - 1); } }
  function end(s) {
    if (s.gone) return; s.gone = true; s.dead = true; s.confirm(false);
    s.reportVisible(false);
    clearTimeout(s.dog); dropCursor(s);
    if (s.objectStage) { try { s.objectStage.remove(); } catch { /* 없음 */ } s.objectStage = null; }
    if (s.fly) { try { s.fly.remove(); } catch { /* 없음 */ } s.fly = null; }
    if (s.g) { try { s.g.remove(); } catch { /* 없음 */ } s.g = null; }
    if (sessions.get(s.pid) === s) sessions.delete(s.pid);
    preVeil.clearPid(s.pid);
    s.finish();
    // 멈춘 화면: 이어 그릴 반영이 남지 않았으면 걷는다(대량 반영의 다시 고르기가 남았으면 그것이 끝난 뒤)
    if (frozen && !picking) { if (![...sessions.values()].some((x) => !x.dead)) thaw(); else maybeThaw(); }
    // 한 화면 상한으로 미뤄 둔 반영이 화면에 있으면 자리가 난 지금 그린다
    if (deferred.size) scheduleDeferred(60);
    wake();
  }
  function acquireCursor(s) {
    const opts = s.o2?.opts;
    if (opts && opts.cursor === 'none') return false;
    const cap = opts?.cursorCap || CURSOR_CAP;
    if (cursors >= cap || s.dead) return false;
    cursors++; s.hasCursor = true; return true;
  }
  const brushContext = { box, wipe, env, frames, shapes, perLine, end, noteShown, maybeThaw, dropCursor, topLayer, acquireCursor, decorate };
  const basic = createBrush(brushContext);
  // 모듈 실행 중의 예외도 해당 장면에서 기본 그리기로 회수한다.
  function attachBrush(s, pack) {
    const install = () => {
      if (pack.matches && !pack.matches(brushContext, s)) pack = { id:'basic' };
      s.pack = pack;
      s.brush = pack.create ? pack.create(brushContext, basic) : basic;
      if (!Object.keys(basic).every(k => typeof s.brush[k] === 'function')) throw Error('테마 그리기 누락');
      if (!pack.create) return;
      const selected = s.brush;
      for (const k of Object.keys(basic)) {
        if (selected[k] === basic[k]) continue;
        const paint = selected[k];
        selected[k] = (...args) => {
          const fallback = () => {
            s.pack = { id:'basic' }; s.brush = basic;
            if (s.g) decorate(s.g, s);
            for (const n of s.g?.querySelectorAll('.cfx-table-grow') || []) n.remove();
            return basic[k](...args);
          };
          try { const out = paint(...args); return out?.catch ? out.catch(fallback) : out; }
          catch { return fallback(); }
        };
      }
    };
    try { install(); } catch { s.pack = { id: 'basic' }; s.brush = basic; }
  }
  /** 줄이 밀렸을 수 있다 — 기준점만 다시 잰다(자식의 상대 좌표는 그대로) */
  async function reanchor(s) {
    const v = env(); if (!v || s.dead || !s.g || !s.rangeNow) return;
    const group = s.g, range = s.rangeNow;
    const abs = await measure(v, s.rangeNow);
    if (s.dead || s.g !== group || s.rangeNow !== range || !abs.length || s.textStage || s.objectStage) return;
    const anchor = s.located ? visiblePart(v,abs)[0] : abs[0];
    if (anchor) {
      s.o = { x:anchor.x, y:anchor.y };
      group.style.transform = `translate(${anchor.x}px,${anchor.y}px)`;
    }
  }
  /** 대기 제안의 여백 표식 자리(반영이 끝나면 그 자리에 ✓) */
  function noteMark(v, s) {
    try {
      const m = v.doc.querySelector(`.cowork-marks .cw-mark[data-cw-kind="proposal"][data-cw-id="${s.pid}"]`);
      if (!m) return;
      const r = m.getBoundingClientRect(); const c = v.content.getBoundingClientRect();
      s.markX = r.left - c.left;
    } catch { /* 없음 */ }
  }
  function failText(e, kind) {
    if (typeof e === 'string' && e) return `⚠ ${e}`;
    const code = String((e && e.code) || ''); const status = Number(e && e.status) || 0;
    if (status === 409 || /STALE|CONFLICT/i.test(code)) return '⚠ 409 STALE · 원복됨';
    if (kind === 'undo') return '⚠ 되돌리지 못함';
    return kind === 'reject' ? '⚠ 거절하지 못함' : '⚠ 반영하지 못함 · 원복됨';
  }

  /** 새 글이 편집기에 들어왔는가: 'local'(이 편집기에 바로 넣음) · 'synced'(맞추기) · 'reopened'(다시 열림) · 'timeout' */
  async function contentReady(s) {
    const t0 = performance.now(); const limit = s.o2.live || s.o2.observed ? 5000 : 1200;
    for (;;) {
      if (s.dead) return 'dead';
      const ed = d.editor; const p = d.proposal ? d.proposal(s.pid) : null;
      const undo = s.kind === 'undo';
      const need = Number(undo ? s.undoVersion : p?.appliedVersion) || 0;
      const have = Number(ed?.baseVersion) || 0;
      // 맞추는 중(기준 판은 올랐지만 글은 아직)·여는 중에는 기다린다
      const settled = ed && ed.ready !== false && !ed.loading && !ed.syncing;
      if (s.o2.local && settled && !reopenBusy) return 'local';
      if (settled && !reopenBusy && (need ? have >= need : s.synced || s.reopened)) {
        // 편집기 글은 바뀌었는데 store 가 제안을 아직 다시 읽지 않았으면(반영 뒤 자리를 모른다) 잠깐만 더 기다린다
        if (p?.status === (undo ? 'undone' : 'applied') || performance.now() - (s.seenAt || (s.seenAt = performance.now())) > 700) return s.reopened ? 'reopened' : 'synced';
      }
      // 파일을 다시 여는 중이면 새 배율과 스크롤을 복원한 뒤 새 자리에서 잇는다.
      const elapsed = performance.now() - t0;
      const updating = reopenBusy || ed?.loading || ed?.syncing;
      if (!reopenBusy && elapsed > limit && (!updating || elapsed >= SYNC_WAIT)) {
        return settled && (s.synced || s.reopened) ? (s.reopened ? 'reopened' : 'synced') : 'timeout';
      }
      await nextEvent(120);
    }
  }

  /**
   * 일찍 덮기: 편집기 글은 이미 새 글인데(맞추기·다시 열기 끝) 판정(여러 건이면 목록을 모두 다시 읽은 뒤)은 아직일 때,
   * store 가 그 제안을 '반영됨'으로 읽는 대로 새 자리에 덮개를 먼저 씌운다 — 새 글이 덮개 없이 보이는 틈을 줄인다. 커서는 판정 뒤에만 온다
   */
  async function earlyCover(s, how) {
    if (s.early || s.dead || s.idle || s.kind !== 'apply' || s.o2.st !== 'full' || s.o2.local || s.p.type === 'toc') return;
    s.early = true;
    const generation = s.generation;
    if (s.loading) await s.loading;
    const t0 = performance.now();
    for (;;) {
      if (s.dead || s.idle || s.located || generation !== s.generation) return;
      const p = d.proposal ? d.proposal(s.pid) : null;
      if (p && p.status === 'applied') break;
      if (performance.now() - t0 > 1500) return;
      await wait(40);
    }
    const v = env(); if (!v) return;
    const got = await locatePost(v, s, how, s.around || null);
    if (s.dead || s.idle || s.located || generation !== s.generation || !got || !got.abs.length || got.thin) return;
    s.rangeNow = got.range || null; s.set = got.set;
    if (s.g) wipe(s, '.cfx-lock, .cfx-wash, .cfx-obj-paper, .cfx-obj-outline');
    const rr = place(s, got.abs); if (!rr) return;
    s.pre = rr;
    const visible = visiblePart(v, got.abs, s.set);
    if (s.textEffect && visible.length) {
      const change = readTextChange(v,s,got.abs);
      if (change) s.textStage = stageText(v,s,change);
    }
    const objDraw = !s.textStage && s.set === 'object' && (s.o2.opts?.objectStyle || 'flow') !== 'mask'
      && ['figure', 'table', 'table_edit'].includes(s.p.type || '');
    if (objDraw) {
      for (const r of rr) {
        const pEl = v.doc.createElement('i'); pEl.className = 'cfx-obj-paper';
        Object.assign(pEl.style, { left: `${r.x - 2}px`, top: `${r.y - 2}px`, width: `${r.w + 4}px`, height: `${r.h + 4}px` });
        s.g.append(pEl);
      }
    } else if (!s.textStage) s.brush.cover(s, rr, true);
    else s.brush.coverText?.(s, s.textStage.spans || [], true);   // 글자 무대 위에도 테마 덮개(이중 레이어)
    if (got.created && !s.unfolded && !objDraw) { s.unfolded = true; s.brush.unfold(s, rr); }
    preVeil.clearPid(s.pid);
    maybeThaw();   // 다시 연 문서의 새 자리에 덮개를 씌웠다 — 멈춘 화면을 걷는다
  }

  function viewportInDocument(v) {
    const c = v.content.getBoundingClientRect(), b = v.box.getBoundingClientRect();
    return { x:b.left-c.left, y:b.top-c.top, w:v.box.clientWidth, h:v.box.clientHeight };
  }
  function readTextChange(v,s,rects) {
    if (!s.before && !(s.o2.observed && s.o2.opts.typing)) return null;
    const value = s.p.type === 'insert' ? s.p.text : s.p.replace;
    const glyphs = editorGlyphs(editorTextLayout(v,rects),rects,value ?? '');
    if (!glyphs) return null;
    if (!s.before) return typingFromFinal(s.p.find || '', glyphs);
    return { before:s.before, glyphs, matches:matchGlyphs(s.before,glyphs), morph:s.o2.opts.morph };
  }
  function stageText(v,s,{before,glyphs,matches,morph}) {
    captureGlyphRuns(v,glyphs);
    return prepareTextTransition(s.g,before,glyphs,{
      origin:s.o, viewport:viewportInDocument(v), matches, typing:s.o2.opts.typing, morph, speed:s.o2.opts.speed,
      follow:s.o2.follow ? left => {
        v.box.scrollLeft += left-viewportInDocument(v).x;
        return viewportInDocument(v).x;
      } : null,
    });
  }
  function visiblePart(v, rects, set = null) {
    const b = viewportInDocument(v);
    const preserveLineY = perLine(set);
    return rects.flatMap(r => {
      const x = Math.max(b.x, r.x);
      const w = Math.min(b.x + b.w, r.x + r.w) - x;
      if (!(w > 0)) return [];
      const vy = Math.max(b.y, r.y);
      const vh = Math.min(b.y + b.h, r.y + r.h) - vy;
      if (!(vh > 0)) return [];
      // 한 줄 밑줄은 세로 경계에서 잘라 높이를 줄이지 않는다(글자 한가운데에 밑줄이 그어지지 않게 — #scroll-container 가 자연스럽게 클리핑한다).
      if (preserveLineY || r.h <= b.h * 0.45) return [{ x, y: r.y, w, h: r.h }];
      return [{ x, y: vy, w, h: vh }];
    });
  }
  function showTarget(v, s, target) {
    if (!target || !s.o2.follow) return;
    const b=viewportInDocument(v);
    const offset = (pos,size,start,span) => {
      const gap=Math.min(24,span*.08);
      if (size <= span-2*gap) {
        return pos >= start+gap && pos+size <= start+span-gap ? 0 : pos+size/2-start-span/2;
      }
      return pos >= start && pos <= start+gap ? 0 : pos-start-gap;
    };
    v.box.scrollLeft += offset(target.x,target.w,b.x,b.w);
    v.box.scrollTop += offset(target.y,target.h,b.y,b.h);
  }
  async function runApply(s) {
    let v = env(); if (!v && !s.o2.observed) return end(s);
    s.range = preRange(s.p); s.rangeNow = s.range;
    // 재는 일은 모두 첫 await 전에 건다 — 승인 방식(이 편집기에 바로 넣음)은 이 함수가 돌아가자마자 글이 바뀐다.
    // 넣기 제안은 기준 문단·다음 문단의 '넣기 전' 자리도 재 둔다(다음 문단이 내려간 만큼이 새로 생긴 자리다)
    const measureBefore = v && (!s.o2.observed || (s.textEffect && s.o2.oldLayout && v.ed.baseVersion < s.p.appliedVersion));
    const specialType = ['table_edit', 'page_layout', 'delete', 'edit_batch'].includes(s.p.type || 'replace');
    const aroundP = measureBefore && !specialType && s.range?.after ? probeAround(v, s.range.ref) : null;
    const absP = aroundP ? aroundP.then((pr) => (pr.a.length ? [stripOf(pr)] : []))
      : measureBefore && specialType ? measureSpecial(v, s.p, false).then((r) => r?.abs || measure(v, s.range))
      : measureBefore ? measure(v, s.range, s.p.find || '') : [];
    const abs = await absP; const pre = aroundP ? await aroundP : null;
    if (abs.length) s.preAbs = abs;
    if (s.textEffect) {
      s.before = editorGlyphs(s.o2.oldLayout, abs, s.p.find || '');
      if (!s.before && !s.o2.observed && !s.o2.local && !s.synced && !s.reopened)
        s.before = editorGlyphs(editorTextLayout(v,abs), abs, s.p.find || '');
      if (v && s.o2.opts.morph) captureGlyphRuns(v,s.before);
    }
    if (s.loading) await s.loading;
    s.around = pre;
    if (s.dead) return;
    if (abs.length) {
      s.set = setOf(s.p, abs, s.range); s.pre = place(s, abs); noteMark(v, s);
      // 이 편집기에 바로 넣는 반영은 글이 이미 바뀌었다 — 옛 자리의 틀을 그리지 않고 바로 새 자리로 간다
      if (s.pre && !s.o2.local && !s.o2.observed) { s.brush.pending(s); if (s.wantCover && !s.textEffect && s.p.type !== 'toc' && s.o2.st === 'full') s.brush.cover(s, s.pre); }
    }
    const res = await s.confirmed;
    if (s.dead) return;
    if (!res.ok) {
      if (s.reopened && !(await restorePending(s))) return end(s);
      return s.brush.stale(s, failText(res.err, 'apply'));
    }
    while (!s.dead) {
      const generation = s.generation;
      const how = await contentReady(s);
      if (s.dead) return;
      if (s.o2.observed && (d.proposal(s.pid)?.status !== 'applied' || how === 'timeout' ||
          Number(d.editor?.baseVersion || 0) < Number(s.p.appliedVersion || 0))) return end(s);
      v = env(); if (!v) return end(s);
      if (generation !== s.generation) continue;
      const got = await locatePost(v, s, how, pre);
      if (generation !== s.generation) continue;
      await paintApplied(v, s, how, got, generation);
      if (s.dead || generation === s.generation) return;
    }
  }
  async function paintApplied(v, s, how, got, generation) {
    if (s.dead) return;
    clearTimeout(s.dog); s.dog = setTimeout(() => end(s), WATCHDOG);
    s.located = true;
    if (!got || !got.abs.length) return end(s);
    s.rangeNow = got.range || null; s.set = got.set;
    const hadWash = !!(s.g && s.g.querySelector('.cfx-wash, .cfx-obj-paper'));
    if (s.g) wipe(s, '.cfx-lock, .cfx-wash, .cfx-obj-paper, .cfx-obj-outline');
    const plain = how === 'timeout' || !!got.thin;
    const change = !plain && s.textEffect ? readTextChange(v,s,got.abs) : null;
    showTarget(v,s,(change && textFocus(change.before,change.glyphs,change.matches)) || got.abs[0]);
    const visible = visiblePart(v, got.abs, s.set);
    if (!visible.length) return end(s);
    const rr = place(s, visible); if (!rr) return end(s);
    s.relBounds = union(rr);
    s.reportVisible(true);
    if (s.markX == null) noteMark(v, s);
    const text = s.kind === 'editor-toc' ? '✓ 차례 갱신' : s.o2.live ? '✓ 공유 문서 적용됨' : s.o2.local ? '✓ 수정본 반영됨' : '✓ 문서에 적용됨';
    if (s.o2.st === 'reduced') return s.brush.office(s, rr, text);
    // 덮개 없이 커서만 와서 ✓: 편집기 글이 아직 그대로(맞추기를 기다리다 넘어감) · 새 자리를 몰라 넣을 자리의 선만 아는 넣기
    // 새로 생긴 자리·다시 연 문서는 새 글이 이미 보인다 — 덮개를 사이 없이 바로 씌우고, 새로 생긴 자리는 선이 펼쳐지는 틀을 얹는다
    s.textStage?.remove();
    s.textStage = change ? stageText(v,s,change) : null;
    s.objectStage?.remove(); s.objectStage = null;
    if (!plain && !s.textStage && s.set === 'object' && (s.o2.opts?.objectStyle || 'flow') !== 'mask') {
      const built = await prepareObjectDrawStage(v, d, s, visible, { topLayer, decorate });
      if (s.dead || generation !== s.generation) { built?.remove(); return; }
      s.objectStage = built;
    }
    const list = s.set === 'list' && !plain;
    // 글자 모핑·타이핑도 테마 덮개를 씌운다(이중 레이어 — 2026-11-30): 아래층 = 글자 가리개(바탕색), 위층 = 바뀌는 글자 조각만 덮는 테마 덮개
    const covers = plain || list || s.objectStage ? []
      : s.textStage ? (s.brush.coverText?.(s, s.textStage.spans || [], hadWash || how !== 'synced' || !!got.created) || [])
      : s.brush.cover(s, rr, hadWash || how !== 'synced' || !!got.created);
    if (!plain && got.created && !s.unfolded && !s.objectStage) { s.unfolded = true; s.brush.unfold(s, rr); }
    // 실제 덮개·글자/개체 무대가 올라온 직후 같은 턴에 사전 가리개를 원자적으로 교체 제거(0프레임 깜빡임)
    preVeil.clearPid(s.pid);
    maybeThaw();
    if (s.o2.delay) await wait(s.o2.delay);
    if (s.dead || generation !== s.generation) return;
    await s.brush.cursorIn(s, rr);
    if (s.dead || generation !== s.generation) return;
    maybeThaw();   // 덮개 없이 커서만 오는 경우(plain)도 커서가 붙었으면 걷는다
    if (!s.g || !s.g.isConnected) return end(s);   // 그사이 문서를 다시 열었다
    const stage = s.textStage;
    const objStage = s.objectStage;
    const endPt = objStage
      ? await objStage.reveal(s.cur)
      : stage ? await stage.reveal(s.cur, covers.length && s.brush.peelText ? () => s.brush.peelText(s, covers, stage.spans || []) : null)
      : plain ? null : list ? await s.brush.revealList(s, rr) : await s.brush.reveal(s, rr, covers);
    if (s.dead || generation !== s.generation) return;
    s.textStage = null;
    // 긴 줄 끝에서 다음 줄로 따라갔으면 완료선도 현재 보이는 글에 맞춘다.
    const finalRects = visiblePart(v, got.abs, s.set).map(r => ({...r,x:r.x-s.o.x,y:r.y-s.o.y}));
    if (finalRects.length) s.relBounds = union(finalRects);
    s.brush.complete(s, finalRects.length ? finalRects : rr, endPt);
  }
  // 판정 대기 중 편집기가 다시 열렸으면 새 문서 층에서 실패·거절의 자리를 되찾는다.
  async function restorePending(s) {
    while (reopenBusy && !s.dead) await nextEvent(100);
    if (s.dead) return false;
    if (s.g?.isConnected) return true;
    const v = env(); if (!v) return false;
    const specialType = ['table_edit', 'page_layout', 'delete', 'edit_batch'].includes(s.p.type || 'replace');
    const abs = specialType ? ((await measureSpecial(v, s.p, false))?.abs || await measure(v, s.range)) : await measure(v, s.range, s.p.find || '');
    if (s.dead || !abs.length) return false;
    s.set = setOf(s.p, abs, s.range); s.pre = place(s, abs);
    return !!s.pre;
  }
  async function runReject(s) {
    const v = env(); if (!v) return end(s);
    s.range = preRange(s.p); s.rangeNow = s.range;
    const specialType = ['table_edit', 'page_layout', 'delete', 'edit_batch'].includes(s.p.type || 'replace');
    const abs = specialType ? ((await measureSpecial(v, s.p, false))?.abs || await measure(v, s.range)) : await measure(v, s.range, s.p.find || '');
    if (s.loading) await s.loading;
    if (s.dead) return;
    const full = s.o2.st === 'full';
    let boxes = [];
    if (abs.length) {
      showTarget(v,s,abs[0]);
      s.set = setOf(s.p, abs, s.range); s.pre = place(s, abs);
      // 판정을 기다리는 동안: 풀 모션은 대기 강조와 같은 모양(겉보기 변화 없음), 동작 줄이기는 점선 틀
      if (s.pre) boxes = s.brush.rejectPending(s, full);
    }
    const res = await s.confirmed;
    if (s.dead) return;
    if (s.reopened && !s.g?.isConnected) {
      if (!(await restorePending(s))) return end(s);
      boxes = s.brush.rejectPending(s, full);
      maybeThaw();
    }
    if (!res.ok) return s.brush.stale(s, failText(res.err, 'reject'));
    if (!boxes.length || !s.g) return end(s);
    return s.brush.reject(s, boxes, full);
  }

  async function runUndo(s) {
    s.range = postRange(s.p) || preRange(s.p);
    const result = await s.confirmed;
    if (s.dead) return;
    if (!result.ok) {
      if (!(await restorePending(s))) return end(s);
      return s.brush.stale(s, failText(result.err, 'undo'));
    }
    const how = await contentReady(s);
    const v = env(), p = d.proposal(s.pid);
    if (s.dead || !v || how === 'timeout' || p?.status !== 'undone' || p.refGone) return end(s);
    s.rangeNow = preRange(p);
    const specialType = ['table_edit', 'page_layout', 'delete', 'edit_batch'].includes(p.type || 'replace');
    const abs = specialType ? ((await measureSpecial(v, p, false))?.abs || await measure(v, s.rangeNow)) : await measure(v, s.rangeNow, p.find || '');
    if (s.loading) await s.loading;
    if (s.dead || !abs.length) return end(s);
    showTarget(v, s, abs[0]);
    const visible = visiblePart(v, abs, 'line');
    const rows = visible.length && place(s, visible);
    if (!rows) return end(s);
    s.reportVisible(true);
    return s.brush.undo(s, rows);
  }

  function startEditorToc(v, fields) {
    const st = motionStyle();
    if (st === 'off' || document.hidden || !v.frame.isConnected) return;
    const theme = activeTheme(d), asset = resolveTheme(theme);
    const previous = sessions.get(editorTocId);
    if (previous) end(previous);
    session('editor-toc', { pid:editorTocId, type:'toc', fields }, {
      pack:asset.ready, loading:asset.loading, theme, opts:activeOptions(d), st, local:true,
    });
  }

  async function runEditorToc(s) {
    if (s.loading) await s.loading;
    await new Promise(resolve => requestAnimationFrame(resolve));
    const v = env();
    if (s.dead || !v) return end(s);
    const abs = editorTocRows(v, s.p.fields);
    s.o2.follow = !visiblePart(v, abs).length;
    await paintApplied(v, s, 'local', { abs, set:'list' }, s.generation);
  }

  function session(kind, p, o2) {
    let settle; const confirmed = new Promise((r) => { settle = r; });
    let finish; const finished = new Promise(resolve => { finish = resolve; });
    let reportVisible; const visible = new Promise(resolve => { reportVisible = resolve; });
    const by = String(p.by || '').replace(/^.*\(([^)]+)\)\s*$/, '$1').trim();
    const labelMode = o2.opts?.label || 'ai';
    const label = labelMode === 'off' ? '' : kind === 'editor-toc' ? '차례 새로 고침' : labelMode === 'action' ? '반영' : `${by && by.length <= 14 ? by : 'AI'} · 반영`;
    const s = {
      pid: Number(p.pid), kind, p, o2, rgb: AI_RGB, label,
      g: null, o: { x: 0, y: 0 }, pre: null, set: 'line', range: null, rangeNow: null, markX: null,
      cur: null, fly: null, hasCursor: false, dead: false, gone: false, idle: false, synced: false, reopened: false, wantCover: false,
      confirmed, visible, reportVisible, finished, finish, done: false,
      generation:0, textStage:null, objectStage:null,
      svgPromise: kind === 'apply' && o2.st === 'full' && (o2.opts?.objectStyle || 'flow') !== 'mask' ? prefetchObjectSvg(d, p) : null,
      textEffect: kind === 'apply' && o2.st === 'full' && (o2.opts.typing || o2.opts.morph) &&
        (p.type === 'insert' || (p.type || 'replace') === 'replace' && p.find !== p.replace),
      confirm(ok, err) { if (s.done) return; s.done = true; settle({ ok: !!ok, err }); },
      refs: new Set([p.ref, p.afterRef].filter(Boolean)),
      adds: ['insert', 'table', 'figure', 'toc', 'para_move'].includes(p.type || 'replace'),
    };
    s.scene = classify(p);
    attachBrush(s, o2.pack);
    if (o2.loading) s.loading = o2.loading.then(pack => attachBrush(s, pack));
    sessions.set(s.pid, s);
    if (!reopenBusy) s.dog = setTimeout(() => end(s), WATCHDOG);
    const run = kind === 'editor-toc' ? runEditorToc : kind === 'undo' ? runUndo : kind === 'reject' ? runReject : runApply;
    run(s).catch((e) => { console.warn('[motion]', e); end(s); });
    return s;
  }

  /** 지금 화면에 보이는 대기 제안(제안 번호 → 화면 위에서의 y). 편집기의 제안 강조 상자로 판정한다. 알 수 없으면 null */
  function visibleProposals() {
    const v = env(); if (!v) return null;
    try {
      const b = v.box.getBoundingClientRect(); const out = new Map(); let any = 0;
      for (const n of v.doc.querySelectorAll('.cowork-layer [data-cw-kind="proposal"]')) {
        any++;
        const r = n.getBoundingClientRect(); const pid = Number(n.dataset.cwId);
        if (!Number.isFinite(pid) || r.bottom < b.top || r.top > b.bottom) continue;
        if (!out.has(pid) || r.top < out.get(pid)) out.set(pid, r.top);
      }
      return any ? out : null;
    } catch { return null; }
  }
  const liveCount = () => { let n = 0; for (const s of sessions.values()) if (!s.dead && !s.idle) n++; return n; };
  /** 반영된 제안이 지금 놓인 자리(#scroll-content 좌표 사각형) — 지운 문단·빈 줄 등 자리가 없으면 [] */
  async function placeNow(v, p) {
    const type = p.type || 'replace';
    if (['table_edit', 'page_layout', 'delete', 'edit_batch'].includes(type)) return (await measureSpecial(v, p, true))?.abs || [];
    if (type === 'insert' && !String(p.text || '').trim()) return [];
    const r = postRange(p); if (!r) return [];
    if ((type === 'table' || type === 'figure') && !r.after) {
      const z = zoomOf(v);
      const spec = objectOf(p, r.ref);
      if (spec) {
        const o = await rawRects(v, spec);
        if (big(o, z)) {
          const parts = await objectParts(v, p, spec, o, z);
          return parts.length > 1 ? [union(parts)] : o;
        }
      }
    }
    return measure(v, r, String(type === 'insert' ? p.text || '' : p.replace || ''));
  }
  /**
   * [대량 반영 2026-11-30] 여러 건을 한꺼번에 반영하면 앞의 넣기·지우기·표가 글을 밀어, 누를 때 화면에 보이던 제안이 다시 연 문서에서는
   * 화면 밖에 놓이고(그래서 하나도 그리지 않고 끝났다 — 사용자 보고: 190건, '새 버전으로 여는 중…' 뒤 모션 없음), 남이 반영한 묶음은
   * 대기 상자가 없어 처음부터 고를 수 없었다. 새 글이 편집기에 들어온 뒤 지금 화면에 놓인 반영을 다시 골라 그린다
   * (이미 그리는 것을 빼고, 그리는 것 포함 MAX_ACTIVE 까지). 한 건 재기 ≈ 4.5ms(190건을 다 재면 0.8초)라 문서 차례로 늘어놓고
   * 듬성듬성 재어 화면이 걸친 구간만 촘촘히 잰다. → 새로 그리는 묶음들
   */
  async function pickAfter(pids, group, o2, staggerMs) {
    // 1) 새 글이 편집기에 들어올 때까지(다시 열기·맞추기 끝, store 가 반영됨으로 다시 읽음)
    const t0 = performance.now();
    let cands = [];
    for (;;) {
      const ed = d.editor;
      cands = pids.map((pid) => (d.proposal ? d.proposal(pid) : null)).filter((p) => p && p.status === 'applied' && p.type !== 'toc');
      const need = Math.max(0, ...cands.map((p) => Number(p.appliedVersion) || 0));
      const settled = ed && ed.ready !== false && !ed.loading && !ed.syncing && !reopenBusy;
      if (settled && cands.length && (Number(ed.baseVersion) || 0) >= need) break;
      if (performance.now() - t0 > SYNC_WAIT || document.hidden) return [];
      await nextEvent(120);
    }
    // 2) 누를 때 그리기 시작한 것이 새 자리를 찾을 때까지(찾았거나 화면 밖이라 끝냄) — 그 수를 빼고 고른다
    const t1 = performance.now();
    while (group.some((s) => !s.dead && !s.located) && performance.now() - t1 < 2500) await nextEvent(80);
    const v = env(); if (!v) return [];
    const busy = new Set([...sessions.values()].filter((s) => !s.dead).map((s) => s.pid));
    const cap = MAX_ACTIVE - liveCount();
    cands = cands.filter((p) => !busy.has(Number(p.pid)));
    if (cap <= 0 || !cands.length) return [];
    // 3) 화면에 놓인 것
    const picks = await onScreen(v, cands, cap);
    const v2 = env();
    if (!v2 || v2.doc !== v.doc || reopenBusy) return [];
    // 3.5) 화면 밖 남은 제안은 멈춘 화면을 걷기 전에 인접 페이지부터 즉시 사전 종이 가리개를 씌워 둔다(스크롤 시 사전 노출 0)
    const pickIds = new Set(picks.map((p) => Number(p.pid)));
    const restCands = cands.filter((p) => !pickIds.has(Number(p.pid)));
    const primedPids = new Set();
    if (restCands.length && motionStyle() === 'full') {
      const refOf = (p) => postRange(p)?.ref || p.insertedRef || p.ref;
      const sortedAll = [...cands].sort((a, b) => byDoc(refOf(a), refOf(b)) || a.pid - b.pid);
      const firstPickIdx = picks.length ? sortedAll.findIndex((p) => pickIds.has(Number(p.pid))) : 0;
      const restPids = restCands.map((p) => Number(p.pid));
      for (const pid of restPids) primedPids.add(pid);
      deferRest(restPids, { prime: false });
      await preVeil.prime(v2, restPids, { anchorIndex: Math.max(0, firstPickIdx), immediateCount: 16 }).catch(() => {});
    }
    if (!picks.length) { const empty = []; empty.primedPids = primedPids; return empty; }
    // 4) 새 글은 이미 편집기에 있다 — 다시 연 문서처럼 덮개를 사이 없이 씌우고 걷는다(커서는 누른 자리에서 차례로)
    const out = playPicked(picks, o2, staggerMs);
    out.primedPids = primedPids;
    return out;
  }
  /** 이미 편집기에 들어온 반영을 그린다(덮개를 사이 없이 씌우고 걷기) → 새 묶음들 */
  function playPicked(picks, o2, staggerMs) {
    const out = picks.map((p, i) => session('apply', p, { ...o2, observed: true, follow: false, oldLayout: null, count: picks.length, delay: i * staggerMs }));
    for (const s of out) { s.reopened = true; s.confirm(true); }
    return out;
  }
  // 반영된 제안의 자리 기억 — #scroll-content 좌표라 스크롤해도 같다. 문서를 다시 열거나 맞추면·배율·폭이 바뀌면 버린다
  let placeGen = 0;
  const placeMemo = { key: '', map: new Map() };
  async function placeCached(v, p) {
    const key = `${placeGen}:${Number(d.editor?.baseVersion) || 0}:${zoomOf(v)}:${v.content.clientWidth}`;
    if (placeMemo.key !== key) { placeMemo.key = key; placeMemo.map.clear(); }
    const pid = Number(p.pid);
    if (placeMemo.map.has(pid)) return placeMemo.map.get(pid);
    let rs = []; try { rs = (await placeNow(v, p)) || []; } catch { rs = []; }
    if (placeMemo.key === key) placeMemo.map.set(pid, rs);
    return rs;
  }
  /**
   * 반영들 가운데 지금 화면에 놓인 것(cap 개까지, 문서 차례). 사전 가리개가 있으면 엔진 투영 좌표를 동기 참조해 1ms 안에 판정한다.
   */
  async function onScreen(v, list, cap) {
    if (!(cap > 0) || !list.length) return [];
    const refOf = (p) => postRange(p)?.ref || p.insertedRef || p.ref;
    const cands = [...list].sort((a, b) => byDoc(refOf(a), refOf(b)) || a.pid - b.pid);
    const view = viewportInDocument(v);
    const at = (i) => {
      const live = preVeil.liveRectsOf(v, cands[i].pid);
      return live ? Promise.resolve(live) : placeCached(v, cands[i]);
    };
    // [hwpx-cowork] 2026-12-18 재는 동안 12ms 마다 한 번 쉰다 — 느린 PC 에서 수십 건을 쉬지 않고 재면 편집기 그리기·입력이 멈췄다
    let slice = performance.now();
    const breathe = async () => { if (performance.now() - slice > 12) { await new Promise((r) => setTimeout(r, 0)); slice = performance.now(); } };
    const n = cands.length; const step = Math.max(1, Math.ceil(n / 16));
    const marks = []; for (let i = 0; i < n; i += step) marks.push(i);
    if (marks[marks.length - 1] !== n - 1) marks.push(n - 1);
    let lo = 0, hi = n - 1;
    for (const i of marks) {
      const rs = await at(i);
      await breathe();
      if (!rs.length) continue;
      const top = Math.min(...rs.map((r) => r.y)), bot = Math.max(...rs.map((r) => r.y + r.h));
      if (bot < view.y) lo = i;
      else if (top > view.y + view.h) { hi = i; break; }
    }
    const picks = [];
    for (let i = lo; i <= hi && picks.length < cap; i++) {
      const rs = await at(i);
      if (rs.length && visiblePart(v, rs).length) picks.push(cands[i]);
      await breathe();
    }
    return picks;
  }

  // ── 스크롤해 도착할 때 재생(2026-11-30 사용자 지시) + 엔진 연동 사전 종이 가리개(Pre-Veil, 2026-12-16) ──
  // 대량 반영에서 화면 밖 대기 제안을 엔진 페이지 좌표로 미리 가려 두고, 위·아래 스크롤·확대/축소 시
  // 가려진 영역이 화면에 들어오는 즉시(35ms) 가리개에서 애니메이션으로 원자적 전환한다.
  const DEFER_MS = 180000;
  const deferred = new Map();   // 제안 번호 → 기한(performance.now)
  let deferBox = null, deferTimer = null, deferExpireTimer = null, deferBusy = false, lastDeferAt = 0;

  const refOfPid = (pid) => {
    const p = d.proposal ? d.proposal(pid) : null;
    return (p && (postRange(p)?.ref || p.insertedRef || p.ref)) || '';
  };
  function onEngineZoomOrResize(v, reason) {
    placeGen++;
    const eng = engineSnapshot(v);
    const curZoom = eng ? eng.zoom : zoomOf(v);
    for (const s of [...sessions.values()]) {
      if (s.dead) continue;
      // 배율이 바뀌면 옛 배율 픽셀 크기로 그려 둔 완료·진행 오버레이(.cfx-done·글자/개체 무대)가
      // 다른 쪽 좌표에 어긋나 남지 않게 즉시 정리한다(미재생 제안은 preVeil이 엔진 좌표로 유지).
      if (reason === 'zoom' && s.kind === 'apply' && s.located && curZoom && s.zoom && Math.abs(curZoom - s.zoom) > 0.005) {
        end(s);
        continue;
      }
      // 창·패널 폭 변경(같은 배율): 엔진 pageLeft 기준으로 활성 묶음 기준점을 동기 이동
      if (reason === 'resize' && s.g?.isConnected && s.originSpace && eng?.hasPages && (!s.zoom || Math.abs(curZoom - s.zoom) <= 0.005)) {
        const nx = eng.pageLeft(s.originSpace.page, eng.cw) + s.originSpace.px * eng.zoom;
        const ny = eng.pageTop(s.originSpace.page) + s.originSpace.py * eng.zoom;
        s.o = { x: nx, y: ny };
        s.g.style.transform = `translate(${nx}px,${ny}px)`;
      } else if (!s.objectStage && s.g && s.rangeNow) {
        reanchor(s).catch(() => {});
      }
    }
  }
  const preVeil = createPreVeil({
    env,
    layer,
    getProposal: (pid) => (d.proposal ? d.proposal(pid) : null),
    measureRects: (v, p) => placeCached(v, p),
    sortPids: (pids) => [...pids].sort((a, b) => byDoc(refOfPid(a), refOfPid(b)) || a - b),
    onViewportEvent(reason) {
      if (reason === 'zoom' || reason === 'resize' || reason === 'layout') {
        const cur = env();
        if (cur) onEngineZoomOrResize(cur, reason === 'layout' ? 'resize' : reason);
      }
      if (deferred.size) scheduleDeferred(reason === 'scroll' ? 35 : 40);
    },
    onUserEdit() {
      deferred.clear();
      clearTimeout(deferTimer); deferTimer = null;
      clearTimeout(deferExpireTimer); deferExpireTimer = null;
      hookDeferScroll();
      preVeil.clearAll(true);
    },
  });

  function scheduleExpire() {
    clearTimeout(deferExpireTimer);
    deferExpireTimer = null;
    if (!deferred.size) return;
    let soonest = Infinity;
    for (const until of deferred.values()) if (until < soonest) soonest = until;
    const waitMs = Math.max(500, Math.min(DEFER_MS, Math.ceil(soonest - performance.now()) + 100));
    deferExpireTimer = setTimeout(() => {
      deferExpireTimer = null;
      const now = performance.now();
      for (const [pid, until] of [...deferred]) {
        if (until <= now) { deferred.delete(pid); preVeil.clearPid(pid); }
      }
      hookDeferScroll();
      if (deferred.size) scheduleExpire();
      else preVeil.clearAll(true);
    }, waitMs);
  }
  function scheduleDeferred(ms = 35) {
    if (!deferred.size) return;
    // 연속 스크롤 중에도 90ms 이상 굶기지 않고 곧바로 진입 항목을 재생한다
    if (deferTimer && performance.now() - lastDeferAt >= 90) return;
    clearTimeout(deferTimer);
    deferTimer = setTimeout(() => {
      deferTimer = null;
      lastDeferAt = performance.now();
      playDeferred().catch(() => {});
    }, ms);
  }
  const onDeferScroll = () => scheduleDeferred(35);
  function hookDeferScroll() {
    const v = env();
    const box = deferred.size && v ? v.box : null;
    if (box === deferBox) return;
    try { deferBox?.removeEventListener('scroll', onDeferScroll); } catch { /* 없음 */ }
    deferBox = box;
    if (box) box.addEventListener('scroll', onDeferScroll, { passive: true });
  }
  function deferRest(pids, { prime = true } = {}) {
    const until = performance.now() + DEFER_MS;
    const added = [];
    for (const raw of pids) {
      const pid = Number(raw);
      if (!sessions.has(pid)) {
        if (!deferred.has(pid)) added.push(pid);
        deferred.set(pid, until);
      }
    }
    hookDeferScroll();
    scheduleExpire();
    if (prime && added.length && motionStyle() === 'full') {
      const v = env();
      if (v) preVeil.prime(v, added, { immediateCount: 8 }).catch(() => {});
    }
  }
  function sessionOnScreen(v, s, margin = 120) {
    if (!s.g || !s.g.isConnected || !s.relBounds) return false;
    const box = v.box.getBoundingClientRect();
    const gr = s.g.getBoundingClientRect();
    const scale = s.zoom > 0 ? zoomOf(v) / s.zoom : 1;
    const rb = s.relBounds;
    const x1 = gr.left + rb.x * scale;
    const y1 = gr.top + rb.y * scale;
    const x2 = x1 + rb.w * scale;
    const y2 = y1 + rb.h * scale;
    return y2 >= box.top - margin && y1 <= box.bottom + margin
      && x2 >= box.left - margin && x1 <= box.right + margin;
  }
  async function playDeferred() {
    if (deferBusy || !deferred.size) return;
    const now = performance.now();
    for (const [pid, until] of [...deferred]) {
      const p = d.proposal ? d.proposal(pid) : null;
      if (until < now || !p || p.status !== 'applied') {
        deferred.delete(pid);
        preVeil.clearPid(pid);
      }
    }
    hookDeferScroll();
    if (!deferred.size) { preVeil.clearAll(true); return; }
    const st = motionStyle();
    if (st === 'off') { deferred.clear(); hookDeferScroll(); preVeil.clearAll(false); return; }
    const v = env();
    // 문서를 다시 열거나 맞추는 중이면 끝난 뒤에
    if (document.hidden || !v || reopenBusy || picking || d.editor?.loading || d.editor?.syncing) { scheduleDeferred(250); return; }
    deferBusy = true;
    try {
      // 이미 스크롤해 벗어난 다른 쪽의 진행·완료 묶음은 즉시 정리해 새로 진입한 화면의 슬롯·커서를 굶기지 않는다
      for (const s of [...sessions.values()]) {
        if (s.dead || s.kind !== 'apply' || !s.located || !s.relBounds || s.o2?.follow) continue;
        if (!sessionOnScreen(v, s, 120)) end(s);
      }
      clearTimeout(deferTimer); deferTimer = null;
      const id = activeTheme(d);
      // 한 화면 상한: 끝 표시를 걷고 있는 것까지 센다(스크롤 재생이 물결처럼 이어 붙어 화면에 12개를 넘지 않게)
      const cap = MAX_ACTIVE - sessions.size;
      if (cap <= 0) return;   // 그리던 것이 끝나면 end() 가 다시 부른다
      const list = [...deferred.keys()].map((pid) => d.proposal(pid)).filter((p) => p && !sessions.has(Number(p.pid)));
      const picks = await onScreen(v, list, cap);
      const v2 = env();
      if (!picks.length || !v2 || v2.doc !== v.doc || reopenBusy) return;
      for (const p of picks) deferred.delete(Number(p.pid));
      hookDeferScroll();
      const asset = resolveTheme(id); const optsNow = activeOptions(d);
      const o2 = { pack: asset.ready, theme: id, loading: asset.loading, st, opts: optsNow, oldLayout: null, from: null, card: null, live: !!(d.realtime && d.realtime()), local: false, observed: true };
      playPicked(picks, o2, scaleMs(STAGGER, optsNow));
    } finally { deferBusy = false; }
  }
  /** 그리지 않은 것(화면 밖·상한 초과)을 알림 하나로: 편집기 아래쪽 가운데에 잠깐 */
  /**
   * 시작. kind 'apply' | 'reject', list = 제안들, opts.local = 이 편집기에 바로 넣는 반영(승인 방식의 내 수정본).
   * → { swapping()(글이 곧 바뀜 — 덮개), ok(성공한 제안 번호들?), fail(오류) } 또는 null(그리지 않음)
   */
  function start(kind, list, opts = {}) {
    const st = motionStyle();
    const view = env();
    if (st === 'off' || document.hidden || (!view && !(opts.observed && d.editor?.frame?.()?.isConnected))) return null;
    const all = (Array.isArray(list) ? list : []).filter((p) => p && p.pid != null);
    if (!all.length) return null;
    const id = activeTheme(d);
    if (kind === 'undo') {
      if (all.length > 1) { deferred.clear(); clearTimeout(deferExpireTimer); deferExpireTimer = null; hookDeferScroll(); preVeil.clearAll(false); }
      for (const p of all) {
        shownAt.delete(p.pid);
        deferred.delete(Number(p.pid));
        preVeil.clearPid(p.pid);
        const previous = sessions.get(p.pid);
        if (previous?.kind === 'apply') end(previous);
      }
    }
    let props = all.filter((p) => !sessions.has(Number(p.pid)));
    // 여러 건을 한꺼번에 정하면 지금 화면에 보이는 제안만 그린다(위에서 아래로). 한 건은 화면 밖이어도 그린다(스크롤해 가면 보인다)
    const guide = !!(d.s?.info?.tutorialSession && document.querySelector('.tour'));
    // 안내 중에는 본문과 다른 쪽의 차례도 보여 준다. 두 장면이 동시에 스크롤을 다투지 않게 한다.
    if (guide && kind === 'apply' && !opts.local && all.some(p => p.type === 'toc') && all.some(p => p.type !== 'toc')) {
      const body = all.filter(p => p.type !== 'toc');
      const bodyMotion = start(kind, body, opts);
      return {
        swapping() { bodyMotion?.swapping(); },
        fail(e) { bodyMotion?.fail(e); },
        ok(pids) {
          const only = Array.isArray(pids) ? new Set(pids.map(Number)) : null;
          bodyMotion?.ok(body.filter(p => !only || only.has(p.pid)).map(p => p.pid));
          const showTablesOfContents = async () => {
            await bodyMotion?.finished;
            for (const p of all.filter(p => p.type === 'toc' && (!only || only.has(p.pid)))) {
              const applied = d.proposal(p.pid);
              if (applied?.status !== 'applied' || !d.editor?.frame?.()?.isConnected || !document.querySelector('.tour')) continue;
              const motion = start('apply', [applied], { observed:true });
              motion?.ok();
              await motion?.finished;
            }
          };
          showTablesOfContents().catch(() => {});
        },
      };
    }
    // 대량 반영(2026-11-30): 글이 편집기에 들어온 뒤 지금 화면에 놓인 반영을 다시 골라 그린다(pickAfter). 승인 방식(내 수정본에 바로 넣음)은 그대로
    const bulk = kind === 'apply' && !opts.local && all.length > 1;
    if (all.length > 1) {
      // 남이 반영한 묶음은 대기 상자가 없어 누를 때의 화면으로 고를 수 없다 — 모두 반영된 뒤 고른다
      if (opts.observed && bulk) props = [];
      else {
        const vis = visibleProposals();
        if (vis) {
          const onScreen = props.filter(p => vis.has(Number(p.pid))).sort((a,b) => vis.get(Number(a.pid))-vis.get(Number(b.pid)));
          props = !onScreen.length && guide ? props.slice(0,1) : onScreen;
        }
      }
    }
    // 판정이 올 때까지 다시 고르기를 맡아 둔다 — 그사이 문서를 다시 열면 멈춘 화면을 두고(누를 때 보이던 제안이 없어도), 다시 고른 뒤 걷는다
    const releasePick = bulk ? holdPick() : null;
    if (documentOrder(id) && props.length > 1) {
      const ref = p => String(p.afterRef || p.ref || '');
      props.sort((a,b) => ref(a).localeCompare(ref(b), 'en', { numeric:true }) || (a.start || 0) - (b.start || 0) || a.pid - b.pid);
    }
    // 한 화면에 그리는 수의 상한(이미 그리고 있는 것 포함)
    props = props.slice(0, Math.max(0, MAX_ACTIVE - (id === 'basic' ? liveCount() : sessions.size)));
    const shown = new Set(props.map((p) => Number(p.pid)));
    const lp = !opts.observed && lastPointer && performance.now() - lastPointer.t < 6000 ? lastPointer : null;
    const asset = resolveTheme(id);
    const pack = asset.ready;
    const optsNow = activeOptions(d);
    if (kind === 'reject' && optsNow.rejectStyle === 'off') return null;
    const needsText = view && kind === 'apply' && st === 'full' && (optsNow.typing || optsNow.morph) &&
      props.some(p => (p.type || 'replace') === 'replace' && (!opts.observed || view.ed.baseVersion < p.appliedVersion));
    const base = { pack, theme:id, loading: asset.loading, st, opts: optsNow, oldLayout: needsText ? editorTextLayout(view) : null, from: lp ? { x: lp.x, y: lp.y } : null, card: lp ? lp.card : null, live: !!(d.realtime && d.realtime()), local: !!opts.local, observed: !!opts.observed };
    const staggerMs = scaleMs(STAGGER, optsNow);
    const group = props.map((p, i) => {
      const mcpDirect = opts.observed && p.rid == null && /AI|MCP|Claude|Codex|에이전트/i.test(String(p.appliedBy || p.by || ''));
      const follow = guide || all.length === 1 && (!opts.observed || d.isMe?.(d.request?.(p.rid)?.by) || d.isMe?.(p.appliedBy) || mcpDirect);
      return session(kind, p, { ...base, follow:i===0 && follow, count: props.length, delay: i * staggerMs });
    });
    const outside = async (action, count, some) => {
      if (!count) return;
      const selected = asset.loading ? await asset.loading : pack;
      const scene = { o2: base };
      attachBrush(scene, selected);
      scene.brush.summary(action, count, some, st, scene);
    };
    return {
      finished: Promise.all(group.map(s => s.finished)),
      swapping() { for (const s of group) { s.wantCover = true; if (!s.dead && !s.textEffect && s.p.type !== 'toc' && s.kind === 'apply' && s.o2.st === 'full' && s.g && s.pre && !s.done) s.brush.cover(s, s.pre); } },
      ok(okPids) {
        const only = Array.isArray(okPids) ? new Set(okPids.map(Number)) : null;
        for (const s of group) {
          if (kind === 'undo') s.undoVersion = d.s.info?.version;
          s.confirm(!only || only.has(s.pid), null);
        }
        const done = only ? [...only] : all.map(p => Number(p.pid));
        // 대량 반영: 새 글이 들어온 뒤 지금 화면에 놓인 반영을 다시 골라 그린다(끝나면 멈춘 화면을 걷는다)
        const picked = bulk ? pickAfter(done, group, base, staggerMs).catch(() => []).finally(() => releasePick?.()) : Promise.resolve([]);
        // 그리지 않은 것(화면 밖·상한 초과)은 기억해 두었다가 스크롤해 도착하면 그린다(playDeferred)
        if (bulk) picked.then(async (ps) => {
          const drawn = [...group, ...ps];
          const seen = new Set((await Promise.all(drawn.map(async (s) => (await s.visible ? s.pid : null)))).filter((pid) => pid !== null));
          const already = ps?.primedPids || new Set();
          deferRest(done.filter((pid) => !seen.has(pid) && !already.has(pid)));
        }).catch(() => {});
        // 그리지 않은 것(화면 밖·상한 초과) 가운데 성공한 수를 알림 하나로
        if (kind !== 'undo' && (all.length > 1 || id !== 'basic')) {
          const summarize = async () => {
            const drawn = [...group, ...(await picked)];
            const visible = kind === 'apply' ? new Set((await Promise.all(drawn.map(async s => await s.visible ? s.pid : null))).filter(pid => pid !== null)) : shown;
            await outside(kind,done.filter(pid => !visible.has(pid)).length,done.some(pid => visible.has(pid)));
          };
          summarize().catch(() => {});
        }
      },
      fail(e) { releasePick?.(); for (const s of group) s.confirm(false, e); if (id !== 'basic') outside('fail', all.length - shown.size, shown.size > 0).catch(() => {}); },
    };
  }

  return {
    start,
    dispose() {
      clearInterval(hookTimer); tocSubscription?.();
      for (const fn of engineViewportSubs) { try { fn(); } catch { /* 없음 */ } }
      engineViewportSubs = []; engineViewportDoc = null;
      deferred.clear(); clearTimeout(deferTimer); clearTimeout(deferExpireTimer); hookDeferScroll();
      preVeil.clearAll(false);
      for (const s of sessions.values()) end(s);
    },
    /** 편집기가 곧 글을 기준 글로 맞춘다 — 반영을 기다리는 자리에 덮개를 먼저 씌운다(새 글이 덮개 없이 보이지 않게) */
    syncing() { for (const s of sessions.values()) { if (s.dead || s.textEffect || s.p.type === 'toc' || s.kind !== 'apply' || s.idle) continue; s.wantCover = true; if (s.o2.st === 'full' && s.g && s.pre && s.g.querySelector('.cfx-lock')) s.brush.cover(s, s.pre); } },
    /** 맞추기가 끝났다 — 기다리던 묶음을 깨우고, 줄이 밀렸을 수 있으니 기준점을 다시 잰다 */
    synced() {
      placeGen++;   // 맞춘 글은 자리가 바뀌었을 수 있다 — 반영 자리 기억을 버린다
      for (const s of sessions.values()) {
        if (s.dead) continue; s.synced = true;
        // 글자 무대의 테마 덮개(cfx-wash-text)는 글자 조각 자리라 문단 덮개로 바꿔 씌우지 않는다
        if (s.kind === 'apply' && !s.idle && s.o2.st === 'full' && s.g && !s.textStage && s.g.querySelector('.cfx-wash') && s.rangeNow === s.range && s.range && !s.range.after && !s.range.object) {
          const g = guessPost(s); const v = env();
          if (v && g) measure(v, g).then((abs) => { if (s.dead || !s.g || s.textStage || !abs.length || s.rangeNow !== s.range || !s.g.querySelector('.cfx-wash')) return; s.set = setOf(s.p, abs, g); const rr = place(s, abs); if (rr) { s.pre = rr; s.brush.cover(s, rr); } }).catch(() => {});
        } else reanchor(s).catch(() => {});
        earlyCover(s, 'synced').catch(() => {});
      }
      wake();
    },
    /**
     * 편집기가 문서를 다시 연다(파일을 싣기 직전 — 편집기 openBody). 문서 층이 비워지므로 그리던 것은 버리되, 그리던 반영이 있으면
     * 지금 화면을 멈춰 보인다(freeze). 다시 여는 동안은 묶음을 시간 제한으로 끊지 않는다.
     */
    reopening() {
      reopenBusy++;
      preVeil.clearAll(false);
      const live = [...sessions.values()].filter((s) => !s.dead);
      if (live.length || picking) freeze();
      for (const s of live) {
        if (s.kind === 'editor-toc') { end(s); continue; }
        s.reopened = true; s.early = false; s.generation++; s.textStage = null; s.objectStage?.remove(); s.objectStage = null; s.located = false; dropCursor(s);
        s.fly?.remove();
        if (s.g) { try { s.g.remove(); } catch { /* 없음 */ } s.g = null; }
        // openBody의 finally가 성공·실패·중단 모두 reopened를 알린다. 로드 시간은 재생 예산에 넣지 않는다.
        clearTimeout(s.dog);
      }
    },
    /** 다시 열기 끝(스크롤을 되살린 뒤). 새 자리에 덮개를 먼저 씌우고, 다시 그려지면(또는 잠깐 뒤) 멈춘 화면을 걷는다 */
    reopened() {
      reopenBusy = Math.max(0, reopenBusy - 1);
      if (reopenBusy) return;
      for (const s of sessions.values()) {
        if (s.dead) continue;
        clearTimeout(s.dog); s.dog = setTimeout(() => end(s), WATCHDOG);
        earlyCover(s, 'reopened').catch(() => {});
      }
      if (frozen) { const fz = frozen; setTimeout(() => { if (frozen === fz && !reopenBusy) thaw(); }, 2500); }
      maybeThaw();
      // 다시 연 문서: 반영 자리 기억을 버리고, 스크롤 칸이 바뀌었으면 다시 걸고, 미뤄 둔 반영이 있으면 새 문서에 다시 가린 뒤 화면 항목 재생
      placeGen++; hookDeferScroll();
      if (deferred.size && motionStyle() === 'full') {
        const v = env();
        if (v) preVeil.prime(v, [...deferred.keys()], { immediateCount: 16 }).catch(() => {});
      }
      scheduleDeferred(120);
      wake();
    },
    /** 이 문단의 변화는 모션이 보여 준다(편집기의 '남이 바꾼 자리' 밑줄을 겹쳐 그리지 않게) */
    owns(ref) { for (const s of sessions.values()) if (!s.dead && s.kind === 'apply' && (s.adds || s.refs.has(ref))) return true; return false; },
    style: motionStyle,
    /** 지금 그리고 있는 반영·거절이 있는가(튜토리얼이 그동안 안내 카드를 숨긴다) */
    playing: () => sessions.size > 0,
    /** 이 제안의 반영을 화면(편집기의 보이는 영역)에서 보여 줬는가 — 1분 안의 것만 */
    shown: (pid) => { const t = shownAt.get(Number(pid)); return t != null && performance.now() - t < 60000; },
    /** 시험·문제 찾기용 */
    debug: () => ({ sessions: [...sessions.values()].map((s) => ({ pid: s.pid, theme: s.pack.id, scene: s.scene, kind: s.kind, set: s.set, idle: s.idle, synced: s.synced, reopened: s.reopened })), cursors, style: motionStyle(), preVeil: preVeil.debug() }),
  };
}
