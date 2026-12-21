// node --test tests/toc_agency_levels.test.mjs — 차례 수준별 스타일·기본 차례 스타일·번호 종류 점검(2026-12-21 사용자 지시):
//  '한/글 차례 만들기는 스타일로 모은 항목을 위계 없이 모두 같은 스타일로 넣는다 — 기관 서식의 차례를 학습해(수준별 스타일을 따로) 차례를 정확히 만든다',
//  '스타일이 없는 문서·차례가 없는 문서도 지정된 기본 차례 스타일을 적절히', '표 안에 그림을 넣고 그림이라 부르는 문서 — 번호 종류를 확인하고 차례를 만든다'.
//  1) 엔진 단위: 예시 차례(한 스타일 + 수준마다 들여쓰기)에서 수준·항목 꼴을 배우고 수준마다 차례 스타일 역할을 낸다(engine/agency/toc-learn.js),
//     손으로 친 차례, 양식 줄을 차례로 읽지 않음, 번호 점검(engine/numbering-check.js) · 번호 종류 op(표 picture · 그림 none/picture)
//  2) 임시 서버 MCP v3: toc op 의 styles.level1~3 이 수준마다 입혀짐 · 차례 스타일이 없는 문서는 표준 차례 스타일을 들여옴 · 다른 collect_styles 로 있는 차례를 새로 고치면
//     모을 스타일을 바꿈 · read(view='numbering') · 서식묶음 skill_save 가 예시 차례에서 수준별 스타일을 배워 SKILL.md 에 toc op 를 적음
// 한/글 COM 실측: 번호 종류 셈(artifacts/toc-levels-20261221/hangul/m2). 차례 꼴 자체의 한/글 실측은 하지 않았다(미검증).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { receiptPids, assertSaved } from './helpers/feat3-tbl-util.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { tocRegions, physicalParas, docBytesSync, tocCommandStyles, setTocCommandStyles, validateTocQuality } from '../engine/toc.js';
import { createTocInEngine, editorEngine } from '../server/toc-engine.js';
import { learnTocPlan, finishTocPlan, tocSkillLine } from '../engine/agency/toc-learn.js';
import { numberingFacts, numberingText, labelType } from '../engine/numbering-check.js';
import { tocStylePick, ensureTocStyles } from '../server/toc-styles.js';
import { LOGO_A } from './helpers/agency-fixtures.mjs';

const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const mod = editorEngine();
const SKIP = typeof mod.HwpDocument?.prototype?.makeTableOfContents !== 'function' && '엔진에 차례 API 가 없습니다 — npm run build:engine';
const LINES = [['표지', '바탕글'], ['1장 서론', '&본문제목'], ['1.1 배경', '&본문 1.'], ['가) 세부', '&본문1)'], ['본문 글', '바탕글'], ['2장 결론', '&본문제목'], ['2.1 요약', '&본문 1.']];
const NAMES = ['&본문제목', '&본문 1.', '&본문1)'];

function makeDoc(base, lines) {
  const e = new mod.HwpDocument(new Uint8Array(fs.readFileSync(base)));
  try {
    const styles = JSON.parse(e.getStyleList()); const sid = (n) => styles.find((s) => s.name === n).id;
    e.insertText(0, 0, 0, lines[0][0]);
    for (let i = 1; i < lines.length; i++) { e.splitParagraph(0, i - 1, e.getParagraphLength(0, i - 1)); e.insertText(0, i, 0, lines[i][0]); e.applyStyle(0, i, sid(lines[i][1])); }
    return Buffer.from(e.exportHwpx());
  } finally { e.free(); }
}
const styleOf = (d, ref) => {
  const names = new Map(d.formattingCatalog().styles.map((s) => [String(s.id), s.name]));
  for (const sec of d.sections) { const p = sec.bodyParas.find((q) => q.ref === ref); if (p) return names.get(/styleIDRef="(\d+)"/.exec(sec.xml.slice(p.start, p.start + 300))[1]); }
  return null;
};
const tocRows = (d) => { const r = tocRegions(d)[0]; const sec = d.sections[r.sec]; return physicalParas(sec).slice(r.start, r.end + 1).map((p) => [d.text(p.rec.ref).split('\t')[0], styleOf(d, p.rec.ref), p.rec.ref]); };

/** 기관 예시: 표지 뒤 차례(모든 항목 한 스타일 '차례1' + 수준마다 왼쪽 여백 직접 서식) + 본문 제목 */
async function agencyExample() {
  const d = await HwpxDoc.load(makeDoc(BLANK, LINES));
  d.insertFinalParagraphsAfter(0, 0, ['']);
  const made = await HwpxDoc.load(createTocInEngine(docBytesSync(d), { sec: 0, para: 1, collectStyles: NAMES }).bytes);
  for (const [text, , ref] of tocRows(made)) {
    const lv = /^\d+\.\d+/.test(text) ? 2 : /^가\)/.test(text) ? 3 : 0;
    if (lv) made.formatRange(ref, { start: 0, end: [...made.text(ref)].length, paragraph: { leftMarginPt: lv * 10 } });
  }
  return made;
}

test('엔진 단위: 예시 차례(한 스타일 + 수준마다 여백)에서 수준을 세고 수준마다 차례 스타일 역할을 낸다', { skip: SKIP }, async () => {
  const d = await agencyExample();
  const plan = learnTocPlan(d, []);
  assert.ok(plan, '차례를 찾는다');
  assert.equal(plan.field, true);
  assert.deepEqual(plan.rows.map((r) => [r.text, r.level]), [['1장 서론', 1], ['1.1 배경', 2], ['가) 세부', 3], ['2장 결론', 1], ['2.1 요약', 2]]);
  assert.equal(plan.matched, 5, '항목마다 본문 제목과 맞춘다');
  assert.deepEqual(plan.autoSpecs.map((s) => [s.name, s.peers.length]), [['차례 1수준', 2], ['차례 2수준', 2], ['차례 3수준', 1]], '한 스타일을 여러 수준이 쓰면 수준마다 스타일');
  // AI 가 이미 그 수준 항목을 역할로 둔 수준은 더하지 않는다
  const given = learnTocPlan(d, [{ name: '내 차례 2', from: plan.rows[1].ref }]);
  assert.deepEqual(given.autoSpecs.map((s) => s.name), ['차례 1수준', '차례 3수준']);
  // 2단계: 이름이 정해진 뒤(여기서는 역할을 입히지 않고 — 지금 스타일로) 모을 스타일·항목 스타일
  const fin = finishTocPlan(d, plan, NAMES);
  assert.deepEqual(fin.levels.map((L) => [L.level, L.collect]), [[1, ['&본문제목']], [2, ['&본문 1.']], [3, ['&본문1)']]]);
  assert.deepEqual(fin.op.collect_styles, ['&본문제목', { style: '&본문 1.', level: 2 }, { style: '&본문1)', level: 3 }]);
  assert.match(tocSkillLine(fin), /\{"op":"toc","create_if_missing":true/);
  // 한/글 그대로의 차례(모든 수준이 한 꼴 '차례1')는 항목만으로는 수준이 하나다 — 2026-12-21 실제 기관 차례 시험(시험 문서 결과보고서) 뒤: 수준은 맞춘 본문 제목의 스타일로 세고
  // (예전 기대값 '수준 1개'를 바꿈), 수준마다 같은 꼴이 예시의 서식이므로 수준별 차례 스타일은 더하지 않는다
  const plain = await HwpxDoc.load(createTocInEngine(docBytesSync(await (async () => { const x = await HwpxDoc.load(makeDoc(BLANK, LINES)); x.insertFinalParagraphsAfter(0, 0, ['']); return x; })()), { sec: 0, para: 1, collectStyles: NAMES }).bytes);
  const p2 = learnTocPlan(plain, []);
  assert.equal(p2.flat, true);
  assert.deepEqual(p2.rows.map((r) => [r.text, r.level]), [['1장 서론', 1], ['1.1 배경', 2], ['가) 세부', 3], ['2장 결론', 1], ['2.1 요약', 2]], '본문 제목 스타일(크기 큰 것부터)로 수준');
  assert.deepEqual(p2.autoSpecs, []);
  assert.match(finishTocPlan(plain, p2, NAMES).notes.join(' '), /모든 수준이 한 꼴/u);
});

test('엔진 단위: 손으로 친 차례는 본문 제목과 맞을 때만, 양식의 \'항목  12\' 줄은 차례가 아니다', async () => {
  const d = await HwpxDoc.load(fs.readFileSync(BLANK));
  d.insertFinalParagraphsAfter(0, 0, ['차 례', '1. 서론\t1', '  1.1 배경\t2', '2. 결론\t3', '', '1. 서론', '본문', '1.1 배경', '2. 결론']);
  const plan = learnTocPlan(d, []);
  assert.ok(plan); assert.equal(plan.field, false); assert.equal(plan.matched, 3);
  assert.deepEqual(plan.rows.map((r) => r.level), [1, 2, 1], '앞 공백 = 들여쓰기');
  assert.equal(plan.title != null, true, '차례 제목 = 바로 앞 짧은 문단');
  const form = await HwpxDoc.load(fs.readFileSync(BLANK));
  form.insertFinalParagraphsAfter(0, 0, ['성명  12', '나이  34', '전화  56', '주소  78', '본문']);
  assert.equal(learnTocPlan(form, []), null);
});

test('엔진 단위: 번호 점검과 번호 종류 op(표 picture — 캡션 자동 번호도 · 그림 none/picture)', async () => {
  const d = await HwpxDoc.load(fs.readFileSync(BLANK));
  const D = { author: 't', date: new Date('2026-12-21T00:00:00Z') };
  d.insertFinalParagraphsAfter(0, 0, ['본문', '둘째']);
  d.insertTableAfter(0, 1, { rows: [['가'], ['1']], caption: '첫 표' }, D);
  d.insertTableAfter(0, 2, { rows: [['칸']], caption: '[그림] 두 그림을 담은 표' }, D);
  d.acceptAll?.();
  const tables = d.tables(); assert.equal(tables.length, 2);
  // 둘째 표 칸 안에 그림(캡션 없음 — 그림 번호를 먹는다)
  d.insertPictureAfter(0, 3, { data: LOGO_A, caption: '' }, D); d.acceptAll?.();
  let f = numberingFacts(d);
  assert.deepEqual(f.items.map((x) => [x.kind, x.type, x.n]), [['표', 'TABLE', 1], ['표', 'TABLE', 2], ['그림', 'NONE', null]]);
  assert.equal(labelType('[그림'), 'PICTURE'); assert.equal(labelType('[표'), 'TABLE'); assert.equal(labelType('<표'), 'TABLE');
  // 표를 그림으로 셈: numberingType PICTURE + 그 표 캡션 자동 번호 numType 도 PICTURE
  const key = d.tables()[1].key;
  d.editTable(key, [{ op: 'table', numbering: 'picture' }]);
  const sec = d.sections[0]; const t = d._tableIndex(sec).tables.find((x) => x.key === key);
  assert.equal(t.attrs.get('numberingType'), 'PICTURE');
  assert.match(sec.xml.slice(t.start, t.end), /<hp:caption\b[\s\S]*?numType="PICTURE"/);
  assert.throws(() => d.editTable(d.tables()[0].key, [{ op: 'table', numbering: 'none' }]), /캡션이 있는 표는 번호 셈을 뺄 수 없습니다[\s\S]*picture/);
  // 그림: picture → 그림 번호를 먹는다(앞 표가 그림 1 — 이 그림은 2), none 으로 되돌림
  const fig = d.figures()[0]; const addr = `${fig.ref}#${fig.n}`;
  d.setFigureCaption(addr, { numbering: 'picture' });
  f = numberingFacts(d);
  assert.deepEqual(f.items.filter((x) => x.kind === '그림').map((x) => [x.type, x.n]), [['PICTURE', 2]]);
  assert.ok(f.items.find((x) => x.kind === '그림').issues.some((i) => i.code === 'uncaptioned_counted'));
  const r = d.setFigureCaption(addr, { numbering: 'none' });
  assert.deepEqual(r.labels, ['그림 번호 세지 않음']);
  assert.equal(numberingFacts(d).items.find((x) => x.kind === '그림').type, 'NONE');
  assert.match(numberingText(numberingFacts(d)), /번호 점검 — 표 2·그림 1/);
});

const M2 = path.join(root, 'artifacts', 'toc-levels-20261221', 'hangul', 'm2', 'changed.hwpx');   // 한/글 2022 실측 문서(공개 사본에는 없다)
test('번호 점검: 한/글이 번호 종류를 바꾼 문서(실측 m2) — 라벨·번호 종류 어긋남, 캡션 없는 번호, 번호 없는 캡션', { skip: !fs.existsSync(M2) && '실측 문서 없음(artifacts/toc-levels-20261221/hangul/m2)' }, async () => {
  const file = M2;
  const f = numberingFacts(await HwpxDoc.load(fs.readFileSync(file)));
  assert.deepEqual(f.items.map((x) => [x.type, x.n]), [['TABLE', 1], ['PICTURE', 1], ['NONE', null], ['TABLE', 2], ['TABLE', 3]], '한/글 2022 셈과 같다');
  assert.deepEqual(f.items.map((x) => x.issues.map((i) => i.code)), [[], ['label_type', 'autonum_type'], ['caption_uncounted'], ['uncaptioned_counted'], []]);
});

test('toc-styles: 수준 스타일은 바로 위 수준으로 잇고, 차례 스타일이 없는 문서는 표준 차례 스타일을 들여온다', async () => {
  assert.deepEqual(tocStylePick({ title: 1, level1: 2, level3: 4 }), { head: 1, item: 2, l1: 2, l2: 2, l3: 4, l4: 4, l5: 4, l6: 4, l7: 4, l8: 4, l9: 4 });
  const d = await HwpxDoc.load(fs.readFileSync(BLANK));
  d.header.xml = d.header.xml.replace('name="차례제목"', 'name="목록머리"').replace('name="차례1"', 'name="목록A"').replace('name="차례2"', 'name="목록B"');
  assert.deepEqual(ensureTocStyles(d, { dryRun: true }), ['차례제목', '차례1', '차례2']);
  assert.deepEqual(d.formattingCatalog().styles.filter((s) => /^차례/.test(s.name)), [], 'dryRun 은 바꾸지 않는다');
  assert.deepEqual(ensureTocStyles(d), ['차례제목', '차례1', '차례2']);
  assert.deepEqual(d.formattingCatalog().styles.filter((s) => /^차례/.test(s.name)).map((s) => s.name), ['차례제목', '차례1', '차례2']);
  assert.deepEqual(ensureTocStyles(await HwpxDoc.load(fs.readFileSync(BLANK))), [], '있으면 그대로');
  // 모을 스타일 바꾸기: 명령 꼴(설정 비트 32 = 스타일로 모음)
  const cmd = setTocCommandStyles('TableOfContents:set:10:ContentsMake:uint:1 ', ['가', '나']);
  assert.deepEqual(tocCommandStyles(cmd), ['가', '나']);
});

test('MCP v3: toc op 수준별 스타일(level1~3) · 차례 스타일 없는 문서 기본 스타일 · 다른 collect_styles 로 새로 고치기 · read numbering', { skip: SKIP, timeout: 240_000 }, async () => {
  const srv = await startServer({ config: { documents: { defaultAiApply: 'manual' } } });
  let m = null;
  try {
    const A = srv.api('a');
    const working = async (id) => HwpxDoc.load(await A(`/api/docs/${id}/file?kind=working`));
    const accept = async (id, rc) => { for (const pid of receiptPids(rc)) await A(`/api/docs/${id}/proposals/${pid}/apply`, { method: 'POST', body: {} }); };
    m = await connectV3(srv, 'a', { agent: 'TocAgency', session: 'sessTocAg1' });
    // ① 수준마다 스타일을 따로(한/글 차례는 모두 1수준 한 스타일)
    const bytes = makeDoc(BLANK, LINES);
    const d0 = await HwpxDoc.load(bytes); d0.insertFinalParagraphsAfter(0, 0, ['']);
    const doc = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(d0), '차례수준.hwpx');
    const r1 = assertSaved(await m.edit(doc.id, [{ op: 'toc', create_if_missing: true, after: 's0/p0', collect_styles: ['&본문제목', { style: '&본문 1.', level: 2 }], styles: { title: '차례제목', level1: '차례1', level2: '차례2' } }]));
    await accept(doc.id, r1);
    const d1 = await working(doc.id);
    assert.deepEqual(tocRows(d1).filter((x) => /서론|배경|세부|결론|요약/.test(x[0])).map((x) => [x[0], x[1]]), [['1장 서론', '차례1'], ['1.1 배경', '차례2'], ['2장 결론', '차례1'], ['2.1 요약', '차례2']]);
    // ③ 있는 차례가 모으지 않는 스타일을 더한 collect_styles 로 새로 고치면 모을 스타일을 그 목록으로 바꾼다(가) 세부 들어옴 — 3수준 스타일 따로)
    const reg = tocRegions(d1)[0];
    const r3 = assertSaved(await m.edit(doc.id, [{ op: 'toc', at: reg.startRef, collect_styles: ['&본문제목', { style: '&본문 1.', level: 2 }, { style: '&본문1)', level: 3 }], styles: { level1: '차례1', level2: '차례2', level3: '&목차숫자' } }]));
    await accept(doc.id, r3);
    const d3 = await working(doc.id);
    assert.deepEqual(tocCommandStyles(tocRegions(d3)[0].command), NAMES);
    assert.deepEqual(tocRows(d3).filter((x) => /서론|배경|세부|결론|요약/.test(x[0])).map((x) => [x[0], x[1]]), [['1장 서론', '차례1'], ['1.1 배경', '차례2'], ['가) 세부', '&목차숫자'], ['2장 결론', '차례1'], ['2.1 요약', '차례2']]);
    // ② 차례 스타일이 없는 문서: 표준 차례 스타일(차례제목·차례1·차례2)을 들여와 쓴다
    const d2 = await HwpxDoc.load(bytes); d2.insertFinalParagraphsAfter(0, 0, ['']);
    d2.header.xml = d2.header.xml.replace('name="차례제목"', 'name="목록머리"').replace('name="차례1"', 'name="목록A"').replace('name="차례2"', 'name="목록B"');
    const doc2 = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(d2), '차례스타일없음.hwpx');
    const r2 = assertSaved(await m.edit(doc2.id, [{ op: 'toc', create_if_missing: true, after: 's0/p0', collect_styles: ['&본문제목', { style: '&본문 1.', level: 2 }] }]));
    await accept(doc2.id, r2);
    const d2b = await working(doc2.id);
    assert.deepEqual(d2b.formattingCatalog().styles.filter((s) => /^차례/.test(s.name)).map((s) => s.name), ['차례제목', '차례1', '차례2']);
    assert.deepEqual(tocRows(d2b).filter((x) => /서론|배경|결론|요약/.test(x[0])).map((x) => x[1]), ['차례1', '차례2', '차례1', '차례2']);
    // read numbering
    const rn = await m.read(doc.id, { view: 'numbering' });
    assert.match(JSON.stringify(rn), /번호 점검/);
  } finally { await m?.close(); await srv.stop(); }
});

test('서식묶음 skill_save: 예시 차례(한 스타일 + 수준마다 여백)에서 수준별 차례 스타일을 배워 SKILL.md 에 toc op 를 적는다', { skip: SKIP, timeout: 240_000 }, async (t) => {
  const JSZip = (await import('jszip')).default;
  const srv = await startServer({ config: { experiments: { agencySkill: true }, agencyEval: { auto: false } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3TocLearn' });
  t.after(() => m.close());
  const ex = await agencyExample();
  const heads = (name) => ex.sections[0].bodyParas.filter((p) => styleOf(ex, p.ref) === name && !ex.text(p.ref).includes('\t')).map((p) => p.ref);
  const source = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(ex), '차례예시.hwpx');
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '차례 서식', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '장 제목', from: heads('&본문제목')[0], peers: heads('&본문제목') }, { name: '절 제목', from: heads('&본문 1.')[0], peers: heads('&본문 1.') }, { name: '항 제목', from: heads('&본문1)')[0] }] }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  const out = JSON.stringify(learned);
  assert.match(out, /차례 1수준/u, out);
  const sid = learned.skills[0].skill.id;
  const zip = await JSZip.loadAsync(Buffer.from((await srv.api('a').res(`/api/chat/skills/${sid}/export`)).data));
  const md = await zip.file(Object.keys(zip.files).find((f) => f.endsWith('SKILL.md'))).async('string');
  const line = md.split('\n').find((l) => l.startsWith('- 차례('));
  assert.ok(line, md.slice(0, 3000));
  assert.match(line, /1수준 = 「장 제목」 → 항목 「차례 1수준」 · 2수준 = 「절 제목」 → 항목 「차례 2수준」 · 3수준 = 「항 제목」 → 항목 「차례 3수준」/u, line);
  const op = JSON.parse(/(\{"op":"toc".*\})\./u.exec(line)[1]);
  assert.deepEqual(op.collect_styles, ['장 제목', { style: '절 제목', level: 2 }, { style: '항 제목', level: 3 }]);
  assert.deepEqual([op.styles.level1, op.styles.level2, op.styles.level3], ['차례 1수준', '차례 2수준', '차례 3수준']);
  const manifest = JSON.parse(await zip.file(Object.keys(zip.files).find((f) => f.endsWith('agency/manifest.json'))).async('string'));
  assert.deepEqual(manifest.toc.levels.map((L) => L.entry), ['차례 1수준', '차례 2수준', '차례 3수준']);
  // 그 op 로 다른(빈) 문서에 차례: 스타일을 들인 뒤 수준마다 그 스타일
  const target = await HwpxDoc.load(fs.readFileSync(BLANK)); target.insertFinalParagraphsAfter(0, 0, ['']);
  const doc = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(target), '차례쓰기.hwpx');
  await srv.api('a')(`/api/docs/${doc.id}/agency-skill`, { method: 'PUT', body: { skill: sid } });
  const rc = assertSaved(await m.edit(doc.id, [
    { op: 'styles', import: {}, apply_now: true },
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: '1장 서론', style: '장 제목' }, { text: '1.1 배경', style: '절 제목' }, { text: '가) 세부', style: '항 제목' }, { text: '2장 결론', style: '장 제목' }] },
    { ...op, after: 's0/p0' },
  ]));
  const A = srv.api('a');
  for (const pid of receiptPids(rc)) { const r = await A.res(`/api/docs/${doc.id}/proposals/${pid}/apply`, { method: 'POST', body: {} }); assert.ok(r.ok || r.status === 409, JSON.stringify(r.data)); }
  const now = await HwpxDoc.load(await A(`/api/docs/${doc.id}/file?kind=working`));
  assert.deepEqual(tocRows(now).filter((x) => /서론|배경|세부|결론/.test(x[0])).map((x) => [x[0], x[1]]), [['1장 서론', '차례 1수준'], ['1.1 배경', '차례 2수준'], ['가) 세부', '차례 3수준'], ['2장 결론', '차례 1수준']]);
});

// ── 2026-12-21 실제 기관 차례 시험 뒤(artifacts/toc-levels-20261221/realtest — 과업내용서·마을기업 시행지침·시험 문서 결과보고서·실문서A 문서) ──
test('엔진 단위(실제 차례 꼴): 줄표 채움 · 쪽을 비운 항목 · 쪽 번호 없는 장 줄 · 앞 빈칸 들여쓰기 · 부호만 다른 본문 제목 · \'제목: 내용\' · 다음 목록 제목에서 끝', async () => {
  const d = await HwpxDoc.load(fs.readFileSync(BLANK));
  d.insertFinalParagraphsAfter(0, 0, ['목     차', 'Ⅰ. 개   요', '  1. 과 업 명 ------------------------ 1', '  2. 과업목적 ------------------------', '  3. 과업기간 ------------------------ 1', '',
    'Ⅱ. 일반사항', '  9. 업무분담 ---------------------- 6', ' 10. 보안대책 ----------------------', '', '표 목차', '<표 1> 가 ---------------- 2', '<표 2> 나 ---------------- 3', '<표 3> 다 ---------------- 4', '',
    'Ⅰ 개요', '1. 과 업 명: 근린공원 조성', '본문', '2. 과업목적', '3. 과업기간', 'Ⅱ. 일반사항', '9. 업무분담', '10. 보안대책']);
  const plan = learnTocPlan(d, []);
  assert.ok(plan, '손으로 친 차례(채움 글자 = 줄표)를 찾는다');
  assert.deepEqual(plan.rows.map((r) => [r.text, r.level]), [['Ⅰ. 개   요', 1], ['1. 과 업 명', 2], ['2. 과업목적', 2], ['3. 과업기간', 2], ['Ⅱ. 일반사항', 1], ['9. 업무분담', 2], ['10. 보안대책', 2]],
    '쪽 번호 없는 장 줄 = 머리 항목, \' 10.\' 은 \'  9.\' 와 같은 수준, \'표 목차\' 에서 끝');
  assert.equal(plan.matched, 7, '\'Ⅰ. 개요\' ↔ \'Ⅰ 개요\'(부호만 다름) · \'1. 과 업 명\' ↔ \'1. 과 업 명: …\'');
  assert.equal(d.text(plan.title), '목     차');
  assert.ok(plan.autoSpecs.some((s) => s.name === '차례 제목'), '바탕글로 둔 차례 제목은 역할로 배운다');
  const L2 = plan.levels.find((L) => L.level === 2);
  assert.ok(L2.leadPt > 0, `앞 빈칸 들여쓰기를 여백으로 옮길 양: ${JSON.stringify(L2)}`);
  // 표지의 짧은 글은 차례 제목 역할로 배우지 않는다
  const c = await HwpxDoc.load(fs.readFileSync(BLANK));
  c.insertFinalParagraphsAfter(0, 0, ['표지', '1. 서론\t1', '2. 본론\t2', '3. 결론\t3', '', '1. 서론', '2. 본론', '3. 결론']);
  assert.ok(!learnTocPlan(c, []).autoSpecs.some((s) => s.name === '차례 제목'));
});

test('서식묶음 skill_save(실제 차례 꼴): 원래 차례 스타일(역할이 아님)도 함께 들이고, 오른쪽 탭 없는 수준 스타일에도 쪽 번호는 오른쪽 — 새 문서 차례가 품질 검사를 통과한다', { skip: SKIP, timeout: 240_000 }, async (t) => {
  const { defineStyle } = await import('../engine/formatting.js');
  const srv = await startServer({ config: { experiments: { agencySkill: true }, agencyEval: { auto: false } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3TocReal' });
  t.after(() => m.close());
  const ex = await HwpxDoc.load(fs.readFileSync(BLANK));
  defineStyle(ex, { name: '기관차례 제목', baseStyle: '바탕글', format: { char: { bold: true, sizePt: 20 }, paragraph: { align: 'CENTER' } } });
  defineStyle(ex, { name: '기관차례 1', baseStyle: '바탕글', format: { char: { bold: true } } });
  defineStyle(ex, { name: '기관차례 2', baseStyle: '바탕글', format: { paragraph: { leftMarginPt: 20 } } });
  const lines = [['목 차', '기관차례 제목'], ['Ⅰ. 개요 ---------- 1', '기관차례 1'], ['1. 과업명 ---------- 1', '기관차례 2'], ['2. 과업목적 ---------- 2', '기관차례 2'], ['Ⅱ. 일반사항 ---------- 3', '기관차례 1'], ['1. 기준 ---------- 3', '기관차례 2'], ['', '바탕글'],
    ['Ⅰ. 개요', '&본문제목'], ['1. 과업명', '&본문 1.'], ['2. 과업목적', '&본문 1.'], ['Ⅱ. 일반사항', '&본문제목'], ['1. 기준', '&본문 1.']];
  ex.insertFinalParagraphsAfter(0, 0, lines.map((x) => x[0]));
  const ids = new Map(ex.formattingCatalog().styles.map((s) => [s.name, String(s.id)]));
  lines.forEach(([text, st], i) => ex.formatRange(`s0/p${i + 1}`, { start: 0, end: [...text].length, styleId: ids.get(st) }));
  const at = (st) => lines.map((x, i) => (x[1] === st ? `s0/p${i + 1}` : null)).filter(Boolean);
  const source = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(ex), '기관차례.hwpx');
  const learned = await m.edit(source.id, [{ op: 'skill_save', name: '기관 차례', instructions: '## 톤앤매너\n- 개조식',
    styles: [{ name: '장 제목', from: at('&본문제목')[0], peers: at('&본문제목') }, { name: '절 제목', from: at('&본문 1.')[0], peers: at('&본문 1.') }] }]);
  assert.deepEqual(learned.failed || [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(Buffer.from((await srv.api('a').res(`/api/chat/skills/${sid}/export`)).data));
  const md = await zip.file(Object.keys(zip.files).find((f) => f.endsWith('SKILL.md'))).async('string');
  const op = JSON.parse(/(\{"op":"toc".*\})\./u.exec(md.split('\n').find((l) => l.startsWith('- 차례(')))[1]);
  assert.deepEqual(op.styles, { title: '기관차례 제목', level1: '기관차례 1', level2: '기관차례 2' }, '수준마다 다른 원래 차례 스타일은 그대로');
  const manifest = JSON.parse(await zip.file(Object.keys(zip.files).find((f) => f.endsWith('agency/manifest.json'))).async('string'));
  assert.deepEqual(manifest.keepStyles.filter((k) => k.toc).map((k) => k.name).sort(), ['기관차례 1', '기관차례 2', '기관차례 제목'], '역할이 아닌 차례 스타일도 함께 들일 스타일로 남긴다');
  const target = await HwpxDoc.load(fs.readFileSync(BLANK)); target.insertFinalParagraphsAfter(0, 0, ['']);
  const doc = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(target), '기관차례쓰기.hwpx');
  const A = srv.api('a');
  await A(`/api/docs/${doc.id}/agency-skill`, { method: 'PUT', body: { skill: sid } });
  const rc = assertSaved(await m.edit(doc.id, [{ op: 'styles', import: {}, apply_now: true },
    { op: 'insert', after: 's0/p0', paragraphs: [{ text: 'Ⅰ. 서론', style: '장 제목' }, { text: '1. 배경', style: '절 제목' }, { text: 'Ⅱ. 결론', style: '장 제목' }] }, { ...op, after: 's0/p0' }]));
  assert.ok(!rc.apply_failed, JSON.stringify(rc.apply_failed));
  for (const pid of receiptPids(rc)) { const r = await A.res(`/api/docs/${doc.id}/proposals/${pid}/apply`, { method: 'POST', body: {} }); assert.ok(r.ok || r.data?.error === 'STATE', JSON.stringify(r.data)); }
  const now = await HwpxDoc.load(await A(`/api/docs/${doc.id}/file?kind=working`));
  assert.deepEqual(tocRows(now).filter((x) => /서론|배경|결론/.test(x[0])).map((x) => [x[0], x[1]]), [['Ⅰ. 서론', '기관차례 1'], ['1. 배경', '기관차례 2'], ['Ⅱ. 결론', '기관차례 1']]);
  const reg = tocRegions(now)[0]; assert.ok(validateTocQuality(now, reg).ok, JSON.stringify(validateTocQuality(now, reg).issues));
});
