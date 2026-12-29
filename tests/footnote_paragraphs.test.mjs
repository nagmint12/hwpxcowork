// 목적: 각주·미주 안에서 Enter·문단 합치기로 문단 수가 바뀌어도 그 글과 뒤이어 친 글이 서버에 저장되는지 지킨다(2026-12-29 — 화면은 '저장됨'인데 버려졌다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HwpxDoc, diffDocs } from '../engine/doc.js';
import { liveFixture } from './helpers/live-batch.mjs';
import { fixture } from './helpers/server.mjs';
import { HwpDocument } from './helpers/rhwp.mjs';

const me = { name: '시험 작성자', role: 'editor' }; const other = { name: '다른 작성자', role: 'editor' };
const bytes = fs.readFileSync(fixture('codes_hangul_codeonly.hwpx'));
const J = JSON.parse;

/** 편집기로 문서를 열어 고치고 내보낸다. f(문서, 각주 자리) */
function edit(input, f, kind = 'hp:footNote') {
  const d = new HwpDocument(new Uint8Array(input));
  const at = spots.get(kind); f(d, at); return Buffer.from(d.exportHwpx());
}
/** 각주·미주가 든 본문 문단과 그 컨트롤 번호 */
const spots = new Map(); const originalDoc = await HwpxDoc.load(bytes);
{
  const d = new HwpDocument(new Uint8Array(bytes));
  for (const tag of ['hp:footNote', 'hp:endNote']) {
    const para = originalDoc.sections[0].bodyParas.findIndex((p) => p.anchors.some((a) => a.inner === tag));
    for (let c = 0; c < 6; c++) { let ok = false; try { ok = J(d.getFootnoteInfo(0, para, c)).ok; } catch { /* 다른 컨트롤 */ } if (ok) { spots.set(tag, { para, c }); break; } }
  }
}
/** 문서의 각주 문단 글 [[문단, …], …] */
const notes = (doc, tag = 'hp:footNote') => doc.sections[0].bodyParas.flatMap((p) => p.anchors.filter((a) => a.inner === tag && !a.del).map((a) =>
  doc.paragraphs().filter((q) => q.parent === p.ref && q.container === tag).map((q) => q.text)));
const working = async (f) => HwpxDoc.load((await f.service.workingSnapshot(f.id)).bytes);
let seq = 0;
const push = async (f, head, user = me, base = null) => f.live.push(f.id, head, { base: base ?? (await f.service.workingSnapshot(f.id)).version, seq: ++seq, user });

for (const tag of ['hp:footNote', 'hp:endNote']) for (const track of ['final', 'tracked']) {
  test(`${tag === 'hp:footNote' ? '각주' : '미주'} Enter·이어 치기·합치기가 저장된다(${track})`, async (t) => {
    assert.ok(spots.get(tag), '시험 문서의 주석 자리'); const f = await liveFixture(bytes, { track }); t.after(f.close);
    const [before] = notes(await working(f), tag); assert.equal(before.length, 1);
    // 가운데서 Enter
    let head = edit((await f.service.workingSnapshot(f.id)).bytes, (d, s) => { d.splitParagraphInFootnote(0, s.para, s.c, 0, 2); }, tag);
    let want = notes(await HwpxDoc.load(head), tag)[0]; assert.equal(want.length, 2);
    let r = await push(f, head); assert.equal(r.unsupported, 0); assert.equal(r.clean, true); assert.equal(r.committed ?? true, true);
    assert.deepEqual(notes(await working(f), tag)[0], want, 'Enter 로 나눈 문단');
    // 나눈 뒤 새 문단에 이어 친 글
    head = edit((await f.service.workingSnapshot(f.id)).bytes, (d, s) => { d.insertTextInFootnote(0, s.para, s.c, 1, 0, '이어 친 글 '); }, tag);
    r = await push(f, head); assert.equal(r.unsupported, 0); assert.equal(r.clean, true);
    want = notes(await HwpxDoc.load(head), tag)[0]; assert.match(want[1], /^이어 친 글 /); assert.deepEqual(notes(await working(f), tag)[0], want, '이어 친 글');
    // 다시 합치기
    head = edit((await f.service.workingSnapshot(f.id)).bytes, (d, s) => { d.mergeParagraphInFootnote(0, s.para, s.c, 1); }, tag);
    r = await push(f, head); assert.equal(r.unsupported, 0); assert.equal(r.clean, true);
    const last = notes(await working(f), tag)[0]; assert.equal(last.length, 1); assert.match(last[0], /이어 친 글 /);
  });
}

test('Enter 와 본문 글을 한꺼번에 고쳐도 둘 다 저장되고 각주 번호·속성은 그대로다', async (t) => {
  const f = await liveFixture(bytes, { track: 'final' }); t.after(f.close); const s = spots.get('hp:footNote');
  const open = (doc) => /<hp:footNote\b[^>]*>/.exec(doc.sections[0].xml)[0]; const was = open(await working(f));
  const head = edit(bytes, (d) => { d.splitParagraphInFootnote(0, s.para, s.c, 0, 2); d.insertTextInFootnote(0, s.para, s.c, 1, 0, '둘째 '); d.insertText(0, s.para, 0, '본문 앞 '); });
  const r = await push(f, head); assert.equal(r.unsupported, 0); assert.equal(r.clean, true);
  const doc = await working(f); assert.match(doc.text(`s0/p${s.para}`), /^본문 앞 /); assert.equal(notes(doc)[0].length, 2); assert.match(notes(doc)[0][1], /^둘째 /);
  assert.equal(open(doc), was); assert.match(doc.sections[0].xml, /<hp:autoNum [^>]*numType="FOOTNOTE"/);
});

test('그새 다른 사람이 같은 각주에 친 글도 함께 남는다', async (t) => {
  const s = spots.get('hp:footNote');
  // 자리가 다르면 글자 그대로, 바로 그 자리에서 겹치면 글자를 잃지 않는다(빈칸은 붙을 수 있다 — 표 칸과 같은 3-way)
  for (const [at, theirs, exact] of [[7, ' 끝 글', true], [1, '남이 친 글', false]]) {
    const f = await liveFixture(bytes, { track: 'final' }); t.after(f.close); const { version } = await f.service.workingSnapshot(f.id);
    await push(f, edit(bytes, (d) => { d.insertTextInFootnote(0, s.para, s.c, 0, at, theirs); }), other);
    const r = await push(f, edit(bytes, (d) => { d.splitParagraphInFootnote(0, s.para, s.c, 0, 2); }), me, version);
    const got = notes(await working(f))[0]; assert.equal(got.length, 2); assert.equal(r.unsupported, 0);
    if (exact) assert.deepEqual(got, [' ', '각주 본문 끝 글']); else assert.equal(got.join('').replace(/\s/g, ''), '남이친글각주본문');
  }
});

test('변경 요청(검토)도 각주의 문단 나눔을 옮긴다', async (t) => {
  const s = spots.get('hp:footNote'); const bytes2 = edit(bytes, (d) => { d.splitParagraphInFootnote(0, s.para, s.c, 0, 2); }); const head = await HwpxDoc.load(bytes2);
  const d = await diffDocs(originalDoc, head); assert.deepEqual(d.unsupported, []);
  assert.deepEqual(d.hunks.filter((h) => h.ref === `s0/p${s.para}`).map((h) => [h.type, h.objectSummary]), [['object', '각주 문단 나눔·붙임']]);
  assert.deepEqual((await diffDocs(head, head)).hunks, []);
  const f = await liveFixture(bytes, { track: 'final' }); t.after(f.close); await f.service.patchSettings(f.id, { editMode: 'review' }, me);
  const { version } = await f.service.workingSnapshot(f.id); const { cr } = await f.service.crs.saveDraft(f.id, bytes2, { base: version, user: me });
  await f.service.crs.submit(f.id, cr.cid, {}, me); await f.service.crs.review(f.id, cr.cid, { verdict: 'approve' }, other); await f.service.crs.merge(f.id, cr.cid, me);
  assert.deepEqual(notes(await working(f))[0], [' ', '각주 본문']);
});

test('각주 안에 처리하지 않은 변경 추적이 있어도 Enter 가 저장되고 문서가 온전하다', async (t) => {
  const f = await liveFixture(bytes, { track: 'tracked' }); t.after(f.close); const s = spots.get('hp:footNote');
  const now = async () => (await f.service.workingSnapshot(f.id)).bytes;
  await push(f, edit(await now(), (d) => { d.insertTextInFootnote(0, s.para, s.c, 0, 4, '추적 넣음'); }), other);
  const pend = (await working(f)).sections[0].xml.match(/<hp:insertBegin/g)?.length ?? 0;
  const r = await push(f, edit(await now(), (d) => { d.splitParagraphInFootnote(0, s.para, s.c, 0, 2); })); assert.equal(r.unsupported, 0);
  const doc = await working(f); assert.deepEqual(notes(doc)[0], [' ', '각주추적 넣음 본문']); assert.ok(pend >= 0);
  const xml = doc.sections[0].xml; const ids = new Set(doc.changes().map((c) => String(c.id)));
  for (const kind of ['insert', 'delete']) assert.equal((xml.match(new RegExp(`<hp:${kind}Begin`, 'g')) || []).length, (xml.match(new RegExp(`<hp:${kind}End`, 'g')) || []).length, `${kind} 표식 짝`);
  for (const m of xml.matchAll(/<hp:(?:insert|delete)Begin[^>]*TcId="(\d+)"/g)) assert.ok(ids.has(m[1]), `변경 ${m[1]} 의 머리 항목`);
  await HwpxDoc.load(await doc.save());
  if (process.env.HWPX_TEST_OUT) fs.writeFileSync(`${process.env.HWPX_TEST_OUT}/footnote_split_tracked.hwpx`, await doc.save());
});
