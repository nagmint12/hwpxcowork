// 시험 기록 도구(scripts/test-run.mjs · test-db.mjs · test-db-reporter.mjs): 모든 시험이 고유번호와 함께 남고, 기록은 고칠 수 없고, 표시에는 근거가 있어야 한다.
// 목적: 시험 기록이 빠지거나 고쳐지지 않게 지킨다(2026-12-27 사용자 지시)
// 임시 폴더(HWPX_TEST_LAB_DIR)에 만든 DB 로만 돈다 — 진짜 test-lab/ 은 건드리지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = fileURLToPath(new URL('..', import.meta.url)); const lab = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-test-lab-'));
test.after(() => fs.rmSync(lab, { recursive: true, force: true }));
const go = (script, ...a) => { const r = spawnSync(process.execPath, [path.join(root, 'scripts', script), ...a], { cwd: root, encoding: 'utf8', env: { ...process.env, HWPX_TEST_LAB_DIR: lab, HWPX_TEST_BY: '시험하는 이' } }); return { code: r.status, out: r.stdout + r.stderr }; };
const q = (sql) => { const db = new DatabaseSync(path.join(lab, 'runs.db')); db.exec(`ATTACH '${path.join(lab, 'catalog.db')}' AS cat`); try { return db.prepare(sql).all().map((r) => ({ ...r })); } finally { db.close(); } };
const sample = path.join(lab, 'sample.test.mjs');
fs.writeFileSync(sample, `import test from 'node:test'; import assert from 'node:assert/strict'; import fs from 'node:fs'; import path from 'node:path';
// 겹친 시험의 설명
test('위', async (t) => { await t.test('안', () => {}); });
test('같은 이름', () => {}); test('같은 이름', () => {});
test('실패함 (괄호)', () => assert.equal(1, 2)); test('넘김', { skip: true }, () => {}); test('나중', { todo: true }, () => assert.fail('x'));
test('결과 파일', () => fs.writeFileSync(path.join(process.env.HWPX_TEST_OUT, 'made.txt'), '결과'));
`);

test('시험마다 한 줄 — 번호·종류·설명·방법·시각·걸린 시간·판정, 시험지와 결과가 폴더에 남는다', () => {
  const r = go('test-run.mjs', sample); assert.equal(r.code, 1, r.out);
  const rows = q('SELECT c.test_no no, c.name, c.kind, c.description d, c.method m, l.verdict v, l.started_at a, l.finished_at f, l.duration_ms ms, l.error e FROM test_log l JOIN cat.test_catalog c USING (test_id) ORDER BY log_id');
  assert.deepEqual(Object.fromEntries(rows.map((x) => [x.name, x.v])), { '위 > 안': '성공', 위: '성공', '같은 이름': '성공', '같은 이름 (2)': '성공', '실패함 (괄호)': '실패', 넘김: '건너뜀', 나중: '할일', '결과 파일': '성공' });
  for (const x of rows) { assert.match(x.no, /^T\d{5}$/); assert.match(x.a, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/); assert.ok(x.f >= x.a && x.ms >= 0); assert.equal(x.m, `node scripts/test-run.mjs ${x.no}`); assert.ok(x.kind); }
  assert.match(rows.find((x) => x.name === '실패함 (괄호)').e, /1 !== 2/);
  const out = path.join(lab, 'results', 'run-00001'); assert.equal(fs.readFileSync(path.join(out, 'files', 'made.txt'), 'utf8'), '결과'); assert.match(fs.readFileSync(path.join(out, 'output-1.log'), 'utf8'), /실패함/); assert.match(fs.readFileSync(path.join(out, 'summary.txt'), 'utf8'), /성공 5 · 실패 1/);
  const paper = q("SELECT stored FROM run_paper WHERE role = '시험'")[0].stored; assert.ok(fs.readFileSync(path.resolve(root, paper), 'utf8').includes('겹친 시험')); assert.match(fs.readFileSync(path.join(lab, 'index.html'), 'utf8'), /실패함 \(괄호\)/);
});

test('번호로 그 시험만 돌리고, 표시한 실패는 새 실패로 세지 않는다', () => {
  const no = q("SELECT test_no no FROM cat.test_catalog WHERE name = '실패함 (괄호)'")[0].no;
  assert.notEqual(go('test-db.mjs', 'mark', '낡음', no, '까닭만').code, 0, '근거 없는 낡음은 거절');
  assert.equal(go('test-db.mjs', 'mark', '낡음', no, '없어진 것을 찾는다', '어디서 확인').code, 0);
  // .test.mjs 가 저장소 밖이면 절대 경로가 열쇠다
  const r = go('test-run.mjs', no); assert.equal(r.code, 0, r.out);
  const last = q('SELECT c.name, l.verdict v, l.reason r FROM test_log l JOIN cat.test_catalog c USING (test_id) WHERE run_id = 2'); assert.deepEqual(last, [{ name: '실패함 (괄호)', v: '낡음', r: '없어진 것을 찾는다' }]);
});

test('다른 명령과 cargo 꼴도 남고, 시험이 하나도 안 남으면 통과가 아니다', () => {
  const cargo = path.join(lab, 'cargo-like.mjs'); fs.writeFileSync(cargo, "console.log('test a::b ... ok\\ntest c::d ... FAILED\\ntest e ... ignored'); process.exit(101)");
  const r = go('test-run.mjs', '--note', '흉내', '--', 'node', cargo); assert.equal(r.code, 1);
  assert.deepEqual(q('SELECT c.name, l.verdict v FROM test_log l JOIN cat.test_catalog c USING (test_id) WHERE run_id = 3 ORDER BY log_id').slice(0, 3), [{ name: 'a::b', v: '성공' }, { name: 'c::d', v: '실패' }, { name: 'e', v: '건너뜀' }]);
  const empty = path.join(lab, 'empty.test.mjs'); fs.writeFileSync(empty, 'export {};'); const broken = path.join(lab, 'broken.test.mjs'); fs.writeFileSync(broken, "throw new Error('못 엶')");
  assert.equal(go('test-run.mjs', broken).code, 1); assert.equal(go('test-run.mjs', '--name', '없는이름', sample).code, 1, '걸린 시험 0개');
});

test('누가·왜: 추가한 사람과 목적, 돌린 사람이 남고 목적이 빈 새 시험은 알린다', () => {
  assert.equal(q("SELECT DISTINCT added_by b FROM cat.test_catalog").map((x) => x.b).join(), '시험하는 이'); assert.equal(q('SELECT DISTINCT ran_by b FROM test_run').map((x) => x.b).join(), '시험하는 이');
  const no = q("SELECT test_no no FROM cat.test_catalog WHERE name = '위'")[0].no; assert.equal(q("SELECT purpose p FROM cat.test_catalog WHERE name = '위'")[0].p, null);
  assert.equal(go('test-db.mjs', 'purpose', no, '겹친 시험이 남는지 본다').code, 0); assert.match(go('test-db.mjs', 'info', no).out, /목적: 겹친 시험이 남는지 본다\n추가한 사람: 시험하는 이/);
  assert.notEqual(go('test-db.mjs', 'new', 'engine', 'made_case', '설명만').code, 0, '목적 없이는 만들지 않는다');
  assert.equal(go('test-db.mjs', 'new', 'engine', 'made_case', '만든 시험', '새 규칙을 확인하려고').code, 0); const f = path.join(lab, 'cases', 'engine', 'made_case.test.mjs'); go('test-run.mjs', f);
  assert.deepEqual(q("SELECT purpose p, added_by b FROM cat.test_catalog WHERE name = '만든 시험'"), [{ p: '새 규칙을 확인하려고', b: '시험하는 이' }]);
  const g = path.join(lab, 'bare.test.mjs'); fs.writeFileSync(g, "import test from 'node:test'; test('목적 없음', () => {}); "); assert.match(go('test-run.mjs', g).out, /목적이 비어 있는 새 시험 1개/);
  const h = path.join(lab, 'why.test.mjs'); fs.writeFileSync(h, "import test from 'node:test'; test('목적 줌', () => {}); "); assert.doesNotMatch(go('test-run.mjs', '--purpose', '이유', h).out, /목적이 비어/);
});

test('실행 기록은 지우거나 고칠 수 없다', () => {
  const db = new DatabaseSync(path.join(lab, 'runs.db')); try { assert.throws(() => db.exec('DELETE FROM test_log'), /지우지 않는다/); assert.throws(() => db.exec("UPDATE test_log SET verdict = '성공'"), /고치지 않는다/); } finally { db.close(); }
});

test('npm 의 시험 명령은 모두 이 실행기를 거친다', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const out = Object.entries(scripts).filter(([k, v]) => /^(test|smoke)(:|$)/.test(k) && !v.startsWith('node scripts/test-run.mjs')).map(([k, v]) => `${k}: ${v}`);
  assert.deepEqual(out, []);
});
