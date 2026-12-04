// node --test tests/memo_keep_on_edit.test.mjs — 메모는 사용자가 메모 조판 부호를 지울 때만 지워진다(2026-12-03 사용자 규칙).
// 붙은 글을 모두 지워도, 빈칸만 감싼·글 없는 메모여도, 빈 메모 안에서 한글을 조합해도, 문단·구역을 합쳐도 메모는 남는다.
// 대조: 메모 부호까지 감싼 선택 지우기·[메모 시작] 부호 지우기는 메모를 지운다.
// 편집기 엔진(rhwp WASM, RHWP_PKG 또는 vendor/rhwp/pkg)을 편집기와 같은 호출 차례로 부른다(rhwp-studio/src/engine/command.ts
// replaceTextWithMutationEffects 틈 가운데 캐럿 = deleteText → insertTextAtCodeGap). 운영 문서 12-03 결함 기록 artifacts/memo-loss-20261203/README.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// 반영 전에는 artifacts/memo-loss-20261203/stage/tests 에서 돈다 — 그때는 저장소 루트에서 실행한다고 본다
const root = fs.existsSync(path.join(here, '..', 'package.json')) ? path.resolve(here, '..') : process.cwd();
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }

const SEED = fs.readFileSync(path.join(root, 'tests/fixtures/hangul_trk_brk_base.hwpx'));
const ok = (r) => { const v = JSON.parse(r); assert.ok(v.ok !== false, r); return v; };

/** p0 = 빈 메모만 든 빈 문단, p1 = '가 나다'(가운데 빈칸 ' ' 을 감싼 메모), 그 뒤는 시험지 본문 */
function seeded() {
  const d = new mod.HwpDocument(new Uint8Array(SEED));
  assert.equal(JSON.parse(d.getMemoList()).length, 0, '시험지에 메모가 없어야 한다');
  ok(d.insertParagraph(0, 0));
  ok(d.insertParagraph(0, 0));
  ok(d.insertMemo(0, 0, 0, 0, JSON.stringify({ author: '시험', text: '빈 메모' })));
  ok(d.insertText(0, 1, 0, '가 나다'));
  ok(d.insertMemo(0, 1, 1, 2, JSON.stringify({ author: '시험', text: '빈칸 메모' })));
  return d;
}
const memos = (d) => JSON.parse(d.getMemoList()).filter((m) => m.place === 'body')
  .map((m) => ({ sec: m.sectionIndex, para: m.paraIndex, s: m.startCharIdx, e: m.endCharIdx, text: m.text }));
const saved = (d) => memos(new mod.HwpDocument(new Uint8Array(d.exportHwpx())));
const gapCodes = (d, sec, para, off) => JSON.parse(d.getCodeGap(JSON.stringify({ sec, para, charOffset: off }))).codes ?? [];
// 편집기 insertTextAtCodeGapIfMid
const typeAtGap = (d, sec, para, off, gap, text) => {
  if (gapCodes(d, sec, para, off).length === 0) { d.insertText(sec, para, off, text); return; }
  ok(d.insertTextAtCodeGap(JSON.stringify({ sec, para, charOffset: off, gap, text })));
};
/** 두 메모가 모두 남았는가(편집 뒤·저장 뒤) */
function bothKept(d, label) {
  for (const list of [memos(d), saved(d)]) {
    assert.ok(list.some((m) => m.text.includes('빈 메모')), `${label}: 빈 메모가 사라짐 ${JSON.stringify(list)}`);
    assert.ok(list.some((m) => m.text.includes('빈칸 메모')), `${label}: 빈칸 메모가 사라짐 ${JSON.stringify(list)}`);
  }
}

test('빈 메모 안 한글 조합(ㅁ → 메 → 멤 → 메모): 메모가 남고 글은 메모 안', () => {
  const d = seeded();
  let len = 0;
  for (const s of ['ㅁ', '메', '멤', '메모']) {
    if (len) d.deleteText(0, 0, 0, len);
    typeAtGap(d, 0, 0, 0, 1, s);
    len = [...s].length;
  }
  bothKept(d, '조합');
  const m = memos(d).find((x) => x.text.includes('빈 메모'));
  assert.deepEqual([m.para, m.s, m.e], [0, 0, 2], '조합한 글 "메모" 가 메모 범위 안');
});

test('빈칸을 감싼 메모: 빈칸을 지워도 남는다', () => {
  const d = seeded();
  d.deleteText(0, 1, 1, 1); // ' '
  bothKept(d, '빈칸 지우기');
  const m = memos(d).find((x) => x.text.includes('빈칸 메모'));
  assert.deepEqual([m.para, m.s, m.e], [1, 1, 1]);
});

test('메모 글을 Backspace 로 모두 지워도 남는다', () => {
  const d = seeded();
  typeAtGap(d, 0, 0, 0, 1, '가나');
  d.deleteText(0, 0, 1, 1);
  d.deleteText(0, 0, 0, 1);
  bothKept(d, 'Backspace');
});

test('메모 글만 꼭 맞게 골라 지우기(부호는 선택 경계 밖): 남는다', () => {
  const d = seeded();
  d.deleteRange(0, 1, 1, 1, 2); // p1 의 ' ' 만
  bothKept(d, '골라 지우기');
});

test('문단 합치기(Backspace·Delete = mergeParagraph): 빈 메모 문단 + 다음 문단, 앞 글 문단 + 메모 문단', () => {
  let d = seeded();
  ok(d.mergeParagraph(0, 1)); // p1 머리 Backspace = p0 끝 Delete(편집기 MergeNextParagraph 도 mergeParagraph(para + 1))
  bothKept(d, 'Backspace 합치기');
  d = seeded();
  ok(d.insertParagraph(0, 0));
  d.insertText(0, 0, 0, '앞 글');
  ok(d.mergeParagraph(0, 1)); // 빈 메모 문단을 앞 글 문단에
  bothKept(d, '메모 문단을 앞 문단에');
});

test('구역 나누고 합치기: 메모 문단 앞·뒤에서', () => {
  for (const [para, off] of [[1, 0], [0, 0], [2, 0]]) {
    const d = seeded();
    ok(d.splitSection(0, para, off));
    ok(d.mergeSection(1));
    bothKept(d, `구역 ${para}:${off}`);
  }
});

test('메모 끝에 걸친 선택 지우기: 붙은 글만 줄고 메모는 남는다', () => {
  const d = seeded();
  d.deleteRange(0, 1, 1, 1, 3); // ' 나' — 빈칸 메모 [1,2) 의 끝 부호만 선택 안
  bothKept(d, '끝에 걸친 선택');
});

test('대조(한/글 실측): 빈 메모 줄 머리에서 시작한 선택 지우기는 그 줄의 메모를 지운다(줄 머리 캐럿 = 부호 앞)', () => {
  const d = seeded();
  d.deleteRange(0, 0, 0, 1, 0);
  const list = memos(d);
  assert.ok(!list.some((m) => m.text.includes('빈 메모')), JSON.stringify(list));
  assert.ok(list.some((m) => m.text.includes('빈칸 메모')));
});

test('대조: 메모 부호까지 감싼 선택 지우기는 그 메모를 지운다', () => {
  const d = seeded();
  d.deleteRange(0, 1, 0, 1, 3); // '가 나' — 빈칸 메모의 시작·끝 부호(틈 1·2)가 선택 한가운데
  const list = memos(d);
  assert.ok(!list.some((m) => m.text.includes('빈칸 메모')), JSON.stringify(list));
  assert.ok(list.some((m) => m.text.includes('빈 메모')));
});

test('대조: [메모 시작] 부호 지우기는 메모를 지운다', () => {
  const d = seeded();
  const memo = gapCodes(d, 0, 0, 0).find((c) => c.kind === 'memo' && c.item === 'control');
  ok(d.deleteCodeControl(JSON.stringify({ sec: 0, para: 0, codeIndex: memo.codeIndex })));
  const list = memos(d);
  assert.ok(!list.some((m) => m.text.includes('빈 메모')), JSON.stringify(list));
  assert.ok(list.some((m) => m.text.includes('빈칸 메모')));
});
