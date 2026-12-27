// 실시간 저장의 여러 문단 글 적용 묶음(2026-12-27 — engine/text-batch.js, server/live.js _applyTexts):
// 목적: 대량 바꾸기 저장을 한꺼번에 쓰기로 바꾼 뒤에도 하나씩 쓴 것과 결과가 같은지 지킨다(저장 35초 → 2~3초)
// 추가: Claude 세션 70f9b939
//  1) 묶어 쓴 문서 = 하나씩 쓴 문서(구역·머리 XML, 응답) — 고친 글만·변경 추적으로, 표 칸·메모·개체·남의 변경이 든 문서, 같은 문단을 거듭 고친 것
//  2) 묶은 뒤의 구역 상태 = 같은 글을 처음부터 읽은 상태, 저장하고 다시 열어도 같은 글
//  3) 제안이 기억하는 변경 번호가 따라 옮겨진다 · 쓰는 동안 이벤트 루프가 돈다 · 구역을 문단 수만큼 다시 읽지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { Header } from '../engine/header.js';
import { TextBatch } from '../engine/text-batch.js';
import { fixture } from './helpers/server.mjs';
import { compareBatch, liveFixture } from './helpers/live-batch.mjs';

const USER = { name: '시험 작성자', role: 'admin' };
const DOCS = ['shapes_hangul.hwpx', 'toc_source.hwpx', 'codes_hangul_all.hwpx', 'hangul_trk_pic_delete_range.hwpx', 'tool_memo_tracked.hwpx'];

/** 편집기가 보낸 문서 흉내: 변경을 모두 수락한 최종본에서 본문·표 칸 문단의 글을 edit(글, 차례) 로 바꾼다(문단 수 그대로) */
async function rewritten(bytes, edit) {
  const src = await HwpxDoc.load(bytes); const d = await src.flattened({ tolerant: true });
  let k = 0; let n = 0;
  for (const p of d.paragraphs({ view: 'final' })) {
    const t = d.text(p.ref, 'final'); if (!t.trim()) continue;
    const want = edit(t, k++); if (want === t) continue;
    try { const ids = d.mergeParagraphText(p.ref, want, { author: '편집기', date: new Date() }); d.resolveChanges(ids, 'accept'); n++; } catch { /* 고칠 수 없는 문단 — 그대로 */ }
  }
  d.setTracking(false);
  return { bytes: Buffer.from(await d.save()), n };
}
const same = (r, label) => {
  assert.equal(r.on.header, r.off.header, `${label}: 머리 XML`);
  r.on.xml.forEach((x, i) => assert.ok(x === r.off.xml[i], `${label}: 구역 ${i} XML`));
  assert.deepEqual(r.on.res, r.off.res, `${label}: 응답`);
};
const EDITS = {
  앞뒤: (t, k) => (k % 3 ? `가${t}끝` : t),
  가운데: (t, k) => (k % 5 === 4 ? t : `${[...t].slice(0, 2).join('')}〈${k}〉${[...t].slice(3).join('')}`),
  '탭·줄바꿈·부호': (t, k) => `${t}\t& <${k}>\n둘째 줄`,
  비움: (t, k) => (k % 4 === 1 ? '' : `${t}.`),
};

for (const track of ['final', 'tracked']) {
  for (const name of DOCS) {
    test(`묶어 쓰기 = 하나씩 쓰기: ${track} · ${name}`, { timeout: 180000 }, async () => {
      const D = fs.readFileSync(fixture(name)); let batched = 0; let edited = 0;
      const run = TextBatch.prototype.run;
      TextBatch.prototype.run = function (...a) { const ok = run.apply(this, a); if (ok) batched++; return ok; };
      try {
        const a = await rewritten(D, EDITS['앞뒤']); // '변경 추적으로'에서 글과 그림을 함께 넣은 문단(kind 'mixed')의 글을 거듭 고치면 예전 길도 OVERLAP 으로 멈춘다(묶음과 상관없는 결함 — docs/OPEN_ITEMS.md 2026-12-27)
        const b = await rewritten(a.bytes, EDITS['가운데']);
        edited += a.n;
        same(await compareBatch(D, [a.bytes, b.bytes], { track }), '거듭 고침');   // 둘째는 내 처리 안 된 변경이 든 문단(변경 추적)
        for (const how of ['탭·줄바꿈·부호', '비움']) { const h = await rewritten(D, EDITS[how]); same(await compareBatch(D, [h.bytes], { track }), how); }
      } finally { TextBatch.prototype.run = run; }
      assert.ok(edited < 4 || batched > 0, `묶음 길을 탔다(${batched}/${edited})`);
    });
  }
}

test('남의 처리 안 된 변경이 든 문단을 여럿 고쳐도 하나씩 쓴 것과 같다', { timeout: 120000 }, async () => {
  const d = await HwpxDoc.load(fs.readFileSync(fixture('shapes_hangul.hwpx')));
  let k = 0;
  for (const p of d.paragraphs({ view: 'final' })) { const t = [...d.text(p.ref, 'final')]; if (t.length < 6) continue; if (k++ % 2) d.replaceTracked(p.ref, 2, 4, '남', { author: '다른 사람', date: new Date('2026-01-01T00:00:00Z') }); }
  const D = Buffer.from(await d.save()); assert.ok(d.changes().length > 4);
  for (const track of ['final', 'tracked']) for (const how of ['앞뒤', '가운데', '비움']) same(await compareBatch(D, [(await rewritten(D, EDITS[how])).bytes], { track }), `${track} ${how}`);
});

test('묶어 쓴 구역의 상태는 같은 글을 처음부터 읽은 것과 같고, 저장·다시 열기에서 글이 그대로다', { timeout: 120000 }, async () => {
  const D = fs.readFileSync(fixture('toc_source.hwpx')); const h = await rewritten(D, EDITS['가운데']);
  for (const track of ['final', 'tracked']) {
    const f = await liveFixture(D, { track });
    try {
      await f.live.push(f.id, h.bytes, { base: 1, seq: 1001, user: USER });
      assert.ok(f.live.textStats.batched > 3, JSON.stringify(f.live.textStats));
      const doc = await f.store.doc(f.id); const want = await HwpxDoc.load(h.bytes); const back = await HwpxDoc.load(Buffer.from(await doc.save()));
      const key = (s) => JSON.stringify(s.paras.map((p) => [p.ref, p.idx, p.body, p.start, p.end, p.openTok, p.closeTok, Section.text(p, 'final'), p.chars.map((c) => c.raw), p.anchors.map((a) => [a.name, a.start, a.end, a.pos]), p.runs.map((r) => [r.start, r.end])]));
      doc.sections.forEach((s, i) => {
        assert.equal(key(s), key(new Section(s.xml, i)), `${track}: 구역 ${i} 상태`);
        assert.equal(back.sections[i].xml, s.xml, `${track}: 다시 연 구역`);
        assert.deepEqual(s.bodyParas.map((p) => Section.text(p, 'final')), want.sections[i].bodyParas.map((p) => Section.text(p, 'final')), `${track}: 글`);
      });
      const ids = doc.header.changes().map((c) => c.id); assert.deepEqual(ids, ids.map((_, i) => i + 1));
    } finally { f.close(); }
  }
});

test('같은 문단이 두 번 와도 마지막 고침이 남는다(앞 고침이 묶이지 않는 문단이어도)', { timeout: 60000 }, async () => {
  const d = await HwpxDoc.load(fs.readFileSync(fixture('toc_source.hwpx'))); const refs = d.paragraphs({ view: 'final' }).filter((p) => [...p.text].length > 5).map((p) => p.ref);
  const ref = refs[1]; d.replaceTracked(ref, 1, 3, '남', { author: '다른 사람', date: new Date() }); const D = Buffer.from(await d.save()); const t = d.text(ref, 'final');
  for (const track of ['final', 'tracked']) for (const batch of [false, true]) {
    const f = await liveFixture(D, { track, batch });
    try {
      const doc = await f.store.doc(f.id); const meta = f.service._meta(f.id);
      meta.proposals.push({ pid: 901, type: 'replace', ref, status: 'applied', changeIds: doc.changes().map((c) => c.id), log: [], text: 'x' });
      await f.live._applyTexts(f.service._ctx(f.id, doc, meta, USER.name), [{ ref: refs[0], target: '다른 문단' }, { ref, target: `XY${t.slice(4)}` }, { ref, target: `${t}끝` }], USER.name);
      assert.equal(doc.text(ref, 'final'), `${t}끝`, `${track} ${batch}`);
    } finally { f.close(); }
  }
});

test('묶음이 변경 번호를 다시 매기면 제안이 기억하는 번호도 따라간다', { timeout: 60000 }, async () => {
  const D = fs.readFileSync(fixture('toc_source.hwpx')); const out = [];
  for (const batch of [false, true]) {
    const f = await liveFixture(D, { track: 'tracked', batch });
    try {
      const one = await rewritten(D, EDITS['앞뒤']); await f.live.push(f.id, one.bytes, { base: 1, seq: 1001, user: USER });
      const doc = await f.store.doc(f.id); const meta = f.service._meta(f.id); const all = doc.changes();
      // 고치지 않을 문단의 변경 하나와 고칠 문단의 변경 하나를 기억하는 적용된 제안
      const refs = [...new Set(all.map((c) => c.ref))]; const quiet = refs.at(-1);
      for (const [pid, ref] of [[901, quiet], [902, refs[1]]]) meta.proposals.push({ pid, type: 'replace', ref, status: 'applied', changeIds: all.filter((c) => c.ref === ref).map((c) => c.id), log: [], text: 'x' });
      f.store.saveMeta(meta);
      const quietText = doc.text(quiet, 'final');
      const two = await rewritten(one.bytes, (t) => (t === quietText ? t : `${t}!`)); await f.live.push(f.id, two.bytes, { base: meta.version, seq: 1002, user: USER });
      const now = await f.store.doc(f.id); const m = f.service._meta(f.id);
      const p = m.proposals.find((x) => x.pid === 901);
      assert.ok(p.changeIds.length && p.changeIds.every((id) => now.changes().find((c) => c.id === id)?.ref === quiet), '남은 변경을 가리킨다');
      out.push(m.proposals.filter((x) => x.pid > 900).map((x) => ({ pid: x.pid, ids: x.changeIds, final: x.appliedFinal, range: x.appliedRange })));
    } finally { f.close(); }
  }
  assert.deepEqual(out[1], out[0]);
});

test('큰 묶음을 쓰는 동안 이벤트 루프가 돌고, 구역을 문단마다 다시 읽지 않는다', { timeout: 60000 }, async () => {
  const d = await HwpxDoc.load(fs.readFileSync(fixture('toc_source.hwpx')));
  const sec = d.sections[0]; const p = sec.bodyParas.find((x) => x.body > 0 && !x.children.length && !x.anchors.length && x.chars.length > 5);
  const one = sec.xml.slice(p.start, p.end); sec.load(sec.xml.slice(0, p.end) + one.repeat(1500) + sec.xml.slice(p.end));
  const D = Buffer.from(await d.save()); const h = await rewritten(D, (t) => `${t} 덧`);
  for (const track of ['final', 'tracked']) {
    const f = await liveFixture(D, { track }); const load = Section.prototype.load; let turns = 0; let loads = 0; let on = true; const bodies = 1000;
    const spin = () => { turns++; if (on) setImmediate(spin); };
    const apply = f.live._applyTexts;
    f.live._applyTexts = async function (...a) {
      on = true; setImmediate(spin);
      Section.prototype.load = function (xml) { if (this.bodyParas?.length > bodies) loads++; return load.call(this, xml); };
      try { return await apply.apply(this, a); } finally { on = false; Section.prototype.load = load; }
    };
    try {
      await f.live.push(f.id, h.bytes, { base: 1, seq: 1001, user: USER });
      assert.ok(f.live.textStats.batched >= 1500, JSON.stringify(f.live.textStats));
      assert.ok(turns >= 3, `${track}: 차례를 ${turns}번 내줌`);
      assert.ok(loads < 150, `${track}: 큰 구역 다시 읽기 ${loads}번`);
    } finally { Section.prototype.load = load; f.close(); }
  }
});

test('머리 항목 여럿을 한 번에 붙인 글 = 하나씩 붙인 글', () => {
  const list = [1, 2, 3].map((i) => ({ type: i % 2 ? 'Insert' : 'Delete', authorID: 1, date: '2026-12-27T01:02:03Z' }));
  const authors = '<hh:trackChangeAuthors itemCnt="1"><hh:trackChangeAuthor name="가" mark="1" id="1"/></hh:trackChangeAuthors>';
  const old = '<hh:trackChange type="Insert" date="2026-01-01T00:00:00Z" authorID="1" hide="0" id="1"/>';
  for (const mid of ['', authors, `<hh:trackChanges itemCnt="0"/>${authors}`, `<hh:trackChanges itemCnt="1">${old}</hh:trackChanges>${authors}`]) {
    const xml = `<hh:head><hh:refList><hh:styles/>${mid}</hh:refList></hh:head>`; const a = new Header(xml); const b = new Header(xml);
    for (const c of list) a.addChange(c.type, c.authorID, new Date(c.date));
    b.addChanges(list); assert.equal(b.xml, a.xml); assert.deepEqual(b.changes(), a.changes());
  }
});
