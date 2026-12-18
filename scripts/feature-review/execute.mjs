import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { run } from 'node:test';
import { digest, hashFile, hashIds } from './inventory.mjs';

const safe = value => String(value || '').replace(/(?:Bearer\s+|(?:token|key|password|secret)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi, '[가림]').slice(0, 1800);
const slash = file => file.replaceAll('\\', '/');
export function prepare(out) {
  const trace = path.join(out, 'trace');
  fs.mkdirSync(trace);
  const root = path.join(out, 'isolated');
  const pkg = path.join(root, 'vendor/rhwp/pkg');
  fs.mkdirSync(pkg, { recursive: true });
  fs.mkdirSync(path.join(root, 'data/docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config.json'), '{"users":[],"ai":{"enabled":false},"host":"127.0.0.1","port":0}');
  for (const file of ['package.json', 'config.example.json', ...fs.readdirSync('vendor/rhwp/pkg').map(f => 'vendor/rhwp/pkg/' + f)]) {
    if (fs.statSync(file).isFile()) fs.copyFileSync(file, path.join(root, file));
  }
  for (const key of Object.keys(process.env)) {
    if (/^(?:HWPX_COWORK_|RHWP_|REVIEW_|NODE_OPTIONS|OPENAI_|ANTHROPIC_|AZURE_OPENAI_|GEMINI_|GOOGLE_API_|BAZE_|CLAUDE_|CODEX_API_|.*_API_KEY$)/i.test(key)) delete process.env[key];
  }
  Object.assign(process.env, {
    REVIEW_PROJECT: process.cwd(), REVIEW_TRACE_DIR: trace, RHWP_PKG: pkg,
    HWPX_COWORK_CONFIG: path.join(root, 'config.json'), HWPX_COWORK_DATA_DIR: path.join(root, 'data'),
    HWPX_COWORK_AI_MOCK: '1', HWPX_COWORK_HOST: '127.0.0.1',
    NODE_OPTIONS: '--import=' + new URL('./observe.mjs', import.meta.url).href,
  });
  return root;
}

// 옛 API 시험 세 개는 끝에 root/config.json과 data/docs의 시각까지 검사한다.
// 그 두 경로를 읽는 root 바인딩만 임시 사본으로 돌린다. 서버와 판정 코드는 원본 것을 쓴다.
function entryFor(file, root) {
  if (!/^tests\/api_(live|cr|resolve)\.mjs$/.test(file)) return file;
  const code = fs.readFileSync(file, 'utf8');
  const rewritten = code.replace(/, root \} from '\.\/helpers\/server\.mjs';/, "} from './helpers/server.mjs';\nconst root = " + JSON.stringify(root) + ';')
    .replace(/(from ['"]|import\(['"])(\.\.?\/[^'"]+)/g, (_, start, spec) => start + pathToFileURL(path.resolve(path.dirname(file), spec)).href);
  if (!rewritten.includes('const root = ' + JSON.stringify(root))) throw new Error('시험의 root 분리 실패 ' + file);
  const name = path.join(root, path.basename(file));
  fs.writeFileSync(name, rewritten, { flag: 'wx' });
  return name;
}

export function eventState(data, passed) {
  const error = data.details?.error;
  if (data.skip || data.todo) return { status: 'unverified', reason: data.skip ? 'SKIP' : 'TODO', detail: safe(data.skip || data.todo) };
  if (passed) return { status: 'pass' };
  const cancelled = ['cancelledByParent', 'aborted', 'testTimeoutFailure'].includes(error?.failureType);
  return { status: cancelled ? 'unverified' : 'fail', reason: error?.failureType || 'error',
    detail: safe(error?.cause?.stack || error?.cause || error?.message || error) };
}

export async function execute(unit, root, emit) {
  const start = performance.now();
  const file = unit.file, script = !file.endsWith('.test.mjs');
  const entry = entryFor(file, root);
  const ids = [], issues = [], stack = [];
  let stderr = '', stdout = '', total, fileEvent, summary;
  function write(name, location, ms, result) {
    const id = file + '#' + digest(JSON.stringify([location, name])).slice(0, 24);
    ids.push(id);
    emit({ unit: file, group: unit.group, id, name, location, ms: Math.round(ms * 1000) / 1000, ...result });
  }
  const stream = run({ files: [entry], concurrency: 1, timeout: 240_000 });
  for await (const { type, data } of stream) {
    if (type === 'test:stderr') stderr = (stderr + data.message).slice(-4000);
    if (type === 'test:stdout') stdout = (stdout + data.message).slice(-4000);
    if (type === 'test:summary') {
      if (data.file) total = data.counts;
      else summary = data;
    }
    if (type === 'test:start') {
      stack.length = data.nesting;
      stack.push(data.name);
    }
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const passed = type === 'test:pass';
    if (data.nesting === 0 && (data.name === entry || data.name === path.resolve(entry) || slash(data.name) === slash(path.relative('.', entry)))) {
      fileEvent = { passed, data };
      continue;
    }
    if (data.details?.type === 'suite') {
      if (!passed) issues.push('suite 실패 ' + safe(data.name));
      continue;
    }
    const name = [...stack.slice(0, data.nesting), data.name].join(' → ');
    const loc = (path.resolve(data.file || '') === path.resolve(entry) ? file : slash(path.relative('.', data.file || ''))) + ':' + data.line + ':' + data.column;
    write(name, loc, data.details.duration_ms, eventState(data, passed));
  }
  if (!summary) issues.push('시험 종료 기록 누락');
  if (script) {
    const checks = /(?:^|\s)(\d+)개 (?:통과|확인)\s*$/m.exec(stdout.trim())?.[1];
    const passed = summary?.success && fileEvent?.passed;
    const result = passed && Number(checks) > 0 ? { status: 'pass', checks: Number(checks) }
      : { status: passed ? 'unverified' : 'fail', reason: 'API 시나리오', detail: safe(stderr || stdout || '완료 개수 누락') };
    write(path.parse(file).name, file, performance.now() - start, result);
  } else {
    if (fileEvent && !fileEvent.passed) issues.push('실행 오류 ' + safe(stderr || stdout || fileEvent.data.details.error?.message));
    if (!ids.length) issues.push('등록된 사례 0건');
    if (!total || total.tests !== ids.length) issues.push('Node 집계와 사례 수 불일치 ' + (total?.tests ?? '없음') + '/' + ids.length);
  }
  if (ids.length !== new Set(ids).size) issues.push('중복 사례 ID');
  if (hashFile(file) !== unit.sha256) issues.push('실행 중 시험 소스 변경');
  return { file, group: unit.group, ms: Math.round(performance.now() - start), total, ids: ids.length, idSha: hashIds(ids),
    success: summary?.success === true, issues, ...(summary?.success ? {} : { error: safe(stderr) }) };
}

export function collectTrace(out) {
  const trace = path.join(out, 'trace');
  const inputs = new Map(), calls = new Map(), blocked = new Set();
  for (const f of fs.readdirSync(trace)) {
    const text = fs.readFileSync(path.join(trace, f), 'utf8');
    for (const line of text.trim().split('\n').filter(Boolean)) {
      const r = JSON.parse(line);
      if (r.blocked) blocked.add(r.unit + ' ' + r.blocked);
      if (r.input) inputs.set(JSON.stringify(r), r);
      if (r.key) calls.set(JSON.stringify(r), r);
    }
  }
  return { inputs: [...inputs.values()], calls: [...calls.values()], blocked: [...blocked] };
}
