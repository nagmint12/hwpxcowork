/**
 * [hwpx-cowork] 2026-12-03 편집 > 골라 붙이기(한/글 PasteSpecial — 한/글 메뉴 대조 감사 '없음' 필요도 상).
 *
 * 클립보드에 든 형식 가운데 하나를 골라 붙인다. 붙이기 자체는 Ctrl+V 와 같은 처리기(`InputHandler.onPaste`)를 그대로 쓰고,
 * 고른 형식만 담은 클립보드 자료를 건넨다 — 새 붙이기 규칙을 만들지 않는다.
 * - 원본 형식 유지: 받은 형식 모두(Ctrl+V 와 같다 — 한/글·편집기에서 복사한 서식·개체 유지)
 * - 서식 없는 텍스트: text/plain 만(캐럿 자리 글자 모양으로)
 * - HTML 형식 / RTF 형식: 그 형식과 text/plain 만(한/글 문서 모델·편집기 내부 복사 표지는 쓰지 않는다)
 * - 그림: 그림 자료만
 * 클립보드 읽기는 브라우저 권한(Clipboard API)이 필요하다 — 못 읽으면 알리고 Ctrl+V 를 안내한다.
 */
import { ModalDialog } from './dialog';
import { showToast } from './toast';
import type { CommandServices } from '@/command/types';

import { pasteSpecialChoices, pasteSpecialPayload, type ClipboardSnapshot, type PasteSpecialKind } from './paste-special-rules';

async function readClipboard(): Promise<ClipboardSnapshot | null> {
  if (!navigator.clipboard?.read) return null;
  const snap: ClipboardSnapshot = { images: [] };
  for (const item of await navigator.clipboard.read()) {
    for (const type of item.types) {
      if (type === 'text/plain') snap.text = await (await item.getType(type)).text();
      else if (type === 'text/html') snap.html = await (await item.getType(type)).text();
      else if (type === 'text/rtf') snap.rtf = await (await item.getType(type)).text();
      else if (type.startsWith('image/')) snap.images.push(new File([await item.getType(type)], 'clipboard-image', { type }));
    }
  }
  return snap;
}

class PasteSpecialDialog extends ModalDialog {
  private static last: PasteSpecialKind = 'text';
  private radios: HTMLInputElement[] = [];
  private services: CommandServices;
  private snap: ClipboardSnapshot;
  private choices: Array<{ kind: PasteSpecialKind; label: string }>;
  constructor(services: CommandServices, snap: ClipboardSnapshot, choices: Array<{ kind: PasteSpecialKind; label: string }>) {
    super('골라 붙이기', 320);
    this.services = services;
    this.snap = snap;
    this.choices = choices;
  }
  protected createBody(): HTMLElement {
    const b = document.createElement('div');
    b.style.cssText = 'padding:14px 16px;display:flex;flex-direction:column;gap:6px;';
    const pick = this.choices.some((c) => c.kind === PasteSpecialDialog.last) ? PasteSpecialDialog.last : this.choices[0].kind;
    for (const c of this.choices) {
      const l = document.createElement('label');
      const r = document.createElement('input');
      r.type = 'radio'; r.name = 'paste-special'; r.value = c.kind; r.checked = c.kind === pick;
      this.radios.push(r);
      l.append(r, document.createTextNode(` ${c.label}`));
      b.appendChild(l);
    }
    return b;
  }
  protected onConfirm(): boolean {
    const kind = (this.radios.find((r) => r.checked)?.value ?? this.choices[0].kind) as PasteSpecialKind;
    PasteSpecialDialog.last = kind;
    const { data, images } = pasteSpecialPayload(this.snap, kind);
    // 붙이기 처리기는 창이 열려 있으면 받지 않는다 — 창이 닫힌 뒤에 넘긴다.
    queueMicrotask(() => {
      const ih = this.services.getInputHandler() as any;
      if (!ih) return;
      const dt = new DataTransfer();
      for (const [type, v] of Object.entries(data)) dt.setData(type, v);
      for (const f of images) dt.items.add(f);
      ih.focusTextarea?.();
      ih.onPaste?.(new ClipboardEvent('paste', { clipboardData: dt, cancelable: true }));
    });
    return true;
  }
}

export async function openPasteSpecial(services: CommandServices): Promise<void> {
  let snap: ClipboardSnapshot | null = null;
  try { snap = await readClipboard(); } catch { snap = null; }
  if (!snap) { showToast({ message: '클립보드를 읽을 수 없습니다(브라우저 권한). Ctrl+V로 붙여넣어 주세요.', durationMs: 4000 }); return; }
  const choices = pasteSpecialChoices(snap);
  if (!choices.length) { showToast({ message: '붙일 내용이 없습니다.', durationMs: 3000 }); return; }
  new PasteSpecialDialog(services, snap, choices).show();
}
