// [hwpx-cowork] 2026-12-21 E-perf C5 — 문서 사본을 구역 다시 읽기 없이(engine/doc-share.js shareDocSync · engine/section.js Section.shared).
// 결과는 new src.constructor(cloneContainerSync(src)) 와 같아야 하고(글·머리·묶음 바이트·읽은 상태), 사본을 고쳐도(부분 다시 읽기 — 뒤쪽 기록 사본) 원본의 읽은 상태는
// 그대로여야 한다. 검증 모드(HWPX_SECTION_VERIFY=1)로 돌린다 — 부분 다시 읽기마다 전체 다시 읽기와 견준다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.HWPX_SECTION_VERIFY = '1';
const { sectionLoadStats, staleReads } = await import('../engine/section.js');
const { HwpxDoc } = await import('../engine/doc.js');
const { cloneContainerSync, docBytesSync } = await import('../engine/toc.js');
const { shareDocSync, docShareStats } = await import('../engine/doc-share.js');

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fixtures = fs.readdirSync(FIX).filter((f) => f.endsWith('.hwpx')).sort();
const load = async (name) => HwpxDoc.load(fs.readFileSync(path.join(FIX, name)));

// 읽은 상태를 견줄 수 있는 글로(객체 참조는 차례 번호 — engine/section.js canonState 와 같은 셈의 줄인 꼴)
function canon(sec) {
  const pidx = new Map(sec.paras.map((p, i) => [p, i]));
  const plain = (x, depth = 0) => {
    if (x instanceof Map) return [...x];
    if (Array.isArray(x)) return x.map((v) => plain(v, depth + 1));
    if (x && typeof x === 'object') {
      if (pidx.has(x)) return `P${pidx.get(x)}`;
      if (depth > 3) return '…';
      const o = {}; for (const k of Object.keys(x).sort()) o[k] = k === 'parent' || k === 'children' ? (Array.isArray(x[k]) ? x[k].map((c) => `P${pidx.get(c)}`) : x[k] ? `P${pidx.get(x[k])}` : null) : plain(x[k], depth + 1);
      return o;
    }
    return x;
  };
  return JSON.stringify({ tokens: sec.tokens.map((t) => plain(t)), paras: sec.paras.map((p) => {
    const o = {}; for (const k of Object.keys(p).sort()) o[k] = k === 'parent' ? (p.parent ? `P${pidx.get(p.parent)}` : null) : k === 'children' ? p.children.map((c) => `P${pidx.get(c)}`) : plain(p[k]);
    return o;
  }), body: sec.bodyParas.map((p) => pidx.get(p)) });
}
const docCanon = (d) => d.sections.map(canon);

test('shareDocSync = new constructor(cloneContainerSync) — 글·머리·묶음 바이트·읽은 상태(모든 시험 문서)', async () => {
  const shared0 = docShareStats.shared;
  for (const name of fixtures) {
    const src = await load(name);
    const a = shareDocSync(src); const b = new HwpxDoc(cloneContainerSync(src));
    assert.notEqual(a, src); assert.notEqual(a.sections[0], src.sections[0]);
    assert.deepEqual(a.sectionNames, b.sectionNames, name);
    assert.equal(a.header.xml, b.header.xml, name);
    assert.deepEqual(a.sections.map((s) => s.xml), b.sections.map((s) => s.xml), name);
    assert.equal(a.normalized, b.normalized, name); assert.equal(a.repaired, b.repaired, name);
    assert.deepEqual(docCanon(a), docCanon(b), `${name} 읽은 상태`);
    assert.ok(Buffer.from(docBytesSync(a)).equals(Buffer.from(docBytesSync(b))), `${name} 묶음 바이트`);
  }
  assert.ok(docShareStats.shared - shared0 >= fixtures.length - 2, `함께 쓴 사본 ${docShareStats.shared - shared0}/${fixtures.length} · ${JSON.stringify(docShareStats.why)}`);
});

test('사본을 고쳐도(부분 다시 읽기) 원본의 읽은 상태는 그대로 · 사본 결과 = 새로 읽은 사본에 같은 고침', async () => {
  const before = sectionLoadStats.partial;
  for (const name of fixtures) {
    const src = await load(name);
    const want = docCanon(src); const xmls = src.sections.map((s) => s.xml);
    const a = shareDocSync(src); const b = new HwpxDoc(cloneContainerSync(src));
    for (const [si, sec] of a.sections.entries()) {
      const ref = b.sections[si]; const x0 = sec.xml;
      const body = sec.bodyParas; const picks = [...new Set([0, body.length >> 1, body.length - 1])].filter((i) => i >= 0 && i < body.length);
      for (const i of picks) {
        const p = sec.bodyParas[i]; const t = p.ts.find((x) => !x.selfclose && x.closeStart > x.openEnd);
        const cases = [
          t && (sec.xml.slice(0, t.openEnd) + '바뀐글' + sec.xml.slice(t.closeStart)),
          sec.xml.slice(0, p.start) + '<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>새 문단</hp:t></hp:run></hp:p>' + sec.xml.slice(p.start),
        ].filter(Boolean);
        // 되돌리지 않고 차례로 쌓는다 — 두 번째 고침부터는 앞 고침이 만든 앞쪽(원본과 함께 쓰는 기록)이 뒤쪽이 된다
        for (const x of cases) { sec.load(x); ref.load(x); assert.equal(canon(sec), canon(ref), `${name} s${si} p${i} 사본 결과`); }
      }
      sec.load(x0); ref.load(x0);
    }
    assert.deepEqual(src.sections.map((s) => s.xml), xmls, `${name} 원본 글`);
    assert.deepEqual(docCanon(src), want, `${name} 원본 읽은 상태`);
    // 원본도 고칠 수 있다(사본과 함께 쓰는 기록은 사본으로 옮긴다) — 고친 뒤 사본은 그대로
    const keep = docCanon(a);
    const s0 = src.sections[0]; const t0 = s0.bodyParas[0].ts.find((x) => !x.selfclose && x.closeStart > x.openEnd);
    if (t0) { s0.load(s0.xml.slice(0, t0.openEnd) + '원본고침' + s0.xml.slice(t0.closeStart)); assert.deepEqual(docCanon(a), keep, `${name} 원본을 고친 뒤 사본`); }
  }
  assert.ok(sectionLoadStats.partial - before > 30, `부분 다시 읽기 ${sectionLoadStats.partial - before}번`);
  assert.equal(staleReads.size, 0, [...staleReads.keys()].join('\n'));
});

test('UTF-8 로 썼다 읽으면 달라지는 글(짝 없는 서로게이트)이면 예전 길로 새로 읽는다', async () => {
  const src = await load(fixtures[0]);
  const sec = src.sections[0]; const t = sec.bodyParas[0].ts.find((x) => !x.selfclose) || null;
  if (!t) return;
  sec.load(sec.xml.slice(0, t.openEnd) + '\uD800' + sec.xml.slice(t.openEnd));
  const fresh0 = docShareStats.fresh;
  const a = shareDocSync(src); const b = new HwpxDoc(cloneContainerSync(src));
  assert.equal(docShareStats.fresh, fresh0 + 1);
  assert.deepEqual(a.sections.map((s) => s.xml), b.sections.map((s) => s.xml));
});

test('조각(extractSnippet): container() = containerFromBytesSync(bytes) · report.bytes = bytes 길이 · 기억 적중도 같은 결과(모든 시험 문서)', async () => {
  const { extractSnippet } = await import('../engine/agency/snippet.js');
  const { containerFromBytesSync } = await import('../engine/toc.js');
  const { clearContentMemos } = await import('../engine/content-key.js');
  clearContentMemos();
  let n = 0;
  for (const name of fixtures) {
    const doc = await load(name); const sec = doc.sections[0];
    if (sec.bodyParas.length < 3) continue;
    const opts = { from: 's0/p1', to: `s0/p${Math.min(4, sec.bodyParas.length - 1)}` };
    let a; try { a = extractSnippet(doc, opts); } catch { continue; }
    for (const r of [a, extractSnippet(doc, opts)]) {   // 둘째 = 기억 적중
      assert.equal(typeof r.container, 'function', `${name} 컨테이너 길`);
      const fromBytes = containerFromBytesSync(r.bytes); const direct = r.container();
      assert.equal(r.report.bytes, r.bytes.length, `${name} report.bytes`);
      assert.deepEqual(direct.order, fromBytes.order, `${name} 차례`);
      assert.deepEqual([...direct.files.keys()], [...fromBytes.files.keys()], `${name} 이름`);
      for (const [k, v] of fromBytes.files) assert.ok(Buffer.from(direct.files.get(k)).equals(Buffer.from(v)), `${name} ${k}`);
      assert.ok(Buffer.from(r.bytes).equals(Buffer.from(a.bytes)), `${name} 같은 바이트`);
      // 다시 연 문서 = 예전 길(바이트 → 컨테이너 → 문서)
      const d1 = new HwpxDoc(direct), d2 = new HwpxDoc(fromBytes);
      assert.deepEqual(d1.sections.map((s) => s.xml), d2.sections.map((s) => s.xml));
      assert.equal(d1.header.xml, d2.header.xml);
    }
    n++;
  }
  assert.ok(n >= 5, `견준 문서 ${n}개`);
});
