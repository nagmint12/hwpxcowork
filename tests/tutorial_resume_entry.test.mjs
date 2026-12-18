import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareTutorialEntry } from '../web/tutorial-entry.js';
import { startServer } from './helpers/server.mjs';

// 2026-12-18 사용자 지시로 첫 화면이 연습을 강제로 열지 않게 된 뒤에도, 진행 중인 연습의 새로고침 경로는 그대로 연다.
const first = { name: 'a', tutorial: true, tutorialIntroRequired: true };
test('진행 연습·일반 문서의 새로고침 경로를 그대로 두고 서버에 새 연습을 만들지 않는다', async () => {
  for (const route of ['#/doc/owned-practice?legacy=1', '#/doc/other']) {
    const entry = await prepareTutorialEntry(first, route, async () => { throw new Error('부르지 않는다'); });
    assert.equal(entry.route, route);
  }
});

test('복구 후 재접속은 같은 overview 문서·단계를 열고 결과보고서를 새로 만들지 않는다', { timeout: 30000 }, async () => {
  const srv = await startServer();
  try {
    const api = srv.api('a');
    const { docId } = await api('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'overview' } });
    const progress = await api(`/api/tutorial/${docId}/progress`, { method: 'PUT', body: { i: 1, ctx: { currentStepId: 'overview-step' }, revision: 0 } });
    const restored = await api(`/api/tutorial/${docId}/restore`, { method: 'POST', body: { checkpointId: progress.checkpointId, revision: progress.revision, operationId: 'entry-resume-restore' } });
    const me = await api('/api/me'); assert.equal(me.tutorialIntroRequired, true);
    assert.equal(me.tutorialAsk, false, '연습을 해 본 토큰에게는 묻지 않는다');
    assert.deepEqual(await prepareTutorialEntry(me, `#/doc/${docId}`, api), { route: `#/doc/${docId}`, ask: false });
    assert.equal((await api(`/api/tutorial/${docId}/progress`)).i, restored.i);
    assert.deepEqual((await api('/api/tutorial')).sessions.map(s => s.docId), [docId]);
  } finally { await srv.stop(); }
});
