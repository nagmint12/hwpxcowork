// 목적: 대화가 요약으로 바뀐 뒤에도 모델이 앞서 미리 해 본 편집의 op 원문을 서버에서 다시 읽어 그 자리만 고칠 수 있는지 지킨다(2026-12-28 사용자 지시 '요약 뒤 복구 길 만들기').
//   까닭: 12-28 실험에서 요약 뒤의 모델이 자기 세션 파일을 Bash·python 으로 뒤져 op 하나를 찾았다(명령을 끈 요청에서는 그 길도 없다).
// 실행: node scripts/test-run.mjs tests/mcp_dry_run_view.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { opNumbers, dryRunView } from '../server/mcp2/dry-run-view.js';
import { rememberDryRun, lookupDryRun } from '../server/mcp2/dry-run-store.js';
import { activityItem } from '../server/activity.js';

test('op 번호 글: 하나·범위·섞은 것·전체, 범위 밖과 다른 꼴은 있는 범위를 알린다', () => {
  assert.deepEqual(opNumbers('26', 30), [26]); assert.deepEqual(opNumbers('3, 8-10 9', 30), [3, 8, 9, 10]); assert.deepEqual(opNumbers('all', 3), [0, 1, 2]); assert.equal(opNumbers('', 3), null);
  assert.throws(() => opNumbers('29-30', 30), /op 번호 29-30 가 범위 밖이다 — 이 dry_run 의 op 는 0-29/); assert.throws(() => opNumbers('s0\/p3', 30), /'26'·'3,8-10'·'all' 꼴이다/);
});

test('보기: 목차 → 원문 → 넘치면 남은 번호와 이어 읽기, 원문은 저장해 둔 것과 글자까지 같다', () => {
  const service = {}; const user = { name: '홍길동' };
  const ops = [{ op: 'replace', at: 's0/p1', whole: true, with: '사업 "목적" 안내\n둘째 줄' }, ...Array.from({ length: 12 }, (_, i) => ({ op: 'insert', after: `s0/p${i + 2}`, paragraphs: [{ text: `${i}번째 문단 — ${'가나다라'.repeat(60)}` }] })), { op: 'figure', after: 's0/p9', svg: '<svg>' + '도형'.repeat(9000) + '</svg>' }];
  const id = rememberDryRun(service, 'd1', { rid: 3, by: user.name, ops });
  const view = (a) => dryRunView(service, 'd1', { user, limit: 3000, ...a }).text;
  // 번호를 모를 때(요약이 번호를 빠뜨렸을 때)
  assert.match(view({}), new RegExp(`${id} · 요청 #3 · op 14개 · 0분 전`));
  const index = view({ dryRunId: id }); assert.match(index, /op 14개\(0-13\) · 저장 전 — 번호는 patch 의 op 번호/); assert.match(index, /\n0 replace · s0\/p1 · 「사업 "목적" 안내 둘째 줄」 · \d+자/); assert.match(index, /\n13 figure · s0\/p9 · \d+자/);
  const one = view({ dryRunId: id, item: '0' }); assert.deepEqual(JSON.parse(one.split('\n').find((l) => l.startsWith('[0] ')).slice(4)), ops[0]); assert.ok(!/\\u[0-9a-f]{4}/i.test(one), '한글 그대로');
  // 한도를 넘으면 들어가는 만큼 + 남은 번호를 그대로 다시 부를 꼴로
  const many = view({ dryRunId: id, item: '1-12' }); const got = [...many.matchAll(/^\[(\d+)\] (.+)$/gm)]; assert.ok(got.length > 1 && got.length < 12); for (const [, n, json] of got) assert.deepEqual(JSON.parse(json), ops[n]);
  assert.ok(many.endsWith(`…남은 op ${got.length + 1}-12: read(view='dry_run', dry_run_id='${id}', id='${got.length + 1}-12')`), many.slice(-160));
  // op 하나가 한도보다 길면 나눠 읽고, 이으면 원문이다
  let cursor = null; let text = ''; for (let i = 0; i < 20; i++) { const part = view({ dryRunId: id, item: '13', cursor }); text += /^\[13\](?: \(\d+번째 글자부터\))? (.*)$/m.exec(part)[1]; cursor = /cursor='(13:\d+)'/.exec(part)?.[1]; if (!cursor) break; }
  assert.deepEqual(JSON.parse(text), ops[13]);
  // 남의 것·다른 문서·모르는 번호는 읽지 못한다
  assert.throws(() => dryRunView(service, 'd1', { dryRunId: id, user: { name: '다른 사람' } }), /찾지 못했습니다/); assert.throws(() => dryRunView(service, 'd2', { dryRunId: id, user }), /다른 문서의 결과입니다/);
  assert.match(dryRunView(service, 'd1', { user: { name: '다른 사람' } }).text, /남아 있는 dry_run 이 없다/);
  assert.equal(lookupDryRun(service, 'd1', id, { by: user.name }).entry.ops[0].with, ops[0].with, '읽기는 저장해 둔 op 를 바꾸지 않는다');
});

test('이어 읽기: 그림 글자 가운데서 자르지 않고, 잘못된 cursor 는 조용히 넘기지 않고 알린다', () => {
  const service = {}; const user = { name: '홍길동' }; const op = { op: 'insert', after: 's0/p1', paragraphs: [{ text: '가😀'.repeat(3000) }] }; const id = rememberDryRun(service, 'd1', { by: user.name, ops: [op] });
  for (const limit of [1000, 1001, 1002, 1003]) {   // 자를 자리가 짝·홀로 갈리게
    let cursor = null; let text = ''; for (let i = 0; i < 30; i++) { const part = dryRunView(service, 'd1', { user, limit, dryRunId: id, item: '0', cursor }).text; const body = /^\[0\](?: \(\d+번째 글자부터\))? (.*)$/m.exec(part)[1]; assert.ok(body.isWellFormed(), `한도 ${limit}`); text += body; cursor = /cursor='(0:\d+)'/.exec(part)?.[1]; if (!cursor) break; }
    assert.deepEqual(JSON.parse(text), op);
  }
  const at = (cursor) => () => dryRunView(service, 'd1', { user, dryRunId: id, item: '0', cursor });
  for (const wrong of ['abc', '-1:5', '0:', '1.5:2', `0:${'9'.repeat(40)}`]) assert.throws(at(wrong), /cursor 는 앞 응답이 준 '<op 번호>:<글자 자리>' 꼴이다/, wrong);
  assert.throws(at('0:99999999'), /글자 자리 99999999 이 op 0 의 길이\(\d+자\)를 넘는다/); assert.throws(at('3:0'), /op 번호와 맞지 않는다/); assert.doesNotThrow(at('0:0')); assert.doesNotThrow(at(''));
});

test('연결: 요약으로 원문을 잃은 뒤의 흐름 — 목록 → 목차 → 원문 → 그 op 만 patch → 저장', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' }); let m;
  try {
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx')); m = await connectV3(srv, 'a');
    const text = await m.read(doc.id, { view: 'text' }); const at = [...String(text).matchAll(/\[(s0\/p\d+)\] \S/g)].map((x) => x[1]).slice(0, 2);
    const dry = await m.edit(doc.id, [{ op: 'insert', after: at[0], paragraphs: [{ text: '첫째로 넣는 문단입니다' }] }, { op: 'insert', after: at[1], paragraphs: [{ text: '둘째로 넣는 문단입니다' }] }], { dryRun: true });
    assert.ok(dry.dry_run_id, JSON.stringify(dry).slice(0, 300));
    assert.match(await m.read(doc.id, { view: 'dry_run' }), new RegExp(dry.dry_run_id)); assert.match(await m.read(doc.id, { view: 'dry_run', dry_run_id: dry.dry_run_id }), /1 insert · s0\/p\d+ · 「둘째로 넣는 문단입니다」/);
    const op = JSON.parse(/^\[1\] (.+)$/m.exec(await m.read(doc.id, { view: 'dry_run', dry_run_id: dry.dry_run_id, id: '1' }))[1]); op.paragraphs[0].text = '고친 둘째 문단입니다';
    const saved = await m.call('edit', { doc_id: doc.id, dry_run_id: dry.dry_run_id, patch: [{ op: 1, set: op }] }); assert.ok(!saved.failed?.length, JSON.stringify(saved.failed)); assert.equal(saved.saved.length, 2);
    await assert.rejects(m.read(doc.id, { view: 'dry_run', dry_run_id: dry.dry_run_id, id: '7' }), /op 번호 7 가 범위 밖이다 — 이 dry_run 의 op 는 0-1/);
    // 도구 설명·진행 기록에도 있다
    assert.match((await m.tools()).find((t) => t.name === 'read').description, /dry_run\(dry_run_id 의 op 원문/); assert.equal(activityItem('read', { view: 'dry_run' }).label, '미리 해 본 편집 다시 읽기');
  } finally { await m?.close(); await srv.stop(); }
});
