// [hwpx-cowork] 2026-12-25(4) 늦은 구역 나눔 + 차례(목차) — [모두 반영]의 차례는 '보통 제안 → 서식 묶음 → 차례 새로 고침 → 그 뒤 지우기'(server/memotext.js applyOrder)라
// 차례 제안은 번호가 작아도 늦은 구역 나눔보다 뒤에 반영된다. 모델을 부르지 않는다.
// 운영 4차 실험 E4(서버 AI — 목차가 있는 사업계획서): 모델은 dry_run 사본(차례까지 든 모습)의 주소로 부록 앞 구역 나눔을 냈는데
//   · '이 구역 나눔 제안은 … 먼저 #3 을 반영하세요'(#3 = 차례 제안 — 일부러 맨 뒤에 반영되는 것을 '앞 제안'으로 셌다)로 거절됐고
//   · 주소를 바꿔 가며 여러 번 다시 내다가 끝내 차례 제안을 거두고서야 구역을 나눴다(문서에서 목차가 빠졌다).
// 고친 뒤:
//  ① 차례가 있는 요청에서 dry_run 사본의 주소로 낸 늦은 구역 나눔이 한 번에 받아진다 — 이름표에 그 문단의 글
//  ② [모두 반영]하면 그 문단부터 새 구역이고 차례는 그대로 만들어진다(차례는 나뉜 뒤의 쪽 번호로) — 모든 제안이 반영된다
//  ③ 한 호출에 [내용…, 차례, 구역 나눔 …] 을 함께 내도 같다
//  ④ 차례가 만든 줄(목차 안의 문단)을 가리키면 그 까닭을 알린다
//  ⑤ 하나씩 반영: 차례를 구역 나눔보다 먼저 누르면 알린다 · 같은 요청의 앞 호출이 만든 머리말(id 가 만들 때마다 다르다)이 있어도 구역 나눔은 멈추지 않는다
//   node --test tests/mcp_late_split_toc.test.mjs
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
const TITLE = '부록. 설비별 도입 명세표';
const COVER = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '스마트공장 고도화 사업계획서' }] };
const TOC = { op: 'toc', create_if_missing: true, after: 's0/p0', collect_styles: ['&본문 1.'] };
const BODY = { op: 'insert', after: 's0/p0', paragraphs: [{ text: '사업 개요', style: '&본문 1.' }, { text: '본문 하나.' }, { text: '추진 계획', style: '&본문 1.' }, { text: '본문 둘.' }, { text: '기대 효과', style: '&본문 1.' }, { text: '본문 셋.' }] };
const APPENDIX = { op: 'insert', after: 's0/p0', paragraphs: [{ text: TITLE, style: '&본문 1.' }, { text: '부록의 설명 문단입니다.' }] };
const TABLE = { op: 'table', after: 's0/p0', caption: '설비별 도입 명세', rows: [['번호', '설비', '수량'], ['1', '수집 모듈', '24']] };
const PAGE = [{ op: 'header', section: 0, text: '사업계획서' }, { op: 'page_number', section: 0, position: 'BOTTOM_CENTER' }];
const CONTENT = [COVER, TOC, BODY, APPENDIX, TABLE, ...PAGE];
const split = (ref) => [{ op: 'split_section', before_ref: ref }, { op: 'paper', section: 1, orientation: 'landscape' }, { op: 'header', section: 1, text: '부록' }, { op: 'page_number', section: 1, position: 'BOTTOM_CENTER' }];

function setup(t) {
  setAgencySkill(true);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-late-toc-'));
  t.after(() => { setAgencySkill(true); assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false }, experiments: { agencySkill: true } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(path.join(root, 'server', 'templates', 'blank.hwpx')), by: user.name }).id;
  return { store, service, docId };
}
async function request(service, docId) {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction: '목차가 있는 사업계획서를 쓰고 부록은 가로 쪽에', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, user)).request;
  await service.agentTake(user, AGENT, 'sess-1', { docId, rid: r.rid });
  return r.rid;
}
const landscapeOf = (sec) => /\blandscape="([A-Z_]+)"/.exec(/<hp:pagePr\b[^>]*>/.exec(sec.xml)?.[0] || '')?.[1] ?? null;
const labelsOf = (out) => [...(out.structure?.labels || []), ...(out.saved || []).flatMap((s) => s.labels || [])].map(String);
/** dry_run 사본의 글에서 본문의 부록 제목 문단 주소(차례 줄에도 같은 글이 있다 — 글이 제목과 꼭 같은 문단).
 * [2026-12-25(6)] 줄 머리의 스타일 표시 〔…〕 도 걷는다 — 제목 뒤 본문이 제목 스타일을 물려받지 않게 된 뒤로 본문(바탕글) 다음의 제목 줄에 〔&본문 1.〕 이 붙는다(전에는 본문까지 같은 스타일이라 표시가 없었다) */
async function titleRef(service, docId, dryRunId) {
  const out = await service.agentRead(docId, { view: 'text', dryRunId }, user);
  const text = typeof out === 'string' ? out : String(out.text ?? JSON.stringify(out));
  const hits = [...text.matchAll(/\[(s\d+\/p\d+)\][^\n]*/g)].filter((m) => m[0].replace(/^\[[^\]]+\]\s*/, '').replace(/^〔[^〕]*〕\s*/, '').replace(/^\([^)]*\)\s*/, '').trim() === TITLE);
  assert.ok(hits.length >= 1, `사본에 부록 제목 문단이 없다: ${text.slice(0, 600)}`);
  return { ref: hits.at(-1)[1], text };
}
async function assertDone(store, docId, what) {
  const meta = store.readMeta(docId); const doc = await store.doc(docId);
  assert.deepEqual(meta.proposals.filter((p) => !['applied', 'withdrawn'].includes(p.status)).map((p) => `#${p.pid} ${p.type} ${p.status}`), [], `${what}: 모두 반영`);
  assert.equal(doc.sections.length, 2, `${what}: 구역 둘`);
  assert.equal(doc.text('s1/p0', 'final'), TITLE, `${what}: 부록 제목부터 새 구역`);
  assert.notEqual(landscapeOf(doc.sections[1]), landscapeOf(doc.sections[0]), `${what}: 새 구역만 가로`);
  const s0 = doc.sections[0].bodyParas.map((_, i) => doc.text(`s0/p${i}`, 'final'));
  assert.ok(s0.filter((x) => x.includes('추진 계획')).length >= 2, `${what}: 차례 줄과 본문 제목이 모두 앞 구역에 — ${JSON.stringify(s0).slice(0, 400)}`);
  assert.ok(meta.proposals.some((p) => p.type === 'toc' && p.status === 'applied'), `${what}: 차례 제안 반영`);
  return doc;
}

test('① ② 차례가 있는 요청 — dry_run 사본의 주소로 낸 구역 나눔이 한 번에 받아지고 차례도 만들어진다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const first = await service.agentEdit(docId, { rid, dryRun: true, ops: CONTENT }, user, AGENT);
  assert.ok(first.dry_run_id && !first.failed?.length, JSON.stringify(first.failed));
  const { ref } = await titleRef(service, docId, first.dry_run_id);
  // 실험의 꼴: 저장해 둔 dry_run 에 patch 로 구역 나눔과 새 구역의 쪽 설정을 더한다
  const second = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: first.dry_run_id, patch: split(ref).map((op) => ({ after_op: CONTENT.length - 1, add: op })).reverse() }, user, AGENT);
  assert.ok(!second.failed?.length, JSON.stringify(second.failed));
  assert.ok(labelsOf(second).some((l) => l.includes(`「${TITLE}」`) && l.includes('앞에서 구역 나누기')), JSON.stringify(second.structure));
  // 그 사본을 다시 읽으면 부록 제목이 새 구역의 첫 문단이다
  const copy = await service.agentRead(docId, { view: 'text', dryRunId: second.dry_run_id }, user);
  assert.match(typeof copy === 'string' ? copy : String(copy.text ?? JSON.stringify(copy)), new RegExp(`\\[s1/p0\\][^\\n]*${TITLE.replace('.', '\\.')}`));
  const saved = await service.agentEdit(docId, { rid, dryRunId: second.dry_run_id, done: '사업계획서를 쓰고 부록을 가로 구역에 넣었습니다.' }, user, AGENT);
  assert.ok(!saved.failed?.length && !saved.apply_failed?.length, JSON.stringify([saved.failed, saved.apply_failed]));
  await service.resolveRequest(docId, rid, { apply: 'rest' }, user);
  await assertDone(store, docId, '①②');
});

test('③ 한 호출에 내용·차례·구역 나눔을 함께 — 같은 결과', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const probe = await service.agentEdit(docId, { rid, dryRun: true, ops: CONTENT }, user, AGENT);
  const { ref } = await titleRef(service, docId, probe.dry_run_id);
  const out = await service.agentEdit(docId, { rid, ops: [...CONTENT, ...split(ref)], done: '끝' }, user, AGENT);
  assert.ok(!out.failed?.length && !out.apply_failed?.length, JSON.stringify([out.failed, out.apply_failed]));
  await service.resolveRequest(docId, rid, { apply: 'rest' }, user);
  await assertDone(store, docId, '③');
});

test('④ 차례가 만든 줄을 가리키면 그 까닭을 알린다 — 아무것도 저장하지 않는다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  const probe = await service.agentEdit(docId, { rid, dryRun: true, ops: CONTENT }, user, AGENT);
  const { text } = await titleRef(service, docId, probe.dry_run_id);
  // 차례 안의 줄: 글에 '추진 계획'이 들었지만 본문 제목(글이 꼭 '추진 계획')이 아닌 첫 문단
  const line = [...text.matchAll(/\[(s\d+\/p\d+)\][^\n]*/g)].find((m) => m[0].includes('추진 계획') && m[0].replace(/^\[[^\]]+\]\s*/, '').replace(/^\([^)]*\)\s*/, '').trim() !== '추진 계획');
  assert.ok(line, text.slice(0, 600));
  const out = await service.agentEdit(docId, { rid, ops: [...CONTENT, ...split(line[1])] }, user, AGENT);
  assert.equal(out.saved.length, 0); assert.equal(out.failed.length, 1);
  assert.match(out.failed[0].error, /split_section/); assert.match(out.failed[0].error, /뒤에 반영되는 제안\(차례 새로 고침 등\)이 만드는 문단/); assert.match(out.failed[0].error, /추진 계획/);
  assert.equal(store.readMeta(docId).proposals.length, 0);
});

// 하나씩 누르는 길: 차례 제안은 번호가 작아도 구역 나눔 뒤에 — 먼저 누르면 알리고 그대로 둔다. 구역 나눔을 반영한 뒤에는 된다(같은 요청이 앞에서 만든 머리말이 있어도 멈추지 않는다)
test('⑤ 하나씩 반영 — 차례를 구역 나눔보다 먼저 누르면 알린다 · 앞 호출이 만든 머리말(무작위 id)이 있어도 구역 나눔은 반영된다', { timeout: 120000 }, async (t) => {
  const { store, service, docId } = setup(t); const rid = await request(service, docId);
  // 앞 호출: 내용·차례·머리말·쪽 번호를 저장해 둔다(대기). 뒤 호출: 구역 나눔과 새 구역의 쪽 설정만
  const first = await service.agentEdit(docId, { rid, ops: CONTENT }, user, AGENT);
  assert.ok(!first.failed?.length, JSON.stringify(first.failed));
  const base = await service.agentEdit(docId, { rid, dryRun: true, ops: split('s0/p999') }, user, AGENT);   // 범위 밖 주소 → 오류 글이 반영한 뒤의 범위를 알린다
  assert.equal(base.failed?.length, 1, JSON.stringify(base)); assert.match(base.failed[0].error, /넣기를 반영한 뒤 s0 는 p1~p(\d+) 앞에서/);
  const last = Number(/p1~p(\d+) 앞에서/.exec(base.failed[0].error)[1]);
  // 끝 사본에서 부록 제목 = 끝에서 셋째 문단(제목·설명·표 문단 … 표 캡션 줄이 있을 수 있어 글로 찾는다)
  let ref = null;
  for (let i = last; i >= 1 && !ref; i--) { const out = await service.agentEdit(docId, { rid, dryRun: true, ops: split(`s0/p${i}`) }, user, AGENT); if (!out.failed?.length && labelsOf(out).some((l) => l.startsWith(`「${TITLE}」 앞에서 구역 나누기`))) ref = `s0/p${i}`; }
  assert.ok(ref, '끝 사본에서 부록 제목 문단의 주소');
  const second = await service.agentEdit(docId, { rid, ops: split(ref) }, user, AGENT);
  assert.ok(!second.failed?.length && !second.apply_failed?.length, JSON.stringify([second.failed, second.apply_failed]));
  const meta = () => store.readMeta(docId); const toc = meta().proposals.find((p) => p.type === 'toc'); const late = meta().proposals.find((p) => p.pageLayout?.late === true);
  assert.ok(toc && late); assert.ok(late.pageLayout.state.partsN, 'id 를 뺀 구역 구성 지문');
  // 번호 차례로 하나씩: 차례·구역 나눔만 남기고 모두 반영
  for (const p of meta().proposals.filter((x) => x.status === 'pending' && x.pid !== toc.pid && x.pid !== late.pid).sort((a, b) => a.pid - b.pid)) await service.applyProposal(docId, p.pid, user);
  assert.match((await store.doc(docId)).sections[0].xml, /<hp:header\b/, '앞 호출의 머리말이 반영돼 있다');
  await assert.rejects(() => service.applyProposal(docId, toc.pid, user), (e) => { assert.equal(e.code, 'STALE'); assert.match(e.message, new RegExp(`구역 나눔 제안 #${late.pid} 뒤에 반영합니다`)); return true; });
  await service.applyProposal(docId, late.pid, user);
  await service.applyProposal(docId, toc.pid, user);
  await assertDone(store, docId, '⑤');
});
