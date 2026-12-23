// AI 세션 새 사용자 기본값(2026-12-23 사용자 지시): 새로 들어온 사람은 개인 도구까지 켬, 이미 있던 사람의 값은 그대로 — server/ai-sessions.js
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiSessions } from '../server/ai-sessions.js';
import { removeTree } from '../server/fs-safe.js';
import { startServer } from './helpers/server.mjs';

const ON = { shell: true, web: true, files: 'work', folders: [], mcp: true, skills: true, agents: true };
const OFF = { ...ON, mcp: false, skills: false, agents: false };
const box = (t, stored) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-ais-')); t.after(() => removeTree(dataDir));
  const file = path.join(dataDir, 'ai-sessions.json'); if (stored) fs.writeFileSync(file, JSON.stringify(stored));
  const config = { dataDir, users: [{ name: '가' }, { name: '나' }] };
  return { config, file, open: () => createAiSessions({ config }), read: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
};

test('새 설치(설정 파일 없음): 모두 새 사용자 — 파일마다·기본 폴더·작업 폴더만·개인 도구 켬', (t) => {
  const b = box(t); const s = b.open();
  assert.deepEqual(s.view({ name: '가' }).prefs, { mode: 'file', root: '', permissions: ON });
  assert.deepEqual(s.runnerView({ name: '가' }).prefs.permissions, ON, '실행기도 같은 값을 받는다');
  // 다른 것을 저장해도 나머지는 그대로, 끈 것은 다시 켠 서버에서도 끔
  assert.deepEqual(s.savePrefs({ name: '가' }, { permissions: { mcp: false } }).prefs.permissions, { ...ON, mcp: false });
  const again = b.open(); assert.deepEqual(again.view({ name: '가' }).prefs.permissions, { ...ON, mcp: false });
  // 설정 파일이 생긴 뒤 다시 켜도 아직 저장하지 않은 새 사용자는 그대로 켬이어야 한다
  assert.deepEqual(again.view({ name: '나' }).prefs.permissions, ON);
});

test('쓰던 서버: 있던 사람은 예전 값, 옛 저장 값의 빠진 개인 도구는 끔, 그 뒤 들어온 사람부터 켬', (t) => {
  const old = { mode: 'all', root: 'D:\\AI', permissions: { shell: false, web: true, files: 'work', folders: [] } };
  const b = box(t, { version: 1, serverId: 'x', users: { 가: { prefs: old }, 다: { hosts: {} } } });
  for (let i = 0; i < 2; i++) {   // 두 번째는 다시 켠 서버 — 그 사이 들어온 '라'를 있던 사람으로 적지 않는다
    const s = b.open(); if (!i) b.config.users.push({ name: '라' });
    assert.deepEqual(s.view({ name: '가' }).prefs, { ...old, permissions: { ...OFF, shell: false } });
    for (const name of ['나', '다']) assert.deepEqual(s.view({ name }).prefs.permissions, OFF, name);
    assert.deepEqual(s.view({ name: '라' }).prefs.permissions, ON);
  }
  assert.deepEqual(b.read().earlier.sort(), ['가', '나', '다']); assert.deepEqual(b.read().users.가.prefs, old); assert.equal(b.read().serverId, 'x');
});

test('깨진 설정 파일: 서버는 뜨고 파일은 그대로 둔다', (t) => {
  const b = box(t, null); fs.writeFileSync(b.file, '{깨짐'); t.mock.method(console, 'error', () => {});
  const s = b.open(); assert.throws(() => s.view({ name: '가' }), { code: 'AI_SESSION_STORAGE' }); assert.equal(fs.readFileSync(b.file, 'utf8'), '{깨짐');
});

test('실제 서버: 새 설치의 첫 화면 값', async (t) => {
  const srv = await startServer({ newUsers: true }); t.after(() => srv.stop());
  const r = await fetch(`${srv.base}/api/me/ai-sessions`, { headers: { Authorization: `Bearer ${srv.tokens.a}` } });
  assert.equal(r.status, 200); assert.deepEqual((await r.json()).prefs, { mode: 'file', root: '', permissions: ON });
});
