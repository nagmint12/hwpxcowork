// 공통 좌표·시간 도구. 문서 데이터에 쓰지 않는다.
export const AI_RGB = '124,92,255';
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const cp = (t) => Array.from(String(t ?? '')).length;
export const tr = (q) => `translate3d(${q.x.toFixed(1)}px,${q.y.toFixed(1)}px,0)`;
export const union = (rs) => { const x = Math.min(...rs.map((r) => r.x)); const y = Math.min(...rs.map((r) => r.y)); return { x, y, w: Math.max(...rs.map((r) => r.x + r.w)) - x, h: Math.max(...rs.map((r) => r.y + r.h)) - y }; };
export const pad = (r, n = 2) => ({ x: r.x - n, y: r.y - n, w: r.w + n * 2, h: r.h + n * 2 });
// 거리는 배율이 적용된 화면 CSS 픽셀이다. 짧은 접근도 눈에 보이고 큰 화면의 긴 이동은 서두르지 않는다.
export function travelMs(from, to, kind = 'flight', view = globalThis) {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  const diagonal = Math.hypot(view.innerWidth || 1280, view.innerHeight || 800);
  const pace = clamp(diagonal * .78, 590, 1240);
  if (kind === 'sweep') return clamp(170 + 850 * distance / pace, 190, 1250);
  if (kind === 'drag') return clamp(250 + 1800 * distance / pace, 360, 1950);
  return clamp(180 + 850 * distance / pace, 210, 1450);
}
export function sweepMs(rects) {
  const a = rects[0], b = rects.at(-1);
  return travelMs(a, { x: b.x + b.w, y: b.y + b.h / 2 }, 'sweep');
}
// 문서를 다시 열어 떼어진 요소의 애니메이션은 끝나지 않을 수 있다 → 길이 + 여유가 지나면 그냥 넘어간다
export async function play(node, keyframes, options = {}) {
  let timer;
  try {
    const animation = node.animate(keyframes, { fill: 'forwards', easing: 'cubic-bezier(.2,.75,.25,1)', ...options });
    const timeout = new Promise(resolve => {
      timer = setTimeout(() => {
        // 느린 탭에서는 JS 타이머가 먼저 끝날 수 있다. 앞 이동의 transform이 다음 클릭·입력 위치를 덮지 않게 한다.
        try { animation.finish(); } catch { /* 이미 분리되거나 취소된 요소 */ }
        resolve();
      }, (options.duration ?? 200) + (options.delay || 0) + 500);
    });
    await Promise.race([animation.finished, timeout]);
  } catch { /* 취소되거나 지원하지 않는 효과 */ }
  finally { clearTimeout(timer); }
}
export const FADE = [{ opacity: 1 }, { opacity: 0 }];
