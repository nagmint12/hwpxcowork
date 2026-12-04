/**
 * [hwpx-cowork] 2026-12-03 한/글 2022 메뉴 대조(그림 영역) — 그림을 골랐을 때 쓰는 명령.
 *
 * - `object:picture-hyperlink`: 그림 하이퍼링크(한/글 빠른 메뉴 그림 > 하이퍼링크, 감사 picture.md '없음').
 *   한/글 저장본은 그림 `hp:pic@href` 에 `주소;1;0;0;`(웹 주소) 꼴로 둔다(samples/hwpx 정부 문서의 그림·묶음 href).
 *   엔진 그림 속성 `hyperlink` 열쇠로 읽고 쓴다. 웹 주소(http·https)만 받는다 — 책갈피·파일·메일 링크의 href 꼴과
 *   도형·묶음 개체 링크(엔진 모델에 href 없음)는 근거·모델이 없어 막고 알린다.
 * - `object:picture-crop`: 그림 자르기·[원래 그림으로] — 개체 속성 창의 그림 탭을 바로 연다(상단 '그림' 메뉴용).
 * - `insert:caption-number`: 캡션 번호 넣기(한/글 빠른 메뉴 캡션) — 캡션 안 캐럿 자리에 그 개체 번호 종류(그림·표·수식)의
 *   자동 번호를 끼운다(엔진 `insertCaptionNumber`, 꼴은 새 캡션과 같은 atno 8칸). 캡션 밖이면 막고 알린다.
 */
import type { CommandDef, CommandServices } from '../types';
import type { CellPathLike, PictureProperties } from '@/core/types';
import { ModalDialog } from '@/ui/dialog';
import { showToast } from '@/ui/toast';
import { webHyperlinkUrl } from '@/core/hyperlink';
import { insertCommands } from './insert';
import { captionNumberTarget } from '@/engine/caption-number-target';
import { resolvePicturePropsApplyTarget, type PicturePropsApplyTarget } from '@/ui/picture-props-apply-model';

type PictureRef = NonNullable<ReturnType<NonNullable<ReturnType<CommandServices['getInputHandler']>>['getSelectedPictureRef']>>;

/** 개체 속성 명령(insert:picture-props)과 같은 셀 경로 규칙으로 그림의 적용 대상을 잡는다. */
export function pictureTargetOf(ref: PictureRef): PicturePropsApplyTarget {
  const r = ref as PictureRef & { outerTableControlIdx?: number };
  const cellPath: CellPathLike | undefined = ref.cellPath ?? (
    ref.cellIdx !== undefined && ref.cellParaIdx !== undefined && r.outerTableControlIdx !== undefined
      ? [{ controlIdx: r.outerTableControlIdx, cellIdx: ref.cellIdx, cellParaIdx: ref.cellParaIdx }]
      : undefined
  );
  return resolvePicturePropsApplyTarget('image', {
    sec: ref.sec, para: ref.ppi, ci: ref.ci, headerFooter: ref.headerFooter,
    cellPath, innerControlIdx: cellPath ? ref.ci : undefined,
  } as Parameters<typeof resolvePicturePropsApplyTarget>[1]);
}

function readPicture(services: CommandServices, t: PicturePropsApplyTarget): PictureProperties | null {
  const w = services.wasm;
  switch (t.kind) {
    case 'body-picture': return w.getPictureProperties(t.sec, t.para, t.ci);
    case 'cell-picture': return w.getCellPicturePropertiesByPath(t.sec, t.para, t.cellPath, t.innerControlIdx);
    case 'header-footer-picture':
      return w.getHeaderFooterPictureProperties(t.sec, t.outerParaIdx, t.outerControlIdx, t.para, t.ci);
    default: return null;
  }
}

function writePicture(wasm: CommandServices["wasm"], t: PicturePropsApplyTarget, patch: Record<string, unknown>): void {
  switch (t.kind) {
    case 'body-picture': wasm.setPictureProperties(t.sec, t.para, t.ci, patch); return;
    case 'cell-picture': wasm.setCellPicturePropertiesByPath(t.sec, t.para, t.cellPath, t.innerControlIdx, patch); return;
    case 'header-footer-picture':
      wasm.setHeaderFooterPictureProperties(t.sec, t.outerParaIdx, t.outerControlIdx, t.para, t.ci, patch); return;
    default:
  }
}

/** 웹 주소 하나를 받는 작은 창 — 빈 글로 [설정]하면 링크를 지운다. */
class PictureHyperlinkDialog extends ModalDialog {
  private input!: HTMLInputElement;
  private error!: HTMLDivElement;
  constructor(private initial: string, private apply: (uri: string) => void) {
    super('그림 하이퍼링크', 420);
  }
  protected createBody(): HTMLElement {
    const body = document.createElement('div');
    body.style.padding = '12px 16px';
    const label = document.createElement('label');
    label.textContent = '웹 주소(비우면 링크를 지웁니다)';
    label.style.display = 'block';
    label.style.marginBottom = '6px';
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'dialog-input';
    this.input.style.width = '100%';
    this.input.placeholder = 'https://example.com';
    this.input.value = this.initial;
    this.input.setAttribute('aria-label', '웹 주소');
    this.error = document.createElement('div');
    this.error.className = 'dialog-error';
    this.error.setAttribute('role', 'alert');
    this.error.style.minHeight = '1.2em';
    this.error.style.color = '#c62828';
    body.append(label, this.input, this.error);
    return body;
  }
  override show(): void {
    super.show();
    setTimeout(() => { this.input.focus(); this.input.select(); }, 0);
  }
  protected onConfirm(): boolean | void {
    const raw = this.input.value.trim();
    if (raw && !webHyperlinkUrl(raw)) {
      this.error.textContent = 'http:// 또는 https:// 로 시작하는 웹 주소를 넣어 주세요.';
      return false;
    }
    this.apply(raw);
  }
}

export const pictureMenuCommands: CommandDef[] = [
  {
    id: 'object:picture-hyperlink',
    label: '하이퍼링크',
    opensDialog: true,
    canExecute: (ctx) => ctx.inPictureObjectSelection && ctx.isEditable,
    execute(services) {
      const ih = services.getInputHandler();
      const ref = ih?.getSelectedPictureRef();
      if (!ih || !ref) return;
      if (ref.type !== 'image') {
        showToast({ message: '도형·묶음 개체의 하이퍼링크는 아직 지원하지 않습니다(그림만 됩니다).', durationMs: 4000 });
        return;
      }
      const target = pictureTargetOf(ref);
      let props: PictureProperties | null = null;
      try { props = readPicture(services, target); } catch (err) { console.warn('[object:picture-hyperlink] 그림 속성 읽기 실패:', err); }
      if (!props || props.hyperlink === undefined) {
        showToast({ message: '이 편집기 엔진은 그림 하이퍼링크를 지원하지 않습니다.', durationMs: 4000 });
        return;
      }
      const before = props.hyperlink;
      new PictureHyperlinkDialog(before, (uri) => {
        if (uri === before) return;
        ih.executeOperation({
          kind: 'snapshot',
          operationType: 'pictureHyperlink',
          operation: (wasm) => {
            writePicture(wasm, target, { hyperlink: uri });
            return ih.getCursorPosition();
          },
        });
      }).show();
    },
  },
  {
    id: 'object:picture-crop',
    label: '그림 자르기',
    opensDialog: true,
    canExecute: (ctx) => ctx.inPictureObjectSelection,
    execute(services) {
      const ref = services.getInputHandler()?.getSelectedPictureRef();
      if (!ref) return;
      if (ref.type !== 'image') {
        showToast({ message: '그림을 골라 주세요(자르기는 그림에만 있습니다).', durationMs: 3000 });
        return;
      }
      insertCommands.find((c) => c.id === 'insert:picture-props')?.execute(services, { tab: 'picture' });
    },
  },
  {
    id: 'insert:caption-number',
    label: '캡션 번호 넣기',
    canExecute: (ctx) => ctx.hasDocument && ctx.isEditable && !ctx.inPictureObjectSelection && !ctx.inTableObjectSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const pos = ih.getCursorPosition();
      const target = captionNumberTarget(services.wasm, pos);
      const raw = (services.wasm as unknown as { doc?: { insertCaptionNumber?: (json: string) => string } | null }).doc;
      if (!target || typeof raw?.insertCaptionNumber !== 'function') {
        showToast({ message: target ? '이 편집기 엔진은 캡션 번호 넣기를 지원하지 않습니다.' : '캡션 안에 캐럿을 두고 쓰세요.', durationMs: 3000 });
        return;
      }
      let failed = '';
      ih.executeOperation({
        kind: 'snapshot',
        operationType: 'insertCaptionNumber',
        operation: (wasm) => {
          const doc = (wasm as unknown as { doc: { insertCaptionNumber(json: string): string } }).doc;
          try {
            const r = JSON.parse(doc.insertCaptionNumber(JSON.stringify({ ...target, charOffset: pos.charOffset })));
            return { ...pos, charOffset: typeof r.charOffset === 'number' ? r.charOffset : pos.charOffset + 1 };
          } catch (err) {
            failed = err instanceof Error ? err.message : String(err);
            return null;
          }
        },
      });
      if (failed) showToast({ message: failed, durationMs: 4000 });
    },
  },
];
