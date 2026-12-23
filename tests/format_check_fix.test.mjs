// [hwpx-cowork] 2026-12-22 서식 점검의 확인된 고침(server/check-fix.js · server/check-fix-layout.js → 영수증·read(view='check') 의 check_fix).
// 근거: 기관 서식 작성 기록에서 바로 낼 patch 가 함께 온 알림은 대부분 고쳐졌고 글로만 온 알림(좁은 칸 줄 바뀜·배경 그림 칸)은 대부분 남았다.
// 표의 출처 셋(이번 호출의 새 표 · 예시에서 넣은 표 · 문서에 있던 표) × 고침(장평·자간 · 칸 너비 · 배경 그림 칸 조이기 · 표 폭) — 영수증의 patch 를 그대로 내면 알림이 사라지는지.
// 글·그림은 모두 지어낸 것이다(실제 문서를 싣지 않는다). 모델을 부르지 않는다
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { HwpxDoc } from '../engine/doc.js';
import { containerFromBytesSync, docBytesSync } from '../engine/toc.js';
import { setAgencySkill } from '../server/agency-flag.js';
import { LayoutChecker, layoutChecker } from '../server/layout-check.js';
import { applyDryRunPatch } from '../server/mcp2/dry-run-store.js';
import { addSparse } from '../server/format-check.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLANK = path.join(root, 'server', 'templates', 'blank.hwpx');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'codex';
const load = (bytes) => new HwpxDoc(containerFromBytesSync(new Uint8Array(bytes)));
const fin = (doc) => { if (doc.changes().length) doc.acceptAll(); return doc; };
setAgencySkill(true);
test.after(async () => { await layoutChecker().stop(); });

/** 앞 글 하나 + 표 하나(열 너비 mm) + 뒤 글 */
function tableDoc(rows, widths) {
  const doc = fin(load(fs.readFileSync(BLANK)));
  doc.insertFinalParagraphsAfter(0, 0, ['가상 표 앞 글', '가상 표 뒤 글']); fin(doc);
  doc.insertTableAfter(0, 1, { rows, headerRows: 0 }); fin(doc);
  const key = doc.tables().find((t) => /^s0\/p\d+#t0$/.test(t.key)).key;
  doc.editTable(key, [{ op: 'col_widths', widths }]); fin(doc);
  return { bytes: Buffer.from(docBytesSync(doc)), key };
}
function setup(t, bytes = fs.readFileSync(BLANK)) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-check-fix-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { layout: true, pages: { enabled: true, checkFixBudgetMs: 20000 } }, formatCheck: { fonts: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  return { store, service, docId: store.create({ fileName: 'fix.hwpx', bytes, by: user.name }).id };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '표를 채워 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const upload = async (service, docId, rid, name, bytes) => String((await service.addRequestFile(docId, { rid, sourceFileId: `local:${crypto.createHash('sha256').update(bytes).digest('hex')}`, name, bytes }, user, AGENT)).aid);
const edit = (service, docId, input) => service.agentEdit(docId, input, user, AGENT);
const applyAll = (service, docId, rid) => service.resolveRequest(docId, rid, { apply: 'rest' }, user);
const now = async (service, docId) => service._read(docId, async () => load(docBytesSync((await service._load(docId)).doc)));
const wraps = (r) => /줄이 바뀐 칸/.test(r.check || '');

test('patch: append = 목록 칸 끝에 더함(없으면 새 목록) · merge 의 점 이은 키 = 안쪽 칸만 · 목록이 아니면 오류 · 원본 불변', () => {
  const base = [{ op: 'insert_document', after: 's0/p0', fill: [{ find: '가', with: '나' }] }, { op: 'table', diagram: { cols_mm: [10, 20], boxes: [{ at: 'r0c0', text: '가' }] } }, { op: 'replace', at: 's0/p1', with: '글' }];
  const was = JSON.stringify(base);
  const r = applyDryRunPatch(base, [{ op: 0, append: { fill: [{ op: 'tighten', at: 's0/p3', condense: 97 }] } }, { op: 1, merge: { 'diagram.cols_mm': [12, 18], 'diagram.boxes.0.text': '다' } }, { op: 2, append: { extra: [1] } }]);
  assert.equal(r.errors, undefined, JSON.stringify(r));
  assert.deepEqual(r.ops[0].fill, [{ find: '가', with: '나' }, { op: 'tighten', at: 's0/p3', condense: 97 }]);
  assert.deepEqual(r.ops[1].diagram, { cols_mm: [12, 18], boxes: [{ at: 'r0c0', text: '다' }] });
  assert.deepEqual(r.ops[2].extra, [1]);
  assert.equal(JSON.stringify(base), was);
  assert.match(applyDryRunPatch(base, [{ op: 2, append: { with: ['더'] } }]).errors[0].error, /목록이 아니라/);
  assert.match(applyDryRunPatch(base, [{ op: 0, append: { fill: [] } }]).errors[0].error, /append 는/);
  assert.match(applyDryRunPatch(base, [{ op: 0, append: { fill: [1] } }, { op: 0, remove: true }]).errors[0].error, /remove 하면서/);
});

/** 영수증의 고침을 그대로 내 본다 → 다시 낸 dry_run 영수증 */
const again = (service, docId, rid, r) => edit(service, docId, { rid, dryRunId: r.dry_run_id, patch: r.check_fix.patch, dryRun: true });
// 좁은 열(첫 열 안쪽 폭이 네 글자에 조금 못 미침 — 표 칸 글 10pt)과 넉넉한 둘째 열
const NARROW = [15, 135]; const ROOMY = [14, 136];

// [hwpx-cowork] 2026-12-22 'diagram.cols_mm.4000000000' 하나가 빈 칸 40억 개짜리 목록을 만들던 것 — 목록 안은 있는 자리와 바로 다음 자리만
test('patch: merge 의 점 이은 키는 목록의 있는 자리·바로 다음 자리만 — 멀리 떨어진 번호·length·__proto__ 는 목록을 건드리지 않는다', () => {
  const base = [{ op: 'table', after: 's0/p1', diagram: { cols_mm: [10, 20, 30], boxes: [{ text: '가' }, { text: '나' }] } }];
  const one = (key, v = 5) => applyDryRunPatch(base, [{ op: 0, merge: { [key]: v } }]).ops[0];
  assert.deepEqual(one('diagram.cols_mm.1').diagram.cols_mm, [10, 5, 30]); assert.deepEqual(one('diagram.cols_mm.3').diagram.cols_mm, [10, 20, 30, 5], '바로 다음 자리 = 하나 더하기');
  assert.equal(one('diagram.boxes.1.text', '다').diagram.boxes[1].text, '다');
  for (const key of ['diagram.cols_mm.4000000000', 'diagram.cols_mm.4', 'diagram.cols_mm.length', 'diagram.cols_mm.-1', 'diagram.__proto__.x', '__proto__.x', 'diagram.없는칸.x']) {
    const op = one(key); assert.deepEqual(op.diagram, base[0].diagram, key); assert.ok(Object.hasOwn(op, key), `${key} — 예전처럼 그 이름의 키로 남아 꼴 검사가 알린다`);
  }
  assert.equal({}.x, undefined); assert.equal(base[0].diagram.cols_mm.length, 3, '원본은 그대로');
});

test('예시에서 넣은 표(insert_document 의 fill): 장평·자간으로 드는 칸 → append fill tighten(예시 주소) · 그대로 내면 알림이 사라지고 fill 은 남는다 · 저장·반영까지', { timeout: 240000 }, async (t) => {
  const ex = tableDoc([['가상', '가상 설명 글'], ['예시', '가상 설명 글']], NARROW);
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const aid = await upload(service, docId, rid, '예시.hwpx', ex.bytes);
  const at = Number(/p(\d+)/.exec(ex.key)[1]);
  const ops = [{ op: 'insert_document', after: 's0/p0', attachment_id: aid, from: `s0/p${at}`, to: `s0/p${at + 1}`, fill: [{ find: '예시', with: '권리관계' }] }];
  const r = await edit(service, docId, { ops, rid, dryRun: true });
  assert.ok(wraps(r), JSON.stringify(r)); assert.ok(r.check_fix, JSON.stringify(r));
  assert.equal(r.check_fix.patch.length, 1); const f = r.check_fix.patch[0];
  assert.equal(f.op, 0); assert.equal(f.append.fill.length, 1); assert.equal(f.append.fill[0].op, 'tighten');
  assert.match(String(f.append.fill[0].at), new RegExp(`^s0/p${at}/n\\d+$`), '예시 주소'); assert.ok(f.append.fill[0].condense >= 90 && f.append.fill[0].condense < 100);
  assert.match(r.check_fix.note, /조판해 확인했다/); assert.ok(r.check_fix.note.includes(r.dry_run_id));
  const r2 = await again(service, docId, rid, r);
  assert.ok(!r2.failed?.length, JSON.stringify(r2.failed)); assert.ok(!wraps(r2), r2.check); assert.equal(r2.check_fix, undefined);
  const s = await edit(service, docId, { rid, dryRunId: r2.dry_run_id }); assert.ok(!s.failed?.length, JSON.stringify(s));
  await applyAll(service, docId, rid);
  const doc = await now(service, docId); const body = doc.sections[0].xml;
  assert.match(body, /권리관계/, 'fill 의 글 바꾸기가 남아 있다');
  const v = await service.formatCheckView(docId, { fixes: true }, user); assert.ok(!v.items.some((x) => x.kind === 'cell_wrap'), JSON.stringify(v.items));
});

test('이번 호출의 새 표(table op): 칸 너비 옮기기 → append edits col_widths · 도식 표는 merge diagram.cols_mm · 그대로 내면 사라진다', { timeout: 240000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const ops = [{ op: 'table', after: 's0/p0', rows: [['가상', '가상 설명 글'], ['권리관계', '가상 설명 글']], edits: [{ op: 'col_widths', widths: ROOMY }] }];
  const r = await edit(service, docId, { ops, rid, dryRun: true });
  assert.ok(wraps(r), JSON.stringify(r)); assert.ok(r.check_fix, JSON.stringify(r));
  assert.deepEqual(Object.keys(r.check_fix.patch[0]).sort(), ['append', 'op']); assert.equal(r.check_fix.patch[0].append.edits[0].op, 'col_widths');
  const w = r.check_fix.patch[0].append.edits[0].widths; assert.ok(w[0] > ROOMY[0] && w[1] < ROOMY[1], JSON.stringify(w));
  const r2 = await again(service, docId, rid, r); assert.ok(!r2.failed?.length, JSON.stringify(r2)); assert.ok(!wraps(r2), r2.check);
  const dia = [{ op: 'table', after: 's0/p0', diagram: { cols_mm: [16, 134], rows_mm: [10, 10], line: 'SOLID 0.12 #000000', boxes: [{ at: 'r0c0', text: '가상' }, { at: 'r0c1', text: '가상 설명' }, { at: 'r1c0', text: '권리관계' }, { at: 'r1c1', text: '가상 설명' }] } }];
  const d = await edit(service, docId, { ops: dia, rid, dryRun: true }); assert.ok(d.check_fix, JSON.stringify(d));
  assert.deepEqual(Object.keys(d.check_fix.patch[0].merge), ['diagram.cols_mm']);
  const d2 = await again(service, docId, rid, d); assert.ok(!d2.failed?.length, JSON.stringify(d2)); assert.ok(!wraps(d2), d2.check);
  // 좁은 칸도 있고 본문보다 넓은 도식 표: 두 고침을 한 덩어리로
  dia[0].diagram = { ...dia[0].diagram, cols_mm: [16, 144], width_mm: 160 };
  const b = await edit(service, docId, { ops: dia, rid, dryRun: true }); assert.match(b.check, /넘침 2\(.*표 폭 160/); assert.equal(b.check_fix?.patch.length, 1, JSON.stringify(b));
  const m = b.check_fix.patch[0].merge; assert.equal(m['diagram.width_mm'], 150); assert.ok(m['diagram.cols_mm'].reduce((x, y) => x + y, 0) <= 150.01 && m['diagram.cols_mm'][0] > 16, JSON.stringify(m));
  const b2 = await again(service, docId, rid, b); assert.ok(!b2.failed?.length, JSON.stringify(b2)); assert.equal(b2.check, undefined);
});

// 엔진의 줄 정보(getLineInfoByPath)는 문단 안 줄바꿈 자리를 물으면 앞 줄을 다시 준다 — 그 칸만 줄을 읽지 못해 고침도 글자 수 사실도 없던 것(12-19 작성 자료의 '이름⏎(설명)' 칸)
test('문단 안 줄바꿈이 든 칸(이름⏎(설명))도 고침이 나온다', { timeout: 240000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const ops = [{ op: 'table', after: 's0/p0', rows: [['가상', '가상 설명 글'], ['권리관계\u2028(가상)', '가상 설명 글']], edits: [{ op: 'col_widths', widths: NARROW }] }];
  const r = await edit(service, docId, { ops, rid, dryRun: true });
  assert.ok(wraps(r), JSON.stringify(r)); assert.ok(r.check_fix, JSON.stringify(r));
  const r2 = await again(service, docId, rid, r); assert.ok(!r2.failed?.length, JSON.stringify(r2.failed)); assert.ok(!wraps(r2), r2.check);
});

test('문서에 있던 표: 이번 바꿈이 만든 줄 바뀜 → add tighten(지금 주소) · 저장 뒤 영수증·read(check)는 그대로 낼 ops · 반영한 문서에서도', { timeout: 300000 }, async (t) => {
  const has = tableDoc([['가상', '가상 설명 글'], ['예시', '가상 설명 글']], NARROW);
  const { service, docId } = setup(t, has.bytes); const rid = await request(service, docId);
  // 앞에 문단을 넣어 사본 주소가 밀려도 지금 문서 주소로 돌려준다
  const ops = [{ op: 'insert', after: 's0/p0', text: '가상으로 넣은 문단' }, { op: 'replace', at: { table: has.key, row: 1, col: 0 }, find: '예시', with: '권리관계' }];
  const r = await edit(service, docId, { ops, rid, dryRun: true });
  assert.ok(r.check_fix, JSON.stringify(r));
  const add = r.check_fix.patch[0].add; assert.equal(add.length, 1); assert.equal(add[0].op, 'tighten'); assert.ok(String(add[0].at).startsWith(`${has.key.split('#')[0]}/n`), JSON.stringify(add));
  const r2 = await again(service, docId, rid, r); assert.ok(!r2.failed?.length, JSON.stringify(r2)); assert.ok(!wraps(r2), r2.check);
  // dry_run 없이 바로 저장해도 같은 고침 — 문서에 있던 표라 새 op 로 바로 낸다
  const s = await edit(service, docId, { ops, rid }); assert.ok(s.check_fix?.ops, JSON.stringify(s)); assert.deepEqual(s.check_fix.ops, add); assert.equal(s.check_fix.patch, undefined);
  const v = await service.formatCheckView(docId, { rid, fixes: true }, user); assert.deepEqual(v.check_fix?.ops, add, JSON.stringify(v));
  assert.equal((await service.formatCheckView(docId, { rid }, user)).check_fix, undefined, '화면 [점검 보기]의 응답은 그대로');
  await applyAll(service, docId, rid);
  const v2 = await service.formatCheckView(docId, { fixes: true }, user); assert.ok(v2.check_fix?.ops, JSON.stringify(v2));
  const rid2 = await request(service, docId);
  const f = await edit(service, docId, { ops: v2.check_fix.ops, rid: rid2 }); assert.ok(!f.failed?.length, JSON.stringify(f));
  await applyAll(service, docId, rid2);
  const v3 = await service.formatCheckView(docId, { fixes: true }, user); assert.ok(!v3.items.some((x) => x.kind === 'cell_wrap'), JSON.stringify(v3.items));
});

test('저장한 뒤: 이번 호출의 새 표는 같은 dry_run 의 patch(대기 제안을 거두고 다시) · 바로 저장한 호출도 번호를 만들어 준다', { timeout: 300000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const ops = [{ op: 'table', after: 's0/p0', rows: [['가상', '가상 설명 글'], ['권리관계', '가상 설명 글']], edits: [{ op: 'col_widths', widths: ROOMY }] }];
  const s = await edit(service, docId, { ops, rid }); assert.ok(s.check_fix?.patch, JSON.stringify(s)); const id = s.check_fix.dry_run_id; assert.match(id, /^dr/);
  const v = await service.formatCheckView(docId, { rid, fixes: true }, user); assert.deepEqual(v.check_fix?.patch, s.check_fix.patch); assert.equal(v.check_fix.dry_run_id, id);
  const f = await edit(service, docId, { rid, dryRunId: id, patch: s.check_fix.patch }); assert.ok(!f.failed?.length, JSON.stringify(f)); assert.ok(!wraps(f), f.check);
  const pend = (await service.listProposals(docId)).filter((p) => p.status === 'pending'); assert.equal(pend.length, 1, '앞 제안은 거두고 고친 것 하나만');
});

test('본문보다 넓은 새 표 → 표 폭 고침 · 고칠 수 없는 칸은 고침 없이 한 줄에 드는 글자 수를 글로 · 문제가 없으면 영수증이 끈 것과 같다', { timeout: 300000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const wide = await edit(service, docId, { ops: [{ op: 'table', after: 's0/p0', rows: [['가상', '설명'], ['가상', '설명']], edits: [{ op: 'table', width_mm: 260 }] }], rid, dryRun: true });
  assert.match(wide.check, /표 폭/); assert.ok(wide.check_fix, JSON.stringify(wide));
  assert.equal(wide.check_fix.patch[0].append.edits[0].op, 'table');
  const w2 = await again(service, docId, rid, wide); assert.ok(!w2.failed?.length, JSON.stringify(w2)); assert.doesNotMatch(w2.check || '', /표 폭/);
  // 모든 열이 꽉 차 옮길 너비가 없는 새 표
  const full = await edit(service, docId, { ops: [{ op: 'table', after: 's0/p0', rows: [['권리관계', '권리관계'], ['권리관계', '권리관계']], edits: [{ op: 'table', width_mm: 28 }] }], rid, dryRun: true });
  assert.ok(wraps(full), JSON.stringify(full)); assert.equal(full.check_fix, undefined);
  const v = await service.formatCheckView(docId, { rid, dryRunId: full.dry_run_id, fixes: true }, user); assert.match(v.items.find((x) => x.kind === 'cell_wrap').text, /한 줄에 \d+자까지 든다/); assert.equal(v.check_fix, undefined);
  // 문제가 없는 호출: 고침을 끈 것과 글자까지 같다(dry_run_id 만 다르다)
  const clean = [{ op: 'table', after: 's0/p0', rows: [['가상', '설명'], ['가상', '설명']] }]; const strip = (x) => JSON.stringify(x).replaceAll(x.dry_run_id, 'dr');
  const on = await edit(service, docId, { ops: clean, rid, dryRun: true });
  const was = process.env.HWPX_COWORK_CHECK_FIX; process.env.HWPX_COWORK_CHECK_FIX = '0';
  try { const off = await edit(service, docId, { ops: clean, rid, dryRun: true }); assert.equal(strip(on), strip(off)); const o2 = await edit(service, docId, { ops: [{ op: 'table', after: 's0/p0', rows: [['가상', '설명'], ['권리관계', '설명']], edits: [{ op: 'col_widths', widths: ROOMY }] }], rid, dryRun: true }); assert.ok(wraps(o2)); assert.equal(o2.check_fix, undefined); }
  finally { if (was == null) delete process.env.HWPX_COWORK_CHECK_FIX; else process.env.HWPX_COWORK_CHECK_FIX = was; }
});

test('한 쪽보다 긴 글자처럼 취급한 새 표 → 쪽에서 나뉘게(쪽이 느는 것으로 가리지 않는다)', { timeout: 240000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const ops = [{ op: 'table', after: 's0/p0', rows: Array.from({ length: 70 }, (_, i) => [`가상 항목 ${i + 1}`, '가상 내용']), header_rows: 0, edits: [{ op: 'table', treat_as_char: true }] }];
  const r = await edit(service, docId, { ops, rid, dryRun: true }); assert.match(r.check || '', /글자처럼 취급한 표 높이/, JSON.stringify(r).slice(0, 900));
  assert.deepEqual(r.check_fix?.patch, [{ op: 0, append: { edits: [{ op: 'table', treat_as_char: false, page_break: 'CELL' }] } }], JSON.stringify(r).slice(0, 900));
  const r2 = await again(service, docId, rid, r); assert.ok(!r2.failed?.length, JSON.stringify(r2)); assert.doesNotMatch(r2.check || '', /글자처럼 취급한/);
});

test('자동 글머리와 겹친 기호: 이번 호출 insert 문단은 그 문단의 text 를 · 스타일만 바뀐 지금 문단은 replace 를 더해', { timeout: 240000 }, async (t) => {
  const doc = fin(load(fs.readFileSync(BLANK))); doc.insertFinalParagraphsAfter(0, 0, ['가상 앞 글', '◦ 원래 있던 가상 글']); fin(doc);
  const { service, docId } = setup(t, Buffer.from(docBytesSync(doc))); const rid = await request(service, docId);
  const ops = [{ op: 'insert', after: 's0/p1', paragraphs: [{ text: '가상 글', style: '&본문1)' }, { text: '◦ 새로 넣은 가상 글', style: '&◦' }] }, { op: 'format', at: 's0/p2', style: '&◦' }];
  const r = await edit(service, docId, { ops, rid, dryRun: true }); assert.ok(r.check_fix, JSON.stringify(r));
  assert.deepEqual(r.check_fix.patch, [{ op: 0, paragraph: 1, merge: { text: '새로 넣은 가상 글' } }, { add: [{ op: 'replace', at: 's0/p2', find: '◦ ', with: '' }] }]);
  const r2 = await again(service, docId, rid, r); assert.ok(!r2.failed?.length, JSON.stringify(r2)); assert.doesNotMatch(r2.check || '', /겹친/); assert.equal(r2.check_fix, undefined);
});

test('작업자 checkFix: 배경 그림 칸은 줄 간격부터 조금씩 — 문턱 위로 돌아오는 가장 작은 단계 · 이미 갈려 있던 칸은 새 문제로 세지 않는다', { timeout: 240000 }, async () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGNgYGBgYGAAAAAFAAH6j5Y8AAAAAElFTkSuQmCC', 'base64');
  const doc = fin(load(fs.readFileSync(BLANK))); doc.insertFinalParagraphsAfter(0, 0, ['가상 표 앞 글']); fin(doc);
  doc.insertTableAfter(0, 1, { rows: [[Array.from({ length: 8 }, (_, i) => `가상 상자 글 ${i + 1}`).join('\n')]], headerRows: 0 }); fin(doc);
  const key = doc.tables().find((x) => /^s0\/p\d+#t0$/.test(x.key)).key;
  const bin = doc._addBinary(new Uint8Array(PNG), { ext: 'png', mime: 'image/png' });
  const bf = doc.header.addItem('borderFills', 'borderFill', `<hh:borderFill id="0" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hc:fillBrush><hc:imgBrush mode="TOTAL"><hc:img binaryItemIDRef="${bin.id ?? bin}" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hc:imgBrush></hc:fillBrush></hh:borderFill>`);
  const sec = doc.sections[0]; const t0 = sec.xml.indexOf('<hp:tc '); const t1 = sec.xml.indexOf('</hp:tc>', t0);
  const tc = sec.xml.slice(t0, t1).replace(/borderFillIDRef="\d+"/, `borderFillIDRef="${bf}"`).replace(/vertAlign="[A-Z]+"/, 'vertAlign="CENTER"').replace(/(<hp:cellSz\b[^>]*\bheight=")\d+"/, '$114600"');
  sec.load(sec.xml.slice(0, t0) + tc + sec.xml.slice(t1));
  const bytes = new Uint8Array(docBytesSync(fin(doc))); const lc = new LayoutChecker();
  try {
    const a = await lc.estimate([{ bytes }], { sparseBelow: 0.15, waitMs: 120000 }); const c = a.results[0].imgSlacks?.[0];
    assert.ok(c && c.textHu > 0, JSON.stringify(a.results[0]));
    const run = (need, condense = true) => lc.tighten({ bytes, wraps: [], given: [], imgs: [{ id: 'i0', ref: key, row: 0, col: 0, need, textHu: c.textHu, lines: c.lines, condense }], before: { wraps: [], pages: a.results[0].pages }, budgetMs: 20000, sparseBelow: 0.15 }, { kind: 'checkFix', timeoutMs: 120000, waitMs: 120000 });
    const need = c.slack + 600; const r = await run(need); assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.data.fixes.length, 1, JSON.stringify(r.data)); const f = r.data.fixes[0];
    assert.equal(f.op, 'tighten'); assert.ok(f.lineDown >= 5 && f.lineDown <= 30 && !f.condense, JSON.stringify(f)); assert.deepEqual(f.cell, [0, 0]);
    const far = await run(14000); assert.equal(far.data.fixes.length, 0); assert.ok(far.data.facts.i0.cut >= 1, JSON.stringify(far.data.facts)); assert.ok(far.data.facts.i0.cutChars >= 1);
    const no = await run(need, false); assert.equal(no.data.fixes.length, 0);
  } finally { await lc.stop(); }
});

test('addSparse: 고칠 수 없던 칸의 사실(한 줄에 드는 글자 수 · 줄일 줄 수)만 글에 더한다', () => {
  const base = { items: [], counts: {}, total: 0, blocking: 0 };
  const cell = { page: 0, ref: 's0/p3#t0', row: 1, col: 0, text: '권리관계', n: 4, lines: 2, most: 3, least: 1, widthMm: 9.8, sizePt: 10, kind: 'split', fresh: true };
  const plain = addSparse(base, [], [], [cell]).items[0].text; const more = addSparse(base, [], [], [{ ...cell, fits: 3, fits90: 4 }]).items[0].text;
  assert.doesNotMatch(plain, /까지 든다/); assert.match(more, /한 줄에 3자까지 든다\(장평·자간 90%면 4자\)/);
  const img = { page: 1, ref: 's0/p30#t0', row: 2, col: 1, key: 'k', slack: 390, example: 2430, lines: 15, fresh: true };
  assert.match(addSparse(base, [], [], [], [{ ...img, cut: 1, cutChars: 28 }]).items[0].fix, /^약 1줄\(28자쯤\)을 줄이면/);
});
