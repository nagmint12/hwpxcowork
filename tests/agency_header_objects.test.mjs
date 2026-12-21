// [hwpx-cowork] 2026-12-21 S5 — 표·그림이 든 머리말을 본보기로 새 머리말 넣기. 12-20 H1 은 글만 든 본보기만 본떴다(개체 id 가 겹칠 수 있어 표·그림이 든
// 본보기면 예전 길 — '머리말' 스타일 새 문단이라 로고 표·그림이 빠졌다). 12-18 샘플 가운데 머리말에 표·그림이 든 것: 19-2·19-3(1×2 표 칸마다 로고 그림),
// 30-2(쪽 기준 떠 있는 로고 그림 하나) — 모두 글 없는 로고 머리말이다. 이 시험은 합성 문서(실제 기관 문서 아님):
//   A) 1×2 표 — 칸0 그림, 칸1 기관 이름 글(글 자리)  B) 글 없는 로고 그림 문단 하나(19-2·30-2 꼴).
// 끝의 기준: 같은 본보기를 두 번 넣어도 개체 id 가 겹치지 않고, 그림 파일 참조는 문서에 있는 항목을 가리키고, 저장·다시 읽기 뒤에도 같다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/server.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { editPageLayout } from '../engine/page-layout.js';
import { insertCode, listCodes, resolveCode, applyCodeOp } from '../engine/codes.js';
import { pngFromRgba } from '../server/mcp2/pictures.js';

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const strip = (x) => x.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
const headerXml = (doc, code) => strip(resolveCode(doc, code).entry.xml);
const png = (w = 24, h = 8, c = [10, 80, 160]) => { const rgba = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h; i++) rgba.set([...c, 255], i * 4); return pngFromRgba({ w, h, rgba }); };

/** 머리말 code 의 안 문단을 body 로 */
function setHeaderBody(doc, code, body) {
  const { sec, entry } = resolveCode(doc, code);
  const a = entry.a;
  const x = sec.xml.slice(a.innerStart, a.elementEnd).replace(/(<hp:subList\b[^>]*>)[\s\S]*(<\/hp:subList>)/, (m, o, c) => `${o}${body}${c}`);
  sec.load(sec.xml.slice(0, a.innerStart) + x + sec.xml.slice(a.elementEnd));
}
/** 본문 문단 i 를 떼어 그 XML(줄 정보 없이)을 돌려준다 */
function takeParagraph(doc, i) {
  const sec = doc.sections[0]; const t = sec.bodyParas[i];
  const xml = strip(sec.xml.slice(t.start, t.end));
  sec.load(sec.xml.slice(0, t.start) + sec.xml.slice(t.end));
  return xml;
}
/** 문서 안 모든 개체·누름틀 번호(id·instid) — 겹침 검사용 */
function objectIds(doc) {
  const all = doc.sections.map((s) => s.xml).join('');
  const out = [];
  for (const m of all.matchAll(/<hp:(tbl|pic|rect|line|ellipse|container|equation)\b[^>]*>/g)) {
    for (const k of ['id', 'instid']) { const v = new RegExp(`\\s${k}="(\\d+)"`).exec(m[0])?.[1]; if (v) out.push(`${k}:${v}`); }
  }
  return out;
}
const dupes = (list) => list.filter((v, i) => list.indexOf(v) !== i);
const binRefsOk = (doc) => [...doc.sections.map((s) => s.xml).join('').matchAll(/binaryItemIDRef="([^"]+)"/g)].every((m) => !!doc.binaryItem(m[1]));

/**
 * 합성 예시: p0 표지 · p1(홀수 쪽 머리말 A = 1×2 표, 칸0 그림·칸1 「기관 이름」) · p2 본문 · p3(짝수 쪽 머리말 B = 글 없는 그림 문단 하나) · p4·p5 본문
 */
function makeExample() {
  let doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['', '본문 하나', '', '본문 둘', '본문 셋']);
  doc.insertTableAfter(0, 5, { rows: [['', '기관 이름']], headerRows: 0 });   // s0/p6
  if (doc.changes().length) doc.acceptAll();
  doc = loadDoc(saveDoc(doc));
  const key = doc.tables().at(-1).key;
  doc.editTable(key, [{ op: 'cell_paragraphs', row: 0, col: 0, count: 1, paragraphs: [{ figure: { aid: 'p', widthMm: 20 } }] }], { images: () => png() });
  doc.insertPictureAfter(0, 6, { data: png(30, 10, [200, 30, 30]), widthMm: 25 });   // s0/p7 = 로고 그림 문단
  if (doc.changes().length) doc.acceptAll();
  doc = loadDoc(saveDoc(doc));
  insertCode(doc, 's0/p1', { kind: 'header', apply_to: 'ODD', text: 'x' });
  insertCode(doc, 's0/p3', { kind: 'header', apply_to: 'EVEN', text: 'x' });
  const logo = takeParagraph(doc, 7); const table = takeParagraph(doc, 6);
  setHeaderBody(doc, 's0/p1#c0', table);
  setHeaderBody(doc, 's0/p3#c0', logo);
  return loadDoc(saveDoc(doc));
}
const EX = makeExample();

test('시험지: 표·그림 머리말(홀수 쪽) · 로고 그림 머리말(짝수 쪽) — 그림 파일 둘, 개체 번호 겹침 없음', () => {
  assert.deepEqual(listCodes(EX).filter((c) => c.kind === 'header').map((c) => `${c.code} ${c.props.apply_to}`), ['s0/p1#c0 ODD', 's0/p3#c0 EVEN']);
  const a = headerXml(EX, 's0/p1#c0');
  assert.match(a, /<hp:tbl\b[\s\S]*<hp:pic\b[\s\S]*binaryItemIDRef="[^"]+"[\s\S]*기관 이름/);
  assert.match(headerXml(EX, 's0/p3#c0'), /<hp:pic\b/);
  assert.deepEqual(dupes(objectIds(EX)), []);
  assert.ok(binRefsOk(EX));
});

test('A) 표·그림 머리말을 본보기로 두 번 넣기 — 표·그림째 옮기고 칸 글만 새 글, 개체 번호는 새로(겹침 없음), 그림 파일은 같은 항목', () => {
  const doc = loadDoc(saveDoc(EX));
  const binsBefore = [...headerXml(doc, 's0/p1#c0').matchAll(/binaryItemIDRef="([^"]+)"/g)].map((m) => m[1]);
  const r1 = applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'header', apply_to: 'ODD', at: 's0/p2', text: '새 기관 하나' });
  const r2 = applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'header', apply_to: 'ODD', at: 's0/p5', text: '새 기관 둘' });
  assert.match(r1.label, /s0\/p1 의 부호\)를 본떴다.*개체 번호를 새로/, r1.label);
  assert.match(r2.label, /s0\/p2 의 부호\)를 본떴다.*개체 번호를 새로/, '둘째는 바로 앞에 넣은 머리말이 본보기(그 자리에 이어지던 것)');
  const ex = headerXml(EX, 's0/p1#c0');
  const norm = (x) => x.replace(/\s(?:id|instid)="\d+"/g, '');
  for (const [at, text] of [['s0/p2', '새 기관 하나'], ['s0/p5', '새 기관 둘']]) {
    const code = listCodes(doc, at).find((c) => c.kind === 'header').code;
    const x = headerXml(doc, code);
    assert.equal(norm(x).replace(text, '기관 이름'), norm(ex), `${at}: 머리말 안이 본보기와 같고 칸 글만 다르다`);
    const bins = [...x.matchAll(/binaryItemIDRef="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(bins, binsBefore, '그림 파일은 같은 항목(같은 문서 — 새 파일을 만들지 않는다)');
  }
  assert.deepEqual(dupes(objectIds(doc)), [], '개체 id·instid 가 겹치지 않는다');
  const headerIds = [...doc.sections[0].xml.matchAll(/<hp:header\b[^>]*\sid="(\d+)"/g)].map((m) => m[1]);
  assert.deepEqual(dupes(headerIds), [], '머리말 부호 id 도 겹치지 않는다');
  const objIdSet = new Set(objectIds(doc).map((v) => v.split(':')[1]));
  assert.ok(headerIds.every((id) => !objIdSet.has(id)), `새 머리말 id 가 개체 id 와 겹치지 않는다: ${headerIds}`);
  assert.ok(binRefsOk(doc), '모든 그림 참조가 문서에 있는 항목');
  // 저장·다시 읽기 뒤에도 같다(머리말 넷, 겹침 없음, 그림 파일 항목 수 그대로)
  const again = loadDoc(saveDoc(doc));
  assert.deepEqual(listCodes(again).filter((c) => c.kind === 'header').map((c) => c.code), ['s0/p1#c0', 's0/p2#c0', 's0/p3#c0', 's0/p5#c0']);
  assert.deepEqual(dupes(objectIds(again)), []);
  const items = (d) => (d.container.getText('Contents/content.hpf').match(/href="BinData\//g) || []).length;
  assert.equal(items(again), items(EX), '그림 파일 항목 수 그대로');
});

test('B) 글 없는 로고 머리말: 새 글을 주면 놓을 자리가 없어 예전 길 + 영수증 까닭, 빈 글이면 그림째 옮김(번호 새로)', () => {
  const doc = loadDoc(saveDoc(EX));
  const r = applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'header', apply_to: 'EVEN', at: 's0/p4', text: '짝수 쪽 제목' });
  assert.doesNotMatch(r.label, /본떴다/);
  assert.match(r.label, /s0\/p3 의 부호\)는 글 자리 없이 표·그림만 들어.*본뜨지 않았다/, r.label);
  const x = headerXml(doc, listCodes(doc, 's0/p4').find((c) => c.kind === 'header').code);
  assert.doesNotMatch(x, /<hp:pic\b/, '예전 길 — 새 글 문단만');
  assert.match(x, /짝수 쪽 제목/);
  const d2 = loadDoc(saveDoc(EX));
  const e = applyCodeOp(d2, { op: 'code', action: 'insert', kind: 'header', apply_to: 'EVEN', at: 's0/p4', text: '' });
  assert.match(e.label, /본떴다.*개체 번호를 새로/, e.label);
  const y = headerXml(d2, listCodes(d2, 's0/p4').find((c) => c.kind === 'header').code);
  assert.match(y, /<hp:pic\b/, '로고 그림째');
  assert.deepEqual(dupes(objectIds(d2)), []);
  assert.ok(binRefsOk(d2));
});

test('C) 쪽 구성 op header {text}: 구역 첫머리에 이어지던 표·그림 머리말을 본떠 표째 — 새 머리말 id 와 개체 id 가 겹치지 않는다', () => {
  const doc = loadDoc(saveDoc(EX));
  insertCode(doc, 's0/p0', { kind: 'header', apply_to: 'ODD', text: 'x' });
  const code0 = listCodes(doc, 's0/p0').find((c) => c.kind === 'header').code;
  setHeaderBody(doc, code0, strip(resolveCode(doc, 's0/p1#c0').entry.xml).replace(/^[\s\S]*?<hp:subList\b[^>]*>([\s\S]*)<\/hp:subList>[\s\S]*$/, '$1'));
  const d2 = loadDoc(saveDoc(doc));
  assert.ok(dupes(objectIds(d2)).length > 0, '시험지: 손으로 복사한 본보기는 번호가 겹친다(이 상태에서 op 가 본보기를 지우고 새로 짓는다)');
  editPageLayout(d2, [{ op: 'header', section: 0, apply_to: 'ODD', text: '구역 머리' }]);   // 구역의 홀수 쪽 머리말(p0·p1)을 지우고 새로 — 짝수 쪽 로고 머리말(p3)은 남는다
  const h = listCodes(d2).filter((c) => c.kind === 'header');
  const mine = h.find((c) => /구역 머리/.test(headerXml(d2, c.code)));
  assert.ok(mine, '새 구역 머리말');
  const x = headerXml(d2, mine.code);
  assert.match(x, /<hp:tbl\b[\s\S]*<hp:pic\b[\s\S]*구역 머리/);
  const id = /<hp:header\b[^>]*\sid="(\d+)"/.exec(x)[1];
  const objs = objectIds(d2);
  assert.ok(!objs.some((v) => v.endsWith(`:${id}`)), `새 머리말 id ${id} 가 개체 번호와 겹치지 않는다`);
  assert.ok(h.some((c) => c.props.apply_to === 'EVEN' && /<hp:pic\b/.test(headerXml(d2, c.code))), '짝수 쪽 로고 머리말은 남는다');
  // 남은 개체(짝수 쪽 로고 그림)와 새 머리말 안 개체가 겹치지 않는다
  assert.deepEqual(dupes(objs), []);
  assert.ok(binRefsOk(d2));
});

test('D) 옮기지 않는 본보기: 책갈피가 든 머리말 — 예전 길 + 까닭', () => {
  const doc = loadDoc(saveDoc(EX));
  const ex = headerXml(doc, 's0/p1#c0');
  const body = ex.replace(/^[\s\S]*?<hp:subList\b[^>]*>([\s\S]*)<\/hp:subList>[\s\S]*$/, '$1').replace('<hp:t>기관 이름</hp:t>', '<hp:ctrl><hp:bookmark name="머리"/></hp:ctrl><hp:t>기관 이름</hp:t>');
  setHeaderBody(doc, 's0/p1#c0', body);
  const d2 = loadDoc(saveDoc(doc));
  const r = applyCodeOp(d2, { op: 'code', action: 'insert', kind: 'header', apply_to: 'ODD', at: 's0/p2', text: '새 이름' });
  assert.match(r.label, /책갈피가 들어 본뜨지 않았다/, r.label);
  assert.doesNotMatch(headerXml(d2, 's0/p2#c0'), /<hp:tbl\b/);
});

test('E) 새 개체 번호는 2^31 아래(한/글 2022 는 그 위 번호를 열 때 제 번호로 바꾼다 — 12-21 숨은 한/글 실측) · 본보기에 2^31 이상 번호가 있어도', () => {
  const doc = loadDoc(saveDoc(EX));
  const sec = doc.sections[0];
  sec.load(sec.xml.replace(/(<hp:tbl\b[^>]*?\sid=")\d+(")/, '$12147526548$2'));   // 한/글 문서에 실제로 있던 꼴(샘플 19-3 의 사각형 id)
  const d2 = loadDoc(saveDoc(doc));
  applyCodeOp(d2, { op: 'code', action: 'insert', kind: 'header', apply_to: 'ODD', at: 's0/p2', text: '새 기관' });
  const x = headerXml(d2, listCodes(d2, 's0/p2').find((c) => c.kind === 'header').code);
  const ids = [...x.matchAll(/<hp:(?:tbl|pic)\b[^>]*>/g)].flatMap((m) => [...m[0].matchAll(/\s(?:id|instid)="(\d+)"/g)].map((v) => Number(v[1])));
  assert.ok(ids.length >= 3 && ids.every((n) => n < 2 ** 31 - 1), `새 번호: ${ids}`);
  assert.deepEqual(dupes(objectIds(d2)), []);
});
