// [hwpx-cowork] 2026-12-20 S1 — 문단 머리(자동 번호·글머리)·줄 나눔 설정·문단 테두리가 역할 스타일과 다른 글 문단은 예시 답변(문서 틀의 ops)에서
// 예시 문단을 그대로 옮긴다(engine/agency/frame.js paraBeyondFormat — insert 의 format 은 그 값을 적지 못한다).
// 실제 AI 재시험 18: 학습한 AI 가 문단 번호 1수준인 문단(s0/p595)을 번호 없는 「표 제목」 역할에 묶자 학습은 그 문단의 문단 모양을 남겼는데(다른 꼴 — 영수증 알림),
// 틀이 그 문단을 역할 스타일 + format 으로 적어 되살린 문서에서 문단 번호가 사라졌다(엔진 평가 큰 차이 1). 판 1 로 저장된 frame.json 은 읽을 때 지금 엔진으로
// 다시 짓는다(server/agency-frame.js skillFrameOf — 묶음은 고쳐 쓰지 않는다). 합성 문서만 쓴다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { root, startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { defineStyle, formatParagraphs, styleDefinitions, inspectFormatting, styleHeading } from '../engine/formatting.js';
import { buildFrame, FRAME_VERSION } from '../engine/agency/frame.js';
import { learnAgencyRoles } from '../server/agency-example.js';
import { evaluateSkillArchive } from '../server/agency-eval.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);
const final = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
const TEXTS = ['가상 표 제목 하나', '가상 처리 절차', '가상 본문 첫 문장입니다.', '가상 표 제목 둘', '가상 본문 둘째 문장입니다.', '가상 참고 단계'];

/** 원래 예시(학습 전): p1·p4 = 번호 없는 표 제목 꼴 · p2 = 같은 꼴에 문단 번호 1수준 · p3·p5 = 본문 · p6 = 표 제목 꼴에 '다음 문단과 함께' */
function example() {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const at = doc.sections[0].bodyParas.length - 1;
  doc.insertFinalParagraphsAfter(0, at, TEXTS); final(doc);
  const r = (i) => `s0/p${at + i}`;
  const id = (name) => styleDefinitions(doc).find((s) => s.name === name).id;
  defineStyle(doc, { name: '원래 표 제목', format: { char: { sizePt: 12, bold: true }, paragraph: { align: 'CENTER' } } });
  defineStyle(doc, { name: '원래 번호 제목', format: { char: { sizePt: 12, bold: true }, paragraph: { align: 'CENTER', heading: { type: 'NUMBER', level: 1, start: 1, format: 'DIGIT', pattern: '^1.' } } } });
  defineStyle(doc, { name: '원래 본문', format: { char: { sizePt: 11 } } });
  formatParagraphs(doc, [r(1), r(4), r(6)], { styleId: id('원래 표 제목') });
  formatParagraphs(doc, [r(2)], { styleId: id('원래 번호 제목') });
  formatParagraphs(doc, [r(3), r(5)], { styleId: id('원래 본문') });
  // p6: 표 제목 꼴 + '다음 문단과 함께'(줄 나눔 설정 — insert 의 format 이 적지 못하는 값). 정렬도 바꿔 학습이 그 문단 모양을 남기게(다른 꼴)
  const sec = doc.sections[0]; const { p } = doc.resolve(r(6));
  const open = sec.xml.slice(p.start, sec.xml.indexOf('>', p.start) + 1);
  const pp = /\sparaPrIDRef="([^"]*)"/.exec(open)[1];
  const keep = doc.header.block('paraPr', pp).replace(/(<hh:breakSetting\b[^>]*\skeepWithNext=")[^"]*"/, '$11"').replace(/(<hh:align\b[^>]*\shorizontal=")[^"]*"/, '$1RIGHT"');
  const npp = String(doc.header.addItem('paraProperties', 'paraPr', keep));
  sec.load(sec.xml.slice(0, p.start) + open.replace(/(\sparaPrIDRef=")[^"]*"/, `$1${npp}"`) + sec.xml.slice(p.start + open.length));
  return { doc, r };
}
const SPECS = (r) => [{ name: '가상 표 제목', from: r(1), peers: [r(2), r(4), r(6)] }, { name: '가상 본문', from: r(3), peers: [r(5)] }];
const opsOf = (frame) => frame.regions.flatMap((g) => g.ops);
const insertTexts = (ops) => ops.filter((o) => o.op === 'insert').flatMap((o) => o.paragraphs.map((x) => x.text ?? (x.runs || []).map((u) => u.text).join('')));
const headingAt = (doc, text) => {
  const ref = doc.paragraphs({ nested: false }).find((x) => !x.hidden && x.text === text)?.ref;
  assert.ok(ref, `문단 「${text}」`);
  return styleHeading(doc, { paraPrId: inspectFormatting(doc, ref, { fingerprint: false }).paraPrId });
};

test('엔진: 문단 번호·줄 나눔 설정이 역할 스타일과 다른 글 문단은 예시 문단을 그대로 옮기는 op · 나머지는 역할 스타일 글 넣기 · 알림 한 줄', () => {
  const { doc, r } = example();
  const learned = learnAgencyRoles(doc, [], SPECS(r));
  const kept = learned.applied.kept.find((k) => k.name === '가상 표 제목');
  assert.ok(kept && kept.refs.includes(r(2)) && kept.what.includes('문단 머리'), `학습은 번호 문단의 문단 모양을 남긴다(다른 꼴) — ${JSON.stringify(learned.applied.kept)}`);
  assert.equal(headingAt(doc, '가상 처리 절차').type, 'NUMBER', '학습한 예시의 그 문단은 문단 번호 그대로');
  const frame = buildFrame(doc, { roles: [{ name: '가상 표 제목' }, { name: '가상 본문' }] });
  assert.equal(frame.version, FRAME_VERSION); assert.ok(FRAME_VERSION >= 2, '판 2 부터(지금 판은 engine/agency/frame.js)');
  const ops = opsOf(frame);
  const copies = ops.filter((o) => o.op === 'insert_document');
  const covers = (ref) => copies.some((o) => { const n = (x) => Number(/p(\d+)$/.exec(x)[1]); return n(o.from) <= n(ref) && n(ref) <= n(o.to); });
  assert.ok(covers(r(2)), '문단 번호 문단 = 예시 문단 옮기기(insert_document)');
  assert.ok(covers(r(6)), "'다음 문단과 함께' 문단 = 예시 문단 옮기기");
  const texts = insertTexts(ops);
  assert.ok(!texts.includes('가상 처리 절차') && !texts.includes('가상 참고 단계'), '두 문단은 글 넣기로 적지 않는다');
  for (const t of ['가상 표 제목 하나', '가상 표 제목 둘', '가상 본문 첫 문장입니다.', '가상 본문 둘째 문장입니다.']) assert.ok(texts.includes(t), `「${t}」 은 역할 스타일 글 넣기 그대로`);
  const p4 = ops.filter((o) => o.op === 'insert').flatMap((o) => o.paragraphs).find((x) => x.text === '가상 표 제목 둘');
  assert.equal(p4.style, '가상 표 제목');
  // 옮기는 op 의 fill 에 그 문단 글(새 글로 바꿀 자리)
  const fillOf = copies.find((o) => o.fill?.some((f) => f.with === '가상 처리 절차'));
  assert.ok(fillOf, '옮기는 op 의 fill 에 그 문단 글');
  const note = frame.notes.find((n) => n.includes('역할 스타일과 다른 글 문단') && n.includes('insert_document'));
  assert.match(note || '', /문단 머리·줄 나눔 설정 값이 역할 스타일과 다른 글 문단 2개/);
  assert.match(note, /가상 처리 절차/);
});

test('엔진: 역할 스타일과 문단 머리가 같으면 그대로 글 넣기(번호 있는 역할 스타일의 번호 문단)', () => {
  const { doc, r } = example();
  learnAgencyRoles(doc, [], [{ name: '가상 번호 제목', from: r(2) }, { name: '가상 본문', from: r(3), peers: [r(5)] }]);
  const frame = buildFrame(doc, { roles: [{ name: '가상 번호 제목' }, { name: '가상 본문' }] });
  const item = opsOf(frame).filter((o) => o.op === 'insert').flatMap((o) => o.paragraphs).find((x) => x.text === '가상 처리 절차');
  assert.equal(item?.style, '가상 번호 제목', '문단 머리가 스타일과 같으면 글 넣기(스타일이 번호를 싣는다)');
});

test('임시 서버: 저장한 틀은 지금 판 · 예시 답변 되살리기에서 문단 번호가 남는다 · 낮은 판으로 저장된 옛 틀은 읽을 때 다시 짓는다(지금 판은 저장된 ops)', { timeout: 600000 }, async () => {
  const { doc } = example();
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  let m = null; let archive;
  const at = doc.sections[0].bodyParas.length - TEXTS.length - 1;
  const r = (i) => `s0/p${at + i}`;
  try {
    const ex = await uploadDoc(srv.base, srv.tokens.a, saveDoc(doc), '가상 번호 예시.hwpx');
    m = await connectV3(srv, 'a', { agent: '시험', session: 'paraBeyond1' });
    const saved = await m.edit(ex.id, [{ op: 'skill_save', name: '가상 번호 틀', instructions: '## 톤앤매너\n- 개조식', frame: { regions: [{ from: 's0/p0', name: '본문' }] }, styles: SPECS(r) }]);
    assert.equal(saved.skills[0].saved, true, JSON.stringify(saved).slice(0, 600));
    archive = Buffer.from(await (await fetch(`${srv.base}/api/chat/skills/${saved.skills[0].skill.id}/export`, { headers: { authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer());
  } finally { if (m) await m.close(); await srv.stop(); }
  const zip = await JSZip.loadAsync(archive);
  const framePath = Object.keys(zip.files).find((n) => n.endsWith('agency/frame.json'));
  const frame = JSON.parse(await zip.file(framePath).async('string'));
  assert.equal(frame.version, FRAME_VERSION, '저장한 틀은 지금 판');
  const copy = frame.regions[0].ops.find((o) => o.op === 'insert_document' && o.fill?.some((f) => f.with === '가상 처리 절차'));
  assert.ok(copy, `번호 문단 = 예시 문단 옮기기 — ${JSON.stringify(frame.regions[0].ops).slice(0, 800)}`);

  // 판 1(고치기 전) 꼴의 틀 — 번호 문단을 역할 스타일 글 넣기로 적은 것
  const tamper = async (version) => {
    const z = await JSZip.loadAsync(archive);
    const f = JSON.parse(await z.file(framePath).async('string'));
    const ops = f.regions[0].ops;
    const k = ops.indexOf(ops.find((o) => o.op === 'insert_document' && o.fill?.some((x) => x.with === '가상 처리 절차')));
    const fromN = Number(/p(\d+)$/.exec(ops[k].from)[1]); const toN = Number(/p(\d+)$/.exec(ops[k].to)[1]);
    assert.equal(fromN, toN, '번호 문단 하나만 옮기는 op');
    ops.splice(k, 1, { op: 'insert', after: 's0/p0', paragraphs: [{ style: '가상 표 제목', text: '가상 처리 절차' }] });
    f.version = version;
    z.file(framePath, JSON.stringify(f));
    return Buffer.from(await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  };
  const lostHeading = (res) => res.regions.flatMap((g) => g.diffs).filter((d) => d.kind === 'shape' && !d.minor && /heading/.test(String(d.example)));
  const now = await evaluateSkillArchive(archive, { timeoutMs: 300000, pages: false });
  assert.equal(now.engine.ok, true, now.engine.error);
  assert.equal(now.replay.failed.length, 0, JSON.stringify(now.replay.failed).slice(0, 600));
  assert.deepEqual(lostHeading(now), [], '저장한 틀(지금 판)로 되살리면 문단 번호가 남는다');
  const v1 = await evaluateSkillArchive(await tamper(1), { timeoutMs: 300000, pages: false });
  assert.equal(v1.engine.ok, true, v1.engine.error);
  assert.deepEqual(lostHeading(v1), [], '판 1 틀은 읽을 때 지금 엔진으로 다시 지어 문단 번호가 남는다');
  const v2 = await evaluateSkillArchive(await tamper(FRAME_VERSION), { timeoutMs: 300000, pages: false });
  assert.equal(v2.engine.ok, true, v2.engine.error);
  assert.equal(lostHeading(v2).length, 1, `지금 판 틀은 저장된 ops 그대로(다시 짓지 않는다) — 글 넣기로 적힌 번호 문단은 번호를 잃는다: ${JSON.stringify(v2.regions.flatMap((g) => g.diffs)).slice(0, 600)}`);
});

// 읽을 때 다시 짓는 길(판 1 틀)은 저장 때와 같은 조건(asSaved — 예시 사본에 자리 정보가 없다)이어야 한다: 서버가 연 예시에는 자리 정보(agencySlots)가 실려
// 등록하지 않은 이름 있는 긴 누름틀(넷째 문단까지)을 범위 넣기로 묶지 않아, 저장 때 지은 ops(범위 넣기 하나)와 다른 ops(글 넣기)가 나왔다(실제 AI 재시험 07 영역 3 — 빈 줄 스타일 작은 차이 4 → 8)
const BEGIN = (id, name) => `<hp:ctrl><hp:fieldBegin id="${id}" type="CLICK_HERE" name="${name}" editable="1" dirty="1" zorder="-1" fieldid="${id + 7}" metaTag=""><hp:parameters cnt="3" name=""><hp:integerParam name="Prop">9</hp:integerParam><hp:stringParam name="Command" xml:space="preserve">Clickhere:set:24:Direction:wstring:6:내용을 입력 </hp:stringParam><hp:stringParam name="Direction">내용을 입력</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>`;
const END = (id) => `<hp:ctrl><hp:fieldEnd beginIDRef="${id}" fieldid="${id + 7}"/></hp:ctrl>`;
test('엔진: asSaved — 자리 정보가 실린 예시로 다시 지어도 저장 때(자리 정보 없음)와 같은 ops', () => {
  const doc = loadDoc(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')));
  const at = doc.sections[0].bodyParas.length - 1;
  const lines = ['가상 머리 줄', '가상 안내 첫 문단입니다', '가상 안내 둘째 문단입니다', '가상 안내 셋째 문단입니다', '가상 안내 넷째 문단입니다', '가상 끝 줄'];
  doc.insertFinalParagraphsAfter(0, at, lines); final(doc);
  const r = (i) => `s0/p${at + i}`;
  let x = doc.sections[0].xml;
  x = x.replace(`<hp:t>${lines[1]}</hp:t>`, BEGIN(9101, '가상 안내') + `<hp:t>${lines[1]}</hp:t>`);
  x = x.replace(`<hp:t>${lines[4]}</hp:t>`, `<hp:t>${lines[4]}</hp:t>` + END(9101));
  doc.sections[0].load(x);
  defineStyle(doc, { name: '원래 본문', format: { char: { sizePt: 11 } } });
  const id = styleDefinitions(doc).find((s) => s.name === '원래 본문').id;
  formatParagraphs(doc, lines.map((_, i) => r(i + 1)), { styleId: id });
  learnAgencyRoles(doc, [], [{ name: '가상 본문', from: r(1), peers: lines.slice(1).map((_, i) => r(i + 2)) }]);
  const roles = [{ name: '가상 본문' }];
  const saved = buildFrame(doc, { roles });
  const ranged = (f) => opsOf(f).filter((o) => o.op === 'insert_document').map((o) => `${o.from}..${o.to}`);
  const span = `${r(2)}..${r(5)}`;
  assert.ok(ranged(saved).includes(span), `저장 때: 이름 있는 누름틀이 덮은 네 문단 = 범위 넣기 하나 — ${ranged(saved)}`);
  doc.agencySlots = { names: new Set(), refs: new Map(), fields: new Map() };   // 서버가 연 예시 — 등록한 칸 자리 누름틀 없음
  assert.ok(!ranged(buildFrame(doc, { roles })).includes(span), '자리 정보가 실린 예시는 그 누름틀을 묶지 않는다(서버가 연 예시로 처음 짓는 길 — 예전대로)');
  assert.equal(JSON.stringify(buildFrame(doc, { roles, asSaved: true }).regions), JSON.stringify(saved.regions), 'asSaved = 저장 때와 같은 틀');
});
