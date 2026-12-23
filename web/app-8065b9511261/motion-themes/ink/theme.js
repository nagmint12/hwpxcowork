import { sweepMs, play, tr, union } from '../geometry.js';
import { durOf } from '../basic/theme.js';

export function create(ctx, base) {
  return { ...base,
    async reveal(s, rr, covers) {
      const rects = base.coverRects(s, rr);
      const end = rects.at(-1) || union(rr);
      const dur = durOf(s, sweepMs(rects) * 1.12);
      const gap = durOf(s, 55);
      const jobs = covers.map((b, i) => play(b, [
        { clipPath: 'inset(0 0 0 0)', opacity: 0.96 },
        { clipPath: 'inset(0 0 0 58%)', opacity: 0.88, offset: 0.56 },
        { clipPath: 'inset(0 0 0 100%)', opacity: 0 },
      ], { duration: dur, delay: Math.min(i, 6) * gap, easing: 'cubic-bezier(.25,.9,.3,1)', fill: 'both' }));
      const finish = s.set === 'block' || s.set === 'object'
        ? { x: end.x + end.w, y: end.y + end.h }
        : { x: end.x + end.w, y: end.y + end.h / 2 };
      if (s.cur) {
        jobs.push(play(s.cur, [
          { transform: s.cur.style.transform },
          { transform: tr(finish) },
        ], { duration: dur + Math.min(Math.max(0, covers.length - 1), 6) * gap, easing: 'cubic-bezier(.25,.9,.3,1)' }));
      }
      await Promise.all(jobs);
      covers.forEach(n => n.remove());
      return finish;
    },
    async reject(s, boxes, full) {
      if (!full || (s.o2?.opts?.rejectStyle && s.o2.opts.rejectStyle !== 'theme')) return base.reject(s, boxes, full);
      // 에디토리얼 이중 교정 취소선(위·아래 두 줄) — 커서 없음
      const dur = durOf(s, 175);
      await Promise.all(boxes.map((b, i) => {
        const l1 = b.ownerDocument.createElement('b'); l1.className = 'cfx-strike cfx-ink-s1';
        const l2 = b.ownerDocument.createElement('b'); l2.className = 'cfx-strike cfx-ink-s2';
        b.append(l1, l2);
        const d0 = Math.min(i, 4) * 40;
        return Promise.all([
          play(l1, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: dur, delay: d0, easing: 'cubic-bezier(.22,1,.36,1)' }),
          play(l2, [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }], { duration: dur, delay: d0 + 45, easing: 'cubic-bezier(.22,1,.36,1)' }),
        ]);
      }));
      if (s.dead) return;
      await Promise.all(boxes.map(b => play(b, [{ opacity: 1 }, { opacity: 0 }], { duration: durOf(s, 230), easing: 'ease-out' })));
      ctx.end(s);
    },
  };
}
