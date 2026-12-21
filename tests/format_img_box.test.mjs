// [hwpx-cowork] 2026-12-21 S-notes — 배경 그림 칸의 세로 여유(server/layout-worker.js imgSlacksOf → server/page-estimate.js imgBoxesOf → 서식 점검 넘침 갈래 img_box, 막지 않는다) ·
// 지정 서식 예시를 재는 표지 headsOnly 를 작업자에 넘김(server/layout-check.js — 빠져 있어 예시의 같은 꼴 빼기가 늘 빈 셈이었다).
// 근거: 재시험 18 적용범위 상자(칸 묶음 배경 그림 꼬리표·둥근 틀) — 예시 10줄(여유 2430 HU)이 11줄(390 HU)이 되어 글이 그림 틀에 붙음(엔진 = 한/글 줄 자리).
// 글·그림은 모두 지어낸 것이다(실제 문서를 싣지 않는다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { LayoutChecker } from '../server/layout-check.js';
import '../server/service.js';   // page-estimate.js 를 먼저 읽으면 서비스 모듈과 순환(pageEstimateMethods) — 서비스부터
import { imgBoxesOf, imgSlackLooks } from '../server/page-estimate.js';
import { addSparse, BLOCKING, checkLine } from '../server/format-check.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
// 2×2 회색 PNG(지어낸 그림)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGBgYGAAAAAFAAH6j5Y8AAAAAElFTkSuQmCC', 'base64');

/** 1×1 표 하나 — 칸 자기 배경 그림(imgBrush), 칸 높이 9000 HU·세로 가운데, 칸 글 lines 줄(문단마다 한 줄) */
function boxDoc(lines, { picture = true } = {}) {
  const doc = fin(new HwpxDoc(containerFromBytesSync(fs.readFileSync(BLANK))));
  doc.insertFinalParagraphsAfter(0, 0, ['가상 표 앞 글']); fin(doc);
  doc.insertTableAfter(0, 1, { rows: [[Array.from({ length: lines }, (_, i) => `가상 상자 글 ${i + 1}`).join(' ')]], headerRows: 0 }); fin(doc);
  const key = doc.tables().find((t) => /^s0\/p\d+#t0$/.test(t.key)).key;
  let bf = null;
  if (picture) {
    const bin = doc._addBinary(new Uint8Array(PNG), { ext: 'png', mime: 'image/png' });
    bf = doc.header.addItem('borderFills', 'borderFill', `<hh:borderFill id="0" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:slash type="NONE" Crooked="0" isCounter="0"/><hh:backSlash type="NONE" Crooked="0" isCounter="0"/><hh:leftBorder type="NONE" width="0.12 mm" color="#000000"/><hh:rightBorder type="NONE" width="0.12 mm" color="#000000"/><hh:topBorder type="NONE" width="0.12 mm" color="#000000"/><hh:bottomBorder type="NONE" width="0.12 mm" color="#000000"/><hh:diagonal type="SOLID" width="0.1 mm" color="#000000"/><hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="${bin}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush></hc:fillBrush></hh:borderFill>`);
  }
  const sec = doc.sections[0]; let x = sec.xml;
  const t0 = x.indexOf('<hp:tc '); const t1 = x.indexOf('</hp:tc>', t0);
  let tc = x.slice(t0, t1);
  if (bf != null) tc = tc.replace(/borderFillIDRef="\d+"/, `borderFillIDRef="${bf}"`);
  tc = tc.replace(/vertAlign="[A-Z]+"/, 'vertAlign="CENTER"').replace(/(<hp:cellSz\b[^>]*\bheight=")\d+"/, '$19000"');
  x = x.slice(0, t0) + tc + x.slice(t1);
  sec.load(x.replace(/(<hp:tbl\b[^>]*>[\s\S]*?<hp:sz\b[^>]*\bheight=")\d+"/, '$19000"'));
  return { bytes: new Uint8Array(docBytesSync(fin(doc))), key };
}

test('작업자: 예시(headsOnly)·결과 모두 배경 그림 칸의 여유를 잰다 · 줄이 많아 여유가 1/4 아래면 imgBoxesOf 가 고른다 · 같은 줄 수·그림 없는 칸은 아님', { timeout: 240000 }, async () => {
  const ex = boxDoc(2); const many = boxDoc(8); const same = boxDoc(2); const plain = boxDoc(8, { picture: false });
  const lc = new LayoutChecker();
  try {
    const a = await lc.estimate([{ bytes: ex.bytes, headsOnly: true }], { waitMs: 120000 });
    assert.equal(a.ok, true, JSON.stringify(a));
    const exs = a.results[0].imgSlacks;
    assert.ok(Array.isArray(exs) && exs.length === 1, `예시(headsOnly)도 잰다 — layout-check 가 표지를 넘김: ${JSON.stringify(a.results[0])}`);
    assert.ok(exs[0].slack >= 4000, JSON.stringify(exs));
    assert.equal(exs[0].ref, ex.key); assert.equal(exs[0].row, 0); assert.equal(exs[0].col, 0); assert.equal(exs[0].lines, 2);
    const b = await lc.estimate([{ bytes: many.bytes }, { bytes: same.bytes }, { bytes: plain.bytes }], { sparseBelow: 0.15, waitMs: 120000 });
    assert.equal(b.ok, true, JSON.stringify(b));
    const [rm, rs, rp] = b.results;
    assert.equal(rm.imgSlacks?.length, 1, JSON.stringify(rm)); assert.equal(rm.imgSlacks[0].key, exs[0].key, '같은 그림·칸 자리·칸 폭·표 크기 = 같은 꼴 열쇠');
    assert.equal(rp.imgSlacks, undefined, '배경 그림이 없는 문서는 재지 않는다');
    const looks = imgSlackLooks(exs);
    const hit = imgBoxesOf(rm.imgSlacks, looks);
    assert.equal(hit.length, 1, JSON.stringify({ rm: rm.imgSlacks, exs }));
    assert.ok(hit[0].slack * 4 < hit[0].example, JSON.stringify(hit));
    assert.deepEqual(imgBoxesOf(rs.imgSlacks, looks), [], '예시와 같은 줄 수면 여유도 같다');
    assert.deepEqual(imgBoxesOf(rm.imgSlacks, new Map()), [], '예시에 같은 꼴 칸이 없으면 세지 않는다');
    // 지금 문서에 같은 칸 지문이 있었으면 fresh 아님
    assert.equal(imgBoxesOf(rm.imgSlacks, looks, new Set())[0].fresh, true);
    assert.equal(imgBoxesOf(rm.imgSlacks, looks, new Set([`${rm.imgSlacks[0].key}|${rm.imgSlacks[0].slack}`]))[0].fresh, undefined);
  } finally { await lc.stop(); }
});

test('작업자: 끄기 HWPX_COWORK_IMG_BOX=0 → 재지 않는다', { timeout: 120000 }, async () => {
  const many = boxDoc(8);
  const was = process.env.HWPX_COWORK_IMG_BOX; process.env.HWPX_COWORK_IMG_BOX = '0';
  const lc = new LayoutChecker();
  try {
    const r = await lc.estimate([{ bytes: many.bytes }], { sparseBelow: 0.15, waitMs: 60000 });
    assert.equal(r.ok, true); assert.equal(r.results[0].imgSlacks, undefined);
  } finally { await lc.stop(); if (was == null) delete process.env.HWPX_COWORK_IMG_BOX; else process.env.HWPX_COWORK_IMG_BOX = was; }
});

test('imgBoxesOf: 예시 여유가 작으면(400 HU 이하) 세지 않는다', () => {
  const looks = new Map([['k', 380]]);
  assert.deepEqual(imgBoxesOf([{ key: 'k', slack: 10 }], looks), []);
  assert.equal(imgBoxesOf([{ key: 'k', slack: 99 }], new Map([['k', 401]])).length, 1);
  assert.deepEqual(imgBoxesOf([{ key: 'k', slack: 101 }], new Map([['k', 401]])), [], '1/4 넘게 남으면 아님');
});

test('addSparse: img_box 는 넘침 갈래 항목(막지 않는다) · 칸 넷까지 · 고치는 길 한 줄', () => {
  const base = { items: [{ group: 'format', kind: 'no_role', text: '역할 없음', fix: '' }], counts: { format: 1 }, total: 1, blocking: 0 };
  const imgs = [{ page: 1, ref: 's0/p30#t0', row: 2, col: 1, key: 'k', slack: 390, example: 2430, lines: 15, fresh: true }];
  const out = addSparse(base, [], [], [], imgs);
  const it = out.items.find((x) => x.kind === 'img_box');
  assert.ok(it); assert.equal(it.group, 'overflow'); assert.equal(it.page, 2); assert.equal(it.ref, 's0/p30#t0'); assert.equal(it.fresh, true);
  assert.equal(out.items[0].kind, 'img_box', '넘침 갈래는 서식 일치 앞');
  assert.match(it.text, /390 HU/); assert.match(it.text, /2430 HU/); assert.match(it.fix, /replace \{at:\{table:'s0\/p30#t0', row:2, col:1\}\}/);
  assert.equal(BLOCKING.has('img_box'), false); assert.equal(out.blocking, 0);
  assert.match(checkLine(out), /^넘침 1\(배경 그림 칸 s0\/p30#t0/);
  assert.equal(addSparse(base, [], [], [], []), base, '없으면 그대로');
  assert.equal(addSparse(base, [], [], [], Array.from({ length: 6 }, (_, i) => ({ ...imgs[0], row: i }))).items.filter((x) => x.kind === 'img_box').length, 4);
});
