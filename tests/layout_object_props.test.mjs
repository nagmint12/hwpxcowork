// node --test tests/layout_object_props.test.mjs — 그림·도형·수식 개체 속성의 조판(2026-12-02 개체 속성 감사, artifacts/codes-audit-20261202/6-object-props.md).
// 저장 줄 없는 문단(서버·AI·편집기가 만든 문단)에서 나던 결함(수식 캡션은 저장 줄 있어도)을 한/글 2022 기준으로 본다:
//  ① 어울림 그림 + 캡션 옆으로 글이 흐름(차지 상자 = 크기 + 바깥 여백 + 캡션 몫, occupied_box)
//  ② 빈틈(TIGHT) 그림도 어울림처럼 흐름(한/글 가져오기가 TIGHT·THROUGH 를 어울림으로 둠)
//  ③ 빈 앵커 자리차지 글상자 뒤 표 문단이 글상자 아래에서 시작(쪽 배치 목록의 줄 띠 — line_carve → record_line_overlap)
//  ④ 수식 캡션: 줄 높이 = 수식 + 간격 + 캡션 줄(차지 상자), 기준선 = 차지 높이 × baseLine%, 수식 위 = 차지 상자 위, 캡션(번호 = 수식 순번)을 그림
//  ⑤ % 폭 그림의 아래 캡션은 풀린 그림 폭으로 접힘
// 기준 = 한/글 2022 가 시험지를 다시 저장한 줄 기록(`probe_objects_objprops_ref.json` — vertpos 는 쪽 본문 위, horzpos 는 단 왼쪽 기준 HU).
// 시험지 scripts/layout-probe-sets/audit-objprops.mjs. 저장 줄 없는 시험지(엔진이 직접 조판)와 한/글 재저장본(저장 줄 있음) 둘 다 본다.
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

const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_objprops_ref.json'), 'utf8'));
const TOL = 8; // HU — 한/글 기준 시험들과 같은 허용치
const hu = (px) => Math.round(px * 75);
// 자동 번호 자리표 글자는 표시 문자열(`displayText`)로 그려진다.
const text = (n) => (n.children || []).map((c) => c.displayText ?? c.text ?? '').join('');

/** 본문 문단 줄(단 바로 아래 TextLine)·수식·표·캡션 줄을 모든 쪽에서 모은다. 좌표는 본문 위·단 왼쪽 기준 HU. */
function collect(file) {
  const doc = new mod.HwpDocument(new Uint8Array(fs.readFileSync(path.join(root, file))));
  const lines = new Map(); // pi → [{y, x, page}]
  const equations = []; // {page, y, h}
  const tables = new Map(); // pi → {y}
  const runs = []; // {page, y, t}
  for (let p = 0; p < doc.pageCount(); p++) {
    const tree = JSON.parse(doc.getPageRenderTree(p));
    let body = null;
    const walk = (n, parent) => {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'Body' && !body) body = { x: hu(n.bbox.x), y: hu(n.bbox.y) };
      const rel = (b) => ({ x: hu(b.x) - (body?.x ?? 0), y: hu(b.y) - (body?.y ?? 0) });
      if (n.type === 'TextLine' && parent?.type === 'Column') {
        const r = rel(n.bbox);
        if (!lines.has(n.pi)) lines.set(n.pi, []);
        lines.get(n.pi).push({ ...r, page: p });
      }
      if (n.type === 'TextLine') runs.push({ page: p, y: rel(n.bbox).y, t: text(n) });
      if (n.type === 'Equation') equations.push({ page: p, y: rel(n.bbox).y, h: hu(n.bbox.h) });
      if (n.type === 'Table' && n.pi != null && parent?.type !== 'TableCell' && !tables.has(n.pi)) tables.set(n.pi, rel(n.bbox));
      for (const c of n.children || []) walk(c, n);
    };
    walk(tree, null);
  }
  return { lines, equations, tables, runs };
}

for (const [label, file] of [['저장 줄 없음', ref.doc], ['한/글 재저장(저장 줄 있음)', ref.saved]]) {
  const got = collect(file);
  const para = (name) => ref.cases[name].paras;

  test(`어울림·빈틈 그림 + 캡션 옆 글 줄 = 한/글 (${label})`, () => {
    const bad = [];
    for (const [pi, want] of Object.entries(para('wrap-kinds'))) {
      const g = got.lines.get(Number(pi)) ?? [];
      if (g.length !== want.lines.length) bad.push(`문단 ${pi}: 줄 ${g.length} ↔ 한/글 ${want.lines.length}`);
      want.lines.forEach((w, i) => {
        const e = g[i];
        if (!e) return;
        if (Math.abs(e.y - w.vpos) > TOL || Math.abs(e.x - w.x) > TOL) bad.push(`문단 ${pi} 줄 ${i}: (${e.x}, ${e.y}) ↔ 한/글 (${w.x}, ${w.vpos})`);
      });
    }
    assert.deepEqual(bad, []);
  });

  test(`빈 앵커 자리차지 글상자 뒤 표 문단·수식 캡션 줄 = 한/글 (${label})`, () => {
    const bad = [];
    for (const [pi, want] of Object.entries(para('num-textbox-shape-eq'))) {
      const n = Number(pi);
      // 글상자 앵커 문단(45)은 엔진이 폭 0 줄을 그리지 않고, 글자처럼 캡션 사각형 문단(47)의 줄 노드는 높이 0 꼬리 줄이다 — 두 문단은
      // 뒤 문단 자리(46·48)로 본다.
      if (n === 45 || n === 47) continue;
      const first = got.lines.get(n)?.[0];
      if (!first) { bad.push(`문단 ${pi}: 줄을 찾지 못함`); continue; }
      if (Math.abs(first.y - want.lines[0].vpos) > TOL) bad.push(`문단 ${pi}: 첫 줄 y ${first.y} ↔ 한/글 ${want.lines[0].vpos}`);
      const table = got.tables.get(n);
      if (table && Math.abs(table.y - want.lines[0].vpos) > TOL) bad.push(`문단 ${pi}: 표 y ${table.y} ↔ 한/글 ${want.lines[0].vpos}`);
    }
    // 수식(49·50): 차지 상자 위끝 = 줄 위 + 기준선 − 차지 높이 × 86%(한/글 줄 5825·기준선 5010 → 줄 위)이고, 그 아래에 캡션 줄이 그려진다.
    const page = got.lines.get(49)?.[0]?.page;
    const eqs = got.equations.filter((e) => e.page === page).sort((a, b) => a.y - b.y);
    for (const [k, pi] of [[0, 49], [1, 50]]) {
      const want = para('num-textbox-shape-eq')[pi].lines[0];
      const eq = eqs[k];
      if (!eq) { bad.push(`수식 ${pi}: 그리지 않음`); continue; }
      if (Math.abs(eq.y - want.vpos) > TOL) bad.push(`수식 ${pi}: 위 ${eq.y} ↔ 한/글 ${want.vpos}`);
      // 캡션 글 '[EQ<n> <번호>] 캡션' — 번호는 수식 순번(한/글 1·2, 저장 num 은 둘 다 1)이고 수식 폭(2080)에 접혀 여러 줄이다.
      const n = k + 1;
      const capText = got.runs
        .filter((r) => r.page === page && r.y > eq.y + eq.h && r.y < want.vpos + want.lh)
        .sort((a, b) => a.y - b.y)
        .map((r) => r.t)
        .join('')
        .replace(/\s+/g, '');
      if (capText !== `[EQ${n}${n}]캡션`) bad.push(`수식 ${pi}: 캡션 글 '${capText}' ↔ 한/글 '[EQ${n}${n}]캡션'`);
    }
    assert.deepEqual(bad, []);
  });

  test(`% 폭 그림 아래 캡션 뒤 문단 = 한/글 (${label})`, () => {
    const bad = [];
    for (const [pi, want] of Object.entries(para('pic-size'))) {
      const first = got.lines.get(Number(pi))?.[0];
      if (!first) { bad.push(`문단 ${pi}: 줄을 찾지 못함`); continue; }
      if (Math.abs(first.y - want.lines[0].vpos) > TOL) bad.push(`문단 ${pi}: 첫 줄 y ${first.y} ↔ 한/글 ${want.lines[0].vpos}`);
    }
    assert.deepEqual(bad, []);
  });
}
