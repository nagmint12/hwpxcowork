import { ModalDialog } from './dialog';
import type { ClipboardPageMode } from '@/engine/clipboard-page-setup';

// [hwpx-cowork] A clipboard object may omit the original page orientation.
// Ask about overflow rather than inferring landscape from the table width.
export class ClipboardPageDialog extends ModalDialog {
  constructor(private readonly overflow: boolean, private readonly paste: (mode: ClipboardPageMode) => boolean, private mode: ClipboardPageMode = 'source') {
    super('용지를 포함해 붙여넣기', 400);
  }
  show(): void {
    super.show();
    this.dialog.setAttribute('role', 'dialog');
    this.dialog.setAttribute('aria-modal', 'true');
    this.dialog.setAttribute('aria-label', '용지를 포함해 붙여넣기');
    const confirm = this.dialog.querySelector('.dialog-btn-primary');
    if (confirm) confirm.textContent = '붙이기';
    this.dialog.querySelector<HTMLInputElement>('input:checked')?.focus();
  }
  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    const note = document.createElement('p');
    note.textContent = this.overflow ? '복사한 표가 붙일 쪽의 본문 폭보다 넓습니다. 용지와 표 크기를 선택해 주세요.' : '복사한 내용의 용지 설정이 현재 구역과 다릅니다.';
    body.append(note);
    const group = document.createElement('div');
    group.setAttribute('role', 'radiogroup');
    for (const [mode, title] of [
      ['source', '복사 데이터의 용지 포함'], ['landscape', '가로 용지로 넣기'],
      ['fit', '현재 쪽 폭에 표 맞추기'], ['destination', '현재 용지와 원본 표 크기 유지'],
    ] as const) {
      const label = document.createElement('label'); label.style.display = 'block'; label.style.margin = '8px 0';
      const input = document.createElement('input'); input.type = 'radio'; input.name = 'clipboard-page-mode';
      input.value = mode; input.checked = mode === this.mode;
      input.addEventListener('change', () => { this.mode = mode; });
      label.append(input, ` ${title}`); group.append(label);
    }
    body.append(group); return body;
  }
  protected onConfirm(): boolean { return this.paste(this.mode); }
  protected shouldConfirmOnEnter(target: HTMLElement): boolean {
    return target instanceof HTMLInputElement && target.type === 'radio';
  }
}
