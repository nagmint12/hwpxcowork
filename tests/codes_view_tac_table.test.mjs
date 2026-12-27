// node --test tests/codes_view_tac_table.test.mjs — 글자처럼 표만 든 문단의 조판 부호 표지(편집기 엔진 rhwp WASM, RHWP_PKG 또는 vendor/rhwp/pkg).
//  2026-12-04 사용자 보고: 운영 문서 첫 문단([쪽 번호 위치]·빈 메모 뒤 글자처럼 표)에서 조판 부호 보기를 켜도 [메모 시작]·[메모 끝]이 안 보였다 —
//  그 문단은 표마다 따로 놓여 [표] 만 붙고 같은 문단의 다른 부호 표지가 빠졌다(고침 vendor/rhwp 252a463638 code_labels.rs push_tac_table_slot_label).
//  기준: 한/글 2022 12.0.0.3146 실측(artifacts/codes-tac-table-20261204/hangul/out/SUMMARY.md) — 보기 켬 칸 1 →[쪽 번호 위치] 15 →[메모 시작] 26 →
//  [메모 끝] 35 →[책갈피] 43 → 표(26칸) +[표] 73 →[책갈피] 81, 모두 한 줄. 보기 끔은 표가 칸 1.
// 시험 문서: tests/fixtures/codes_hangul_tac_codes.hwpx = codes_hangul_codeonly 문단 4(글 지움, 표 앞 쪽 번호 위치·빈 메모·책갈피, 표 뒤 책갈피 — 부호 XML 은
//  같은 시험지의 한/글 저장 꼴)를 한/글이 열어 다시 저장한 것(probe_tac_codes.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }
const FILE = path.join(root, 'tests', 'fixtures', 'codes_hangul_tac_codes.hwpx');
const PARA = 4;

function collect(doc, on) {
  doc.setShowControlCodes(on);
  const res = { labels: [], table: null };
  for (let p = 0; p < doc.pageCount(); p++) {
    const walk = (n) => {
      if (n.type === 'TextRun' && n.pi === PARA && /^\[[^\]]+\]$/.test(n.text || '')) res.labels.push({ text: n.text, x: n.bbox.x, w: n.bbox.w, y: n.bbox.y, h: n.bbox.h });
      if (n.type === 'Table' && n.pi === PARA && !res.table) res.table = n.bbox;
      for (const c of n.children || []) walk(c);
    };
    walk(JSON.parse(doc.getPageRenderTree(p)));
  }
  res.labels.sort((a, b) => a.x - b.x);
  return res;
}

test('글자처럼 표만 든 문단: 표 앞·뒤 부호 표지가 한/글 차례·칸으로 한 줄에, 표는 앞 표지 폭만큼 밀림', () => {
  const doc = new mod.HwpDocument(new Uint8Array(fs.readFileSync(FILE)));
  const off = collect(doc, false), on = collect(doc, true);
  assert.deepEqual(off.labels, [], '보기 끔: 표지 없음');
  const expect = [['[쪽 번호 위치]', 14], ['[메모 시작]', 11], ['[메모 끝]', 9], ['[책갈피]', 8], ['[표]', 4], ['[책갈피]', 8]];
  assert.deepEqual(on.labels.map((l) => l.text), expect.map((e) => e[0]), '표지 차례 = 한/글');
  const unit = on.labels[4].w / 4;   // 한 칸(렌더 나무 JSON 에 글자 크기가 없어 [표] 4칸으로 잰다)
  on.labels.forEach((l, i) => assert.ok(Math.abs(l.w / unit - expect[i][1]) < 0.05, `${l.text} 칸 ${(l.w / unit).toFixed(2)} ≠ ${expect[i][1]}`));
  const TOL = 0.2;   // JSON 좌표 0.1px 반올림
  const before = on.labels.slice(0, 4).reduce((s, l) => s + l.w, 0);
  assert.ok(Math.abs(on.table.x - off.table.x - before) < TOL, `표 밀림 ${(on.table.x - off.table.x).toFixed(2)} = 앞 표지 폭 ${before.toFixed(2)}`);
  for (let i = 1; i < on.labels.length; i++) {
    if (i === 4) { assert.ok(on.labels[4].x >= on.table.x + on.table.w - 0.05, '[표] 는 표 뒤'); continue; }
    assert.ok(Math.abs(on.labels[i].x - (on.labels[i - 1].x + on.labels[i - 1].w)) < TOL, `${on.labels[i].text} 는 앞 표지 바로 뒤`);
  }
  // 2026-12-27: 표지의 상자는 표의 것(옛 길)이거나 표가 앉은 줄의 것(표 줄 기록으로 그리는 길 — 바깥 위·아래 여백 283HU 까지)이다. 어느 쪽이든 표를 세로로 품어야 한 줄이다.
  assert.ok(on.labels.every((l) => l.y <= on.table.y + 0.05 && l.y + l.h >= on.table.y + on.table.h - 0.05 && l.h <= on.table.h + 8), '모두 표 줄');
  assert.ok(Math.abs(on.table.y - off.table.y) < 0.01 && Math.abs(on.table.w - off.table.w) < 0.01, '표 세로 자리·폭은 보기와 무관');
});
