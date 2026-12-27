// 목적: 편집기에서 모두 바꾸기 후 저장이나 강제 조판 없이도 바뀐 표가 다음 쪽으로 흐르고,
// 한 곳을 원래 글로 되돌리면 늘어났던 쪽도 다시 줄어야 한다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import test from 'node:test';
import JSZip from 'jszip';
import { HwpDocument } from './helpers/rhwp.mjs';

function visiblePages(doc) {
  const hash = s => createHash('sha256').update(s).digest('hex');
  return Array.from({ length: doc.pageCount() }, (_, page) => [
    doc.getPositionOfPage(page), hash(doc.getPageTextLayout(page)), hash(doc.getPageControlLayout(page)),
  ]);
}

function checkLayout(doc, expected) {
  for (let step = 0; doc.typesetTailPending(); step++) {
    assert.ok(step < 2000, '유휴 조판이 계속 전진해야 한다');
    doc.stepTypesetTail(8);
  }
  assert.deepEqual(visiblePages(doc), expected, '저장하기 전 각 쪽의 시작·글·표 배치');
  const reopened = new HwpDocument(doc.exportHwpx());
  try { assert.deepEqual(visiblePages(reopened), expected, '저장한 문서를 다시 연 배치'); }
  finally { reopened.free(); }
}

test('모두 바꾸기로 표를 늘리고 한 곳 바꾸기로 줄이면 유휴 조판과 저장본이 원문에서 짠 배치와 같다', async () => {
  const bytes = fs.readFileSync(new URL('./fixtures/layout/structural-table-window.hwpx', import.meta.url));
  const zip = await JSZip.loadAsync(bytes);
  const part = 'Contents/section0.xml';
  const xml = await zip.file(part).async('string');
  const word = 'R0045', longer = '가나다라마 '.repeat(35) + '끝';
  // 저장 줄이 없는 원문의 한 칸을 XML에서 직접 바꿔 치환 API와 독립된 비교 문서를 만든다.
  assert.equal(xml.split('>' + word + '<').length, 2);
  zip.file(part, xml.replace('>' + word + '<', '>' + longer + '<'));
  const ref = new HwpDocument(await zip.generateAsync({ type: 'uint8array' }));
  const doc = new HwpDocument(bytes);
  try {
    doc.setTypesetTailDeferral(true);
    const original = visiblePages(doc), expanded = visiblePages(ref);
    assert.ok(expanded.length > original.length, '표가 다음 쪽으로 밀리는 입력');
    assert.equal(JSON.parse(doc.replaceAllTextEx(word, longer, '{}')).count, 1);
    checkLayout(doc, expanded);
    const start = JSON.stringify({ sec: 0, para: 0, charOffset: 0 });
    const hit = doc.searchTextFromEx(longer, start, true, '{}');
    assert.equal(JSON.parse(doc.replaceSearchHitEx(longer, word, hit, '{}')).count, 1);
    checkLayout(doc, original);
  } finally { doc.free(); ref.free(); }
});
