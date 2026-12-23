import { sweepMs, play, tr, union } from '../geometry.js';
import { durOf } from '../basic/theme.js';

export function create(ctx, base) {
  return { ...base,
    async reveal(s, rr, covers) {
      const rects = base.coverRects(s, rr);
      const end = rects.at(-1) || union(rr);
      const dur = durOf(s, sweepMs(rects) * 0.88);
      const gap = durOf(s, 36);
      const jobs = covers.map((b, i) => {
        const beam = b.ownerDocument.createElement('i');
        beam.className = 'cfx-zen-beam';
        b.append(beam);
        play(beam, [
          { left: '0%', opacity: 0.9 },
          { left: '100%', opacity: 0.15 },
        ], { duration: dur, delay: Math.min(i, 6) * gap, easing: 'cubic-bezier(.22,1,.36,1)' });
        return play(b, [
          { clipPath: 'inset(0 0 0 0)', opacity: 0.92 },
          { clipPath: 'inset(0 0 0 100%)', opacity: 0 },
        ], { duration: dur, delay: Math.min(i, 6) * gap, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'both' });
      });
      const finish = s.set === 'block' || s.set === 'object'
        ? { x: end.x + end.w, y: end.y + end.h }
        : { x: end.x + end.w, y: end.y + end.h / 2 };
      if (s.cur) {
        jobs.push(play(s.cur, [
          { transform: s.cur.style.transform },
          { transform: tr(finish) },
        ], { duration: dur + Math.min(Math.max(0, covers.length - 1), 6) * gap, easing: 'cubic-bezier(.22,1,.36,1)' }));
      }
      await Promise.all(jobs);
      covers.forEach(n => n.remove());
      return finish;
    },
    async reject(s, boxes, full) {
      if (!full || (s.o2?.opts?.rejectStyle && s.o2.opts.rejectStyle !== 'theme')) return base.reject(s, boxes, full);
      await Promise.all(boxes.map((b, i) => play(b, [
        { opacity: 0.95, transform: 'translateY(0)' },
        { opacity: 0, transform: 'translateY(-2px)' },
      ], { duration: durOf(s, 260), delay: Math.min(i, 4) * 30, easing: 'ease-out' })));
      ctx.end(s);
    },
  };
}
