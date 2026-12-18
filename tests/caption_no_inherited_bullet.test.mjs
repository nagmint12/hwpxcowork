// [hwpx-cowork] 2026-12-07 새 표 캡션은 표 앞 본문 문단의 글머리표를 이어받지 않는다.
// 운영 문서(기관 서식 skill 로 쓴 보고서)에서 캡션 스타일을 '캡션'이라는 이름으로만 찾아, '○○ 표 캡션' 역할 스타일을 두고도
// 표 앞 '1수준' 문단(글머리표 ❑)의 문단 모양을 캡션이 이어받았다 — 한/글 2022 는 캡션마다 '❑ [표 n]'으로 그린다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadDoc } from './helpers/agency-fixtures.mjs';
import { root } from './helpers/server.mjs';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const DATE = new Date('2026-12-07T00:00:00Z');

/** 글머리표 문단(blank 서식의 스타일 1 — 문단 모양 머리 BULLET) 뒤에 캡션 표 둘을 넣고 캡션 문단의 {styleName, heading} 목록 */
function captionsAfterBulletParagraph(prepare = () => {}) {
  const doc = blank();
  prepare(doc);
  doc.insertFinalParagraphsAfter(0, 0, ['글머리표 본문 문단']);
  doc.formatParagraphs(['s0/p1'], { styleId: 1 });
  const h = doc.header;
  const block = (tag, id) => new RegExp(`<hh:${tag} id="${id}"[\\s\\S]*?</hh:${tag}>`).exec(h.xml)?.[0] || '';
  const bodyTag = doc.sections[0].xml.slice(doc.sections[0].bodyParas[1].start, doc.sections[0].bodyParas[1].start + 300);
  const bodyPp = /paraPrIDRef="(\d+)"/.exec(bodyTag)[1];
  assert.match(block('paraPr', bodyPp), /<hh:heading type="BULLET"/, '시험 전제: 표 앞 문단은 글머리표 문단');
  doc.insertTableAfter(0, 1, { rows: [['가', '나'], ['1', '2']], caption: '첫 표' }, { author: 't', date: DATE });
  doc.insertTableAfter(0, 2, { rows: [['가', '나'], ['3', '4']], caption: '둘째 표' }, { author: 't', date: DATE });
  return [...doc.sections[0].xml.matchAll(/<hp:caption\b[\s\S]*?<\/hp:caption>/g)].map((m) => {
    const [, pp, st] = /paraPrIDRef="(\d+)" styleIDRef="(\d+)"/.exec(m[0]);
    return {
      styleName: (new RegExp(`<hh:style id="${st}"[^>]*name="([^"]*)"`).exec(h.xml) || [])[1],
      heading: (/<hh:heading type="(\w+)"/.exec(block('paraPr', pp)) || [])[1],
    };
  });
}

test('캡션 스타일이 없는 문서: 캡션은 표 앞 글머리표 문단의 문단 머리를 떼고 쓴다', () => {
  const caps = captionsAfterBulletParagraph();
  assert.equal(caps.length, 2);
  for (const c of caps) assert.equal(c.heading, 'NONE', JSON.stringify(caps));
});

test("이름이 '… 표 캡션'인 역할 스타일이 있으면 새 표 캡션은 그 스타일을 쓴다(문단 머리 없음)", () => {
  const caps = captionsAfterBulletParagraph((doc) => {
    // 기관 서식이 들인 역할 스타일처럼 이름만 '기관 표 캡션'·'기관 그림 캡션'(한/글 기본 '캡션' 스타일은 없다)
    doc.header.xml = doc.header.xml.replace('name="차례제목"', 'name="기관 그림 캡션"').replace('name="차례1"', 'name="기관 표 캡션"');
  });
  assert.equal(caps.length, 2);
  for (const c of caps) {
    assert.equal(c.styleName, '기관 표 캡션', JSON.stringify(caps));
  }
});
