import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { catalog } from './feature-review/catalog.mjs';
import { digest, hashFile, hashIds, inventory, registered, sourceInfo } from './feature-review/inventory.mjs';
import { prepare, execute, collectTrace } from './feature-review/execute.mjs';
import { save, loadJson, verify, labels, writeReport } from './feature-review/report.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  only: { type: 'string' }, from: { type: 'string' }, help: { type: 'boolean' },
} });
const [mode = 'plan', dir] = positionals;
const valid = ['plan','quick','full','verify','compare','caret','browser'];
const now = () => Math.round(performance.now());
function makeDir(kind) {
  fs.mkdirSync('artifacts', { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:.]/g, '').slice(0,15);
  return path.resolve(fs.mkdtempSync('artifacts/feature-review-' + stamp + '-' + kind + '-'));
}
function printResult(summary) {
  console.log(labels[summary.status], '묶음', summary.groupCounts, '사례', summary.cases);
  if (summary.problems.length) console.log(summary.problems.join('\n'));
  return { pass: 0, fail: 1, unverified: 2 }[summary.status];
}

function checkInputs(inputs) {
  const wrong = new Set();
  const seen = new Set();
  for (const { input, encoding, sha256 } of inputs) {
    if (!/^(?:tests\/(?:fixtures|samples)|server\/templates|testdata|tutorial)\//.test(input) || input.split(/[\\/]/).includes('..')) throw new Error('입력 경로 오류');
    const key = JSON.stringify([input, encoding, sha256]);
    if (seen.has(key)) continue;
    seen.add(key);
    if (!fs.existsSync(input) || digest(fs.readFileSync(input, encoding)) !== sha256) wrong.add('입력 변경 ' + input);
  }
  return [...wrong];
}

async function main() {
  if (values.help) {
    console.log('node scripts/feature-review.mjs plan|quick|full [--only caret,table] [--from 빠른결과폴더]\nverify 결과폴더 · compare 새결과폴더 --from 이전결과폴더 · caret [시행JSON] · browser');
    return 0;
  }
  if (!valid.includes(mode) || positionals.length > 2 || (dir && !['verify','compare','caret','browser'].includes(mode))
      || (values.from && !['full','compare'].includes(mode)) || (values.only && !['plan','quick','full'].includes(mode))) throw new Error('잘못된 인자입니다. --help를 확인하세요.');
  if (mode === 'verify' || mode === 'compare') {
    if (!dir) throw new Error('결과 폴더가 필요합니다.');
    const current = verify(dir);
    if (mode === 'verify') return printResult(current.summary);
    if (!values.from) throw new Error('비교할 --from 결과 폴더가 필요합니다.');
    const previous = verify(values.from);
    const before = new Map(previous.cases.map(c => [c.id,c]));
    const after = new Map(current.cases.map(c => [c.id,c]));
    const changes = [...new Set([...before.keys(), ...after.keys()])].sort().map(id => ({
      id, before: before.get(id)?.status || 'missing', after: after.get(id)?.status || 'missing',
      name: (after.get(id) || before.get(id)).name,
    })).filter(r => r.before !== r.after);
    const output = makeDir('compare');
    save(output, 'changes.json', { previous: previous.summary.sourceSha, current: current.summary.sourceSha,
      previousWasm: previous.summary.wasm, currentWasm: current.summary.wasm, changes });
    console.log(output, '누락', changes.filter(r => r.after === 'missing').length, '추가', changes.filter(r => r.before === 'missing').length, '전체 차이', changes.length);
    return printResult(current.summary) || (changes.some(r => r.after === 'missing' || r.before === 'missing') ? 2 : 0);
  }
  if (mode === 'caret') {
    const { replay } = await import('./feature-review/caret.mjs');
    const output = makeDir('caret');
    console.log(output);
    return replay(output, dir);
  }
  const requested = values.only === undefined ? null : values.only.split(',').map(s => s.trim());
  if (requested?.some(id => !catalog.some(g => g.id === id))) throw new Error('알 수 없는 기능 ID ' + values.only);
  if (mode !== 'plan' && process.platform === 'win32' && process.env.REVIEW_CAPPED_PID !== String(process.ppid)) {
    const child = spawnSync('py', ['-3.11','-B','-I','scripts/hidden-desktop.py','--timeout','7200','--watch','chrome-headless-shell.exe',
      '--','powershell.exe','-NoProfile','-File','scripts/feature-review/capped.ps1', ...process.argv.slice(2)], { windowsHide: true, stdio: 'inherit' });
    if (child.error) throw child.error;
    return child.status ?? 2;
  }
  if (mode === 'browser') {
    if (dir && !['7','679'].includes(dir)) throw new Error('화면 검토에는 7 또는 679만 지정할 수 있습니다.');
    process.env.REVIEW_CARET = dir || 'ui';
    const { browser } = await import('./feature-review/browser.mjs');
    return browser(makeDir('browser'));
  }
  const started = new Date().toISOString(), start = now();
  const groups = catalog.filter(g => !requested || requested.includes(g.id));
  const { issues, files, ui } = registered();
  const items = await inventory();
  const units = groups.flatMap(g => [...g.quick, ...(mode === 'quick' ? [] : g.more)].map(file => ({
    file, group: g.id, quick: g.quick.includes(file), sha256: fs.existsSync(file) ? hashFile(file) : null,
  })));
  const environment = sourceInfo();
  if (environment.studioSha !== environment.wasm) issues.push('Studio와 기본 WASM의 지문이 다르거나 확인되지 않습니다.');
  const plan = { schema: 1, mode, started, groups, issues, units, unitSha: hashIds(units.map(u => u.file)),
    environment, inventory: items, inventorySha: hashIds(items.map(i => i.key)), ui };
  console.log('기능', groups.length, '전체 등록', files.length, '선택', units.length, '경로·명령', items.length);
  if (mode === 'plan') {
    const output = makeDir(mode);
    save(output, 'plan.json', plan);
    for (const g of groups) console.log(g.id.padEnd(16), g.title, g.quick.length + '/' + (g.quick.length + g.more.length), '·', g.check);
    console.log(output);
    if (issues.length) console.error(issues.join('\n'));
    return issues.length ? 2 : 0;
  }
  let prior, priorTrace;
  if (values.from) {
    prior = verify(values.from);
    const p = prior.plan;
    if (p.mode !== 'quick' || prior.summary.problems.length || p.environment.sourceSha !== environment.sourceSha || p.environment.wasm !== environment.wasm
        || p.environment.node !== environment.node || p.inventorySha !== plan.inventorySha
        || p.units.some(u => !units.some(v => v.file === u.file && u.sha256 === v.sha256 && u.group === v.group))) throw new Error('같은 빌드·환경·시험 목록의 빠른 결과가 필요합니다.');
    priorTrace = loadJson(path.join(values.from,'trace.json'));
    const changed = checkInputs(priorTrace.inputs);
    if (changed.length) throw new Error(changed.join('\n'));
    plan.reused = { dir: path.relative('.', values.from), receipt: hashFile(path.join(values.from,'receipt.json')), files: prior.units.length };
  }
  const output = makeDir(mode);
  console.log(output);
  save(output, 'plan.json', plan);
  const isolated = prepare(output);
  const results = [], cases = [];
  for (const name of ['cases.jsonl', 'units.jsonl']) save(output, name, '');
  function append(name, record) {
    fs.appendFileSync(path.join(output, name + '.jsonl'), JSON.stringify(record) + '\n');
  }
  function emit(c) { cases.push(c); append('cases',c); }
  function finish(u) { results.push(u); append('units',u); }
  if (prior) {
    for (const c of prior.cases) emit({ ...c, reused: true });
    for (const u of prior.units) finish({ ...u, reused: true });
  }
  const todo = units.filter(u => !results.some(r => r.file === u.file));
  const setupEnd = now();
  async function work() {
    while (todo.length) {
      const unit = todo.shift();
      let result;
      try {
        if (!unit.sha256) throw new Error('시험 파일 없음');
        result = await execute(unit, isolated, emit);
      } catch (e) {
        result = { file: unit.file, group: unit.group, success: false, ids: 0, issues: [e.message] };
      }
      finish(result);
      const problem = !result.success || result.issues.length || result.total?.skipped || result.total?.todo;
      if (problem || results.length % 10 === 0 || !todo.length) console.log('[' + results.length + '/' + units.length + ']', unit.file, problem ? '확인 필요' : '완료', cases.length + '건');
    }
  }
  await Promise.all([work(), work()]);
  const runEnd = now();
  const trace = collectTrace(output);
  if (priorTrace) for (const key of ['inputs','calls','blocked']) trace[key].push(...priorTrace[key]);
  const end = sourceInfo();
  const changed = checkInputs(trace.inputs);
  if (end.sourceSha !== environment.sourceSha || end.wasm !== environment.wasm || end.studioSha !== environment.studioSha) {
    changed.push('실행 중 빌드·소스 변경 ' + Object.keys({ ...end.hashes, ...environment.hashes }).filter(f => end.hashes[f] !== environment.hashes[f]).join(', '));
  }
  if (hashFile(path.join(isolated, 'vendor/rhwp/pkg/rhwp_bg.wasm')) !== environment.wasm) changed.push('고정 WASM 지문 불일치');
  const timing = { setup: setupEnd - start, run: runEnd - setupEnd, check: now() - runEnd, reused: prior?.summary.timing ?? null };
  writeReport(output, plan, results, cases, trace, timing, changed);
  console.log(path.join(output, 'report.md'));
  return printResult(verify(output).summary);
}
try { process.exitCode = await main(); }
catch (e) { console.error(e.stack || e.message); process.exitCode = 2; }
