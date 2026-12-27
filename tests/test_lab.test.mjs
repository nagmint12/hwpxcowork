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
process.env.HWPX_TEST_LAB_DIR = lab; const { commandKey, keepPapers, openDb } = await import('../scripts/test-db.mjs');   // 이 시험 안에서 여는 DB 도 임시 폴더의 것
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

const lastRun = () => q('SELECT c.name, l.verdict v FROM test_log l JOIN cat.test_catalog c USING (test_id) WHERE run_id = (SELECT max(run_id) FROM test_run) ORDER BY log_id');
test("'-- node --test' 로 불러도 시험마다 한 줄이다(명령 하나로 뭉치지 않는다)", () => {
  const f = path.join(lab, 'two.test.mjs'); fs.writeFileSync(f, "import test from 'node:test'; test('하나', () => {}); test('둘', () => { throw new Error('일부러'); });");
  for (const more of [[], ['--test-reporter=tap'], ['--test-reporter', 'dot', '--test-reporter-destination', 'stdout']]) { const r = go('test-run.mjs', '--', 'node', '--test', ...more, f); assert.equal(r.code, 1, r.out); assert.deepEqual(lastRun(), [{ name: '하나', v: '성공' }, { name: '둘', v: '실패' }]); }
  const ts = path.join(lab, 'typed.test.ts'); fs.writeFileSync(ts, "import test from 'node:test'; const n: number = 1; test('타입 있는 시험', () => { if (n !== 1) throw new Error(); });"); assert.equal(go('test-run.mjs', '--', 'node', '--test', ts).code, 0); assert.deepEqual(lastRun(), [{ name: '타입 있는 시험', v: '성공' }]);
  assert.match(q("SELECT method m FROM cat.test_catalog WHERE name = '타입 있는 시험'")[0].m, /-- node --test .*typed\.test\.ts/);
  assert.equal(go('test-run.mjs', '--', 'node', '--test', '--test-name-pattern=없는이름', path.join(lab, 'empty.test.mjs')).code, 1, '걸린 시험 0개는 통과가 아니다');
});

test('명령으로 돌린 시험의 번호: 실제 스크립트가 파일이고, 결과 자리만 바꾸면 같은 번호, 대상이 다르면 다른 번호', () => {
  const key = (s) => { const k = commandKey(s.split(' ')); return k.file + ' | ' + k.name; };
  assert.equal(key('py -3.11 -I scripts/hidden-desktop.py --watch chrome.exe -- py -3.11 tests/ui_x.py --fast'), 'tests/ui_x.py | ui_x.py --fast');
  assert.equal(key('C:/Git/bin/bash.exe a/stage.sh must'), 'a/stage.sh | stage.sh must'); assert.equal(key('bash a/run.sh u2.py rel hwpx'), 'a/run.sh | run.sh u2.py rel hwpx');
  assert.equal(key('py a/web.py b/ins/app out/web-1'), key('py a/web.py b/ins/app out/web-2')); assert.equal(key('py a/web.py --out=x/1 --runs y/2 shot/live.png'), 'a/web.py | web.py --out --runs');
  for (const [a, b] of [['node a/reg.mjs pkg/BF-75 runs/a.json', 'node a/reg.mjs pkg/OL-1 runs/b.json'], ['node a/t.mjs --filter=a/b', 'node a/t.mjs --filter=c/d'], ['node a/t.mjs cases/one.json', 'node a/t.mjs cases/two.json'], ['env A=1 node a/t.mjs', 'env A=2 node a/t.mjs'], ['py a/w.py p/pages-095d/site', 'py a/w.py p/pages-096/site'], ['cargo clippy --manifest-path a/Cargo.toml', 'cargo clippy --manifest-path b/Cargo.toml']]) assert.notEqual(key(a), key(b), a);
  assert.equal(commandKey(['bash', '-c', 'cd a && bash b/run.sh']).file, 'bash');
  assert.notEqual(key('py a/web.py https://a.example/ out/1'), key('py a/web.py site/a out/1')); assert.notEqual(key('py a/h.py d/one.hwpx out'), key('py a/h.py d/two.hwpx out')); assert.notEqual(key('bash a/stage.sh must'), key('bash a/stage.sh more'));
  assert.equal(key('cargo test --manifest-path a/Cargo.toml --lib x'), 'cargo | cargo test --manifest-path a/Cargo.toml --lib x');
});

test('명령 시험: 고친 뒤 통과하면 앞 실패가 최신으로 남지 않고, --as 로 묶고, 예전 번호를 이어 쓰고, 셸 스크립트도 시험지로 남는다', () => {
  const f = path.join(lab, 'by-flag.mjs'); const flag = path.join(lab, 'fixed'); fs.writeFileSync(f, "import fs from 'node:fs'; process.exit(fs.existsSync(process.argv[2]) ? 0 : 3)");
  const cmd = `node ${f} ${flag} ${lab}/out-1`; const db = new DatabaseSync(path.join(lab, 'catalog.db')); db.prepare("INSERT INTO test_catalog (file, name, kind, method, first_seen) VALUES ('bash.exe', ?, '기타', '', '2026-12-27 00:00:00')").run(cmd); db.close(); const n0 = q('SELECT count(*) n FROM cat.test_catalog')[0].n;
  assert.equal(go('test-run.mjs', '--', 'node', f, flag, lab + '/out-1').code, 1); fs.writeFileSync(flag, ''); assert.equal(go('test-run.mjs', '--', 'node', f, flag, lab + '/out-2').code, 0);
  const mine = q("SELECT c.test_id id, l.verdict v FROM test_log l JOIN cat.test_catalog c USING (test_id) WHERE c.name LIKE 'by-flag.mjs%' ORDER BY log_id"); assert.deepEqual(mine.map((x) => x.v), ['실패', '성공']); assert.equal(mine[0].id, mine[1].id); assert.equal(q('SELECT count(*) n FROM cat.test_catalog')[0].n, n0, '예전 번호를 이어 쓴다');
  for (const x of ['판1', '판2']) assert.equal(go('test-run.mjs', '--as', '늘 같은 이름', '--', 'node', f, flag, x).code, 0); assert.equal(q("SELECT count(*) n FROM test_log l JOIN cat.test_catalog c USING (test_id) WHERE c.name = '늘 같은 이름'")[0].n, 2);
  assert.equal(go('test-run.mjs', '--as', '이름', sample).code, 2, '파일로 돌릴 때는 쓰지 않는다');
  // --as 는 지금 열쇠로 등록된 번호를 가져가지 않는다
  const word = path.join(lab, 'cargo-like.mjs'); go('test-run.mjs', '--', process.execPath, '--version'); const own = q("SELECT test_id id, name FROM cat.test_catalog WHERE name LIKE '%--version'")[0]; go('test-run.mjs', '--as', '판 확인', '--', process.execPath, '--version'); assert.deepEqual(q(`SELECT name FROM cat.test_catalog WHERE test_id = ${own.id}`), [{ name: own.name }]); assert.ok(fs.existsSync(word));
  const sh = path.join(lab, 'one.sh'); fs.writeFileSync(sh, 'exit 0\n'); assert.equal(go('test-run.mjs', '--', 'bash', sh).code, 0); assert.equal(q("SELECT count(*) n FROM run_paper WHERE paper LIKE '%one.sh' AND stored IS NOT NULL")[0].n, 1);
});

test('밖에서 꺼진 실행은 다음 실행이 멈춤으로 닫고, 대체된 번호는 근거와 함께 없어짐으로 표시해 볼 실패에서 뺀다', () => {
  const db = openDb(); const add = (pid) => Number(db.prepare("INSERT INTO test_run (started_at, status, pid) VALUES ('2026-12-27 00:00:00', '도는 중', ?)").run(pid).lastInsertRowid); const dead = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim(); const a = add(dead), b = add(String(process.pid)), c = add(null); db.close();
  const f = path.join(lab, 'late.test.mjs'); fs.writeFileSync(f, "import test from 'node:test'; test('대체될 실패', () => { throw new Error('x'); });"); go('test-run.mjs', '--purpose', '표시 확인', f);
  assert.deepEqual(q(`SELECT run_id r, status s FROM test_run WHERE run_id IN (${a},${b},${c}) ORDER BY run_id`), [{ r: a, s: '멈춤' }, { r: b, s: '도는 중' }, { r: c, s: '도는 중' }]);
  const no = q("SELECT test_no no FROM cat.test_catalog WHERE name = '대체될 실패'")[0].no; assert.match(go('test-db.mjs', 'latest').out, /대체될 실패/); assert.notEqual(go('test-db.mjs', 'mark', '없어짐', no, '까닭만').code, 0); assert.equal(go('test-db.mjs', 'mark', '없어짐', no, '다른 번호로 대체', '실행 #1').code, 0); assert.doesNotMatch(go('test-db.mjs', 'latest').out, /대체될 실패/);
  go('test-run.mjs', f); assert.match(go('test-db.mjs', 'latest').out, /대체될 실패/, '다시 돌면 살아난다');
});

test('도중에 죽은 파일의 못 돈 시험은 없어짐이 아니고, 정말 빠진 시험만 없어짐이 되며 되살아나면 옛 까닭이 지워진다', () => {
  const f = path.join(lab, 'dies.test.mjs'); const write = (mid, last = true) => fs.writeFileSync(f, `import test from 'node:test'; test('앞', () => {}); ${mid} ${last ? "test('뒤 실패', () => { throw new Error('진짜 결함'); });" : ''}`); const st = () => q("SELECT status s, status_reason r FROM cat.test_catalog WHERE name = '뒤 실패'")[0];
  write(''); go('test-run.mjs', '--purpose', '확인', f); write("test('죽음', () => process.exit(3));"); assert.equal(go('test-run.mjs', '--purpose', '확인', f).code, 1); assert.equal(st().s, '쓰는중'); assert.match(go('test-db.mjs', 'latest').out, /뒤 실패/);
  write('', false); go('test-run.mjs', f); assert.equal(st().s, '없어짐'); assert.match(st().r, /^실행 #\d+ 에서/); write(''); go('test-run.mjs', f); assert.deepEqual(st(), { s: '쓰는중', r: null });
});

test('시험이 쓰는 도우미와 시험 문서도 시험지로 남고, 셸 글에서는 스크립트만 남긴다', () => {
  const db = openDb(); try {
    keepPapers(db, 1, ['tests/agency_skeleton.test.mjs', 'tests/annotations.test.mjs', 'tests/caret_codes_copy.test.mjs']); const role = (r) => db.prepare('SELECT count(*) n FROM run_paper WHERE run_id = 1 AND role = ? AND stored IS NOT NULL').get(r).n;
    assert.ok(role('받침') >= 1, '받침'); assert.ok(role('시험 문서') >= 1, '시험 문서');
  } finally { db.close(); }
});

test('실행 기록은 지우거나 고칠 수 없다', () => {
  const db = new DatabaseSync(path.join(lab, 'runs.db')); try { assert.throws(() => db.exec('DELETE FROM test_log'), /지우지 않는다/); assert.throws(() => db.exec("UPDATE test_log SET verdict = '성공'"), /고치지 않는다/); } finally { db.close(); }
});

test('npm 의 시험 명령은 모두 이 실행기를 거친다', () => {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const out = Object.entries(scripts).filter(([k, v]) => /^(test|smoke)(:|$)/.test(k) && !v.startsWith('node scripts/test-run.mjs')).map(([k, v]) => `${k}: ${v}`);
  assert.deepEqual(out, []);
});
