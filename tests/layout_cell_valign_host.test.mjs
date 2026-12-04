// node --test tests/layout_cell_valign_host.test.mjs — 세로 가운데·아래 정렬 칸 안 [자리차지 표(+ 캡션) + 같은 문단 글](2026-12-02).
// 운영 문서 사본에서 바깥 칸(세로 가운데)의 [아래 캡션 안 표 + 글] 내용이 한/글보다 약 500HU 아래에 그려지고 글이 칸 바닥을 넘은 일
// (근거 artifacts/caption-overlap-20261202/, 비공개). 칸 내용 유닛이 안 표를 그린 행보다 짧게(합친 칸의 글줄을 뺀 옛 행으로) 재
// 세로 정렬이 남는 자리를 만들었다. 기준 = 한/글 2022 가 시험지를 다시 저장한 값(`probe_objects_cellvalign_ref.json` —
// 바깥 표 sz 높이, 칸 글줄 vertpos). 행이 내용에 맞게 자라므로 가운데·아래 정렬이어도 내용 위 = 칸 위 + 안 여백.
// 시험지 scripts/layout-probe-sets/cellvalign.mjs. 저장 줄 없는 시험지와 한/글 재저장본 둘 다 본다. RHWP_PKG=<pkg> 로 후보 엔진을 본다.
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

const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_cellvalign_ref.json'), 'utf8'));
const TOL = 8; // HU — 한/글 기준 시험들과 같은 허용치
const hu = (px) => Math.round(px * 75);
const lineText = (n) => (n.children || []).map((c) => c.text || '').join('');

/**
 * 사례 이름 → { outer, top, host, spill } (HU). 사례마다 새 쪽이고 쪽 첫 줄이 '<이름> 시작.' 이다.
 * outer = 바깥 표 상자 높이, top = 안 표 상자 위 − (바깥 칸 위 + 안 여백 + 안 표 바깥 위 여백)(내용이 내려간 몫),
 * host = '칸 글 한 줄.' 줄 − (칸 위 + 안 여백), spill = 그 줄이 칸 바닥을 넘었는가.
 */
function measure(file) {
  const doc = new mod.HwpDocument(new Uint8Array(fs.readFileSync(path.join(root, file))));
  const found = {};
  for (let p = 0; p < doc.pageCount(); p++) {
    const tree = JSON.parse(doc.getPageRenderTree(p));
    let name = null;
    const tables = [];
    let cell = null;
    let host = null;
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      const box = { y: hu(n.bbox?.y ?? 0), h: hu(n.bbox?.h ?? 0) };
      if (n.type === 'Table') tables.push(box);
      if (n.type === 'Cell' && cell == null) cell = box;
      if (n.type === 'TextLine') {
        const t = lineText(n).trim();
        const m = /^(\S+) 시작\.$/.exec(t);
        if (m) name = m[1];
        if (t.includes('칸 글 한 줄.') && host == null) host = box;
      }
      for (const c of n.children || []) walk(c);
    };
    walk(tree);
    if (!name || !ref.cases[name] || !cell || !host || tables.length < 2) continue;
    const origin = cell.y + ref.cellPadTop;
    found[name] = {
      outer: tables[0].h,
      top: tables[1].y - origin - ref.innerOuterMarginTop,
      host: host.y - origin,
      spill: host.y + host.h > cell.y + cell.h + TOL ? `${host.y}..${host.y + host.h} 칸 ${cell.y}..${cell.y + cell.h}` : null,
    };
  }
  return found;
}

for (const [label, file] of [['저장 줄 없음', ref.doc], ['한/글 재저장(저장 줄 있음)', ref.saved]]) {
  test(`가운데·아래 정렬 칸 안 자리차지 표 + 같은 문단 글 = 한/글 (${label})`, () => {
    const got = measure(file);
    const bad = [];
    for (const [name, want] of Object.entries(ref.cases)) {
      const g = got[name];
      if (!g) { bad.push(`${name}: 사례 쪽을 찾지 못함`); continue; }
      if (Math.abs(g.outer - want.outer) > TOL) bad.push(`${name}: 바깥 표 ${g.outer} ↔ 한/글 ${want.outer}`);
      if (Math.abs(g.top) > TOL) bad.push(`${name}: 내용이 칸 위 + 안 여백보다 ${g.top} 아래(한/글 0)`);
      if (Math.abs(g.host - want.host) > TOL) bad.push(`${name}: 칸 글줄 ${g.host} ↔ 한/글 ${want.host}`);
      if (g.spill) bad.push(`${name}: 칸 글줄이 칸 밖 ${g.spill}`);
    }
    assert.deepEqual(bad, []);
  });
}
