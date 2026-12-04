// [hwpx-cowork] 2026-12-03 한/글 2022 '검토' 메뉴(감사 audit/format-page-review.md §4 — 상단 메뉴에 검토가 없었다).
// 메모·변경 추적·제안은 공동 검토 웹 앱(web/cowork-…/app.js)이 서버와 함께 다룬다 — 편집기는 같은 출처 웹 앱이 편집기 틀(.editorhost)에
// 달아 둔 다리 `coworkReview` 를 부르기만 한다(파일 메뉴의 `coworkFiles` 다리 — cowork-file-menu.ts — 와 같은 꼴).
// 웹 앱 없이 편집기만 연 경우(GitHub Pages 의 rhwp 편집기·다른 임베더)에는 다리가 없다 → 그 항목은 메뉴를 열 때 숨기고(늘 회색인 죽은 항목을
// 남기지 않음) 명령도 실행되지 않는다(canExecute false). 편집기만으로 되는 '문서 이력 관리'·'문서 비교'는 그대로 남는다.

/** 웹 앱이 `.editorhost` 에 다는 검토 다리(같은 출처 — 함수 직접 호출) */
export interface CoworkReview {
  /** 지금 할 수 있는가(문서·권한·캐럿 자리의 메모/변경 유무). 메뉴를 열 때마다 부른다 — 가볍게 */
  enabled(cmd: string): boolean;
  /** 켜짐 표시(모든 메모 표시·변경 내용 추적) — 없으면 표시 안 함 */
  checked?(cmd: string): boolean;
  /** 실행(비동기여도 된다 — 실패는 웹 앱이 알린다) */
  run(cmd: string): unknown;
}

/** 웹 앱 다리로만 되는 검토 명령(메뉴 순서와 같음) */
export const REVIEW_HOST_COMMANDS = [
  'review:memo-new',
  'review:memo-delete',
  'review:memo-prev',
  'review:memo-next',
  'review:memo-show-all',
  'review:track-changes',
  'review:change-accept',
  'review:change-accept-next',
  'review:change-accept-all',
  'review:change-reject',
  'review:change-reject-next',
  'review:change-reject-all',
  'review:change-prev',
  'review:change-next',
] as const;

export type ReviewHostCommand = typeof REVIEW_HOST_COMMANDS[number];

/** 켜고 끄는 항목(메뉴에 켜짐 표시) */
export const REVIEW_TOGGLE_COMMANDS: readonly string[] = ['review:memo-show-all', 'review:track-changes'];

type HostEl = HTMLElement & { coworkReview?: CoworkReview };

/** 편집기를 품은 웹 앱의 검토 다리 — 없으면(편집기만 연 경우·다른 출처) undefined. 웹 앱이 나중에 달아도 보이게 늘 새로 읽는다 */
export function coworkFrameReview(win?: Window): CoworkReview | undefined {
  try {
    const w = win ?? (globalThis as { window?: Window }).window;
    const host = w?.frameElement?.closest('.editorhost') as HostEl | null | undefined;
    const r = host?.coworkReview;
    return r && typeof r.enabled === 'function' && typeof r.run === 'function' ? r : undefined;
  } catch {
    return undefined; // 다른 출처 틀 — 다리 없음
  }
}

const isReviewHostCommand = (cmd: string | undefined): boolean => !!cmd && (REVIEW_HOST_COMMANDS as readonly string[]).includes(cmd);

/** 보이는가(우리가 숨긴 것만 본다 — 메뉴 항목은 CSS display:flex 라 hidden 속성 대신 style 로 숨긴다) */
const shown = (el: Element): boolean => (el as HTMLElement).style.display !== 'none';
const setShown = (el: Element, on: boolean): void => { (el as HTMLElement).style.display = on ? '' : 'none'; };

/** 한 목록(드롭다운 또는 하위 메뉴 판)의 구분선 정리: 맨 앞·맨 끝·겹친 구분선은 숨긴다 */
function tidySeparators(list: Element): void {
  const kids = [...list.children].filter((el) => el.classList.contains('md-item') || el.classList.contains('md-sub') || el.classList.contains('md-sep'));
  let sawItem = false;
  let pendingSep: Element | null = null;
  for (const el of kids) {
    if (el.classList.contains('md-sep')) {
      setShown(el, false);
      if (sawItem) pendingSep = el;
      continue;
    }
    if (!shown(el)) continue;
    if (pendingSep) { setShown(pendingSep, true); pendingSep = null; }
    sawItem = true;
  }
}

/**
 * 검토 메뉴를 열 때: 다리가 없으면 웹 앱 항목·빈 하위 메뉴·남는 구분선을 숨기고, 있으면 모두 보이고 켜짐 표시를 맞춘다.
 * (항목의 회색 여부는 MenuBar.updateMenuStates 가 명령의 canExecute 로 이미 정했다)
 */
export function syncReviewMenu(menuEl: HTMLElement, host: CoworkReview | undefined = coworkFrameReview()): void {
  const dropdown = menuEl.querySelector('.menu-dropdown') ?? menuEl;
  for (const el of dropdown.querySelectorAll<HTMLElement>('.md-item[data-cmd]')) {
    const cmd = el.dataset.cmd;
    if (!isReviewHostCommand(cmd)) continue;
    setShown(el, !!host);
    if (REVIEW_TOGGLE_COMMANDS.includes(cmd!)) {
      let on = false;
      try { on = !!host?.checked?.(cmd!); } catch { on = false; }
      el.classList.toggle('active', on);
      el.setAttribute('aria-checked', on ? 'true' : 'false');
    }
  }
  for (const sub of dropdown.querySelectorAll<HTMLElement>('.md-sub')) {
    const panel = sub.querySelector('.md-sub-panel');
    const any = panel ? [...panel.querySelectorAll('.md-item')].some(shown) : true;
    setShown(sub, any);
    if (panel) tidySeparators(panel);
  }
  tidySeparators(dropdown);
}

/**
 * 부트 때(다리가 없을 때만): 검토 메뉴에 편집기만으로 되는 항목이 하나도 남지 않으면(임베드 프로파일이 문서 이력·비교를 걷어 낸 경우) 메뉴째 뺀다.
 * → 늘 비어 있는 메뉴를 남기지 않는다. 다리가 있으면(웹 앱) 그대로 둔다.
 */
export function pruneReviewMenuIfEmpty(root: ParentNode = document, host: CoworkReview | undefined = coworkFrameReview()): boolean {
  if (host) return false;
  const menu = root.querySelector('.menu-item[data-menu="review"]');
  if (!menu) return false;
  const own = [...menu.querySelectorAll<HTMLElement>('.md-item[data-cmd]')].filter((el) => !isReviewHostCommand(el.dataset.cmd));
  if (own.length) return false;
  menu.remove();
  return true;
}
