import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { defineStyle, formatParagraphs, namedStyle } from '../engine/formatting.js';
import { editPageLayout } from '../engine/page-layout.js';
import { editorEngine } from '../server/toc-engine.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const ROLE = '학습 개요';

function withOutline(doc, name, paragraphRefs, { start, pattern }) {
  const scheme = defineStyle(doc, { name, format: { paragraph: { heading: { type: 'NUMBER', level: 1, start, format: 'DIGIT', pattern } } } });
  const xml = doc.header.block('paraPr', namedStyle(doc, scheme.name).paraPrId);
  const id = /<hh:heading\b[^>]*\bidRef="(\d+)"/.exec(xml)[1];
  for (const section of doc.sections) section.load(section.xml.replace(/(<hp:secPr\b[^>]*\boutlineShapeIDRef=")[^"]+/, (_match, prefix) => prefix + id));
  const role = defineStyle(doc, { name: ROLE, format: { paragraph: { heading: { type: 'OUTLINE', level: 1 } } } });
  formatParagraphs(doc, paragraphRefs, { styleId: role.id });
  return doc;
}

function renderedText(bytes) {
  const engine = editorEngine();
  const hwp = new engine.HwpDocument(new Uint8Array(bytes));
  try {
    return Array.from({ length: hwp.pageCount() }, (_, i) => hwp.renderPageSvg(i))
      .flatMap(svg => [...svg.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text>/g)].map(m => m[1])).join('');
  } finally {
    hwp.free();
  }
}

test('MCP v3에서 배운 개요 번호를 선택 구역에만 옮겨 원본 번호 모양을 그린다', async (t) => {
  const sample = blank();
  sample.insertFinalParagraphsAfter(0, 0, ['예시 본문']);
  const source = saveDoc(withOutline(sample, '예시 번호', ['s0/p1'], { start: 7, pattern: '【^1】' }));
  assert.match(renderedText(source), /【7】/u);

  const draft = blank();
  draft.insertFinalParagraphsAfter(0, 0, ['첫 구역 본문', '둘째 구역 본문']);
  editPageLayout(draft, [{ op: 'split_section', before_ref: 's0/p2' }]);
  const initial = saveDoc(withOutline(draft, '대상 번호', ['s0/p1', 's1/p0'], { start: 2, pattern: '(^1)' }));
  assert.match(renderedText(initial), /\(2\)/u);
  assert.doesNotMatch(renderedText(initial), /【7】/u);

  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const client = new Client({ name: 'agency-outline', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(srv.base + '/mcp'), {
    requestInit: { headers: { Authorization: 'Bearer ' + srv.tokens.a } },
  }));
  t.after(() => client.close());
  const rpc = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, JSON.stringify(r.content));
    return JSON.parse(r.content[0].text);
  };
  const api = srv.api('a');
  const sampleDoc = await uploadDoc(srv.base, srv.tokens.a, source, '예시.hwpx');
  const profile = await rpc('read', { doc_id: sampleDoc.id, view: 'style_profile' });
  assert.equal(profile.sections.items[0].outline_numbering.type, 'document');
  assert.deepEqual(profile.sections.items[0].outline_numbering.levels[0], { level: 1, start: 7, format: 'DIGIT' });
  const saved = await rpc('edit', { doc_id: sampleDoc.id, ops: [{ op: 'skill_save', name: '구역 번호 서식', instructions: '개요 번호를 쓴다.',
    styles: [{ name: '배운 개요', from: 's0/p1', peers: false }] }] });
  assert.deepEqual(saved.failed || [], []);
  const sid = saved.skills[0].skill.id;
  const archive = await api.res(`/api/chat/skills/${sid}/export`);
  const target = await uploadDoc(srv.base, srv.tokens.a, initial, '대상.hwpx');
  const route = `/api/docs/${target.id}`;
  const attachment = await api(route + '/attachments', { method: 'POST', body: Buffer.from(archive.data), headers: { 'x-file-name': 'outline.skill' } });
  const guide = await rpc('read_skill_resource', { doc_id: target.id, attachment_id: attachment.aid, resource: 'SKILL.md' });
  assert.match(guide.text, /outline_from:\{attachment_id:<이 skill 첨부>, resource:'agency\/example\.hwpx', section:0\}/u);
  const result = await rpc('edit', { doc_id: target.id, ops: [{ op: 'section', section: 1, outline_from: {
    attachment_id: attachment.aid, resource: 'agency/example.hwpx', section: 0,
  } }] });
  assert.deepEqual(result.failed || [], [], JSON.stringify(result));
  for (const p of (await api(route + '/proposals')).filter(p => p.status === 'pending')) {
    await api(`${route}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
  }
  const bytes = (await api.res(route + '/file?kind=working')).data;
  const layout = renderedText(bytes).replace(/\s+/gu, '');
  assert.match(layout, /\(2\)첫구역본문/u);
  assert.match(layout, /【7】둘째구역본문/u);
  const applied = await rpc('read', { doc_id: target.id, view: 'style_profile' });
  assert.deepEqual(applied.sections.items.map(s => s.outline_numbering.levels[0].start), [2, 7]);
  const copy = loadDoc(Buffer.from(bytes));
  const sectionOutline = sec => /\boutlineShapeIDRef="(\d+)"/.exec(sec.xml)[1];
  assert.equal(sectionOutline(copy.sections[0]), sectionOutline(draft.sections[0]));
  assert.notEqual(sectionOutline(copy.sections[1]), sectionOutline(copy.sections[0]));
});
