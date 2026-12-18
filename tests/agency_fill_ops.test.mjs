// skeleton·insert_document 의 fill 에 edit 의 op 를 그대로(2026-12-11 사용자 지시 — 'fill 을 유지하되 기존 작업을 모두 적용할 수 있게. fill 이라서 다른 방법이 있어서는 안 된다').
// fill 항목 = 글 바꾸기 {find, with, occurrence?} 또는 edit.ops 와 같은 JSON 의 op 하나(주소 = 원본 — 뼈대·예시 HWPX — 의 주소).
//  · 서버가 넣기 전 원본 사본에 같은 제안·반영 길(_proposeCore·_orderedApplier — server/fill-ops.js)로 op 를 반영하고, 그다음 글 바꾸기 항목을 그 사본에서 찾는다
//  · op 별: replace(주소 통째·일부 + 줄바꿈 나눔)·replace_all·delete_paragraphs·move_paragraphs·format·table_edit·memo·alternatives·fill(누름틀)
//  · 글 바꾸기: 같은 글 여러 곳 + occurrence 없음 → 영수증 fill_notes, 문단 일부 + 줄바꿈 → replace 처럼 문단 나눔, fill:[] 는 받음
// 원본은 시험 도우미가 엔진으로 만든 기관 서식 예시(실제 기관 문서 아님)와 빈 서식에 쓴 줄.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { HwpxDoc } from '../engine/doc.js';
import { docBytesSync, containerFromBytesSync } from '../engine/toc.js';
import { parseOps } from '../server/mcp2/ops.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { editPageLayout } from '../engine/page-layout.js';
import { buildSkeleton } from '../engine/agency/skeleton.js';
import { applyFill } from '../engine/agency/snippet.js';
import { listFields } from '../engine/fields.js';
import { makeAgency, loadDoc, saveDoc } from './helpers/agency-fixtures.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { assertSaved, receiptPids } from './helpers/feat3-tbl-util.mjs';
import { fixture, startServer, uploadDoc } from './helpers/server.mjs';
// [2026-12-13] 예시 범위 넣기(insert_document {resource|from|to|fill})는 op 하나 = 제안 하나 — 영수증이 structure 가 아니라 saved 의 그 op 줄에 온다
const lay = (o) => o?.structure || (o?.saved || []).find((x) => x && (x.result || x.labels)) || (o?.layout || [])[0];


const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
const load = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const bodyTexts = (doc) => doc.sections.flatMap((s, si) => s.bodyParas.map((_, i) => doc.text(`s${si}/p${i}`, 'final')));
const withLines = (texts) => { const doc = load(blankBytes()); doc.insertFinalParagraphsAfter(0, 0, texts); return Buffer.from(docBytesSync(doc)); };

setAgencySkill(true);

function setup(t, { bytes = blankBytes() } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fill-ops-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'fill.hwpx', bytes, by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '예시 범위를 새 내용으로 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const upload = async (service, docId, rid, name, bytes) => String((await service.addRequestFile(docId, { rid, sourceFileId: `local:${crypto.createHash('sha256').update(bytes).digest('hex')}`, name, bytes }, user, AGENT)).aid);
/** 엔진 시험용 fill 반영 함수 — 서버의 같은 길(server/fill-ops.js) */
const fillOpsOf = (service) => service._fillOpsFor({ id: 'engine-test', meta: { attachments: [] } }, '시험');

test('insert_document: fill 의 op(주소 통째 바꿈·일부 바꿈 줄바꿈 나눔·replace_all·지우기·옮기기·서식·표 고치기·메모·누름틀 글 바꾸기)를 원본 사본에 — 제안·반영까지', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t);
  const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '예시.hwpx', makeAgency('A').bytes);
  // 원본 주소(read(view='text', id=aid) 가 보이는 그대로): p2 □ 추진 배경 · p3 ○ 시험 운영 … · p4 - 대상 기관 … · p5 ※ 세부 … · p6 □ 주요 내용 · p7 ○ 신청 절차 … · p8 - 온라인 …
  //   · p9 ○ 처리 기간 단축 · p10 - 평균 10일 → 5일 · p11 □ 향후 계획 · p12 ○ 2026. 7. 1. 전면 시행 · p13 표(4×3)
  const fill = [
    { op: 'replace', at: 's0/p2', whole: true, with: '□ 새 사업 배경' },
    { op: 'replace', at: 's0/p3', find: '제도 개선 과제를 정리함', with: '첫째 과제를 정리함\n둘째 과제를 정리함' },
    { op: 'replace_all', find: '단계', with: '걸음' },
    { op: 'delete_paragraphs', at: 's0/p5' },
    { op: 'move_paragraphs', at: 's0/p11', after: 's0/p12' },
    { op: 'format', at: 's0/p4', char: { bold: true } },
    { op: 'table_edit', table: 's0/p13#t0', ops: [{ op: 'insert_rows', row: 3, values: [['비용', '100', '80']] }] },
    { op: 'memo', at: 's0/p7', find: '신청 절차', text: '줄인 단계 수 확인' },
    { find: '평균 10일', with: '평균 7일' },
  ];
  const op = { op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p2', to: 's0/p13', fill };
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [op] }, user, AGENT);
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, JSON.stringify(dry.failed || dry.apply_failed));
  const out = await service.agentEdit(docId, { rid, ops: [op] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const rep = lay(out).result[0];
  assert.match(rep.fill_ops, /fill 의 op 8개/u, JSON.stringify(rep));
  assert.match(rep.fill_memos || '', /메모 1개/u, JSON.stringify(rep));
  await service.applyProposal(docId, lay(out).pid, user);
  const doc = await store.doc(docId);
  const texts = bodyTexts(doc);
  assert.deepEqual(texts.slice(1, 12), [
    '□ 새 사업 배경',
    '○ 시험 운영 결과를 바탕으로 첫째 과제를 정리함', '둘째 과제를 정리함',
    '- 대상 기관 12곳, 기간 3개월',
    '□ 주요 내용',
    '○ 신청 절차를 4걸음에서 2걸음로 줄임',
    '- 온라인 신청 비율 45% → 70% 목표',
    '○ 처리 기간 단축',
    '- 평균 7일 → 5일',
    '○ 2026. 7. 1. 전면 시행',
    '□ 향후 계획',
  ], texts.join(' | '));
  const table = doc.tables().at(-1);
  assert.equal(table.rows, 5, '표 고치기로 늘린 줄');
  assert.deepEqual(table.cells.filter((c) => c.row === 4).map((c) => c.text), ['비용', '100', '80'], 'row 3 아래(position 기본 below)');
  assert.ok(table.cells.some((c) => c.text === '4걸음'), 'replace_all 은 표 칸까지');
  // 나눈 둘째 줄은 같은 문단 모양·스타일
  const open = (i) => { const s = doc.sections[0]; const p = s.bodyParas[i]; return / styleIDRef="\d+"/.exec(s.xml.slice(p.start, s.xml.indexOf('>', p.start)))[0]; };
  assert.equal(open(2), open(3));
  // 서식: 넣은 p4(원래 s0/p4) 글자 굵게
  const { inspectFormatting } = await import('../engine/formatting.js');
  const f4 = inspectFormatting(doc, 's0/p4', { fingerprint: false });
  assert.ok(f4.runs.length && f4.runs.every((r) => r.char.bold), JSON.stringify(f4.runs.map((r) => [r.text, r.char.bold])));
  // 메모: 넣은 문단에 다시 달렸다(넣기는 원본 메모를 지운다 — fill 의 메모만 다시 단다)
  const memo = doc.memos().find((m) => m.text === '줄인 단계 수 확인');
  assert.ok(memo, JSON.stringify(doc.memos()));
  assert.equal(memo.ref, 's0/p6'); assert.equal(memo.anchorText, '신청 절차');
  assert.doesNotMatch(doc.sections.map((s) => s.xml).join(''), /coworkFill/u, '임시 표지는 남지 않는다');
});

test('insert_document: fill 누름틀 op · alternatives = 첫 안을 넣고 모든 안을 메모로', { timeout: 60000 }, async (t) => {
  const { store, service, docId } = setup(t);
  const rid = await request(service, docId);
  const seed = fs.readFileSync(path.join(root, 'tests', 'fixtures', 'field_fill_seed.hwpx'));
  const fields = listFields(load(seed));
  assert.ok(fields.length >= 2, '시험지 누름틀');
  const aid = await upload(service, docId, rid, '양식.hwpx', seed);
  const name = fields[0].name;
  const out = await service.agentEdit(docId, { rid, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, fill: [
    { op: 'fill', fields: [{ name, value: '홍길동', occurrence: 0 }] },
  ] }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  await service.applyProposal(docId, lay(out).pid, user);
  const doc = await store.doc(docId);
  const got = listFields(doc).find((f) => f.name === name && f.occurrence === 0);
  assert.equal(got?.value, '홍길동', JSON.stringify(listFields(doc)));

  const rid2 = await request(service, docId);
  const aid2 = await upload(service, docId, rid2, '줄.hwpx', withLines(['첫 문장입니다', '둘째 문장']));
  const out2 = await service.agentEdit(docId, { rid: rid2, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: aid2, fill: [
    { op: 'alternatives', at: 's0/p1', find: '첫 문장', options: [{ text: '가안 문장', reason: '짧다' }, { text: '나안 문장' }] },
  ] }] }, user, AGENT);
  assert.ok(!out2.failed?.length, JSON.stringify(out2.failed));
  await service.applyProposal(docId, lay(out2).pid, user);
  const d2 = await store.doc(docId);
  assert.equal(bodyTexts(d2)[1], '가안 문장입니다');
  const m = d2.memos().find((x) => /나안 문장/.test(x.text));
  assert.ok(m && /1안: 가안 문장 — 짧다/.test(m.text), JSON.stringify(d2.memos()));
});

test('글 바꾸기: 같은 글 여러 곳 + occurrence 없음 → 영수증 fill_notes · fill:[] 받음', { timeout: 60000 }, async (t) => {
  const { service, docId } = setup(t);
  const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '줄.hwpx', withLines(['- 대상 기관', '- 대상 기관', '끝']));
  const empty = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p1', to: 's0/p3', fill: [] }] }, user, AGENT);
  assert.ok(!empty.failed?.length && !empty.apply_failed?.length, JSON.stringify(empty.failed || empty.apply_failed));
  const out = await service.agentEdit(docId, { rid, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p1', to: 's0/p3', fill: [{ find: '대상 기관', with: '새 기관' }] }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  assert.match(JSON.stringify(lay(out).result[0].fill_notes), /fill\[0\] 「대상 기관」: 범위에 2곳 — 1곳만 바꾸고 occurrence 2 자리는 원본 글 그대로/u, JSON.stringify(lay(out).result));
});

// [hwpx-cowork] 2026-12-11 사용자 결정 '영수증 알림' — 원문과 같은 글 바꾸기 op 는 호출 전체 오류(SAME)가 아니라 건너뛰고 fill_notes 에(실험 9)
test('fill 의 op: 원문과 같은 바꾸기(일부·통째)는 건너뛰고 영수증 fill_notes — 다른 op 는 그대로 반영', { timeout: 60000 }, async (t) => {
  const { store, service, docId } = setup(t);
  const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '줄.hwpx', withLines(['연구개발과제명', '- 대상 기관', '끝 줄']));
  const fill = [
    { op: 'replace', at: 's0/p1', find: '연구개발과제명', with: '연구개발과제명' },
    { op: 'replace', at: 's0/p3', whole: true, with: '끝 줄' },
    { op: 'replace', at: 's0/p2', find: '대상 기관', with: '새 기관' }];
  const ops = [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p1', to: 's0/p3', fill }];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, AGENT);
  assert.ok(!dry.failed?.length && !dry.apply_failed?.length, JSON.stringify(dry.failed || dry.apply_failed));
  const out = await service.agentEdit(docId, { rid, ops }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const notes = JSON.stringify(lay(out).result[0].fill_notes);
  assert.match(notes, /fill\[0\] replace: 원문과 같아 건너뜀/u, JSON.stringify(lay(out).result));
  assert.match(notes, /fill\[1\] replace: 원문과 같아 건너뜀/u, notes);
  assert.doesNotMatch(notes, /fill\[2\]/u, notes);
  await service.applyProposal(docId, lay(out).pid, user);
  const texts = bodyTexts(await store.doc(docId));
  assert.ok(texts.includes('연구개발과제명') && texts.includes('- 새 기관') && texts.includes('끝 줄'), JSON.stringify(texts));
});

test('엔진: 문단 일부 + 줄바꿈 = replace 처럼 문단 나눔(꼬리는 둘째 문단 끝으로) · 합쳐진 문단·개체만 든 문단은 까닭과 함께', () => {
  const doc = load(withLines(['○ 앞 첫 항목 뒤']));
  applyFill(doc, [{ find: '첫 항목', with: '가\n나\n다' }]);
  assert.deepEqual(bodyTexts(doc).slice(1), ['○ 앞 가', '나', '다 뒤']);
  const whole = load(withLines(['첫 줄']));
  applyFill(whole, [{ find: '첫 줄', with: '가\n나' }]);
  assert.deepEqual(bodyTexts(whole).slice(1), ['가', '나'], '문단 글 전체면 예전처럼 같은 모양의 문단을 늘린다');
});

test('엔진: 뼈대 fill 의 op — 표 고치기(edits 와 함께)·지우기·주소 통째 바꿈·메모, 뼈대 표 열쇠와 codes 는 op 뒤의 자리를 따라간다', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fill-ops-e-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = new Service({ store: new Store(dir), hub: { broadcast() {}, broadcastAll() {} }, config: { ai: {}, agents: {}, verify: { pages: false }, experiments: { agencySkill: true } }, ai: { enabled: false } });
  const ex = load(makeAgency('A').bytes);
  const body = buildSkeleton(ex, { from: 's0/p2', to: 's0/p6' }).bytes;   // p1 □ 추진 배경 · p2 ○ … · p3 - … · p4 ※ … · p5 □ 주요 내용
  const table = buildSkeleton(ex, { from: 's0/p13' }).bytes;               // p1 표(4×3)
  const spec = (resource, extra) => ({ op: 'skeleton', after: 's0/p0', attachment_id: 'a1', name: '본문', resource, ...extra });
  const doc = load(blankBytes());
  const r = editPageLayout(doc, [spec('agency/skeletons/skeleton-1.hwpx', { fill: [
    { op: 'delete_paragraphs', at: 's0/p4' },
    { op: 'replace', at: 's0/p5', whole: true, with: '□ 바꾼 머리' },
    { op: 'replace', at: 's0/p2', find: '시험 운영', with: '첫 운영\n둘째 운영' },
    { op: 'memo', at: 's0/p1', find: '추진 배경', text: '배경 글 확인' },
    { find: '대상 기관 12곳', with: '대상 기관 3곳' },
  ], codes: [{ at: 's0/p5', kind: 'bookmark', name: '머리' }] })], { agencySkill: true, documentOf: () => load(body), fillOps: fillOpsOf(service), fillFirst: false });
  assert.deepEqual(bodyTexts(doc).slice(1), ['□ 추진 배경', '○ 첫 운영', '둘째 운영 결과를 바탕으로 제도 개선 과제를 정리함', '- 대상 기관 3곳, 기간 3개월', '□ 바꾼 머리']);
  assert.match(r.reports[0].fill_ops, /fill 의 op 4개/u);
  assert.equal(r.reports[0].fill_memos, 1);
  const memo = doc.memos().find((m) => m.text === '배경 글 확인');
  assert.deepEqual([memo?.ref, memo?.anchorText, memo?.author], ['s0/p1', '추진 배경', '시험'], JSON.stringify(doc.memos()));
  assert.equal(r.reports[0].coded[0].at, 's0/p5', 'codes 의 뼈대 주소(s0/p5)는 op 가 문단을 늘리고 지운 뒤의 자리로');
  const t2 = load(blankBytes());
  const r2 = editPageLayout(t2, [spec('agency/skeletons/skeleton-2.hwpx', { fill: [
    { op: 'table_edit', table: 's0/p1#t0', ops: [{ op: 'delete_rows', rows: [3] }] },
    { op: 'replace', at: { table: 's0/p1#t0', row: 1, col: 0 }, find: '신청 단계', with: '신청 걸음' },
  ], edits: [{ table: 's0/p1#t0', ops: [{ op: 'insert_rows', row: 2, values: [['비용', '1', '2']] }] }] })], { agencySkill: true, documentOf: () => load(table), fillOps: fillOpsOf(service), fillFirst: false });
  const [tt] = t2.tables();
  assert.deepEqual([tt.rows, tt.cols], [4, 3], '4줄 − fill 의 줄 지우기 1 + edits 의 줄 넣기 1');
  assert.deepEqual(tt.cells.filter((c) => c.col === 0).map((c) => c.text), ['구분', '신청 걸음', '처리 기간', '비용']);
  assert.deepEqual(r2.reports[0].edited, [{ labels: r2.reports[0].edited[0].labels, table: 's0/p1#t0' }]);
});

test('꼴: fill 의 op 는 edit 과 같은 검사(자리 ops[i].fill[k]) · 넣을 사본 안에서 할 일이 아닌 op 는 길과 함께 · 길 없는 조판 길은 FILL_OPS', () => {
  const bad = parseOps([{ op: 'skeleton', after: 's0/p0', attachment_id: 'a', name: '뼈대', fill: [{ find: '가', with: '나' }, { op: 'replace', at: 's0/p1' }] }]);
  assert.match(bad.errors[0]?.error || '', /^ops\[0\]\.fill\[1\] replace:/u, JSON.stringify(bad.errors));
  const off = parseOps([{ op: 'insert_document', after: 's0/p0', attachment_id: 'a', fill: [{ op: 'figure', after: 's0/p1', svg: '<svg/>' }] }]);
  assert.match(off.errors[0]?.error || '', /ops\[0\]\.fill\[0\] figure: 그림은 넣은 뒤 edit 의 figure op 로/u);
  const unknown = parseOps([{ op: 'skeleton', after: 's0/p0', attachment_id: 'a', name: '뼈대', fill: [{ op: 'nope' }] }]);
  assert.match(unknown.errors[0]?.error || '', /ops\[0\]\.fill\[0\]/u);
  assert.deepEqual(parseOps([{ op: 'skeleton', after: 's0/p0', attachment_id: 'a', name: '뼈대', fill: [] }]).errors, [], 'fill:[] 받음');
  const ex = load(makeAgency('A').bytes);
  const body = buildSkeleton(ex, { from: 's0/p2', to: 's0/p6' }).bytes;
  assert.throws(() => editPageLayout(load(blankBytes()), [{ op: 'skeleton', after: 's0/p0', attachment_id: 'a1', name: '본문', resource: 'agency/skeletons/skeleton-1.hwpx', fill: [{ op: 'delete_paragraphs', at: 's0/p4' }] }], { agencySkill: true, documentOf: () => load(body) }),
    (e) => e.code === 'FILL_OPS' && /fill\[0\] delete_paragraphs/.test(e.message));
});

test('임시 서버(MCP v3): 등록 자리(누름틀·칸 자리)가 있는 뼈대에 fill 의 insert 로 앞에 줄을 더해도 자리 채우기가 따라간다 · 표 꼴 이름 풀기 · 영수증 fill_ops', { timeout: 120000 }, async (t) => {
  const srv = await startServer({ config: { experiments: { agencySkill: true } } });
  t.after(() => srv.stop());
  const m = await connectV3(srv, 'a', { agent: 'codex', session: 'v3FillOps' });
  t.after(() => m.close());
  const api = srv.api('a');
  const doc = loadDoc(fs.readFileSync(fixture('field_fill_seed.hwpx')));
  doc.insertFinalParagraphsAfter(0, 1, ['{{접수일}}']);
  doc.insertFinalParagraphsAfter(0, 3, ['서식 설명']);
  doc.insertTableAfter(0, 4, { rows: [['자료 제목', '오른쪽 원문']] });
  doc.acceptAll();
  const table = doc.tables()[0];
  const { id } = await uploadDoc(srv.base, srv.tokens.a, saveDoc(doc));
  const learned = await m.edit(id, [{
    op: 'skill_save', name: '신청 정보 fill op', instructions: '누름틀과 표의 등록 자리를 사용한다.',
    slots: [{ name: '접수일', at: 's0/p3#c0' }, { name: '자료', at: table.cells[0].refs[0] }],
    skeletons: [{ name: '신청 정보', from: 's0/p2', to: 's0/p5', use: '신청서 본문과 표를 만든다.' }],
    tables: [{ name: '자료 꼴', from: table.key }],
  }]);
  assert.deepEqual(learned.failed ?? [], [], JSON.stringify(learned));
  const sid = learned.skills[0].skill.id;
  const archive = (await api.res('/api/chat/skills/' + sid + '/export')).data;
  const target = await m.call('create_document', { title: '신청 정보 fill op' });
  const route = '/api/docs/' + target.id;
  const attached = await api(route + '/attachments', { method: 'POST', body: Buffer.from(archive), headers: { 'x-file-name': 'slots.skill' } });
  // 뼈대 HWPX 의 주소(read_skill_resource 가 보이는 그대로) — 첫 본문 문단 뒤에 줄 하나를 더하면 뒤 자리(s0/p2#c0·s0/p4/n0)가 하나씩 밀린다
  const sk = await m.call('read_skill_resource', { doc_id: target.id, attachment_id: attached.aid, resource: 'agency/skeletons/skeleton-1.hwpx' });
  assert.match(JSON.stringify(sk), /s0\/p1/u, '뼈대 HWPX 를 주소째 읽는다');
  const receipt = assertSaved(await m.edit(target.id, [{
    op: 'skeleton', after: 's0/p0', attachment_id: attached.aid, name: '신청 정보',
    // 표 꼴 이름(look:{name})도 edit 의 table_edit 처럼 풀린다(attachment_id 를 생략하면 이 뼈대의 .skill)
    fill: [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '앞에 더한 줄' }] }, { op: 'table_edit', table: 's0/p4#t0', ops: [{ op: 'look', look: { name: '자료 꼴' } }] },
      { find: '{{접수일}}', with: '2027-01-10' }, { find: '{{자료}}', with: '그 해의 자료' }],
  }]));
  const proposals = await api(route + '/proposals');
  for (const pid of receiptPids(receipt)) if (proposals.find(p => p.pid === pid)?.status === 'pending') await api(route + '/proposals/' + pid + '/apply', { method: 'POST', body: {} });
  const got = loadDoc(Buffer.from((await api.res(route + '/file?kind=working')).data));
  assert.deepEqual(listFields(got).map(f => f.value)[0], '2027-01-10', JSON.stringify(listFields(got)));
  assert.deepEqual(got.tables()[0].cells.map(c => c.text), ['그 해의 자료', '오른쪽 원문']);
  assert.ok(got.sections[0].bodyParas.some((p) => got.text(p.ref) === '앞에 더한 줄'));
  assert.match(JSON.stringify(receipt), /fill 의 op 2개/u, JSON.stringify(receipt).slice(0, 600));
});

// [hwpx-cowork] 2026-12-11 범위 없는 skill 예시(resource 만) + fill — 예전에는 쓴 항목을 세지 않아 '못 찾은 항목' 길에서 TypeError(null.from)
test('엔진: 범위 없는 skill 예시(resource 만)에 fill — 글 바꾸기가 들고, 없는 글은 FILL_NOT_FOUND', () => {
  const doc = load(blankBytes());
  editPageLayout(doc, [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', fill: [{ find: '추진 배경', with: '새 배경' }] }],
    { agencySkill: true, documentOf: () => load(makeAgency('A').bytes) });
  assert.ok(bodyTexts(doc).includes('□ 새 배경'), JSON.stringify(bodyTexts(doc)));
  assert.throws(() => editPageLayout(load(blankBytes()), [{ op: 'insert_document', after: 's0/p0', attachment_id: 'a1', resource: 'agency/example.hwpx', fill: [{ find: '없는 글', with: 'x' }] }],
    { agencySkill: true, documentOf: () => load(makeAgency('A').bytes) }), (e) => e.code === 'FILL_NOT_FOUND' && /fill\[0\]/u.test(e.message));
});

// [hwpx-cowork] 2026-12-11 부호를 든 insert(insert_coded) — 뼈대는 원본의 반복 부호를 걷지만 fill 의 op 가 넣은 책갈피는 edit 처럼 남는다
test('엔진: 뼈대 fill 의 insert + codes(책갈피) — 넣은 문단과 부호가 문서에 든다', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-fill-coded-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const service = new Service({ store: new Store(dir), hub: { broadcast() {}, broadcastAll() {} }, config: { ai: {}, agents: {}, verify: { pages: false }, experiments: { agencySkill: true } }, ai: { enabled: false } });
  const body = buildSkeleton(load(makeAgency('A').bytes), { from: 's0/p2', to: 's0/p6' }).bytes;
  const doc = load(blankBytes());
  const r = editPageLayout(doc, [{ op: 'skeleton', after: 's0/p0', attachment_id: 'a1', name: '본문', resource: 'agency/skeletons/skeleton-1.hwpx',
    fill: [{ op: 'insert', after: 's0/p2', paragraphs: [{ text: '책갈피 줄', codes: [{ kind: 'bookmark', name: '여기' }] }] }] }],
  { agencySkill: true, documentOf: () => load(body), fillOps: service._fillOpsFor({ id: 'x', meta: { attachments: [] } }, '시험'), fillFirst: false });
  assert.match(r.reports[0].fill_ops, /fill 의 op 1개/u);
  assert.ok(bodyTexts(doc).includes('책갈피 줄'), JSON.stringify(bodyTexts(doc)));
  assert.match(doc.sections[0].xml, /<hp:bookmark name="여기"\/>/u);
});
