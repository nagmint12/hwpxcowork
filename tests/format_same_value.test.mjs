// 서식이 같은지 값으로 보는 판정(engine/formatting.js sameFormatting)이 지문 비교와 늘 같은 답을 내는지 지킨다.
// 목적: 실시간 저장이 한 글자를 고쳐도 모든 문단의 서식 지문(SHA-256)을 세 벌 계산하던 것을 값 비교로 바꿨다(2026-12-27, 1,002쪽 문서 저장 3.1초 → 1.9초) — 답이 달라지면 서식 변경을 놓치거나 없는 변경을 만든다
//  1) 여러 문서의 모든 문단(본문·칸·글상자)을 이웃·같은 자리·다른 문서와 견줘 sameFormatting === (지문 === 지문)
//  2) 한쪽·양쪽 지문을 이미 만든 뒤에도 같은 답 · 글자 하나·글자 모양 하나·문단 모양만 다른 문단은 다르다
//  3) 같은 문서 상태에서 문단 정보(_bodyInfo)는 한 번만 만들고, 구역을 고치면 다시 만든다(bodyEntries 는 사본)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { sameFormatting, formattingFingerprint } from '../engine/formatting.js';
import { fixture } from './helpers/server.mjs';

const DOCS = ['shapes_hangul.hwpx', 'toc_source.hwpx', 'codes_hangul_all.hwpx', 'tool_memo_tracked.hwpx', 'hangul_trk_pic_delete_range.hwpx'];
const load = async (name) => HwpxDoc.load(fs.readFileSync(fixture(name)));
const refsOf = (d) => d.paragraphs({ view: 'final' }).map((p) => p.ref);

test('sameFormatting = 지문 비교: 같은 문서의 이웃 문단 · 두 번 읽은 같은 문서 · 다른 문서', async () => {
  let pairs = 0; let equal = 0;
  const check = (a, ra, b, rb, label) => {
    const quick = sameFormatting(a, ra, b, rb);                                    // 지문을 만들기 전
    const slow = formattingFingerprint(a, ra) === formattingFingerprint(b, rb);
    assert.equal(quick, slow, `${label}: ${ra} ↔ ${rb}`);
    assert.equal(sameFormatting(a, ra, b, rb), slow, `${label}: 지문을 만든 뒤 ${ra} ↔ ${rb}`);
    pairs++; if (slow) equal++;
  };
  for (const name of DOCS) {
    const a = await load(name); const b = await load(name);
    const refs = refsOf(a);
    assert.ok(refs.length > 0, `${name}: 문단 수`);
    refs.forEach((r, i) => {
      check(a, r, b, r, `${name} 같은 자리`);
      if (i + 1 < refs.length) check(a, r, a, refs[i + 1], `${name} 이웃`);
      if (i + 7 < refs.length) check(a, r, b, refs[i + 7], `${name} 떨어진 문단`);
    });
  }
  const x = await load(DOCS[0]); const y = await load(DOCS[1]); const rx = refsOf(x); const ry = refsOf(y);
  for (let i = 0; i < Math.min(rx.length, ry.length, 60); i++) check(x, rx[i], y, ry[i], '다른 문서');
  assert.ok(pairs > 150 && equal > 50 && equal < pairs, `같은 짝과 다른 짝이 모두 있어야 한다(${equal}/${pairs})`);
});

test('한쪽만 지문을 만든 뒤에도 같은 답 · 글·글자 모양·문단 모양이 다르면 다르다', async () => {
  const a = await load('toc_source.hwpx'); const b = await load('toc_source.hwpx');
  const refs = refsOf(a).filter((r) => a.text(r, 'final').trim().length > 5);
  assert.ok(refs.length >= 3);
  const r = refs[0];
  formattingFingerprint(a, r);                                                     // 한쪽만
  assert.equal(sameFormatting(a, r, b, r), true);
  // 글자 하나
  const t = b.text(r, 'final');
  b.resolveChanges(b.mergeParagraphText(r, `${t}가`, { author: '시험', date: new Date() }), 'accept');
  assert.equal(sameFormatting(a, r, b, r), false, '글이 다름');
  assert.equal(formattingFingerprint(a, r) === formattingFingerprint(b, r), false);
  // 글자 모양(굵게)·문단 모양(가운데)
  const c = await load('toc_source.hwpx'); const d = await load('toc_source.hwpx');
  c.formatParagraphs([refs[1]], { char: { bold: true } });
  assert.equal(sameFormatting(c, refs[1], d, refs[1]), formattingFingerprint(c, refs[1]) === formattingFingerprint(d, refs[1]));
  assert.equal(sameFormatting(c, refs[1], d, refs[1]), false, '글자 모양이 다름');
  const e = await load('toc_source.hwpx'); const f = await load('toc_source.hwpx');
  e.formatParagraphs([refs[2]], { paragraph: { align: 'CENTER' } });
  const fp = formattingFingerprint(e, refs[2]) === formattingFingerprint(f, refs[2]);
  const g = await load('toc_source.hwpx'); g.formatParagraphs([refs[2]], { paragraph: { align: 'CENTER' } });
  assert.equal(sameFormatting(g, refs[2], f, refs[2]), fp, '문단 모양');
  assert.equal(sameFormatting(c, refs[2], d, refs[2]), true, '손대지 않은 문단은 같다');
});

test('문단 정보는 같은 문서 상태에서 한 번만 · 고치면 다시 · bodyEntries 는 사본', async () => {
  const d = await load('tool_memo_tracked.hwpx'); const sec = d.sections[0];
  const first = sec.bodyParas.map((p) => d._bodyInfo(sec, p));
  sec.bodyParas.forEach((p, i) => assert.equal(d._bodyInfo(sec, p), first[i], '같은 객체'));
  const e1 = d.bodyEntries(); const e2 = d.bodyEntries();
  assert.deepEqual(e1, e2); assert.notEqual(e1[0][0], e2[0][0], '사본');
  const fresh = await load('tool_memo_tracked.hwpx');
  assert.deepEqual(d.bodyEntries(), fresh.bodyEntries(), '기억한 값 = 새로 읽은 값');
  const ref = refsOf(d).find((r) => /^s0\/p\d+$/.test(r) && d.text(r, 'final').trim().length > 3);
  const before = d.bodyEntries()[0].map((x) => x.text);
  d.resolveChanges(d.mergeParagraphText(ref, `${d.text(ref, 'final')} 덧붙임`, { author: '시험', date: new Date() }), 'accept');
  const after = d.bodyEntries()[0].map((x) => x.text);
  const i = Number(ref.split('/p')[1]);
  assert.equal(after[i], `${before[i]} 덧붙임`, '고친 뒤에는 새 글');
  const again = await HwpxDoc.load(await d.save());
  assert.deepEqual(d.bodyEntries(), again.bodyEntries(), '고친 뒤 기억한 값 = 저장해 다시 읽은 값');
});
