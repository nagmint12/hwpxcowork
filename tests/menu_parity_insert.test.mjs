// node --test tests/menu_parity_insert.test.mjs — 한/글 2022 입력 메뉴 대조(2026-12-03, 감사
// artifacts/menu-parity-20261202/audit/edit-view-insert.md D1·D2·D3·D4·D8)가 고친 엔진 호출을 편집기 명령과 같은 순서로 부른다.
//  1) 표 칸 캐럿의 책갈피 = addBookmarkByPath → 칸 안(본문 같은 번호 문단이 아님), 목록에 경로, 저장·다시 열기, 경로판 이름 바꾸기·지우기
//  2) 하이퍼링크 뒤 책갈피 지우기(D2②) — 종전 '원시 슬롯 위치를 확인할 수 없습니다'
//  3) 각주·책갈피가 든 문단에 하이퍼링크(D3) — 종전 '개체·다단락 필드…' 거절. 각주를 품은 링크도 저장·다시 열기 뒤 그대로, 지우기 가능
//  4) 책갈피 링크(D4) — insertHyperlinkEx{bookmark} 가 한컴 Command `?이름;0;0;0;` 으로 저장(웹 주소 `\#이름;1;0;0;` 이 아님)
//  5) 표 칸 캐럿의 수식 = insertEquationByPath → 칸 안, 경로판 속성 읽기·고치기, 저장·다시 열기
// 엔진 pkg: RHWP_PKG(기본 vendor/rhwp/pkg). 새 API 가 없는 엔진(운영 n55 등)에서는 건너뛴다 — 합친 빌드
// (artifacts/menu-parity-20261202/engine-pkg)로 돌린다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgDir = path.resolve(root, process.env.RHWP_PKG || 'vendor/rhwp/pkg');
globalThis.measureTextWidth ??= (font, text) => text.length * 10;
const mod = await import(pathToFileURL(path.join(pkgDir, 'rhwp.js')).href);
if (!(globalThis.__rhwpEngineReady ??= new Set()).has(pkgDir)) { mod.initSync({ module: fs.readFileSync(path.join(pkgDir, 'rhwp_bg.wasm')) }); globalThis.__rhwpEngineReady.add(pkgDir); }
const P = mod.HwpDocument.prototype;
const HAS_API = typeof P.addBookmarkByPath === 'function' && typeof P.insertEquationByPath === 'function';
const SKIP = !HAS_API && `엔진(${pkgDir})에 입력 메뉴 경로판 API 가 없습니다 — RHWP_PKG=artifacts/menu-parity-20261202/engine-pkg(합친 빌드)`;

const J = (x) => (typeof x === 'string' ? JSON.parse(x) : x);
const reopen = (d) => new mod.HwpDocument(new Uint8Array(d.exportHwpx()));
async function sectionXml(d) {
  return (await JSZip.loadAsync(d.exportHwpx())).file('Contents/section0.xml').async('string');
}

/** 본문 0 = '본문첫문단', 문단 1 에 2×2 표, 칸 0 = '칸글자' (감사 probe-note-in-cell 과 같은 꼴) */
function docWithTable() {
  const d = mod.HwpDocument.createEmpty(); d.createBlankDocument();
  d.insertText(0, 0, 0, '본문첫문단');
  d.splitParagraph(0, 0, 5);
  const t = J(d.createTable(0, 1, 0, 2, 2));
  d.insertTextInCell(0, t.paraIdx, t.controlIdx, 0, 0, 0, '칸글자');
  return { d, tp: t.paraIdx, tc: t.controlIdx };
}
const pathJson = (tc) => JSON.stringify([{ controlIndex: tc, cellIndex: 0, cellParaIndex: 0 }]);

test('1) 표 칸 캐럿의 책갈피는 칸 안에 들어가고 경로판으로 고친다(D2①)', { skip: SKIP }, async () => {
  const { d, tp, tc } = docWithTable();
  assert.equal(J(d.addBookmarkByPath(0, tp, pathJson(tc), 1, '칸책갈피')).ok, true);
  let list = J(d.getBookmarks());
  assert.equal(list.length, 1);
  assert.deepEqual([list[0].name, list[0].nested, list[0].path, list[0].innerCharPos], ['칸책갈피', true, [[tc, 0, 0]], 1]);
  const xml = await sectionXml(d);
  assert.ok(xml.indexOf('칸책갈피') > xml.indexOf('<hp:tbl'), '책갈피는 표 안(칸)에 저장된다 — 표 앞 본문 문단이 아님');
  const again = reopen(d);
  list = J(again.getBookmarks());
  assert.deepEqual(list[0].path, [[tc, 0, 0]], '다시 열어도 칸 안');
  assert.equal(J(again.renameBookmarkByPath(0, tp, pathJson(tc), list[0].ctrlIdx, '새이름')).ok, true);
  assert.equal(J(again.getBookmarks())[0].name, '새이름');
  assert.equal(J(again.deleteBookmarkByPath(0, tp, pathJson(tc), list[0].ctrlIdx)).ok, true);
  assert.deepEqual(J(again.getBookmarks()), []);
  assert.equal(again.getTextInCell(0, tp, tc, 0, 0, 0, again.getCellParagraphLength(0, tp, tc, 0, 0)), '칸글자');
});

test('2) 하이퍼링크 뒤 책갈피도 지운다(D2②)', { skip: SKIP }, () => {
  const d = mod.HwpDocument.createEmpty(); d.createBlankDocument();
  d.insertText(0, 0, 0, '링크와책갈피');
  const target = { section: 0, para: 0, cellPath: [] };
  d.insertHyperlinkEx(JSON.stringify({ target, start: 0, end: 2, uri: 'https://example.com' }));
  assert.equal(J(d.addBookmark(0, 0, 4, 'bm')).ok, true);
  const bm = J(d.getBookmarks())[0];
  assert.equal(J(d.deleteBookmark(0, 0, bm.ctrlIdx)).ok, true, '종전: 원시 슬롯 위치를 확인할 수 없습니다');
  assert.deepEqual(J(d.getBookmarks()), []);
  const again = reopen(d);
  const links = J(again.getHyperlinkContext(JSON.stringify(target))).links;
  assert.deepEqual(links.map((l) => [l.start, l.end, l.text]), [[0, 2, '링크']]);
});

test('3) 각주·책갈피가 든 문단에도 하이퍼링크를 단다(D3)', { skip: SKIP }, async () => {
  const d = mod.HwpDocument.createEmpty(); d.createBlankDocument();
  d.insertText(0, 0, 0, '가나다라마바');
  d.insertFootnote(0, 0, 4);
  d.addBookmark(0, 0, 1, 'bm');
  const target = JSON.stringify({ section: 0, para: 0, cellPath: [] });
  const t = { section: 0, para: 0, cellPath: [] };
  d.insertHyperlinkEx(JSON.stringify({ target: t, start: 2, end: 3, uri: 'https://a.example' }));
  d.insertHyperlinkEx(JSON.stringify({ target: t, start: 3, end: 5, uri: 'https://b.example' }));
  const again = reopen(d);
  const links = J(again.getHyperlinkContext(target)).links;
  assert.deepEqual(links.map((l) => [l.start, l.end, l.uri]).sort(), [[2, 3, 'https://a.example'], [3, 5, 'https://b.example']]);
  assert.match(await sectionXml(again), /<hp:footNote/, '각주는 그대로');
  const inner = links.find((l) => l.start === 3);
  again.removeHyperlinkEx(JSON.stringify({ target: t, fieldId: inner.fieldId }));
  assert.equal(J(reopen(again).getHyperlinkContext(target)).links.length, 1);
});

test('4) 책갈피 링크는 한컴 꼴 ?이름;0;0;0; 으로 저장된다(D4 — 엔진 길은 종전부터 있음, 편집기 창이 이제 부른다)', async () => {
  const d = mod.HwpDocument.createEmpty(); d.createBlankDocument();
  d.insertText(0, 0, 0, '여기로 가기 / 책갈피 자리');
  d.splitParagraph(0, 0, 6);
  d.addBookmark(0, 1, 0, 'bm1'); // 책갈피는 다른 문단에(개체 든 문단 링크 D3 과 따로 본다)
  const t = { section: 0, para: 0, cellPath: [] };
  d.insertHyperlinkEx(JSON.stringify({ target: t, start: 0, end: 2, bookmark: 'bm1' }));
  const link = J(d.getHyperlinkContext(JSON.stringify(t))).links[0];
  assert.equal(link.bookmark, 'bm1');
  const xml = await sectionXml(d);
  assert.match(xml, /\?bm1;0;0;0;/, '한컴 책갈피 Command(model/hyperlink.rs bookmark_command)');
  assert.doesNotMatch(xml, /\\#bm1;1;0;0;/, '웹 주소 꼴이 아님');
});

test('5) 표 칸 캐럿의 수식은 칸 안에 들어가고 경로판으로 고친다(D8)', { skip: SKIP }, async () => {
  const { d, tp, tc } = docWithTable();
  const r = J(d.insertEquationByPath(0, tp, pathJson(tc), 1, '', 1000, 0));
  assert.equal(r.ok, true);
  assert.equal(r.paraIdx, tp);
  J(d.setEquationPropertiesByPath(0, tp, pathJson(tc), r.controlIdx, JSON.stringify({ script: 'a over b' })));
  assert.equal(J(d.getEquationPropertiesByPath(0, tp, pathJson(tc), r.controlIdx)).script, 'a over b');
  const xml = await sectionXml(d);
  assert.ok(xml.indexOf('<hp:equation') > xml.indexOf('<hp:tbl'), '수식은 표 안(칸)에 저장된다');
  const again = reopen(d);
  assert.equal(J(again.getEquationPropertiesByPath(0, tp, pathJson(tc), r.controlIdx)).script, 'a over b');
  assert.equal(again.getTextInCell(0, tp, tc, 0, 0, 0, again.getCellParagraphLength(0, tp, tc, 0, 0)), '칸글자');
  // 쪽 그림이 그려진다(칸 안 수식 조판)
  assert.match(again.renderPageSvg(0), /<svg/);
});
