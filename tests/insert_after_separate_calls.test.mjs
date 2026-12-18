// [hwpx-cowork] 2026-12-14 요청 없는 넣기의 자리 형제 — 따로 낸 앞 호출이 이미 반영됐으면 새 넣기는 after 바로 뒤(server/service.js _insertAfterRef)
// 예전에는 같은 작성자의 요청 없는 제안 모두가 형제라, 앞 호출이 s0/p0 뒤에 넣고 반영한 본문의 꼬리 뒤(문서 끝)로 새 표가 밀렸다(기관 서식 예시 만들기).
// 앞 호출의 제안이 아직 대기일 때 낸 넣기와, 한 호출 안의 넣기는 예전처럼 낸 차례대로 놓인다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const lines = async (m, id) => {
  const r = await m.read(id, { view: 'text' });
  const text = typeof r === 'string' ? r : String(r?.text ?? '');
  return text.split('\n').filter((l) => /^\[s0\/p\d+\]|^▦/.test(l)).map((l) => (l.startsWith('▦') ? '표' : l.replace(/^\[s0\/p\d+\]\s*(〔[^〕]*〕\s*)?/, '')));
};

test('요청 없는 넣기: 앞 호출이 반영된 뒤 따로 낸 넣기는 after 바로 뒤, 대기 중이면 낸 차례대로', async () => {
  const server = await startServer({ config: {} });
  const api = server.api('a');
  let m;
  try {
    m = await connectV3(server, 'a', { agent: '자리 시험', session: 'insertAfterCalls' });
    const applyAll = async (id) => {
      for (const p of (await api(`/api/docs/${id}/proposals`)).filter((q) => q.status === 'pending').sort((a, b) => a.pid - b.pid))
        await api(`/api/docs/${id}/proposals/${p.pid}/apply`, { method: 'POST', body: {} });
    };
    const body = [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '본문 하나' }, { text: '본문 둘' }] }];
    const table = [{ op: 'table', after: 's0/p0', rows: [['가', '나'], ['1', '2']] }];

    // ① 앞 호출을 반영한 뒤 따로 낸 표 → p0 바로 뒤(반영된 문서의 주소를 보고 낸 것)
    const a = await api('/api/library/docs', { method: 'POST', body: { title: '반영 뒤', space: 'private' } });
    await m.edit(a.id, body); await applyAll(a.id);
    await m.edit(a.id, table); await applyAll(a.id);
    assert.deepEqual((await lines(m, a.id)).slice(1), ['', '표', '본문 하나', '본문 둘']);

    // ② 앞 호출이 아직 대기일 때 낸 표 → 같은 문서 상태에서 같은 자리를 겨눈 형제라 낸 차례대로(본문 뒤)
    const b = await api('/api/library/docs', { method: 'POST', body: { title: '대기 중', space: 'private' } });
    await m.edit(b.id, body);
    await m.edit(b.id, table); await applyAll(b.id);
    assert.deepEqual((await lines(m, b.id)).slice(1), ['본문 하나', '본문 둘', '', '표']);

    // ③ 한 호출 안의 넣기는 낸 차례대로
    const c = await api('/api/library/docs', { method: 'POST', body: { title: '한 호출', space: 'private' } });
    await m.edit(c.id, [...body, ...table]); await applyAll(c.id);
    assert.deepEqual((await lines(m, c.id)).slice(1), ['본문 하나', '본문 둘', '', '표']);
  } finally {
    try { await m?.close(); } catch { /* 닫힘 */ }
    await server.stop?.();
  }
});
