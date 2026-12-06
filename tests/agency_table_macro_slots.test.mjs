import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyEdits } from '../engine/doc.js';
import { listFields } from '../engine/fields.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { fixture, startServer, uploadDoc } from './helpers/server.mjs';

test('학습한 표 단추는 예시의 등록 자리만 표시하고 자료 표의 지난 값은 비운다', async t => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AgencyTableSlots' });
  t.after(() => m.close());
  const api = srv.api('a');
  const primary = fs.readFileSync(fixture('field_fill_seed.hwpx'));
  const example = loadDoc(primary);
  example.insertTableAfter(0, 2, { rows: [
    ['누름틀 위치', '기관명 위치', '{{기관명}}'],
    ['이전 날짜', '이전 기관', '이전 숫자'],
    ['지난해 날짜', '지난해 기관', '지난해 숫자'],
  ] });
  example.acceptAll();
  const sec = example.sections[0];
  const fieldParagraph = sec.bodyParas[2];
  const cellParagraph = example.resolve(example.tables()[0].cells[0].refs[0]).p;
  sec.load(applyEdits(sec.xml, [
    { start: fieldParagraph.start, end: fieldParagraph.end, insert: '' },
    { start: cellParagraph.start, end: cellParagraph.end, insert: sec.xml.slice(fieldParagraph.start, fieldParagraph.end) },
  ]));
  const table = example.tables()[0];
  const { id } = await uploadDoc(srv.base, srv.tokens.a, primary);
  const attached = await api('/api/docs/' + id + '/attachments', {
    method: 'POST', body: saveDoc(example), headers: { 'x-file-name': 'example-table.hwpx' },
  });
  const learned = await m.edit(id, [{
    op: 'skill_save', name: '기관 표 매크로', instructions: '등록한 표 머리행을 재사용한다.',
    examples: [attached.aid],
    slots: [
      { name: '원본 날짜', at: 's0/p2#c1' },
      { name: '접수일', at: table.cells[0].refs[0] + '#c1', example: 2 },
      { name: '기관명', at: table.cells[1].refs[0], example: 2 },
    ],
    tables: [
      { name: '고정표', from: table.key, kind: 'fixed', example: 2 },
      { name: '자료표', from: table.key, kind: 'grid', header_rows: 1, example: 2 },
    ],
  }]);
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const route = '/api/chat/skills/' + sid;
  const skill = await api(route);
  for (const [name, expectedBody] of [
    ['고정표', table.cells.slice(3).map(c => c.text)],
    ['자료표', Array(6).fill('')],
  ]) {
    const index = skill.macros.findIndex(b => b.name === name && b.source === 'look');
    assert.ok(index >= 0);
    const res = await api.res(route + '/macros/' + index + '?version=' + skill.version + '&create=1');
    assert.equal(res.status, 200);
    const doc = loadDoc(Buffer.from(res.data));
    const [result] = doc.tables();
    const fields = listFields(doc).filter(f => f.name === '날짜' && f.ref === result.cells[0].refs[0]);
    assert.deepEqual(fields.map(f => f.value), ['', '○○○'], name);
    assert.deepEqual(result.cells.slice(1, 3).map(c => c.text), ['○○○', '{{기관명}}'], name);
    assert.deepEqual(result.cells.slice(3).map(c => c.text), expectedBody, name);
  }
});
