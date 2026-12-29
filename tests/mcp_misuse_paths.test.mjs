// [hwpx-cowork] 2026-12-25 운영 실험에서 AI 가 냈다가 막혔던 꼴 — 뜻이 분명한 것은 받고, 받지 못하는 것은 무엇인지 알린다(사용자 지시: '잘못 사용한 길이 합리적이면 서버에 더하고, 아니면 설명을 정확히'). 모델을 부르지 않는다.
//  ① 표지 쪽 감추기(code page_hiding)를 머리말·쪽 번호 op 와 함께 낸 묶음 — 같은 호출의 새 구역 넣기가 먼저 반영돼 구역 수가 바뀌어도 따라간다
//     (2차 실험 E4 두 건: 이 묶음이 [모두 반영]에서 STALE '구역 수 1 → 2' 라 부호를 첫 문단의 codes 로 옮겨 다시 냈다)
//  ② 글 조각(runs[])에 그 문단의 style 을 되풀이한 꼴은 받는다(같은 말을 두 번 한 것) — 다른 값이면 예전대로 거절
//     (2차 실험 E3: insert 의 paragraphs[6].runs[1].style 이 문단 style 과 같았는데 'Unrecognized key')
//  ③ read(view='attachment', id='template') — 'template' 이 무엇이고 같은 내용을 어디서 보는지 알린다
//   node --test tests/mcp_misuse_paths.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { setAgencySkill } from '../server/agency-flag.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const AGENT = 'claude-code';
const BODY = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '표지 제목' }, { text: '본문 첫 문단입니다.' }, { text: '본문 둘째 문단입니다.' }] };
const APPENDIX = { op: 'insert_document', after: 's0/p0', attachment_id: 'template', new_section: true, fill: [
  { op: 'paper', section: 0, orientation: 'landscape' }, { op: 'insert', after: 's0/p0', paragraphs: [{ text: '부록. 설비별 도입 명세표' }] }] };

function setup(t, { agency = true } = {}) {
  setAgencySkill(agency);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-misuse-'));
  t.after(() => { setAgencySkill(true); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, ...(agency ? { experiments: { agencySkill: true } } : {}) };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '사업계획서를 써 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const pending = (store, docId) => store.readMeta(docId).proposals.filter((x) => x.status === 'pending').sort((a, b) => a.pid - b.pid);

test('① 감추기 부호가 든 쪽 설정 묶음 — 새 구역 넣기가 먼저 반영돼도 따라가 반영된다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  // 2차 실험의 꼴: 내용 → 새 구역 넣기(부록) → 머리말·쪽 번호·감추기 부호를 맨 뒤에
  const ops = [BODY, APPENDIX, { op: 'header', section: 0, text: '스마트공장 고도화 사업계획서' }, { op: 'page_number', section: 0, position: 'BOTTOM_CENTER' },
    { op: 'code', action: 'insert', kind: 'page_hiding', at: 's0/p0', hide: ['header', 'page_number'] }];
  const out = await service.agentEdit(docId, { rid, ops }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const bundle = pending(store, docId).find((p) => p.type === 'page_layout' && p.pageLayout.ops.some((o) => o.op === 'code'));
  assert.ok(bundle, '머리말·쪽 번호·부호가 한 묶음'); assert.equal(bundle.pageLayout.follow, true, '앞 넣기를 따라간다');
  for (;;) { const p = pending(store, docId)[0]; if (!p) break; await service.applyProposal(docId, p.pid, user); }   // [모두 반영]의 차례(제안 번호)
  const doc = await store.doc(docId);
  assert.equal(doc.sections.length, 2); assert.equal(store.readMeta(docId).proposals.filter((p) => p.status !== 'applied').length, 0, '모두 반영됨');
  assert.match(doc.sections[0].xml, /<hp:header\b/); assert.match(doc.sections[0].xml, /<hp:pageHiding\b/);
});

// [hwpx-cowork] 2026-12-25(3) 검증 재현: 글이 있는 문서에서는 ① 의 묶음이 따라가지 못했다(빈 문서의 첫 넣기만 따라갔다) — 넣는 자리나 그 앞 구역만 가리킨 묶음은 따라간다.
// 뒤 구역을 가리킨 묶음은 번호가 밀리므로 전처럼 멈춘다(엉뚱한 구역에 걸지 않는다)
test('①-2 글이 있는 문서 — 새 구역 넣기 뒤의 쪽 번호·부호 묶음도 따라간다 · 뒤 구역을 가리키면 전처럼 STALE', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t);
  const applyAll = async () => { for (;;) { const p = pending(store, docId)[0]; if (!p) break; await service.applyProposal(docId, p.pid, user); } };
  // 본문을 먼저 써서 반영해 둔다: s0 = p0(빈 첫 문단) · p1 표지 제목 · p2·p3 본문
  assert.ok(!(await service.agentEdit(docId, { ops: [BODY] }, user, AGENT)).failed?.length); await applyAll();
  const rid = await request(service, docId);
  const tail = { ...APPENDIX, after: 's0/p3' };
  const out = await service.agentEdit(docId, { rid, ops: [tail, { op: 'page_number', section: 0, position: 'BOTTOM_CENTER' }, { op: 'code', action: 'insert', kind: 'page_hiding', at: 's0/p1', hide: ['page_number'] }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const bundle = pending(store, docId).find((p) => p.type === 'page_layout' && p.pageLayout.ops.some((o) => o.op === 'page_number'));
  assert.equal(bundle.pageLayout.follow, true, '넣는 자리의 구역(0)을 가리킨 묶음은 따라간다');
  await applyAll();
  let doc = await store.doc(docId);
  assert.equal(doc.sections.length, 2); assert.equal(store.readMeta(docId).proposals.filter((p) => p.status !== 'applied').length, 0, '모두 반영됨');
  assert.match(doc.sections[0].xml, /<hp:pageNum\b/); assert.match(doc.sections[0].xml, /<hp:pageHiding\b/); assert.equal(doc.text('s1/p0', 'final'), '부록. 설비별 도입 명세표');
  // 구역이 둘인 지금 문서: 첫 구역 끝에 새 구역을 끼우면 있던 둘째 구역(부록)의 번호가 밀린다 — 그 구역을 가리킨 쪽 번호는 따라가지 않고 멈춘다
  const rid2 = (await service.createRequest(docId, { kind: 'instruct', instruction: '별첨을 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request.rid;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: rid2 });
  const mid = { ...APPENDIX, after: `s0/p${doc.sections[0].bodyParas.length - 1}`, fill: [{ op: 'insert', after: 's0/p0', paragraphs: [{ text: '별첨. 추진 일정' }] }] };
  const out2 = await service.agentEdit(docId, { rid: rid2, ops: [mid, { op: 'page_number', section: 1, position: 'BOTTOM_RIGHT' }] }, user, AGENT);
  assert.ok(!out2.failed?.length, JSON.stringify(out2.failed));
  const later = pending(store, docId).find((p) => p.type === 'page_layout' && p.pageLayout.ops.some((o) => o.op === 'page_number'));
  assert.notEqual(later.pageLayout.follow, true, '뒤 구역을 가리킨 묶음은 따라가지 않는다');
  const ins = pending(store, docId).find((p) => p.pid !== later.pid); await service.applyProposal(docId, ins.pid, user);
  await assert.rejects(() => service.applyProposal(docId, later.pid, user), (e) => { assert.equal(e.code, 'STALE'); assert.match(e.message, /구역 수 2 → 3/); return true; });
  doc = await store.doc(docId); assert.equal(doc.sections.length, 3); assert.equal(doc.text('s1/p0', 'final'), '별첨. 추진 일정');
});

test('② 글 조각에 문단의 style 을 되풀이한 꼴은 받는다 — 다른 값이면 예전대로 거절', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const same = { op: 'insert', after: 's0/p0', paragraphs: [{ style: '바탕글', runs: [{ text: '(문화·여가) ', char: { bold: true } }, { text: '문화·여가는 5년 내내 가장 낮은 분야임', style: '바탕글' }] }] };
  const ok = await service.agentEdit(docId, { rid, dryRun: true, ops: [same] }, user, AGENT);
  assert.ok(!ok.failed?.length, JSON.stringify(ok.failed));
  const saved = await service.agentEdit(docId, { rid, ops: [same] }, user, AGENT);
  assert.ok(!saved.failed?.length, JSON.stringify(saved.failed));
  for (;;) { const p = pending(store, docId)[0]; if (!p) break; await service.applyProposal(docId, p.pid, user); }
  assert.equal((await store.doc(docId)).text('s0/p1', 'final'), '(문화·여가) 문화·여가는 5년 내내 가장 낮은 분야임');
  // 문단 style 과 다른 값 · 문단 style 이 없는 조각의 style 은 무엇을 뜻하는지 정할 수 없다 — 받는 키를 알린다
  for (const bad of [{ style: '바탕글', runs: [{ text: '가', style: '개요 1' }] }, { runs: [{ text: '가', style: '바탕글' }] }]) {
    const out = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'insert', after: 's0/p0', paragraphs: [bad] }] }, user, AGENT);
    assert.equal(out.failed?.length, 1, JSON.stringify(out)); assert.match(out.failed[0].error, /runs\[0\]/); assert.match(out.failed[0].error, /받는 키: text, charPrId, char/);
  }
});

test("③ read(view='attachment', id='template') — 무엇이고 어디서 보는지 알린다(끄면 예전 글 그대로)", { timeout: 120000 }, async (t) => {
  const { service, docId } = setup(t);
  await assert.rejects(() => service.agentRead(docId, { view: 'attachment', item: 'template' }, user), (e) => {
    assert.equal(e.code, 'NO_ATTACHMENT'); assert.match(e.message, /첨부가 없습니다: template/); assert.match(e.message, /이 문서의 빈 서식/); assert.match(e.message, /read\(view='styles'\)/); assert.match(e.message, /attachment_id:'template'/); return true; });
  await assert.rejects(() => service.agentRead(docId, { view: 'attachment', item: 'a7' }, user), (e) => { assert.equal(e.code, 'NO_ATTACHMENT'); assert.doesNotMatch(e.message, /빈 서식/); return true; });
  const off = setup(t, { agency: false });
  await assert.rejects(() => off.service.agentRead(off.docId, { view: 'attachment', item: 'template' }, user), (e) => { assert.equal(e.code, 'NO_ATTACHMENT'); assert.doesNotMatch(e.message, /빈 서식/); return true; });
});

// [hwpx-cowork] 2026-12-25(5) 운영 5차 E2(서버 AI): 그림을 다시 미리 보고 저장해 둔 dry_run 의 figure op 를 patch {merge:{preview:'새 id'}} 로 바꾸려다 거절됐다 —
// 저장해 둔 op 는 옛 미리보기를 svg 로 푼 꼴이라 'preview·svg·attachment_id 가운데 하나만'에 걸렸다. 새 그림이 옛 그림을 대신하는 것이 분명하므로 받는다(server/mcp2/dry-run-store.js mergeObject)
test('④ 저장해 둔 dry_run 의 그림을 다시 미리 본 id 로 바꾸는 patch — 새 그림이 옛 그림을 대신한다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const svg = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200"><rect x="10" y="10" width="380" height="180" fill="${fill}"/></svg>`;
  const first = await service.previewFigure(docId, { svg: svg('#2F5597'), widthMm: 100 }, { by: user.name });
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [BODY, { op: 'figure', after: 's0/p0', preview: first.preview, caption: '추이' }] }, user, AGENT);
  assert.ok(dry.dry_run_id && !dry.failed?.length, JSON.stringify(dry.failed));
  const second = await service.previewFigure(docId, { svg: svg('#C00000'), widthMm: 100 }, { by: user.name });
  assert.notEqual(second.preview, first.preview);
  const out = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, patch: [{ op: 1, merge: { preview: second.preview } }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed)); assert.ok(out.saved.length >= 2);
  for (;;) { const p = pending(store, docId)[0]; if (!p) break; await service.applyProposal(docId, p.pid, user); }
  const doc = await store.doc(docId);
  assert.equal((doc.sections[0].xml.match(/<hp:pic\b/g) || []).length, 1, '그림 하나');
  // svg 를 직접 준 꼴로 바꾸는 patch 도 같다(저장해 둔 svg 를 새 svg 가 대신한다 — 이것은 전부터 됐다), 둘을 함께 주면 전처럼 거절
  const dry2 = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'figure', after: 's0/p1', preview: second.preview }] }, user, AGENT);
  const both = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: dry2.dry_run_id, patch: [{ op: 0, merge: { preview: first.preview, svg: svg('#000000') } }] }, user, AGENT);
  assert.equal(both.failed?.length, 1, JSON.stringify(both)); assert.match(both.failed[0].error, /preview·svg·attachment_id 가운데 하나만/);
});

// [hwpx-cowork] 2026-12-29 네 경로 실험 1라운드(같은 지시를 Codex·Claude Code·Claude API·Antigravity 에)에서 막힌 꼴
test('⑤ 미리 해 본 사본의 번호 점검 — read(view=\'numbering\', dry_run_id): 저장하기 전에 캡션 번호를 본다', { timeout: 120000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const out = await service.agentEdit(docId, { rid, dryRun: true, ops: [BODY, { op: 'table', after: 's0/p0', caption: '연도별 투자', rows: [['구분', '금액'], ['2027년', '10']] }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const got = await service.agentRead(docId, { view: 'numbering', dryRunId: out.dry_run_id }, user);
  assert.match(got.text, /dry_run\('dr[0-9a-f]+'\) 사본/); assert.match(got.text, /연도별 투자/); assert.match(got.text, /표 1/);
  assert.match((await service.agentRead(docId, { view: 'numbering' }, user)).text, /문서에 표·그림·수식이 없다/, '저장한 문서는 그대로');
  await assert.rejects(() => service.agentRead(docId, { view: 'memos', dryRunId: out.dry_run_id }, user), (e) => e.code === 'BAD_ARGS' && /저장한 문서의 보기다/.test(e.message), '사본에 없는 보기는 전처럼 알린다');
});

test('⑥ 없는 스타일 이름 — 앞 글자가 길게 같은 이름부터 보인다(기관 서식의 빈 줄 스타일)', { timeout: 120000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId);
  const define = ['3pt', '10pt', '15pt'].map((x) => ({ name: `가상부 업무계획 빈 줄 ${x}` })).concat([{ name: '가상부 업무계획 1수준 네모' }]);
  const out = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'styles', define }, { op: 'insert', after: 's0/p0', paragraphs: [{ text: '', style: '가상부 업무계획 빈 줄 12pt' }] }] }, user, AGENT);
  const why = String(out.failed?.[0]?.error); const list = /있는 스타일: ([^)]*)/.exec(why)?.[1].split(' · ') || [];
  assert.deepEqual(list.slice(0, 2).sort(), ['가상부 업무계획 빈 줄 10pt', '가상부 업무계획 빈 줄 15pt'], why.slice(0, 300)); assert.equal(list[2], '가상부 업무계획 빈 줄 3pt'); assert.ok(list.includes('바탕글'), '문서의 다른 스타일도 이어서');
});

test('⑦ 표 꼴의 한 칸 줄 — 머리행 한 칸은 모든 열에 같은 꼴로 받는다', { timeout: 120000 }, async (t) => {
  const { service, docId } = setup(t); const rid = await request(service, docId); const c = { valign: 'CENTER', paragraph: { align: 'CENTER' } };
  const ops = [BODY, { op: 'table', after: 's0/p0', rows: [['가', '나', '다'], ['1', '2', '3']], look: { kind: 'grid', header_rows: 1, header: [{ cells: [{ ...c, fill: '#3A3C84' }] }], body: { cells: [c, c, c] } } }];
  const out = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, AGENT); assert.ok(!out.failed?.length, JSON.stringify(out.failed));
});
