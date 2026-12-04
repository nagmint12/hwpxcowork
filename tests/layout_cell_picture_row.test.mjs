// node --test tests/layout_cell_picture_row.test.mjs — 칸 안 [글자처럼 그림 문단 + 글 문단] 의 행 높이(2026-12-02).
// 운영 문서에서 저장 줄(linesegarray) 없는 칸 안 표(깊이 1)의 그림 + 글 칸이 선언 칸 높이(2482)에 머물러 글이 칸 밖으로 나간 일
// (사본·근거 artifacts/caption-overlap-20261202/, 비공개). 본문 직속 같은 표는 내용만큼 늘었다 — 불러올 때 줄을 짓는 단계가
// 본문 직속 표의 칸만 돌았다(`reflow_nested_hwpx_unlined_cell_paragraphs`).
// 기준 = 한/글 2022 가 시험지를 다시 저장한 값(`probe_objects_cellpic_ref.json` — 표 sz 높이, '#7' 줄 vertpos). 시험지
// scripts/layout-probe-sets/cellpic.mjs. 저장 줄 없는 시험지(엔진이 직접 조판)와 한/글 재저장본(저장 줄 있음) 둘 다 본다.
// RHWP_PKG=<pkg> 로 후보 엔진을 본다.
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

const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_cellpic_ref.json'), 'utf8'));
const TOL = 8; // HU — 한/글 기준 시험들과 같은 허용치
const hu = (px) => Math.round(px * 75);
const lineText = (n) => (n.children || []).map((c) => c.text || '').join('');

/**
 * 사례 이름 → { tables, hash7, spill } (HU). 사례마다 새 쪽이고 쪽 첫 줄이 '<이름> 시작.' 이다.
 * tables = 표 상자 높이(바깥 → 안 차례). 칸 하나에 표만 든 1×1 바깥 표는 엔진이 칸 상자(Table 노드 없는 Cell)로만
 * 그리므로 그 칸 높이를 바깥 표 높이로 센다(칸 사이 간격 0 — 시험지 cellSpacing 0).
 * hash7 = '#7' 줄의 칸 안쪽 원점(칸 위 + 안 여백 위) 기준 y. spill = 칸 밖으로 나간 글줄.
 */
function measure(file) {
  const doc = new mod.HwpDocument(new Uint8Array(fs.readFileSync(path.join(root, file))));
  const found = {};
  for (let p = 0; p < doc.pageCount(); p++) {
    const tree = JSON.parse(doc.getPageRenderTree(p));
    let name = null;
    const tables = [];
    const spill = [];
    let hash7 = null;
    const walk = (n, parent, cell) => {
      if (!n || typeof n !== 'object') return;
      const box = { y: hu(n.bbox?.y ?? 0), h: hu(n.bbox?.h ?? 0) };
      if (n.type === 'Table' || (n.type === 'Cell' && parent?.type !== 'Table')) tables.push(box.h);
      if (n.type === 'TextLine') {
        const t = lineText(n).trim();
        const m = /^(\S+) 시작\.$/.exec(t);
        if (m) name = m[1];
        if (cell && t) {
          if (box.y + box.h > cell.y + cell.h + TOL || box.y < cell.y - TOL) spill.push(`${t}@${box.y}..${box.y + box.h} 칸 ${cell.y}..${cell.y + cell.h}`);
          if (t === '#7') hash7 = box.y - cell.y - ref.cellPadTop;
        }
      }
      const nextCell = n.type === 'Cell' && parent?.type === 'Table' ? box : cell;
      for (const c of n.children || []) walk(c, n, nextCell);
    };
    walk(tree, null, null);
    if (name && ref.cases[name]) found[name] = { tables, hash7, spill };
  }
  return found;
}

for (const [label, file] of [['저장 줄 없음', ref.doc], ['한/글 재저장(저장 줄 있음)', ref.saved]]) {
  test(`칸 안 글자처럼 그림 + 글 문단의 행 높이 = 한/글 (${label})`, () => {
    const got = measure(file);
    const bad = [];
    for (const [name, want] of Object.entries(ref.cases)) {
      const g = got[name];
      if (!g) { bad.push(`${name}: 사례 쪽을 찾지 못함`); continue; }
      if (g.tables.length !== want.tables.length
        || g.tables.some((h, i) => Math.abs(h - want.tables[i]) > TOL)) {
        bad.push(`${name}: 표 높이 ${g.tables.join(',')} ↔ 한/글 ${want.tables.join(',')}`);
      }
      if (want.hash7 != null && (g.hash7 == null || Math.abs(g.hash7 - want.hash7) > TOL)) {
        bad.push(`${name}: '#7' 줄 ${g.hash7} ↔ 한/글 ${want.hash7}`);
      }
      for (const s of g.spill) bad.push(`${name}: 칸 밖 글줄 ${s}`);
    }
    assert.deepEqual(bad, []);
  });
}
