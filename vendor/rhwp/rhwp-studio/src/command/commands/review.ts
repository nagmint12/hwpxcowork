// [hwpx-cowork] 2026-12-03 한/글 2022 '검토' 메뉴 명령(감사 audit/format-page-review.md §3·§4).
// 항목·이름은 한/글 2022 메뉴 > 검토 · 도구 상자 > 검토 · 도구 상자 > 메모(research/hangul2022-features-20261111/data/features_master.json —
// InsertMemo·DeleteMemo·PrevMemo·NextMemo·ViewOptionMemo·TrackChanges·AcceptChange·AcceptAndMove·AcceptAllChangesInDoc·RejectChange·
// RejectAndMove·RejectAllChangesInDoc·PreviousChange·NextChange). 동작은 공동 검토 웹 앱이 서버로 한다(편집기는 다리만 부른다 —
// ui/cowork-review-menu.ts). 문서 이력 관리·문서 비교는 편집 메뉴의 같은 명령(edit:document-history·edit:compare-documents)을 메뉴에 다시 둔다.
// 이 제품에 없는 검토 기능(메모 모양·교정 부호·변경 내용 표시 설정·보기 방식·변경 내용 보호)은 메뉴에 넣지 않는다(죽은 항목 금지).
import type { CommandDef } from '../types';
import { coworkFrameReview, type ReviewHostCommand } from '../../ui/cowork-review-menu.ts';
import { showToast } from '../../ui/toast.ts';
import { t } from '../../i18n/index.ts';

function hostCommand(id: ReviewHostCommand, label: string, shortcutLabel?: string): CommandDef {
  return {
    id,
    label,
    shortcutLabel,
    // 다리가 없거나(편집기만 연 경우) 웹 앱이 지금 못 한다고 하면 회색 — 다리 없는 항목은 메뉴를 열 때 숨긴다(syncReviewMenu)
    canExecute: (ctx) => {
      if (!ctx.hasDocument) return false;
      const host = coworkFrameReview();
      if (!host) return false;
      try { return !!host.enabled(id); } catch { return false; }
    },
    execute(services) {
      const host = coworkFrameReview();
      if (!host) {
        showToast({ message: t('command.review.noHost.message') });
        return;
      }
      try {
        const r = host.run(id);
        if (r && typeof (r as Promise<unknown>).then === 'function') {
          const refresh = () => services.eventBus.emit('command-state-changed');
          void Promise.resolve(r).then(refresh, refresh);
        }
      } catch (err) {
        console.warn(`[review] ${id} 실행 실패:`, err);
      }
    },
  };
}

export const reviewCommands: CommandDef[] = [
  hostCommand('review:memo-new', t('command.review.memoNew.label'), 'Ctrl+Alt+M'),
  hostCommand('review:memo-delete', t('command.review.memoDelete.label')),
  hostCommand('review:memo-prev', t('command.review.memoPrev.label')),
  hostCommand('review:memo-next', t('command.review.memoNext.label')),
  hostCommand('review:memo-show-all', t('command.review.memoShowAll.label')),
  hostCommand('review:track-changes', t('command.review.trackChanges.label')),
  hostCommand('review:change-accept', t('command.review.changeAccept.label')),
  hostCommand('review:change-accept-next', t('command.review.changeAcceptNext.label')),
  hostCommand('review:change-accept-all', t('command.review.changeAcceptAll.label')),
  hostCommand('review:change-reject', t('command.review.changeReject.label')),
  hostCommand('review:change-reject-next', t('command.review.changeRejectNext.label')),
  hostCommand('review:change-reject-all', t('command.review.changeRejectAll.label')),
  hostCommand('review:change-prev', t('command.review.changePrev.label')),
  hostCommand('review:change-next', t('command.review.changeNext.label')),
];
