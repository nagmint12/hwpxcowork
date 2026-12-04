/**
 * [hwpx-cowork] 2026-12-03 한/글 2022 입력 메뉴 대조 — '넣을 자리' 공용 함수.
 *
 * 입력 메뉴의 각주·미주·책갈피·수식·문자표·날짜 문자열/형식·누름틀은 종전에 `getPosition()` 의 본문 번호만
 * 엔진에 넘겨, 표 칸·글상자 캐럿이면 같은 번호의 본문 문단에, 머리말·꼬리말·각주 편집 중이면 본문의 옛 캐럿 자리에
 * 들어갔다(감사 `artifacts/menu-parity-20261202/audit/edit-view-insert.md`).
 * 이제 모든 명령이 이 함수로 캐럿이 실제로 선 자리(본문 / 표 칸·글상자 경로 / 머리말·꼬리말 / 각주·미주)를 먼저 가리고,
 * 그 자리의 엔진 API(경로판)를 부르거나, 그 자리에서 할 수 없으면 막고 짧게 알린다.
 */
import type { CellPathEntry, DocumentPosition } from '@/core/types';
import type { CommandServices } from '@/command/types';
import {
  InsertTextCommand,
  InsertTextInFootnoteCommand,
  InsertTextInHeaderFooterCommand,
  cellPathForEdit,
} from './command';
import { showToast } from '@/ui/toast';

/** 표 캡션을 가리키는 칸 번호(엔진 `TABLE_CAPTION_CELL_SENTINEL`) */
export const TABLE_CAPTION_CELL = 65534;

export type InsertPlace =
  | { kind: 'body'; pos: DocumentPosition }
  | {
      kind: 'cell';
      pos: DocumentPosition;
      /** 표·글상자를 품은 본문 문단 */
      parentPara: number;
      /** 바깥에서 안쪽으로 (컨트롤, 칸/글상자, 문단) — 엔진 …ByPath 의 path */
      path: CellPathEntry[];
      pathJson: string;
      /** 글상자(또는 그림 캡션) 안 */
      textBox: boolean;
      /** 표 캡션 안 */
      tableCaption: boolean;
    }
  | { kind: 'headerFooter' }
  | { kind: 'note' };

/** 캐럿 자리를 가린다. 편집기가 없으면 null. */
export function insertPlaceOf(ih: unknown): InsertPlace | null {
  const h = ih as {
    cursor?: { isInHeaderFooter?: () => boolean; isInFootnote?: () => boolean };
    getCursorPosition?: () => DocumentPosition;
  } | null;
  if (!h?.getCursorPosition) return null;
  const cursor = h.cursor;
  if (cursor?.isInHeaderFooter?.()) return { kind: 'headerFooter' };
  if (cursor?.isInFootnote?.()) return { kind: 'note' };
  const pos = h.getCursorPosition();
  if (pos.parentParaIndex === undefined && !(pos.cellPath?.length)) return { kind: 'body', pos };
  const path = cellPathForEdit(pos);
  return {
    kind: 'cell',
    pos,
    parentPara: pos.parentParaIndex!,
    path,
    pathJson: JSON.stringify(path),
    textBox: pos.isTextBox === true,
    tableCaption: path.some((entry) => entry.cellIndex === TABLE_CAPTION_CELL),
  };
}

const PLACE_NAME: Record<'headerFooter' | 'note' | 'tableCaption' | 'cell' | 'textBox', string> = {
  headerFooter: '머리말·꼬리말',
  note: '각주·미주',
  tableCaption: '표 캡션',
  cell: '표 칸',
  textBox: '글상자',
};

/** 이 자리 이름(알림 글에 쓴다) */
export function placeName(place: InsertPlace): string {
  if (place.kind === 'headerFooter') return PLACE_NAME.headerFooter;
  if (place.kind === 'note') return PLACE_NAME.note;
  if (place.kind === 'cell') {
    if (place.tableCaption) return PLACE_NAME.tableCaption;
    return place.textBox ? PLACE_NAME.textBox : PLACE_NAME.cell;
  }
  return '본문';
}

/** 이 자리에서 `what` 을 넣을 수 없다고 알린다. */
export function notifyBlocked(what: string, place: InsertPlace, why?: string): void {
  const reason = why ? ` ${why}` : '';
  showToast({ message: `${placeName(place)} 안에는 ${what}을(를) 넣을 수 없습니다.${reason}`, durationMs: 4500 });
}

/**
 * 캐럿 자리에 글자를 넣는다(문자표·날짜 문자열·날짜 형식). 머리말·꼬리말·각주 편집 중이면 그 안에, 표 칸·글상자면
 * 그 칸에(InsertTextCommand 가 경로를 따른다), 본문이면 본문에. 입력(타자)과 같은 엔진 호출·기록이다.
 * 반환: 넣었으면 true.
 */
export function insertTextAtPlace(services: CommandServices, text: string): boolean {
  const ih = services.getInputHandler() as unknown as {
    cursor: any;
    executeOperation: (desc: any) => void;
    getCursorPosition: () => DocumentPosition;
    focus?: () => void;
    afterEdit?: () => void;
  } | null;
  if (!ih || !text) return false;
  const place = insertPlaceOf(ih);
  if (!place) return false;
  const cursor = ih.cursor;
  const len = [...text].length;
  if ((place.kind === 'headerFooter' || place.kind === 'note') && /[\r\n]/.test(text)) {
    // 머리말·각주의 글 넣기 API 는 한 문단 안 글만 받는다 — 여러 줄(상용구 등)은 막는다.
    notifyBlocked('여러 줄 글', place);
    return false;
  }
  if (place.kind === 'headerFooter') {
    // 입력과 같은 길(input-handler-text onInput 의 머리말·꼬리말 갈래) — 엔진에 넣고 역연산 명령으로 기록한다.
    cursor.clearSelection?.();
    const isHeader = cursor.headerFooterMode === 'header';
    const target = {
      sectionIdx: cursor.hfSectionIdx, isHeader, applyTo: cursor.hfApplyTo, previewPage: cursor.hfPreviewPage,
    };
    const paraIdx = cursor.hfParaIdx;
    const charOffset = cursor.hfCharOffset;
    services.wasm.insertTextInHeaderFooter(target.sectionIdx, isHeader, target.applyTo, paraIdx, charOffset, text);
    ih.executeOperation({ kind: 'record', command: new InsertTextInHeaderFooterCommand(target, paraIdx, charOffset, text) });
    cursor.setHfCursorPosition(paraIdx, charOffset + len);
    ih.afterEdit?.();
    ih.focus?.();
    return true;
  }
  if (place.kind === 'note') {
    cursor.clearSelection?.();
    const target = {
      sectionIdx: cursor.fnSectionIdx, paraIdx: cursor.fnParaIdx, controlIdx: cursor.fnControlIdx,
      footnoteIndex: cursor.fnFootnoteIndex, pageNum: cursor.fnPageNum,
    };
    const innerParaIdx = cursor.fnInnerParaIdx;
    const charOffset = cursor.fnCharOffset;
    services.wasm.insertTextInFootnote(target.sectionIdx, target.paraIdx, target.controlIdx, innerParaIdx, charOffset, text);
    ih.executeOperation({ kind: 'record', command: new InsertTextInFootnoteCommand(target, innerParaIdx, charOffset, text) });
    cursor.setFnCursorPosition(innerParaIdx, charOffset + len);
    ih.afterEdit?.();
    ih.focus?.();
    return true;
  }
  ih.executeOperation({ kind: 'command', command: new InsertTextCommand(place.pos, text) });
  services.eventBus.emit('document-changed');
  ih.focus?.();
  return true;
}
