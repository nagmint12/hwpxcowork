// 저장은 조판(쪽 나눔·줄 나눔)을 기다리지 않는다(2026-12-27) — 기다리지 않고 만든 파일이 조판을 끝낸 뒤 만든 파일과 같아야 한다.
// 목적: 1,002쪽 문서 앞쪽에 글을 치면 저장이 뒤 1,000쪽의 쪽 나눔(약 5초)을, 전체 선택 서식 뒤에는 전체 조판(약 12초)을 기다리던 것을 없앴다.
//   저장에 필요한 것은 글과 서식뿐이다 — 기다리지 않은 파일이 글·서식을 빠뜨리거나 옛 줄 정보를 실으면 공유 문서·한/글에서 편집기와 달라진다.
//  1) 글·Enter 뒤(쪽 나눔만 남음): 저장해도 쪽 나눔은 남아 있고, 끝낸 뒤 저장한 파일과 서버가 읽는 내용(본문·칸 글·서식·개체 — server/live.js
//     sameBodyTexts)이 같고 줄의 세로 자리를 뺀 구역 XML 이 같다(세로 자리는 한/글도 엔진도 읽지 않는다)
//  2) 전체 범위 서식 뒤(화면 뒤쪽 문단은 서식도 아직 원문에 없다): 저장이 서식을 모든 문단에 적는다(남은 것 없음) · 쪽 나눔은 남는다 · 끝낸 뒤 파일과 같다
//  3) 줄을 다시 나눠야 하는 서식(글자 크기·줄 간격)을 한/글이 저장한 문서(줄 정보가 든 파일)에 주면, 아직 다시 나누지 않은 문단의 옛 줄을 파일에 적지 않는다 —
//     한/글 2022 는 파일에 줄이 있으면 그 줄 나눔·줄 높이를 그대로 쓴다(실측: 옛 줄을 적은 파일 16쪽 ↔ 뺀 파일 26쪽). 끝낸 뒤 파일과 바이트까지 같다
//  4) 문단 하나의 서식(쪽 나눔을 통째로 미룸) 뒤에도 쪽 나눔은 남고 끝낸 뒤 파일과 같다
// 엔진은 RHWP_PKG(기본 vendor/rhwp/pkg).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { HwpDocument } from './helpers/rhwp.mjs';
import { root } from './helpers/server.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { sameBodyTexts } from '../server/live.js';

const DOCS = fs.readdirSync(path.join(root, 'benchmarks/typing-latency')).filter((f) => /^(03|07|08)_.*\.hwpx$/.test(f)).map((f) => path.join(root, 'benchmarks/typing-latency', f));
const HANGUL = path.join(root, 'tests/fixtures/save_no_layout_hangul_15p.hwpx');   // 한/글 2022 가 저장한 15쪽(문단 131개 모두 줄 정보가 있다, 지어낸 글)
const open = (file) => { const d = new HwpDocument(new Uint8Array(fs.readFileSync(file))); d.setTypesetTailDeferral(true); return d; };
const settle = (d) => { while (d.typesetTailPending()) d.stepTypesetTail(8); };
const firstLong = (d) => { const n = d.getParagraphCount(0); for (let p = 0; p < n; p++) if (d.getParagraphLength(0, p) > 20) return p; return 0; };
const save = (d) => { const s = d.beginHwpxSave(); if (!s) return Buffer.from(d.exportHwpxUncompressed()); while (!s.step(16)); const b = s.finish(); s.free(); return Buffer.from(b); };
const warm = (d) => { const p = firstLong(d); d.insertText(0, p, 0, '가'); settle(d); d.deleteText(0, p, 0, 1); settle(d); return p; };   // 첫 편집(체크포인트)을 미리
const sections = async (bytes) => { const z = await JSZip.loadAsync(bytes); const o = {}; for (const f of z.file(/^Contents\/(header|section\d+)\.xml$/)) o[f.name] = await f.async('string'); return o; };
const noSeat = (s) => s.replace(/ vertpos="-?\d+"/g, '');
const lineParas = (xml) => (xml.match(/<hp:linesegarray>/g) || []).length;
async function same(now, full, label) {
  const A = await HwpxDoc.load(now); const B = await HwpxDoc.load(full);
  assert.equal(sameBodyTexts(A, B), true, `${label}: 서버가 읽는 내용`);
  const X = await sections(now); const Y = await sections(full);
  assert.equal(X['Contents/header.xml'], Y['Contents/header.xml'], `${label}: 머리 XML`);
  for (const k of Object.keys(Y).filter((x) => x.includes('section'))) {
    assert.equal(lineParas(X[k] ?? ''), lineParas(Y[k]), `${label}: ${k} 줄 정보가 든 문단 수`);
    assert.ok(noSeat(X[k] ?? '') === noSeat(Y[k]), `${label}: ${k}(줄 세로 자리 빼고)`);
  }
  return { X, Y };
}

test('문서가 있다', () => { assert.ok(DOCS.length >= 2, 'benchmarks/typing-latency 의 시험지'); assert.ok(fs.existsSync(HANGUL), '한/글이 저장한 15쪽 문서'); });

for (const file of [...DOCS, HANGUL]) {
  const name = path.basename(file);
  for (const edit of ['긴 글', 'Enter']) {
    test(`글 편집 뒤: 저장은 쪽 나눔을 끝내지 않고, 끝낸 뒤 파일과 같다 — ${name} · ${edit}`, { timeout: 120000 }, async () => {
      const d = open(file);
      try {
        const p = warm(d);
        if (edit === '긴 글') d.insertText(0, p, 2, '한 줄이 넘어가도록 넣는 시험 글입니다. '.repeat(6)); else d.splitParagraph(0, p, 3);
        const pending = d.typesetTailPending();
        const now = save(d);
        assert.equal(d.typesetTailPending(), pending, '저장은 남은 쪽 나눔을 끝내지 않는다');
        settle(d);
        await same(now, save(d), `${name} ${edit}`);
      } finally { d.free(); }
    });
  }
  test(`전체 범위 문단 서식 뒤: 저장이 서식을 모든 문단에 적고 쪽 나눔은 남는다 — ${name}`, { timeout: 120000 }, async () => {
    const d = open(file);
    try {
      warm(d);
      // 편집기가 전체 선택 뒤 문단 서식·스타일을 줄 때와 같은 꼴: 첫 문단 0 ~ 끝 문단 0, 문단 서식(paragraph=true)
      const last = d.getParagraphCount(0) - 1;
      d.applyBodyRangeFormat(0, 0, 0, 0, last, 0, '{"alignment":"center"}', 0, true).free?.();
      const deferred = d.bodyRangeSourcePending(); const pending = d.typesetTailPending();
      const now = save(d);
      assert.equal(d.bodyRangeSourcePending(), false, '원문에 남은 서식 없음');
      if (deferred) assert.equal(d.typesetTailPending(), pending, '저장은 남은 쪽 나눔을 끝내지 않는다');
      settle(d);
      await same(now, save(d), `${name} 전체 문단 서식`);
      const A = await HwpxDoc.load(now); const xml = A.sections[0].xml; const head = A.header.xml;
      // 가운데 정렬인 문단 모양만 쓰였는가 — 본문 문단의 paraPrIDRef 가 가리키는 정의의 정렬
      const centered = new Set([...head.matchAll(/<hh:paraPr id="(\d+)"[\s\S]*?<hh:align horizontal="(\w+)"/g)].filter((m) => m[2] === 'CENTER').map((m) => m[1]));
      const used = A.sections[0].bodyParas.map((q) => /paraPrIDRef="(\d+)"/.exec(xml.slice(q.start, q.start + 300))?.[1]);
      assert.ok(used.length > 5 && used.every((id) => centered.has(id)), `모든 본문 문단이 가운데 정렬이어야 한다(${used.filter((id) => centered.has(id)).length}/${used.length})`);
    } finally { d.free(); }
  });
}

// 줄을 다시 나눠야 하는 서식: 아직 다시 나누지 않은 문단의 옛 줄(옛 글자 크기·줄 간격으로 나눈 것)을 파일에 싣지 않는다
for (const [label, apply] of [
  ['글자 크기 10 → 14pt', (d, last) => { let len = d.getParagraphLength(0, last); try { d.applyBodyRangeFormat(0, 0, 0, 0, last, len, '{"fontSize":1400}', 0).free?.(); } catch { len = d.getTextRange(0, last, 0, len).length; d.applyBodyRangeFormat(0, 0, 0, 0, last, len, '{"fontSize":1400}', 0).free?.(); } }],
  ['줄 간격 200%', (d, last) => d.applyBodyRangeFormat(0, 0, 0, 0, last, 0, '{"lineSpacing":200,"lineSpacingType":"Percent"}', 0, true).free?.()],
]) {
  test(`한/글이 저장한 문서에 전체 ${label}: 다시 나누지 않은 문단의 옛 줄을 적지 않는다`, { timeout: 120000 }, async () => {
    const d = open(HANGUL);
    try {
      warm(d);
      const before = lineParas((await sections(save(d)))['Contents/section0.xml']);
      assert.ok(before > 100, `손대지 않은 문단의 줄 정보는 그대로 적힌다(${before})`);
      apply(d, d.getParagraphCount(0) - 1);
      assert.equal(d.bodyRangeSourcePending(), true, '화면 뒤쪽 문단의 서식은 아직 원문에 없다(문서가 충분히 길다)');
      const now = save(d);
      assert.equal(d.bodyRangeSourcePending(), false, '원문에 남은 서식 없음');
      assert.equal(d.typesetTailPending(), true, '저장은 남은 조판을 끝내지 않는다');
      settle(d);
      const full = save(d);
      const { X } = await same(now, full, label);
      assert.ok(lineParas(X['Contents/section0.xml']) <= 2, `옛 줄이 남지 않는다(${lineParas(X['Contents/section0.xml'])}문단)`);
      assert.ok(now.equals(full), '조판을 끝낸 뒤 저장한 파일과 바이트까지 같다');
    } finally { d.free(); }
  });
}

test('문단 하나의 서식(쪽 나눔을 통째로 미룸) 뒤: 저장은 쪽 나눔을 끝내지 않고, 끝낸 뒤 파일과 같다', { timeout: 120000 }, async () => {
  const big = DOCS.find((f) => /^08_/.test(path.basename(f)));
  for (const [label, edit] of [['문단 정렬', (d, p) => d.applyParaFormat(0, p, '{"alignment":"center"}')], ['글자 굵게', (d, p) => d.applyCharFormat(0, p, 0, 5, '{"bold":true}')]]) {
    const d = open(big);
    try {
      const p = warm(d);
      edit(d, p);
      const pending = d.typesetTailPending();
      const now = save(d);
      assert.equal(d.typesetTailPending(), pending, `${label}: 저장은 남은 쪽 나눔을 끝내지 않는다`);
      settle(d);
      await same(now, save(d), label);
    } finally { d.free(); }
  }
});
