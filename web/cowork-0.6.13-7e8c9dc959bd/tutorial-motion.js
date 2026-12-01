// 화면에만 그리는 가상 커서와 타이핑 시연. 입력 이벤트·click·OS 마우스/키보드 API를 호출하지 않는다.
import { travelMs } from './motion-preference-bridge.js';
const easeOutCubic = t => 1 - (1 - t) ** 3;
const easeInOutQuad = t => (t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export function createTutorialMotion(root, { reduced: prefersReduced } = {}) {
  const doc = root.ownerDocument;
  const trail = doc.createElement('div');
  trail.className = 'tour-demo-trail';
  trail.setAttribute('aria-hidden', 'true');
  const pointer = doc.createElement('div');
  pointer.className = 'tour-demo-cursor';
  pointer.setAttribute('aria-hidden', 'true');
  pointer.innerHTML = '<span class="tour-demo-ripple"></span><svg viewBox="0 0 32 40" width="28" height="35"><path d="M3 2L4 31L12 24L18 37L24 34L18 21L29 20Z" fill="#fff" stroke="#001a70" stroke-width="2.5" stroke-linejoin="round"/></svg><span class="tour-demo-label">클릭 예시</span>';
  root.append(trail, pointer);
  const reduce = () => prefersReduced?.() || false;
  let identity = null;
  let since = 0;
  let x = 0;
  let y = 0;
  let lastFrame = 0;
  function hide() {
    pointer.hidden = true;
    trail.hidden = true;
    identity = null;
  }
  hide();
  return {
    update(spec, time, step) {
      let r = spec?.rect;
      if (reduce() || !r || r.w <= 0 || r.h <= 0) { hide(); return; }
      const W = doc.defaultView.innerWidth;
      const H = doc.defaultView.innerHeight;
      if (r.x >= W || r.y >= H || r.x + r.w <= 0 || r.y + r.h <= 0) { hide(); return; }

      const typing = spec.mode === 'typing';
      const dragging = spec.mode === 'drag';
      // 편집기 전체처럼 지나치게 큰 영역이 들어오면 문서 안쪽 한 줄 띠로 좁혀 화면 밖 이탈을 막는다.
      if (dragging && r.w > W * 0.65 && r.h > H * 0.5) {
        const bandW = Math.min(260, Math.max(120, r.w * 0.42));
        r = { x: r.x + (r.w - bandW) / 2, y: r.y + Math.min(220, r.h * 0.32), w: bandW, h: 28 };
      }

      const id = `${step}:${spec.mode}:${spec.id || ''}`;
      if (identity !== id) {
        identity = id;
        since = time;
        lastFrame = time;
        x = clamp(r.x - 72, 12, W - 40);
        y = clamp(r.y + 48, 12, H - 52);
      }

      const age = Math.max(0, time - since);
      let tx;
      let ty;
      let pressing = false;
      let opacity = 1;

      if (typing) {
        const startX = clamp(r.x + Math.min(28, r.w / 3), 8, W - 32);
        const startY = clamp(r.y + Math.min(22, r.h / 2), 8, H - 42);
        const from = {x:clamp(r.x-54,8,W-32),y:clamp(startY+38,8,H-42)};
        const approach = travelMs(from,{x:startX,y:startY},'flight',doc.defaultView);
        const t = easeOutCubic(Math.min(1,age/approach));
        const writing = Math.max(0,age-approach);
        const drift = Math.min(Math.max(0,r.w-64),writing/2600*Math.min(180,Math.max(0,r.w-64)));
        tx = clamp(from.x+(startX-from.x)*t+drift,8,W-32);
        ty = clamp(from.y+(startY-from.y)*t+Math.sin(writing/180)*2.5,8,H-42);
        pressing = age >= approach && writing < 420;
        trail.hidden = true;
      } else if (dragging) {
        const sx = clamp(r.x + Math.min(14, r.w * 0.12), 10, W - 32);
        const ex = clamp(r.x + Math.max(r.w - 14, r.w * 0.88), sx + 12, W - 32);
        const lineY = clamp(r.y + (r.h > 48 ? Math.min(22, r.h * 0.35) : r.h / 2), 10, H - 42);
        const approachX = clamp(sx - 54, 8, W - 32);
        const approachY = clamp(lineY + 38, 8, H - 42);
        const approach = travelMs({x:approachX,y:approachY},{x:sx,y:lineY},'flight',doc.defaultView);
        const drag = travelMs({x:sx,y:lineY},{x:ex,y:lineY},'drag',doc.defaultView);
        const finish = approach + drag, hold = finish + 500;
        const retreat = travelMs({x:ex,y:lineY},{x:approachX,y:approachY},'flight',doc.defaultView);
        const phase = age % (hold + retreat);
        if (phase < approach) {
          const t = easeOutCubic(phase / approach);
          tx = approachX + (sx - approachX) * t;
          ty = approachY + (lineY - approachY) * t;
          opacity = Math.min(1, phase / 180);
          trail.hidden = true;
        } else if (phase < finish) {
          const frac = easeInOutQuad((phase - approach) / drag);
          tx = sx + (ex - sx) * frac;
          ty = lineY;
          pressing = true;
          const trailH = clamp(r.h, 10, 64);
          trail.hidden = false;
          Object.assign(trail.style, {
            left: `${sx.toFixed(1)}px`,
            top: `${(lineY - trailH / 2).toFixed(1)}px`,
            width: `${Math.max(4, tx - sx).toFixed(1)}px`,
            height: `${trailH.toFixed(1)}px`,
          });
        } else if (phase < hold) {
          tx = ex;
          ty = lineY;
          trail.hidden = false;
        } else {
          const t = (phase - hold) / retreat;
          tx = ex + (approachX - ex) * easeInOutQuad(t);
          ty = lineY + (approachY - lineY) * easeInOutQuad(t);
          opacity = Math.max(0.15, 1 - t * 0.85);
          trail.hidden = true;
        }
      } else {
        // 클릭: 자연스러운 접근 궤적 → 목표 중앙 클릭(파문) → 잠깐 유지 → 다시 접근해 안내 반복
        const cx = clamp(r.x + r.w / 2, 10, W - 30);
        const cy = clamp(r.y + r.h / 2, 10, H - 40);
        const offsetX = cx > 110 ? -68 : 56;
        const offsetY = cy < H - 90 ? 46 : -44;
        const ax = clamp(cx + offsetX, 10, W - 34);
        const ay = clamp(cy + offsetY, 10, H - 44);
        const approach = 1.45*travelMs({x:ax,y:ay},{x:cx,y:cy},'flight',doc.defaultView);
        const hold = approach+1450;
        const retreat = approach*.85;
        const phase = age % (hold+retreat);
        if (phase < approach) {
          const t = easeOutCubic(phase / approach);
          const arc = Math.sin(t * Math.PI) * -10;
          tx = ax + (cx - ax) * t;
          ty = ay + (cy - ay) * t + arc;
          opacity = Math.min(1, phase / 160);
        } else if (phase < hold) {
          tx = cx;
          ty = cy;
          pressing = phase < approach+460;
        } else {
          const t = (phase - hold) / retreat;
          tx = cx + (ax - cx) * easeInOutQuad(t);
          ty = cy + (ay - cy) * easeInOutQuad(t);
          opacity = Math.max(0.15, 1 - t * 0.85);
        }
        trail.hidden = true;
      }

      const ease = 1 - Math.exp(-Math.max(1,time-lastFrame)/42);
      lastFrame = time;
      x += (tx - x) * ease;
      y += (ty - y) * ease;
      pointer.hidden = false;
      pointer.style.opacity = opacity.toFixed(2);
      pointer.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
      pointer.classList.toggle('tour-demo-click', pressing);
      pointer.classList.toggle('tour-demo-typing', typing);
      pointer.classList.toggle('tour-demo-press', !!spec.press);
      pointer.classList.toggle('tour-demo-flip-x', x > W - 115);
      pointer.classList.toggle('tour-demo-flip-y', y > H - 72);
      pointer.querySelector('.tour-demo-label').textContent = typing ? '입력 예시' : dragging ? '끌어 선택 예시' : spec.press ? `${spec.press} 클릭` : '클릭 예시';
    },
    hide,
    destroy() { trail.remove(); pointer.remove(); },
  };
}

// 코스 종류와 무관하게 현재 안내의 실제 대상을 가리킨다. 입력/클릭 이벤트는 만들지 않는다.
export function tutorialMotionSpec(step, { target = null, exampleRect = null, typingRect = null, press = null, isControl = false } = {}) {
  // motionMode 'none' = 이 단계는 가상 커서를 띄우지 않는다(보여 주기만 하는 단계 — 예: 보내지 않는 요청 창)
  if (step.motionEnabled === false || step.motionMode === 'none') return null;
  if (typingRect) return { rect: typingRect, mode: 'typing' };
  const explicit = step.motion?.();
  // explicit.rect 가 null 인 동안(예: 대기 중)에는 target 폴백을 막지 않는다.
  if (explicit?.rect) return { ...explicit, ...(press ? { press } : {}) };
  if (exampleRect) return { rect: exampleRect, mode: 'click' };
  if (!target) return null;
  const buttonLike = !!press || !!isControl || !!step.click;
  const dragging = !buttonLike && (step.motionMode === 'drag' || (/고르기|선택|골라/.test(step.originalTitle || step.title || '') && target.w >= 48));
  return { rect: target, mode: step.motionMode || (dragging ? 'drag' : 'click'), ...(press ? { press } : {}) };
}

const activeInputs = new WeakMap();
// 실제 예시 입력과 읽기 전용 시연에 공통 사용한다. 대상·단계·사용자 입력이 바뀌면 즉시 중단한다.
export async function typeTutorialInput({ input, text, current = () => true, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), reduced = false }) {
  if (!input || input.isConnected === false) return false;
  const owner = {};
  activeInputs.set(input, owner);
  const reduce = () => (typeof reduced === 'function' ? reduced() : reduced);
  const chars = [...String(text)];
  let previous = String(input.value || '');
  const valid = () => activeInputs.get(input) === owner && input.isConnected !== false && current() && String(input.value || '') === previous;
  input.setAttribute?.('data-tutorial-typing', 'true');
  try {
    if (!reduce()) await wait(380);
    for (let n = 1; n <= Math.max(1, chars.length); n++) {
      if (!valid()) return false;
      previous = reduce() ? String(text) : chars.slice(0, n).join('');
      input.value = previous;
      const EventClass = input.ownerDocument?.defaultView?.Event || globalThis.Event;
      if (EventClass) input.dispatchEvent?.(new EventClass('input', { bubbles: true }));
      if (reduce()) break;
      await wait(/[\s,.?!]/.test(chars[n - 1] || '') ? 85 : 38 + (n % 3) * 7);
    }
    return valid();
  } finally {
    if (activeInputs.get(input) === owner) { activeInputs.delete(input); input.removeAttribute?.('data-tutorial-typing'); }
  }
}

// 한 번 열린 요청 창 하나만 소유한다. 전송·닫기·사용자 수정·단계 이동 뒤 늦은 타이핑이 새 창을 덮어쓰지 않는다.
const activePrompts = new WeakMap();
export async function typeTutorialPrompt({ composer, text, current, wait = ms => new Promise(resolve => setTimeout(resolve, ms)), reduced = false }) {
  if (!composer) return;
  const owner = {};
  activePrompts.set(composer, owner);
  const chars = [...text];
  let previous = String(composer.instruction || '');
  const reduce = () => (typeof reduced === 'function' ? reduced() : reduced);
  composer.tutorialTyping = true;
  try {
    if (!reduce()) await wait(380); // 가상 커서가 입력 칸에 도착해 클릭하는 시간
    for (let n = 1; n <= chars.length; n++) {
      if (activePrompts.get(composer) !== owner || !current() || composer.phase !== 'edit' || String(composer.instruction || '') !== previous) return;
      previous = reduce() ? text : chars.slice(0, n).join('');
      composer.instruction = previous;
      if (reduce()) break;
      await wait(/[\s,.?!]/.test(chars[n - 1]) ? 85 : 38 + (n % 3) * 7);
    }
  } finally { if (activePrompts.get(composer) === owner) { activePrompts.delete(composer); composer.tutorialTyping = false; } }
}
