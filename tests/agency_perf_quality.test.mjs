// [hwpx-cowork] 2026-12-05 기관 서식 성능·품질 개선 회귀 시험:
//   ① cloneContainerSync 격리(원본 변경 없음)
//   ② deriveMacros / cachedMacroFragment / cachedMacroLook 캐시 격리 및 일치
//   ③ tableCreateFragment 예시 3(example-3.hwpx) 지원
//   ④ pictureprints 중복 제거·캐시·단일 디코딩 상관 일치
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import JSZip from 'jszip';
import { HwpxDoc } from '../engine/doc.js';
import { cloneContainerSync, containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { defineRoleStyles } from '../engine/agency/style-from.js';
import { deriveMacros, cachedMacroFragment, cachedMacroLook, tableCreateFragment } from '../server/agency-macros.js';
import { openSkillArchive } from '../server/skill-archive.js';
import { pictureprints, pngFromRgba, similarity } from '../server/mcp2/pictures.js';

const blankBytes = fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url));

test('cloneContainerSync 는 ZIP 재압축 없이 독립 사본을 만든다', () => {
  const doc = new HwpxDoc(containerFromBytesSync(blankBytes));
  const clone = new HwpxDoc(cloneContainerSync(doc));
  clone.sections[0].load(clone.sections[0].xml.replace('</hs:sec>', '<!-- changed --></hs:sec>'));
  assert.doesNotMatch(doc.sections[0].xml, /<!-- changed -->/);
  assert.match(clone.sections[0].xml, /<!-- changed -->/);
});

test('cachedMacroFragment·cachedMacroLook 은 반환값 수정으로 캐시가 오염되지 않는다', async () => {
  let calls = 0;
  const sha = 'test-sha-agency-perf-1';
  const a = await cachedMacroFragment(sha, 'sk:0', async () => { calls++; return { bytes: Buffer.from([1, 2, 3, 4]), insert: 'skeleton' }; });
  a.bytes[0] = 99;
  const b = await cachedMacroFragment(sha, 'sk:0', async () => { calls++; return { bytes: Buffer.from([9, 9, 9, 9]) }; });
  assert.equal(calls, 1);
  assert.deepEqual([...b.bytes], [1, 2, 3, 4]);

  let lCalls = 0;
  const l1 = await cachedMacroLook(sha, 'lk:0', async () => { lCalls++; return { kind: 'grid', cols: 2 }; });
  l1.cols = 99;
  const l2 = await cachedMacroLook(sha, 'lk:0', async () => { lCalls++; return { kind: 'grid', cols: 5 }; });
  assert.equal(lCalls, 1);
  assert.equal(l2.cols, 2);
});

test('tableCreateFragment 는 예시 3(example-3.hwpx)에서도 표 조각을 뽑는다', async () => {
  const doc = new HwpxDoc(containerFromBytesSync(blankBytes));
  doc.insertTableAfter(0, 0, { rows: [['구분', '내용'], ['A', '100'], ['B', '200'], ['C', '300']], headerRows: 1 });
  const tbl = doc.tables()[0];
  const exBytes = Buffer.from(docBytesSync(doc));
  const zip = new JSZip();
  zip.file('skill/SKILL.md', '---\nname: ex3\n---\nbody');
  zip.file('skill/agency/example.hwpx', blankBytes);
  zip.file('skill/agency/example-3.hwpx', exBytes);
  zip.file('skill/agency/manifest.json', JSON.stringify({ tables: [{ name: '셋째예시표', from: tbl.key, example: 3, kind: 'grid', header_rows: 1 }] }));
  const skillBytes = await zip.generateAsync({ type: 'nodebuffer' });
  const derived = await deriveMacros(skillBytes);
  const entry = derived.entries.find(e => e.name === '셋째예시표');
  assert.equal(entry.example, 3);
  const archive = await openSkillArchive(skillBytes, { bounded: true });
  const frag = await tableCreateFragment(archive, entry);
  assert.equal(frag.insert, 'table');
  const fragDoc = new HwpxDoc(containerFromBytesSync(frag.bytes));
  assert.equal(fragDoc.tables().length, 1);
  assert.equal(fragDoc.tables()[0].rows, 3, '머리행 1 + 비운 본문 2줄');
});

test('pictureprints 는 중복 바이트를 한 번만 풀고 큰 그림 1회 디코딩 지문이 원본과 높은 상관을 유지한다', async () => {
  // 256×256 패턴 PNG (>64KB 유도 위해 노이즈 패턴 생성)
  const w = 300, h = 200;
  const rgba = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    const band = (x < w / 2 ? 40 : 210) + ((x * 7 + y * 13) % 37);
    rgba[i] = band; rgba[i + 1] = (y < h / 2 ? 220 : 60); rgba[i + 2] = 120; rgba[i + 3] = 255;
  }
  const bigPng = pngFromRgba({ w, h, rgba }, 0);
  assert.ok(bigPng.length > 65536, '큰 그림 분기 확인');
  const withSheet = await pictureprints([{ bytes: bigPng }, { bytes: bigPng }], { sheet: [{ index: 0, label: '1' }] });
  assert.equal(withSheet.hashes[0], withSheet.hashes[1]);
  assert.ok(withSheet.png?.length > 100);
  // 약간 다른 바이트(헤더/압축 레벨만 다른 동일 픽셀)로 sheet 없이 직접 16×16 계산해 상관 검증
  const compressedPng = pngFromRgba({ w, h, rgba }, 9);
  assert.notEqual(bigPng.length, compressedPng.length);
  const noSheet = await pictureprints([{ bytes: compressedPng }], { sheet: null });
  const corr = similarity(withSheet.hashes[0], noSheet.hashes[0]);
  assert.ok(corr >= 0.95, `단일 디코딩 썸네일 지문 상관이 낮습니다: ${corr}`);
});

test('defineRoleStyles 는 문서에 바탕글 이름이 중복되어 있어도 기준 스타일 ID 로 역할 스타일을 정상 정의한다', () => {
  const doc = new HwpxDoc(containerFromBytesSync(blankBytes));
  // 첫 문단에 글 넣고 '바탕글' 이름 스타일을 하나 더 복제
  const sec = doc.sections[0];
  sec.load(sec.xml.replace('</hs:sec>', '<hp:p id="1" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>□ 주요 추진 계획</hp:t></hp:run></hp:p></hs:sec>'));
  const dup = doc.header.block('style', '0');
  doc.header.addItem('styles', 'style', dup);
  const made = defineRoleStyles(doc, [{ name: '기관 1수준', from: 's0/p1' }]);
  assert.equal(made.length, 1);
  assert.equal(made[0].name, '기관 1수준');
});
