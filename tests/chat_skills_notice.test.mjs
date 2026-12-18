// [hwpx-cowork] 2026-12-15 skill 목록이 바뀌면 열린 문서 모두에 { type:'chat', action:'skills' } 를 알린다(사용자 보고 — AI 가 대화에서
// 기관 서식을 배워도 편집기 리본 [기관 서식] 고르기에는 문서를 다시 열어야 보였다). 이름·내용은 싣지 않는다. 쓰임 셈은 알리지 않는다.
// 같은 날 사용자 지시: 일반 기본 제공 skill 은 /개조식 하나만(기관 서식 skill 은 그대로).
// 모의 AI·임시 서버만 쓴다(유료 호출 없음).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc, fixture, watchWs } from './helpers/server.mjs';

test('기본 제공 skill = /개조식 + 기관 서식 셋 · skill 만들기·고치기·지우기마다 skills 알림', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
  const w = watchWs(srv.base, srv.tokens.b, doc.id);   // 남(김검토)의 방에도 간다 — 목록은 각자 다시 읽는다
  try {
    await w.ready;
    const A = srv.api('a');
    const builtins = (await A('/api/chat/skills')).skills.filter((k) => k.scope === 'builtin').map((k) => k.id).sort();
    assert.deepEqual(builtins, ['b:agency-learn', 'b:agency-macro', 'b:agency-relearn', 'b:bullets'].sort());
    const count = () => w.msgs.filter((m) => m.type === 'chat' && m.action === 'skills').length;
    const k = await A('/api/chat/skills', { method: 'POST', body: { name: '내 규칙', instructions: '근거를 붙인다.' } });
    const hit = await w.waitFor((m) => m.type === 'chat' && m.action === 'skills');
    assert.deepEqual(Object.keys(hit).filter((x) => x !== 'at').sort(), ['action', 'type'], '이름·내용은 싣지 않는다(at 은 알림 시각 — hub 가 붙인다)');
    await A(`/api/chat/skills/${k.id}`, { method: 'PUT', body: { description: '고침' } });
    await w.waitFor(() => count() >= 2);
    await A(`/api/chat/skills/${k.id}`, { method: 'DELETE' });
    await w.waitFor(() => count() >= 3);
    await A('/api/chat/skills/b:bullets', { method: 'DELETE' });
    await w.waitFor(() => count() >= 4);
    // 목록을 바꾸지 않는 쓰기(대화에 skill 을 걸어 보내기 — 쓰임 셈)는 알리지 않는다
    const n = count();
    await A('/api/chat/skills/b:bullets/restore', { method: 'POST' });
    await w.waitFor(() => count() >= n + 1);
    const n2 = count();
    await A(`/api/docs/${doc.id}/chat/send`, { method: 'POST', body: { text: '개조식으로', mode: 'edit', skills: ['b:bullets'], route: 'queue' } });
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(count(), n2, '쓰임 셈은 알리지 않는다');
  } finally { w.close(); await srv.stop(); }
});
