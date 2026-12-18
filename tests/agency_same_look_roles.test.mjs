// 같은 꼴의 역할(2026-12-14 사용자 지시 — '제목·장 제목·본문·주석이 모두 같은 글꼴·크기(예: Noto Sans KR 11pt)여도 AI 가 가린 역할은 따로 스타일이어야 한다.
// 차례(목차)는 스타일로 모은다. 분리하는지 확인하고 반드시 고친다'). engine/agency/same-look.js · draft.js · style-from.js · frame.js · server/agency-skill.js
//  ① 학습 초안: 같은 꼴 예시를 제목·장 제목·본문·참고로 가르고, 꼴을 함께 쓰는 역할의 문단을 peers 로 적는다(번호 '1.' 제목 줄도)
//  ② 예시 표시: AI 가 from 하나씩만 준 역할도 문단마다 역할을 정한다(글머리·영역 머리·글의 생김) · peers 목록이 먼저 · 가르지 못하면 ambiguous
//  ③ 문서 틀: 예시 답변의 글 문단이 제 역할 스타일로 적힌다(예전: 본문이 '제목' 스타일) · 같은 점수의 역할은 근거로 가른다
//  ④ 임시 서버 skill_save: 영수증 notes · 가르지 못한 문단 = 고칠 수 있는 알림 · 틀린 peers 주소의 오류 자리
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { startServer, uploadDoc, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { formattingCatalogReadOnly } from '../engine/formatting.js';
import { skillDraft } from '../engine/agency/draft.js';
import { defineRoleStyles, markRoleParagraphs } from '../engine/agency/style-from.js';
import { buildFrame } from '../engine/agency/frame.js';
import { textKind, pickSameLook, expandPeerRefs } from '../engine/agency/same-look.js';
import { setAgencySkill } from '../server/agency-flag.js';

setAgencySkill(true);

const LINES = (numbered) => [
  '2027년 도시숲 관리 계획',
  numbered ? '1. 추진 배경' : '추진 배경',
  '도시숲은 미세먼지를 줄이고 여름철 기온을 낮춘다.',
  '도시숲 면적은 해마다 조금씩 늘었다.',
  '※ 자료: 가상 통계',
  numbered ? '2. 추진 내용' : '추진 내용',
  '노후 수목을 바꾸고 관리 인력을 늘린다.',
  '주민 참여 프로그램을 운영한다.',
  '※ 세부 일정은 따로 정한다.',
  numbered ? '3. 향후 계획' : '향후 계획',
  '상반기에 대상지를 고른다.',
  '하반기에 공사를 마친다.',
];
/** 모든 문단이 바탕글 · 같은 문단 모양 · 같은 글자 모양인 예시(s0/p0 = 빈 첫 문단, s0/p1~p12 = LINES) */
function sameLookBytes(numbered = false) {
  const doc = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  doc.insertFinalParagraphsAfter(0, 0, LINES(numbered));
  return Buffer.from(docBytesSync(doc));
}
const open = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
const styleOf = (doc) => { const names = new Map(formattingCatalogReadOnly(doc).styles.map((s) => [String(s.id), s.name])); const sec = doc.sections[0];
  return sec.bodyParas.map((p) => names.get(/styleIDRef="([^"]*)"/.exec(sec.xml.slice(p.start, sec.xml.indexOf('>', p.start)))?.[1] ?? '0')); };
const ROLES4 = [{ name: '틀 제목', from: 's0/p1' }, { name: '틀 장 제목', from: 's0/p2' }, { name: '틀 본문', from: 's0/p3' }, { name: '틀 주석', from: 's0/p5' }];
const WANT = ['바탕글', '틀 제목', '틀 장 제목', '틀 본문', '틀 본문', '틀 주석', '틀 장 제목', '틀 본문', '틀 본문', '틀 주석', '틀 장 제목', '틀 본문', '틀 본문'];

test('같은 꼴 근거: 글의 생김 · 고르기 차례 · peers 목록 풀기', () => {
  assert.equal(textKind('추진 배경'), 'head'); assert.equal(textKind('도시숲 면적은 해마다 조금씩 늘었다.'), 'sentence'); assert.equal(textKind('관리 인력을 늘린다'), 'sentence');
  const R = (name, ev) => ({ name, ev: { mark: '', kind: 'head', head: null, firstOnly: false, listed: false, ...ev } });
  const title = R('제목', { firstOnly: true }); const chap = R('장 제목'); const body = R('본문', { kind: 'sentence' });
  assert.equal(pickSameLook({ mark: '', kind: 'head', head: null }, [title, chap, body]).role, chap, '문서 첫 글 하나뿐인 역할은 넓히지 않는다');
  assert.equal(pickSameLook({ mark: '', kind: 'sentence', head: null }, [title, chap, body]).role, body);
  assert.equal(pickSameLook({ mark: '※', kind: 'head', head: null }, [title, chap, body]).candidates.length, 0, '글머리가 맞는 역할이 없으면 가르지 않는다');
  // 문단을 적은 역할(listed)에는 적지 않은 문단을 넓히지 않는다 · 영역 머리가 생김보다 먼저
  const chapL = R('장 제목', { listed: true, head: true }); const bodyH = R('본문', { kind: 'sentence', head: false });
  assert.equal(pickSameLook({ mark: '', kind: 'head', head: false }, [chapL, bodyH]).role, bodyH);
  assert.deepEqual(pickSameLook({ mark: '', kind: 'sentence', head: null }, [R('본문'), R('본문 2')].map((r) => ({ ...r, ev: { ...r.ev, kind: 'sentence' } }))).candidates.map((r) => r.name), ['본문', '본문 2']);
  assert.deepEqual(expandPeerRefs(['s0/p6', 's0/p11..s0/p13', 's0/p6', 's0/p3/n1']).refs, ['s0/p6', 's0/p11', 's0/p12', 's0/p13', 's0/p3/n1']);
  assert.match(expandPeerRefs(['s0/p9..s0/p3']).why, /끝이 시작보다 앞/);
  assert.match(expandPeerRefs(['s0/p1..s1/p3']).why, /같은 구역/);
  // 검증 지적: 아주 큰 범위도 400개가 차면 멈추고 넘친 수를 알린다(예전: 한 항목에 7초 — 서버가 멈춤)
  const t0 = Date.now(); const big = expandPeerRefs(['s0/p0..s0/p100000000', 's0/p5']);
  assert.ok(Date.now() - t0 < 500); assert.equal(big.refs.length, 400); assert.equal(big.cut, 100000001 - 400 + 0);
});

test('학습 초안: 같은 꼴 예시를 제목·장 제목·본문·참고로 가르고 꼴을 함께 쓰는 역할의 문단을 peers 로 적는다', () => {
  for (const numbered of [false, true]) {
    const d = skillDraft(open(sameLookBytes(numbered)), { name: '틀' });
    const styles = d.skill_save.styles.map((s) => [s.name.replace(/^틀 /u, ''), s.from, s.peers || null]);
    assert.deepEqual(styles.map((s) => s[1]), ['s0/p1', 's0/p2', 's0/p3', 's0/p5'], JSON.stringify(styles));
    assert.equal(styles[0][0], '제목');
    assert.equal(styles[1][0], numbered ? '0수준' : '장 제목', '본문과 같은 꼴의 제목 줄도 따로 역할');
    assert.deepEqual(styles[1][2], ['s0/p6', 's0/p10']);
    assert.equal(styles[2][0], '본문'); assert.equal(styles[2][2], null, '그 꼴에서 문단이 가장 많은 역할은 적지 않는다');
    assert.equal(styles[3][0], '참고'); assert.deepEqual(styles[3][2], ['s0/p9']);
  }
});

test('예시 표시: from 하나씩만 준 역할도 문단마다 역할을 정한다 · peers 목록이 먼저 · 가르지 못하면 ambiguous', () => {
  // (가) 영역 머리 없이 — 글머리·글의 생김·문서 첫 글
  let doc = open(sameLookBytes());
  let made = defineRoleStyles(doc, ROLES4); const decided = []; const ambiguous = [];
  markRoleParagraphs(doc, made, { ambiguous, decided });
  assert.deepEqual(styleOf(doc), WANT);
  assert.equal(ambiguous.length, 0); assert.deepEqual(decided.map((x) => x.ref).sort(), ['s0/p10', 's0/p11', 's0/p12', 's0/p4', 's0/p6', 's0/p7', 's0/p8']);
  // (나) 영역 머리(AI 가 준 frame.regions)가 있으면 짧은 본문 줄도 본문 — '주민 참여 프로그램 운영'(문장 끝 없음)
  const bytes = (() => { const d = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
    d.insertFinalParagraphsAfter(0, 0, LINES(false).map((t) => (t === '주민 참여 프로그램을 운영한다.' ? '주민 참여 프로그램 운영' : t))); return Buffer.from(docBytesSync(d)); })();
  doc = open(bytes); made = defineRoleStyles(doc, ROLES4);
  markRoleParagraphs(doc, made, { heads: new Set(['s0/p1', 's0/p2', 's0/p6', 's0/p10']) });
  assert.deepEqual(styleOf(doc), WANT);
  // (다) peers 목록이 먼저 — 본문 p4 를 '틀 보충'으로 적으면 그 문단만 그 역할, 나머지 본문은 그대로
  doc = open(sameLookBytes()); made = defineRoleStyles(doc, [...ROLES4, { name: '틀 보충', from: 's0/p8', peers: ['s0/p4'] }]);
  markRoleParagraphs(doc, made);
  const got = styleOf(doc); assert.equal(got[4], '틀 보충'); assert.equal(got[8], '틀 보충'); assert.equal(got[7], '틀 본문'); assert.equal(got[11], '틀 본문');
  // (라) 근거로 가르지 못함(본문 꼴 역할 둘 — 둘 다 문장) → 표시하지 않고 ambiguous
  doc = open(sameLookBytes()); made = defineRoleStyles(doc, [...ROLES4, { name: '틀 본문 2', from: 's0/p4' }]);
  const unsure = []; markRoleParagraphs(doc, made, { ambiguous: unsure });
  assert.deepEqual(unsure.map((x) => x.ref), ['s0/p7', 's0/p8', 's0/p11', 's0/p12']);
  assert.deepEqual(unsure[0].roles.sort(), ['틀 본문', '틀 본문 2']);
  assert.equal(styleOf(doc)[7], '바탕글');
  // (마) 검증 지적: 글머리까지 같은 역할 둘(※ 둘)이 peers 를 적지 않으면 자동 표본이 두 역할에 똑같이 잡힌다 — '둘 다 peers 에 적음'이 아니라 근거로 가른다
  const d2 = new HwpxDoc(containerFromBytesSync(fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'))));
  d2.insertFinalParagraphsAfter(0, 0, [...LINES(false), '※ 추가 안내는 공고문을 본다.']);
  doc = open(Buffer.from(docBytesSync(d2))); made = defineRoleStyles(doc, [...ROLES4, { name: '틀 주석 2', from: 's0/p9' }]);
  const notes2 = []; const sure2 = []; markRoleParagraphs(doc, made, { ambiguous: notes2, decided: sure2 });
  assert.ok(!notes2.some((x) => x.why === 'listed'), JSON.stringify(notes2));
  assert.deepEqual(sure2.find((x) => x.ref === 's0/p13'), { ref: 's0/p13', role: '틀 주석 2' });   // 문장 → 문장 표본의 역할(p9)
  assert.equal(styleOf(doc)[13], '틀 주석 2');
  assert.equal(styleOf(doc)[5], '틀 주석'); assert.equal(styleOf(doc)[9], '틀 주석 2');
});

test('문서 틀: 예시 답변의 글 문단이 제 역할 스타일로 적히고 수준이 맞다(예전: 본문이 「제목」 스타일 · 2·3번째 장 제목이 1수준)', () => {
  const doc = open(sameLookBytes()); const made = defineRoleStyles(doc, ROLES4);
  const regions = [{ from: 's0/p1', name: '머리' }, { from: 's0/p2', name: '배경' }, { from: 's0/p6', name: '내용' }, { from: 's0/p10', name: '계획' }];
  markRoleParagraphs(doc, made, { heads: new Set(regions.map((r) => r.from)) });
  const frame = buildFrame(doc, { roles: made.map((s) => ({ name: s.name })), regions });
  const paras = frame.regions.flatMap((r) => r.ops.flatMap((o) => (o.paragraphs || []).filter((p) => p.text || p.runs).map((p) => p.style)));
  assert.deepEqual(paras, WANT.slice(1));
  assert.deepEqual(frame.regions.slice(2).map((r) => r.flow.map((f) => `${f.level}:${f.role}${f.n > 1 ? `×${f.n}` : ''}`).join(' ')),
    ['0:틀 장 제목 1:틀 본문×2 2:틀 주석', '0:틀 장 제목 1:틀 본문×2 2:틀 주석', '0:틀 장 제목 1:틀 본문×2']);
  // 표시가 안 된 예시(예전 묶음 — 역할 스타일은 from 문단에만)도 같은 점수의 역할을 근거로 가른다
  const old = open(sameLookBytes()); const made2 = defineRoleStyles(old, ROLES4);
  markRoleParagraphs(old, made2.map((s) => ({ ...s, onlySample: true, peers: [s.from] })));   // from 문단만 표시(예전 '추측하지 않는다' 꼴)
  const f2 = buildFrame(old, { roles: made2.map((s) => ({ name: s.name })), regions });
  assert.deepEqual(f2.regions.flatMap((r) => r.ops.flatMap((o) => (o.paragraphs || []).filter((p) => p.text || p.runs).map((p) => p.style))), WANT.slice(1));
});

test('임시 서버 skill_save: 서버가 정한 문단을 알리고 · 가르지 못한 문단은 고칠 수 있는 알림 · 틀린 peers 주소의 오류 자리', { timeout: 300000 }, async () => {
  const srv = await startServer({ ai: 'mock', config: { experiments: { agencySkill: true } } });
  const clients = [];
  try {
    const ex = await uploadDoc(srv.base, srv.tokens.a, sameLookBytes(), '같은 꼴 예시.hwpx');
    const m = await connectV3(srv, 'a', { agent: '시험', session: 'sameLook1' }); clients.push(m);
    // 초안 그대로 저장 → 예시 사본의 문단마다 역할 스타일
    const draft = await m.read(ex.id, { view: 'skill_draft' });
    assert.ok(draft.skill_save.styles.some((s) => Array.isArray(s.peers)), '초안이 peers 를 적는다');
    const saved = await m.edit(ex.id, [{ ...draft.skill_save, name: '같은 꼴 틀' }]);
    const rec = saved.skills[0]; assert.equal(rec.saved, true, JSON.stringify(saved).slice(0, 500));
    assert.ok(!rec.fixable_notes, JSON.stringify(rec.notes));
    const bundle = await (await fetch(`${srv.base}/api/chat/skills/${rec.skill.id}/export`, { headers: { authorization: `Bearer ${srv.tokens.a}` } })).arrayBuffer();
    const zip = await JSZip.loadAsync(Buffer.from(bundle));
    const example = open(Buffer.from(await zip.file(Object.keys(zip.files).find((n) => n.endsWith('agency/example.hwpx'))).async('nodebuffer')));
    const want = ['바탕글', '제목', '장 제목', '본문', '본문', '참고', '장 제목', '본문', '본문', '참고', '장 제목', '본문', '본문'];
    assert.deepEqual(styleOf(example).map((n) => n.replace(/^같은 꼴 예시 /u, '')), want);
    const frame = JSON.parse(await zip.file(Object.keys(zip.files).find((n) => n.endsWith('agency/frame.json'))).async('string'));
    assert.deepEqual(frame.regions.flatMap((r) => r.ops.flatMap((o) => (o.paragraphs || []).filter((p) => p.text || p.runs).map((p) => p.style.replace(/^같은 꼴 예시 /u, '')))), want.slice(1));
    // from 하나씩만 → 서버가 정한 문단을 notes 로 알린다(고칠 알림은 아님)
    const s2 = await m.edit(ex.id, [{ op: 'skill_save', name: '같은 꼴 틀 2', instructions: '## 톤앤매너\n- 개조식', styles: ROLES4 }]);
    assert.ok(s2.skills[0].notes.some((n) => /같은 꼴.*서버가 글머리·영역 머리/u.test(n) && n.includes('「틀 장 제목」 s0/p6 · s0/p10')), JSON.stringify(s2.skills[0].notes));
    assert.ok(!s2.skills[0].fixable_notes);
    // 가르지 못함 → 고칠 수 있는 알림(그 문단과 후보 역할)
    const s3 = await m.edit(ex.id, [{ op: 'skill_save', name: '같은 꼴 틀 3', instructions: '## 톤앤매너\n- 개조식', styles: [...ROLES4, { name: '틀 본문 2', from: 's0/p4' }] }]);
    assert.equal(s3.skills[0].fixable_notes, 1);
    assert.ok(s3.skills[0].notes.some((n) => /역할을 정하지 못한 예시 문단 4개: s0\/p7\(「틀 본문」·「틀 본문 2」\)/u.test(n) && n.includes('peers')), JSON.stringify(s3.skills[0].notes));
    // 틀린 peers 주소 → 스타일 이름·주소가 든 오류
    const bad = await m.edit(ex.id, [{ op: 'skill_save', name: '같은 꼴 틀 4', instructions: 'x', styles: [{ name: '틀 장 제목', from: 's0/p2', peers: ['s0/p99'] }] }]);
    const why = JSON.stringify(bad.failed || bad.error || bad);
    assert.ok(bad.failed?.length && /「틀 장 제목」/u.test(why) && /s0\/p99/u.test(why), why.slice(0, 600));
  } finally { for (const c of clients) await c.close?.(); await srv.stop?.(); }
});
