import { ModalDialog } from './dialog';
import type { WasmBridge } from '@/core/wasm-bridge';
import type { SectionDef } from '@/core/types';
import type { EventBus } from '@/core/event-bus';
import type { CommandServices } from '@/command/types';
import { applyCommandThroughRouter, applyThroughRouter } from './dialog-apply';
import { SetSectionPropsAllCommand, SetSectionPropsCommand } from '@/engine/command';
import { ptToTabUnits, tabUnitsToPt } from '@/core/tab-units';

import { t as i18nText } from '../i18n/index.ts';
const HWPUNIT_PER_PT = 100; // 1pt = 100 HWPUNIT (HWP 내부 단위)

function hwpunitToPt(hu: number): number {
  return Math.round(hu / HWPUNIT_PER_PT * 10) / 10;
}

function ptToHwpunit(pt: number): number {
  return Math.round(pt * HWPUNIT_PER_PT);
}

/** 레이블 최소 폭 (모든 행 정렬 통일) */
const LABEL_MIN_W = '110px';

/** 콤보+숫자입력 컨트롤 쌍 */
interface NumCombo {
  select: HTMLSelectElement;
  input: HTMLInputElement;
}

export class SectionSettingsDialog extends ModalDialog {
  private wasm: WasmBridge;
  private eventBus: EventBus;
  private sectionIdx: number;
  private sectionDef!: SectionDef;

  // 입력 필드
  private pageNumCombo!: NumCombo;
  private pictureNumCombo!: NumCombo;
  private tableNumCombo!: NumCombo;
  private equationNumCombo!: NumCombo;
  private hideHeaderCheck!: HTMLInputElement;
  // [hwpx-cowork] 2026-12-03 첫 쪽에만 감추기 다섯 칸을 따로(감사 D8 ② — 한/글 SecDef HideHeader·HideFooter·HideMasterPage·HideBorder·HideFill 이 따로다.
  // 종전 '머리말/꼬리말'·'테두리/배경' 두 칸이 두 값을 함께 써서 하나만 감춘 문서를 열고 [확인]하면 나머지도 감춰졌다)
  private hideFooterCheck!: HTMLInputElement;
  private hideFillCheck!: HTMLInputElement;
  private hideMasterPageCheck!: HTMLInputElement;
  private hideBorderCheck!: HTMLInputElement;
  private hideEmptyLineCheck!: HTMLInputElement;
  private columnSpacingInput!: HTMLInputElement;
  private defaultTabSpacingInput!: HTMLInputElement;
  private applyScopeSelect!: HTMLSelectElement;

  constructor(wasm: WasmBridge, eventBus: EventBus, sectionIdx: number, private services?: CommandServices) {
    super(i18nText('dialog.sectionSettings.ptToHwpunit.title'), 400);
    this.wasm = wasm;
    this.eventBus = eventBus;
    this.sectionIdx = sectionIdx;
  }

  show(): void {
    super.show();
    this.sectionDef = this.wasm.getSectionDef(this.sectionIdx);
    this.populateFields();
  }

  protected createBody(): HTMLElement {
    const body = document.createElement('div');

    // ── 시작 쪽 번호 ──
    const pageNumSection = this.createSection(i18nText('dialog.sectionSettings.createSection.label'));
    this.pageNumCombo = this.createPageNumCombo();
    pageNumSection.appendChild(this.labeledRow(i18nText('dialog.sectionSettings.labeledRow.label'), this.pageNumCombo));
    body.appendChild(pageNumSection);

    // ── 개체 시작 번호 ──
    const objNumSection = this.createSection(i18nText('dialog.sectionSettings.createSection.label.x7dec29'));
    this.pictureNumCombo = this.createObjNumCombo();
    this.tableNumCombo = this.createObjNumCombo();
    this.equationNumCombo = this.createObjNumCombo();
    objNumSection.appendChild(this.labeledRow(i18nText('dialog.sectionSettings.labeledRow.label.x7aecc2'), this.pictureNumCombo));
    objNumSection.appendChild(this.labeledRow(i18nText('dialog.sectionSettings.labeledRow.label.x0c22ba'), this.tableNumCombo));
    objNumSection.appendChild(this.labeledRow(i18nText('dialog.sectionSettings.labeledRow.label.x45784f'), this.equationNumCombo));
    body.appendChild(objNumSection);

    // ── 기타 ──
    const etcSection = this.createSection(i18nText('dialog.sectionSettings.createSection.label.x5babec'));

    this.hideHeaderCheck = document.createElement('input');
    this.hideHeaderCheck.type = 'checkbox';
    etcSection.appendChild(this.checkRow(this.hideHeaderCheck, '첫 쪽에만 머리말 감추기(H)'));

    this.hideFooterCheck = document.createElement('input');
    this.hideFooterCheck.type = 'checkbox';
    etcSection.appendChild(this.checkRow(this.hideFooterCheck, '첫 쪽에만 꼬리말 감추기(F)'));

    this.hideMasterPageCheck = document.createElement('input');
    this.hideMasterPageCheck.type = 'checkbox';
    etcSection.appendChild(this.checkRow(this.hideMasterPageCheck, i18nText('dialog.sectionSettings.checkRow.label.xec8286')));

    this.hideBorderCheck = document.createElement('input');
    this.hideBorderCheck.type = 'checkbox';
    etcSection.appendChild(this.checkRow(this.hideBorderCheck, '첫 쪽에만 테두리 감추기(E)'));

    this.hideFillCheck = document.createElement('input');
    this.hideFillCheck.type = 'checkbox';
    etcSection.appendChild(this.checkRow(this.hideFillCheck, '첫 쪽에만 배경 감추기(B)'));

    this.hideEmptyLineCheck = document.createElement('input');
    this.hideEmptyLineCheck.type = 'checkbox';
    etcSection.appendChild(this.checkRow(this.hideEmptyLineCheck, i18nText('dialog.sectionSettings.checkRow.label.xc7fefc')));

    this.columnSpacingInput = this.numberInput();
    etcSection.appendChild(this.labeledRowSimple(i18nText('dialog.sectionSettings.labeledRowSimple.label'), this.columnSpacingInput, 'pt'));

    this.defaultTabSpacingInput = this.numberInput();
    etcSection.appendChild(this.labeledRowSimple(i18nText('dialog.sectionSettings.labeledRowSimple.label.x8e1910'), this.defaultTabSpacingInput, 'pt'));

    body.appendChild(etcSection);

    // ── 적용 범위 ──
    const scopeSection = this.createSection(i18nText('dialog.sectionSettings.createSection.label.xb1824b'));
    this.applyScopeSelect = document.createElement('select');
    this.applyScopeSelect.className = 'dialog-select';
    this.applyScopeSelect.style.width = '160px';
    for (const [label, value] of [
      [i18nText('dialog.sectionSettings.createBody.label'), 'selection'],
      [i18nText('dialog.sectionSettings.createBody.label.xa4076c'), 'current'],
      [i18nText('dialog.sectionSettings.createBody.label.x7c2737'), 'all'],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      this.applyScopeSelect.appendChild(opt);
    }
    this.applyScopeSelect.value = 'current';
    scopeSection.appendChild(this.labeledRowSimple(i18nText('dialog.sectionSettings.labeledRowSimple.label.x50fdb4'), this.applyScopeSelect));
    body.appendChild(scopeSection);

    return body;
  }

  protected onConfirm(): boolean {
    const pageComboVal = this.pageNumCombo.select.value;
    // pageNumType: 0=이어서, 1=홀수, 2=짝수
    // pageNum: 사용자 선택 시 입력값, 그 외 0
    let pageNum = 0;
    let pageNumType = 0;
    if (pageComboVal === 'odd') {
      pageNumType = 1;
    } else if (pageComboVal === 'even') {
      pageNumType = 2;
    } else if (pageComboVal === 'custom') {
      pageNum = Math.max(1, parseInt(this.pageNumCombo.input.value) || 1);
    }

    const newDef: SectionDef = {
      pageNum,
      pageNumType,
      pictureNum: this.getNumComboValue(this.pictureNumCombo),
      tableNum: this.getNumComboValue(this.tableNumCombo),
      equationNum: this.getNumComboValue(this.equationNumCombo),
      // #2938: HTML min='0'은 .value를 자동 clamp하지 않으므로(#2845/#2847과 동일 패턴)
      // 직접 타이핑한 음수가 그대로 WASM으로 넘어가지 않도록 여기서 하한을 강제한다.
      columnSpacing: Math.max(0, ptToHwpunit(parseFloat(this.columnSpacingInput.value) || 0)),
      defaultTabSpacing: Math.max(0, ptToTabUnits(parseFloat(this.defaultTabSpacingInput.value) || 0)),
      hideHeader: this.hideHeaderCheck.checked,
      hideFooter: this.hideFooterCheck.checked,
      hideMasterPage: this.hideMasterPageCheck.checked,
      hideBorder: this.hideBorderCheck.checked,
      hideFill: this.hideFillCheck.checked,
      hideEmptyLine: this.hideEmptyLineCheck.checked,
    };

    const scope = this.applyScopeSelect.value;
    // [hwpx-cowork] 2026-12-03 '선택된 문자열'(한/글 SecDef ApplyTo 1 — 감사 D8 ①): 종전에는 현재 구역과 같게 처리했다.
    // 고른 범위를 구역 나누기(엔진 splitSection — 한/글 BreakSection 실측 규칙)로 떼어 그 구역(들)에만 적용한다. 끝부터 나눠
    // 앞 자리 번호가 밀리지 않게 하고, 구역 처음·끝에 닿은 쪽은 나누지 않는다. 되돌리기는 한 번(snapshot).
    if (scope === 'selection') {
      const sel = this.bodySelection();
      if (sel) {
        return applyThroughRouter({
          services: this.services,
          label: 'SectionSettingsDialog',
          operationType: 'sectionSettingsSelection',
          operation: () => this.applyToSelection(sel, newDef),
          fallback: () => { this.applyToSelection(sel, newDef); this.eventBus.emit('document-changed'); },
        });
      }
    }
    // 'current' 는 현재 구역. all=전 구역(전문서 효과).
    const apply = () => scope === 'all'
      ? this.wasm.setSectionDefAll(newDef)
      : this.wasm.setSectionDef(this.sectionIdx, newDef);
    // [구역 설정 이관 → #5769 Stage 4 역연산화] 현재 구역 적용은 속성쌍 커맨드로
    // 스냅샷 없이 되돌린다(raw 저널 포함 — SetSectionPropsCommand 참조).
    if (scope !== 'all') {
      // before 는 변경 전에 읽는다 — undo 가 이 값으로 되돌리고 raw 도 함께 복원한다.
      const before = this.wasm.getSectionDef(this.sectionIdx);
      return applyCommandThroughRouter({
        services: this.services,
        label: 'SectionSettingsDialog',
        command: (ih) => ({
          kind: 'command',
          command: new SetSectionPropsCommand(this.sectionIdx, before, newDef, ih.getCursorPosition()),
        }),
        fallback: () => { if (apply().ok) this.eventBus.emit('document-changed'); },
      });
    }
    // [#5769 후속2] 문서 전체(all)도 역연산화 — 구역별 before 를 변경 전에 읽어
    // 다구역 raw 저널 커맨드로 되돌린다(SetSectionPropsAllCommand 참조).
    const sections = Array.from({ length: this.wasm.getSectionCount() }, (_, idx) => ({
      idx,
      before: this.wasm.getSectionDef(idx),
    }));
    return applyCommandThroughRouter({
      services: this.services,
      label: 'SectionSettingsDialog',
      command: (ih) => ({
        kind: 'command',
        command: new SetSectionPropsAllCommand(sections, newDef, ih.getCursorPosition()),
      }),
      fallback: () => { if (apply().ok) this.eventBus.emit('document-changed'); },
    });
  }

  /** [hwpx-cowork] 2026-12-03 본문의 블록(칸·머리말·각주 밖, 비어 있지 않음)이면 그 범위 */
  private bodySelection(): { start: { sectionIndex: number; paragraphIndex: number; charOffset: number }; end: { sectionIndex: number; paragraphIndex: number; charOffset: number } } | null {
    try {
      const ih = this.services?.getInputHandler();
      const cursor = (ih as any)?.cursor;
      if (!ih || cursor?.isInHeaderFooter?.() || cursor?.isInFootnote?.()) return null;
      const sel = ih.getSelection();
      if (!sel || sel.start.parentParaIndex !== undefined || sel.end.parentParaIndex !== undefined) return null;
      const a = sel.start, b = sel.end;
      if (a.sectionIndex === b.sectionIndex && a.paragraphIndex === b.paragraphIndex && a.charOffset === b.charOffset) return null;
      return {
        start: { sectionIndex: a.sectionIndex, paragraphIndex: a.paragraphIndex, charOffset: a.charOffset },
        end: { sectionIndex: b.sectionIndex, paragraphIndex: b.paragraphIndex, charOffset: b.charOffset },
      };
    } catch { return null; }
  }

  /** [hwpx-cowork] 2026-12-03 고른 범위를 새 구역으로 떼어 그 구역들에 newDef 를 쓴다 — 돌려주는 자리는 그 범위의 처음 */
  private applyToSelection(
    sel: NonNullable<ReturnType<SectionSettingsDialog['bodySelection']>>,
    newDef: SectionDef,
  ): { sectionIndex: number; paragraphIndex: number; charOffset: number } {
    const { start, end } = sel;
    const lastPara = this.wasm.getParagraphCount(end.sectionIndex) - 1;
    const atSectionEnd = end.paragraphIndex >= lastPara && end.charOffset >= this.wasm.getParagraphLength(end.sectionIndex, lastPara);
    if (!atSectionEnd) this.wasm.splitSection(end.sectionIndex, end.paragraphIndex, end.charOffset);
    const atSectionStart = start.paragraphIndex === 0 && start.charOffset === 0;
    let first = start.sectionIndex;
    if (!atSectionStart) {
      const r = this.wasm.splitSection(start.sectionIndex, start.paragraphIndex, start.charOffset);
      first = r.section;
    }
    const last = first + (end.sectionIndex - start.sectionIndex);
    for (let s = first; s <= last; s++) this.wasm.setSectionDef(s, newDef);
    return { sectionIndex: first, paragraphIndex: 0, charOffset: 0 };
  }

  private populateFields(): void {
    const sd = this.sectionDef;
    // 시작 쪽 번호: pageNum > 0 → 사용자, pageNumType 1=홀수, 2=짝수, 0=이어서
    if (sd.pageNum > 0) {
      this.pageNumCombo.select.value = 'custom';
      this.pageNumCombo.input.value = String(sd.pageNum);
      this.pageNumCombo.input.style.display = '';
    } else if (sd.pageNumType === 1) {
      this.pageNumCombo.select.value = 'odd';
      this.pageNumCombo.input.style.display = 'none';
    } else if (sd.pageNumType === 2) {
      this.pageNumCombo.select.value = 'even';
      this.pageNumCombo.input.style.display = 'none';
    } else {
      this.pageNumCombo.select.value = 'continue';
      this.pageNumCombo.input.style.display = 'none';
    }
    this.setNumComboValue(this.pictureNumCombo, sd.pictureNum);
    this.setNumComboValue(this.tableNumCombo, sd.tableNum);
    this.setNumComboValue(this.equationNumCombo, sd.equationNum);
    this.hideHeaderCheck.checked = sd.hideHeader;
    this.hideFooterCheck.checked = sd.hideFooter;
    this.hideMasterPageCheck.checked = sd.hideMasterPage;
    this.hideBorderCheck.checked = sd.hideBorder;
    this.hideFillCheck.checked = sd.hideFill;
    // [hwpx-cowork] 2026-12-03 '선택된 문자열'은 본문 블록이 있을 때만(감사 D8 ①)
    const selOpt = this.applyScopeSelect.querySelector('option[value="selection"]') as HTMLOptionElement | null;
    if (selOpt) selOpt.disabled = !this.bodySelection();
    this.hideEmptyLineCheck.checked = sd.hideEmptyLine;
    this.columnSpacingInput.value = hwpunitToPt(sd.columnSpacing).toFixed(1);
    this.defaultTabSpacingInput.value = tabUnitsToPt(sd.defaultTabSpacing).toFixed(1);
  }

  /** NumCombo에서 값 읽기: 이어서→0, 사용자→입력값 */
  private getNumComboValue(combo: NumCombo): number {
    if (combo.select.value === 'custom') {
      return Math.max(1, parseInt(combo.input.value) || 1);
    }
    return 0; // 이어서
  }

  /** NumCombo에 값 설정: 0→이어서, >0→사용자+숫자 */
  private setNumComboValue(combo: NumCombo, value: number): void {
    if (value === 0) {
      combo.select.value = 'continue';
      combo.input.value = '1';
      combo.input.style.display = 'none';
    } else {
      combo.select.value = 'custom';
      combo.input.value = String(value);
      combo.input.style.display = '';
    }
  }

  // ─── DOM 헬퍼 ─────────────────────────────

  private createSection(title: string): HTMLDivElement {
    const sec = document.createElement('div');
    sec.className = 'dialog-section';
    const t = document.createElement('div');
    t.className = 'dialog-section-title';
    t.textContent = title;
    sec.appendChild(t);
    return sec;
  }

  /** 레이블 + NumCombo를 한 행으로 조합 */
  private labeledRow(labelText: string, combo: NumCombo): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'dialog-row';

    const lbl = document.createElement('span');
    lbl.className = 'dialog-label';
    lbl.style.minWidth = LABEL_MIN_W;
    lbl.textContent = labelText;
    row.appendChild(lbl);
    row.appendChild(combo.select);
    row.appendChild(combo.input);

    return row;
  }

  /** 레이블 + 단일 컨트롤 + 단위 텍스트를 한 행으로 조합 */
  private labeledRowSimple(labelText: string, control: HTMLElement, unitText?: string): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'dialog-row';

    const lbl = document.createElement('span');
    lbl.className = 'dialog-label';
    lbl.style.minWidth = LABEL_MIN_W;
    lbl.textContent = labelText;
    row.appendChild(lbl);
    row.appendChild(control);

    if (unitText) {
      const u = document.createElement('span');
      u.className = 'dialog-unit';
      u.textContent = unitText;
      row.appendChild(u);
    }
    return row;
  }

  /** 체크박스 + 텍스트를 한 행으로 조합 */
  private checkRow(checkbox: HTMLInputElement, text: string): HTMLDivElement {
    const row = document.createElement('div');
    row.className = 'dialog-row';

    const lbl = document.createElement('label');
    lbl.className = 'dialog-checkbox';
    lbl.style.cursor = 'pointer';

    checkbox.style.margin = '0';
    lbl.appendChild(checkbox);

    const span = document.createElement('span');
    span.textContent = text;
    lbl.appendChild(span);

    row.appendChild(lbl);
    return row;
  }

  private numberInput(): HTMLInputElement {
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.className = 'dialog-input';
    inp.style.width = '72px';
    inp.step = '0.1';
    inp.min = '0';
    return inp;
  }

  /** 시작 쪽 번호용 콤보: 이어서 / 홀수 / 짝수 / 사용자 + 숫자 입력 */
  private createPageNumCombo(): NumCombo {
    const sel = document.createElement('select');
    sel.className = 'dialog-select';
    sel.style.width = '80px';
    for (const [label, value] of [
      [i18nText('dialog.sectionSettings.createPageNumCombo.label'), 'continue'],
      [i18nText('dialog.sectionSettings.createPageNumCombo.label.xb4edee'), 'odd'],
      [i18nText('dialog.sectionSettings.createPageNumCombo.label.x86e8dd'), 'even'],
      [i18nText('dialog.sectionSettings.createPageNumCombo.label.x2f0255'), 'custom'],
    ] as const) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      sel.appendChild(opt);
    }

    const inp = document.createElement('input');
    inp.type = 'number';
    inp.className = 'dialog-input';
    inp.style.width = '60px';
    inp.min = '1';
    inp.step = '1';
    inp.value = '1';
    inp.style.display = 'none';

    sel.addEventListener('change', () => {
      inp.style.display = sel.value === 'custom' ? '' : 'none';
    });

    return { select: sel, input: inp };
  }

  /** 개체 시작 번호용 콤보: 이어서 / 사용자 + 숫자 입력 */
  private createObjNumCombo(): NumCombo {
    const sel = document.createElement('select');
    sel.className = 'dialog-select';
    sel.style.width = '80px';
    for (const [label, value] of [[i18nText('dialog.sectionSettings.createObjNumCombo.label'), 'continue'], [i18nText('dialog.sectionSettings.createObjNumCombo.label.x2f0255'), 'custom']] as const) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      sel.appendChild(opt);
    }

    const inp = document.createElement('input');
    inp.type = 'number';
    inp.className = 'dialog-input';
    inp.style.width = '60px';
    inp.min = '1';
    inp.step = '1';
    inp.value = '1';
    inp.style.display = 'none';

    sel.addEventListener('change', () => {
      inp.style.display = sel.value === 'custom' ? '' : 'none';
    });

    return { select: sel, input: inp };
  }
}
