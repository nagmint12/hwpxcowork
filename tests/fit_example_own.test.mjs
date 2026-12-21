// [hwpx-cowork] 2026-12-21 E-perf(지휘자 추가 — S-rest S4 17번) 쪽 설정을 바꾼 op 가 스스로 넣은 예시 개체는 본문 폭 맞추기(fit)를 하지 않는다.
// insert_document {new_section}(또는 page_setup) 은 예시 구역의 쪽 설정을 세우고 그 예시 범위를 넣는다 — 그 개체는 예시 폭으로 짜였고 쪽 설정을 바꾸기 전에 이 문서에 없었다
// (fit 규칙 — 본문 폭이 실제로 줄었을 때 그 전 본문 안에 들던 흐름 안 개체만, CLAUDE.md '서식 작업 1단계 op'). 예전: 앞 구역 폭(150mm)을 전으로 기억해 예시 자기 그림·표
// (예시 본문을 조금 넘는 꼴 — 17번 「[서식 1-1]」 표 150mm, 바깥 여백 포함)를 예시 폭으로 줄였다. 같은 구역에 원래 있던 문서 개체는 예전처럼 맞춘다. 문서는 모두 가상(합성)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc, saveDoc, LOGO_A } from './helpers/agency-fixtures.mjs';
import { editPageLayout } from '../engine/page-layout.js';
import { scanPictures } from '../engine/picture.js';
import { sectionTextWidth } from '../engine/table.js';

const MM = 7200 / 25.4;
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const accept = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const textsDoc = (texts) => { const doc = loadDoc(blankBytes()); doc.insertFinalParagraphsAfter(0, 0, texts); return accept(doc); };
const picWidths = (doc, si) => scanPictures(doc.sections[si]).map((p) => Math.round(Number(/<hp:curSz width="(\d+)"/.exec(p.head)[1]) / MM));
const widthTo = (mmW) => (xml) => { const w = Math.round(mmW * MM); return xml.replace(/<hp:curSz width="\d+" height="(\d+)"/, `<hp:curSz width="${w}" height="$1"`).replace(/<hp:sz width="\d+"/, `<hp:sz width="${w}"`); };
function patchPic(doc, k, fn, si = 0) { const sec = doc.sections[si]; const pic = scanPictures(sec)[k]; sec.load(sec.xml.slice(0, pic.start) + fn(sec.xml.slice(pic.start, pic.end)) + sec.xml.slice(pic.end)); }

/** 예시: 본문 130mm(왼쪽·오른쪽 여백 40mm) 구역에 132mm 그림 — 예시 본문을 조금 넘는 꼴(예시 자체의 모습) */
function exampleBytes() {
  const ex = textsDoc(['예시 글']);
  ex.insertPictureAfter(0, 1, { data: LOGO_A, widthMm: 120 }); accept(ex);
  editPageLayout(ex, [{ op: 'paper', section: 0, margins: { left: 40, right: 40 }, fit: false }]);
  patchPic(ex, 0, widthTo(132));
  assert.equal(Math.round(sectionTextWidth(ex.sections[0]) / MM), 130);
  return saveDoc(ex);
}
/** 문서: 본문 150mm — 본문 1 · 본문 2 · 140mm 그림(본문 안에 든다) */
function writtenDoc() {
  const doc = textsDoc(['본문 1', '본문 2']);
  doc.insertPictureAfter(0, 2, { data: LOGO_A, widthMm: 140 }); accept(doc);
  assert.equal(Math.round(sectionTextWidth(doc.sections[0]) / MM), 150);
  return doc;
}

test('new_section 으로 넣은 예시 범위의 그림은 예시 모습 그대로 · 같은 새 구역에 원래 있던 문서 그림은 새 본문 폭에 맞춘다', () => {
  const bytes = exampleBytes();
  const doc = writtenDoc();
  const r = editPageLayout(doc, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'x', from: 's0/p1', to: 's0/p2', new_section: true }],
    { documentOf: () => loadDoc(bytes), agencySkill: true });
  assert.equal(doc.sections.length, 2);
  assert.equal(Math.round(sectionTextWidth(doc.sections[1]) / MM), 130, '새 구역 = 예시 쪽 설정');
  assert.deepEqual(picWidths(doc, 1), [132, 130], '예시 그림 132mm 그대로 · 문서 그림 140 → 130mm');
  assert.equal(r.fit?.length, 1, JSON.stringify(r.fit));
  assert.equal(r.fit[0].from_mm, 140);
});

test('page_setup(나누지 않음)도 같다 — 그 op 가 넣은 예시 그림은 그대로, 구역에 원래 있던 그림만 맞춘다', () => {
  const bytes = exampleBytes();
  const doc = writtenDoc();
  editPageLayout(doc, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'x', from: 's0/p1', to: 's0/p2', page_setup: true }],
    { documentOf: () => loadDoc(bytes), agencySkill: true });
  assert.equal(doc.sections.length, 1);
  assert.equal(Math.round(sectionTextWidth(doc.sections[0]) / MM), 130);
  assert.deepEqual(picWidths(doc, 0), [132, 130]);
});

test('fit:false 는 예전처럼 그 구역을 맞추지 않는다 · 쪽 설정만 바꾸는 paper 는 예전처럼 원래 있던 그림을 맞춘다', () => {
  const bytes = exampleBytes();
  const doc = writtenDoc();
  editPageLayout(doc, [{ op: 'insert_document', after: 's0/p1', attachment_id: 'x', from: 's0/p1', to: 's0/p2', new_section: true, fit: false }],
    { documentOf: () => loadDoc(bytes), agencySkill: true });
  assert.deepEqual(picWidths(doc, 1), [132, 140]);
  const d2 = writtenDoc();
  editPageLayout(d2, [{ op: 'paper', section: 0, margins: { left: 40, right: 40 } }]);
  assert.deepEqual(picWidths(d2, 0), [130]);
});
