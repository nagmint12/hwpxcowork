import type { CommandDef } from '../types';
import { CharShapeDialog, resolveCharDialogFonts } from '@/ui/char-shape-dialog';
import { ParaShapeDialog } from '@/ui/para-shape-dialog';
import { NumberingDialog } from '@/ui/numbering-dialog';
import { StyleDialog } from '@/ui/style-dialog';
import { StyleEditDialog } from '@/ui/style-edit-dialog';
import { TableCellPropsDialog } from '@/ui/table-cell-props-dialog';
import { run as runEditorCommand } from './menu-gaps';
import { hasH2022Format } from '@/ui/h2022-format-api';
import { numberingRowsFromEngine, numberingRowsToEngine } from '@/ui/h2022-format-model';
import { NumberingCustomDialog } from '@/ui/h2022-format-numbering-custom-dialog';
import { showToast } from '@/ui/toast';
import { applyMarkpenSelection, pickMarkpenRange } from '@/engine/input-handler-markpen';
import { inferRestartMode, numberingDefFromDetail, planNumbering, type NumberingDef } from '@/ui/numbering-plan';

import { t } from '../../i18n/index.ts';
import { STYLE_SHORTCUT_COUNT, styleShortcutCommandId } from '../shortcut-map';

/** [hwpx-cowork] Ctrl+1~9·Ctrl+0 — 한컴처럼 스타일 목록 순서의 n번째 스타일을 적용한다 */
const styleShortcutCommands: CommandDef[] = Array.from({ length: STYLE_SHORTCUT_COUNT }, (_, i) => ({
  id: styleShortcutCommandId(i + 1),
  label: t('command.format.styleShortcut.label', { p1: i + 1 }),
  shortcutLabel: `Ctrl+${(i + 1) % 10}`,
  canExecute: (ctx) => ctx.hasDocument,
  execute(services) {
    const style = services.wasm.getStyleList()[i];
    if (style) services.getInputHandler()?.applyStyle(style.id);
  },
}));

/**
 * [hwpx-cowork] 한 수준 증가(−1)·감소(+1) — 한/글 2022 IncreaseLevel/DecreaseLevel(Ctrl+Num −/+), 2026-11-11.
 * '개요 N' 스타일 문단은 종전대로 스타일을 바꾸고, 그 밖의 번호·개요 머리 문단은 문단 수준(paraLevel)을 한 단계 바꾼다
 * (한/글 COM ParaNumberBulletLevelDown 실측: 번호 문단 수준 0→1→2, 0 에서 위로는 그대로, 글머리표는 바뀌지 않음).
 */
function changeLevel(services: Parameters<CommandDef['execute']>[0], delta: number): void {
  const ih = services.getInputHandler();
  if (!ih) return;
  const pos = ih.getPosition();
  const cur = ih.getCursorPosition();
  let outlineStyle = false;
  try {
    const style = cur.parentParaIndex !== undefined
      ? null
      : services.wasm.getStyleAt(pos.sectionIndex, pos.paragraphIndex);
    outlineStyle = !!style && /^개요\s*\d$/.test(style.name);
  } catch { outlineStyle = false; }
  if (outlineStyle || cur.parentParaIndex !== undefined || !hasH2022Format(services.wasm)) {
    ih.changeOutlineLevel(delta);
    return;
  }
  try {
    ih.executeOperation({
      kind: 'snapshot',
      operationType: 'paraNumberLevel',
      operation: (wasm) => {
        const r = wasm.changeParaNumberLevel(pos.sectionIndex, pos.paragraphIndex, delta);
        return r.changed ? pos : null;
      },
      meta: { actionId: delta < 0 ? 'format:level-increase' : 'format:level-decrease', domain: 'paraFormat', refresh: 'full', dirtyScope: 'document' },
    });
  } catch (err) {
    console.warn('[format:level] 수준 바꾸기 실패:', err);
  }
}

/**
 * [hwpx-cowork] 2026-12-03 문단 번호 모양 창(감사 D2)이 쓰는 문서 사정: 캐럿 앞 번호 문단 id(가까운 것부터)와 번호 정의들.
 * 본문 문단을 구역 넘어 거꾸로 훑는다(칸 안 캐럿이면 그 표를 품은 본문 문단 앞부터 — 칸 안 앞 문단은 보지 않는다).
 * 엔진 getNumberingDetail(h2022)이 없으면 null(종전 길).
 */
function numberingContext(services: Parameters<CommandDef['execute']>[0], ih: NonNullable<ReturnType<Parameters<CommandDef['execute']>[0]['getInputHandler']>>):
  { prevIds: number[]; defs: NumberingDef[] } | null {
  const wasm = services.wasm;
  if (!hasH2022Format(wasm)) return null;
  try {
    const defs: NumberingDef[] = [];
    for (const item of wasm.getNumberingList()) defs.push(numberingDefFromDetail(wasm.getNumberingDetail(item.id)));
    const sel = ih.getSelection();
    const cur = sel ? sel.start : ih.getCursorPosition();
    const sec0 = cur.sectionIndex;
    const para0 = cur.parentParaIndex !== undefined ? cur.parentParaIndex : cur.paragraphIndex;
    const prevIds: number[] = [];
    let budget = 5000;
    for (let sec = sec0; sec >= 0 && budget > 0; sec--) {
      const last = sec === sec0 ? para0 - 1 : wasm.getParagraphCount(sec) - 1;
      for (let p = last; p >= 0 && budget > 0; p--, budget--) {
        const pp = wasm.getParaPropertiesAt(sec, p);
        if (pp.headType === 'Number' && (pp.numberingId ?? 0) > 0) prevIds.push(pp.numberingId!);
      }
    }
    return { prevIds, defs };
  } catch (err) {
    console.warn('[format:para-num-shape] 번호 사정 읽기 실패:', err);
    return null;
  }
}

/**
 * [hwpx-cowork] 2026-12-03 왼쪽 여백 줄이기/늘리기·첫 줄 들여쓰기/내어쓰기(한/글 도구 상자 > 서식, 액션 ParagraphShapeDecreaseLeftMargin·
 * IncreaseLeftMargin·IndentPositive·IndentNegative — 감사 format-page-review.md '없음' 중). 한/글 액션 표: 들여쓰기·내어쓰기 = "첫 줄을 한 글자
 * 들여(내어) 씀". 여백 증감의 한 걸음은 공식 자료에 없어(미확인) 같은 '한 글자'(캐럿 글자 크기)로 둔다. 여백은 0 아래로 내리지 않는다.
 * 값 단위: getParaProperties 는 px(96dpi), applyParaFormat 은 HWPUNIT 2배(para-shape-dialog ptToRaw2x 와 같음).
 * 블록이면 캐럿 문단의 값을 기준으로 블록 문단 모두에 적용한다(문단마다 따로 더하지 않음).
 *
 * [hwpx-cowork] 2026-12-10 한/글 2022 실측(숨은 한/글 — 캐럿·글 선택·셀 블록, 10pt·15pt 글): 네 액션 모두 한 걸음이 1pt
 * (HWPX 기본값 ±200 = HWPUNIT 100 의 2배)이고, 문단마다 **그 문단의 값에서** 더하며, 왼쪽 여백은 0 아래(−1pt)로도 내려간다.
 * 엔진이 단계 키를 받으면(supportsFormatSteps) marginLeftStep·indentStep 으로 보낸다. 옛 엔진만 아래 종전 길.
 */
/**
 * [hwpx-cowork] 2026-12-10 한/글 2022 실측: 줄 간격 늘리기/줄이기는 문단마다 그 문단 값에서 한 걸음(비율 ±10%,
 * 고정 값·여백만·최소는 종류를 지키고 ±1pt)이다. 종전에는 캐럿 문단 값 ± 10 을 모든 문단에 비율로 걸었다.
 * 단계 키를 받는 엔진이면 보내고 true, 옛 엔진이면 false(명령의 종전 길 — 하한 5%·상한 500%, issue #3009).
 */
function stepLineSpacing(services: Parameters<CommandDef['execute']>[0], dir: 1 | -1): boolean {
  const ih = services.getInputHandler();
  if (!ih || !services.wasm.supportsFormatSteps?.()) return false;
  ih.applyParaPropsAtCursor({ lineSpacingStep: dir * 10 } as never);
  return true;
}
const PARA_STEP_RAW2X = 200; // 1pt = HWPUNIT 100 × 2 (모델·HWPX 기본값 단위)
function stepParaIndent(services: Parameters<CommandDef['execute']>[0], kind: 'margin' | 'indent', dir: 1 | -1): void {
  const ih = services.getInputHandler();
  if (!ih) return;
  try {
    if (services.wasm.supportsFormatSteps?.()) {
      ih.applyParaPropsAtCursor((kind === 'margin'
        ? { marginLeftStep: dir * PARA_STEP_RAW2X }
        : { indentStep: dir * PARA_STEP_RAW2X }) as never);
      return;
    }
    const p = ih.getParaProperties();
    const c = ih.getCharProperties();
    const oneChar = Math.max(100, Math.round(c.fontSize ?? 1000)) * 2; // 글자 크기(HWPUNIT) × 2 = 한 글자
    const raw2x = (px: number | undefined) => Math.round((px ?? 0) * 150);
    if (kind === 'margin') {
      const next = Math.max(0, raw2x(p.marginLeft) + dir * oneChar);
      if (next !== raw2x(p.marginLeft)) ih.applyParaPropsAtCursor({ marginLeft: next });
    } else {
      ih.applyParaPropsAtCursor({ indent: raw2x(p.indent) + dir * oneChar });
    }
  } catch (err) {
    console.warn('[format:para-indent] 여백·들여쓰기 바꾸기 실패:', err);
  }
}

/**
 * [hwpx-cowork] 2026-12-03 문단 번호 '새 번호로 시작'(한/글 PutNewParaNumber — 도구 상자 > 서식 > 문단 번호). 번호 문단에서만:
 * 지금 모양 그대로 시작 번호 1 의 새 정의를 만들어 이 문단과, 뒤로 같은 정의를 쓰는 번호 문단들(다른 번호 정의 문단을 만나기 전까지)에 준다
 * — 번호 이어짐이 정의 id 로만 갈리므로(numbering-plan.ts 머리 주석) 뒤 문단도 새 목록으로 옮겨야 '이 문단부터 다시'가 된다.
 * 본문 문단만(칸·머리말·각주 안은 막고 알림). 되돌리기 한 번(snapshot).
 */
function restartParaNumber(services: Parameters<CommandDef['execute']>[0]): void {
  const ih = services.getInputHandler();
  if (!ih || !hasH2022Format(services.wasm)) return;
  const cursor = (ih as any).cursor;
  const cur = ih.getCursorPosition();
  if (cur.parentParaIndex !== undefined || cursor?.isInHeaderFooter?.() || cursor?.isInFootnote?.()) {
    showToast({ message: '새 번호로 시작은 본문 번호 문단에서만 됩니다.' });
    return;
  }
  const props = services.wasm.getParaPropertiesAt(cur.sectionIndex, cur.paragraphIndex);
  const oldId = props.numberingId ?? 0;
  if (props.headType !== 'Number' || !(oldId > 0)) {
    showToast({ message: '번호 문단이 아닙니다.' });
    return;
  }
  try {
    const def = numberingDefFromDetail(services.wasm.getNumberingDetail(oldId));
    ih.executeOperation({
      kind: 'snapshot',
      operationType: 'newParaNumber',
      operation: (wasm) => {
        const id = wasm.createNumbering(JSON.stringify({ levelFormats: def.levelFormats, numberFormats: def.numberFormats, startNumber: 1 }));
        if (!(id > 0)) return null;
        const secCount = wasm.getSectionCount();
        let stop = false;
        for (let sec = cur.sectionIndex; sec < secCount && !stop; sec++) {
          const n = wasm.getParagraphCount(sec);
          for (let p = sec === cur.sectionIndex ? cur.paragraphIndex : 0; p < n; p++) {
            const pp = wasm.getParaPropertiesAt(sec, p);
            if (pp.headType !== 'Number') continue;
            if (pp.numberingId !== oldId) { stop = true; break; }
            wasm.applyParaFormat(sec, p, JSON.stringify({ numberingId: id }));
          }
        }
        return cur;
      },
      meta: { actionId: 'format:new-para-number', domain: 'paraFormat', refresh: 'full', dirtyScope: 'document' },
    });
  } catch (err) {
    console.warn('[format:new-para-number] 새 번호로 시작 실패:', err);
  }
}

/**
 * [hwpx-cowork] 2026-12-03 서식 > 개요 번호 모양(한/글 MultiLevelDlg — SecDef OutlineShape=NumberingShape, 감사 '없음' 필요도 상).
 * 구역의 개요 번호 정의(secPr outlineShapeIDRef)를 문단 번호 사용자 정의 창(10수준)으로 고친다. 정의가 없으면(0) 엔진이 쓰는 한컴 내장 기본
 * (renderer/layout/utils.rs default_outline_numbering — 전 수준 ^N·자동 내어쓰기·거리 50%)에서 시작한다.
 * 개요 번호 정의는 문서가 함께 쓰는 하나라 정의가 있으면 그 자리에서 고친다(엔진 replaceNumberingEx — 한/글이 고치는지 새로 만드는지는
 * 미실측; 같은 정의를 문단 번호가 함께 쓰면 그 번호도 바뀐다). 정의가 없으면(0) 새로 만들어 지금 구역(과 0 을 쓰던 구역)의 outlineNumberingId 로
 * 건다(엔진 setSectionDef — HWPX secPr outlineShapeIDRef 로 저장).
 * 되돌리기 한 번(snapshot).
 */
function openOutlineNumberShape(services: Parameters<CommandDef['execute']>[0]): void {
  const ih = services.getInputHandler();
  if (!ih || !hasH2022Format(services.wasm)) return;
  const wasm0 = services.wasm;
  const sec = ih.getPosition().sectionIndex;
  const sd = wasm0.getSectionDef(sec);
  const oldId = (sd.outlineNumberingId ?? 0) as number;
  let rows;
  try {
    rows = oldId > 0
      ? numberingRowsFromEngine(wasm0.getNumberingDetail(oldId), 10)
      : Array.from({ length: 10 }, () => ({ format: '^N', numFormat: 0, start: 1, align: 0, useInstWidth: true, autoIndent: true, widthAdjust: 0, textOffsetType: 0, textOffset: 50 }));
  } catch (err) {
    console.warn('[format:outline-num-shape] 개요 번호 읽기 실패:', err);
    return;
  }
  const dlg = new NumberingCustomDialog(rows as never, '개요 번호 모양');
  dlg.onDone = (picked) => {
    ih.executeOperation({
      kind: 'snapshot',
      operationType: 'outlineNumberShape',
      operation: (wasm) => {
        // 정의가 있으면 그 자리에서 고친다 — 개요 문단은 문단 모양의 번호(heading idRef)를 먼저 읽으므로(엔진 resolve_numbering_id)
        // 새 정의만 만들어 구역이 가리키게 해서는 한/글이 저장한 문서의 개요 번호가 바뀌지 않는다.
        if (oldId > 0) {
          const r = wasm.replaceNumberingEx(oldId, numberingRowsToEngine(picked));
          if (r) return ih.getCursorPosition();
          showToast({ message: '이 엔진은 개요 번호 고치기를 지원하지 않습니다.' });
          return null;
        }
        const id = wasm.createNumberingEx(numberingRowsToEngine(picked)).id;
        if (!(id > 0)) return null;
        for (let s = 0; s < wasm.getSectionCount(); s++) {
          const def = wasm.getSectionDef(s);
          if (s === sec || (def.outlineNumberingId ?? 0) === oldId) wasm.setSectionDef(s, { ...def, outlineNumberingId: id });
        }
        return ih.getCursorPosition();
      },
      meta: { actionId: 'format:outline-num-shape', domain: 'paraFormat', refresh: 'full', dirtyScope: 'document' },
    });
  };
  dlg.show();
}

/**
 * [hwpx-cowork] 형광펜 이동(한/글 MarkPenNext/Prev, 2022 실측, 2026-11-12):
 * 다음/이전 형광펜 범위를 블록으로 고르고 캐럿은 그 끝, 끝에 닿으면 처음(마지막)으로 돌아간다. 본문만(한/글 실측 범위).
 */
function moveToMarkpen(services: Parameters<CommandDef['execute']>[0], dir: 1 | -1): void {
  const ih = services.getInputHandler();
  if (!ih || !hasH2022Format(services.wasm)) return;
  const cursor = (ih as any).cursor;
  if (cursor?.isInHeaderFooter?.() || cursor?.isInFootnote?.()) return;
  const sel = cursor?.getSelectionOrdered?.();
  const cur = sel ? sel.start : ih.getCursorPosition();
  const at = { sec: cur.sectionIndex, para: cur.parentParaIndex ?? cur.paragraphIndex, offset: cur.parentParaIndex !== undefined ? 0 : cur.charOffset };
  const ranges: Array<{ sec: number; para: number; start: number; end: number }> = [];
  for (let s = 0; s < services.wasm.getSectionCount(); s++) {
    for (const r of services.wasm.getMarkpenRanges(s).ranges) ranges.push({ sec: s, para: r.para, start: r.start, end: r.end });
  }
  const r = pickMarkpenRange(ranges, at, dir);
  if (!r) return;
  const start = { sectionIndex: r.sec, paragraphIndex: r.para, charOffset: r.start };
  cursor?.clearSelection?.();
  ih.moveCursorTo(start);
  cursor?.setAnchor?.();
  cursor?.moveTo?.({ ...start, charOffset: r.end });
  (ih as any).updateCaret?.();
}

export const formatCommands: CommandDef[] = [
  {
    id: 'format:bold',
    label: t('command.format.bold.registryLabel'),
    shortcutLabel: 'Ctrl+B',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('bold');
    },
  },
  {
    id: 'format:italic',
    label: t('command.format.italic.label'),
    shortcutLabel: 'Ctrl+I',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('italic');
    },
  },
  {
    id: 'format:underline',
    label: t('command.format.underline.label'),
    shortcutLabel: 'Ctrl+U',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('underline');
    },
  },
  {
    id: 'format:strikethrough',
    label: t('command.format.strikethrough.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('strikethrough');
    },
  },
  // 양각/음각/외곽선/위첨자/아래첨자
  {
    id: 'format:emboss',
    label: t('command.format.emboss.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('emboss');
    },
  },
  {
    id: 'format:engrave',
    label: t('command.format.engrave.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('engrave');
    },
  },
  {
    id: 'format:outline',
    label: t('command.format.outline.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('outline');
    },
  },
  {
    id: 'format:superscript',
    shortcutLabel: 'Alt+Shift+P',
    label: t('command.format.superscript.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('superscript');
    },
  },
  {
    id: 'format:subscript',
    shortcutLabel: 'Alt+Shift+S',
    label: t('command.format.subscript.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleFormat('subscript');
    },
  },
  // 줄 간격
  {
    id: 'format:line-spacing',
    label: t('command.format.lineSpacing.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services, params) {
      const value = params?.value as number | undefined;
      if (value === undefined) return;
      services.getInputHandler()?.setLineSpacing(value);
    },
  },
  // 줄 간격 줄이기 (Alt+Shift+A)
  {
    id: 'format:line-spacing-decrease',
    label: t('command.format.lineSpacingDecrease.registryLabel'),
    shortcutLabel: 'Alt+Shift+A',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih || stepLineSpacing(services, -1)) return;
      const props = ih.getParaProperties();
      const current = props?.lineSpacing ?? 160;
      // toolbar.ts ▼ 버튼과 동일하게 5%로 하한 clamp (issue #3009)
      const newValue = Math.max(5, current - 10);
      ih.setLineSpacing(newValue);
    },
  },
  // 줄 간격 늘리기 (Alt+Shift+Z)
  {
    id: 'format:line-spacing-increase',
    label: t('command.format.lineSpacingIncrease.registryLabel'),
    shortcutLabel: 'Alt+Shift+Z',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih || stepLineSpacing(services, 1)) return;
      const props = ih.getParaProperties();
      const current = props?.lineSpacing ?? 160;
      const newValue = Math.min(500, current + 10);
      ih.setLineSpacing(newValue);
    },
  },
  // 글꼴 크기 크게 (Alt+Shift+E)
  {
    id: 'format:font-size-increase',
    label: t('command.format.fontSizeIncrease.registryLabel'),
    shortcutLabel: 'Alt+Shift+E',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.adjustFontSize(100); // +1pt
    },
  },
  // 글꼴 크기 작게 (Alt+Shift+R)
  {
    id: 'format:font-size-decrease',
    label: t('command.format.fontSizeDecrease.registryLabel'),
    shortcutLabel: 'Alt+Shift+R',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.adjustFontSize(-100); // -1pt
    },
  },
  // 장평 줄이기 (Shift+Alt+J)
  {
    id: 'format:char-ratio-decrease',
    label: t('command.format.charRatioDecrease.registryLabel'),
    shortcutLabel: 'Shift+Alt+J',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.adjustCharRatio(-1);
    },
  },
  // 장평 늘리기 (Shift+Alt+K)
  {
    id: 'format:char-ratio-increase',
    label: t('command.format.charRatioIncrease.registryLabel'),
    shortcutLabel: 'Shift+Alt+K',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.adjustCharRatio(1);
    },
  },
  // 자간 줄이기 (Shift+Alt+N)
  {
    id: 'format:char-spacing-decrease',
    label: t('command.format.charSpacingDecrease.registryLabel'),
    shortcutLabel: 'Shift+Alt+N',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.adjustCharSpacing(-1);
    },
  },
  // 자간 늘리기 (Shift+Alt+W)
  {
    id: 'format:char-spacing-increase',
    label: t('command.format.charSpacingIncrease.registryLabel'),
    shortcutLabel: 'Shift+Alt+W',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.adjustCharSpacing(1);
    },
  },
  // 문단 정렬
  {
    id: 'format:align-left',
    label: t('command.format.alignLeft.label'),
    shortcutLabel: 'Ctrl+Shift+L',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.applyParaAlign('left');
    },
  },
  {
    id: 'format:align-center',
    label: t('command.format.alignCenter.label'),
    shortcutLabel: 'Alt+Shift+C',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.applyParaAlign('center');
    },
  },
  {
    id: 'format:align-right',
    label: t('command.format.alignRight.label'),
    shortcutLabel: 'Alt+Shift+H',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.applyParaAlign('right');
    },
  },
  {
    id: 'format:align-justify',
    label: t('command.format.alignJustify.label'),
    shortcutLabel: 'Ctrl+Shift+M',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.applyParaAlign('justify');
    },
  },
  {
    id: 'format:align-distribute',
    label: t('command.format.alignDistribute.label'),
    shortcutLabel: 'Alt+Shift+D',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.applyParaAlign('distribute');
    },
  },
  {
    id: 'format:align-split',
    label: t('command.format.alignSplit.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.applyParaAlign('split');
    },
  },
  // 글자 모양 대화상자
  {
    id: 'format:char-shape',
    opensDialog: true,
    label: t('command.format.charShape.label'),
    icon: 'icon-char-shape',
    shortcutLabel: 'Alt+L',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const charProps = ih.getCharProperties();
      // [hwpx-cowork] 셀 블록(F5·마우스 끌기)에서는 글자 모양을 블록 칸 전부에 적용한다(한컴 셀 블록 Alt+L).
      const inCellBlock = ih.isInCellSelectionMode();
      // 대화상자 열기 전 선택 범위를 저장 (대화상자 조작 중 선택이 풀릴 수 있음)
      const savedSel = ih.getSelection();
      // [hwpx-cowork] 2026-12-02 블록이 없어도 연다 — 한/글은 캐럿 뒤 입력에 적용한다(감사 format-page-review.md D3).
      // 종전에는 여기서 돌아가 메뉴·Alt+L·우클릭 '글자 모양'이 아무 일도 하지 않았다. 적용은 아래 applyCharPropsToCurrentTarget(캐럿 대기 서식).
      const dialog = new CharShapeDialog(services.wasm, services.eventBus);
      dialog.onApply = (mods) => {
        // fontName → fontId, 언어별 fontNames → fontIds (WASM parse_char_shape_mods는 ID 만 인식) — [hwpx-cowork] 2026-12-02 감사 D4
        resolveCharDialogFonts(services.wasm, mods);
        if (inCellBlock || !savedSel) {
          ih.applyCharPropsToCurrentTarget(mods);
          return;
        }
        ih.applyCharPropsToRange(savedSel.start, savedSel.end, mods);
      };
      dialog.onClose = () => ih.focus();
      dialog.show(charProps);
    },
  },
  {
    id: 'format:para-shape',
    opensDialog: true,
    label: t('command.format.paraShape.label'),
    icon: 'icon-para-shape',
    shortcutLabel: 'Alt+T',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const paraProps = ih.getParaProperties();
      const sel = ih.getSelection();
      const curPos = ih.getCursorPosition();
      const range = sel ?? { start: curPos, end: curPos };
      const dialog = new ParaShapeDialog(services.wasm, services.eventBus);
      // [hwpx-cowork] 셀 블록이면 블록 칸 전부의 문단에 적용한다(applyParaFormat 은 셀 블록을 먼저 본다).
      const inCellBlock = ih.isInCellSelectionMode();
      dialog.onApply = (mods) => {
        if (inCellBlock && ih.isInCellSelectionMode()) {
          ih.applyParaPropsAtCursor(mods);
          return;
        }
        ih.applyParaPropsToRange(range.start, range.end, mods);
      };
      dialog.onClose = () => ih.focus();
      dialog.show(paraProps);
    },
  },
  {
    id: 'format:apply-style',
    label: t('command.format.applyStyle.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services, params) {
      const styleId = params?.styleId as number | undefined;
      if (styleId === undefined) return;
      services.getInputHandler()?.applyStyle(styleId);
    },
  },
  ...styleShortcutCommands,
  {
    id: 'format:toggle-numbering',
    label: t('command.format.toggleNumbering.registryLabel'),
    shortcutLabel: 'Ctrl+Shift+Insert',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      services.getInputHandler()?.toggleNumbering();
    },
  },
  {
    id: 'format:toggle-bullet',
    label: t('command.format.toggleBullet.registryLabel'),
    shortcutLabel: 'Ctrl+Shift+Delete',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services, params) {
      const bulletChar = params?.bulletChar as string | undefined;
      services.getInputHandler()?.toggleBullet(bulletChar);
    },
  },
  {
    id: 'format:apply-bullet',
    label: t('command.format.applyBullet.registryLabel'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services, params) {
      const bulletChar = params?.bulletChar as string | undefined;
      if (!bulletChar) return;
      services.getInputHandler()?.applyBullet(bulletChar);
    },
  },
  {
    id: 'format:para-num-shape',
    opensDialog: true,
    label: t('command.format.paraNumShape.label'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      // 현재 문단의 번호 정보 전달
      const props = ih.getParaProperties();
      const dialog = new NumberingDialog(services.wasm, services.eventBus);
      dialog.currentHeadType = props.headType ?? 'None';
      dialog.currentNumberingId = props.numberingId ?? 0;
      // [hwpx-cowork] 2026-12-03 시작 번호 방식 초기값은 문서에서 읽는다(감사 D2 ④: 종전 getParaPropertiesAt 에 없는 칸을 읽어 늘 0).
      const numCtx = numberingContext(services, ih);
      const curNid = props.headType === 'Number' ? (props.numberingId ?? 0) : 0;
      dialog.currentRestartMode = numCtx ? inferRestartMode(curNid, numCtx.prevIds) : 0;
      if (numCtx && curNid > 0) {
        const def = numCtx.defs.find((d) => d.id === curNid);
        if (def) { dialog.currentShape = def; dialog.currentStartNumber = def.start; }
      }
      // Bullet일 때 현재 bullet 문자 전달
      if (props.headType === 'Bullet' && props.numberingId && props.numberingId > 0) {
        try {
          const bullets = services.wasm.getBulletList();
          const b = bullets.find((item: any) => item.id === props.numberingId);
          if (b) {
            // rawCode(PUA 원본)로 프리셋 매칭, 없으면 mapped char 사용
            const rawChar = b.rawCode ? String.fromCodePoint(b.rawCode) : b.char;
            dialog.currentBulletChar = rawChar;
          }
        } catch { /* ignore */ }
      }
      dialog.onApply = (nid, restartMode, startNum) => {
        if (nid === 0) {
          // "(없음)": 번호 해제
          ih.applyParaPropsAtCursor({ headType: 'None', numberingId: 0 });
        } else if (restartMode === 0) {
          // "앞 번호 이어": 이전 번호 문단의 numbering_id를 찾아서 적용
          const prevNid = (props as any).numberingId ?? nid;
          ih.applyNumbering(prevNid > 0 ? prevNid : nid);
        } else if (restartMode === 2) {
          // "새 번호 시작": 새 Numbering 정의 적용 (다른 numbering_id)
          ih.applyNumbering(nid);
        } else {
          // "이전 번호 이어": 현재 numbering_id 유지
          ih.applyNumbering(nid);
        }
      };
      // [hwpx-cowork] 2026-12-03 감사 D2: 같은 모양 정의 재사용·세 갈래(numbering-plan.ts planNumbering)·번호 문단의 모양 바꾸기.
      // 새 정의는 되돌리기 기록(snapshot) 안에서 만든다. 이미 번호 문단이면 수준(paraLevel)은 그대로 둔다.
      if (numCtx) {
        dialog.onApplyShape = (shape, restartMode, startNum) => {
          const ctxNow = numberingContext(services, ih) ?? numCtx;
          const plan = planNumbering({ mode: restartMode, shape, startNumber: startNum, currentId: curNid, prevIds: ctxNow.prevIds, defs: ctxNow.defs });
          let id = plan.kind === 'use' ? plan.id : 0;
          if (plan.kind === 'create') {
            ih.executeOperation({
              kind: 'snapshot',
              operationType: 'createNumbering',
              operation: (wasm) => {
                id = wasm.createNumbering(JSON.stringify({ levelFormats: plan.shape.levelFormats, numberFormats: plan.shape.numberFormats, startNumber: plan.start }));
                return ih.getCursorPosition();
              },
              meta: { actionId: 'format:para-num-shape', domain: 'paraFormat', refresh: 'full', dirtyScope: 'document' },
            });
          }
          if (!(id > 0)) return;
          if (curNid > 0) ih.applyParaPropsAtCursor({ headType: 'Number', numberingId: id });
          else ih.applyNumbering(id);
        };
      }
      dialog.onApplyBullet = (bulletChar) => {
        ih.applyBullet(bulletChar);
      };
      // [hwpx-cowork] 문단 번호 사용자 정의(h2022-format): 새 번호 정의를 snapshot 으로 만들고(되돌리기에 남는다) 그 번호를 적용한다
      if (hasH2022Format(services.wasm)) {
        dialog.onCustom = (rows) => {
          let id = 0;
          ih.executeOperation({
            kind: 'snapshot',
            operationType: 'createNumbering',
            operation: (wasm) => {
              id = wasm.createNumberingEx(numberingRowsToEngine(rows)).id;
              return ih.getCursorPosition();
            },
            meta: { actionId: 'format:para-num-shape', domain: 'paraFormat', refresh: 'full', dirtyScope: 'document' },
          });
          if (id > 0) ih.applyNumbering(id);
        };
      }
      dialog.onClose = () => ih.focus();
      dialog.show();
    },
  },
  {
    id: 'format:bullet-shape',
    label: t('command.format.bulletShape.label'),
    canExecute: (ctx) => ctx.hasDocument,
    execute(services, params) {
      services.eventBus.emit('open-bullet-picker', params?.anchorEl);
    },
  },
  // [hwpx-cowork] 형광펜 지우기(한/글 MarkPenDelete 실측: 블록 범위만 지우고 블록이 없으면 아무것도 안 한다)·이동(MarkPenNext/Prev).
  // 한/글 2022 메뉴·도구 상자·단축키 자료에는 이 셋이 없다(액션만 — data/hangul2022_menu.json·official_actions) — 서식 메뉴에만 둔다.
  {
    id: 'format:markpen-delete',
    label: '형광펜 지우기',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih || !hasH2022Format(services.wasm)) return;
      applyMarkpenSelection(ih as never, '');
    },
  },
  {
    id: 'format:markpen-next',
    label: '다음 형광펜',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) { moveToMarkpen(services, 1); },
  },
  {
    id: 'format:markpen-prev',
    label: '이전 형광펜',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) { moveToMarkpen(services, -1); },
  },
  // [hwpx-cowork] 개요 적용/해제(한/글 ToggleOutlineNumber, Ctrl+Insert) — 한/글 COM PutOutlineNumber 실측(2026-11-11):
  // 한 번 = '개요 1' 스타일, 개요 문단에서 다시 = '바탕글'. 표 칸에서도 같은 스타일 적용 경로(applyStyle)를 쓴다.
  {
    id: 'format:outline-toggle',
    label: '개요 적용/해제',
    shortcutLabel: 'Ctrl+Insert',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      try {
        const pos = ih.getCursorPosition();
        const style = pos.parentParaIndex !== undefined
          ? services.wasm.getCellStyleAt(pos.sectionIndex, pos.parentParaIndex!, pos.controlIndex!, pos.cellIndex!, pos.cellParaIndex!)
          : services.wasm.getStyleAt(pos.sectionIndex, pos.paragraphIndex);
        const styles = services.wasm.getStyleList();
        const isOutline = /^개요\s*\d$/.test(style.name);
        const target = isOutline
          ? styles.find((s: { id: number; name: string }) => s.name === '바탕글') ?? styles[0]
          : styles.find((s: { id: number; name: string }) => /^개요\s*1$/.test(s.name));
        if (target) ih.applyStyle(target.id);
      } catch (err) {
        console.warn('[format:outline-toggle] 개요 적용/해제 실패:', err);
      }
    },
  },
  {
    id: 'format:level-increase',
    label: t('command.format.levelIncrease.label'),
    shortcutLabel: 'Ctrl+Num -',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      changeLevel(services, -1);
    },
  },
  {
    id: 'format:level-decrease',
    label: t('command.format.levelDecrease.label'),
    shortcutLabel: 'Ctrl+Num +',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      changeLevel(services, 1);
    },
  },
  // [hwpx-cowork] 2026-12-03 한/글 도구 상자 > 서식: 왼쪽 여백 줄이기/늘리기·첫 줄 들여쓰기/내어쓰기·문단 번호 새 번호로 시작(감사 '없음')
  {
    id: 'format:outline-num-shape',
    shortcutLabel: 'Ctrl+K,O',
    opensDialog: true,
    label: '개요 번호 모양',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) { openOutlineNumberShape(services); },
  },
  {
    id: 'format:left-margin-decrease',
    shortcutLabel: 'Ctrl+Alt+F5',
    label: '왼쪽 여백 줄이기',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) { stepParaIndent(services, 'margin', -1); },
  },
  {
    id: 'format:left-margin-increase',
    shortcutLabel: 'Ctrl+Alt+F6',
    label: '왼쪽 여백 늘리기',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) { stepParaIndent(services, 'margin', 1); },
  },
  {
    id: 'format:first-line-indent',
    shortcutLabel: 'Ctrl+F6',
    label: '첫 줄 들여쓰기',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) { stepParaIndent(services, 'indent', 1); },
  },
  {
    id: 'format:first-line-outdent',
    shortcutLabel: 'Ctrl+F5',
    label: '첫 줄 내어쓰기',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) { stepParaIndent(services, 'indent', -1); },
  },
  {
    id: 'format:new-para-number',
    shortcutLabel: 'Alt+Shift+Insert',
    label: '문단 번호 새 번호로 시작',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) { restartParaNumber(services); },
  },
  // 스타일 대화상자
  {
    id: 'format:style-dialog',
    opensDialog: true,
    label: t('command.format.styleDialog.label'),
    shortcutLabel: 'F6',
    canExecute: (ctx) => ctx.hasDocument,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;
      const dialog = new StyleDialog(services.wasm, services.eventBus, services);

      // 편집 요청
      dialog.onEditRequest = (styleId: number) => {
        const styles = services.wasm.getStyleList();
        const style = styles.find((s: { id: number }) => s.id === styleId);
        if (!style) return;
        const editDlg = new StyleEditDialog(services.wasm, services.eventBus, 'edit', {
          id: style.id, name: style.name, englishName: style.englishName,
          type: style.type, nextStyleId: style.nextStyleId,
        }, undefined, services);
        editDlg.onSave = () => dialog.refresh();
        editDlg.show();
      };

      // 추가 요청
      dialog.onAddRequest = () => {
        let baseInfo = {};
        try {
          baseInfo = {
            charProps: ih.getCharProperties(),
            paraProps: ih.getParaProperties(),
          };
        } catch {
          baseInfo = {};
        }
        const addDlg = new StyleEditDialog(services.wasm, services.eventBus, 'add', undefined, baseInfo, services);
        addDlg.onSave = () => dialog.refresh();
        addDlg.show();
      };

      // 설정(적용)
      dialog.onApply = (styleId: number) => {
        ih.applyStyle(styleId);
      };
      dialog.onClose = () => ih.focus();

      const curStyleId = ih.getCurrentStyleId();
      dialog.show();
      dialog.setCurrentStyleId(curStyleId);
    },
  },
  {
    id: 'format:object-properties',
    opensDialog: true,
    label: t('command.format.objectProperties.label'),
    icon: 'icon-obj-props',
    shortcutLabel: 'P',
    canExecute: (ctx) => ctx.inPictureObjectSelection || ctx.inTableObjectSelection,
    execute(services) {
      const ih = services.getInputHandler();
      if (!ih) return;

      // 그림/도형 선택 시
      if (ih.isInPictureObjectSelection()) {
        // [hwpx-cowork] 셀·글상자 안 개체도 선택한 경로를 그대로 개체 속성에 전달한다.
        runEditorCommand(services, 'insert:picture-props');
        return;
      }

      // 표 선택 시
      if (ih.isInTableObjectSelection()) {
        // [hwpx-cowork] 표 테두리를 눌러 고른 표는 캐럿이 표 밖이다 — 캐럿 칸 대신 선택한 표를 쓴다
        // (table:cell-props 와 같은 기준). 종전에는 이 경우 대화상자가 조용히 열리지 않았다.
        const ref = ih.getSelectedTableRef();
        if (!ref) return;
        const tableCtx = { sec: ref.sec, ppi: ref.ppi, ci: ref.ci };
        const dialog = new TableCellPropsDialog(services.wasm, services.eventBus, tableCtx, 0, 'table', services);
        dialog.show();
      }
    },
  },
];
