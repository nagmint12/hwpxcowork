// 표의 소속과 정렬은 경계 기준으로 판단한다. 이미 엔진에서 얻은 표와 합친 칸을 우선한다.
import { add, all, attr, child, children, num, remove, set } from './pdf-flow-styles.js';

const zero = { left: 0, right: 0, top: 0, bottom: 0 };
const baseline = height => Math.round(height * 0.85);

export function asInline(t) {
  set(t, { textWrap: 'TOP_AND_BOTTOM' });
  set(child(t, 'hp:pos'), { treatAsChar: 1, flowWithText: 1, allowOverlap: 0, vertRelTo: 'PARA', horzRelTo: 'PARA',
    vertAlign: 'TOP', horzAlign: 'LEFT', vertOffset: 0, horzOffset: 0 });
}

// 입력 칸의 실제 경계와 원본 글의 경계가 모두 알려진 경우에만 가운데로 바꾼다.
// 한/글에서 CENTER의 실제 위 여백은 (칸 높이 - 내용 높이 + 위 - 아래) / 2 이다.
function cellPlan(lines, rect, styles, geometry = true) {
  const first = lines[0], last = lines.at(-1);
  const top = first.y - rect.y, bottom = rect.y + rect.h - last.y - last.h;
  const middle = geometry && top >= 0 && bottom >= 0 && Math.abs(top - bottom) <= first.h / 2;
  const margin = { ...zero, top: middle ? Math.max(0, top - bottom) : Math.max(0, top),
    bottom: middle ? Math.max(0, bottom - top) : 0 };
  for (const [i, line] of lines.entries()) {
    const left = line.x - rect.x, right = rect.x + rect.w - line.end;
    const centered = geometry && !line.bullet && line.measured && left >= 0 && right >= 0 && Math.abs(left - right) <= line.h / 4;
    const pitch = i === lines.length - 1 ? line.h : lines[i + 1].y - line.y;
    if (pitch <= 0) throw new Error('같은 칸의 글줄 순서를 확정할 수 없습니다.');
    set(line.p, { paraPrIDRef: styles.paragraph({ left: centered ? 0 : left, align: centered ? 'CENTER' : 'LEFT',
      line: pitch, bullet: line.bullet, base: num(line.p, 'paraPrIDRef') }) });
    remove(child(line.p, 'hp:linesegarray'));
  }
  return { margin, align: middle ? 'CENTER' : 'TOP' };
}

// 한/글은 문단 안에 남은 셀 크기의 배경 도형도 내용의 점유 높이에 넣는다.
// 동일 경계의 완전 불투명 배경만 표준 칸 채우기로 옮긴다. 부분 강조와 선은 건드리지 않는다.
function promoteFill(cell, sub, rect, styles) {
  const paints = children(sub, 'hp:p').flatMap(p => children(p, 'hp:run')).flatMap(r => children(r, 'hp:rect'));
  const backgrounds = [];
  for (const node of paints) {
    const pos = child(node, 'hp:pos'), size = child(node, 'hp:sz');
    const brush = child(child(node, 'hc:fillBrush'), 'hc:winBrush');
    if (attr(node, 'textWrap') !== 'BEHIND_TEXT' || num(pos, 'horzOffset') || num(pos, 'vertOffset') ||
      Math.abs(num(size, 'width') - rect.w) > 1 || Math.abs(num(size, 'height') - rect.h) > 1 ||
      attr(child(node, 'hp:lineShape'), 'style') !== 'NONE' || child(node, 'hp:drawText') ||
      num(brush, 'alpha') || !/^#[0-9A-F]{6}$/i.test(attr(brush, 'faceColor'))) continue;
    backgrounds.push({ node, color: attr(brush, 'faceColor'), z: num(node, 'zOrder') });
  }
  if (!backgrounds.length) return;
  const final = backgrounds.sort((a, b) => a.z - b.z).at(-1);
  set(cell, { borderFillIDRef: styles.cellFill(num(cell, 'borderFillIDRef'), final.color) });
  for (const paint of backgrounds) remove(paint.node);
}

// [hwpx-cowork] 닫힌 격자의 선을 칸 경계에서 자르면 폭의 절반씩 네 변에 남는다.
// 한/글 2022는 이 도형도 내용 높이에 넣는다(30pt 칸·10pt 글자의 기준선이 10pt 상승).
// 네 변이 모두 온전하고 기존 테두리가 없을 때만 칸 테두리로 옮긴다.
function promoteFrame(cell, sub, rect, styles) {
  const paints = children(sub, 'hp:p').flatMap(p => children(p, 'hp:run')).flatMap(r => children(r, 'hp:rect'));
  if (paints.length !== 4 || all(sub, 'hp:tbl').length) return;
  const edges = [];
  for (const node of paints) {
    const pos = child(node, 'hp:pos'), size = child(node, 'hp:sz');
    const brush = child(child(node, 'hc:fillBrush'), 'hc:winBrush'), color = attr(brush, 'faceColor');
    if (attr(node, 'textWrap') !== 'BEHIND_TEXT' || attr(pos, 'treatAsChar') !== '0' ||
      attr(pos, 'vertRelTo') !== 'PARA' || attr(pos, 'horzRelTo') !== 'COLUMN' ||
      attr(child(node, 'hp:lineShape'), 'style') !== 'NONE' || child(node, 'hp:drawText') ||
      num(brush, 'alpha') || !/^#[0-9a-f]{6}$/i.test(color)) return;
    const x = num(pos, 'horzOffset'), y = num(pos, 'vertOffset'), w = num(size, 'width'), h = num(size, 'height');
    const vertical = !y && h === rect.h && w > 0 && w * 10 < Math.min(rect.w, rect.h);
    const horizontal = !x && w === rect.w && h > 0 && h * 10 < Math.min(rect.w, rect.h);
    let side;
    if (vertical) side = !x ? 'left' : x + w === rect.w ? 'right' : null;
    if (horizontal) side = !y ? 'top' : y + h === rect.h ? 'bottom' : null;
    if (!side) return;
    edges.push({ tag: 'hh:' + side + 'Border', color, width: 2 * (vertical ? w : h) });
  }
  if (new Set(edges.map(e => e.tag)).size !== 4) return;
  const id = styles.cellFrame(num(cell, 'borderFillIDRef'), edges);
  if (id == null) return;
  set(cell, { borderFillIDRef: id });
  for (const node of paints) remove(node);
}

// PDF WASM의 셀 문단에 명시적 줄바꿈이 없더라도 줄 시작 textpos가 run 경계에
// 정확히 대응하면 그 위치를 실제 줄바꿈으로 보존한다. 그림 제어 문자는 8자리를 차지한다.
function preserveCellBreaks(p) {
  const segments = all(p, 'hp:lineseg');
  if (segments.length < 2 || all(p, 'hp:lineBreak').length) return;
  const positions = new Set(segments.slice(1).map(s => num(s, 'textpos')));
  const starts = [];
  let offset = 0;
  for (const run of children(p, 'hp:run')) {
    for (const el of children(run)) {
      if (el.tagName === 'hp:t' && !children(el).length) {
        if (positions.has(offset)) starts.push(el);
        offset += el.textContent.length;
      } else if (['hp:rect', 'hp:line', 'hp:pic'].includes(el.tagName)) offset += 8;
      else return;
    }
  }
  if (starts.length !== positions.size) return;
  for (const el of starts) el.insertBefore(add(el, 'hp:lineBreak'), el.firstChild);
  remove(child(p, 'hp:linesegarray'));
}

export function alignImportedTable(block, page) {
  const xs = new Map([[0, block.x]]), ys = new Map([[0, block.y]]);
  const cells = children(block.node, 'hp:tr').flatMap(r => children(r, 'hp:tc'));
  for (const cell of cells) {
    const addr = child(cell, 'hp:cellAddr'), size = child(cell, 'hp:cellSz'), span = child(cell, 'hp:cellSpan');
    const col = num(addr, 'colAddr'), row = num(addr, 'rowAddr');
    if (!xs.has(col) || !ys.has(row)) continue;
    const rect = { x: xs.get(col), y: ys.get(row), w: num(size, 'width'), h: num(size, 'height') };
    xs.set(col + num(span, 'colSpan'), rect.x + rect.w);
    ys.set(row + num(span, 'rowSpan'), rect.y + rect.h);
    const sub = child(cell, 'hp:subList'), mg = child(cell, 'hp:cellMargin');
    if (sub && mg && attr(cell, 'hasMargin') === '1' && !Object.keys(zero).some(k => num(mg, k))) {
      for (const p of children(sub, 'hp:p')) preserveCellBreaks(p);
      promoteFill(cell, sub, rect, page.styles);
      promoteFrame(cell, sub, rect, page.styles);
    }
    if (!sub || !mg || attr(sub, 'vertAlign') !== 'TOP' || attr(cell, 'hasMargin') !== '1' ||
      Object.keys(zero).some(k => num(mg, k)) || all(sub, 'hp:tbl').length) continue;
    const lines = [];
    for (const p of children(sub, 'hp:p')) {
      const segs = all(p, 'hp:lineseg');
      if (segs.length !== 1 || !p.textContent.trim()) break;
      const seg = segs[0], h = num(seg, 'vertsize'), x = rect.x + num(seg, 'horzpos');
      const y = rect.y + num(seg, 'vertpos') + num(seg, 'baseline');
      const spans = page.measure(x, y, rect.x + rect.w);
      if (!spans.length || !h) break;
      lines.push({ p, x, y: y - baseline(h), h, spans, measured: true, end: spans.at(-1).end });
    }
    if (!lines.length || lines.length !== children(sub, 'hp:p').length ||
      lines.some((l, i) => l.y < rect.y || l.y + l.h > rect.y + rect.h || (i && l.y <= lines[i - 1].y))) continue;
    for (const line of lines) page.markers.character(line);
    const plan = cellPlan(lines, rect, page.styles);
    set(sub, { vertAlign: plan.align });
    set(mg, plan.margin);
  }
}

export function makeTable(page, rect, rowCount, colCount, cells, vertical = false) {
  const id = page.nextId();
  const t = add(page.root, 'hp:tbl', { id, zOrder: 0, numberingType: 'NONE', textWrap: 'IN_FRONT_OF_TEXT',
    textFlow: 'BOTH_SIDES', lock: 0, dropcapstyle: 'None', pageBreak: 'NONE', repeatHeader: 0,
    rowCnt: rowCount, colCnt: colCount, cellSpacing: 0, borderFillIDRef: 1, noAdjust: 0 });
  add(t, 'hp:sz', { width: rect.w, widthRelTo: 'ABSOLUTE', height: rect.h, heightRelTo: 'ABSOLUTE', protect: 0 });
  add(t, 'hp:pos', { treatAsChar: 0, affectLSpacing: 0, flowWithText: 0, allowOverlap: 1,
    vertRelTo: 'PAPER', horzRelTo: 'PAPER', vertAlign: 'TOP', horzAlign: 'LEFT', vertOffset: rect.y, horzOffset: rect.x });
  add(t, 'hp:outMargin', zero);
  add(t, 'hp:inMargin', zero);
  const rows = Array.from({ length: rowCount }, () => add(t, 'hp:tr'));
  for (const c of cells) {
    // [hwpx-cowork] 2026-12-16 상자 칸(pdf-flow-panels.js): 칸 채우기·테두리(borderFill), 가로 병합(colSpan).
    const tc = add(rows[c.row], 'hp:tc', { name: '', header: 0, hasMargin: 1, protect: 0, editable: 0, dirty: 0, borderFillIDRef: c.borderFill ?? 1 });
    const plan = c.lines.length && !vertical ? cellPlan(c.lines, c, page.styles, c.geometry) : { margin: zero, align: 'CENTER' };
    const sub = add(tc, 'hp:subList', { id: '', textDirection: vertical ? 'VERTICAL' : 'HORIZONTAL', lineWrap: 'BREAK',
      vertAlign: plan.align, linkListIDRef: 0, linkListNextIDRef: 0, textWidth: 0, textHeight: 0, hasTextRef: 0, hasNumRef: 0 });
    for (const line of c.lines) {
      if (vertical) {
        remove(child(line.p, 'hp:linesegarray'));
        set(line.p, { paraPrIDRef: page.styles.paragraph({ line: line.w, align: 'CENTER' }) });
      }
      sub.appendChild(line.p);
    }
    if (!c.lines.length) {
      const p = add(sub, 'hp:p', { id: 0, paraPrIDRef: 0, styleIDRef: 0, pageBreak: 0, columnBreak: 0, merged: 0 });
      add(add(p, 'hp:run', { charPrIDRef: page.styles.small() }), 'hp:t');
    }
    add(tc, 'hp:cellAddr', { colAddr: c.col, rowAddr: c.row });
    add(tc, 'hp:cellSpan', { colSpan: c.colSpan ?? 1, rowSpan: c.span ?? 1 });
    add(tc, 'hp:cellSz', { width: c.w, height: c.h });
    add(tc, 'hp:cellMargin', c.after ? { ...plan.margin, bottom: c.after } : plan.margin);
  }
  remove(t);
  return { ...rect, table: true, node: t };
}

// 후보 선분이 실제로 맞닿아 닫힌 격자를 이룰 때만 복원한다. 같은 축의 분절선은
// 두께 안에서 연결하고, 가로선이 끊긴 열은 해당 행을 합친다. 원래 선·채우기는 유지한다.
export function ruledTables(page, lines, objects) {
  const v = [], h = [];
  for (const { node, x, y, w, h: height } of objects) {
    if (node.tagName !== 'hp:rect' || !child(node, 'hc:fillBrush')) continue;
    if (height > 10 * w && w > 0) v.push({ x: Math.round(x + w / 2), a: y, b: y + height, width: w });
    if (w > 10 * height && height > 0) h.push({ y: Math.round(y + height / 2), a: x, b: x + w, width: height });
  }
  const tables = [], taken = new Set();
  if (v.length < 3 || h.length < 3 || v.length * h.length > 100000) return tables;
  const axes = new Map();
  for (const seg of v.sort((a, b) => a.a - b.a)) {
    const parts = axes.get(seg.x) || [];
    const prev = parts.at(-1);
    if (prev && seg.a - prev.b <= Math.max(prev.width, seg.width)) prev.b = Math.max(prev.b, seg.b);
    else parts.push(seg);
    axes.set(seg.x, parts);
  }
  for (const top of h.sort((a, b) => a.y - b.y)) {
    const cols = [...axes.values()].flat().filter(s => s.x >= top.a && s.x <= top.b && Math.abs(s.a - top.y) <= s.width + top.width)
      .sort((a, b) => a.x - b.x);
    if (cols.length < 3 || Math.abs(cols[0].x - top.a) > top.width || Math.abs(cols.at(-1).x - top.b) > top.width) continue;
    const left = cols[0].x, right = cols.at(-1).x;
    const bottom = h.find(s => s.y > top.y && s.a <= left && s.b >= right && cols.every(c => Math.abs(c.b - s.y) <= c.width + s.width));
    if (!bottom) continue;
    const rows = h.filter(s => s.y >= top.y && s.y <= bottom.y && s.a >= left - s.width && s.b <= right + s.width);
    if (rows.length < 3 || rows.some((r, i) => i && r.y <= rows[i - 1].y) || rows.length * cols.length > 4096) continue;
    const group = lines.filter(l => !taken.has(l) && l.x >= left && l.x < right && l.y >= top.y && l.y + l.h <= bottom.y);
    if (!group.length || group.length * rows.length * cols.length > 1000000) continue;
    const cells = [];
    for (let j = 0; j < cols.length - 1; j++) {
      const x = cols[j].x, end = cols[j + 1].x;
      let start = 0;
      for (let i = 1; i < rows.length; i++) {
        if (rows[i].a > x || rows[i].b < end) continue;
        const y = rows[start].y, lower = rows[i].y;
        const contents = group.filter(l => l.x >= x && l.x < end && l.y >= y && l.y + l.h <= lower);
        cells.push({ x, y, w: end - x, h: lower - y, lines: contents, col: j, row: start, span: i - start });
        start = i;
      }
    }
    if (cells.reduce((n, c) => n + c.lines.length, 0) !== group.length ||
      cells.some(c => c.lines.some((l, i) => l.end > c.x + c.w + l.h / 2 || (i && l.y <= c.lines[i - 1].y)))) continue;
    const rect = { x: left, y: top.y, w: right - left, h: bottom.y - top.y };
    tables.push(makeTable(page, rect, rows.length - 1, cols.length - 1, cells));
    for (const line of group) taken.add(line);
  }
  for (const line of taken) line.inGrid = true;
  return tables;
}

