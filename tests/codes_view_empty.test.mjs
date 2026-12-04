// node --test tests/codes_view_empty.test.mjs — 부호만 든 문단·저장 줄 없는 문단의 조판 부호 표지(편집기 엔진 rhwp WASM, RHWP_PKG 또는 vendor/rhwp/pkg).
//  기준: 한/글 2022 실측 2026-12-02(artifacts/codes-audit-20261202/3-hangul-reference.md, 원자료 hangul/run2/measure.json·positions.txt·linesegs_codeonly.txt).
//   - 부호만 든 문단은 그 문단 글자 모양의 빈 줄 하나이고, 보기를 켜면 표지가 그 줄 맨 앞(칸 1)부터 글 흐름 차례로 놓인다.
//     자리차지 표·그림만 든 문단도 같다(저장 줄 horzsize 0) — `[표]` 4칸, `[그림]` 6칸, `[사각형]` 8칸, `[선]` 4칸.
//   - 표지 칸: 한글 2칸, `[ ] ( )`·공백 1칸 → 폭 = 칸 × em/2. 줄 나눔·줄 자리는 보기 켬/끔이 같다(저장 lineseg 같음).
//   - 누름틀만 든 문단: `[누름틀 시작]`(13칸) 안내문 `[누름틀 끝]`(11칸) 차례(칸 1 → 14 → 25 → 36).
//   - 쪽 번호(자동 번호)만 든 문단: 번호 1칸 뒤에 `[쪽 번호]` 9칸(칸 1 → 2 → 11), 지우기 창 이름 '번호 넣기'.
//   - 글자처럼 그림: 개체 칸 뒤에 `[그림]` 6칸(칸 8 → 14) — 저장 줄이 없는 문서(서버가 쓴 문서)도 같아야 한다.
// 시험 문서: tests/fixtures/codes_hangul_codeonly.hwpx = 한/글이 다시 저장한 부호만 든 문단 시험지(codes-audit-20261202/hangul/run2/codeonly_off.hwpx,
//  글은 지어낸 것), codes_hangul_all.hwpx(저장 줄을 지운 사본은 시험 안에서 만든다), testdata/매크로테스트용_저장.hwpx(글머리표 문단의 자리차지 표).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }
const JSZip = createRequire(path.join(root, 'package.json'))('jszip');

const CODEONLY = path.join(root, 'tests', 'fixtures', 'codes_hangul_codeonly.hwpx');
const ALL = path.join(root, 'tests', 'fixtures', 'codes_hangul_all.hwpx');
const MACRO = path.join(root, 'testdata', '매크로테스트용_저장.hwpx');
const open = (bytes) => new mod.HwpDocument(bytes instanceof Uint8Array ? bytes : new Uint8Array(fs.readFileSync(bytes)));
async function stripped(file) {
  const z = await JSZip.loadAsync(fs.readFileSync(file));
  for (const name of Object.keys(z.files)) {
    if (!/^Contents\/section\d+\.xml$/.test(name)) continue;
    const x = await z.file(name).async('string');
    z.file(name, x.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '').replace(/<hp:linesegarray\/>/g, ''));
  }
  return new Uint8Array(await z.generateAsync({ type: 'uint8array' }));
}
const SKIP = typeof open(ALL).getCodeDeleteTarget !== 'function' && '엔진에 조판 부호 API 가 없습니다';

const em = 10 * 96 / 72;   // 시험지 글자 모양 10pt
const cellW = (n) => n * em / 2;   // 한/글 칸 n 개의 폭
const hu = (v) => v * 96 / 7200;
const near = (a, b, eps = 0.3) => Math.abs(a - b) <= eps;
const isLabel = (t) => typeof t === 'string' && /^\[[^\]]+\]$/.test(t);

/** 모든 쪽의 본문 줄(문단 pi) — { page, y, h, runs } · 줄 밖(단 노드) 표지도 */
function linesOf(doc, pi) {
  const out = [];
  for (let p = 0; p < doc.pageCount(); p++) {
    const tree = JSON.parse(doc.getPageRenderTree(p));
    (function walk(n, inCell) {
      const cell = inCell || ['Cell', 'TextBox', 'Header', 'Footer', 'FootnoteArea'].includes(n.type);
      if (!cell && n.type === 'TextLine' && n.pi === pi) out.push({ page: p, y: n.bbox.y, h: n.bbox.h, x: n.bbox.x, runs: (n.children ?? []).filter((c) => c.type === 'TextRun') });
      for (const c of n.children ?? []) walk(c, cell);
    })(tree, false);
  }
  return out;
}
const labelsOf = (line) => line.runs.filter((r) => isLabel(r.text)).sort((a, b) => a.bbox.x - b.bbox.x);

test('부호만 든 문단: 빈 줄 맨 앞에 그 문단의 표지가 차례대로 — 자리차지 표·그림, 사각형·선, 새 번호·메모(대조군)', { skip: SKIP }, () => {
  const doc = open(CODEONLY);
  doc.setShowControlCodes(true);
  const startX = linesOf(doc, 24)[0].runs[0].bbox.x;   // 같은 문단 모양의 글 줄 머리('C00 …')
  // [문단, 표지(칸 수), 앞 문단, 한/글 저장 vpos(앞, 이 문단)]
  const cases = [
    [25, [['[표]', 4]], 24, 42364, 43964],
    [31, [['[그림]', 6]], 30, 53194, 54794],
    [49, [['[사각형]', 8]], 48, 19200, 20800],
    [53, [['[선]', 4]], 52, 25600, 27200],
    [35, [['[새 쪽 번호]', 12]], 34, 59594, 61194],
    [61, [['[메모 시작]', 11], ['[메모 끝]', 9]], 60, 1600, 3200],
  ];
  for (const [pi, want, prev, vPrev, vHere] of cases) {
    const lines = linesOf(doc, pi);
    assert.equal(lines.length, 1, `p${pi}: 줄 하나(${lines.length})`);
    const [line] = lines;
    const labels = labelsOf(line);
    assert.deepEqual(labels.map((l) => l.text), want.map((w) => w[0]), `p${pi} 표지`);
    let x = startX;
    for (const [i, l] of labels.entries()) {
      assert.ok(near(l.bbox.x, x), `p${pi} ${l.text} x=${l.bbox.x} (기대 ${x} — 줄 맨 앞부터 차례)`);
      assert.ok(near(l.bbox.w, cellW(want[i][1])), `p${pi} ${l.text} 폭 ${l.bbox.w} = ${want[i][1]}칸`);
      assert.ok(near(l.bbox.y, line.y), `p${pi} ${l.text} 는 그 줄에`);
      x += l.bbox.w;
    }
    // 줄 자리: 앞 문단 줄 + 한/글 저장 vpos 차(같은 쪽)
    const p = linesOf(doc, prev)[0];
    if (p.page === line.page) assert.ok(near(line.y, p.y + hu(vHere - vPrev), 0.6), `p${pi} 줄 y ${line.y} = p${prev} ${p.y} + ${hu(vHere - vPrev)}`);
  }
});

test('누름틀만 든 문단: [누름틀 시작] 안내문 [누름틀 끝] 차례(한/글 칸 1 → 14 → 25)', { skip: SKIP }, () => {
  const doc = open(CODEONLY);
  doc.setShowControlCodes(true);
  const [line] = linesOf(doc, 39);
  const begin = line.runs.find((r) => r.text === '[누름틀 시작]');
  const end = line.runs.find((r) => r.text === '[누름틀 끝]');
  const guide = line.runs.find((r) => r.text && !isLabel(r.text));
  assert.ok(begin && end && guide, '시작·안내문·끝');
  assert.ok(near(begin.bbox.w, cellW(13)) && near(end.bbox.w, cellW(11)));
  assert.ok(near(guide.bbox.x, begin.bbox.x + begin.bbox.w), `안내문은 [누름틀 시작] 바로 뒤(${guide.bbox.x})`);
  assert.ok(near(end.bbox.x, guide.bbox.x + guide.bbox.w), `[누름틀 끝]은 안내문 바로 뒤(${end.bbox.x}, 안내문 끝 ${guide.bbox.x + guide.bbox.w})`);
  // 문단 끝 표시(↵ — 빈 끝 조각)는 [누름틀 끝] 뒤(한/글 문단 나눔 칸 36)
  const tails = line.runs.filter((r) => r.text === '' && r.bbox.x > end.bbox.x);
  assert.ok(tails.some((r) => near(r.bbox.x, end.bbox.x + end.bbox.w)), '문단 끝 조각은 [누름틀 끝] 뒤');
});

test('쪽 번호만 든 문단: 번호 뒤 [쪽 번호](9칸), 지우기 창은 번호 넣기', { skip: SKIP }, () => {
  const doc = open(CODEONLY);
  doc.setShowControlCodes(true);
  const [line] = linesOf(doc, 41);
  const label = line.runs.find((r) => r.text === '[쪽 번호]');
  assert.ok(label, '[쪽 번호] 표지');
  assert.ok(near(label.bbox.w, cellW(9)));
  const num = line.runs.find((r) => r.text && !isLabel(r.text));
  assert.ok(num && near(label.bbox.x, num.bbox.x + num.bbox.w), `표지는 번호 바로 뒤(${label.bbox.x}, 번호 끝 ${num && num.bbox.x + num.bbox.w})`);
  const t = JSON.parse(doc.getCodeDeleteTarget(JSON.stringify({ sec: 0, para: 41, charOffset: 1, direction: 'backward', codes: true })));
  assert.equal(t.found, true); assert.equal(t.label, '번호 넣기');
});

test('보기 켬/끔: 줄 수·줄 y 같고 끔에는 표지 없음 — 부호만 든 시험지 전체', { skip: SKIP }, () => {
  const doc = open(CODEONLY);
  const n = doc.getParagraphCount(0);
  const snap = () => Array.from({ length: n }, (_, pi) => linesOf(doc, pi));
  doc.setShowControlCodes(false);
  const off = snap();
  doc.setShowControlCodes(true);
  const on = snap();
  for (let pi = 0; pi < n; pi++) {
    assert.ok(!off[pi].some((l) => l.runs.some((r) => isLabel(r.text))), `p${pi} 보기 끔에 표지 없음`);
    if (off[pi].length) assert.deepEqual(on[pi].map((l) => `${l.page}:${l.y.toFixed(2)}`), off[pi].map((l) => `${l.page}:${l.y.toFixed(2)}`), `p${pi} 줄 y 같음`);
  }
});

test('저장 줄 없는 문서: 글자처럼 그림 뒤 [그림], 뒤 글은 표지 폭만큼(0.9.0 병합 뒤 빠졌던 것)', { skip: SKIP }, async () => {
  const doc = open(await stripped(ALL));
  doc.setShowControlCodes(false);
  const daOff = linesOf(doc, 5)[0].runs.find((r) => r.text === '다라');
  doc.setShowControlCodes(true);
  const [line] = linesOf(doc, 5);
  const ga = line.runs.find((r) => r.text === '가나');
  const lb = line.runs.find((r) => r.text === '[그림]');
  const da = line.runs.find((r) => r.text === '다라');
  assert.ok(lb, '[그림] 표지');
  assert.ok(near(lb.bbox.w, cellW(6)));
  assert.ok(lb.bbox.x > ga.bbox.x + ga.bbox.w + 1, '표지는 그림 뒤');
  assert.ok(near(lb.bbox.x, daOff.bbox.x), `표지는 그림 바로 뒤(보기 끔의 다 자리 ${daOff.bbox.x})`);
  assert.ok(near(da.bbox.x, lb.bbox.x + lb.bbox.w), '다라는 표지 뒤');
  // 글자처럼 표(가나[표][표]다라)도 표 칸 뒤에 [표](+4칸), 다라는 그 뒤
  doc.setShowControlCodes(false);
  const daTblOff = linesOf(doc, 4)[0].runs.find((r) => r.text === '다라');
  doc.setShowControlCodes(true);
  const tl = linesOf(doc, 4)[0];
  const tlb = tl.runs.find((r) => r.text === '[표]');
  assert.ok(tlb, '글자처럼 표 [표] 표지');
  assert.ok(near(tlb.bbox.w, cellW(4)) && near(tlb.bbox.x, daTblOff.bbox.x), `[표] 는 표 칸 바로 뒤(${tlb.bbox.x}, 보기 끔 다 ${daTblOff.bbox.x})`);
  assert.ok(near(tl.runs.find((r) => r.text === '다라').bbox.x, tlb.bbox.x + tlb.bbox.w), '다라는 [표] 뒤');
  // 부호만 든 시험지도 저장 줄 없이: 글자처럼 그림만 든 문단의 [그림], 자리차지 표만 든 문단의 [표]
  const only = open(await stripped(CODEONLY));
  only.setShowControlCodes(true);
  assert.ok(linesOf(only, 29).some((l) => l.runs.some((r) => r.text === '[그림]')), 'p29 [그림]');
  assert.ok(linesOf(only, 25).some((l) => l.runs.some((r) => r.text === '[표]')), 'p25 [표]');
});

test('글머리표 문단의 자리차지 표: 앵커 줄에 [표] 하나(글머리표 뒤) · 같은 문단의 메모 표지도', { skip: SKIP }, () => {
  const doc = open(MACRO);
  doc.setShowControlCodes(true);
  for (const pi of [5, 11, 19, 24]) {
    const lines = linesOf(doc, pi);
    const withLabel = lines.filter((l) => l.runs.some((r) => isLabel(r.text)));
    assert.equal(withLabel.length, 1, `p${pi}: 표지 줄 하나(${withLabel.length})`);
    const line = withLabel[0];
    const labels = labelsOf(line);
    assert.deepEqual(labels.map((l) => l.text), pi === 24 ? ['[표]', '[메모 시작]', '[메모 끝]'] : ['[표]'], `p${pi} 표지`);
    const bullet = line.runs.find((r) => r.text && !isLabel(r.text));
    assert.ok(bullet, `p${pi} 글머리표 그대로`);
    assert.ok(labels[0].bbox.x >= bullet.bbox.x + bullet.bbox.w - 0.3, `p${pi} 표지는 글머리표 뒤`);
    for (let i = 1; i < labels.length; i++) assert.ok(near(labels[i].bbox.x, labels[i - 1].bbox.x + labels[i - 1].bbox.w), `p${pi} 표지 차례`);
  }
  // 보기 끔: 앵커 줄의 줄 y·글머리표 자리 그대로
  const off = open(MACRO);
  off.setShowControlCodes(false);
  for (const pi of [5, 11, 19, 24]) {
    const a = linesOf(off, pi); const b = linesOf(doc, pi);
    assert.deepEqual(b.map((l) => l.y.toFixed(2)), a.map((l) => l.y.toFixed(2)), `p${pi} 줄 y`);
    const bulletOff = a.flatMap((l) => l.runs).find((r) => r.text && !isLabel(r.text));
    const bulletOn = b.flatMap((l) => l.runs).find((r) => r.text && !isLabel(r.text));
    if (bulletOff) assert.ok(near(bulletOn.bbox.x, bulletOff.bbox.x), `p${pi} 글머리표 x`);
  }
});
