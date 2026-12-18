// [hwpx-cowork] 2026-12-15 숨은 설명·글자 겹치기 옆 Backspace·Delete = 그 부호 지우기(한/글 2022 실측).
// (줄 바꿈 문단 p9 첫 줄 편집의 조판 멈춤은 편집기 그리기 길에서만 나서 Node 호출로는 재현되지 않는다 — artifacts/caret-codes-20261215/tools/ui_p9.py)
// 기대값: artifacts/caret-codes-20261215/save-cmp `out/h-fx.json`·`out/h-ask.json`(숨은 데스크톱의 내 한/글이 codes_hangul_fx2 = save-cmp/fx-codes2.hwpx
// p5 '가나[숨은 설명]다라'·p8 '가나[글자 겹치기]다라' 의 그 자리에서 Delete·Backspace 를 하고 HWPX 로 저장한 문단 — 묻는 창에 '예'면 '가나다라',
// '아니요'면 그대로: 한/글은 지우기 전에 묻는다). 숨은 설명은 보기 켬에서만 멈출 자리(끔이면 건너뜀), 글자 겹치기는 켬·끔 모두 한 칸 개체.
// 편집기 길 = getCodeDeleteTarget → (묻는 창) → deleteCodeControl. 종전 엔진은 숨은 설명을 '지울 수 있는 부호가 아님'으로 거절하고(편집기는 숨은 설명을
// 지우기 대상에서 뺐다), 글자 겹치기는 대상으로 주지 않아 편집기가 옆 글자를 지웠다. 엔진은 RHWP_PKG(기본 vendor/rhwp/pkg).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpDocument } from './helpers/rhwp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fx = new Uint8Array(fs.readFileSync(path.join(root, 'tests/fixtures/codes_hangul_fx2.hwpx')));
const open = (codes) => { const d = new HwpDocument(fx); d.setShowControlCodes(codes); return d; };
const target = (d, para, charOffset, direction, gap) => JSON.parse(d.getCodeDeleteTarget(JSON.stringify({ sec: 0, para, cellPath: [], charOffset, direction, ...(gap === undefined ? {} : { gap }) })));
const text = (d, p) => d.getTextRange(0, p, 0, 99);

test('보기 켬 [숨은 설명] 앞 Delete·뒤 Backspace — 숨은 설명을 지운다(h-fx on p5 k2 del·k3 bs: 가나다라)', () => {
  for (const [off, dir, gap] of [[2, 'forward', 0], [2, 'backward', undefined]]) {
    const d = open(true);
    const t = target(d, 5, off, dir, gap);
    assert.equal(t.found, true, `${dir} 대상`);
    assert.equal(t.kind, 'hiddenComment');
    const r = JSON.parse(d.deleteCodeControl(JSON.stringify({ sec: 0, para: 5, cellPath: [], codeIndex: t.codeIndex })));
    assert.equal(r.ok, true);
    assert.equal(text(d, 5), '가나다라');
    assert.equal(d.getLogicalLength(0, 5), 4);
    assert.equal(JSON.parse(d.getCodeGap(JSON.stringify({ sec: 0, para: 5, charOffset: 2 }))).codes.length, 0, '부호가 남지 않는다');
  }
});

test('보기 끔 — 숨은 설명은 멈출 자리가 아니다: 옆 Delete 는 부호 대상이 없다(한/글 끔 p5 은 건너뜀)', () => {
  const d = open(false);
  assert.equal(target(d, 5, 2, 'forward').found, false);
});

test('글자 겹치기 앞 Delete·뒤 Backspace — 켬·끔 모두 글자 겹치기를 지운다(h-fx p8 k2 del·k3 bs: 가나다라)', () => {
  for (const codes of [true, false]) {
    for (const [off, dir] of [[2, 'forward'], [3, 'backward']]) {
      const d = open(codes);
      const t = target(d, 8, off, dir);
      assert.equal(t.found, true, `${codes ? '켬' : '끔'} ${dir} 대상`);
      assert.equal(t.objectType, 'charOverlap');
      assert.equal(t.charPos, 2);
      const r = JSON.parse(d.deleteCodeControl(JSON.stringify({ sec: 0, para: 8, cellPath: [], codeIndex: t.codeIndex })));
      assert.equal(r.ok, true);
      assert.equal(r.charOffset, 2);
      assert.equal(text(d, 8), '가나다라');
      assert.equal(d.getLogicalLength(0, 8), 4);
    }
  }
});

test('지운 숨은 설명·글자 겹치기는 저장 뒤 다시 열어도 없다', () => {
  const d = open(true);
  d.deleteCodeControl(JSON.stringify({ sec: 0, para: 5, cellPath: [], codeIndex: target(d, 5, 2, 'forward', 0).codeIndex }));
  d.deleteCodeControl(JSON.stringify({ sec: 0, para: 8, cellPath: [], codeIndex: target(d, 8, 2, 'forward').codeIndex }));
  const xml = new HwpDocument(d.exportHwpx());
  xml.setShowControlCodes(true);
  assert.equal(text(xml, 5), '가나다라');
  assert.equal(text(xml, 8), '가나다라');
  assert.equal(target(xml, 5, 2, 'forward', 0).found, false);
  assert.equal(target(xml, 8, 2, 'forward').found, false);
});

