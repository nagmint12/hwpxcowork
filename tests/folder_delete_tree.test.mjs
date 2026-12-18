// 폴더 안까지 지우기(2026-12-18 사용자 지시): 비어 있지 않은 폴더는 보통 지우기가 409 NOT_EMPTY(화면이 한 번 더 묻는다),
// ?recursive=1 이면 안의 문서·하위 폴더까지 지운다. 지울 권한이 하나라도 없으면 아무것도 지우지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server.mjs';

test('비어 있지 않은 폴더: NOT_EMPTY → recursive 로 안까지 지움', async () => {
  const srv = await startServer();
  try {
    const A = srv.api('admin'); const E = srv.api('a');
    const top = await A('/api/folders', { method: 'POST', body: { name: '지울 폴더', space: 'public' } });
    const sub = await A('/api/folders', { method: 'POST', body: { name: '하위', parentId: top.id } });
    const d1 = await A('/api/library/docs', { method: 'POST', body: { title: '바깥 문서', folderId: top.id } });
    const d2 = await A('/api/library/docs', { method: 'POST', body: { title: '안쪽 문서', folderId: sub.id } });
    const keep = await A('/api/library/docs', { method: 'POST', body: { title: '남길 문서' } });

    // 보통 지우기 = 409 NOT_EMPTY(안에 무엇이 있는지 알림)
    const r1 = await A.res(`/api/folders/${top.id}`, { method: 'DELETE' });
    assert.equal(r1.status, 409); assert.equal(r1.data.error, 'NOT_EMPTY');
    assert.match(r1.data.message, /문서 1개/); assert.match(r1.data.message, /폴더 1개/);

    // 관리 권한 없는 편집자는 안까지 지우기도 못한다 — 아무것도 지우지 않음
    const r2 = await E.res(`/api/folders/${top.id}?recursive=1`, { method: 'DELETE' });
    assert.equal(r2.status, 403);
    assert.equal((await A.res(`/api/docs/${d1.id}`)).status, 200);
    assert.equal((await A.res(`/api/docs/${d2.id}`)).status, 200);

    // 안까지 지우기
    const r3 = await A(`/api/folders/${top.id}?recursive=1`, { method: 'DELETE' });
    assert.deepEqual(r3, { ok: true, docs: 2, folders: 2 });
    assert.equal((await A.res(`/api/docs/${d1.id}`)).status, 404);
    assert.equal((await A.res(`/api/docs/${d2.id}`)).status, 404);
    assert.equal((await A.res(`/api/docs/${keep.id}`)).status, 200);
    const lib = await A('/api/library');
    const ids = JSON.stringify(lib);
    assert.ok(!ids.includes(top.id) && !ids.includes(sub.id), '폴더 둘 다 목록에서 빠짐');

    // 빈 폴더는 예전처럼 바로 지워진다
    const empty = await A('/api/folders', { method: 'POST', body: { name: '빈 폴더', space: 'public' } });
    assert.deepEqual(await A(`/api/folders/${empty.id}`, { method: 'DELETE' }), { ok: true });
  } finally { await srv.stop(); }
});
