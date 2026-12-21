// [hwpx-cowork] 2026-12-19 L6 기관 서식 엔진 평가 서비스(server/agency-eval-service.js) — 임시 서버·모의 AI·합성 문서(가상 기관 A)만.
//  ① skill_save 영수증 evaluation:queued → 뒤에서 끝나 GET done·summary · 기록 파일 · features.skillEval · guide 한 줄
//  ② 화면에서 지침만 고친 판(묶음 sha 같음) = 다시 돌리지 않음 · POST(force 없음) = 그 결과 · POST force = 다시
//  ③ skill_update(묶음이 바뀜) 영수증 queued · 사용자 평가 PUT·GET(묶음이 바뀌면 stale) · 거절 꼴 · 남의 개인 skill 은 404
//  ④ read(view='skill_eval') 글 · skill 지우면 기록·사용자 평가도 지워짐
//  ⑤ 시간 한도(짧게) = failed·timeout, 자식이 남지 않음 · ⑥ 서버를 끄면(강제 종료) 자식이 남지 않음 — ⑤⑥ 은 Windows 프로세스 표(CIM)로 본다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const SAVE = (name) => ({ op: 'skill_save', name, instructions: '## 톤앤매너\n- 개조식',
  frame: { regions: [{ from: 's0/p0', name: '머리 상자' }, { from: 's0/p2', name: '본문 묶음' }, { from: 's0/p11', name: '향후 계획과 표' }] },
  styles: [{ name: `${name} 1수준`, from: 's0/p2' }, { name: `${name} 2수준`, from: 's0/p3' }, { name: `${name} 3수준`, from: 's0/p4' }, { name: `${name} 참고`, from: 's0/p5' }] });

async function call(srv, who, p, { method = 'GET', body } = {}) {
  const r = await fetch(`${srv.base}${p}`, { method, headers: { Authorization: `Bearer ${srv.tokens[who]}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
  const data = await r.json().catch(() => null);
  return { status: r.status, data };
}
async function waitFor(srv, who, sid, statuses, ms = 180000) {
  const until = Date.now() + ms; let last;
  while (Date.now() < until) {
    last = await call(srv, who, `/api/skills/${sid}/evaluation`);
    if (statuses.includes(last.data?.status)) return last.data;
    await sleep(250);
  }
  throw new Error(`평가가 ${statuses.join('|')} 가 되지 않았습니다: ${JSON.stringify(last?.data).slice(0, 600)}`);
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/**
 * 서버(pid) 아래 평가 작업자와 그 임시 서버의 pid 를 찾는다(Windows CIM — PowerShell 하나가 150ms 마다 본다).
 * 작업자를 찾고 그 아래 임시 서버(server\index.js)도 찾으면, 또는 찾았던 작업자가 끝나면 그때까지 본 pid 를 돌려준다
 */
function watchEvalPids(serverPid, seconds = 60) {
  const ps = `$p=${serverPid}; $w=$null; $c=$null; $until=(Get-Date).AddSeconds(${seconds});
while ((Get-Date) -lt $until) {
  if (-not $w) { $w = Get-CimInstance Win32_Process -Filter "ParentProcessId=$p" | Where-Object { $_.CommandLine -like '*agency-eval-worker*' } | Select-Object -First 1 }
  if ($w) {
    if (-not $c) { $c = Get-CimInstance Win32_Process -Filter "ParentProcessId=$($w.ProcessId)" | Where-Object { $_.CommandLine -like '*index.js*' } | Select-Object -First 1 }
    if ($c) { break }
    if (-not (Get-Process -Id $w.ProcessId -ErrorAction SilentlyContinue)) { break }
  }
  Start-Sleep -Milliseconds 150
}
$o = @{ worker = $(if ($w) { [int]$w.ProcessId } else { 0 }); server = $(if ($c) { [int]$c.ProcessId } else { 0 }) }; $o | ConvertTo-Json -Compress`;
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => { out += d; });
    child.on('exit', () => { try { resolve(JSON.parse(out.trim().split(/\r?\n/).pop())); } catch { resolve({ worker: 0, server: 0 }); } });
  });
}
async function allGone(pids, ms = 20000) {
  const until = Date.now() + ms;
  while (Date.now() < until) { if (pids.every((p) => !alive(p))) return true; await sleep(200); }
  return pids.every((p) => !alive(p));
}

test('엔진 평가 서비스: 저장 뒤 자동 · 캐시 · 다시 평가 · 사용자 평가 · MCP 보기 · 지우기', { timeout: 600000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, agencyEval: { auto: true } } });   // [hwpx-cowork] 2026-12-19 INT: 받침 서버가 자동 평가를 기본으로 끔 — 이 시험은 자동 평가를 본다
  let m = null;
  try {
    assert.equal(srv.config.features.skillEval, true, JSON.stringify(srv.config.features));
    const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
    m = await connectV3(srv, 'a', { agent: '시험', session: 'evalSvc1' });
    // guide(고치기 장면)에 엔진 평가 사실 한 줄
    const guide = await m.read(ex.id, { view: 'guide', id: 'skill:learn' });
    assert.match(typeof guide === 'string' ? guide : JSON.stringify(guide), /skill_eval/);
    // ① 저장 → 영수증 queued(기다리지 않는다)
    const saved = await m.edit(ex.id, [SAVE('가상A 평가')]);
    const k = saved.skills[0];
    assert.equal(k.saved, true, JSON.stringify(saved).slice(0, 400));
    const sid = k.skill.id;
    assert.equal(k.evaluation?.status, 'queued', JSON.stringify(k.evaluation));
    assert.match(k.evaluation.note, /read\(view='skill_eval'\)/);
    const first = await waitFor(srv, 'a', sid, ['done', 'failed']);
    assert.equal(first.status, 'done', JSON.stringify(first).slice(0, 800));
    assert.equal(first.skill.id, sid); assert.match(first.skill.sha256, /^[0-9a-f]{64}$/); assert.equal(first.skill.version, 1);
    assert.equal(first.stale, false); assert.equal(first.trigger, 'auto'); assert.ok(Number.isFinite(first.ms));
    assert.equal(first.result.summary.regions, 3); assert.equal(first.result.summary.regions_same, 3);
    assert.deepEqual(first.result.regions.map((g) => g.name), ['머리 상자', '본문 묶음', '향후 계획과 표']);
    assert.ok(first.result.regions.every((g) => Array.isArray(g.diffs) && g.diff_kinds && typeof g.diff_kinds === 'object'));
    assert.equal(first.canRun, true);
    const evalDir = path.join(srv.dataDir, 'chat', 'skills', 'eval');
    assert.ok(fs.existsSync(path.join(evalDir, `${sid}.v1.json`)), fs.existsSync(evalDir) ? fs.readdirSync(evalDir).join(',') : '폴더 없음');
    const full = await call(srv, 'a', `/api/skills/${sid}/evaluation?full=1`);
    assert.ok(Array.isArray(full.data.result.regions[0].diffs) && full.data.result.regions[0].page_parts, '전체 결과');
    // 같은 길 /api/chat/skills/:sid/evaluation 도
    assert.equal((await call(srv, 'a', `/api/chat/skills/${sid}/evaluation`)).data.status, 'done');

    // ② 화면에서 지침만 고친 판(묶음 그대로) — 다시 돌리지 않는다
    const put = await call(srv, 'a', `/api/chat/skills/${sid}`, { method: 'PUT', body: { instructions: '## 톤앤매너\n- 개조식\n- 짧게' } });
    assert.equal(put.status, 200, JSON.stringify(put.data));
    const v2 = await call(srv, 'a', `/api/skills/${sid}/evaluation`);
    assert.equal(v2.data.status, 'done'); assert.equal(v2.data.skill.version, 2); assert.equal(v2.data.evaluatedVersion, 1);
    // 다시 평가(force 없음) = 그 결과의 status, 다시 돌리지 않음
    const again = await call(srv, 'a', `/api/skills/${sid}/evaluation`, { method: 'POST', body: {} });
    assert.equal(again.status, 202); assert.equal(again.data.status, 'done'); assert.equal(again.data.cached, true);
    assert.deepEqual(fs.readdirSync(evalDir).filter((n) => n.startsWith(sid)).sort(), [`${sid}.v1.json`]);
    // force = 다시(사람이 누름 — 판 2 의 기록)
    const forced = await call(srv, 'a', `/api/skills/${sid}/evaluation`, { method: 'POST', body: { force: true } });
    assert.equal(forced.status, 202); assert.equal(forced.data.status, 'queued');
    const second = await waitFor(srv, 'a', sid, ['done', 'failed']);
    assert.equal(second.status, 'done'); assert.equal(second.trigger, 'manual'); assert.equal(second.evaluatedVersion, 2);
    assert.ok(fs.existsSync(path.join(evalDir, `${sid}.v2.json`)), '앞 판 기록도 남고 새 판 기록');
    assert.ok(fs.existsSync(path.join(evalDir, `${sid}.v1.json`)));
    assert.equal((await call(srv, 'a', `/api/skills/${sid}/evaluation`, { method: 'POST', body: { force: 'yes' } })).status, 400, 'force 꼴');

    // ③ 사용자 평가(선택) — 고칠 수 있는 사람만, 판을 올리지 않는다
    const rv = await call(srv, 'a', `/api/skills/${sid}/evaluation/review`, { method: 'PUT', body: { overall: 'issues', items: [{ region: 2, verdict: 'wrong', note: '표 테두리가 예시와 다르다' }, { region: 1, verdict: 'ok' }] } });
    assert.equal(rv.status, 200, JSON.stringify(rv.data));
    assert.equal(rv.data.review.overall, 'issues'); assert.equal(rv.data.review.by, srv.users.a.name); assert.equal(rv.data.review.stale, false);
    assert.deepEqual(rv.data.review.items.map((x) => [x.region, x.verdict]), [[1, 'ok'], [2, 'wrong']]);
    const withReview = await call(srv, 'a', `/api/skills/${sid}/evaluation`);
    assert.equal(withReview.data.review.items.length, 2); assert.equal(withReview.data.skill.version, 2, '사용자 평가는 skill 판을 올리지 않는다');
    for (const bad of [{ overall: 'meh' }, { items: [{ region: 9, verdict: 'ok' }] }, { items: [{ region: 1, verdict: 'bad' }] }, { items: [{ region: 1, verdict: 'ok', note: 'ㄱ'.repeat(501) }] }, { items: {} }]) {
      const r = await call(srv, 'a', `/api/skills/${sid}/evaluation/review`, { method: 'PUT', body: bad });
      assert.equal(r.status, 400, JSON.stringify(bad)); assert.equal(r.data.error, 'BAD_REVIEW');
    }
    // 남의 개인 skill — 읽기·실행·평가 모두 404(있는지도 드러내지 않는다)
    for (const [method, p, body] of [['GET', '', undefined], ['POST', '', {}], ['PUT', '/review', { overall: 'ok' }]]) {
      const r = await call(srv, 'b', `/api/skills/${sid}/evaluation${p}`, { method, body });
      assert.equal(r.status, 404, `${method} ${p}: ${JSON.stringify(r.data)}`);
    }
    // 기본 제공 skill = 평가 대상 아님
    const bi = await call(srv, 'a', `/api/skills/${encodeURIComponent('b:개조식')}/evaluation`);
    if (bi.status === 200) { assert.equal(bi.data.status, 'none'); assert.equal(bi.data.supported, false); }

    // skill_update(묶음이 바뀜) → 영수증 queued → 끝나면 사용자 평가가 stale(앞 묶음에 남긴 평가)
    const upd = await m.edit(ex.id, [{ op: 'skill_update', skill: sid, append: { section: '반드시 쓰는 문구', lines: ['문서 끝에 「끝.」'] } }]);
    const u = upd.skills[0];
    assert.equal(u.saved, true, JSON.stringify(upd).slice(0, 600));
    assert.ok(['queued', 'done'].includes(u.evaluation?.status), JSON.stringify(u.evaluation));
    const third = await waitFor(srv, 'a', sid, ['done', 'failed']);
    assert.equal(third.status, 'done'); assert.equal(third.skill.version, 3);
    if (third.skill.sha256 !== second.skill.sha256) assert.equal(third.review.stale, true, '묶음이 바뀐 뒤의 사용자 평가 = stale');

    // ④ MCP 보기
    const text = await m.read(ex.id, { view: 'skill_eval', id: sid });
    assert.equal(typeof text, 'string', JSON.stringify(text).slice(0, 300));
    assert.match(text, /엔진 평가 — 「가상A 평가」/); assert.match(text, /영역 3개: 같음 3/); assert.match(text, /사용자 평가\(/);
    await assert.rejects(m.read(ex.id, { view: 'skill_eval' }), /지정된 기관 서식 skill 이 없다/);
    // skill 지우기 = 기록·사용자 평가도
    const del = await call(srv, 'a', `/api/chat/skills/${sid}`, { method: 'DELETE' });
    assert.equal(del.status, 200, JSON.stringify(del.data));
    assert.deepEqual(fs.readdirSync(evalDir).filter((n) => n.startsWith(sid)), [], '지운 skill 의 평가 기록이 남지 않는다');
    assert.equal((await call(srv, 'a', `/api/skills/${sid}/evaluation`)).status, 404);
  } finally { if (m) await m.close(); await srv.stop(); }
});

test('엔진 평가 서비스: 시간 한도 = failed·timeout, 자식이 남지 않음', { timeout: 300000, skip: process.platform !== 'win32' && 'Windows 프로세스 표로 본다' }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, agencyEval: { auto: true, autoTimeoutMs: 2500, graceMs: 0 } } });
  let m = null;
  try {
    const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
    m = await connectV3(srv, 'a', { agent: '시험', session: 'evalSvc2' });
    const watching = watchEvalPids(srv.child.pid, 30);
    await sleep(1200);   // PowerShell 이 뜰 때까지
    const saved = await m.edit(ex.id, [SAVE('가상A 시간')]);
    const sid = saved.skills[0].skill.id;
    assert.equal(saved.skills[0].evaluation?.status, 'queued');
    const st = await waitFor(srv, 'a', sid, ['done', 'failed'], 60000);
    assert.equal(st.status, 'failed', JSON.stringify(st).slice(0, 400)); assert.equal(st.error, 'timeout');
    const pids = await watching;
    assert.ok(pids.worker > 0, `평가 작업자를 보지 못했다: ${JSON.stringify(pids)}`);
    assert.ok(await allGone([pids.worker, pids.server].filter(Boolean)), `남은 자식: ${JSON.stringify(pids)}`);
    // 서버·저장 흐름은 그대로 — 같은 묶음은 다시 돌리지 않고(실패 기록) 사람은 force 로 다시
    const again = await call(srv, 'a', `/api/skills/${sid}/evaluation`, { method: 'POST', body: {} });
    assert.equal(again.data.status, 'failed'); assert.equal(again.data.cached, true);
    assert.match(await m.read(ex.id, { view: 'skill_eval', id: sid }), /시간 한도/);
  } finally { if (m) await m.close(); await srv.stop(); }
});

test('엔진 평가 서비스: 서버를 끄면(강제 종료) 평가 작업자·임시 서버가 남지 않음', { timeout: 300000, skip: process.platform !== 'win32' && 'Windows 프로세스 표로 본다' }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, agencyEval: { auto: true } } });   // [hwpx-cowork] 2026-12-19 INT: 받침 서버가 자동 평가를 기본으로 끔 — 이 시험은 자동 평가를 본다
  let m = null; let pids = { worker: 0, server: 0 };
  try {
    const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
    m = await connectV3(srv, 'a', { agent: '시험', session: 'evalSvc3' });
    const watching = watchEvalPids(srv.child.pid, 40);
    await sleep(1200);
    const saved = await m.edit(ex.id, [SAVE('가상A 끄기')]);
    assert.equal(saved.skills[0].evaluation?.status, 'queued');
    pids = await watching;
    assert.ok(pids.worker > 0 && pids.server > 0, `작업자·임시 서버를 보지 못했다: ${JSON.stringify(pids)}`);
  } finally { if (m) await m.close(); await srv.stop(); }
  assert.ok(await allGone([pids.worker, pids.server]), `서버를 끈 뒤 남은 자식: ${JSON.stringify(pids)} alive=${[pids.worker, pids.server].map(alive)}`);
});

test('엔진 평가 서비스: config.agencyEval.enabled:false(자식 프로세스를 쓰지 않는 서버) = 길·보기·영수증 칸이 생기지 않음 · auto:false = 자동만 끔', { timeout: 300000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, agencyEval: { enabled: false } } });
  let m = null;
  try {
    assert.equal(srv.config.features.agencySkill, true); assert.equal('skillEval' in srv.config.features, false, JSON.stringify(srv.config.features));
    const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
    m = await connectV3(srv, 'a', { agent: '시험', session: 'evalSvc4' });
    const read = (await m.tools()).find((t) => t.name === 'read');
    assert.doesNotMatch(JSON.stringify(read.inputSchema), /skill_eval/);
    const saved = await m.edit(ex.id, [SAVE('가상A 끔')]);
    assert.equal(saved.skills[0].saved, true); assert.equal('evaluation' in saved.skills[0], false);
    assert.equal((await call(srv, 'a', `/api/skills/${saved.skills[0].skill.id}/evaluation`)).status, 404);
    assert.doesNotMatch(String(await m.read(ex.id, { view: 'guide', id: 'skill:learn' })), /skill_eval/);
  } finally { if (m) await m.close(); await srv.stop(); }
  // auto:false — 저장은 평가를 띄우지 않고(영수증에 칸 없음) 사람이 POST 로 돌린다
  const srv2 = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, agencyEval: { auto: false } } });
  try {
    assert.equal(srv2.config.features.skillEval, true);
    const ex = await uploadDoc(srv2.base, srv2.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
    m = await connectV3(srv2, 'a', { agent: '시험', session: 'evalSvc5' });
    const saved = await m.edit(ex.id, [SAVE('가상A 수동')]);
    const sid = saved.skills[0].skill.id;
    assert.equal('evaluation' in saved.skills[0], false, JSON.stringify(saved.skills[0].evaluation));
    assert.equal((await call(srv2, 'a', `/api/skills/${sid}/evaluation`)).data.status, 'none');
    const r = await call(srv2, 'a', `/api/skills/${sid}/evaluation`, { method: 'POST', body: {} });
    assert.equal(r.status, 202); assert.equal(r.data.status, 'queued');
    assert.equal((await waitFor(srv2, 'a', sid, ['done', 'failed'])).status, 'done');
  } finally { if (m) await m.close(); await srv2.stop(); }
});
