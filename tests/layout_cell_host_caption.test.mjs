// node --test tests/layout_cell_host_caption.test.mjs — 칸·글상자 안 문단의 자리차지 표 + 위/아래/옆 캡션 + 같은 문단 글(2026-12-02).
// 운영 문서에서 칸 안 아래 캡션 표 뒤 같은 문단 글('▲ 강')이 캡션 줄과 같은 y 에 그려진 일(사본·근거 artifacts/caption-overlap-20261202/, 비공개).
// 규칙(한/글): 칸 목록 조판(list_layout)도 본문과 같은 차지 상자(occupied_box = 바깥 여백 + 위/아래 캡션(간격 + 줄) + 몸 — 옆 캡션은 높이에 없음)로
// 첫 줄을 띠 아래로 민다(record_line_overlap). 기준 = 한/글 2022 가 시험지를 다시 저장한 줄 기록(`probe_objects_cellcap_lines.json`, 칸·글상자 안쪽
// 원점 HU). 시험지 scripts/layout-probe-sets/cellcap.mjs. 저장 줄 없는 시험지(엔진이 직접 조판)와 한/글 재저장본(저장 줄 있음) 둘 다 본다.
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

const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_cellcap_lines.json'), 'utf8'));
const TOL = 8; // HU — 한/글 기준 시험들과 같은 허용치
// 칸·글상자 안쪽 원점 = 상자 위 + 안 여백 위(시험지: 칸 141, 글상자 0).
const PAD_TOP = { Cell: 141, TextBox: 0 };
const hu = (px) => Math.round(px * 75);
const lineText = (n) => (n.children || []).map((c) => c.text || '').join('');

/** 사례 이름 → { host, second, caption, origin } (HU). 사례마다 새 쪽이고 쪽 첫 줄이 '<이름> 시작.' 이다. */
function measure(file) {
  const doc = new mod.HwpDocument(new Uint8Array(fs.readFileSync(path.join(root, file))));
  const found = {};
  for (let p = 0; p < doc.pageCount(); p++) {
    const tree = JSON.parse(doc.getPageRenderTree(p));
    let name = null;
    const lines = [];
    const walk = (n, box) => {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'TextLine') {
        const t = lineText(n);
        const m = /^(\S+) 시작\.$/.exec(t.trim());
        if (m) name = m[1];
        lines.push({ t, y: hu(n.bbox.y), h: hu(n.bbox.h), box });
      }
      const next = PAD_TOP[n.type] != null ? { type: n.type, y: hu(n.bbox.y) } : box;
      for (const c of n.children || []) walk(c, next);
    };
    walk(tree, null);
    if (!name || !ref.cases[name]) continue;
    const host = lines.find((l) => l.t.includes('칸 글 한 줄.'));
    const second = lines.find((l) => l.t.includes('칸 둘째 문단.'));
    const caption = lines.find((l) => l.t.includes('시험 캡션'));
    assert.ok(host?.box && second?.box, `${name}: 칸·글상자 안 글줄을 찾지 못함`);
    const origin = host.box.y + PAD_TOP[host.box.type];
    found[name] = { host: host.y - origin, second: second.y - origin, caption: caption && { y: caption.y - origin, h: caption.h } };
  }
  return found;
}

for (const [label, file] of [['저장 줄 없음', ref.doc], ['한/글 재저장(저장 줄 있음)', ref.saved]]) {
  test(`칸·글상자 안 자리차지 표 캡션 뒤 같은 문단 글 = 한/글 (${label})`, () => {
    const got = measure(file);
    const bad = [];
    for (const [name, want] of Object.entries(ref.cases)) {
      const g = got[name];
      if (!g) { bad.push(`${name}: 사례 쪽을 찾지 못함`); continue; }
      if (Math.abs(g.host - want.host) > TOL) bad.push(`${name}: 글줄 ${g.host} ↔ 한/글 ${want.host}`);
      if (Math.abs(g.second - want.second) > TOL) bad.push(`${name}: 둘째 문단 ${g.second} ↔ 한/글 ${want.second}`);
      // 아래 캡션은 글줄보다 위에 끝나야 한다(겹치지 않음).
      if (name.endsWith('cap-bottom') && g.caption && g.host < g.caption.y + g.caption.h - TOL) {
        bad.push(`${name}: 글줄 ${g.host} 이 아래 캡션(${g.caption.y}..${g.caption.y + g.caption.h})과 겹침`);
      }
    }
    assert.deepEqual(bad, []);
  });
}
