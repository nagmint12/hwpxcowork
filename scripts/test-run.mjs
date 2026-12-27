// [hwpx-cowork] 2026-12-27 시험 돌리기 — 화면에는 예전처럼 나오고, 모든 시험이 test-lab/ 의 두 DB 에 남는다(원천 catalog.db · 실행 runs.db — scripts/test-db.mjs, 사용자 지시: 결과는 그 표에서 본다).
//   node scripts/test-run.mjs                         tests/*.test.mjs 전체(네 묶음으로 나눠 함께)
//   node scripts/test-run.mjs T00012 T00044 …          번호로(그 시험만)
//   node scripts/test-run.mjs tests/a.test.mjs …      고른 파일(--name <글> = 이름 거르기, --jobs <1~4>, --note <글>)
//   새 시험을 처음 돌릴 때는 --purpose "<왜 만들었나>"(파일 머리에 '// 목적: …' 이 있으면 그것), 추가한 사람은 저절로(세션 번호·HWPX_TEST_BY)
//   node scripts/test-run.mjs -- node tests/api_live.mjs    node --test 가 아닌 시험(스크립트 하나 = 한 줄, 끝 코드로 판정)
//        번호의 열쇠는 실제 스크립트 + 인자(결과를 쓰는 자리만 뺀다 — test-db.mjs commandKey). 엔진 후보처럼 매번 바뀌는 대상을 한 번호로 이으려면 --as "<늘 같은 이름>" 으로 묶는다
//        판정은 끝 코드다: 나빠졌는데 0 으로 끝나는 스크립트는 '성공'으로 적히므로 스크립트가 0 아닌 코드로 끝나게 한다
//   node scripts/test-run.mjs -- node --test …         이 꼴도 시험마다 한 줄(.ts 시험·node 옵션이 있을 때. 보통은 파일을 바로 준다)
//   node scripts/test-run.mjs -- cargo test …          Rust 시험은 시험마다 한 줄('test 이름 ... ok')
// 끝 코드: 0 = 새로 봐야 할 실패 없음(기존실패·낡음은 세지 않는다), 1 = 있음. 표시(낡음·기존실패)는 scripts/test-db.mjs mark
import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { pathToFileURL } from 'node:url';
import { ROOT, TestLog, commandKey, keepPapers, markGone, openDb, relFile, resultDir, summary, writeHtml } from './test-db.mjs';
const argv = process.argv.slice(2); const cut = argv.indexOf('--'); const own = cut < 0 ? argv.slice() : argv.slice(0, cut); const plain = cut < 0 ? null : argv.slice(cut + 1);
const take = (n) => { const i = own.indexOf(n); if (i < 0) return null; const v = own[i + 1]; if (v == null) throw new Error(n + ' 뒤에 값이 없습니다'); own.splice(i, 2); return v; };
const note = take('--note'); const purpose = take('--purpose'); const name = take('--name'); const as = take('--as'); const jobs = Math.min(4, Math.max(1, Number(take('--jobs')) || 4));
// 'tests/x_*.test.mjs' 꼴은 여기서 편다(Windows 셸은 펴 주지 않는다)
for (let i = own.length - 1; i >= 0; i--) if (own[i].includes('*')) { const dir = path.posix.dirname(own[i].replaceAll('\\', '/')); const re = new RegExp('^' + path.posix.basename(own[i]).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*') + '$'); const hit = fs.existsSync(path.resolve(ROOT, dir)) ? fs.readdirSync(path.resolve(ROOT, dir)).filter((f) => re.test(f)).sort().map((f) => `${dir}/${f}`) : []; if (!hit.length) { console.error('맞는 파일이 없습니다: ' + own[i]); process.exit(2); } own.splice(i, 1, ...hit); }
const REPORT = ['--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${pathToFileURL(path.join(ROOT, 'scripts/test-db-reporter.mjs')).href}`, '--test-reporter-destination=stderr'];
const nodeTest = !!plain?.length && /^node(\.exe)?$/i.test(path.basename(plain[0])) && plain.includes('--test');
if (as != null && (!plain || nodeTest || !as.trim())) { console.error("--as 는 '-- <명령>' 으로 돌리는 시험 하나의 이름입니다"); process.exit(2); }
const bad = own.find((x) => x.startsWith('--')); if (bad) { console.error('모르는 인자: ' + bad); process.exit(2); }
// 번호 → 그 파일과 맨 위 시험 이름(안쪽 시험은 위 시험째 돈다)
const picks = new Map(); const nos = own.filter((x) => /^T\d+$/i.test(x));
if (nos.length) {
  const db = openDb(); const esc = (x) => x.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  for (const no of nos) { const r = db.prepare('SELECT file, name, method FROM cat.test_catalog WHERE test_no = ?').get(no.toUpperCase()); if (!r) { console.error('없는 번호: ' + no); process.exit(2); } if (!r.file.endsWith('.test.mjs')) { console.error(`${no} 는 이렇게 돌립니다: ${r.method}`); process.exit(2); } if (!picks.has(r.file)) picks.set(r.file, new Set()); picks.get(r.file).add('^' + esc(r.name.split(' > ')[0].replace(/ \(\d+\)$/, '')) + '$'); own.splice(own.indexOf(no), 1); }
  db.close(); if (own.length) { console.error('번호와 파일을 함께 줄 수 없습니다'); process.exit(2); }
}
const missing = own.filter((f) => !fs.existsSync(path.resolve(ROOT, f))); if (missing.length) { console.error('없는 파일: ' + missing.join(', ')); process.exit(2); }
const log = new TestLog({ command: ['test-run', ...argv].join(' '), note, purpose }); const runId = log.runId;
const out = resultDir(runId); fs.mkdirSync(path.join(out, 'files'), { recursive: true }); const ENV = { ...process.env, HWPX_TEST_RUN_ID: String(runId), HWPX_TEST_OUT: path.join(out, 'files'), ...(purpose ? { HWPX_TEST_PURPOSE: purpose } : {}) };
delete ENV.NODE_TEST_CONTEXT;   // 시험 안에서 이 실행기를 부르면(tests/test_lab.test.mjs) 안쪽 node --test 가 바깥 시험의 일부로 돌지 않게
let code = 0; const kids = new Set(); // 화면에 그대로 내보내면서 원문을 results/run-<번호>/ 에 남긴다
const run = (cmd, args, logName, line = null) => new Promise((ok) => {
  const f = fs.createWriteStream(path.join(out, logName)); const c = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env: ENV, windowsHide: true, shell: false }); kids.add(c); const part = ['', ''];
  [c.stdout, c.stderr].forEach((s, i) => { s.setEncoding('utf8'); s.on('data', (x) => { process[i ? 'stderr' : 'stdout'].write(x); f.write(x); if (line) { const l = (part[i] + x).split(/\r?\n/); part[i] = l.pop(); l.forEach((y) => line(y, i)); } }); });
  c.on('error', (e) => { console.error(e.message); f.write(e.message + '\n'); line?.(e.message, 1); kids.delete(c); f.end(() => ok(127)); });
  c.on('close', (x, sig) => { if (!kids.delete(c)) return; if (line) part.forEach((y, i) => y && line(y, i)); f.end(() => ok(x ?? (sig ? 130 : 1))); });
});
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { for (const k of kids) k.kill(); log.finish({ status: '멈춤', exitCode: 130 }); process.exit(130); });
if (plain) {
  const t = Date.now(); const cmd = plain.join(' '); const method = `node scripts/test-run.mjs -- ${cmd}`; const tail = []; let last = t; let seen = 0;
  const paper = plain.filter((x) => /\.(mjs|cjs|js|ts|py|sh|ps1)$/.test(x) && fs.existsSync(path.resolve(ROOT, x))); keepPapers(log.db, runId, paper);
  // node --test 는 우리 보고기를 끼워 시험마다 적는다(명령 하나로 뭉치면 수백 개가 한 줄이 된다). 스스로 준 보고기는 뺀다 — 원문은 output.log 에 남는다
  let args = plain.slice(1); if (nodeTest) { args = [...REPORT, ...args.filter((x, i) => !/^--test-reporter/.test(x) && !/^--test-reporter(-destination)?$/.test(args[i - 1] ?? ''))]; ENV.HWPX_TEST_METHOD = method; }
  code = await run(plain[0] === 'node' ? process.execPath : plain[0], args, 'output.log', (x) => {
    tail.push(x); if (tail.length > 30) tail.shift(); if (nodeTest) return;
    const m = /^test (\S+)(?: - should panic)? \.\.\. (ok|FAILED|ignored)/.exec(x); if (!m) return;   // cargo test
    const now = Date.now(); seen++; log.add({ file: 'cargo', name: m[1], result: { ok: 'pass', FAILED: 'fail', ignored: 'skip' }[m[2]], durationMs: now - last, finishedAt: now, method, description: 'Rust 엔진 시험(걸린 시간은 앞 시험이 끝난 뒤부터)' }); last = now;
  });
  const key = commandKey(plain); const natural = key.name; if (as) key.name = as.trim();
  if (nodeTest) seen = log.db.prepare('SELECT count(*) n FROM test_log WHERE run_id = ?').get(runId).n;
  if (nodeTest ? !seen && code : !seen || code) { log.adopt(key, cmd, natural); log.add({ ...key, method, result: code ? 'fail' : 'pass', durationMs: Date.now() - t, error: code ? `끝 코드 ${code}\n${tail.join('\n')}` : null }); }
} else {
  const files = (picks.size ? [...picks.keys()] : own.length ? own : fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => 'tests/' + f)); const n = Math.min(jobs, files.length);
  // 번호로 고르면 파일마다 따로(이름 거르기가 다른 파일에 걸리지 않게)
  const queue = picks.size ? files.map((f) => ({ files: [f], names: [...picks.get(f)] })) : Array.from({ length: n }, (_, i) => ({ files: files.filter((_, k) => k % n === i), names: name ? [name] : [] }));
  keepPapers(log.db, runId, files); let k = 0;
  const codes = []; const work = async () => { for (let p; (p = queue.shift());) codes.push(await run(process.execPath, ['--test', '--test-concurrency=1', ...REPORT, ...p.names.map((x) => `--test-name-pattern=${x}`), ...p.files], `output-${++k}.log`)); };
  await Promise.all(Array.from({ length: n }, work));
  code = Math.max(...codes); if (!name && !picks.size) { const gone = markGone(log.db, runId, files.map(relFile)); if (gone) console.log(`원천에서 '없어짐'으로 바꾼 시험 ${gone}개`); }
}
const count = (v) => log.db.prepare('SELECT count(*) n FROM test_log WHERE run_id = ? AND (? IS NULL OR verdict = ?)').get(runId, v, v).n;
const fresh = count('실패'); const total = count(null); const known = count('기존실패') + count('낡음');
// 시험이 하나도 안 남았거나, 실패로 적힌 것이 없는데 실패로 끝났으면(보고기가 못 적은 것) 통과로 치지 않는다
const odd = !total || (code !== 0 && !fresh && !known);
log.finish({ status: odd ? '비정상' : '끝', exitCode: code });
const db = openDb(); const text = summary(db, runId); fs.writeFileSync(path.join(out, 'summary.txt'), text + '\n'); if (!fs.readdirSync(path.join(out, 'files')).length) fs.rmdirSync(path.join(out, 'files')); console.log('\n' + '─'.repeat(60) + '\n' + text); writeHtml(db); db.close(); console.log('표로 보기: test-lab/index.html · 질의: node scripts/test-db.mjs');
process.exit(fresh || odd ? 1 : 0);
