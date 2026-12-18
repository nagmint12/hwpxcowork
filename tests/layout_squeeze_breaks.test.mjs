// 한/글 2022 12.0.0.3146에서 아래 문서를 PDF로 인쇄하고 다시 저장한 줄과 대조했다.
// 원문에는 저장된 줄을 넣지 않아 처음 여는 경우와 편집 후 재조판을 모두 검사한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { HwpDocument } from './helpers/rhwp.mjs';

const blank = fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));
const long = '가나다라마바사아자차카';
async function makeDocument(mode) {
  const z = await JSZip.loadAsync(blank);
  const header = await z.file('Contents/header.xml').async('string');
  const section = await z.file('Contents/section0.xml').async('string');
  const shape = header.match(/<hh:paraPr id="0".*?<\/hh:paraPr>/s)[0];
  const narrow = shape.replace('lineWrap="BREAK"', 'lineWrap="' + mode + '"')
    .replaceAll('<hc:right value="0"', '<hc:right value="32000"');
  z.file('Contents/header.xml', header.replace(shape, narrow));
  const text = [long, '첫째', long].join('<hp:lineBreak/>');
  z.file('Contents/section0.xml', section.replace('<hp:t/>', '<hp:t>' + text + '</hp:t>'));
  return z.generateAsync({ type: 'nodebuffer' });
}

function lines(doc) {
  const rows = new Map();
  for (const r of JSON.parse(doc.getPageTextLayout(0)).runs) {
    rows.set(r.y, (rows.get(r.y) || '') + r.text);
  }
  return Array.from(rows.values());
}

for (const [mode, expected] of [
  ['SQUEEZE', [long, '첫째', long]],
  ['BREAK', ['가나다라마바사아자차', '카', '첫째', '가나다라마바사아자차', '카']],
]) {
  test(mode + ' respects hard line breaks before and after editing', async () => {
    const doc = new HwpDocument(await makeDocument(mode));
    try {
      assert.deepEqual(lines(doc), expected);
      doc.insertText(0, 0, long.length + 1, '제');
      assert.deepEqual(lines(doc), expected.map(line => line === '첫째' ? '제첫째' : line));
    } finally { doc.free(); }
  });
}
