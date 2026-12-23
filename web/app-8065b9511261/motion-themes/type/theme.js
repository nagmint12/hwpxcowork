import { play, tr } from '../geometry.js';
import { durOf, burstParticles } from '../basic/theme.js';

// 테두리 왼쪽을 벗기며 실제 캔버스 글을 드러낸다. 글자 노드는 만들지 않는다.
export function typeLines(s, rr, covers) {
  const baseTotal = Math.min(1850 / Math.max(1, s.o2.count), 230 + rr.reduce((a, r) => a + r.w, 0) * 1.35);
  const total = durOf(s, baseTotal);
  const length = rr.reduce((n, r) => n + Math.max(1, r.w), 0);
  let at = 0;
  const jobs = [];
  const path = [];
  for (const [i, r] of rr.entries()) {
    const share = Math.max(1, r.w) / length;
    const steps = Math.max(1, Math.ceil(r.w / 8));
    const easing = 'steps(' + steps + ', end)';
    jobs.push(play(covers[i], [{ clipPath: 'inset(0 0 0 0)' }, { clipPath: 'inset(0 0 0 100%)' }],
      { delay: at * total, duration: share * total, easing, fill: 'both' }));
    const y = r.y + r.h / 2;
    path.push({ transform: tr({ x: r.x, y }), offset: at, easing });
    at = Math.min(1, at + share);
    path.push({ transform: tr({ x: r.x + r.w, y }), offset: at });
  }
  if (s.cur) {
    s.cur.classList.add('cfx-caret');
    jobs.push(play(s.cur, path, { duration: total, easing: 'linear' }));
  }
  const last = rr.at(-1);
  return Promise.all(jobs).then(() => {
    covers.forEach(b => b.remove());
    const pt = { x: last.x + last.w, y: last.y + last.h / 2 };
    burstParticles(s, pt, ['#0f766e', '#14b8a6', '#5eead4'], 4);
    return pt;
  });
}
export function create(ctx, base) {
  const lines = s => !['object', 'insert', 'remove'].includes(s.set) && !s.approximate;
  return {
    ...base,
    coverRects(s, rr) { return lines(s) ? rr : base.coverRects(s, rr); },
    async reveal(s, rr, covers) {
      await s.o2.turn;
      if (s.dead) return null;
      return lines(s) ? typeLines(s, rr, covers) : base.reveal(s, rr, covers);
    },
    async reject(s, boxes, full) {
      if (!full || (s.o2?.opts?.rejectStyle && s.o2.opts.rejectStyle !== 'theme')) return base.reject(s, boxes, full);
      const dur = durOf(s, Math.min(160, 720 / boxes.length));
      await Promise.all([...boxes].reverse().map((b, i) => play(b,
        [{ clipPath: 'inset(0 0 0 0)' }, { clipPath: 'inset(0 100% 0 0)' }],
        { delay: i * dur, duration: dur, easing: 'steps(12, end)', fill: 'both' })));
      ctx.end(s);
    },
    rejectPending(s, full) {
      if (!full || !lines(s)) return base.rejectPending(s, full);
      return s.pre.map(r => ctx.box(s, 'cfx-hl', r));
    },
  };
}
