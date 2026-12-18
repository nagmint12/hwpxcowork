// 칸·글상자 문단 주소의 메모 셈(2026-12-14 §5.6 안 1 — 사용자 결정 '새 셈이 기본, 예전 것은 호환 안 돼도 된다'):
// 메모 안 문단은 '/m' 으로 따로 세고 '/n' 은 표 칸·캡션·글상자 문단만 센다 — 글 있는 문단에 메모를 달아도(메모가 표 앞에 놓여도) 칸 번호가 밀리지 않는다.
// 예전 셈으로 meta 에 적힌 중첩 주소는 문서를 처음 열 때 한 번 옮긴다(server/service.js _migrateMemoRefs · engine/doc.js memoCountRef)
// 임시 저장소만 쓴다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { twoTableHostBytes } from './helpers/two-table-host.mjs';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';

const kids = (doc) => doc.sections[0].bodyParas[0].children.map((c) => c.ref);
const cellTexts = (doc) => doc.sections[0].bodyParas[0].children.filter((c) => !c.memo && !c.hidden).map((c) => `${c.ref}=${Section.text(c, 'final')}`);

test('엔진: 글 있는 문단에 메모를 달아도 칸 문단 /n 번호는 그대로 — 메모 안 문단은 /m', async () => {
  const doc = await HwpxDoc.load(twoTableHostBytes({ lead: '표지 머리' }));
  const before = cellTexts(doc);
  assert.ok(before.length > 4, '표 둘의 칸 문단');
  doc.addMemo('s0/p0', { start: 0, end: 2, text: '작업 기록\n둘째 줄\n셋째 줄', author: '시험' });
  const again = await HwpxDoc.load(Buffer.from(await doc.save()));
  for (const d of [doc, again]) {
    assert.deepEqual(cellTexts(d), before, '칸 문단의 주소와 글이 메모 전과 같다');
    const memoKids = kids(d).filter((r) => /\/m\d+$/.test(r));
    assert.deepEqual(memoKids, ['s0/p0/m0', 's0/p0/m1', 's0/p0/m2'], '메모 줄은 /m 차례');
    assert.equal(Section.text(d.sections[0].byRef('s0/p0/m1'), 'final'), '둘째 줄', '/m 주소로 메모 문단을 찾는다');
    assert.equal(d.memos().at(-1).text, '작업 기록\n둘째 줄\n셋째 줄', '메모 목록은 그대로');
  }
  // 메모를 지워도 칸 번호는 그대로
  const id = again.memos().at(-1).id;
  again.deleteMemo(id);
  assert.deepEqual(cellTexts(again), before);
  assert.equal(kids(again).some((r) => /\/m\d+$/.test(r)), false);
});

test('엔진: memoCountRef — 예전 셈(메모 문단도 /n)의 주소를 지금 셈으로, 꼬리(#t0)는 그대로', async () => {
  const doc = await HwpxDoc.load(twoTableHostBytes({ lead: '표지 머리' }));
  assert.equal(doc.memoCountDiffers(), false, '메모가 없으면 두 셈이 같다');
  doc.addMemo('s0/p0', { start: 0, end: 2, text: '가\n나\n다', author: '시험' });
  assert.equal(doc.memoCountDiffers(), true);
  // 예전 셈 = 지운 개체 안(/d)을 뺀 자식의 XML 차례. 메모는 표 A 앞(글 '표지 머리' 를 감쌈) — 예전 /n0 이 메모 첫 줄이었다
  const p = doc.sections[0].bodyParas[0];
  const visible = p.children.filter((c) => !c.hidden);
  visible.forEach((c, k) => assert.equal(doc.memoCountRef(`s0/p0/n${k}`), c.ref, `예전 /n${k}`));
  const lastMemo = visible.map((c) => !!c.memo).lastIndexOf(true);
  const firstCell = visible.findIndex((c, i) => i > lastMemo && !c.memo);
  assert.notEqual(visible[firstCell].ref, `s0/p0/n${firstCell}`, '메모 뒤 칸 — 두 셈이 갈린다');
  assert.equal(doc.memoCountRef(`s0/p0/n${firstCell}#t0`), `${visible[firstCell].ref}#t0`);
  assert.equal(doc.memoCountRef('s0/p0'), 's0/p0', '본문 문단은 그대로');
  assert.equal(doc.memoCountRef(`s0/p0/n${visible.length + 3}`), null, '없는 주소는 null(부르는 쪽이 그대로 둔다)');
});

test('서버: 예전 셈으로 적힌 meta 주소를 처음 열 때 한 번 옮긴다(memoRefs 표시·기록 한 줄), 다시 열면 그대로', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-memo-count-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = await HwpxDoc.load(twoTableHostBytes({ lead: '표지 머리' }));
  src.addMemo('s0/p0', { start: 0, end: 2, text: '가\n나\n다', author: '시험' });
  const bytes = Buffer.from(await src.save());
  const p = src.sections[0].bodyParas[0];
  const visible = p.children.filter((c) => !c.hidden);
  const lastMemo = visible.map((c) => !!c.memo).lastIndexOf(true);
  const k = visible.findIndex((c, i) => i > lastMemo && !c.memo);   // 예전 셈의 칸 주소(메모 줄 셋 뒤의 첫 칸 문단)
  const target = visible[k];
  const store = new Store(dir);
  const meta0 = store.create({ fileName: 'memo.hwpx', bytes, by: '시험' });
  assert.equal(meta0.memoRefs, 1, '새 문서는 처음부터 새 셈');
  // 예전 서버가 남긴 meta 꼴: 표시 없음 + 예전 셈 주소
  const meta = store.readMeta(meta0.id);
  delete meta.memoRefs;
  meta.proposals.push({ pid: 1, type: 'replace', status: 'pending', ref: `s0/p0/n${k}`, by: '시험', rid: null, text: 'x', at: new Date().toISOString() });
  meta.requests.push({ rid: 1, status: 'done', ref: `s0/p0/n${k}`, target: { ref: `s0/p0/n${k}`, tableKey: `s0/p0/n${k}#t0` }, log: [] });
  const fv = meta.formatVersion;
  store.saveMeta(meta);
  const mk = () => new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { ai: {}, agents: {}, verify: { pages: false } }, ai: { enabled: false } });
  await mk()._load(meta0.id);
  const after = store.readMeta(meta0.id);
  assert.equal(after.memoRefs, 1);
  assert.equal(after.proposals[0].ref, target.ref, '제안 주소 → 같은 칸 문단의 지금 주소');
  assert.equal(after.requests[0].target.ref, target.ref);
  assert.equal(after.requests[0].target.tableKey, `${target.ref}#t0`);
  assert.notEqual(target.ref, `s0/p0/n${k}`, '실제로 옮긴 경우를 본다');
  assert.ok(after.formatVersion !== fv, '열린 편집기가 다시 열게');
  assert.ok((after.activity || []).some((x) => x.type === 'migrate.memoRefs'), '기록 한 줄');
  const doc = await HwpxDoc.load(bytes);
  assert.equal(Section.text(doc.sections[0].byRef(after.proposals[0].ref), 'final'), Section.text(target, 'final'));
  await mk()._load(meta0.id);
  assert.equal(store.readMeta(meta0.id).proposals[0].ref, target.ref, '다시 열면 그대로(두 번 옮기지 않는다)');
});

test('서버: 표시 없는 문서라도 갈리는 문단이 없으면 주소를 건드리지 않고 표시만 한다', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-memo-count-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new Store(dir);
  const meta0 = store.create({ fileName: 'plain.hwpx', bytes: twoTableHostBytes({ lead: '' }), by: '시험' });
  const meta = store.readMeta(meta0.id);
  delete meta.memoRefs;
  meta.proposals.push({ pid: 1, type: 'replace', status: 'pending', ref: 's0/p0/n3', by: '시험', rid: null, text: 'x', at: new Date().toISOString() });
  const fv = meta.formatVersion; const upd = meta.updatedAt;
  store.saveMeta(meta);
  const upd2 = store.readMeta(meta0.id).updatedAt;
  await new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { ai: {}, agents: {}, verify: { pages: false } }, ai: { enabled: false } })._load(meta0.id);
  const after = store.readMeta(meta0.id);
  assert.equal(after.memoRefs, 1);
  assert.equal(after.proposals[0].ref, 's0/p0/n3');
  assert.equal(after.formatVersion, fv);
  assert.equal(after.updatedAt, upd2, '마지막 수정 시각은 그대로');
  assert.ok(upd);
});
