import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { loadDoc, makeAgency, saveDoc } from './helpers/agency-fixtures.mjs';

test('v3 부분 재현은 등록 주소의 자리만 채우고 동일한 원문 표기는 보존한다', async (t) => {
  const server = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => server.stop());
  const client = new Client({ name: 'agency-excerpt-slots', version: '1' });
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

  const original = loadDoc(makeAgency('A').bytes);
  original.insertFinalParagraphsAfter(0, 0, ['{{제목}}', '{{유지}}']);
  const titleTable = original.tables()[0];
  const title = titleTable.cells.find(c => c.col === 1).refs[0];
  const header = original.paragraphs().find(p => p.container === 'hp:header');
  assert.ok(header?.ref.startsWith('s0/p0/'));
  const { id } = await uploadDoc(server.base, server.tokens.a, saveDoc(original), '예시.hwpx');
  const learned = await rpc('edit', { doc_id: id, ops: [{ op: 'skill_save', name: '일부 붙이기', instructions: '책임 칸을 사용한다.',
    slots: [{ name: '제목', at: title }, { name: '제목', at: header.ref }, { name: '날짜', at: 's0/p4' }] }] });
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const skill = learned.skills[0].skill.id;
  const archive = await api.res(`/api/chat/skills/${skill}/export`);
  const target = (await rpc('create_document', { title: '일부 재현' })).id;
  const targetRoute = `/api/docs/${target}`;
  const attachment = await api(targetRoute + '/attachments', {
    method: 'POST', body: Buffer.from(archive.data), headers: { 'x-file-name': 'excerpt.skill' },
  });
  const inserted = await rpc('edit', { doc_id: target, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: attachment.aid,
    resource: 'agency/example.hwpx', from: 's0/p0', to: 's0/p4', fill: [{ find: '{{제목}}', with: '새 표 제목' }] }] });
  assert.deepEqual(inserted.failed ?? [], [], JSON.stringify(inserted));
  for (const p of (await api(targetRoute + '/proposals')).filter(p => p.status === 'pending')) {
    await api(`${targetRoute}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
  }
  const rendered = loadDoc(Buffer.from((await api.res(targetRoute + '/file?kind=working')).data));
  assert.equal(rendered.tables()[0].cells.find(c => c.col === 1).text, '새 표 제목');
  const body = rendered.paragraphs({ nested: false }).map(p => p.text).filter(s => s.trim());
  assert.deepEqual(body, ['{{제목}}', '{{유지}}', '○○○']);
  // [hwpx-cowork] 2026-12-19 L1 — 기대값 바꿈: 범위 안의 부호는 제자리에 그대로 옮긴다(범위가 구역 첫 문단 s0/p0 에서 시작해도 그 문단의 머리말·꼬리말). 예전에는 구역 첫 문단의
  // 쪽 설정 부호만 걷어(둘째 문단부터 시작한 범위의 머리말은 옮기면서) 이 시험이 '머리말 없음'을 보았다. 지금은 예시와 같은 하나 — 겹치지 않는다
  assert.equal(rendered.paragraphs().filter(p => p.container === 'hp:header').length, original.paragraphs().filter(p => p.container === 'hp:header').length);
});
