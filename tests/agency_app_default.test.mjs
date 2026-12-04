// 기관 서식 skill 의 기본값(2026-12-04 0.7.7 — 사용자 결정 '설치 앱에서는 켜는 걸 기본으로'):
// 중앙 서버 설정(칸 없음)은 끔 그대로, 설치한 앱(installation.guided·HWPX_COWORK_DESKTOP_MANAGED)은 칸이 없으면 켬, false 를 적으면 끔.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../server/config.js';

function load(cfg, env = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agency-default-'));
  const saved = {};
  for (const k of ['HWPX_COWORK_CONFIG', 'HWPX_COWORK_DESKTOP_MANAGED', ...Object.keys(env)]) { saved[k] = process.env[k]; delete process.env[k]; }
  Object.assign(process.env, env);
  try {
    fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ dataDir: 'data', ...cfg }));
    return loadConfig(root).experiments.agencySkill;
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('중앙 서버 설정은 칸이 없으면 끔, true 면 켬', () => {
  assert.equal(load({}), false);
  assert.equal(load({ experiments: { agencySkill: true } }), true);
});

test('설치한 앱은 칸이 없으면 켬, false 를 적으면 끔', () => {
  assert.equal(load({ installation: { guided: true } }), true);
  assert.equal(load({ installation: { guided: true }, experiments: { agencySkill: false } }), false);
  assert.equal(load({}, { HWPX_COWORK_DESKTOP_MANAGED: '1' }), true);
  assert.equal(load({ experiments: { agencySkill: false } }, { HWPX_COWORK_DESKTOP_MANAGED: '1' }), false);
});
