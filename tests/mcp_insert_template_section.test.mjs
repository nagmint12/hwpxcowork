// [hwpx-cowork] 2026-12-25 새로 쓰는 내용을 쪽 설정이 다른 새 구역에 — insert_document 의 attachment_id:'template'(이 문서의 빈 서식을 파일 없이 원본으로). 모델을 부르지 않는다.
// 운영 실험 12-24 E4('부록 표는 가로 방향 쪽에'): Claude Code·Claude API 모두 같은 호출의 새 문단에 split_section 을 걸다 거절됐고(구역 나눔은 문서에 있는 문단 앞에만 걸린다),
// 파일을 만들 수 있는 Claude Code 만 빈 서식을 받아 고쳐 올린 뒤 insert_document {new_section, fill} 로 가로 구역을 냈다. 파일을 만들지 못하는 API 길은 부록을 세로 쪽에 둔 채 끝냈다.
//  ① {attachment_id:'template', new_section:true, fill:[paper, insert, table]} — 서버가 빈 서식을 요청의 결과 파일로 붙여 원본으로 쓴다: 넣은 첫 문단부터 새 구역·그 구역만 가로
//  ② dry_run 뒤 같은 ops 를 저장해도 빈 서식 첨부는 하나 · 영수증 notes 가 붙인 첨부 번호를 알린다
//  ③ 맡은 요청 없이 낸 호출·기관 서식 끔은 예전 그대로(서버가 아무것도 붙이지 않는다)
//  ④ 같은 호출의 새 문단을 가리킨 split_section 은 받는다(2026-12-25(2) — 예전에는 오류 글이 이 길을 알렸다)
//  ⑥ 첫 문단의 감추기 부호는 새 구역으로 따라가지 않는다(2026-12-25(3))
//   node --test tests/mcp_insert_template_section.test.mjs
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
const APPENDIX = (attachment_id) => ({ op: 'insert_document', after: 's0/p0', attachment_id, new_section: true, fill: [
  { op: 'paper', section: 0, orientation: 'landscape' },
  { op: 'insert', after: 's0/p0', paragraphs: [{ text: '부록. 설비별 도입 명세표' }] },
  { op: 'table', after: 's0/p0', caption: '설비별 도입 명세', rows: [['번호', '구분', '설비', '규격', '수량', '단가', '금액', '공정', '연계', '시기', '비고'], ['1', '하드웨어', '수집 모듈', 'OPC UA', '24', '1,500', '36,000', '선삭', 'MES', '2027. 5.', '-']] },
] });
const BODY = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '본문 제목' }, { text: '본문 첫 문단입니다.' }, { text: '본문 둘째 문단입니다.' }] };

function setup(t, { agency = true } = {}) {
  setAgencySkill(agency);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-template-section-'));
  t.after(() => { setAgencySkill(true); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, ...(agency ? { experiments: { agencySkill: true } } : {}) };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '부록을 가로 쪽에 넣어 줘', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const paperOf = (sec) => { const pp = /<hp:pagePr\b[^>]*>/.exec(sec.xml)?.[0] || ''; return { landscape: /\blandscape="([A-Z_]+)"/.exec(pp)?.[1] ?? null, tables: (sec.xml.match(/<hp:tbl\b/g) || []).length, paras: sec.bodyParas.length }; };
const noteTexts = (out) => (Array.isArray(out.notes) ? out.notes : []).map((n) => String(n?.note ?? n));

test("① ② attachment_id:'template' — 새 내용을 가로 새 구역에: 넣은 첫 문단부터 새 구역, 빈 서식 첨부는 하나", { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const ops = [BODY, APPENDIX('template')];
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops }, user, AGENT);
  assert.ok(!dry.failed?.length, JSON.stringify(dry.failed));
  const out = await service.agentEdit(docId, { rid, ops }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  const atts = store.readMeta(docId).attachments;
  assert.equal(atts.length, 1, 'dry_run 과 저장이 같은 빈 서식을 한 번만 붙인다'); assert.match(atts[0].name, /빈 서식\.hwpx$/);
  assert.ok(noteTexts(out).some((n) => n.includes("attachment_id:'template'") && n.includes(`첨부 ${atts[0].aid}`)), JSON.stringify(out.notes));
  const before = paperOf((await store.doc(docId)).sections[0]);
  for (;;) { const p = store.readMeta(docId).proposals.find((x) => x.status === 'pending'); if (!p) break; await service.applyProposal(docId, p.pid, user); }
  const doc = await store.doc(docId);
  assert.equal(doc.sections.length, 2, '넣은 첫 문단부터 새 구역');
  const [s0, s1] = doc.sections.map(paperOf);
  assert.equal(s0.landscape, before.landscape, '앞 구역의 용지는 그대로'); assert.notEqual(s1.landscape, s0.landscape, '새 구역만 가로');
  assert.equal(s1.tables, 1); assert.equal(s0.tables, 0);
  assert.equal(doc.text('s1/p0', 'final'), '부록. 설비별 도입 명세표'); assert.ok(doc.sections[0].bodyParas.length >= 4);
});

test('③ 맡은 요청 없이 낸 호출·기관 서식 끔은 예전 그대로 — 서버가 아무것도 붙이지 않는다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t);
  let failed = null;
  try { const out = await service.agentEdit(docId, { ops: [BODY, APPENDIX('template')] }, user, AGENT); failed = out.failed?.length ? JSON.stringify(out.failed) : null; } catch (e) { failed = e.message; }
  assert.ok(failed, '요청이 없으면 template 을 풀지 않는다 — 그 op 가 첨부를 찾지 못해 거절된다'); assert.equal(store.readMeta(docId).attachments.length, 0); assert.equal(store.readMeta(docId).proposals.length, 0);
  const off = setup(t, { agency: false }); const rid = await request(off.service, off.docId);
  let failedOff = null;
  try { const out = await off.service.agentEdit(off.docId, { rid, ops: [BODY, { op: 'insert_document', after: 's0/p0', attachment_id: 'template' }] }, user, AGENT); failedOff = out.failed?.length ? JSON.stringify(out.failed) : null; } catch (e) { failedOff = e.message; }
  assert.ok(failedOff, '끔: 예전처럼 없는 첨부'); assert.equal(off.store.readMeta(off.docId).attachments.length, 0);
});

// [hwpx-cowork] 2026-12-25(2) 2차 운영 실험 E4 두 건: 구역 나눔 거절 글을 보고 저장해 둔 dry_run 에 patch(set)로 이 op 를 냈다가 '첨부가 없습니다: template' 을 받았다 —
// 직접 낸 ops 만 풀고 patch 로 온 op 는 풀지 않았다. patch 의 세 꼴(set·add·merge) 모두 같은 길이어야 한다
test("⑤ 저장해 둔 dry_run 을 patch 로 고쳐 넣은 attachment_id:'template' — set·add·merge 모두 직접 낸 것과 같다", { timeout: 180000 }, async (t) => {
  const PLAIN = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '부록(세로 쪽에 둔 초안)' }] };
  const routes = {
    set: { first: [BODY, PLAIN], patch: [{ op: 1, set: APPENDIX('template') }] },
    add: { first: [BODY], patch: [{ after_op: 0, add: APPENDIX('template') }] },
    merge: { first: [BODY, APPENDIX('a9')], patch: [{ op: 1, merge: { attachment_id: 'template' } }], firstFails: true },
  };
  for (const [name, r] of Object.entries(routes)) {
    const { store, service, docId } = setup(t); const rid = await request(service, docId);
    const first = await service.agentEdit(docId, { rid, dryRun: true, ops: r.first }, user, AGENT);
    assert.ok(first.dry_run_id, `${name}: dry_run_id`); assert.equal(!!first.failed?.length, !!r.firstFails, `${name}: 첫 dry_run ${JSON.stringify(first.failed)}`);
    const second = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: first.dry_run_id, patch: r.patch }, user, AGENT);
    assert.ok(!second.failed?.length, `${name}: ${JSON.stringify(second.failed)}`); assert.ok(second.dry_run_id, `${name}: 고친 dry_run_id`);
    const atts = store.readMeta(docId).attachments; assert.equal(atts.length, 1, `${name}: 빈 서식 첨부 하나`); assert.match(atts[0].name, /빈 서식\.hwpx$/);
    assert.ok(noteTexts(second).some((n) => n.includes("attachment_id:'template'") && n.includes(`첨부 ${atts[0].aid}`)), `${name}: ${JSON.stringify(second.notes)}`);
    // 고친 dry_run 을 그대로 저장 — 기억한 op 는 첨부 번호를 쓰므로 다시 붙이지 않는다
    const saved = await service.agentEdit(docId, { rid, dryRunId: second.dry_run_id }, user, AGENT);
    assert.ok(!saved.failed?.length, `${name}: 저장 ${JSON.stringify(saved.failed)}`); assert.equal(store.readMeta(docId).attachments.length, 1, `${name}: 저장 뒤에도 첨부 하나`);
    for (;;) { const p = store.readMeta(docId).proposals.find((x) => x.status === 'pending'); if (!p) break; await service.applyProposal(docId, p.pid, user); }
    const doc = await store.doc(docId); assert.equal(doc.sections.length, 2, `${name}: 새 구역`);
    const [s0, s1] = doc.sections.map(paperOf); assert.notEqual(s1.landscape, s0.landscape, `${name}: 새 구역만 가로`); assert.equal(s1.tables, 1, `${name}: 표는 새 구역에`);
    assert.equal(doc.text('s1/p0', 'final'), '부록. 설비별 도입 명세표');
  }
});

// [hwpx-cowork] 2026-12-25(3) 검증 지적: 첫 문단에 표지 쪽 감추기 부호가 든 문서에서 빈 서식을 새 구역으로 넣으면 그 부호가 새 구역 첫 문단에도 들어가 부록 첫 쪽의 머리말·쪽 번호가 감춰졌다.
// 새 구역의 원본으로 쓰는 빈 서식에서는 그 쪽에만 듣는 부호(감추기)와 새 번호를 뺀다 — 내려받는 빈 서식(get_attachment_file 'template')은 예전 그대로
test('⑥ 첫 문단의 감추기 부호는 새 구역으로 따라가지 않는다 — 내려받는 빈 서식은 그대로', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const first = await service.agentEdit(docId, { rid, ops: [BODY, { op: 'header', section: 0, text: '문서 머리말' }, { op: 'code', action: 'insert', kind: 'page_hiding', at: 's0/p0', hide: ['header', 'page_number'] }] }, user, AGENT);
  assert.ok(!first.failed?.length, JSON.stringify(first.failed));
  for (;;) { const p = store.readMeta(docId).proposals.find((x) => x.status === 'pending'); if (!p) break; await service.applyProposal(docId, p.pid, user); }
  assert.match((await store.doc(docId)).sections[0].xml, /<hp:pageHiding\b/, '표지 쪽 감추기가 든 문서');
  const plain = await service.documentFile(docId, 'template'); const asSection = await service.documentFile(docId, 'template', { asSection: true });
  assert.notEqual(plain.key, asSection.key, '두 빈 서식은 다르다');
  const out = await service.agentEdit(docId, { rid, ops: [APPENDIX('template')] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  for (;;) { const p = store.readMeta(docId).proposals.find((x) => x.status === 'pending'); if (!p) break; await service.applyProposal(docId, p.pid, user); }
  const doc = await store.doc(docId); assert.equal(doc.sections.length, 2);
  assert.match(doc.sections[0].xml, /<hp:pageHiding\b/, '앞 구역의 감추기는 그대로'); assert.doesNotMatch(doc.sections[1].xml, /<hp:pageHiding\b/, '새 구역 첫 쪽은 감추지 않는다');
  assert.equal(doc.text('s1/p0', 'final'), '부록. 설비별 도입 명세표');
});

// [hwpx-cowork] 2026-12-25(2) 같은 호출의 새 문단 앞 구역 나눔은 이제 받는다(늦은 구역 나눔 — tests/mcp_late_split_section.test.mjs). 예전에는 이 꼴이 '구역 나눔 위치가 본문 문단 범위 밖'으로
// 거절되고 오류 글이 attachment_id:'template' 길을 알렸다 — 넣을 내용이 없는 호출의 범위 밖 주소만 그 오류다(그 글은 위 시험 파일 ⑥)
test('④ 같은 호출의 새 문단을 가리킨 split_section 은 받는다 — template 넣기와 두 길 모두 된다', async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const out = await service.agentEdit(docId, { rid, dryRun: true, ops: [BODY, { op: 'split_section', before_ref: 's0/p3' }, { op: 'paper', section: 1, orientation: 'landscape' }] }, user, AGENT);
  assert.ok(!out.failed?.length, JSON.stringify(out.failed));
  assert.ok((out.structure?.labels || []).some((l) => String(l).includes('「본문 둘째 문단입니다.」') && String(l).includes('구역 나누기')), JSON.stringify(out.structure));
  assert.equal(store.readMeta(docId).proposals.length, 0);
});
