/**
 * [hwpx-cowork] 2026-12-03 칸 안 표(중첩 표) 표 명령 — 한/글 2022 메뉴 대조 감사 table.md.
 *
 * 표 명령(줄·칸 넣기/지우기, 셀 나누기/합치기, 표/셀 속성, 셀 테두리/배경, 계산식)은 엔진 평면 API
 * `(구역, 문단, 컨트롤, …)` 로 표를 찾는다. 캐럿이 칸 안 표에 있으면 그 주소는 **바깥 표**라서 바깥 표가 바뀌었다.
 *
 * 엔진에 경로판 `tableOpByPath(구역, 문단, cellPath, 평면 API 이름, 나머지 인자)` 를 더했고, 여기서는 명령이 쓰는
 * 서비스를 '그 칸 안 표만 보이는' 꼴로 감싼다:
 * - `wasm`: 평면 표 API 를 같은 이름의 경로판(엔진 `tableOpByPath`, 칸 글·칸 상자는 기존 `*ByPath`)으로 돌린다.
 *   표 하나만 되돌리는 좁은 되돌리기(`saveTable*Undo`)는 엔진에 없는 것으로 보여 문서 스냅샷으로 떨어진다.
 * - 입력기: 캐럿·셀 블록·표 고르기를 '안쪽 표가 최상위 표인 것처럼'(컨트롤 = 바깥 자리, 칸 = 안쪽 칸, 경로 없음)
 *   보여 주고, 명령이 돌려준 캐럿 자리는 원래 경로로 되돌린다. 편집 기록은 늘 문서 스냅샷(`captureBefore` 버림,
 *   'command' 꼴 편집도 스냅샷 꼴로)이다.
 */
import type { CommandServices } from '@/command/types';
import type { WasmBridge } from '@/core/wasm-bridge';
import type { CellPathEntry, DocumentPosition } from '@/core/types';

type RawDoc = Record<string, unknown> & { tableOpByPath?: (...a: unknown[]) => string };

/** 엔진 `tableOpByPath` 가 받는 평면 표 API 이름(엔진 `nested_table_lift.rs` 의 목록과 같다). */
export const NESTED_TABLE_OPS = new Set([
  'getCellInfo', 'getTableDimensions', 'getCellProperties', 'getCellOwnProperties', 'getTableProperties', 'getTableCellFormula',
  'insertTableRow', 'insertTableColumn', 'deleteTableRow', 'deleteTableColumn', 'mergeTableCells', 'splitTableCell',
  'splitTableCellInto', 'splitTableCellsInRange', 'setCellProperties', 'setTableProperties', 'setCellZoneProperties',
  'resizeTableCells', 'equalizeTableCellSizes', 'setTableCellFormula', 'setTableCellFormulaEx', 'evaluateTableFormula', 'swapTable',
]);

/** 좁은 되돌리기·한 번에 읽기 — 엔진에 없는 것으로 보여 브리지가 문서 스냅샷·칸별 읽기로 떨어지게 한다. */
const HIDDEN_DOC_METHODS = new Set([
  'saveTableRowUndo', 'saveTableColumnUndo', 'saveTableCellsUndo', 'saveTableAttrsUndo', 'saveInsertRowUndo',
  'saveTableWidthUndo', 'getCellBlockCells', 'getTableCellIndexAt',
]);

function withTarget(path: readonly CellPathEntry[], cellIndex: number, cellParaIndex = 0): CellPathEntry[] {
  const last = path[path.length - 1];
  return [...path.slice(0, -1), { ...last, cellIndex, cellParaIndex }];
}

/** 이 엔진이 칸 안 표 경로판 표 명령을 받는지 */
export function engineSupportsNestedTableOps(wasm: WasmBridge): boolean {
  const raw = (wasm as unknown as { doc?: RawDoc | null }).doc;
  return typeof raw?.tableOpByPath === 'function';
}

/**
 * `path`(깊이 ≥ 2, 마지막 항목의 controlIndex = 칸 안 표)가 가리키는 표만 보이는 브리지.
 * 브리지 메서드는 그대로 두고 그 안의 엔진 문서(`doc`)만 바꿔 끼운다 — 반환 꼴 해석(JSON 등)은 평면 메서드와 같다.
 */
export function scopeBridgeToNestedTable(wasm: WasmBridge, path: readonly CellPathEntry[]): WasmBridge {
  const raw = (wasm as unknown as { doc?: RawDoc | null }).doc;
  if (!raw || typeof raw.tableOpByPath !== 'function' || path.length < 2) return wasm;
  const pathJson = JSON.stringify(path);
  const host = path.slice(0, -1);
  const call = (name: string, ...a: unknown[]) => (raw[name] as (...x: unknown[]) => unknown).apply(raw, a);
  const docProxy = new Proxy(raw, {
    get(target, prop) {
      if (typeof prop === 'string') {
        if (NESTED_TABLE_OPS.has(prop)) {
          return (sec: number, ppi: number, _ci: number, ...rest: unknown[]) =>
            call('tableOpByPath', sec, ppi, pathJson, prop, JSON.stringify(rest));
        }
        if (HIDDEN_DOC_METHODS.has(prop)) return undefined;
        switch (prop) {
          case 'getTableCellBboxes':
          case 'getTableCellBboxesAtPage':
            return (sec: number, ppi: number) => call('getTableCellBboxesByPath', sec, ppi, pathJson);
          case 'deleteTableControl':
            return (sec: number, ppi: number) =>
              call('deleteCellTableControlByPath', sec, ppi, JSON.stringify(host), path[path.length - 1].controlIndex);
          case 'getCellParagraphCount':
            return (sec: number, ppi: number, _ci: number, cell: number) =>
              call('getCellParagraphCountByPath', sec, ppi, JSON.stringify(withTarget(path, cell)));
          case 'getCellParagraphLength':
            return (sec: number, ppi: number, _ci: number, cell: number, cpi: number) =>
              call('getCellParagraphLengthByPath', sec, ppi, JSON.stringify(withTarget(path, cell, cpi)));
          case 'getTextInCell':
            return (sec: number, ppi: number, _ci: number, cell: number, cpi: number, off: number, count: number) =>
              call('getTextInCellByPath', sec, ppi, JSON.stringify(withTarget(path, cell, cpi)), off, count);
          case 'insertTextInCell':
            return (sec: number, ppi: number, _ci: number, cell: number, cpi: number, off: number, text: string) =>
              call('insertTextInCellByPath', sec, ppi, JSON.stringify(withTarget(path, cell, cpi)), off, text);
          case 'deleteTextInCell':
            return (sec: number, ppi: number, _ci: number, cell: number, cpi: number, off: number, count: number) =>
              call('deleteTextInCellByPath', sec, ppi, JSON.stringify(withTarget(path, cell, cpi)), off, count);
          default:
            break;
        }
      }
      const v = Reflect.get(target, prop, target);
      return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
    },
  });
  // 브리지 메서드가 읽는 `this.doc` 만 바꾼다(그 밖의 필드는 원래 브리지를 원형으로 읽는다).
  return Object.create(wasm, { doc: { value: docProxy, writable: false } }) as WasmBridge;
}

/** 칸 안 표 위치(경로)를 '그 표가 최상위인' 평면 위치로 보인다. */
export function flattenNestedPosition(pos: DocumentPosition, path: readonly CellPathEntry[]): DocumentPosition {
  const last = path[path.length - 1];
  return {
    ...pos,
    controlIndex: path[0].controlIndex,
    cellIndex: last.cellIndex,
    cellParaIndex: last.cellParaIndex,
    cellPath: undefined,
    isTextBox: false,
  } as DocumentPosition;
}

/** 명령이 돌려준 평면 위치를 원래 경로 위치로 되돌린다. 표가 사라졌으면 그 표를 담은 칸 문단 처음으로. */
export function restoreNestedPosition(
  result: DocumentPosition | null,
  orig: DocumentPosition,
  path: readonly CellPathEntry[],
): DocumentPosition | null {
  if (!result) return result;
  const head = path[0];
  if (result.parentParaIndex === undefined) {
    const host = path.slice(0, -1);
    return {
      ...orig,
      charOffset: 0,
      controlIndex: head.controlIndex,
      cellIndex: host[0].cellIndex,
      cellParaIndex: host[0].cellParaIndex,
      cellPath: host.map((e) => ({ ...e })),
    } as DocumentPosition;
  }
  if ((result.cellPath?.length ?? 0) === path.length) return result; // 이미 경로 위치(clampedCellAfterDelete 등)
  const cellPath = withTarget(path, result.cellIndex ?? path[path.length - 1].cellIndex, result.cellParaIndex ?? 0);
  return {
    ...orig,
    charOffset: result.charOffset ?? 0,
    controlIndex: head.controlIndex,
    cellIndex: cellPath[0].cellIndex,
    cellParaIndex: cellPath[0].cellParaIndex,
    cellPath,
  } as DocumentPosition;
}

type AnyDescriptor = { kind: string; [k: string]: unknown };

/**
 * 명령 서비스를 칸 안 표 `path` 로 감싼다. 같은 서비스로 연 대화상자의 [설정]도 이 감싼 길을 탄다.
 * 엔진이 경로판을 모르면 null(호출부가 막는다).
 */
export function scopeServicesToNestedTable(services: CommandServices, path: readonly CellPathEntry[]): CommandServices | null {
  if (path.length < 2 || !engineSupportsNestedTableOps(services.wasm)) return null;
  const ih = services.getInputHandler();
  if (!ih) return null;
  const orig = ih.getCursorPosition();
  const scopedWasm = scopeBridgeToNestedTable(services.wasm, path);
  const scope = (w: WasmBridge) => (w === services.wasm ? scopedWasm : scopeBridgeToNestedTable(w, path));
  const scopeDescriptor = (desc: AnyDescriptor): AnyDescriptor => {
    if (desc.kind === 'snapshot') {
      const op = desc.operation as (w: WasmBridge) => DocumentPosition | null;
      return {
        ...desc,
        captureBefore: undefined,
        operation: (w: WasmBridge) => restoreNestedPosition(op(scope(w)), orig, path),
      };
    }
    if (desc.kind === 'command') {
      const cmd = desc.command as { type?: string; execute(w: WasmBridge): DocumentPosition };
      return {
        kind: 'snapshot',
        operationType: cmd.type ?? 'nestedTableCommand',
        operation: (w: WasmBridge) => restoreNestedPosition(cmd.execute(scope(w)), orig, path),
      };
    }
    return desc;
  };
  const flatRef = (ref: { sec: number; ppi: number; ci: number; cellPath?: CellPathEntry[] } | null) =>
    ref ? { ...ref, ci: path[0].controlIndex, cellPath: undefined } : ref;
  const ihProxy = new Proxy(ih, {
    get(target, prop) {
      switch (prop) {
        case 'executeOperation':
          return (desc: AnyDescriptor) => (target.executeOperation as (d: unknown) => unknown)(scopeDescriptor(desc));
        case 'getCursorPosition':
          return () => flattenNestedPosition(target.getCursorPosition(), path);
        case 'getCellTableContext':
          return () => flatRef(target.getCellTableContext() as never);
        case 'getSelectedTableRef':
          return () => flatRef(target.getSelectedTableRef() as never);
        case 'getSelectedCellBlockIndices':
          return () => flatRef(target.getSelectedCellBlockIndices(true) as never);
        default: {
          const v = Reflect.get(target, prop, target);
          return typeof v === 'function' ? (v as (...x: unknown[]) => unknown).bind(target) : v;
        }
      }
    },
  });
  return Object.create(services, {
    wasm: { value: scopedWasm },
    getInputHandler: { value: () => ihProxy },
  }) as CommandServices;
}

/** 캐럿(또는 셀 블록·표 고르기)이 칸 안 표에 있으면 그 표의 경로, 아니면 null. */
export function nestedTablePathAtCaret(services: CommandServices): CellPathEntry[] | null {
  const ih = services.getInputHandler();
  if (!ih) return null;
  if (ih.isInTableObjectSelection()) {
    const ref = ih.getSelectedTableRef() as { cellPath?: CellPathEntry[] } | null;
    return ref?.cellPath && ref.cellPath.length > 1 ? ref.cellPath : null;
  }
  const path = ih.getCursorPosition().cellPath;
  return path && path.length > 1 ? path : null;
}
