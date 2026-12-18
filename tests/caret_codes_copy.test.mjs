// [hwpx-cowork] 2026-12-15 조판 부호 틈 자리의 복사·붙여넣기 = 한/글 2022 실측.
// 편집기의 붙여넣기 시험(Shift+→ 한 칸 고르기 → Ctrl+C → End → Ctrl+V)을 엔진만으로 한다 — 같은 글자 자리의 부호만 고른 선택은
// copyCodeGap(편집기 getCodeGapSelection 길), 그 밖은 copySelectionAtCodeGaps, 붙이기는 문단 틈 끝의 pasteInternalAtCodeGap.
// 기대값: artifacts/caret-codes-20261215/save-cmp `out/h-all.json`(한/글 2022 COM — 숨은 데스크톱의 내 한/글이 같은 자리에서
// MoveSelRight → saveblock → MoveLineEnd → insertfile 하고 HWPX 로 저장한 문단). 고른 자리(off·gap)는 편집기가 같은 화살표에서 멈춘 자리
// (`out/r5/all.json` stops). 문단 그림은 엔진 질의(getCodeGap 부호 · 글)로 적는다: [부호]글…
// 엔진은 RHWP_PKG(기본 vendor/rhwp/pkg).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpDocument } from './helpers/rhwp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = new Uint8Array(fs.readFileSync(path.join(root, 'tests/fixtures/codes_hangul_all.hwpx')));

/** 문단을 [부호]글… 로 — 틈마다 부호 종류, 그 사이 글(개체 한 칸은 {obj}) */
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

/** 편집기 붙여넣기 시험의 엔진 몫. gap null = 틈 끝 */
function copyPaste(d, p, so, sg, eo, eg) {
  if (so === eo && sg !== eg) {
    const n = JSON.parse(d.getCodeGap(JSON.stringify({ sec: 0, para: p, charOffset: so }))).codes.length;
    const a = sg ?? n;
    const b = eg ?? n;
    d.copyCodeGap(0, p, '[]', so, Math.min(a, b), Math.max(a, b));
  } else {
    d.copySelectionAtCodeGaps(0, p, so, sg ?? -1, p, eo, eg ?? -1);
  }
  d.pasteInternalAtCodeGap(0, p, d.getLogicalLength(0, p), -1);
}

// [이름, 문단, 시작 off, 시작 gap, 끝 off, 끝 gap, 붙은 뒤 문단 끝에 더해질 것, 한/글 실측 문단(h-all.json, 보기)]
const CASES = [
  // 끝 틈의 떠 있는 개체는 선택 끝(틈 끝)과 함께 복사된다 — '나' 를 고르면 '나[선]'
  ['끝 틈의 선', 0, 1, null, 2, null, '나[object]', 'off p0: SEC COL PAGENUM 가나 LINE 다라나 LINE'],
  ['끝 틈의 표', 3, 1, null, 2, null, '나[object]', 'off p3: 가나 TBL 다라나 TBL'],
  ['끝 틈의 감추기·선', 18, 1, null, 2, null, '나[pageHiding][object]', 'off p18: 가나 HIDE LINE 다라나 HIDE LINE'],
  // 필드(메모·문서 정보) 안 한 글자만 고르면 글만 붙는다
  ['메모 안 한 글자', 7, 2, null, 3, null, '마', 'off p7: 가나 MEMO(마바) 다라마'],
  ['문서 정보 필드 안 한 글자', 12, 2, null, 3, null, '2', 'on p12: 가나 SUMMERY(…) 다라2'],
  // 책갈피는 붙지 않는다
  ['책갈피', 10, 1, null, 2, null, '나', 'off p10: 가나 BM 다라나'],
  // 빈 누름틀 안에서 끝 표지까지 고르면 안내문이 글로 붙는다
  ['빈 누름틀 안 → 끝 표지', 11, 2, 1, 2, null, '여기에 입력', 'on p11: 가나 CLICK_HERE 다라여기에 입력'],
  // 메모 시작 표지만 고르면 아무것도 붙지 않는다(앞 복사본도 남지 않는다 — 아래 별도 시험)
  ['메모 시작 표지만', 7, 2, 0, 2, null, '', 'on p7: 가나 MEMO(마바) 다라'],
  // 부호·개체 하나만 고른 복사
  ['머리말 부호 하나', 15, 0, 0, 0, null, '[header]', 'on p15: HEADER 가나다라 HEADER'],
  ['선 하나', 21, 0, 0, 0, null, '[object]', 'on p21: LINE 가나다라 LINE'],
  ['감추기 하나(뒤 선은 빼고)', 18, 2, 0, 2, 1, '[pageHiding]', 'on p18: 가나 HIDE LINE 다라 HIDE'],
  ['사각형 하나', 16, 2, 0, 2, null, '[object]', 'on p16: 가나 RECT 다라 RECT'],
];

for (const [name, p, so, sg, eo, eg, tail, hangul] of CASES) {
  test(`복사·붙여넣기 — ${name} (한/글: ${hangul})`, () => {
    const d = new HwpDocument(src);
    const before = describe(d, p);
    copyPaste(d, p, so, sg, eo, eg);
    assert.equal(describe(d, p), before + tail);
  });
}

test('부호만 고른 복사가 붙일 것이 없으면 앞 복사본을 남기지 않는다(한/글: 메모 시작 표지만 → 붙는 것 없음)', () => {
  const d = new HwpDocument(src);
  d.copySelectionAtCodeGaps(0, 7, 0, -1, 7, 1, -1); // 앞서 '가' 를 복사해 둔다
  const before = describe(d, 7);
  d.copyCodeGap(0, 7, '[]', 2, 0, 1); // 메모 시작 표지만
  d.pasteInternalAtCodeGap(0, 7, d.getLogicalLength(0, 7), -1);
  assert.equal(describe(d, 7), before);
});

