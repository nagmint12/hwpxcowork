// 같은 출처 Studio의 확장 명령. 문서 변경은 메뉴 편집과 같은 snapshot/undo 및 공동 저장 경로를 탄다.
const commandId = 'ext:cowork.agency-macro';
const installed = new WeakSet();
const sourceCommands = new WeakSet();
const lookSources = new WeakSet();
const pageReaders = new WeakSet();
const need = (condition, message) => { if (!condition) throw new Error(message); };
const checked = (result, message) => { need(result?.ok === true, result?.error || message); return result; };

function tableCells(doc, ref) {
  const dims = JSON.parse(doc.getTableDimensions(...ref));
  const cells = [];
  const widths = Array(dims.colCount).fill(0);
  for (let i = 0; i < dims.cellCount; i++) {
    const cell = JSON.parse(doc.getCellInfo(...ref, i));
    const props = JSON.parse(doc.getCellProperties(...ref, i));
    need(cell.colSpan === 1 && (!widths[cell.col] || widths[cell.col] === props.width),
      '한 줄 맞춤은 열 경계가 일정한 표에서 쓸 수 있습니다. 가로로 합친 칸이 있는 표는 열 너비를 직접 조정해 주세요.');
    need(!props.textDirection && doc.getCellParagraphCount(...ref, i) === 1,
      '세로쓰기나 여러 문단이 든 칸은 너비만으로 한 줄에 맞출 수 없습니다.');
    widths[cell.col] = props.width;
    cells.push({ i, col: cell.col });
  }
  need(cells.length && widths.every(w => w > 0), '표의 열 너비를 읽을 수 없습니다.');
  return { cells, widths };
}

function singleLineColumns(doc, ref, cells, count) {
  const fits = Array(count).fill(true);
  for (const { i, col } of cells) {
    if (fits[col]) fits[col] = JSON.parse(doc.getLineInfoInCell(...ref, i, 0, 0)).lineCount === 1;
  }
  return fits;
}

function setWidths(doc, ref, cells, desired) {
  const updates = [];
  for (const { i, col } of cells) {
    const width = JSON.parse(doc.getCellProperties(...ref, i)).width;
    if (desired[col] !== width) updates.push({ cellIdx: i, widthDelta: desired[col] - width });
  }
  if (updates.length) checked(JSON.parse(doc.resizeTableCells(...ref, JSON.stringify(updates))), '열 너비를 바꾸지 못했습니다.');
}

// 각 열의 최소 폭을 엔진 재조판으로 동시에 이분 탐색한다. 탐색은 사본에서만 수행한다.
export function planSingleLineFit(raw, ref) {
  const { cells, widths } = tableCells(raw, ref);
  const count = widths.length;
  if (singleLineColumns(raw, ref, cells, count).every(Boolean)) return null;
  const total = widths.reduce((a, b) => a + b, 0);
  const probe = new raw.constructor(raw.exportHwpx());
  try {
    const low = widths.map(() => 0);
    const high = widths.map(() => total);
    while (high.some((hi, c) => hi - low[c] > 1)) {
      const trial = high.map((hi, c) => hi - low[c] > 1 ? Math.floor((hi + low[c]) / 2) : hi);
      setWidths(probe, ref, cells, trial);
      const fits = singleLineColumns(probe, ref, cells, count);
      for (const { i, col } of cells) {
        if (fits[col] && JSON.parse(probe.getCellProperties(...ref, i)).width > trial[col]) fits[col] = false;
      }
      for (let c = 0; c < count; c++) {
        if (high[c] - low[c] <= 1) continue;
        if (fits[c]) high[c] = trial[c]; else low[c] = trial[c];
      }
    }
    const spare = total - high.reduce((a, b) => a + b, 0);
    need(spare >= 0, '현재 표의 전체 너비로는 모든 칸을 한 줄에 맞출 수 없습니다.');
    // 각 열에 한 줄 몫을 먼저 주고 남는 지면은 열마다 고르게 나눈다.
    // 원래 비좁던 열도 여유가 생겨 다른 출력기의 글꼴 폭 차이를 흡수할 수 있다.
    let used = 0;
    const desired = high.map((min, c) => {
      const end = Math.round(spare * (c + 1) / count);
      const width = min + end - used;
      used = end;
      return width;
    });
    setWidths(probe, ref, cells, desired);
    need(singleLineColumns(probe, ref, cells, count).every(Boolean), '줄 바꿈이 남아 현재 표 너비로는 한 줄에 맞출 수 없습니다.');
    return { cells, desired, total: JSON.parse(raw.getTableProperties(...ref)).tableWidth };
  } finally { probe.free(); }
}

function prepareFitTable(wasm, ih, pos, ctx) {
  const table = ih.getSelectedTableRef();
  need((ctx.inTableObjectSelection && table && !table.cellPath?.length) ||
    (!ctx.inTableObjectSelection && ctx.inTable && pos.parentParaIndex !== undefined && (pos.cellPath?.length ?? 0) <= 1),
    '본문 표의 칸을 클릭하거나 표를 선택한 뒤 실행해 주세요.');
  const ref = ctx.inTableObjectSelection ? [table.sec, table.ppi, table.ci] : [pos.sectionIndex, pos.parentParaIndex, pos.controlIndex];
  const raw = wasm.borrowDocumentHandle();
  const plan = planSingleLineFit(raw, ref);
  if (!plan) return null;
  return () => {
    setWidths(raw, ref, plan.cells, plan.desired);
    need(JSON.parse(raw.getTableProperties(...ref)).tableWidth === plan.total &&
      singleLineColumns(raw, ref, plan.cells, plan.desired.length).every(Boolean), '편집기의 최종 표 폭과 줄 수를 확인하지 못했습니다.');
    return pos;
  };
}

function objectCellPath(p) {
  return p.cellPath ?? (p.cellIdx != null && p.outerTableControlIdx != null ?
    [{ controlIndex: p.outerTableControlIdx, cellIndex: p.cellIdx, cellParaIndex: p.cellParaIdx ?? 0 }] : []);
}

function preparePictureWidth(wasm, ih, pos, width) {
  const p = ih.getSelectedPictureRef();
  need(p?.type === 'image' && !p.headerFooter && !p.noteRef && !ih.isMultiPictureSelection(), '본문 또는 표 안의 그림 하나를 클릭한 뒤 실행해 주세요.');
  const path = objectCellPath(p);
  need(p.cellIdx == null || path.length, '표 안 그림의 위치를 확인할 수 없습니다.');
  const get = () => path?.length ? wasm.getCellPicturePropertiesByPath(p.sec, p.ppi, path, p.ci) : wasm.getPictureProperties(p.sec, p.ppi, p.ci);
  const before = get();
  need(width > 0 && before.width > 0 && before.height > 0, '그림의 크기를 읽을 수 없습니다.');
  if (before.width === width) return null;
  const patch = { width, height: Math.max(1, Math.round(before.height * width / before.width)) };
  return () => {
    checked(path?.length ? wasm.setCellPicturePropertiesByPath(p.sec, p.ppi, path, p.ci, patch) :
      wasm.setPictureProperties(p.sec, p.ppi, p.ci, patch), '그림 크기를 바꾸지 못했습니다.');
    const after = get();
    need(after.width === patch.width && after.height === patch.height, '요청한 크기를 이 그림에 적용할 수 없습니다.');
    return pos;
  };
}

// [hwpx-cowork] 2026-12-04 용지·여백 매크로: 커서가 있는 구역에 예시의 HWPUNIT 그대로(편집 용지 창과 같은 setPageDef — 제본 방식 binding 은 그대로).
// 서버가 준 값은 HWPX hp:pagePr·hp:margin 의 정수 HU 다. 넣은 뒤 다시 읽어 한 칸이라도 다르면 실패로 알린다(스냅샷 하나 — Ctrl+Z 한 번).
const PAGE_MARGINS = { left: 'marginLeft', right: 'marginRight', top: 'marginTop', bottom: 'marginBottom', header: 'marginHeader', footer: 'marginFooter', gutter: 'marginGutter' };
const hu = (v) => Number.isInteger(v) && v >= 0 && v <= 0x7fffffff;
function preparePageSetup(wasm, pos, v) {
  const sec = pos.sectionIndex;
  need(Number.isInteger(sec) && sec >= 0, '본문에서 매크로를 실행해 주세요.');
  const apply = preparePageSetupAt(wasm, sec, v);
  return apply && (() => { apply(); return pos; });
}
// 구역 sec 에 용지·여백 v 를 넣는 함수(같은 값이면 null) — 매크로 단추(커서 구역)와 지정 때 구역별 적용(applyPageSetups)이 함께 쓴다
function preparePageSetupAt(wasm, sec, v) {
  need(v?.kind === 'page_setup' && hu(v.width) && v.width > 0 && hu(v.height) && v.height > 0 && typeof v.landscape === 'boolean', '용지 설정을 읽을 수 없습니다.');
  const before = wasm.getPageDef(sec);
  const next = { ...before, width: v.width, height: v.height, landscape: v.landscape };
  for (const [k, field] of Object.entries(PAGE_MARGINS)) {
    if (v.margins?.[k] == null) continue;
    need(hu(v.margins[k]), '여백 값을 읽을 수 없습니다.');
    next[field] = v.margins[k];
  }
  const fields = ['width', 'height', 'landscape', ...Object.values(PAGE_MARGINS)];
  if (fields.every((f) => before[f] === next[f])) return null;
  return () => {
    const r = wasm.setPageDef(sec, next);
    need(r?.ok !== false, '용지를 바꾸지 못했습니다.');
    const after = wasm.getPageDef(sec);
    const bad = fields.filter((f) => after[f] !== next[f]);
    need(!bad.length, '용지 값을 그대로 넣지 못했습니다: ' + bad.join(', '));
  };
}

// [hwpx-cowork] 2026-12-15 기관 서식 지정 때 구역별 용지·여백(사용자 지시 — 스타일을 2번째부터 넣을 때처럼 묻고 적용):
// 문서의 구역마다 지금 용지·여백을 읽고(documentPages), 고른 구역마다 skill 예시 구역의 값을 넣는다(applyPageSetups — 스냅샷 하나, Ctrl+Z 한 번).
const pagesCommand = 'ext:cowork.agency-pages';
const pagesCommands = new WeakSet();
const PAGE_FIELDS = ['width', 'height', 'landscape', ...Object.values(PAGE_MARGINS)];
function installPagesCommand(automation) {
  if (pagesCommands.has(automation)) return;
  automation.registerCommand({
    id: pagesCommand, label: '기관 서식 구역별 용지·여백',
    canExecute: ctx => ctx.hasDocument,
    execute(services, args) {
      const wasm = services.wasm;
      if (args.mode === 'read') {
        const n = Number(wasm.getSectionCount?.()) || 0;
        args.out.sections = Array.from({ length: n }, (_, i) => { const d = wasm.getPageDef(i); return Object.fromEntries(PAGE_FIELDS.map((f) => [f, d[f]])); });
        return;
      }
      const ih = services.getInputHandler();
      need(ih && !automation.getContext().isFormMode, '지금은 이 문서를 편집할 수 없습니다.');
      const steps = (args.list || []).map(({ section, value }) => preparePageSetupAt(wasm, section, value)).filter(Boolean);
      args.out.changed = 0;
      if (!steps.length) return;
      ih.executeOperation({ kind: 'snapshot', operationType: pagesCommand, operation: () => {
        for (const f of steps) { f(); args.out.changed++; }
        return ih.getPosition();
      }});
      need(args.out.changed === steps.length, '편집기가 용지 바꾸기를 마치지 못했습니다.');
    },
  });
  pagesCommands.add(automation);
}
/** 지금 문서의 구역마다 용지·여백(HWPUNIT) → [{ width, height, landscape, marginLeft, … }] */
export function documentPages(automation) {
  need(automation, '편집기를 연 뒤 실행해 주세요.');
  installPagesCommand(automation);
  const out = {};
  const r = automation.execute(pagesCommand, { mode: 'read', out });
  need(r.ok, r.message?.replace(/^Error:\s*/, '') || '편집기에서 용지를 읽지 못했습니다.');
  return out.sections || [];
}
/** list = [{ section, value(page_setup 값) }] 를 스냅샷 하나로 넣는다 → 바뀐 구역 수 */
export function applyPageSetups(automation, list) {
  need(automation, '편집기를 연 뒤 실행해 주세요.');
  installPagesCommand(automation);
  const out = {};
  const r = automation.execute(pagesCommand, { mode: 'apply', list, out });
  need(r.ok, r.message?.replace(/^Error:\s*/, '') || '지금은 이 문서를 편집할 수 없습니다.');
  return out.changed || 0;
}

// [hwpx-cowork] 2026-12-04 쪽 번호 매크로: 커서가 있는 구역의 쪽 번호 매기기(쪽 번호 매기기 창과 같은 setPageNumbering) + 구역 시작 번호(hp:startNum page — 0 = 앞 구역에 이어).
const PAGE_NUM_POS = { NONE: 0, TOP_LEFT: 1, TOP_CENTER: 2, TOP_RIGHT: 3, BOTTOM_LEFT: 4, BOTTOM_CENTER: 5, BOTTOM_RIGHT: 6, OUTSIDE_TOP: 7, OUTSIDE_BOTTOM: 8, INSIDE_TOP: 9, INSIDE_BOTTOM: 10 };
const PAGE_NUM_FMT = { DIGIT: 0, CIRCLED_DIGIT: 1, ROMAN_CAPITAL: 2, ROMAN_SMALL: 3, LATIN_CAPITAL: 4, LATIN_SMALL: 5 };
function preparePageNumber(wasm, pos, v) {
  need(v?.kind === 'page_number' && Object.hasOwn(PAGE_NUM_POS, v.position) && Object.hasOwn(PAGE_NUM_FMT, v.format || 'DIGIT'), '쪽 번호 설정을 읽을 수 없습니다.');
  // 편집기의 쪽 번호는 줄표('-')만 장식 문자로 넣는다 — 다른 장식 문자는 바꾸어 넣지 않고 알린다
  need(!v.side_char || v.side_char === '-', '이 편집기는 줄표(-) 말고 다른 쪽 번호 장식 문자를 넣지 못합니다: ' + v.side_char);
  const start = v.start ?? 0;
  need(Number.isInteger(start) && start >= 0 && start <= 65535, '쪽 시작 번호를 읽을 수 없습니다.');
  const sec = pos.sectionIndex;
  need(Number.isInteger(sec) && sec >= 0, '본문에서 매크로를 실행해 주세요.');
  const want = { position: PAGE_NUM_POS[v.position], format: PAGE_NUM_FMT[v.format || 'DIGIT'], dash: v.side_char === '-' };
  const read = () => {
    const n = wasm.getPageNumbering(sec);
    return { exists: n.exists === true, position: Number(n.position) || 0, format: Number(n.format) || 0, dash: n.dash === true, pageNum: wasm.getSectionDef(sec).pageNum };
  };
  const now = read();
  const samePos = now.exists && now.position === want.position && (want.position === 0 || (now.format === want.format && now.dash === want.dash));
  if (samePos && now.pageNum === start) return null;
  return () => {
    if (!samePos) {
      const r = wasm.setPageNumbering(sec, want.position, want.format, want.dash, 0);
      need(r?.ok !== false, r?.error || '쪽 번호를 넣지 못했습니다.');
    }
    if (read().pageNum !== start) {
      const r = wasm.setSectionDef(sec, { ...wasm.getSectionDef(sec), pageNum: start });
      need(r?.ok !== false, '쪽 시작 번호를 바꾸지 못했습니다.');
    }
    const after = read();
    need(after.exists && after.position === want.position && (want.position === 0 || (after.format === want.format && after.dash === want.dash)) && after.pageNum === start,
      '쪽 번호를 그대로 넣지 못했습니다.');
    return pos;
  };
}

/** 지금 커서 구역의 용지·쪽 번호(HWPUNIT 그대로) — 매크로 실행 뒤 확인용 */
export function readPageSetup(automation) {
  need(automation, '편집기를 연 뒤 실행해 주세요.');
  const id = 'ext:cowork.agency-page-read';
  if (!pageReaders.has(automation)) {
    automation.registerCommand({
      id, label: '용지·쪽 번호 읽기', canExecute: ctx => ctx.hasDocument,
      execute(services, out) {
        const sec = services.getInputHandler()?.getCursorPosition()?.sectionIndex ?? 0;
        out.value = { section: sec, page: services.wasm.getPageDef(sec), numbering: services.wasm.getPageNumbering(sec), pageNum: services.wasm.getSectionDef(sec).pageNum };
      },
    });
    pageReaders.add(automation);
  }
  const out = {};
  automation.execute(id, out);
  return out.value;
}

// 줄 간격 'lead'(예: '0%') → applyParaFormat 값. 지금은 % 만 받는다(구역 첫 줄 = 조판 부호 줄)
function leadFormat(lead) {
  const m = /^(\d+(?:\.\d+)?)%$/.exec(String(lead ?? '').trim());
  return m ? { lineSpacing: Number(m[1]), lineSpacingType: 'Percent' } : null;
}

// [hwpx-cowork] 2026-12-04 넣을 자리(사용자 보고: 운영에서 매크로를 누르면 '할 수 없다' — 표 칸·개체를 고른 채 누르면 거절했다, 글이 든 문단 끝에서 누르면
// 뼈대 표가 그 문단 안으로 끼었다): 빈 본문 문단에 커서가 있으면 그 자리를 채우고, 그 밖(글 있는 문단·표 칸·표나 그림 선택·글 선택)은 그 본문 문단 뒤에 새 문단을 만들어 넣는다.
function insertionPoint(wasm, ih, pos, ctx) {
  const sec = pos.sectionIndex;
  let host = pos.parentParaIndex ?? pos.paragraphIndex;
  const table = ctx.inTableObjectSelection ? ih?.getSelectedTableRef?.() : null;
  const picture = ctx.inPictureObjectSelection ? ih?.getSelectedPictureRef?.() : null;
  if (table && Number.isInteger(table.ppi)) host = table.ppi;
  else if (picture && Number.isInteger(picture.ppi) && picture.cellIdx == null && !picture.headerFooter && !picture.noteRef) host = picture.ppi;
  need(Number.isInteger(host) && host >= 0, '본문에서 매크로를 실행해 주세요.');
  const plain = pos.parentParaIndex === undefined && !ctx.inTable && !table && !picture && !ctx.hasSelection;
  // 나눌 자리는 문단 끝의 논리 위치(표·그림 같은 조판 부호 칸 포함 — 글자 수만 세면 표만 든 문단을 표 앞에서 나눈다)
  const empty = wasm.getParagraphLength(sec, host) === 0 && wasm.getLogicalLength(sec, host) === 0;
  return plain && empty ? { sec, para: host, split: false } : { sec, para: host, offset: wasm.getLogicalLength(sec, host), split: true };
}

function prepareInsertion(wasm, ih, pos, ctx, kind, bytes, page, opts = {}) {
  need(['table', 'toc', 'skeleton'].includes(kind) && bytes instanceof Uint8Array, '매크로 조각을 읽을 수 없습니다.');
  const at = insertionPoint(wasm, ih, pos, ctx);
  // [hwpx-cowork] 2026-12-04 뼈대의 lead(구역 첫 줄 줄 간격): 구역 맨 앞의 빈 문단에 넣을 때만 그 첫 문단에 입힌다
  const lead = kind === 'skeleton' ? leadFormat(opts.lead) : null;
  const atLead = !!lead && !at.split && at.para === 0;
  return () => {
    let para = at.para;
    if (at.split) {
      const sp = JSON.parse(wasm.splitParagraph(at.sec, at.para, at.offset) || '{}');
      need(sp.ok !== false, sp.error || '새 문단을 만들지 못했습니다.');
      para = at.para + 1;
    }
    const r = checked(JSON.parse(wasm.pasteClipboardWithPage(at.sec, para, '[]', 0, bytes, page === 'source' ? 'source' : 'destination')), '서식을 넣지 못했습니다.');
    if (atLead) checked(JSON.parse(wasm.applyParaFormat(at.sec, 0, JSON.stringify(lead)) || '{"ok":true}'), '첫 줄 줄 간격을 맞추지 못했습니다.');
    return { sectionIndex: r.secIdx ?? at.sec, paragraphIndex: r.paraIdx, charOffset: r.charOffset };
  };
}

// [hwpx-cowork] 2026-12-04 표 꼴 입히기: 고른 본문 표를 지우고 서버가 다시 꾸민 표 조각을 그 자리(문단 안 글자 위치)에 붙인다 — 스냅샷 하나(Ctrl+Z 한 번)
function prepareTableLook(wasm, args) {
  const { ref, bytes } = args.payload || {};
  need(ref && bytes instanceof Uint8Array && bytes.length, '표 꼴 조각을 읽을 수 없습니다.');
  const raw = wasm.borrowDocumentHandle();
  let kind = null;
  try { kind = JSON.parse(raw.getObjectInfoH2022(ref.sec, ref.ppi, '[]', ref.ci)).kind; } catch { /* 없음 */ }
  need(kind === 'table' && tableOrdinal(raw, ref) === ref.ordinal, '그 사이 표가 바뀌었습니다. 표를 다시 선택한 뒤 실행해 주세요.');
  const offset = wasm.getControlTextPositions(ref.sec, ref.ppi)[ref.ci] ?? 0;
  return () => {
    const del = wasm.deleteTableControl(ref.sec, ref.ppi, ref.ci);
    need(del?.ok !== false, '원래 표를 지우지 못했습니다.');
    const r = checked(JSON.parse(wasm.pasteClipboardWithPage(ref.sec, ref.ppi, '[]', offset, bytes, 'destination')), '표 꼴을 넣지 못했습니다.');
    return { sectionIndex: r.secIdx ?? ref.sec, paragraphIndex: r.paraIdx ?? ref.ppi, charOffset: r.charOffset ?? 0 };
  };
}

// 문단 안 컨트롤 가운데 표만 센 차례(서버 표 열쇠 s{sec}/p{para}#t{n} 의 n)
function tableOrdinal(raw, ref) {
  let n = 0;
  for (let ci = 0; ci < ref.ci; ci++) {
    try { if (JSON.parse(raw.getObjectInfoH2022(ref.sec, ref.ppi, '[]', ci)).kind === 'table') n++; }
    catch { /* 개체 속성이 없는 조판 부호 */ }
  }
  return n;
}

// 표 꼴 입히기 전: 선택한 본문 표(표 선택 또는 본문 표 칸 안 커서, 중첩 표 아님)와 지금 문서 바이트
// [hwpx-cowork] 2026-12-04 optional: 표가 없으면 던지지 않고 { target:null, inTable } — 표 단추가 표 밖이면 표를 만든다(표 안의 표·캡션 등 표 안이면 종전 안내)
export function selectedBodyTable(automation, { optional = false } = {}) {
  need(automation, '편집기를 연 뒤 실행해 주세요.');
  const id = 'ext:cowork.agency-table-look-source';
  if (!lookSources.has(automation)) {
    automation.registerCommand({
      id, label: '표 꼴 대상 읽기', canExecute: ctx => ctx.hasDocument,
      execute(services, out) {
        const ih = services.getInputHandler();
        const ctx = automation.getContext();
        const pos = ih?.getCursorPosition();
        const table = ih?.getSelectedTableRef();
        out.inTable = !!(ctx.inTable || ctx.inTableObjectSelection);
        let ref = null;
        if (ctx.inTableObjectSelection && table && !table.cellPath?.length && !table.noteRef && !table.headerFooter) ref = { sec: table.sec, ppi: table.ppi, ci: table.ci };
        else if (!ctx.inTableObjectSelection && ctx.inTable && pos && pos.parentParaIndex !== undefined && pos.controlIndex !== undefined && (pos.cellPath?.length ?? 0) <= 1 && !ih.isInSeparateCaretSpace?.())
          ref = { sec: pos.sectionIndex, ppi: pos.parentParaIndex, ci: pos.controlIndex };
        if (!ref) return;
        const raw = services.wasm.borrowDocumentHandle();
        ref.ordinal = tableOrdinal(raw, ref);
        out.target = { ref, key: 's' + ref.sec + '/p' + ref.ppi + '#t' + ref.ordinal, bytes: raw.exportHwpx() };
      },
    });
    lookSources.add(automation);
  }
  const out = {};
  automation.execute(id, out);
  if (optional) return { target: out.target || null, inTable: !!out.inTable };
  need(out.target, '표 꼴을 입힐 본문 표를 먼저 선택해 주세요. 표 칸을 클릭하거나 표를 선택한 뒤 다시 누르세요(표 안의 표는 안 됩니다).');
  return out.target;
}

export function applyTableLook(automation, target, bytes) {
  return runAgencyMacro(automation, 'table_look', { ref: target.ref, bytes });
}

// 개체만 골랐을 때 글 커서는 이전 문단에 있다. 학습은 선택한 개체가 매달린 실제 문단에서 시작한다.
export function selectedMacroObject(automation, paragraphs) {
  if (!automation) return null;
  const id = 'ext:cowork.agency-macro-source';
  if (!sourceCommands.has(automation)) {
    automation.registerCommand({
      id, label: '매크로 예시 위치 읽기', canExecute: ctx => ctx.hasDocument,
      execute(services, output) {
        const ih = services.getInputHandler();
        const table = ih?.getSelectedTableRef(), picture = ih?.getSelectedPictureRef();
        const obj = ih?.isInTableObjectSelection() ? table : ih?.isInPictureObjectSelection() ? picture : null;
        if (!obj || obj.noteRef || obj.headerFooter || ih.isMultiPictureSelection()) return;
        const kind = obj === table ? '표' : obj.type === 'image' ? '그림' : '도형';
        const page = Number.isInteger(obj.pageIndex) ? (obj.pageIndex + 1) + '쪽 ' : '';
        const raw = services.wasm.borrowDocumentHandle(), path = objectCellPath(obj);
        // 표·그림 번호는 같은 문단 안의 같은 종류끼리 센다. 구역 정의·쪽 감추기 등도 컨트롤 번호를 차지한다.
        const ordinal = (parent, control, type) => {
          let index = 0;
          for (let ci = 0; ci < control; ci++) {
            try { if (JSON.parse(raw.getObjectInfoH2022(obj.sec, obj.ppi, JSON.stringify(parent), ci)).kind === type) index++; }
            catch { /* 개체 속성이 없는 조판 부호 */ }
          }
          return index;
        };
        const cells = path.map((step, i) => {
          const info = JSON.parse(raw.getCellInfoByPath(obj.sec, obj.ppi, JSON.stringify(path.slice(0, i + 1))));
          return { row: info.row, col: info.col, para: step.cellParaIndex ?? step.cellParaIdx ?? 0,
            table: ordinal(path.slice(0, i), step.controlIndex ?? step.controlIdx, 'table') };
        });
        let detail = kind;
        if (kind !== '도형') detail = (ordinal(path, obj.ci, obj === table ? 'table' : 'picture') + 1) + '번째 ' + kind;
        if (obj === table && !obj.cellPath?.length) {
          const dims = JSON.parse(raw.getTableDimensions(obj.sec, obj.ppi, obj.ci));
          detail += ' (' + dims.rowCount + '행 ' + dims.colCount + '열)';
        }
        output.target = { key: 's' + obj.sec + '/p' + obj.ppi, page, cells, detail };
      },
    });
    sourceCommands.add(automation);
  }
  const output = {};
  automation.execute(id, output);
  const source = output.target;
  if (!source) return null;
  let key = source.key, location = '';
  for (const cell of source.cells) {
    location += (cell.row + 1) + '행 ' + (cell.col + 1) + '열 ';
    const table = key + '#t' + cell.table;
    const p = paragraphs.filter(p => p.parent === key && p.cell?.table === table && p.cell.row === cell.row && p.cell.col === cell.col)[cell.para];
    if (!p) break;
    key = p.ref;
  }
  return { key, hint: source.page + key + ' ' + location + '선택한 ' + source.detail };
}

export function runAgencyMacro(automation, kind, payload, page, opts = {}) {
  need(automation, '편집기를 연 뒤 실행해 주세요.');
  if (!installed.has(automation)) {
    automation.registerCommand({
      id: commandId, label: '기관서식 매크로 실행',
      canExecute: ctx => ctx.hasDocument && ctx.isEditable && !ctx.isFormMode,
      execute(services, args) {
        const ih = services.getInputHandler();
        const ctx = automation.getContext();
        const pos = ih?.getCursorPosition();
        need(pos && !ih.isInSeparateCaretSpace(), '본문에서 매크로를 실행해 주세요.');
        let apply;
        if (args.kind === 'fit_table') apply = prepareFitTable(services.wasm, ih, pos, ctx);
        else if (args.kind === 'picture_width') apply = preparePictureWidth(services.wasm, ih, pos, args.payload.width);
        else if (args.kind === 'table_look') apply = prepareTableLook(services.wasm, args);
        else if (args.kind === 'page_setup') apply = preparePageSetup(services.wasm, pos, args.payload);
        else if (args.kind === 'page_number') apply = preparePageNumber(services.wasm, pos, args.payload);
        else apply = prepareInsertion(services.wasm, ih, pos, ctx, args.kind, args.payload, args.page, args.opts);
        args.out.changed = false;
        if (apply) {
          ih.executeOperation({ kind: 'snapshot', operationType: commandId, operation: () => {
            const end = apply();
            args.out.changed = true;
            return end;
          }});
          need(args.out.changed, '편집기가 매크로 실행을 마치지 못했습니다.');
        }
        ih.focus();
      },
    });
    installed.add(automation);
  }
  const out = {};
  const result = automation.execute(commandId, { kind, payload, page, opts, out });
  need(result.ok, result.message?.replace(/^Error:\s*/, '') || '지금은 이 문서를 편집할 수 없습니다.');
  return out.changed;
}

// [hwpx-cowork] 2026-12-07 기관 서식 지정 때 역할 스타일 넣기(사용자 지시): 기본 세트 문서면 바탕글 다음(2번째)부터,
// 문서 고유 스타일이 있으면 확인 뒤 2번째부터(취소면 맨 끝에). 엔진 importStyles 가 그 이름의 스타일과 쓰는 모양만 들이고
// 문단·다음 스타일 참조 번호를 함께 민다 — 스냅샷 하나(Ctrl+Z 한 번), 저장·공동 편집은 메뉴 편집과 같은 길.
const styleCommand = 'ext:cowork.agency-styles';
const styleCommands = new WeakSet();
// 한/글 새 문서의 기본 스타일 + 이 서버의 빈 새 문서(server/templates/blank.hwpx — 표준서식) 스타일. 띄어쓰기는 보지 않는다
const DEFAULT_STYLES = new Set([
  '바탕글', '본문', ...Array.from({ length: 10 }, (_, i) => '개요' + (i + 1)), '쪽번호', '머리말', '각주', '미주', '메모', '캡션',
  '차례제목', '차례1', '차례2', '차례3',
  '&\u{F02EA}', '&◦', '&-', '&표내용__', '&본문제목', '&본문1.', '&본문1)', '&표주석', '&간지목차', '&표제목', '&표단위', '&그림제목', '&목자로마',
  '&목차숫자', '&머리말(홀)', '&머리말(짝)', '&꼬리말(홀)', '&꼬리말(짝)',
]);
const styleKey = (name) => String(name || '').replace(/\s+/g, '');
export const isDefaultStyleSet = (names) => names.every((n) => DEFAULT_STYLES.has(styleKey(n)));

function installStyleCommand(automation) {
  if (styleCommands.has(automation)) return;
  automation.registerCommand({
    id: styleCommand, label: '기관 서식 스타일 넣기',
    canExecute: ctx => ctx.hasDocument,
    execute(services, args) {
      const raw = services.wasm.borrowDocumentHandle();
      args.out.canImport = typeof raw?.importStyles === 'function';
      args.out.canOrder = typeof raw?.reorderStyles === 'function';
      args.out.names = services.wasm.getStyleList().map((s) => s.name);
      if (args.mode === 'order') return orderStyles(services, args);
      if (args.mode !== 'import') return;
      need(args.out.canImport, '편집기가 오래된 판입니다. 새로 고친 뒤 다시 지정해 주세요.');
      const ih = services.getInputHandler();
      const body = JSON.stringify({ names: args.names, ...(args.index != null ? { index: args.index } : {}) });
      let result = null;
      const run = (doc) => { result = JSON.parse(doc.importStyles(args.bytes, body)); return result; };
      if (ih) {
        // 하나도 들이지 않으면 바꾸지 않은 스냅샷이 남지 않게 미리 본다(같은 이름은 엔진이 kept 로 거른다)
        ih.executeOperation({ kind: 'snapshot', operationType: styleCommand, operation: (wasm) => {
          run(wasm.borrowDocumentHandle());
          need(result?.added?.length, '__nothing__');
          return ih.getPosition();
        }});
      } else run(raw);
      args.out.result = result;
      // 도구 모음·리본 스타일 목록은 문서를 열 때만 읽었다 — 넣은 스타일이 바로 보이게 알린다(새 편집기는 'document-styles-changed' 로
      // 도구 모음을 다시 채우고, 그 끝에 리본도 읽는다 — 옛 편집기는 리본만이라도 'document-styles-loaded' 로)
      if (result?.added?.length) {
        try { services.eventBus?.emit('document-styles-changed'); services.eventBus?.emit('document-styles-loaded'); } catch { /* 알림 실패는 넣기와 무관 */ }
      }
    },
  });
  styleCommands.add(automation);
}
// [hwpx-cowork] 2026-12-09 리본 [기관 서식 스타일](사용자 지시): 역할 스타일을 바탕글 다음 2·3·4…번째(Ctrl+2·Ctrl+3…)에 차례대로 둔다.
// 문서에 없는 역할 스타일은 나르개 HWPX 에서 들이고(importStyles), 있는 것은 자리를 옮긴다(엔진 reorderStyles — 문단·다음 스타일 참조를 함께 고침).
// 둘을 스냅샷 하나로(Ctrl+Z 한 번). 바뀐 것이 없으면 스냅샷을 남기지 않는다.
function orderStyles(services, args) {
  need(args.out.canOrder, '편집기가 오래된 판입니다. 새로 고친 뒤 다시 눌러 주세요.');
  const out = { added: [], moved: [], missing: [], changed: false };
  const run = (doc) => {
    if (args.missing?.length && args.bytes) {
      need(typeof doc.importStyles === 'function', '편집기가 오래된 판입니다. 새로 고친 뒤 다시 눌러 주세요.');
      const r = JSON.parse(doc.importStyles(args.bytes, JSON.stringify({ names: args.missing, index: 1 })));
      out.added = r.added || [];
    }
    const r = JSON.parse(doc.reorderStyles(JSON.stringify({ names: args.names, index: 1 })));
    out.moved = r.moved || []; out.missing = r.missing || []; out.kept = r.kept || [];
    out.changed = !!r.changed || out.added.length > 0;
  };
  args.out.result = out;
  // 이미 그 차례면(없는 것도 없음) 편집 명령을 부르지 않는다 — 스냅샷 안에서 멈추면 편집기가 오류 알림·기록을 남긴다
  const now = (args.out.names || []).map((n) => String(n).trim());
  const want = (args.names || []).map((n) => String(n).trim()).filter((n, i, a) => n && a.indexOf(n) === i && now.indexOf(n) > 0);
  if (!args.missing?.length && want.length && want.every((n, i) => now[i + 1] === n)) {
    out.moved = want.map((name, i) => ({ name, id: i + 1, from: i + 1 }));
    out.kept = (args.names || []).filter((n) => now.indexOf(String(n).trim()) === 0);
    out.missing = (args.names || []).filter((n) => !now.includes(String(n).trim()));
    return;
  }
  const ih = services.getInputHandler();
  if (ih) {
    ih.executeOperation({ kind: 'snapshot', operationType: styleCommand, operation: (wasm) => {
      run(wasm.borrowDocumentHandle());
      need(out.changed, '__nothing__');
      return ih.getPosition();
    }});
  } else run(services.wasm.borrowDocumentHandle());
  args.out.result = out;
  if (out.changed) {
    try { services.eventBus?.emit('document-styles-changed'); services.eventBus?.emit('document-styles-loaded'); } catch { /* 알림 실패는 옮기기와 무관 */ }
  }
}
/** 지금 문서의 스타일 이름(차례대로)과 엔진이 스타일 들이기를 하는지 */
export function documentStyles(automation) {
  need(automation, '편집기를 연 뒤 실행해 주세요.');
  installStyleCommand(automation);
  const out = {};
  const r = automation.execute(styleCommand, { mode: 'read', out });
  need(r.ok, r.message?.replace(/^Error:\s*/, '') || '편집기에서 스타일을 읽지 못했습니다.');
  return { names: out.names || [], canImport: !!out.canImport, canOrder: !!out.canOrder };
}
/** 역할 스타일 names 를 바탕글 다음(2번째)부터 차례로 둔다 — 없는 이름(missing)은 bytes(나르개 HWPX)에서 들인다 → { added, moved, missing, changed } */
export function orderAgencyStyles(automation, bytes, names, missing) {
  need(automation, '편집기를 연 뒤 실행해 주세요.');
  installStyleCommand(automation);
  const out = {};
  const r = automation.execute(styleCommand, { mode: 'order', bytes, names, missing, out });
  if (!r.ok && (/__nothing__/.test(r.message || '') || out.result?.changed === false)) return out.result || { added: [], moved: [], missing: [], changed: false };
  need(r.ok, r.message?.replace(/^Error:\s*/, '') || '기관 서식 스타일 차례를 바꾸지 못했습니다.');
  return out.result;
}
/** 나르개 HWPX(bytes)에서 names 를 index(1 = 바탕글 다음, null = 맨 끝)부터 넣는다 → 엔진 결과 { added:[{name,id}], kept, missing, index } */
export function importAgencyStyles(automation, bytes, names, index) {
  need(automation, '편집기를 연 뒤 실행해 주세요.');
  installStyleCommand(automation);
  const out = {};
  const r = automation.execute(styleCommand, { mode: 'import', bytes, names, index, out });
  if (!r.ok && /__nothing__/.test(r.message || '')) return out.result || { added: [], kept: names, missing: [] };
  need(r.ok, r.message?.replace(/^Error:\s*/, '') || '기관 서식 스타일을 넣지 못했습니다.');
  return out.result;
}
