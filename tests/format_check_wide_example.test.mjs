// 지정 서식 예시에도 있는 넘침은 서식대로다(2026-12-18 — 기관서식 샘플 30개 평가): 막는 넘침 7건이 모두 예시를 그대로 옮긴 표·그림(예시도 본문보다 1~10mm 넓음)이라
// 끝맺음을 한 번 미루고 '막는 점검이 남은 채 완료'로 보였다. 지켜야 할 것:
//   ① 예시에 같은 넘침(같은 종류·폭·본문 폭)이 있으면 세지 않는다(ctx.wideLooks — server/format-check.js exampleWideLooks)
//   ② 예시에 없는 넘침(다른 폭·다른 본문 폭)은 예전대로 막는 종류로 센다
//   ③ 예시 문맥이 없으면 예전과 같다
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkFixtureDoc } from './helpers/format-check-fixture.mjs';
import { formatCheck, exampleWideLooks, BLOCKING } from '../server/format-check.js';
import { editPageLayout } from '../engine/page-layout.js';

const PAPER = (w) => ({ op: 'paper', section: 0, fit: false, width_mm: w, height_mm: 260, margins: { left: 30, right: 30, top: 25, bottom: 25 } });
const blocking = (r) => r.items.filter((x) => BLOCKING.has(x.kind) && x.group === 'overflow').map((x) => x.text.replace(/^\S+ /, ''));

test('예시에도 같은 넘침이면 세지 않고, 예시에 없는 넘침은 그대로 막는 종류', () => {
  // 예시: 본문 130mm 에 150mm 표 둘
  const example = checkFixtureDoc().doc; editPageLayout(example, [PAPER(190)]);
  const wides = exampleWideLooks(example);
  assert.ok(wides?.size >= 1, '예시의 넘침 꼴');
  // 쓴 문서 ①: 예시와 같은 쪽 설정·같은 표 → 넘침은 예시를 옮긴 것
  const same = checkFixtureDoc().doc; editPageLayout(same, [PAPER(190)]);
  assert.ok(blocking(formatCheck(same, {})).length >= 1, '③ 예시 문맥이 없으면 예전대로 센다');
  assert.deepEqual(blocking(formatCheck(same, { wideLooks: wides })), [], '① 예시와 같은 넘침은 세지 않는다');
  // 쓴 문서 ②: 본문이 더 좁다(120mm) — 같은 표라도 예시에 없는 넘침
  const narrower = checkFixtureDoc().doc; editPageLayout(narrower, [PAPER(180)]);
  const left = blocking(formatCheck(narrower, { wideLooks: wides }));
  assert.ok(left.length >= 1 && left.every((t) => /본문 120mm/.test(t)), `② 예시에 없는 넘침은 센다: ${JSON.stringify(left)}`);
});

test('넘침이 없는 예시는 null', () => {
  assert.equal(exampleWideLooks(checkFixtureDoc().doc), null);
});
