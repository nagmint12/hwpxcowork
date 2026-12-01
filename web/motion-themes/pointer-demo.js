import { play, tr, travelMs } from './geometry.js';
import { scaleMs } from './runtime.js';

const tools = {
  table: ['[data-menu="table"] .menu-title', 'button[data-cmd="table:create"]'],
  image: ['button[data-cmd="insert:image"]', '[data-menu="insert"] .menu-title'],
  format: ['button[data-cmd="format:char-shape"]', '[data-menu="format"] .menu-title'],
  toc: ['[data-cmd="tool:toc-update"]', '[data-menu="tool"] .menu-title'],
};

export function toolPoint(view, type) {
  const kind = { table: 'table', table_edit: 'table', figure: 'image', format: 'format', style: 'format', restyle: 'format', toc: 'toc' }[type];
  if (!view || !kind) return null;
  const frame = view.frame.getBoundingClientRect();
  for (const selector of tools[kind]) for (const el of view.doc.querySelectorAll(selector)) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (!el.contains(view.doc.elementFromPoint(x, y))) continue;
    const point = { x: frame.left + x, y: frame.top + y };
    if (view.frame.ownerDocument.elementFromPoint(point.x, point.y) === view.frame) return point;
  }
  return null;
}

// 포인터의 장식만 그린다. 메뉴의 선택·포커스나 문서 편집에는 관여하지 않는다.
export async function visitTool(cursor, from, point, table, opts) {
  if (!point) return from;
  if (Math.hypot(point.x-from.x, point.y-from.y) > 1) {
    await play(cursor, [{ transform: tr(from) }, { transform: tr(point) }],
      { duration: scaleMs(travelMs(from, point), opts), easing: 'cubic-bezier(.42,0,.22,1)' });
  }
  if (!cursor.isConnected) return point;
  cursor.style.transform = tr(point);
  const doc = cursor.ownerDocument;
  const click = doc.createElement('i');
  click.className = 'cfx-click';
  cursor.append(click);
  await play(click, [{ transform: 'scale(.6)', opacity: .85 }, { transform: 'scale(1.65)', opacity: 0 }],
    { duration: scaleMs(170, opts), easing: 'ease-out' });
  click.remove();
  if (!table || !cursor.isConnected) return point;
  const rows = Array.isArray(table.rows) ? table.rows : [];
  const nr = Math.max(1, rows.length);
  const nc = Math.max(1, ...rows.map(row => Array.isArray(row) ? row.length : row.cells?.length || 1));
  const grid = doc.createElement('span'), label = doc.createElement('b');
  grid.className = 'cfx-grid';
  grid.style.gridTemplateColumns = 'repeat(' + Math.min(nc, 8) + ', 8px)';
  for (let i = 0; i < Math.min(nr, 8) * Math.min(nc, 8); i++) grid.append(doc.createElement('i'));
  label.textContent = nr + '행 × ' + nc + '열';
  grid.append(label); cursor.append(grid);
  await play(grid, [{ clipPath: 'inset(0 75% 80% 0)', opacity: .85 }, { clipPath: 'inset(0)', opacity: 1, offset: .6 }, { clipPath: 'inset(0)', opacity: 1 }],
    { duration: scaleMs(380, opts), easing: 'cubic-bezier(.16,1,.3,1)' });
  grid.remove();
  return point;
}
