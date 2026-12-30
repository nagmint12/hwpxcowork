/**
 * [hwpx-cowork] 2026-12-03 한/글 2022 입력 > 입력 도우미 > 상용구 — '상용구 내용'(Ctrl+F3)·'상용구 등록'(Alt+I).
 *
 * 한/글은 자주 쓰는 글을 준말(이름)로 등록해 두고 골라 넣는다. 이 편집기는 그 목록을 이 브라우저에만 둔다
 * (localStorage `rhwp-autotext` — 글만, 글자 모양은 넣을 자리의 모양을 따른다). 넣기는 문자표·날짜 문자열과 같은
 * '넣을 자리' 길(engine/insert-target.ts)이라 머리말·꼬리말·각주 편집 중이면 그 안에 들어간다.
 * 한/글의 문서 정보 상용구(지은이·저장 날짜·쪽 번호 …)와 '준말 + Alt+I 로 펼치기'는 아직 없다.
 */
import { toTextOffset } from '../engine/caret-offset';
import type { CommandServices } from '@/command/types';
import { insertTextAtPlace } from '@/engine/insert-target';
import { ModalDialog } from './dialog';
import { showToast } from './toast';

export interface AutoTextEntry { name: string; text: string }

const STORE_KEY = 'rhwp-autotext';
export const MAX_AUTOTEXT_NAME = 40;
export const MAX_AUTOTEXT_TEXT = 4000;

export function loadAutoText(): AutoTextEntry[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list)
      ? list.filter((e) => e && typeof e.name === 'string' && typeof e.text === 'string')
      : [];
  } catch { return []; }
}

export function saveAutoText(list: AutoTextEntry[]): boolean {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); return true; } catch { return false; }
}

/** 같은 준말이면 바꾼다. 반환: 저장했으면 true */
export function registerAutoText(name: string, text: string): { ok: boolean; error?: string } {
  const n = name.trim();
  if (!n) return { ok: false, error: '준말을 입력하세요.' };
  if ([...n].length > MAX_AUTOTEXT_NAME) return { ok: false, error: `준말은 ${MAX_AUTOTEXT_NAME}자까지입니다.` };
  if (!text) return { ok: false, error: '등록할 글이 없습니다.' };
  if ([...text].length > MAX_AUTOTEXT_TEXT) return { ok: false, error: `상용구 글은 ${MAX_AUTOTEXT_TEXT}자까지입니다.` };
  const list = loadAutoText().filter((e) => e.name !== n);
  list.push({ name: n, text });
  return saveAutoText(list) ? { ok: true } : { ok: false, error: '이 브라우저에 저장할 수 없습니다.' };
}

/** 선택한 글(한 문단 안)을 돌려준다. 선택이 없거나 여러 문단이면 null. */
export function selectedPlainText(services: CommandServices): string | null {
  const ih = services.getInputHandler();
  if (!ih || !ih.hasSelection()) return null;
  const sel = ih.getSelection();
  if (!sel) return null;
  const { start, end } = sel;
  const samePara = start.sectionIndex === end.sectionIndex && start.paragraphIndex === end.paragraphIndex
    && start.parentParaIndex === end.parentParaIndex && JSON.stringify(start.cellPath ?? null) === JSON.stringify(end.cellPath ?? null)
    && start.cellIndex === end.cellIndex;
  if (!samePara) return null;
  const a = toTextOffset(services.wasm, start), b = toTextOffset(services.wasm, end); // [hwpx-cowork] 캐럿 자리 → 글자 번호
  const from = Math.min(a, b);
  const count = Math.abs(b - a);
  if (!count) return null;
  try {
    if (start.parentParaIndex === undefined) return services.wasm.getTextRange(start.sectionIndex, start.paragraphIndex, from, count);
    const path = start.cellPath?.length ? start.cellPath : [{
      controlIndex: start.controlIndex!, cellIndex: start.cellIndex!, cellParaIndex: start.cellParaIndex!,
    }];
    return services.wasm.getTextInCellByPath(start.sectionIndex, start.parentParaIndex, JSON.stringify(path), from, count);
  } catch { return null; }
}

/** 상용구 등록(Alt+I) — 선택한 글을 준말로 등록한다. */
export class AutoTextRegisterDialog extends ModalDialog {
  private nameInput!: HTMLInputElement;
  private error!: HTMLParagraphElement;
  constructor(private text: string) { super('상용구 등록', 420); }
  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    const row = document.createElement('div');
    row.className = 'dialog-row';
    const label = document.createElement('label');
    label.className = 'dialog-label';
    label.htmlFor = 'autotext-name';
    label.textContent = '준말';
    this.nameInput = document.createElement('input');
    this.nameInput.id = 'autotext-name';
    this.nameInput.className = 'dialog-input';
    this.nameInput.maxLength = MAX_AUTOTEXT_NAME;
    this.nameInput.value = [...this.text.trim()].slice(0, 8).join('');
    row.append(label, this.nameInput);
    const preview = document.createElement('p');
    preview.textContent = `내용: ${[...this.text].slice(0, 80).join('')}${[...this.text].length > 80 ? '…' : ''}`;
    this.error = document.createElement('p');
    this.error.setAttribute('role', 'alert');
    this.error.style.color = 'var(--ui-danger, #c00)';
    body.append(row, preview, this.error);
    return body;
  }
  protected onConfirm(): boolean {
    const r = registerAutoText(this.nameInput.value, this.text);
    if (!r.ok) { this.error.textContent = r.error ?? ''; return false; }
    showToast({ message: `상용구 '${this.nameInput.value.trim()}' 을(를) 등록했습니다.`, durationMs: 3000 });
    return true;
  }
  override show(): void {
    super.show();
    this.nameInput.focus();
    this.nameInput.select();
  }
}

/** 상용구 내용(Ctrl+F3) — 목록에서 골라 캐럿 자리에 넣는다. */
export class AutoTextDialog extends ModalDialog {
  private list!: HTMLSelectElement;
  private preview!: HTMLPreElement;
  private entries: AutoTextEntry[] = [];
  constructor(private services: CommandServices) { super('상용구', 460); }
  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    this.list = document.createElement('select');
    this.list.className = 'dialog-input';
    this.list.size = 8;
    this.list.style.width = '100%';
    this.preview = document.createElement('pre');
    this.preview.style.cssText = 'white-space:pre-wrap;max-height:120px;overflow:auto;margin:8px 0 0;font:inherit;';
    const tools = document.createElement('div');
    tools.style.cssText = 'display:flex;gap:6px;margin-top:8px;';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'dialog-btn';
    remove.textContent = '지우기';
    remove.addEventListener('click', () => {
      const name = this.list.value;
      if (!name) return;
      saveAutoText(loadAutoText().filter((e) => e.name !== name));
      this.fill();
    });
    tools.append(remove);
    this.list.addEventListener('change', () => this.showPreview());
    this.list.addEventListener('dblclick', () => { if (this.onConfirm()) this.hide(); });
    body.append(this.list, this.preview, tools);
    this.fill();
    return body;
  }
  private fill(): void {
    this.entries = loadAutoText();
    this.list.replaceChildren(...this.entries.map((e) => {
      const o = document.createElement('option');
      o.value = e.name;
      o.textContent = e.name;
      return o;
    }));
    if (this.entries.length) this.list.selectedIndex = 0;
    this.showPreview();
  }
  private showPreview(): void {
    const entry = this.entries.find((e) => e.name === this.list.value);
    this.preview.textContent = entry ? entry.text
      : '등록한 상용구가 없습니다. 글을 고르고 상용구 등록(Alt+I)으로 등록하세요.';
  }
  protected onConfirm(): boolean {
    const entry = this.entries.find((e) => e.name === this.list.value);
    if (!entry) return false;
    this.hide();
    insertTextAtPlace(this.services, entry.text);
    return false; // 이미 닫았다
  }
  override show(): void {
    super.show();
    const confirm = this.dialog.querySelector<HTMLButtonElement>('.dialog-btn-primary');
    if (confirm) confirm.textContent = '넣기';
    this.list.focus();
  }
}
