import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadDoc, LOGO_B, makeAgency, saveDoc } from './helpers/agency-fixtures.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { editorEngine } from '../server/toc-engine.js';
import { editPageLayout, getPageLayout } from '../engine/page-layout.js';

async function withExamples(t, primary = makeAgency('A').bytes) {
  const server = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => server.stop());
  const client = new Client({ name: 'agency-profile-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${server.tokens.a}` } },
  }));
  t.after(() => client.close());
  const file = path.join(server.tmpDir, 'report.hwpx');
  fs.writeFileSync(file, primary);
  const { id } = await uploadDoc(server.base, server.tokens.a, file);
  const api = server.api('a');
  const attach = (name, body) => api(`/api/docs/${id}/attachments`, {
    method: 'POST', body, headers: { 'x-file-name': encodeURIComponent(name) },
  });
  return { client, id, attach, api };
}

const textOf = (result) => result.content.map(item => item.text).join('\n');
async function profile({ client, id }, options = {}) {
  return client.callTool({ name: 'read', arguments: { doc_id: id, view: 'style_profile', ...options } });
}
function resultOf(result) {
  assert.equal(result.isError, undefined, textOf(result));
  return JSON.parse(textOf(result));
}

test('v3 서식 분석은 현재 문서와 첨부의 구조·문단 모양·작성 관례를 각자의 주소로 보여 준다', async (t) => {
  const sample = await withExamples(t);
  const secondary = await sample.attach('plan.hwpx', makeAgency('B').bytes);
  const a = resultOf(await profile(sample));
  const b = resultOf(await profile(sample, { id: secondary.aid, at: 's0' }));

  assert.equal(a.sections.items[0].paper.margins.left, 19.999);
  assert.equal(b.sections.items[0].paper.margins.left, 25.001);
  assert.equal(a.sections.items[0].headers, 1);
  assert.equal(b.sections.items[0].headers, 0);
  assert.equal(a.sections.items[0].master_pages, 1);
  assert.equal(b.sections.items[0].page_numbers, 1);
  assert.equal(a.objects.items.find(x => x.value === 'tbl').count, 2);
  assert.equal(a.conventions.literal_start.items.find(x => x.value === '□').count, 3);
  assert.equal(a.conventions.date_patterns.items.find(x => x.value === 'YYYY. M. D.').count, 1);
  assert.equal(a.conventions.automatic_heading.distinct, 0);
  assert.equal(b.conventions.automatic_heading.items.find(x => x.value === 'BULLET').count, 6);
  const bRole = b.paragraph_styles.items.find(x => x.name === 'B 수준1' && x.area === 'body');
  assert.deepEqual([bRole.char.font, bRole.char.sizePt, bRole.heading.char, bRole.count], ['바탕', 16, '■', 2]);
  assert.ok(b.blocks.items.some(x => x.from === bRole.from));
  assert.ok(!JSON.stringify(a).includes('전면 시행'));
});

test('v3 서식 분석은 바이너리 HWP 첨부를 읽고 잘못된 문서와 구역 요청을 거절한다', async (t) => {
  const sample = await withExamples(t);
  const module = editorEngine();
  const binary = new module.HwpDocument(new Uint8Array(makeAgency('B').bytes));
  let legacy;
  try { legacy = Buffer.from(binary.exportHwp()); }
  finally { binary.free(); }
  assert.equal(legacy.subarray(0, 8).toString('hex'), 'd0cf11e0a1b11ae1');
  const secondary = await sample.attach('same-plan.hwp', legacy);
  // [2026-12-11] 확장자만 .hwp 인 파일은 올릴 때 거절한다(server/upload-guard.js — 415). 한/글 5 꼴(OLE)이지만 깨진 HWP 는 받아 두고
  //   (작업자가 바꾸지 못함 — converted:'failed') 서식 분석이 BAD_DOCUMENT 로 거절한다
  await assert.rejects(() => sample.attach('invalid.hwp', Buffer.from('not an HWP file')), /415.*BAD_FILE_TYPE/);
  const invalid = await sample.attach('broken.hwp', Buffer.concat([Buffer.from('d0cf11e0a1b11ae1', 'hex'), Buffer.alloc(4096, 0x41)]));

  const b = resultOf(await profile(sample, { id: secondary.aid }));
  assert.deepEqual(b.source, { attachment_id: secondary.aid, format: 'hwp' });
  assert.equal(b.sections.items[0].paper.margins.left, 25.001);
  assert.match(textOf(await profile(sample, { id: invalid.aid })), /BAD_DOCUMENT/);
  assert.match(textOf(await profile(sample, { at: 's4' })), /NO_SECTION/);
});

test('v3 서식 비교는 예시별 근거와 판정 차이를 보존하고 지정 문단 범위만 읽는다', async (t) => {
  const sample = await withExamples(t);
  const same = loadDoc(makeAgency('A').bytes);
  same.insertFinalParagraphsAfter(0, same.sections[0].bodyParas.length - 1, ['이번 회차에 별지 한 장을 추가한다.']);
  const b = await sample.attach('repeat.hwpx', saveDoc(same));
  const c = await sample.attach('different.hwpx', makeAgency('C').bytes);
  const automatic = await sample.attach('automatic.hwpx', makeAgency('B').bytes);

  const agreement = resultOf(await profile(sample, { comparison_ids: [b.aid] })).comparison;
  const marker = agreement.conventions.literal_start;
  assert.equal(marker.state, 'same_mode');
  assert.deepEqual(marker.samples.map(s => [s.n, s.modes[0].value, s.modes[0].count]), [[1, '○', 4], [2, '○', 4]]);
  assert.ok(marker.samples.every(s => s.modes[0].from === 's0/p3'));
  assert.equal(agreement.sources[1].attachment_id, b.aid);

  const changed = resultOf(await profile(sample, { comparison_ids: [b.aid, c.aid, automatic.aid] })).comparison;
  assert.equal(changed.conventions.literal_start.state, 'different_modes');
  assert.equal(changed.conventions.literal_start.samples[2].modes[0].value, '가.');
  assert.equal(changed.conventions.automatic_heading.state, 'incomplete');

  const slice = resultOf(await profile(sample, { at: 's0/p2..p3' }));
  assert.equal(slice.conventions.body_text_paragraphs, 2);
  assert.deepEqual(slice.conventions.literal_start.items.map(x => [x.value, x.from]), [['□', 's0/p2'], ['○', 's0/p3']]);
  assert.equal(slice.tables.count, 0);
  assert.match(textOf(await profile(sample, { at: 's0/p3..p2' })), /BAD_ARGS/);
});

test('v3 서식 분석은 표 칸과 캡션의 작성 관례를 구분하고 묶음에서 입력 자리를 제외한다', async (t) => {
  const doc = loadDoc(makeAgency('A').bytes);
  const last = doc.sections[0].bodyParas.length - 1;
  doc.insertTableAfter(0, last, {
    rows: [['  2026. 03. 04. 검토!', '  2026. 02. 05. 확인!']], caption: '시험 일정표의 설명?',
  }, { author: '시험' });
  doc.acceptAll();
  const table = doc.tables().at(-1);
  const cells = table.cells.map(c => c.refs[0]);
  const sample = await withExamples(t, saveDoc(doc));
  const groups = value => Object.fromEntries(value.nested_conventions.items.map(row => [row.context, row]));

  const full = resultOf(await profile(sample));
  const fullGroups = groups(full);
  assert.equal(fullGroups.header.paragraphs, 1);
  assert.equal(fullGroups.footer.paragraphs, 1);
  assert.equal(fullGroups.table_cell.at.length, 6);
  assert.ok(fullGroups.table_cell.paragraphs > fullGroups.table_cell.at.length);
  assert.equal(full.conventions.date_formats.observations, 1);
  const paragraphs = resultOf(await profile(sample, { at: table.ref }));
  const scoped = groups(paragraphs);
  assert.deepEqual(Object.keys(scoped).sort(), ['table_caption', 'table_cell']);
  assert.deepEqual(scoped.table_cell.at, cells);
  assert.equal(scoped.table_cell.dated_paragraphs, 2);
  assert.deepEqual(scoped.table_cell.conventions.date_formats.items, [{ value: 'YYYY. MM. DD.', count: 2, from: cells[0] }]);
  assert.deepEqual(scoped.table_cell.conventions.terminal_punctuation.items, [{ value: '!', count: 2, from: cells[0] }]);
  assert.deepEqual(scoped.table_caption.conventions.terminal_punctuation.items, [{ value: '?', count: 1, from: table.caption.ref }]);
  assert.equal(paragraphs.conventions.terminal_punctuation.observations, 0);
  assert.doesNotMatch(JSON.stringify(paragraphs), /시험 일정표의 설명|2026\. 03\. 04/u);

  const rpc = (name, args) => sample.client.callTool({ name, arguments: args }).then(resultOf);
  const learned = await rpc('edit', { doc_id: sample.id, ops: [{
    op: 'skill_save', name: '중첩 문단 관례', instructions: '표 칸과 표 설명을 구분한다.',
    slots: [{ name: '변동 일정', at: cells[0] }],
  }] });
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const archive = await sample.api.res('/api/chat/skills/' + sid + '/export');
  const attachment = await sample.attach('nested-profile.skill', Buffer.from(archive.data));
  const manifest = JSON.parse((await rpc('read_skill_resource', {
    doc_id: sample.id, attachment_id: attachment.aid, resource: 'agency/manifest.json',
  })).text);
  const analyzed = groups(manifest.analysis.examples[0]).table_cell;
  assert.equal(analyzed.excluded_slot_paragraphs, 1);
  assert.equal(analyzed.dated_paragraphs, 1);
  assert.deepEqual(analyzed.conventions.date_formats.items, [{ value: 'YYYY. MM. DD.', count: 1, from: cells[1] }]);
  assert.doesNotMatch(JSON.stringify(manifest.analysis), /변동 일정|2026\. 02\. 05/u);
});

test('서로 다른 세 예시에서 배운 스타일·표·그림을 새 문서에서 재현한다', async (t) => {
  const { id, client, api, attach } = await withExamples(t);
  const bDoc = loadDoc(makeAgency('B').bytes);
  const cBytes = makeAgency('C').bytes;
  const cDoc = loadDoc(cBytes);
  bDoc.header.xml = bDoc.header.xml.replace(/(<hh:style\s[^>]*?\bname=")바탕글(?=")/u, '$1사용자 본문');
  const bRole = bDoc.paragraphs({ nested: false }).find(p => p.text === '사업 개요').ref;
  bDoc.insertPictureAfter(0, bDoc.sections[0].bodyParas.length - 1, { data: LOGO_B, widthMm: 25 });
  const bImage = bDoc.figures().at(-1);
  const cTable = cDoc.tables().find(p => p.cols === 4);
  const b = await attach('plan.hwpx', saveDoc(bDoc));
  const c = await attach('appendix.hwpx', cBytes);
  const rpc = (name, args) => client.callTool({ name, arguments: args }).then(resultOf);
  const learned = await rpc('edit', { doc_id: id, ops: [{
    op: 'skill_save', name: '여러 예시 서식', instructions: '새 글에는 볼 수 있는 항목만 사용합니다.',
    examples: [b.aid, c.aid],
    styles: [{ name: '보고 항목', from: 's0/p2' }, { name: '계획 항목', example: 2, from: bRole }],
    tables: [{ name: '네 열 붙임', example: 3, from: cTable.key }],
    images: [{ name: '계획 로고', example: 2, from: bImage.ref }],
  }] });
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const skill = learned.skills[0].skill;
  const info = await api(`/api/chat/skills/${skill.id}/agency`);
  assert.deepEqual(info.styles.map(s => [s.name, s.example, s.sizePt]), [['보고 항목', 1, 15], ['계획 항목', 2, 16]]);
  assert.deepEqual([info.tables[0].from, info.tables[0].example, info.images[0].example], [cTable.key, 3, 2]);
  const unrelated = await rpc('edit', { doc_id: id, ops: [{ op: 'skill_update', skill: skill.id, examples: [c.aid, b.aid] }] });
  assert.match(JSON.stringify(unrelated.failed), /예시 2가 바뀝니다.*styles/);
  const revised = await rpc('edit', { doc_id: id, ops: [{ op: 'skill_update', skill: skill.id, description: '설명 갱신' }] });
  assert.equal(revised.skills[0].skill.version, 2);
  const macro = (await api('/api/chat/skills')).skills.find(k => k.id === skill.id).macros.findIndex(m => m.name === '네 열 붙임');
  const macroResult = await api.res(`/api/chat/skills/${skill.id}/macros/${macro}?version=2&create=1`);
  assert.equal(macroResult.status, 200, JSON.stringify(macroResult.data));
  const macroDoc = loadDoc(Buffer.from(macroResult.data));
  assert.equal(macroDoc.tables()[0].cols, 4);

  const target = (await rpc('create_document', { title: '서식 재현 결과' })).id;
  const archive = await api.res(`/api/chat/skills/${skill.id}/export`);
  const pasted = await api(`/api/docs/${target}/attachments`, {
    method: 'POST', body: Buffer.from(archive.data), headers: { 'x-file-name': 'examples.skill' },
  });
  const observations = await rpc('read_skill_resource', { doc_id: target, attachment_id: pasted.aid, resource: 'agency/manifest.json' });
  const analysis = JSON.parse(observations.text).analysis;
  const evidence = analysis.examples;
  assert.deepEqual(evidence.map(x => x.n), [1, 2, 3]);
  assert.equal(evidence[1].conventions.automatic_heading.items[0].count, 6);
  assert.equal(evidence[2].tables.items.find(x => x.from === cTable.key).cols, 4);
  assert.deepEqual(evidence[2].conventions.literal_start.items.filter(x => /^1[.)]$/.test(x.value)).map(x => [x.value, x.count]), [['1.', 2], ['1)', 2]]);
  assert.equal(analysis.comparison.conventions.literal_start.state, 'different_modes');
  const resource = (n) => ({ attachment_id: pasted.aid, resource: n === 1 ? 'agency/example.hwpx' : 'agency/example-2.hwpx' });
  const imported = await rpc('edit', { doc_id: target, ops: [1, 2].map(n => ({ op: 'styles', import: resource(n), apply_now: true })) });
  assert.deepEqual(imported.failed ?? [], [], JSON.stringify(imported));
  const creation = await rpc('edit', { doc_id: target, ops: [
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: '다음 계획', style: '계획 항목' }] },
    { op: 'table', after: 's0/p0', rows: [['구분', '현행', '개선', '비고'], ['신규', 'A', 'B', '확인']], look: { attachment_id: pasted.aid, name: '네 열 붙임' } },
    { op: 'figure', after: 's0/p0', attachment_id: pasted.aid, image: '계획 로고' },
  ] });
  assert.deepEqual(creation.failed ?? [], [], JSON.stringify(creation));
  for (const p of (await api(`/api/docs/${target}/proposals`)).filter(p => p.status === 'pending')) {
    await api(`/api/docs/${target}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
  }
  const rendered = loadDoc(Buffer.from((await api.res(`/api/docs/${target}/file?kind=working`)).data));
  const para = rendered.paragraphs({ nested: false }).find(p => p.text === '다음 계획');
  const format = rendered.inspectFormatting(para.ref);
  assert.deepEqual([format.runs[0].char.font, format.runs[0].char.sizePt], ['바탕', 16]);
  const reproduced = resultOf(await profile({ client, id: target }));
  assert.equal(reproduced.paragraph_styles.items.find(x => x.from === para.ref).heading.char, '■');
  assert.equal(rendered.tables()[0].cols, 4);
  assert.equal(rendered.figures().length, 1);
  assert.ok(Buffer.from(rendered.binaryItem(rendered.figures()[0].binId).bytes).equals(Buffer.from(bDoc.binaryItem(bImage.binId).bytes)));
});

test('고정 서식 전체 복제에서 지정한 본문·표 칸 값만 바꾸고 조판과 그림을 유지한다', async (t) => {
  const original = loadDoc(makeAgency('A').bytes);
  const title = original.tables()[0].cells.find(c => c.col === 1).refs[0];
  const last = original.sections[0].bodyParas.length - 1;
  original.insertFinalParagraphsAfter(0, last, ['{{제목}}']);
  const { id, client, api } = await withExamples(t, saveDoc(original));
  const rpc = (name, args) => client.callTool({ name, arguments: args }).then(resultOf);
  const learned = await rpc('edit', { doc_id: id, ops: [{
    op: 'skill_save', name: '고정 양식', instructions: '제목에 이번 회차 내용을 쓴다.',
    slots: [{ name: '제목', at: title }, { name: '제목', at: 's0/p2' }],
  }] });
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const route = `/api/chat/skills/${learned.skills[0].skill.id}/template`;
  const listed = (await rpc('list_documents', {})).documents;
  const invalid = await api.res(route, { method: 'POST', body: { example: 1, fields: { 미등록: '잘못된 자리' } } });
  assert.deepEqual([invalid.status, invalid.data.error], [400, 'BAD_SLOT_FIELDS']);
  assert.deepEqual((await rpc('list_documents', {})).documents.map(x => x.id), listed.map(x => x.id));

  const nextTitle = '새 제목 & <붙임>';
  const made = await api(route, { method: 'POST', body: { example: 1, fields: { 제목: nextTitle } } });
  const bytes = (await api.res(`/api/docs/${made.doc.id}/file?kind=working`)).data;
  const copy = loadDoc(Buffer.from(bytes));
  assert.deepEqual([copy.text(title), copy.text('s0/p2'), copy.paragraphs({ nested: false }).at(-1).text], [nextTitle, nextTitle, '{{제목}}']);
  assert.equal(copy.inspectFormatting(title).runs[0].char.sizePt, 20);
  assert.deepEqual(copy.tables().map(x => [x.rows, x.cols]), original.tables().map(x => [x.rows, x.cols]));
  assert.deepEqual(getPageLayout(copy).sections.map(({ paper, page_numbers, headers, footers, master_pages }) => ({ paper, page_numbers, headers, footers, master_pages })),
    getPageLayout(original).sections.map(({ paper, page_numbers, headers, footers, master_pages }) => ({ paper, page_numbers, headers, footers, master_pages })));
  const images = (doc) => doc.figures().map(f => Buffer.from(doc.binaryItem(f.binId).bytes));
  assert.deepEqual(images(copy), images(original));
});

test('예시별로 같은 문단 주소에 다른 자리를 등록하고 보조 예시의 여러 구역을 채운다', async (t) => {
  const sample = await withExamples(t);
  const { id, client, api } = sample;
  const original = loadDoc(makeAgency('A').bytes);
  editPageLayout(original, [{ op: 'split_section', before_ref: 's0/p7' },
    { op: 'paper', section: 1, width_mm: 297, height_mm: 210, orientation: 'landscape', margins: { left: 25 } }]);
  const auxiliary = await sample.attach('mixed-orientation.hwpx', saveDoc(original));
  const other = await sample.attach('another-layout.hwpx', makeAgency('C').bytes);
  const scope = resultOf(await profile(sample, { id: auxiliary.aid, at: 's0/p2..s1/p1' }));
  assert.deepEqual(scope.sections.items.map(s => s.section), [0, 1]);
  const rpc = (name, args) => client.callTool({ name, arguments: args }).then(resultOf);
  const learned = await rpc('edit', { doc_id: id, ops: [{
    op: 'skill_save', name: '접수 양식', instructions: '접수번호를 각 구역에 적는다.', examples: [auxiliary.aid],
    slots: [{ name: '제목', at: 's0/p2' }, { name: '접수번호', example: 2, at: 's0/p2' }, { name: '접수번호', example: 2, at: 's1/p1' }],
  }] });
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const skill = learned.skills[0].skill.id;
  const refreshed = await rpc('edit', { doc_id: id, ops: [{ op: 'skill_update', skill, examples: [auxiliary.aid], description: '예시 유지' }] });
  assert.equal(refreshed.skills[0].skill.version, 2);
  const moved = await rpc('edit', { doc_id: id, ops: [{ op: 'skill_update', skill, examples: [other.aid] }] });
  assert.match(JSON.stringify(moved.failed), /예시 2가 바뀝니다.*slots/);

  const route = `/api/chat/skills/${skill}/template`;
  const wrong = await api.res(route, { method: 'POST', body: { example: 2, fields: { 제목: '다른 예시의 입력' } } });
  assert.equal(wrong.data.error, 'BAD_SLOT_FIELDS');
  const made = await api(route, { method: 'POST', body: { example: 2, fields: { 접수번호: '2026-접수-002' } } });
  const copy = loadDoc(Buffer.from((await api.res(`/api/docs/${made.doc.id}/file?kind=working`)).data));
  assert.deepEqual([copy.text('s0/p2'), copy.text('s1/p1')], ['2026-접수-002', '2026-접수-002']);
  const originalPapers = getPageLayout(original).sections.map(s => s.paper);
  assert.deepEqual(originalPapers.map(s => s.orientation), ['portrait', 'landscape']);
  assert.deepEqual(getPageLayout(copy).sections.map(s => s.paper), originalPapers);
  assert.deepEqual(copy.tables().map(s => s.key), original.tables().map(s => s.key));

  const archived = await api.res(`/api/chat/skills/${skill}/export`);
  const exported = await sample.attach('form-evidence.skill', Buffer.from(archived.data));
  const manifest = await rpc('read_skill_resource', { doc_id: id, attachment_id: exported.aid, resource: 'agency/manifest.json' });
  const conventions = JSON.parse(manifest.text).analysis.examples[1].conventions;
  assert.equal(conventions.excluded_slot_paragraphs, 2);
  assert.equal(conventions.literal_start.items.some(x => x.value === '{'), false);

  const rebound = await rpc('edit', { doc_id: id, ops: [{
    op: 'skill_update', skill, examples: [other.aid], slots: [{ name: '검토명', example: 2, at: 's0/p1' }],
  }] });
  assert.equal(rebound.skills[0].skill.version, 3);
  const replaced = await api.res(route, { method: 'POST', body: { example: 2, fields: { 검토명: '새 검토명' } } });
  assert.equal(replaced.status, 200, JSON.stringify(replaced.data));
});
