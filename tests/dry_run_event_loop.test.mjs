// [hwpx-cowork] 2026-12-21 P2-fix C0·C2 — 긴 dry_run 이 서버 이벤트 루프를 오래 붙잡지 않는다 · dry_run 한 호출 전체 한도 · status='pending' 보기 사본 기억.
//  12-20 23:24 운영: 실제 AI 의 첫 dry_run(op 151)이 흉내 멈춤 뒤 예시 넣기 미리 보기 고리(await 만 — 메모리에 있는 문서는 이벤트 루프에 돌아가지 않음)로
//  서버를 120초 넘게 붙잡아 감시가 서버를 다시 띄웠다. 같은 꼴을 합성 예시(tests/helpers/agency-fixtures.mjs — 실제 기관 문서 아님)로 만든다.
//  ① 흉내가 한도로 멈춘 dry_run 동안 다른 HTTP 요청이 답한다(가장 늦은 답 ≤ dry_run 시간의 절반·2초 가운데 큰 쪽) · 영수증은 그대로(쪽 구성 미리 본 결과 layout · 실패 없음)
//  ② dry_run 한 호출 전체 한도(config.verify.pages.dryTotalMs)를 넘으면 거절하지 않고 그때까지의 결과 + unchecked(확인 못 한 op)
//  ③ status='pending' 쪽 사실 보기: 같은 상태면 앞서 반영해 본 사본을 다시 쓰고(결과 같음), 상태가 바뀌면 다시 흉내 · 실패(한도로 멈춤)도 같은 상태 동안은 그대로 답한다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { makeAgency } from './helpers/agency-fixtures.mjs';
import { HwpxDoc } from '../engine/doc.js';

const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
/** 본문 문단 n 개짜리 합성 문서(빈 문서 틀 + '문단 i 가나다…') — 미리 보기 한 번이 문서 크기만큼 일하게 */
async function longBytes(n) {
  if (!n) return blankBytes();
  const d = await HwpxDoc.load(blankBytes());
  for (let i = 0; i < n; i++) d.insertParagraphAfter(0, i, `문단 ${i} ` + '가나다라마바사아자차'.repeat(6), { author: '준비' });
  d.acceptAll();
  return Buffer.from(await d.save());
}

/** 예시 skill 을 배우고 새 문서에 지정한 뒤 { srv, m, A, d, rid, aid } */
async function setup(t, pages = {}, paras = 0) {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true }, verify: { pages } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const ex = await uploadDoc(srv.base, srv.tokens.a, makeAgency('A').bytes, '가상A 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상A', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상A', instructions: '## 톤앤매너\n- 개조식' }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 400));
  const d = await uploadDoc(srv.base, srv.tokens.a, await longBytes(paras), '새 공고.hwpx');
  const turn = await A(`/api/docs/${d.id}/chat/send`, { method: 'POST', body: { text: '가상A 서식으로 새 공고를 써 줘', mode: 'edit', route: 'queue', skills: [(await A('/api/chat/skills')).skills.find((k) => k.name === '가상A').id] } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  const assigned = await m.edit(d.id, [{ op: 'skill_assign', skill: '가상A' }], { rid, attempt: 1 });
  const aid = /"attachment_id":"([^"]+)"/.exec(JSON.stringify(assigned))?.[1];
  assert.ok(aid, `skill_assign 이 묶음을 첨부로 붙였다 ${JSON.stringify(assigned).slice(0, 300)}`);
  return { srv, m, A, d, rid, aid };
}
const inserts = (aid, n) => Array.from({ length: n }, (_, i) => ({ op: 'insert_document', after: 's0/p0', attachment_id: aid, resource: 'agency/example.hwpx', from: i % 2 ? 's0/p6' : 's0/p2', to: i % 2 ? 's0/p10' : 's0/p5' }));

/** fn 이 도는 동안 0.1초마다 GET /api/config 를 묻는다 → { value, ms, maxPing, pings } */
async function whilePinging(A, fn) {
  let busy = true; let maxPing = 0; let pings = 0;
  // dry_run 이 도는 동안 보낸 물음은 답이 dry_run 뒤에 와도 센다(막힌 동안 보낸 물음은 dry_run 답과 함께 풀린다)
  const pinger = (async () => { while (busy) { const t = Date.now(); await A('/api/config'); maxPing = Math.max(maxPing, Date.now() - t); pings++; await new Promise((r) => setTimeout(r, 100)); } })();
  const t0 = Date.now();
  try { const value = await fn(); return { value, ms: Date.now() - t0, maxPing, pings }; }
  finally { busy = false; await pinger; }
}

test('C0: 흉내가 한도로 멈춘 긴 dry_run 동안에도 다른 요청이 답한다 — 영수증(layout·실패 없음)은 그대로', async (t) => {
  // 흉내 한도를 아주 작게 → 만들기 첫 단계에서 멈춤 → 저장 전 검사(만들어 보기) + 쪽 구성 미리 보기 길
  const { m, A, d, rid, aid } = await setup(t, { budgetMs: 1, checkBudgetMs: 1 }, Number(process.env.EVLOOP_PARAS) || 0);
  const ops = inserts(aid, Number(process.env.EVLOOP_OPS) || 40);
  const r = await whilePinging(A, () => m.edit(d.id, ops, { rid, attempt: 1, dryRun: true }));
  const out = r.value;
  t.diagnostic(`dry_run ${r.ms}ms · 다른 요청 ${r.pings}번 · 가장 늦은 답 ${r.maxPing}ms`);
  assert.ok(out.dry_run_id, '영수증에 dry_run_id');
  assert.ok(out.pages?.stopped, `흉내가 한도로 멈춘 길: ${JSON.stringify(out.pages).slice(0, 200)}`);
  assert.ok(!out.failed?.length, `만들기 실패 없음: ${JSON.stringify(out.failed)}`);
  assert.equal(out.layout?.length, ops.length, `예시 넣기 op 마다 미리 본 결과(layout): ${out.layout?.length}`);
  assert.ok(out.layout.every((x) => Array.isArray(x.labels) && x.labels.length), 'layout 마다 labels');
  assert.equal(out.unchecked, undefined, '한도 안에서 모두 확인했다');
  assert.ok(r.pings >= 1, `dry_run 동안 다른 요청이 답했다(${r.pings}번, ${r.ms}ms)`);
  assert.ok(r.maxPing <= Math.max(2000, r.ms * 0.5), `가장 늦은 답 ${r.maxPing}ms — dry_run ${r.ms}ms 동안 이벤트 루프가 막히지 않는다`);
});

test('C0: dry_run 한 호출 전체 한도를 넘으면 거절하지 않고 그때까지의 결과 + unchecked(확인 못 한 op)', async (t) => {
  const { m, d, rid, aid } = await setup(t, { dryTotalMs: 1 });
  const ops = inserts(aid, 6);
  const t0 = Date.now();
  const out = await m.edit(d.id, ops, { rid, attempt: 1, dryRun: true });
  assert.ok(out.dry_run_id && out.dry_run, '거절이 아니라 dry_run 영수증');
  assert.ok(out.pages?.stopped, '흉내는 한도로 멈춤');
  assert.ok(out.unchecked?.ops != null && /시간 한도/.test(out.unchecked.note), `확인 못 한 op 를 밝힌다: ${JSON.stringify(out.unchecked)}`);
  assert.ok(Date.now() - t0 < 30000, '오래 붙잡지 않는다');
  // 저장은 그대로 된다(저장 전 검사가 다시 본다)
  const saved = await m.edit(d.id, ops, { rid, attempt: 1 });
  assert.equal(saved.saved?.length, ops.length, JSON.stringify(saved).slice(0, 300));
});

test('C2: status=pending 쪽 사실 보기 — 같은 상태면 사본을 다시 쓰고(같은 결과), 상태가 바뀌면 다시 흉내', async (t) => {
  const { srv, m, d, rid, aid } = await setup(t);
  const admin = srv.api('admin');
  const pv = async () => (await admin('/api/admin/perf-cache')).dryReuse.pendingView;
  await m.edit(d.id, inserts(aid, 4), { rid, attempt: 1 });
  const s0 = await pv();
  const a = await m.read(d.id, { view: 'pages', status: 'pending' });
  const s1 = await pv();
  assert.equal(s1.miss - s0.miss, 1, '처음은 흉내');
  const b = await m.read(d.id, { view: 'pages', status: 'pending' });
  const s2 = await pv();
  assert.equal(s2.hit - s1.hit, 1, '같은 상태는 기억에서');
  assert.deepEqual(b, a, '기억에서 답해도 결과가 같다');
  // 상태가 바뀜(새 대기 제안) → 다시 흉내
  await m.edit(d.id, inserts(aid, 1), { rid, attempt: 1 });
  const c = await m.read(d.id, { view: 'pages', status: 'pending' });
  const s3 = await pv();
  assert.equal(s3.miss - s2.miss, 1, '대기 제안이 바뀌면 다시 흉내');
  assert.notDeepEqual(c, a, '새 제안이 든 결과');
});

test('C2: status=pending 보기가 한도로 실패하면 같은 상태 동안은 그 실패를 바로 답한다', async (t) => {
  const { srv, m, d, rid, aid } = await setup(t, { budgetMs: 1, checkBudgetMs: 1 });
  const admin = srv.api('admin');
  await m.edit(d.id, inserts(aid, 4), { rid, attempt: 1 });
  const s0 = (await admin('/api/admin/perf-cache')).dryReuse.pendingView;
  const fail1 = await m.read(d.id, { view: 'pages', status: 'pending' }).then(() => null, (e) => e);
  assert.equal(fail1?.code, 'PREVIEW_FAILED');
  const t0 = Date.now();
  const fail2 = await m.read(d.id, { view: 'pages', status: 'pending' }).then(() => null, (e) => e);
  assert.equal(fail2?.code, 'PREVIEW_FAILED');
  assert.match(fail2.message, /같은 상태에서 앞서 해 본 결과/);
  const s1 = (await admin('/api/admin/perf-cache')).dryReuse.pendingView;
  assert.equal(s1.failHit - s0.failHit, 1, '실패도 기억에서');
  assert.ok(Date.now() - t0 < 5000);
});

// ── 같은 프로세스 안에서 이벤트 루프 틈을 직접 잰다: 미리 보기 한 번이 무거운 문서(운영 30쪽 서식 — 한 번 약 1초)를 흉내 내려고
//    쪽 구성 미리 보기(agentPreviewStructure)에 동기 일 50ms 를 더한다. 예전 길은 미리 보기를 쉬지 않고 이어 돌려(30번 = 1.5초 넘게) 틈이 그만큼 벌어졌다.
test('C0: 무거운 미리 보기가 이어져도 dry_run 이 이벤트 루프를 0.7초 넘게 붙잡지 않는다(같은 프로세스 — 틈 직접 재기)', async (t) => {
  const os = await import('node:os');
  const { Service } = await import('../server/service.js');
  const { Store } = await import('../server/store.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-evloop-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, experiments: { agencySkill: true }, verify: { pages: { budgetMs: 1, checkBudgetMs: 1 } } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
  const docId = store.create({ fileName: 'evloop.hwpx', bytes: await longBytes(40), by: user.name }).id;
  const att = await service.addAttachment(docId, { name: '넣을 글.hwpx', bytes: await longBytes(6) }, user);
  const aid = att.aid || att.id || att.attachment?.aid;
  assert.ok(aid, `첨부 번호 ${JSON.stringify(att).slice(0, 200)}`);
  const orig = service.agentPreviewStructure.bind(service);
  let previews = 0;
  service.agentPreviewStructure = (...a) => { previews++; const end = Date.now() + 50; while (Date.now() < end) { /* 무거운 문서 흉내 */ } return orig(...a); };
  const ops = Array.from({ length: 30 }, () => ({ op: 'insert_document', after: 's0/p1', attachment_id: aid, from: 's0/p1', to: 's0/p4' }));
  let last = Date.now(); let maxGap = 0;
  const tick = setInterval(() => { const now = Date.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 5);
  const t0 = Date.now();
  let out;
  try { out = await service.agentEdit(docId, { dryRun: true, ops }, user, 'codex'); } finally { clearInterval(tick); }
  maxGap = Math.max(maxGap, Date.now() - last);
  t.diagnostic(`dry_run ${Date.now() - t0}ms · 미리 보기 ${previews}번 · 가장 긴 틈 ${maxGap}ms`);
  assert.ok(out.dry_run_id, JSON.stringify(out).slice(0, 400));
  assert.ok(out.pages?.stopped, '흉내는 한도로 멈춘 길');
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  assert.equal(out.layout?.length, ops.length, `op 마다 미리 본 결과: ${out.layout?.length}`);
  assert.ok(maxGap < 700, `가장 긴 틈 ${maxGap}ms — 미리 보기 사이에 이벤트 루프에 돌아간다`);
});

test('C3: 흉내가 만들기 중간에 멈춰도 뒤쪽 op 의 fill 오류는 영수증 failed 에 남는다(저장 전 검사가 끝까지 만들어 본다)', async (t) => {
  const { m, d, rid, aid } = await setup(t, { budgetMs: 1, checkBudgetMs: 1 });
  const ops = [...inserts(aid, 12), { op: 'insert_document', after: 's0/p0', attachment_id: aid, resource: 'agency/example.hwpx', from: 's0/p2', to: 's0/p5', fill: [{ op: 'replace', at: 's0/p999', find: '가', with: '나' }] }];
  const out = await m.edit(d.id, ops, { rid, attempt: 1, dryRun: true });
  assert.ok(out.pages?.stopped, '흉내는 한도로 멈춘 길');
  const bad = (out.failed || []).find((f) => f.op === 12 || f.index === 12 || /ops\[12\]/.test(JSON.stringify(f)));
  assert.ok(bad, `뒤쪽 op(12)의 fill 오류가 failed 에: ${JSON.stringify(out.failed).slice(0, 400)}`);
  assert.equal((out.failed || []).length, 1, '앞쪽 op 는 실패가 아니다');
});
