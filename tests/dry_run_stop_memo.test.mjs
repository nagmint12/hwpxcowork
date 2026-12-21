// [hwpx-cowork] 2026-12-21 P3 — 반영 흉내가 시간 한도로 멈춘 dry_run 의 사본 보기(read view='pages'·'preview'·dry 읽기 보기)는 같은 상태면 흉내를 다시 하지 않는다.
//  12-21 운영(결과 문서 18): 대기 제안 337건 뒤 patch dry_run(76초)이 흉내를 한도로 멈춰 사본 바이트가 없었고, 이어 부른 read(view='pages', dry_run_id)가
//  같은 흉내를 처음부터 다시 해 75초 뒤 PREVIEW_FAILED 였다(같은 판·같은 대기 제안 — 한도가 같거나 작아 다시 해도 멈춘다).
//  고침: dry_run 항목에 멈춤(까닭·그때 한도)을 적고(server/mcp2/dry-run-store.js simStop), 같은 판에서 한도가 더 크지 않으면 곧바로 같은 까닭으로 답한다(server/mcp2/service.js _simulateDryRun).
//  다시 해 본 흉내가 멈춰도 적는다. 문서 판이 바뀌면 다시 해 본다.
//  흉내 한 번마다 SLOW_SIM_MS 기다리는 받침(tests/helpers/slow-apply-hook.mjs)으로 '다시 했는지'를 시간으로 가른다.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root, startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const hook = pathToFileURL(path.join(root, 'tests', 'helpers', 'slow-apply-hook.mjs')).href;
const SIM = 1500;

async function timed(fn) { const t = Date.now(); try { return { value: await fn(), ms: Date.now() - t }; } catch (e) { return { error: e, ms: Date.now() - t }; } }

test('P3: 흉내가 한도로 멈춘 dry_run 의 쪽 보기는 같은 판이면 흉내를 다시 하지 않고 같은 까닭으로 곧바로 답한다 — 판이 바뀌면 다시 해 본다', { timeout: 120000 }, async (t) => {
  // 흉내 한도를 아주 작게 → dry_run 의 흉내가 첫 단계에서 멈춘다(사본 바이트 없음)
  const srv = await startServer({ ai: 'off', config: { verify: { pages: { budgetMs: 1, checkBudgetMs: 1 } } }, env: { NODE_OPTIONS: `--import=${hook}`, SLOW_APPLY_MS: '0', SLOW_SIM_MS: String(SIM) } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
  const r = (await A(`/api/docs/${doc.id}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '문단을 넣어 줘', route: 'queue', target: { scope: 'document' } } })).request;
  await m.task(doc.id, r.rid);
  const ops = Array.from({ length: 4 }, (_, i) => ({ op: 'insert', after: 's0/p0', paragraphs: [{ text: `넣을 문단 ${i + 1}` }] }));
  const dry = await m.edit(doc.id, ops, { rid: r.rid, attempt: 1, dryRun: true });
  const drId = dry.dry_run_id;
  const ver0 = (await A(`/api/docs/${doc.id}`)).version;
  assert.ok(drId, JSON.stringify(dry).slice(0, 300));
  assert.match(String(dry.apply_check || ''), /끝까지 못 함/, `흉내가 한도로 멈췄다: ${String(dry.apply_check).slice(0, 200)}`);

  const first = await timed(() => m.read(doc.id, { view: 'pages', dry_run_id: drId }));
  t.diagnostic(`멈춘 dry_run 뒤 첫 쪽 보기 ${first.ms}ms · ${String(first.error?.message || JSON.stringify(first.value)).slice(0, 160)}`);
  assert.ok(first.error, '사본을 만들지 못했다(예전과 같은 결과)');
  assert.match(String(first.error.message), /PREVIEW_FAILED|사본을 만들지 못했습니다/);
  assert.match(String(first.error.message), /시간 한도/, '까닭 = 흉내 시간 한도');
  assert.match(String(first.error.message), /같은 상태/, '앞서 해 본 결과임을 밝힌다');
  assert.ok(first.ms < SIM, `흉내를 다시 하지 않았다(${first.ms}ms < 흉내 한 번 ${SIM}ms)`);

  const again = await timed(() => m.read(doc.id, { view: 'preview', id: '1', dry_run_id: drId }));
  assert.ok(again.error && again.ms < SIM, `쪽 그림 보기도 곧바로(${again.ms}ms)`);

  // 판이 바뀌면(다른 사람이 메모를 다는 등) 다시 해 본다
  const B = srv.api('admin');
  await B(`/api/docs/${doc.id}/memos`, { method: 'POST', body: { ref: 's0/p1', text: '판을 바꾸는 메모' } });
  const ver = (await A(`/api/docs/${doc.id}`)).version;
  t.diagnostic(`판 ${ver0} → ${ver}`);
  if (ver === ver0) t.diagnostic('메모로 판이 바뀌지 않음 — 다시 해 보기 확인은 건너뜀');
  else {
    const changed = await timed(() => m.read(doc.id, { view: 'pages', dry_run_id: drId }));
    t.diagnostic(`판이 바뀐 뒤 쪽 보기 ${changed.ms}ms`);
    assert.ok(changed.ms >= SIM, `판이 바뀌면 흉내를 다시 한다(${changed.ms}ms)`);
  }
});
