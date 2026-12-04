// node --test tests/layout_anchor_caption.test.mjs — 칸·글상자 안 [표·그림 + 캡션 + 같은 문단 글]의 글줄과 글상자 표 캡션(2026-12-02).
// 기준 = 한/글 2022 가 시험지(scripts/layout-probe-sets/audit-anchor.mjs)를 다시 저장한 줄 기록(`probe_objects_anchorcap_lines.json`,
// 칸·글상자 안쪽 원점 HU). 규칙: 차지 상자(occupied_box = 바깥 여백 + 위/아래 캡션(간격 + 줄) + 몸, 옆 캡션은 높이에 없음) 아래에서 글이
// 시작하고(record_line_overlap), 글상자 안 표 캡션은 그려진다. 감사 기록 artifacts/codes-audit-20261202/5-anchor-caption.md.
// 저장 줄 없는 시험지(엔진이 직접 조판)와 한/글 재저장본(저장 줄 있음) 둘 다 본다. RHWP_PKG=<pkg> 로 후보 엔진을 본다.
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

const ref = JSON.parse(fs.readFileSync(path.join(root, 'tests/fixtures/layout/probe_objects_anchorcap_lines.json'), 'utf8'));
const TOL = 8;
const PAD_TOP = { Cell: 141, TextBox: 0 };
const hu = (px) => Math.round(px * 75);
const lineText = (n) => (n.children || []).map((c) => c.text || '').join('');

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
        lines.push({ t, y: hu(n.bbox.y), box, owner: !!n.captionOwner });
      }
      const next = PAD_TOP[n.type] != null ? { type: n.type, y: hu(n.bbox.y) } : box;
      for (const c of n.children || []) walk(c, next);
    };
    walk(tree, null);
    if (!name || !ref.cases[name]) continue;
    const host = lines.find((l) => l.t.includes('앵커 글 한 줄.') && l.box);
    const second = lines.find((l) => l.t.includes('둘째 문단.') && l.box);
    if (!host) { found[name] = null; continue; }
    const origin = host.box.y + PAD_TOP[host.box.type];
    const caption = lines.find((l) => l.box && l.box.type === host.box.type && /캡션/.test(l.t));
    found[name] = { host: host.y - origin, second: second ? second.y - origin : null, caption: caption ? { owner: caption.owner } : null };
  }
  return found;
}

for (const [label, file] of [['저장 줄 없음', ref.doc], ['한/글 재저장(저장 줄 있음)', ref.saved]]) {
  test(`칸·글상자 안 개체 + 캡션 + 같은 문단 글 = 한/글 (${label})`, () => {
    const got = measure(file);
    const bad = [];
    for (const [name, want] of Object.entries(ref.cases)) {
      const g = got[name];
      if (!g) { bad.push(`${name}: 사례·글줄을 찾지 못함`); continue; }
      if (Math.abs(g.host - want.host) > TOL) bad.push(`${name}: 글줄 ${g.host} ↔ 한/글 ${want.host}`);
      if (want.second != null && (g.second == null || Math.abs(g.second - want.second) > TOL)) bad.push(`${name}: 둘째 문단 ${g.second} ↔ 한/글 ${want.second}`);
      if (want.tableCaption && !g.caption) bad.push(`${name}: 글상자 안 표 캡션이 그려지지 않음`);
      if (want.tableCaption && g.caption && !g.caption.owner) bad.push(`${name}: 글상자 안 표 캡션 줄에 주인 표지 없음`);
    }
    assert.deepEqual(bad, []);
  });
}

test('한/글에서 편집되는 중첩 캡션의 적중 경로와 줄 끝이 해당 개체의 문단을 가리킨다', () => {
  const doc = new mod.HwpDocument(new Uint8Array(fs.readFileSync(path.join(root, ref.doc))));
  const expected = new Map([['c-pic-text-bottom', 0], ['t-pic-text-bottom', 0], ['t-tb-text-bottom', 65534]]);
  for (let page = 0; page < doc.pageCount() && expected.size; page++) {
    const tree = JSON.parse(doc.getPageRenderTree(page));
    let label;
    let caption;
    const walk = (n) => {
      if (n.type === 'TextLine') {
        const text = lineText(n);
        const match = /^(\S+) 시작\.$/.exec(text.trim());
        if (match) label = match[1];
        if (text.includes('시험 캡션 BOTTOM')) caption = n;
      }
      for (const child of n.children ?? []) walk(child);
    };
    walk(tree);
    if (!expected.has(label)) continue;
    assert.ok(caption, label);
    const box = caption.bbox;
    const position = JSON.parse(doc.hitTest(page, box.x + 32, box.y + box.h / 2));
    assert.equal(position.cellPath.length, 2, label);
    assert.equal(position.cellPath.at(-1).cellIndex, expected.get(label), label);
    const path = JSON.stringify(position.cellPath);
    const host = position.parentParaIndex;
    const sec = position.sectionIndex;
    const length = doc.getCellParagraphLengthByPath(sec, host, path);
    assert.match(doc.getTextInCellByPath(sec, host, path, 0, length), /시험 캡션 BOTTOM/, label);
    assert.equal(JSON.parse(doc.getLineInfoByPath(sec, host, path, position.charOffset)).charEnd, length, label);
    expected.delete(label);
  }
  assert.equal(expected.size, 0);
});
