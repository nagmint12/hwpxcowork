// node --test tests/toc_levels.test.mjs — 차례 수준(2026-12-04, docs/MCP_REDESIGN_2026-11-16.md §32):
//  1) 엔진 단위: 스타일로 모은 차례 항목(엔진 = 늘 수준 1)을 서버가 수준의 '차례 N' 꼴로(engine/toc.js applyTocLevels) — 편집기 엔진(rhwp)이 다시 연
//     문서에서 문단 스타일·들여쓰기(엔진 계산값)로 확인, 문서 안 기억 읽기(inferTocLevels), 표 칸 안 제목은 모이지 않는다(엔진 규칙 — 확인만)
//  2) 임시 서버 MCP v3: 빈 새 문서에 한 edit 호출로 표지·차례·장/절 제목 → [모두 반영] → 차례 자리(op 차례)·항목 수준·쪽 번호,
//     collect_styles 없이 새로 고쳐도 수준 유지(서버 기억), 문자열만 준 예전 꼴은 그대로, 잘못된 수준은 오류, guide id='toc'
//  3) 차례 제안을 먼저 하나만 반영해도 자리는 op 차례
//  4) 자동 반영 새 문서(create_document)에서 요청 없이 한 호출 · apply_now 차례(order — 뒤 op 의 첫 번호 앞 자리)
//  쪽 번호: 수준 꼴로 차례가 길어져 뒤 쪽이 밀리면 엔진이 다시 잰 쪽과 같게 옮긴다(엔진 단위 둘째 시험)
// 서버는 시험 받침(빈 포트·임시 data)으로 띄운다. 한/글 COM 실측은 하지 않았다(미검증).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { receiptPids, assertSaved, proposalsOf } from './helpers/feat3-tbl-util.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { tocRegions, physicalParas, docBytesSync, applyTocLevels, inferTocLevels, tocCommandStyles, tocLevelStyle, tocTitleRows, tocRowSources, shiftTocPageNumbers } from '../engine/toc.js';
import { createTocInEngine, editorEngine, visiblePagesInEngine } from '../server/toc-engine.js';
import { OPS_BRIEF_V3, opGuide } from '../server/mcp2/ops.js';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const mod = editorEngine();
const SKIP = typeof mod.HwpDocument?.prototype?.makeTableOfContents !== 'function' && '엔진에 차례 API 가 없습니다 — npm run build:engine';

/** 빈 서식(blank.hwpx)에 [글, 스타일] 문단들 + (cell 이면) 마지막에 표 칸 안 제목 하나 */
function makeDoc(base, lines, { cell = null } = {}) {
  const e = new mod.HwpDocument(new Uint8Array(fs.readFileSync(base)));
  try {
    const styles = JSON.parse(e.getStyleList()); const sid = (n) => styles.find((s) => s.name === n).id;
    e.insertText(0, 0, 0, lines[0][0]);
    for (let i = 1; i < lines.length; i++) { e.splitParagraph(0, i - 1, e.getParagraphLength(0, i - 1)); e.insertText(0, i, 0, lines[i][0]); e.applyStyle(0, i, sid(lines[i][1])); }
    if (cell) {
      const n = e.getParagraphCount(0);
      e.splitParagraph(0, n - 1, e.getParagraphLength(0, n - 1));
      e.createTable(0, n, 0, 1, 1); e.insertTextInCell(0, n, 0, 0, 0, 0, cell[0]); e.applyCellStyle(0, n, 0, 0, 0, sid(cell[1]));
    }
    return Buffer.from(e.exportHwpx());
  } finally { e.free(); }
}

/** 문서(HwpxDoc)의 첫 차례 자리 문단을 편집기 엔진이 다시 연 것: [{ style, indent, left }](엔진 계산값 — getStyleAt·getParaPropertiesAt) */
async function engineTocRows(d) {
  const reg = tocRegions(d)[0];
  const e = new mod.HwpDocument(new Uint8Array(await d.save()));
  try {
    const out = [];
    for (let i = reg.start; i <= reg.end; i++) {
      const st = JSON.parse(e.getStyleAt(reg.sec, i)); const pp = JSON.parse(e.getParaPropertiesAt(reg.sec, i));
      out.push({ style: st.name, indent: pp.indent, left: pp.marginLeft });
    }
    return out;
  } finally { e.free(); }
}

const tocTexts = (d) => { const r = tocRegions(d)[0]; const ph = physicalParas(d.sections[r.sec]); return ph.slice(r.start, r.end + 1).map((p) => d.text(p.rec.ref)); };
const rowStyles = (d) => {
  const r = tocRegions(d)[0]; const sec = d.sections[r.sec]; const ph = physicalParas(sec);
  const names = new Map(d.formattingCatalog().styles.map((s) => [s.id, s.name]));
  return ph.slice(r.start, r.end + 1).map((p) => [d.text(p.rec.ref).split('\t')[0], names.get(/styleIDRef="(\d+)"/.exec(sec.xml.slice(p.start, p.end))[1])]);
};

const LINES = [['표지', '바탕글'], ['1장 서론', '&본문제목'], ['1.1 배경', '&본문 1.'], ['가) 세부', '&본문1)'], ['본문 글', '바탕글'], ['2장 결론', '&본문제목'], ['2.1 요약', '&본문 1.']];
const NAMES = ['&본문제목', '&본문 1.', '&본문1)'];

// [hwpx-cowork] 2026-12-04 표 칸 안의 필드가 상위 표 전체를 새로 고칠 본문 차례로 해석되지 않아야 한다.
test('표 칸 안 차례 필드와 차례 항목 안 메모 서식은 본문 수준 편집 밖에 둔다', { skip: SKIP }, async () => {
  const d = await HwpxDoc.load(makeDoc(BLANK, LINES, { cell: ['칸 차례', '&본문제목'] }));
  const s = d.sections[0];
  const cell = s.byRef(d.tables()[0].cells[0].refs[0]), at = s.tokens[cell.runs[0].openTok].end;
  const field = '<hp:ctrl><hp:fieldBegin type="TABLEOFCONTENTS" id="9321"/></hp:ctrl><hp:ctrl><hp:fieldEnd beginIDRef="9321"/></hp:ctrl>';
  s.load(s.xml.slice(0, at) + field + s.xml.slice(at));
  assert.deepEqual(tocRegions(d), []);
  const ordinary = await HwpxDoc.load(makeDoc(BLANK, LINES)); ordinary.insertFinalParagraphsAfter(0, 0, ['']);
  const made = createTocInEngine(docBytesSync(ordinary), { sec: 0, para: 1, collectStyles: NAMES });
  const doc = await HwpxDoc.load(made.bytes), reg = tocRegions(doc)[0], sec = doc.sections[reg.sec];
  const row = sec.bodyParas.find(p => doc.text(p.ref).startsWith('1.1 배경\t'));
  const nested = '<hp:ctrl><hp:fieldBegin type="MEMO" id="9322"><hp:subList><hp:p><hp:run charPrIDRef="17"><hp:t>메모 글</hp:t></hp:run></hp:p></hp:subList></hp:fieldBegin></hp:ctrl><hp:ctrl><hp:fieldEnd beginIDRef="9322"/></hp:ctrl>';
  const pos = sec.tokens[row.runs[0].openTok].end;
  sec.load(sec.xml.slice(0,pos) + nested + sec.xml.slice(pos));
  applyTocLevels(doc, reg, { '&본문 1.': 2 }, NAMES);
  assert.ok(sec.xml.includes(nested));
});

// [hwpx-cowork] 2026-12-04 파일을 내려받아 새로 올린 뒤 제목을 중간에 추가해도 기존 항목에서 수준을 복구한다.
test('서버 기억이 없는 옛 차례에 없는 제목이 앞에 생겨도 뒤 항목의 수준을 복원', { skip: SKIP }, async () => {
  const d = await HwpxDoc.load(makeDoc(BLANK, LINES));
  d.insertFinalParagraphsAfter(0, 0, ['']);
  const result = createTocInEngine(docBytesSync(d), { sec: 0, para: 1, collectStyles: NAMES });
  const s = await HwpxDoc.load(result.bytes), levels = { '&본문제목': 1, '&본문 1.': 2, '&본문1)': 2 };
  applyTocLevels(s, tocRegions(s)[0], levels, NAMES);
  const q = s.sections[0], first = q.bodyParas.find(p => s.text(p.ref) === '1장 서론');
  const xml = q.xml.slice(first.start, first.end).replace('1장 서론','앞에 생긴 제목');
  q.load(q.xml.slice(0,first.start) + xml + q.xml.slice(first.start));
  const reopened = await HwpxDoc.load(docBytesSync(s));
  assert.deepEqual(inferTocLevels(reopened, tocRegions(reopened)[0], NAMES), levels);
});

test('엔진 단위: 스타일로 모은 항목 → 수준의 차례 N 꼴(엔진 규칙), 표 칸 안 제목도 모음, 문서 안 기억 읽기', { skip: SKIP }, async () => {
  // [hwpx-cowork] 2026-12-21 한/글 2022 '모든 차례 새로 고침' 실측(artifacts/toc-levels-20261221/cellprobe): 표 칸 안 문단도 스타일로 모은다(문서 차례 — 표는 문서 끝).
  // 예전 기대(본문 5개만 — '편집기 엔진이 모으지 않는다')는 엔진 출력이었고 한/글과 달랐다
  const dc = await HwpxDoc.load(makeDoc(BLANK, LINES, { cell: ['3장 칸 제목', '&본문제목'] }));
  dc.insertFinalParagraphsAfter(0, 0, ['']);
  const outC = createTocInEngine(docBytesSync(dc), { sec: 0, para: 1, collectStyles: NAMES });
  assert.equal(outC.entries, 6, '본문 제목 5개 + 표 칸 안 제목 1개');
  const sc = await HwpxDoc.load(outC.bytes);
  assert.deepEqual(rowStyles(sc).slice(1, 7).map((r) => r[0].split('\t')[0]), ['1장 서론', '1.1 배경', '가) 세부', '2장 결론', '2.1 요약', '3장 칸 제목']);
  const d = await HwpxDoc.load(makeDoc(BLANK, LINES));
  d.insertFinalParagraphsAfter(0, 0, ['']);
  const out = createTocInEngine(docBytesSync(d), { sec: 0, para: 1, collectStyles: NAMES });
  assert.equal(out.entries, 5);
  const s = await HwpxDoc.load(out.bytes);
  const reg = tocRegions(s)[0];
  assert.deepEqual(tocCommandStyles(reg.command), NAMES);
  assert.deepEqual(rowStyles(s).slice(1, 6).map((r) => r[1]), ['차례1', '차례1', '차례1', '차례1', '차례1'], '엔진은 모두 수준 1(한/글 2022 실측과 같다)');
  assert.equal(inferTocLevels(s, reg, NAMES), null, '모두 수준 1 이면 기억할 것 없음');
  const tabBefore = /tabPrIDRef="(\d+)"/.exec(s.header.block('paraPr', /paraPrIDRef="(\d+)"/.exec(s.sections[0].xml.slice(physicalParas(s.sections[0])[2].start))[1]))[1];
  // 수준: 장 1 · 절 2 · 항 3(blank 서식에는 차례3 이 없다 → 엔진 규칙대로 가장 깊은 차례2)
  assert.equal(tocLevelStyle(s, 3).name, '차례2');
  const res = applyTocLevels(s, reg, { '&본문제목': 1, '&본문 1.': 2, '&본문1)': 3 }, NAMES);
  assert.deepEqual(res.rows.map((r) => [r.source.text, r.level]), [['1장 서론', 1], ['1.1 배경', 2], ['가) 세부', 3], ['2장 결론', 1], ['2.1 요약', 2]]);
  assert.equal(res.changed, 3, '수준 1 은 엔진 꼴 그대로, 2·3 만 바뀐다');
  assert.deepEqual(rowStyles(s).slice(1, 6), [['1장 서론', '차례1'], ['1.1 배경', '차례2'], ['가) 세부', '차례2'], ['2장 결론', '차례1'], ['2.1 요약', '차례2']]);
  // 바꾼 항목의 문단 모양 = 차례2 문단 모양 + 이 차례의 탭 정의(쪽 번호 오른쪽 탭 그대로), 글자 모양 = 차례2 글자 모양
  const ph = physicalParas(s.sections[0]); const x = s.sections[0].xml.slice(ph[3].start, ph[3].end);
  const pp = s.header.block('paraPr', /paraPrIDRef="(\d+)"/.exec(x)[1]);
  assert.equal(/tabPrIDRef="(\d+)"/.exec(pp)[1], tabBefore, '탭 정의 그대로');
  assert.match(pp, /<hc:intent value="1600"/, '차례2 들여쓰기');
  assert.ok([...x.matchAll(/charPrIDRef="(\d+)"/g)].every((m) => m[1] === s.header.style({ name: '차례2' }).charPr));
  assert.doesNotMatch(x, /linesegarray/, '줄 정보는 지운다(다시 잰다)');
  // 문서 안 기억: 지금 차례 꼴에서 읽으면 스타일 → 수준(차례3 이 없어 항은 2 로 읽힌다 — 엔진 규칙의 한계)
  assert.deepEqual(inferTocLevels(s, tocRegions(s)[0], NAMES), { '&본문제목': 1, '&본문 1.': 2, '&본문1)': 2 });
  // 편집기 엔진이 다시 연 문서: 문단 스타일·들여쓰기(엔진 계산값)
  const rows = await engineTocRows(s);
  assert.deepEqual(rows.slice(1, 6).map((r) => r.style), ['차례1', '차례2', '차례2', '차례1', '차례2']);
  assert.notDeepEqual([rows[2].indent, rows[2].left], [rows[1].indent, rows[1].left], `수준 2 들여쓰기가 수준 1 과 달라야: ${JSON.stringify(rows.slice(1, 4))}`);
  // 차례 3 스타일이 있는 문서(한/글 기본 서식 — 차례 1~3)면 수준 3 = 차례 3
  const h = await HwpxDoc.load(fs.readFileSync(fixture('toc_source.hwpx')));
  assert.equal(tocLevelStyle(h, 3).name, '차례 3'); assert.equal(tocLevelStyle(h, 5).name, '차례 3'); assert.equal(tocLevelStyle(h, 1).name, '차례 1');
  assert.deepEqual(tocTitleRows(s, tocRegions(s)[0]).map((r) => r.text), ['1장 서론', '1.1 배경', '가) 세부', '2장 결론', '2.1 요약']);
});

test('엔진 단위: 수준 꼴로 차례가 길어져 뒤 쪽이 밀리면 항목 쪽 번호를 밀린 만큼 옮긴다(엔진이 다시 잰 쪽과 같게)', { skip: SKIP }, async () => {
  const lines = [['표지', '바탕글']];
  for (let k = 1; k <= 20; k++) { lines.push([`${k}장 제목`, '&본문제목'], [`${k}.1 절 제목`, '&본문 1.']); for (let j = 0; j < 3; j++) lines.push([`${k}장 본문 ${j} `.repeat(12), '바탕글']); }
  const d = await HwpxDoc.load(makeDoc(BLANK, lines));
  // 차례2 줄 간격을 크게(수준 꼴이 차례 높이를 바꾸는 경우를 만든다)
  const pp2 = d.header.style({ name: '차례2' }).paraPr;
  const big = d.header.block('paraPr', pp2).replace(/<hh:lineSpacing type="PERCENT" value="\d+"/g, '<hh:lineSpacing type="PERCENT" value="500"');
  d.header.xml = d.header.xml.replace(d.header.block('paraPr', pp2), big);
  d.insertFinalParagraphsAfter(0, 0, ['']);
  const out = createTocInEngine(docBytesSync(d), { sec: 0, para: 1, collectStyles: ['&본문제목', '&본문 1.'] });
  const s = await HwpxDoc.load(out.bytes);
  const reg = tocRegions(s)[0];
  const before = docBytesSync(s);
  const res = applyTocLevels(s, reg, { '&본문제목': 1, '&본문 1.': 2 }, ['&본문제목', '&본문 1.']);
  assert.equal(res.changed, 20);
  const src = tocRowSources(s, reg, res.rows); const keys = [...src.keys()]; const pos = keys.map((k) => src.get(k));
  const p0 = visiblePagesInEngine(before, pos); const p1 = visiblePagesInEngine(docBytesSync(s), pos);
  const deltas = new Map(); keys.forEach((k, i) => { if (p1[i] !== p0[i]) deltas.set(k, p1[i] - p0[i]); });
  assert.ok(deltas.size > 0, '차례가 길어져 뒤 쪽이 밀렸다(시험 전제)');
  assert.ok(shiftTocPageNumbers(s, reg, deltas) > 0);
  const now = tocTexts(s); const phys = physicalParas(s.sections[0]);
  keys.forEach((k, i) => { assert.equal(now[k - reg.start].split('\t')[1], String(p1[i]), `${now[k - reg.start]} — 엔진 쪽 ${p1[i]}`); });
  assert.equal(phys.length, physicalParas((await HwpxDoc.load(before)).sections[0]).length);
});

test('임시 서버 MCP v3: 빈 새 문서 한 호출(표지·차례·제목) → [모두 반영] → 자리·수준, 새로 고쳐도 수준 유지, 예전 꼴 그대로, 잘못된 수준 오류', { skip: SKIP, timeout: 180000 }, async () => {
  const srv = await startServer({ config: { documents: { defaultAiApply: 'manual' } } });
  let m = null;
  try {
    const A = srv.api('a');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(BLANK), '수준.hwpx');
    const D = `/api/docs/${doc.id}`;
    m = await connectV3(srv, 'a', { agent: 'TocLevels', session: 'sessToc1' });
    // 늘 보이는 op 목록에는 한 줄 + 자세한 안내 자리만, 자세한 꼴은 guide id='toc'
    const tocLine = OPS_BRIEF_V3.split('\n').find((l) => l.startsWith("· {op:'toc'"));
    assert.match(tocLine, /read guide id='toc'/); assert.doesNotMatch(tocLine, /level/);
    const guide = await m.read(doc.id, { view: 'guide', id: 'toc' });
    assert.equal(guide, opGuide('toc'));
    assert.match(guide, /\{style, level\}/); assert.match(guide, /표 칸 안 문단\(칸 안 표까지\)도/);   /* 2026-12-21 한/글 실측 — 칸 안 제목도 모은다(예전: '표 칸·글상자 안 문단은 … 모으지 않는다') */ assert.match(guide, /\[표지 insert, toc, 1장 insert/);
    const req = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '차례가 있는 보고서 뼈대를 써 줘', route: 'queue', target: { scope: 'document' } } })).request;
    await m.task(doc.id, req.rid);
    const collect = ['&본문제목', { style: '&본문 1.', level: 2 }, { style: '&본문1)', level: 3 }];
    // 잘못된 수준: 0·10·같은 스타일 두 수준 → 저장 안 됨
    for (const bad of [[{ style: '&본문 1.', level: 0 }], [{ style: '&본문 1.', level: 10 }], ['&본문 1.', { style: '&본문 1.', level: 2 }]]) {
      const r = await m.edit(doc.id, [{ op: 'toc', create_if_missing: true, after: 's0/p0', collect_styles: bad }], { rid: req.rid, attempt: 1 });
      assert.deepEqual(r.saved || [], [], JSON.stringify(r)); assert.ok(r.failed?.length, JSON.stringify(r));
      if (bad.length === 2) assert.match(JSON.stringify(r.failed), /BAD_TOC_LEVEL|두 가지/);
    }
    const rc = assertSaved(await m.edit(doc.id, [
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '2026 사업 계획', style: '바탕글' }] },
      { op: 'toc', create_if_missing: true, after: 's0/p0', collect_styles: collect },
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '1장 서론', style: '&본문제목' }, { text: '1.1 배경', style: '&본문 1.' }, { text: '가) 세부', style: '&본문1)' }, { text: '본문 글', style: '바탕글' },
        { text: '2장 결론', style: '&본문제목' }, { text: '2.1 요약', style: '&본문 1.' }] },
    ], { rid: req.rid, attempt: 1, done: '뼈대와 차례를 제안했습니다' }));
    const pids = receiptPids(rc);
    const props = await proposalsOf(A, doc.id, pids);
    const toc = props.find((p) => p.type === 'toc');
    assert.ok(toc, JSON.stringify(props));
    assert.deepEqual(toc.toc.levels, { '&본문제목': 1, '&본문 1.': 2, '&본문1)': 3 });
    assert.deepEqual(toc.toc.collectStyles, NAMES);
    assert.ok(props.every((p) => p.status === 'pending'), '사람이 정한다(승인 문서)');
    // 차례 제안 번호가 제목 넣기보다 앞서도 [모두 반영]은 차례를 맨 뒤에 만든다
    assert.ok(toc.pid < Math.max(...pids));
    const resolved = await A(`${D}/requests/${req.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    assert.equal(resolved.counts.failed, 0, JSON.stringify(resolved.results));
    let now = await HwpxDoc.load(await A(`${D}/file?kind=working`));
    const top = now.paragraphs({ nested: false }).map((p) => p.text);
    const reg = tocRegions(now)[0]; const ph = physicalParas(now.sections[0]);
    const tocStart = top.indexOf(now.text(ph[reg.start].rec.ref));
    assert.equal(top[1], '2026 사업 계획', top.join(' | '));
    assert.equal(ph[reg.start].rec.body, 2, `표지 뒤에 차례: ${top.join(' | ')}`);
    assert.equal(top[ph[reg.end].rec.body + 1], '1장 서론', `차례 뒤에 1장: ${top.join(' | ')}`);
    assert.ok(tocStart >= 0);
    const texts = tocTexts(now);
    for (const t of ['1장 서론', '1.1 배경', '가) 세부', '2장 결론', '2.1 요약']) assert.ok(texts.some((x) => new RegExp(`^${t.replace(/[.)]/g, '\\$&')}\\t\\d+$`).test(x)), `차례에 「${t}」+쪽 번호: ${texts.join(' | ')}`);
    assert.deepEqual(rowStyles(now).slice(1, 6), [['1장 서론', '차례1'], ['1.1 배경', '차례2'], ['가) 세부', '차례2'], ['2장 결론', '차례1'], ['2.1 요약', '차례2']]);
    const applied = (await A(`${D}/proposals`)).find((p) => p.pid === toc.pid);
    assert.equal(applied.status, 'applied'); assert.equal(applied.tocResult.validation.ok, true);
    assert.deepEqual({ from: applied.tocResult.levels.from, matched: applied.tocResult.levels.matched }, { from: 'op', matched: 5 });
    // 쪽 번호 = 편집기 엔진이 그 제목 문단을 그린 쪽(차례 수준 꼴이 바뀌어도 맞다)
    const e = new mod.HwpDocument(new Uint8Array(await now.save()));
    try {
      const phys = physicalParas(now.sections[0]);
      for (const t of ['1장 서론', '2.1 요약']) {
        const i = phys.findIndex((q) => now.text(q.rec.ref) === t);
        const page = JSON.parse(e.getPageInfo(JSON.parse(e.getPageOfPosition(0, i)).page)).pageNumber;
        assert.ok(texts.includes(`${t}\t${page}`), `${t} 쪽 번호 ${page}: ${texts.join(' | ')}`);
      }
    } finally { e.free(); }
    const rowsE = await engineTocRows(now);
    assert.deepEqual(rowsE.slice(1, 6).map((r) => r.style), ['차례1', '차례2', '차례2', '차례1', '차례2'], '편집기 엔진이 다시 연 문서의 문단 스타일');

    // 새로 고침: collect_styles 없이 — 새 절 제목(글 모양으로는 장처럼 보이는 「범위 설명」)도 서버 기억으로 수준 2
    const req2 = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '절 하나 더하고 차례 새로 고침', route: 'queue', target: { scope: 'document' } } })).request;
    await m.task(doc.id, req2.rid);
    const after21 = now.paragraphs({ nested: false }).find((p) => p.text === '2.1 요약').ref;
    const rc2 = assertSaved(await m.edit(doc.id, [{ op: 'insert', after: after21, paragraphs: [{ text: '범위 설명', style: '&본문 1.' }] }, { op: 'toc', at: tocRegions(now)[0].startRef }], { rid: req2.rid, attempt: 1, done: '새로 고침' }));
    const [, t2] = await proposalsOf(A, doc.id, receiptPids(rc2));
    assert.equal(t2.type, 'toc'); assert.equal(t2.toc.levels, undefined, '새로 고침 제안에는 수준을 적지 않았다');
    assert.equal((await A(`${D}/requests/${req2.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } })).counts.failed, 0);
    now = await HwpxDoc.load(await A(`${D}/file?kind=working`));
    const st2 = rowStyles(now);
    assert.deepEqual(st2.find((r) => r[0] === '범위 설명'), ['범위 설명', '차례2'], JSON.stringify(st2));
    assert.deepEqual(st2.find((r) => r[0] === '1.1 배경'), ['1.1 배경', '차례2']);
    assert.deepEqual(st2.find((r) => r[0] === '2장 결론'), ['2장 결론', '차례1']);
    const t2a = (await A(`${D}/proposals`)).find((p) => p.pid === t2.pid);
    assert.equal(t2a.tocResult.levels.from, 'memory');
    // 되돌리면 앞 차례(수준 그대로)
    await A(`${D}/proposals/${t2.pid}/undo`, { method: 'POST' });
    now = await HwpxDoc.load(await A(`${D}/file?kind=working`));
    assert.ok(!rowStyles(now).some((r) => r[0] === '범위 설명'));

    // [hwpx-cowork] 2026-12-04 한 스타일만 수준을 다시 지정해도 나머지 장·절의 수준 기억은 살아 있다.
    const partial = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '장 제목 수준만 조정', route: 'queue', target: { scope: 'document' } } })).request;
    await m.task(doc.id, partial.rid);
    assertSaved(await m.edit(doc.id, [{ op: 'toc', at: tocRegions(now)[0].startRef, collect_styles: [{ style: '&본문제목', level: 2 }] }], { rid: partial.rid, attempt: 1, done: '차례 수준 조정' }));
    assert.equal((await A(`${D}/requests/${partial.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } })).counts.failed, 0);
    const adjusted = rowStyles(await HwpxDoc.load(await A(`${D}/file?kind=working`)));
    assert.deepEqual(adjusted.find(([text]) => text === '1장 서론'), ['1장 서론', '차례2']);
    assert.deepEqual(adjusted.find(([text]) => text === '1.1 배경'), ['1.1 배경', '차례2']);

    // 문자열만 준 예전 꼴: 수준을 적지 않음 · 모두 차례1 · 결과에 수준 없음
    const doc2 = await uploadDoc(srv.base, srv.tokens.a, makeDoc(BLANK, LINES), '예전.hwpx');
    const D2 = `/api/docs/${doc2.id}`;
    const req3 = (await A(`${D2}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '차례', route: 'queue', target: { scope: 'document' } } })).request;
    await m.task(doc2.id, req3.rid);
    const rc3 = assertSaved(await m.edit(doc2.id, [{ op: 'toc', create_if_missing: true, after: 's0/p0', collect_styles: NAMES }], { rid: req3.rid, attempt: 1, done: '차례' }));
    const [t3] = await proposalsOf(A, doc2.id, receiptPids(rc3));
    assert.equal(t3.toc.levels, undefined); assert.equal(t3.toc.peers, undefined, '따로 낸 차례는 after 바로 뒤(예전과 같다)');
    await A(`${D2}/requests/${req3.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } });
    const old = await HwpxDoc.load(await A(`${D2}/file?kind=working`));
    assert.deepEqual(rowStyles(old).slice(1, 6).map((r) => r[1]), ['차례1', '차례1', '차례1', '차례1', '차례1']);
    assert.equal(physicalParas(old.sections[0])[tocRegions(old)[0].start].rec.body, 1, '표지 바로 뒤');
    const t3a = (await A(`${D2}/proposals`)).find((p) => p.pid === t3.pid);
    assert.equal(t3a.tocResult.levels, undefined);
  } finally { await m?.close(); await srv.stop(); }
});

test('같은 호출의 차례를 먼저 하나만 반영해도 자리는 op 차례(표지 뒤·1장 앞)', { skip: SKIP, timeout: 120000 }, async () => {
  const srv = await startServer({ config: { documents: { defaultAiApply: 'manual' } } });
  let m = null;
  try {
    const A = srv.api('a');
    const doc = await uploadDoc(srv.base, srv.tokens.a, fs.readFileSync(BLANK), '차례먼저.hwpx');
    const D = `/api/docs/${doc.id}`;
    m = await connectV3(srv, 'a', { agent: 'TocLevels', session: 'sessToc2' });
    const req = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '뼈대', route: 'queue', target: { scope: 'document' } } })).request;
    await m.task(doc.id, req.rid);
    const rc = assertSaved(await m.edit(doc.id, [
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '표지 제목' }] },
      { op: 'toc', create_if_missing: true, after: 's0/p0', collect_styles: ['&본문제목', { style: '&본문 1.', level: 2 }] },
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '1장 서론', style: '&본문제목' }, { text: '1.1 배경', style: '&본문 1.' }] },
    ], { rid: req.rid, attempt: 1, done: '뼈대' }));
    const props = await proposalsOf(A, doc.id, receiptPids(rc));
    const toc = props.find((p) => p.type === 'toc');
    assert.ok(toc.toc.peers?.length >= 2, JSON.stringify(toc.toc));
    await A(`${D}/proposals/${toc.pid}/apply`, { method: 'POST' });   // 차례 먼저(제목이 아직 없어 항목은 비어도 된다)
    assert.equal((await A(`${D}/requests/${req.rid}/resolve`, { method: 'POST', body: { apply: 'rest' } })).counts.failed, 0);
    const now = await HwpxDoc.load(await A(`${D}/file?kind=working`));
    const reg = tocRegions(now)[0]; const ph = physicalParas(now.sections[0]);
    const top = now.paragraphs({ nested: false }).map((p) => p.text);
    assert.equal(top[1], '표지 제목', top.join(' | '));
    assert.equal(ph[reg.start].rec.body, 2, top.join(' | '));
    assert.equal(top[ph[reg.end].rec.body + 1], '1장 서론', top.join(' | '));
  } finally { await m?.close(); await srv.stop(); }
});

test('자동 반영 새 문서(create_document) · 요청 없이 한 호출 · apply_now 차례도 op 차례·수준', { skip: SKIP, timeout: 120000 }, async () => {
  const srv = await startServer();
  let m = null;
  try {
    m = await connectV3(srv, 'a', { agent: 'chatgpt-toc-levels' });
    const made = await m.call('create_document', { title: '수준 차례 새 문서', space: 'private' });
    assert.equal(made.settings.aiApply, 'auto');
    const rc = assertSaved(await m.edit(made.id, [
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '표지 제목', style: '바탕글' }] },
      { op: 'toc', create_if_missing: true, after: 's0/p0', apply_now: true, collect_styles: ['&본문제목', { style: '&본문 1.', level: 2 }] },
      { op: 'insert', after: 's0/p0', paragraphs: [{ text: '1장 서론', style: '&본문제목' }, { text: '1.1 배경', style: '&본문 1.' }, { text: '2장 결론', style: '&본문제목' }] },
    ]));
    const A = srv.api('a');
    const props = await proposalsOf(A, made.id, receiptPids(rc));
    assert.ok(props.every((p) => p.status === 'applied'), JSON.stringify(props.map((p) => [p.pid, p.type, p.status])));
    const toc = props.find((p) => p.type === 'toc');
    assert.ok(Number.isFinite(toc.toc.order), JSON.stringify(toc.toc));
    const now = await HwpxDoc.load(await A(`/api/docs/${made.id}/file?kind=working`));
    const reg = tocRegions(now)[0]; const ph = physicalParas(now.sections[0]);
    const top = now.paragraphs({ nested: false }).map((p) => p.text);
    assert.equal(top[1], '표지 제목', top.join(' | '));
    assert.equal(ph[reg.start].rec.body, 2, top.join(' | '));
    assert.equal(top[ph[reg.end].rec.body + 1], '1장 서론', top.join(' | '));
    assert.deepEqual(rowStyles(now).slice(1, 4), [['1장 서론', '차례1'], ['1.1 배경', '차례2'], ['2장 결론', '차례1']]);
  } finally { await m?.close(); await srv.stop(); }
});
