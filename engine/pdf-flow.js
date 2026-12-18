// [hwpx-cowork] PDF 전용 WASM의 쪽별 배치 결과와 sourceSpans를 편집 가능한 HWPX로 조립한다.
// PDF가 입력인 작업자에서만 사용한다. 사용자가 올린 HWPX나 편집 중인 문서를 다시 조립하지 않는다.
import { HwpxContainer } from './container.js';
import { FlowStyles, add, all, attr, child, children, num, parse, remove, serialize, set } from './pdf-flow-styles.js';
import { Markers } from './pdf-flow-markers.js';
import { pdfWitness, reconcileFragments } from './pdf-flow-fragments.js';
import { alignImportedTable, asInline, makeTable, ruledTables } from './pdf-flow-tables.js';
import { pdfInk } from './pdf-flow-ink.js';
import { rotatedTextArt } from './pdf-flow-textart.js';
import { boxTables } from './pdf-flow-panels.js';

const hu = pt => Math.round(pt * 100);
const readingOrder = (a, b) => a.y - b.y || a.x - b.x;
const min = (items, fn) => items.reduce((v, t) => Math.min(v, fn(t)), Infinity);
const max = (items, fn) => items.reduce((v, t) => Math.max(v, fn(t)), -Infinity);

// WASM의 줄 상자 폭은 글자 끝 위치보다 넓을 수 있다. 원본 글자 영역의 끝을 별도로 구한다.
// 기준선과 시작점은 정수 HU로 따로 반올림되므로 합의 오차 1 HU만 허용한다.
function indexSpans(spans) {
  const byY = new Map();
  for (const { bounds, baseline } of spans || []) {
    const y = hu(baseline), [x, , w] = bounds.map(hu);
    if (!byY.has(y)) byY.set(y, []);
    byY.get(y).push({ x, w, end: x + w });
  }
  for (const list of byY.values()) list.sort((a, b) => a.x - b.x);
  return (x, y, right) => {
    for (const key of [y, y - 1, y + 1]) {
      const row = byY.get(key);
      if (!row) continue;
      let a = 0, b = row.length;
      while (a < b) {
        const m = (a + b) >> 1;
        if (row[m].x < x - 1) a = m + 1;
        else b = m;
      }
      if (!row[a] || Math.abs(row[a].x - x) > 1) continue;
      let stop = a + 1;
      while (stop < row.length && row[stop].x < right - 1) stop++;
      return row.slice(a, stop);
    }
    return [];
  };
}

function objectRect(node) {
  const pos = child(node, 'hp:pos'), sz = child(node, 'hp:sz');
  if (!pos || !sz || attr(pos, 'treatAsChar') === '1') return null;
  return { node, x: num(pos, 'horzOffset'), y: num(pos, 'vertOffset'), w: num(sz, 'width'), h: num(sz, 'height') };
}

function frameLines(frame, page) {
  const sub = child(child(frame.node, 'hp:drawText'), 'hp:subList');
  const paragraphs = children(sub, 'hp:p');
  const rotated = num(child(frame.node, 'hp:rotationInfo'), 'angle') % 180 !== 0;
  const result = [];
  for (const p of paragraphs) {
    if (!p.textContent.trim() && !all(p, 'hp:pic').length && !all(p, 'hp:tbl').length) continue;
    const seg = child(child(p, 'hp:linesegarray'), 'hp:lineseg');
    if (rotated) { result.push({ ...frame, p, vertical: true }); continue; }
    const h = num(seg, 'vertsize') || frame.h;
    const baseY = frame.y + num(seg, 'vertpos') + (num(seg, 'baseline') || Math.round(h * 0.95));
    const x = frame.x + num(seg, 'horzpos');
    // 한/글 재저장본에서 글자 높이의 85%가 수평 본문 기준선이다. PDF 프레임의
    // top(95% 기준)을 본문 위로 복사하면 글자 크기의 10%만큼 위로 뜬다.
    const y = baseY - Math.round(h * 0.85);
    const line = { x, y, h, p, baseY, end: x + frame.w };
    result.push(line);
  }
  return result;
}

function annotate(lines, page) {
  const starts = new Map();
  for (const line of [...lines].sort((a, b) => b.x - a.x)) {
    const right = Math.min(line.end, starts.get(line.baseY) ?? Infinity);
    starts.set(line.baseY, line.x);
    line.spans = page.measure(line.x, line.baseY, right);
    line.measured = line.spans.length > 0;
    if (line.measured) line.end = line.spans.at(-1).end;
    page.markers.character(line);
  }
}

// 같은 높이를 공유하는 글은 세로로 쌓지 않는다. 반복되는 단의 빈 경계를 따라
// 한 줄짜리 상자가 아닌 하나의 표 안에서 단마다 위에서 아래 순서로 편집한다.
function splitColumns(group) {
  const sorted = [...group].sort((a, b) => a.x - b.x);
  const cols = [];
  for (const line of sorted) {
    let col = cols.at(-1);
    if (!col || line.x >= col.end) {
      col = { x: line.x, end: line.end, lines: [] };
      cols.push(col);
    }
    col.end = Math.max(col.end, line.end);
    col.lines.push(line);
  }
  return cols;
}

function parallel(page, lines) {
  if (lines.length === 1) return lines[0];
  let columns = splitColumns(lines);
  if (columns.some(c => c.lines.sort(readingOrder).some((l, i) => i && l.y <= c.lines[i - 1].y))) {
    // 원본에서 겹친 글이라도 모두 남긴다. 독립적인 시작점을 셀 경계로 쓴다.
    columns = [...lines].sort((a, b) => a.x - b.x).map(l => ({ x: l.x, end: l.end, lines: [l] }));
  }
  if (columns.length < 2 || columns.some((c, i) => i && c.x === columns[i - 1].x)) return null;
  const x = columns[0].x, y = min(lines, l => l.y);
  const h = max(lines, l => l.y + l.h) - y;
  const right = Math.max(page.width, columns.at(-1).x + columns.at(-1).lines[0].h);
  const cells = columns.map((c, i) => ({
    col: i, row: 0, x: c.x, y, w: (columns[i + 1]?.x ?? right) - c.x, h, lines: c.lines, geometry: false,
  }));
  return makeTable(page, { x, y, w: right - x, h }, 1, columns.length, cells);
}

function blocksFor(page, lines) {
  const blocks = [];
  for (let i = 0; i < lines.length;) {
    const first = lines[i++];
    if (first.table) { blocks.push(first); continue; }
    const group = [first];
    let lower = first.y + first.h;
    // 겹치는 글줄의 묶음을 찾는다. 정상적인 자간·줄 간격의 단일 본문은 문단으로 둔다.
    while (i < lines.length && !lines[i].table && lines[i].y < lower && group.length < 128) {
      const item = lines[i++];
      group.push(item);
      lower = Math.max(lower, item.y + item.h);
    }
    if (group.length > 1 && splitColumns(group).length > 1) {
      while (i < lines.length && !lines[i].table && lines[i].y - lower < lines[i].h && group.length < 128) {
        const item = lines[i];
        const cols = splitColumns([...group, item]);
        if (cols.length < 2 || cols.some(c => c.lines.sort(readingOrder).some((l, k) => k && l.y < c.lines[k - 1].y + c.lines[k - 1].h))) break;
        group.push(item);
        i++;
        lower = Math.max(lower, item.y + item.h);
      }
    }
    const block = parallel(page, group);
    if (block) blocks.push(block);
    else blocks.push(...group);
  }
  return blocks;
}

function verticalNotes(page, items, run) {
  const columns = new Map();
  for (const item of items) {
    const key = item.x + '/' + item.w;
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push(item);
  }
  for (const column of columns.values()) {
    column.sort(readingOrder);
    const { x, w } = column[0];
    // 가로로 그린 글을 90도 돌린 PDF와 한/글의 세로쓰기 글자 폭은 다르다.
    // 원래 중심 양쪽의 빈 범위를 나눠 사용하고 가느다란 빈 행이 커지는 것을 피한다.
    const rows = column.map((l, i) => {
      const before = i ? l.y - column[i - 1].y - column[i - 1].h : l.y;
      const after = i + 1 < column.length ? column[i + 1].y - l.y - l.h : page.height - l.y - l.h;
      const pad = Math.floor(Math.max(0, Math.min(w, before / 2, after / 2)));
      return { row: i, col: 0, x, y: l.y - pad, w, h: l.h + 2 * pad, lines: [l] };
    });
    const y = rows[0].y, end = rows.at(-1).y + rows.at(-1).h;
    for (let i = 0; i + 1 < rows.length; i++) {
      const gap = rows[i + 1].y - rows[i].y - rows[i].h;
      if (gap > 0) {
        rows[i].h += gap;
        rows[i].after = gap;
      }
    }
    run.appendChild(makeTable(page, { x, y, w, h: end - y }, rows.length, 1, rows, true).node);
  }
}

function emit(page, host, blocks) {
  if (!blocks.length) return;
  remove(child(host, 'hp:linesegarray'));
  // 쪽 기준 장식은 본문과 한 번만 연결한다. 첫 줄 전 여백도 본문 흐름에 편입한다.
  const gap = blocks[0].y - page.top;
  const anchor = gap >= 100;
  if (anchor) {
    set(host, { paraPrIDRef: page.styles.paragraph({ line: gap }) });
    for (const r of children(host, 'hp:run')) set(r, { charPrIDRef: page.styles.small() });
  }
  let previous = host;
  for (const [i, b] of blocks.entries()) {
    let p;
    if (b.table) {
      p = set(page.root.ownerDocument.createElementNS(host.namespaceURI, 'hp:p'),
        { id: 0, styleIDRef: 0, pageBreak: 0, columnBreak: 0, merged: 0 });
      asInline(b.node);
      add(p, 'hp:run', { charPrIDRef: page.styles.small() }).appendChild(b.node);
    } else {
      p = b.p;
      remove(child(p, 'hp:linesegarray'));
    }
    const pitch = blocks[i + 1] ? blocks[i + 1].y - b.y : b.h;
    const line = pitch > 0 ? Math.min(pitch, b.h) : b.h;
    const next = Math.max(0, pitch - line);
    const props = { line, next, left: b.x - page.left, bullet: b.bullet, base: num(p, 'paraPrIDRef') };
    if (b.rule) {
      const { bar, id } = b.rule;
      props.border = { borderFillIDRef: id, offsetLeft: page.left - Math.round(bar.x + bar.w / 2),
        offsetTop: b.y - bar.y, offsetBottom: bar.y + bar.h - b.y - line - next };
      remove(bar.node);
    }
    set(p, { paraPrIDRef: page.styles.paragraph(props) });
    // 단독 아이콘·인용부호와 구별되는 ‘그림 제목 다음에 왼쪽 선을 두른 리드문’의 역할.
    if (b.icon && blocks[i + 1]?.rule) page.styles.role(p, '절 제목');
    if (b.rule && blocks[i - 1]?.icon) page.styles.role(p, '리드문');
    if (i === 0 && !anchor) {
      for (const r of children(host, 'hp:run').reverse()) p.insertBefore(r, p.firstChild);
      set(p, { pageBreak: num(host, 'pageBreak'), columnBreak: num(host, 'columnBreak') });
      page.root.replaceChild(p, host);
    } else page.root.insertBefore(p, previous.nextSibling);
    previous = p;
  }
}

async function convertSection(page) {
  const hosts = children(page.root, 'hp:p');
  const paper = all(page.root, 'hp:pagePr')[0], margins = child(paper, 'hp:margin');
  page.top = num(margins, 'top') + num(margins, 'header');
  page.left = num(margins, 'left');
  page.width = num(paper, 'width') - num(margins, 'right');
  page.paperWidth = num(paper, 'width');
  page.height = num(paper, 'height');
  for (const host of hosts) {
    const runs = children(host, 'hp:run');
    const items = runs.flatMap(r => children(r)).map(objectRect).filter(Boolean);
    const frames = items.filter(o => child(o.node, 'hp:drawText'));
    if (!frames.length) continue;
    const objects = items.filter(o => !child(o.node, 'hp:drawText'));
    const contents = frames.flatMap(f => frameLines(f, page));
    const horizontal = contents.filter(l => !l.vertical).sort(readingOrder);
    const lines = (await reconcileFragments(horizontal, page)).sort(readingOrder);
    // [hwpx-cowork] 2026-12-16 90°·270° 돌린 글줄은 글맵시로(글자 방향이 원본과 같은 유일한 한/글 개체).
    const turned = contents.filter(l => l.vertical);
    const upright = turned.length ? rotatedTextArt(page, turned, await page.ink.glyphs(page.index)) : [];
    for (const frame of frames) remove(frame.node);
    annotate(lines, page);
    const tables = objects.filter(o => o.node.tagName === 'hp:tbl');
    for (const table of tables) {
      alignImportedTable(table, page);
      table.table = true;
    }
    // 원본 종이 기준 배경·도형은 그 순서를 보존하면서 새 본문 뒤에 놓는다.
    for (const o of objects) if (!o.table) set(o.node, { textWrap: 'BEHIND_TEXT' });
    const grids = ruledTables(page, lines, objects);
    // [hwpx-cowork] 2026-12-16 글을 품은 상자(카드·글 상자·바깥 틀)는 상자 경계를 칸으로 한 표로(pdf-flow-panels.js).
    // 상자 줄을 잇는 연결선(체계도의 가지 선)은 그 줄들을 한 표로 묶고 빈 칸 테두리가 된다.
    const blockers = [...tables, ...grids].map(t => ({ x: t.x, y: t.y, w: t.w, h: t.h }));
    const panels = boxTables(page, lines.filter(l => !l.inGrid), objects, await page.ink.boxes(page.index), blockers,
      await page.ink.rules(page.index));
    for (const line of panels.taken) line.inGrid = true;
    const shown = objects.filter(o => !panels.removed.has(o));
    const body = lines.filter(l => !l.inGrid);
    await page.markers.decorate(body, shown);
    verticalNotes(page, upright, runs.at(-1));
    const floating = tables.filter(t => body.some(l => l.y < t.y + t.h && l.y + l.h > t.y));
    const inline = tables.filter(t => !floating.includes(t));
    const blocks = blocksFor(page, [...body, ...grids, ...panels.tables, ...inline].sort(readingOrder));
    emit(page, host, blocks);
    page.stats.frames += frames.length;
    page.stats.lines += lines.length;
    page.stats.recoveredGrids += grids.length;
    page.stats.boxTables += panels.tables.length;
    page.stats.vertical += contents.length - horizontal.length;
  }
  if (all(page.root, 'hp:drawText').length) throw new Error('중첩 글상자의 본문 소속을 확인할 수 없습니다.');
}

export async function editablePdfHwpx(bytes, diagnostics, pdfBytes) {
  const container = await HwpxContainer.load(bytes);
  const styles = new FlowStyles(container), markers = new Markers(styles);
  const stats = { frames: 0, lines: 0, recoveredGrids: 0, vertical: 0, textart: 0, textartApprox: 0, boxTables: 0, reconciledGroups: 0, unverifiedPages: 0 };
  const pages = new Map((diagnostics?.pages || []).map(p => [p.outputSection, p]));
  const sections = container.sectionNames();
  // 원본의 다음 구역도 같은 개체 ID 공간을 쓴다. 모든 구역을 먼저 훑고 새 번호를 시작한다.
  let id = 0;
  for (const name of sections) {
    for (const m of container.getText(name).matchAll(/\bid="(\d+)"/g)) id = Math.max(id, Number(m[1]));
  }
  const witness = pdfWitness(pdfBytes), ink = pdfInk(pdfBytes);
  try {
    for (const [index, name] of sections.entries()) {
      const source = container.getText(name);
      if (!source.includes('<hp:drawText')) continue;
      const doc = parse(source), root = doc.documentElement;
      const meta = pages.get(index);
      await convertSection({ root, styles, markers, stats, witness, ink, index: meta?.sourcePage ?? index,
        measure: indexSpans(meta?.sourceSpans), nextId: () => ++id });
      container.setText(name, serialize(doc));
    }
  } finally { await witness.close(); await ink.close(); }
  if (!stats.frames) return { bytes, stats };
  styles.save();
  markers.save();
  return { bytes: await container.save(), stats };
}

