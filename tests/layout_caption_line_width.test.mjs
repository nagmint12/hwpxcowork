// node --test tests/layout_caption_line_width.test.mjs — 캡션 글줄 폭 = 캡션 틀 폭을 4 HWPUNIT 배수로 내린 값(2026-12-04).
// 기준 = 한/글 2022(12.0.0.3146)가 저장한 시험지 probe_objects_anchorcap_saved.hwpx: 옆 캡션 width·lastWidth 8503, 캡션 줄 horzsize 8500.
// 저장 줄을 그대로 둔 문서와 캡션 저장 줄을 지운 사본(엔진이 직접 짓는 경우 — 새로 만든 캡션과 같음) 둘 다 8500 이어야 하고,
// 내보낸 lastWidth 는 틀 폭 8503 그대로여야 한다(한/글도 그렇게 적는다). 엔진: rhwp Caption::line_width_hu. RHWP_PKG=<pkg> 로 후보를 본다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const root = path.resolve(here, '..');
const pkgDir = process.env.RHWP_PKG ? path.resolve(process.env.RHWP_PKG) : path.join(root, 'vendor', 'rhwp', 'pkg');
const JSZip = createRequire(import.meta.url)('jszip');

globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) });
(globalThis.__rhwpEngineReady ??= new Set()).add(pkgDir);

const FIXTURE = path.join(root, 'tests/fixtures/layout/probe_objects_anchorcap_saved.hwpx');
const LINE_HU = 8500;   // 한/글 저장 줄 horzsize
const FRAME_HU = 8503;  // 캡션 width·lastWidth
// 렌더 트리 상자는 0.1px 로 반올림해 싣는다 — 8500 HU = 113.33px → 113.3, 8503 HU = 113.37px → 113.4 로 갈린다
const px1 = (hu) => Math.round(hu / 75 * 10) / 10;

async function stripCaptionLines(bytes) {
  const zip = await JSZip.loadAsync(bytes);
  let removed = 0;
  for (const name of Object.keys(zip.files).filter((n) => /^Contents\/section\d+\.xml$/.test(n))) {
    const xml = (await zip.file(name).async('string')).replace(/<hp:caption\b[\s\S]*?<\/hp:caption>/g,
      (cap) => cap.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, () => { removed++; return ''; }));
    zip.file(name, xml);
  }
  return { bytes: Buffer.from(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })), removed };
}

/** 쪽마다 옆 캡션 글줄(폭이 캡션 틀 폭 근처인 TextLine) 폭(px, 0.1 단위) */
function sideCaptionLineWidths(doc) {
  const out = [];
  for (let p = 0; p < doc.pageCount(); p++) {
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.type === 'TextLine' && n.bbox && Math.abs(n.bbox.w * 75 - FRAME_HU) < 20) out.push(n.bbox.w);
      for (const c of n.children || []) walk(c);
    };
    const tree = JSON.parse(doc.getPageRenderTree(p));
    walk(tree.root ?? tree);
  }
  return out;
}

test('한/글 저장 줄 그대로: 옆 캡션 글줄 폭 = 저장 horzsize 8500', () => {
  const widths = sideCaptionLineWidths(new mod.HwpDocument(new Uint8Array(fs.readFileSync(FIXTURE))));
  assert.ok(widths.length >= 8, `옆 캡션 글줄 수 ${widths.length}`);
  assert.deepEqual([...new Set(widths)], [px1(LINE_HU)]);
});

test('캡션 저장 줄을 지운 사본(엔진이 짓는 줄): 글줄 폭도 8500(틀 8503 을 4 HU 배수로 내림), 내보낸 lastWidth 는 8503', async () => {
  const { bytes, removed } = await stripCaptionLines(fs.readFileSync(FIXTURE));
  assert.ok(removed >= 8, `지운 캡션 줄 묶음 ${removed}`);
  const doc = new mod.HwpDocument(new Uint8Array(bytes));
  const widths = sideCaptionLineWidths(doc);
  assert.ok(widths.length >= 8, `옆 캡션 글줄 수 ${widths.length}`);
  assert.deepEqual([...new Set(widths)], [px1(LINE_HU)], `종전 엔진은 ${px1(FRAME_HU)}px(틀 폭 8503 그대로)`);
  const saved = await JSZip.loadAsync(Buffer.from(doc.exportHwpx()));
  const xml = await saved.file('Contents/section0.xml').async('string');
  const side = [...xml.matchAll(/<hp:caption\b[^>]*side="(?:LEFT|RIGHT)"[^>]*>/g)].map((m) => m[0]);
  assert.ok(side.length >= 6, `옆 캡션 ${side.length}개(시험지에는 6개)`);
  for (const tag of side) {
    assert.match(tag, /\bwidth="8503"/);
    assert.match(tag, /\blastWidth="8503"/, `lastWidth 는 틀 폭 그대로: ${tag}`);
  }
});
