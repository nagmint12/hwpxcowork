/**
 * [hwpx-cowork] 한/글 2022 편집·입력 명령(2026-11-11) — 덧말 넣기, 글자 겹치기, 글자 바꾸기(대/소문자·전각/반각),
 * 날짜/시간 문자열·형식. 근거·남은 차이는 `research/hangul2022-features-20261111/impl/ledger_edit.md`.
 */
import { toCaretOffsetBeforeObjects, toTextOffset } from '../../engine/caret-offset';
import type { CommandDef, CommandServices } from '../types';
import { showToast } from '@/ui/toast';
import { insertTextAtPlace } from '@/engine/insert-target';
import {
  ComposeDialog, ConvertCaseDialog, ConvertFullHalfDialog, ConvertJapaneseDialog, DateFormatDialog, DutmalDialog,
  composeTargetAt, dateFormatState, existingCompose,
} from '@/ui/h2022-edit-dialogs';
import { DATE_FORMATS, formatDate } from '@/ui/h2022-edit-convert';
import { hasApi, insertDateCode } from '@/ui/h2022-edit-engine';
import { findAtFromCaret, rawDoc } from '@/ui/h2022-edit-engine'; // [hwpx-cowork] 2026-12-03 감사
import { applyThroughRouter } from '@/ui/dialog-apply';
import { loadHanjaTable } from '@/ui/h2022-hanja';
import { CrossRefDialog } from '@/ui/h2022-edit-xref-dialog';
import { pageMoveTarget, type PageMove } from '@/engine/h2022-navigation';
import { ConvertKoreanDialog, HanjaDialog, hanjaTargets } from '@/ui/h2022-edit-hanja-dialog';

function notSupportedHere(): void {
  showToast({ message: '이 자리(머리말·꼬리말·각주 안)에서는 아직 쓸 수 없습니다.', durationMs: 4000 });
}

/**
 * 캐럿 자리에 글 넣기(입력과 같은 경로). [hwpx-cowork] 2026-12-03 머리말·꼬리말·각주 편집 중이면 그 안에 넣는다 —
 * 종전에는 본문의 옛 캐럿 자리에 들어갔다(감사 edit-view-insert D9, 공용 '넣을 자리' engine/insert-target.ts).
 */
function insertAtCaret(services: CommandServices, text: string): void {
  insertTextAtPlace(services, text);
}

function supportsDateCode(services: CommandServices, format: string): boolean {
  const doc = rawDoc(services.wasm);
  if (!doc || typeof doc.insertDateCode !== 'function') return false;
  return typeof doc.supportsDateCodeFormat === 'function' ? doc.supportsDateCodeFormat(format) : format === DATE_FORMATS[0];
}

/** [hwpx-cowork] 한/글 2022 InputDateStyle과 같은 형식의 DATE 필드와 날짜 글을 넣는다. */
function insertDateCodeAtCaret(services: CommandServices, format = dateFormatState.format): void {
  const ih = services.getInputHandler() as any;
  const cursor = ih?.cursor;
  if (!ih || !cursor) return;
  if (!hasApi(services.wasm, 'insertDateCode')) { showToast({ message: '이 편집기 엔진은 날짜/시간 코드를 넣지 못합니다.', durationMs: 4000 }); return; }
  if (!supportsDateCode(services, format)) {
    showToast({ message: `고른 형식(${format})은 날짜/시간 문자열(Ctrl+K,D)로 넣을 수 있습니다.`, durationMs: 6000 });
    return;
  }
  const pos = ih.getCursorPosition();
  // [hwpx-cowork] 2026-12-03 표 칸·글상자 안에도(감사③, 엔진 insertDateCodeByPath). 머리말·꼬리말·각주는 넣을 자리 공용 처리 전까지 알림.
  const inCell = !!cursor.isInCell?.() || !!cursor.isInTextBox?.();
  if (cursor.isInHeaderFooter?.() || cursor.isInFootnote?.() || (inCell && !hasApi(services.wasm, 'insertDateCodeByPath'))) {
    showToast({ message: '날짜/시간 코드는 머리말·꼬리말·각주 안에는 아직 넣지 못합니다. 문자열(Ctrl+K,D)로 넣으세요.', durationMs: 5000 });
    return;
  }
  cursor.clearSelection?.();
  const text = formatDate(new Date(), format);
  if (inCell) {
    const at = findAtFromCaret(services.wasm, pos);
    const run = () => {
      const doc = rawDoc(services.wasm);
      if (!doc || !at.cellPath?.length) return null;
      return JSON.parse(doc.insertDateCodeByPath(at.sec, at.para, JSON.stringify(at.cellPath), at.charOffset, text, format)) as { ok: boolean; charOffset: number; length: number };
    };
    applyThroughRouter({
      services, label: 'insertDateCode', operationType: 'insertDateCode',
      operation: () => {
        const r = run();
        return r?.ok ? { ...pos, charOffset: toCaretOffsetBeforeObjects(services.wasm, pos, r.charOffset + r.length), codeGap: undefined } : pos;
      },
      fallback: () => { run(); services.eventBus.emit('document-changed'); },
    });
    return;
  }
  applyThroughRouter({
    services, label: 'insertDateCode', operationType: 'insertDateCode',
    operation: () => {
      const r = insertDateCode(services.wasm, pos.sectionIndex, pos.paragraphIndex, toTextOffset(services.wasm, pos), text, format);
      return r?.ok ? { ...pos, charOffset: toCaretOffsetBeforeObjects(services.wasm, pos, r.charOffset + r.length), codeGap: undefined } : pos;
    },
    fallback: () => { insertDateCode(services.wasm, pos.sectionIndex, pos.paragraphIndex, toTextOffset(services.wasm, pos), text, format); services.eventBus.emit('document-changed'); },
  });
}

/** 한/글 MovePageBegin/End·MoveSectionUp/Down — 단축키 없는 액션이라 명령(명령 찾기)으로만 둔다 */
function pageMoveCommand(id: string, label: string, move: PageMove): CommandDef {
  return {
    id, label,
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler() as any;
      const cursor = ih?.cursor;
      if (!ih || !cursor || cursor.isInHeaderFooter?.() || cursor.isInFootnote?.()) return;
      const target = pageMoveTarget(services.wasm as any, ih.getCursorPosition(), move);
      if (!target) return;
      cursor.clearSelection?.();
      if (!ih.moveCursorTo(target)) cursor.moveTo(target);
      ih.updateCaret?.();
      ih.focus?.();
    },
  };
}

const editable = (ctx: { hasDocument: boolean; isFormMode: boolean }) => ctx.hasDocument && !ctx.isFormMode;

export const h2022EditCommands: CommandDef[] = [
  {
    id: 'insert:dutmal',
    label: '덧말 넣기',
    opensDialog: true,
    canExecute: editable,
    execute(services) {
      const at = composeTargetAt(services);
      if (!at) { notSupportedHere(); return; }
      new DutmalDialog(services, at, existingCompose(services, at.target, 'ruby')).show();
    },
  },
  {
    id: 'insert:compose-chars',
    label: '글자 겹치기',
    opensDialog: true,
    canExecute: editable,
    execute(services) {
      const at = composeTargetAt(services);
      if (!at) { notSupportedHere(); return; }
      new ComposeDialog(services, at, existingCompose(services, at.target, 'overlap')).show();
    },
  },
  {
    id: 'edit:convert-case',
    label: '대문자/소문자 바꾸기',
    opensDialog: true,
    canExecute: (ctx) => editable(ctx) && ctx.hasSelection,
    execute(services) { new ConvertCaseDialog(services).show(); },
  },
  {
    id: 'edit:convert-full-half',
    label: '전각/반각 바꾸기',
    opensDialog: true,
    canExecute: (ctx) => editable(ctx) && ctx.hasSelection,
    execute(services) { new ConvertFullHalfDialog(services).show(); },
  },
  {
    id: 'edit:convert-japanese',
    label: '일어 바꾸기',
    opensDialog: true,
    canExecute: (ctx) => editable(ctx) && ctx.hasSelection,
    execute(services) { new ConvertJapaneseDialog(services).show(); },
  },
  {
    // 한/글 ConvertHanjaDlg(F9) — 글자 단위(한자 표는 처음 쓸 때 불러온다)
    id: 'edit:convert-hanja',
    label: '한자로 바꾸기',
    shortcutLabel: 'F9',
    opensDialog: true,
    canExecute: editable,
    async execute(services) {
      const table = await loadHanjaTable();
      const at = hanjaTargets(services, table);
      if (!at) { showToast({ message: '이 자리(머리말·꼬리말·각주 안, 여러 문단 선택)에서는 아직 쓸 수 없습니다.', durationMs: 4000 }); return; }
      if (!at.spots.length) { showToast({ message: '한자로 바꿀 한글이 없습니다.', durationMs: 3000 }); return; }
      new HanjaDialog(services, table, at.host, at.spots).show();
    },
  },
  {
    // 한/글 ConvertKoreanDlg(Alt+F9) — 漢字를 한글로 / 漢字를 漢字(한글)로
    id: 'edit:convert-to-hangul',
    label: '한글로 바꾸기',
    shortcutLabel: 'Alt+F9',
    opensDialog: true,
    canExecute: (ctx) => editable(ctx) && ctx.hasSelection,
    async execute(services) {
      const table = await loadHanjaTable();
      new ConvertKoreanDialog(services, table).show();
    },
  },
  pageMoveCommand('edit:move-page-begin', '현재 쪽의 처음으로', 'pageBegin'),
  pageMoveCommand('edit:move-page-end', '현재 쪽의 끝으로', 'pageEnd'),
  pageMoveCommand('edit:move-page-prev', '앞 쪽의 시작으로', 'pagePrev'),
  pageMoveCommand('edit:move-page-next', '뒤 쪽의 시작으로', 'pageNext'),
  pageMoveCommand('edit:move-section-prev', '앞 구역으로', 'sectionPrev'),
  pageMoveCommand('edit:move-section-next', '뒤 구역으로', 'sectionNext'),
  {
    // 한/글 InsertCrossReferenceDlg(Ctrl+K,R) — 표·책갈피만
    id: 'insert:cross-reference',
    label: '상호 참조',
    shortcutLabel: 'Ctrl+K,R',
    opensDialog: true,
    canExecute: editable,
    execute(services) {
      if (!hasApi(services.wasm, 'insertCrossReference')) { showToast({ message: '이 편집기 엔진은 상호 참조를 넣지 못합니다.', durationMs: 4000 }); return; }
      new CrossRefDialog(services).show();
    },
  },
  {
    id: 'insert:date-string',
    label: '날짜/시간 문자열',
    shortcutLabel: 'Ctrl+K,D',
    canExecute: editable,
    execute(services) { insertAtCaret(services, formatDate(new Date(), dateFormatState.format)); },
  },
  {
    id: 'insert:date-code',
    label: '날짜/시간 코드',
    shortcutLabel: 'Ctrl+K,C',
    canExecute: editable,
    execute(services) { insertDateCodeAtCaret(services); },
  },
  {
    id: 'insert:date-format',
    label: '날짜/시간 형식',
    shortcutLabel: 'Ctrl+K,F',
    opensDialog: true,
    canExecute: editable,
    execute(services) {
      new DateFormatDialog((text) => insertAtCaret(services, text), {
        supports: (format) => supportsDateCode(services, format),
        insert: (format) => insertDateCodeAtCaret(services, format),
      }).show();
    },
  },
  {
    // [hwpx-cowork] 2026-12-03 날짜 코드·상호 참조 새로 고침(감사①·③) — 한/글은 열 때 두 필드의 글을 다시 셈한다.
    // 편집기는 열 때 알림의 [새로 고침]과 이 명령으로 한다(편집 — 되돌릴 수 있다).
    id: 'insert:refresh-fields',
    label: '날짜 코드·상호 참조 새로 고침',
    canExecute: (ctx) => editable(ctx),
    execute(services) {
      if (!hasApi(services.wasm, 'refreshFields')) { showToast({ message: '이 편집기 엔진은 필드를 새로 고치지 못합니다.', durationMs: 4000 }); return; }
      const n = refreshFields(services, false);
      showToast({ message: n ? `날짜 코드·상호 참조 ${n}개를 새로 고쳤습니다.` : '새로 고칠 날짜 코드·상호 참조가 없습니다.', durationMs: 3000 });
    },
  },
];

/** 오늘 날짜(편집기 시계) */
function todayJson(): string {
  const d = new Date();
  return JSON.stringify({ year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: d.getHours(), minute: d.getMinutes() });
}

/** 날짜 코드·상호 참조 새로 고침 → 바꾼(dryRun 이면 바꿀) 필드 수 */
function refreshFields(services: CommandServices, dryRun: boolean): number {
  const doc = rawDoc(services.wasm);
  if (!doc || typeof doc.refreshFields !== 'function') return 0;
  const count = (r: { date?: number; crossRef?: number } | null) => (r ? (r.date ?? 0) + (r.crossRef ?? 0) : 0);
  if (dryRun) {
    try { return count(JSON.parse(doc.refreshFields(todayJson(), true))); } catch { return 0; }
  }
  let changed = 0;
  applyThroughRouter({
    services, label: 'refreshFields', operationType: 'refreshFields',
    operation: (h) => { changed = count(JSON.parse(doc.refreshFields(todayJson(), false))); return h.getCursorPosition(); },
    fallback: () => { changed = count(JSON.parse(doc.refreshFields(todayJson(), false))); services.eventBus.emit('document-changed'); },
  });
  return changed;
}

/**
 * [hwpx-cowork] 2026-12-03 문서를 열면 오늘 날짜·현재 문서와 다른 날짜 코드·상호 참조가 있는지 보고 알린다(감사①·③).
 * 한/글은 열 때 바로 고쳐 쓰지만(원장 ledger_edit.md 4절 COM 왕복), 공동 편집에서는 연 사람의 고침으로 서버에 올라가므로
 * 바로 바꾸지 않고 알림의 [새로 고침]으로 사람이 고른다(엔진 `auto_numbers.rs resolve_crossref_displays` 가 열 때 모델을 바꾸지 않는 까닭과 같다).
 */
export function setupFieldRefreshNotice(services: CommandServices): void {
  services.eventBus.on('document-view-loaded', () => {
    if (!hasApi(services.wasm, 'refreshFields')) return;
    const ctx = services.getContext();
    if (!editable(ctx)) return;
    const n = refreshFields(services, true);
    if (!n) return;
    showToast({
      message: `날짜 코드·상호 참조 ${n}개가 오늘 날짜·현재 문서와 다릅니다.`,
      durationMs: 10000,
      action: { label: '새로 고침', onClick: () => { refreshFields(services, false); } },
    });
  });
}

/** 엔진에 새 찾기 API 가 있는가(찾기 대화상자가 옵션 칸을 켤지) */
export function hasFindOptions(services: CommandServices): boolean {
  return hasApi(services.wasm, 'searchTextEx') && hasApi(services.wasm, 'replaceAllEx');
}
