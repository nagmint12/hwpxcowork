// 2026-12-18 사용자 지시: 튜토리얼을 한 번도 해 보지 않은 사용자(토큰별)에게 첫 화면에서 '튜토리얼을 해 보시겠어요?'를 묻는다.
// 서버 /api/me 의 tutorialAsk(해 봤다 = 이 토큰의 완료 기록 또는 연습 문서) + 화면의 기억(나중에 = 이 탭, 다시 묻지 않기 = 이 브라우저).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server.mjs';
import { shouldAskTutorial, rememberTutorialAnswer, TUTORIAL_ASK_KEY } from '../web/tutorial-entry.js';

function memoryStorage() {
  const map = new Map();
  return { getItem: k => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), map };
}

test('서버: 한 번도 해 보지 않은 토큰만 tutorialAsk — 연습을 시작·완료하면 끝, 토큰마다 따로', { timeout: 60000 }, async () => {
  const srv = await startServer({ users: [{ name: '관리자', role: 'admin' }, { name: '같은이름' }, { name: '같은이름' }] });
  try {
    const A = srv.api('a'); const B = srv.api('b');
    assert.equal((await A('/api/me')).tutorialAsk, true);
    assert.equal((await B('/api/me')).tutorialAsk, true);
    await A('/api/tutorial/visit', { method: 'POST', body: {} });
    assert.equal((await A('/api/me')).tutorialAsk, true, '메뉴를 열어 보기만 한 것은 해 본 것이 아니다');
    const { docId } = await A('/api/tutorial/start', { method: 'POST', body: { tutorialId: 'overview' } });
    assert.equal((await A('/api/me')).tutorialAsk, false, '연습 문서가 생기면 묻지 않는다');
    assert.equal((await B('/api/me')).tutorialAsk, true, '이름이 같아도 다른 토큰은 따로');
    await A(`/api/tutorial/${docId}/complete`, { method: 'POST', body: {} });
    await A(`/api/docs/${docId}`, { method: 'DELETE' }).catch(() => {});
    await srv.restart();
    assert.equal((await srv.api('a')('/api/me')).tutorialAsk, false, '완료 기록은 문서를 지워도 남는다');
    assert.equal((await srv.api('b')('/api/me')).tutorialAsk, true);
  } finally { await srv.stop(); }
});

test('서버: askOnLogin:false 면 묻지 않는다, 튜토리얼을 못 쓰는 계정에는 칸이 없다', { timeout: 60000 }, async () => {
  const srv = await startServer({ config: { tutorial: { askOnLogin: false } } });
  try { assert.equal((await srv.api('a')('/api/me')).tutorialAsk, false); } finally { await srv.stop(); }
  const off = await startServer({ config: { tutorial: { everyone: false, users: ['아무도아님'] } } });
  try { assert.equal('tutorialAsk' in (await off.api('a')('/api/me')), false); } finally { await off.stop(); }
});

test('화면: 서버 표지·튜토리얼 화면·나중에(이 탭)·다시 묻지 않기(이 브라우저)', () => {
  const me = { name: '홍길동', tutorial: true, tutorialAsk: true };
  const local = memoryStorage(); const session = memoryStorage();
  assert.equal(shouldAskTutorial(me, '#/', { local, session }), true);
  assert.equal(shouldAskTutorial(me, '#/tutorial', { local, session }), false);
  assert.equal(shouldAskTutorial(me, '#/tutorial/report', { local, session }), false);
  assert.equal(shouldAskTutorial({ ...me, tutorialAsk: false }, '#/', { local, session }), false);
  assert.equal(shouldAskTutorial({ ...me, tutorial: false }, '#/', { local, session }), false);
  // 재시작 전 서버(tutorialAsk 칸이 없음)는 예전 표지로
  assert.equal(shouldAskTutorial({ name: 'x', tutorial: true, tutorialIntroRequired: true }, '#/', { local, session }), true);
  assert.equal(shouldAskTutorial({ name: 'x', tutorial: true, tutorialIntroRequired: false }, '#/', { local, session }), false);
  rememberTutorialAnswer(me, { local, session });
  assert.equal(shouldAskTutorial(me, '#/', { local, session }), false, '나중에 = 이 탭에서는 다시 묻지 않는다');
  assert.equal(shouldAskTutorial(me, '#/', { local, session: memoryStorage() }), true, '새 탭·다시 켠 앱에서는 다시 묻는다');
  rememberTutorialAnswer(me, { never: true, local, session });
  assert.equal(shouldAskTutorial(me, '#/', { local, session: memoryStorage() }), false, '다시 묻지 않기 = 이 브라우저');
  assert.ok([...local.map.keys()].every(k => k.startsWith(TUTORIAL_ASK_KEY + ':')));
  assert.equal(shouldAskTutorial({ ...me, name: '다른 사람' }, '#/', { local, session: memoryStorage() }), true, '사람마다 따로');
  // 저장소가 막혀도 던지지 않는다
  const broken = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.equal(shouldAskTutorial(me, '#/', { local: broken, session: broken }), true);
  rememberTutorialAnswer(me, { never: true, local: broken, session: broken });
});
