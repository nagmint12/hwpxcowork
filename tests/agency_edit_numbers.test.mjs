// [hwpx-cowork] 2026-12-24 기관 서식을 배우고 → 지정하며 초안(dry_run)을 쓰고 → 서식의 판을 올리고 → 초안을 patch 로 고치는 한 요청의 흐름(운영 my1l7xlh3e43f3 의 실패 넷 가운데 셋):
//  ① 같은 호출에 skill 관리 op(skill_assign)가 있으면 영수증의 op 번호가 patch 가 쓰는 번호보다 하나씩 작았다
//  ② 첫 빈 문단을 줄이는 format 을 paper·page_number 와 함께 내면 뒤 예시·뼈대 넣기가 모두 STALE 이었다
//  ③ 초안을 쓰는 중에 서식의 판을 올리면 초안이 가리키던 앞 판 첨부가 모두 거절되는데, 판을 올린 영수증도 오류도 바꿀 번호를 말하지 않았다
// 예시 문서는 시험이 엔진으로 만든 가상 문서(실제 기관 문서 아님). 모델을 부르지 않는다.
//   node --test tests/agency_edit_numbers.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { parseOps } from '../server/mcp2/ops.js';

const brief = (x) => String(JSON.stringify(x)).slice(0, 900);
const setup = (aid) => [
  { op: 'styles', import: { resource: 'agency/example.hwpx', attachment_id: aid }, apply_now: true },
  { op: 'paper', section: 0, width_mm: 210, height_mm: 297, orientation: 'portrait', margins: { left: 22, right: 22, top: 16, bottom: 16, header: 10, footer: 10, gutter: 0 } },
  { op: 'page_number', section: 0, position: 'BOTTOM_CENTER', format: 'DIGIT', side_char: '-' },
];
const shrink = { op: 'format', at: 's0/p0', char: { sizePt: 1 }, paragraph: { lineSpacing: { type: 'PERCENT', value: 100 } } };

test('parseOps skip: 다른 길이 맡은 op 는 자리를 지킨 채 건너뛰고, 나머지 번호는 낸 차례 그대로', () => {
  const ops = [{ op: 'skill_assign', skill: '가' }, { op: 'insert', after: 's0/p0', text: '하나' }, { op: 'skill_update', skill: '가' }, { op: 'insert', after: 's0/p0', nope: 1 }];
  const r = parseOps(ops, { skip: ['skill_assign', 'skill_update'] });
  assert.deepEqual(r.ok.map((x) => x.index), [1]);
  assert.deepEqual(r.errors.map((x) => x.index), [3]);
  assert.match(r.errors[0].error, /ops\[3\]/);
  assert.equal(parseOps(ops).errors[0].index, 0, 'skip 이 없으면 예전처럼 모르는 op');
});

test('임시 서버: 배우기 → 초안 → 판 올림 → patch 에서 op 번호·쪽 설정·앞 판 첨부', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const d = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), '새 문서.hwpx');
  const D = `/api/docs/${d.id}`;
  const example = await A(`${D}/attachments`, { method: 'POST', body: Buffer.from(makeAgency('A').bytes), headers: { 'x-file-name': 'example-a.hwpx' } });
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '첨부를 기관 서식으로 저장한 뒤 그 서식으로 새 계획을 써 줘', mode: 'edit', route: 'queue' } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  const edit = (ops, more = {}) => m.edit(d.id, ops, { rid, attempt: 1, ...more });
  const patch = (id, list) => m.call('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, dry_run: true, dry_run_id: id, patch: list });

  const v1 = await edit([{ op: 'skill_save', name: '가상A', source: example.aid, instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '가상A 큰 항목', from: 's0/p2' }, { name: '가상A 작은 항목', from: 's0/p3' }],
    skeletons: [{ name: '제목 상자', from: 's0/p1', use: '문서 맨 앞' }, { name: '자료 표', from: 's0/p13', use: '붙임 자료 표' }] }]);
  assert.ok(!v1.failed?.length, brief(v1));
  const old = v1.skills[0].file.aid;
  assert.equal(v1.skills[0].file.replaces, undefined, '첫 판에는 바뀐 첨부가 없다');

  // 초안: 0 지정 · 1 스타일 · 2 용지 · 3 쪽 번호 · 4 첫 빈 문단 줄이기 · 5·6 뼈대 · 7 글 · 8 표
  const table = { op: 'table', after: 's0/p0', rows: [['구분', '내용'], ['가', '나'], ['다', '라']] };
  const ops = [{ op: 'skill_assign', skill: '가상A' }, ...setup(old), shrink,
    { op: 'skeleton', after: 's0/p0', name: '제목 상자', attachment_id: old }, { op: 'skeleton', after: 's0/p0', name: '자료 표', attachment_id: old },
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: '□ 추진 배경', style: '가상A 큰 항목' }] }, table];
  const dry = await edit(ops, { dryRun: true });

  await t.test('② format 을 용지·쪽 번호와 함께 내도 뒤 뼈대 넣기가 따라간다', () => {
    assert.ok(!dry.failed?.length, brief(dry.failed));
    assert.ok(!dry.apply_failed?.length, brief(dry.apply_failed));
    assert.match(dry.apply_check, /통과/);
  });

  await t.test('① 영수증의 op 번호 = 낸 차례 = patch 의 번호', async () => {
    assert.deepEqual(dry.structure.ops, [1, 2, 3, 4], 'skill_assign(0번) 자리를 세어 준다');
    const ok = await patch(dry.dry_run_id, [{ op: 8, row: 1, set: ['가', '고침'] }]);
    assert.ok(!ok.failed?.length, brief(ok.failed));
    // 거절된 op 의 번호로 곧바로 patch 해 고칠 수 있다
    const wrong = await edit([...ops.slice(0, 8), { ...table, after: 's0/p99' }], { dryRun: true });
    assert.deepEqual(wrong.failed.map((x) => x.op), [8]);
    const style = await edit([...ops.slice(0, 7), { op: 'insert', after: 's0/p0', paragraphs: [{ text: '글', style: '없는 스타일' }] }, table], { dryRun: true });
    assert.deepEqual(style.failed.map((x) => x.op), [7]);
    assert.match(style.failed[0].error, /ops\[7\]/, '오류 글 속 번호도 같다');
    const fixed = await patch(wrong.dry_run_id, [{ op: wrong.failed[0].op, merge: { after: 's0/p0' } }]);
    assert.ok(!fixed.failed?.length && !fixed.apply_failed?.length, brief(fixed));
  });

  await t.test('① 초안의 쪽 그림·점검도 같은 초안을 본다', async () => {
    const pages = await m.read(d.id, { view: 'pages', dry_run_id: dry.dry_run_id });
    assert.match(String(pages), /쪽 1/);
  });

  const v2 = await edit([{ op: 'skill_update', skill: '가상A', source: example.aid, append: { section: '톤앤매너', lines: ['가운뎃점은 한 가지로 통일한다.'] } }]);
  assert.ok(!v2.failed?.length, brief(v2));
  const file = v2.skills[0].file; const now = file.aid;

  await t.test('③ 판을 올린 영수증이 앞 판 첨부와 초안에서 그것을 쓰는 op 를 알린다', () => {
    assert.notEqual(now, old);
    assert.deepEqual(file.replaces, [old]);
    assert.ok(file.note.includes(now) && file.note.includes(old));
    assert.deepEqual(file.draft.ops, [1, 5, 6]);
    assert.match(file.draft.dry_run_id, /^dr/);
    assert.ok(file.draft.note.includes(`attachment_id:'${now}'`));
  });

  await t.test('③ 앞 판을 그대로 내면 바꿀 번호를 말하고(긴 글은 한 번), 알린 op 만 바꾸면 통과한다', async () => {
    const id = file.draft.dry_run_id;
    const bad = await patch(id, [{ op: 8, row: 1, set: ['가', '고침'] }]);
    assert.deepEqual(bad.failed.map((x) => x.op), [1, 5, 6]);
    assert.ok(bad.failed.every((x) => x.error.includes('이전 판입니다') && x.error.includes(now)), brief(bad.failed));
    assert.ok(bad.failed[1].error.length < bad.failed[0].error.length / 2, '같은 글을 되풀이하지 않는다');
    const good = await patch(id, [{ op: 1, merge: { import: { resource: 'agency/example.hwpx', attachment_id: now } } }, { op: 5, merge: { attachment_id: now } }, { op: 6, merge: { attachment_id: now } }]);
    assert.ok(!good.failed?.length && !good.apply_failed?.length, brief(good));
    const kept = await m.call('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, dry_run_id: good.dry_run_id });
    assert.ok(!kept.failed?.length, brief(kept.failed));
    assert.deepEqual([...new Set(kept.saved.map((x) => x.op))].sort((a, b) => a - b).at(-1), 8, '저장 영수증의 번호도 낸 차례');
  });
});
