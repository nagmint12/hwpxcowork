const margin = 12;
const gap = 16;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function fitTutorialCard({ x, y }, { w, h }, viewport) {
  return {
    x: clamp(x, viewport.x + margin, viewport.x + viewport.w - w - margin),
    y: clamp(y, viewport.y + margin, viewport.y + viewport.h - h - margin),
  };
}

const overlap = (a, b) => {
  const common = clippedRect(a, b);
  return common ? common.w * common.h : 0;
};

const inflate = (r, extra) => (r && extra > 0 ? { x: r.x - extra, y: r.y - extra, w: r.w + extra * 2, h: r.h + extra * 2 } : r);

// 누를 대상과 작업 중인 창을 모두 피한다. 좁은 화면에서는 편집기 아래쪽을 우선한다.
// menu: 단추를 늘어놓은 창(잠시 멈춤·다시 하기) — 폭은 보통 카드 그대로, 높이만 큰 카드처럼 넉넉히(2026-12-07 UI 점검 25번:
//   260px 한도에 휴대전화 '잠시 멈춤'의 마지막 [안내 닫기]가 잘렸다)
export function tutorialDock(viewport, editor, large = false, { height = null, avoid = null, target = avoid, center = false, clearance = 0, menu = false } = {}) {
  const { x = 0, y = 0, w, h } = viewport;
  const desktop = w > 900;
  const blocked = avoid || target;
  const anchor = target || blocked;
  const paddedTarget = inflate(target, clearance);
  const editorArea = !desktop && !center ? clippedRect(editor, viewport) : null;
  const top = editorArea?.y ?? y;
  const bottom = editorArea ? editorArea.y + editorArea.h : y + h;
  const normalWidth = Math.min(large ? 640 : 520, Math.max(1, w - 2 * margin));
  // 큰 편집기·대화상자 옆에 카드 폭을 줄여 쓸 수 있는 빈 열이 있으면 그 안에 둔다.
  const leftSpace = blocked ? blocked.x - x - gap - margin : 0;
  const rightSpace = blocked ? x + w - blocked.x - blocked.w - gap - margin : 0;
  const sideSpace = Math.max(leftSpace, rightSpace);
  const width = desktop && !center && blocked?.h > h / 2 && sideSpace >= 320
    ? Math.min(normalWidth, Math.floor(sideSpace)) : normalWidth;
  // 예시 그림·입력 칸이 있는 안내(large)는 화면 높이를 넉넉히 쓴다 — 좁은 모바일에서도 그림 장면의 [다시 보기]가 잘리지 않게 82%까지 허용
  const largeRatio = desktop ? 0.7 : 0.82;
  const roomy = large || menu;
  const max = Math.min(roomy ? Math.max(380, Math.floor(h * largeRatio)) : 260, Math.max(140, Math.floor(h * (roomy ? largeRatio : 0.4))),
    bottom - top >= 164 ? bottom - top - 24 : Math.max(1, h - 24));
  const tall = Math.min(max, height > 0 ? height : max);
  const spot = (sx, sy) => ({ ...fitTutorialCard({ x: sx, y: sy }, { w: width, h: tall }, { x, y, w, h }), w: width, h: tall });
  const middle = spot(x + (w - width) / 2, y + (h - tall) / 2);
  if (center || (desktop && !anchor)) return { ...middle, max };
  const left = (editorArea?.x ?? x) + margin;
  const right = x + w - width - margin;
  const spots = desktop ? [] : [spot(left, bottom - tall - margin), spot(left, top + margin)];
  if (desktop && blocked) {
    const stepGap = gap + clearance;
    const cx = anchor.x + anchor.w / 2;
    const cy = anchor.y + anchor.h / 2;
    const bcx = blocked.x + blocked.w / 2;
    spots.push(
      spot(cx - width / 2, blocked.y + blocked.h + stepGap),
      spot(cx - width / 2, blocked.y - tall - stepGap),
      spot(blocked.x + blocked.w + stepGap, cy - tall / 2),
      spot(blocked.x - width - stepGap, cy - tall / 2),
    );
    // 대화상자(예: AI 요청 창)와 그 모서리 버튼(보내기)이 함께 있을 때는 창 중앙 정렬 자리도 후보에 둔다.
    if (target && target !== blocked) {
      spots.push(
        spot(bcx - width / 2, blocked.y + blocked.h + stepGap),
        spot(bcx - width / 2, blocked.y - tall - stepGap),
        spot(cx - width / 2, target.y + target.h + stepGap),
        spot(cx - width / 2, target.y - tall - stepGap),
        spot(target.x + target.w + stepGap, cy - tall / 2),
        spot(target.x - width - stepGap, cy - tall / 2),
      );
    }
  }
  const corners = [spot(right, y + h), spot(right, y), spot(left, y + h), spot(left, y)];
  const anchorFillsScreen = anchor && anchor.w * anchor.h >= w * h * 0.6;
  if (desktop && anchorFillsScreen) spots.unshift(...corners);
  else spots.push(...corners, middle);
  const distance = s => {
    if (!desktop || !anchor || anchorFillsScreen) return 0;
    const cx = anchor.x + anchor.w / 2;
    const cy = anchor.y + anchor.h / 2;
    return Math.hypot(Math.max(s.x - cx, 0, cx - s.x - s.w), Math.max(s.y - cy, 0, cy - s.y - s.h));
  };
  spots.sort((a, b) => overlap(a, paddedTarget) - overlap(b, paddedTarget)
    || overlap(a, target) - overlap(b, target)
    || overlap(a, blocked) - overlap(b, blocked)
    || distance(a) - distance(b));
  return { ...spots[0], max };
}

export function clippedRect(rect, viewport) {
  if (!rect || !viewport) return null;
  const x = Math.max(rect.x, viewport.x ?? 0); const y = Math.max(rect.y, viewport.y ?? 0);
  const right = Math.min(rect.x + rect.w, (viewport.x ?? 0) + viewport.w); const bottom = Math.min(rect.y + rect.h, (viewport.y ?? 0) + viewport.h);
  return right > x && bottom > y ? { x, y, w: right - x, h: bottom - y } : null;
}

export function tutorialInlineHost(hosts, { open, target }) {
  const area = open || target;
  if (!area) return null;
  return hosts.find(({ rect }) => rect && area.x >= rect.x - 8 && area.y >= rect.y - 8
    && area.x + area.w <= rect.x + rect.w + 8 && area.y + area.h <= rect.y + rect.h + 8)?.element ?? null;
}
