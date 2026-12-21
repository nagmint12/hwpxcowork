// 문서 캐시 한도(2026-12-18 — server/store.js DocCache): 예전에는 한 번 연 문서를 재시작까지 들고 있어 운영 서버가 힙 부족으로 죽었다.
// 지켜야 할 것:
//   ① 문서 수·어림 크기 한도를 넘으면 오래 쓰지 않은 문서부터 비우고, 다음 요청은 같은 기록을 다시 읽는다(내용 같음).
//   ② 최근에 읽은 문서(get)는 뒤로 옮겨져 늦게 비워진다.
//   ③ 작업 큐가 도는 문서(withDoc 안)·읽는 중인 문서는 비우지 않는다 — 트랜잭션이 같은 객체를 다시 불러야 한다.
//   ④ 오래 쉰 문서는 trim() 으로 비운다. ⑤ HWPX_DOC_CACHE_LIMIT=0 이면 예전처럼 비우지 않는다.
//   ⑥ cache.delete(반쯤 고친 문서 버리기)는 예전처럼 읽는 중인 작업을 캐시에 넣지 않게 한다(store_doc_dedupe 시험이 본다).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store, docWeight } from '../server/store.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BYTES = fs.readFileSync(path.join(here, 'fixtures', 'toc_source.hwpx'));

function setup(n, conf) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-doccache-'));
  const store = new Store(dir);
  store.cache.configure(conf, {});
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(store.create({ fileName: `시험${i}.hwpx`, bytes: BYTES, by: '시험' }).id);
  store.cache.clear();
  return { store, ids, done() { clearInterval(store._cacheSweep); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('문서 수 한도: 오래 쓰지 않은 문서부터 비우고 다시 읽으면 같은 내용', async () => {
  const t = setup(4, { docCacheDocs: 2, docCacheMb: 0, docCacheIdleMin: 0 });
  try {
    const first = await t.store.doc(t.ids[0]);
    const text = JSON.stringify(first.paragraphs?.() ?? first.sections.map((s) => s.xml.length));
    await t.store.doc(t.ids[1]);
    await t.store.doc(t.ids[0]);              // 0 을 다시 써서 뒤로
    await t.store.doc(t.ids[2]);              // 넘침 → 가장 오래 쓰지 않은 1 을 비움
    assert.deepEqual([...t.store.cache.keys()].sort(), [t.ids[0], t.ids[2]].sort());
    assert.equal(t.store.cache.stats().evicted, 1);
    await t.store.doc(t.ids[3]);              // 이번엔 0
    assert.ok(!t.store.cache.has(t.ids[0]));
    const again = await t.store.doc(t.ids[0]);
    assert.notEqual(again, first, '비운 문서는 새로 읽는다');
    assert.equal(JSON.stringify(again.paragraphs?.() ?? again.sections.map((s) => s.xml.length)), text);
    assert.ok(t.store.cache.size <= 2);
  } finally { t.done(); }
});

test('어림 크기 한도와 무게 셈', async () => {
  const t = setup(3, { docCacheDocs: 0, docCacheMb: 0, docCacheIdleMin: 0 });
  try {
    const d = await t.store.doc(t.ids[0]);
    const w = docWeight(d);
    assert.ok(w > BYTES.length, `어림 ${w} 은 파일보다 크다`);
    assert.equal(t.store.cache.weight, w);
    t.store.cache.maxBytes = Math.floor(w * 2.5);  // 둘까지
    await t.store.doc(t.ids[1]); await t.store.doc(t.ids[2]);
    assert.equal(t.store.cache.size, 2);
    assert.ok(t.store.cache.weight <= t.store.cache.maxBytes);
    t.store.cache.delete(t.ids[1]);
    assert.equal(t.store.cache.weight, docWeight(await t.store.doc(t.ids[2])));
  } finally { t.done(); }
});

test('작업 큐가 도는 문서는 비우지 않는다 — 트랜잭션 안에서 같은 객체', async () => {
  const t = setup(3, { docCacheDocs: 1, docCacheMb: 0, docCacheIdleMin: 0 });
  try {
    await t.store.withDoc(t.ids[0], async () => {
      const a = await t.store.doc(t.ids[0]);
      await t.store.doc(t.ids[1]);            // 다른 문서를 읽어 넘쳐도
      await t.store.doc(t.ids[2]);
      assert.ok(t.store.cache.has(t.ids[0]), '큐가 도는 문서는 남는다');
      assert.equal(await t.store.doc(t.ids[0]), a, '같은 객체');
    });
    assert.ok(t.store.cache.stats().skippedBusy > 0);
    t.store.cache.trim();                     // 큐가 끝난 뒤에는 한도대로
    assert.ok(t.store.cache.size <= 1);
  } finally { t.done(); }
});

test('오래 쉰 문서는 trim 으로 비운다, 한도 끄기', async () => {
  const t = setup(2, { docCacheDocs: 0, docCacheMb: 0, docCacheIdleMin: 30 });
  try {
    await t.store.doc(t.ids[0]); await t.store.doc(t.ids[1]);
    assert.equal(t.store.cache.trim(null, Date.now() + 10 * 60 * 1000), 0, '10분은 아직');
    assert.equal(t.store.cache.trim(null, Date.now() + 31 * 60 * 1000), 2);
    assert.equal(t.store.cache.stats().evictedIdle, 2);
    t.store.cache.configure({ docCacheDocs: 1 }, { HWPX_DOC_CACHE_LIMIT: '0' });
    await t.store.doc(t.ids[0]); await t.store.doc(t.ids[1]);
    assert.equal(t.store.cache.size, 2, '끄면 비우지 않는다');
  } finally { t.done(); }
});

test('커밋은 새 무게로 바꿔 적는다', async () => {
  const t = setup(1, { docCacheDocs: 0, docCacheMb: 0, docCacheIdleMin: 0 });
  try {
    const id = t.ids[0];
    await t.store.withDoc(id, async () => {
      const d = await t.store.doc(id);
      const before = t.store.cache.weight;
      d.sections[0].load?.(d.sections[0].xml + ' '.repeat(0));
      const meta = t.store.commit(id, d, { by: '시험', note: '시험' });
      t.store.saveMeta?.(await meta);
      assert.equal(t.store.cache.weight, docWeight(d));
      assert.ok(t.store.cache.weight >= before - 1);
    });
  } finally { t.done(); }
});
