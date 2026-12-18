import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspectFormatting } from '../engine/formatting.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const title = ['s0/p1', 's0/p2'];
const body = ['s0/p3', 's0/p4', 's0/p5'];
const fixture = punctuation => {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, [
    '신청 업무 안내', '업무 진행 일정', `  접수한 서류를 확인합니다${punctuation}`, `  결과를 따로 안내합니다${punctuation}`, '민감 근거 본문!',
  ]);
  doc.insertTableAfter(0, 5, { rows: [['읽을 범위:', '확인할 기준:']] });
  const notes = doc.tables()[0].cells.map(c => c.refs[0]);
  return { bytes: saveDoc(doc), notes };
};

test('MCP v3는 역할별 근거를 보존하고 합의가 있는 항목을 새 글에만 적용한다', async t => {
  const first = fixture('.');
  const second = fixture('!');
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3WritingRoles' });
  t.after(() => m.close());
  const api = srv.api('a');
  const attach = (id, name, bytes) => api(`/api/docs/${id}/attachments`, { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': name } });
  const original = await uploadDoc(srv.base, srv.tokens.a, first.bytes);
  const alternate = await attach(original.id, 'example-2.hwpx', second.bytes);
  const other = await attach(original.id, 'unrelated.hwpx', fixture('?').bytes);
  const learned = await m.edit(original.id, [{ op: 'skill_save', name: '역할별 작성 관례', instructions: '작성용 원문은 그대로 옮긴다.',
    examples: [alternate.aid], slots: [{ name: '민감한 입력값', at: 's0/p5' }, { name: '민감한 입력값', example: 2, at: 's0/p5' }],
    writing_roles: [
      { name: '제목', samples: [{ at: title }] },
      { name: '본문', samples: [{ at: body }, { example: 2, at: body }] },
      { name: '표 주석', samples: [{ at: first.notes }] },
      { name: '한 줄 근거', samples: [{ at: [title[0], title[0]] }] },
    ],
  }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const rebind = await m.edit(original.id, [{ op: 'skill_update', skill: sid, examples: [other.aid], slots: [] }]);
  assert.match(rebind.failed[0].error, /예시 2가 바뀝니다.*writing_roles/u);
  const updated = await m.edit(original.id, [{ op: 'skill_update', skill: sid, description: '역할별 새 글에 적용' }]);
  assert.deepEqual(updated.failed || [], []);
  const archive = (await api.res(`/api/chat/skills/${sid}/export`)).data;
  const dest = await uploadDoc(srv.base, srv.tokens.a, saveDoc(blank()));
  const route = `/api/docs/${dest.id}`;
  const attached = await attach(dest.id, 'conventions.skill', archive);
  const readResource = resource => m.call('read_skill_resource', { doc_id: dest.id, attachment_id: attached.aid, resource });
  const manifest = JSON.parse((await readResource('agency/manifest.json')).text);
  const learnedBody = manifest.writing_roles.find(r => r.name === '본문');
  assert.equal(learnedBody.comparison.terminal_punctuation.state, 'different_modes');
  assert.deepEqual(learnedBody.samples.map(s => [s.example, s.paragraphs, s.excluded_slots, s.conventions.terminal_punctuation.items[0]]),
    [[1, 2, 1, { value: '.', count: 2, from: 's0/p3' }], [2, 2, 1, { value: '!', count: 2, from: 's0/p3' }]]);
  const learnedNote = manifest.writing_roles.find(r => r.name === '표 주석').samples[0];
  assert.equal(learnedNote.conventions.terminal_punctuation.items[0].from, first.notes[0]);
  const guide = (await readResource('SKILL.md')).text;
  assert.match(guide, /역할별 작성 관례[\s\S]*「본문」[\s\S]*예시 1[\s\S]*예시 2/u);
  assert.doesNotMatch(guide + JSON.stringify(manifest.writing_roles), /민감 근거 본문|접수한 서류|확인할 기준/u);

  const writing = (role, extra = {}) => ({ attachment_id: attached.aid, role, ...extra });
  const after = 's0/p0';
  const proposals = () => api(`${route}/proposals`);
  const before = await proposals();
  // [hwpx-cowork] 2026-12-09 계약 바뀜(artifacts/agency-spacing-20261209/BRIEF.md §3): fields 를 생략하면 근거가 일치하는 항목만 적용하고, 갈리거나 모자란
  // 항목(예시끼리 끝 문장부호가 다른 '본문', 근거 문단이 하나인 '한 줄 근거')은 오류 대신 그대로 두고 영수증 notes 로 알린다. fields 로 적은 항목은 예전처럼 WRITING_EVIDENCE.
  for (const role of ['본문', '한 줄 근거']) {
    const ops = [{ op: 'insert', after, paragraphs: [{ text: '같은 호출 새 문단' }, { text: '근거 부족', writing: writing(role) }] }];
    const noted = await m.edit(dest.id, ops, { dryRun: true });
    assert.deepEqual(noted.failed || [], [], JSON.stringify(noted));
    assert.ok((noted.notes || []).some(n => /끝 문장부호 — 일치하는 근거가 부족해 그대로 두었습니다/u.test(n.note ?? n)), JSON.stringify(noted.notes));
    const rejected = await m.edit(dest.id, [{ op: 'insert', after, paragraphs: [{ text: '같은 호출 새 문단' }, { text: '근거 부족', writing: writing(role, { fields: ['terminal_punctuation'] }) }] }]);
    assert.match(rejected.failed[0].error, /WRITING_EVIDENCE/u);
  }
  assert.deepEqual(await proposals(), before);
  const applied = assertSaved(await m.edit(dest.id, [{ op: 'insert', after, paragraphs: [
    { text: '새 제목', writing: writing('제목') },
    { runs: [{ text: '새', char: { bold: true } }, { text: ' 본문입니다' }], writing: writing('본문', { example: 1 }) },
    { text: '다른 예시의 본문', writing: writing('본문', { example: 2 }) },
    { text: '의문을 유지합니까?', writing: writing('본문', { example: 1 }) },
    { text: '공통 공백만', writing: writing('본문', { fields: ['leading_whitespace'] }) },
    { text: '원문 그대로' },
  ] }]));
  const applyAll = async result => {
    const current = await proposals();
    for (const pid of receiptPids(result)) if (current.find(p => p.pid === pid)?.status === 'pending') {
      await api(`${route}/proposals/${pid}/apply`, { method: 'POST', body: {} });
    }
  };
  await applyAll(applied);
  const working = async () => loadDoc(Buffer.from((await api.res(`${route}/file?kind=working`)).data));
  const doc = await working();
  assert.deepEqual(doc.paragraphs({ nested: false }).map(p => p.text).filter(Boolean),
    ['새 제목', '  새 본문입니다.', '  다른 예시의 본문!', '  의문을 유지합니까?', '  공통 공백만', '원문 그대로']);
  const emphasized = doc.paragraphs({ nested: false }).find(p => p.text.includes('새 본문입니다'));
  assert.ok(inspectFormatting(doc, emphasized.ref).runs.some(r => r.char.bold && r.text.includes('새')));
  const note = assertSaved(await m.edit(dest.id, [{ op: 'table', after: 's0/p6', rows: [['구분', '값'], ['신규', '1']],
    notes: '주: 확인 범위', notes_writing: writing('표 주석') }]));
  await applyAll(note);
  assert.ok((await working()).paragraphs().some(p => p.text.includes('주: 확인 범위:')));
});
