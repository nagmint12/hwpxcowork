// [hwpx-cowork] 2026-12-19 L10 — 통째 바꾼 문단의 글자 모양 조각 알림(기관서식 샘플 30 평가 A3, server/mcp2/edit-review.js wholeEmphasis).
// 합성 문서: 빈 문서 틀에 '◉ 보도시점: 12. 21.(온라인) 행정 안내' 문단을 넣고 '◉'·'보도시점' 을 빨강 굵게로. 막지 않는다 — 영수증 한 줄만.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { reviewNotes } from '../server/mcp2/edit-review.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const blank = () => new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
const P = (name, index, op) => ({ name, index, op: { op: name, ...op } });
const LINE = '◉ 보도시점: 12. 21.(온라인) 행정 안내 자료입니다';

function makeDoc() {
  const doc = blank();
  const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, [LINE, '바탕 모양 하나뿐인 문단입니다']);
  if (doc.changes().length) doc.acceptAll();
  const ref = `s0/p${at + 1}`; const plain = `s0/p${at + 2}`;
  doc.formatRange(ref, { start: 0, end: 6, char: { bold: true, color: '#FF0000' } });   // '◉ 보도시점'
  return { doc, ref, plain };
}

test('edit 의 replace whole:true — 바탕과 다른 조각이 새 글에 남지 않으면 한 줄로 알린다(막지 않음)', () => {
  const { doc, ref } = makeDoc();
  const [n, ...rest] = reviewNotes(doc, [P('replace', 0, { at: ref, whole: true, with: '새 소식: 내년 1월 계획을 알립니다' })]);
  assert.deepEqual(rest, []);
  assert.equal(n.op, 0);
  assert.match(n.note, /^참고\(통째 바꾼 문단의 글자 모양\): 문단 전체를 바꾸는 바꿈 1건이 그 문단의 바탕과 다른 글자 모양 조각\(색·굵게·음영·글머리 글자 등\) 1개를/);
  assert.match(n.note, /「◉ 보도시점」/);
  assert.match(n.note, /runs 로 모양별 글을 주거나/);
  assert.doesNotMatch(n.note, /fill 의 글 바꾸기/);
});

test('find 가 문단 글 전체(빈칸 무시)면 whole 과 같게 센다 · 같은 조각 글을 남기면 조용하다', () => {
  const { doc, ref } = makeDoc();
  assert.equal(reviewNotes(doc, [P('replace', 0, { at: ref, find: LINE.replace(/ /g, '  '), with: '다른 글' })]).length, 1);
  // '◉ 보도시점' 을 그대로 두면 그 글자는 원래 모양(replacementShapes) — 사라지는 조각이 없다
  assert.deepEqual(reviewNotes(doc, [P('replace', 0, { at: ref, whole: true, with: '◉ 보도시점: 1. 5.(지면) 새 안내입니다' })]), []);
  // 일부만 바꾸는 find·runs 를 준 바꿈·바탕 모양뿐인 문단은 세지 않는다
  assert.deepEqual(reviewNotes(doc, [P('replace', 0, { at: ref, find: '행정 안내', with: '정책 안내' })]), []);
  assert.deepEqual(reviewNotes(doc, [P('replace', 0, { at: ref, whole: true, with: '새 글', runs: [{ text: '새 글' }] })]), []);
});

test('바탕 모양 하나뿐인 문단·읽지 못하는 주소는 조용하다', () => {
  const { doc, plain } = makeDoc();
  assert.deepEqual(reviewNotes(doc, [P('replace', 0, { at: plain, whole: true, with: '완전히 다른 글' })]), []);
  assert.deepEqual(reviewNotes(doc, [P('replace', 0, { at: 's0/p999', whole: true, with: '가' })]), []);
});

test('insert_document 의 fill — sourceDoc 이 예시 문서를 주면 글 바꾸기·op 항목 둘 다 센다(바탕 모양 규칙 안내)', () => {
  const { doc: src, ref } = makeDoc();
  const target = blank();
  const op = { at: undefined, after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', from: ref, to: ref,
    fill: [{ find: LINE, with: '새 소식: 내년 1월 계획을 알립니다' }, { op: 'replace', at: ref, whole: true, with: '또 다른 새 글입니다' }, { find: '행정 안내', with: '정책 안내' }] };
  const notes = reviewNotes(target, [P('insert_document', 0, op)], { sourceDoc: () => src });
  assert.equal(notes.length, 1);
  assert.match(notes[0].note, /바꿈 2건이/);
  assert.match(notes[0].note, /ops\[0\]\.fill\[0\] 예시 s0\/p\d+ 「◉ 보도시점」/);
  assert.match(notes[0].note, /fill 의 글 바꾸기 \{find, with\} 는 바탕 모양 하나로 쓴다/);
  // sourceDoc 이 없으면(부르는 쪽이 넘기지 않음) fill 은 세지 않는다
  assert.deepEqual(reviewNotes(target, [P('insert_document', 0, op)]), []);
  // fill 의 글 바꾸기가 조각 글을 앞에 그대로 두면 조용하다(공통 앞 글은 원래 모양으로 남는다)
  assert.deepEqual(reviewNotes(target, [P('insert_document', 0, { ...op, fill: [{ find: LINE, with: '◉ 보도시점: 1. 5. 새 안내' }] })], { sourceDoc: () => src }), []);
});

// ───────── 임시 서버: 학습한 skill 의 예시 범위 넣기 — A3 영수증(sourceDoc = 묶음 예시) · W5 drop_emptied_lines 영수증 ─────────
import { root as ROOT, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { docBytesSync } from '../engine/toc.js';

test('임시 서버: insert_document 의 fill 통째 바꿈이 없애는 글자 모양 조각을 영수증 notes 로 · drop_emptied_lines 로 비운 줄을 지운다', { timeout: 300000 }, async (t) => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const m = await connectV3(srv, 'a');
  t.after(async () => { await m.close(); await srv.stop(); });
  const A = srv.api('a');
  // 예시: p1 '□ 보도시점: …'(앞 '□ 보도시점' 빨강 굵게) · p2~p4 목록
  const ex0 = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(ROOT, 'server', 'templates', 'blank.hwpx'))));
  ex0.insertFinalParagraphsAfter(0, 0, [LINE, '○ 목록 하나입니다', '○ 목록 둘입니다', '○ 목록 셋입니다']);
  if (ex0.changes().length) ex0.acceptAll();
  ex0.formatRange('s0/p1', { start: 0, end: 6, char: { bold: true, color: '#FF0000' } });
  const ex = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(docBytesSync(ex0)), '가상 예시.hwpx');
  const s = await A(`/api/docs/${ex.id}/chat/send`, { method: 'POST', body: { text: '이 문서로 skill — 가상', mode: 'edit', route: 'queue', skills: ['b:agency-learn'] } });
  const lrid = s.thread.turns.at(-1).rid; await m.task(ex.id, lrid);
  const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상L10', instructions: '## 톤앤매너\n- 개조식', styles: [{ name: '가상 머리', from: 's0/p1' }, { name: '가상 목록', from: 's0/p2' }] }], { rid: lrid, attempt: 1, done: '저장' });
  assert.ok(!saved.failed?.length, JSON.stringify(saved).slice(0, 600));
  const d = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(path.join(ROOT, 'server', 'templates', 'blank.hwpx')), '새 문서.hwpx');
  const D = `/api/docs/${d.id}`;
  const turn = await A(`${D}/chat/send`, { method: 'POST', body: { text: '가상L10 서식으로 써 줘', mode: 'edit', route: 'queue', skills: [(await A('/api/chat/skills')).skills.find((k) => k.name === '가상L10').id] } });
  const rid = turn.thread.turns.at(-1).rid; await m.task(d.id, rid);
  await m.edit(d.id, [{ op: 'skill_assign', skill: '가상L10' }], { rid, attempt: 1 });
  const aid = (await A(`${D}/attachments`)).find((x) => /\.skill$/u.test(x.name))?.aid;
  assert.ok(aid);
  const op = { op: 'insert_document', after: 's0/p0', attachment_id: aid, resource: 'agency/example.hwpx', from: 's0/p1', to: 's0/p4', drop_emptied_lines: true,
    fill: [{ find: LINE, with: '알림: 새 소식을 전합니다' }, { find: '○ 목록 셋입니다', with: '' }] };
  const dry = await m.edit(d.id, [op], { rid, attempt: 1, dryRun: true });
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, String(JSON.stringify(dry.failed || dry.apply_failed)).slice(0, 600));
  const all = JSON.stringify(dry);
  assert.match(all, /참고\(통째 바꾼 문단의 글자 모양\): 문단 전체를 바꾸는 바꿈 1건이/, all.slice(0, 1500));
  assert.match(all, /ops\[0\]\.fill\[0\] 예시 s0\/p1 「◉ 보도시점」/);
  // 저장 영수증(그 op 줄)에 지운 줄 수 · 반영하면 비운 줄이 없다
  const savedOps = await m.call('edit', { doc_id: d.id, request_id: rid, expected_attempt: 1, dry_run_id: dry.dry_run_id });
  const txt = JSON.stringify(savedOps);
  assert.match(txt, /fill 로 글이 모두 없어진 줄 1개를 지웠다\(drop_emptied_lines\)/, txt.slice(0, 2500));
  for (const p of (await A(`${D}/proposals`)).filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid)) assert.equal((await A.res(`${D}/proposals/${p.pid}/apply`, { method: 'POST', body: {} })).status, 200);
  const cur = new HwpxDoc(containerFromBytesSync(Buffer.from((await A.res(`${D}/file?kind=working`)).data)));
  const texts = cur.paragraphs().filter((p) => !p.parent).map((p) => p.text);
  assert.ok(texts.includes('알림: 새 소식을 전합니다') && texts.includes('○ 목록 둘입니다') && !texts.some((x) => x.includes('목록 셋')), JSON.stringify(texts));
  assert.equal(texts.filter((x) => x === '').length <= 1, true, JSON.stringify(texts));
});
