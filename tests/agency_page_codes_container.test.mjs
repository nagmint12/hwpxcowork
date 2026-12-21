// [hwpx-cowork] 2026-12-21 S-num — 쪽 설정 부호(머리말 등)가 묶음 개체(hp:container) 안 글상자 문단에 있어도 그 개체를 품은 본문 문단 자리의 부호로 센다
// (engine/agency/page-codes.js bodyHostOf). 예전에는 표 칸(hp:tbl)만 올라가 기관 서식 샘플 19-2 의 하나뿐인 머리말(s0/p0/n8 — 묶음 개체 안)이
// 쪽 설정·문서 틀에 보이지 않았다(listCodes 는 보인다). 머리말 안 문단의 부호는 따로 흐르는 글이라 세지 않는다. 합성 문서만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { listCodes } from '../engine/codes.js';
import { pageCodesIn, effectivePageCodes, pageSetupAt, bodyHostOf } from '../engine/agency/page-codes.js';
import { buildFrame } from '../engine/agency/frame.js';

const SUB = '<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">';
const P = '<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">';
const MATRIX = '<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>';
const SHAPE = (w, h) => `<hp:offset x="0" y="0"/><hp:orgSz width="${w}" height="${h}"/><hp:curSz width="${w}" height="${h}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0" centerX="${w / 2}" centerY="${h / 2}" rotateimage="1"/>${MATRIX}`;
const POS = '<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>';
/** 묶음 개체 하나 — 안 글상자 문단에 머리말(그 머리말 안 문단에는 감추기 부호 — 세지 않아야 한다) */
const GROUP = `<hp:container id="9201" zOrder="1" numberingType="PICTURE" textWrap="IN_FRONT_OF_TEXT" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="9202">${SHAPE(10000, 3000)}`
  + `<hp:rect id="9203" zOrder="0" numberingType="PICTURE" textWrap="IN_FRONT_OF_TEXT" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="1" instid="9204" ratio="0">${SHAPE(10000, 3000)}`
  + `<hp:lineShape color="#000000" width="33" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>`
  + `<hp:drawText lastWidth="10000" name="" editable="0">${SUB}${P}<hp:run charPrIDRef="0"><hp:ctrl><hp:header id="1" applyPageType="BOTH">${SUB}${P}<hp:run charPrIDRef="0"><hp:ctrl><hp:pageHiding hideHeader="0" hideFooter="0" hideMasterPage="0" hideBorder="1" hideFill="0" hidePageNum="0"/></hp:ctrl><hp:t>가상 묶음 머리말</hp:t></hp:run></hp:p></hp:subList></hp:header></hp:ctrl><hp:t>가상 글상자 글</hp:t></hp:run></hp:p></hp:subList><hp:textMargin left="283" right="283" top="283" bottom="283"/></hp:drawText>`
  + `<hc:pt0 x="0" y="0"/><hc:pt1 x="10000" y="0"/><hc:pt2 x="10000" y="3000"/><hc:pt3 x="0" y="3000"/></hp:rect>`
  + `<hp:sz width="10000" widthRelTo="ABSOLUTE" height="3000" heightRelTo="ABSOLUTE" protect="0"/>${POS}</hp:container>`;

function example() {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const at = doc.sections[0].bodyParas.length - 1;
  const lines = ['가상 표지 문단', '가상 본문 첫 문단입니다', '가상 본문 둘째 문단입니다'];
  doc.insertFinalParagraphsAfter(0, at, lines);
  if (doc.changes().length) doc.acceptAll();
  const x = doc.sections[0].xml;
  assert.ok(x.includes(`<hp:t>${lines[0]}</hp:t>`));
  doc.sections[0].load(x.replace(`<hp:t>${lines[0]}</hp:t>`, `${GROUP}<hp:t>${lines[0]}</hp:t>`));
  return { doc, body: at + 1, last: at + 3 };
}

test('묶음 개체 안 글상자의 머리말 = 그 개체를 품은 본문 문단 자리의 부호 · 머리말 안 문단의 부호는 세지 않는다', () => {
  const { doc, body, last } = example();
  const sec = doc.sections[0];
  const listed = listCodes(doc).filter((c) => c.kind === 'header');
  assert.equal(listed.length, 1, 'listCodes 는 그 머리말을 본다');
  const owner = sec.paras.find((p) => p.ref === listed[0].ref);
  assert.equal(owner.container, 'hp:container', `머리말을 품은 문단은 묶음 개체 안 — ${owner.ref}`);
  assert.equal(bodyHostOf(owner).body, body, '본문 자리 = 묶음 개체를 품은 본문 문단');
  const codes = pageCodesIn(sec, Infinity, { events: true });
  const header = codes.filter((c) => c.tag === 'hp:header');
  assert.equal(header.length, 1, `pageCodesIn 이 그 머리말을 본다 — ${JSON.stringify(codes.map((c) => [c.tag, c.owner.ref]))}`);
  assert.equal(header[0].paragraph, body);
  assert.equal(header[0].owner.ref, listed[0].ref);
  assert.ok(!codes.some((c) => c.tag === 'hp:pageHiding'), '머리말 안 문단의 감추기 부호는 세지 않는다(따로 흐르는 글)');
  assert.ok(effectivePageCodes(doc, 0, last).has('hp:header|BOTH'), '뒤 문단에도 그 머리말이 유효하다');
  assert.ok(!effectivePageCodes(doc, 0, body - 1).has('hp:header|BOTH'), '그 앞 문단에는 아직 없다');
  assert.deepEqual(pageSetupAt(doc, 0, last).header.map((h) => h.text), ['가상 묶음 머리말']);
});

test('문서 틀: 묶음 개체 안 머리말이 영역의 쪽 설정(page)에 보인다', () => {
  const { doc } = example();
  const frame = buildFrame(doc, { roles: [] });
  assert.ok(frame.regions.length >= 1);
  const last = frame.regions.at(-1);
  assert.deepEqual((last.page?.header || []).map((h) => h.text), ['가상 묶음 머리말'], JSON.stringify(frame.regions.map((r) => r.page)).slice(0, 600));
});
