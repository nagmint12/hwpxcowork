import { sweepMs, play, tr, union } from '../geometry.js';
import { durOf } from '../basic/theme.js';

export function create(ctx, base) {
  return { ...base,
    cover(s, rr, instant) {
      const covers = base.cover(s, rr, instant);
      if (!instant && s.o2.st === 'full') {
        for (const b of covers) {
          play(b, [
            { transform: 'scaleY(.72)', opacity: 0.4 },
            { transform: 'scaleY(1.06)', opacity: 1, offset: 0.62 },
            { transform: 'scaleY(1)', opacity: 1 },
          ], { duration: durOf(s, 190), easing: 'cubic-bezier(.34,1.56,.64,1)' });
        }
      }
      return covers;
    },
    async reveal(s, rr, covers) {
      const rects = base.coverRects(s, rr);
      const end = rects.at(-1) || union(rr);
      const dur = durOf(s, sweepMs(rects) * 0.9);
      const gap = durOf(s, 38);
      const jobs = covers.map((b, i) => play(b, [
        { clipPath: 'inset(0 0 0 0)', transform: 'scaleX(1)', opacity: 1 },
        { clipPath: 'inset(0 0 0 55%)', transform: 'scaleX(1.02)', opacity: 0.96, offset: 0.52 },
        { clipPath: 'inset(0 0 0 100%)', transform: 'scaleX(.98)', opacity: 0 },
      ], { duration: dur, delay: Math.min(i, 6) * gap, easing: 'cubic-bezier(.34,1.35,.64,1)', fill: 'both' }));
      const finish = s.set === 'block' || s.set === 'object'
        ? { x: end.x + end.w, y: end.y + end.h }
        : { x: end.x + end.w, y: end.y + end.h / 2 };
      if (s.cur) {
        jobs.push(play(s.cur, [
          { transform: s.cur.style.transform },
          { transform: tr({ x: finish.x + 5, y: finish.y - 3 }), offset: 0.84 },
          { transform: tr(finish) },
        ], { duration: dur + Math.min(Math.max(0, covers.length - 1), 6) * gap, easing: 'cubic-bezier(.34,1.45,.64,1)' }));
      }
      await Promise.all(jobs);
      covers.forEach(n => n.remove());
      return finish;
    },
    async reject(s, boxes, full) {
      if (!full || (s.o2?.opts?.rejectStyle && s.o2.opts.rejectStyle !== 'theme')) return base.reject(s, boxes, full);
      await Promise.all(boxes.map((b, i) => {
        const ln = b.ownerDocument.createElement('b');
        ln.className = 'cfx-strike';
        b.append(ln);
        return play(ln, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1.03)', offset: 0.75 }, { transform: 'scaleX(1)' }], { duration: durOf(s, 150), delay: Math.min(i, 4) * 32, easing: 'cubic-bezier(.34,1.56,.64,1)' });
      }));
      if (s.dead) return;
      await Promise.all(boxes.map(b => play(b, [
        { transform: 'scaleX(1) scaleY(1)', opacity: 1 },
        { transform: 'scaleX(1.03) scaleY(.85)', opacity: 0.85, offset: 0.3 },
        { transform: 'scaleX(.12) scaleY(.25)', opacity: 0 },
      ], { duration: durOf(s, 230), easing: 'cubic-bezier(.55,0,.85,.35)' })));
      ctx.end(s);
    },
  };
}
