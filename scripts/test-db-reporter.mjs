// [hwpx-cowork] 2026-12-27 node --test 보고기 — 시험 하나마다 test-lab/runs.db 의 test_log 에 한 줄, 처음 보는 시험은 test-lab/catalog.db 에 번호(scripts/test-db.mjs). scripts/test-run.mjs 가 켠다.
import path from 'node:path'; import { TestLog } from './test-db.mjs';
const errText = (e) => { const c = e?.cause ?? e; return !c ? null : typeof c === 'string' ? c : [c.message ?? String(c), c.stack?.split('\n').filter((x) => /\.test\.mjs|hwpx_cowork/.test(x)).slice(0, 4).join('\n')].filter(Boolean).join('\n'); };
export default async function* report(source) {
  const log = new TestLog({ runId: Number(process.env.HWPX_TEST_RUN_ID) || null, command: process.argv.join(' '), source: 'node:test', purpose: process.env.HWPX_TEST_PURPOSE || null });
  const ends = new Map(); const names = new Map();   // 실제로 끝난 때(test:complete) · 파일마다 겹친 시험의 윗이름
  const key = (d) => [d.file, d.line, d.column, d.nesting, d.testNumber, d.name].join('|');
  try {
    for await (const { type, data: d } of source) {
      if (type === 'test:complete') { ends.set(key(d), Date.now()); continue; }
      if (type === 'test:start') { const l = names.get(d.file) || []; l.length = d.nesting; l[d.nesting] = d.name; names.set(d.file, l); continue; }
      if (type !== 'test:pass' && type !== 'test:fail') continue;
      // 파일 자체의 줄(시험이 하나도 없거나 파일이 열리다 죽었을 때 node 가 만든다): 통과는 시험이 아니므로 적지 않고, 실패는 '(파일 전체)'로
      const whole = d.nesting === 0 && d.file && path.resolve(d.name) === path.resolve(d.file); if (whole && type === 'test:pass') continue;
      const up = (names.get(d.file) || []).slice(0, d.nesting); const k = key(d); const at = ends.get(k) ?? Date.now(); ends.delete(k);
      const result = d.skip !== undefined ? 'skip' : d.todo !== undefined ? 'todo' : type === 'test:pass' ? 'pass' : 'fail';
      log.add({ file: d.file, name: whole ? '(파일 전체)' : [...up, d.name].join(' > '), depth: d.nesting, line: d.line, result, durationMs: d.details?.duration_ms ?? 0, finishedAt: at, error: type === 'test:fail' ? errText(d.details?.error) : null, method: /\.test\.mjs$/.test(d.file || '') ? null : process.env.HWPX_TEST_METHOD || null });
    }
  } finally { log.db.close(); }
  yield '';
}
