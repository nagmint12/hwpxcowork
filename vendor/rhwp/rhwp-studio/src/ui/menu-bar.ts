import type { EventBus } from '@/core/event-bus';
import type { CommandDispatcher } from '@/command/dispatcher';
import type { CommandRegistry } from '@/command/registry';
import { syncMenuShortcutLabels } from './menu-shortcut-labels';

/**
 * 메뉴바 드롭다운 컨트롤러
 *
 * - 메뉴 타이틀 클릭 → 드롭다운 토글
 * - 열린 상태에서 다른 메뉴 hover → 자동 전환
 * - 바깥 클릭 / Escape → 닫기
 * - 항목 클릭 → CommandDispatcher 경유 실행
 * - 드롭다운 열릴 때 컨텍스트 감응 활성/비활성 갱신
 */
/** MenuBar 옵션 */
export interface MenuBarOptions {
  /** 드롭다운 메뉴가 열릴 때 호출 (동적 하위 항목 렌더 등). menuName = data-menu 값. */
  onMenuOpen?: (menuName: string, menuEl: HTMLElement) => void;
}

export class MenuBar {
  private menuItems: HTMLElement[];
  private openMenu: HTMLElement | null = null;
  private onMenuOpen?: (menuName: string, menuEl: HTMLElement) => void;

  constructor(
    private container: HTMLElement,
    private eventBus: EventBus,
    private dispatcher: CommandDispatcher,
    registry: CommandRegistry,
    options: MenuBarOptions = {},
  ) {
    this.onMenuOpen = options.onMenuOpen;
    this.menuItems = Array.from(container.querySelectorAll('.menu-item'));
    syncMenuShortcutLabels(container, registry);
    this.setupTitleClicks();
    this.setupTitleHover();
    this.setupItemClicks();
    this.setupOutsideClose();
    this.setupKeyboardClose();
    this.setupSubPanels(container);
  }

  /**
   * [hwpx-cowork] 2026-12-03 하위 메뉴 판 자리(menu-bar.css `.menu-dropdown .md-sub-panel` = fixed). 메뉴 펼침이 창보다 길어
   * 스크롤 상자가 되면서 absolute 로 옆에 뜨던 판이 잘리게 되어, 하위 메뉴 줄의 화면 자리를 재서 판을 둔다 —
   * 오른쪽에 붙이고, 창 오른쪽을 넘으면 왼쪽에, 창 아래를 넘으면 위로 올린다. 펼침을 스크롤하면 다시 잰다.
   */
  private setupSubPanels(container: HTMLElement): void {
    const place = (sub: HTMLElement) => MenuBar.placeSubPanel(sub);
    container.addEventListener('mouseover', (e) => {
      const sub = e.target instanceof Element ? e.target.closest<HTMLElement>('.md-sub') : null;
      if (sub && container.contains(sub)) place(sub);
    });
    container.addEventListener('focusin', (e) => {
      const sub = e.target instanceof Element ? e.target.closest<HTMLElement>('.md-sub') : null;
      if (sub && container.contains(sub)) place(sub);
    });
    container.addEventListener('scroll', (e) => {
      const list = e.target;
      if (!(list instanceof HTMLElement) || !list.classList.contains('menu-dropdown')) return;
      for (const sub of list.querySelectorAll<HTMLElement>('.md-sub:hover, .md-sub:focus-within')) place(sub);
    }, true);
  }

  /** 하위 메뉴 줄 sub 의 판을 화면 안 자리로(판이 fixed 일 때만 — 좁은 화면의 static 판은 그대로) */
  static placeSubPanel(sub: HTMLElement): void {
    const panel = sub.querySelector<HTMLElement>(':scope > .md-sub-panel');
    if (!panel || getComputedStyle(panel).position !== 'fixed') return;
    const r = sub.getBoundingClientRect();
    panel.style.setProperty('--sub-left', `${r.right}px`);
    panel.style.setProperty('--sub-top', `${r.top - 4}px`);
    const p = panel.getBoundingClientRect();
    if (!p.width) return; // 아직 안 보임(:hover 가 곧 보이게 한다 — 다음 mouseover 에서 다시 잰다)
    if (p.right > innerWidth - 2) panel.style.setProperty('--sub-left', `${Math.max(2, r.left - p.width)}px`);
    if (p.bottom > innerHeight - 4) panel.style.setProperty('--sub-top', `${Math.max(4, innerHeight - 4 - p.height)}px`);
  }

  /** 메뉴 타이틀 클릭 → 드롭다운 토글 */
  private setupTitleClicks(): void {
    for (const item of this.menuItems) {
      const title = item.querySelector('.menu-title') as HTMLElement;
      if (!title) continue;
      title.addEventListener('mousedown', (e) => {
        e.preventDefault();
        if (this.openMenu === item) this.closeAll();
        else this.show(item);
      });
      title.addEventListener('click', (e) => {
        if (e.detail !== 0) return;
        if (this.openMenu === item) this.closeAll();
        else this.show(item);
      });
      title.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
          e.preventDefault();
          e.stopPropagation();
          if (this.openMenu === item && e.key !== 'ArrowDown') this.closeAll();
          else {
            this.show(item);
            this.focusMenuEntry(item.querySelector('.menu-dropdown'), 0);
          }
        }
      });
    }
  }

  /** 열린 상태에서 다른 메뉴 hover → 자동 전환 */
  private setupTitleHover(): void {
    for (const item of this.menuItems) {
      const title = item.querySelector('.menu-title') as HTMLElement;
      if (!title) continue;
      title.addEventListener('mouseenter', () => {
        if (this.openMenu && this.openMenu !== item) {
          this.show(item);
        }
      });
    }
  }

  /** 드롭다운 항목·메뉴바 직접 버튼 클릭 → 커맨드 디스패치 + 닫기 */
  private setupItemClicks(): void {
    this.container.addEventListener('click', (e) => {
      const target = (e.target as HTMLElement).closest(
        '.md-item[data-cmd], .menu-command[data-cmd]',
      ) as HTMLElement;
      if (!target) return;
      if (target.classList.contains('disabled')) return;

      const cmd = target.dataset.cmd;
      if (cmd) {
        // data-* 속성을 params로 변환 (data-cmd 제외)
        const params: Record<string, unknown> = { anchorEl: target };
        for (const [key, val] of Object.entries(target.dataset)) {
          if (key !== 'cmd') params[key] = val;
        }
        this.dispatcher.dispatch(cmd, params);
      }
      this.closeAll();
    });
  }

  /** 바깥 클릭 → 닫기 */
  private setupOutsideClose(): void {
    document.addEventListener('mousedown', (e) => {
      if (!this.openMenu) return;
      if (!this.container.contains(e.target as Node)) {
        this.closeAll();
      }
    });
  }

  /** 메뉴 열린 상태 키보드 처리: Escape 닫기 + 단일 키 hotkey 항목 활성 (#792) */
  private setupKeyboardClose(): void {
    document.addEventListener('keydown', (e) => {
      if (!this.openMenu) return;
      if (e.key === 'Escape') {
        if (this.openMenu.contains(document.activeElement)) this.openMenu.querySelector<HTMLElement>('.menu-title')?.focus();
        this.closeAll();
        return;
      }
      const entry = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>('.md-sub, .md-item') : null;
      if (entry && this.openMenu.contains(entry)) {
        const list = entry.parentElement!;
        const entries = this.menuEntries(list);
        const i = entries.indexOf(entry);
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          this.focusMenuEntry(list, i + (e.key === 'ArrowDown' ? 1 : -1));
          return;
        }
        if (e.key === 'ArrowLeft' && list.classList.contains('md-sub-panel')) {
          e.preventDefault();
          list.parentElement?.focus();
          return;
        }
        if (['Enter', ' ', 'ArrowRight'].includes(e.key)) {
          e.preventDefault();
          if (entry.classList.contains('md-sub')) this.focusMenuEntry(entry.querySelector('.md-sub-panel'), 0);
          else if (e.key !== 'ArrowRight') entry.click();
          return;
        }
      }
      // 메뉴 열린 상태에서 단일 키 (modifier 없음) → shortcutLabel 매칭
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if (e.key.length !== 1) return;
      const key = e.key.toUpperCase();
      const items = this.openMenu.querySelectorAll('.md-item[data-cmd]:not(.disabled)');
      for (const item of items) {
        const shortcut = item.querySelector('.md-shortcut');
        if (shortcut && shortcut.textContent?.toUpperCase() === key) {
          e.preventDefault();
          const el = item as HTMLElement;
          const cmd = el.dataset.cmd;
          if (cmd) {
            const params: Record<string, unknown> = { anchorEl: item };
            for (const [k, v] of Object.entries(el.dataset)) {
              if (k !== 'cmd') params[k] = v;
            }
            this.dispatcher.dispatch(cmd, params);
          }
          this.closeAll();
          return;
        }
      }
    });
  }

  /** 드롭다운 열릴 때 항목별 활성/비활성 상태를 컨텍스트 기반으로 갱신 */
  private updateMenuStates(menuElement: HTMLElement): void {
    // 일반 항목
    const items = menuElement.querySelectorAll('.md-item[data-cmd]');
    for (const item of items) {
      const el = item as HTMLElement;
      const cmdId = el.dataset.cmd!;
      const enabled = this.dispatcher.isEnabled(cmdId);
      el.classList.toggle('disabled', !enabled);
      if (cmdId === 'file:save') {
        el.removeAttribute('title');
      }
    }
    // 서브메뉴 컨테이너: 하위 항목 중 활성이 하나라도 있으면 서브메뉴도 활성
    const subs = menuElement.querySelectorAll('.md-sub');
    for (const sub of subs) {
      const subItems = sub.querySelectorAll('.md-item[data-cmd]');
      let anyEnabled = false;
      for (const si of subItems) {
        if (!si.classList.contains('disabled')) {
          anyEnabled = true;
          break;
        }
      }
      sub.classList.toggle('disabled', !anyEnabled);
    }
  }

  private menuEntries(list: Element): HTMLElement[] {
    return [...list.querySelectorAll<HTMLElement>(':scope > .md-item[data-cmd]:not(.disabled), :scope > .md-sub:not(.disabled)')]
      .filter(el => el.style.display !== 'none');
  }

  private focusMenuEntry(list: Element | null, index: number): void {
    if (!list) return;
    const entries = this.menuEntries(list);
    if (!entries.length) return;
    const entry = entries[(index + entries.length) % entries.length];
    entry.tabIndex = -1;
    entry.focus();
  }

  private show(item: HTMLElement): void {
    this.closeAll();
    this.openMenu = item;
    const rect = item.getBoundingClientRect();
    item.style.setProperty('--menu-top', rect.bottom + 'px');
    item.style.setProperty('--menu-left', rect.left + 'px');
    item.classList.add('open');
    item.querySelector('.menu-title')?.setAttribute('aria-expanded', 'true');
    this.updateMenuStates(item);
    this.onMenuOpen?.(item.dataset.menu ?? '', item);
  }

  closeAll(): void {
    this.openMenu?.classList.remove('open');
    this.openMenu?.querySelector('.menu-title')?.setAttribute('aria-expanded', 'false');
    this.openMenu = null;
  }
}
