// [hwpx-cowork] 2026-12-12 dry_run 결과 다시 쓰기(사용자 지시 — '문단 넣을 때 같은 것을 세 번 넣지 않게'): dry_run_id 를 그대로 저장하고
// 문서·대기 제안·서식 점검 조건이 dry_run 때와 같으면 저장 전 검사와 영수증 쪽 수 어림을 dry_run 의 반영 흉내 결과로 쓴다(server/page-estimate.js _reusedEstimate).
//  ① 결과는 끈 서버(HWPX_DRY_REUSE=0)와 같다 — 저장 영수증(제안·쪽 수 어림), 만든 제안, [모두 반영] 뒤 본문 글
//  ② 실제로 다시 썼다 — 관리자 상태 GET /api/admin/perf-cache 의 dryReuse 셈
//  ③ dry_run 뒤 문서가 바뀌면 다시 쓰지 않고(저장 전 검사를 한다) 저장은 그대로 된다 · ④ 문서 설정만 바뀌어도 그렇다
// 모델을 부르지 않는다.   node --test tests/dry_run_reuse.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const REPORT = path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx');
const OPS = [
  { op: 'replace', at: 's1/p1', find: '가상의', with: '예시', reason: '낱말 다듬기' },
  { op: 'insert', after: 's1/p3', paragraphs: Array.from({ length: 12 }, (_, i) => ({ text: `${i + 1}. 다시 쓰기 시험 문단입니다. 저장 때 dry_run 의 반영 흉내를 그대로 쓰는지 봅니다.` })) },
  { op: 'table', after: 's1/p3', caption: '시험 표', rows: [['항목', '값'], ['가', '1'], ['나', '2']] },
];

// 영수증에서 실행마다 달라지는 칸(시간·번호)을 뺀 꼴
const stable = (x) => JSON.parse(JSON.stringify(x, (k, v) => (['ms', 'elapsed_ms', 'took_ms', 'dry_run_id', 'at'].includes(k) ? undefined : v)));

async function run({ reuse }) {
  // 서버 PC 글꼴 목록은 처음 부를 때 뒤에서 모으므로(server/format-check-service.js serverFontNames) 갓 띄운 서버의 첫 dry_run 과 저장은 서식 점검 조건이
  // 달라 다시 쓰지 않는다(맞는 동작) — 이 시험은 글꼴 항목을 꺼 PC 글꼴과 상관없이 같은 조건으로 본다
  const srv = await startServer({ ai: 'off', config: { formatCheck: { fonts: false } }, env: reuse ? {} : { HWPX_DRY_REUSE: '0' } });
  try {
    const api = srv.api('a');
    const doc = await uploadDoc(srv.base, srv.tokens.a, REPORT);
    const D = `/api/docs/${doc.id}`;
    const m = await connectV3(srv, 'a');
    try {
      const make = async () => (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '문단을 더해 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' } })).request.rid;
      // ①·② 그대로 저장
      const rid = await make();
      await m.task(doc.id, rid);
      const dry = await m.edit(doc.id, OPS, { rid, dryRun: true });
      assert.equal(dry.failed, undefined, JSON.stringify(dry));
      assert.ok(dry.pages, JSON.stringify(dry));
      const saved = await m.call('edit', { doc_id: doc.id, request_id: rid, dry_run_id: dry.dry_run_id, done: '문단을 더했습니다.' });
      assert.equal(saved.failed, undefined, JSON.stringify(saved));
      const stats1 = (await srv.api('admin')('/api/admin/perf-cache')).dryReuse;
      const props = (await api(`${D}/proposals`)).filter((p) => p.rid === rid).map((p) => ({ pid: p.pid, kind: p.kind, ref: p.ref, status: p.status }));
      await api(`${D}/requests/${rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
      const texts = (await api(`${D}/paragraphs`)).map((p) => `${p.ref}\t${p.text}`);
      // ③ dry_run 뒤 다른 저장으로 문서가 바뀐 다음 dry_run_id 로 저장
      const rid2 = await make();
      await m.task(doc.id, rid2);
      const dry2 = await m.edit(doc.id, [{ op: 'insert', after: 's1/p1', text: '바뀐 뒤 저장할 문단' }], { rid: rid2, dryRun: true });
      assert.equal(dry2.failed, undefined, JSON.stringify(dry2));
      const between = await m.edit(doc.id, [{ op: 'replace', at: 's1/p1', find: '예시', with: '보기' }], { rid: rid2 });
      assert.equal(between.failed, undefined, JSON.stringify(between));
      await api(`${D}/requests/${rid2}/resolve`, { method: 'POST', body: { apply: 'rest' } });   // 문서 판이 오른다
      const saved2 = await m.call('edit', { doc_id: doc.id, request_id: rid2, dry_run_id: dry2.dry_run_id, done: '문단을 더했습니다.' });
      assert.equal(saved2.failed, undefined, JSON.stringify(saved2));
      const stats2 = (await srv.api('admin')('/api/admin/perf-cache')).dryReuse;
      const texts2 = (await api(`${D}/paragraphs`)).map((p) => `${p.ref}\t${p.text}`);
      // ④ dry_run 뒤 문서 설정만 바뀐 다음 저장(설정은 판을 올리지 않을 수 있다 — 상태 지문에 설정을 넣었다)
      const rid3 = await make();
      await m.task(doc.id, rid3);
      const dry3 = await m.edit(doc.id, [{ op: 'insert', after: 's1/p2', text: '설정이 바뀐 뒤 저장할 문단' }], { rid: rid3, dryRun: true });
      assert.equal(dry3.failed, undefined, JSON.stringify(dry3));
      await api(`${D}/settings`, { method: 'PATCH', body: { exportKind: 'tracked' } });
      const saved3 = await m.call('edit', { doc_id: doc.id, request_id: rid3, dry_run_id: dry3.dry_run_id, done: '문단을 더했습니다.' });
      assert.equal(saved3.failed, undefined, JSON.stringify(saved3));
      const stats3 = (await srv.api('admin')('/api/admin/perf-cache')).dryReuse;
      return { dryPages: stable(dry.pages), saved: stable(saved), props, texts, saved2: stable(saved2), texts2, saved3: stable(saved3), stats1, stats2, stats3 };
    } finally { await m.close(); }
  } finally { await srv.stop(); }
}

test('dry_run 결과 다시 쓰기: 결과는 끈 서버와 같고, 같은 상태에서만 다시 쓴다', { timeout: 240000 }, async () => {
  const on = await run({ reuse: true });
  const off = await run({ reuse: false });
  // ① 같은 결과
  assert.deepEqual(on.dryPages, off.dryPages);
  assert.deepEqual(on.saved, off.saved);
  assert.deepEqual(on.props, off.props);
  assert.deepEqual(on.texts, off.texts);
  assert.deepEqual(on.saved2, off.saved2);
  assert.deepEqual(on.texts2, off.texts2);
  assert.ok(on.texts.some((t) => t.includes('12. 다시 쓰기 시험 문단입니다.')), on.texts.join('\n'));
  // ② 켠 서버는 저장 전 검사와 영수증 쪽 수 어림을 다시 썼다, 끈 서버는 셈이 늘지 않는다(off 표시)
  assert.equal(on.stats1.off, false);
  assert.equal(on.stats1.saveHit, 1, JSON.stringify(on.stats1));
  assert.ok(on.stats1.pagesHit >= 1, JSON.stringify(on.stats1));
  assert.equal(on.stats1.pagesMiss, 0, JSON.stringify(on.stats1));
  assert.equal(off.stats1.off, true);
  assert.equal(off.stats1.saveHit + off.stats1.pagesHit, 0, JSON.stringify(off.stats1));
  // ③ 그새 문서가 바뀐 저장은 다시 쓰지 않았다(저장 전 검사를 했다)
  assert.equal(on.stats2.saveHit, 1, JSON.stringify(on.stats2));
  assert.equal(on.stats2.saveMiss, on.stats1.saveMiss + 1, JSON.stringify(on.stats2));
  assert.equal(on.stats2.pagesHit, on.stats1.pagesHit, JSON.stringify(on.stats2));
  // ④ 문서 설정이 바뀐 저장도 다시 쓰지 않았다
  assert.deepEqual(on.saved3, off.saved3);
  assert.equal(on.stats3.saveHit, 1, JSON.stringify(on.stats3));
  assert.equal(on.stats3.saveMiss, on.stats2.saveMiss + 1, JSON.stringify(on.stats3));
});
