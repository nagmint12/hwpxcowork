import type { CommandDispatcher } from '@/command/dispatcher';
import { borderKeys, borderTypes, borderWidths, presetCell, standardHeaderFill, tablePresets, type BorderPosition, type TablePreset } from '../command/table-ribbon-format';
import { t } from '../i18n/index.ts';
import { createRibbonIcon, type RibbonIcon } from './ribbon-icons';

const text = (key: string) => t('ribbon.table.' + key);
const colors = [
  ['white', '#FFFFFF'], ['paleGray', '#F2F2F2'], ['silver', '#E6E6E6'], ['standardGray', standardHeaderFill],
  ['gray', '#A6A6A6'], ['midGray', '#808080'], ['darkGray', '#404040'], ['black', '#000000'],
  ['blue', '#DCE8F4'], ['navy', '#40566C'], ['green', '#DDEBD8'], ['teal', '#C9E6E2'],
  ['yellow', '#FFF0B3'], ['peach', '#F9DCC4'], ['pink', '#F4D5DC'], ['purple', '#E6DDF3'],
] as const;

// 각 그림은 바깥 네 변과 안쪽 가로·세로 중 실제로 적용하는 선을 진하게 표시한다.
const borderMenu: ReadonlyArray<readonly [BorderPosition, string]> = [
  ['top', 't'], ['bottom', 'b'], ['left', 'l'], ['right', 'r'],
  ['centerHorizontal', 'h'], ['centerVertical', 'v'], ['center', 'hv'], ['outside', 'tblr'],
  ['horizontal', 'thb'], ['vertical', 'lvr'], ['all', 'tblrhv'], ['none', ''],
];

function borderIcon(strokes: string): HTMLElement {
  const icon = document.createElement('span');
  icon.className = 'ribbon-border-icon';
  icon.setAttribute('aria-hidden', 'true');
  for (const edge of 'tblrhv') {
    const line = document.createElement('i');
    line.className = 'edge-' + edge + (strokes.includes(edge) ? ' ink' : '');
    icon.append(line);
  }
  return icon;
}

function button(label: string, cmd: string, className = 'tb-btn ribbon-command'): HTMLButtonElement {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.dataset.cmd = cmd;
  el.title = label;
  el.setAttribute('aria-label', label);
  el.addEventListener('mousedown', e => e.preventDefault());
  return el;
}

function toolLabel(value: string): HTMLSpanElement {
  const label = document.createElement('span');
  label.className = 'tb-label';
  label.textContent = value;
  return label;
}

function preview(preset: TablePreset): HTMLTableElement {
  const table = document.createElement('table');
  table.className = 'ribbon-table-preview';
  table.setAttribute('aria-hidden', 'true');
  for (let row = 0; row < 3; row++) {
    const tr = table.insertRow();
    for (let col = 0; col < 3; col++) {
      const td = tr.insertCell();
      const props = presetCell(preset, { row, col, rowSpan: 1, colSpan: 1 }, { rowCount: 3, colCount: 3 });
      td.style.backgroundColor = props.fillColor ?? '#fff';
      for (const key of borderKeys) {
        const line = props[key]!;
        const stroke = line.type === 8 ? '3px double' : line.width >= 7 ? '2px solid' : '1px solid';
        td.style[key] = line.type ? `${stroke} ${line.color}` : 'none';
      }
    }
  }
  return table;
}

export class TableRibbonTools {
  private fill: string | null = standardHeaderFill;
  private shade: string | null = standardHeaderFill;
  private pen = { type: 1, width: 2, color: '#000000' };
  private dismiss?: (focus?: boolean) => void;

  constructor(private dispatcher: CommandDispatcher) {}

  close(focus = false): void { this.dismiss?.(focus); }

  append(group: string, row: HTMLElement): void {
    if (group === 'tablePresets') {
      for (const preset of tablePresets) {
        const name = text(preset);
        const el = button(name, 'table:ribbon-preset', 'tb-btn ribbon-command ribbon-preset');
        el.title = text(preset + 'Hint');
        el.dataset.preset = preset;
        el.append(preview(preset), toolLabel(name));
        el.addEventListener('click', () => this.dispatcher.dispatch('table:ribbon-preset', { preset }));
        row.append(el);
      }
    } else if (group === 'tableFill') {
      row.classList.add('ribbon-field-stack');
      this.fillControl(row, 'fill', 'table:ribbon-fill', 'table');
      this.fillControl(row, 'shade', 'table:ribbon-shade', 'cellProps');
    } else if (group === 'tableBorders') {
      this.borders(row);
    }
  }

  private fillControl(row: HTMLElement, key: 'fill' | 'shade', cmd: string, icon: RibbonIcon): void {
    const pair = document.createElement('div');
    pair.className = 'ribbon-split-control';
    const apply = button(text(key), cmd, 'tb-btn ribbon-command ribbon-inline-tool');
    apply.title = text(key + 'Hint');
    const marker = createRibbonIcon(icon);
    marker.classList.add('ribbon-color-mark');
    const setMarker = () => marker.style.setProperty('--paint', this[key] ?? 'transparent');
    setMarker();
    apply.append(marker, toolLabel(text(key)));
    apply.addEventListener('click', () => this.dispatcher.dispatch(cmd, { color: this[key] }));
    const choose = button(text(key + 'Color'), cmd, 'ribbon-color-arrow');
    choose.setAttribute('aria-haspopup', 'dialog');
    choose.setAttribute('aria-expanded', 'false');
    choose.addEventListener('click', () => this.openColors(choose, this[key], true, color => {
      this[key] = color;
      setMarker();
      this.dispatcher.dispatch(cmd, { color });
    }));
    pair.append(apply, choose);
    row.append(pair);
  }

  private borders(row: HTMLElement): void {
    const cmd = 'table:ribbon-border';
    const action = button(text('borders'), cmd, 'tb-btn ribbon-command ribbon-border-trigger');
    action.setAttribute('aria-haspopup', 'menu');
    action.setAttribute('aria-expanded', 'false');
    action.append(createRibbonIcon('transparentBorder'), toolLabel(text('borders')));
    action.addEventListener('pointerenter', e => {
      if (e.pointerType !== 'touch' && !e.buttons && !action.disabled) this.openBorders(action, false);
    });
    action.addEventListener('click', () => {
      const menu = document.getElementById('ribbon-border-menu');
      if (menu?.contains(document.activeElement)) this.close(true);
      else this.openBorders(action, true);
    });
    action.addEventListener('keydown', e => {
      if (e.key !== 'ArrowDown') return;
      e.preventDefault();
      e.stopPropagation();
      this.openBorders(action, true);
    });
    const fields = document.createElement('div');
    fields.className = 'ribbon-border-fields';
    const addSelect = (name: string, options: readonly (readonly [string, string])[], current: string, change: (value: string) => void) => {
      const label = document.createElement('label');
      label.textContent = text(name);
      const select = document.createElement('select');
      select.dataset.cmd = cmd;
      for (const [value, caption] of options) select.add(new Option(caption, value));
      select.value = current;
      select.addEventListener('change', () => change(select.value));
      label.append(select);
      fields.append(label);
    };
    addSelect('lineType', borderTypes.map(v => [String(v), t('option.diagonalLineTypeOptions.' + v)]),
      String(this.pen.type), v => { this.pen.type = Number(v); });
    addSelect('width', borderWidths.map(([v, mm]) => [String(v), mm + ' mm']), String(this.pen.width), v => { this.pen.width = Number(v); });
    const tint = button(text('lineColor'), cmd, 'ribbon-pen-color');
    const sample = document.createElement('i');
    sample.style.backgroundColor = this.pen.color;
    tint.append(text('lineColor'), sample);
    tint.setAttribute('aria-haspopup', 'dialog');
    tint.setAttribute('aria-expanded', 'false');
    tint.addEventListener('click', () => this.openColors(tint, this.pen.color, false, value => {
      if (value) { this.pen.color = value; sample.style.backgroundColor = value; }
    }));
    fields.append(tint);
    row.append(action, fields);
  }

  private openBorders(anchor: HTMLButtonElement, focus: boolean): void {
    if (anchor.getAttribute('aria-expanded') === 'true') {
      if (focus) document.getElementById('ribbon-border-menu')?.querySelector('button')?.focus({ preventScroll: true });
      return;
    }
    const menu = document.createElement('div');
    menu.id = 'ribbon-border-menu';
    menu.className = 'ribbon-border-menu';
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', text('position'));
    for (const [position, strokes] of borderMenu) {
      const item = document.createElement('button');
      item.type = 'button';
      item.tabIndex = -1;
      item.setAttribute('role', 'menuitem');
      item.dataset.borderPosition = position;
      item.append(borderIcon(strokes), text('border.' + position));
      item.addEventListener('mousedown', e => e.preventDefault());
      item.addEventListener('click', () => {
        this.close(menu.contains(document.activeElement));
        this.dispatcher.dispatch('table:ribbon-border', { position, ...this.pen });
      });
      menu.append(item);
    }
    const hint = document.createElement('div');
    hint.id = 'ribbon-border-center-hint';
    hint.className = 'ribbon-border-hint';
    hint.textContent = text('centerHint');
    menu.setAttribute('aria-describedby', hint.id);
    menu.append(hint);
    const items = [...menu.querySelectorAll('button')];
    menu.addEventListener('keydown', e => {
      const i = items.indexOf(document.activeElement as HTMLButtonElement);
      const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -2, ArrowDown: 2 };
      let next: number;
      if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      else if (step[e.key]) next = (i + step[e.key] + items.length) % items.length;
      else return;
      e.preventDefault();
      e.stopPropagation();
      items[next].focus({ preventScroll: true });
    });
    this.showPopup(anchor, menu, true);
    if (focus) items[0].focus({ preventScroll: true });
  }

  private openColors(anchor: HTMLButtonElement, current: string | null, allowNone: boolean, pick: (color: string | null) => void): void {
    const wasOpen = anchor.getAttribute('aria-expanded') === 'true';
    this.close();
    if (wasOpen) return;
    const popup = document.createElement('div');
    popup.className = 'ribbon-paint-palette';
    popup.id = 'ribbon-paint-palette';
    popup.setAttribute('role', 'dialog');
    popup.setAttribute('aria-label', anchor.getAttribute('aria-label')!);
    const choose = (value: string | null) => { this.close(true); pick(value); };
    const swatches = document.createElement('div');
    swatches.className = 'ribbon-swatches';
    for (const [key, value] of colors) {
      const el = document.createElement('button');
      el.type = 'button';
      el.title = text('color.' + key);
      el.setAttribute('aria-label', el.title);
      el.setAttribute('aria-pressed', String(current?.toUpperCase() === value));
      el.style.backgroundColor = value;
      el.addEventListener('click', () => choose(value));
      swatches.append(el);
    }
    popup.append(swatches);
    if (allowNone) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.textContent = text('noFill');
      clear.addEventListener('click', () => choose(null));
      popup.append(clear);
    }
    const custom = document.createElement('label');
    custom.textContent = text('custom');
    const input = document.createElement('input');
    input.type = 'color';
    input.value = current ?? '#ffffff';
    input.addEventListener('change', () => choose(input.value));
    custom.append(input);
    popup.append(custom);
    this.showPopup(anchor, popup);
    (swatches.querySelector<HTMLElement>('[aria-pressed="true"]') ?? swatches.firstElementChild as HTMLElement).focus({ preventScroll: true });
  }

  private showPopup(anchor: HTMLButtonElement, popup: HTMLElement, hover = false): void {
    this.close();
    anchor.setAttribute('aria-controls', popup.id);
    anchor.setAttribute('aria-expanded', 'true');
    const controller = new AbortController();
    let leaveTimer = 0;
    const close = (focus = false) => {
      clearTimeout(leaveTimer);
      controller.abort();
      popup.remove();
      anchor.setAttribute('aria-expanded', 'false');
      anchor.removeAttribute('aria-controls');
      this.dismiss = undefined;
      if (focus && anchor.isConnected && !anchor.disabled) anchor.focus({ preventScroll: true });
    };
    this.dismiss = close;
    document.body.append(popup);
    const rect = anchor.getBoundingClientRect();
    popup.style.left = Math.max(4, Math.min(rect.left, innerWidth - popup.offsetWidth - 4)) + 'px';
    popup.style.top = (rect.bottom + popup.offsetHeight + 4 <= innerHeight ? rect.bottom : Math.max(4, rect.top - popup.offsetHeight)) + 'px';
    const outside = (e: Event) => {
      if (e.target instanceof Node && !popup.contains(e.target) && !anchor.contains(e.target)) close();
    };
    const opts = { capture: true, signal: controller.signal };
    document.addEventListener('pointerdown', outside, opts);
    document.addEventListener('focusin', outside, opts);
    window.addEventListener('resize', () => close(), opts);
    document.addEventListener('scroll', e => { if (!popup.contains(e.target as Node)) close(); }, opts);
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close(popup.contains(document.activeElement));
    }, opts);
    if (hover) {
      for (const el of [anchor, popup]) {
        el.addEventListener('pointerenter', () => clearTimeout(leaveTimer), opts);
        el.addEventListener('pointerleave', e => {
          if (e.pointerType === 'touch') return;
          clearTimeout(leaveTimer);
          leaveTimer = window.setTimeout(() => { if (!popup.contains(document.activeElement)) close(); }, 200);
        }, opts);
      }
    }
  }
}
