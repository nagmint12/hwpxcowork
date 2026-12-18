// [hwpx-cowork] 한/글 2022 12.0.0.3146의 재저장 HWPX(줄·표 높이)와 인쇄 PDF(행별 쪽) 기준.
// 원문이나 저장된 줄 정보를 가져오지 않고 빈 양식에서 만든다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { HwpDocument } from './helpers/rhwp.mjs';
import fs from 'node:fs';
import JSZip from 'jszip';
const blank = fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));

// 본문 12000 HU. 첫 문단 1000 HU 뒤에 빈 앵커가 있는 자리차지 표를 놓는다.
async function makeDocument({ first = 8000, room = 0, large = false, marker = '' } = {}) {
  const zip = await JSZip.loadAsync(blank);
  let header = await zip.file('Contents/header.xml').async('string');
  const normal = header.match(/<hh:paraPr id="0".*?<\/hh:paraPr>/s)[0];
  const p0 = normal.replaceAll('type="PERCENT" value="180"', 'type="PERCENT" value="100"');
  const p1 = p0.replace('id="0"', 'id="1"').replaceAll('type="PERCENT" value="100"', 'type="FIXED" value="100"');
  header = header.replace(normal, p0).replace(/<hh:paraPr id="1".*?<\/hh:paraPr>/s, p1)
    .replace(/<hh:charPr id="0" height="\d+"/, '<hh:charPr id="0" height="100"')
    .replace(/<hh:charPr id="17" height="\d+"/, '<hh:charPr id="17" height="1000"')
    .replaceAll('face="KoPubWorld바탕체 Light"', 'face="맑은 고딕"');
  const row = (idx, h) => `<hp:tr><hp:tc name="" header="0" hasMargin="1" protect="0" editable="0" dirty="0" borderFillIDRef="1">
    <hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">
    <hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="17"><hp:t>행${idx + 1}</hp:t></hp:run></hp:p></hp:subList>
    <hp:cellAddr colAddr="0" rowAddr="${idx}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="16000" height="${h}"/>
    <hp:cellMargin left="0" right="0" top="100" bottom="100"/></hp:tc></hp:tr>`;
  const height = 11000 - room;
  const table = `<hp:p id="0" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${large ? 17 : 0}">
    <hp:tbl id="10001" zOrder="1" numberingType="NONE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="2" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">
    <hp:sz width="16000" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>
    <hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="1" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>
    <hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="0" right="0" top="0" bottom="0"/>
    ${row(0, first)}${row(1, height - first)}</hp:tbl></hp:run></hp:p>`;
  const section = (await zip.file('Contents/section0.xml').async('string'))
    .replace('width="59527" height="84188"', 'width="24000" height="24000"')
    .replace(/<hp:margin [^>]+\/>/, `<hp:margin header="0" footer="0" gutter="0" left="4000" right="${marker ? 15400 : 4000}" top="6000" bottom="6000"/>`)
    .replace('<hp:t/>', '<hp:t>' + (marker || '시작') + '</hp:t>')
    .replace('</hs:sec>', (marker ? '' : table) + '</hs:sec>');
  zip.file('Contents/header.xml', header);
  zip.file('Contents/section0.xml', section);
  return zip.generateAsync({ type: 'nodebuffer' });
}

// 잔여 11000 HU에서 하단 여유 100 HU와 엄격 부등호 1 HU를 뺀 10899 HU.
// 마지막 행의 최소 높이는 내용 1000 HU에 위아래 안 여백을 각각 100 HU 더한 1200 HU다.
for (const [name, options, pages, heights] of [
  ['끝 행의 여분만 줄임', { room: 27 }, [0, 0], [8000, 2899]],
  ['하단 101 HU가 남는 표', { room: 101 }, [0, 0], [8000, 2899]],
  ['끝 행에 내용과 안 여백이 꼭 맞음', { first: 9699 }, [0, 0], [9699, 1200]],
  ['끝 행에 1 HU 부족하면 해당 행만 다음 쪽', { first: 9700 }, [0, 1], [9700, 1300]],
  ['빈 앵커 글자 10pt가 안 들어가면 표 전체를 다음 쪽', { large: true, room: 600 }, [1, 1], [8000, 2400]],
]) {
  test('쪽 끝 자리차지 표 / ' + name, async () => {
    const doc = new HwpDocument(await makeDocument(options));
    try {
      doc.convertToEditable();
      const cells = JSON.parse(doc.getTableCellBboxes(0, 1, 0));
      assert.equal(doc.pageCount(), 1 + Math.max(...pages));
      assert.deepEqual(cells.map(c => c.pageIndex), pages);
      // getTableCellBboxes는 96dpi에서 소수점 첫째 자리까지 반환한다.
      assert.deepEqual(cells.map(c => c.h), heights.map(hu => Number((hu / 75).toFixed(1))));
    } finally { doc.free(); }
  });
}

for (const [marker, expected] of [
  ['\uF0A7가나다라', ['\uF0A7가나다라']],
  ['가나다라마', ['가나다라', '마']],
]) {
  test('46pt 본문에서 한/글 줄바꿈 / ' + marker, async () => {
    const doc = new HwpDocument(await makeDocument({ marker }));
    try {
      doc.convertToEditable();
      const lines = new Map();
      for (const r of JSON.parse(doc.getPageTextLayout(0)).runs) {
        lines.set(r.y, (lines.get(r.y) || '') + r.text);
      }
      assert.deepEqual([...lines.values()], expected);
    } finally { doc.free(); }
  });
}
