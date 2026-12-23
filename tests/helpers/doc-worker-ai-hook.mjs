// [hwpx-cowork] 2026-12-22 tests/doc_workers.test.mjs 받침 — 작업자 안 서버 AI(뒤에서 돎)가 문서를 읽고 쉬었다가 읽은 주소로 고치는 흉내 + 느린 모두 반영
// 시험용: 서버 AI 를 '읽고 → 4초 생각 → 읽은 주소 뒤에 넣기'로 흉내(외부 호출 없음), 모두 반영은 1.5초 걸리게(큰 문서 흉내)
const T = '../../server/';
const { AiProposer } = await import(new URL(T + 'ai.js', import.meta.url).href); const { Service } = await import(new URL(T + 'service.js', import.meta.url).href);
Service.prototype._serverAiTaskSurface = () => 'v3';
AiProposer.prototype.runV2 = async function (input, { toolContext: c }) {
  await c.call('read', { view: 'text' }); await new Promise((r) => setTimeout(r, 4000));
  const r = await c.call('edit', { ops: [{ op: 'insert', after: 's0/p5', text: 'AI가 넣은 글' }], done: '넣음' });
  console.error('AI-EDIT ' + JSON.stringify(r).slice(0, 1200)); return { finished: { status: 'done', tool: 'edit' }, model: 'm', usage: { input: 1, output: 1 }, execution: 'tool-agent' };
};
const f = Service.prototype.acceptAll;
Service.prototype.acceptAll = function (...a) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500); return f.apply(this, a); };
