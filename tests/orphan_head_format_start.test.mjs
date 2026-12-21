// [hwpx-cowork] 2026-12-20 L11-follow — 쪽 끝 홀로 남은 제목(pages.heads·서식 점검 orphan_head) 오탐 고침:
//  다음 글이 서식이 정한 새 쪽(새 구역·'앞에서 쪽 나눔')에서 시작하면 세지 않는다 · 제목 글머리 숫자는 1~2자리 + '.'·')'·빈칸만(headLooks).
//  근거: 통합 확인(구역 끝 '3부 본문' 뒤 새 구역 — fix 가 그 줄에 쪽 나눔을 권해 혼자 한 쪽) · 기관 서식 샘플 18·22 결과(차례 끝 줄·서명 줄 뒤 쪽 나눔, 표지 날짜 '2027.1.14.').
//  진짜 사례(흐름으로 넘어간 표 제목 등)는 tests/orphan_head_last_page.test.mjs 의 흐름 사례가 지킨다. 글은 모두 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { editPageLayout } from '../engine/page-layout.js';
import { LayoutChecker } from '../server/layout-check.js';
import { orphanHeads, headLooks } from '../server/mcp2/page-facts.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const blank = () => fin(new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK))));

test('headLooks: 숫자 글머리는 1~2자리 + 마침표·괄호·빈칸 — 숫자 + 글자·날짜는 제목 글머리가 아니다', () => {
  for (const t of ['1. 사업 개요', '1.1 추진 배경', '2) 목적', 'Ⅱ. 추진 계획', '제3장 결론', '가. 대상', '(1) 범위', '① 신청', '□ 1. 개요', '12. 부록']) assert.equal(headLooks({ text: t }), true, t);
  for (const t of ['3부 본문', '2027.1.14.', '2027년 계획', '100만 원 지원', '1. 사업을 마친다.']) assert.equal(headLooks({ text: t }), false, t);
  assert.equal(headLooks({ text: '3부 본문' }, '가상 장 제목'), true, '스타일 이름이 제목이면 그대로 제목');
});

// pageSlice 꼴의 합성 쪽: 쪽 0 끝에 한 줄 문단 L(구역 0 문단 5), 쪽 1 첫 문단 = next
const runAt = (sec, para, y, text) => ({ secIdx: sec, paraIdx: para, parentParaIdx: null, x: 10, y, h: 10, text });
function pages(next) {
  const p0 = { paras: [[0, 4, 0], [0, 5, 0]], content: new Set(['0/4', '0/5']), body: [runAt(0, 4, 10, '앞 글'), runAt(0, 5, 900, '1. 사업 개요')] };
  const p1 = { paras: [[next[0], next[1], 0]], content: new Set([`${next[0]}/${next[1]}`]), body: [runAt(next[0], next[1], 10, '본문 글')] };
  return [p0, p1];
}
test('orphanHeads: 다음 글이 흐름으로 다음 쪽이면 센다 · 새 구역·앞에서 쪽 나눔이면 세지 않는다', () => {
  assert.equal(orphanHeads(pages([0, 6])).length, 1, '흐름');
  assert.equal(orphanHeads(pages([1, 0])).length, 0, '새 구역');
  assert.equal(orphanHeads(pages([0, 6]), (s, p) => (s === 0 && p === 6 ? { pageBreakBefore: true } : null)).length, 0, '앞에서 쪽 나눔');
  assert.equal(orphanHeads(pages([0, 6]), (s, p) => (s === 0 && p === 5 ? { pageBreakBefore: true } : null)).length, 1, '제목 자신의 쪽 나눔은 상관없다');
});

test('작업자: 구역 끝 줄(다음 글 = 새 구역)·다음 글이 쪽 나누기로 시작 → heads 없음', { timeout: 120000 }, async () => {
  const mk = (brk) => {
    const doc = blank();
    doc.insertFinalParagraphsAfter(0, 0, ['가상 한 줄 1', '가상 한 줄 2', '1. 사업 개요', '부록', '부록 본문']); fin(doc);
    if (brk) {
      // 'parts' 본보기와 같은 길 — 다음 문단에 앞에서 쪽 나눔
      const x = doc.sections[0].xml; const rec = doc.sections[0].bodyParas[4];
      const head = x.slice(rec.start, x.indexOf('>', rec.start) + 1);
      doc.sections[0].load(x.slice(0, rec.start) + head.replace(/\spageBreak="0"/, ' pageBreak="1"') + x.slice(rec.start + head.length));
    } else editPageLayout(doc, [{ op: 'split_section', before_ref: 's0/p4' }]);
    return new Uint8Array(docBytesSync(fin(doc)));
  };
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([{ bytes: mk(false) }, { bytes: mk(true) }], { sparseBelow: 0.15, waitMs: 60000 });
    assert.equal(r.ok, true, JSON.stringify(r));
    const [sec, brk] = r.results;
    assert.equal(sec.pages, 2, JSON.stringify(sec)); assert.equal(sec.heads, undefined, JSON.stringify(sec.heads));
    assert.equal(brk.pages, 2, `쪽 나눔이 들어갔다: ${JSON.stringify(brk)}`); assert.equal(brk.heads, undefined, JSON.stringify(brk.heads));
  } finally { await lc.stop(); }
});
