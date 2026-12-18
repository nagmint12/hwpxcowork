// [hwpx-cowork] 2026-12-15 조판 부호 편집 = 한/글 2022 실측 — 숨은 설명 자리 · 책갈피 필드 이름 · 화살표가 건너뛰는 필드.
// 기대값: artifacts/caret-codes-20261215/save-cmp `out/h-sel2.json`(숨은 데스크톱의 내 한/글이 같은 자리에서 한 칸 고르기 → Delete·잘라 붙이기
// 등을 하고 HWPX 로 저장한 문단, codes_hangul_fx2 = save-cmp/fx-codes2.hwpx · codes_hangul_fields, 보기 켬·끔)와 `out/h-atomic.json`
// (상호 참조·개인 정보 필드 안을 SetPos 로 주고 ←·→·글자 치기). 엔진은 RHWP_PKG(기본 vendor/rhwp/pkg).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpDocument } from './helpers/rhwp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (name) => new Uint8Array(fs.readFileSync(path.join(root, 'tests/fixtures', name)));
const fx = load('codes_hangul_fx2.hwpx');
const fields = load('codes_hangul_fields.hwpx');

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

test('숨은 설명은 연 문서의 글 가운데 자리 그대로 — 열고 저장해도 문단 끝으로 밀리지 않는다(한/글 base: 가나 HCOMMENT 다라)', () => {
  const d = new HwpDocument(fx);
  assert.equal(describe(d, 5), '가나[hiddenComment]다라');
  const again = new HwpDocument(new Uint8Array(d.exportHwpx()));
  assert.equal(describe(again, 5), '가나[hiddenComment]다라');
});

// [이름, 시작 off, 시작 gap, 끝 off, 끝 gap, 지운 뒤, 한/글 실측]
const HC_CASES = [
  ['숨은 설명만', 2, 0, 2, -1, '가나다라', 'on p5 k2: 가나다라'],
  ['숨은 설명 뒤 글자', 2, -1, 3, -1, '가나[hiddenComment]라', 'on p5 k3: 가나 HCOMMENT 라'],
  ['숨은 설명 앞 글자', 1, -1, 2, 0, '가[hiddenComment]다라', 'on p5 k1: 가 HCOMMENT 다라'],
];
for (const [name, so, sg, eo, eg, after] of HC_CASES) {
  test(`선택 지우기 — ${name}`, () => {
    const d = new HwpDocument(fx);
    d.deleteRangeAtCodeGaps(0, 5, so, sg, 5, eo, eg);
    assert.equal(describe(d, 5), after);
  });
}

test('잘라 붙인 책갈피도 같은 이름의 책갈피 필드가 문서에 있으면 붙지 않는다(한/글 fields on p10 cut: 가나다라)', () => {
  const d = new HwpDocument(fields);
  assert.equal(describe(d, 10), '가나[bookmark]다라');
  d.copyCodeGap(0, 10, '[]', 2, 0, 1);
  d.deleteRangeAtCodeGaps(0, 10, 2, 0, 10, 2, -1);
  d.pasteInternalAtCodeGap(0, 10, d.getLogicalLength(0, 10), -1);
  assert.equal(describe(d, 10), '가나다라');
});

test('화살표가 건너뛰는 필드 — 상호 참조·개인 정보 안이면 [시작] 앞·[끝] 뒤를 알린다(한/글 → 2→20, 안에서 ← →2)', () => {
  const d = new HwpDocument(fields);
  const q = (para, charOffset, gap) => JSON.parse(d.getCaretAtomicField(JSON.stringify({ sec: 0, para, charOffset, gap })));
  for (const para of [27, 45]) {
    assert.equal(describe(d, para).replace(/\[field\]/g, '|'), '가나|마바|다라');
    assert.equal(q(para, 2, 0).inside, false, '[시작] 앞');
    for (const [off, gap] of [[2, -1], [3, -1], [4, 0]]) {
      assert.deepEqual(q(para, off, gap), { inside: true, before: { charOffset: 2, gap: 0 }, after: { charOffset: 4, gap: -1 } }, `${para} ${off}:${gap}`);
    }
    assert.equal(q(para, 4, -1).inside, false, '[끝] 뒤');
  }
  // 하이퍼링크는 안 글 사이에도 선다
  assert.equal(q(25, 3, -1).inside, false);
});

test('읽기 전용 필드 — 날짜 코드·문서 날짜·파일 경로·문서 정보(한/글 fields p33·p35·p37·p41: 안 글 넣기·지우기는 아무 일도 없고, 표지 옆 지우기는 필드만 푼다)', () => {
  // 한/글 h-fields 끔·켬 같음: k3([시작] 뒤) 치기·Tab·Enter 바뀌지 않음 · k3 Backspace / k2 Delete / [끝] 앞 Delete / [끝] 뒤 Backspace = 가나<안 글>다라.
  // h-sel2: k3(안 글자 하나) 선택 지우기 바뀌지 않음 · k2([시작] 표지만) 선택 지우기 = 가나<안 글>다라. 하이퍼링크(p25)는 안에 글이 들어간다.
  for (const [para, label] of [[33, '날짜 코드'], [35, '날짜 코드'], [37, '파일 경로'], [41, '문서 정보']]) {
    const d = new HwpDocument(fields);
    const ro = (charOffset, gap, direction) => JSON.parse(d.getReadOnlyFieldEdit(JSON.stringify({ sec: 0, para, charOffset, gap, direction })));
    const n = d.getLogicalLength(0, para);
    let end = -1;
    for (let i = 3; i <= n && end < 0; i++) {
      const g = JSON.parse(d.getCodeGap(JSON.stringify({ sec: 0, para, charOffset: i })));
      if (g.codes.some((c) => c.item === 'fieldEnd')) end = i;
    }
    assert.ok(end > 3, `${para} [끝] 자리`);
    assert.equal(ro(2, 1, 'insert').act, 'block', `${para} [시작] 뒤 치기`);
    assert.equal(ro(3, -1, 'insert').act, 'block', `${para} 안 치기`);
    assert.equal(ro(3, -1, 'backward').act, 'block', `${para} 안 Backspace`);
    assert.equal(ro(3, -1, 'forward').act, 'block', `${para} 안 Delete`);
    assert.equal(ro(end, 0, 'insert').act, 'block', `${para} [끝] 앞 치기`);
    assert.equal(ro(end, -1, 'insert').act, 'none', `${para} [끝] 뒤 치기 = 필드 밖`);
    assert.equal(ro(2, 0, 'insert').act, 'none', `${para} [시작] 앞 치기 = 필드 밖`);
    for (const [off, gap, dir] of [[2, 1, 'backward'], [2, 0, 'forward'], [end, 0, 'forward'], [end, 1, 'backward']]) {
      const u = ro(off, gap, dir);
      assert.equal(u.act, 'unwrap', `${para} ${off}:${gap} ${dir}`);
      assert.equal(u.label, label);
    }
    const before = describe(d, para);
    const plain = before.replace(/\[field\]/g, '');
    d.deleteRangeAtCodeGaps(0, para, 2, -1, para, 3, -1); // h-sel2 k3: [시작] 뒤 → Shift+→ 한 칸(안 첫 글자)
    assert.equal(describe(d, para), before, `${para} 안 글자 선택 지우기 = 그대로`);
    d.deleteRangeAtCodeGaps(0, para, 2, 0, para, 2, -1);
    assert.equal(describe(d, para), plain, `${para} [시작] 표지 선택 지우기 = 필드만 풀림`);
    const d2 = new HwpDocument(fields);
    const u = JSON.parse(d2.getReadOnlyFieldEdit(JSON.stringify({ sec: 0, para, charOffset: 2, gap: 1, direction: 'backward' })));
    d2.deleteCodeControl(JSON.stringify({ sec: 0, para, codeIndex: u.codeIndex }));
    assert.equal(describe(d2, para), plain, `${para} 표지 지우기 = 글 남김`);
  }
  const d = new HwpDocument(fields);
  assert.equal(JSON.parse(d.getReadOnlyFieldEdit(JSON.stringify({ sec: 0, para: 25, charOffset: 3, gap: -1, direction: 'insert' }))).act, 'none', '하이퍼링크 안');
});

test('표지 옆 Backspace·Delete = 필드 풀기 — 하이퍼링크·상호 참조·계산식·책갈피 필드·사용자 정보·메일 머지·개인 정보(한/글 fields p25~p45: 안 글자 지우기는 글자만)', () => {
  // 한/글 h-fields 끔·켬 같음(2026-12-15): k2([시작] 앞) Delete · k3([시작] 뒤) Backspace · [끝] 앞 Delete · [끝] 뒤 Backspace = '가나마바다라'(표지만 빠짐, 확인 없음 —
  // 편집기는 다른 부호처럼 묻는다), 안 글자 지우기는 그 글자만(k4 Backspace = '마' 지움). 상호 참조(p27)·개인 정보(p45)는 안에 캐럿이 서지 않지만 표지 옆은 같다.
  for (const [para, name] of [[25, '하이퍼링크'], [27, '상호 참조'], [29, '계산식'], [31, '책갈피 필드'], [39, '사용자 정보'], [43, '메일 머지'], [45, '개인 정보']]) {
    const d = new HwpDocument(fields);
    const ro = (charOffset, gap, direction) => JSON.parse(d.getReadOnlyFieldEdit(JSON.stringify({ sec: 0, para, charOffset, gap, direction })));
    const n = d.getLogicalLength(0, para);
    let end = -1;
    for (let i = 3; i <= n && end < 0; i++) {
      const g = JSON.parse(d.getCodeGap(JSON.stringify({ sec: 0, para, charOffset: i })));
      if (g.codes.some((c) => c.item === 'fieldEnd')) end = i;
    }
    assert.ok(end > 2, `${name} [끝] 자리`);
    for (const [off, gap, dir] of [[2, 1, 'backward'], [2, 0, 'forward'], [end, 0, 'forward'], [end, 1, 'backward'], [end, -1, 'backward']]) {
      assert.equal(ro(off, gap, dir).act, 'unwrap', `${name} ${off}:${gap} ${dir}`);
    }
    // 안 글자·필드 밖 글자 지우기·글 넣기는 이 판정 밖(보통 글자 지우기·넣기)
    assert.equal(ro(3, -1, 'backward').act, 'none', `${name} 안 Backspace`);
    assert.equal(ro(3, -1, 'forward').act, 'none', `${name} 안 Delete`);
    assert.equal(ro(3, -1, 'insert').act, 'none', `${name} 안 넣기`);
    assert.equal(ro(2, 0, 'backward').act, 'none', `${name} [시작] 앞 Backspace = 앞 글자`);
    assert.equal(ro(end, 1, 'forward').act, 'none', `${name} [끝] 뒤 Delete = 뒤 글자`);
    const before = describe(d, para);
    const u = ro(2, 1, 'backward');
    d.deleteCodeControl(JSON.stringify({ sec: 0, para, codeIndex: u.codeIndex }));
    assert.equal(describe(d, para), before.replace(/\[field\]/g, ''), `${name} 표지 지우기 = 글 남김`);
  }
  // 메모·누름틀은 제 규칙(메모는 부호를 지울 때만, 누름틀 지우기 창) — 이 판정은 손대지 않는다
  const d = new HwpDocument(load('codes_hangul_all.hwpx'));
  for (const para of [7, 11]) {
    for (const [off, gap, dir] of [[2, 1, 'backward'], [2, 0, 'forward']]) {
      assert.equal(JSON.parse(d.getReadOnlyFieldEdit(JSON.stringify({ sec: 0, para, charOffset: off, gap, direction: dir }))).act, 'none', `all p${para} ${off}:${gap} ${dir}`);
    }
  }
});
