// [hwpx-cowork] 2026-12-20 L11-follow — 서식 평가 자동 한도 기본 20분(수동 30분 그대로) · config.agencyEval 값이 있으면 그 값 · 시간 넘김 안내는 [다시 평가]
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EVAL_DEFAULTS, evalSettings } from '../server/agency-eval-service.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
test('evalSettings: 자동 20분 · 수동 30분 · 설정 값이 이긴다', () => {
  assert.equal(EVAL_DEFAULTS.autoTimeoutMs, 20 * 60 * 1000);
  assert.equal(EVAL_DEFAULTS.manualTimeoutMs, 30 * 60 * 1000);
  const d = evalSettings({});
  assert.equal(d.autoTimeoutMs, 20 * 60 * 1000); assert.equal(d.manualTimeoutMs, 30 * 60 * 1000);
  assert.equal(evalSettings({ agencyEval: { autoTimeoutMs: 600000 } }).autoTimeoutMs, 600000, '관리자가 정한 값');
  assert.equal(evalSettings({ agencyEval: { autoTimeoutMs: -1 } }).autoTimeoutMs, 20 * 60 * 1000, '틀린 값은 기본');
});
test('시간 넘김 안내: MCP 보기와 웹 모두 [다시 평가]로 더 길게 돌릴 수 있다고 알린다', () => {
  assert.match(fs.readFileSync(path.join(root, 'server', 'agency-eval-service.js'), 'utf8'), /시간 한도\([^)]*\)를 넘었다\. 사람이 화면의 \[다시 평가\]로 더 긴 한도로 돌릴 수 있다/u);
  const web = fs.readdirSync(path.join(root, 'web')).find((n) => /^cowork-/.test(n) && fs.existsSync(path.join(root, 'web', n, 'agency-eval-model.js')));
  assert.ok(web, '웹 판 폴더');
  assert.match(fs.readFileSync(path.join(root, 'web', web, 'agency-eval-model.js'), 'utf8'), /자동 평가 시간 한도를 넘었습니다\. 다시 평가는 더 오래 기다립니다/u);
});
