// node --test tests/layout_layoutrest.test.mjs — 2026-12-03 캡션 작업 뒤 남은 조판 차이(artifacts/followup-20261203/layout).
// 기준 = 한/글 2022 실측(tests/fixtures/layout/probe_objects_layoutrest_ref.json — 재저장 줄 기록·한/글 배치 기록·PDF 글자 x).
//  ① 본문 빈 앵커 자리차지 그림(바깥 여백 283) + 위/아래/왼 캡션·오프셋·잇달은 두 그림: 뒤 문단 = 앵커 + 오프셋 + 차지 상자(occupied_box).
//     한/글 재저장본(저장 줄 있음)에서 엔진이 앵커 줄 뒤에 띠를 다시 쌓던 것(M9 +1694)·둘째 그림이 첫째 자리에 겹치던 것.
//  ② 글상자 안 자리차지 표의 가운데·오른 정렬 + 왼/오른 캡션: 정렬은 차지 상자(여백 + 옆 캡션 폭·간격 + 몸) 전체에 건다.
// 저장 줄 없는 시험지와 한/글 재저장본 둘 다 본다. RHWP_PKG=<pkg> 로 후보 엔진을 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const root = path.resolve(here, '..');
const pkgDir = process.env.RHWP_PKG ? path.resolve(process.env.RHWP_PKG) : path.join(root, 'vendor', 'rhwp', 'pkg');

globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) });
(globalThis.__rhwpEngineReady ??= new Set()).add(pkgDir);

const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_layoutrest_ref.json'), 'utf8'));
const TOL = 8; // 줄 기록·한/글 기록(정확값)
const TOL_PDF = 20; // PDF 글자 x(눈금 오차)
const hu = (px) => Math.round(px * 75);
const lineText = (n) => (n.children || []).map((c) => c.text || '').join('');

function measure(file) {
  const doc = new mod.HwpDocument(new Uint8Array(fs.readFileSync(path.join(root, file))));
  const out = {};
  for (let p = 0; p < doc.pageCount(); p++) {
    const tree = JSON.parse(doc.getPageRenderTree(p));
    const lines = [];
    const images = [];
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'TextLine') lines.push({ t: lineText(n), y: hu(n.bbox.y), x: hu(n.bbox.x), cap: !!n.captionOwner });
      if (n.type === 'Image') images.push(hu(n.bbox.y));
      for (const c of n.children || []) walk(c);
    };
    walk(tree);
    const start = lines.find((l) => /^\S+ 시작\.$/.test(l.t.trim()));
    if (!start) continue;
    const name = /^(\S+) 시작\./.exec(start.t.trim())[1];
    const after = lines.find((l) => l.t.includes(`${name} 뒤 글.`));
    const cap = lines.find((l) => l.cap);
    const cell = lines.find((l) => /^안 0-0/.test(l.t.trim()));
    out[name] = {
      after: after ? after.y - start.y : null,
      imgTop: images.map((y) => y - start.y).sort((a, b) => a - b),
      capX: cap ? cap.x - start.x : null,
      cellX: cell ? cell.x - start.x : null,
    };
  }
  return out;
}

for (const [label, file] of [['저장 줄 없음', ref.doc], ['한/글 재저장(저장 줄 있음)', ref.saved]]) {
  const got = measure(file);
  test(`본문 빈 앵커 자리차지 그림 + 캡션: 뒤 문단·그림 자리 = 한/글 (${label})`, () => {
    const bad = [];
    for (const [name, want] of Object.entries(ref.anchor)) {
      const g = got[name];
      if (!g) { bad.push(`${name}: 사례를 찾지 못함`); continue; }
      if (g.after == null || Math.abs(g.after - want.after) > TOL) bad.push(`${name}: 뒤 문단 ${g.after} ↔ 한/글 ${want.after}`);
      if (g.imgTop.length !== want.imgTop.length || g.imgTop.some((y, i) => Math.abs(y - want.imgTop[i]) > TOL)) {
        bad.push(`${name}: 그림 위 ${g.imgTop.join(',')} ↔ 한/글 ${want.imgTop.join(',')}`);
      }
    }
    assert.deepEqual(bad, []);
  });
  test(`글상자 안 자리차지 표 가로 정렬 + 옆 캡션 = 한/글 (${label})`, () => {
    const bad = [];
    for (const [name, want] of Object.entries(ref.tboxSideCaption)) {
      const g = got[name];
      if (!g) { bad.push(`${name}: 사례를 찾지 못함`); continue; }
      if (want.capX != null && (g.capX == null || Math.abs(g.capX - want.capX) > TOL_PDF)) bad.push(`${name}: 캡션 x ${g.capX} ↔ 한/글 ${want.capX}`);
      if (g.cellX == null || Math.abs(g.cellX - want.cellX) > TOL_PDF) bad.push(`${name}: 칸 글 x ${g.cellX} ↔ 한/글 ${want.cellX}`);
    }
    assert.deepEqual(bad, []);
  });
}
