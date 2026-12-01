// v3 캡션 자리(2026-11-27 — docs/MCP_REDESIGN_2026-11-16.md §23): 읽기가 표마다(칸 안 표의 칸 안 표…) 저장된 캡션 자리를 보이고,
// table_edit {op:'table', caption_position, caption_align} 이 그 표 자신의 캡션만 고치며(옆 캡션은 자리에 맞춰 표 폭을 줄인다),
// like 로 본뜬 새 표는 본보기의 캡션 자리까지(오른쪽 캡션이면 오른쪽) 따르고, 본보기 없는 새 표는 옆 캡션을 빌리지 않는다.
// 운영 문서 mwuel3wt1692f9 #3·#4: 오른쪽 캡션을 '위'라고 답하고, 위로 옮기려다 표를 다시 만들어 오른쪽 캡션이 그대로 남았다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { docBytesSync } from '../engine/toc.js';
import { textLines } from '../server/mcp2/views.js';
import { pageTsvLines } from '../server/mcp2/tsv-view.js';
import { parseOps } from '../server/mcp2/ops.js';
import { captionIn } from '../engine/caption-place.js';
import { captionNestedDoc, CAP_NESTED } from './helpers/caption-nested-doc.mjs';

const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const { A, B, C, D } = CAP_NESTED;
const MM = 7200 / 25.4;

async function setup(t, docPromise = captionNestedDoc()) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-caption-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'd'), configFile: path.join(tmp, 'c.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'caption.hwpx', bytes: Buffer.from(docBytesSync(await docPromise)), by: user.name }).id;
  const rid = (await service.createRequest(docId, { kind: 'instruct', instruction: '캡션 자리', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, 'codex', 'sess-1', { docId, rid });
  return { store, service, docId, rid };
}
const applyAll = async (service, docId) => { for (const p of (await service.listProposals(docId)).filter((x) => x.status === 'pending')) await service.applyProposal(docId, p.pid, user); };
const place = (doc, key) => { const c = doc.tables({ captionPlace: true }).find((t) => t.key === key).caption; return c.align ? `${c.side}/${c.align}` : c.side; };
/** 표 key 의 XML 머리(첫 hp:tr 앞)·표 폭·캡션 */
function head(doc, key) {
  const { sec, t } = doc._tableTarget(key);
  const xml = sec.xml.slice(t.start, t.end); const h = xml.slice(0, xml.indexOf('<hp:tr'));
  return { h, width: Number(/<hp:sz width="(\d+)"/.exec(h)[1]), cap: captionIn(h), room: doc._tableRoom(sec, t) };
}

test('읽기: 4단 중첩 표마다 캡션 자리 — 본문 TSV 의 캡션 줄·표 목록·편집 대상(targets) 모두', async (t) => {
  const doc = await captionNestedDoc();
  const text = pageTsvLines(textLines(doc, { surface: 'v3' }).lines).text;
  for (const [key, ko] of [[A, '아래'], [B, '위'], [C, '위'], [D, '위']]) assert.ok(text.includes(`▦ ${key} 표 ${key === D ? '2×2' : '2×1'} · 캡션(위치: ${ko}) [`), `${key} ${ko}\n${text}`);
  // v2 본문 보기는 그대로(캡션 자리 문구를 싣지 않는다)
  assert.doesNotMatch(textLines(doc, { surface: 'v2' }).lines.map((l) => l.text).join('\n'), /위치:/);
  const { service, docId } = await setup(t);
  const targets = await service.agentRead(docId, { view: 'targets', kinds: ['table_caption', 'table'], surface: 'v3' }, user);
  for (const [key, side] of [[A, 'BOTTOM'], [B, 'TOP'], [C, 'TOP'], [D, 'TOP']]) {
    assert.ok(targets.text.includes(`"object":"${key}","caption_position":"${side}"`) || targets.text.includes(`"object":"${key}","text":`), targets.text);
    assert.match(targets.text, new RegExp(`"kind":"table_caption","object":"${key.replace(/[/#]/g, (m) => `\\${m}`)}","caption_position":"${side}"`));
  }
  const list = await service.agentRead(docId, { view: 'tables', surface: 'v3' }, user);
  assert.match(list.text, /s0\/p1\/n2\/n2#t0 2×1 「\[표 \] 표 C 장소」 캡션\(위치: 위\)/);
});

test('table_edit 캡션 자리: A 위 · B 오른쪽 아래 · C 왼쪽 · D 아래 — 그 표 자신의 캡션만, 옆 캡션은 자리에 맞춰 표 폭을 줄인다', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  const ops = [[A, { caption_position: 'TOP' }], [B, { caption_position: 'RIGHT', caption_align: 'BOTTOM' }], [C, { caption_position: 'LEFT' }], [D, { caption_position: 'BOTTOM' }]]
    .map(([table, o]) => ({ op: 'table_edit', table, ops: [{ op: 'table', ...o }] }));
  const dry = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops }, user, 'codex');
  assert.ok(!dry.failed, JSON.stringify(dry.failed));
  const saved = await service.agentEdit(docId, { surface: 'v3', rid, ops }, user, 'codex');
  assert.ok(!saved.failed, JSON.stringify(saved.failed));
  const labels = (await service.listProposals(docId)).filter((p) => p.status === 'pending').flatMap((p) => p.tableEdit.labels);
  assert.ok(labels.includes('캡션 오른쪽 아래') && labels.includes('캡션 왼쪽 위') && labels.includes('캡션 위') && labels.includes('캡션 아래'), labels.join(' · '));
  await applyAll(service, docId);
  const doc = await store.doc(docId);
  assert.deepEqual([A, B, C, D].map((k) => place(doc, k)), ['TOP', 'RIGHT/BOTTOM', 'LEFT/TOP', 'BOTTOM']);
  // 위·아래 캡션: 목록 vertAlign TOP, lastWidth = 표 폭. 옆 캡션: lastWidth = 캡션 폭(한/글 2022 가 다시 저장한 값 — 8503), 표 + 간격 + 캡션 폭이 자리 안에
  for (const k of [A, B, C, D]) {
    const x = head(doc, k);
    assert.equal(/\slastWidth="(\d+)"/.exec(x.cap.tag)[1], String(k === B || k === C ? x.cap.placement.width : x.width), `${k} lastWidth`);
    if (k === A || k === D) assert.match(x.cap.subList, /vertAlign="TOP"/);
    if (k === B || k === C) assert.ok(x.width + x.cap.placement.gap + x.cap.placement.width <= x.room, `${k} 폭 ${x.width} + 캡션이 자리 ${x.room} 안`);
  }
  // C 는 B 가 줄어든 뒤의 칸 폭에 맞춘다(반영할 때 다시 잰다 — 바깥 표부터 반영)
  assert.ok(head(doc, C).width + 850 + 8503 <= head(doc, C).room);
  // 캡션 글은 그대로
  assert.deepEqual([A, B, C, D].map((k) => doc.tables().find((x) => x.key === k).caption.text), ['[표 ] 표 A 계획', '[표 ] 표 B 일정', '[표 ] 표 C 장소', '[표 ] 표 D 비용']);
});

test('되돌리기: 캡션 자리·표 폭이 고치기 전으로', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  const before = head(await store.doc(docId), B);
  await service.agentEdit(docId, { surface: 'v3', rid, ops: [{ op: 'table_edit', table: B, ops: [{ op: 'table', caption_position: 'RIGHT', caption_align: 'CENTER' }] }] }, user, 'codex');
  await applyAll(service, docId);
  assert.equal(place(await store.doc(docId), B), 'RIGHT/CENTER');
  const p = (await service.listProposals(docId)).find((x) => x.type === 'table_edit');
  await service.undoProposal(docId, p.pid, user);
  const after = head(await store.doc(docId), B);
  assert.equal(place(await store.doc(docId), B), 'TOP');
  assert.equal(after.width, before.width);
  assert.equal(after.cap.tag, before.cap.tag);
});

test('꼴: v2 는 caption_position 을 모르는 키로 거절, v3 는 받는다 · 캡션 없는 표·위아래에 caption_align 은 오류', async (t) => {
  const op = { op: 'table_edit', table: A, ops: [{ op: 'table', caption_position: 'RIGHT' }] };
  assert.match(parseOps([op], { surface: 'v2' }).errors[0].error, /Unrecognized key: "caption_position"/);
  assert.equal(parseOps([op], { surface: 'v3' }).errors.length, 0);
  const { service, docId, rid } = await setup(t);
  const bad = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops: [{ op: 'table_edit', table: A, ops: [{ op: 'table', caption_position: 'TOP', caption_align: 'BOTTOM' }] }] }, user, 'codex');
  assert.match(JSON.stringify(bad.failed), /caption_align\(세로 맞춤\)은 왼쪽·오른쪽 캡션에만/);
});

test('like 복사: 오른쪽 캡션 표를 본뜨면 오른쪽 캡션·같은 폭(본문 표), 칸 안 표도 본보기 자리 그대로 · 본보기 없는 새 표는 옆 캡션을 빌리지 않는다', { timeout: 60000 }, async (t) => {
  const { store, service, docId, rid } = await setup(t);
  // B 를 오른쪽 아래 캡션으로 만든 문서에서
  await service.agentEdit(docId, { surface: 'v3', rid, ops: [{ op: 'table_edit', table: B, ops: [{ op: 'table', caption_position: 'RIGHT', caption_align: 'BOTTOM' }] }, { op: 'table_edit', table: A, ops: [{ op: 'table', caption_position: 'RIGHT' }] }] }, user, 'codex');
  await applyAll(service, docId);
  const rows = [['일정'], ['']];
  const cRef = (await store.doc(docId)).tables().find((x) => x.key === C).cells.find((c) => c.row === 0 && c.col === 0).refs[0];
  const out = await service.agentEdit(docId, { surface: 'v3', rid, ops: [
    { op: 'table', after: 's0/p1', rows, caption: '복사 본문', like: A },                      // 본문 표 ← A(오른쪽 위)
    { op: 'table', after: cRef, rows, caption: '복사 칸 안', like: B },                         // C 칸 안 ← B(오른쪽 아래)
    { op: 'table', after: 's0/p0', rows, caption: '본보기 없음' },                               // 본보기 없이(문서 첫 표 A 가 오른쪽 캡션)
  ] }, user, 'codex');
  assert.ok(!out.failed, JSON.stringify(out.failed));
  const notes = JSON.stringify(out.notes);
  assert.match(notes, /캡션 자리 = 오른쪽 위\(like 표 s0\/p1#t0 그대로\)/);
  assert.match(notes, /캡션 자리 = 오른쪽 아래\(like 표 s0\/p1\/n2#t0 그대로\)/);
  assert.match(notes, /캡션 자리 = 위 —/);
  await applyAll(service, docId);
  const doc = await store.doc(docId);
  const byText = (s) => doc.tables().find((x) => x.caption?.text.includes(s));
  const copyBody = byText('복사 본문'); const copyCell = byText('복사 칸 안'); const plain = byText('본보기 없음');
  assert.equal(place(doc, copyBody.key), 'RIGHT/TOP');
  assert.equal(head(doc, copyBody.key).width, head(doc, byText('표 A 계획').key).width, '본뜬 본문 표 폭 = 본보기 폭');
  assert.equal(place(doc, copyCell.key), 'RIGHT/BOTTOM');
  // 칸 안 복사 표는 C(앞에 표가 들어 주소가 옮겨 간 C)의 칸 안에
  assert.ok(copyCell.key.startsWith(`${byText('표 C 장소').key.replace('#t0', '')}/`), `칸 안 표 열쇠 ${copyCell.key}`);
  const cc = head(doc, copyCell.key);
  assert.ok(cc.width + cc.cap.placement.gap + cc.cap.placement.width <= cc.room, `칸 안 복사 표 ${cc.width} + 캡션이 칸 ${cc.room} 안`);
  assert.equal(place(doc, plain.key), 'TOP');
});

// ───────── 2026-11-27 오후: 표 고치기 되돌리기 정규식 고침, 그림 캡션 자리(figure_edit — §25) ─────────

test('표 고치기 되돌리기: 캡션 모양만 고치기 전으로·캡션 글은 지금 것(고친 뒤 캡션 글을 바꿔도 되돌린다) · 예전 셈 지문도 받는다', async () => {
  const { restoreTableXml, tableSkeletonHash, tableSkeletonHashLegacy } = await import('../engine/table-edit.js');
  const doc = await captionNestedDoc();
  const res = doc.editTable(B, [{ op: 'table', caption_position: 'RIGHT', caption_align: 'BOTTOM' }]);
  // 고친 뒤 사람이 캡션 글을 고쳤다
  const s = doc.sections[0]; s.load(s.xml.replace('표 B 일정', '표 B 바뀐 일정'));
  const { sec, t } = doc._tableTarget(B);
  const now = sec.xml.slice(t.start, t.end);
  assert.equal(tableSkeletonHash(now), res.undo.skeleton, '캡션 글은 뼈대 지문에 들지 않는다');
  const back = restoreTableXml(now, res.before, res.undo);
  assert.match(back, /<hp:caption side="TOP"/);
  assert.match(back, /표 B 바뀐 일정/);
  assert.doesNotMatch(back, /표 B 일정</);
  // 예전 셈(캡션 글까지 든 머리)으로 저장된 지문: 그 뒤 캡션이 그대로면 되돌린다
  const doc2 = await captionNestedDoc();
  const res2 = doc2.editTable(B, [{ op: 'table', caption_position: 'LEFT' }]);
  const x2 = doc2._tableTarget(B); const now2 = x2.sec.xml.slice(x2.t.start, x2.t.end);
  assert.match(restoreTableXml(now2, res2.before, { ...res2.undo, skeleton: tableSkeletonHashLegacy(now2) }), /<hp:caption side="TOP"/);
});

test('figure_edit: 본문 그림·칸 안 그림의 캡션 자리 — 읽기에 보이고, 옆 캡션은 그림을 줄여 맞추며, 제안 하나·되돌리기 · v2 는 모르는 op', { timeout: 60000 }, async (t) => {
  const { makePng } = await import('./helpers/image.mjs');
  const { captionFigureDoc } = await import('./helpers/caption-nested-doc.mjs');
  const built = await captionFigureDoc(makePng(400, 200));
  const text = pageTsvLines(textLines(built.doc, { surface: 'v3' }).lines).text;
  assert.match(text, /▣ 그림 「\[그림 \] 그림 갑 본문」 캡션\(위치: 아래\) .*id='s0\/p1#1'/);
  assert.match(text, /▣ 그림 「\[그림 \] 그림 을 칸 안」 캡션\(위치: 아래\) .*id='s0\/p2\/n2#1'/);
  assert.doesNotMatch(textLines(built.doc, { surface: 'v2' }).lines.map((l) => l.text).join('\n'), /위치:/);
  assert.match(parseOps([{ op: 'figure_edit', figure: 's0/p1#1', caption_position: 'TOP' }], { surface: 'v2' }).errors[0].error, /모르는 op "figure_edit".*v3 연결의 실험 기능/);
  const { store, service, docId, rid } = await setup(t, Promise.resolve(built.doc));
  const bad = await service.agentEdit(docId, { surface: 'v3', rid, dryRun: true, ops: [{ op: 'figure_edit', figure: 's0/p9#1', caption_position: 'TOP' }] }, user, 'codex');
  assert.match(JSON.stringify(bad.failed), /그림을 찾지 못했습니다: s0\/p9#1/);
  const out = await service.agentEdit(docId, { surface: 'v3', rid, ops: [
    { op: 'figure_edit', figure: 's0/p1#1', caption_position: 'RIGHT', caption_align: 'CENTER' },
    { op: 'figure_edit', figure: 's0/p2/n2#1', caption_position: 'LEFT' },
  ] }, user, 'codex');
  assert.ok(!out.failed, JSON.stringify(out.failed));
  const props = (await service.listProposals(docId)).filter((p) => p.status === 'pending');
  assert.equal(props.length, 1, '그림 고치기 둘은 제안 하나');
  assert.equal(props[0].pageLayout.title, '그림 캡션');
  assert.match(props[0].pageLayout.labels.join(' | '), /그림 캡션 오른쪽 가운데 · 캡션이 들어가게 그림 폭 150\.0 → .*\(s0\/p1#1\) \| 그림 캡션 왼쪽 위 · 캡션이 들어가게 그림 폭/);
  await applyAll(service, docId);
  const doc = await store.doc(docId);
  const figs = doc.figures({ captionPlace: true });
  assert.deepEqual(figs.map((f) => (f.caption.align ? `${f.caption.side}/${f.caption.align}` : f.caption.side)), ['RIGHT/CENTER', 'LEFT/TOP']);
  // 그림 + 간격 + 캡션 폭이 자리(본문 150mm / 칸 안쪽 폭) 안
  assert.ok(figs[0].width + 850 + 8503 <= 42519, `본문 그림 ${figs[0].width}`);
  assert.ok(figs[1].width + 850 + 8503 <= doc._tableTarget(doc.tables()[0].key).t.cells.find((c) => c.row === 1).width - 1020, `칸 안 그림 ${figs[1].width}`);
  assert.deepEqual(figs.map((f) => f.caption.text), ['[그림 ] 그림 갑 본문', '[그림 ] 그림 을 칸 안'], '캡션 글 그대로');
  // 되돌리기 — 고치기 전 자리·폭
  await service.undoProposal(docId, props[0].pid, user);
  const undone = (await store.doc(docId)).figures({ captionPlace: true });
  assert.deepEqual(undone.map((f) => [f.caption.side, f.width]), [['BOTTOM', 42519], ['BOTTOM', built.doc.figures()[1].width]]);
});
