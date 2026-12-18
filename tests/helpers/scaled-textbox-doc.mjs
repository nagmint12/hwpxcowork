// 시험 받침: 늘린 글상자(그리기 개체의 글 — orgSz 보다 curSz 가 큰 사각형)를 쪽 좌표에 둔 문서를 만든다.
// 빈 문서 본보기(tests/fixtures/layout/base/blank-20261124.hwpx — 측정 때의 server/templates/blank.hwpx 사본)의 구역 첫 문단에 사각형 XML 을 넣는다 — 실제 사용자 문서를 쓰지 않는다.
// 늘림 비율(2.571263·2.338553)과 크기는 한글 2018 이 저장한 문서의 표지 제목 글상자 꼴을 본떴다(글은 지어낸 것).
// 글상자 문단은 저장 줄(linesegarray)이 없고, 글 run 뒤에 한/글처럼 다른 글자 모양의 빈 run(문단 끝 모양)을 둔다.
//   const { bytes, cases } = await scaledTextboxDoc();
// tests/textbox_copy_scaled.test.mjs 와 한/글 기준 재기(artifacts/lineinfo-copy-20261124/tools/measure-scaled-textbox.mjs)가 쓴다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../../engine/doc.js';
import { Section } from '../../engine/section.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 글자 모양(본보기 header 의 charPr): 22pt 글, 17pt 문단 끝 */
export const TEXT_CHAR = 13;
export const END_CHAR = 12;
/** 가운데 정렬 문단 모양 */
export const PARA = 2;
export const TITLE = '가상 문서 제목 글상자 줄 높이 시험 문장입니다';

const W = 39960; const H = 16426; const ORG_W = 15541; const ORG_H = 7024;

function rect({ id, x, y, scaled, inner }) {
  const ow = scaled ? ORG_W : W; const oh = scaled ? ORG_H : H;
  const sx = scaled ? '2.571263' : '1'; const sy = scaled ? '2.338553' : '1';
  return `<hp:rect id="${id}" zOrder="${id}" numberingType="PICTURE" textWrap="IN_FRONT_OF_TEXT" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="${id}" ratio="0">`
    + `<hp:offset x="0" y="0"/><hp:orgSz width="${ow}" height="${oh}"/><hp:curSz width="${W}" height="${H}"/><hp:flip horizontal="0" vertical="0"/><hp:rotationInfo angle="0"/>`
    + `<hp:renderingInfo><hc:transMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:scaMatrix e1="${sx}" e2="0" e3="0" e4="0" e5="${sy}" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>`
    + '<hp:lineShape color="#000000" width="33" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="MEDIUM_MEDIUM" tailSz="MEDIUM_MEDIUM" outlineStyle="NORMAL" alpha="0"/>'
    + '<hp:shadow type="NONE" color="#B2B2B2" offsetX="0" offsetY="0" alpha="0"/>'
    + `<hp:drawText lastWidth="${W}" name="" editable="0"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">`
    + `<hp:p id="2147483648" paraPrIDRef="${PARA}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${inner}</hp:p>`
    + '</hp:subList><hp:textMargin left="283" right="283" top="283" bottom="283"/></hp:drawText>'
    + `<hc:pt0 x="0" y="0"/><hc:pt1 x="${ow}" y="0"/><hc:pt2 x="${ow}" y="${oh}"/><hc:pt3 x="0" y="${oh}"/>`
    + `<hp:sz width="${W}" widthRelTo="ABSOLUTE" height="${H}" heightRelTo="ABSOLUTE" protect="0"/>`
    + `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="0" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="${y}" horzOffset="${x}"/>`
    + '<hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:rect>';
}

const textRuns = `<hp:run charPrIDRef="${TEXT_CHAR}"><hp:t>${TITLE}</hp:t></hp:run><hp:run charPrIDRef="${END_CHAR}"/>`;
const autoNumRuns = `<hp:run charPrIDRef="${TEXT_CHAR}"><hp:t>쪽 번호 </hp:t><hp:ctrl><hp:autoNum num="1" numType="PAGE"><hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar="" supscript="0"/></hp:autoNum></hp:ctrl><hp:t/></hp:run><hp:run charPrIDRef="${END_CHAR}"/>`;

/** 사례: 구역 0 첫 문단의 컨트롤 차례(controlIndex)는 본보기의 구역·단 정의 뒤 */
export const CASES = [
  { id: 'scaled', scaled: true, inner: textRuns, y: 8000 },
  { id: 'plain', scaled: false, inner: textRuns, y: 30000 },
  { id: 'scaled-autonum', scaled: true, inner: autoNumRuns, y: 52000 },
];

export async function scaledTextboxDoc() {
  // 2026-12-12: 측정한 시험 문서와 같은 바탕(server/templates/blank.hwpx 의 12-10 '&참고문헌' 앞 판 사본) — 지금 본보기는 그 뒤 바뀌었다.
  const doc = await HwpxDoc.load(fs.readFileSync(path.join(root, 'tests', 'fixtures', 'layout', 'base', 'blank-20261124.hwpx')));
  const sec = doc.sections[0];
  const first = sec.bodyParas[0];
  const para = sec.xml.slice(first.start, first.end);
  const at = para.lastIndexOf('<hp:t/></hp:run>');
  if (at < 0) throw new Error('본보기 첫 문단 꼴이 바뀌었습니다');
  const shapes = CASES.map((c, i) => rect({ id: 1000 + i, x: 10000, y: c.y, scaled: c.scaled, inner: c.inner })).join('');
  const p = `${para.slice(0, at)}${shapes}<hp:t/></hp:run>${para.slice(at + '<hp:t/></hp:run>'.length)}`;
  const xml = sec.xml.slice(0, first.start) + p + sec.xml.slice(first.end);
  doc.sections = [new Section(xml, 0)];
  doc._rewriteSectionFiles();
  return { bytes: await doc.save(), cases: CASES };
}
