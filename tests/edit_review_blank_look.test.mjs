// 빈 문단에 글을 넣는 바꿈의 숨은 글자 모양 알림(2026-12-21 — 19번 재시험: 요약서 칸의 빈 문단 s0/p13/n23 에 남은 굵은 run 모양을 fill 의 새 글 세 줄이 받았다).
// 규칙: 막지 않는다(영수증 notes 한 줄 — server/mcp2/edit-review.js blankHiddenLook). 숨은 모양이 같은 칸(칸에 그 문단뿐이면 이웃 문단)의 대부분 글에 없는 강조(굵게·기울임·밑줄·색·음영)를
// 더할 때만 알린다 — 강조를 덜어 내는 차이(굵은 이름 칸 옆 보통 값 칸)·runs·format.char·style 을 준 바꿈은 세지 않는다. 문서는 시험이 엔진으로 만든 합성 문서.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { formatParagraphs } from '../engine/formatting.js';
import { reviewNotes } from '../server/mcp2/edit-review.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const runId = (doc, ref) => { const { sec, p } = doc.resolve(ref); return /<hp:run\b[^>]*charPrIDRef="(\d+)"/.exec(sec.xml.slice(p.start, p.end))[1]; };
/** ref 문단의 run 들의 글자 모양을 id 로(문단 XML 을 바로 고친다 — 시험 문서 만들기 전용) */
function setRun(doc, ref, id) {
  const { sec, p } = doc.resolve(ref);
  const inner = sec.xml.slice(p.start, p.end).replace(/(<hp:run\b[^>]*charPrIDRef=")\d+"/g, `$1${id}"`);
  sec.load(sec.xml.slice(0, p.start) + inner + sec.xml.slice(p.end));
}
/** 본문: [0 빈 메모 자리] 1 보통 글 · 2 빈 문단 · 3 보통 글 · 4 굵은 이름 · 5 빈 문단 · 6 굵은 이름 · 표(칸 하나에 문단 셋 — 가운데가 빈 문단) */
function makeDoc() {
  const doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['보통 본문 글 하나', '', '보통 본문 글 둘', '굵은 이름 칸', '', '굵은 이름 칸 둘']);
  if (doc.changes().length) doc.acceptAll();
  formatParagraphs(doc, ['s0/p1'], { char: { bold: true } }); formatParagraphs(doc, ['s0/p4', 's0/p6'], { char: { bold: true } });
  if (doc.changes().length) doc.acceptAll();
  const bold = runId(doc, 's0/p1'); const plainId = runId(doc, 's0/p3');
  formatParagraphs(doc, ['s0/p1'], { char: { bold: false } }); if (doc.changes().length) doc.acceptAll();
  setRun(doc, 's0/p2', bold);      // 보통 글 사이 빈 문단에 굵은 run
  setRun(doc, 's0/p5', plainId);   // 굵은 이름 사이 빈 문단은 보통 run(강조를 덜어 냄)
  doc.insertTableAfter(0, 6, { rows: [['칸 첫 줄  칸 셋째 줄']], headerRows: 0 });
  if (doc.changes().length) doc.acceptAll();
  const saved = loadDoc(saveDoc(doc));
  const cellBlank = saved.paragraphs().find((x) => x.cell && x.text === '' && /\/n1$/.test(x.ref))?.ref;
  setRun(saved, cellBlank, bold);
  return { doc: loadDoc(saveDoc(saved)), cellBlank };
}
const notesOf = (doc, ops, opts) => reviewNotes(doc, ops.map((op, index) => ({ name: op.op, index, op })), opts).filter((n) => /숨은 글자 모양/.test(n.note));

test('빈 문단의 숨은 강조: 본문·같은 칸·fill 은 알림, 강조를 덜어 내는 차이·runs·format.char 는 조용', () => {
  const { doc, cellBlank } = makeDoc();
  assert.ok(cellBlank, '칸 안 빈 문단 주소');
  // 본문: 보통 글 사이 빈 문단(굵은 run) → 알림
  const body = notesOf(doc, [{ op: 'replace', at: 's0/p2', whole: true, with: '새 글' }]);
  assert.equal(body.length, 1);
  assert.match(body[0].note, /ops\[0\] s0\/p2 굵게\(이웃 문단에는 없음\)/);
  assert.match(body[0].note, /runs/);
  // find:'' 로 빈 문단에 넣기도 같은 길
  assert.equal(notesOf(doc, [{ op: 'replace', at: 's0/p2', find: '', with: '새 글' }]).length, 1);
  // 같은 칸의 다른 문단과 견줌
  const cell = notesOf(doc, [{ op: 'replace', at: cellBlank, whole: true, with: '칸 새 글' }]);
  assert.equal(cell.length, 1); assert.match(cell[0].note, /굵게\(같은 칸에는 없음\)/);
  // 굵은 이름 사이 보통 빈 문단 → 강조를 덜어 내는 차이라 조용
  assert.equal(notesOf(doc, [{ op: 'replace', at: 's0/p5', whole: true, with: '값' }]).length, 0);
  // AI 가 모양을 정한 바꿈은 세지 않는다
  assert.equal(notesOf(doc, [{ op: 'replace', at: 's0/p2', whole: true, with: '새 글', runs: [{ text: '새 글', char: { bold: false } }] }]).length, 0);
  assert.equal(notesOf(doc, [{ op: 'replace', at: 's0/p2', whole: true, with: '새 글', format: { char: { bold: false } } }]).length, 0);
  // 글 있는 문단을 통째 바꾸는 것은 이 알림과 상관없다
  assert.equal(notesOf(doc, [{ op: 'replace', at: 's0/p3', whole: true, with: '다른 글' }]).length, 0);
  // 빈 글로 넣는 바꿈(지우기)은 세지 않는다
  assert.equal(notesOf(doc, [{ op: 'replace', at: 's0/p2', whole: true, with: '' }]).length, 0);
  // insert_document 의 fill — 예시 문서(sourceDoc)의 주소
  const fill = notesOf(blank(), [{ op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', attachment_id: 'a1', from: 's0/p1', to: 's0/p7', fill: [{ op: 'replace', at: 's0/p3', whole: true, with: 'x' }, { op: 'replace', at: 's0/p2', whole: true, with: '새 글' }] }], { sourceDoc: () => doc });
  assert.equal(fill.length, 1); assert.match(fill[0].note, /ops\[0\]\.fill\[1\] 예시 s0\/p2 굵게/);
  // sourceDoc 이 없으면 fill 은 세지 않는다(예전과 같음)
  assert.equal(notesOf(blank(), [{ op: 'insert_document', after: 's0/p0', resource: 'agency/example.hwpx', fill: [{ op: 'replace', at: 's0/p2', whole: true, with: '새 글' }] }]).length, 0);
});
