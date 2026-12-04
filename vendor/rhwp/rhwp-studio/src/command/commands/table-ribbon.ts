import type { CommandDef, CommandServices, EditorContext } from '../types';
import type { CellInfo, CellProperties } from '@/core/types';
import { SetCellBorderFillCommand } from '@/engine/command';
import { nestedTablePathAtCaret, scopeServicesToNestedTable } from '@/engine/nested-table-scope';
import { t } from '../../i18n/index.ts';
import { borderPatches, borderPositions, borderTypes, borderWidths, fillProps, presetCell, tablePresets } from '../table-ribbon-format';

const inTable = (ctx: EditorContext) => ctx.hasDocument && ctx.isEditable && !ctx.inPictureObjectSelection
  && (ctx.inTable || ctx.inCellSelectionMode || ctx.inTableObjectSelection);
const colorValue = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

function tableTarget(services: CommandServices, entire: boolean) {
  const handler = services.getInputHandler();
  if (!handler || (!handler.isInTableObjectSelection() && handler.getCursorPosition().isTextBox)) return;
  const path = nestedTablePathAtCaret(services);
  const scoped = path ? scopeServicesToNestedTable(services, path) : services;
  if (!scoped) return;
  const ih = scoped.getInputHandler();
  if (!ih) return;
  const object = ih.isInTableObjectSelection();
  const table = object ? ih.getSelectedTableRef() : ih.getCellTableContext();
  if (!table) return;
  const { sec, ppi, ci } = table;
  const pos = ih.getCursorPosition();
  const dims = scoped.wasm.getTableDimensions(sec, ppi, ci);
  let cells: number[] = [];
  if (entire || object) cells = Array.from({ length: dims.cellCount }, (_, i) => i);
  else if (ih.isInCellSelectionMode()) cells = ih.getSelectedCellBlockIndices()?.cellIndices ?? [];
  else if (pos.cellIndex !== undefined) cells = [pos.cellIndex];
  if (!cells.length) return;
  return { ih, sec, ppi, ci, pos, dims, cells, wasm: scoped.wasm, nested: !!path };
}

type Target = NonNullable<ReturnType<typeof tableTarget>>;
function cellGeometry(target: Target) {
  const cells = new Map<number, CellInfo>();
  for (const idx of target.cells) cells.set(idx, target.wasm.getCellInfo(target.sec, target.ppi, target.ci, idx));
  return cells;
}

function apply(target: Target, props: Partial<CellProperties>, perCell?: Record<number, Partial<CellProperties>>) {
  const { ih, sec, ppi, ci, pos } = target;
  const cellIdxes = perCell ? target.cells.filter(idx => perCell[idx]) : target.cells;
  if (!cellIdxes.length) return;
  if (target.nested) {
    // 중첩 표의 평면 역연산은 바깥 표를 가리킨다. 경로를 따라 일괄 편집하고 전체를 한 번에 복원한다.
    ih.executeOperation({ kind: 'snapshot', operationType: 'tableRibbonFormat', operation: wasm => {
      wasm.runInBatch(() => {
        for (const idx of cellIdxes) {
          const result = wasm.setCellProperties(sec, ppi, ci, idx, { ...props, ...perCell?.[idx] });
          if (result.borderPaintUndoId != null) wasm.discardBorderPaintUndo(result.borderPaintUndoId);
        }
      });
      return pos;
    } });
    return;
  }
  ih.executeOperation({ kind: 'command', command: new SetCellBorderFillCommand(
    sec, ppi, ci, { kind: 'cells', cellIdxes, perCell }, props, pos,
  ) });
}

function colorCommand(id: string, label: string, entire: boolean): CommandDef {
  return { id, label, canExecute: inTable, execute(services, params) {
    const color = params?.color;
    if (color !== null && !colorValue(color)) return;
    const target = tableTarget(services, entire);
    if (target) apply(target, fillProps(color));
  } };
}

export const tableRibbonCommands: CommandDef[] = [
  colorCommand('table:ribbon-fill', t('ribbon.table.fill'), true),
  colorCommand('table:ribbon-shade', t('ribbon.table.shade'), false),
  {
    id: 'table:ribbon-border', label: t('ribbon.table.borders'), canExecute: inTable,
    execute(services, params) {
      const position = borderPositions.find(value => value === params?.position);
      const type = borderTypes.find(value => value === params?.type);
      const width = borderWidths.find(([value]) => value === params?.width)?.[0];
      const color = params?.color;
      if (!position || !type || width === undefined || !colorValue(color)) return;
      const target = tableTarget(services, false);
      if (target) apply(target, {}, borderPatches(cellGeometry(target), position, { type, width, color }));
    },
  },
  {
    id: 'table:ribbon-preset', label: t('ribbon.group.tablePresets'), canExecute: inTable,
    execute(services, params) {
      const preset = tablePresets.find(value => value === params?.preset);
      const target = preset && tableTarget(services, true);
      if (!target || !preset) return;
      const cells = cellGeometry(target);
      // [hwpx-cowork] 저장된 제목 줄이 이어지면 마지막 제목 줄 아래에 구분선을 둔다. 표시가 없으면 첫 줄이다.
      let headerRows = 1;
      if (preset !== 'plain') {
        const byRow = new Map<number, number[]>();
        for (const [idx, cell] of cells) {
          const row = byRow.get(cell.row);
          if (row) row.push(idx);
          else byRow.set(cell.row, [idx]);
        }
        let marked = 0;
        while (byRow.get(marked)?.some(idx => target.wasm.getCellOwnProperties(target.sec, target.ppi, target.ci, idx).isHeader)) marked++;
        headerRows = Math.max(1, marked);
      }
      const perCell: Record<number, Partial<CellProperties>> = {};
      for (const [idx, cell] of cells) perCell[idx] = presetCell(preset, cell, target.dims, headerRows);
      apply(target, {}, perCell);
    },
  },
];
