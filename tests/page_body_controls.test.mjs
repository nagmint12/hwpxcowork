// 2026-12-14 칸 안 표를 본문 문단으로 세던 것(engine/page-controls.js — server/layout-worker.js · server/mcp2/page-facts.js 가 함께 씀).
// 엔진 getPageControlLayout 은 표 칸 안 표를 parentParaIdx 없이 엉뚱한 본문 문단 번호로 낸다(실측: 32쪽 공고문 = 칸 문단 번호 57·16, 이 시험의 받침 문서 = 0).
// ① bodyControls 단위 — 다른 문단의 표 상자 안 개체는 빼고, 떠 있는 개체(표 위 직인 그림)·제 문단의 개체·표 밖 개체는 둔다
// ② 조판 작업자 끝까지 — 쪽 나눔으로 시작하는 쪽에 칸 안 표가 든 표가 있을 때: 서식이 정한 새 쪽(intendedShort)으로 보고 거의 빈 쪽의 문단 주소가 s0/p0 이 아니다,
//    기관 서식 학습의 문단 끝 쪽(paraPages)에서 s0/p0 이 칸 안 표의 쪽까지 늘지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import { HF, topLevel, bodyControls } from '../engine/page-controls.js';
import { bodyControls as factsBodyControls, topLevel as factsTopLevel } from '../server/mcp2/page-facts.js';
import { nestedTableDoc } from './helpers/nested-table-doc.mjs';
import { docBytesSync } from '../engine/toc.js';
import { LayoutChecker } from '../server/layout-check.js';

test('bodyControls — 다른 문단의 표 상자 안 개체만 뺀다', () => {
  const T = { type: 'table', secIdx: 1, paraIdx: 8, controlIdx: 0, x: 100, y: 100, w: 500, h: 400 };
  const nested = { type: 'table', secIdx: 1, paraIdx: 57, controlIdx: 0, x: 200, y: 150, w: 200, h: 100 };
  const nestedPic = { type: 'image', secIdx: 1, paraIdx: 16, controlIdx: 0, x: 150, y: 300, w: 50, h: 50 };
  const seal = { type: 'image', secIdx: 1, paraIdx: 20, controlIdx: 0, x: 450, y: 420, w: 60, h: 60, wrap: 'inFrontOfText' };
  const own = { type: 'shape', secIdx: 1, paraIdx: 8, controlIdx: 1, x: 120, y: 120, w: 30, h: 30 };
  const outside = { type: 'image', secIdx: 1, paraIdx: 9, controlIdx: 0, x: 100, y: 600, w: 100, h: 100 };
  const half = { type: 'image', secIdx: 1, paraIdx: 10, controlIdx: 0, x: 550, y: 450, w: 100, h: 100 };   // 표 밖으로 걸침
  const cellRun = { type: 'image', secIdx: 1, paraIdx: 0, parentParaIdx: 8, x: 200, y: 200, w: 10, h: 10 };
  const header = { type: 'image', secIdx: 1, paraIdx: HF + 1, x: 0, y: 0, w: 10, h: 10 };
  assert.deepEqual(bodyControls([T, nested, nestedPic, seal, own, outside, half, cellRun, header]), [T, seal, own, outside, half]);
  assert.deepEqual(bodyControls([nested, outside]), [nested, outside], '표가 없으면 topLevel 그대로');
  assert.deepEqual(bodyControls(undefined), []);
  // 다른 구역의 같은 문단 번호 표 안이면 뺀다(구역까지 견줌)
  assert.deepEqual(bodyControls([T, { ...nested, paraIdx: 8, secIdx: 0 }]), [T]);
  assert.equal(topLevel({ paraIdx: 3 }), true); assert.equal(topLevel({ paraIdx: 3, parentParaIdx: 1 }), false); assert.equal(topLevel({ paraIdx: HF }), false);
  // 쪽 사실표(server/mcp2/page-facts.js)와 같은 셈 — 한 곳
  assert.equal(factsBodyControls, bodyControls); assert.equal(factsTopLevel, topLevel);
});

test('조판 작업자: 칸 안 표가 엉뚱한 본문 문단 번호로 와도 서식이 정한 새 쪽·문단 끝 쪽이 맞다', { timeout: 120000 }, async () => {
  // s0/p0(빈 첫 문단) · s0/p1 '점검 양식(빈칸)'(앞에서 쪽 나눔) · s0/p2 표(칸 안 표 4단) · s0/p3 '다음 쪽'(앞에서 쪽 나눔) → 3쪽
  const doc = await nestedTableDoc();
  const sec = doc.sections[0];
  const [, p1, p2] = sec.bodyParas;
  const head = sec.xml.slice(p1.start, sec.xml.indexOf('>', p1.start));
  assert.match(head, /\spageBreak="0"/);
  const tailPara = head.replace(/\spageBreak="0"/, ' pageBreak="1"').replace(/\sid="\d+"/, ' id="0"') + '><hp:run charPrIDRef="0"><hp:t>다음 쪽</hp:t></hp:run></hp:p>';
  sec.load(sec.xml.slice(0, p1.start) + head.replace(/\spageBreak="0"/, ' pageBreak="1"') + sec.xml.slice(p1.start + head.length, p2.end) + tailPara + sec.xml.slice(p2.end));
  assert.equal(sec.bodyParas.length, 4);
  const bytes = new Uint8Array(docBytesSync(doc));
  const lc = new LayoutChecker();
  try {
    const est = await lc.estimate([{ bytes }], { sparseBelow: 0.5, waitMs: 60000 });
    assert.equal(est.ok, true, JSON.stringify(est));
    const r = est.results[0];
    assert.equal(r.pages, 3, JSON.stringify(r));
    // 둘째 쪽(1)은 쪽 나눔으로 시작하고 다음 쪽도 쪽 나눔 — 서식대로 짧은 쪽. 예전 셈은 칸 안 표(본문 문단 0 으로 옴)를 그 쪽 첫 문단으로 보아 넘침으로 알렸다
    assert.ok((r.intendedShort || []).includes(1), JSON.stringify(r));
    assert.ok(!(r.fills || []).some(([p, f]) => p === 1 && f < 0.5), JSON.stringify(r.fills));
    for (const [, a, b] of r.sparseAt || []) assert.ok(a !== 's0/p0' || b === 's0/p0', `거의 빈 쪽의 문단 주소에 칸 안 표의 엉뚱한 문단: ${JSON.stringify(r.sparseAt)}`);
    const pp = await lc.paraPages(bytes, { waitMs: 60000 });
    assert.equal(pp.ok, true, JSON.stringify(pp));
    assert.deepEqual(pp.data.first[0], [0, 1, 1, 2]);
    assert.deepEqual(pp.data.last[0], [0, 1, 1, 2], '문단 끝 쪽 — s0/p0 이 칸 안 표의 쪽(1)까지 늘지 않는다');
  } finally { await lc.stop(); }
});
