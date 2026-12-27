// 구역을 부분만 다시 읽어도 옛 구역 글이 힙에 남지 않는다(2026-12-27 — 태그 이름·속성 값 조각이 그 판의 구역 글 전체를 붙잡아 저장 뒤에도 1.6GB, engine/xmlscan.js detach)
// 목적: 저장 뒤 서버 메모리가 1.6GB 남던 결함이 되살아나지 않게 지킨다
// 추가: Claude 세션 70f9b939
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import v8 from 'node:v8';
import vm from 'node:vm';
import { HwpxDoc } from '../engine/doc.js';
import { fixture } from './helpers/server.mjs';

v8.setFlagsFromString('--expose_gc'); const gc = vm.runInNewContext('gc');
const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed / 1048576; };

test('문단을 하나씩 변경 추적으로 고쳐도(메모·필드 문단 포함) 힙이 구역 글 × 고친 수로 늘지 않는다', { timeout: 60000 }, async () => {
  const d = await HwpxDoc.load(fs.readFileSync(fixture('toc_source.hwpx'))); const s = d.sections[0];
  const p = s.bodyParas.find((x) => x.body > 0 && !x.children.length && !x.anchors.length && x.chars.length > 5); const at = p.body + 1; const one = s.xml.slice(p.start, p.end);
  s.load(s.xml.slice(0, p.end) + one.repeat(900) + s.xml.slice(p.end));
  d.addMemos(Array.from({ length: 150 }, (_, i) => ({ ref: `s0/p${at + 4 * i}`, start: 1, end: 3, author: '메', text: '의견', date: new Date(0) })));
  const size = s.xml.length / 1048576; const n = 300; const before = heap();
  for (let i = 0; i < n; i++) { const ref = `s0/p${at + 2 * i}`; d.mergeParagraphText(ref, `${d.text(ref, 'final')}끝`, { author: '나', date: new Date(0) }); }
  const grown = heap() - before;
  assert.ok(size * n > 100, `시험 크기 ${size.toFixed(2)}MB × ${n}`);
  assert.ok(grown < 40, `힙이 ${Math.round(grown)}MB 늘었다(구역 글 ${size.toFixed(2)}MB, 고침 ${n}번)`);
});
