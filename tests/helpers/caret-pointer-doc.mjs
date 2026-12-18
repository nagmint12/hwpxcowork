// 첫 줄의 부호·숫자·글자처럼 놓인 표를 공개 시험지의 요소로 재구성한다.
import { readFileSync } from 'node:fs';
import { elements } from '../../engine/page-layout.js';
import { escapeText } from '../../engine/xmlscan.js';
import { readZipSync, writeZipSync } from '../../engine/zip-sync.js';

export function caretPointerDoc({ tableLeftMargin, firstLineText = '1' } = {}) {
  const file = new URL('../fixtures/codes_hangul_all.hwpx', import.meta.url);
  const zip = readZipSync(readFileSync(file));
  const section = 'Contents/section0.xml';
  const xml = zip.getText(section);
  const first = name => elements(xml, 'hp:' + name)[0].xml;
  const control = inner => '<hp:ctrl>' + inner + '</hp:ctrl>';
  const bookmark = name => control(`<hp:bookmark name="${name}"/>`);
  const tab = '<hp:tab width="4000" leader="0" type="1"/>';
  const paragraph = (body, pageBreak = 0) =>
    `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="${pageBreak}" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${body}</hp:run></hp:p>`;
  const table = elements(xml, 'hp:tbl').find(t => elements(t.xml, 'hp:pos')[0]?.attrs.treatAsChar === '1');
  const inlineTable = tableLeftMargin === undefined ? table.xml :
    table.xml.replace(/(<hp:outMargin\b[^>]*\bleft=")\d+(")/, (_, start, end) => start + tableLeftMargin + end);
  const body = [
    paragraph(first('secPr') + control(first('colPr')) + control(first('pageNum')) +
      control(first('header')) + '<hp:t>' + escapeText(firstLineText) + '</hp:t>' + inlineTable),
    paragraph('<hp:t/>'),
    paragraph(bookmark('pointer')),
    paragraph('<hp:t/>', 1),
    paragraph(`<hp:t>A${tab}B</hp:t>`),
    paragraph(`${bookmark('page')}<hp:t>${tab}Q</hp:t>`, 1),
    paragraph('<hp:t>' + '가나다라마바사 아자차카타파하 '.repeat(12) + '끝</hp:t>'),
  ];
  zip.setText(section, xml.slice(0, elements(xml, 'hp:p')[0].start) + body.join('') + '</hs:sec>');
  return writeZipSync(zip);
}
