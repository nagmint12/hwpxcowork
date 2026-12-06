import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { inspectFormatting } from '../engine/formatting.js';
import { combineDateFormats, observeDateSlot, observedDateFormats, renderAgencyDate } from '../engine/agency/date-format.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const fixture = texts => {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, texts);
  return saveDoc(doc);
};

test('날짜 표기는 숫자의 유효성과 한 자리 월·일의 실제 표본을 구별한다', () => {
  assert.deepEqual(observedDateFormats('2026. 01. 31. 9시와 2027. 02. 29. 시험'), ['YYYY. MM. D?.']);
  assert.equal(observeDateSlot('  2026/02/03  '), '  YYYY/MM/DD  ');
  assert.equal(renderAgencyDate('2028-01-04', '  YYYY/MM/DD  '), '  2028/01/04  ');
  assert.equal(observeDateSlot('2026-12-17'), 'YYYY-M?-D?');
  assert.equal(combineDateFormats(['YYYY-M?-D?', 'YYYY-M-DD']), 'YYYY-M-DD');
  assert.equal(combineDateFormats(['YYYY-M-D', 'YYYY-MM-D']), null);
  assert.equal(renderAgencyDate('0001-01-01', 'YYYY-MM-DD'), '0001-01-01');
  assert.throws(() => renderAgencyDate('2028-11-05', 'YYYY. M?.'), { code: 'BAD_DATE' });
});

test('MCP v3와 양식 복제는 명시한 날짜만 배운 자리와 예시의 표기로 채운다', async t => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AgencyDates' });
  t.after(() => m.close());
  const api = srv.api('a');
  const attach = (id, name, bytes) => api(`/api/docs/${id}/attachments`, { method: 'POST', body: Buffer.from(bytes), headers: { 'x-file-name': name } });
  const raw = fixture([
    '등록은 2026. 02. 05. (목)에 시작한다.', '검토는 2026. 11. 12. (목)에 마친다.',
    '2026. 02. 05. (목)', '2026년 3월 4일(수요일)', '2026. 10.', '설명 예시', '2026. 02. 30.',
  ]);
  const alternate = fixture(['2026년 2월 5일(목요일)에 시작한다.', '2026년 3월 4일(수요일)에 마친다.']);
  const source = await uploadDoc(srv.base, srv.tokens.a, raw);
  const sample = await attach(source.id, 'alt.hwpx', alternate);
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '날짜 표기 서식', instructions: '입력된 날짜 값을 사용한다.', examples: [sample.aid],
    slots: [{ name: '작성일', at: 's0/p3', type: 'date' }, { name: '작성일', at: 's0/p4', type: 'date' }, { name: '대상월', at: 's0/p5', type: 'date' }, { name: '설명', at: 's0/p6' }],
    writing_roles: [{ name: '일정', samples: [{ at: ['s0/p1', 's0/p2', 's0/p7'] }, { example: 2, at: ['s0/p1', 's0/p2'] }] }],
  }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const updated = await m.edit(source.id, [{ op: 'skill_update', skill: sid, description: '기존 날짜 자리의 근거 보존' }]);
  assert.deepEqual(updated.failed || [], []);
  const renamed = await m.edit(source.id, [{ op: 'skill_update', skill: sid, slots: [{ name: '기준월', at: 's0/p5', type: 'date' }] }]);
  assert.deepEqual(renamed.failed || [], [], JSON.stringify(renamed));
  const route = `/api/chat/skills/${sid}/template`;
  const fields = { 작성일: { date: '2028-02-29' }, 기준월: { date: '2028-11' }, 설명: '원문 2026-01-01' };
  const fileOf = id => api.res(`/api/docs/${id}/file?kind=working`).then(r => loadDoc(Buffer.from(r.data)));
  const made = await api(route, { method: 'POST', body: { fields } });
  const cloned = await fileOf(made.doc.id);
  assert.deepEqual(['s0/p3', 's0/p4', 's0/p5', 's0/p6'].map(p => cloned.text(p)), ['2028. 02. 29. (화)', '2028년 2월 29일(화요일)', '2028. 11.', '원문 2026-01-01']);
  const literal = await api(route, { method: 'POST', body: { fields: { ...fields, 작성일: '직접 편집한 표기' } } });
  assert.equal((await fileOf(literal.doc.id)).text('s0/p3'), '직접 편집한 표기');
  const before = (await m.call('list_documents', {})).map(row => row.id);
  for (const [bad, code] of [
    [{ ...fields, 작성일: { date: '2027-02-29' } }, 'BAD_DATE'],
    [{ ...fields, 작성일: { date: '2028-02' } }, 'BAD_DATE'],
    [{ ...fields, 기준월: { date: '2028-01' } }, 'AMBIGUOUS_DATE_FORMAT'],
    [{ ...fields, 설명: { date: '2028-02-29' } }, 'BAD_SLOT_FIELDS'],
  ]) {
    const failure = await api.res(route, { method: 'POST', body: { fields: bad } });
    assert.deepEqual([failure.status, failure.data.error], [400, code]);
  }
  assert.deepEqual((await m.call('list_documents', {})).map(row => row.id), before);

  const target = await uploadDoc(srv.base, srv.tokens.a, saveDoc(blank()));
  const archive = (await api.res(`/api/chat/skills/${sid}/export`)).data;
  const aid = (await attach(target.id, 'date.skill', archive)).aid;
  const mf = JSON.parse((await m.call('read_skill_resource', { doc_id: target.id, attachment_id: aid, resource: 'agency/manifest.json' })).text);
  assert.deepEqual(mf.slots.slice(0, 3).map(s => s.date_format), ['YYYY. MM. DD. (ddd)', 'YYYY년 M월 D일(dddd)', 'YYYY. M?.']);
  assert.equal(mf.writing_roles[0].samples[0].dated_paragraphs, 2);
  assert.doesNotMatch(JSON.stringify(mf.slots), /2026|02\. 05/u);
  const write = (example, date = '2028-02-29') => ({ attachment_id: aid, role: '일정', example, dates: [{ find: '{{날짜}}', date }] });
  const targetRoute = `/api/docs/${target.id}`;
  for (const writing of [write(undefined), write(1, '2027-02-29')]) {
    const reject = await m.edit(target.id, [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '{{날짜}}', writing }] }]);
    assert.match(reject.failed[0].error, /WRITING_EVIDENCE|BAD_DATE/u);
  }
  assert.deepEqual(await api(`${targetRoute}/proposals`), []);
  const applied = assertSaved(await m.edit(target.id, [{ op: 'insert', after: 's0/p0', paragraphs: [
    { runs: [{ text: '시작 {{날', char: { bold: true } }, { text: '짜}} 예정이며 기존 2026-01-01 보존' }], writing: write(1) },
    { text: '{{날짜}} 시작', writing: write(2) },
  ] }]));
  const proposals = await api(`${targetRoute}/proposals`);
  for (const pid of receiptPids(applied)) if (proposals.find(p => p.pid === pid)?.status === 'pending') await api(`${targetRoute}/proposals/${pid}/apply`, { method: 'POST', body: {} });
  const result = await fileOf(target.id);
  assert.deepEqual(['s0/p1', 's0/p2'].map(p => result.text(p)), ['시작 2028. 02. 29. (화) 예정이며 기존 2026-01-01 보존', '2028년 2월 29일(화요일) 시작']);
  assert.ok(inspectFormatting(result, 's0/p1').runs.some(r => r.char.bold && r.text.includes('2028. 02. 29. (화)')));
});
