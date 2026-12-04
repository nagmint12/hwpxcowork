import { webHyperlinkUrl } from '@/core/hyperlink';
import { ModalDialog } from './dialog';
import './hyperlink-dialog.css';

import { t } from '../i18n/index.ts';
/** [hwpx-cowork] 2026-12-03 `bookmark` 가 있으면 문서 안 책갈피 링크(한컴 Command `?이름;0;0;0;`, 엔진 insertHyperlinkEx{bookmark}) */
export type HyperlinkEdit = { kind: 'save'; uri: string; text: string; bookmark?: string } | { kind: 'remove' };

export class HyperlinkDialog extends ModalDialog {
  private textInput!: HTMLInputElement;
  private uriInput!: HTMLInputElement;
  private error!: HTMLParagraphElement;
  private previewButton!: HTMLButtonElement;
  /** [hwpx-cowork] 2026-12-03 '책갈피' 탭 — 이 문서의 책갈피 고르기(감사 edit-view-insert D4) */
  private bookmarkList!: HTMLSelectElement;
  private activeTarget: 'web' | 'bookmark' = 'web';
  private selectTarget!: (which: 'web' | 'bookmark') => void;

  constructor(
    private initial: {
      text: string; uri: string; existing: boolean; canInsertText: boolean;
      /** 지금 링크가 가리키는 책갈피 */ bookmark?: string;
      /** 문서의 책갈피 이름(고를 목록) */ bookmarks?: string[];
    },
    private apply: (edit: HyperlinkEdit) => void,
  ) { super(initial.existing ? t('dialog.hyperlink.title') : t('dialog.hyperlink.title.x7e4b51'), 560); }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'dialog-hyperlink-body';
    const input = (label: string, id: string): HTMLInputElement => {
      const row = document.createElement('div');
      row.className = 'dialog-row';
      const name = document.createElement('label');
      name.className = 'dialog-label';
      name.htmlFor = id;
      name.textContent = label;
      const field = document.createElement('input');
      field.className = 'dialog-input';
      field.id = id;
      field.type = 'text';
      row.append(name, field);
      body.append(row);
      return field;
    };
    this.textInput = input(t('dialog.hyperlink.input.label'), 'hyperlink-text');
    this.textInput.value = this.initial.text;
    const targets = document.createElement('fieldset');
    targets.className = 'dialog-hyperlink-target';
    const legend = document.createElement('legend');
    legend.textContent = t('dialog.hyperlink.legend.text');
    targets.append(legend);
    const tabs = document.createElement('div');
    tabs.className = 'dialog-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', t('dialog.hyperlink.createBody.label'));
    const webTab = document.createElement('button');
    webTab.type = 'button';
    webTab.id = 'hyperlink-web-tab';
    webTab.className = 'dialog-tab active';
    webTab.textContent = '연결 대상';
    webTab.setAttribute('role', 'tab');
    webTab.setAttribute('aria-selected', 'true');
    webTab.setAttribute('aria-controls', 'hyperlink-web-panel');
    tabs.append(webTab);
    const bmTab = document.createElement('button');
    bmTab.type = 'button';
    bmTab.id = 'hyperlink-bookmark-tab';
    bmTab.className = 'dialog-tab';
    bmTab.textContent = '책갈피';
    bmTab.setAttribute('role', 'tab');
    bmTab.setAttribute('aria-selected', 'false');
    bmTab.setAttribute('aria-controls', 'hyperlink-bookmark-panel');
    tabs.append(bmTab);
    targets.append(tabs);
    const panel = document.createElement('div');
    panel.className = 'dialog-section dialog-hyperlink-panel';
    panel.id = 'hyperlink-web-panel';
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', webTab.id);
    const webLabel = document.createElement('label');
    webLabel.htmlFor = 'hyperlink-uri';
    webLabel.textContent = '웹·메일·책갈피·파일·앱 주소';
    panel.append(webLabel);
    this.uriInput = document.createElement('input');
    this.uriInput.className = 'dialog-input';
    this.uriInput.id = 'hyperlink-uri';
    this.uriInput.type = 'text';
    this.uriInput.setAttribute('aria-label', t('dialog.hyperlink.createBody.label.x36747b'));
    this.uriInput.placeholder = 'https://example.com / mailto:... / #책갈피 / 파일 경로';
    this.uriInput.value = this.initial.uri;
    const addressRow = document.createElement('div');
    addressRow.className = 'dialog-row dialog-hyperlink-address';
    this.previewButton = document.createElement('button');
    this.previewButton.type = 'button';
    this.previewButton.id = 'hyperlink-preview';
    this.previewButton.className = 'dialog-btn dialog-hyperlink-preview';
    this.previewButton.title = t('dialog.hyperlink.previewButton.tooltip');
    this.previewButton.setAttribute('aria-label', t('dialog.hyperlink.createBody.label.x0091e9'));
    // 텍스트 이모지 대신 currentColor SVG로 테마와 플랫폼에 관계없이 같은 지구본을 표시한다.
    this.previewButton.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18M5 7h14M5 17h14"/></svg>';
    this.previewButton.addEventListener('click', () => {
      try {
        const url = webHyperlinkUrl(this.uriInput.value);
        if (!url) throw new Error('http:// 또는 https://로 시작하는 웹 주소를 입력해 주세요.');
        const opened = window.open('about:blank', '_blank');
        if (!opened) throw new Error('팝업이 차단되었습니다. 이 사이트의 팝업을 허용해 주세요.');
        opened.opener = null;
        opened.location.replace(url);
        this.error.textContent = '';
      } catch (error) {
        this.error.textContent = error instanceof Error ? error.message : String(error);
      }
    });
    addressRow.append(this.uriInput, this.previewButton);
    panel.append(addressRow);
    targets.append(panel);
    // [hwpx-cowork] 2026-12-03 책갈피 탭 — 한/글 하이퍼링크 창의 '한글 문서 > 책갈피'처럼 이 문서의 책갈피를 고른다.
    const bmPanel = document.createElement('div');
    bmPanel.className = 'dialog-section dialog-hyperlink-panel';
    bmPanel.id = 'hyperlink-bookmark-panel';
    bmPanel.setAttribute('role', 'tabpanel');
    bmPanel.setAttribute('aria-labelledby', bmTab.id);
    bmPanel.hidden = true;
    const bmLabel = document.createElement('label');
    bmLabel.htmlFor = 'hyperlink-bookmark';
    bmLabel.textContent = '이 문서의 책갈피';
    this.bookmarkList = document.createElement('select');
    this.bookmarkList.id = 'hyperlink-bookmark';
    this.bookmarkList.className = 'dialog-input';
    this.bookmarkList.size = 6;
    const names = [...new Set(this.initial.bookmarks ?? [])];
    for (const name of names) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name;
      this.bookmarkList.append(option);
    }
    if (this.initial.bookmark && names.includes(this.initial.bookmark)) this.bookmarkList.value = this.initial.bookmark;
    bmPanel.append(bmLabel, this.bookmarkList);
    if (!names.length) {
      const none = document.createElement('p');
      none.className = 'dialog-hyperlink-empty';
      none.textContent = '이 문서에 책갈피가 없습니다. 입력 > 책갈피(Ctrl+K,B)로 먼저 넣으세요.';
      bmPanel.append(none);
    }
    targets.append(bmPanel);
    this.selectTarget = (which) => {
      this.activeTarget = which;
      const web = which === 'web';
      webTab.classList.toggle('active', web);
      bmTab.classList.toggle('active', !web);
      webTab.setAttribute('aria-selected', String(web));
      bmTab.setAttribute('aria-selected', String(!web));
      panel.hidden = !web;
      bmPanel.hidden = web;
    };
    webTab.addEventListener('click', () => this.selectTarget('web'));
    bmTab.addEventListener('click', () => this.selectTarget('bookmark'));
    body.append(targets);
    this.error = document.createElement('p');
    this.error.setAttribute('role', 'alert');
    this.error.id = 'hyperlink-error';
    this.uriInput.setAttribute('aria-describedby', this.error.id);
    body.append(this.error);
    return body;
  }

  protected onConfirm(): boolean {
    try {
      if (this.activeTarget === 'bookmark') {
        const bookmark = this.bookmarkList.value;
        if (!bookmark) throw new Error('연결할 책갈피를 고르세요.');
        this.apply({ kind: 'save', uri: '', text: this.textInput.value, bookmark });
        return true;
      }
      // 주소 칸에 `#이름` 을 쓰고 그 이름의 책갈피가 문서에 있으면 책갈피 링크로 저장한다(한/글 꼴 `?이름;0;0;0;`).
      const typed = this.uriInput.value.trim();
      const hashName = typed.startsWith('#') ? typed.slice(1) : '';
      if (hashName && (this.initial.bookmarks ?? []).includes(hashName)) {
        this.apply({ kind: 'save', uri: '', text: this.textInput.value, bookmark: hashName });
        return true;
      }
      this.apply({ kind: 'save', uri: typed, text: this.textInput.value });
      return true;
    } catch (error) {
      this.error.textContent = error instanceof Error ? error.message : String(error);
      return false;
    }
  }

  override show(): void {
    super.show();
    this.dialog.classList.add('dialog-hyperlink');
    this.dialog.setAttribute('role', 'dialog');
    this.dialog.setAttribute('aria-modal', 'true');
    this.dialog.setAttribute('aria-label', this.initial.existing ? '하이퍼링크 고치기' : '하이퍼링크');
    const confirm = this.dialog.querySelector<HTMLButtonElement>('.dialog-btn-primary')!;
    confirm.textContent = this.initial.existing ? t('dialog.hyperlink.confirm.text') : t('dialog.hyperlink.confirm.text.x3e7b4d');
    const update = () => {
      const target = this.activeTarget === 'bookmark' ? this.bookmarkList.value : this.uriInput.value.trim();
      confirm.disabled = !target || !this.textInput.value.trim();
      this.previewButton.disabled = webHyperlinkUrl(this.uriInput.value) === null;
    };
    this.uriInput.addEventListener('input', update);
    this.textInput.addEventListener('input', update);
    this.bookmarkList.addEventListener('change', update);
    this.dialog.querySelectorAll('.dialog-tab').forEach((tab) => tab.addEventListener('click', update));
    if (this.initial.bookmark) {
      this.selectTarget('bookmark');
      update();
      this.bookmarkList.focus();
      return;
    }
    update();
    this.uriInput.focus();
    this.uriInput.select();
  }
}

class ExistingHyperlinkDialog extends ModalDialog {
  private accepted = false;
  constructor(private edit: () => void, private cancel: () => void) { super(t('dialog.hyperlink.show.title'), 390); }
  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'dialog-hyperlink-confirm-body';
    body.textContent = t('dialog.hyperlink.body.text');
    return body;
  }
  protected onConfirm(): void { this.accepted = true; }
  override show(): void {
    super.show();
    this.dialog.setAttribute('role', 'alertdialog');
    this.dialog.setAttribute('aria-label', t('dialog.hyperlink.show.label'));
    this.dialog.querySelector('.dialog-btn-primary')!.textContent = t('dialog.hyperlink.show.text');
  }
  override hide(): void {
    super.hide();
    if (this.accepted) this.edit();
    else this.cancel();
  }
}

export function confirmHyperlinkEdit(edit: () => void, cancel: () => void): void {
  new ExistingHyperlinkDialog(edit, cancel).show();
}
