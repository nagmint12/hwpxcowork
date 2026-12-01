// 저장소의 메모리 문서 읽기(server/store.js Store.doc — 2026-11-24 문서 열기 속도): 같은 문서·같은 기록을 여럿이 한꺼번에 처음 읽으면 한 번만 읽는다.
// 예전에는 요청마다 따로 읽어, 서버를 켠 뒤 문서를 처음 여는 순간(문서 정보·메모·변경·문단 목록·작업본 요청이 함께 온다) 문서를 그 수만큼 통째로
// 해석했다(212쪽 문서 0.4초 × 5 — 그동안 서버 전체가 멈춘다). 지켜야 할 것:
//   ① 함께 기다린 요청은 같은 문서 객체를 받고 그 객체가 캐시에 남는다(데워진 뒤와 같다).
//   ② 읽는 동안 캐시를 지우면(반쯤 고친 문서 버리기·파일 바꾸기) 그 뒤에 온 요청은 새로 읽고, 앞서 읽던 것은 캐시에 넣지 않는다.
//   ③ 읽는 동안 더 새 기록이 캐시에 들어오면 덮지 않는다.
//   ④ 읽다 실패하면 함께 기다린 요청이 모두 실패하고, 다음 요청은 다시 읽는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../server/store.js';
import { HwpxDoc } from '../engine/doc.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BYTES = fs.readFileSync(path.join(here, 'fixtures', 'toc_source.hwpx'));

/** 임시 저장소 + 문서 하나(캐시는 비운 채) + HwpxDoc.load 를 세는 감싸기 */
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-doc-'));
  const store = new Store(dir);
  const meta = store.create({ fileName: '시험.hwpx', bytes: BYTES, by: '시험' });
  const orig = HwpxDoc.load;
  const state = { loads: 0, fail: 0, gate: null };
  HwpxDoc.load = async (buf) => {
    state.loads++;
    if (state.gate) await state.gate;                 // 읽는 중인 상태를 붙잡아 둔다
    if (state.fail > 0) { state.fail--; throw new Error('시험: 읽기 실패'); }
    return orig.call(HwpxDoc, buf);
  };
  return { store, id: meta.id, state, done() { HwpxDoc.load = orig; fs.rmSync(dir, { recursive: true, force: true }); } };
}
function gate() { let open; const p = new Promise((r) => { open = r; }); return { p, open }; }

test('한꺼번에 처음 읽는 요청은 한 번만 읽고 같은 문서를 받는다', async () => {
  const t = setup();
  try {
    const docs = await Promise.all([1, 2, 3, 4, 5].map(() => t.store.doc(t.id)));
    assert.equal(t.state.loads, 1, '다섯 요청에 읽기 한 번');
    for (const d of docs) assert.equal(d, docs[0]);
    assert.equal(t.store.cache.get(t.id).doc, docs[0]);
    assert.equal(t.store._loading.size, 0, '읽기가 끝나면 기다림 목록에서 뺀다');
    assert.equal(await t.store.doc(t.id), docs[0], '그 뒤는 캐시에서');
    assert.equal(t.state.loads, 1);
    assert.equal(await t.store.doc('nothere'), null);
    assert.equal(t.state.loads, 1);
  } finally { t.done(); }
});

test('읽는 동안 캐시를 지우면 뒤에 온 요청은 새로 읽고, 앞서 읽던 문서는 캐시에 넣지 않는다', async () => {
  const t = setup();
  try {
    const g = gate(); t.state.gate = g.p;
    const p1 = t.store.doc(t.id);
    const p1b = t.store.doc(t.id);
    assert.equal(t.state.loads, 1);
    t.store.cache.delete(t.id);                      // 반쯤 고친 문서를 버릴 때·파일을 통째로 바꿀 때 서비스가 부른다
    const p2 = t.store.doc(t.id);                    // 지운 뒤에 온 요청
    assert.equal(t.state.loads, 2, '지운 뒤의 요청은 앞선 읽기에 끼지 않는다');
    g.open(); t.state.gate = null;
    const [d1, d1b, d2] = await Promise.all([p1, p1b, p2]);
    assert.equal(d1, d1b); assert.notEqual(d1, d2);
    assert.equal(t.store.cache.get(t.id).doc, d2, '캐시에는 지운 뒤에 읽은 문서만 남는다');
    assert.equal(t.store._loading.size, 0);
  } finally { t.done(); }
});

test('읽는 동안 더 새 기록이 캐시에 들어오면 덮지 않는다 · 기록이 다르면 앞선 읽기에 끼지 않는다', async () => {
  const t = setup();
  try {
    const g = gate(); t.state.gate = g.p;
    const p1 = t.store.doc(t.id);
    const newer = { marker: '더 새 기록의 문서' };
    t.store.cache.set(t.id, { version: 2, doc: newer });   // 커밋이 끝나며 새 기록을 넣었다(meta 는 아직 1)
    g.open(); t.state.gate = null;
    const d1 = await p1;
    assert.ok(d1 instanceof HwpxDoc);
    assert.equal(t.store.cache.get(t.id).doc, newer, '더 새 기록을 옛 기록으로 덮지 않는다');

    // meta 가 기록 2 가 되면: 캐시의 2 를 그대로 준다
    const meta = t.store.readMeta(t.id); meta.version = 2; t.store.saveMeta(meta);
    assert.equal(await t.store.doc(t.id), newer);

    // 기록 2 를 읽는 동안 meta 가 3 이 되면 그 요청은 따로 읽는다
    t.store.cache.delete(t.id);
    const g2 = gate(); t.state.gate = g2.p; const before = t.state.loads;
    const a = t.store.doc(t.id);
    meta.version = 3; t.store.saveMeta(meta);
    const b = t.store.doc(t.id);
    assert.equal(t.state.loads, before + 2, '기록이 다른 요청은 함께 기다리지 않는다');
    g2.open(); t.state.gate = null;
    const [da, db] = await Promise.all([a, b]);
    assert.notEqual(da, db);
    assert.deepEqual([t.store.cache.get(t.id).version, t.store.cache.get(t.id).doc === db], [3, true], '캐시에는 새 기록의 문서');
    assert.equal(t.store._loading.size, 0);
  } finally { t.done(); }
});

test('읽다 실패하면 함께 기다린 요청이 모두 실패하고 다음 요청은 다시 읽는다 — 처리 안 된 rejection 없음', async () => {
  const t = setup();
  const unhandled = []; const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    t.state.fail = 1;
    const results = await Promise.allSettled([t.store.doc(t.id), t.store.doc(t.id), t.store.doc(t.id)]);
    assert.deepEqual(results.map((r) => r.status), ['rejected', 'rejected', 'rejected']);
    assert.equal(t.state.loads, 1);
    assert.equal(t.store._loading.size, 0, '실패한 읽기는 기다림 목록에 남지 않는다');
    assert.equal(t.store.cache.has(t.id), false);
    const doc = await t.store.doc(t.id);
    assert.ok(doc instanceof HwpxDoc);
    assert.equal(t.state.loads, 2);

    // 파일이 없어 곧바로 던지는 경우(현재 파일 읽기 실패)도 남지 않는다
    t.store.cache.delete(t.id);
    const file = path.join(t.store.dir, t.id, 'current.hwpx'); const keep = fs.readFileSync(file);
    fs.rmSync(file);
    await assert.rejects(t.store.doc(t.id));
    assert.equal(t.store._loading.size, 0);
    fs.writeFileSync(file, keep);
    assert.ok((await t.store.doc(t.id)) instanceof HwpxDoc);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(unhandled, []);
  } finally { process.off('unhandledRejection', onUnhandled); t.done(); }
});
