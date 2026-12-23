import { sweepMs, play, tr, union } from '../geometry.js';
import { durOf } from '../basic/theme.js';

export function create(ctx, base) {
  return { ...base,
    async reveal(s, rr, covers) {
      const rects = base.coverRects(s, rr);
      const end = rects.at(-1) || union(rr);
      const useBlur = s.o2?.opts?.blur !== false;
      const b1 = useBlur ? { backdropFilter: 'blur(9px) saturate(1.45)', webkitBackdropFilter: 'blur(9px) saturate(1.45)' } : {};
      const b0 = useBlur ? { backdropFilter: 'blur(0px) saturate(1)', webkitBackdropFilter: 'blur(0px) saturate(1)' } : {};
      const dur = durOf(s, sweepMs(rects));
      const gap = durOf(s, 48);
      const jobs = covers.map((b, i) => {
        const ray = b.ownerDocument.createElement('i');
        ray.className = 'cfx-prism-ray';
        b.append(ray);
        play(ray, [
          { transform: 'translateX(-110%) skewX(-22deg)', opacity: 0 },
          { transform: 'translateX(40%) skewX(-22deg)', opacity: 0.95, offset: 0.45 },
          { transform: 'translateX(240%) skewX(-22deg)', opacity: 0 },
        ], { duration: dur, delay: Math.min(i, 6) * gap, easing: 'cubic-bezier(.22,1,.36,1)' });
        const clipEnd = s.set === 'block' ? 'inset(100% 0 0 0)' : 'inset(0 0 0 100%)';
        return play(b, [
          { clipPath: 'inset(0 0 0 0)', opacity: 1, ...b1 },
          { clipPath: s.set === 'block' ? 'inset(48% 0 0 0)' : 'inset(0 0 0 48%)', opacity: 0.94, offset: 0.52 },
          { clipPath: clipEnd, opacity: 0, ...b0 },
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
      const dur = durOf(s, 200);
      await Promise.all(boxes.map((b, i) => {
        const ln = b.ownerDocument.createElement('b');
        ln.className = 'cfx-strike';
        b.append(ln);
        return play(ln, [{ transform: 'scaleX(0)', opacity: .7 }, { transform: 'scaleX(1)', opacity: 1 }], { duration: dur, delay: Math.min(i, 4) * 35, easing: 'cubic-bezier(.16,1,.3,1)' });
      }));
      if (s.dead) return;
      await Promise.all(boxes.map(b => play(b, [
        { opacity: 1, transform: 'scale(1)' },
        { opacity: 0, transform: 'scale(1.02) translateY(-2px)' },
      ], { duration: durOf(s, 240), easing: 'ease-out' })));
      ctx.end(s);
    },
  };
}
