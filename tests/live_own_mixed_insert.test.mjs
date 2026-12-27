// 실시간 '변경 추적으로': 글과 그림을 함께 넣은 문단(내 처리 안 된 넣음 kind 'mixed')의 글을 다시 고쳐도 저장된다(2026-12-27 — 예전에는 OVERLAP 400).
// 목적: 글과 그림을 함께 넣은 문단을 다시 고치면 저장이 거절되던 결함이 되살아나지 않게 지킨다
// 추가: Claude 세션 70f9b939
// 내가 넣은 글은 그 넣음 안에서 바뀌고, 그림·넣음 표식·남의 변경은 그대로다. 거절하면 넣기 전, 수락하면 고친 글
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { fixture } from './helpers/server.mjs';
import { liveFixture } from './helpers/live-batch.mjs';

const D = fs.readFileSync(fixture('codes_hangul_all.hwpx')); const ME = '시험 작성자'; const REF = 's0/p5';
/** s0/p5('가나[그림]다라') 전체를 한 넣음(글 + 그림)으로 감싼 문서 */
async function mixed(author = ME, { before = '', after = '' } = {}) {
  const d = await HwpxDoc.load(D); const aid = d.header.ensureAuthor(author); const id = d.header.addChange('Insert', aid, new Date('2026-12-01T00:00:00Z')); d.setTracking(true);
  const sec = d.sections[0]; const p = sec.bodyParas[5]; const a = p.chars[0].raw[0]; const b = p.chars.at(-1).raw[1];
  sec.load(`${sec.xml.slice(0, a)}${before}<hp:insertBegin Id="${id}" TcId="${id}"/>${sec.xml.slice(a, b)}<hp:insertEnd Id="${id}" TcId="${id}" paraend="0"/>${after}${sec.xml.slice(b)}`);
  const c = d.changes().find((x) => x.id === id); assert.equal(c.kind, 'mixed');
  return Buffer.from(await d.save());
}
async function apply(bytes, targets, author = ME) {
  const f = await liveFixture(bytes, { track: 'tracked' });
  try {
    const doc = await f.store.doc(f.id); const meta = f.service._meta(f.id); const ctx = f.service._ctx(f.id, doc, meta, author);
    for (const t of targets) { f.service.applyLiveText(ctx, REF, t, author); assert.equal(doc.text(REF, 'final'), t); }
    return HwpxDoc.load(Buffer.from(await doc.save()));
  } finally { f.close(); }
}
const pics = (d) => (d.sections[0].xml.slice(d.sections[0].bodyParas[5].start, d.sections[0].bodyParas[5].end).match(/<hp:pic\b/g) || []).length;
const here = (d) => d.changes().filter((c) => c.ref === REF);
const TARGETS = ['가나X라', '가X다라', 'X', '', '가나다라끝', '앞가나다라', '가Y나다Z라', '새 글로 통째 바꿈\t탭', '가나\n다라'];

test('내가 넣은 글·그림 문단의 글을 고친다: 글은 바뀌고 그림과 넣음 하나는 그대로', async () => {
  const src = await mixed(); const before = await HwpxDoc.load(src);
  for (const t of TARGETS) {
    const d = await apply(src, [t]);
    assert.equal(pics(d), 1, t);
    const kept = here(d).filter((c) => c.kind); assert.equal(kept.length, 1, t); assert.equal(kept[0].author, ME);
    assert.ok(!here(d).some((c) => c.type === 'Delete'), `${t}: 내가 넣은 글에 지움 표식을 남기지 않는다`);
    const yes = await HwpxDoc.load(src); yes.acceptAll(); const a = await HwpxDoc.load(Buffer.from(await d.save())); a.acceptAll();
    assert.equal(a.text(REF, 'final'), t); assert.equal(pics(a), 1);
    d.rejectAll(); before.sections.length; assert.equal(d.text(REF, 'final'), '', `${t}: 모두 거절 = 넣기 전`); assert.equal(pics(d), 0);
  }
});

test('거듭 고쳐도 넣음이 쌓이거나 겹치지 않는다', async () => {
  const d = await apply(await mixed(), TARGETS.concat(TARGETS.slice().reverse()));
  const list = here(d); assert.ok(list.filter((c) => c.kind).length === 1 && list.length <= 2, JSON.stringify(list.map((c) => [c.id, c.type, c.text, c.kind])));
  const ids = d.header.changes().map((c) => c.id); assert.deepEqual(ids, ids.map((_, i) => i + 1));
});

test('넣음 밖의 원래 글까지 걸친 고침: 원래 글은 변경 추적으로, 내가 넣은 글은 그 자리에서', async () => {
  const src = await mixed(ME, { before: '원래앞', after: '원래뒤' });
  for (const t of ['원래', '원X뒤', '원래앞가나다라원래뒤!', 'Q', '원래앞가Z라원래뒤']) {
    const d = await apply(src, [t]); assert.equal(pics(d), 1, t);
    const no = await HwpxDoc.load(Buffer.from(await d.save())); no.rejectAll(); assert.equal(no.text(REF, 'final'), '원래앞원래뒤', `${t}: 거절하면 원래 글`);
    d.acceptAll(); assert.equal(d.text(REF, 'final'), t);
  }
});

test('남이 넣은 글·그림을 고치면 예전처럼 그 넣음을 수락하고 내 고침을 변경 추적으로 남긴다', async () => {
  const d = await apply(await mixed('다른 사람'), ['가나X라']);
  assert.equal(pics(d), 1); assert.ok(here(d).length && here(d).every((c) => c.author === ME));
});

test('내가 글·그림을 함께 지운 자리를 걸쳐 고친다: 지운 그림은 되살아나지 않고 거절하면 원래대로', async () => {
  const d0 = await HwpxDoc.load(await mixed(ME, { before: '원래앞', after: '원래뒤' })); d0.sections[0].load(d0.sections[0].xml.replace(/hp:insert(Begin|End)/g, 'hp:delete$1')); d0.header.xml = d0.header.xml.replace('type="Insert"', 'type="Delete"');
  const src = Buffer.from(await d0.save()); assert.equal(d0.text(REF, 'final'), '원래앞원래뒤'); assert.equal(here(d0)[0].kind, 'mixed');
  for (const list of [['Q'], ['원뒤'], ['원래X원래뒤', '원X뒤', '원래앞원래뒤!'], ['']]) {
    const d = await apply(src, list);
    const no = await HwpxDoc.load(Buffer.from(await d.save())); no.rejectAll(); assert.equal(no.text(REF, 'final'), '원래앞가나다라원래뒤'); assert.equal(pics(no), 1);
    d.acceptAll(); assert.equal(d.text(REF, 'final'), list.at(-1)); assert.equal(pics(d), 0);
  }
});

test('같은 문단에 남의 변경과 내 넣음이 함께 있어도 저장된다(남의 것을 수락해 번호가 바뀐 뒤에도)', async () => {
  const d0 = await HwpxDoc.load(await mixed(ME, { before: '원래앞', after: '원래뒤' }));
  d0.replaceTracked(REF, 0, 2, '남', { author: '다른 사람', date: new Date() });
  // 남의 변경 번호를 앞으로: 번호 차례를 뒤집어 내 넣음의 번호가 밀리게
  const n = d0.header.changes().length; const flip = (x) => String(n + 1 - Number(x)); const sec = d0.sections[0];
  sec.load(sec.xml.replace(/<hp:(insert|delete)(Begin|End)\b[^>]*>/g, (m) => m.replace(/\b(Id|TcId)="(\d+)"/g, (_, k, v) => `${k}="${flip(v)}"`)));
  d0.header.rewriteChanges(d0.header.changes().reverse().map((c, i) => ({ ...c, id: i + 1 })));
  assert.ok(here(d0).find((c) => c.kind === 'mixed').id > 1);
  const d = await apply(Buffer.from(await d0.save()), ['Z나X라원래뒤']); assert.equal(pics(d), 1); assert.ok(here(d).every((c) => c.author === ME));
});

test('편집기에서 온 저장: 그림이 든 문단들을 거듭 고쳐 보내도 거절되지 않는다', async () => {
  const change = async (b, edit) => {
    const d = await (await HwpxDoc.load(b)).flattened({ tolerant: true }); let k = 0;
    for (const p of d.paragraphs({ view: 'final' })) { const t = d.text(p.ref, 'final'); if (!t.trim()) continue; try { d.resolveChanges(d.mergeParagraphText(p.ref, edit(t, k++), { author: '편집기', date: new Date() }), 'accept'); } catch { /* 고칠 수 없는 문단 */ } }
    d.setTracking(false); return Buffer.from(await d.save());
  };
  const a = await change(D, (t, k) => (k % 3 ? `가${t}끝` : t)); const b = await change(a, (t, k) => (k % 5 === 4 ? t : `${[...t].slice(0, 2).join('')}〈${k}〉${[...t].slice(3).join('')}`));
  const f = await liveFixture(D, { track: 'tracked' });
  try {
    let i = 0; for (const h of [a, b, a]) { const r = await f.live.push(f.id, h, { base: f.service._meta(f.id).version, seq: 1001 + i++, user: { name: ME, role: 'admin' } }); assert.ok(r.version); }
    const doc = await f.store.doc(f.id); const want = await HwpxDoc.load(a);
    assert.deepEqual(doc.paragraphs({ view: 'final' }).map((p) => p.text), want.paragraphs({ view: 'final' }).map((p) => p.text));
  } finally { f.close(); }
});
