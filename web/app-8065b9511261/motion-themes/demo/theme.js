import { play, tr, travelMs } from '../geometry.js';
import { durOf, burstParticles } from '../basic/theme.js';

function toolKind(p) {
  const t = p.type || 'replace';
  if (['table','table_edit'].includes(t)) return 'table';
  if (t === 'figure') return 'image';
  if (['format','style','restyle'].includes(t)) return 'format';
  return null;
}
const selectors = {
  table: ['[data-menu="table"] .menu-title','button[data-cmd="table:create"]'],
  image: ['button[data-cmd="insert:image"]','[data-menu="insert"] .menu-title'],
  format: ['button[data-cmd="format:char-shape"]','[data-menu="format"] .menu-title'],
};
export function menuPoint(v, kind) {
  if (!v || !kind) return null;
  const f = v.frame.getBoundingClientRect();
  for (const selector of selectors[kind]) for (const el of v.doc.querySelectorAll(selector)) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = v.doc.elementFromPoint(x, y);
    if (!hit || !el.contains(hit)) continue;
    const point = { x: f.left + x, y: f.top + y };
    if (point.x >= 0 && point.x < innerWidth && point.y >= 0 && point.y < innerHeight) return point;
  }
  return null;
}
function grid(doc, table) {
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  const nr = Math.max(1, rows.length);
  const nc = Math.max(1, ...rows.map(r => Array.isArray(r) ? r.length : r.cells?.length || 1));
  const cols = Math.min(8, nc), count = Math.min(8, nr) * cols;
  const g = doc.createElement('span'); g.className = 'cfx-grid';
  g.style.gridTemplateColumns = 'repeat(' + cols + ', 8px)';
  for (let i = 0; i < count; i++) g.append(doc.createElement('i'));
  const label = doc.createElement('b'); label.textContent = nr + '행 × ' + nc + '열'; g.append(label);
  return g;
}
export function matches(ctx, s) {
  const kind = toolKind(s.p || {});
  return !kind || s.o2.st !== 'full' || s.kind !== 'apply' || !!menuPoint(ctx.env(), kind);
}
export function create(ctx, base) {
  return { ...base,
    async depart(s, cursor, from) {
      const kind = toolKind(s.p);
      const point = menuPoint(ctx.env(), kind);
      if (!point) return from;
      await play(cursor, [{ transform: tr(from) }, { transform: tr(point) }], { duration: durOf(s, travelMs(from,point)), easing: 'cubic-bezier(.42,0,.22,1)', fill: 'none' });
      if (s.dead || !cursor.isConnected) return from;
      cursor.style.transform = tr(point);
      const click = document.createElement('i'); click.className = 'cfx-click'; cursor.append(click);
      await play(click, [{ transform: 'scale(.3)', opacity: 1 }, { transform: 'scale(1.85)', opacity: 0 }], { duration: durOf(s, 170), easing: 'ease-out' });
      if (s.dead || !cursor.isConnected) return from;
      if (s.p.type === 'table') {
        const picker = grid(document, s.p.table); cursor.append(picker);
        await play(picker, [{ clipPath: 'inset(0 75% 80% 0)', opacity: .85 }, { clipPath: 'inset(0)', opacity: 1, offset: .6 }, { clipPath: 'inset(0)', opacity: 1 }], { duration: durOf(s, 380), easing: 'cubic-bezier(.16,1,.3,1)' });
        picker.remove();
      }
      click.remove(); return point;
    },
    coverRects(s, rr) { return s.p.type === 'replace' && !s.approximate ? rr : base.coverRects(s, rr); },
    unfold(s, rr) {
      if (s.p.type !== 'table') base.unfold(s, rr);
    },
    async reveal(s, rr, covers) {
      if (s.p.type !== 'table' || !s.objectAbs?.length) return base.reveal(s, rr, covers);
      const boxes = s.objectAbs.map(r => ctx.box(s, 'cfx-table-grow', { ...r, x: r.x - s.o.x, y: r.y - s.o.y }));
      const visible = rr.at(-1);
      const finish = {x:visible.x+visible.w, y:visible.y+visible.h};
      const dur = durOf(s, travelMs(rr[0],finish,'sweep'));
      const jobs = boxes.map(b => play(b, [
        { transform: 'scale(.05,.08)', opacity: .85 },
        { transform: 'scale(1.015,1.015)', opacity: 1, offset: .78 },
        { transform: 'scale(1,1)', opacity: 0 },
      ], { duration: dur, easing: 'cubic-bezier(.16,1,.3,1)' }));
      jobs.push(...covers.map(b => play(b, [{ opacity: 1 }, { opacity: 0 }], { duration: dur, easing: 'ease-out' })));
      if (s.cur) jobs.push(play(s.cur,[{transform:s.cur.style.transform},{transform:tr(finish)}],{duration:dur}));
      await Promise.all(jobs);
      [...covers, ...boxes].forEach(b => b.remove());
      burstParticles(s, finish, ['#2563eb', '#38bdf8', '#0ea5e9'], 6);
      return finish;
    },
  };
}
