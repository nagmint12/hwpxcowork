// [hwpx-cowork] 2026-12-19 서식 평가 화면의 순수 함수(판 폴더 agency-eval-model.js) — 상태 표지·요약 줄·거르기·쪽 설정 차이·내 평가 PUT 몸.
// 화면 자체는 tests/ui_skill_eval.py(실제 Chromium).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const html = fs.readFileSync(path.join(root, 'web', 'index.html'), 'utf8');
const folder = /cowork-[\w.-]+/.exec(html)?.[0] || 'cowork-0.6.13-7e8c9dc959bd';
const M = await import(pathToFileURL(path.join(root, 'web', folder, 'agency-eval-model.js')).href);
const F = await import(pathToFileURL(path.join(root, 'engine', 'agency', 'fidelity.js')).href);

const R = (n, verdict, extra = {}) => ({ n, name: `영역 ${n}`, verdict, ...extra });

test('상태 표지는 하나 — 끝났지만 낡았으면 낡음', () => {
  assert.equal(M.statusChip({ status: 'none' }).text, '없음');
  assert.equal(M.statusChip({ status: 'queued' }).text, '대기');
  assert.equal(M.statusChip({ status: 'running' }).text, '평가 중');
  assert.equal(M.statusChip({ status: 'done' }).text, '끝남');
  assert.equal(M.statusChip({ status: 'done', stale: true }).text, '낡음');
  assert.equal(M.statusChip({ status: 'failed', stale: true }).text, '실패');
  assert.ok(M.isBusy({ status: 'queued' }) && M.isBusy({ status: 'running' }) && !M.isBusy({ status: 'done' }));
});

test('요약 줄·종류별 큰 차이 — summary 가 있으면 그 수, 없으면 영역에서 센다', () => {
  const result = { summary: { regions: 5, regions_same: 1, regions_same_but_minor: 2, regions_skipped: 0, major_counts: { text: 0, code: 3, page_part: 1 } }, regions: [] };
  assert.equal(M.summaryLine(result), '영역 5개 중 같음 1 · 작은 차이만 2 · 큰 차이 2');
  assert.deepEqual(M.majorKinds(result).map((k) => `${k.label} ${k.n}`), ['조판 부호 3', '쪽 설정 1']);
  const counted = { regions: [R(1, 'same'), R(2, 'diff', { minor_only: true }), R(3, 'diff'), R(4, 'skipped')] };
  assert.equal(M.summaryLine(counted), '영역 4개 중 같음 1 · 작은 차이만 1 · 큰 차이 1 · 건너뜀 1');
  assert.equal(M.summaryLine({ regions: [] }), '견줄 영역 없음');
  // 판정 말에 통과·불합격이 없다(평가는 판단 자료)
  assert.ok(!/통과|불합격|합격/.test(Object.values(M.REGION_LABEL).join(' ') + M.summaryLine(result)));
});

test('거르기 — 영역이 10개 넘으면 처음엔 차이 있는 영역만', () => {
  const list = [R(1, 'same'), R(2, 'diff', { minor_only: true }), R(3, 'diff')];
  assert.deepEqual(M.filterRegions(list, 'all').map((g) => g.n), [1, 2, 3]);
  assert.deepEqual(M.filterRegions(list, 'diff').map((g) => g.n), [2, 3]);
  assert.deepEqual(M.filterRegions(list, 'major').map((g) => g.n), [3]);
  assert.equal(M.defaultFilter(list), 'all');
  assert.equal(M.defaultFilter(Array.from({ length: 29 }, (_, i) => R(i + 1, 'same'))), 'diff');
});

test('영역 차이 — 큰 것 먼저·작은 것 따로 · 외 n개는 diff_kinds.more', () => {
  const g = R(1, 'diff', {
    diff_kinds: { code: { total: 5, major: 5, minor: 0, shown: 3, more: 2 }, style: { total: 1, major: 0, minor: 1, shown: 1, more: 0 } },
    diffs: [{ kind: 'style', minor: true }, { kind: 'code' }, { kind: 'text' }],
  });
  const s = M.splitDiffs(g);
  assert.deepEqual(s.major.map((d) => d.kind), ['text', 'code']);
  assert.deepEqual(s.minor.map((d) => d.kind), ['style']);
  assert.equal(M.majorCount(g), 5); assert.equal(M.minorCount(g), 1); assert.equal(M.moreCount(g), 2);
  assert.equal(M.whereText({ example: 's0/p3', rebuilt: 's0/p4' }), 's0/p3 ↔ s0/p4');
  assert.equal(M.whereText({ example: null, rebuilt: 's0/p4' }), '— ↔ s0/p4');
});

test('쪽 설정 — 다른 칸만, same:true 면 없음', () => {
  assert.deepEqual(M.partRows({ same: true }), []);
  const rows = M.partRows({ same: false, example: { header: {}, footer: {}, page_number: null, section: 1 }, rebuilt: { header: {}, footer: { ODD: '' }, page_number: "BOTTOM_CENTER DIGIT '-'", section: 1 } });
  assert.deepEqual(rows.map((r) => [r.label, r.example, r.rebuilt]), [['꼬리말', '없음', 'ODD'], ['쪽 번호', '없음', "BOTTOM_CENTER DIGIT '-'"]]);
});

test('실패 까닭 — 자동 평가 시간 넘김', () => {
  assert.match(M.failText({ error: 'timeout', trigger: 'auto' }), /^시간 넘김 — 자동 평가 시간 한도를 넘었습니다\. 다시 평가는 더 오래/);
  assert.equal(M.failText({ error: 'timeout', trigger: 'manual' }), '시간 넘김');
  assert.equal(M.failText({ error: 'NO_FRAME: 틀 없음' }), 'NO_FRAME: 틀 없음');
});

test('내 평가 PUT 몸 — 고른 영역만·메모 500자·있는 영역만·같은 꼴로 돌아옴', () => {
  const draft = M.reviewDraft({ overall: 'issues', items: [{ region: 1, verdict: 'wrong', note: '선 굵기' }, { region: 2, verdict: 'ok' }] });
  draft.items[3] = { verdict: null, note: '판정 없이 메모만' };
  draft.items[4] = { verdict: 'ok', note: '가'.repeat(600) };
  draft.items[99] = { verdict: 'ok', note: '' };
  const body = M.reviewBody(draft, [1, 2, 3, 4]);
  assert.equal(body.overall, 'issues');
  assert.deepEqual(body.items.map((x) => x.region), [1, 2, 4]);
  assert.deepEqual(body.items[1], { region: 2, verdict: 'ok' });
  assert.equal(Array.from(body.items[2].note).length, 500);
  assert.deepEqual(M.reviewBody({ overall: 'maybe', items: {} }), { overall: null, items: [] });
  assert.equal(M.reviewLine({ overall: 'ok', items: [{ verdict: 'ok' }, { verdict: 'wrong' }] }), '괜찮음 · 맞음 1 · 틀림 1');
  assert.equal(M.reviewLine({ overall: null, items: [] }), '판정 없음');
});

test('쪽 설정 — 서버가 준 사람이 읽는 글이 있으면 그 글', () => {
  const rows = M.partRows({ same: false, example: { footer: {} }, rebuilt: { footer: { ODD: '' } }, example_label: { footer: '없음' }, rebuilt_label: { footer: '홀수 쪽 빈 글' } });
  assert.deepEqual(rows.map((r) => [r.label, r.example, r.rebuilt]), [['꼬리말', '없음', '홀수 쪽 빈 글']]);
});

test('엔진 평가의 사람이 읽는 말(engine/agency/fidelity.js) — 내부 값 대신', () => {
  assert.equal(F.codeLabel({ kind: 'page_number', props: { position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' } }), '쪽 번호 위치(아래 가운데 · 줄표 -)');
  assert.equal(F.codeLabel({ kind: 'columns', props: { count: 1, type: 'NEWSPAPER' } }), '단 정의(1단)');
  assert.equal(F.codeLabel({ kind: 'columns', props: { count: 2, type: 'NEWSPAPER', line: true } }), '단 정의(2단 · 일반 다단 · 구분선)');
  assert.equal(F.codeLabel({ kind: 'footer', props: { apply_to: 'ODD' }, text: '' }), '꼬리말(홀수 쪽) 빈 글');
  assert.equal(F.codeLabel({ kind: 'header', props: { apply_to: 'BOTH' }, text: '가상기관 A' }), '머리말(양 쪽) 「가상기관 A」');
  assert.equal(F.codeLabel({ kind: 'field', props: { type: 'CLICK_HERE', name: '날짜' } }), '필드(누름틀 날짜)');
  assert.equal(F.codeLabel({ kind: 'page_hiding', props: { hide: ['header', 'page_number'] } }), '감추기(머리말, 쪽 번호)');
  assert.equal(F.partValueLabel('page_number', "BOTTOM_CENTER DIGIT '-'"), '아래 가운데 · 줄표 -');
  assert.equal(F.partValueLabel('paper', '59528×84188'), '210×297mm');
  assert.equal(F.partValueLabel('start_num', 'BOTH/0/0/0/0'), '양 쪽 시작 · 쪽 번호 이어서');
  assert.equal(F.partValueLabel('visibility', 'hideFirstEmptyLine=1'), '첫 빈 줄 감추기 켬');
  assert.equal(F.partValueLabel('footer', {}), '없음');
});
