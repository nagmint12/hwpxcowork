import type { CommandDispatcher } from '@/command/dispatcher';
import type { CommandRegistry } from '@/command/registry';
import type { CommandServices, EditorContext } from '@/command/types';
import { revealContextToolbox } from '@/command/commands/view';
import { DEFAULT_LOCALE, hasTranslation, t } from '../i18n/index.ts';
import { formatShortcutLabel } from '@/engine/navigation-keymap';
import { getGridViewSettings } from '../view/grid-settings';
import { coworkFrameReview, REVIEW_TOGGLE_COMMANDS } from './cowork-review-menu';
import { MODAL_DIALOG_CLOSED_EVENT } from './dialog';
import { createRibbonIcon, hasRibbonIcon, type RibbonIcon } from './ribbon-icons';
import { TableRibbonTools } from './table-ribbon-tools';
import { ribbonLayout, type RibbonTool } from './ribbon-layout';

const photoTools = new Set(['object:picture-crop', 'object:picture-change', 'object:picture-effects', 'object:picture-save']);

/**
 * [hwpx-cowork] 2026-12-04 리본 묶음 뒤에 플러그인이 채우는 항목(고르기 칸·단추).
 * 플러그인이 eventBus 'ribbon-dynamic-items' { group: 묶음 이름(ribbonLayout 의 title), items } 로 넘기면 그 묶음의 정해진 단추 뒤에 그린다.
 * 빈 items 는 지운다. 명령 등록부를 거치지 않으므로 쓸 수 있는지(disabled)는 플러그인이 정한다.
 */
export interface RibbonDynamicSelect {
  kind: 'select';
  id: string;
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  title?: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}
export interface RibbonDynamicButton {
  kind: 'button';
  id: string;
  label: string;
  /** 리본 그림 이름(ribbon-icons) — 모르는 이름이면 기본 그림 */
  icon?: string;
  title?: string;
  disabled?: boolean;
  onClick: (anchor: HTMLElement) => void;
}
export type RibbonDynamicItem = RibbonDynamicSelect | RibbonDynamicButton;
export const RIBBON_DYNAMIC_EVENT = 'ribbon-dynamic-items';
const DYNAMIC_FALLBACK_ICON: RibbonIcon = 'manageStyles';

const DYNAMIC_LABEL_LINE = 7;

/** 리본 이름표 두 줄(한 줄 7자 안팎) — 넘치면 둘째 줄 끝을 '…'로. 온전한 이름은 풍선 도움말·aria-label 에 둔다 */
export function fitRibbonLabel(label: string, max = DYNAMIC_LABEL_LINE): string[] {
  const chars = [...label.trim()];
  if (chars.length <= max) return [chars.join('')];
  const text = chars.join('');
  const spaces = [...text.matchAll(/ /g)].map(m => m.index!);
  const mid = text.length / 2;
  for (const at of spaces.sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid))) {
    const a = [...text.slice(0, at)]; const b = [...text.slice(at + 1)];
    if (a.length <= max && b.length <= max) return [a.join(''), b.join('')];
  }
  const first = chars.slice(0, max).join('').trimEnd();
  const rest = [...chars.slice(max).join('').trimStart()];
  return [first, rest.length > max ? rest.slice(0, max - 1).join('') + '…' : rest.join('')];
}

// [hwpx-cowork] 같은 메뉴 제목에서 리본과 전체 명령 목록을 각각 열 수 있다.
export class CommandRibbon {
  private readonly bar = document.getElementById('icon-toolbar')!;
  private readonly viewport = document.getElementById('icon-toolbar-viewport')!;
  private readonly panel = document.createElement('div');
  private readonly tabs = new Map<string, HTMLButtonElement>();
  private readonly aiCommands = ribbonLayout.ai.flatMap(g => [...g.large, ...(g.compact ?? [])].map(([id]) => id));
  /** [hwpx-cowork] 2026-12-07 메뉴줄의 AI 펼침 메뉴(index.html data-menu="ai") — 없는 index.html 이면 예전처럼 탭만 */
  private aiItem: HTMLElement | null = null;
  private quickDestination = '';
  private active = '';
  private returnTab = '';
  private contextTab = '';
  private restoreCollapsed = false;
  private readonly tableTools: TableRibbonTools;
  private styleList: HTMLSelectElement | null = null;
  private hasReviewHost = false;
  private frame = 0;
  private readonly dynamic = new Map<string, readonly RibbonDynamicItem[]>();

  constructor(
    private menu: HTMLElement,
    private registry: CommandRegistry,
    private dispatcher: CommandDispatcher,
    private services: CommandServices,
    private closeMenus: () => void,
    private resetScroll: () => void,
  ) {
    this.tableTools = new TableRibbonTools(dispatcher);
    this.panel.id = 'command-ribbon';
    this.viewport.setAttribute('role', 'tabpanel');
    this.viewport.querySelector('.tb-scroll-track')!.prepend(this.panel);
    this.setupTabs();
    this.syncAiTab();
    this.select('edit');

    const bus = services.eventBus;
    bus.on('extension-command-changed', id => {
      if (this.aiCommands.includes(String(id))) this.syncAiTab();
    });
    bus.on(RIBBON_DYNAMIC_EVENT, payload => {
      const p = payload as { group?: unknown; items?: unknown } | undefined;
      if (typeof p?.group !== 'string') return;
      const items = Array.isArray(p.items) ? p.items as RibbonDynamicItem[] : [];
      if (items.length) this.dynamic.set(p.group, items); else this.dynamic.delete(p.group);
      this.renderDynamic(p.group);
    });
    bus.on('cowork-quick-send-changed', destination => {
      this.quickDestination = String(destination ?? '');
      this.updateQuickCaption();
    });
    for (const event of ['command-state-changed', 'document-changed', 'cursor-style-changed',
      'cursor-cell-changed', 'table-object-selection-changed', 'picture-object-selection-changed',
      'cell-selection-phase-changed', 'current-page-changed', 'zoom-changed']) {
      bus.on(event, () => this.scheduleRefresh());
    }
    bus.on('document-styles-loaded', () => { this.loadStyles(); this.scheduleRefresh(); });
    bus.on('history-jumped', () => { this.loadStyles(); this.scheduleRefresh(); });
    document.addEventListener(MODAL_DIALOG_CLOSED_EVENT, () => { this.loadStyles(); this.scheduleRefresh(); });
    this.viewport.addEventListener('pointerenter', () => this.refresh());
    this.viewport.addEventListener('focusin', () => this.scheduleRefresh());
  }

  private setupTabs(): void {
    const list = document.createElement('div');
    list.className = 'ribbon-tabs';
    list.setAttribute('role', 'tablist');
    list.setAttribute('aria-label', this.menu.getAttribute('aria-label') ?? '');
    this.menu.prepend(list);
    this.menu.classList.add('ribbon-menu-bar');
    for (const item of this.menu.querySelectorAll<HTMLElement>(':scope > .menu-item[data-menu]')) {
      const name = item.dataset.menu!;
      const trigger = item.querySelector<HTMLElement>(':scope > .menu-title');
      const dropdown = item.querySelector<HTMLElement>(':scope > .menu-dropdown');
      if (!trigger || !dropdown) continue;
      dropdown.id = 'full-menu-' + name;
      trigger.setAttribute('role', 'button');
      trigger.setAttribute('aria-controls', dropdown.id);
      trigger.setAttribute('aria-expanded', 'false');
      trigger.setAttribute('aria-haspopup', 'true');
      if (!ribbonLayout[name]) {
        // [hwpx-cowork] 파일은 독립된 펼침 메뉴다. 열어도 현재 탭과 도구는 유지한다.
        trigger.tabIndex = 0;
        list.before(item);
        continue;
      }
      const label = trigger.textContent!.trim();
      trigger.classList.add('ribbon-menu-trigger');
      trigger.title = t('ribbon.menu', { p1: label });
      trigger.setAttribute('aria-label', trigger.title);
      trigger.before(this.createTab(name, label));
      list.append(item);
      if (name === 'ai') this.aiItem = item;
    }
    // [hwpx-cowork] 2026-12-07 AI 탭은 다른 탭처럼 메뉴줄 항목(탭 + 펼침 단추) — 그 항목이 없는 화면만 탭 하나로 둔다
    if (!this.aiItem) list.append(this.createTab('ai', 'AI'));
  }

  /**
   * [hwpx-cowork] 2026-12-07 AI 펼침 메뉴 항목 = 리본 AI 탭 명령(묶음마다 구분선), 등록된 것만.
   * 이름·단축키는 명령 등록부의 것(addMenuItem 과 같다). 플러그인이 addMenuItem(menuId 'ai')로 심은 항목은 건드리지 않고 그 위에 둔다.
   * 누르기·켜짐/꺼짐은 다른 메뉴처럼 MenuBar 가 data-cmd 로 한다.
   */
  private syncAiMenu(): void {
    const list = this.aiItem?.querySelector<HTMLElement>(':scope > .menu-dropdown');
    if (!list) return;
    const groups = ribbonLayout.ai.map(g => [...g.large, ...(g.compact ?? [])].map(([id]) => id));
    const fragment = document.createDocumentFragment();
    const seen = new Set<string>();
    for (const ids of groups) {
      const defs = ids.filter(id => !seen.has(id) && this.registry.has(id)).map(id => this.registry.get(id)!);
      if (!defs.length) continue;
      if (fragment.childNodes.length) {
        const sep = document.createElement('div');
        sep.className = 'md-sep';
        sep.dataset.aiMenu = '';
        fragment.append(sep);
      }
      for (const def of defs) {
        seen.add(def.id);
        const item = document.createElement('div');
        item.className = 'md-item';
        item.dataset.cmd = def.id;
        item.dataset.aiMenu = '';
        const icon = document.createElement('span');
        icon.className = 'md-icon';
        const label = document.createElement('span');
        label.className = 'md-label';
        label.textContent = def.label;
        item.append(icon, label);
        if (def.shortcutLabel) {
          const key = document.createElement('span');
          key.className = 'md-shortcut';
          key.textContent = formatShortcutLabel(def.shortcutLabel);
          item.append(key);
        }
        fragment.append(item);
      }
    }
    for (const el of list.querySelectorAll(':scope > [data-ai-menu]')) el.remove();
    list.prepend(fragment);
  }

  private createTab(name: string, label: string): HTMLButtonElement {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = 'ribbon-tab-' + name;
    tab.className = 'ribbon-tab';
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', this.viewport.id);
    tab.textContent = label;
    this.tabs.set(name, tab);
    tab.addEventListener('mousedown', e => e.preventDefault()); // 문서 선택을 보존한다.
    tab.addEventListener('click', () => this.choose(name));
    tab.addEventListener('keydown', e => {
      const names = [...this.tabs.keys()].filter(key => !this.tabs.get(key)!.hidden);
      const i = names.indexOf(name);
      let next: string | undefined;
      if (e.key === 'ArrowLeft') next = names[(i + names.length - 1) % names.length];
      if (e.key === 'ArrowRight') next = names[(i + 1) % names.length];
      if (e.key === 'Home') next = names[0];
      if (e.key === 'End') next = names.at(-1);
      if (next) {
        e.preventDefault();
        e.stopPropagation();
        this.choose(next);
        this.tabs.get(next)!.focus();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.choose(name);
        const controls = this.viewport.querySelectorAll<HTMLElement>('button:enabled, select:enabled');
        [...controls].find(el => el.getClientRects().length)?.focus();
      }
    });
    return tab;
  }

  private syncAiTab(): void {
    // [hwpx-cowork] 임베드와 독립 편집기는 시작 후 서로 다른 AI 플러그인을 올린다.
    const tab = this.tabs.get('ai')!;
    if (!this.registry.has('ext:cowork.quick-review')) this.quickDestination = '';
    const available = this.aiCommands.some(id => this.registry.has(id));
    const hadFocus = tab === document.activeElement || this.panel.contains(document.activeElement);
    tab.hidden = !available;
    // [hwpx-cowork] 2026-12-07 AI 메뉴줄 항목(탭 + 펼침 단추)째 숨기고 펼침 메뉴 항목을 등록된 명령으로 다시 채운다
    if (this.aiItem) {
      this.aiItem.hidden = !available;
      if (!available && this.aiItem.classList.contains('open')) this.closeMenus();
      this.syncAiMenu();
    }
    if (!available && this.returnTab === 'ai') this.returnTab = 'edit';
    if (this.active === 'ai') {
      this.select(available ? 'ai' : 'edit');
      if (hadFocus) this.tabs.get(this.active)!.focus();
    }
  }

  private choose(name: string): void {
    this.closeMenus();
    this.returnTab = '';
    if (this.restoreCollapsed) revealContextToolbox(false);
    this.restoreCollapsed = false;
    if (document.documentElement.dataset.toolboxBasic === 'hidden') this.dispatcher.dispatch('view:toolbox-basic');
    this.select(name);
  }

  private select(name: string): void {
    const tab = this.tabs.get(name);
    if (!tab) return;
    this.active = name;
    for (const button of this.tabs.values()) {
      const selected = button === tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      const trigger = button.nextElementSibling;
      if (trigger instanceof HTMLElement && trigger.classList.contains('menu-title')) trigger.tabIndex = button.tabIndex;
    }
    this.viewport.setAttribute('aria-labelledby', tab.id);
    this.panel.hidden = name === 'edit';
    this.bar.classList.toggle('ribbon-ready', !this.panel.hidden);
    this.render();
    this.updateStates(this.services.getContext());
    this.resetScroll();
  }

  private render(): void {
    // [hwpx-cowork] 2026-12-03 다른 탭의 리본도 편집 탭 기본 도구 상자와 같은 짜임으로 그린다(사용자 지시 '원래 rhwp 리본과 같은 느낌'):
    // 한 줄의 도구 상자 단추(.tb-btn — 18px 한컴 아이콘 + .tb-label), 묶음 사이는 .tb-sep, 묶음 이름 줄·작은 단추 쌓기는 없다.
    // 묶음 이름은 화면 읽기용 aria-label 로만 남긴다.
    this.tableTools.close();
    const fragment = document.createDocumentFragment();
    this.styleList = null;
    this.hasReviewHost = this.active === 'review' && !!coworkFrameReview();
    for (const def of ribbonLayout[this.active]) {
      const group = document.createElement('div');
      group.className = 'ribbon-group';
      if (def.title === 'aiQuick') group.classList.add('ribbon-quick-tasks');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', t('ribbon.group.' + def.title));
      group.dataset.group = def.title;
      if (this.active === 'table') this.tableTools.append(def.title, group);
      for (const tool of [...def.large, ...(def.compact ?? [])]) this.appendTool(group, tool);
      // [hwpx-cowork] 2026-12-04 플러그인이 채운 항목은 정해진 단추가 있는 묶음 뒤에만(플러그인 명령이 없으면 묶음째 그리지 않는다)
      if (group.childElementCount) this.appendDynamic(group, def.title);
      if (!group.childElementCount) continue;
      if (fragment.childElementCount) {
        const sep = document.createElement('span');
        sep.className = 'tb-sep ribbon-sep';
        fragment.append(sep);
      }
      fragment.append(group);
    }
    this.panel.replaceChildren(fragment);
    this.updateQuickCaption();
    this.loadStyles();
  }

  /** 빠르게 맡기기의 보낼 곳 — 묶음 이름 줄이 없으므로 단추 옆 글자로 보인다 */
  private updateQuickCaption(): void {
    const group = this.panel.querySelector<HTMLElement>('.ribbon-quick-tasks');
    if (!group) return;
    const label = this.quickDestination || t('ribbon.group.aiQuick');
    group.setAttribute('aria-label', label);
    group.classList.toggle('ribbon-quick-send', !!this.quickDestination);
    let dest = group.querySelector<HTMLElement>('.ribbon-quick-dest');
    if (!this.quickDestination) { dest?.remove(); return; }
    if (!dest) {
      dest = document.createElement('span');
      dest.className = 'ribbon-quick-dest';
      group.append(dest);
    }
    dest.textContent = this.quickDestination;
  }

  /** 도구 상자 이름표처럼 두 낱말 이름은 두 줄로(가운데에 가장 가까운 빈칸에서 나눔) */
  private static labelLines(el: HTMLElement, label: string): void {
    const spaces = [...label.matchAll(/ /g)].map(m => m.index!);
    if (!spaces.length) {
      // 빈칸 없는 네 글자 넘는 한글 이름도 도구 상자처럼 가운데서 나눈다(하이퍼링크 → 하이퍼/링크)
      if (/^[가-힣]{4,}$/.test(label)) {
        const half = Math.ceil(label.length / 2);
        el.append(label.slice(0, half), document.createElement('br'), label.slice(half));
      } else el.textContent = label;
      return;
    }
    const at = spaces.reduce((a, b) => (Math.abs(b - label.length / 2) < Math.abs(a - label.length / 2) ? b : a));
    el.append(label.slice(0, at), document.createElement('br'), label.slice(at + 1));
  }

  private appendTool(row: HTMLElement, [id, icon, labelKey, params]: RibbonTool): void {
    const def = this.registry.get(id);
    if (!def || (id.startsWith('review:') && !this.hasReviewHost)) return;
    if (id === 'format:apply-style') {
      const list = document.createElement('select');
      list.size = 3;
      list.className = 'ribbon-style-list';
      list.dataset.cmd = id;
      list.setAttribute('aria-label', t('ribbon.stylesList'));
      list.addEventListener('change', () => {
        if (list.selectedIndex >= 0) this.dispatcher.dispatch(id, { styleId: Number(list.value) });
      });
      list.addEventListener('keydown', e => {
        if (e.key === 'Home' || e.key === 'End') e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          this.services.getInputHandler()?.focus();
        }
      });
      this.styleList = list;
      row.append(list);
      return;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tb-btn ribbon-command';
    button.dataset.cmd = id;
    const label = labelKey ? t('ribbon.tool.' + labelKey) : def.label.replace(/\s*\([A-Za-z]\)|(?:\.{3}|…)$/g, '').trim();
    const text = document.createElement('span');
    text.className = 'tb-label';
    CommandRibbon.labelLines(text, label);
    // [hwpx-cowork] 2026-12-03 이름만으로 하는 일이 드러나지 않는 단추(기관 서식 학습)는 'ribbon.tip.<이름>' 설명을 풍선 도움말로 쓴다.
    const tipKey = labelKey ? 'ribbon.tip.' + labelKey : '';
    const tip = tipKey && hasTranslation(tipKey, DEFAULT_LOCALE) ? t(tipKey) : '';
    button.title = tip || (def.shortcutLabel && !params ? `${label} (${def.shortcutLabel})` : label);
    button.setAttribute('aria-label', label); // 이름표의 줄바꿈이 읽는 이름을 붙여 쓰지 않게
    button.append(createRibbonIcon(icon), text);
    button.addEventListener('click', () => this.dispatcher.dispatch(id, { ...params, anchorEl: button }));
    row.append(button);
  }

  /** [hwpx-cowork] 2026-12-04 플러그인이 채운 항목 칸을 묶음 끝에 붙인다 */
  private appendDynamic(group: HTMLElement, title: string): void {
    const items = this.dynamic.get(title);
    if (!items?.length) return;
    const box = document.createElement('div');
    box.className = 'ribbon-dynamic';
    box.dataset.dynamicGroup = title;
    this.fillDynamic(box, items);
    group.append(box);
  }

  /** 항목이 바뀌면 그 칸만 다시 그린다(포커스가 칸 안에 있었으면 같은 항목으로 되돌린다) */
  private renderDynamic(title: string): void {
    if (!ribbonLayout[this.active]?.some(g => g.title === title)) return;
    const box = this.panel.querySelector<HTMLElement>(`.ribbon-dynamic[data-dynamic-group="${CSS.escape(title)}"]`);
    const items = this.dynamic.get(title) ?? [];
    if (!box) {
      if (!items.length) return;
      const group = this.panel.querySelector<HTMLElement>(`.ribbon-group[data-group="${CSS.escape(title)}"]`);
      if (group) this.appendDynamic(group, title);
      return;
    }
    if (!items.length) { box.remove(); return; }
    const focused = box.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.dynamic : undefined;
    box.replaceChildren();
    this.fillDynamic(box, items);
    if (focused) box.querySelector<HTMLElement>(`[data-dynamic="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  }

  private fillDynamic(box: HTMLElement, items: readonly RibbonDynamicItem[]): void {
    for (const item of items) {
      if (item.kind === 'select') {
        const list = document.createElement('select');
        list.className = 'ribbon-dynamic-select';
        list.dataset.dynamic = item.id;
        list.setAttribute('aria-label', item.label);
        list.title = item.title || item.label;
        for (const o of item.options) list.add(new Option(o.label, o.value));
        list.value = item.value;
        list.disabled = !!item.disabled;
        list.addEventListener('change', () => { try { item.onChange(list.value); } catch (e) { console.warn('[ribbon] select:', e); } });
        list.addEventListener('keydown', e => {
          if (e.key === 'Home' || e.key === 'End') e.stopPropagation();
          if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            this.services.getInputHandler()?.focus();
          }
        });
        box.append(list);
        continue;
      }
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tb-btn ribbon-command ribbon-dynamic-command';
      button.dataset.dynamic = item.id;
      button.disabled = !!item.disabled;
      const text = document.createElement('span');
      text.className = 'tb-label';
      fitRibbonLabel(item.label).forEach((line, i) => { if (i) text.append(document.createElement('br')); text.append(line); });
      button.title = item.title || item.label;
      button.setAttribute('aria-label', item.label);
      button.append(createRibbonIcon(hasRibbonIcon(item.icon) ? item.icon : DYNAMIC_FALLBACK_ICON), text);
      button.addEventListener('mousedown', e => e.preventDefault()); // 문서 선택(표 꼴 입히기의 표)을 보존한다
      button.addEventListener('click', () => { try { item.onClick(button); } catch (e) { console.warn('[ribbon] button:', e); } });
      box.append(button);
    }
  }

  private loadStyles(): void {
    const list = this.styleList;
    if (!list) return;
    const styles = this.services.wasm.pageCount ? this.services.wasm.getStyleList() : [];
    list.replaceChildren(...styles.map(style => new Option(style.name, String(style.id))));
    list.value = String(this.services.getInputHandler()?.getCurrentStyleId() ?? '');
  }

  private scheduleRefresh(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.refresh();
    });
  }

  private refresh(): void {
    const ctx = this.services.getContext();
    const inTableCell = ctx.inTable && !this.services.getInputHandler()?.getCursorPosition().isTextBox;
    const context = ctx.inPictureObjectSelection ? 'picture'
      : inTableCell || ctx.inCellSelectionMode || ctx.inTableObjectSelection ? 'table' : '';
    if (this.contextTab !== context) {
      this.contextTab = context;
      if (context && this.tabs.has(context)) {
        if (!this.returnTab) {
          this.returnTab = this.active;
          this.restoreCollapsed = document.documentElement.dataset.toolboxBasic === 'hidden';
          if (this.restoreCollapsed) revealContextToolbox(true);
        }
        this.select(context);
        return;
      }
      if (this.returnTab) {
        const previous = this.returnTab;
        this.returnTab = '';
        if (this.restoreCollapsed) revealContextToolbox(false);
        this.restoreCollapsed = false;
        this.select(previous);
        return;
      }
    }
    if (this.active === 'review' && this.hasReviewHost !== !!coworkFrameReview()) this.render();
    this.updateStates(ctx);
  }

  private updateStates(ctx: EditorContext): void {
    const ih = this.services.getInputHandler();
    const landscape = this.active === 'page' && ctx.hasDocument
      ? this.services.wasm.getPageDef(ih?.getCursorPosition().sectionIndex ?? 0).landscape : undefined;
    const host = this.hasReviewHost ? coworkFrameReview() : undefined;
    const isPhoto = this.active === 'picture' && ih?.getSelectedPictureRef()?.type === 'image';
    const inTextBox = this.active === 'table' && !ctx.inTableObjectSelection && ih?.getCursorPosition().isTextBox;
    const controls = this.active === 'edit'
      ? this.viewport.querySelectorAll<HTMLButtonElement>('.tb-group:not([hidden]) .tb-btn[data-cmd]')
      : this.panel.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('[data-cmd]');
    for (const el of controls) {
      const id = el.dataset.cmd!;
      const disabled = !this.dispatcher.isEnabled(id, ctx) || (photoTools.has(id) && !isPhoto)
        || (!!inTextBox && id.startsWith('table:ribbon-'));
      if (el.disabled !== disabled) el.disabled = disabled;
      let pressed: boolean | undefined;
      if (id === 'page:portrait') pressed = landscape === false;
      if (id === 'page:landscape') pressed = landscape === true;
      if (id === 'view:form-mode') pressed = ctx.isFormMode;
      if (id === 'view:ctrl-mark') pressed = ctx.showControlCodes;
      if (id === 'view:para-mark') pressed = ctx.showParagraphMarks;
      if (id === 'view:toolbox-format') pressed = document.documentElement.dataset.toolboxFormat !== 'hidden';
      if (id === 'view:border-transparent') pressed = ctx.hasDocument && this.services.wasm.getShowTransparentBorders();
      if (id === 'view:toggle-grid') pressed = getGridViewSettings().visible;
      if (host && REVIEW_TOGGLE_COMMANDS.includes(id)) {
        try { pressed = !!host.checked?.(id); } catch { pressed = false; }
      }
      if (pressed !== undefined && el.getAttribute('aria-pressed') !== String(pressed)) {
        el.setAttribute('aria-pressed', String(pressed));
      }
    }
    if (this.styleList && ctx.hasDocument && ih) {
      const value = String(ih.getCurrentStyleId());
      if (this.styleList.value !== value) this.styleList.value = value;
    }
  }
}
