// [hwpx-cowork] 2026-12-13 실험 10회(기관 서식 학습·문서 작성, Codex·Claude Code)의 오류 36건 뒤 고침 — 'AI 가 실수하는 것은 엔진 성능과 지시문의 문제다'(사용자 지시).
// AI 가 같은 꼴로 다시 내도 되게 서버 규칙을 바꾼 것들을 본다(설명문은 instruction_structure 가 본다):
//  ① 읽기 인자: kinds 다른 이름(table_cell 등) · tighten 의 at 칸 주소 · format 의 없는 주소 섞임·응답 한도 넘김 · 첨부의 page 보기
//  ② edit: done 만(ops 없음) = finish · 이미 저장한 dry_run 의 patch = 그 대기 제안을 거두고 다시 냄
//  ③ 문단 지우기: 구역 첫 문단부터의 범위 · 같은 호출이 고치는 문단은 남김
//  ④ fill: 뼈대 첫 문단(구역 정의만 든 빈 문단)을 센 주소 옮기기 · 막히면 낸 차례대로 나눠 반영 · 짧은 글이 긴 글의 자리를 먼저 가져간 글 바꾸기
// 문서는 새 문서 틀과 그 사본으로만 만든다(실험 문서는 쓰지 않는다)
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
import { parseOps, prepareOps } from '../server/mcp2/ops.js';
import { kindsAlias } from '../server/mcp2/edit-targets.js';
import { carrierShift } from '../server/fill-refs.js';
import { applyFill } from '../engine/agency/snippet.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { connectV3 } from './helpers/mcp3.mjs';
import { startServer, uploadDoc } from './helpers/server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
const load = (bytes) => new HwpxDoc(containerFromBytesSync(bytes));
const blankBytes = () => fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx'));
const withLines = (texts) => { const doc = load(blankBytes()); doc.insertFinalParagraphsAfter(0, 0, texts); return Buffer.from(docBytesSync(doc)); };
const docOf = (texts) => load(withLines(texts));
const bodyTexts = (doc) => doc.sections.flatMap((s, si) => s.bodyParas.map((_, i) => doc.text(`s${si}/p${i}`, 'final')));
const prep = (doc, ops) => { const p = parseOps(ops); assert.deepEqual(p.errors, []); return prepareOps(doc, p.ok, { textRanges: true }); };
const J = (g) => (typeof g === 'string' ? JSON.parse(g) : typeof g?.text === 'string' ? JSON.parse(g.text) : g);
const inputsOf = (r) => r.steps.flatMap((s) => (s.items || []).map((x) => x.input));

setAgencySkill(true);

function setup(t, { bytes = blankBytes(), limits = null } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-agent-errors-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true }, ...(limits ? { limits } : {}) };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'rules.hwpx', bytes, by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '문서를 고쳐 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const upload = async (service, docId, rid, name, bytes) => String((await service.addRequestFile(docId, { rid, sourceFileId: `local:${crypto.createHash('sha256').update(bytes).digest('hex')}`, name, bytes }, user, AGENT)).aid);

test('① kinds 다른 이름 · tighten 의 at 칸 주소', () => {
  assert.deepEqual(kindsAlias(['table_cell', 'tables', 'images', 'table_caption']), ['cell', 'table', 'figure', 'table_caption']);
  assert.deepEqual(kindsAlias('Footnotes'), ['footnote']);
  assert.equal(kindsAlias(null), null);
  // 실험 e5-cc: tighten.at 에 표 칸 주소 {table,row,col} — 그 칸 문단 범위로 받는다
  const p = parseOps([{ op: 'tighten', at: { table: 's0/p1#t0', row: 0, col: 1 }, line_down: 5 }]);
  assert.deepEqual(p.errors, [], JSON.stringify(p.errors));
});

test('③ 구역 첫 문단부터 지우기 = p0 은 남기고 나머지 · 같은 호출이 고치는 문단은 남김', () => {
  const doc = docOf(['가', '나', '다', '라']);
  // 빈 p0 부터의 범위(실험 e4-cc — 뼈대의 빈 첫 문단부터 고른 s0/p0..p2)
  const r1 = prep(doc, [{ op: 'delete_paragraphs', at: 's0/p0..s0/p2' }]);
  assert.deepEqual(r1.errors, []);
  assert.deepEqual(inputsOf(r1).map((x) => [x.type, x.ref, x.toRef]), [['para_delete', 's0/p1', 's0/p2']]);
  assert.match(r1.notes.map((n) => n.note).join('\n'), /s0\/p0 은 구역 첫 문단\(구역 정의\)이라 문단은 남기고 \(빈 문단이라 그대로 두었다\) — 지운 것은 s0\/p1~s0\/p2/);
  // p0 하나만 = 지울 것 없음(빈 문단이면 제안 없음)
  const r2 = prep(doc, [{ op: 'delete_paragraphs', at: 's0/p0' }]);
  assert.deepEqual(r2.errors, []); assert.deepEqual(inputsOf(r2), []);
  // 글이 든 p0 = 글을 비우는 바꿈 + 나머지 지우기
  const withText = prep(doc, [{ op: 'replace', at: 's0/p1', whole: true, with: '새 가' }, { op: 'delete_paragraphs', at: 's0/p0..s0/p3' }]);
  assert.deepEqual(withText.errors, []);
  // 같은 호출이 고치는 문단(s0/p1)은 지우지 않고 그 앞뒤 덩이만(실험 e3-cc — 칸 문단을 고친 뒤 같은 범위를 지워 STALE)
  const kinds = inputsOf(withText).filter((x) => x.type === 'para_delete').map((x) => [x.ref, x.toRef]);
  assert.deepEqual(kinds, [['s0/p2', 's0/p3']], JSON.stringify(inputsOf(withText)));
  assert.match(withText.notes.map((n) => n.note).join('\n'), /같은 호출이 글을 새로 쓰거나 옮기는 문단 s0\/p1\(ops\[0\]\) 은\(는\) 지우지 않았다/);
});

test('④ 뼈대 첫 문단을 센 fill 주소 — 근거가 있을 때만 한 문단 뒤로', () => {
  const doc = docOf(['제목 글', '둘째 글', '셋째 글']);
  // find 글이 한 문단 뒤에만 있다 → 모두 옮김
  const notes = [];
  const out = carrierShift(doc, [{ k: 0, op: { op: 'replace', at: 's0/p0', find: '제목', with: '새' } }, { k: 3, op: { op: 'format', at: 's0/p1', char: { bold: true } } }], notes);
  assert.equal(out[0].op.at, 's0/p1'); assert.equal(out[1].op.at, 's0/p2');
  assert.match(notes.join('\n'), /fill 의 op 주소 2곳을 한 문단 뒤로 옮겼다.*fill\[0\] s0\/p0 → s0\/p1 · fill\[3\] s0\/p1 → s0\/p2/);
  // 반대 근거(그 자리에 find 글이 있다)가 있으면 근거가 있는 op 만
  const notes2 = [];
  const mixed = carrierShift(doc, [{ k: 0, op: { op: 'replace', at: 's0/p0', find: '제목', with: '새' } }, { k: 1, op: { op: 'replace', at: 's0/p2', find: '둘째', with: '새' } }, { k: 2, op: { op: 'format', at: 's0/p3', char: { bold: true } } }], notes2);
  assert.equal(mixed[0].op.at, 's0/p1'); assert.equal(mixed[1].op.at, 's0/p2'); assert.equal(mixed[2].op.at, 's0/p3');
  // 근거가 없으면 그대로(받은 목록 그대로)
  const items = [{ k: 0, op: { op: 'replace', at: 's0/p1', find: '제목', with: '새' } }];
  assert.equal(carrierShift(doc, items, []), items);
  const notGlobal = carrierShift(load(withLines(['A', 'B'])), [{ k: 0, op: { op: 'replace', at: 's0/p0/n3', find: 'x', with: 'y' } }], []);
  assert.equal(notGlobal[0].op.at, 's0/p0/n3', '그 주소도 한 칸 뒤 주소도 없으면 근거 없음');
});

test('④ 글 바꾸기: 짧은 글이 긴 글 안의 자리를 먼저 가져가 막히면 짧은 글을 다른 자리로(알림)', () => {
  const doc = docOf(['유급근로자 고용 계획(취약계층 30%) 안내', '근로자 고용 계획 수립']);
  const notes = [];
  applyFill(doc, [{ find: '근로자 고용 계획', with: '인력 운용 계획' }, { find: '유급근로자 고용 계획(취약계층 30%)', with: '유급 인력 계획(취약계층 30%)' }], { notes });
  const texts = bodyTexts(doc);
  assert.equal(texts[1], '유급 인력 계획(취약계층 30%) 안내');
  assert.equal(texts[2], '인력 운용 계획 수립');
  assert.match(notes.join('\n'), /fill\[0\] 「근로자 고용 계획」: 처음 고른 자리가 뒤 항목 「유급근로자 고용 계획\(취약계층 30%\)」 의 글 안이라/);
  // 다른 자리가 없으면 예전 오류 그대로
  const one = docOf(['유급근로자 고용 계획(취약계층 30%) 안내']);
  assert.throws(() => applyFill(one, [{ find: '근로자 고용 계획', with: '인력' }, { find: '유급근로자 고용 계획(취약계층 30%)', with: '유급' }]), (e) => e.code === 'FILL_NOT_FOUND' && !('fillRetry' in e));
});

test('④ fill 의 op: 앞 op 가 새로 쓴 글을 뒤 op 가 찾으면 낸 차례대로 나눠 반영(알림) · 나눌 수 없는 오류는 그대로', async (t) => {
  const { service, docId } = setup(t);
  const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '양식.hwpx', withLines(['{{공고문}}', '둘째 줄', '셋째 줄']));
  // 실험 e3-cx: fill[2] 가 문단 글을 새로 쓰고 fill[268] format 이 그 새 글을 찾다 NOT_FOUND
  const out = await service.agentEdit(docId, { rid, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p1', to: 's0/p3', fill: [
    { op: 'replace', at: 's0/p1', whole: true, with: '2027년도 지원 계획을 공고합니다' },
    { op: 'replace', at: 's0/p2', find: '둘째', with: '두째' },
    { op: 'format', at: 's0/p1', find: '지원 계획', char: { bold: true } },
  ] }] }, user, AGENT);
  assert.equal(out.failed, undefined, JSON.stringify(out.failed));
  const fillNotes = JSON.stringify(out).match(/fill 의 op 3개를 한 번에 반영하지 못해 낸 차례대로 나눠 반영했다\(\d+덩이/);
  assert.ok(fillNotes, JSON.stringify(out).slice(0, 2000));
  // 주소가 없는 op 는 나눠도 같다 — 예전 오류 그대로
  const bad = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: 's0/p1', to: 's0/p3', fill: [
    { op: 'replace', at: 's0/p1', whole: true, with: '새 글' },
    { op: 'replace', at: 's0/p9', find: '없음', with: 'x' },
  ] }] }, user, AGENT).catch((e) => ({ error: e.code, message: e.message }));
  assert.match(JSON.stringify(bad), /fill\[1\]/);
  assert.doesNotMatch(JSON.stringify(bad), /나눠 반영했다/);
});

test('② done 만 낸 edit = finish · 이미 저장한 dry_run 의 patch = 그 대기 제안을 거두고 다시 냄', async (t) => {
  const { service, docId } = setup(t, { bytes: withLines(['가', '나']) });
  // 실험 e2-cc 등 5건: 일을 끝내며 ops:[] + done 을 냈다 — 쓰기 없는 끝이므로 finish(summary)
  const rid = await request(service, docId);
  // 저장한 결과가 없으면 finish 의 안내(no_changes_reason) 그대로
  await assert.rejects(service.agentEdit(docId, { rid, ops: [], done: '고칠 것이 없었습니다' }, user, AGENT), /no_changes_reason/);
  const saved = await service.agentEdit(docId, { rid, ops: [{ op: 'replace', at: 's0/p1', find: '가', with: '가가' }] }, user, AGENT);
  assert.equal(saved.failed, undefined, JSON.stringify(saved));
  const fin = await service.agentEdit(docId, { rid, ops: [], done: '가를 고쳤습니다' }, user, AGENT);
  assert.match(fin.done_note, /done 을 finish\(summary\) 로 받았습니다/);
  // 실험 e5-cc: 저장한 dry_run_id 에 patch 를 냈다가 COMMITTED
  const rid2 = await request(service, docId);
  const dry = await service.agentEdit(docId, { rid: rid2, dryRun: true, ops: [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '첫 안' }] }] }, user, AGENT);
  const first = await service.agentEdit(docId, { rid: rid2, dryRunId: dry.dry_run_id }, user, AGENT);
  assert.equal(first.failed, undefined, JSON.stringify(first));
  const again = await service.agentEdit(docId, { rid: rid2, dryRunId: dry.dry_run_id, patch: [{ op: 0, paragraph: 0, merge: { text: '고친 안' } }] }, user, AGENT);
  assert.equal(again.failed, undefined, JSON.stringify(again));
  assert.match(JSON.stringify(again), /는 이미 저장했다 — 그 저장의 대기 제안 #\d+ 을 거두고 patch 한 op 로 다시 냈다/);
  const meta = service._metaView(docId);
  const mine = meta.proposals.filter((p) => p.rid === rid2);
  assert.ok(mine.some((p) => p.status === 'withdrawn' || p.status === 'rejected'), JSON.stringify(mine.map((p) => [p.pid, p.status])));
  assert.ok(mine.some((p) => p.status === 'pending' && JSON.stringify(p).includes('고친 안')), JSON.stringify(mine.map((p) => [p.pid, p.status])));
});

test('① format 보기: 없는 주소가 섞여도 있는 문단은 싣는다 · 응답 한도를 넘으면 들어가는 만큼 + 나머지 주소', async (t) => {
  const many = Array.from({ length: 60 }, (_, i) => `문단 ${i + 1} — ${'글'.repeat(40)}`);
  const { service, docId } = setup(t, { bytes: withLines(many), limits: { mcpResponseChars: 6000 } });
  const got = await service.agentRead(docId, { view: 'format', at: ['s0/p1', 's0/p999', 's0/p2'] }, user);
  const body = J(got);
  assert.deepEqual(body.paragraphs.map((p) => p.ref), ['s0/p1', 's0/p2']);
  assert.equal(body.missing?.[0]?.ref, 's0/p999');
  await assert.rejects(service.agentRead(docId, { view: 'format', at: ['s0/p999'] }, user), (e) => !!e.code, '모두 없으면 예전 오류');
  const big = await service.agentRead(docId, { view: 'format', at: 's0/p1..s0/p60' }, user);
  const b = J(big);
  assert.ok(b.paragraphs.length >= 1 && b.paragraphs.length < 60, String(b.paragraphs.length));
  assert.equal(b.paragraphs.length + b.refsRest.length, 60);
  assert.match(b.howTo, /응답 한도/);
});

test('① page 보기: 첨부 문서 id 를 주면 그 첨부의 쪽 구성', async (t) => {
  const { service, docId } = setup(t);
  const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '예시.hwpx', withLines(['첨부 첫 줄', '첨부 둘째 줄']));
  const got = await service.agentRead(docId, { view: 'page', item: aid }, user);
  const body = J(got);
  assert.equal(body.source?.attachment, aid, JSON.stringify(body).slice(0, 400));
  assert.ok(Array.isArray(body.sections) && body.sections.length >= 1, JSON.stringify(body).slice(0, 400));
});

test('① MCP: read(targets) 의 kinds 다른 이름을 받는다', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-agent-errors-mcp-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'kinds.hwpx'); fs.writeFileSync(file, withLines(['가', '나']));
  const doc = await uploadDoc(srv.base, srv.tokens.a, file);
  const m = await connectV3(srv, 'a', { session: 'sessKinds1' });
  t.after(() => m.close());
  const got = await m.read(doc.id, { view: 'targets', kinds: ['table_cell', 'tables'] });
  assert.ok(got != null);
});
