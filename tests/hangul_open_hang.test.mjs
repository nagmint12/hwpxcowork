// 한/글 2022 가 열다가 멈춘 두 꼴을 엔진이 다시 쓰지 않는지(2026-12-07 실제 문서에서 한/글 COM 으로 잘라 가며 찾은 원인).
//  ① 빈 hp:t(`<hp:t/>`) 바로 뒤에 글 없는 메모 — 빈 새 문서의 첫 문단에 AI 작업 기록 메모를 달 때(emptyParagraphEdit)
//  ② hp:t 안의 글자 탭 — 기관 서식 뼈대 fill 의 '…\t4'(applyFill). 탭은 hp:tab 요소여야 한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { applyFill } from '../engine/agency/snippet.js';
import { escapeTextTabs } from '../engine/xmlscan.js';

const blank = readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));
const tTexts = (xml) => [...xml.matchAll(/<hp:t>([\s\S]*?)<\/hp:t>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
const paraXml = (doc, ref) => { const { sec, p } = doc.resolve(ref); return sec.xml.slice(p.start, p.end); };

test('빈 문단 메모: 빈 hp:t 뒤에 메모를 두지 않는다', async () => {
  const doc = await HwpxDoc.load(blank);
  assert.match(paraXml(doc, 's0/p0'), /<hp:t\/><\/hp:run>/, '빈 서식의 첫 문단은 빈 hp:t 를 가진다(시험 전제)');
  doc.addMemo('s0/p0', { author: '시험', text: '작업 기록\n결과:\t반영 1건' });
  const xml = paraXml(doc, 's0/p0');
  assert.doesNotMatch(xml, /<hp:t\/>\s*<hp:ctrl><hp:fieldBegin\b[^>]*type="MEMO"/);
  assert.doesNotMatch(xml, /<hp:t><\/hp:t>\s*<hp:ctrl><hp:fieldBegin\b[^>]*type="MEMO"/);
  assert.equal(doc.memos().length, 1);
  assert.equal(doc.memos()[0].text, '작업 기록\n결과:\t반영 1건');
  // 메모 글의 탭도 hp:tab 요소
  assert.ok(tTexts(doc.sections[0].xml).every((s) => !s.includes('\t')));
  assert.match(xml, /결과:<hp:tab\/>반영 1건/);
  // 다시 읽어도 메모가 그대로
  const again = await HwpxDoc.load(await doc.save());
  assert.equal(again.memos().length, 1);
});

test('뼈대 fill: 바꾼 글의 탭은 원래 탭 요소(너비·채움)로 쓴다', async () => {
  const doc = await HwpxDoc.load(blank);
  const sec = doc.sections[0];
  const tab = '<hp:tab width="26493" leader="7" type="2"/>';
  const extra = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="75"><hp:t> 3. 수행기관 선정 방안 및 평가 기준 등${tab}6</hp:t></hp:run></hp:p>`
    + `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="75"><hp:t>사업 요구 사항${tab}9</hp:t></hp:run></hp:p>`;
  const end = sec.bodyParas[0].end;
  sec.load(sec.xml.slice(0, end) + extra + sec.xml.slice(end));
  applyFill(doc, [
    { find: '수행기관 선정 방안 및 평가 기준 등\t6', with: '수행기관 선정 및 평가 기준\t4' },
    { find: '사업 요구 사항\t9', with: '사업 요구\t사항\t5' }, // 원래보다 탭이 많으면 남는 것은 기본 탭
  ]);
  const xml = doc.sections[0].xml;
  assert.ok(tTexts(xml).every((s) => !s.includes('\t')), 'hp:t 안에 글자 탭이 없어야 한다');
  assert.match(paraXml(doc, 's0/p1'), new RegExp(`수행기관 선정 및 평가 기준${tab}4`));
  assert.match(paraXml(doc, 's0/p2'), new RegExp(`사업 요구${tab}사항<hp:tab/>5`));
  const texts = doc.paragraphs({ nested: false }).map((p) => p.text);
  assert.ok(texts.includes(' 3. 수행기관 선정 및 평가 기준\t4'));
  assert.ok(texts.includes('사업 요구\t사항\t5'));
});

test('escapeTextTabs: 탭만 요소로, 나머지는 escapeText 와 같다', () => {
  assert.equal(escapeTextTabs('a<b\tc&d'), 'a&lt;b<hp:tab/>c&amp;d');
  assert.equal(escapeTextTabs('x\ty\tz', ['<hp:tab width="1"/>']), 'x<hp:tab width="1"/>y<hp:tab/>z');
  assert.equal(escapeTextTabs('탭 없음'), '탭 없음');
});
