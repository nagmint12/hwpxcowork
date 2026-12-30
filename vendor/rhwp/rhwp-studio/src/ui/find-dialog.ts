import { toCaretRange } from '../engine/caret-offset';
import type { CommandServices } from '@/command/types';
import type { SearchResult, ReplaceResult, ReplaceAllResult, DocumentPosition } from '@/core/types';

import { t } from '../i18n/index.ts';
// [hwpx-cowork] 한/글 2022 찾기 옵션(온전한 낱말·여러 단어·띄어쓰기 무시·아무개 문자·자소)·찾을 방향
import { FIND_OPTION_LABELS, FIND_OPTION_TITLES, findOptionsJson, wrapDecision, type FindDirection, type FindOptionValues } from './h2022-edit-convert';
import { hasApi, replaceAllEx, searchTextEx } from './h2022-edit-engine';
// [hwpx-cowork] 2026-12-03 찾기·바꾸기 같은 범위·칸 캐럿에서 이어 찾기(감사 D5)
import { findAtFromCaret, findAtOfHit, hasEditorFind, replaceAllTextEx, replaceSearchHitEx, searchTextFromEx, type FindAt } from './h2022-edit-engine';
export type FindMode = 'find' | 'replace';

/**
 * [#3865] 검색 히트로 커서를 옮기고 매치를 선택 표시한다.
 *
 * 찾기 대화상자와 대화상자 없는 "찾기 다음"(F3) 이 **같은 이동 규칙을 써야** 한다.
 * 한쪽만 셀을 다루면 같은 문서에서 Ctrl+F 는 표 안을 찾는데 F3 는 못 찾는 상태가 된다.
 *
 * 표 셀 매치는 `cellContext` 가 셀 안 문단을 지목한다. 이때 `paragraphIndex` 는 표가
 * 놓인 바깥 문단이고, 실제 캐럿 위치는 `cellIndex` 계열 필드가 정한다.
 */
export function navigateToSearchHit(ih: ReturnType<CommandServices['getInputHandler']>, hit: SearchResult): void {
  if (!ih || !hit.found) return;
  // [hwpx-cowork] 2026-12-30 찾은 자리는 글자 번호다 — 개체가 든 문단에서 표시가 한 글자 앞에 섰다.
  const wasm = (ih as any).wasm as import('@/core/wasm-bridge').WasmBridge;
  const caretRange = (pos: DocumentPosition) => toCaretRange(wasm, pos, hit.charOffset!, hit.charOffset! + hit.length!);

  const cell = hit.cellContext;
  // [hwpx-cowork] 2026-12-03 글상자·중첩 표 칸 매치(감사 D5) — cellPath 로 캐럿을 그 칸·글상자 문단에 둔다.
  // 위치 꼴은 엔진 hitTest 와 같다: 평면 필드 = 가장 바깥 단, cellPath = 전체 경로, paragraphIndex = 가장 안쪽 문단.
  const path = hit.cellPath;
  const boxes = (hit as SearchResult & { cellPathBoxes?: boolean[] }).cellPathBoxes ?? [];
  if (path?.length && (path.length > 1 || boxes.some(Boolean))) {
    const outer = path[0];
    const inner = path[path.length - 1];
    const pathPos: DocumentPosition = {
      sectionIndex: hit.sec!,
      paragraphIndex: inner.cellParaIndex,
      charOffset: hit.charOffset!,
      parentParaIndex: hit.para!,
      controlIndex: outer.controlIndex,
      cellIndex: outer.cellIndex,
      cellParaIndex: outer.cellParaIndex,
      cellPath: path.map((e) => ({ ...e })),
      ...(boxes.some(Boolean) ? { isTextBox: true } : {}),
    };
    const found = caretRange(pathPos);
    pathPos.charOffset = found.start;
    const cur = (ih as any).cursor;
    cur?.clearSelection();
    cur?.moveTo(pathPos);
    if (cur) {
      cur.setAnchor();
      cur.moveTo({ ...pathPos, charOffset: found.end });
    }
    (ih as any).updateCaret?.();
    return;
  }
  const startPos = cell
    ? {
        sectionIndex: hit.sec!,
        paragraphIndex: cell.parentPara,
        charOffset: hit.charOffset!,
        parentParaIndex: cell.parentPara,
        controlIndex: cell.ctrlIdx,
        cellIndex: cell.cellIdx,
        cellParaIndex: cell.cellPara,
      }
    : {
        sectionIndex: hit.sec!,
        paragraphIndex: hit.para!,
        charOffset: hit.charOffset!,
      };
  const found = caretRange(startPos);
  startPos.charOffset = found.start;
  const endPos = { ...startPos, charOffset: found.end };

  // 선택 영역으로 하이라이트: anchor → start, cursor → end
  const cursor = (ih as any).cursor;
  if (cell) {
    // moveCursorTo 의 사전 검증은 본문 좌표만 본다(getCursorRect). 셀 위치를 넘기면
    // 바깥 문단을 검사해 엉뚱하게 거절될 수 있으므로, 셀 매치는 커서를 직접 옮긴다 —
    // rhwpDev.goto 가 이미 쓰는 경로다.
    cursor?.clearSelection();
    cursor?.moveTo(startPos);
  } else {
    ih.moveCursorTo(startPos);
  }
  if (cursor) {
    cursor.setAnchor();
    cursor.moveTo(endPos);
  }
  // 캐럿 갱신 + 스크롤
  (ih as any).updateCaret?.();
}

/**
 * 찾기/찾아바꾸기 모달리스 대화상자
 *
 * ModalDialog와 달리 편집 영역 조작이 가능하도록 overlay를 사용하지 않는다.
 */
export class FindDialog {
  static lastQuery = '';
  static lastCaseSensitive = false;
  /** [hwpx-cowork] 한/글 2022 찾기 옵션(대소문자 구별 말고)·찾을 방향 */
  static lastOptions: Partial<FindOptionValues> = {};
  static lastDirection: FindDirection = 'all';

  private optionChecks: Partial<Record<keyof FindOptionValues, HTMLInputElement>> = {};
  private directionSelect: HTMLSelectElement | null = null;
  /** 한 방향 찾기가 문서 끝(처음)에 닿아 '계속할까' 를 알린 상태 — 같은 찾기를 한 번 더 누르면 돈다 */
  private wrapAsked: string | null = null;

  private _open = false;
  private mode: FindMode;
  private services: CommandServices;

  private wrap!: HTMLDivElement;
  private queryInput!: HTMLInputElement;
  private replaceInput!: HTMLInputElement;
  private caseSensitiveCheck!: HTMLInputElement;
  private replaceRow!: HTMLDivElement;
  private replaceButtonRow!: HTMLDivElement;
  private matchCountLabel!: HTMLSpanElement;
  private statusLabel!: HTMLSpanElement;
  private titleLabel!: HTMLSpanElement;
  private keyCaptureHandler: ((e: KeyboardEvent) => void) | null = null;

  /** 현재 검색 결과 (바꾸기 시 위치 참조용) */
  private currentHit: SearchResult | null = null;
  private searchedQuery: string | null = null;
  private queryComposing = false;
  private pendingSearchDirection: boolean | null = null;

  /** [Task #2339] history-jumped 구독 해제 핸들 (열려 있는 동안만 구독). */
  private historyJumpOff: (() => void) | null = null;
  private documentMutationOff: (() => void) | null = null;

  constructor(services: CommandServices, mode: FindMode) {
    this.services = services;
    this.mode = mode;
  }

  isOpen(): boolean { return this._open; }

  show(): void {
    if (this._open) { this.focusInput(); return; }
    this._open = true;
    this.build();
    document.body.appendChild(this.wrap);
    this.queryInput.value = FindDialog.lastQuery;
    this.caseSensitiveCheck.checked = FindDialog.lastCaseSensitive;
    this.applyMode();
    this.installKeyCaptureHandler();
    // [Task #2339] undo/redo 로 문서가 되돌려지면 currentHit(sec/para/charOffset)이 stale 이
    // 되어 바꾸기가 엉뚱한 위치를 치환한다 → history-jumped 구독으로 무효화(열려 있는 동안만).
    this.historyJumpOff = this.services.eventBus.on('history-jumped', () => {
      this.currentHit = null;
      this.clearMatchCount();
      this.statusLabel.textContent = '';
      // undo/redo는 afterEdit의 document-mutated에서 count를 한 번 갱신한다.
    });
    this.documentMutationOff = this.services.eventBus.on('document-mutated', () => {
      this.currentHit = null;
      this.statusLabel.textContent = '';
      this.refreshMatchCount();
    });
    this.focusInput();
  }

  hide(): void {
    this._open = false;
    this.queryComposing = false;
    this.pendingSearchDirection = null;
    this.searchedQuery = null;
    this.currentHit = null;
    this.removeKeyCaptureHandler();
    this.historyJumpOff?.();
    this.historyJumpOff = null;
    this.documentMutationOff?.();
    this.documentMutationOff = null;
    this.wrap?.remove();
  }

  focusInput(): void {
    this.queryInput?.focus();
    this.queryInput?.select();
  }

  switchMode(mode: FindMode): void {
    this.mode = mode;
    this.applyMode();
  }

  findNext(): void {
    this.doSearch(true);
  }

  findPrev(): void {
    this.doSearch(false);
  }

  // ── 내부 구현 ──

  private build(): void {
    this.wrap = document.createElement('div');
    this.wrap.className = 'find-dialog';

    // 타이틀 바
    const titleBar = document.createElement('div');
    titleBar.className = 'find-dialog-title';
    this.titleLabel = document.createElement('span');
    titleBar.appendChild(this.titleLabel);
    const closeBtn = document.createElement('button');
    closeBtn.className = 'dialog-close';
    closeBtn.textContent = '\u00D7';
    closeBtn.addEventListener('click', () => this.hide());
    titleBar.appendChild(closeBtn);
    this.wrap.appendChild(titleBar);

    // 본문
    const body = document.createElement('div');
    body.className = 'find-dialog-body';

    // 찾기 행
    const findRow = document.createElement('div');
    findRow.className = 'find-dialog-row';
    const findLabel = document.createElement('label');
    findLabel.textContent = t('dialog.find.findLabel.text');
    findLabel.className = 'find-dialog-label';
    this.queryInput = document.createElement('input');
    this.queryInput.type = 'text';
    this.queryInput.className = 'find-dialog-input';
    this.queryInput.addEventListener('keydown', (e) => e.stopPropagation());
    this.queryInput.addEventListener('keyup', (e) => e.stopPropagation());
    this.queryInput.addEventListener('keypress', (e) => e.stopPropagation());
    this.queryInput.addEventListener('input', () => {
      // IME 종료의 늦은 input이 같은 문자열의 검색 결과를 지우지 않도록 한다.
      if (this.queryInput.value === this.searchedQuery) return;
      this.currentHit = null;
      this.searchedQuery = null;
      this.clearMatchCount();
      this.statusLabel.textContent = '';
    });
    this.queryInput.addEventListener('compositionstart', () => {
      this.queryComposing = true;
    });
    this.queryInput.addEventListener('compositionend', () => {
      this.queryComposing = false;
      const forward = this.pendingSearchDirection;
      this.pendingSearchDirection = null;
      if (forward === null) return;
      const input = this.queryInput;
      setTimeout(() => {
        if (this._open && this.queryInput === input) this.doSearch(forward);
      }, 0);
    });
    findRow.appendChild(findLabel);
    findRow.appendChild(this.queryInput);
    body.appendChild(findRow);

    // 바꾸기 행
    this.replaceRow = document.createElement('div');
    this.replaceRow.className = 'find-dialog-row';
    const replaceLabel = document.createElement('label');
    replaceLabel.textContent = t('dialog.find.replaceLabel.text');
    replaceLabel.className = 'find-dialog-label';
    this.replaceInput = document.createElement('input');
    this.replaceInput.type = 'text';
    this.replaceInput.className = 'find-dialog-input';
    this.replaceInput.addEventListener('keydown', (e) => e.stopPropagation());
    this.replaceInput.addEventListener('keyup', (e) => e.stopPropagation());
    this.replaceInput.addEventListener('keypress', (e) => e.stopPropagation());
    this.replaceRow.appendChild(replaceLabel);
    this.replaceRow.appendChild(this.replaceInput);
    body.appendChild(this.replaceRow);

    // 옵션 행
    const optRow = document.createElement('div');
    optRow.className = 'find-dialog-row';
    this.caseSensitiveCheck = document.createElement('input');
    this.caseSensitiveCheck.type = 'checkbox';
    this.caseSensitiveCheck.id = 'find-case-sensitive';
    this.caseSensitiveCheck.addEventListener('change', () => {
      this.currentHit = null;
      this.searchedQuery = null;
      this.clearMatchCount();
      this.statusLabel.textContent = '';
    });
    const caseLabel = document.createElement('label');
    caseLabel.htmlFor = 'find-case-sensitive';
    caseLabel.textContent = t('dialog.find.caseLabel.text');
    optRow.appendChild(this.caseSensitiveCheck);
    optRow.appendChild(caseLabel);
    // [hwpx-cowork] 한/글 2022 찾기 옵션 — 엔진에 searchTextEx 가 있을 때만
    const extraRow = this.buildH2022Options();

    this.matchCountLabel = document.createElement('span');
    this.matchCountLabel.className = 'find-dialog-match-count';
    this.matchCountLabel.hidden = true;
    optRow.appendChild(this.matchCountLabel);

    this.statusLabel = document.createElement('span');
    this.statusLabel.className = 'find-dialog-status';
    this.statusLabel.setAttribute('role', 'status');
    body.appendChild(optRow);
    if (extraRow) body.appendChild(extraRow);
    // [hwpx-cowork] 2026-12-03 서식 찾기(찾을 글자 모양) — 새 엔진(searchTextFromEx)일 때만
    const formatRow = this.buildFormatFind();
    if (formatRow) body.appendChild(formatRow);
    const statusRow = document.createElement('div');
    statusRow.className = 'find-dialog-status-row';
    statusRow.appendChild(this.statusLabel);
    body.appendChild(statusRow);

    this.wrap.appendChild(body);

    // 버튼 행
    const btnRow = document.createElement('div');
    btnRow.className = 'find-dialog-buttons';

    const prevBtn = this.createSearchButton(t('dialog.find.previous'), false);
    const nextBtn = this.createSearchButton(t('dialog.find.next'), true);
    prevBtn.title = t('dialog.find.createButton.label');
    nextBtn.title = t('dialog.find.createButton.label.xa65469');
    prevBtn.setAttribute('aria-label', prevBtn.title);
    nextBtn.setAttribute('aria-label', nextBtn.title);
    btnRow.appendChild(prevBtn);
    btnRow.appendChild(nextBtn);
    this.wrap.appendChild(btnRow);

    // 바꾸기 버튼 행
    this.replaceButtonRow = document.createElement('div');
    this.replaceButtonRow.className = 'find-dialog-buttons';
    const replaceBtn = this.createButton(t('dialog.find.createButton.label.x51f3cf'), () => this.doReplace());
    const replaceAllBtn = this.createButton(t('dialog.find.createButton.label.x8e3a35'), () => this.doReplaceAll());
    this.replaceButtonRow.appendChild(replaceBtn);
    this.replaceButtonRow.appendChild(replaceAllBtn);
    this.wrap.appendChild(this.replaceButtonRow);

    // 드래그 이동
    this.makeDraggable(titleBar);
  }

  /** [hwpx-cowork] 한/글 2022 찾기 옵션 칸과 찾을 방향(아래쪽·위쪽·문서 전체) */
  private buildH2022Options(): HTMLDivElement | null {
    if (!hasApi(this.services.wasm, 'searchTextEx')) return null;
    const row = document.createElement('div');
    row.className = 'find-dialog-row';
    row.style.flexWrap = 'wrap';
    row.style.gap = '4px 10px';
    const reset = () => { this.currentHit = null; this.searchedQuery = null; this.wrapAsked = null; this.clearMatchCount(); this.statusLabel.textContent = ''; };
    for (const key of ['wholeWord', 'severalWords', 'ignoreSpace', 'wildcard', 'jaso'] as const) {
      const label = document.createElement('label');
      label.style.display = 'inline-flex';
      label.style.alignItems = 'center';
      label.style.gap = '3px';
      label.title = FIND_OPTION_TITLES[key];
      const c = document.createElement('input');
      c.type = 'checkbox';
      c.checked = !!FindDialog.lastOptions[key];
      c.addEventListener('change', reset);
      this.optionChecks[key] = c;
      label.append(c, document.createTextNode(FIND_OPTION_LABELS[key]));
      row.appendChild(label);
    }
    const dir = document.createElement('select');
    for (const [v, text] of [['down', '아래쪽'], ['up', '위쪽'], ['all', '문서 전체']] as const) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = text;
      dir.appendChild(o);
    }
    dir.value = FindDialog.lastDirection;
    dir.title = '찾을 방향 — 아래쪽·위쪽은 문서 끝(처음)에 닿으면 알리고, 한 번 더 누르면 처음(끝)부터 계속 찾습니다';
    dir.addEventListener('change', () => { this.wrapAsked = null; });
    dir.addEventListener('keydown', (e) => e.stopPropagation());
    this.directionSelect = dir;
    const dl = document.createElement('label');
    dl.style.display = 'inline-flex';
    dl.style.alignItems = 'center';
    dl.style.gap = '3px';
    dl.append(document.createTextNode('찾을 방향'), dir);
    row.appendChild(dl);
    return row;
  }

  /** [hwpx-cowork] 지금 고른 찾기 옵션(대소문자 구별 포함) — 기억도 한다 */
  private currentOptions(): Partial<FindOptionValues> {
    const o: Partial<FindOptionValues> = { matchCase: this.caseSensitiveCheck.checked };
    for (const [k, c] of Object.entries(this.optionChecks)) o[k as keyof FindOptionValues] = !!c?.checked;
    const rest = { ...o };
    delete rest.matchCase;
    FindDialog.lastOptions = rest;
    if (this.directionSelect) FindDialog.lastDirection = this.directionSelect.value as FindDirection;
    return o;
  }

  /**
   * [hwpx-cowork] 2026-12-03 찾기 — 엔진에 편집기 찾기 API(searchTextFromEx)가 있으면 캐럿 경로(칸·글상자·중첩 칸)에서
   * 찾기·바꾸기와 같은 범위로 찾는다(감사 D5). 없으면 종전 searchTextEx → searchText.
   */
  private search(query: string, at: FindAt, forward: boolean): SearchResult {
    const o = this.currentOptions();
    const json = this.optionsJson(o);
    if (hasEditorFind(this.services.wasm)) {
      const hit = searchTextFromEx(this.services.wasm, query, at, forward, json);
      if (hit) return hit;
    }
    const ex = searchTextEx(this.services.wasm, query, at.sec, at.para, at.charOffset, forward, json, true);
    return ex ?? this.services.wasm.searchText(query, at.sec, at.para, at.charOffset, forward, this.caseSensitiveCheck.checked, true);
  }

  /** [hwpx-cowork] 2026-12-03 엔진에 넘길 찾기 옵션 JSON(서식 찾기 조건 포함) */
  private optionsJson(o: Partial<FindOptionValues>): string {
    const base = JSON.parse(findOptionsJson(o)) as Record<string, unknown>;
    const format = this.formatCondition();
    if (format) base.format = format;
    return JSON.stringify(base);
  }

  /** [hwpx-cowork] 2026-12-03 서식 찾기 조건 — 고른 칸이 없으면 null */
  private formatCondition(): Record<string, unknown> | null {
    const f = this.formatInputs;
    if (!f || !f.enabled.checked) return null;
    const out: Record<string, unknown> = {};
    for (const [key, sel] of Object.entries(f.tri)) if (sel.value !== '') out[key] = sel.value === '1';
    const font = f.font.value.trim();
    if (font) out.fontName = font;
    const size = parseFloat(f.size.value);
    if (Number.isFinite(size) && size > 0) out.sizePt = size;
    if (f.useColor.checked) out.color = f.color.value;
    return Object.keys(out).length ? out : null;
  }

  /** [hwpx-cowork] 2026-12-03 서식 찾기 칸들(진하게·기울임·밑줄·취소선 = 상관없음/예/아니요, 글꼴·크기·글자 색) */
  private formatInputs: {
    enabled: HTMLInputElement; tri: Record<'bold' | 'italic' | 'underline' | 'strike', HTMLSelectElement>;
    font: HTMLInputElement; size: HTMLInputElement; useColor: HTMLInputElement; color: HTMLInputElement;
  } | null = null;

  /**
   * [hwpx-cowork] 2026-12-03 한/글 찾기 창의 [서식 찾기] → 찾을 글자 모양(감사 '없음' 하위 옵션 — 필요도 중). 찾을 말이 비면
   * 그 모양인 글을 찾는다. 찾기·바꾸기·모두 바꾸기가 같은 조건(엔진 FindOptions.format). 스타일·문단 모양 찾기는 아직 없다.
   */
  private buildFormatFind(): HTMLDivElement | null {
    if (!hasEditorFind(this.services.wasm)) return null;
    const box = document.createElement('div');
    box.className = 'find-dialog-row';
    box.style.cssText = 'flex-wrap:wrap;gap:4px 8px;';
    const reset = () => { this.currentHit = null; this.searchedQuery = null; this.wrapAsked = null; this.clearMatchCount(); };
    const stop = (el: HTMLElement) => { el.addEventListener('keydown', (e) => e.stopPropagation()); el.addEventListener('change', reset); el.addEventListener('input', reset); };
    const enabled = document.createElement('input');
    enabled.type = 'checkbox';
    stop(enabled);
    const enabledLabel = document.createElement('label');
    enabledLabel.style.cssText = 'display:inline-flex;align-items:center;gap:3px;';
    enabledLabel.append(enabled, document.createTextNode('서식 찾기'));
    const fields = document.createElement('span');
    fields.style.cssText = 'display:none;flex-wrap:wrap;gap:4px 8px;align-items:center;';
    enabled.addEventListener('change', () => { fields.style.display = enabled.checked ? 'inline-flex' : 'none'; });
    const tri = {} as Record<'bold' | 'italic' | 'underline' | 'strike', HTMLSelectElement>;
    for (const [key, label] of [['bold', '진하게'], ['italic', '기울임'], ['underline', '밑줄'], ['strike', '취소선']] as const) {
      const sel = document.createElement('select');
      for (const [v, text] of [['', '상관없음'], ['1', '예'], ['0', '아니요']]) {
        const o = document.createElement('option');
        o.value = v; o.textContent = text; sel.appendChild(o);
      }
      stop(sel);
      tri[key] = sel;
      const l = document.createElement('label');
      l.style.cssText = 'display:inline-flex;align-items:center;gap:3px;';
      l.append(document.createTextNode(label), sel);
      fields.appendChild(l);
    }
    const font = document.createElement('input');
    font.type = 'text'; font.placeholder = '글꼴 이름'; font.style.width = '90px';
    stop(font);
    const size = document.createElement('input');
    size.type = 'number'; size.min = '1'; size.step = '0.1'; size.placeholder = 'pt'; size.style.width = '56px';
    stop(size);
    const useColor = document.createElement('input');
    useColor.type = 'checkbox';
    stop(useColor);
    const color = document.createElement('input');
    color.type = 'color'; color.value = '#000000';
    stop(color);
    const colorLabel = document.createElement('label');
    colorLabel.style.cssText = 'display:inline-flex;align-items:center;gap:3px;';
    colorLabel.append(useColor, document.createTextNode('글자 색'), color);
    fields.append(font, size, colorLabel);
    box.append(enabledLabel, fields);
    this.formatInputs = { enabled, tri, font, size, useColor, color };
    return box;
  }

  private createButton(text: string, handler: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.className = 'dialog-btn';
    btn.textContent = text;
    btn.addEventListener('click', handler);
    return btn;
  }

  private createSearchButton(text: string, forward: boolean): HTMLButtonElement {
    const btn = this.createButton(text, () => this.doSearch(forward));
    let handledImeRelease = false;
    btn.addEventListener('pointerdown', () => { handledImeRelease = false; });
    btn.addEventListener('mouseup', (e) => {
      // macOS IME가 down/click을 소비하면 detail=0인 up만 남고 입력창에 포커스가 유지된다.
      if (e.button !== 0 || e.detail !== 0 || document.activeElement !== this.queryInput) return;
      handledImeRelease = true;
      this.doSearch(forward);
    });
    btn.addEventListener('click', (e) => {
      const alreadyRequested = handledImeRelease
        && (e.detail > 0 || (e instanceof PointerEvent && e.pointerType !== ''));
      handledImeRelease = false;
      if (alreadyRequested) e.stopImmediatePropagation();
    }, true);
    return btn;
  }

  private installKeyCaptureHandler(): void {
    if (this.keyCaptureHandler) return;
    this.keyCaptureHandler = (e: KeyboardEvent) => {
      if (!this._open) return;
      const target = e.target as Node | null;
      const isInDialog = Boolean(target && this.wrap.contains(target));

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.hide();
        return;
      }

      if (isInDialog && target instanceof HTMLButtonElement && e.key === 'Enter') {
        e.stopPropagation();
        return;
      }

      if (this.isFindEnter(e)) {
        e.preventDefault();
        e.stopPropagation();
        if (target === this.replaceInput && !e.shiftKey) this.doReplace();
        else this.doSearch(!e.shiftKey);
        this.focusInput();
        return;
      }

      if (isInDialog) e.stopPropagation();
    };
    document.addEventListener('keydown', this.keyCaptureHandler, true);
  }

  private removeKeyCaptureHandler(): void {
    if (!this.keyCaptureHandler) return;
    document.removeEventListener('keydown', this.keyCaptureHandler, true);
    this.keyCaptureHandler = null;
  }

  private isFindEnter(e: KeyboardEvent): boolean {
    return e.key === 'Enter'
      && !e.altKey
      && !e.ctrlKey
      && !e.metaKey
      && !e.isComposing;
  }

  private applyMode(): void {
    const isReplace = this.mode === 'replace';
    this.titleLabel.textContent = isReplace ? t('dialog.find.titleLabel.text') : t('dialog.find.titleLabel.text.xcea914');
    this.replaceRow.style.display = isReplace ? '' : 'none';
    this.replaceButtonRow.style.display = isReplace ? '' : 'none';
  }

  private doSearch(forward: boolean, fromOverride?: FindAt): void {
    if (this.queryComposing) {
      this.pendingSearchDirection = forward;
      return;
    }
    const query = this.queryInput.value;
    // [hwpx-cowork] 2026-12-03 서식 찾기 조건이 있으면 찾을 말 없이도 그 모양 글을 찾는다
    if (!query && !(this.formatCondition() && hasEditorFind(this.services.wasm))) {
      this.currentHit = null;
      this.searchedQuery = null;
      this.clearMatchCount();
      this.statusLabel.textContent = '';
      return;
    }

    FindDialog.lastQuery = query;
    FindDialog.lastCaseSensitive = this.caseSensitiveCheck.checked;
    this.searchedQuery = query;

    const ih = this.services.getInputHandler();
    if (!ih) return;
    const pos = ih.getCursorPosition();

    // 역방향 검색 시: 현재 선택 영역의 시작 위치를 기준으로 해야
    // 현재 매치를 건너뛰고 이전 매치를 찾을 수 있다.
    // [hwpx-cowork] 2026-12-03 캐럿이 표 칸·글상자 안이면 그 경로에서 찾는다 — 종전에는 칸 문단 번호를 본문 문단 번호로
    // 읽어 같은 매치로 되돌아갔다(감사 D5③). 바꾼 뒤에는 바꾼 글 뒤에서 이어 찾는다(fromOverride).
    let from: FindAt = fromOverride ?? findAtFromCaret(this.services.wasm, pos);
    if (!fromOverride && !forward && this.currentHit?.found) from = findAtOfHit(this.currentHit);

    const hadHit = Boolean(this.currentHit?.found);
    // [#3865] 표 셀 안 텍스트도 찾는다(search 의 마지막 인자). [hwpx-cowork] 한/글 2022 찾기 옵션은 searchTextEx 로.
    const result = this.search(query, from, forward);

    // [hwpx-cowork] 찾을 방향이 아래쪽·위쪽이면 문서 끝(처음)을 넘어 돌기 전에 알린다(한/글처럼) — 같은 찾기를 한 번 더 누르면 돈다
    const askKey = `${query}|${forward}`;
    const direction = (this.directionSelect?.value as FindDirection | undefined) ?? 'all';
    if (result.found && wrapDecision(direction, Boolean(result.wrapped) && hadHit, this.wrapAsked === askKey) === 'ask') {
      this.wrapAsked = askKey;
      this.statusLabel.dataset.state = 'wrapped';
      this.statusLabel.textContent = forward ? '문서 끝까지 찾았습니다. 한 번 더 누르면 처음부터 찾습니다.' : '문서 처음까지 찾았습니다. 한 번 더 누르면 끝에서부터 찾습니다.';
      return;
    }
    this.wrapAsked = null;

    if (result.found) {
      this.currentHit = result;
      if (typeof result.totalMatchCount === 'number') {
        this.showMatchCount(result.totalMatchCount);
      } else {
        this.clearMatchCount();
      }
      this.navigateToHit(result);
      const wrapped = result.wrapped && hadHit;
      this.statusLabel.dataset.state = wrapped ? 'wrapped' : '';
      if (wrapped) {
        this.statusLabel.textContent = forward ? t('dialog.find.statusLabel.text') : t('dialog.find.statusLabel.text.x2dd4d3');
      } else {
        this.statusLabel.textContent = '';
      }
    } else {
      this.currentHit = null;
      this.showMatchCount(0);
      this.statusLabel.dataset.state = '';
      this.statusLabel.textContent = t('dialog.find.statusLabel.text.x88cec1');
    }
  }

  /** 편집 후 count만 갱신한다. 검색 히트 선택이나 본문 커서를 움직이지 않는다. */
  private refreshMatchCount(): void {
    const query = this.queryInput.value;
    if (!query && !this.formatCondition()) { this.clearMatchCount(); return; }
    const result = this.search(query, { sec: 0, para: 0, charOffset: 0 }, true);
    if (!result.found) this.showMatchCount(0);
    else if (typeof result.totalMatchCount === 'number') this.showMatchCount(result.totalMatchCount);
    else this.clearMatchCount();
  }

  private showMatchCount(count: number): void {
    this.matchCountLabel.textContent = t('dialog.find.matchCountLabel.text', { p1: count });
    this.matchCountLabel.hidden = false;
  }

  private clearMatchCount(): void {
    if (!this.matchCountLabel) return;
    this.matchCountLabel.textContent = '';
    this.matchCountLabel.hidden = true;
  }

  private navigateToHit(hit: SearchResult): void {
    navigateToSearchHit(this.services.getInputHandler(), hit);
  }

  private doReplace(): void {
    if (!this.currentHit || !this.currentHit.found) {
      this.doSearch(true);
      return;
    }

    const newText = this.replaceInput.value;
    const hit = this.currentHit;

    // 텍스트 치환도 undo 대상 — 편집 라우터의 snapshot 명령으로 기록한다
    // (#1320 계약, pasteImage/objectProps 와 동일 패턴). services 미주입
    // 환경에서만 직접 적용 fallback.
    //
    // [#3865] 표 셀 매치는 반드시 셀 전용 경로로 바꿔야 한다. replaceText 는 본문 좌표만
    // 받으므로 셀 히트의 (sec, para) 를 그대로 넘기면 **표가 놓인 바깥 문단**을 고치게 되어
    // 엉뚱한 곳이 손상된다. 찾기가 셀 매치를 반환하기 시작했으니 여기도 함께 갈라야 한다.
    const cell = hit.cellContext;
    // [hwpx-cowork] 2026-12-03 편집기 찾기 API 가 있으면 찾은 매치 하나를 그 자리(본문·칸·글상자·중첩 칸)에서 바꾼다.
    // 모두 바꾸기와 같은 길이라 칸 글도 글자 수 제한이 없다(종전 칸 바꾸기는 1~8글자만 — 넘으면 실패).
    const editorFind = hasEditorFind(this.services.wasm);
    const query = this.queryInput.value;
    const at = findAtOfHit(hit);
    const optionsJson = this.optionsJson(this.currentOptions());
    const applyReplace = (wasm: typeof this.services.wasm): ReplaceResult => {
      if (editorFind) {
        const r = replaceSearchHitEx(wasm, query, newText, at, optionsJson);
        return { ok: !!r?.ok && (r.count ?? 0) > 0 };
      }
      if (cell) {
        const r = wasm.replaceTextInCellDeferredPagination(
          hit.sec!, cell.parentPara, cell.ctrlIdx, cell.cellIdx, cell.cellPara,
          hit.charOffset!, hit.length!, newText,
        );
        return { ok: r.ok };
      }
      return wasm.replaceText(
        hit.sec!, hit.para!, hit.charOffset!, hit.length!, newText,
      );
    };

    let result: ReplaceResult = { ok: false };
    const ih = this.services.getInputHandler();
    if (ih) {
      ih.executeOperation({ kind: 'snapshot', operationType: 'replaceText', operation: (wasm) => {
        result = applyReplace(wasm);
        return ih.getCursorPosition();
      }});
    } else {
      result = applyReplace(this.services.wasm);
      this.services.eventBus.emit('document-changed');
    }

    if (result.ok) {
      // 바꾼 뒤 다음 검색
      this.currentHit = null;
      if (editorFind) this.doSearch(true, { ...at, charOffset: at.charOffset + [...newText].length });
      else this.doSearch(true);
    }
  }

  private doReplaceAll(): void {
    const query = this.queryInput.value;
    if (!query && !(this.formatCondition() && hasEditorFind(this.services.wasm))) return;

    const newText = this.replaceInput.value;

    // 모두 바꾸기는 문서 전역 치환 — snapshot 으로 기록해야 Ctrl+Z 로
    // 한 번에 되돌릴 수 있다.
    let result: ReplaceAllResult = { ok: false };
    const ih = this.services.getInputHandler();
    if (ih) {
      ih.executeOperation({ kind: 'snapshot', operationType: 'replaceAll', operation: (wasm) => {
        // [hwpx-cowork] 2026-12-03 찾기와 같은 범위(감사 D5) — 새 API 가 없으면 종전 replaceAllEx
        const json = this.optionsJson(this.currentOptions());
        result = (hasEditorFind(wasm) ? replaceAllTextEx(wasm, query, newText, json) : null)
          ?? replaceAllEx(wasm, query, newText, json)
          ?? wasm.replaceAll(query, newText, this.caseSensitiveCheck.checked);
        return ih.getCursorPosition();
      }});
    } else {
      result = this.services.wasm.replaceAll(
        query, newText, this.caseSensitiveCheck.checked,
      );
      this.services.eventBus.emit('document-changed');
    }

    if (result.ok) {
      this.statusLabel.textContent = t('dialog.find.statusLabel.text.xf6f3e3', { p1: result.count });
      this.currentHit = null;
      this.clearMatchCount();
    }
  }

  private makeDraggable(handle: HTMLElement): void {
    let startX = 0, startY = 0, origX = 0, origY = 0;

    handle.style.cursor = 'move';
    handle.addEventListener('mousedown', (e: MouseEvent) => {
      e.preventDefault();
      startX = e.clientX;
      startY = e.clientY;
      const rect = this.wrap.getBoundingClientRect();
      origX = rect.left;
      origY = rect.top;

      const onMove = (ev: MouseEvent) => {
        this.wrap.style.left = `${origX + ev.clientX - startX}px`;
        this.wrap.style.top = `${origY + ev.clientY - startY}px`;
        this.wrap.style.right = 'auto';
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });
  }
}
