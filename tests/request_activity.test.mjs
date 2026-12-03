// AI 작업 진행 기록(server/activity.js — 편집기에 '지금 무슨 일을 하는지' 실시간으로) 회귀 시험. 모델을 부르지 않는다.
//  · 줄 글: 도구 이름에서 나온 낱말과 개수·범위만(문서 글·지시·검색어 없음)
//  · 임시 서버: 도구 호출마다 그 요청의 기록에 남고 WebSocket { type:'activity' } 로 온다. 맡지 않은 세션의 읽기는 남지 않는다
//  · 화면 줄 묶기(web/activity-rows.js)
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc, watchWs, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { activityItem, isActivityTool, RequestActivity } from '../server/activity.js';
import { activityRows, secText } from '../web/activity-rows.js';

// 2026-12-03 MCP 는 v3 하나 — 도구 이름은 task·read·edit·finish·ask(예전 read_document·propose_*·add_memo… 줄 글 시험은 사본 backups/mcp-v3-only_2026-12-03/tests/request_activity.test.mjs)
test('activityItem(v3): 도구 호출 → 줄 글(보기·범위 주소·op 종류와 수만), 실패는 오류 코드만, 기록하지 않는 도구는 null', () => {
  assert.deepEqual(activityItem('read', { doc_id: 'd', view: 'text', at: 's0/p0..p182' }, { text: '본문 문단 387개' }), { tool: 'read', label: '문서 읽기 · s0/p0..p182', ok: true });
  assert.equal(activityItem('read', { doc_id: 'd' }).label, '문서 읽기');
  assert.equal(activityItem('read', { view: 'text', find: '비밀 검색어' }).label, '문서 읽기');
  assert.equal(activityItem('read', { view: 'text', at: 's0/p3', cursor: 'v3:text:1:2:0:ab' }).label, '문서 읽기 · s0/p3 · 이어 읽기');
  assert.equal(activityItem('read', { view: 'format', at: 's0/p1' }).label, '서식 확인 · s0/p1');
  assert.equal(activityItem('read', { view: 'format', at: { table: 's0/p3#t0', row: 0, col: 1 } }).label, '서식 확인', '칸 주소(객체)는 줄 글에 싣지 않는다');
  assert.equal(activityItem('read', { view: 'text', at: '비밀 글이 든 주소' }).label, '문서 읽기', '주소 꼴이 아닌 at 은 싣지 않는다');
  assert.equal(activityItem('edit', { ops: [{ op: 'replace' }, { op: 'replace' }, { op: 'replace' }] }, { value: { saved: [{ op: 0, pids: '1-3', count: 3 }] } }).label, '수정 제안 3');
  assert.equal(activityItem('edit', { ops: [{ op: 'replace' }, { op: 'replace' }] }, { value: { saved: [{ op: 0, pid: 1 }, { op: 1, pid: 2 }], completed: true } }).label, '수정 제안 2 · 완료');
  assert.equal(activityItem('edit', { ops: [{ op: 'insert', paragraphs: [{}, {}, {}] }] }).label, '문단 추가');
  assert.equal(activityItem('edit', { ops: [{ op: 'figure', replace: 's0/p3' }] }).label, '그림 제안');
  assert.equal(activityItem('edit', { ops: [{ op: 'memo', reply_to: 'memo3', text: '의견 글' }] }).label, '의견');
  assert.equal(activityItem('edit', { ops: [{ op: 'replace' }, { op: 'memo', text: '문서에 있던 글' }] }, { value: { saved: [], failed: [{ op: 1, error: 'ops[1] memo: 문서에 있던 글' }] } }).label, '수정 제안 · 의견(1건 때문에 저장 안 됨 — 다시 내야 함)');
  assert.deepEqual(activityItem('edit', { ops: [{ op: 'memo', text: '문서에 있던 글' }] }, { text: '오류(ATTEMPT_CHANGED): 다시 요청되었습니다 — 문서에 있던 글', isError: true }), { tool: 'edit', label: '의견 — 안 됨(ATTEMPT_CHANGED)', ok: false });
  assert.equal(activityItem('finish', { summary: '요약' }, { value: { completed: true } }).label, '요약 남김 · 완료');
  assert.equal(activityItem('finish', { error: '못 함' }, { value: { completed: false, status: 'failed' } }).label, '실패로 기록');
  assert.equal(activityItem('task', {}, { value: { request_id: 3 } }).label, '요청을 맡음');
  assert.equal(activityItem('ask', { question: '비밀 질문' }).label, '요청자에게 질문');
  for (const item of [activityItem('read', { view: 'text', find: '비밀 검색어' }), activityItem('edit', { ops: [{ op: 'memo', text: '문서에 있던 글' }] }, { text: '오류(X): 문서에 있던 글', isError: true }), activityItem('ask', { question: '비밀 질문' })]) assert.ok(!/비밀|문서에 있던/.test(item.label), '줄 글에 검색어·문서 글·질문 없음');
  for (const skip of ['list_documents', 'get_change_request', 'list_change_requests', 'comment_change_request', 'create_document']) { assert.equal(isActivityTool(skip), false, skip); assert.equal(activityItem(skip, {}), null); }
  for (const keep of ['task', 'read', 'edit', 'finish', 'ask', 'preview_figure', 'export_figure', 'read_skill_resource', 'get_attachment_file', 'save_result_file']) assert.equal(isActivityTool(keep), true, keep);
});

test('activityItem(edit): 영수증 pages.all_applied 가 now 와 다를 때만 \' · 모두 반영하면 N쪽\'(숫자만)', () => {
  const ops = { ops: [{ op: 'replace' }, { op: 'replace' }] };
  assert.equal(activityItem('edit', ops, { value: { saved: [{ op: 0, pids: '1-2', count: 2 }], pages: { now: 5, all_applied: 4, last_page_fill: 0.6 } } }).label, '수정 제안 2 · 모두 반영하면 4쪽');
  assert.equal(activityItem('edit', { ...ops, dry_run: true }, { value: { dry_run: true, made: 2, pages: { now: 5, all_applied: 4 } } }).label, '미리 해 보기 · 수정 제안 2 · 모두 반영하면 4쪽');
  assert.equal(activityItem('edit', { ...ops, dry_run: true }, { value: { dry_run: true, failed: [{ op: 1 }], pages: { now: 5, all_applied: 6 } } }).label, '미리 해 보기 · 수정 제안 2(1건은 다시 내야 함) · 모두 반영하면 6쪽');
  for (const pages of [{ now: 5, all_applied: 5 }, { now: 5 }, { skipped: '쪽 수 어림이 꺼져 있다' }, undefined]) assert.equal(activityItem('edit', ops, { value: { saved: [], pages } }).label, '수정 제안 2');
  assert.equal(activityItem('edit', ops, { value: { saved: [], failed: [{ op: 0 }] } }).label, '수정 제안 2(1건 때문에 저장 안 됨 — 다시 내야 함)');
});

test('RequestActivity: 요청별로 쌓고 넘치면 오래된 것부터 버린다', () => {
  const log = new RequestActivity({ perRequest: 3, maxRequests: 2 });
  for (let i = 1; i <= 5; i++) log.add('d1', 1, { tool: 'read_document', label: `줄 ${i}`, ok: true }, `2026-11-10T00:00:0${i}Z`);
  assert.deepEqual(log.list('d1', 1).map((x) => x.label), ['줄 3', '줄 4', '줄 5']);
  assert.deepEqual(log.list('d1', 1).map((x) => x.n), [3, 4, 5]);
  log.add('d1', 2, { tool: 'edit', label: '의견', ok: true }); log.add('d2', 1, { tool: 'edit', label: '의견', ok: true });
  assert.equal(log.list('d1', 1).length, 0, '요청 수 상한을 넘으면 가장 오래 쓰지 않은 요청부터');
  assert.equal(log.list('d1', 2).length, 1); assert.equal(log.list('d2', '1').length, 1);
  log.clear('d1', 2); assert.equal(log.list('d1', 2).length, 0);
});

test('activityRows: 이어지는 같은 줄은 묶고, 줄 사이 생각·작성 시간(+n초)을 보인다', () => {
  const at = (s) => new Date(Date.UTC(2026, 10, 10, 1, 49, s)).toISOString();
  const rows = activityRows([
    { n: 1, at: at(5), ms: 100, label: '요청을 맡음', ok: true },
    { n: 2, at: at(8), ms: 40, label: '문서 읽기 · s0/p0..p182', ok: true },
    { n: 3, at: at(50), ms: 40, label: '문서 읽기 · s0/p183..p386', ok: true },
    { n: 4, at: at(52), ms: 300, label: '의견 남김', ok: true }, { n: 5, at: at(54), ms: 300, label: '의견 남김', ok: true }, { n: 6, at: at(56), ms: 300, label: '의견 남김', ok: true },
    { n: 7, at: at(57), ms: 200, label: '의견 남김 — 안 됨(NO_REF)', ok: false },
    { n: 8, at: at(59), ms: 250, label: '완료', ok: true },
  ]);
  assert.deepEqual(rows.map((r) => [r.label, r.count, r.gap]), [
    ['요청을 맡음', 1, ''], ['문서 읽기 · s0/p0..p182', 1, ''], ['문서 읽기 · s0/p183..p386', 1, '+42초'],
    ['의견 남김', 3, ''], ['의견 남김 — 안 됨(NO_REF)', 1, ''], ['완료', 1, ''],
  ]);
  assert.match(rows[0].time, /^\d\d:\d\d:05$/); assert.equal(rows[4].ok, false);
  assert.equal(secText(42400), '42초'); assert.equal(secText(215000), '3분 35초');
  assert.deepEqual(activityRows(null), []);
});

test('임시 서버: 도구 호출이 그 요청의 진행 기록에 남고 편집기에 실시간으로 온다', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  const clients = []; let ws;
  try {
    const api = srv.api('a');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const route = `/api/docs/${doc.id}`;
    const para = (await api(`${route}/paragraphs`)).find((p) => p.ref === 's0/p0'); const find = [...para.text].slice(0, 4).join('');
    // v3 연결 — 세션(선점 주인)은 머리글로 따로(같은 사용자·같은 에이전트 이름이면 세션이 같아진다)
    const connect = async (session) => { const m = await connectV3(srv, 'a', { agent: 'Claude', session }); clients.push(m); return m; };
    const make = async () => (await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '비밀 지시 글', route: 'queue', target: { ref: para.ref } } })).request;
    // 편집 뒤 조판 검사(V3 — server/layout-check.js, 2026-11-12)는 커밋마다 작업자 스레드에서 나중에 '조판 확인 · n쪽' 줄을 더한다 — 완료 뒤에 올 수도 있다.
    // 이 시험은 AI 가 부른 도구의 줄을 보므로 그 줄은 빼고 견주고(그 줄 자체는 tests/edit_verify_layout.test.mjs), 뺀 줄이 조판 확인 꼴인지만 본다(2026-11-17)
    const activity = async (rid, who = api) => {
      const a = await who(`${route}/requests/${rid}/activity`);
      const layout = (a.items || []).filter((x) => x.tool === 'layout_check');
      assert.ok(layout.every((x) => /^조판 확인 · /.test(x.label)), `조판 확인 줄 꼴: ${layout.map((x) => x.label).join(' / ')}`);
      return { ...a, items: (a.items || []).filter((x) => x.tool !== 'layout_check') };
    };
    ws = watchWs(srv.base, srv.tokens.b, doc.id); await ws.ready;   // 같은 문서를 보는 다른 사람의 편집기

    // ── 맡기 → 읽기 → 찾기 → 서식 → 쓰기(실패·오류) → 쓰기(done) ──
    const m = await connect('activitySessA'); const other = await connect('activitySessB');
    const r1 = await make();
    assert.deepEqual((await activity(r1.rid)).items, [], '아직 아무도 맡지 않음');
    await m.read(doc.id, { view: 'requests' });                                   // 보기만(맡기 전) — 이 요청의 기록이 아니다
    await m.task(doc.id, r1.rid, { expected_attempt: 1 });
    await m.task(doc.id, r1.rid, { expected_attempt: 1 });                        // 맡은 시간 늘리기 — 줄을 더 만들지 않는다
    await m.read(doc.id, { view: 'text', at: 's0/p0..p2' });
    await m.read(doc.id, { view: 'text', find });                                 // 찾기(예전 search_document) — 검색어는 줄 글에 없다
    await other.read(doc.id, { view: 'text' });                                   // 맡지 않은 세션의 읽기 — 이 요청의 기록이 아니다
    await m.read(doc.id, { view: 'format', at: para.ref });
    const ids1 = { rid: r1.rid, attempt: 1 };
    const failed = await m.edit(doc.id, [{ op: 'memo', at: 's9/p999', text: '없는 문단에 의견' }], ids1);   // v3: 꼴·대상이 틀린 op 는 저장하지 않고 failed 영수증(오류 아님)
    assert.deepEqual(failed.saved, []); assert.equal(failed.failed.length, 1);
    await assert.rejects(m.read(doc.id, { view: 'format' }), (e) => e.code === 'BAD_ARGS');   // 오류(isError) — 줄 글에는 오류 코드만
    const done = await m.edit(doc.id, [{ op: 'replace', at: para.ref, find, with: `${find}!` }], { ...ids1, done: '낱말을 다듬었습니다.' });
    assert.equal(done.completed, true);
    const a1 = await activity(r1.rid);
    assert.equal(a1.status, 'done');
    assert.deepEqual(a1.items.map((x) => x.tool), ['task', 'read', 'read', 'read', 'edit', 'read', 'edit']);
    assert.equal(a1.items[0].label, '요청을 맡음');
    assert.equal(a1.items[1].label, '문서 읽기 · s0/p0..p2');
    assert.equal(a1.items[2].label, '문서 읽기');
    assert.equal(a1.items[3].label, `서식 확인 · ${para.ref}`);
    assert.equal(a1.items[4].label, '의견(1건 때문에 저장 안 됨 — 다시 내야 함)'); assert.equal(a1.items[4].ok, true);
    assert.equal(a1.items[5].label, '서식 확인 — 안 됨(BAD_ARGS)'); assert.equal(a1.items[5].ok, false);
    assert.match(a1.items[6].label, /^수정 제안( · 모두 반영하면 \d+쪽)? · 완료$/);
    assert.ok(a1.items.every((x) => Number.isInteger(x.n) && Number.isFinite(Date.parse(x.at)) && Number.isInteger(x.ms) && x.ms >= 0));
    assert.ok(!JSON.stringify(a1).includes('비밀 지시') && !JSON.stringify(a1).includes(find) && !JSON.stringify(a1).includes('없는 문단에'), '기록에 지시·검색어·문서 글·의견 글이 없다');
    // 같은 줄이 WebSocket 으로 왔다(문서를 보는 다른 사람에게도 — 글에 민감한 것이 없다)
    const live = ws.msgs.filter((x) => x.type === 'activity' && x.rid === r1.rid && x.item.tool !== 'layout_check').map((x) => x.item.n);
    assert.deepEqual(live, a1.items.map((x) => x.n));
    assert.equal((await activity(r1.rid, srv.api('b'))).items.length, 7, '문서를 볼 수 있는 사람은 볼 수 있다');
    assert.equal((await srv.api(null).res(`${route}/requests/${r1.rid}/activity`)).status, 401);
    assert.equal((await api.res(`${route}/requests/9999/activity`)).ok, false);

    // ── 쓰기 → finish(요약), 그리고 다시 요청 → 인자 없는 task 로 다시 맡기 ──
    const r2 = await make(); const ids2 = { rid: r2.rid, attempt: 1 };
    await m.task(doc.id, r2.rid, { expected_attempt: 1 });
    const saved2 = await m.edit(doc.id, [{ op: 'replace', at: para.ref, find, with: `${find}?` }], ids2);
    assert.equal(saved2.saved.length, 1, JSON.stringify(saved2));
    await m.finish(doc.id, r2.rid, { expected_attempt: 1, summary: '기본 흐름으로 완료' });
    const labels2 = (await activity(r2.rid)).items.map((x) => x.label);
    assert.equal(labels2.length, 3, labels2.join(' / '));
    assert.equal(labels2[0], '요청을 맡음'); assert.match(labels2[1], /^수정 제안( · 모두 반영하면 \d+쪽)?$/); assert.equal(labels2[2], '요약 남김 · 완료');
    await api(`${route}/requests/${r2.rid}/retry`, { method: 'POST' });
    const again = await m.task(doc.id);
    assert.equal(again.request_id, r2.rid);
    assert.deepEqual((await activity(r2.rid)).items.map((x) => x.label).slice(3), ['다시 요청', '요청을 맡음'], '다시 요청하면 경계 줄 뒤에 이어 쌓인다');
    assert.deepEqual((await activity(r1.rid)).items.length, 7, '다른 요청의 기록은 그대로');
  } finally {
    ws?.close();
    for (const client of clients) await client.close();
    await srv.stop();
  }
});
