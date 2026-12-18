import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { catalog } from '../../scripts/feature-review/catalog.mjs';
import { eventState } from '../../scripts/feature-review/execute.mjs';
import { hashIds, registered, inventory, routes } from '../../scripts/feature-review/inventory.mjs';
import { assess, save, verify, writeReport } from '../../scripts/feature-review/report.mjs';

const file = 'tests/sample.test.mjs';
const plan = {
  mode: 'quick', started: '2026-12-15', groups: [{ id: 'sample', title: '표본' }], issues: [], inventory: [],
  units: [{ file, group: 'sample' }], unitSha: hashIds([file]), environment: { node: process.version, platform: process.platform },
};
const row = { id: file + '#sample', group: 'sample', unit: file, name: '검사', location: 'test', status: 'pass' };
const done = { file, group: 'sample', success: true, ids: 1, idSha: hashIds([row.id]) };

test('일반·Studio·Office의 시험을 중복 없이 빠른 검사 또는 확장 검사에 등록한다', () => {
  assert.deepEqual(registered().issues, []);
  for (const g of catalog) {
    assert.ok(g.check && g.title && g.quick.length);
    assert.ok(!g.quick.some(f => g.more.includes(f)));
  }
});

test('명령·튜토리얼·MCP·HTTP 목록은 실제 제품 선언에서 얻는다', async () => {
  const list = await inventory();
  const keys = new Set(list.map(x => x.key));
  for (const key of ['studio:edit:undo', 'panel:history', 'top:format', 'menu:memo', 'hwpx:view:diagram',
    'hwpx:op:insert_document', 'docx:view:guide', 'xlsx:view:pivots', 'pptx:view:layouts', 'http:PUT /api/docs/:id/live',
    'http:POST /api/docs/:id/change-requests/:cid/merge', 'http:ALL /mcp/docx']) assert.ok(keys.has(key), key);
  assert.ok(list.some(r => r.key.startsWith('tutorial:')));
  assert.equal(keys.size, list.length);
});

test('경로 선언의 상수와 중첩 템플릿을 풀고 알 수 없는 표기는 거절한다', () => {
  const r = routes("const D = '/api/docs/:id';\nconst CR = `\${D}/change-requests/:cid`;\napp.get(CR, auth);\napp.post(`\${CR}/review`, auth);");
  assert.deepEqual(r.map(x => x.key), ['http:GET /api/docs/:id/change-requests/:cid','http:POST /api/docs/:id/change-requests/:cid/review']);
  assert.throws(() => routes('app.get(UNKNOWN, auth);'));
});

test('SKIP·TODO·취소·실패를 통과로 합산하지 않는다', () => {
  assert.equal(eventState({ skip: true }, true).status, 'unverified');
  assert.equal(eventState({ todo: '보류' }, false).status, 'unverified');
  assert.equal(eventState({ details: { error: { failureType: 'aborted' } } }, false).status, 'unverified');
  assert.equal(eventState({}, false).status, 'fail');
  assert.equal(assess(plan, [done], [row]).status, 'pass');
  assert.equal(assess(plan, [done], [{ ...row, status: 'unverified' }]).status, 'unverified');
  assert.equal(assess(plan, [{ ...done, success: false }], [{ ...row, status: 'fail' }]).status, 'fail');
});

test('결과가 없거나 중복·추가·지문·기능 ID 불일치가 있으면 통과할 수 없다', () => {
  for (const [units, rows] of [[[], []], [[done], []], [[done], [row,row]], [[done,done], [row]],
    [[done], [{ ...row, id: row.id + 'X' }]], [[done], [{ ...row, group: 'wrong' }]], [[done], [{ ...row, unit: 'else' }]]]) {
    assert.equal(assess(plan, units, rows).status, 'unverified');
  }
  assert.equal(assess({ ...plan, units: [] },[],[]).status, 'unverified');
  assert.equal(assess(plan, [done], [row], ['실행 중 변경']).status, 'unverified');
});

test('원본을 덮어쓰지 않고 영수증 검산에서 사례 파일의 변조를 검출한다', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'feature-review-check-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  save(dir,'plan.json',plan);
  save(dir,'cases.jsonl',JSON.stringify(row) + '\n');
  save(dir,'units.jsonl',JSON.stringify(done) + '\n');
  writeReport(dir,plan,[done],[row],{ inputs:[], calls:[], blocked:[] },{ setup:1,run:2,check:1 });
  assert.equal(verify(dir).summary.status, 'pass');
  assert.throws(() => save(dir, 'cases.jsonl', 'changed'), /EEXIST/);
  fs.appendFileSync(path.join(dir,'cases.jsonl'),JSON.stringify(row));
  assert.throws(() => verify(dir), /지문 불일치/);
});
