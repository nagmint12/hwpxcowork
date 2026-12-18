// [hwpx-cowork] 2026-12-15 전체 선택(Ctrl+A)·마우스 클릭/드래그·Home/End·Backspace/Delete·복사/붙여넣기·실시간 저장 회귀시험.
// 실제 Studio TS 모듈(Vite + coworkBuildPlugins: select-all-patches·rhwp090-patches 포함)과 WASM 엔진을 함께 실행한다.
// 기대값은 한/글 2022 COM 실측(v12.0.0.3146, 숨은 데스크톱) 및 사양을 기준으로 정한다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readZipSync, writeZipSync } from '../engine/zip-sync.js';
import { coworkBuildPlugins } from '../studio/build/patches.mjs';
import { HwpDocument, pkgDir } from './helpers/rhwp.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const engineSource = process.env.RHWP_STUDIO_SOURCE || (process.env.RHWP_PKG
  ? JSON.parse(fs.readFileSync(path.join(pkgDir, 'cowork-engine.json'), 'utf8')).source
  : 'vendor/rhwp');
const studio = path.resolve(root, engineSource, 'rhwp-studio');
const viteEntry = path.join(studio, 'node_modules/vite/dist/node/index.js');
const { createServer } = await import(pathToFileURL(viteEntry));
const { load, transform } = coworkBuildPlugins({ studioSrc: studio })[0];
const vite = await createServer({
  root: studio,
  configFile: false,
  appType: 'custom',
  logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
  resolve: {
    alias: {
      '@': path.join(studio, 'src'),
      '@wasm': pkgDir,
      '@cowork/performance': path.join(root, 'studio/performance'),
      '@cowork/web': path.join(root, 'web'),
      '@cowork/engine': path.join(root, 'engine'),
    },
  },
  plugins: [{ name: 'cowork-select-all-test', enforce: 'pre', load, transform }],
});

let srv = null;
after(async () => {
  await srv?.stop();
  await vite.close();
});

const { CursorState } = await vite.ssrLoadModule('/src/engine/cursor.ts');
const { WasmBridge } = await vite.ssrLoadModule('/src/core/wasm-bridge.ts');
const { handleSelectAll, onCopy } = await vite.ssrLoadModule('/src/engine/input-handler-keyboard.ts');
const { onClick, onMouseUp } = await vite.ssrLoadModule('/src/engine/input-handler-mouse.ts');
const { InputHandler } = await vite.ssrLoadModule('/src/engine/input-handler.ts');
const { DeleteSelectionCommand, InsertTextCommand } = await vite.ssrLoadModule('/src/engine/command.ts');
const { codeControlTarget } = await vite.ssrLoadModule('/src/engine/input-handler-code-delete.ts');

const wasmSha = createHash('sha256').update(fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm'))).digest('hex');
console.log('WASM', wasmSha.slice(0, 12), 'Studio', path.relative(root, studio));

const fix = (name) => fs.readFileSync(path.join(root, 'tests/fixtures', name));
const BLANK = fs.readFileSync(path.join(root, 'server/templates/blank.hwpx'));
const CODEONLY = fix('codes_hangul_codeonly.hwpx');
const ALL_CODES = fix('codes_hangul_all.hwpx');
const FIELDS = fix('codes_hangul_fields.hwpx');
const CELLS = fix('codes_hangul_cells.hwpx');
const FX2 = fix('codes_hangul_fx2.hwpx');
const CHART = fix('chart_hangul.hwpx');
const CHART_CELL = fix('chart_hangul_cell.hwpx');
const SHAPES = fix('shapes_hangul.hwpx');

function matchTag(xml, name) {
  return xml.match(new RegExp(`<hp:${name}\\b[^>]*?(?:\\/>|>[\\s\\S]*?<\\/hp:${name}>)`))?.[0] ?? null;
}

/** 0글자 1문단 + 감추기·떠 있는 그림·떠 있는 선(mxobs70z67d3cd 구조와 동형) 합성 HWPX */
function buildZeroCharMarksHwpx() {
  const z = readZipSync(CODEONLY);
  const xml = z.getText('Contents/section0.xml');
  const secPr = matchTag(xml, 'secPr');
  const colPr = matchTag(xml, 'colPr');
  const pageHiding = matchTag(xml, 'pageHiding');
  const pic = xml.match(/<hp:pic\b[^>]*>[\s\S]*?<\/hp:pic>/g)?.find((m) => /treatAsChar="0"/.test(m))
    ?? matchTag(xml, 'pic')?.replace(/treatAsChar="1"/, 'treatAsChar="0"');
  const line = xml.match(/<hp:line\b[^>]*>[\s\S]*?<\/hp:line>/g)?.find((m) => /treatAsChar="0"/.test(m))
    ?? matchTag(xml, 'line')?.replace(/treatAsChar="1"/, 'treatAsChar="0"');
  assert.ok(secPr && colPr && pageHiding && pic && line, '합성 기준 요소가 모두 있어야 합니다');
  const head = xml.slice(0, xml.indexOf('<hp:p '));
  const body = `<hp:p id="1000" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0">${secPr}<hp:ctrl>${colPr}</hp:ctrl><hp:ctrl>${pageHiding}</hp:ctrl>${pic}${line}</hp:run></hp:p></hs:sec>`;
  z.setText('Contents/section0.xml', head + body);
  return new Uint8Array(writeZipSync(z));
}

/** 2개 구역(sec0 머리 감추기 + 글, sec1 머리 쪽 번호 위치 + 글) 합성 HWPX */
function buildMultiSectionLeadingCodesHwpx() {
  const z = readZipSync(CODEONLY);
  const xml = z.getText('Contents/section0.xml');
  const secPr = matchTag(xml, 'secPr');
  const colPr = matchTag(xml, 'colPr');
  const pageHiding = matchTag(xml, 'pageHiding');
  const pageNum = matchTag(xml, 'pageNum');
  assert.ok(secPr && colPr && pageHiding && pageNum, '다구역 합성 요소가 모두 있어야 합니다');
  const head = xml.slice(0, xml.indexOf('<hp:p '));
  const sec0 = `${head}<hp:p id="10" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0">${secPr}<hp:ctrl>${colPr}</hp:ctrl><hp:ctrl>${pageHiding}</hp:ctrl><hp:t>구역하나</hp:t></hp:run></hp:p></hs:sec>`;
  const sec1 = `${head}<hp:p id="20" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">`
    + `<hp:run charPrIDRef="0">${secPr}<hp:ctrl>${colPr}</hp:ctrl><hp:ctrl>${pageNum}</hp:ctrl><hp:t>구역둘</hp:t></hp:run></hp:p></hs:sec>`;
  z.setText('Contents/section0.xml', sec0);
  z.setText('Contents/section1.xml', sec1);
  if (!z.order.includes('Contents/section1.xml')) z.order.push('Contents/section1.xml');
  const opf = z.getText('Contents/content.hpf')
    .replace('href="Contents/section0.xml" media-type="application/xml"/>',
      'href="Contents/section0.xml" media-type="application/xml"/><opf:item id="section1" href="Contents/section1.xml" media-type="application/xml"/>')
    .replace('<opf:itemref idref="section0" linear="yes"/>',
      '<opf:itemref idref="section0" linear="yes"/><opf:itemref idref="section1" linear="yes"/>');
  z.setText('Contents/content.hpf', opf);
  const header = z.getText('Contents/header.xml').replace(/secCnt="1"/, 'secCnt="2"');
  z.setText('Contents/header.xml', header);
  return new Uint8Array(writeZipSync(z));
}

/** 글상자 안 문단 머리에 조판 부호([감추기] + 글)가 들어 있는 합성 HWPX */
function buildTextBoxLeadingCodeHwpx() {
  const z = readZipSync(SHAPES);
  const xml = z.getText('Contents/section0.xml');
  const pageHiding = matchTag(readZipSync(CODEONLY).getText('Contents/section0.xml'), 'pageHiding');
  assert.ok(pageHiding, 'pageHiding 추출 필요');
  const replaced = xml.replace(
    /(<hp:drawText[\s\S]*?<hp:subList[\s\S]*?<hp:p\b[^>]*>\s*<hp:run\b[^>]*>)/,
    `$1<hp:ctrl>${pageHiding}</hp:ctrl>`,
  );
  assert.notEqual(replaced, xml, '글상자 drawText 첫 문단에 pageHiding 삽입 필요');
  z.setText('Contents/section0.xml', replaced);
  return new Uint8Array(writeZipSync(z));
}

const ZERO_CHAR_MARKS = buildZeroCharMarksHwpx();
const MULTI_SECTION = buildMultiSectionLeadingCodesHwpx();
const TEXTBOX_CODE = buildTextBoxLeadingCodeHwpx();

function openHost(t, bytes, showControlCodes) {
  const doc = new HwpDocument(bytes);
  t.after(() => doc.free());
  const w = new WasmBridge();
  w.doc = doc;
  w.setShowControlCodes(showControlCodes);
  const cursor = new CursorState(w);
  const selectionRenderer = {
    rects: [],
    render(r) { this.rects = r; },
    clear() { this.rects = []; },
  };
  const host = {
    wasm: w,
    cursor,
    active: true,
    selectionRenderer,
    pictureObjectRenderer: { clear() {} },
    tableObjectRenderer: { clear() {} },
    cellSelectionRenderer: { clear() {} },
    eventBus: { emit() {} },
    viewportManager: {
      getZoom: () => 1,
      getScrollX: () => 0,
      getScrollY: () => 0,
      getViewportSize: () => ({ width: 2400, height: 6000 }),
    },
    virtualScroll: {
      getVisiblePages: () => Array.from({ length: w.pageCount }, (_, i) => i),
    },
    bodyTableAnchorCache: null,
    bodyTableAnchors: InputHandler.prototype.bodyTableAnchors,
    bodyTableRectsInRange: InputHandler.prototype.bodyTableRectsInRange,
    updateSelection() {
      return InputHandler.prototype.updateSelection.call(this);
    },
    updateCaret() {
      this.updateSelection();
    },
    updateCaretDuringDrag() {
      this.updateSelection();
    },
    applyHighlightPenToSelection() {},
    stopTextSelectionDrag() {
      this.isDragging = false;
    },
  };
  return { doc, w, cursor, host, selectionRenderer };
}

function execDeleteSelection(w, cursor) {
  const sel = cursor.getSelectionOrdered();
  assert.ok(sel, '삭제할 선택 범위가 있어야 합니다');
  assert.equal(cursor.isCollapsedSelection(), false, '접힌 선택이 아니어야 합니다');
  const cmd = new DeleteSelectionCommand(sel.start, sel.end, cursor.blockSelectionPhase());
  const afterPos = cmd.execute(w);
  cursor.clearSelection();
  cursor.moveTo(afterPos);
  return cmd;
}

function undoDeleteSelection(w, cursor, cmd) {
  const beforePos = cmd.undo(w);
  const sel = cmd.selectionBefore();
  if (sel) {
    assert.equal(cursor.selectRange(sel.start, sel.end, sel.blockPhase), true, 'Undo 후 선택 복원 성공');
  } else {
    cursor.clearSelection();
    cursor.moveTo(beforePos);
  }
}

function copySelectionViaHandler(host) {
  const map = {};
  const evt = {
    preventDefault() {},
    clipboardData: { setData(k, v) { map[k] = v; } },
  };
  const ok = onCopy.call(host, evt);
  return { ok, map };
}

function findLabelBoxes(w, page, predicate) {
  const out = [];
  function walk(n) {
    if (n.type === 'TextRun' && predicate(n)) out.push(n);
    for (const c of n.children || []) walk(c);
  }
  walk(JSON.parse(w.doc.getPageRenderTree(page)));
  return out;
}

// ─── 1. 0글자 + 조판부호만 있는 문서(mxobs70z67d3cd 동형) ──────────────────────

for (const show of [true, false]) {
  test(`0글자 조판부호 문서(감추기·그림·선) Ctrl+A 선택·강조·삭제·Undo·Redo (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host, selectionRenderer } = openHost(t, ZERO_CHAR_MARKS, show);
    const beforeGap = w.getCodeGap({ sec: 0, para: 0 }, 0);
    assert.deepEqual(beforeGap.codes.map((c) => c.label), ['감추기', '그림', '선']);

    handleSelectAll.call(host);
    assert.equal(cursor.hasSelection(), true, '선택 활성');
    assert.equal(cursor.isCollapsedSelection(), false, '0글자여도 부호가 있으면 선택이 접히지 않아야 함');
    const ordered = cursor.getSelectionOrdered();
    assert.equal(ordered.start.codeGap, 0, '시작은 첫 부호 앞(codeGap=0)');
    assert.equal(ordered.end.codeGap, undefined, '끝은 모든 부호 뒤(codeGap=undefined)');
    assert.ok(selectionRenderer.rects.length >= 1, '선택 강조 사각형이 1개 이상 렌더링되어야 함');
    if (show) {
      // 세 표지 [감추기][그림][선] 모두 선택 사각형에 포함되어야 한다
      const labels = findLabelBoxes(w, 0, (n) => /^\[(감추기|그림|선)\]$/.test(n.text));
      assert.equal(labels.length, 3, '세 부호 표지가 모두 그려져야 함');
      for (const lbl of labels) {
        const covered = selectionRenderer.rects.some((r) =>
          r.pageIndex === 0
          && r.x <= lbl.bbox.x + 1
          && r.x + r.width >= lbl.bbox.x + lbl.bbox.w - 1
          && r.y <= lbl.bbox.y + lbl.bbox.h / 2
          && r.y + r.height >= lbl.bbox.y + lbl.bbox.h / 2);
        assert.ok(covered, `표지 ${lbl.text} 가 선택 사각형으로 덮여야 함`);
      }
    }

    // Delete / Backspace
    const cmd = execDeleteSelection(w, cursor);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0, '모든 조판부호 삭제');
    const savedXml = readZipSync(w.doc.exportHwpx()).getText('Contents/section0.xml');
    assert.doesNotMatch(savedXml, /<hp:pageHiding|<hp:pic\b|<hp:line\b/, '저장 HWPX 에서도 세 개체/부호 제거');

    // Undo → 세 부호와 선택 범위(codeGap 포함) 복원
    undoDeleteSelection(w, cursor, cmd);
    assert.deepEqual(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.map((c) => c.label), ['감추기', '그림', '선']);
    assert.equal(cursor.isCollapsedSelection(), false, 'Undo 후에도 선택 상태가 접히지 않아야 함');
    assert.equal(cursor.getSelectionOrdered().start.codeGap, 0);

    // Redo
    cmd.execute(w);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0, 'Redo 로 다시 삭제');
  });

  test(`0글자 조판부호 문서 Ctrl+A 후 복사→붙여넣기 및 덮어쓰기 입력 (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host } = openHost(t, ZERO_CHAR_MARKS, show);
    handleSelectAll.call(host);
    const copied = copySelectionViaHandler(host);
    assert.equal(copied.ok, true, 'Ctrl+C 성공');
    const frag = w.exportClipboardHwpx();
    assert.ok(frag && frag.length > 0, '내부 클립보드 조각 생성');

    // 새 빈 문서에 붙여넣기 → 세 부호 모두 이식
    const blank = new HwpDocument(BLANK);
    t.after(() => blank.free());
    blank.pasteDocumentFragment(0, 0, '', 0, frag);
    const pastedLabels = JSON.parse(blank.getCodeGap(JSON.stringify({ sec: 0, para: 0, charOffset: 0 }))).codes.map((c) => c.label);
    assert.deepEqual(pastedLabels, ['감추기', '그림', '선'], '붙여넣은 문서에 세 부호가 모두 남아야 함');

    // Ctrl+A 후 'Z' 덮어쓰기
    execDeleteSelection(w, cursor);
    cursor.moveTo(new InsertTextCommand(cursor.getPosition(), 'Z').execute(w));
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0);
    assert.equal(w.getParagraphLength(0, 0), 1);
  });

  test(`0글자 조판부호 문서 개체 선택 상태에서 Ctrl+A → 개체 선택 해제 후 전체 선택 (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host } = openHost(t, ZERO_CHAR_MARKS, show);
    const picCode = w.getCodeGap({ sec: 0, para: 0 }, 0).codes.find((c) => c.label === '그림');
    cursor.enterPictureObjectSelectionDirect(0, 0, picCode.codeIndex, 'image');
    assert.equal(cursor.isInPictureObjectSelection(), true);

    handleSelectAll.call(host);
    assert.equal(cursor.isInPictureObjectSelection(), false, '개체 선택 해제');
    assert.equal(cursor.isCollapsedSelection(), false);
    assert.equal(cursor.getSelectionOrdered().start.codeGap, 0);
    execDeleteSelection(w, cursor);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0);
  });
}

test('0글자 조판부호 문서 Ctrl+A → Delete → 서버 PUT /live 실시간 저장 반영', async (t) => {
  if (!srv) srv = await startServer({ ai: 'off' });
  const api = srv.api('a');
  const tmpFile = path.join(os.tmpdir(), `hwpx-selall-zero-${process.pid}-${Date.now()}.hwpx`);
  fs.writeFileSync(tmpFile, ZERO_CHAR_MARKS);
  t.after(() => fs.rmSync(tmpFile, { force: true }));
  const { id } = await uploadDoc(srv.base, srv.tokens.a, tmpFile, 'zero_char_marks.hwpx');
  const w0 = await api.res(`/api/docs/${id}/file?kind=working`);
  assert.equal(w0.status, 200);
  const loadedVer = Number(w0.headers.get('x-doc-version'));

  const { w, cursor, host } = openHost(t, new Uint8Array(w0.data), true);
  handleSelectAll.call(host);
  execDeleteSelection(w, cursor);

  const put = await api.res(`/api/docs/${id}/live?base=${loadedVer}&seq=1&loaded=${loadedVer}`, {
    method: 'PUT',
    body: Buffer.from(w.doc.exportHwpx()),
  });
  assert.equal(put.status, 200, JSON.stringify(put.data));

  const w1 = await api.res(`/api/docs/${id}/file?kind=working`);
  const reloaded = new HwpDocument(new Uint8Array(w1.data));
  t.after(() => reloaded.free());
  const srvGap = JSON.parse(reloaded.getCodeGap(JSON.stringify({ sec: 0, para: 0, charOffset: 0 }))).codes;
  assert.equal(srvGap.length, 0, '서버 재조회 문서에도 모든 조판부호가 삭제되어 있어야 함');
});

// ─── 2. 모든 조판부호·필드·누름틀·하이퍼링크·숨은설명·글자겹치기·덧말 ───────────

for (const show of [true, false]) {
  test(`전체 조판부호 문서(codes_hangul_all) Ctrl+A → Delete = 한/글 2022 와 동일하게 선두 쪽번호 포함 모두 삭제 (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host, selectionRenderer } = openHost(t, ALL_CODES, show);
    assert.ok(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.some((c) => c.kind === 'pageNum'));
    handleSelectAll.call(host);
    assert.equal(cursor.getSelectionOrdered().start.codeGap, 0);
    assert.ok(selectionRenderer.rects.length > 0);
    const cmd = execDeleteSelection(w, cursor);
    assert.equal(w.getParagraphCount(0), 1);
    assert.equal(w.getLogicalLength(0, 0), 0);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0, '문서 첫머리 [쪽 번호 위치] 까지 모두 삭제');
    undoDeleteSelection(w, cursor, cmd);
    assert.ok(w.getParagraphCount(0) > 1, 'Undo 복원');
    assert.ok(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.some((c) => c.kind === 'pageNum'));
  });

  test(`모든 필드 문서(누름틀·하이퍼링크·읽기전용 필드 포함, codes_hangul_fields) Ctrl+A → Delete (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host } = openHost(t, FIELDS, show);
    handleSelectAll.call(host);
    execDeleteSelection(w, cursor);
    assert.equal(w.getParagraphCount(0), 1);
    assert.equal(w.getLogicalLength(0, 0), 0);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0);
  });

  test(`부호 전용 문단(codes_hangul_codeonly) Ctrl+A → Delete 및 Home/Ctrl+Home 규칙 = 한/글 2022 일치 (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host } = openHost(t, CODEONLY, show);
    // Home: 선두 숨은 부호([쪽 번호 위치])가 있는 글 문단(p0)
    cursor.moveTo({ sectionIndex: 0, paragraphIndex: 0, charOffset: 2 });
    cursor.moveToLineStart();
    assert.equal(cursor.getPosition().charOffset, 0);
    assert.equal(cursor.getPosition().codeGap, show ? 0 : undefined, '보기 켬=부호 앞(0), 끔=숨은 부호 뒤(undefined)');

    // Home: 늘 보이는 부호([누름틀] p39, [메모] p61)만 있는 0글자 문단 — 보기 끔이어도 부호 앞(0)
    for (const p of [39, 61]) {
      cursor.moveTo({ sectionIndex: 0, paragraphIndex: p, charOffset: 0 });
      cursor.moveToLineStart();
      assert.equal(cursor.getPosition().codeGap, 0, `p${p} 비숨김 부호 줄 Home 은 항상 0`);
    }
    // Home: 숨은 부호만 있는 0글자 문단([표] p25, [감추기] p51) — 보기 켬=0, 끔=undefined
    for (const p of [25, 51]) {
      cursor.moveTo({ sectionIndex: 0, paragraphIndex: p, charOffset: 0 });
      cursor.moveToLineStart();
      assert.equal(cursor.getPosition().codeGap, show ? 0 : undefined, `p${p} 숨은 부호 줄 Home`);
    }
    // Ctrl+Home: p0 선두 [쪽 번호 위치]
    cursor.moveToDocumentStart();
    assert.equal(cursor.getPosition().codeGap, show ? 0 : undefined);

    // Ctrl+A → Delete: 보기 켬·끔 무관하게 전체 삭제
    handleSelectAll.call(host);
    execDeleteSelection(w, cursor);
    assert.equal(w.getParagraphCount(0), 1);
    assert.equal(w.getLogicalLength(0, 0), 0);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0);
  });

  test(`숨은 설명·글자 겹치기·덧말(codes_hangul_fx2) Ctrl+A → Delete (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host } = openHost(t, FX2, show);
    handleSelectAll.call(host);
    execDeleteSelection(w, cursor);
    assert.equal(w.getParagraphCount(0), 1);
    assert.equal(w.getLogicalLength(0, 0), 0);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0);
  });
}

// ─── 3. 차트(본문·표 셀 내부) 표지 이름·크기·선택·삭제 ─────────────────────────

for (const show of [true, false]) {
  test(`본문 차트(chart_hangul) [차트] 표지·선택 사각형·Ctrl+A 삭제 (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host, selectionRenderer } = openHost(t, CHART, show);
    if (show) {
      const chartLabels = findLabelBoxes(w, 0, (n) => n.text === '[차트]');
      assert.ok(chartLabels.length >= 1, '차트 표지 이름이 [OLE] 가 아니라 [차트] 여야 함');
      assert.ok(chartLabels[0].bbox.w > 1 && chartLabels[0].bbox.h > 1, '차트 표지 bbox 높이가 0보다 커야 함');
    }
    handleSelectAll.call(host);
    assert.ok(selectionRenderer.rects.length >= 3, '인라인 차트 문단까지 선택 사각형이 생성되어야 함');
    execDeleteSelection(w, cursor);
    assert.equal(w.getParagraphCount(0), 1);
    assert.equal(w.getLogicalLength(0, 0), 0);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0);
  });

  test(`표 셀 안 인라인 차트(chart_hangul_cell) 셀 Ctrl+A 선택·복사·삭제 및 1문단 표 개체 선택에서 Ctrl+A (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host, selectionRenderer } = openHost(t, CHART_CELL, show);
    const tblCtrl = JSON.parse(w.doc.getControls()).find((c) => c.ctrlId === 'tbl');
    assert.ok(tblCtrl, '표 컨트롤 존재');
    const cellPath = [{ controlIndex: tblCtrl.controlIndex, cellIndex: 0, cellParaIndex: 0 }];

    // 1) 셀 안에서 Ctrl+A → 인라인 차트(logicalLen=1, textLen=0) 선택·강조·복사·삭제
    cursor.moveTo({
      sectionIndex: 0,
      paragraphIndex: 0,
      charOffset: 0,
      parentParaIndex: tblCtrl.para,
      controlIndex: tblCtrl.controlIndex,
      cellIndex: 0,
      cellParaIndex: 0,
      cellPath,
    });
    handleSelectAll.call(host);
    assert.equal(cursor.isCollapsedSelection(), false);
    const cellSel = cursor.getSelectionOrdered();
    assert.equal(cellSel.start.charOffset, 0);
    assert.equal(cellSel.end.charOffset, 1, '셀 안 인라인 차트를 논리 1칸으로 포함');
    assert.ok(selectionRenderer.rects.length >= 1, '셀 안 인라인 차트 선택 사각형 생성');
    const copied = copySelectionViaHandler(host);
    assert.equal(copied.ok, true, '셀 안 인라인 차트 복사 성공');
    execDeleteSelection(w, cursor);
    const afterCellGap = w.getCodeGap({ sec: 0, para: tblCtrl.para, cellPath }, 0);
    assert.equal(afterCellGap.len, 0, '셀 안 인라인 차트 삭제 완료');

    // 2) 표 개체 선택 상태에서 Ctrl+A → 1문단이어도 표 밖 본문으로 나와 문서 전체 선택·삭제
    cursor.enterTableObjectSelectionDirect(0, tblCtrl.para, tblCtrl.controlIndex);
    handleSelectAll.call(host);
    assert.equal(cursor.isInTableObjectSelection(), false);
    assert.equal(cursor.isInCell(), false, '표 개체 선택 후 Ctrl+A 는 본문 전체 선택이어야 함');
    execDeleteSelection(w, cursor);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0, '문서의 표까지 전체 삭제');
  });
}

// ─── 4. 표 셀·글상자·다구역 문서 Ctrl+A · 복사 · 삭제 ─────────────────────────

for (const show of [true, false]) {
  test(`표 셀 안 조판부호(codes_hangul_cells) Ctrl+A 선택·복사·삭제 (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host, selectionRenderer } = openHost(t, CELLS, show);
    const tblCtrl = JSON.parse(w.doc.getControls()).find((c) => c.ctrlId === 'tbl');
    const cellPath = [{ controlIndex: tblCtrl.controlIndex, cellIndex: 0, cellParaIndex: 0 }];
    cursor.moveTo({
      sectionIndex: 0,
      paragraphIndex: 0,
      charOffset: 1,
      parentParaIndex: tblCtrl.para,
      controlIndex: tblCtrl.controlIndex,
      cellIndex: 0,
      cellParaIndex: 0,
      cellPath,
    });
    handleSelectAll.call(host);
    assert.ok(selectionRenderer.rects.length >= 1);
    assert.equal(copySelectionViaHandler(host).ok, true);
    execDeleteSelection(w, cursor);
    const g = w.getCodeGap({ sec: 0, para: tblCtrl.para, cellPath }, 0);
    assert.equal(g.len, 0);
    assert.equal(g.codes.length, 0, '셀 안 글과 책갈피 부호 모두 삭제');
  });

  test(`글상자 안 선두 조판부호(TEXTBOX_CODE) 표지 클릭·Ctrl+A·복사·삭제 (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host, selectionRenderer } = openHost(t, TEXTBOX_CODE, show);
    const tbPath = [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }];
    const beforeGap = w.getCodeGap({ sec: 0, para: 7, cellPath: tbPath }, 0);
    assert.ok(beforeGap.codes.some((c) => c.kind === 'pageHiding'), '글상자 첫머리에 감추기 부호 존재');

    if (show) {
      const tbLabels = findLabelBoxes(w, 0, (n) => n.text === '[감추기]');
      assert.ok(tbLabels.length >= 1, '글상자 안 [감추기] 표지 렌더');
      const hit = w.hitTest(0, tbLabels[0].bbox.x + 2, tbLabels[0].bbox.y + tbLabels[0].bbox.h / 2);
      assert.equal(hit.isCodeLabel, true, '표지 클릭 isCodeLabel=true');
      assert.equal(hit.isTextBox, true, '글상자 안 표지 클릭도 isTextBox=true 유지');
      assert.equal(hit.codeGap, 0);
    }

    cursor.moveTo({
      sectionIndex: 0,
      paragraphIndex: 0,
      charOffset: 1,
      parentParaIndex: 7,
      controlIndex: 0,
      cellIndex: 0,
      cellParaIndex: 0,
      cellPath: tbPath,
      isTextBox: true,
    });
    handleSelectAll.call(host);
    assert.equal(cursor.getSelectionOrdered().start.codeGap, 0);
    assert.ok(selectionRenderer.rects.length >= 1);
    assert.equal(copySelectionViaHandler(host).ok, true);
    execDeleteSelection(w, cursor);
    const afterGap = w.getCodeGap({ sec: 0, para: 7, cellPath: tbPath }, 0);
    assert.equal(afterGap.len, 0);
    assert.equal(afterGap.codes.length, 0, '글상자 안 선두 조판부호와 글 모두 삭제');
  });

  test(`다구역 문서(MULTI_SECTION) Ctrl+A 복사·삭제 — 1구역 선두 감추기와 2구역 선두 쪽번호 모두 제거 (보기 ${show ? '켬' : '끔'})`, (t) => {
    const { w, cursor, host } = openHost(t, MULTI_SECTION, show);
    assert.equal(w.getSectionCount(), 2);
    handleSelectAll.call(host);
    assert.equal(cursor.getSelectionOrdered().start.codeGap, 0);
    assert.equal(copySelectionViaHandler(host).ok, true, '다구역 gap-aware 복사 성공');
    execDeleteSelection(w, cursor);
    assert.equal(w.getSectionCount(), 1, '구역 병합');
    assert.equal(w.getLogicalLength(0, 0), 0);
    assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0, '1구역 선두 감추기 포함 전체 삭제');
  });
}

// ─── 5. 마우스 클릭·드래그(정방향/역방향/혼합/표 가로지르기)·셀 안 개체 단키 삭제 ───

test('조판 부호 표지 마우스 클릭(isCodeLabel) 및 정방향·역방향 드래그 선택·삭제·미선택 부호 보존', (t) => {
  const { w, cursor, host, selectionRenderer } = openHost(t, ZERO_CHAR_MARKS, true);
  const labels = findLabelBoxes(w, 0, (n) => /^\[(감추기|그림|선)\]$/.test(n.text));
  assert.equal(labels.length, 3);
  const [hideLbl, picLbl, lineLbl] = labels;

  // 표지 클릭 시 isCodeLabel=true 반환 (겹친 떠 있는 선/그림에 가로채이지 않음)
  for (const lbl of labels) {
    const h = w.hitTest(0, lbl.bbox.x + 2, lbl.bbox.y + lbl.bbox.h / 2);
    assert.equal(h.isCodeLabel, true, `${lbl.text} 클릭은 isCodeLabel=true`);
  }

  // 정방향 드래그: [그림] 만 선택 ([감추기] 와 [선] 은 남긴다)
  const startHit = w.hitTest(0, picLbl.bbox.x + 1, picLbl.bbox.y + picLbl.bbox.h / 2);
  const endHit = w.hitTest(0, picLbl.bbox.x + picLbl.bbox.w - 1, picLbl.bbox.y + picLbl.bbox.h / 2);
  cursor.clearSelection();
  cursor.moveToHit(startHit);
  cursor.setAnchor();
  host.isDragging = true;
  host.dragLastClientX = 0;
  host.dragLastClientY = 0;
  host.hitTestFromClientPoint = () => endHit;
  InputHandler.prototype.updateTextSelectionDragFromPointer.call(host);
  onMouseUp.call(host, { clientX: 0, clientY: 0 });
  assert.equal(cursor.isCollapsedSelection(), false, '부호 하나 드래그 후 mouseup 에서 선택 유지');
  assert.ok(selectionRenderer.rects.length >= 1, '선택 사각형 생성');
  // [감추기] 는 선택 사각형에 덮이지 않아야 함
  assert.equal(
    selectionRenderer.rects.some((r) => r.x <= hideLbl.bbox.x + 1),
    false,
    '선택하지 않은 앞 부호 [감추기] 는 강조되지 않아야 함',
  );
  execDeleteSelection(w, cursor);
  assert.deepEqual(
    w.getCodeGap({ sec: 0, para: 0 }, 0).codes.map((c) => c.label),
    ['감추기', '선'],
    '[그림] 만 삭제되고 [감추기]·[선] 은 보존',
  );

  // 역방향 드래그: [선] 오른쪽 → [감추기] 왼쪽
  const labels2 = findLabelBoxes(w, 0, (n) => /^\[(감추기|선)\]$/.test(n.text));
  const revStart = w.hitTest(0, labels2[1].bbox.x + labels2[1].bbox.w - 1, labels2[1].bbox.y + labels2[1].bbox.h / 2);
  const revEnd = w.hitTest(0, labels2[0].bbox.x + 1, labels2[0].bbox.y + labels2[0].bbox.h / 2);
  cursor.clearSelection();
  cursor.moveToHit(revStart);
  cursor.setAnchor();
  host.isDragging = true;
  host.hitTestFromClientPoint = () => revEnd;
  InputHandler.prototype.updateTextSelectionDragFromPointer.call(host);
  onMouseUp.call(host, { clientX: 0, clientY: 0 });
  assert.equal(cursor.isCollapsedSelection(), false, '역방향 드래그도 mouseup 에서 선택 유지');
  execDeleteSelection(w, cursor);
  assert.equal(w.getCodeGap({ sec: 0, para: 0 }, 0).codes.length, 0);
});

test('본문에서 시작한 드래그가 표를 가로질러도 본문 선택으로 승격되어 강조·삭제가 깨지지 않는다', (t) => {
  const { w, cursor, host, selectionRenderer } = openHost(t, CELLS, true);
  const tblCtrl = JSON.parse(w.doc.getControls()).find((c) => c.ctrlId === 'tbl');
  assert.ok(tblCtrl && tblCtrl.para >= 1, '표 앞 본문 문단 존재');

  // 표 앞 본문 문단(para 0)에서 드래그 시작 → 표 셀 안 hit 로 이동
  cursor.clearSelection();
  cursor.moveTo({ sectionIndex: 0, paragraphIndex: 0, charOffset: 0, codeGap: 0 });
  cursor.setAnchor();
  host.isDragging = true;
  host.dragLastClientX = 0;
  host.dragLastClientY = 0;
  host.hitTestFromClientPoint = () => ({
    sectionIndex: 0,
    paragraphIndex: 0,
    charOffset: 1,
    parentParaIndex: tblCtrl.para,
    controlIndex: tblCtrl.controlIndex,
    cellIndex: 0,
    cellParaIndex: 0,
    cellPath: [{ controlIndex: tblCtrl.controlIndex, cellIndex: 0, cellParaIndex: 0 }],
    cursorRect: { pageIndex: 0, x: 100, y: 200, height: 16 },
  });
  InputHandler.prototype.updateTextSelectionDragFromPointer.call(host);
  onMouseUp.call(host, { clientX: 0, clientY: 0 });

  assert.equal(cursor.isInCell(), false, '본문 드래그가 셀 안으로 빠져 혼합 선택을 만들지 않아야 함');
  assert.equal(cursor.isCollapsedSelection(), false);
  assert.ok(selectionRenderer.rects.length >= 1, '혼합 선택으로 강조가 사라지지 않아야 함');
  execDeleteSelection(w, cursor);
  assert.equal(JSON.parse(w.doc.getControls()).some((c) => c.ctrlId === 'tbl'), false, '드래그로 포함한 표가 정상 삭제');
});

test('표 셀 안 인라인 차트(shape/OLE)를 코드 삭제 API(deleteCellShapeControlByPath)로 단키 삭제할 수 있다', (t) => {
  const { w } = openHost(t, CHART_CELL, true);
  const tblCtrl = JSON.parse(w.doc.getControls()).find((c) => c.ctrlId === 'tbl');
  const cellPath = [{ controlIndex: tblCtrl.controlIndex, cellIndex: 0, cellParaIndex: 0 }];
  const target = { sec: 0, para: tblCtrl.para, cellPath };
  const hit = w.getCodeDeleteTarget(target, 0, 0, 'forward');
  assert.equal(hit.found, true, '셀 안 차트 앞 Delete 대상 감지');
  assert.equal(hit.kind, 'object');
  assert.equal(hit.objectType, 'shape');
  assert.equal(hit.label, '차트', '지우기 창 이름도 [차트]');
  w.deleteCellShapeControlByPath(target.sec, target.para, cellPath, hit.codeIndex);
  assert.equal(w.getCodeGap(target, 0).len, 0, '셀 안 차트 단키 삭제 완료');
});

test('겹친 떠 있는 개체(선·차트·그림) 위라도 조판 부호 표지를 클릭하면 개체 선택으로 가로채지 않고 표지에 커서를 둔다', (t) => {
  const { w, cursor, host } = openHost(t, ZERO_CHAR_MARKS, true);
  const labels = findLabelBoxes(w, 0, (n) => /^\[(감추기|그림|선)\]$/.test(n.text));
  assert.equal(labels.length, 3);
  const lineLbl = labels[2];
  let enteredObject = false;
  const origDoc = globalThis.document;
  globalThis.document = { addEventListener() {}, removeEventListener() {} };
  t.after(() => { globalThis.document = origDoc; });

  for (const overlapType of ['line', 'ole', 'image']) {
    enteredObject = false;
    const scrollContent = {
      clientWidth: 1000,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 1200 }),
    };
    const mouseHost = {
      ...host,
      container: {
        scrollLeft: 0,
        scrollTop: 0,
        clientWidth: 1000,
        clientHeight: 1200,
        style: { cursor: '' },
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 1200 }),
        querySelector: () => scrollContent,
      },
      virtualScroll: {
        getPageAtPoint: () => 0,
        getPageOffset: () => 0,
        getPageWidth: () => 794,
        getPageLeftResolved: () => 0,
        getVisiblePages: () => [0],
      },
      textarea: { focus() {} },
      caret: { show() {}, hide() {} },
      fieldMarker: { show() {}, hide() {} },
      tableResizeRenderer: null,
      findPictureAtClick: () => ({ type: overlapType, sec: 0, ppi: 0, ci: 4 }),
      enterPictureObjectSelectionDirect: () => { enteredObject = true; },
      startTextSelectionDrag() {},
      hitTestCellRowCol: () => null,
      prepareClickHerePointerEntry() {},
      exitPictureObjectSelectionIfNeeded() {},
      isShapeBorderClickByRef: () => false,
      isTableBorderClick: () => false,
      isNestedTableBorderClick: () => false,
      findTableByOuterClick: () => null,
      findShapeByOuterClick: () => null,
      hideFormulaBarIfNeeded() {},
      clearFormulaSelection() {},
      clearHeaderFooterUi() {},
      emitCursorFormatState() {},
      updateFieldMarkers() {},
      onMouseUpBound() {},
    };
    const origEnter = cursor.enterPictureObjectSelectionDirect.bind(cursor);
    cursor.enterPictureObjectSelectionDirect = (...args) => { enteredObject = true; return origEnter(...args); };
    t.after(() => { cursor.enterPictureObjectSelectionDirect = origEnter; });

    onClick.call(mouseHost, {
      button: 0,
      target: { closest: () => null },
      clientX: lineLbl.bbox.x + 2,
      clientY: lineLbl.bbox.y + lineLbl.bbox.h / 2,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      preventDefault() {},
    });
    assert.equal(enteredObject, false, `겹친 ${overlapType} 개체가 [선] 표지 클릭을 가로채지 않아야 함`);
    assert.equal(cursor.isInPictureObjectSelection(), false);
    assert.equal(cursor.getPosition().codeGap, 2, '[선] 표지 앞(codeGap=2)에 커서 배치');
  }
});
