// [hwpx-cowork] 2026-12-11 서식 조회 기억이 변경 추적 항목만 더해진 머리에서도 맞는지(engine/formatting.js stillDefines — 정의 글이 같으면 그대로)
// 와 첫 태그 훑기(engine/xmlscan.js firstTag)가 scan(…).find 와 같은지. 기억을 쓴 결과는 늘 같은 머리 글로 새로 연 문서의 결과와 같아야 한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { HwpxDoc } from '../engine/doc.js';
import { scan, firstTag } from '../engine/xmlscan.js';
import { inspectFormatting, formattingCatalogReadOnly, styleDefinitions, formattingFingerprint } from '../engine/formatting.js';

const BLANK = fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));
const TRACKED = fs.readFileSync(new URL('./fixtures/tool_memo_tracked.hwpx', import.meta.url));

/** 같은 머리 글로 새로 연 문서(기억 없음) */
async function freshWith(bytes, headerXml) {
  const doc = await HwpxDoc.load(bytes);
  doc.header.xml = headerXml;
  return HwpxDoc.load(await doc.save());
}
/** 문서의 서식 조회 결과 모음(기억을 거치는 길) */
function looks(doc) {
  const refs = doc.sections.flatMap((s, si) => s.bodyParas.map((_, pi) => `s${si}/p${pi}`)).slice(0, 12);
  return JSON.stringify({
    inspect: refs.map((r) => inspectFormatting(doc, r)),
    prints: refs.map((r) => formattingFingerprint(doc, r)),
    catalog: formattingCatalogReadOnly(doc),
    styles: styleDefinitions(doc),
  });
}
/** 변경 추적 목록에 항목 하나를 더한 머리 글(정의는 그대로) */
function withTrackItem(xml, id) {
  const item = `<hh:trackChange type="Insert" date="2026-12-11T00:00:00Z" authorID="1" hide="0" id="${id}"/>`;
  if (/<hh:trackChanges\b[^>]*\/>/.test(xml)) return xml.replace(/<hh:trackChanges\b([^>]*?)\/>/, (_, a) => `<hh:trackChanges${a}>${item}</hh:trackChanges>`);
  if (/<hh:trackChanges\b/.test(xml)) return xml.replace('</hh:trackChanges>', `${item}</hh:trackChanges>`);
  return xml.replace('</hh:refList>', `<hh:trackChanges itemCnt="1">${item}</hh:trackChanges></hh:refList>`);
}

test('firstTag = scan(xml).find(시작·빈 태그) — 주석·CDATA·처리 명령·닫는 태그·따옴표 안 > 를 지난 첫 태그', async () => {
  const header = (await HwpxDoc.load(BLANK)).header.xml;
  const cases = ['', '글만', '</a></b>', '<a', 'x<', '<!-- <b> --><?pi x?><![CDATA[<c>]]> </d><e f=">" g=\'>\'/>', '<!DOCTYPE x><a b="1">t</a>', '<hh:charPr id="3" height="1000"><hh:fontRef hangul="0"/></hh:charPr>', header];
  for (const x of cases) {
    const want = scan(x).find((t) => t.type === 'open' || t.type === 'selfclose');
    assert.deepEqual(firstTag(x), want, JSON.stringify(x.slice(0, 40)));
  }
  // 머리 글의 태그 자리마다 잘라 본 조각
  for (const t of scan(header).slice(0, 3000)) {
    const x = header.slice(t.start, t.start + 400);
    assert.deepEqual(firstTag(x), scan(x).find((u) => u.type === 'open' || u.type === 'selfclose'));
    const y = header.slice(t.start + 1, t.start + 200);
    assert.deepEqual(firstTag(y), scan(y).find((u) => u.type === 'open' || u.type === 'selfclose'));
  }
});

for (const [name, bytes] of [['빈 문서 틀', BLANK], ['변경 추적 문서', TRACKED]]) {
  test(`${name}: 변경 추적 항목만 더한 머리 — 기억을 그대로 써도 새로 연 문서와 같고, 정의가 바뀌면 다시 센다`, async () => {
    const doc = await HwpxDoc.load(bytes);
    const before = looks(doc);
    // ① 추적 항목만 더함(정의 같음) — 기억을 거친 결과 = 새로 연 문서의 결과
    for (let k = 0; k < 3; k++) {
      doc.header.xml = withTrackItem(doc.header.xml, 900 + k);
      const fresh = await freshWith(bytes, doc.header.xml);
      assert.equal(looks(doc), looks(fresh), `추적 항목 ${k + 1}개`);
    }
    assert.equal(looks(doc), before, '정의가 같으면 조회 결과도 예전과 같다');
    // ② 정의가 바뀜(글자 모양 0 의 크기) — 다시 센 결과 = 새로 연 문서의 결과(예전과 다르다)
    const changed = doc.header.xml.replace(/(<hh:charPr\b[^>]*\bid="0"[^>]*\bheight=")(\d+)"/, (_, a, h) => `${a}${Number(h) + 300}"`);
    assert.notEqual(changed, doc.header.xml, '시험 자료: 글자 모양 0 에 height');
    doc.header.xml = changed;
    const fresh = await freshWith(bytes, changed);
    assert.equal(looks(doc), looks(fresh));
    assert.notEqual(looks(doc), before);
    // ③ 추적 목록 안에 다른 정의 요소가 든 머리(정상 문서에는 없다) — 같다고 보지 않고 다시 센다
    const odd = doc.header.xml.replace(/<\/hh:trackChanges>/, '<hh:charPr id="9999" height="100"/></hh:trackChanges>');
    assert.notEqual(odd, doc.header.xml);
    doc.header.xml = odd;
    assert.equal(looks(doc), looks(await freshWith(bytes, odd)));
  });
}
