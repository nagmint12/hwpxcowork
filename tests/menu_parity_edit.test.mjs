// node --test tests/menu_parity_edit.test.mjs — 한/글 2022 메뉴 대조 편집·보기 고침(2026-12-03, 감사
//  artifacts/menu-parity-20261202/audit/edit-view-insert.md D5·D10·D11·서식 찾기)이 편집기가 부르는 엔진 호출로 동작하는가.
//  엔진 pkg: RHWP_PKG(기본 vendor/rhwp/pkg). 새 엔진 API(searchTextFromEx·replaceSearchHitEx·replaceAllTextEx·insertDateCodeByPath·
//  refreshFields)가 없는 pkg 면 SKIP 사유를 남긴다 — 고친 엔진을 빌드한 뒤 RHWP_PKG=<그 pkg> 로 다시 돌린다.
//  기대값: D5 는 감사의 결함 정의(찾기와 모두 바꾸기가 같은 범위·칸 캐럿에서 다음 매치), D10 의 날짜 코드 꼴은 한/글 2022 COM 실측
//  (원장 ledger_edit.md 1절·4절), D11 의 표 번호는 그 표 캡션의 자동 번호(한/글 캡션 번호 셈 — 엔진 auto_numbers.rs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }

const J = (s) => (typeof s === 'string' ? JSON.parse(s) : s);
const P = mod.HwpDocument.prototype;
const FIND = typeof P.searchTextFromEx === 'function' && typeof P.replaceSearchHitEx === 'function' && typeof P.replaceAllTextEx === 'function';
const FIELDS = typeof P.insertDateCodeByPath === 'function' && typeof P.refreshFields === 'function';
const SKIP_FIND = !FIND && `엔진(${pkgDir})에 편집기 찾기 API(searchTextFromEx 등)가 없습니다 — 메뉴 대조 편집 영역 엔진을 빌드한 뒤 RHWP_PKG 로`;
const SKIP_FIELDS = !FIELDS && `엔진(${pkgDir})에 insertDateCodeByPath·refreshFields 가 없습니다 — 메뉴 대조 편집 영역 엔진을 빌드한 뒤 RHWP_PKG 로`;

async function sectionXml(bytes) {
  const z = await JSZip.loadAsync(bytes);
  return z.file('Contents/section0.xml').async('string');
}

/** 본문 '본문 사과' / 글상자 '상자 사과' / 표 칸 '칸 사과 칸 사과' / 그 표 둘째 칸 안 표 '안쪽 사과' */
function sampleDoc() {
  const d = mod.HwpDocument.createEmpty();
  d.createBlankDocument();
  d.insertText(0, 0, 0, '본문 사과');
  d.splitParagraph(0, 0, 5);
  const t = J(d.createTable(0, 1, 0, 1, 2));
  d.insertTextInCell(0, t.paraIdx, t.controlIdx, 0, 0, 0, '칸 사과 칸 사과');
  const outer = [{ controlIndex: t.controlIdx, cellIndex: 1, cellParaIndex: 0 }];
  const nested = J(d.createTableInCellByPath(0, t.paraIdx, JSON.stringify(outer), 0, JSON.stringify({ rows: 1, cols: 1 })));
  d.insertTextInCellByPath(0, t.paraIdx, JSON.stringify(nested.cellPath), 0, '안쪽 사과');
  const s = J(d.createShapeControl(JSON.stringify({ sectionIdx: 0, paraIdx: 0, charOffset: 0, width: 8000, height: 3000, shapeType: 'textbox' })));
  const box = [{ controlIndex: s.controlIdx, cellIndex: 0, cellParaIndex: 0 }];
  d.insertTextInCellByPath(0, s.paraIdx, JSON.stringify(box), 0, '상자 사과');
  return { d, t, nested, s, box, outer };
}

const hitKey = (h) => `${h.para}|${JSON.stringify(h.cellPath ?? [])}|${h.charOffset}`;

test('D5 찾기: 본문·글상자·표 칸·중첩 칸을 모두 차례로 찾고, 모두 바꾸기와 개수가 같다', { skip: SKIP_FIND }, () => {
  const { d } = sampleDoc();
  const seen = [];
  let at = { sec: 0, para: 0, charOffset: 0 };
  let total = 0;
  for (let i = 0; i < 10; i++) {
    const h = J(d.searchTextFromEx('사과', JSON.stringify(at), true, '{}'));
    assert.ok(h.found);
    total = h.totalMatchCount;
    if (seen.includes(hitKey(h))) break;
    seen.push(hitKey(h));
    at = { sec: h.sec, para: h.para, cellPath: h.cellPath ?? [], charOffset: h.charOffset + h.length };
  }
  assert.equal(seen.length, 5, `찾은 자리: ${seen.join(' ; ')}`);
  assert.equal(total, 5);
  const boxHit = seen.find((k) => k.startsWith('0|[{"controlIndex":'));
  assert.ok(boxHit, '글상자 매치(본문 문단 0 의 경로)');
  const r = J(d.replaceAllTextEx('사과', '배', '{}'));
  assert.equal(r.count, 5, '모두 바꾸기 = 찾은 개수');
});

test('D5 찾기: 칸 캐럿에서 같은 칸의 다음 매치로 간다(같은 매치로 되돌아가지 않음)', { skip: SKIP_FIND }, () => {
  const { d, t } = sampleDoc();
  const cell = [{ controlIndex: t.controlIdx, cellIndex: 0, cellParaIndex: 0 }];
  const h = J(d.searchTextFromEx('사과', JSON.stringify({ sec: 0, para: t.paraIdx, cellPath: cell, charOffset: 4 }), true, '{}'));
  assert.equal(h.para, t.paraIdx);
  assert.deepEqual(h.cellPath, cell);
  assert.equal(h.charOffset, 7);
  assert.ok(h.cellContext, '깊이 1 표 칸은 종전 cellContext 도 싣는다');
});

test('D5 바꾸기: 중첩 칸 매치 하나를 9글자 넘는 말로 바꾼다(종전 칸 바꾸기는 8글자까지)', { skip: SKIP_FIND }, async () => {
  const { d, t, nested } = sampleDoc();
  const r = J(d.replaceSearchHitEx('사과', '아주 긴 바꿀 말입니다', JSON.stringify({ sec: 0, para: t.paraIdx, cellPath: nested.cellPath, charOffset: 3 }), '{}'));
  assert.equal(r.count, 1);
  const text = d.getTextInCellByPath(0, t.paraIdx, JSON.stringify(nested.cellPath), 0, 50);
  assert.equal(text, '안쪽 아주 긴 바꿀 말입니다');
  // 자리가 어긋나면 아무것도 바꾸지 않는다
  assert.equal(J(d.replaceSearchHitEx('사과', 'X', JSON.stringify({ sec: 0, para: t.paraIdx, cellPath: nested.cellPath, charOffset: 3 }), '{}')).count, 0);
  assert.match(await sectionXml(d.exportHwpx()), /안쪽 아주 긴 바꿀 말입니다/);
});

test('서식 찾기: 진하게 조건이면 진하게인 매치만, 찾을 말 없이도 그 모양 글을 찾는다', { skip: SKIP_FIND }, () => {
  const d = mod.HwpDocument.createEmpty();
  d.createBlankDocument();
  d.insertText(0, 0, 0, '사과 사과 배');
  d.applyCharFormat(0, 0, 3, 5, JSON.stringify({ bold: true }));
  const fmt = JSON.stringify({ format: { bold: true } });
  const h = J(d.searchTextFromEx('사과', JSON.stringify({ sec: 0, para: 0, charOffset: 0 }), true, fmt));
  assert.equal(h.charOffset, 3);
  assert.equal(h.totalMatchCount, 1);
  const run = J(d.searchTextFromEx('', JSON.stringify({ sec: 0, para: 0, charOffset: 0 }), true, fmt));
  assert.deepEqual([run.charOffset, run.length], [3, 2]);
  assert.equal(J(d.replaceAllTextEx('사과', '감', fmt)).count, 1);
  assert.equal(d.getTextRange(0, 0, 0, d.getParagraphLength(0, 0)), '사과 감 배');
});

test('D10 날짜 코드: 표 칸 안에도 넣고(한/글 꼴 그대로), 새로 고치면 오늘 날짜·dirty="0"', { skip: SKIP_FIELDS }, async () => {
  const { d, t } = sampleDoc();
  const cell = [{ controlIndex: t.controlIdx, cellIndex: 0, cellParaIndex: 0 }];
  const r = J(d.insertDateCodeByPath(0, t.paraIdx, JSON.stringify(cell), 0, '2026년 11월 11일'));
  assert.ok(r.ok);
  let xml = await sectionXml(d.exportHwpx());
  assert.match(xml, /<hp:tc\b[\s\S]*?type="DATE"[\s\S]*?:1년 2월 3일[\s\S]*?YYYY년 M월 D일[\s\S]*?<hp:t>2026년 11월 11일<\/hp:t>/);
  const dry = J(d.refreshFields(JSON.stringify({ year: 2026, month: 12, day: 3 }), true));
  assert.equal(dry.date, 1);
  assert.match(await sectionXml(d.exportHwpx()), /2026년 11월 11일/, 'dry run 은 바꾸지 않는다');
  J(d.refreshFields(JSON.stringify({ year: 2026, month: 12, day: 3 }), false));
  xml = await sectionXml(d.exportHwpx());
  assert.match(xml, /<hp:t>2026년 12월 3일<\/hp:t>/);
  assert.match(xml, /type="DATE"[^>]*dirty="0"/);
  assert.equal(J(d.refreshFields(JSON.stringify({ year: 2026, month: 12, day: 3 }), true)).date, 0, '같은 날 다시 고칠 것 없음');
});

test('D11 상호 참조: 칸 안 표도 대상, 표 번호는 캡션 번호, 새로 고치면 표시 글을 다시 셈', { skip: SKIP_FIELDS }, async () => {
  const { d, t, nested } = sampleDoc();
  // 바깥 표에 캡션(표 1)
  J(d.setTableProperties(0, t.paraIdx, t.controlIdx, JSON.stringify({ hasCaption: true })));
  const targets = J(d.getCrossRefTargets()).tables;
  assert.equal(targets.length, 2, JSON.stringify(targets));
  const outer = targets.find((x) => x.cellPath.length === 0);
  const inner = targets.find((x) => x.cellPath.length === 1);
  assert.equal(outer.numberText, '1');
  assert.equal(inner.number, null, '캡션 없는 칸 안 표는 번호 없음');
  assert.deepEqual(inner.cellPath, [{ controlIndex: t.controlIdx, cellIndex: 1, cellParaIndex: 0 }]);
  assert.equal(inner.ctrlIdx, nested.cellPath[1].controlIndex);
  // 문단 0 끝에 표 번호 참조(일부러 틀린 글 '9') → 새로 고침이 '1' 로
  const end = d.getParagraphLength(0, 0);
  const put = J(d.insertCrossReference(0, 0, end, JSON.stringify({ kind: 'table', targetSec: 0, targetPara: outer.para, targetCtrl: outer.ctrlIdx, targetPath: [], content: 'number', text: '9' })));
  assert.ok(put.ok, JSON.stringify(put));
  // 칸 안 표도 참조할 수 있다(쪽 번호, 칸 안에 넣기)
  const cell = [{ controlIndex: t.controlIdx, cellIndex: 0, cellParaIndex: 0 }];
  const put2 = J(d.insertCrossReference(0, t.paraIdx, 0, JSON.stringify({ kind: 'table', targetSec: 0, targetPara: inner.para, targetCtrl: inner.ctrlIdx, targetPath: inner.cellPath, content: 'updown', text: '?', hostPath: cell })));
  assert.ok(put2.ok, JSON.stringify(put2));
  assert.ok(J(d.getCrossRefTargets()).tables.find((x) => x.cellPath.length === 1).id > 0, '칸 안 표에 id 를 준다');
  const r = J(d.refreshFields(JSON.stringify({ year: 2026, month: 12, day: 3 }), false));
  assert.equal(r.crossRef, 2);
  const xml = await sectionXml(d.exportHwpx());
  assert.match(xml, /type="CROSSREF"[\s\S]*?<\/hp:fieldBegin><\/hp:ctrl><hp:t>1<\/hp:t>/);
  assert.match(xml, /type="CROSSREF"[\s\S]*?<\/hp:fieldBegin><\/hp:ctrl><hp:t>아래<\/hp:t>/, '같은 본문 문단 안 표 → 위/아래 셈은 본문 문단 차례(같으면 아래)');
});
