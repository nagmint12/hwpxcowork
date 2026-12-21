// [hwpx-cowork] 2026-12-20 H1 — 머리말·꼬리말 글 고치기 = 글 자리만 바꾼다(꼴은 그 머리말 것). 실제 AI 재시험 18(시행지침 서식):
// 예시의 홀수 쪽 머리말은 오른쪽 맞춤·흰 글(문단 모양·글자 모양)로 바탕쪽의 회색 탭 안에 찍히는데, 작성 AI 가 예시 범위를 옮기고
// fill {op:'code', action:'update', code, text} 로 장 이름만 바꾸자 서버가 안 문단을 '머리말' 스타일 새 문단으로 다시 써서(문단 모양·글자 모양을 버림)
// 장 이름이 왼쪽 위 검은 작은 글로 찍히고 탭은 비었다. 합성 예시(실제 기관 문서 아님): 머리말 글이 ① 꼴을 따로 준 안 문단 ② 표 칸 안 문단에 든 꼴.
// 예전 엔진(updateCode 가 늘 '머리말' 스타일 새 문단)에서는 아래 ①②③④⑥ 이 실패한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { root } from './helpers/server.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { editPageLayout } from '../engine/page-layout.js';
import { insertCode, updateCode, listCodes, resolveCode, headerTextSlots, applyCodeOp } from '../engine/codes.js';
import { buildFrame, frameOpsFor } from '../engine/agency/frame.js';
import { formattingCatalog } from '../engine/formatting.js';
import { skillFrameOf, resetFrameCache } from '../server/agency-frame.js';
import os from 'node:os';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
// fill 의 op 항목(부호 고치기 등)은 서버의 제안·반영 길이 원본 사본에 반영한다(server/fill-ops.js) — 임시 폴더의 서비스로
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'h1-header-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const service = new Service({ store: new Store(tmp), hub: { broadcast() {}, broadcastAll() {} }, config: { ai: {}, agents: {}, verify: { pages: false }, experiments: { agencySkill: true } }, ai: { enabled: false } });
const fillOps = service._fillOpsFor({ id: 'h1', meta: { attachments: [] } }, '시험');

const blank = () => loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
const strip = (x) => x.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, '');
const headerXml = (doc, code) => strip(resolveCode(doc, code).entry.xml);
const runsOf = (xml) => [...xml.matchAll(/<hp:run charPrIDRef="(\d+)"><hp:t>([^<]*)<\/hp:t><\/hp:run>/g)].map((m) => [m[1], m[2]]);
const paraOpen = (xml) => /<hp:subList\b[^>]*><hp:p\b[^>]*>/.exec(xml)?.[0].replace(/^<hp:subList\b[^>]*>/, '');

/** 예전 길이 쓰는 스타일(머리말 — 없으면 바탕글)과 다른 문단 모양 하나·글자 모양 셋 — 시험지 문서의 번호표에서 고른다 */
function looks(doc) {
  const cat = formattingCatalog(doc);
  const head = cat.styles.find((s) => s.name === '머리말') || cat.styles.find((s) => String(s.id) === '0');
  const paraPr = cat.paragraphProperties.map((p) => String(p.id)).find((id) => id !== String(head.paraPrId));
  const chars = cat.charProperties.map((c) => String(c.id)).filter((id) => id !== String(head.charPrId)).slice(0, 3);
  return { head, paraPr, chars };
}
/** 머리말 code 의 안 문단을 xml 로 바꾼다(줄 정보 없이) */
function setHeaderBody(doc, code, body) {
  const { sec, entry } = resolveCode(doc, code);
  const a = entry.a;
  const x = sec.xml.slice(a.innerStart, a.elementEnd).replace(/(<hp:subList\b[^>]*>)[\s\S]*(<\/hp:subList>)/, (m, o, c) => `${o}${body}${c}`);
  sec.load(sec.xml.slice(0, a.innerStart) + x + sec.xml.slice(a.elementEnd));
}

/**
 * 합성 예시: 표지(p0) · 1장 시작(p1 — 홀수 쪽 머리말 「Ⅰ. 장 하나」 꼴 있는 안 문단 + 짝수 쪽 머리말 「문서 제목」) · 1장 본문 · 2장 시작(p3 — 홀수 쪽 「Ⅱ. 장 둘」) · 2장 본문
 * · 붙임(p5 — 머리말 글이 1×1 표 칸 안)
 */
function makeExample() {
  let doc = blank();
  doc.insertFinalParagraphsAfter(0, 0, ['', '1장 본문', '', '2장 본문', '', '붙임 본문']);
  doc.insertTableAfter(0, 6, { rows: [['붙임 자료']], headerRows: 0 });   // 표 문단 = s0/p7(머리말 안으로 옮길 본보기)
  if (doc.changes().length) doc.acceptAll();
  doc = loadDoc(saveDoc(doc));
  const { paraPr, chars: [cA, cB, cC] } = looks(doc);
  const odd = (n, name) => `<hp:p id="0" paraPrIDRef="${paraPr}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${cA}"><hp:t>${n}</hp:t></hp:run><hp:run charPrIDRef="${cB}"><hp:t>.</hp:t></hp:run><hp:run charPrIDRef="${cC}"><hp:t> ${name}</hp:t></hp:run></hp:p>`;
  insertCode(doc, 's0/p1', { kind: 'header', apply_to: 'EVEN', text: '문서 제목' });   // 문단 머리에 넣는다 — 뒤에 넣은 홀수 쪽 머리말이 #c0
  insertCode(doc, 's0/p1', { kind: 'header', apply_to: 'ODD', text: 'x' });
  setHeaderBody(doc, 's0/p1#c0', odd('Ⅰ', '장 하나'));
  insertCode(doc, 's0/p3', { kind: 'header', apply_to: 'ODD', text: 'x' });
  setHeaderBody(doc, 's0/p3#c0', odd('Ⅱ', '장 둘'));
  // 붙임: 표 칸 안에 머리말 글(표 문단 s0/p7 을 머리말 안으로 옮긴다)
  insertCode(doc, 's0/p5', { kind: 'header', apply_to: 'ODD', text: 'x' });
  const sec = doc.sections[0]; const t = sec.bodyParas[7];
  const tableP = strip(sec.xml.slice(t.start, t.end));
  sec.load(sec.xml.slice(0, t.start) + sec.xml.slice(t.end));
  setHeaderBody(doc, 's0/p5#c0', tableP);
  return { doc: loadDoc(saveDoc(doc)), paraPr, cA, cB, cC };
}
const EX = makeExample();

test('시험지: 머리말 셋(꼴 있는 홀수 쪽 둘 · 짝수 쪽 · 표 칸 안 글)', () => {
  const hs = listCodes(EX.doc).filter((c) => c.kind === 'header').map((c) => `${c.code} ${c.props.apply_to}`);
  assert.deepEqual(hs, ['s0/p1#c0 ODD', 's0/p1#c1 EVEN', 's0/p3#c0 ODD', 's0/p5#c0 ODD']);
  assert.match(headerXml(EX.doc, 's0/p5#c0'), /<hp:tbl\b[\s\S]*붙임 자료/);
});

test('① 글 고치기는 그 머리말의 문단 모양·스타일·글자 모양을 지킨다(예전: 머리말 스타일 새 문단)', () => {
  const doc = loadDoc(saveDoc(EX.doc));
  updateCode(doc, 's0/p1#c0', { text: 'Ⅲ. 새 장 이름' });
  const x = headerXml(doc, 's0/p1#c0');
  assert.equal(paraOpen(x), paraOpen(headerXml(EX.doc, 's0/p1#c0')), '안 문단 여는 태그(문단 모양·스타일) 그대로');
  const runs = runsOf(x);
  assert.equal(runs.map((r) => r[1]).join(''), 'Ⅲ. 새 장 이름');
  assert.equal(runs[0][0], EX.cA, '바뀐 첫 글자는 옛 첫 글자의 모양');
  assert.equal(runs.at(-1)[0], EX.cC, '같은 뒤 글은 옛 글자 모양');
  assert.ok(runs.every((r) => [EX.cA, EX.cB, EX.cC].includes(r[0])), '모양은 옛 머리말의 것만');
  assert.equal(listCodes(doc).find((c) => c.code === 's0/p1#c0').text, 'Ⅲ. 새 장 이름');
});

test('② 같은 글이면 바이트 그대로(예시 답변의 머리말 줄을 그대로 낸 때) · 되돌려 고치면 옛 꼴 그대로', () => {
  const doc = loadDoc(saveDoc(EX.doc));
  const before = doc.sections[0].xml;
  updateCode(doc, 's0/p3#c0', { text: 'Ⅱ. 장 둘' });
  assert.equal(doc.sections[0].xml, before);
  updateCode(doc, 's0/p3#c0', { text: 'Ⅳ. 다른 장' });
  updateCode(doc, 's0/p3#c0', { text: 'Ⅱ. 장 둘' });
  assert.equal(headerXml(doc, 's0/p3#c0'), headerXml(EX.doc, 's0/p3#c0'), '글을 되돌리면 run 나눔까지 예시와 같다');
});

test('③ 표 칸 안의 머리말 글: 표는 그대로, 칸 글만(칸 문단의 꼴 그대로)', () => {
  const doc = loadDoc(saveDoc(EX.doc));
  const old = headerXml(doc, 's0/p5#c0');
  updateCode(doc, 's0/p5#c0', { text: '붙임 서식' });
  const x = headerXml(doc, 's0/p5#c0');
  assert.match(x, /<hp:tbl\b/, '표가 남는다');
  assert.equal(x.replace(/붙임 서식/, '붙임 자료'), old, '칸 글만 바뀌었다');
  assert.deepEqual(headerTextSlots(doc.sections[0], doc.resolve('s0/p5').p).map((h) => h.text), ['붙임 서식']);
});

test('④ 적용 쪽(apply_to)만 · 여러 줄 · 짝수 쪽 머리말 구분 유지', () => {
  const doc = loadDoc(saveDoc(EX.doc));
  updateCode(doc, 's0/p1#c0', { text: 'Ⅰ. 장 하나\n둘째 줄' });
  const x = headerXml(doc, 's0/p1#c0');
  const opens = [...x.matchAll(/<hp:p\b[^>]*>/g)].map((m) => m[0]);
  assert.equal(opens.length, 2, '줄마다 안 문단');
  assert.ok(opens.every((o) => o === paraOpen(headerXml(EX.doc, 's0/p1#c0'))), '더한 줄도 같은 꼴');
  updateCode(doc, 's0/p1#c0', { apply_to: 'BOTH' });
  assert.equal(listCodes(doc).find((c) => c.code === 's0/p1#c0').props.apply_to, 'BOTH');
  assert.equal(listCodes(doc).find((c) => c.code === 's0/p1#c1').props.apply_to, 'EVEN', '짝수 쪽 머리말은 그대로');
  // 스타일을 준 paragraphs 는 예전 길(그 스타일 — AI 가 고른 꼴)
  updateCode(doc, 's0/p1#c1', { paragraphs: [{ text: '스타일 준 글', style: '바탕글' }] });
  assert.match(headerXml(doc, 's0/p1#c1'), /<hp:p id="0" paraPrIDRef="0" styleIDRef="0"/);
});

const REGIONS = [{ from: 's0/p0', name: '표지' }, { from: 's0/p1', name: '1장' }, { from: 's0/p3', name: '2장' }, { from: 's0/p5', name: '붙임' }];
const documentOf = (aid, ref, o) => (o?.readOnly ? EX.doc : loadDoc(saveDoc(EX.doc)));
const run = (doc, ops) => editPageLayout(doc, frameOpsFor(ops, { attachmentId: 'a1', after: 's0/p0' }), { documentOf, agencySkill: true, fillOps, fillFirst: false });
// 글 = 머리말 안 모든 글(표 칸 안 글 포함 — listCodes 의 text 는 머리말 바로 안 문단 글만)
const allText = (xml) => [...xml.matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map((m) => m[1]).join('');
const headersOf = (doc) => listCodes(doc).filter((c) => c.kind === 'header').map((c) => { const xml = headerXml(doc, c.code).replace(/ id="\d+"/g, ''); return { apply: c.props.apply_to, text: allText(xml), xml }; });

test('⑤ 예시 답변: 영역 첫 넣기의 fill 에 머리말 글 줄 — 그대로 내면 머리말이 예시와 같다', () => {
  const frame = buildFrame(EX.doc, { roles: [], regions: REGIONS });
  const lines = frame.regions.flatMap((r) => r.ops).flatMap((op) => op.fill || []).filter((f) => f.op === 'code');
  assert.deepEqual(lines.map((f) => `${f.code} ${f.text}`), ['s0/p1#c0 Ⅰ. 장 하나', 's0/p1#c1 문서 제목', 's0/p3#c0 Ⅱ. 장 둘', 's0/p5#c0 붙임 자료']);
  const doc = blank();
  run(doc, frame.regions.flatMap((r) => r.ops));
  assert.deepEqual(headersOf(doc), headersOf(EX.doc));
});

test('⑥ 장 이름만 바꾼 예시 답변(실제 AI 가 한 꼴) · 예시에 없는 새 장(같은 장 첫 넣기를 한 번 더) — 머리말 꼴은 예시 것', () => {
  const frame = buildFrame(EX.doc, { roles: [], regions: REGIONS });
  const rename = { 'Ⅰ. 장 하나': 'Ⅰ. 생활정원 개요', 'Ⅱ. 장 둘': 'Ⅱ. 대상지 선정', '문서 제목': '새 사업 시행지침', '붙임 자료': '붙임 관련 서식' };
  const ops = frame.regions.flatMap((r) => r.ops).map((op) => (op.fill ? { ...op, fill: op.fill.map((f) => (f.op === 'code' ? { ...f, text: rename[f.text] ?? f.text } : f)) } : op));
  // 새 장 Ⅲ: 2장 첫 넣기(머리말이 든 범위)를 한 번 더, 머리말 글만 바꾼다
  const ch2 = frame.regions.find((r) => r.name === '2장').ops.find((op) => op.op === 'insert_document');
  ops.splice(ops.length - 1, 0, { ...ch2, fill: ch2.fill.map((f) => (f.op === 'code' ? { ...f, text: 'Ⅲ. 새로 더한 장' } : f)) });
  const doc = blank();
  run(doc, ops);
  const got = headersOf(doc);
  const ex = headersOf(EX.doc);
  const exOdd = ex.find((h) => h.text === 'Ⅱ. 장 둘');
  assert.deepEqual(got.map((h) => `${h.apply} ${h.text}`), ['ODD Ⅰ. 생활정원 개요', 'EVEN 새 사업 시행지침', 'ODD Ⅱ. 대상지 선정', 'ODD Ⅲ. 새로 더한 장', 'ODD 붙임 관련 서식']);
  for (const h of got.filter((x) => x.apply === 'ODD' && /^Ⅰ|^Ⅱ|^Ⅲ/.test(x.text))) {
    assert.equal(paraOpen(h.xml), paraOpen(exOdd.xml), `${h.text}: 예시 홀수 쪽 머리말의 문단 모양`);
    assert.ok(runsOf(h.xml).every((r) => [EX.cA, EX.cB, EX.cC].includes(r[0])), `${h.text}: 예시 머리말의 글자 모양`);
  }
  assert.match(got.at(-1).xml, /<hp:tbl\b/, '표 칸 안 머리말 글은 표째');
});

test('⑦ 예전 frame.json(머리말 글 줄 없음)은 읽을 때 보충한다 — 묶음은 그대로', async () => {
  const frame = buildFrame(EX.doc, { roles: [], regions: REGIONS });
  const old = { ...frame, regions: frame.regions.map((r) => ({ ...r, ops: r.ops.map((op) => (op.fill ? { ...op, fill: op.fill.filter((f) => f.op !== 'code') } : op)) })) };
  const zip = new JSZip();
  zip.file('s/SKILL.md', '---\nname: 시험 서식\n---\n시험');
  zip.file('s/agency/manifest.json', JSON.stringify({ kind: 'agency', styles: [{ name: '시험 본문', example: 1 }] }));
  zip.file('s/agency/frame.json', JSON.stringify(old));
  zip.file('s/agency/example.hwpx', saveDoc(EX.doc));
  const bytes = await zip.generateAsync({ type: 'nodebuffer' });
  const service = { _skillDoc: () => EX.doc, _engine: (f) => f(), masters: null };
  resetFrameCache();
  const got = await skillFrameOf(service, bytes);
  const lines = got.frame.regions.flatMap((r) => r.ops).flatMap((op) => op.fill || []).filter((f) => f.op === 'code');
  assert.deepEqual(lines.map((f) => `${f.code} ${f.text}`), ['s0/p1#c0 Ⅰ. 장 하나', 's0/p1#c1 문서 제목', 's0/p3#c0 Ⅱ. 장 둘', 's0/p5#c0 붙임 자료']);
  resetFrameCache();
});

// [hwpx-cowork] 2026-12-20 H1(H3 에서 넘김) — 본문 여러 문단을 감싼 안내 누름틀의 시작 문단: 틀 보기의 영역 머리에 사실 한 줄(fields). 누름틀이 없으면 칸이 없다
test('⑧ 본문 다섯 문단을 감싼 안내 누름틀의 시작 — 영역 머리 fields 한 줄(없는 skill 은 칸 없음)', async () => {
  const doc = loadDoc(saveDoc(EX.doc));
  const sec = doc.sections[0];
  const b = sec.bodyParas[1]; const e = sec.bodyParas[5];   // s0/p1 ~ s0/p5 를 감싼다
  const begin = '<hp:ctrl><hp:fieldBegin id="91919" type="CLICK_HERE" name="" editable="1" dirty="0" zorder="-1" fieldid="627272811"><hp:parameters cnt="1" name=""><hp:stringParam name="Direction">이곳을 눌러 본문을 씁니다</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>';
  const end = '<hp:ctrl><hp:fieldEnd beginIDRef="91919" fieldid="627272811"/></hp:ctrl>';
  const bRun = sec.xml.indexOf('<hp:run', b.start); const bOpen = sec.xml.indexOf('>', bRun) + 1;
  const eRunEnd = sec.xml.lastIndexOf('</hp:run>', e.end);
  sec.load(sec.xml.slice(0, bOpen) + begin + sec.xml.slice(bOpen, eRunEnd) + end + sec.xml.slice(eRunEnd));
  const withField = loadDoc(saveDoc(doc));
  const frame = buildFrame(withField, { roles: [], regions: REGIONS });
  const zip = async (ex) => { const z = new JSZip(); z.file('s/SKILL.md', '---\nname: 시험 서식\n---\n시험'); z.file('s/agency/manifest.json', JSON.stringify({ kind: 'agency', styles: [{ name: '시험 본문', example: 1 }] })); z.file('s/agency/frame.json', JSON.stringify(frame)); z.file('s/agency/example.hwpx', saveDoc(ex)); return z.generateAsync({ type: 'nodebuffer' }); };
  resetFrameCache();
  const got = await skillFrameOf({ _skillDoc: () => withField, _engine: (f) => f(), masters: null }, await zip(withField));
  assert.deepEqual(got.frame.regions.map((r) => (r.field_starts || []).map((f) => `${f.at}~${f.to}${f.name ? ` ${f.name}` : ''}`)), [[], ['s0/p1~s0/p5'], [], []], '이름 없는 안내 누름틀(예시 본문을 감싼 꼴) — 영역 경계는 그대로');
  resetFrameCache();
  const none = await skillFrameOf({ _skillDoc: () => EX.doc, _engine: (f) => f(), masters: null }, await zip(EX.doc));
  assert.ok(none.frame.regions.every((r) => !('field_starts' in r)), '누름틀이 없으면 칸이 없다');
  resetFrameCache();
});

test('⑨ 새 머리말 넣기(text 만)는 그 자리에 이어지던 같은 쪽 머리말의 꼴 — 본보기가 없으면 예전 길', () => {
  const doc = loadDoc(saveDoc(EX.doc));
  const r = applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'header', apply_to: 'ODD', at: 's0/p4', text: 'Ⅲ. 새로 넣은 장' });
  assert.match(r.label, /본떴다/, '영수증 글에 본보기');
  const x = headerXml(doc, 's0/p4#c0');
  assert.equal(paraOpen(x), paraOpen(headerXml(EX.doc, 's0/p3#c0')), '앞 홀수 쪽 머리말(2장)의 문단 모양');
  assert.deepEqual(runsOf(x).map((r) => r[1]).join(''), 'Ⅲ. 새로 넣은 장');
  assert.ok(runsOf(x).every((r) => [EX.cA, EX.cB, EX.cC].includes(r[0])));
  // 꼬리말은 앞에 이어지던 것이 없다 — 예전 길(바탕글)
  const f = applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'footer', apply_to: 'ODD', at: 's0/p4', text: '꼬리' });
  assert.doesNotMatch(f.label, /본떴다/);
  assert.match(headerXml(doc, listCodes(doc, 's0/p4').find((c) => c.kind === 'footer').code), /<hp:p id="0" paraPrIDRef="0" styleIDRef="0"/);
  // [hwpx-cowork] 2026-12-21 S5 기대값 바꿈 — 표가 든 머리말(붙임 — 표 칸 안 글)도 본뜬다: 표째 옮기고 개체 번호(id)를 새로 매긴다(예전: 번호가 겹칠까 봐 예전 길).
  // 표·그림이 든 본보기의 자세한 시험은 tests/agency_header_objects.test.mjs
  const g = applyCodeOp(doc, { op: 'code', action: 'insert', kind: 'header', apply_to: 'ODD', at: 's0/p6', text: '붙임 둘' });
  assert.match(g.label, /본떴다.*개체 번호를 새로/);
  const gx = headerXml(doc, listCodes(doc, 's0/p6').find((c) => c.kind === 'header').code);
  assert.match(gx, /<hp:tbl\b[\s\S]*붙임 둘/, '표째 옮기고 칸 글만 새 글');
  const tblIds = [...doc.sections[0].xml.matchAll(/<hp:tbl\b[^>]*\sid="(\d+)"/g)].map((m) => m[1]);
  assert.equal(new Set(tblIds).size, tblIds.length, `표 id 가 겹치지 않는다: ${tblIds}`);
});

test('⑩ 쪽 구성 op header {text}(구역 머리말을 새로)도 구역 첫머리에 이어지던 같은 쪽 머리말의 꼴', () => {
  const doc = loadDoc(saveDoc(EX.doc));
  const { paraPr, cA } = EX;
  insertCode(doc, 's0/p0', { kind: 'header', apply_to: 'ODD', text: 'x' });
  const code0 = listCodes(doc, 's0/p0').find((c) => c.kind === 'header').code;   // 구역 첫 문단 — 구역 정의·단 정의 뒤 부호
  setHeaderBody(doc, code0, `<hp:p id="0" paraPrIDRef="${paraPr}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${cA}"><hp:t>표지 머리</hp:t></hp:run></hp:p>`);
  const d2 = loadDoc(saveDoc(doc));
  editPageLayout(d2, [{ op: 'header', section: 0, apply_to: 'ODD', text: '새 구역 머리' }]);
  const h = listCodes(d2).filter((c) => c.kind === 'header' && c.text === '새 구역 머리');
  assert.equal(h.length, 1);
  const x = headerXml(d2, h[0].code);
  assert.match(x, new RegExp(`<hp:p id="0" paraPrIDRef="${paraPr}" styleIDRef="0"`), '구역 첫머리 머리말의 문단 모양');
  assert.deepEqual(runsOf(x), [[cA, '새 구역 머리']]);
  // style 을 주면 그 스타일(예전 길)
  editPageLayout(d2, [{ op: 'header', section: 0, apply_to: 'ODD', text: '스타일 머리', style: '바탕글' }]);
  const y = headerXml(d2, listCodes(d2).find((c) => c.kind === 'header' && c.text === '스타일 머리').code);
  assert.match(y, /<hp:p id="0" paraPrIDRef="0" styleIDRef="0"/);
});
