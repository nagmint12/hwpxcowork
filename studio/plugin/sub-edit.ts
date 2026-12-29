/**
 * [hwpx-cowork] 2026-12-29 문서를 다시 실을 때(남의 고침 맞추기·저장 뒤 서식 맞추기) 머리말/꼬리말·각주 안에서 고치던 자리를 되살린다.
 *
 * 본문 자리는 기준 ref 로 옮겨 되살리지만(web/editor.js restoreCaret) 머리말·각주 안은 기준 ref 가 없어 아무것도 되살리지 않았다 —
 * 포커스도 돌아오지 않아 그 뒤에 친 글과 Shift+Esc 가 모두 사라졌다. 자리는 엔진 번호 그대로 두고, 다시 연 문서에 그 머리말·각주가
 * 없거나 그 문단의 글이 달라졌으면 되살리지 않는다(엉뚱한 자리에 글이 들어가지 않게).
 */
import type { WasmBridge } from '@/core/wasm-bridge';
import type { EventBus } from '@/core/event-bus';
import type { InputHandler } from '@/engine/input-handler';
import { emitHeaderFooterModeChanged } from '@/engine/header-footer-mode';
import { cursorOf, refreshCaret } from './internals';
import { cpLen } from './util';

export type SubEditSpot =
  | { mode: 'headerFooter'; isHeader: boolean; sec: number; applyTo: number; para: number; offset: number; page: number; text: string }
  | { mode: 'footnote'; sec: number; para: number; ctrl: number; index: number; inner: number; offset: number; page: number; text: string };

function hfText(wasm: WasmBridge, s: { sec: number; isHeader: boolean; applyTo: number; para: number }): string | null {
  if (!JSON.parse(wasm.getHeaderFooter(s.sec, s.isHeader, s.applyTo)).exists) return null;
  const info = JSON.parse(wasm.getHeaderFooterParaInfo(s.sec, s.isHeader, s.applyTo, s.para));
  return typeof info.text === 'string' ? info.text : null;
}
function noteText(wasm: WasmBridge, s: { sec: number; para: number; ctrl: number; inner: number }): string | null {
  return wasm.getFootnoteInfo(s.sec, s.para, s.ctrl).texts[s.inner] ?? null;
}

/** 지금 고치는 머리말·각주 자리. 본문이면 null */
export function subEditSpot(ih: InputHandler | null, wasm: WasmBridge | null | undefined): SubEditSpot | null {
  const c = cursorOf(ih);
  if (!c || !wasm) return null;
  if (c.isInHeaderFooter()) {
    const at = { sec: c.hfSectionIdx, isHeader: c.headerFooterMode === 'header', applyTo: c.hfApplyTo, para: c.hfParaIdx };
    return { mode: 'headerFooter', ...at, offset: c.hfCharOffset, page: c.rect?.pageIndex ?? -1, text: hfText(wasm, at) ?? '' };
  }
  if (c.isInFootnote()) {
    const at = { sec: c.fnSectionIdx, para: c.fnParaIdx, ctrl: c.fnControlIdx, inner: c.fnInnerParaIdx };
    return { mode: 'footnote', ...at, index: c.fnFootnoteIndex, offset: c.fnCharOffset, page: c.fnPageNum, text: noteText(wasm, at) ?? '' };
  }
  return null;
}

/** 다시 연 문서에서 그 자리로 — 되살렸으면 true */
export function restoreSubEdit(ih: InputHandler | null, wasm: WasmBridge | null | undefined, bus: EventBus | null | undefined, spot: SubEditSpot): boolean {
  const c = cursorOf(ih);
  if (!ih || !c || !wasm || !bus || c.isInHeaderFooter() || c.isInFootnote()) return false;
  if (spot.mode === 'headerFooter') {
    if (hfText(wasm, spot) !== spot.text) return false;
    c.enterHeaderFooterMode(spot.isHeader, spot.sec, spot.applyTo, spot.page);
    c.setHfCursorPosition(spot.para, Math.min(spot.offset, cpLen(spot.text)));
    emitHeaderFooterModeChanged(bus, c as unknown as Parameters<typeof emitHeaderFooterModeChanged>[1]);
  } else {
    if (noteText(wasm, spot) !== spot.text) return false;
    const info = wasm.getNoteEditInfo(spot.sec, spot.para, spot.ctrl);
    if (!info?.ok) return false;
    c.enterFootnoteMode(spot.sec, spot.para, spot.ctrl, info.footnoteIndex, info.pageNum);
    c.setFnCursorPosition(spot.inner, Math.min(spot.offset, cpLen(spot.text)));
    bus.emit('footnoteModeChanged', true);
  }
  refreshCaret(ih);
  ih.focus();
  return true;
}
