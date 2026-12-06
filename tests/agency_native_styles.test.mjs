import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { editPageLayout } from '../engine/page-layout.js';
import { defineStyle, formatParagraphs, namedStyle, styleDetail } from '../engine/formatting.js';
import { loadDoc, LOGO_A, LOGO_B, makeAgency, saveDoc } from './helpers/agency-fixtures.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';

const number = { type: 'NUMBER', level: 1, start: 3, format: 'HANGUL_SYLLABLE', pattern: '(^1)' };
const stop = { posPt: 82, type: 'RIGHT', leader: 'DOT' };
const sampleRef = 's0/p2';

function sourceStyle(name, picture) {
  const doc = loadDoc(makeAgency('A').bytes);
  const role = defineStyle(doc, { name, format: { paragraph: { heading: number, tabs: { stops: [stop] } } } });
  formatParagraphs(doc, [sampleRef], { styleId: role.id });
  const item = '<opf:item id="style-brush" href="BinData/style-brush.png" media-type="image/png"/>';
  doc.container.setText('Contents/content.hpf', doc.container.getText('Contents/content.hpf').replace('</opf:manifest>', item + '</opf:manifest>'));
  doc.container.setBytes('BinData/style-brush.png', picture);
  const border = doc.header.addItem('borderFills', 'borderFill',
    '<hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="style-brush" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush></hc:fillBrush></hh:borderFill>');
  const para = doc.header.block('paraPr', namedStyle(doc, name).paraPrId);
  doc.header.xml = doc.header.xml.replace(para, () => para.replace(/(<hh:border\b[^>]*\bborderFillIDRef=")[^"]+/, (_match, prefix) => prefix + border));
  return doc;
}

function imageOfStyle(doc, style) {
  const para = doc.header.block('paraPr', style.paraPrId);
  const borderId = /<hh:border\b[^>]*\bborderFillIDRef="([^"]+)"/.exec(para)[1];
  const border = doc.header.block('borderFill', borderId);
  const item = /<hc:img\b[^>]*\bbinaryItemIDRef="([^"]+)"/.exec(border || '');
  return item ? Buffer.from(doc.binaryItem(item[1]).bytes) : null;
}

test('v3 학습으로 저장한 역할은 원본 번호·탭·그림 배경 정의를 새 문서로 옮긴다', async (t) => {
  const server = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => server.stop());
  const client = new Client({ name: 'agency-native-styles', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.base + '/mcp'), {
    requestInit: { headers: { Authorization: 'Bearer ' + server.tokens.a } },
  }));
  t.after(() => client.close());
  const api = server.api('a');
  const rpc = async (name, args) => {
    const res = await client.callTool({ name, arguments: args });
    assert.ok(!res.isError, JSON.stringify(res.content));
    return JSON.parse(res.content[0].text);
  };
  const source = sourceStyle('복합 원본', LOGO_A);
  const { id } = await uploadDoc(server.base, server.tokens.a, saveDoc(source), '원본.hwpx');
  const learned = await rpc('edit', { doc_id: id, ops: [{ op: 'skill_save', name: '그림 문단 서식', instructions: '번호는 서식에서 적용한다.',
    styles: [{ name: '배운 역할', from: sampleRef, peers: false }] }] });
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const archive = await api.res(`/api/chat/skills/${learned.skills[0].skill.id}/export`);
  const target = (await rpc('create_document', { title: '새 본문' })).id;
  const route = `/api/docs/${target}`;
  const attachment = await api(route + '/attachments', { method: 'POST', body: Buffer.from(archive.data), headers: { 'x-file-name': 'style.skill' } });
  const imported = await rpc('edit', { doc_id: target, ops: [{ op: 'styles', import: { attachment_id: attachment.aid, resource: 'agency/example.hwpx' }, apply_now: true }] });
  assert.deepEqual(imported.failed ?? [], [], JSON.stringify(imported));
  const insert = await rpc('edit', { doc_id: target, ops: [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '재현 문단', style: '배운 역할' }] }] });
  assert.deepEqual(insert.failed ?? [], [], JSON.stringify(insert));
  for (const p of (await api(route + '/proposals')).filter(p => p.status === 'pending')) {
    await api(`${route}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
  }
  const copy = loadDoc(Buffer.from((await api.res(route + '/file?kind=working')).data));
  const role = namedStyle(copy, '배운 역할');
  const p = copy.paragraphs({ nested: false }).find(p => p.text === '재현 문단');
  assert.equal(copy.inspectFormatting(p.ref).paraPrId, role.paraPrId);
  const detail = styleDetail(copy, role);
  assert.deepEqual(detail.paragraph.heading, number);
  assert.deepEqual(detail.paragraph.tabs.stops, [stop]);
  assert.deepEqual(imageOfStyle(copy, role), Buffer.from(LOGO_A));
});

test('같은 이름의 그림 배경을 교체할 때 바이트도 갱신하고 뒤 op가 실패하면 함께 복구한다', () => {
  const name = '공유 서식';
  const dest = sourceStyle(name, LOGO_A);
  const src = sourceStyle(name, LOGO_B);
  src.agencyRoleStyles = new Set([name]);
  const options = { agencySkill: true, documentOf: () => src };
  const op = { op: 'styles', import: { attachment_id: 'a1', replace: true } };
  const content = dest.container.getText('Contents/content.hpf');
  const paths = [...dest.container.order];
  const header = dest.header.xml;
  assert.throws(() => editPageLayout(dest, [op, { op: 'styles', update: [{ name: '없는 스타일', char: { sizePt: 10 } }] }], options), { code: 'NO_STYLE' });
  assert.equal(dest.header.xml, header);
  assert.equal(dest.container.getText('Contents/content.hpf'), content);
  assert.deepEqual(dest.container.order, paths);
  assert.deepEqual(imageOfStyle(dest, namedStyle(dest, name)), Buffer.from(LOGO_A));
  editPageLayout(dest, [op], options);
  assert.deepEqual(imageOfStyle(dest, namedStyle(dest, name)), Buffer.from(LOGO_B));
});
