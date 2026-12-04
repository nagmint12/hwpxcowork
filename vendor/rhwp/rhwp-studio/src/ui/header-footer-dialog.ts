/**
 * [hwpx-cowork] 2026-12-03 쪽 > 머리말/꼬리말 창(한/글 2022 HeaderFooterDlg, Ctrl+N,H → 이 편집기 Ctrl+M,H — 한/글 메뉴 차례
 * research/hangul2022-features-20261111/data/hangul2022_menu.json 쪽 메뉴). 종류(머리말/꼬리말)·위치(양쪽/짝수 쪽/홀수 쪽)·마당을 고른다.
 * 마당을 고르면 쪽 메뉴의 머리말·꼬리말 ▸ 마당 항목과 같은 명령(page:apply-hf-template — 그 자리 내용을 마당으로 바꾼다),
 * '마당 없음'이면 지금 내용을 그대로 두고 (없으면 빈 것을 만들어) 편집한다(page.ts openHeaderFooterAt).
 * 한/글 창의 칸 구성·기본값은 실측하지 않았다(미확인) — 쪽 메뉴에 이미 있는 선택지만 모았다.
 */
import { ModalDialog } from './dialog';

/** 마당 번호(엔진 applyHfTemplate templateId)와 이름 — index.html 쪽 > 머리말 ▸ 양쪽 ▸ 마당 차례와 같다 */
export const HF_TEMPLATES: ReadonlyArray<{ id: number; label: string }> = [
  { id: 1, label: '왼쪽 쪽 번호' },
  { id: 2, label: '가운데 쪽 번호' },
  { id: 3, label: '오른쪽 쪽 번호' },
  { id: 4, label: '쪽 번호 + 파일 이름' },
  { id: 5, label: '파일 이름 + 쪽 번호' },
  { id: 6, label: '왼쪽 쪽 번호(굵게)' },
  { id: 7, label: '가운데 쪽 번호(굵게)' },
  { id: 8, label: '오른쪽 쪽 번호(굵게)' },
  { id: 9, label: '쪽 번호 + 파일 이름(굵게)' },
  { id: 10, label: '파일 이름 + 쪽 번호(굵게)' },
];

/** 위치 → 엔진 applyTo(0 양쪽 · 1 짝수 쪽 · 2 홀수 쪽 — index.html data-apply-to 와 같다) */
export const HF_PLACES: ReadonlyArray<{ applyTo: number; label: string }> = [
  { applyTo: 0, label: '양쪽' },
  { applyTo: 1, label: '짝수 쪽' },
  { applyTo: 2, label: '홀수 쪽' },
];

export interface HeaderFooterChoice {
  isHeader: boolean;
  applyTo: number;
  /** null = 마당 없음(지금 내용 그대로 편집), 0 = 빈 머리말/꼬리말 마당, 1~10 = 쪽 번호 마당 */
  templateId: number | null;
}

export class HeaderFooterDialog extends ModalDialog {
  private kind: HTMLSelectElement | null = null;
  private place: HTMLSelectElement | null = null;
  private template: HTMLSelectElement | null = null;

  constructor(private readonly onChoose: (choice: HeaderFooterChoice) => void) {
    super('머리말/꼬리말', 320);
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.className = 'hf-dialog';
    body.style.cssText = 'padding:14px 16px;display:grid;grid-template-columns:auto 1fr;gap:8px 10px;align-items:center;';
    const row = (label: string, options: Array<[string, string]>, testId: string): HTMLSelectElement => {
      const l = document.createElement('label');
      l.textContent = label;
      const s = document.createElement('select');
      s.dataset.testid = testId;
      s.style.padding = '3px 6px';
      for (const [value, text] of options) {
        const o = document.createElement('option');
        o.value = value;
        o.textContent = text;
        s.appendChild(o);
      }
      l.htmlFor = s.id = `hf-dialog-${testId}`;
      body.append(l, s);
      return s;
    };
    this.kind = row('종류', [['header', '머리말'], ['footer', '꼬리말']], 'kind');
    this.place = row('위치', HF_PLACES.map((p) => [String(p.applyTo), p.label]), 'place');
    this.template = row('마당', [['none', '없음(지금 내용 편집)'], ['0', '빈 머리말/꼬리말'],
      ...HF_TEMPLATES.map((t): [string, string] => [String(t.id), t.label])], 'template');
    const note = document.createElement('div');
    note.style.cssText = 'grid-column:1 / -1;font-size:12px;color:#666;';
    note.textContent = '마당을 고르면 그 자리의 머리말/꼬리말 내용을 마당으로 바꿉니다.';
    body.appendChild(note);
    return body;
  }

  protected onConfirm(): boolean {
    const t = this.template?.value ?? 'none';
    const choice: HeaderFooterChoice = {
      isHeader: (this.kind?.value ?? 'header') === 'header',
      applyTo: Number(this.place?.value ?? 0) || 0,
      templateId: t === 'none' ? null : Number(t),
    };
    // 창이 닫혀 포커스를 돌려준 뒤에 편집 모드로 들어간다(머리말 편집 캐럿이 창 닫기에 포커스를 빼앗기지 않게)
    setTimeout(() => this.onChoose(choice), 0);
    return true;
  }
}
