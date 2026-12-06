import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { listCodes } from '../engine/codes.js';
import { listFields } from '../engine/fields.js';
import { deriveMacros } from '../server/agency-macros.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { fixture, startServer, uploadDoc } from './helpers/server.mjs';

test('뼈대는 등록한 입력 자리만 채우고 줄 수가 바뀌어도 기존 표와 조판 부호의 대상을 유지한다', async t => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3SkeletonSlots' });
  t.after(() => m.close());
  const api = srv.api('a');
  const doc = loadDoc(fs.readFileSync(fixture('field_fill_seed.hwpx')));
  doc.insertFinalParagraphsAfter(0, 1, ['{{접수일}}']);
  doc.insertFinalParagraphsAfter(0, 3, ['서식 설명']);
  doc.insertTableAfter(0, 4, { rows: [['자료 제목', '오른쪽 원문']] });
  doc.acceptAll();
  const table = doc.tables()[0];
  assert.equal(table.key, 's0/p5#t0');
  const { id } = await uploadDoc(srv.base, srv.tokens.a, saveDoc(doc));
  const learned = await m.edit(id, [{
    op: 'skill_save', name: '신청 정보와 표', instructions: '누름틀과 표의 등록 자리를 사용한다.',
    slots: [{ name: '접수일', at: 's0/p3#c0' }, { name: '검토일', at: 's0/p3#c1' }, { name: '자료', at: table.cells[0].refs[0] }],
    skeletons: [{ name: '신청 정보', from: 's0/p2', to: 's0/p5', use: '신청서 본문과 표를 만든다.' }],
  }]);
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const update = await m.edit(id, [{ op: 'skill_update', skill: sid, description: '등록 자리의 새 주소를 유지한다.' }]);
  assert.deepEqual(update.failed ?? [], [], JSON.stringify(update));
  const skill = await api('/api/chat/skills/' + sid);
  const archive = (await api.res('/api/chat/skills/' + sid + '/export')).data;
  const target = await m.call('create_document', { title: '신청 정보 재현' });
  const route = '/api/docs/' + target.id;
  const attached = await api(route + '/attachments', { method: 'POST', body: Buffer.from(archive), headers: { 'x-file-name': 'slots.skill' } });

  const first = assertSaved(await m.edit(target.id, [{
    op: 'skeleton', after: 's0/p0', attachment_id: attached.aid, name: '신청 정보',
    fill: [{ find: '{{접수일}}', with: '2027-01-10' }, { find: '{{자료}}', with: '그 해의 자료' }],
  }]));
  const apply = async receipt => {
    const proposals = await api(route + '/proposals');
    for (const pid of receiptPids(receipt)) if (proposals.find(p => p.pid === pid)?.status === 'pending')
      await api(route + '/proposals/' + pid + '/apply', { method: 'POST', body: {} });
    return loadDoc(Buffer.from((await api.res(route + '/file?kind=working')).data));
  };
  const oneLine = await apply(first);
  assert.deepEqual(listFields(oneLine).map(f => f.value), ['2027-01-10', '○○○']);
  assert.equal(oneLine.sections[0].bodyParas.some(p => oneLine.text(p.ref) === '{{접수일}}'), true);
  assert.deepEqual(oneLine.tables()[0].cells.map(c => c.text), ['그 해의 자료', '오른쪽 원문']);
  const resource = await m.call('read_skill_resource', { doc_id: target.id, attachment_id: attached.aid, resource: 'agency/manifest.json' });
  assert.deepEqual(JSON.parse(resource.text).skeletons[0].slots, [
    { name: '접수일', at: 's0/p2#c0' }, { name: '검토일', at: 's0/p2#c1' }, { name: '자료', at: 's0/p4/n0' },
  ]);

  const second = assertSaved(await m.edit(target.id, [{
    op: 'skeleton', after: oneLine.sections[0].bodyParas.at(-1).ref, attachment_id: attached.aid, name: '신청 정보',
    fill: [{ find: '{{접수일}}', with: '첫 줄\n둘째 줄\n셋째 줄' }],
    edits: [{ table: 's0/p4#t0', ops: [{ op: 'insert_rows', row: 0, position: 'below', values: [['새 줄', '대상 표의 오른쪽']] }] }],
    codes: [{ at: 's0/p2', kind: 'bookmark', name: '첫 줄 표지' }, { at: 's0/p3', kind: 'bookmark', name: '설명 문단 표지' }],
  }]));
  const multi = await apply(second);
  const tables = multi.tables();
  assert.deepEqual(tables.map(t => t.rows), [1, 2]);
  assert.deepEqual(tables[1].cells.map(c => c.text), ['○○○', '오른쪽 원문', '새 줄', '대상 표의 오른쪽']);
  const bookmarks = listCodes(multi).filter(c => c.kind === 'bookmark');
  assert.deepEqual(bookmarks.map(c => [c.props.name, multi.text(c.ref)]), [['첫 줄 표지', '첫 줄'], ['설명 문단 표지', '서식 설명']]);

  for (const [kind, source] of [['skeleton', null], ['table', 'skeleton']]) {
    const index = skill.macros.findIndex(b => b.kind === kind && (!source || b.source === source));
    assert.ok(index >= 0);
    const fragment = await api.res('/api/chat/skills/' + sid + '/macros/' + index + '?version=' + skill.version + '&create=1');
    assert.equal(fragment.status, 200);
    const saved = loadDoc(Buffer.from(fragment.data));
    assert.deepEqual(saved.tables()[0].cells.map(c => c.text), ['○○○', '오른쪽 원문']);
    if (kind === 'skeleton') assert.deepEqual(listFields(saved).map(f => f.value), ['○○○', '○○○']);
  }

  const legacy = await JSZip.loadAsync(archive);
  const manifestPath = Object.keys(legacy.files).find(name => name.endsWith('/agency/manifest.json'));
  const root = manifestPath.slice(0, -'agency/manifest.json'.length);
  const data = JSON.parse(await legacy.file(manifestPath).async('string'));
  const oldBindings = data.skeletons[0].slots;
  const storedSkeleton = await legacy.file(root + 'agency/skeletons/' + data.skeletons[0].file).async('uint8array');
  assert.doesNotMatch(loadDoc(storedSkeleton).sections[0].xml, /coworkSkeleton(?:Slot|Ref)/u);
  delete data.skeletons[0].slots;
  legacy.file(manifestPath, JSON.stringify(data));
  const oldBundle = await legacy.generateAsync({ type: 'nodebuffer' });
  assert.deepEqual((await deriveMacros(oldBundle)).entries.find(e => e.kind === 'skeleton').slots, oldBindings);
  const oldAtt = await api(route + '/attachments', { method: 'POST', body: oldBundle, headers: { 'x-file-name': 'old-slots.skill' } });
  const oldResult = await apply(assertSaved(await m.edit(target.id, [{
    op: 'skeleton', after: multi.sections[0].bodyParas.at(-1).ref, attachment_id: oldAtt.aid, name: '신청 정보',
    fill: [{ find: '{{접수일}}', with: '구판 재현' }],
  }])));
  assert.deepEqual(listFields(oldResult).slice(-2).map(f => f.value), ['구판 재현', '○○○']);
  assert.equal(oldResult.sections[0].bodyParas.filter(p => oldResult.text(p.ref) === '{{접수일}}').length, 3);

  const sampleFile = root + 'agency/example.hwpx';
  const different = loadDoc(await legacy.file(sampleFile).async('uint8array'));
  different.insertFinalParagraphsAfter(0, 1, ['다른 문서에 있는 첫 문단']);
  legacy.file(sampleFile, saveDoc(different));
  const mismatched = await legacy.generateAsync({ type: 'nodebuffer' });
  assert.deepEqual((await deriveMacros(mismatched)).entries.find(e => e.kind === 'skeleton').slots, []);
});
