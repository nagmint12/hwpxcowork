// node --test tests/layout_cell_span_host.test.mjs — 칸 합침(rowSpan) 칸 안 [자리차지 표 + 같은 문단 글] 의 행 높이(2026-12-02).
// 운영 문서 사본에서 깊이 1 표의 2행 합친 칸에 [왼 캡션 안 표 + 글] 이 있을 때 엔진 행 합이 한/글보다 글 한 줄만큼 작았던 일
// (근거 artifacts/caption-overlap-20261202/, 비공개). 저장 줄 없는 칸의 합친 행이 표 띠만 세고 그 뒤 글줄을 빠뜨렸다.
// 기준 = 한/글 2022 가 시험지를 다시 저장한 값(`probe_objects_cellspan_ref.json` — 바깥 표 sz 높이, 칸 글줄 vertpos).
// 시험지 scripts/layout-probe-sets/cellspan.mjs. 저장 줄 없는 시험지(엔진이 직접 조판)와 한/글 재저장본(저장 줄 있음) 둘 다 본다.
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

const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_cellspan_ref.json'), 'utf8'));
const TOL = 8; // HU — 한/글 기준 시험들과 같은 허용치
const hu = (px) => Math.round(px * 75);
const lineText = (n) => (n.children || []).map((c) => c.text || '').join('');

/**
 * 사례 이름 → { outer, host, spill } (HU). 사례마다 새 쪽이고 쪽 첫 줄이 '<이름> 시작.' 이다.
 * outer = 바깥 표 상자 높이, host = '칸 글 한 줄.' 줄의 칸 안쪽 원점(칸 위 + 안 여백 위) 기준 y,
 * spill = 그 줄이 자기 칸(바깥 표의 칸) 밖으로 나갔는가.
 */
function measure(file) {
  const doc = new mod.HwpDocument(new Uint8Array(fs.readFileSync(path.join(root, file))));
  const found = {};
  for (let p = 0; p < doc.pageCount(); p++) {
    const tree = JSON.parse(doc.getPageRenderTree(p));
    let name = null;
    let outer = null;
    let host = null;
    let spill = null;
    let cellH = null;
    const walk = (n, cell) => {
      if (!n || typeof n !== 'object') return;
      const box = { y: hu(n.bbox?.y ?? 0), h: hu(n.bbox?.h ?? 0) };
      if (n.type === 'Table' && outer == null) outer = box.h;
      if (n.type === 'TextLine') {
        const t = lineText(n).trim();
        const m = /^(\S+) 시작\.$/.exec(t);
        if (m) name = m[1];
        if (t.includes('칸 글 한 줄.') && host == null && cell) {
          host = box.y - cell.y - ref.cellPadTop;
          cellH = cell.h;
          if (box.y + box.h > cell.y + cell.h + TOL) spill = `${box.y}..${box.y + box.h} 칸 ${cell.y}..${cell.y + cell.h}`;
        }
      }
      // 바깥 표의 칸(첫 Cell)만 원점으로 삼는다 — 안 표 칸은 넘긴다.
      const next = n.type === 'Cell' && cell == null ? box : cell;
      for (const c of n.children || []) walk(c, next);
    };
    walk(tree, null);
    if (name && ref.cases[name]) found[name] = { outer, host, spill, cellH };
  }
  return found;
}

for (const [label, file] of [['저장 줄 없음', ref.doc], ['한/글 재저장(저장 줄 있음)', ref.saved]]) {
  test(`합친 칸 안 자리차지 표 + 같은 문단 글의 행 높이 = 한/글 (${label})`, () => {
    const got = measure(file);
    const bad = [];
    for (const [name, want] of Object.entries(ref.cases)) {
      const g = got[name];
      if (!g) { bad.push(`${name}: 사례 쪽을 찾지 못함`); continue; }
      if (g.outer == null || Math.abs(g.outer - want.outer) > TOL) bad.push(`${name}: 바깥 표 ${g.outer} ↔ 한/글 ${want.outer}`);
      // 칸은 세로 가운데 — 칸이 내용보다 크면 남는 자리의 반만큼 내려 그린다(한/글 vertpos 는 그 앞 값).
      const spare = g.cellH == null ? 0 : g.cellH - ref.cellPadTop - ref.cellPadBottom - (want.host + ref.hostLine);
      const wantHost = want.host + Math.max(0, spare) / 2;
      if (g.host == null || Math.abs(g.host - wantHost) > TOL) bad.push(`${name}: 칸 글줄 ${g.host} ↔ 한/글 ${wantHost}`);
      if (g.spill) bad.push(`${name}: 칸 글줄이 칸 밖 ${g.spill}`);
    }
    assert.deepEqual(bad, []);
  });
}
