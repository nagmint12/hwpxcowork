// [hwpx-cowork] 2026-12-14 결함 고침(넣기 자리 형제·빈 문서 메모 자리) 뒤 독립 검증이 짚은 두 곳
//  ① 흉내(dry_run·쪽 수 어림)의 요청 없는 제안도 '같은 호출' 열쇠를 단다 — 없으면 열쇠 없는 예전 기록을 형제로 보아 실제 저장과 다른 자리에 놓았다
//  ② 빈 문서 요청이 첫 문단(s0/p0) 안에 쓰면 메모는 맨 앞 새 문단에 생긴다(_emptyDocMemo) — 어림이 그 p0 을 0% 로 재지 않는다
// 문서는 새 문서 틀로만 만든다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync } from '../engine/toc.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));

function setup(t, extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-agency-fixes-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, ...extra };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'fixes.hwpx', bytes: blankBytes(), by: user.name }).id;
  return { store, service, docId };
}
const textLines = (s) => String(typeof s === 'string' ? s : s?.text ?? '').split('\n').filter((l) => /^\[s0\/p\d+\]|^▦/.test(l))
  .map((l) => (l.startsWith('▦') ? '표' : l.replace(/^\[s0\/p\d+\]\s*(〔[^〕]*〕\s*)?/, '')));

test('① 열쇠 없는 예전 기록(반영됨) 뒤 따로 낸 표 — dry_run 사본과 저장이 같은 자리(p0 바로 뒤)', async (t) => {
  const { service, docId } = setup(t);
  // 열쇠 없는 예전 기록 = 같은 작성자가 요청 없이 낸, 이미 반영된 넣기(바뀌기 전 서버가 만든 것과 같은 꼴)
  const old = await service.propose(docId, { type: 'insert', afterRef: 's0/p0', text: '본문 하나\n본문 둘' }, user, AGENT);
  assert.equal(old.call, undefined, '예전 기록 꼴');
  await service.applyProposal(docId, old.pid, user);
  const ops = [{ op: 'table', after: 's0/p0', rows: [['가', '나'], ['1', '2']] }];
  const dry = await service.agentEdit(docId, { dryRun: true, ops }, user, AGENT);
  assert.ok(dry.dry_run_id, JSON.stringify(dry).slice(0, 600));
  const seen = textLines(await service.agentRead(docId, { view: 'text', dryRunId: dry.dry_run_id }, user));
  const saved = await service.agentEdit(docId, { dryRunId: dry.dry_run_id }, user, AGENT);
  assert.equal(saved.failed, undefined, JSON.stringify(saved.failed));
  for (const p of service._metaView(docId).proposals.filter((q) => q.status === 'pending')) await service.applyProposal(docId, p.pid, user);
  const after = textLines(await service.agentRead(docId, { view: 'text' }, user));
  assert.deepEqual(after.slice(1), ['', '표', '본문 하나', '본문 둘'], '앞 호출이 반영된 뒤 낸 넣기 = after 바로 뒤');
  assert.deepEqual(seen.slice(1, 5), after.slice(1, 5), 'dry_run 사본도 같은 자리');
});

test('② 빈 문서 요청이 첫 문단에 쓰면 어림은 그 문단을 0% 로 재지 않는다 — 넣기만 하면 0%', async (t) => {
  const { service, docId } = setup(t);
  const req = async () => {
    const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '보고서를 써 줘', target: { scope: 'document' }, route: 'queue' }, user)).request;
    await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
    return r.rid;
  };
  const rid = await req();
  assert.equal(service._metaView(docId).requests.find((r) => r.rid === rid)?.target?.emptyDoc, true, '빈 문서 요청');
  const writes = () => { const meta = service._metaView(docId); return service._writesFirstParagraph(meta, meta.requests.find((q) => q.rid === rid)); };
  // 넣기만 = 첫 문단에 쓰지 않는다 → 어림 사본의 빈 첫 문단은 메모 자리(0%)
  assert.equal(writes(), false);
  await service.agentEdit(docId, { rid, ops: [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '첫 글' }] }] }, user, AGENT);
  assert.equal(writes(), false, "insert 의 after 's0/p0' 은 첫 문단에 쓰는 것이 아니다");
  // 첫 문단 자체를 고치는 제안 = 메모는 맨 앞 새 문단에(_emptyDocMemo ②) — 어림이 p0 을 0% 로 덮지 않는다
  await service.agentEdit(docId, { rid, ops: [{ op: 'format', at: 's0/p0', paragraph: { align: 'CENTER' } }] }, user, AGENT);
  assert.equal(writes(), true);
  const est = await service.agentEstimate(docId, { rid, author: service.authorName(user, AGENT) });
  assert.ok(est && !est.error, JSON.stringify(est).slice(0, 400));
});
