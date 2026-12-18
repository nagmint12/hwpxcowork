// [hwpx-cowork] 2026-12-15 조판 부호 틈 자리의 선택 지우기 = 한/글 2022 실측.
// 편집기의 선택 지우기(Shift+→ 한 칸 고르기 → Delete·Backspace·글자 치기·잘라 붙이기)를 엔진만으로 한다 — 편집기 DeleteSelectionCommand 가
// 부르는 deleteRangeAtCodeGaps(선택의 시작·끝 = 논리 자리와 틈 자리, -1 = 틈 끝).
// 기대값: artifacts/caret-codes-20261215/save-cmp `out/h-sel.json`(한/글 2022 COM — 숨은 데스크톱의 내 한/글이 같은 자리에서
// MoveSelRight 한 칸 → Delete 등을 하고 HWPX 로 저장한 문단, 보기 켬·끔 1,328 사례). 고른 자리는 편집기가 같은 화살표에서 멈춘 자리
// (`out/r5/all.json` stops). 문단 그림은 엔진 질의(getCodeGap 부호 · 글)로 적는다: [부호]글…, 글자처럼 취급한 개체 한 칸은 {obj}.
// 엔진은 RHWP_PKG(기본 vendor/rhwp/pkg).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpDocument } from './helpers/rhwp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = new Uint8Array(fs.readFileSync(path.join(root, 'tests/fixtures/codes_hangul_all.hwpx')));

function describe(d, p) {
  const n = d.getLogicalLength(0, p);
  let s = '';
  for (let i = 0; i <= n; i++) {
    const g = JSON.parse(d.getCodeGap(JSON.stringify({ sec: 0, para: p, charOffset: i })));
    s += g.codes.map((c) => `[${c.kind}]`).join('');
    if (i < n) {
      const t = d.logicalToTextOffset(0, p, i);
      const t2 = d.logicalToTextOffset(0, p, i + 1);
      s += t2 > t ? d.getTextRange(0, p, t, t2 - t) : '{obj}';
    }
  }
  return s;
}

// [이름, 문단, 시작 off, 시작 gap, 끝 off, 끝 gap, 지우기 전, 지운 뒤, 한/글 실측(h-sel.json 사례 · 토큰)]
const CASES = [
  // 틈의 부호는 두 캐럿 사이에 든 것만 — 부호 하나만 고르면(같은 글자 자리) 그 부호가 지워지고, 그 뒤 글자만 고르면 부호는 남는다
  ['쪽 번호 위치만', 0, 0, 0, 0, -1, '[pageNum]가나[object]다라', '가나[object]다라', 'on p0 k0: SEC COL 가나 LINE 다라'],
  ['쪽 번호 위치 뒤 글자', 0, 0, -1, 1, -1, '[pageNum]가나[object]다라', '[pageNum]나[object]다라', 'on p0 k1: SEC COL PAGENUM 나 LINE 다라'],
  // 끝 캐럿이 틈 끝이면 그 틈의 부호(선)도 범위 안 — 보기를 끈 편집기는 틈 자리에 서지 않는다
  ['글자와 끝 틈의 선', 0, 1, -1, 2, -1, '[pageNum]가나[object]다라', '[pageNum]가다라', 'off p0 k1: SEC COL PAGENUM 가다라'],
  ['감추기만', 18, 2, 0, 2, 1, '가나[pageHiding][object]다라', '가나[object]다라', 'on p18 k2: 가나 LINE 다라'],
  ['선만', 18, 2, 1, 2, -1, '가나[pageHiding][object]다라', '가나[pageHiding]다라', 'on p18 k3: 가나 HIDE 다라'],
  ['글자와 끝 틈의 감추기·선', 18, 1, -1, 2, -1, '가나[pageHiding][object]다라', '가다라', 'off p18 k1: 가다라'],
  ['글자 뒤 감추기 앞까지', 20, 3, -1, 4, 0, '가나다라[pageHiding]', '가나다[pageHiding]', 'on p20 k3: 가나다 HIDE'],
  // 글자처럼 취급한 그림·각주·수식은 논리 칸 하나 — 글자 축으로 재면 뒤 글자를 지웠다
  ['글자처럼 취급한 그림', 5, 2, -1, 3, -1, '가나{obj}다라', '가나다라', 'on p5 k2: 가나다라'],
  ['각주', 14, 2, -1, 3, -1, '가나{obj}다라', '가나다라', 'on p14 k2: 가나다라'],
  ['수식', 17, 2, -1, 3, -1, '가나{obj}다라', '가나다라', 'on p17 k2: 가나다라'],
  // 필드는 표지 하나라도 범위 안이면 풀고 글은 남긴다
  ['메모 시작 표지', 7, 2, 0, 2, -1, '가나[memo]마바[memo]다라', '가나마바다라', 'on p7 k2: 가나마바다라'],
  ['메모 안 한 글자', 7, 2, -1, 3, -1, '가나[memo]마바[memo]다라', '가나[memo]바[memo]다라', 'on p7 k3: 가나 MEMO(메모 본문) 바 FE 다라'],
  ['빈 누름틀 시작 표지 — 안내문이 글로 남는다', 11, 2, 0, 2, 1, '가나[clickHere][clickHere]다라', '가나여기에 입력다라', 'on p11 k2: 가나여기에 입력다라'],
  ['빈 누름틀 끝 표지', 11, 2, 1, 2, -1, '가나[clickHere][clickHere]다라', '가나다라', 'on p11 k3: 가나다라'],
  ['문서 정보 시작 표지', 12, 2, 0, 2, -1, '가나[field]2026년 10월 30일 금요일 오전 9:42:04[field]다라', '가나2026년 10월 30일 금요일 오전 9:42:04다라', 'on p12 k2: 가나2026년 … 9:42:04다라'],
  // 읽기 전용 필드(문서 정보) 안 글은 지우지 않는다
  ['문서 정보 안 글자 — 그대로', 12, 2, -1, 3, -1, '가나[field]2026년 10월 30일 금요일 오전 9:42:04[field]다라', '가나[field]2026년 10월 30일 금요일 오전 9:42:04[field]다라', 'on p12 k3: 바뀌지 않음'],
];

for (const [name, p, so, sg, eo, eg, before, after] of CASES) {
  test(`선택 지우기 — ${name}`, () => {
    const d = new HwpDocument(src);
    assert.equal(describe(d, p), before);
    const r = JSON.parse(d.deleteRangeAtCodeGaps(0, p, so, sg, p, eo, eg));
    assert.equal(r.ok, true);
    assert.equal(describe(d, p), after);
  });
}

test('지운 뒤 캐럿 틈 — 남은 앞 부호 뒤에서 글자를 친다(한/글 on p18 k3 seltype: 가나 HIDE Z다라)', () => {
  const d = new HwpDocument(src);
  const r = JSON.parse(d.deleteRangeAtCodeGaps(0, 18, 2, 1, 18, 2, -1));
  assert.equal(r.codeGap, 1);
  d.insertTextAtCodeGap(JSON.stringify({ sec: 0, para: 18, charOffset: r.charOffset, gap: r.codeGap, text: 'Z' }));
  assert.equal(describe(d, 18), '가나[pageHiding]Z다라');
});

test('지운 뒤 캐럿 틈 — 지운 부호 앞이면 뒤 부호 앞(한/글 on p18 k2 seltype: 가나Z LINE 다라)', () => {
  const d = new HwpDocument(src);
  const r = JSON.parse(d.deleteRangeAtCodeGaps(0, 18, 2, 0, 18, 2, 1));
  assert.equal(r.codeGap, 0);
  d.insertTextAtCodeGap(JSON.stringify({ sec: 0, para: 18, charOffset: r.charOffset, gap: r.codeGap, text: 'Z' }));
  assert.equal(describe(d, 18), '가나Z[object]다라');
});

test('읽기 전용 필드 안 선택은 막혔다고 알린다(편집기는 글자를 치지 않는다 — 한/글 on p12 k3 seltype 바뀌지 않음)', () => {
  const d = new HwpDocument(src);
  const r = JSON.parse(d.deleteRangeAtCodeGaps(0, 12, 2, -1, 12, 3, -1));
  assert.equal(r.blocked, true);
});

test('잘라 붙이면 책갈피도 옮겨진다 — 복사해 붙이면 빠진다(한/글 on p10 cut: 가나다라 BM)', () => {
  const d = new HwpDocument(src);
  assert.equal(describe(d, 10), '가나[bookmark]다라');
  d.copyCodeGap(0, 10, '[]', 2, 0, 1);
  d.deleteRangeAtCodeGaps(0, 10, 2, 0, 10, 2, -1);
  assert.equal(describe(d, 10), '가나다라');
  d.pasteInternalAtCodeGap(0, 10, d.getLogicalLength(0, 10), -1);
  assert.equal(describe(d, 10), '가나다라[bookmark]');
  // 이미 문서에 같은 이름이 있으면 붙지 않는다
  d.pasteInternalAtCodeGap(0, 10, 0, 0);
  assert.equal(describe(d, 10), '가나다라[bookmark]');
});

// 표 칸 안도 본문과 같은 규칙(한/글 2022 은 본문·칸이 같다 — artifacts/delete-all-20261214/hangul-fixture2.json).
// codes_hangul_cells.hwpx 둘째 문단의 표: 칸 0 '가나[책갈피]다라' · 칸 1 '가나[메모]마바[메모 끝]다라'.
const cells = new Uint8Array(fs.readFileSync(path.join(root, 'tests/fixtures/codes_hangul_cells.hwpx')));
const cellPath = (cell) => JSON.stringify([{ controlIndex: 0, cellIndex: cell, cellParaIndex: 0 }]);
function describeCell(d, cell) {
  const p = cellPath(cell);
  const n = d.getCellParagraphLengthByPath(0, 1, p);
  let s = '';
  for (let i = 0; i <= n; i++) {
    const g = JSON.parse(d.getCodeGap(JSON.stringify({ sec: 0, para: 1, cellPath: JSON.parse(p), charOffset: i })));
    s += g.codes.map((c) => `[${c.kind}]`).join('');
    if (i < n) s += d.getTextInCellByPath(0, 1, p, i, 1);
  }
  return s;
}
const CELL_CASES = [
  ['칸 안 책갈피만', 0, 2, 0, 2, -1, '가나[bookmark]다라', '가나다라'],
  ['칸 안 책갈피 뒤 글자', 0, 2, -1, 3, -1, '가나[bookmark]다라', '가나[bookmark]라'],
  ['칸 안 글자와 끝 틈의 책갈피', 0, 1, -1, 2, -1, '가나[bookmark]다라', '가다라'],
  ['칸 안 글자와 책갈피 앞 틈', 0, 1, -1, 2, 0, '가나[bookmark]다라', '가[bookmark]다라'],
  ['칸 안 메모 시작 표지', 1, 2, 0, 2, -1, '가나[memo]마바[memo]다라', '가나마바다라'],
  ['칸 안 메모 안 한 글자', 1, 2, -1, 3, -1, '가나[memo]마바[memo]다라', '가나[memo]바[memo]다라'],
];
for (const [name, cell, so, sg, eo, eg, before, after] of CELL_CASES) {
  test(`선택 지우기 — ${name}`, () => {
    const d = new HwpDocument(cells);
    assert.equal(describeCell(d, cell), before);
    const r = JSON.parse(d.deleteRangeAtCodeGapsByPath(0, 1, cellPath(cell), 0, so, sg, 0, eo, eg));
    assert.equal(r.ok, true);
    assert.equal(describeCell(d, cell), after);
  });
}
