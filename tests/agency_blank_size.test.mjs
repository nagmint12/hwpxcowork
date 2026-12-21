// 기관 서식 skill — 빈 줄의 크기는 다음 줄의 역할로(2026-12-11 30쪽 공고문 실험: 예시는 ○ 앞 8pt · ① 앞 4pt · ※ 앞 1pt 인데
// 학습 AI 가 '빈 줄 8pt 한 줄'로 적고 쓰는 AI 가 모든 자리에 8pt 빈 줄을 넣어 33쪽이 되었다).
// ① 근거를 글자 크기로 묶는다(줄 간격만 다른 꼴을 갈린 근거로 보지 않게) ② SKILL.md 에 역할별 빈 줄 크기 한 줄
// ③ 같은 호출이 넣은 빈 줄의 크기가 근거와 다르면 영수증 notes(바꾸지 않는다) ④ 학습 초안이 크기별 빈 줄 스타일과 '어느 줄 앞 어느 크기'를 낸다
// — 엔진 문서는 빈 문서 틀에 직접 만든다(실제 기관 문서 아님)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { defineStyle, formatParagraphs } from '../engine/formatting.js';
import { blankStyleCandidates, skillDraft } from '../engine/agency/draft.js';
import { defineRoleStyles } from '../engine/agency/style-from.js';
import { blankSize, blankSizeLine, spacingExpectations } from '../server/agency-writing.js';
import { layoutWritingOps } from '../server/agency-spacing.js';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';

const none = { observations: 0, distinct: 0, items: [] };
const pct = value => ({ type: 'PERCENT', value });
/** 역할 하나의 예시 근거(samples[].spacing) — 앞 빈 문단 1개, 그 꼴 목록 [[크기, 줄 간격, 수]…] */
function sample(shapes, style = '바탕글') {
  const n = shapes.reduce((s, [, , c]) => s + c, 0);
  return { example: 1, spacing: {
    new_page: none,
    blank_before: { observations: n, distinct: 1, items: [{ value: 1, count: n, from: 's0/p1' }] },
    blank_after: none,
    blank_before_shape: { observations: n, distinct: shapes.length, items: shapes.map(([size, ls, count], i) => ({ value: { size_pt: size, line_spacing: pct(ls) }, count, from: `s0/p${i + 1}` })) },
    blank_after_shape: none,
    number_spacing: none,
    letter_spread: none,
    style: { observations: n, distinct: 1, items: [{ value: style, count: n, from: 's0/p1' }] },
  } };
}

test('근거를 글자 크기로 묶는다 — 꼴째 최빈값(8pt)이 아니라 크기의 다수(4pt 12/17)', () => {
  const s = sample([[8, 150, 5], [4, 150, 4], [4, 157, 4], [4, 140, 4]]);
  const size = blankSize(s.spacing.blank_before_shape);
  assert.deepEqual({ size: size.size_pt, count: size.count, of: size.observations, agree: size.agree }, { size: 4, count: 12, of: 17, agree: true });
  const exp = spacingExpectations([s]);
  assert.equal(exp.blankBefore.shape.size_pt, 4, '더할 빈 문단은 크기의 다수로');
  assert.equal(exp.blankBefore.shapeText, '4pt·150%');
  // 크기가 2/3 에 못 미치면 일치로 보지 않는다(예전처럼 꼴째 최빈값)
  const split = blankSize(sample([[8, 150, 5], [4, 150, 4], [1, 150, 4]]).spacing.blank_before_shape);
  assert.equal(split.agree, false);
});

// 2026-12-11 레인 W(실험 8 점검 A3): 전에는 크기가 하나뿐이면 줄을 내지 않았고 갈린 근거를 '1pt 15/16' 으로 적었다 — 늘 내고, 횟수는 'N번 중 M번'(분수 꼴은 2/3pt 로 읽혔다)
test('SKILL.md 의 빈 줄 크기 줄 — 늘 싣는다 · 다수 크기와 횟수 · 바탕글 기본 · 새 쪽 맨 위', () => {
  const roles = [
    { name: '○ 항목', samples: [sample([[8, 150, 32]])] },
    { name: '① 항목', samples: [sample([[4, 150, 20], [4, 157, 13]])] },
    { name: '※ 참고', samples: [sample([[1, 150, 15], [8, 150, 1]])] },
  ];
  const line = blankSizeLine(roles);
  assert.match(line, /「○ 항목」 앞 8pt\(32번 모두\) · 「① 항목」 앞 4pt\(33번 모두\) · 「※ 참고」 앞 1pt\(16번 중 15번 — 그 밖 8pt 1번\)/u, line);
  assert.doesNotMatch(line, /\d+\/\d+/u, '분수 꼴을 쓰지 않는다');
  assert.match(line, /근거가 갈린 역할은 앞의 다수 크기로 쓴다/u);
  assert.match(line, /여기 없는 역할 앞 빈 줄은 기본이 바탕글 빈 문단이다/u);
  assert.match(line, /format:\{char:\{sizePt:n\}\}/u);
  assert.match(line, /역할 스타일로 넣은 문단 앞뒤는 서버가 모자란 수만큼 그 크기로 더한다/u, '2026-12-18 writing 없이 역할 스타일 문단에 서버가 더한다');
  assert.doesNotMatch(line, /writing:\{role\}/u, '없앤 writing 을 안내하지 않는다');
  assert.match(line, /새 쪽 맨 위\(쪽 나눔·구역 시작 바로 뒤\)와 표 칸·글상자의 첫 줄/u);
  const one = blankSizeLine([roles[0], { name: '○ 둘째', samples: [sample([[8, 150, 3]])] }]);
  assert.match(one, /「○ 항목」 앞 8pt\(32번 모두\) · 「○ 둘째」 앞 8pt\(3번 모두\)/u, '크기가 하나뿐이어도 싣는다');
  assert.equal(blankSizeLine([{ name: '빈 근거', samples: [] }]), '', '앞 빈 줄 크기를 센 역할이 없으면 줄이 없다');
});

test('같은 호출이 넣은 빈 줄의 크기가 다르면 알린다 — 역할 스타일 문단(계획 문단), 바꾸지 않는다', () => {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  defineStyle(doc, { name: '빈 줄 8pt', baseStyle: '바탕글', format: { char: { sizePt: 8 } } });
  defineStyle(doc, { name: '항목꼴', baseStyle: '바탕글' });
  const exp = spacingExpectations([sample([[4, 150, 14]], '항목꼴')]);
  // 역할 스타일 문단(2026-12-18 — 서버가 그 역할의 빈 줄을 기본으로: 이미 빈 줄이 있으면 더하지 않고 크기만 알린다)
  const blankLine = { text: '', style: '빈 줄 8pt' };
  const ops = [{ name: 'insert', index: 0, op: { op: 'insert', after: 's0/p0', paragraphs: [{ text: '앞 글' }, blankLine, { text: '① 첫째', style: '항목꼴' }] } }];
  const notes = layoutWritingOps(doc, ops, { plans: new Map(), check: { roleOf: s => (s === '항목꼴' ? { name: '① 항목', exp } : null) } }).map(n => n.note);
  assert.deepEqual(notes, ["ops[0] 참고(서식 「① 항목」): 앞 빈 문단 크기 4pt(14/14) · 이번 8pt — 빈 줄은 {text:'', format:{char:{sizePt:4}}} 또는 그 크기의 빈 줄 스타일로 — 그대로 두었습니다"]);
  assert.equal(ops[0].op.paragraphs[1], blankLine, '빈 줄은 바꾸지 않는다');
  // 크기가 맞으면 조용
  const fine = [{ name: 'insert', index: 0, op: { op: 'insert', after: 's0/p0', paragraphs: [{ text: '앞 글' }, { text: '', format: { char: { sizePt: 4 } } }, { text: '① 첫째', style: '항목꼴' }] } }];
  assert.deepEqual(layoutWritingOps(doc, fine, { plans: new Map(), check: { roleOf: s => (s === '항목꼴' ? { name: '① 항목', exp } : null) } }), []);
  // 계획을 직접 준 문단(예전 writing 꼴 — layoutWritingOps 는 그대로 받는다): 빈 줄이 이미 있으면 더하지 않고 크기만 알린다 — 빈 줄이 없으면 서버가 4pt 로 더한다
  const item = { text: '① 둘째', style: '항목꼴' };
  const plan = { index: 0, role: '① 항목', phrases: [], page: null, blankBefore: exp.blankBefore, blankAfter: null };
  const withBlank = [{ name: 'insert', index: 0, op: { op: 'insert', after: 's0/p0', paragraphs: [{ text: '앞 글' }, { text: '', style: '빈 줄 8pt' }, item] } }];
  const w1 = layoutWritingOps(doc, withBlank, { plans: new Map([[item, plan]]), check: null }).map(n => n.note);
  assert.deepEqual(w1, ['ops[0] 참고(서식 「① 항목」): 앞 빈 문단 크기 4pt(14/14) · 이번 8pt — 빈 줄은 {text:\'\', format:{char:{sizePt:4}}} 또는 그 크기의 빈 줄 스타일로 — 그대로 두었습니다']);
  const item2 = { text: '① 셋째', style: '항목꼴' };
  const noBlank = [{ name: 'insert', index: 0, op: { op: 'insert', after: 's0/p0', paragraphs: [{ text: '앞 글' }, item2] } }];
  layoutWritingOps(doc, noBlank, { plans: new Map([[item2, { ...plan }]]), check: null });
  assert.deepEqual(noBlank[0].op.paragraphs[1], { text: '', format: { char: { sizePt: 4 }, paragraph: { lineSpacing: pct(150) } } }, '서버가 더한 빈 줄은 근거의 크기');
});

test('학습 초안: 크기별 빈 줄 스타일과 줄 갈래(글머리 기호)마다 앞 빈 줄 크기 — 크기 하나뿐이면 예전 그대로', () => {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const lines = [];
  for (let i = 0; i < 4; i++) lines.push('', `○ 가상 항목 ${i}`, '', `① 가상 번호 ${i}`, '', `※ 가상 주석 ${i}`);
  doc.insertFinalParagraphsAfter(0, 0, lines);
  const at = (k) => `s0/p${k + 1}`;
  const size = { '○': 8, '①': 4, '※': 1 };
  for (let k = 0; k < lines.length; k += 2) formatParagraphs(doc, [at(k)], { char: { sizePt: size[[...lines[k + 1]][0]] } });
  const c = blankStyleCandidates(doc, [], '가상');
  assert.deepEqual(c.styles.map((s) => [s.name, s.size_pt, s.count]), [['가상 빈 줄 8pt', 8, 4], ['가상 빈 줄 4pt', 4, 4], ['가상 빈 줄 1pt', 1, 4]]);
  assert.deepEqual(Object.fromEntries(c.roles.map((r) => [r.before, r.style])), { '○ 줄': '가상 빈 줄 8pt', '① 줄': '가상 빈 줄 4pt', '※ 줄': '가상 빈 줄 1pt' });
  const d = skillDraft(doc, { name: '가상 서식' });
  const names = d.skill_save.styles.map((s) => s.name);
  for (const n of ['가상 빈 줄 8pt', '가상 빈 줄 4pt', '가상 빈 줄 1pt']) assert.ok(names.includes(n), JSON.stringify(names));
  assert.match(d.skill_save.instructions, /## 빈 줄\n- 빈 줄의 높이는 다음 줄의 역할로 정해진다\(예시에서 센 값\): .*○ 줄 앞 「가상 빈 줄 8pt」\(4번 모두\)/);   // 2026-12-11 레인 W: 횟수 꼴 '4번 모두'(전에는 4/4)
  // 초안의 빈 줄 스타일은 그 빈 줄의 크기를 배운다(engine/agency/style-from.js)
  const blankFrom = d.skill_save.styles.filter((s) => / 빈 줄 /.test(s.name));
  const made = defineRoleStyles(doc, blankFrom.map((s) => ({ name: s.name, from: s.from })));
  assert.deepEqual(made.map((m) => m.values?.char?.sizePt ?? m.sizePt), [8, 4, 1], JSON.stringify(made));
  // 크기 하나뿐이면 후보 없음 — 초안의 styles·instructions 는 예전 그대로
  for (let k = 0; k < lines.length; k += 2) formatParagraphs(doc, [at(k)], { char: { sizePt: 8 } });
  assert.deepEqual(blankStyleCandidates(doc, [], '가상'), { styles: [], roles: [] });
  const one = skillDraft(doc, { name: '가상 서식' });
  assert.ok(!one.skill_save.styles.some((s) => / 빈 줄 /.test(s.name)));
  assert.doesNotMatch(one.skill_save.instructions, /## 빈 줄/);
});
