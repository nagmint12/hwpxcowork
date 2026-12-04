/**
 * [hwpx-cowork] 2026-12-03 편집 > 조판 부호 지우기(한/글 DeleteCtrlMarkDlg · DeleteCtrls — 한/글 메뉴 대조 감사 '없음' 필요도 중).
 *
 * 한/글 도움말 글: '현재 문서에서 지우고 싶은 조판 부호를 골라 삭제합니다.' 공식 ParameterSet DeleteCtrls 는 지울 개체 종류 배열
 * (DeleteCtrlType) 하나다. 창의 종류 목록 이름은 실측하지 않아, 문서에 실제로 있는 조판 부호를 엔진이 붙인 이름(한/글이 부르는
 * 이름 — `getCodeControls().label`)으로 묶어 개수와 함께 보이고, 고른 종류만 지운다(아무것도 미리 고르지 않는다).
 * 범위: 블록이 있으면 그 블록 안, 없으면 문서 전체.
 * [hwpx-cowork] 2026-12-03 후속: 본문 문단에 든 표 칸·표 캡션·글상자·그림 캡션 문단(한 겹)도 훑고, 칸·글상자 안에서 고른 블록도 받는다
 * (종전에는 본문만 훑고 칸 안 블록은 거절 — 감사 4-editor-ux.md B). 칸 안 표(두 겹 이상)·머리말·꼬리말·각주는 아직 아니다(창에 적는다).
 * 지우기는 조판 부호 하나 지우기(`deleteCodeControl` — Backspace·Delete 로 부호를 지울 때와 같은 엔진 길, cellPath 받음)를 되풀이하고,
 * 한 번의 되돌리기로 묶는다(편집 라우터 snapshot).
 */
import { ModalDialog } from './dialog';
import { applyThroughRouter } from './dialog-apply';
import { showToast } from './toast';
import type { CommandServices } from '@/command/types';
import type { CellPathEntry, CodeControlInfo, DocumentPosition } from '@/core/types';

import { deletionOrder, groupCodes, nestedSpots, pathWithParagraph, type CodeScanEngine, type Spot } from './delete-codes-rules';

/** 칸·글상자·캡션 안 자리의 목록 경로(마지막 칸의 문단 번호 = 그 자리 문단). 본문이면 null */
function listPath(p: DocumentPosition): CellPathEntry[] | null {
  if (p.parentParaIndex === undefined) return null;
  if (p.cellPath && p.cellPath.length) return p.cellPath.map((e) => ({ ...e }));
  if (p.controlIndex === undefined) return null;
  return [{ controlIndex: p.controlIndex, cellIndex: p.cellIndex ?? 0, cellParaIndex: p.cellParaIndex ?? 0 }];
}

/** 같은 목록(같은 칸·글상자·캡션)인지 — 마지막 칸의 문단 번호만 빼고 견준다 */
const listKey = (path: CellPathEntry[]): string =>
  path.map((e, i) => `${e.controlIndex}.${e.cellIndex}${i === path.length - 1 ? '' : `.${e.cellParaIndex}`}`).join('/');

function collectSpots(services: CommandServices): { spots: Spot[]; scope: string } | null {
  const wasm = services.wasm as unknown as CodeScanEngine & { getSectionCount?(): number; getParagraphCount(sec: number): number };
  const ih = services.getInputHandler() as any;
  const cursor = ih?.cursor;
  const sel = cursor?.hasSelection?.() ? cursor.getSelectionOrdered?.() : null;
  const spots: Spot[] = [];
  if (sel && (sel.start.parentParaIndex !== undefined || sel.end.parentParaIndex !== undefined)) {
    // 칸·글상자 안 블록: 같은 목록 안일 때만(여러 칸에 걸친 블록은 칸 블록 모드다)
    const a = listPath(sel.start); const b = listPath(sel.end);
    if (!a || !b || sel.start.sectionIndex !== sel.end.sectionIndex || sel.start.parentParaIndex !== sel.end.parentParaIndex
      || listKey(a) !== listKey(b)) return null;
    const sec = sel.start.sectionIndex; const para = sel.start.parentParaIndex!;
    const i0 = a[a.length - 1].cellParaIndex; const i1 = b[b.length - 1].cellParaIndex;
    for (let i = i0; i <= i1; i++) {
      const cellPath = pathWithParagraph(a, i);
      let codes: CodeControlInfo[] = [];
      try { codes = wasm.getCodeControls({ sec, para, cellPath }); } catch { codes = []; }
      for (const code of codes) {
        if (i === i0 && code.charPos < sel.start.charOffset) continue;
        if (i === i1 && code.charPos > sel.end.charOffset) continue;
        spots.push({ sec, para, cellPath, code });
      }
    }
    return { spots, scope: '블록(칸·글상자 안)' };
  }
  const secCount = wasm.getSectionCount?.() ?? 1;
  const s0 = sel ? sel.start.sectionIndex : 0;
  const s1 = sel ? sel.end.sectionIndex : secCount - 1;
  for (let s = s0; s <= s1; s++) {
    const count = wasm.getParagraphCount(s);
    const p0 = sel && s === sel.start.sectionIndex ? sel.start.paragraphIndex : 0;
    const p1 = sel && s === sel.end.sectionIndex ? sel.end.paragraphIndex : count - 1;
    for (let p = p0; p <= p1; p++) {
      const first = !!sel && s === sel.start.sectionIndex && p === sel.start.paragraphIndex;
      const last = !!sel && s === sel.end.sectionIndex && p === sel.end.paragraphIndex;
      let codes: CodeControlInfo[] = [];
      try { codes = wasm.getCodeControls({ sec: s, para: p }); } catch { codes = []; }
      for (const code of codes) {
        if (first && code.charPos < sel.start.charOffset) continue;
        if (last && code.charPos > sel.end.charOffset) continue;
        spots.push({ sec: s, para: p, code });
      }
      // 블록 가장자리 문단에서는 블록 안에 놓인 개체(표·글상자·그림)만
      spots.push(...nestedSpots(wasm, s, p, (_ci, at) => (!first || at >= sel.start.charOffset) && (!last || at < sel.end.charOffset)));
    }
  }
  return { spots, scope: sel ? '블록' : '문서 전체' };
}

class DeleteCodesDialog extends ModalDialog {
  private checks: Array<[string, HTMLInputElement]> = [];
  private services: CommandServices;
  private groups: Map<string, Spot[]>;
  private scope: string;
  constructor(services: CommandServices, groups: Map<string, Spot[]>, scope: string) {
    super('조판 부호 지우기', 340);
    this.services = services;
    this.groups = groups;
    this.scope = scope;
  }
  protected createBody(): HTMLElement {
    const b = document.createElement('div');
    b.style.cssText = 'padding:12px 16px;display:flex;flex-direction:column;gap:6px;';
    const note = document.createElement('div');
    note.style.cssText = 'font-size:12px;color:#555;';
    note.textContent = `${this.scope}에서 고른 종류의 조판 부호를 지웁니다(표 칸·글상자·캡션 포함, 칸 안 표·머리말·꼬리말·각주 안은 제외).`;
    b.appendChild(note);
    const list = document.createElement('div');
    list.style.cssText = 'max-height:300px;overflow:auto;display:flex;flex-direction:column;gap:3px;';
    for (const [name, spots] of this.groups) {
      const l = document.createElement('label');
      const c = document.createElement('input');
      c.type = 'checkbox';
      this.checks.push([name, c]);
      l.append(c, document.createTextNode(` ${name} (${spots.length})`));
      list.appendChild(l);
    }
    b.appendChild(list);
    return b;
  }
  protected onConfirm(): boolean {
    const chosen = this.checks.filter(([, c]) => c.checked).map(([n]) => n);
    if (!chosen.length) return true;
    // 뒤 문단·칸 안 부호·뒤 부호부터 — 앞 부호·표 컨트롤 번호가 밀리지 않게(deletionOrder)
    const spots = deletionOrder(chosen.flatMap((n) => this.groups.get(n) ?? []));
    const wasm = this.services.wasm as any;
    let done = 0;
    const run = () => {
      for (const s of spots) {
        const target = s.cellPath ? { sec: s.sec, para: s.para, cellPath: s.cellPath } : { sec: s.sec, para: s.para };
        try { if (wasm.deleteCodeControl(target, s.code.codeIndex)?.ok) done++; } catch { /* 이미 함께 지워진 부호 */ }
      }
    };
    const ok = applyThroughRouter({
      services: this.services, label: 'DeleteCodesDialog', operationType: 'deleteCodeControls',
      operation: (h) => { run(); return h.getCursorPosition(); },
      fallback: () => { run(); this.services.eventBus.emit('document-changed'); },
    });
    if (ok) showToast({ message: `조판 부호 ${done}개를 지웠습니다.`, durationMs: 3000 });
    return ok;
  }
}

export function openDeleteCodes(services: CommandServices): void {
  const r = collectSpots(services);
  if (!r) { showToast({ message: '여러 칸·글상자에 걸친 블록에서는 조판 부호 지우기를 쓸 수 없습니다. 한 칸 안에서 고르거나 블록을 풀고 쓰세요.', durationMs: 4000 }); return; }
  const groups = groupCodes(r.spots);
  if (!groups.size) { showToast({ message: `${r.scope}에 지울 조판 부호가 없습니다.`, durationMs: 3000 }); return; }
  new DeleteCodesDialog(services, groups, r.scope).show();
}
