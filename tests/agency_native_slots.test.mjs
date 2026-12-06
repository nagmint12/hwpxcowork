import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { listFields } from '../engine/fields.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { fixture, startServer, uploadDoc } from './helpers/server.mjs';

test('MCP v3는 원래 누름틀을 학습해 양식과 지정 범위 안에서 각 칸을 따로 채운다', async t => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AgencyNativeSlots' });
  t.after(() => m.close());
  const api = srv.api('a');
  const original = loadDoc(fs.readFileSync(fixture('field_fill_seed.hwpx')));
  original.insertFinalParagraphsAfter(0, 2, ['{{접수일}}', '회차별 접수일']);
  const { id } = await uploadDoc(srv.base, srv.tokens.a, saveDoc(original));
  const attach = (docId, name, body) => api('/api/docs/' + docId + '/attachments', {
    method: 'POST', body: Buffer.from(body), headers: { 'x-file-name': name },
  });
  const working = async docId => loadDoc(Buffer.from((await api.res('/api/docs/' + docId + '/file?kind=working')).data));

  const slots = [{ name: '부서', at: 's0/p1#c0' }, { name: '접수일', at: 's0/p2#c0' }, { name: '작성일', at: 's0/p2#c1' }, { name: '접수일', at: 's0/p4' }];
  const profile = await m.read(id, { view: 'style_profile', at: 's0/p2' });
  assert.deepEqual(profile.form_fields, { count: 2, items: [
    { at: slots[1].at, name: '날짜', writable: true }, { at: slots[2].at, name: '날짜', writable: true },
  ] });
  const learned = await m.edit(id, [{ op: 'skill_save', name: '누름틀 양식', instructions: '누름틀로 신청 정보를 받는다.', slots }]);
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const template = '/api/chat/skills/' + sid + '/template';
  const unfilled = await api(template, { method: 'POST', body: {} });
  const safe = await working(unfilled.doc.id);
  assert.deepEqual(listFields(safe).map(f => [f.name, f.value, f.guide]), [
    ['신청인', '', '이름을 쓰세요'], ['소속', '{{부서}}', '소속을 쓰세요'], ['날짜', '{{접수일}}', '날짜'], ['날짜', '{{작성일}}', '날짜'],
  ]);
  assert.doesNotMatch(safe.sections[0].xml, /대학혁신센터/u);
  assert.equal((await working(id)).text('s0/p1'), original.text('s0/p1'));

  const made = await api(template, { method: 'POST', body: { fields: { 부서: '기획 & 예산', 접수일: '2027-01-05', 작성일: '2027-01-06' } } });
  const clone = await working(made.doc.id);
  assert.deepEqual(listFields(clone).map(f => [f.name, f.occurrence, f.value]), [
    ['신청인', 0, ''], ['소속', 0, '기획 & 예산'], ['날짜', 0, '2027-01-05'], ['날짜', 1, '2027-01-06'],
  ]);
  assert.equal(clone.text('s0/p1'), '가나다라마바사1 소속:기획 & 예산');
  assert.equal(clone.text('s0/p2'), '2027-01-05가나다라마바사2 날짜:2027-01-06');
  assert.equal(clone.text('s0/p3'), '{{접수일}}');
  assert.equal(clone.text('s0/p4'), '2027-01-05');
  assert.equal(clone.changes().length, 0);
  assert.deepEqual(clone.header.authors(), original.header.authors());
  for (const field of listFields(clone).filter(f => f.value)) {
    const { p } = clone.resolve(field.ref);
    const begin = p.anchors.find(a => a.innerAttrs?.get('id') === field.id);
    assert.ok(p.chars.slice(field.start, field.end).every(c => c.run.charPr === begin.run.charPr));
  }

  const archive = (await api.res('/api/chat/skills/' + sid + '/export')).data;
  const target = await m.call('create_document', { title: '누름틀 범위 재현' });
  const packed = await attach(target.id, 'native-slots.skill', archive);
  const resource = await m.call('read_skill_resource', { doc_id: target.id, attachment_id: packed.aid, resource: 'agency/manifest.json' });
  const manifest = JSON.parse(resource.text);
  assert.deepEqual(manifest.slots, slots);
  assert.equal(manifest.analysis.examples[0].conventions.excluded_slot_paragraphs, 3);
  const targetRoute = '/api/docs/' + target.id;
  const pasting = { op: 'insert_document', after: 's0/p0', attachment_id: packed.aid, resource: 'agency/example.hwpx' };
  for (const [from, find] of [['s0/p3', '{{접수일}}'], ['s0/p2', '작성일']]) {
    const rejected = await m.edit(target.id, [{ ...pasting, from, fill: [{ find, with: '잘못된 대상' }] }]);
    assert.match(rejected.failed[0].error, /FILL_NOT_FOUND/u);
  }
  assert.deepEqual(await api(targetRoute + '/proposals'), []);
  const insert = async (after, to, fill) => {
    const receipt = assertSaved(await m.edit(target.id, [{ ...pasting, after, from: 's0/p2', to, fill }]));
    const proposals = await api(targetRoute + '/proposals');
    for (const pid of receiptPids(receipt)) if (proposals.find(p => p.pid === pid)?.status === 'pending') await api(targetRoute + '/proposals/' + pid + '/apply', { method: 'POST', body: {} });
    return working(target.id);
  };
  const excerpt = await insert('s0/p0', 's0/p3', [{ find: '{{접수일}}', with: '2027-01-10' }]);
  assert.deepEqual(listFields(excerpt).map(f => [f.name, f.value]), [['날짜', '2027-01-10'], ['날짜', '○○○']]);
  assert.equal(excerpt.paragraphs().at(-1).text, '{{접수일}}');
  assert.equal(excerpt.changes().length, 0);
  const mixed = await insert(excerpt.paragraphs().at(-1).ref, 's0/p4', [{ find: '{{접수일}}', with: '2027-01-11', occurrence: 2 }]);
  assert.deepEqual(listFields(mixed).slice(-2).map(f => f.value), ['○○○', '○○○']);
  assert.deepEqual(mixed.paragraphs().slice(-2).map(p => p.text), ['{{접수일}}', '2027-01-11']);

  const bad = await m.edit(id, [{ op: 'skill_save', name: '부호 자리 오류', instructions: '입력 자리 검사', slots: [{ name: '잘못된 자리', at: 's0/p0#c0' }] }]);
  assert.match(bad.failed[0].error, /s0\/p0#c0.*쓰기 가능한 누름틀/u);
  const overlap = await m.edit(id, [{ op: 'skill_save', name: '누름틀과 문단이 겹침', instructions: '입력 자리 검사',
    slots: [slots[1], { name: '겹치는 자리', at: 's0/p2' }],
  }]);
  assert.match(overlap.failed[0].error, /문단 전체와 그 안 누름틀을 동시에 등록할 수 없습니다/u);
  assert.equal((await working(id)).text('s0/p2'), original.text('s0/p2'));
});
