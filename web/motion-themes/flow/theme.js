import { sweepMs, play, tr } from '../geometry.js';
import { durOf } from '../basic/theme.js';

export function create(ctx, base) {
  return { ...base,
    async reveal(s, rr, covers) {
      const rects = base.coverRects(s, rr);
      const end = rects.at(-1);
      const dur = durOf(s, sweepMs(rects) * 1.08);
      const gap = durOf(s, 44);
      const useBlur = s.o2?.opts?.blur !== false;
      const bOn = useBlur ? { backdropFilter: 'blur(7px) saturate(1.35)', webkitBackdropFilter: 'blur(7px) saturate(1.35)' } : {};
      const bOff = useBlur ? { backdropFilter: 'blur(0px) saturate(1)', webkitBackdropFilter: 'blur(0px) saturate(1)' } : {};
      const jobs = covers.map((b, i) => play(b, [
        { clipPath: 'inset(0 0 0 0)', opacity: 1, ...bOn },
        { clipPath: 'inset(0 0 0 42%)', opacity: 0.96, offset: 0.48 },
        { clipPath: 'inset(0 0 0 100%)', opacity: 0, ...bOff },
      ], { duration: dur, delay: Math.min(i, 6) * gap, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'both' }));
      const finish = { x: end.x + end.w, y: end.y + end.h / 2 };
      if (s.cur) {
        jobs.push(play(s.cur, [
          { transform: s.cur.style.transform },
          { transform: tr({ x: finish.x, y: finish.y }) },
        ], { duration: dur + Math.min(covers.length - 1, 6) * gap, easing: 'cubic-bezier(.22,1,.36,1)' }));
      }
      await Promise.all(jobs);
      covers.forEach(n => n.remove());
      return finish;
    },
  };
}
