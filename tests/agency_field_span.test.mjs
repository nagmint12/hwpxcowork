import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyEdits } from '../engine/doc.js';
import { agencyFieldSlot, fillAgencyFieldSlots } from '../engine/agency/field-slots.js';
import { formatParagraphs } from '../engine/formatting.js';
import { Section } from '../engine/section.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { fixture, startServer, uploadDoc } from './helpers/server.mjs';

const originalText = ['원본 필드 둘째 문단', '원본 필드 끝 문단', '원본 밖 꼬리 문단'];
const startAddress = 's0/p2#c1';
const markerName = '신청 본문';
const endId = '3';

function fixtureWithSpanningField() {
  const doc = loadDoc(fs.readFileSync(fixture('field_fill_seed.hwpx')));
  doc.insertFinalParagraphsAfter(0, 2, originalText);
  const sec = doc.sections[0];
  const end = Section.fieldCtrls(sec.bodyParas[2]).find(a => a.innerAttrs.get('beginIDRef') === endId);
  const last = sec.bodyParas[4];
  const insertAt = sec.tokens[last.runs.at(-1).closeTok].start;
  sec.load(applyEdits(sec.xml, [
    { start: end.start, end: end.end, insert: '' },
    { pos: insertAt, insert: sec.xml.slice(end.start, end.end) + '<hp:t> 필드 바깥</hp:t>' },
  ]));
  formatParagraphs(doc, ['s0/p2'], { paragraph: { align: 'LEFT' } });
  formatParagraphs(doc, ['s0/p4'], { paragraph: { align: 'RIGHT' } });
  return doc;
}

function fieldEdges(doc) {
  return doc.sections[0].bodyParas.flatMap(p => Section.fieldCtrls(p)
    .filter(a => (a.innerAttrs.get('id') ?? a.innerAttrs.get('beginIDRef')) === endId)
    .map(a => [p.ref, a.pos, a.inner]));
}

test('한 표 칸 안 문단의 누름틀은 줄 수를 바꾸고 이웃 칸 경계는 지킨다', () => {
  const doc = fixtureWithSpanningField();
  doc.insertTableAfter(0, 5, { rows: [['누름틀 위치', '이웃 칸 원문']] });
  doc.acceptAll();
  const sec = doc.sections[0];
  const [left, right] = doc.tables()[0].cells;
  const from = sec.bodyParas[2].start, to = sec.bodyParas[4].end;
  const { p: cell } = doc.resolve(left.refs[0]);
  sec.load(applyEdits(sec.xml, [{ start: from, end: to, insert: '' }, { start: cell.start, end: cell.end, insert: sec.xml.slice(from, to) }]));
  const table = doc.tables()[0];
  const at = table.cells[0].refs[0] + '#c1';
  const field = agencyFieldSlot(doc, at);
  assert.deepEqual(field.paragraphs.map(p => p.ref), table.cells[0].refs);
  const acrossCells = loadDoc(saveDoc(doc));
  const wrong = agencyFieldSlot(acrossCells, at), other = acrossCells.resolve(table.cells[1].refs[0]).p;
  const end = wrong.end;
  const xml = wrong.sec.xml, otherRun = other.runs[0];
  wrong.sec.load(applyEdits(xml, [
    { start: end.start, end: end.end, insert: '' },
    { pos: wrong.sec.tokens[otherRun.openTok].end, insert: xml.slice(end.start, end.end) },
  ]));
  assert.throws(() => agencyFieldSlot(acrossCells, at), { code: 'BAD_SLOT' });

  fillAgencyFieldSlots(doc, [{ ...field, with: '새 첫 줄\n새 둘째 줄' }]);
  assert.equal(agencyFieldSlot(doc, at).field.value, '새 첫 줄\n새 둘째 줄');
  const [afterLeft, afterRight] = doc.tables()[0].cells;
  assert.equal(afterLeft.refs.length, 2);
  assert.equal(doc.text(afterLeft.refs[1]), '새 둘째 줄 필드 바깥');
  assert.equal(afterRight.text, right.text);
});

test('MCP v3는 여러 문단 누름틀을 마스킹하고 한/글처럼 새 문단 수와 범위 경계를 적용한다', async t => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3AgencyFieldSpan' });
  t.after(() => m.close());
  const api = srv.api('a');
  const original = fixtureWithSpanningField();
  const { id } = await uploadDoc(srv.base, srv.tokens.a, saveDoc(original));
  const file = async docId => loadDoc(Buffer.from((await api.res('/api/docs/' + docId + '/file?kind=working')).data));
  const read = await m.read(id, { view: 'style_profile' });
  assert.deepEqual(read.form_fields.items.find(f => f.at === startAddress), {
    at: startAddress, name: '날짜', writable: true, to: 's0/p4',
  });
  const learned = await m.edit(id, [{ op: 'skill_save', name: '여러 문단 누름틀 양식', instructions: '신청인의 새 본문을 입력한다.',
    slots: [{ name: markerName, at: startAddress }, { name: '뒤 표지', at: 's0/p5' }],
  }]);
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const route = '/api/chat/skills/' + sid + '/template';
  const make = async fields => file((await api(route, { method: 'POST', body: fields ? { fields } : {} })).doc.id);
  const sample = await make();
  assert.deepEqual(sample.sections[0].bodyParas.slice(2).map(p => sample.text(p.ref)), [
    '가나다라마바사2 날짜:{{신청 본문}}', '', ' 필드 바깥', '{{뒤 표지}}',
  ]);
  assert.deepEqual(fieldEdges(sample), [['s0/p2', 12, 'hp:fieldBegin'], ['s0/p4', 0, 'hp:fieldEnd']]);
  assert.equal(sample.inspectFormatting('s0/p4').paragraph.align, 'RIGHT');
  assert.ok(originalText.every(text => !sample.sections[0].xml.includes(text)));
  assert.equal((await file(id)).text('s0/p3'), originalText[0]);

  const single = await make({ [markerName]: '한 줄', '뒤 표지': '새 표지' });
  assert.deepEqual(single.sections[0].bodyParas.slice(2).map(p => single.text(p.ref)), ['가나다라마바사2 날짜:한 줄 필드 바깥', '새 표지']);
  assert.deepEqual(fieldEdges(single), [['s0/p2', 12, 'hp:fieldBegin'], ['s0/p2', 15, 'hp:fieldEnd']]);
  const more = await make({ [markerName]: '첫 줄 & 값\r\n둘째\n\n넷째 줄', '뒤 표지': '새 표지' });
  assert.deepEqual(more.sections[0].bodyParas.slice(2).map(p => more.text(p.ref)), [
    '가나다라마바사2 날짜:첫 줄 & 값', '둘째', '', '넷째 줄 필드 바깥', '새 표지',
  ]);
  assert.deepEqual(fieldEdges(more), [['s0/p2', 12, 'hp:fieldBegin'], ['s0/p5', 4, 'hp:fieldEnd']]);
  assert.deepEqual(['s0/p2', 's0/p3', 's0/p4', 's0/p5'].map(ref => more.inspectFormatting(ref).paragraph.align), Array(4).fill('LEFT'));
  assert.equal(more.changes().length, 0);
  const invalid = await api.res(route, { method: 'POST', body: { fields: { [markerName]: '허용', '뒤 표지': '한 줄\n두 줄' } } });
  assert.equal(invalid.status, 400);
  const expanded = await api(route, { method: 'POST', body: { expandParagraphs: true, fields: { [markerName]: '원문\n두 번째', '뒤 표지': '한 줄\n두 줄' } } });
  const mixed = await file(expanded.doc.id);
  assert.deepEqual(mixed.sections[0].bodyParas.slice(2).map(p => mixed.text(p.ref)), [
    '가나다라마바사2 날짜:원문', '두 번째 필드 바깥', '한 줄', '두 줄',
  ]);
  assert.equal(mixed.changes().length, 0);

  const archive = (await api.res('/api/chat/skills/' + sid + '/export')).data;
  const target = await m.call('create_document', { title: '누름틀 문단 경계 검증' });
  const targetRoute = '/api/docs/' + target.id;
  const packed = await api(targetRoute + '/attachments', {
    method: 'POST', body: Buffer.from(archive), headers: { 'x-file-name': 'span.skill' },
  });
  const mf = await m.call('read_skill_resource', { doc_id: target.id, attachment_id: packed.aid, resource: 'agency/manifest.json' });
  assert.equal(JSON.parse(mf.text).analysis.examples[0].conventions.excluded_slot_paragraphs, 4);
  const source = { op: 'insert_document', attachment_id: packed.aid, resource: 'agency/example.hwpx', after: 's0/p0' };
  for (const [from, to] of [['s0/p2', 's0/p2'], ['s0/p3', 's0/p3'], ['s0/p4', 's0/p5']]) {
    const cut = await m.edit(target.id, [{ ...source, from, to }]);
    assert.match(cut.failed[0].error, /FIELD_SCOPE/u);
  }
  assert.deepEqual(await api(targetRoute + '/proposals'), []);
  const inserted = assertSaved(await m.edit(target.id, [{
    ...source, from: 's0/p2', to: 's0/p4', fill: [{ find: '{{신청 본문}}', with: '짧음\n두 줄' }],
  }]));
  const proposals = await api(targetRoute + '/proposals');
  for (const pid of receiptPids(inserted)) if (proposals.find(p => p.pid === pid)?.status === 'pending')
    await api(targetRoute + '/proposals/' + pid + '/apply', { method: 'POST', body: {} });
  const replayed = await file(target.id);
  assert.deepEqual(replayed.sections[0].bodyParas.map(p => replayed.text(p.ref)), ['', '가나다라마바사2 날짜:짧음', '두 줄 필드 바깥']);
  const anchors = replayed.sections[0].bodyParas.flatMap(p => Section.fieldCtrls(p).map(a => ({ ...a, ref: p.ref })));
  const dates = anchors.filter(a => a.inner === 'hp:fieldBegin' && a.innerAttrs.get('type') === 'CLICK_HERE');
  assert.deepEqual(dates.map(start => {
    const end = anchors.find(a => a.inner === 'hp:fieldEnd' && a.innerAttrs.get('beginIDRef') === start.innerAttrs.get('id'));
    return [start.ref, start.pos, end?.ref, end?.pos];
  }), [['s0/p1', 0, 's0/p1', 0], ['s0/p1', 12, 's0/p2', 3]]);
});
