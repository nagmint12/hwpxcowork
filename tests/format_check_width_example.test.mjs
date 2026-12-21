// [hwpx-cowork] 2026-12-20 L11-follow — 서식 점검 style_override: 지정 서식 예시에도 있는 '스타일과 장평·자간만 다른' 꼴은 서식대로 옮긴 것이라 세지 않는다
//  (exampleWidthLooks → ctx.widthLooks — exampleWideLooks·exampleLeadLooks 와 같은 생각). 예시에 없는 값·장평·자간 밖의 차이는 그대로 센다.
//  근거: 레인 L10(학습이 조이기 범위 밖 장평·자간을 예시 문단에 남김) 뒤 예시 답변을 그대로 낸 dry_run 의 style_override 0 → 3(통합 확인). 글은 모두 지어낸 것이다
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync } from '../engine/toc.js';
import { formatParagraphs, defineStyle, styleDefinitions } from '../engine/formatting.js';
import { formatCheck, exampleWidthLooks } from '../server/format-check.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const BODY = { char: { font: '함초롬바탕', sizePt: 11 }, paragraph: { align: 'JUSTIFY', lineSpacing: { type: 'PERCENT', value: 160 } } };
/** 본문 스타일 문단 6개 — chars[i] 가 있으면 그 문단 전체에 글자 모양(장평·자간 등)을 덧준다 */
function make(chars) {
  const doc = new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK)));
  if (doc.changes().length) doc.acceptAll();
  const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, ['가상 본문 문장 하나입니다', '가상 본문 문장 둘입니다', '가상 본문 문장 셋입니다', '가상 본문 문장 넷입니다', '가상 본문 문장 다섯입니다', '가상 본문 문장 여섯입니다']);
  if (doc.changes().length) doc.acceptAll();
  defineStyle(doc, { name: '가상 본문', format: BODY });
  const sid = styleDefinitions(doc).find((s) => s.name === '가상 본문').id;
  const refs = Array.from({ length: 6 }, (_, i) => `s0/p${at + 1 + i}`);
  formatParagraphs(doc, refs, { styleId: sid });
  chars.forEach((c, i) => { if (c) doc.formatRange(refs[i], { char: c, start: 0, end: doc.text(refs[i]).length }); });
  if (doc.changes().length) doc.acceptAll();
  return doc;
}
const overs = (r) => r.items.filter((x) => x.kind === 'style_override');
const ctxOf = (looks) => ({ roles: new Set(['가상 본문']), ...(looks ? { widthLooks: looks } : {}) });

test('style_override: 예시에도 있는 장평·자간(범위 밖) 꼴은 세지 않는다 · 예시에 없는 값·글꼴 크기 차이는 센다', () => {
  const ex = make([null, { spacingPct: -19 }, { ratioPct: 80 }, null, null, null]);
  const looks = exampleWidthLooks(ex);
  assert.ok(looks?.size === 2, `예시 꼴 둘: ${JSON.stringify([...(looks || [])])}`);
  // 쓴 문서 = 예시를 옮긴 꼴(같은 스타일·같은 값)
  const same = make([{ spacingPct: -19 }, null, { ratioPct: 80 }, { spacingPct: -19 }, null, null]);
  assert.equal(overs(formatCheck(same, ctxOf(null))).length, 1, '예시 꼴을 모르면 예전처럼 센다');
  assert.equal(overs(formatCheck(same, ctxOf(looks))).length, 0, '예시에도 있는 꼴');
  // 예시에 없는 값
  const other = make([{ spacingPct: -25 }, { spacingPct: -25 }, { ratioPct: 70 }, null, null, null]);
  const o = overs(formatCheck(other, ctxOf(looks)));
  assert.equal(o.length, 1); assert.equal(o[0].count, 3, JSON.stringify(o));
  // 장평·자간 밖의 차이(글자 크기)는 같은 장평이 있어도 센다
  const size = make([{ spacingPct: -19, sizePt: 13 }, { spacingPct: -19, sizePt: 13 }, null, null, null, null]);
  assert.equal(overs(formatCheck(size, ctxOf(looks)))[0]?.count, 2);
});

test('exampleWidthLooks: 스타일대로이거나 장평·자간 밖도 다른 문단만 있으면 null', () => {
  assert.equal(exampleWidthLooks(make([null, null, null, null, null, null])), null);
  assert.equal(exampleWidthLooks(make([{ sizePt: 14 }, null, null, null, null, null])), null);
  assert.equal(exampleWidthLooks(null), null);
});
