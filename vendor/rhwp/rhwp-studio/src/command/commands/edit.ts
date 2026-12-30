import { toTextOffset } from '../../engine/caret-offset';
import type { CommandDef } from '../types';
import { FieldEditDialog } from '@/ui/field-edit-dialog';
import { FindDialog, navigateToSearchHit } from '@/ui/find-dialog';
import { GotoDialog } from '@/ui/goto-dialog';
import { HistoryDialog } from '@/ui/history-dialog';
import { CompareDialog } from '@/ui/compare-dialog';
import { CompareSessionStore } from '@/compare/session';
import { canExecuteFormatPaste } from '../format-paste-availability';
import { showToast } from '@/ui/toast'; // [hwpx-cowork]
import { searchTextEx } from '@/ui/h2022-edit-engine'; // [hwpx-cowork] 한/글 2022 찾기 옵션
import { findAtFromCaret, hasEditorFind, searchTextFromEx } from '@/ui/h2022-edit-engine'; // [hwpx-cowork] 2026-12-03 감사 D5
import { openPasteSpecial } from '@/ui/paste-special-dialog'; // [hwpx-cowork] 2026-12-03 골라 붙이기
import { openDeleteCodes } from '@/ui/delete-codes-dialog'; // [hwpx-cowork] 2026-12-03 조판 부호 지우기
import { findOptionsJson } from '@/ui/h2022-edit-convert';

import { t } from '../../i18n/index.ts';
/** 검색 대화상자 싱글톤 — 열려 있으면 재사용 */
let findDialogInstance: FindDialog | null = null;
/** 싱글톤: 문서 이력 관리 대화상자 */
let historyDialogInstance: HistoryDialog | null = null;
/** 싱글톤: 두 파일 문서 비교 대화상자 */
let compareDialogInstance: CompareDialog | null = null;
/** 비교/이력 공용 세션 스토어 */
let compareSessionStore: CompareSessionStore | null = null;

export const editCommands: CommandDef[] = [
  {
    id: 'edit:undo',
    label: t('command.edit.undo.label'),
    icon: 'icon-undo',
    shortcutLabel: 'Ctrl+Z',
    canExecute: (ctx) => ctx.hasDocument && ctx.canUndo,
    execute(services) {
      services.getInputHandler()?.performUndo();
    },
  },
  {
    id: 'edit:redo',
    label: t('command.edit.redo.label'),
    icon: 'icon-redo',
    shortcutLabel: 'Ctrl+Shift+Z',
    canExecute: (ctx) => ctx.hasDocument && ctx.canRedo,
    execute(services) {
      services.getInputHandler()?.performRedo();
    },
  },
  {
    id: 'edit:cut',
    label: t('command.edit.cut.label'),
    icon: 'icon-cut',
    shortcutLabel: 'Ctrl+X',
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode && (ctx.hasSelection || ctx.inCellSelectionMode || ctx.inPictureObjectSelection || ctx.inTableObjectSelection), // [hwpx-cowork]
    execute(services) {
      services.getInputHandler()?.performCut();
    },
  },
  {
    id: 'edit:copy',
    label: t('command.edit.copy.label'),
    icon: 'icon-copy',
    shortcutLabel: 'Ctrl+C',
    canExecute: (ctx) => ctx.hasDocument && (ctx.hasSelection || ctx.hasCodeSelection || ctx.inCellSelectionMode || ctx.inPictureObjectSelection || ctx.inTableObjectSelection), // [hwpx-cowork]
    execute(services) {
      services.getInputHandler()?.performCopy();
    },
  },
  {
    id: 'edit:paste',
    label: t('command.edit.paste.label'),
    icon: 'icon-paste',
    shortcutLabel: 'Ctrl+V',
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode,
    execute(services) {
      services.getInputHandler()?.performPaste();
    },
  },
  {
    // [hwpx-cowork] 2026-12-03 한/글 편집 > 골라 붙이기(감사 '없음' 필요도 상) — 원본 형식·서식 없는 텍스트·HTML·RTF·그림 가운데 골라.
    id: 'edit:paste-special',
    label: '골라 붙이기',
    icon: 'icon-paste',
    shortcutLabel: 'Ctrl+Alt+V',
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode,
    execute(services) { void openPasteSpecial(services); },
  },
  {
    // [hwpx-cowork] 2026-12-03 한/글 편집 > 조판 부호 지우기(감사 '없음' 필요도 중)
    id: 'edit:delete-codes',
    label: '조판 부호 지우기',
    opensDialog: true,
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode,
    execute(services) { openDeleteCodes(services); },
  },
  {
    // [hwpx-cowork] File handoff for browsers without a local Hwp Native bridge.
    id: 'edit:save-copied-hwpx',
    label: '복사한 내용 HWPX로 저장',
    icon: 'icon-copy',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      try {
        const bytes = services.wasm.exportClipboardHwpx();
        const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/hwp+zip' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = '복사한 내용.hwpx';
        document.body.append(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      } catch {
        showToast({ message: '먼저 옮길 부분을 선택하고 Ctrl+C로 복사해 주세요.', durationMs: 4000 });
      }
    },
  },
  {
    id: 'edit:format-copy',
    opensDialog: true, // [hwpx-cowork] A source caret opens the format chooser.
    label: t('command.edit.formatCopy.label'),
    icon: 'icon-format-copy',
    shortcutLabel: 'Alt+C',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.performFormatCopy();
    },
  },
  {
    id: 'edit:format-paste',
    label: t('command.edit.formatPaste.label'),
    icon: 'icon-format-copy',
    canExecute: canExecuteFormatPaste,
    execute(services) {
      services.getInputHandler()?.performFormatPaste();
    },
  },
  {
    id: 'edit:delete',
    label: t('command.edit.delete.label'),
    icon: 'icon-delete',
    shortcutLabel: 'Ctrl+E',
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode && (ctx.hasSelection || ctx.inCellSelectionMode || ctx.inPictureObjectSelection || ctx.inTableObjectSelection),
    execute(services) {
      services.getInputHandler()?.performDelete();
    },
  },
  // [hwpx-cowork] 한컴 「지우기 관련 단축키」: 한 줄 지우기 Ctrl+Y, 줄 뒤 지우기 Alt+Y.
  // 다시 실행은 Ctrl+Shift+Z 만 쓴다(한글과 같다).
  {
    id: 'edit:delete-line',
    label: t('command.edit.deleteLine.label'),
    shortcutLabel: 'Ctrl+Y',
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode
      && !ctx.inPictureObjectSelection && !ctx.inTableObjectSelection,
    execute(services) {
      services.getInputHandler()?.performDeleteLine();
    },
  },
  {
    id: 'edit:delete-line-end',
    label: t('command.edit.deleteLineEnd.label'),
    shortcutLabel: 'Alt+Y',
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode
      && !ctx.inPictureObjectSelection && !ctx.inTableObjectSelection,
    execute(services) {
      services.getInputHandler()?.performDeleteToLineEnd();
    },
  },
  {
    id: 'edit:select-all',
    label: t('command.edit.selectAll.label'),
    icon: 'icon-select-all',
    shortcutLabel: 'Ctrl+A',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.performSelectAll();
    },
  },
  {
    id: 'edit:find',
    opensDialog: true,
    label: t('command.edit.find.label'),
    icon: 'icon-find',
    shortcutLabel: 'Ctrl+F',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      if (findDialogInstance && findDialogInstance.isOpen()) {
        findDialogInstance.focusInput();
        return;
      }
      findDialogInstance = new FindDialog(services, 'find');
      findDialogInstance.show();
    },
  },
  {
    id: 'edit:find-replace',
    opensDialog: true,
    label: t('command.edit.findReplace.label'),
    icon: 'icon-find-replace',
    shortcutLabel: 'Ctrl+F2',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      if (findDialogInstance && findDialogInstance.isOpen()) {
        findDialogInstance.switchMode('replace');
        findDialogInstance.focusInput();
        return;
      }
      findDialogInstance = new FindDialog(services, 'replace');
      findDialogInstance.show();
    },
  },
  {
    id: 'edit:find-again',
    label: t('command.edit.findAgain.label'),
    shortcutLabel: 'Ctrl+L',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      if (findDialogInstance && findDialogInstance.isOpen()) {
        findDialogInstance.findNext();
      } else if (FindDialog.lastQuery) {
        // 대화상자 없이 WASM 직접 검색
        const ih = services.getInputHandler();
        if (!ih) return;
        const pos = ih.getCursorPosition();
        // [hwpx-cowork] 다시 찾기도 마지막 찾기 옵션(온전한 낱말·아무개 문자 …)으로 — 한/글 RepeatFind
        // [hwpx-cowork] 2026-12-03 칸·글상자 캐럿이면 그 경로에서, 찾기 창과 같은 범위로(감사 D5)
        const editorHit = hasEditorFind(services.wasm)
          ? searchTextFromEx(services.wasm, FindDialog.lastQuery, findAtFromCaret(services.wasm, pos), true,
            findOptionsJson({ ...FindDialog.lastOptions, matchCase: FindDialog.lastCaseSensitive }))
          : null;
        const from = toTextOffset(services.wasm, pos); // [hwpx-cowork] 캐럿 자리 → 글자 번호
        const result = editorHit ?? searchTextEx(
          services.wasm, FindDialog.lastQuery, pos.sectionIndex, pos.paragraphIndex, from, true,
          findOptionsJson({ ...FindDialog.lastOptions, matchCase: FindDialog.lastCaseSensitive }), true,
        ) ?? services.wasm.searchText(
          FindDialog.lastQuery, pos.sectionIndex, pos.paragraphIndex,
          from, true, FindDialog.lastCaseSensitive,
          // [#3865] 대화상자와 같은 범위를 본다 — 한쪽만 셀을 다루면 같은 문서에서
          // Ctrl+F 는 표 안을 찾는데 F3 는 못 찾는 상태가 된다.
          true,
        );
        // 이동 규칙도 대화상자와 공유한다(셀 매치는 셀 좌표로 간다).
        navigateToSearchHit(ih, result);
      }
    },
  },
  {
    id: 'edit:compare-documents',
    opensDialog: true,
    label: t('command.edit.compareDocuments.label'),
    shortcutLabel: 'Alt+Shift+V',
    canExecute: () => true,
    execute(services) {
      if (!compareSessionStore) {
        compareSessionStore = new CompareSessionStore(services.eventBus);
      }
      if (historyDialogInstance?.isOpen()) historyDialogInstance.hide();
      if (compareDialogInstance && compareDialogInstance.isOpen()) return;
      compareDialogInstance = new CompareDialog(services, compareSessionStore);
      compareDialogInstance.show();
    },
  },
  {
    id: 'edit:document-history',
    opensDialog: true,
    label: t('command.edit.documentHistory.label'),
    shortcutLabel: 'Ctrl+Shift+H',
    canExecute: () => true,
    execute(services) {
      if (!compareSessionStore) {
        compareSessionStore = new CompareSessionStore(services.eventBus);
      }
      if (compareDialogInstance?.isOpen()) compareDialogInstance.hide();
      if (historyDialogInstance && historyDialogInstance.isOpen()) {
        return;
      }
      historyDialogInstance = new HistoryDialog(services, compareSessionStore);
      historyDialogInstance.show();
    },
  },
  {
    id: 'edit:goto',
    opensDialog: true,
    label: t('command.edit.goto.label'),
    shortcutLabel: 'Alt+G',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const dialog = new GotoDialog(services);
      dialog.show();
    },
  },
  {
    id: 'field:edit',
    opensDialog: true,
    label: t('command.field.edit.registryLabel'),
    shortcutLabel: 'Ctrl+M,K',
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode && ctx.inField,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const fi = (ih as any).getFieldInfo?.();
      console.log('[field:edit] fieldInfo:', fi);
      if (!fi || fi.fieldId == null) return;
      const props = services.wasm.getClickHereProps(fi.fieldId);
      console.log('[field:edit] props:', props);
      if (!props.ok) return;

      const dialog = new FieldEditDialog();
      const restoreEditorFocus = () => {
        requestAnimationFrame(() => {
          (ih as any).updateCaret?.();
          ih.focus();
        });
      };
      dialog.onApply = (newProps) => {
        console.log('[field:edit] apply:', newProps);
        try {
          // [Task #2377] 누름틀 속성 갱신은 안내문 텍스트를 바꿀 수 있다(문자 수 변경) —
          // snapshot 으로 라우팅(일반 모드 전용 커맨드). 실패 시 throw 로 엔트리 생성을 막는다.
          ih.executeOperation({
            kind: 'snapshot',
            operationType: 'updateFieldProps',
            operation: (wasm) => {
              const result = wasm.updateClickHereProps(
                fi.fieldId, newProps.guide, newProps.memo, newProps.name, newProps.editable,
              );
              if (!result.ok) throw new Error('updateClickHereProps not ok');
              return ih.getCursorPosition();
            },
          });
          // [Task #2370] 수동 emit 제거 — 라우터의 'full' refresh(afterEdit)가 이미
          // 'document-mutated'/'document-changed' 를 emit 한다(insert:field 와 동형).
        } catch (err) {
          console.warn('[field:edit] 누름틀 고치기 실패:', err);
        }
      };
      dialog.onClose = restoreEditorFocus;
      dialog.showWith({
        guide: props.guide ?? '',
        memo: props.memo ?? '',
        name: props.name ?? '',
        editable: props.editable ?? true,
      });
    },
  },
  {
    id: 'field:remove',
    label: t('command.field.remove.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument && !ctx.isFormMode && ctx.inField,
    execute(services) {
      const ih = services.getInputHandler();
      if (ih) (ih as any).confirmRemoveCurrentField?.();
    },
  },
];
