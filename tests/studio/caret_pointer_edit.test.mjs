// Node에서 실제 Studio의 캐럿·마우스업·편집 명령과 WASM을 함께 실행한다.
// 좌표는 그린 줄/표지에서 읽고, 기대한 편집 결과는 원본 XML 순서와 한/글의 부호 경계 규칙으로 정한다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DOMParser } from '@xmldom/xmldom';
import { readZipSync } from '../../engine/zip-sync.js';
import { coworkBuildPlugins } from '../../studio/build/patches.mjs';
import { caretPointerDoc } from '../helpers/caret-pointer-doc.mjs';
import { HwpDocument, pkgDir } from '../helpers/rhwp.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const engineSource = process.env.RHWP_STUDIO_SOURCE || (process.env.RHWP_PKG
  ? JSON.parse(readFileSync(path.join(pkgDir, 'cowork-engine.json'), 'utf8')).source
  : 'vendor/rhwp');
const studio = path.resolve(root, engineSource, 'rhwp-studio');
const viteEntry = path.join(studio, 'node_modules/vite/dist/node/index.js');
const { createServer } = await import(pathToFileURL(viteEntry));
// 전체 편집기 빌드의 buildEnd는 모든 모듈을 요구한다. 이 시험이 읽는 모듈에 같은 load/transform을 쓴다.
const { load, transform } = coworkBuildPlugins({ studioSrc: studio })[0];
const vite = await createServer({
  root: studio, configFile: false, appType: 'custom', logLevel: 'silent',
  server: { middlewareMode: true, hmr: false, watch: null },
  resolve: { alias: {
    '@': path.join(studio, 'src'), '@wasm': pkgDir,
    '@cowork/performance': path.join(root, 'studio/performance'),
    '@cowork/web': path.join(root, 'web'), '@cowork/engine': path.join(root, 'engine'),
  } },
  plugins: [{ name: 'cowork-test-sources', enforce: 'pre', load, transform }],
});
after(() => vite.close());
const { CursorState } = await vite.ssrLoadModule('/src/engine/cursor.ts');
const { WasmBridge } = await vite.ssrLoadModule('/src/core/wasm-bridge.ts');
const { onMouseUp } = await vite.ssrLoadModule('/src/engine/input-handler-mouse.ts');
const { handleBackspace, handleDelete } = await vite.ssrLoadModule('/src/engine/input-handler-text.ts');
const { InputHandler } = await vite.ssrLoadModule('/src/engine/input-handler.ts');
const { InsertTextCommand, DeleteSelectionCommand } = await vite.ssrLoadModule('/src/engine/command.ts');
const { codeControlTarget } = await vite.ssrLoadModule('/src/engine/input-handler-code-delete.ts');
const sample = caretPointerDoc();
const cells = readFileSync(new URL('../fixtures/codes_hangul_cells.hwpx', import.meta.url));
const hash = createHash('sha256').update(readFileSync(path.join(pkgDir, 'rhwp_bg.wasm'))).digest('hex');
console.log('WASM', hash, 'Studio', path.relative(root, studio));

function open(t, bytes, show) {
  const d = new HwpDocument(bytes);
  t.after(() => d.free());
  const w = new WasmBridge();
  w.doc = d;
  w.setShowControlCodes(show);
  return { w, cursor: new CursorState(w) };
}

function findLine(w, page, para, cellIndex = null) {
  function visit(n, cell) {
    if (n.type === 'TextLine' && n.pi === para && cell === cellIndex) return n;
    if (n.type === 'Table') {
      for (const [i, c] of n.children.filter(c => c.type === 'Cell').entries()) {
        const line = visit(c, i);
        if (line) return line;
      }
    } else {
      for (const c of n.children || []) {
        const line = visit(c, cell);
        if (line) return line;
      }
    }
  }
  const line = visit(JSON.parse(w.doc.getPageRenderTree(page)), null);
  assert.ok(line, `쪽 ${page}, 문단 ${para}, 칸 ${cellIndex}에 줄이 있어야 합니다`);
  return line;
}

function runBox(line, text) {
  const run = line.children.find(r => r.type === 'TextRun' && r.text === text);
  assert.ok(run, `줄에 ${text}가 있어야 합니다`);
  return run.bbox;
}

function hit(w, page, box, x) {
  return w.hitTest(page, x, box.y + box.h / 2);
}

// 내보낸 HWPX의 해당 문단을 읽는다. 표나 머리말 안쪽 글은 본문에 섞지 않는다.
function savedContent(w, para, cellIndex = null) {
  const xml = readZipSync(w.doc.exportHwpx()).getText('Contents/section0.xml');
  const body = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  const children = el => Array.from(el.childNodes).filter(n => n.nodeType === 1);
  let p = children(body).filter(n => n.localName === 'p')[para];
  if (cellIndex !== null) p = p.getElementsByTagName('hp:tc')[cellIndex].getElementsByTagName('hp:p')[0];
  const pieces = [];
  for (const run of children(p).filter(n => n.localName === 'run')) {
    for (const n of children(run)) {
      if (n.localName === 'ctrl') {
        for (const c of children(n)) if (c.localName !== 'colPr') pieces.push(`[${c.localName}]`);
      } else if (n.localName === 'tbl') pieces.push('[tbl]');
      else if (n.localName === 't') {
        for (const c of Array.from(n.childNodes)) pieces.push(c.localName === 'tab' ? '\t' : c.textContent);
      }
    }
  }
  return pieces.join('');
}

function adjacent(w, cursor) {
  const pos = cursor.getPosition();
  return ['backward', 'forward'].map(dir =>
    w.getCodeDeleteTarget(codeControlTarget(pos), pos.charOffset, pos.codeGap, dir)?.kind ?? null);
}

function pressDelete(w, cursor, key) {
  const host = {
    wasm: w, cursor,
    executeOperation(op) {
      assert.equal(op.kind, 'command');
      cursor.moveTo(op.command.execute(w), true);
      op.command.discard?.(w);
    },
  };
  (key === 'Backspace' ? handleBackspace : handleDelete).call(host, cursor.getPosition(), cursor.isInCell());
}

function typeAndErase(w, cursor, key) {
  cursor.moveTo(new InsertTextCommand(cursor.getPosition(), 'X').execute(w), true);
  if (key === 'Delete') cursor.moveHorizontal(-1);
  pressDelete(w, cursor, key);
}

const firstLine = [
  ['왼쪽 여백', true, '[쪽 번호 위치]', 'margin', [null, 'pageNum'], 'Z[pageNum][header]1[tbl]'],
  ['쪽 번호와 머리말 사이', true, '[머리말(양쪽)]', 'left', ['pageNum', 'header'], '[pageNum]Z[header]1[tbl]'],
  ['보이는 머리말 뒤 숫자 앞', true, '1', 'left', ['header', null], '[pageNum][header]Z1[tbl]'],
  ['숨은 머리말 뒤 숫자 앞', false, '1', 'left', [null, null], '[pageNum][header]Z1[tbl]'],
];
for (const [name, show, label, side, targets, expected] of firstLine) {
  test(`첫 줄 ${name} — 클릭, Backspace·Delete 대상, 입력 후 저장 순서`, t => {
    const { w, cursor } = open(t, sample, show);
    const box = runBox(findLine(w, 0, 0), label);
    cursor.moveToHit(hit(w, 0, box, side === 'margin' ? box.x - 3 : box.x + box.w * 0.1));
    const pos = cursor.getPosition();
    assert.deepEqual([pos.paragraphIndex, pos.parentParaIndex, pos.charOffset], [0, undefined, 0]);
    assert.ok(Math.abs(cursor.rect.x - box.x) < 0.5, `캐럿 ${cursor.rect.x}, 표지/숫자 왼쪽 ${box.x}`);
    assert.deepEqual(adjacent(w, cursor), targets);
    new InsertTextCommand(pos, 'Z').execute(w);
    assert.equal(savedContent(w, 0), expected);
  });
  for (const key of ['Backspace', 'Delete']) {
    test(`첫 줄 ${name} — X를 쓰고 ${key}로 지운 뒤 다음 글자가 처음 클릭한 자리에 들어간다`, t => {
      const { w, cursor } = open(t, sample, show);
      const box = runBox(findLine(w, 0, 0), label);
      cursor.moveToHit(hit(w, 0, box, side === 'margin' ? box.x - 3 : box.x + box.w * 0.1));
      const oldX = cursor.getRect().x;
      typeAndErase(w, cursor, key);
      assert.equal(savedContent(w, 0), '[pageNum][header]1[tbl]');
      assert.deepEqual(adjacent(w, cursor), targets);
      assert.ok(Math.abs(cursor.getRect().x - oldX) < 0.5, `다음 캐럿 x ${cursor.getRect().x}, 처음 x ${oldX}`);
      new InsertTextCommand(cursor.getPosition(), 'Z').execute(w);
      assert.equal(savedContent(w, 0), expected);
    });
  }
}

for (const show of [false, true]) for (const key of ['Backspace', 'Delete']) {
  test(`첫 줄 숫자 뒤·표 앞, 보기 ${show} — ${key}로 입력을 지운 뒤 같은 자리에 다시 입력`, t => {
    const { w, cursor } = open(t, sample, show);
    const box = runBox(findLine(w, 0, 0), '1');
    cursor.moveToHit(hit(w, 0, box, box.x + box.w * 0.8));
    assert.equal(cursor.getPosition().charOffset, 1);
    typeAndErase(w, cursor, key);
    assert.equal(cursor.getPosition().charOffset, 1);
    assert.equal(savedContent(w, 0), '[pageNum][header]1[tbl]');
    new InsertTextCommand(cursor.getPosition(), 'Z').execute(w);
    assert.equal(savedContent(w, 0), '[pageNum][header]1Z[tbl]');
  });
}

// 한/글 2022 PDF: 왼쪽 바깥 여백 0·283·1500 HWPUNIT에서 1과 표 사이에 넣은 Q의 x는 모두 90.551pt.
for (const margin of [0, 283, 1500]) for (const show of [false, true]) {
  test(`인라인 표 왼쪽 여백 ${margin}, 부호 보기 ${show} — 바로 앞 글자의 오른쪽은 그 글자 뒤`, t => {
    const { w, cursor } = open(t, caretPointerDoc({ tableLeftMargin: margin }), show);
    const box = runBox(findLine(w, 0, 0), '1');
    const right = w.getCursorRect(0, 0, 1);
    assert.ok(Math.abs(right.x - box.x - box.w) < 0.25,
      `숫자 오른쪽 ${box.x + box.w}, 숫자 뒤 캐럿 ${right.x}`);
    cursor.moveToHit(hit(w, 0, box, box.x + box.w * 0.65));
    assert.equal(cursor.getPosition().charOffset, 1);
    pressDelete(w, cursor, 'Backspace');
    assert.equal(savedContent(w, 0), '[pageNum][header][tbl]');
  });
}

test('인라인 표가 다음 줄로 넘어가면 표 안 클릭은 그 줄의 칸을 편집한다', t => {
  const prefix = 'W'.repeat(36);
  const { w, cursor } = open(t, caretPointerDoc({ firstLineText: prefix }), false);
  const before = runBox(findLine(w, 0, 0), prefix);
  const cell = findLine(w, 0, 0, 0).bbox;
  assert.ok(cell.y > before.y + before.h, '표가 앞 글과 다른 줄에 있어야 한다');
  cursor.moveToHit(hit(w, 0, cell, cell.x + 1));
  assert.equal(cursor.getPosition().cellPath.at(-1).cellIndex, 0);
  new InsertTextCommand(cursor.getPosition(), 'Z').execute(w);
  assert.equal(savedContent(w, 0, 0), 'Z표');
  assert.equal(savedContent(w, 0), '[pageNum][header]' + prefix + '[tbl]');
});

for (const show of [false, true]) {
  for (const key of ['Backspace', 'Delete']) {
    test(`표가 다음 줄로 밀린 앞줄 끝, 부호 보기 ${show} — 클릭 후 ${key}로 입력을 지워도 그 줄에서 편집`, t => {
      const prefix = 'W'.repeat(36);
      const { w, cursor } = open(t, caretPointerDoc({ firstLineText: prefix }), show);
      const end = runBox(findLine(w, 0, 0), prefix);
      cursor.moveToHit(hit(w, 0, end, end.x + end.w - 1));
      assert.equal(cursor.getPosition().charOffset, prefix.length);
      typeAndErase(w, cursor, key);
      cursor.updateRect(); // 다음 화면 갱신에도 같은 줄
      assert.equal(cursor.getPosition().charOffset, prefix.length);
      const rect = cursor.getRect();
      assert.ok(Math.abs(rect.x - end.x - end.w) < 0.3 && end.y <= rect.y + rect.height / 2 &&
        rect.y + rect.height / 2 <= end.y + end.h, JSON.stringify({ rect, end }));
      new InsertTextCommand(cursor.getPosition(), 'Z').execute(w);
      assert.equal(savedContent(w, 0), '[pageNum][header]' + prefix + 'Z[tbl]');
    });
  }
  test(`표가 다음 줄로 밀린 경계, 부호 보기 ${show} — 방향키로 다음 줄 시작에 도착`, t => {
    const prefix = 'W'.repeat(36);
    const { w, cursor } = open(t, caretPointerDoc({ firstLineText: prefix }), show);
    cursor.moveTo({ sectionIndex: 0, paragraphIndex: 0, charOffset: prefix.length - 1 });
    cursor.moveHorizontal(1);
    const cell = findLine(w, 0, 0, 0).bbox;
    assert.equal(cursor.getPosition().charOffset, prefix.length);
    const rect = cursor.getRect();
    assert.ok(rect.y + rect.height > cell.y && rect.y < cell.y + cell.h);
  });
}

for (const side of ['앞', '뒤']) for (const key of ['Backspace', 'Delete']) {
  test(`표 칸 책갈피 ${side} — 입력한 글을 ${key}로 지우고 같은 쪽에 다시 입력`, t => {
    const { w, cursor } = open(t, cells, true);
    const box = runBox(findLine(w, 0, 0, 0), '[책갈피]');
    cursor.moveToHit(hit(w, 0, box, box.x + box.w * (side === '앞' ? 0.2 : 0.8)));
    typeAndErase(w, cursor, key);
    assert.equal(savedContent(w, 1, 0), '가나[bookmark]다라');
    new InsertTextCommand(cursor.getPosition(), 'Z').execute(w);
    assert.equal(savedContent(w, 1, 0), side === '앞' ? '가나Z[bookmark]다라' : '가나[bookmark]Z다라');
  });
}

for (const show of [false, true]) {
  for (const [name, page, para] of [['빈 문단', 0, 1], ['쪽 넘긴 빈 문단', 1, 3]]) {
    test(`${name}, 부호 보기 ${show} — 클릭한 쪽과 줄에 입력`, t => {
      const { w, cursor } = open(t, sample, show);
      const box = findLine(w, page, para).bbox;
      cursor.moveToHit(hit(w, page, box, box.x + 3));
      const pos = cursor.getPosition();
      assert.deepEqual([pos.paragraphIndex, pos.charOffset, cursor.rect.pageIndex], [para, 0, page]);
      new InsertTextCommand(pos, 'Z').execute(w);
      assert.equal(savedContent(w, para), 'Z');
      assert.equal(savedContent(w, 0), '[pageNum][header]1[tbl]');
    });
  }
  for (const [name, page, para, left, before, afterTab] of [
    ['본문 중간 탭', 1, 4, 1, 'AZ\tB', 'A\tZB'],
    ['쪽 첫 줄 책갈피 뒤의 탭', 2, 5, 0, '[bookmark]Z\tQ', '[bookmark]\tZQ'],
  ]) {
    for (const [fraction, expectedOffset, expected] of [[0.25, left, before], [0.75, left + 1, afterTab]]) {
      test(`${name}, 부호 보기 ${show}, 탭 폭 ${fraction} — 클릭 후 입력`, t => {
        const { w, cursor } = open(t, sample, show);
        const box = findLine(w, page, para).bbox;
        const a = w.getCursorRect(0, para, left), b = w.getCursorRect(0, para, left + 1);
        assert.ok(b.x > a.x && a.pageIndex === page && b.pageIndex === page);
        cursor.moveToHit(hit(w, page, box, a.x + fraction * (b.x - a.x)));
        const pos = cursor.getPosition();
        assert.deepEqual([pos.paragraphIndex, pos.charOffset], [para, expectedOffset]);
        new InsertTextCommand(pos, 'Z').execute(w);
        assert.equal(savedContent(w, para), expected);
      });
    }
  }
}

// 실제 드래그 처리기에 쪽 좌표를 건넨다. 페인트·스크롤·DOM 이벤트 등록만 생략한다.
// 두 화소 좌표는 서로 다른 편집 자리여도 글자 번호는 같을 수 있다.
function drag(w, cursor, page, from, to, pendingFrame = false, lastMove = to) {
  cursor.clearSelection();
  cursor.moveToHit(w.hitTest(page, from.x, from.y));
  cursor.setAnchor();
  const handler = Object.assign(Object.create(InputHandler.prototype), {
    wasm: w, cursor, isDragging: true, dragRafId: pendingFrame ? 1 : 0,
    dragLastClientX: lastMove.x, dragLastClientY: lastMove.y,
    hitTestFromClientPoint: (x, y) => w.hitTest(page, x, y),
    stopTextSelectionDrag() { this.isDragging = false; },
    updateCaretDuringDrag() {}, updateCaret() {}, applyHighlightPenToSelection() {},
  });
  if (!pendingFrame) handler.updateTextSelectionDragFromPointer();
  onMouseUp.call(handler, { button: 0, clientX: to.x, clientY: to.y });
}

globalThis.cancelAnimationFrame ??= () => {};
for (const [name, bytes, para, cell, label, before, afterDelete] of [
  ['본문', sample, 0, null, '[머리말(양쪽)]', '[pageNum][header]1[tbl]', '[pageNum]1[tbl]'],
  ['부호만 든 빈 줄', sample, 2, null, '[책갈피]', '[bookmark]', ''],
  ['표 첫 칸', cells, 1, 0, '[책갈피]', '가나[bookmark]다라', '가나다라'],
]) {
  for (const reverse of [false, true]) for (const pending of [false, true]) {
    test(`${name} 부호 하나 드래그 ${reverse ? '←' : '→'} · 마지막 화면 갱신 ${pending ? '전' : '후'} 버튼 놓기, 삭제, 되돌리기`, t => {
      const { w, cursor } = open(t, bytes, true);
      const box = runBox(findLine(w, 0, cell === null ? para : 0, cell), label);
      const y = box.y + box.h / 2;
      const left = { x: box.x + box.w * 0.2, y }, right = { x: box.x + box.w * 0.8, y };
      drag(w, cursor, 0, reverse ? right : left, reverse ? left : right, pending);
      const range = cursor.getCodeGapSelection();
      assert.ok(range, '버튼을 놓은 뒤에도 부호 하나가 선택되어야 합니다');
      assert.equal(range.last - range.first, 1);
      const sel = cursor.getSelectionOrdered();
      const del = new DeleteSelectionCommand(sel.start, sel.end);
      del.execute(w);
      assert.equal(savedContent(w, para, cell), afterDelete);
      del.undo(w);
      assert.equal(savedContent(w, para, cell), before);
      del.discard(w);
    });
  }
}

// 짧은 두 줄에서는 같은 자리를 포함해 도달 가능한 모든 양끝 조합을 검사한다.
// XML에서 탭은 한 글자이고 책갈피는 글자를 차지하지 않는다. 숨긴 책갈피 앞에는 마우스가 설 수 없다.
for (const [para, page, tokens] of [[4, 1, ['A', '\t', 'B']], [5, 2, ['[bookmark]', '\t', 'Q']]]) {
  for (const show of [false, true]) {
    test(`문단 ${para}, 보기 ${show} — 모든 마우스 시작·끝 조합의 저장 결과`, t => {
      const { w, cursor } = open(t, sample, show);
      const stops = [];
      let charOffset = 0;
      for (let i = 0; i <= tokens.length; i++) {
        const mark = tokens[i] === '[bookmark]';
        if (mark && !show) continue;
        const rect = mark ? w.getCodeGapCaretAt({ sec: 0, para }, charOffset, 0) : w.getCursorRect(0, para, charOffset);
        assert.equal(rect.pageIndex, page);
        stops.push({ i, x: rect.x, y: rect.y + rect.height / 2 });
        if (!mark) charOffset++;
      }
      for (const start of stops) for (const end of stops) {
        drag(w, cursor, page, start, end);
        const sel = cursor.getSelectionOrdered();
        const context = `시작 ${start.i}, 끝 ${end.i}`;
        if (start === end) {
          assert.equal(sel, null, context);
          continue;
        }
        assert.ok(sel, context);
        const lo = Math.min(start.i, end.i), hi = Math.max(start.i, end.i);
        const expected = [...tokens.slice(0, lo), ...tokens.slice(hi)].join('');
        const del = new DeleteSelectionCommand(sel.start, sel.end);
        del.execute(w);
        assert.equal(savedContent(w, para), expected, context);
        del.undo(w);
        assert.equal(savedContent(w, para), tokens.join(''), context);
        del.discard(w);
      }
      t.diagnostic(`${stops.length ** 2}개 시작·끝 조합`);
    });
  }
}

test('여러 줄을 끌고 마지막 이동 이벤트와 다른 좌표에서 버튼을 놓으면 놓은 글자까지 선택', t => {
  const { w, cursor } = open(t, sample, true);
  const text = savedContent(w, 6);
  const at = offset => {
    const rect = w.getCursorRect(0, 6, offset);
    return { x: rect.x, y: rect.y + rect.height / 2, page: rect.pageIndex };
  };
  const start = at(2), last = at(5), end = at(text.length - 2);
  assert.ok(end.y > start.y && end.page === start.page);
  drag(w, cursor, start.page, start, end, false, last);
  const sel = cursor.getSelectionOrdered();
  assert.deepEqual([sel.start.charOffset, sel.end.charOffset], [2, text.length - 2]);
  const del = new DeleteSelectionCommand(sel.start, sel.end);
  del.execute(w);
  assert.equal(savedContent(w, 6), text.slice(0, 2) + text.slice(-2));
  del.discard(w);
});

test('중첩 표에서 글자 드래그가 다른 안쪽 칸의 편집 자리로 넘어가지 않는다', t => {
  const bytes = readFileSync(new URL('../fixtures/layout/nested-tables-20261120/inline-wide.hwpx', import.meta.url));
  const { w, cursor } = open(t, bytes, false);
  const at = cellIndex => {
    const path = [{ controlIndex: 0, cellIndex: 0, cellParaIndex: 0 }, { controlIndex: 0, cellIndex, cellParaIndex: 0 }];
    const rect = w.getCursorRectByPath(0, 2, JSON.stringify(path), 0);
    const point = { x: rect.x + 2, y: rect.y + rect.height / 2 };
    assert.deepEqual(w.hitTest(0, point.x, point.y).cellPath, path);
    return point;
  };
  drag(w, cursor, 0, at(0), at(1));
  assert.equal(cursor.getPosition().cellPath.at(-1).cellIndex, 0);
  assert.equal(cursor.getSelectionOrdered(), null);
});
