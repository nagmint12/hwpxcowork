// [hwpx-cowork] 2026-12-11 dry_run 이 새로 만든 거의 빈 쪽의 고치는 안(사용자 지시 — 모델을 부르지 않는다)
//  ① 잇기(server/tighten-fix.js): 사본 주소 → 이번 호출 insert 의 op 문단 / 지금 문서 주소, 잇지 못한 곳, patch 꼴
//  ② MCP: dry_run 영수증 pages.sparse[].fix.patch → edit({dry_run_id, patch, dry_run:true}) 로 그 쪽이 없어진다, read(view='tighten', dry_run_id) 도 patch 를 준다
//  ③ 지금 문서에 이미 있던 거의 빈 쪽은 안을 내지 않는다(새로 생긴 것만)
//   node --test tests/tighten_sparse_fix.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { mapAfterRefs, planPatch, insertLines, sparseFix } from '../server/tighten-fix.js';
import { applyDryRunPatch } from '../server/mcp2/dry-run-store.js';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');             // 바탕글 11pt 180%
const LINE = '쪽 맞추기 시험 문단입니다. 글은 그대로 두고 줄 간격과 장평을 줄여 마지막 쪽을 앞으로 당길 수 있는지 봅니다.';
const item = (i) => `${i}. ${LINE}`;
// 1장 n 문단(두 줄씩) → 2장(쪽 나눔 — 서식이 정한 새 쪽) 5문단. n = 30 이면 3쪽(1장 1~2쪽), 34 면 1장 끝 두 문단이 3쪽에 홀로(거의 빈 쪽)
function chapters(n) {
  const d = new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK)));
  d.insertFinalParagraphsAfter(0, 0, [...Array.from({ length: n }, (_, i) => item(i + 1)), '제2장 다음 장', ...Array.from({ length: 5 }, (_, i) => `2-${i + 1}. ${LINE}`)]);
  const ref = `s0/p${n + 1}`;
  d.formatRange(ref, { start: 0, end: d.text(ref).length, paragraph: { pageBreakBefore: true } });
  return docBytesSync(d);
}

test('① 잇기: 같은 글 = 지금 문서 주소, insert 의 줄 = op 문단, 바뀐 문단(지운 수 = 넣은 수) = 지금 주소, 그 밖은 잇지 못함', () => {
  const ops = [
    { op: 'replace', at: 's0/p1', find: '나', with: '나나' },
    { op: 'insert', after: 's0/p2', paragraphs: [{ text: '새 하나', format: { paragraph: { align: 'LEFT' } } }, { text: '새 둘\n새 셋' }] },
    { op: 'insert', after: 's0/p3', text: '홑 글', style: '본문' },
    { op: 'insert', after: 's0/p3/n0', text: '칸 안' },
  ];
  assert.deepEqual(insertLines(ops).map((x) => [x.op, x.paragraph, x.key]), [[1, 0, '새하나'], [1, 1, '새둘'], [1, 1, '새셋'], [2, 0, '홑글']]);
  const now = [['', '가 나', '다', '라']];
  const after = [['', '가 나나', '다', '새 하나', '새 둘', '새 셋', '라', '홑 글', '뼈대 글']];
  const map = mapAfterRefs(now, after, ops);
  assert.deepEqual(Object.fromEntries(map), {
    's0/p0': { now: 's0/p0' }, 's0/p1': { now: 's0/p1' }, 's0/p2': { now: 's0/p2' }, 's0/p3': { op: 1, paragraph: 0 }, 's0/p4': { op: 1, paragraph: 1 }, 's0/p5': { op: 1, paragraph: 1 },
    's0/p6': { now: 's0/p3' }, 's0/p7': { op: 2, paragraph: 0 },
  });
  const pick = (ref, k, v, t, char) => ({ ref, k, v, t, ...(char ? { char } : {}) });
  const pp = planPatch([pick('s0/p1', 5, 175, 100), pick('s0/p2', 5, 175, 100), pick('s0/p6', 0, null, 97), pick('s0/p6#t0', 5, null, 100),
    pick('s0/p3', 5, 175, 100), pick('s0/p4', 5, 175, 100), pick('s0/p5', 10, 170, 98, { ratioPct: 98, spacingPct: -2 }), pick('s0/p7', 0, null, 99, { ratioPct: 99, spacingPct: -1 }), pick('s0/p8', 5, 175, 100)], map, ops);
  assert.deepEqual(pp.unmapped, ['s0/p8']);
  assert.equal(pp.approx, true, '줄바꿈으로 갈린 op 문단 하나에 두 안 — 더 많이 내린 값');
  assert.deepEqual(pp.patch, [
    { op: 1, paragraph: 0, merge: { format: { paragraph: { align: 'LEFT', lineSpacing: { type: 'PERCENT', value: 175 } } } } },
    { op: 1, paragraph: 1, merge: { format: { paragraph: { lineSpacing: { type: 'PERCENT', value: 170 } }, char: { ratioPct: 98, spacingPct: -2 } } } },
    { op: 2, paragraph: 0, merge: { format: { char: { ratioPct: 99, spacingPct: -1 } } } },
    { add: [{ op: 'tighten', at: ['s0/p1..p2', 's0/p3#t0'], line_down: 5, reason: '쪽 맞추기' }, { op: 'tighten', at: ['s0/p3'], condense: 97, reason: '쪽 맞추기' }] },
  ]);
  // patch 는 dry_run 의 원래 ops 에 그대로 든다(홑 글 insert 도 paragraphs 로 풀려 그 문단에)
  const applied = applyDryRunPatch(ops, pp.patch);
  assert.equal(applied.errors, undefined, JSON.stringify(applied.errors));
  assert.deepEqual(applied.ops[1].paragraphs[0].format.paragraph, { align: 'LEFT', lineSpacing: { type: 'PERCENT', value: 175 } });
  assert.deepEqual(applied.ops[2].paragraphs[0], { text: '홑 글', style: '본문', format: { char: { ratioPct: 99, spacingPct: -1 } } });
  assert.equal(applied.ops.filter((o) => o.op === 'tighten').length, 2);
  // 영수증 글: 잇지 못한 곳이 있으면 partial, 건너뛴 쪽은 읽기 길
  const fix = sparseFix({ page: 2, from: 0, need_px: 60, margin_px: 62.3, chosen: { risk: 3.1, picks: [pick('s0/p1', 5, 175, 100), pick('s0/p8', 5, 175, 100)], pages: 2, room_hu: 300 } }, { map, ops, dryRunId: 'd1' });
  assert.equal(fix.partial, true); assert.match(fix.text, /^3쪽 글 4,500 HU 를 앞 쪽으로: 1~3쪽에서 4,673 HU/); assert.match(fix.text, /op 로 잇지 못한 1곳\(s0\/p8\)/);
  assert.match(sparseFix({ page: 5, later: true }, { dryRunId: 'd1' }).text, /read\(view='tighten', id='p6', dry_run_id='d1'\)/);
});

test('② MCP: dry_run 이 새로 만든 거의 빈 쪽 → fix.patch 로 다시 dry_run 하면 그 쪽이 없어진다 · read(view=tighten, dry_run_id) 도 patch', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tighten-fix-'));
  const file = path.join(dir, '쪽맞추기.hwpx'); fs.writeFileSync(file, chapters(30));
  const srv = await startServer();
  t.after(async () => { await srv.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const doc = await uploadDoc(srv.base, srv.tokens.a, file);
  const m = await connectV3(srv, 'a'); t.after(() => m.close());
  // 1장 끝(s0/p30) 뒤에 네 문단 — 1장이 3쪽으로 넘쳐 3쪽에 두 문단만 남는다(4쪽 = 2장, 서식이 정한 새 쪽)
  const ops = [{ op: 'insert', after: 's0/p30', paragraphs: [31, 32, 33, 34].map((i) => ({ text: item(i) })) }];
  const dry = await m.edit(doc.id, ops, { dryRun: true });
  assert.equal(dry.failed, undefined, JSON.stringify(dry));
  assert.equal(dry.pages.now, 3); assert.equal(dry.pages.all_applied, 4);
  const sp = dry.pages.sparse?.[0]; assert.ok(sp, JSON.stringify(dry.pages));
  assert.equal(sp.page, 3); assert.ok(sp.fix?.patch, JSON.stringify(sp));
  assert.equal(sp.fix.partial, undefined, sp.fix.text);
  assert.match(sp.fix.text, /^3쪽 글 [\d,]+ HU 를 앞 쪽으로: 1~3쪽에서 [\d,]+ HU\(여유 100 HU 포함\) 줄이는 위험량이 가장 작은 안\(조판으로 확인 — 3쪽이 없어지고 2쪽 끝에 [\d,]+ HU 남음\) · 위험량 합 [\d.]+ · \d+곳/);
  assert.match(sp.fix.text, /이번 호출의 넣기 문단 4개는 \{op, paragraph, merge:\{format\}\}/);
  assert.match(sp.fix.text, /있던 문단·표 \d+곳은 \{add:\{op:'tighten', at\}\}/);
  assert.match(dry.pages.note, /고치는 안\(앞 쪽으로 당기기 — 위험량이 가장 작은 것, patch\)은 sparse\[\]\.fix/);
  assert.ok(sp.fix.risk > 0 && sp.fix.hu > 0);
  // 그 patch 로 다시 dry_run → 3쪽(그 쪽이 없어짐), 거의 빈 쪽 없음
  const again = await m.call('edit', { doc_id: doc.id, dry_run_id: dry.dry_run_id, patch: sp.fix.patch, dry_run: true });
  assert.equal(again.failed, undefined, JSON.stringify(again));
  assert.equal(again.pages.all_applied, 3, JSON.stringify(again.pages));
  assert.equal(again.pages.sparse, undefined, JSON.stringify(again.pages));
  // read(view='tighten', id='p3', dry_run_id): 같은 사본을 재고 patch 를 준다
  const view = await m.read(doc.id, { view: 'tighten', id: 'p3', dry_run_id: dry.dry_run_id });
  assert.match(view, /dry_run\('[^']+'\) 을 반영한 사본/);
  const line = /^patch\(dry_run_id='([^']+)'[^)]*\): (\[.*\])$/m.exec(view); assert.ok(line, view);
  assert.equal(line[1], dry.dry_run_id); assert.doesNotMatch(view, /^ops: /m);
  const viaView = await m.call('edit', { doc_id: doc.id, dry_run_id: dry.dry_run_id, patch: JSON.parse(line[2]), dry_run: true });
  assert.equal(viaView.pages.all_applied, 3, JSON.stringify(viaView.pages));
  await assert.rejects(m.read(doc.id, { view: 'tighten', id: 'p3', at: 's0/p1', dry_run_id: dry.dry_run_id }), /at 은 지금 문서의 주소라 dry_run_id 와 함께 쓰지 않습니다/);
  await assert.rejects(m.read(doc.id, { view: 'tighten', dry_run_id: 'zz' }), /dry_run_id zz 를 찾지 못했습니다/);
  // [hwpx-cowork] 2026-12-13 요청 번호와 dry_run_id 를 함께 줘도 dry_run 사본을 잰다(실험 e3-cc·e5-cx 가 이 꼴로 BAD_ARGS — 요청 없이 낸 dry_run 이면 요청 번호는 상관없다)
  assert.match(await m.read(doc.id, { view: 'tighten', id: '1/p3', dry_run_id: dry.dry_run_id }), /dry_run\('[^']+'\) 을 반영한 사본/);
  // ③ 이미 거의 빈 쪽이 있는 문서에 그 쪽을 건드리지 않는 op → 안을 내지 않는다(새로 생긴 쪽만)
  const file2 = path.join(dir, '이미빈쪽.hwpx'); fs.writeFileSync(file2, chapters(34));
  const doc2 = await uploadDoc(srv.base, srv.tokens.a, file2);
  const dry2 = await m.edit(doc2.id, [{ op: 'format', at: 's0/p36', char: { bold: true } }], { dryRun: true });
  assert.equal(dry2.pages.sparse?.[0]?.page, 3, JSON.stringify(dry2.pages));
  assert.equal(dry2.pages.sparse[0].fix, undefined);
});
