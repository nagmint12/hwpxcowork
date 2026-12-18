// 체험에 공유하는 '내 AI 키'는 관리자 계정의 것만(2026-12-14 사용자 지시) — 편집자를 tutorial.shareFrom 에 적어도 그 사람의 키는 남이 쓰지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { Service } from '../server/service.js';
import { aiCredits } from '../server/routes/admin.js';

const users = [{ name: 'boss', role: 'admin', token: 'x1' }, { name: 'ed', role: 'editor', token: 'x2' }];
const cfg = { users, tutorial: { enabled: true, shareFrom: ['ed', 'boss'] } };
const personalAi = {
  status: ({ name }) => ({ configured: true, active: true, gateway: 'direct', model: 'm', keyHint: `…${name}` }),
  credits: async () => ({}),
};

test('공유 키 허용: 관리자만, 편집자는 shareFrom 에 있어도 아니다', () => {
  const allowed = (name) => Service.prototype._sharedKeyAllowed.call({ cfg, personalAi }, name);
  assert.equal(allowed('boss'), true);
  assert.equal(allowed('ed'), false);
  assert.equal(allowed('nobody'), false);
});

test('관리자 AI 크레딧 화면: 편집자 키는 공유 목록·잔액에 싣지 않는다', async () => {
  const out = await aiCredits(personalAi, cfg, 'boss');
  const owners = [...out.accounts.flatMap((a) => a.keys.map((k) => k.owner)), ...out.others.map((k) => k.owner)];
  assert.ok(!owners.includes('ed'), `편집자 키가 실렸다: ${owners.join(',')}`);
  assert.ok(owners.includes('boss'));
});
