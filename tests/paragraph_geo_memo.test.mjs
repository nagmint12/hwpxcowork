// web/annotations.js paragraphGeo 의 기억(2026-11-24 문서 열기 속도): 같은 문단 목록(같은 배열)이면 다시 만들지 않는다.
// 지켜야 할 것: 목록이 통째로 바뀌면(새 배열) 새로 만든다 · Vue 프록시로 받아도 원본 배열과 같은 결과(같은 기억) · 글은 물을 때 읽는다 ·
// 배열이 아닌 입력·빈 입력은 예전처럼. 운영 화면이 실제로 읽는 사본(web/cowork-<판>/annotations.js)도 같은 동작이어야 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const web = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
// 운영 화면의 묶음 폴더(web/index.html 이 부르는 /cowork-<판>/app.js)
const shell = /["'(]\/(cowork-[\w.-]+)\/app\.js/.exec(fs.readFileSync(path.join(web, 'index.html'), 'utf8'))?.[1] || null;
const copies = [['web/annotations.js', path.join(web, 'annotations.js')]];
if (shell && fs.existsSync(path.join(web, shell, 'annotations.js'))) copies.push([`web/${shell}/annotations.js`, path.join(web, shell, 'annotations.js')]);

const list = () => [
  { ref: 's0/p0', text: '첫 문단입니다', where: '본문' },
  { ref: 's0/p1', text: '둘째 문단', where: '본문' },
  { ref: 's0/p2', text: '', where: '본문' },
  { ref: 's0/p2/n0', text: '칸 가', where: '표', parent: 's0/p2', cell: { table: 's0/p2#t0', row: 0, col: 0 } },
  { ref: 's0/p2/n1', text: '칸 나', where: '표', parent: 's0/p2', cell: { table: 's0/p2#t0', row: 0, col: 0 } },
  { ref: 's0/p3', text: '메모 글', where: '메모' },
  { ref: 's0/p4', text: '넷째 문단 😀', where: '본문' },
];
// Vue 의 reactive 프록시처럼 __v_raw 로 원본을 내주고, 원소를 읽을 때마다 센다
function proxied(raw) {
  let reads = 0;
  const proxy = new Proxy(raw, { get(t, k, r) { if (k === '__v_raw') return t; if (typeof k === 'string' && /^\d+$/.test(k)) reads++; return Reflect.get(t, k, r); } });
  return { proxy, reads: () => reads };
}
const probe = (geo) => ({
  text: ['s0/p0', 's0/p2/n1', 's0/p3', 's0/p9'].map((r) => geo.textOf(r)),
  len: ['s0/p0', 's0/p4', 's0/p9'].map((r) => geo.length(r)),
  box: ['s0/p0', 's0/p2/n0', 's0/p2/n1', 's0/p3'].map((r) => geo.container(r)),
  between: [geo.refsBetween('s0/p0', 's0/p4'), geo.refsBetween('s0/p4', 's0/p1'), geo.refsBetween('s0/p2/n0', 's0/p2/n1'), geo.refsBetween('s0/p0', 's0/p2/n0'), geo.refsBetween('s0/p0', 's0/p9')],
});

for (const [name, file] of copies) {
  test(`paragraphGeo 기억 — ${name}`, async () => {
    const { paragraphGeo, memoRange } = await import(pathToFileURL(file).href);
    const a = list();
    const geo = paragraphGeo(a);
    assert.equal(paragraphGeo(a), geo, '같은 배열이면 같은 geo(다시 만들지 않는다)');
    const want = probe(geo);
    assert.deepEqual(want.text, ['첫 문단입니다', '칸 나', '', '']);
    assert.deepEqual(want.len, [7, 7, 0], '글자 수는 코드 포인트로 센다');
    assert.equal(want.box[1], want.box[2]); assert.notEqual(want.box[0], want.box[1]); assert.equal(want.box[3], null, '메모 문단은 지도에 없다');
    assert.deepEqual(want.between[0], ['s0/p0', 's0/p1', 's0/p2', 's0/p4']);
    assert.deepEqual(want.between[3], ['s0/p0'], '묶음이 다르면 시작 문단만');

    // 새 배열(목록을 통째로 바꿈)이면 새 geo — 내용이 같으면 결과도 같다
    const b = list();
    const geoB = paragraphGeo(b);
    assert.notEqual(geoB, geo);
    assert.deepEqual(probe(geoB), want);
    b[0] = { ...b[0], text: '바뀐 첫 문단' };   // (실제 화면은 이렇게 하지 않는다 — 통째로 바꾼다)
    const c = list(); c[0].text = '바뀐 첫 문단'; c.splice(1, 1);
    assert.deepEqual(paragraphGeo(c).refsBetween('s0/p0', 's0/p4'), ['s0/p0', 's0/p2', 's0/p4'], '새 목록은 새로 훑는다');
    assert.equal(paragraphGeo(c).textOf('s0/p0'), '바뀐 첫 문단');

    // 프록시로 받아도 원본 배열의 기억을 쓴다 — 프록시의 원소를 하나도 읽지 않는다
    const p = proxied(a);
    assert.equal(paragraphGeo(p.proxy), geo);
    assert.equal(p.reads(), 0);
    const d = list(); const q = proxied(d);
    const geoQ = paragraphGeo(q.proxy);
    assert.equal(q.reads(), 0, '처음 만들 때도 원본 배열로 훑는다');
    assert.equal(paragraphGeo(d), geoQ, '프록시로 만든 것과 원본으로 찾는 것이 같은 기억');
    assert.deepEqual(probe(geoQ), want);

    // 글은 물을 때 읽는다(geo 가 글을 따로 기억하지 않는다)
    d[1].text = '둘째 문단을 고침';
    assert.equal(geoQ.textOf('s0/p1'), '둘째 문단을 고침');
    assert.equal(geoQ.length('s0/p1'), 9);

    // 배열이 아닌 입력·빈 입력은 예전처럼 빈 지도(기억하지 않는다)
    for (const empty of [null, undefined, [], 'x', 3, {}]) {
      const g = paragraphGeo(empty);
      assert.equal(g.textOf('s0/p0'), ''); assert.equal(g.container('s0/p0'), null); assert.deepEqual(g.refsBetween('a', 'b'), ['a']);
    }
    // 한 문단짜리 지도(제안 카드의 자리 글 — web/ui.js): 호출마다 새 배열이라 기억과 상관없다
    const one = paragraphGeo([a[0]]);
    assert.deepEqual(memoRange({ ref: 's0/p0', start: 1 }, one), { ref: 's0/p0', start: 1, end: 7, endRef: 's0/p0' });
  });
}

// 묶음 폴더가 없는 배포(web/index.html 이 /app.js 를 바로 부르는 꼴)에서는 건너뛴다
test('운영 화면이 읽는 사본(web/cowork-<판>/annotations.js)도 시험했다', { skip: shell ? false : 'web/index.html 이 묶음 폴더를 부르지 않는다' }, () => {
  assert.equal(copies.length, 2, `web/${shell}/annotations.js 가 있다`);
});
