import { sweepMs, play, tr, union } from '../geometry.js';
import { durOf } from '../basic/theme.js';

export function create(ctx, base) {
  return { ...base,
    async reveal(s, rr, covers) {
      const rects = base.coverRects(s, rr);
      const end = rects.at(-1) || union(rr);
      const dur = durOf(s, sweepMs(rects) * 0.94);
      const gap = durOf(s, 40);
      const jobs = covers.map((b, i) => {
        const ribbon = b.ownerDocument.createElement('i');
        ribbon.className = 'cfx-silk-ribbon';
        b.append(ribbon);
        play(ribbon, [
          { left: '-8%', opacity: 0.2 },
          { left: '46%', opacity: 1, offset: 0.48 },
          { left: '104%', opacity: 0.1 },
        ], { duration: dur, delay: Math.min(i, 6) * gap, easing: 'cubic-bezier(.16,1,.3,1)' });
        const clipEnd = s.set === 'block' ? 'inset(100% 0 0 0)' : 'inset(0 0 0 100%)';
        return play(b, [
          { clipPath: 'inset(0 0 0 0)', opacity: 0.9 },
          { clipPath: clipEnd, opacity: 0 },
        ], { duration: dur, delay: Math.min(i, 6) * gap, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'both' });
      });
      const finish = s.set === 'block' || s.set === 'object'
        ? { x: end.x + end.w, y: end.y + end.h }
        : { x: end.x + end.w, y: end.y + end.h / 2 };
      if (s.cur) {
        jobs.push(play(s.cur, [
          { transform: s.cur.style.transform },
          { transform: tr(finish) },
        ], { duration: dur + Math.min(Math.max(0, covers.length - 1), 6) * gap, easing: 'cubic-bezier(.16,1,.3,1)' }));
      }
      await Promise.all(jobs);
      covers.forEach(n => n.remove());
      return finish;
    },
    async reject(s, boxes, full) {
      if (!full || (s.o2?.opts?.rejectStyle && s.o2.opts.rejectStyle !== 'theme')) return base.reject(s, boxes, full);
      const dur = durOf(s, 185);
      await Promise.all(boxes.map((b, i) => {
        const ln = b.ownerDocument.createElement('b');
        ln.className = 'cfx-strike';
        b.append(ln);
        return play(ln, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: dur, delay: Math.min(i, 4) * 34, easing: 'cubic-bezier(.16,1,.3,1)' });
      }));
      if (s.dead) return;
      await Promise.all(boxes.map(b => play(b, [
        { opacity: 1, transform: 'translateY(0)' },
        { opacity: 0, transform: 'translateY(-2px)' },
      ], { duration: durOf(s, 230), easing: 'ease-out' })));
      ctx.end(s);
    },
  };
}
