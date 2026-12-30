// 선택 자리(첫 줄)를 알릴 때 범위 전체의 사각형을 구하지 않는다(2026-12-23 — 1,002쪽 문서에서 모두 선택하면 5~8초 멈추던 것),
// 그리고 표로 끝나는 문서에서 모두 선택한 범위에 본문 범위 서식이 걸린다('본문 서식 범위가 현재 문서와 다릅니다'로 실패하던 것).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// [2026-12-30] 플러그인이 캐럿 자리 ↔ 글자 번호를 편집기의 engine/caret-offset.ts 로 바꾼다 — 받침도 그 파일을 그대로 싣는다(흉내 내지 않는다)
const plainJs = (file) => stripTypeScriptTypes(fs.readFileSync(path.join(root, file), 'utf8'), { mode: 'transform' })
  .replace(/^import[\s\S]*?from ['"][^'"]+['"];?\s*$/gm, '').replace(/^export /gm, '');
const { Geometry } = vm.runInNewContext(`${plainJs('vendor/rhwp/rhwp-studio/src/engine/caret-offset.ts')}\n${plainJs('studio/plugin/geometry.ts')}\n; ({ Geometry });`, { virtualScrollOf() { return null; } });
const pkg = path.resolve(process.env.RHWP_PKG || path.join(root, 'vendor/rhwp/pkg'));
const engine = await import(pathToFileURL(path.join(pkg, 'rhwp.js')).href);
globalThis.measureTextWidth ??= () => 0;
await engine.default({ module_or_path: fs.readFileSync(path.join(pkg, 'rhwp_bg.wasm')) });
const plain = (v) => JSON.parse(JSON.stringify(v ?? null));

/** 문서 → 편집기가 쓰는 꼴의 wasm(사각형을 구한 마지막 문단을 적어 둔다) */
function open(name) {
  const doc = new engine.HwpDocument(new Uint8Array(fs.readFileSync(path.join(root, 'tests/fixtures', name))));
  const asked = [];
  const wasm = { getParagraphCount: (s) => doc.getParagraphCount(s), getParagraphLength: (s, p) => doc.getParagraphLength(s, p),
    getLogicalLength: (s, p) => doc.getLogicalLength(s, p), logicalToTextOffset: (s, p, o) => doc.logicalToTextOffset(s, p, o), textToLogicalOffset: (s, p, o) => doc.textToLogicalOffset(s, p, o),
    getSelectionRects: (s, a, ao, b, bo) => { asked.push(b - a); return JSON.parse(doc.getSelectionRects(s, a, ao, b, bo)); } };
  return { doc, asked, geo: new Geometry(() => ({ wasm })) };
}

for (const name of ['codes_hangul_fields.hwpx', 'code_label_style1.hwpx', 'codes_hangul_codeonly.hwpx', 'clipboard_fills.hwpx']) {
  test(`첫 사각형은 범위 전체를 구한 답의 첫째와 같다 — ${name}`, () => {
    const { doc, geo } = open(name); let compared = 0;
    for (let sec = 0; sec < doc.getSectionCount(); sec++) {
      const last = doc.getParagraphCount(sec) - 1, end = { sec, para: last, offset: doc.getParagraphLength(sec, last) };   // 플러그인의 offset 은 글자 번호
      for (let para = 0; para <= last; para++) for (const offset of new Set([0, doc.getParagraphLength(sec, para)])) {
        const start = { sec, para, offset }; if (para === last && offset >= end.offset) continue;
        assert.deepEqual(plain(geo.firstRangeRect(start, end)), plain(geo.rangeRects(start, end)[0]), `s${sec}/p${para}+${offset}`); compared++;
      }
    }
    assert.ok(compared > 5); doc.free();
  });
}

test('긴 범위에서도 앞쪽 몇 문단만 묻는다', () => {
  const { doc, asked, geo } = open('codes_hangul_fields.hwpx'); const last = doc.getParagraphCount(0) - 1;
  assert.ok(last > 10); assert.ok(geo.firstRangeRect({ sec: 0, para: 0, offset: 0 }, { sec: 0, para: last, offset: 0 }));
  assert.ok(Math.max(...asked) < last, `물은 문단 ${asked}`); doc.free();
});

test('표로 끝나는 본문: 모두 선택한 끝(논리 자리)은 글자 자리로 바꿔야 범위 서식이 걸린다', () => {
  const { doc } = open('chart_hangul.hwpx'); let found = null;
  for (let sec = 0; sec < doc.getSectionCount() && !found; sec++) for (let para = 1; para < doc.getParagraphCount(sec); para++) {
    if (doc.getLogicalLength(sec, para) > doc.getParagraphLength(sec, para)) { found = { sec, para }; break; }
  }
  assert.ok(found, '글자처럼 놓인 개체가 든 문단'); const { sec, para } = found, logical = doc.getLogicalLength(sec, para), text = doc.logicalToTextOffset(sec, para, logical);
  assert.throws(() => doc.applyBodyRangeFormat(sec, 0, 0, sec, para, logical, '{"alignment":"center"}', 0, true), /본문 서식 범위/);
  assert.equal(text, doc.getParagraphLength(sec, para)); assert.ok(!doc.applyBodyRangeFormat(sec, 0, 0, sec, para, text, '{"alignment":"center"}', 0, true).isEmpty()); doc.free();
  // 편집기 명령이 그 바꾸기를 거치는지(2026-12-30 부터 빌드 덧대기가 아니라 편집기 원본)
  assert.match(fs.readFileSync(path.join(root, 'vendor/rhwp/rhwp-studio/src/engine/command.ts'), 'utf8'), /applyBodyRangeFormat\(toTextPosition\(wasm, this\.start\), toTextPosition\(wasm, this\.end\)/);
});
