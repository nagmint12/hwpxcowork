// 목적: AI 의 문서 찾기(MCP list_documents)가 전체 목록을 보내지 않는지 지킨다(2026-12-28 사용자 지시 '절대 전체 목록을 보내는 일은 없어야 한다').
//   10-22 부터 웹 문서함의 목록을 개수 제한 없이 그대로 보내 문서 835건에 713,722자가 됐다. 이제 몇 건이 있든 20건·네 칸까지, 더 받는 인자는 없다.
// 실행: node scripts/test-run.mjs tests/find_documents.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { FIND_DOCS_MAX } from '../server/service.js';

const FIELDS = ['id', 'title', 'updatedAt', 'canEdit'];

test('문서 찾기: 몇 건이 있든 20건·네 칸까지, 제목으로 찾고, 볼 수 없는 문서는 세지도 않는다', { timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'off' }); const open = [];
  try {
    const bytes = fixture('tool_memo_tracked.hwpx'); const names = [];
    for (let i = 1; i <= 27; i++) names.push(`2027년 업무 계획 ${String(i).padStart(2, '0')}차.hwpx`);
    names.push('산업기술 공고문.hwpx', 'Budget Plan 2027.hwpx', '업무계획.hwpx');
    const ids = {}; for (const n of names) ids[n] = (await uploadDoc(srv.base, srv.tokens.a, bytes, n)).id;
    // 남의 개인 문서 하나 — a 에게는 없는 것과 같다
    const secret = await srv.api('b')('/api/library/docs', { method: 'POST', body: { title: '업무계획 비공개', space: 'private' } });
    const m = await connectV3(srv, 'a', {}); open.push(m);

    const tool = (await m.tools()).find((t) => t.name === 'list_documents');
    assert.deepEqual(Object.keys(tool.inputSchema.properties), ['query'], '개수·쪽 넘김처럼 더 받는 인자를 두지 않는다');

    const all = await m.call('list_documents', {});
    assert.equal(FIND_DOCS_MAX, 20); assert.equal(all.documents.length, 20); assert.equal(all.total, names.length, '남의 개인 문서는 세지 않는다');
    for (const d of all.documents) assert.deepEqual(Object.keys(d), FIELDS);
    assert.ok(JSON.stringify(all).length < 4000, `${JSON.stringify(all).length}자`);
    assert.match(all.note, /최근 고친 20건만 보였다/); assert.equal(all.documents[0].title, '업무계획', '가장 최근에 고친 것부터');
    const times = all.documents.map((d) => Date.parse(d.updatedAt)); assert.deepEqual(times, [...times].sort((a, b) => b - a));

    // 찾아도 20건까지 — 28건이 맞는다. 띄어쓰기는 가리지 않는다('업무계획' ↔ '업무 계획'), 제목이 꼭 같은 것이 맨 앞
    const many = await m.call('list_documents', { query: '업무계획' });
    assert.equal(many.total, 28); assert.equal(many.documents.length, 20); assert.equal(many.documents[0].title, '업무계획'); assert.match(many.note, /낱말을 더 넣어/);
    const one = await m.call('list_documents', { query: '07차 업무 계획' });
    assert.deepEqual([one.total, one.documents[0].id, one.note], [1, ids['2027년 업무 계획 07차.hwpx'], undefined]);
    assert.equal((await m.call('list_documents', { query: 'budget PLAN' })).documents[0].id, ids['Budget Plan 2027.hwpx'], '대소문자를 가리지 않는다');
    const none = await m.call('list_documents', { query: '비공개' });
    assert.deepEqual([none.total, none.documents], [0, []]); assert.match(none.note, /모두 든 문서가 없다\(볼 수 있는 문서 30건\)/); assert.ok(!JSON.stringify(none).includes(secret.id || secret.doc?.id));

    // 개수를 늘리려는 인자는 듣지 않는다
    for (const more of [{ limit: 1000 }, { max: 500 }, { cursor: '20' }, { all: true }]) {
      const r = await m.client?.callTool?.({ name: 'list_documents', arguments: more }) ?? null;
      if (r) assert.ok(r.isError || JSON.parse(r.content[0].text).documents.length <= 20, JSON.stringify(more));
    }
    // 수정 권한은 부른 사람 기준
    const v = await connectV3(srv, 'b', {}); open.push(v); assert.equal(typeof (await v.call('list_documents', { query: '공고문' })).documents[0].canEdit, 'boolean');
    // 웹 문서함의 목록은 그대로 전체(사람이 화면에서 본다)
    assert.equal((await srv.api('a')('/api/docs')).length, names.length);
  } finally { for (const m of open) await m.close(); await srv.stop(); }
});

test('제목이 아주 긴 파일(올린 이름에는 100자 한도가 없다)이어도 응답은 커지지 않는다 — 자른 뒤쪽 낱말로도 찾는다', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' }); let m;
  try {
    const bytes = fixture('tool_memo_tracked.hwpx'); const long = (i) => `${String(i).padStart(2, '0')} ${'긴제목😀'.repeat(200)} 끝말${i}.hwpx`;
    const ids = []; for (let i = 0; i < 22; i++) ids.push((await uploadDoc(srv.base, srv.tokens.a, bytes, long(i))).id);
    m = await connectV3(srv, 'a', {}); const all = await m.call('list_documents', {});
    assert.equal(all.total, 22); assert.equal(all.documents.length, 20); assert.ok(JSON.stringify(all).length < 6500, `${JSON.stringify(all).length}자`);
    for (const d of all.documents) { assert.equal([...d.title].length, 121); assert.ok(d.title.endsWith('…') && d.title.isWellFormed(), '그림 글자 가운데서 자르지 않는다'); }
    const one = await m.call('list_documents', { query: '끝말7' }); assert.deepEqual([one.total, one.documents[0].id], [1, ids[7]], '찾기는 온전한 제목으로');
  } finally { await m?.close(); await srv.stop(); }
});

test('서버 안내는 이름이 가장 길어도(40자) 한도 안 — 찾는 법은 도구 설명에 둔다', async () => {
  const { taskInstructions } = await import('../server/mcp2.js'); const { MAX_SERVER_INSTRUCTIONS } = await import('../server/mcp.js');
  const text = taskInstructions('가'.repeat(40), { toolset: 'all' }); assert.ok(text.length <= MAX_SERVER_INSTRUCTIONS, `${text.length}자`); assert.match(text, /list_documents 로 문서를 찾아 read → edit/);
});
