/**
 * [hwpx-cowork] 2026-12-03 한/글 2022 메뉴 대조 후속(쪽·보기·캡션·고치기) — 다른 세션의 메뉴 대조(artifacts/menu-parity-20261202,
 * docs/HANGUL2022_MENU_PARITY_2026-12-02.md)가 남긴 것. 목록·근거·남은 계획: artifacts/followup-20261203/menus/REPORT.md.
 * 한/글 메뉴·단축키 근거는 한/글 2022 화면의 메뉴·단축키 표(research/hangul2022-features-20261111/data/hangul2022_menu.json).
 *
 * - `insert:caption`(캡션 넣기, 한/글 InsertCaption Ctrl+N,C → Ctrl+M,C): 그림·도형을 골랐으면 `insert:caption-toggle`,
 *   표를 골랐거나 표 안이면 `table:caption-toggle`(캡션이 없으면 아래에 넣고, 있으면 캡션 문단에서 편집한다).
 * - `insert:caption-detach`(캡션 없음, 한/글 빠른 메뉴 캡션 DetachCaption): 캡션 안 캐럿에서 그 개체의 캡션을 뺀다 —
 *   개체를 고른 뒤(그림) 또는 표 첫 칸으로 캐럿을 옮긴 뒤(표) 입력 > 캡션 넣기 > 캡션 없음(`insert:caption-none`)과 같은 길.
 * - `edit:modify`(고치기, 한/글 ModifyDlg Ctrl+N,K → Ctrl+M,K): 캐럿 자리의 개체·조판 부호를 고치는 창을 연다 — 고른 그림·도형·수식 →
 *   개체 속성, 표 → 표/셀 속성, 누름틀 → 누름틀 고치기, 하이퍼링크 → 하이퍼링크 고치기, 캐럿 옆 [새 번호]·[감추기]·[쪽 번호 위치]·[책갈피]·
 *   글자처럼 놓인 그림·수식 → 그 창. 한/글이 캐럿 앞/뒤 어느 부호를 먼저 고르는지는 미확인(뒤 → 앞 차례 — page:new-page-num 과 같다).
 * - `page:header-footer`(머리말/꼬리말 창, 한/글 HeaderFooterDlg Ctrl+N,H → Ctrl+M,H).
 * - 보기 > 컬러/회색조(ViewColorTypeColor·Grayscale)·문서 창 > 상황 선·가로/세로 눈금자(ToggleStatusBar·HorizRuler·VertRuler):
 *   화면 표시만 바꾼다(문서·조판 그대로). 이 브라우저에만 기억한다(localStorage 'rhwp-view-chrome', 못 쓰면 이번 창에서만).
 */
import type { CommandDef, CommandServices } from '../types';
import type { CodeControlInfo, CodeControlTarget, DocumentPosition } from '@/core/types';
import { showToast } from '@/ui/toast';
import { captionNumberTarget } from '@/engine/caption-number-target';
import { HeaderFooterDialog } from '@/ui/header-footer-dialog';
import { hyperlinkRange, selectedHyperlink } from '@/core/hyperlink';
import { openHeaderFooterAt } from './page';

type Dispatcher = { dispatch(id: string, params?: Record<string, unknown>): boolean };

/** 다른 명령을 같은 디스패처 길로(canExecute·양식 모드 막기 그대로) */
export function run(services: CommandServices, id: string, params?: Record<string, unknown>): boolean {
  const ih = services.getInputHandler() as unknown as { dispatcher?: Dispatcher | null } | null;
  return ih?.dispatcher?.dispatch(id, params) ?? false;
}

const say = (message: string): void => { showToast({ message, durationMs: 3000 }); };

// ─── 캡션 ───────────────────────────────────────────

function insertCaption(services: CommandServices): void {
  const ctx = services.getContext();
  if (ctx.inPictureObjectSelection) { run(services, 'insert:caption-toggle'); return; }
  const ih = services.getInputHandler();
  if (!ih) return;
  if (!ctx.inTableObjectSelection) {
    const pos = ih.getCursorPosition();
    const target = captionNumberTarget(services.wasm, pos);
    if (target && target.cellPath[target.cellPath.length - 1].cellIndex !== 65534) return;
  }
  run(services, 'table:caption-toggle');
}

function detachCaption(services: CommandServices): void {
  const ih = services.getInputHandler();
  if (!ih) return;
  const pos = ih.getCursorPosition();
  const target = captionNumberTarget(services.wasm, pos);
  if (!target) { say('캡션 안에 캐럿을 두고 쓰세요.'); return; }
  const owner = target.cellPath[target.cellPath.length - 1];
  const host = target.cellPath.slice(0, -1);
  const inner = ih as unknown as { cursor: { moveTo(p: DocumentPosition): void }; updateCaret?: () => void };
  if (owner.cellIndex === 65534) {
    // 표 캡션: 캡션이 없어질 자리에서 캐럿을 표 첫 칸으로 옮긴 뒤 캡션 없음(그 명령은 지금 캐럿을 되돌리기 자리로 쓴다)
    inner.cursor.moveTo({
      sectionIndex: target.sec, paragraphIndex: 0, charOffset: 0,
      parentParaIndex: target.para, controlIndex: target.cellPath[0].controlIndex, cellIndex: 0, cellParaIndex: 0,
      cellPath: [...host, { ...owner, cellIndex: 0, cellParaIndex: 0 }], isTextBox: pos.isTextBox,
    });
    inner.updateCaret?.();
    run(services, 'insert:caption-none');
    return;
  }
  // 그림 캡션: 그림을 고른 뒤 캡션 없음(개체 속성 hasCaption false — 되돌리기 기록 있음)
  ih.selectPictureObject(target.sec, target.para, owner.controlIndex, 'image', host.length ? host : undefined);
  run(services, 'insert:caption-none');
}

// ─── 고치기 ─────────────────────────────────────────

/** 캐럿 옆 조판 부호(본문 문단만 — 뒤 → 앞 차례) */
function codeNextToCaret(services: CommandServices, pos: DocumentPosition): CodeControlInfo | null {
  if (pos.parentParaIndex !== undefined) return null;
  const target: CodeControlTarget = { sec: pos.sectionIndex, para: pos.paragraphIndex };
  for (const dir of ['forward', 'backward'] as const) {
    try {
      const hit = services.wasm.getCodeControlAt(target, pos.charOffset, dir);
      if (hit) return hit;
    } catch { /* 옛 엔진·잘못된 자리 */ }
  }
  return null;
}

/** 캐럿이 하이퍼링크 안인가(hyperlink:edit 이 고칠 링크가 있는가) */
function caretInHyperlink(services: CommandServices): boolean {
  const ih = services.getInputHandler();
  if (!ih || !ih.canEditHyperlink()) return false;
  try {
    const { target, start, end } = hyperlinkRange(ih.getCursorPosition(), null);
    return !!selectedHyperlink(services.wasm.getHyperlinkContext(target).links, start, end);
  } catch { return false; }
}

const CODE_COMMANDS: Partial<Record<CodeControlInfo['kind'], string>> = {
  newNum: 'page:new-page-num',
  pageHiding: 'page:hide-current',
  pageNum: 'page:pagenum-pos',
  bookmark: 'insert:bookmark',
};

/** 고치기 — 무엇을 고칠지(시험이 부른다). 반환 = 부를 명령 id 또는 알림 글('!'로 시작) */
export function modifyTargetCommand(services: CommandServices): string {
  const ctx = services.getContext();
  if (ctx.inPictureObjectSelection) return 'insert:picture-props';
  if (ctx.inTableObjectSelection || ctx.inCellSelectionMode) return 'table:cell-props';
  if (ctx.inField) return 'field:edit';
  if (caretInHyperlink(services)) return 'hyperlink:edit';
  const ih = services.getInputHandler();
  const pos = ih?.getCursorPosition();
  if (pos) {
    const code = codeNextToCaret(services, pos);
    if (code) {
      const id = CODE_COMMANDS[code.kind];
      if (id) return id;
      if (code.kind === 'object' && (code.objectType === 'picture' || code.objectType === 'equation')) {
        ih!.selectPictureObject(pos.sectionIndex, pos.paragraphIndex, code.codeIndex, code.objectType === 'picture' ? 'image' : 'equation');
        return 'insert:picture-props';
      }
    }
  }
  if (ctx.inTable) return 'table:cell-props';
  return '!캐럿 자리에 고칠 개체나 조판 부호가 없습니다. 개체를 고르거나 조판 부호 옆에 캐럿을 두세요.';
}

// ─── 보기: 컬러/회색조 · 상황 선 · 눈금자 ─────────────

export interface ViewChrome { gray: boolean; rulerH: boolean; rulerV: boolean; status: boolean }
const CHROME_KEY = 'rhwp-view-chrome';
const CHROME_DEFAULT: ViewChrome = { gray: false, rulerH: true, rulerV: true, status: true };
let chromeMemo: ViewChrome | null = null;

export function readViewChrome(): ViewChrome {
  if (chromeMemo) return chromeMemo;
  let saved: Partial<ViewChrome> = {};
  try { saved = JSON.parse(globalThis.localStorage?.getItem(CHROME_KEY) ?? '{}') ?? {}; } catch { saved = {}; }
  chromeMemo = {
    gray: saved.gray === true,
    rulerH: saved.rulerH !== false,
    rulerV: saved.rulerV !== false,
    status: saved.status !== false,
  };
  return chromeMemo;
}

function writeViewChrome(next: ViewChrome): void {
  chromeMemo = next;
  try { globalThis.localStorage?.setItem(CHROME_KEY, JSON.stringify(next)); } catch { /* 이번 창에서만 */ }
}

const CHROME_CSS = `
:root[data-rhwp-view-color="gray"] #scroll-content canvas { filter: grayscale(1); }
:root[data-rhwp-ruler-h="off"] #h-ruler, :root[data-rhwp-ruler-v="off"] #v-ruler,
:root[data-rhwp-ruler-h="off"] #ruler-corner, :root[data-rhwp-ruler-v="off"] #ruler-corner { display: none; }
:root[data-rhwp-ruler-h="off"] #editor-area { grid-template-rows: 0 minmax(0, 1fr); }
:root[data-rhwp-ruler-v="off"] #editor-area { grid-template-columns: 0 minmax(0, 1fr) auto; }
:root[data-rhwp-status="off"] #status-bar { display: none; }
`;

/** 메뉴 켜짐 표시 — 메뉴를 열 때와 바꿀 때 */
export function syncViewChromeMenu(root: ParentNode = document): void {
  const c = readViewChrome();
  const mark = (cmd: string, on: boolean) => root.querySelectorAll(`[data-cmd="${cmd}"]`).forEach((el) => {
    el.classList.toggle('active', on);
    el.setAttribute('aria-checked', String(on));
  });
  mark('view:color-color', !c.gray);
  mark('view:color-gray', c.gray);
  mark('view:ruler-h', c.rulerH);
  mark('view:ruler-v', c.rulerV);
  mark('view:status-bar', c.status);
}

/** 저장된 표시를 화면에 — 부트 때 한 번, 바꿀 때마다 */
export function applyViewChrome(doc: Document = document): void {
  if (!doc?.documentElement) return;
  if (!doc.getElementById('rhwp-view-chrome-style')) {
    const style = doc.createElement('style');
    style.id = 'rhwp-view-chrome-style';
    style.textContent = CHROME_CSS;
    doc.head.appendChild(style);
  }
  const c = readViewChrome();
  const set = (name: string, value: string | null) => {
    if (value === null) doc.documentElement.removeAttribute(name);
    else doc.documentElement.setAttribute(name, value);
  };
  set('data-rhwp-view-color', c.gray ? 'gray' : null);
  set('data-rhwp-ruler-h', c.rulerH ? null : 'off');
  set('data-rhwp-ruler-v', c.rulerV ? null : 'off');
  set('data-rhwp-status', c.status ? null : 'off');
  syncViewChromeMenu(doc);
}

function chromeCommand(id: string, label: string, change: (c: ViewChrome) => ViewChrome): CommandDef {
  return {
    id,
    label,
    execute(services) {
      writeViewChrome(change(readViewChrome()));
      applyViewChrome();
      // 눈금자를 숨기거나 보이면 편집 영역 크기가 바뀐다 — 화면·눈금자가 다시 잰다(viewport-resize 는 크기 관찰이 낸다)
      services.eventBus.emit('document-view-changed');
    },
  };
}

// ─── 명령 ───────────────────────────────────────────

export const menuGapCommands: CommandDef[] = [
  {
    id: 'insert:caption',
    label: '캡션 넣기',
    shortcutLabel: 'Ctrl+M,C',
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable
      && (ctx.inPictureObjectSelection || ctx.inTableObjectSelection || ctx.inTable),
    execute(services) { insertCaption(services); },
  },
  {
    id: 'insert:caption-detach',
    label: '캡션 없음',
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.inPictureObjectSelection && !ctx.inTableObjectSelection,
    execute(services) { detachCaption(services); },
  },
  {
    id: 'edit:modify',
    opensDialog: true,
    label: '고치기',
    shortcutLabel: 'Ctrl+M,K',
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode,
    execute(services) {
      const id = modifyTargetCommand(services);
      if (id.startsWith('!')) { say(id.slice(1)); return; }
      if (!run(services, id)) say('지금은 이 개체를 고칠 수 없습니다.');
    },
  },
  {
    id: 'page:header-footer',
    opensDialog: true,
    label: '머리말/꼬리말',
    shortcutLabel: 'Ctrl+M,H',
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode,
    execute(services) {
      new HeaderFooterDialog((choice) => {
        if (choice.templateId === null) { openHeaderFooterAt(services, choice.isHeader, choice.applyTo); return; }
        run(services, 'page:apply-hf-template', {
          isHeader: String(choice.isHeader), applyTo: String(choice.applyTo), templateId: String(choice.templateId),
        });
      }).show();
    },
  },
  chromeCommand('view:color-color', '컬러', (c) => ({ ...c, gray: false })),
  chromeCommand('view:color-gray', '회색조', (c) => ({ ...c, gray: true })),
  chromeCommand('view:status-bar', '상황 선', (c) => ({ ...c, status: !c.status })),
  chromeCommand('view:ruler-h', '가로 눈금자', (c) => ({ ...c, rulerH: !c.rulerH })),
  chromeCommand('view:ruler-v', '세로 눈금자', (c) => ({ ...c, rulerV: !c.rulerV })),
];

/** 시험용: 기억한 표시를 비운다 */
export function resetViewChromeMemo(): void { chromeMemo = null; }
