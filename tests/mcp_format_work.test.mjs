// tests/mcp_format_work.test.mjs — 서식 작업 도구 고침(2026-12-09 — 계획 docs/FORMAT_WORK_PLAN_2026-12-09.md, 설계 docs/MCP_REDESIGN_2026-11-16.md §38).
// 운영 기록(시험 문서 학위논문 양식을 찾아 적용하는 요청들)에서 나온 걸림돌을 고친 것:
//  ① 칸 문단 주소(/n)의 메모 밀림 — 한 호출의 저장 단계 사이 다시 맞추기 · 앞선 읽기의 낡은 주소는 메모 덩이의 문단 수 변화로 설명될 때만 옮기기 · 아니면 후보 알림
//     (server/mcp2/nested-refs.js)
//  ② 첨부한 한글 문서를 본문과 같은 보기로 — read(view='text'|'tables'|'styles', id=<첨부 aid>) · at 주소 목록 · style_profile 의 sample
//  ③ 바탕글로만 쓴 문서의 서식 판정 — 표가 있거나 직접 준 꼴이 셋 이상이면 '빈 문서'가 아니다
//  ④ skill op 영수증 — saved:true·skill·file 을 앞에, 문서 제안이 없으면 saved:[] 없음, 작성 관례는 역할마다 한 줄
//  ⑤ 같은 호출의 styles import 가 들일 이름을 format 이 쓴다 · 지정된 기관 서식이면 attachment_id 생략 · 같은 꼴 설명은 한 번만
// 임시 서버(빈 포트·임시 data·모의 AI)에서만 돈다 — 운영 data/·config.json 을 쓰지 않는다. 문서는 모두 가상(tests/helpers/agency-fixtures.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { twoTableHostBytes } from './helpers/two-table-host.mjs';
import { nestedSnapshot, nestedHosts, remapNested, nestedChanged, planNestedHeal } from '../server/mcp2/nested-refs.js';
import { dedupeSigs } from '../server/mcp2/ops.js';
import { rangePicker } from '../server/mcp2/views.js';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const DOC_TARGET = (ref = 's0/p0') => ({ ref, start: 0, end: 0, text: '', refs: [ref], scope: 'document' });

// ───────── 순수 함수: 번호표·옮기기·낡은 주소 계획 ─────────

function fakeDoc(kids) {
  // kids: [{ text, memo? }] — 본문 문단 s0/p0 바로 아래 중첩 문단(차례 = /n 번호)
  const children = kids.map((k, i) => ({ nested: i, ref: `s0/p0/n${i}`, container: k.memo ? 'hp:fieldBegin' : 'hp:tbl', text: k.text }));
  return {
    resolve: (ref) => { if (ref !== 's0/p0') throw new Error('no'); return { p: { children } }; },
    find: (ref, find) => { const c = children.find((x) => x.ref === ref); return c && c.text.includes(find) ? { start: c.text.indexOf(find), end: c.text.indexOf(find) + find.length } : null; },
  };
}
const rep = (index, at, find) => ({ index, name: 'replace', op: { op: 'replace', at, find, with: 'x' } });
const MEMO = { text: '메모', memo: true };

test('번호표: 메모 문단을 뺀 차례로 같은 문단을 가리킨다 — 메모가 생기면 뒤 주소만 옮긴다', () => {
  const before = nestedSnapshot(fakeDoc([{ text: '가' }, { text: '나' }, { text: '다' }]), ['s0/p0']);
  const now = nestedSnapshot(fakeDoc([{ text: '가' }, MEMO, MEMO, { text: '나' }, { text: '다' }]), ['s0/p0']);
  assert.equal(nestedChanged(before, now), true);
  const step = { kind: 'proposals', items: [
    { index: 1, input: { type: 'replace', ref: 's0/p0/n0', find: 's0/p0/n1', replace: 's0/p0/n2' } },   // find·replace 글은 주소처럼 생겨도 그대로
    { index: 2, input: { type: 'replace', ref: 's0/p0/n1', find: '나', replace: '라' } },
    { index: 3, input: { type: 'insert', afterRef: 's0/p0/n2/n0', text: '칸 안 문단의 아래 문단' } },   // 더 깊은 꼬리는 그대로 붙인다
    { index: 4, input: { type: 'table_edit', tableEdit: { table: 's0/p0/n2#t0', ops: [] } } },
    { index: 5, input: { type: 'table', afterRef: 's0/p3', table: { rows: [['s0/p0/n1']], like: { attachment_id: 'a1', table: 's0/p0/n1#t0' } } } },   // 첨부 문서의 주소·칸 글은 그대로
  ] };
  assert.deepEqual([...nestedHosts([step])], ['s0/p0']);
  assert.equal(remapNested(step, before, now), 3);
  assert.equal(step.items[0].input.ref, 's0/p0/n0'); assert.equal(step.items[0].input.find, 's0/p0/n1'); assert.equal(step.items[0].input.replace, 's0/p0/n2');
  assert.equal(step.items[1].input.ref, 's0/p0/n3');
  assert.equal(step.items[2].input.afterRef, 's0/p0/n4/n0');
  assert.equal(step.items[3].input.tableEdit.table, 's0/p0/n4#t0');
  assert.equal(step.items[4].input.table.like.table, 's0/p0/n1#t0'); assert.equal(step.items[4].input.table.rows[0][0], 's0/p0/n1');
  // 그림 바꾸기 단계의 그림 주소(replaceRef)는 옮기고, 뼈대 op 의 codes(뼈대 HWPX 안 주소)·fill·edits 는 그대로 둔다
  const figure = { kind: 'figure', index: 6, input: { replaceRef: 's0/p0/n2#1', caption: '' } };
  const skeleton = { kind: 'solo_layout', index: 7, ops: [{ op: 'skeleton', after: 's0/p0/n1', name: '표지', codes: [{ kind: 'new_number', at: 's0/p0/n1' }], fill: [{ find: 's0/p0/n1', with: '글' }], edits: [{ table: 's0/p0/n1#t0', ops: [] }] }] };
  assert.equal(remapNested(figure, before, now), 1); assert.equal(figure.input.replaceRef, 's0/p0/n4#1');
  assert.equal(remapNested(skeleton, before, now), 1);
  assert.equal(skeleton.ops[0].after, 's0/p0/n3'); assert.equal(skeleton.ops[0].codes[0].at, 's0/p0/n1'); assert.equal(skeleton.ops[0].edits[0].table, 's0/p0/n1#t0'); assert.equal(skeleton.ops[0].fill[0].find, 's0/p0/n1');
  assert.deepEqual([...nestedHosts([{ ops: [{ op: 'skeleton', after: 's1/p2', codes: [{ at: 's0/p9/n1' }] }] }])], [], '다른 문서의 주소는 이 문서의 본문 문단으로 세지 않는다');
  // 범위 꼴, 메모가 사라지는 쪽(거꾸로)도
  const range = { ops: [{ op: 'delete_paragraphs', at: 's0/p0/n3..n4' }] };
  assert.equal(remapNested(range, now, before), 1); assert.equal(range.ops[0].at, 's0/p0/n1..n2');
  assert.equal(nestedChanged(before, nestedSnapshot(fakeDoc([{ text: '가' }, { text: '나' }, { text: '다' }]), ['s0/p0'])), false);
});

test('낡은 주소: 이 호출의 바꿈들이 메모 덩이의 문단 수 변화 하나로 설명될 때만 옮긴다', () => {
  // 읽은 때(메모 없음): 가 n0 · 나 n1 · 다 n2 · 라 n3 · 마 n4 → 지금은 n2·n3 이 메모
  const doc = fakeDoc([{ text: '가' }, { text: '나' }, MEMO, MEMO, { text: '다' }, { text: '라' }, { text: '마' }]);
  const parsed = [rep(0, 's0/p0/n0', '가'), rep(1, 's0/p0/n2', '다'), rep(2, 's0/p0/n3', '라'), { index: 3, name: 'format', op: { op: 'format', at: ['s0/p0/n4'], style: 'x' } }];
  const heal = planNestedHeal(doc, parsed);
  assert.deepEqual(heal.shifts, [{ host: 's0/p0', shift: 2, evidence: 2, first: 0 }]);
  assert.deepEqual(heal.errors, []);
  for (const x of parsed) remapNested(x.op, heal.before, heal.now);
  assert.deepEqual(parsed.map((x) => x.op.at), ['s0/p0/n0', 's0/p0/n4', 's0/p0/n5', ['s0/p0/n6']], '덩이 앞은 그대로, 덩이 뒤는 모든 op 의 주소가 함께');

  // 흔한 글이라 낡은 주소에도 그 글이 있는 바꿈(다른 칸을 조용히 고칠 뻔한 것)도, 같은 호출의 다른 바꿈이 밀림을 증명하면 함께 옮긴다
  const rows = fakeDoc([MEMO, MEMO, { text: '가 O' }, { text: '나 O' }, { text: '다 O' }, { text: '끝' }]);
  const p2 = [rep(0, 's0/p0/n2', 'O'), rep(1, 's0/p0/n3', '끝')];   // 읽은 때: 다 = n2, 끝 = n3
  const h2 = planNestedHeal(rows, p2);
  assert.equal(h2.shifts[0].shift, 2);
  for (const x of p2) remapNested(x.op, h2.before, h2.now);
  assert.deepEqual(p2.map((x) => x.op.at), ['s0/p0/n4', 's0/p0/n5']);

  // 메모가 줄어든 쪽(읽은 때 세 문단 → 지금 두 문단)
  const shrunk = fakeDoc([{ text: '가' }, MEMO, MEMO, { text: '나' }, { text: '다' }]);
  const p3 = [rep(0, 's0/p0/n4', '나'), rep(1, 's0/p0/n5', '다')];
  const h3 = planNestedHeal(shrunk, p3);
  assert.equal(h3.shifts[0].shift, -1);
  for (const x of p3) remapNested(x.op, h3.before, h3.now);
  assert.deepEqual(p3.map((x) => x.op.at), ['s0/p0/n3', 's0/p0/n4']);
});

test('낡은 주소: 설명되지 않으면 옮기지 않고 후보만 — 메모가 없는 문단 · 근거 하나에 흔한 글 · 두 가지로 설명됨 · 칸 좌표', () => {
  // 메모가 없는 문단: 주소는 맞고 find 를 잘못 적은 것일 수 있다 — 이웃 칸에 그 글이 있어도 옮기지 않는다
  const years = fakeDoc([{ text: '2023' }, { text: '2024' }, { text: '2025' }]);
  const a = planNestedHeal(years, [rep(0, 's0/p0/n0', '2024')]);
  assert.equal(a.before.size, 0);
  assert.deepEqual(a.errors, [{ index: 0, host: 's0/p0', at: 's0/p0/n0', find: '2024', hits: ['s0/p0/n1'] }]);
  // 근거가 하나뿐인데 그 글이 여러 칸에 있다
  const many = fakeDoc([MEMO, MEMO, { text: '위원 O' }, { text: '부위원 O' }, { text: '지도교수' }]);
  const b = planNestedHeal(many, [rep(0, 's0/p0/n0', 'O')]);
  assert.equal(b.before.size, 0); assert.deepEqual(b.errors[0].hits, ['s0/p0/n2', 's0/p0/n3']);
  // 근거가 하나뿐이고 그 글이 하나뿐이면 옮긴다
  const c = planNestedHeal(many, [rep(0, 's0/p0/n2', '지도교수')]);
  assert.equal(c.shifts[0].shift, 2);
  // 두 가지 밀림이 모두 맞는다(같은 글이 이웃 칸에) — 옮기지 않는다
  const twins = fakeDoc([MEMO, MEMO, MEMO, { text: '10일' }, { text: '5일' }]);
  const d = planNestedHeal(twins, [rep(0, 's0/p0/n1', '일')]);
  assert.equal(d.before.size, 0); assert.deepEqual(d.errors[0].hits, ['s0/p0/n3', 's0/p0/n4']);
  // 칸 좌표·본문 문단·whole·빈 find 는 근거가 아니다(좌표는 밀리지 않는다)
  const e = planNestedHeal(many, [{ index: 0, name: 'replace', op: { op: 'replace', at: { table: 's0/p0#t0', row: 0, col: 0 }, find: '없는 글', with: 'x' } },
    rep(1, 's0/p0', '지도교수'), { index: 2, name: 'replace', op: { op: 'replace', at: 's0/p0/n0', whole: true, with: 'x' } }]);
  assert.equal(e.before.size, 0); assert.deepEqual(e.errors, []);
  // 그 글이 어디에도 없으면 후보도 없다(보통 길의 오류에 맡긴다)
  assert.deepEqual(planNestedHeal(years, [rep(0, 's0/p0/n0', '없는 글')]).errors, []);
});

test('같은 꼴 설명은 한 응답에 한 번만 · 빈 주소 목록은 BAD_RANGE(문서 전체가 되지 않는다)', () => {
  const sig = ' — 꼴: {op:\'format\', at, style?}';
  const out = dedupeSigs([{ op: 1, error: `ops[1] format: 가${sig}` }, { op: 2, error: `ops[2] format: 나${sig}` }, { op: 3, error: 'ops[3] replace: 다' }]);
  assert.equal(out[0].error, `ops[1] format: 가${sig}`);
  assert.equal(out[1].error, 'ops[2] format: 나 — 꼴: ops[1] 의 오류 글과 같음');
  assert.equal(out[2].error, 'ops[3] replace: 다');
  assert.throws(() => rangePicker([]), { code: 'BAD_RANGE' });
  assert.throws(() => rangePicker(' , '), { code: 'BAD_RANGE' });
  assert.equal(rangePicker(['s0/p2', '*']), null);
  const pick = rangePicker(['s0/p2', 's1/p4..p6']);
  assert.deepEqual([pick(0, 2), pick(0, 3), pick(1, 5), pick(1, 7)], [true, false, true, false]);
});

// ───────── 임시 서버 ─────────

test('임시 서버: 서식 작업 도구 고침', async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, tutorial: { enabled: false } } });
  t.after(() => srv.stop());
  const A = srv.api('a');
  const m = await connectV3(srv, 'a', { session: 'formatWork1' });
  t.after(() => m.close());
  const request = async (id, body) => (await A(`/api/docs/${id}/requests`, { method: 'POST', body: { kind: 'instruct', route: 'queue', target: DOC_TARGET(), ...body } })).request.rid;
  const applyAll = async (id) => { const list = await A(`/api/docs/${id}/proposals?status=pending`); for (const p of (Array.isArray(list) ? list : list.proposals).sort((a, b) => a.pid - b.pid)) await A(`/api/docs/${id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} }); };
  const attach = async (id, name, bytes) => (await A(`/api/docs/${id}/attachments`, { method: 'POST', body: bytes, headers: { 'x-file-name': encodeURIComponent(name) } })).aid;
  const rawEdit = async (args) => JSON.parse((await m.raw('edit', args)).content[0].text);
  const NO_CHANGE = { no_changes_reason: '시험 — 요청 내용만 확인했다' };

  // [2026-12-10] 글 없이 표만 든 문단의 메모는 마지막 표 뒤에 놓여 칸 번호가 밀리지 않는다(①0, engine/memo-anchor.js) — 다시 맞추기·낡은 주소는
  // 표 앞에 글이 있어 메모가 표들 앞에 놓이는 문단(lead)으로 본다(①)
  await t.test('①0 표만 든 문단: 작업 기록 메모가 생겨도 칸 주소가 그대로 · 옮김 알림 없음', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, twoTableHostBytes(), '두표만.hwpx');
    const rid = await request(d.id, { instruction: '표 글을 고쳐 줘' });
    await m.task(d.id, rid);
    const cells = (await m.read(d.id, { view: 'targets', at: 's0/p0', kinds: ['cell'] })).split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    const step4 = cells.find((c) => c.text === '4단계'); const step2 = cells.find((c) => c.text === '2단계');
    const r = await m.edit(d.id, [
      { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', start: 1 },
      { op: 'replace', at: step4.at, find: '4단계', with: '네 단계' },
    ], { rid, attempt: 1 });
    assert.equal(r.failed, undefined, JSON.stringify(r).slice(0, 300));
    assert.equal(r.saved.find((s) => s.op === 1).ref, step4.at, '메모가 생겨도 같은 주소');
    const memos = await A(`/api/docs/${d.id}/memos`); const list = Array.isArray(memos) ? memos : memos.memos;
    // [2026-12-12] 표만 든 문단의 메모는 마지막 표의 마지막 칸 끝(예전 기대 = 표 뒤 's0/p0' — 한/글 2022 실측, tests/memo_after_objects.test.mjs)
    assert.ok(list.some((x) => x.ref.startsWith('s0/p0/') && x.where === '표'), `작업 기록 메모가 표 문단의 마지막 칸에 생겼다: ${JSON.stringify(memos).slice(0, 200)}`);
    const later = await m.edit(d.id, [{ op: 'replace', at: step2.at, find: '2단계', with: '두 단계' }], { rid, attempt: 1 });
    assert.equal(later.failed, undefined);
    assert.ok(!(later.notes || []).some((n) => /참고\(주소\)/.test(n.note)), '옮김 알림 없음');
    const after = (await m.read(d.id, { view: 'targets', at: 's0/p0', kinds: ['cell'] })).split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    assert.equal(after.find((c) => c.text === '4단계').at, step4.at, '칸 주소 그대로(메모 문단은 칸 문단들 뒤)');
  });

  // [2026-12-14 §5.6 안 1] 메모 안 문단은 '/m' 으로 따로 센다 — 표 앞에 글이 있어 메모가 표들 앞에 놓여도 칸 주소가 밀리지 않는다(예전 기대: 메모 문단 수만큼 옮김·낡은 주소 바로잡기)
  await t.test('① 한 호출: 쪽 구성 제안이 먼저 저장돼 작업 기록 메모가 표 앞에 생겨도 칸 주소가 그대로 · 앞선 읽기 주소도 그대로 · 잘못 적은 find 는 후보', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, twoTableHostBytes({ lead: '표지' }), '두표.hwpx');
    const rid = await request(d.id, { instruction: '표 글을 고쳐 줘' });
    await m.task(d.id, rid);
    const cells = (await m.read(d.id, { view: 'targets', at: 's0/p0', kinds: ['cell'] })).split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    const cell = (text) => cells.find((c) => c.text === text);
    const title = cells.find((c) => c.text.includes('주간 업무 보고')); const step4 = cell('4단계'); const step2 = cell('2단계');
    assert.ok(title && step4 && step2 && title.cell.table !== step4.cell.table, '표 둘이 한 본문 문단에 있다');
    const r = await m.edit(d.id, [
      { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', start: 1 },
      { op: 'replace', at: title.at, find: '주간', with: '월간' },
      { op: 'replace', at: step4.at, find: '4단계', with: '네 단계' },
    ], { rid, attempt: 1 });
    assert.equal(r.failed, undefined, `저장됐다: ${JSON.stringify(r).slice(0, 400)}`);
    assert.equal(r.saved.length, 2);
    const kept = r.saved.find((s) => s.op === 2).ref;
    assert.equal(kept, step4.at, '메모가 표 앞에 생겨도 같은 주소');
    assert.match(await m.read(d.id, { view: 'text', at: kept }), /4단계/, '그 주소가 그 칸 문단이다');
    const memos = await A(`/api/docs/${d.id}/memos`); const list = Array.isArray(memos) ? memos : memos.memos;
    assert.ok(list.some((x) => x.ref === 's0/p0'), '작업 기록 메모는 표 앞 글(본문 문단)에 달렸다 — 메모 문단이 칸 문단들 앞에 놓인 경우를 본다');

    // 앞선 읽기의 주소(메모가 생기기 전에 읽은 것) 둘: 그대로 맞다 — 옮김 알림 없음
    const healed = await m.edit(d.id, [{ op: 'replace', at: step2.at, find: '2단계', with: '두 단계' }, { op: 'replace', at: cell('45%').at, find: '45%', with: '46%' }], { rid, attempt: 1 });
    assert.equal(healed.failed, undefined, JSON.stringify(healed).slice(0, 300));
    assert.ok(!(healed.notes || []).some((n) => /참고\(주소\)/.test(n.note)), '옮김 알림 없음');
    // 잘못 적은 find(그 칸에 없는 글 — 이웃 칸 둘에 있다): 옮기지 않고 후보를 알린다(주소 오류라 꼴 설명 없이)
    const many = await rawEdit({ doc_id: d.id, request_id: rid, expected_attempt: 1, ops: [{ op: 'replace', at: cell('45%').at, find: '일', with: '날' }] });
    assert.match(many.failed[0].error, /같은 본문 문단 안에서 그 글이 든 문단: s0\/p0\/n\d+ · s0\/p0\/n\d+/);
    assert.doesNotMatch(many.failed[0].error, / — 꼴: /);
    // 칸 좌표로 준 바꿈은 바로잡기 대상이 아니다(좌표는 밀리지 않는다) — 그 칸에 없는 글이면 보통 오류
    const coord = await rawEdit({ doc_id: d.id, request_id: rid, expected_attempt: 1, ops: [{ op: 'replace', at: { ...cell('10일').cell }, find: '70%', with: '71%' }] });
    assert.equal(coord.saved.length, 0); assert.ok(coord.failed.length === 1 && !/옮겼습니다/.test(JSON.stringify(coord)));
    // 주소가 맞는 칸 좌표는 그대로 된다
    const fine = await m.edit(d.id, [{ op: 'replace', at: { ...cell('10일').cell }, find: '10일', with: '열흘' }], { rid, attempt: 1 });
    assert.equal(fine.failed, undefined);

    await applyAll(d.id);
    const text = await m.read(d.id, { view: 'text' });
    for (const want of [/월간 업무 보고/, /네 단계/, /두 단계/, /46%/, /열흘/]) assert.match(text, want);
    assert.match(text, /5일/, '후보만 알린 칸은 그대로');
  });

  await t.test('② 첨부한 한글 문서를 본문과 같은 보기로 읽는다 · 주소 목록 · 요청 내용의 한 줄 · style_profile 의 sample', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A.hwpx');
    const aid = await attach(d.id, '가상B 예시.hwpx', makeAgency('B').bytes);
    const own = await m.read(d.id, { view: 'text' });
    const src = await m.read(d.id, { view: 'text', id: aid });
    assert.match(src, new RegExp(`^첨부 ${aid} 「가상B 예시.hwpx」 — 아래 주소는 이 첨부 문서의 것이다`));
    assert.notEqual(src.split('\n').slice(2).join('\n'), own.split('\n').slice(1).join('\n'), '지금 문서가 아니라 첨부 문서의 글');
    assert.match(src, /\[s0\/p\d+\]/);
    const tables = await m.read(d.id, { view: 'tables', id: aid });
    assert.match(tables, new RegExp(`^첨부 ${aid}[^\\n]*\\n표 \\d+개 — 한 표의 글은 read\\(view='text', id='${aid}'`));
    const st = await m.read(d.id, { view: 'styles', id: aid });
    assert.match(st, /첨부 문서의 스타일 \d+개 가운데 쓰인 것 \d+개/);
    assert.match(await m.read(d.id, { view: 'styles' }), /^문서의 스타일 \d+개/, '지금 문서의 스타일 보기는 그대로');
    // at 주소 목록(배열·쉼표)
    const two = await m.read(d.id, { view: 'text', at: ['s0/p2', 's0/p6'] });
    assert.match(two, /\[s0\/p2\]/); assert.match(two, /\[s0\/p6\]/); assert.doesNotMatch(two, /\[s0\/p4\]/);
    assert.match(await m.read(d.id, { view: 'text', at: 's0/p2,s0/p6' }), /\[s0\/p6\]/);
    // style_profile: 본문 꼴마다 대표 문단 글 앞머리(표 칸·캡션 꼴에는 싣지 않는다)
    const profile = await m.read(d.id, { view: 'style_profile', id: aid });
    assert.ok(profile.paragraph_styles.items.some((x) => x.area === 'body' && typeof x.sample === 'string' && x.sample.length > 0));
    assert.ok(profile.paragraph_styles.items.every((x) => x.area === 'body' || !('sample' in x)));
    // 요청 내용: 한글 문서 첨부가 붙은 요청에만 그 줄
    const rid = await request(d.id, { instruction: '첨부한 서식에 맞춰 고쳐 줘', attachments: [aid] });
    const brief = await m.task(d.id, rid);
    assert.match(brief.todo, /한글 문서 첨부\(HWP·HWPX\)는 read\(view='text', id=aid\) 로 문단 주소·표와 함께 읽는다/);
    await m.finish(d.id, rid, NO_CHANGE);
    const rid2 = await request(d.id, { instruction: '맞춤법을 봐 줘' });
    assert.doesNotMatch((await m.task(d.id, rid2)).todo, /한글 문서 첨부/);
    await m.finish(d.id, rid2, NO_CHANGE);
  });

  await t.test('③ 바탕글로만 쓴 문서: 민글뿐이면 빈 문서(기본 표준서식), 표가 있거나 직접 준 꼴이 셋 이상이면 문서 자체가 기준', async () => {
    const plain = await uploadDoc(srv.base, srv.tokens.a, blankBytes(), '민글.hwpx');
    await m.edit(plain.id, [{ op: 'replace', at: 's0/p0', find: '', with: '붙여 넣은 글 첫 줄' }, { op: 'insert', after: 's0/p0', paragraphs: [{ text: '둘째 줄' }, { text: '셋째 줄' }] }]);
    await applyAll(plain.id);
    const r1 = await request(plain.id, { instruction: '이 글을 다듬어 줘' });
    const b1 = await m.task(plain.id, r1);
    assert.match(b1.format, /^빈 문서/); assert.match(b1.todo, /기본은 표준서식/);
    await m.finish(plain.id, r1, NO_CHANGE);

    const shaped = await uploadDoc(srv.base, srv.tokens.a, blankBytes(), '직접 서식.hwpx');
    await m.edit(shaped.id, [{ op: 'replace', at: 's0/p0', find: '', with: '가상 보고서 제목' }, { op: 'insert', after: 's0/p0', paragraphs: [
      { text: '1. 개요', format: { char: { sizePt: 14, bold: true } } },
      { text: '본문 첫 문단입니다.', format: { char: { sizePt: 10 }, paragraph: { lineSpacing: { type: 'PERCENT', value: 160 } } } },
      { text: '본문 둘째 문단입니다.', format: { char: { sizePt: 10 }, paragraph: { lineSpacing: { type: 'PERCENT', value: 160 } } } },
    ] }]);
    await applyAll(shaped.id);
    const r2 = await request(shaped.id, { instruction: '끝에 문단 하나를 더해 줘' });
    const b2 = await m.task(shaped.id, r2);
    assert.equal(b2.format, undefined, '직접 준 꼴이 셋 — 문서 자체가 기준');
    assert.doesNotMatch(b2.todo, /표준서식/);
    assert.match((await m.read(shaped.id, { view: 'guide' })).guide, /지정된 서식 없음\(문서 자체가 기준\)/);
    await m.finish(shaped.id, r2, NO_CHANGE);
    // 그 문서를 표준서식으로 바꾸라는 지시: 표준서식 스타일은 틀에 들어 있고 쓰이지 않았을 뿐이다 — 사실대로 알린다
    const r2b = await request(shaped.id, { instruction: '이 글을 표준서식으로 바꿔 줘' });
    const b2b = await m.task(shaped.id, r2b);
    assert.match(b2b.todo, /표준서식 스타일이 들어 있고 아직 쓰이지 않았다 — format 의 style 로 입힌다/);
    assert.doesNotMatch(b2b.todo, /표준서식 스타일이 없다/);
    await m.finish(shaped.id, r2b, NO_CHANGE);

    const tabled = await uploadDoc(srv.base, srv.tokens.a, blankBytes(), '표 있는 글.hwpx');
    await m.edit(tabled.id, [{ op: 'replace', at: 's0/p0', find: '', with: '표가 있는 글' }, { op: 'table', after: 's0/p0', rows: [['구분', '값'], ['가', '1']], caption: '가상 표' }]);
    await applyAll(tabled.id);
    const r3 = await request(tabled.id, { instruction: '표를 하나 더 만들어 줘' });
    assert.equal((await m.task(tabled.id, r3)).format, undefined, '표가 있다 — 문서 자체가 기준');
    await m.finish(tabled.id, r3, NO_CHANGE);
  });

  await t.test('④⑤ 학습 영수증 · 지정 + 스타일 들이기(첨부 생략) + 서식 입히기를 한 호출로 · 오류 글', async () => {
    const d = await uploadDoc(srv.base, srv.tokens.a, makeAgency('B').bytes, '다른 서식으로 쓴 글.hwpx');
    const aid = await attach(d.id, '가상A 예시.hwpx', makeAgency('A').bytes);
    const rid = await request(d.id, { instruction: '첨부한 가상기관 A 서식을 배워 이 글에 입혀 줘', attachments: [aid] });
    await m.task(d.id, rid);
    const call = { doc_id: d.id, request_id: rid, expected_attempt: 1 };
    // 지정된 기관 서식이 없는데 attachment_id 를 생략하면 그 op 의 오류
    const bare = await rawEdit({ ...call, ops: [{ op: 'styles', import: { resource: 'agency/example.hwpx' } }] });
    assert.match(bare.failed[0].error, /attachment_id 가 필요합니다 — 이 문서에는 지정된 기관 서식이 없어/);
    // 들여올 원본을 읽지 못하면 그 styles op 의 오류가 나간다(같은 호출의 format 이 '스타일이 없습니다'로만 실패하지 않는다)
    const gone = await rawEdit({ ...call, ops: [{ op: 'styles', import: { attachment_id: 'a999' } }, { op: 'format', at: ['s0/p2'], style: '어디에도 없는 스타일' }] });
    assert.ok(gone.failed.some((f) => f.op === 0 && /^ops\[0\] styles: 들여올 원본을 읽지 못했습니다/.test(f.error)), JSON.stringify(gone.failed).slice(0, 300));

    const save = await m.edit(d.id, [{ op: 'skill_save', name: '가상A 서식(시험)', source: aid, instructions: '## 톤앤매너\n- 개조식',
      styles: [{ name: '시험 1수준', from: 's0/p2' }, { name: '시험 2수준', from: 's0/p3' }],
      writing_roles: [{ name: '1수준', samples: [{ at: ['s0/p2', 's0/p6'] }] }] }], { rid, attempt: 1 });
    assert.equal('saved' in save, false, '문서 제안이 없으면 saved 목록을 싣지 않는다');
    assert.equal(save.skills[0].saved, true); assert.ok(save.skills[0].skill.id); assert.ok(save.skills[0].file.aid, '묶음 첨부 번호');
    assert.deepEqual(Object.keys(save.skills[0]).slice(0, 5), ['index', 'op', 'saved', 'skill', 'file'], '저장됨·skill·첨부가 맨 앞');
    assert.match(save.note, /skill 1건을 처리했습니다/);
    const role = save.skills[0].writing_roles[0];
    assert.equal(role.name, '1수준'); assert.equal(role.paragraphs, 2);
    assert.equal(typeof role.leading_whitespace, 'string', '관찰은 한 줄 글(값×횟수)');
    assert.ok(JSON.stringify(save).length < 3500, `영수증이 짧다: ${JSON.stringify(save).length}자`);

    const body = (await m.read(d.id, { view: 'text' })).split('\n').filter((l) => /^\[s0\/p\d+\] /.test(l));
    const refs = body.slice(1, 4).map((l) => /^\[(s0\/p\d+)\]/.exec(l)[1]);
    const ops = [
      { op: 'skill_assign', skill: '가상A 서식(시험)' },
      { op: 'styles', import: { resource: 'agency/example.hwpx' } },
      { op: 'format', at: refs, style: '시험 1수준' },
    ];
    // dry_run 은 skill_assign 을 적용하지 않는다 — 첨부를 생략한 import 는 미리 해 볼 수 없다는 사실을 알린다
    const dry = await rawEdit({ ...call, dry_run: true, ops });
    // [hwpx-cowork] 2026-12-21 오류 글이 바뀌는 지정과 읽을 묶음을 함께 알린다(server/mcp2/service.js readsAssignedSkill — 뼈대·표 꼴도 같은 판정)
    assert.match(dry.failed[0].error, /^ops\[1\] styles: dry_run 은 같은 호출의 skill_assign\(ops\[0\] → 「가상A 서식\(시험\)」\)을 적용하지 않아/);
    const conv = await m.edit(d.id, ops, { rid, attempt: 1 });
    assert.equal(conv.failed, undefined, JSON.stringify(conv).slice(0, 500));
    assert.equal(conv.skills[0].op, 'skill_assign');
    assert.match(conv.structure.labels.join(' / '), /스타일 들여오기 2개/);
    assert.match(conv.structure.labels.join(' / '), /서식 3곳: 스타일 「시험 1수준」/);
    await applyAll(d.id);
    const fmt = await m.read(d.id, { view: 'format', at: refs });
    const sid = fmt.header.styles.find((s) => s.name === '시험 1수준')?.id;
    assert.ok(sid != null); assert.ok(fmt.paragraphs.every((p) => String(p.styleId) === String(sid)), '세 문단이 들인 스타일을 쓴다');

    // 섞어 낸 호출의 문서 op 실패: 오류 글의 op 번호가 모두 원래 번호('… 와 같음'의 번호까지), 같은 꼴 설명은 한 번
    const bad = await rawEdit({ ...call, ops: [
      { op: 'skill_assign', skill: '가상A 서식(시험)' },
      { op: 'format', at: [refs[0]], style: '없는 스타일 가' },
      { op: 'format', at: [refs[1]], style: '없는 스타일 나' },
    ] });
    assert.deepEqual(bad.failed.map((f) => f.op), [1, 2]);
    assert.match(bad.failed[0].error, /^ops\[1\] format: /); assert.match(bad.failed[1].error, /^ops\[2\] format: /);
    assert.match(bad.failed[0].error, / — 꼴: \{op:'format'/); assert.match(bad.failed[1].error, / — 꼴: ops\[1\] 의 오류 글과 같음$/);
    assert.match(bad.note, /skill_assign\(문서 설정\)은 이미 적용/);
  });
});
