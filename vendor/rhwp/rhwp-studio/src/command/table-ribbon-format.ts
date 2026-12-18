import type { BorderLineInfo, CellInfo, CellProperties, TableDimensions } from '../core/types.ts';

// [hwpx-cowork] 표 리본 미리보기와 문서에 보내는 선·채움을 같은 규칙으로 계산한다.
export const tablePresets = ['plain', 'filled', 'report', 'apa'] as const;
export type TablePreset = typeof tablePresets[number];
export const borderPositions = ['top', 'bottom', 'left', 'right', 'centerHorizontal', 'centerVertical', 'center', 'outside',
  'horizontal', 'vertical', 'all', 'none', 'inside'] as const;
export type BorderPosition = typeof borderPositions[number];
export const borderTypes = [1, 2, 3, 8] as const;
export const borderWidths = [[0, '0.10'], [2, '0.15'], [4, '0.25'], [7, '0.50'], [10, '1.00']] as const;
export const borderKeys = ['borderLeft', 'borderRight', 'borderTop', 'borderBottom'] as const;
type Side = typeof borderKeys[number];
// 대학혁신센터 표준 HWPX의 본문 표: 제목행 회색, 검정 0.15 mm 격자, 0.50 mm 윗선·제목행 아래 이중선.
export const standardHeaderFill = '#BFBFBF';
const rule = (type: number, width: number): BorderLineInfo => ({ type, width, color: '#000000' });
const none = rule(0, 2);
const thin = rule(1, 2);
const heavy = rule(1, 7);
const double = rule(8, 7);

export function fillProps(color: string | null): Partial<CellProperties> {
  return color ? { fillType: 'solid', fillColor: color, patternType: -1 } : { fillType: 'none' };
}

export function presetCell(preset: TablePreset, cell: CellInfo, size: Pick<TableDimensions, 'rowCount' | 'colCount'>, headerRows = 1): Partial<CellProperties> {
  const header = cell.row < headerRows;
  const vertical = (edge: number) => {
    const outer = edge === 0 || edge === size.colCount;
    if (preset === 'apa' || (preset === 'report' && outer)) return none;
    return preset === 'filled' && outer ? heavy : thin;
  };
  const horizontal = (boundary: number) => {
    if (preset === 'plain') return thin;
    if (boundary === 0) return heavy;
    if (preset === 'report') return boundary === headerRows ? double : thin;
    if (boundary === size.rowCount) return heavy;
    if (boundary === headerRows) return preset === 'apa' ? thin : heavy;
    return preset === 'apa' ? none : thin;
  };
  let fill: string | null = null;
  if (header && (preset === 'filled' || preset === 'report')) fill = standardHeaderFill;
  else if (preset === 'filled') fill = (cell.row - headerRows) % 2 ? '#E6E6E6' : '#F2F2F2';
  return {
    ...fillProps(fill), borderLeft: vertical(cell.col), borderRight: vertical(cell.col + cell.colSpan),
    borderTop: horizontal(cell.row), borderBottom: horizontal(cell.row + cell.rowSpan), borderPaintSides: [true, true, true, true],
    diagonalLine: 0, diagonalSlash: 0, diagonalBackSlash: 0, centerLine: 'NONE',
  };
}

/** An entire HWP cell side is one stroke, including the side of a merged cell. */
function visitEdge(cell: CellInfo, side: Side, visit: (segment: string) => void): void {
  const vertical = side === 'borderLeft' || side === 'borderRight';
  const axis = vertical ? 'v' : 'h';
  const at = vertical ? cell.col + (side === 'borderRight' ? cell.colSpan : 0)
    : cell.row + (side === 'borderBottom' ? cell.rowSpan : 0);
  const start = vertical ? cell.row : cell.col;
  const end = start + (vertical ? cell.rowSpan : cell.colSpan);
  for (let i = start; i < end; i++) visit(`${axis}:${at}:${i}`);
}

export function borderPatches(cells: ReadonlyMap<number, CellInfo>, position: BorderPosition, pen: BorderLineInfo) {
  const changes: Record<number, Partial<CellProperties>> = {};
  const center = position === 'center' || position === 'centerHorizontal' || position === 'centerVertical';
  if (center && cells.size === 1) {
    // 한/글 HWPX의 VERTICAL 중심선은 셀의 세로 변 중점을 이은 가로선이다.
    const [idx] = cells.keys();
    changes[idx] = {
      centerLine: position === 'center' ? 'CROSS' : position === 'centerHorizontal' ? 'VERTICAL' : 'HORIZONTAL',
      diagonalLine: pen.type, diagonalWidth: pen.width, diagonalColor: pen.color, diagonalSlash: 0, diagonalBackSlash: 0,
    };
    return changes;
  }
  const edges = new Map<string, number>();
  const outline = !['all', 'horizontal', 'vertical', 'none'].includes(position);
  if (outline) {
    for (const cell of cells.values()) for (const side of borderKeys) {
      visitEdge(cell, side, s => edges.set(s, (edges.get(s) ?? 0) + 1));
    }
  }
  const sides: Record<BorderPosition, readonly Side[]> = {
    all: borderKeys, outside: borderKeys, inside: borderKeys, none: borderKeys,
    horizontal: ['borderTop', 'borderBottom'], vertical: ['borderLeft', 'borderRight'],
    center: borderKeys, centerHorizontal: ['borderTop', 'borderBottom'], centerVertical: ['borderLeft', 'borderRight'],
    top: ['borderTop'], bottom: ['borderBottom'], left: ['borderLeft'], right: ['borderRight'],
  };
  const hits = center || position === 'inside' ? 2 : 1;
  for (const [idx, cell] of cells) {
    const selected = outline ? sides[position].filter(side => {
      let match = false;
      visitEdge(cell, side, s => { if (edges.get(s) === hits) match = true; });
      return match;
    }) : sides[position];
    if (!selected.length) continue;
    const patch: Partial<CellProperties> = { borderPaintSides: borderKeys.map(side => selected.includes(side)) };
    if (position === 'none') patch.centerLine = 'NONE';
    for (const side of selected) patch[side] = position === 'none' ? none : pen;
    changes[idx] = patch;
  }
  return changes;
}
