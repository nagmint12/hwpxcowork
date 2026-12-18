import fs from 'node:fs';
import path from 'node:path';
import { digest, hashFile, hashIds } from './inventory.mjs';

export const loadJson = name => JSON.parse(fs.readFileSync(name, 'utf8'));
export const loadLines = name => fs.readFileSync(name, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
export const save = (dir, name, data) => fs.writeFileSync(path.join(dir, name), typeof data === 'string' ? data : JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
export const count = rows => ({
  pass: rows.filter(r => r.status === 'pass').length, fail: rows.filter(r => r.status === 'fail').length,
  unverified: rows.filter(r => r.status === 'unverified').length,
});
export const labels = { pass: '통과', fail: '실패', unverified: '미검증' };
const escape = s => String(s).replaceAll('|','\\|').replace(/[\r\n]+/g,' ');
const seconds = n => (n / 1000).toFixed(1);
const cell = s => String(s ?? '').replace(/[\r\n\t]/g, ' ').replace(/^[=+@-]/, "'$&");
const tsv = rows => '\ufeff' + rows.map(row => row.map(cell).join('\t')).join('\r\n') + '\r\n';

export function assess(plan, units, cases, issues = []) {
  const problems = [...plan.issues, ...issues];
  const expected = new Map(plan.units.map(u => [u.file, u]));
  const results = new Map();
  if (!expected.size || expected.size !== plan.units.length || hashIds(expected.keys()) !== plan.unitSha) problems.push('계획의 ID 개수 또는 지문 오류');
  for (const u of units) {
    if (results.has(u.file) || !expected.has(u.file)) problems.push('중복 또는 추가 시험 ' + u.file);
    results.set(u.file, u);
  }
  const rows = new Map();
  for (const c of cases) {
    if (!expected.has(c.unit) || expected.get(c.unit)?.group !== c.group || !c.id?.startsWith(c.unit + '#') || !Object.hasOwn(labels, c.status)) problems.push('계획과 다른 사례 ' + c.id);
    if (!rows.has(c.unit)) rows.set(c.unit, []);
    rows.get(c.unit).push(c);
  }
  const files = plan.units.map(({ file, group }) => {
    const u = results.get(file);
    const these = rows.get(file) ?? [];
    const ids = these.map(c => c.id);
    const errors = [...(u?.issues || [])];
    if (!u || !ids.length || u.ids !== ids.length || u.idSha !== hashIds(ids) || u.group !== group || new Set(ids).size !== ids.length) errors.push('사례 누락·중복 또는 지문 불일치');
    const counts = count(these);
    if (u?.success === false && !counts.fail && !counts.unverified) errors.push('실행이 정상적으로 끝나지 않음');
    const status = counts.fail ? 'fail' : errors.length || counts.unverified ? 'unverified' : 'pass';
    return { file, group, ...counts, status, errors, ms: u?.ms ?? 0 };
  });
  const groups = plan.groups.map(g => {
    const tests = files.filter(u => u.group === g.id);
    const counts = count(tests);
    return { id: g.id, title: g.title, files: tests.length, ...count(cases.filter(c => c.group === g.id)),
      status: counts.fail ? 'fail' : !tests.length || counts.unverified ? 'unverified' : 'pass', ms: tests.reduce((n,t) => n+t.ms, 0) };
  });
  const fileCounts = count(files);
  return { status: fileCounts.fail ? 'fail' : problems.length || fileCounts.unverified ? 'unverified' : 'pass',
    problems, files, groups, cases: count(cases), fileCounts, groupCounts: count(groups), caseSha: hashIds(cases.map(c => c.id)) };
}

function observe(plan, trace) {
  const byId = new Map();
  for (const r of trace.calls) {
    const key = r.key.replace(/^http:[A-Z]+ (\/mcp(?:\/|$))/, 'http:ALL $1');
    if (!byId.has(key)) byId.set(key, new Set());
    byId.get(key).add(r.unit + ' (' + r.status + ')');
  }
  return plan.inventory.map(item => ({ ...item, hits: [...(byId.get(item.key) ?? [])].sort() }));
}

export function writeReport(dir, plan, units, cases, trace, timing, issues = []) {
  const summary = assess(plan, units, cases, [...issues, ...trace.blocked.map(line => '접근 차단 ' + line)]);
  const coverage = observe(plan, trace);
  const http = coverage.filter(r => r.key.startsWith('http:'));
  const mcp = coverage.filter(r => r.key.startsWith('hwpx:'));
  const hit = rows => rows.filter(r => r.hits.length).length;
  summary.observed = { http: hit(http), httpTotal: http.length, hwpx: hit(mcp), hwpxTotal: mcp.length };
  Object.assign(summary, { mode: plan.mode, started: plan.started, timing, wasm: plan.environment.wasm, sourceSha: plan.environment.sourceSha });
  save(dir, 'summary.json', summary);
  save(dir, 'trace.json', trace);
  save(dir, 'features.tsv', tsv([['기능 ID','관련 묶음','이름·조건','근거','호출 관측 (성공 판정과 별개)','빠른 검토'],
    ...coverage.map(i => [i.key, i.group, i.label, i.source, i.hits.join(', ') || '개별 동작 미확인', 'npm run review:quick -- --only ' + i.group])]));
  save(dir, 'cases.tsv', tsv([['묶음','상태','사례 ID','검사','코드 위치','밀리초','이유','상세'],
    ...cases.map(c => [c.group, labels[c.status], c.id, c.name, c.location, c.ms, c.reason, c.detail])]));
  const c = summary.cases, g = summary.groupCounts;
  const lines = ['# HWPX Cowork 기능 검토', '',
    '**' + labels[summary.status] + '** · ' + plan.mode + ' · ' + plan.started + ' · ' + plan.environment.node + ' (' + plan.environment.platform + ')', '',
    '선택한 ' + plan.groups.length + '개 묶음 중 통과 ' + g.pass + ', 실패 ' + g.fail + ', 미검증 ' + g.unverified + '입니다. '
    + plan.units.length + '개 파일의 사례는 통과 ' + c.pass + ', 실패 ' + c.fail + ', 미검증 ' + c.unverified + '입니다.',
    '', '준비 ' + seconds(timing.setup) + '초, 실행 ' + seconds(timing.run) + '초, 검산 ' + seconds(timing.check) + '초입니다. 묶음 시간은 파일별 소요 시간의 합입니다.',
    '', '임시 서버와 모의 AI를 사용했습니다. 독립 API 시나리오 하나는 내부 확인 수와 관계없이 한 건으로 셉니다. 실제 화면·한/글·유료 AI·외부 계정·운영 서버는 이 수에 포함하지 않습니다.',
    '', 'WASM `' + summary.wasm + '` · 웹 `' + plan.environment.web + '`',
    '', '[사례별 결과](cases.tsv) · [기능별 호출과 실행 명령](features.tsv) · [계획·환경·시험 지문](plan.json) · [입력 지문·호출 기록](trace.json)', '',
    '## 먼저 확인할 항목', ''];
  const flags = [...summary.problems, ...summary.files.flatMap(f => f.errors.map(e => f.file + ' ' + e)),
    ...cases.filter(r => r.status !== 'pass').map(r => labels[r.status] + ' · ' + r.location + ' · ' + r.name + ' · ' + (r.reason || '') + ' ' + (r.detail ?? '').split('\n').slice(0,3).join(' '))];
  if (flags.length === 0) lines.push('선택한 자동 시험에서 실패나 미검증 항목이 없었습니다.');
  for (const s of flags.slice(0,50)) lines.push('- ' + escape(s).slice(0,480));
  if (flags.length > 50) lines.push('', '나머지 항목은 사례별 결과와 summary.json에 있습니다.');
  lines.push('', '## 기능별 판정', '', '| ID | 항목 | 판정 | 파일 | 통과 | 실패 | 미검증 | 초 |', '|---|---|---|---:|---:|---:|---:|---:|');
  for (const row of summary.groups) lines.push('| ' + [row.id, row.title, labels[row.status], row.files, row.pass, row.fail, row.unverified, seconds(row.ms)].join(' | ') + ' |');
  lines.push('', '## 실행 경로와 남은 확인', '',
    '서버 경로 ' + http.length + '개 중 ' + hit(http) + '개, HWPX MCP 도구·보기·연산 ' + mcp.length + '개 중 ' + hit(mcp) + '개의 요청을 관측했습니다. 오류 응답도 포함합니다. 내부 호출이나 HTTP 이외 경로는 이 숫자에 잡히지 않습니다.',
    '', 'features.tsv는 관련 묶음으로 들어가는 색인입니다. 각 줄의 명령이 해당 메뉴나 경로를 모두 조작한다는 뜻은 아닙니다. 한/글 기준 679건은 별도의 과거 기록 검산입니다.',
    '', '기능 하나를 재현하려면 프로젝트 루트에서 `npm run review:full -- --only <ID>`를 실행하세요. 상세한 화면 확인과 독립 기준은 [검토 안내](../../docs/FEATURE_REVIEW.md)를 참고하세요.', '');
  save(dir, 'report.md', lines.join('\n'));
  const receipt = Object.fromEntries(['plan.json','cases.jsonl','units.jsonl','summary.json','trace.json','features.tsv','cases.tsv','report.md'].map(n => [n,hashFile(path.join(dir,n))]));
  save(dir, 'receipt.json', receipt);
  return summary;
}

export function verify(dir) {
  const receipt = loadJson(path.join(dir, 'receipt.json'));
  for (const name of ['plan.json','cases.jsonl','units.jsonl','summary.json','trace.json','features.tsv','cases.tsv','report.md']) {
    if (receipt[name] !== hashFile(path.join(dir,name))) throw new Error('결과 파일 지문 불일치 ' + name);
  }
  const plan = loadJson(path.join(dir, 'plan.json'));
  const cases = loadLines(path.join(dir,'cases.jsonl'));
  const units = loadLines(path.join(dir,'units.jsonl'));
  const summary = loadJson(path.join(dir,'summary.json'));
  const check = assess(plan,units,cases,summary.problems.filter(s => !plan.issues.includes(s)));
  for (const key of ['status','files','groups','cases','caseSha','groupCounts','fileCounts']) {
    if (digest(JSON.stringify(check[key])) !== digest(JSON.stringify(summary[key]))) throw new Error('재집계 불일치 ' + key);
  }
  return { plan, units, cases, summary };
}
