// [hwpx-cowork] 2026-12-10 dry_run 결과 그대로 저장(dry_run_id) 및 부분 수정(patch) 시험. 모델을 부르지 않는다.
//   node --test tests/mcp_dry_run_commit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Service } from '../server/service.js';
import { Store } from '../server/store.js';
import { DRY_RUN_LIMITS, applyDryRunPatch } from '../server/mcp2/dry-run-store.js';
import { startServer, uploadDoc } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPORT = path.join(root, 'tutorial', 'AI 활용 심화 — 연습 보고서.hwpx');
const user = { name: '시험 사용자', role: 'admin', agentSession: 'sess-1' };
const otherUser = { name: '다른 사용자', role: 'admin', agentSession: 'sess-2' };
const AGENT = 'claude-code';

function setup(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-dryrun-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const config = { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config, ai: { enabled: false } });
  const docId = store.create({ fileName: 'report.hwpx', bytes: fs.readFileSync(REPORT), by: user.name }).id;
  return { store, service, docId };
}

async function request(service, docId, instruction = '고쳐 줘', who = user, sess = 'sess-1') {
  const r = (await service.createRequest(docId, { kind: 'instruct', instruction, target: { scope: 'document', ref: 's0/p0' }, route: 'queue' }, who)).request;
  await service.agentTake(who, AGENT, sess, { docId, rid: r.rid });
  return r.rid;
}

test('applyDryRunPatch: 원본 인덱스 기준으로 삭제·수정·추가 시 인덱스 밀림 없음 + runs/text 정리 + 원본 불변', () => {
  const baseOps = [
    { op: 'replace', at: 's1/p1', find: '가상의', with: '예시', reason: '초안' },
    { op: 'insert', after: 's1/p3', paragraphs: [
      { runs: [{ text: '(요약) ', char: { bold: true } }, { text: '긴 요약 문단' }], style: '바탕글' },
      { text: '삭제할 문단 1' },
      { text: '유지할 문단 2', reason: '유지' },
      { text: '삭제할 문단 3' },
      { text: '수정할 문단 4', bad_key: 1 },
    ] },
    { op: 'table', after: 's1/p3', caption: '표 제목', rows: [['열1', '열2'], ['값1', '값2'], ['삭제행', '0']] },
    { op: 'insert', after: 's1/p3', text: '단일 문단' },
  ];
  const snapshot = JSON.stringify(baseOps);

  const res = applyDryRunPatch(baseOps, [
    { op: 0, merge: { with: '모의', reason: null } },
    { op: 1, paragraph: 0, merge: { text: '짧은 요약' } },            // runs 자동 제거
    { op: 1, paragraphs: [1, 3], remove: true },                      // 다중 삭제 (뒤 번호 4 안 밀림)
    { op: 1, paragraph: 4, merge: { text: '고친 문단 4', bad_key: null } }, // null 키 삭제
    { op: 1, after_paragraph: 2, add: { text: '2 뒤에 끼운 문단' } },
    { op: 2, row: 2, remove: true },
    { op: 2, row: 1, set: ['수정1', '수정2'] },
    { op: 2, after_row: 1, add: ['추가1', '추가2'] },
    { op: 3, paragraph: 0, merge: { text: '정규화된 단일 문단' } },   // text-only insert 자동 정규화
    { after_op: 0, add: { op: 'memo', at: 's1/p1', text: '중간 메모' } },
  ]);

  assert.ok(!res.errors, JSON.stringify(res.errors));
  assert.equal(JSON.stringify(baseOps), snapshot, '원본 ops 는 변하지 않는다');
  assert.equal(res.ops.length, 5);
  assert.deepEqual(res.ops[0], { op: 'replace', at: 's1/p1', find: '가상의', with: '모의' });
  assert.deepEqual(res.ops[1], { op: 'memo', at: 's1/p1', text: '중간 메모' });
  assert.deepEqual(res.ops[2].paragraphs, [
    { style: '바탕글', text: '짧은 요약' },
    { text: '유지할 문단 2', reason: '유지' },
    { text: '2 뒤에 끼운 문단' },
    { text: '고친 문단 4' },
  ]);
  assert.deepEqual(res.ops[3].rows, [['열1', '열2'], ['수정1', '수정2'], ['추가1', '추가2']]);
  assert.deepEqual(res.ops[4], { op: 'insert', after: 's1/p3', paragraphs: [{ text: '정규화된 단일 문단' }] });

  // 충돌·범위 오류 거부
  const conflict = applyDryRunPatch(baseOps, [
    { op: 1, remove: true },
    { op: 1, paragraph: 0, merge: { text: '충돌' } },
  ]);
  assert.ok(conflict.errors?.length);
  const allRemoved = applyDryRunPatch(baseOps, [{ op: 3, paragraph: 0, remove: true }]);
  assert.ok(allRemoved.errors?.length);
  assert.match(allRemoved.errors[0].error, /모든 문단을 지웠습니다/);
});

test('기본 경로: dry_run → dry_run_id 로 ops 없이 그대로 저장(+ done), 재커밋 방지, 기존 직접 저장·전체 재출력 경로 유지', async (t) => {
  const { service, store, docId } = setup(t);
  const rid = await request(service, docId);

  // 1) dry_run 실행 → dry_run_id 발급, 문서는 저장되지 않음
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [
    { op: 'replace', at: 's1/p1', find: '가상의', with: '모의' },
    { op: 'insert', after: 's1/p3', paragraphs: [{ text: '', reason: '장 앞 빈 줄' }, { text: '새 문단 하나' }] },
  ] }, user, AGENT);
  assert.ok(!dry.failed, JSON.stringify(dry));
  assert.equal(dry.dry_run, true);
  assert.match(dry.dry_run_id, /^dr[0-9a-f]{6}$/);
  assert.match(dry.note, new RegExp(dry.dry_run_id));
  assert.equal((await service.listProposals(docId)).length, 0);

  // 2) dry_run_id 만으로 그대로 저장 + done 완료
  const committed = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, done: 'dry_run 결과를 그대로 저장했습니다.' }, user, AGENT);
  assert.ok(!committed.failed, JSON.stringify(committed));
  assert.equal(committed.completed, true);
  assert.ok(committed.saved.length >= 2, JSON.stringify(committed.saved));
  const props = store.readMeta(docId).proposals.filter((p) => p.rid === rid);
  assert.equal(props.length, 3);
  assert.equal(props[1].reason, '장 앞 빈 줄');

  // 3) 이미 커밋한 dry_run_id 재사용 거부
  const rid2 = await request(service, docId, '두 번째 요청');
  const again = await service.agentEdit(docId, { rid: rid2, dryRunId: dry.dry_run_id }, user, AGENT);
  assert.deepEqual(again.saved, []);
  assert.match(again.failed[0].error, /다른 요청/);

  // 같은 요청 번호라도 이미 커밋됐으면 COMMITTED (요청 없는 호출로 검증)
  const dryNoRid = await service.agentEdit(docId, { dryRun: true, ops: [{ op: 'insert', after: 's1/p3', text: '무요청 문단' }] }, user, AGENT);
  const okNoRid = await service.agentEdit(docId, { dryRunId: dryNoRid.dry_run_id }, user, AGENT);
  assert.ok(!okNoRid.failed, JSON.stringify(okNoRid));
  const dupNoRid = await service.agentEdit(docId, { dryRunId: dryNoRid.dry_run_id }, user, AGENT);
  assert.deepEqual(dupNoRid.saved, []);
  assert.match(dupNoRid.failed[0].error, /이미 저장했습니다/);

  // 4) 기존 경로 유지: dry_run 없이 바로 ops 저장
  const direct = await service.agentEdit(docId, { rid: rid2, ops: [{ op: 'insert', after: 's1/p3', text: '직접 저장' }] }, user, AGENT);
  assert.ok(!direct.failed && direct.saved.length === 1);

  // 5) 기존 재출력 경로 유지: dry_run 뒤 dry_run_id 없이 새 ops 전체로 저장
  const dry3 = await service.agentEdit(docId, { rid: rid2, dryRun: true, ops: [{ op: 'insert', after: 's1/p3', text: '초안' }] }, user, AGENT);
  assert.ok(dry3.dry_run_id);
  const rewrite = await service.agentEdit(docId, { rid: rid2, ops: [{ op: 'insert', after: 's1/p3', text: '처음부터 다시 쓴 문단' }], done: '전체 재출력 완료' }, user, AGENT);
  assert.ok(!rewrite.failed && rewrite.completed === true);
});

test('dry_run_id + patch: 일부 수정 후 재 dry_run(새 id, 원본 불변) → 커밋, 실패한 호출도 dry_run_id 로 복구', async (t) => {
  const { service, store, docId } = setup(t);
  const rid = await request(service, docId, '5쪽 맞춰 줘');

  // 1) 스키마 실패한 dry_run 도 dry_run_id 를 발급 → 틀린 키만 patch 로 제거해 통과
  const badDry = await service.agentEdit(docId, { rid, dryRun: true, ops: [
    { op: 'replace', at: 's1/p1', find: '가상의', with: '모의' },
    { op: 'insert', after: 's1/p3', paragraphs: [
      { text: '첫 문단', bogus: 123 },
      { text: '둘째 문단(삭제 예정)' },
      { text: '셋째 문단(축소 예정)' },
    ] },
  ] }, user, AGENT);
  assert.deepEqual(badDry.saved, []);
  assert.ok(badDry.failed?.length === 1);
  assert.match(badDry.dry_run_id, /^dr[0-9a-f]{6}$/);

  // 틀린 키만 patch 로 제거해서 다시 dry_run → 새 dry_run_id 발급
  const fixedDry = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: badDry.dry_run_id, patch: [
    { op: 1, paragraph: 0, merge: { bogus: null } },
  ] }, user, AGENT);
  assert.ok(!fixedDry.failed, JSON.stringify(fixedDry));
  assert.match(fixedDry.dry_run_id, /^dr[0-9a-f]{6}$/);
  assert.notEqual(fixedDry.dry_run_id, badDry.dry_run_id);

  // 잘못된 patch 를 주면 원본 fixedDry.dry_run_id 는 그대로 남아 있다
  const badPatch = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: fixedDry.dry_run_id, patch: [
    { op: 99, remove: true },
  ] }, user, AGENT);
  assert.ok(badPatch.failed?.length);
  assert.equal(badPatch.dry_run_id, fixedDry.dry_run_id);

  // 2) fixedDry 에서 문단 1개 삭제 + 1개 축소하며 바로 저장 + done
  const saved = await service.agentEdit(docId, {
    rid,
    dryRunId: fixedDry.dry_run_id,
    patch: [
      { op: 1, paragraph: 1, remove: true },
      { op: 1, paragraph: 2, merge: { text: '셋째 문단(축소됨)' } },
    ],
    done: '불필요한 문단을 줄여 저장했습니다.',
  }, user, AGENT);
  assert.ok(!saved.failed, JSON.stringify(saved));
  assert.equal(saved.completed, true);
  const inserted = store.readMeta(docId).proposals.filter((p) => p.rid === rid && p.type === 'insert').map((p) => p.text);
  assert.deepEqual(inserted, ['첫 문단', '셋째 문단(축소됨)']);
});

test('안전장치: 다른 문서·사용자·요청·TTL 만료·인자 충돌·bundle 승계·문서 버전 변경 안내', async (t) => {
  const { service, store, docId } = setup(t);
  const docId2 = store.create({ fileName: 'other.hwpx', bytes: fs.readFileSync(REPORT), by: user.name }).id;
  const rid = await request(service, docId);

  const dry = await service.agentEdit(docId, { rid, dryRun: true, bundle: 'format', ops: [
    { op: 'format', at: 's1/p1', char: { bold: true } },
  ] }, user, AGENT);
  assert.ok(!dry.failed && dry.dry_run_id && dry.bundle === 'format');

  // 인자 충돌 검사
  const both = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, ops: [{ op: 'insert', after: 's1/p3', text: 'x' }] }, user, AGENT);
  assert.match(both.failed[0].error, /함께 쓰지 않습니다/);
  const patchOnly = await service.agentEdit(docId, { rid, patch: [{ op: 0, remove: true }] }, user, AGENT);
  assert.match(patchOnly.failed[0].error, /dry_run_id 와 함께/);
  const neither = await service.agentEdit(docId, { rid }, user, AGENT);
  assert.match(neither.failed[0].error, /ops 또는 dry_run_id/);

  // 다른 문서·다른 사용자 차단
  const otherDoc = await service.agentEdit(docId2, { dryRunId: dry.dry_run_id }, user, AGENT);
  assert.match(otherDoc.failed[0].error, /다른 문서/);
  const otherWho = await service.agentEdit(docId, { dryRunId: dry.dry_run_id }, otherUser, AGENT);
  assert.match(otherWho.failed[0].error, /찾지 못했습니다/);

  // 문서 버전이 바뀐 뒤 커밋: 현재 문서 기준으로 재검사 + versionNote + bundle:'format' 자동 승계
  await service.addMemo(docId, { ref: 's1/p2', text: '버전 올리기용 메모' }, user, AGENT);
  const committed = await service.agentEdit(docId, { rid, dryRunId: dry.dry_run_id, done: '서식 적용 완료' }, user, AGENT);
  assert.ok(!committed.failed, JSON.stringify(committed));
  assert.equal(committed.bundle?.kind, 'format');
  assert.ok((committed.notes || []).some((n) => String(n).includes('문서가 v')));

  // TTL 만료 검사
  const prevTtl = DRY_RUN_LIMITS.ttlMs;
  try {
    const dryTtl = await service.agentEdit(docId, { dryRun: true, ops: [{ op: 'insert', after: 's1/p3', text: 'ttl' }] }, user, AGENT);
    DRY_RUN_LIMITS.ttlMs = 0;
    const expired = await service.agentEdit(docId, { dryRunId: dryTtl.dry_run_id }, user, AGENT);
    assert.match(expired.failed[0].error, /찾지 못했습니다/);
  } finally {
    DRY_RUN_LIMITS.ttlMs = prevTtl;
  }
});

test('MCP v3 E2E: 실제 /mcp 도구 호출로 dry_run → patch → dry_run_id 커밋', async (t) => {
  const srv = await startServer({ ai: 'off', config: { verify: { pages: false } } });
  t.after(() => srv.stop());
  const docId = (await uploadDoc(srv.base, srv.tokens.a, REPORT, 'report.hwpx')).id;
  const A = srv.api('a');
  const reqRes = await A(`/api/docs/${docId}/requests`, {
    method: 'POST',
    body: { kind: 'instruct', instruction: '예시 수정', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' },
  });
  const rid = reqRes.request.rid;

  const mcp = await connectV3(srv, 'a', { agent: 'Claude', session: 'sess-e2e-1' });
  t.after(() => mcp.close());
  await mcp.task(docId, rid);

  const d1 = await mcp.call('edit', {
    doc_id: docId,
    request_id: rid,
    expected_attempt: 1,
    dry_run: true,
    ops: [
      { op: 'insert', after: 's1/p3', paragraphs: [{ text: '문단 A' }, { text: '문단 B' }] },
    ],
  });
  assert.match(d1.dry_run_id, /^dr[0-9a-f]{6}$/);

  const d2 = await mcp.call('edit', {
    doc_id: docId,
    request_id: rid,
    expected_attempt: 1,
    dry_run: true,
    dry_run_id: d1.dry_run_id,
    patch: [{ op: 0, paragraph: 1, merge: { text: '문단 B(수정)' } }],
  });
  assert.match(d2.dry_run_id, /^dr[0-9a-f]{6}$/);

  const f = await mcp.call('edit', {
    doc_id: docId,
    request_id: rid,
    expected_attempt: 1,
    dry_run_id: d2.dry_run_id,
    done: 'MCP v3 dry_run_id 커밋 완료',
  });
  assert.equal(f.completed, true);
  assert.equal(f.saved.reduce((n, x) => n + (x.count || 1), 0), 2);
});

test('dry_run 상태에서 read(view=check|preview, dry_run_id)로 저장 전 점검·쪽 그림 PNG 확인 + patch 후 재확인', async (t) => {
  const srv = await startServer({ ai: 'off' });
  t.after(() => srv.stop());
  const docId = (await uploadDoc(srv.base, srv.tokens.a, REPORT, 'report.hwpx')).id;
  const docId2 = (await uploadDoc(srv.base, srv.tokens.a, REPORT, 'other.hwpx')).id;
  const A = srv.api('a');
  const reqRes = await A(`/api/docs/${docId}/requests`, {
    method: 'POST',
    body: { kind: 'instruct', instruction: '예시 추가', target: { scope: 'document', ref: 's0/p0' }, route: 'queue' },
  });
  const rid = reqRes.request.rid;

  const mcp = await connectV3(srv, 'a', { agent: 'Claude', session: 'sess-e2e-2' });
  t.after(() => mcp.close());
  await mcp.task(docId, rid);

  // 1) 자리 표시 '○○○' 가 든 dry_run 실행 → 영수증의 check 줄이 id='1' 이 아니라 dry_run_id 를 가리킨다
  const d1 = await mcp.call('edit', {
    doc_id: docId,
    request_id: rid,
    expected_attempt: 1,
    dry_run: true,
    ops: [
      { op: 'insert', after: 's1/p3', paragraphs: [{ text: '작성자: ○○○ 연구원', style: '바탕글' }, { text: '추가 본문 문단', style: '바탕글' }] },
    ],
  });
  assert.match(d1.dry_run_id, /^dr[0-9a-f]{6}$/);
  assert.ok(d1.check, '자리 표시가 있어 check 줄이 실린다');
  assert.ok(d1.check.includes(`read(view='check', dry_run_id='${d1.dry_run_id}')`), d1.check);
  assert.ok(d1.note.includes('patch:[{op,paragraph|row,merge|set|remove}'), d1.note);
  assert.ok(d1.note.includes(`read(view='pages', dry_run_id='${d1.dry_run_id}')`), d1.note);   // [hwpx-cowork] 2026-12-14 쪽 사실표·쪽 범위 그림
  assert.ok(d1.note.includes(`read(view='preview', id='3-5', dry_run_id='${d1.dry_run_id}')`), d1.note);

  // 2) 저장 전 read(view='check', dry_run_id) → 빈 문서가 아니라 dry_run 사본의 '○○○' 항목을 반환
  const chk1 = await mcp.call('read', { doc_id: docId, view: 'check', dry_run_id: d1.dry_run_id });
  assert.equal(chk1.dry_run_id, d1.dry_run_id);
  assert.match(chk1.basis, /아직 저장 안 됨/);
  // [hwpx-cowork] 2026-12-19 예전 기대(kind 'placeholder' — '남은 틀 글' 갈래)는 12-19 에 그 갈래를 지워(사용자 지시) 운영에서도 실패했다.
  // 이 시험이 보려던 것 — read(view='check', dry_run_id)가 저장한 문서가 아니라 dry_run 사본을 센다 — 을 남아 있는 '서식 일치' 갈래로 본다.
  // [2026-12-25(6)] 예전에는 스타일 없이 넣은 두 문단이 s1/p3(장 제목)의 「&본문 1.」 모양(다음 문단과 함께를 덧준 꼴)을 이어받아 style_override 에 더해지는 것에 기댔다 — 그 둘이 바뀌었다:
  // 제목 뒤에 스타일 없이 넣은 문단은 제목 꼴을 물려받지 않고(engine/doc.js _shapeAfterHeading), '다음 문단과 함께'만 다른 문단 모양은 세지 않는다(sameShapeValues flow:false).
  // 같은 뜻을 역할 없음(no_role)으로 본다: 사본에 바탕글로 넣은 두 문단(s1/p4·s1/p5)이 그 항목에 더해져 있고(새로 생김 fresh), 지금 문서의 같은 항목에는 없다
  const nowChk = await mcp.call('read', { doc_id: docId, view: 'check' });
  const body1 = (r) => r.items.find((x) => x.kind === 'no_role');
  assert.equal(nowChk.items.some((x) => x.kind === 'style_override' && String(x.text).includes('「&본문 1.」')), false, "표준서식 장 제목의 '다음 문단과 함께'는 스타일과 다른 꼴로 세지 않는다");
  assert.ok(body1(chk1)?.fresh && ['s1/p4', 's1/p5'].every((ref) => body1(chk1).refs.includes(ref)), JSON.stringify(chk1));
  assert.equal(body1(chk1).count, body1(nowChk).count + 2, JSON.stringify({ copy: body1(chk1), now: body1(nowChk) }));
  assert.match(nowChk.basis, /지금 문서/);

  // 3) 저장 전 read(view='preview', id='1', dry_run_id) → PNG 그림 블록 + dry_run 안내 텍스트
  const rawPrev = await mcp.raw('read', { doc_id: docId, view: 'preview', id: '1', dry_run_id: d1.dry_run_id });
  assert.ok(!rawPrev.isError, JSON.stringify(rawPrev));
  const txtBlock = rawPrev.content.find((c) => c.type === 'text')?.text || '';
  const imgBlock = rawPrev.content.find((c) => c.type === 'image');
  assert.match(txtBlock, new RegExp(`dry_run\\('${d1.dry_run_id}'\\).*아직 저장 안 됨`));
  assert.ok(imgBlock && imgBlock.mimeType === 'image/png' && imgBlock.data.length > 1000, '실제 PNG 이미지가 반환된다');

  // 4) 잘못된 조합·다른 문서 접근 차단
  await assert.rejects(() => mcp.call('read', { doc_id: docId, view: 'preview', id: '1', status: 'pending', dry_run_id: d1.dry_run_id }), /함께 쓰지 않습니다/);
  // [hwpx-cowork] 2026-12-13 dry_run 사본은 text·layout·page 등 보기로도 읽는다(실험 10회에서 AI 가 같은 꼴로 7번 물었다 — 거절하던 것을 사본 보기로)
  const dryText = await mcp.call('read', { doc_id: docId, view: 'text', dry_run_id: d1.dry_run_id });
  assert.match(String(dryText), new RegExp(`dry_run\\('${d1.dry_run_id}'\\) 사본`), '사본 머리');
  assert.match(String(dryText), /작성자: ○○○ 연구원/, '사본에 dry_run 의 op 가 반영돼 있다');
  const savedText = await mcp.call('read', { doc_id: docId, view: 'text' });
  assert.doesNotMatch(String(savedText), /작성자: ○○○ 연구원/, '저장한 문서는 그대로');
  await assert.rejects(() => mcp.call('read', { doc_id: docId, view: 'memos', dry_run_id: d1.dry_run_id }), /dry_run 사본은 .*'text'/);
  await assert.rejects(() => mcp.call('read', { doc_id: docId2, view: 'check', dry_run_id: d1.dry_run_id }), /다른 문서/);

  // 5) patch 로 두 문단에 스타일을 바로 주어(paragraphs 배열 + merge — 2026-12-19 받음) 재 dry_run → 새 사본의 점검에서 그 두 문단이 빠짐 → dry_run_id 로 커밋
  //    ([2026-12-19] 예전에는 '○○○' 를 고쳐 placeholder 가 사라지는지 보았다 — 그 갈래를 지워 같은 뜻을 서식 일치 항목으로)
  const d2 = await mcp.call('edit', {
    doc_id: docId,
    request_id: rid,
    expected_attempt: 1,
    dry_run: true,
    dry_run_id: d1.dry_run_id,
    patch: [{ op: 0, paragraph: 0, merge: { text: '작성자: 홍길동 연구원' } }, { op: 0, paragraphs: [0, 1], merge: { style: '&본문 1.' } }],
  });
  assert.match(d2.dry_run_id, /^dr[0-9a-f]{6}$/);
  const chk2 = await mcp.call('read', { doc_id: docId, view: 'check', dry_run_id: d2.dry_run_id });
  assert.equal(chk2.dry_run_id, d2.dry_run_id);
  assert.ok(!['s1/p4', 's1/p5'].some((ref) => body1(chk2)?.refs.includes(ref)), JSON.stringify(chk2));
  assert.equal(body1(chk2)?.count, body1(nowChk).count, JSON.stringify({ copy: body1(chk2), now: body1(nowChk) }));

  const fin = await mcp.call('edit', {
    doc_id: docId,
    request_id: rid,
    expected_attempt: 1,
    dry_run_id: d2.dry_run_id,
    done: 'dry_run 점검·쪽 그림 확인 뒤 저장 완료',
  });
  assert.equal(fin.completed, true);
});

// [hwpx-cowork] 2026-12-11 레인 W(실험 r02: merge:{look:{treat_as_char:false}} 가 look 을 통째로 바꿔 kind 가 빠진 표 꼴로 거절됨 — 10개 항목)
test('patch merge 가 객체 키를 통째로 바꾸면: 빠진 키를 failed 글·notes 에 알린다(merge 는 맨 윗 키 단위 그대로)', async (t) => {
  const res = applyDryRunPatch([{ op: 'format', at: 's1/p1', char: { bold: true, sizePt: 12 } }], [{ op: 0, merge: { char: { italic: true } } }]);
  assert.deepEqual(res.ops[0].char, { italic: true }, '맨 윗 키 단위 병합은 그대로');
  assert.deepEqual(res.lost, [{ op: 0, key: 'char', gone: ['bold', 'sizePt'] }]);
  assert.equal(applyDryRunPatch([{ op: 'format', at: 's1/p1', char: { bold: true } }], [{ op: 0, merge: { char: { bold: false } } }]).lost, undefined, '빠진 키가 없으면 조용');

  const { service, docId } = setup(t);
  const rid = await request(service, docId, '굵게 해 줘');
  const dry = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'format', at: 's1/p1', char: { bold: true, sizePt: 12 } }] }, user, AGENT);
  assert.ok(!dry.failed && dry.dry_run_id, JSON.stringify(dry));
  const merged = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: dry.dry_run_id, patch: [{ op: 0, merge: { char: { italic: true } } }] }, user, AGENT);
  assert.ok(!merged.failed, JSON.stringify(merged));
  assert.match(JSON.stringify(merged.notes), /ops\[0\] 참고\(patch\): patch 의 merge 는 맨 윗 키 단위라 char 가 통째로 바뀌어 bold·sizePt 가 빠졌다/);
  // 빠진 키 때문에 op 가 거절되면 그 failed 글 끝에 같은 사실
  const same = await service.agentEdit(docId, { rid, dryRun: true, ops: [{ op: 'format', at: { same_as: 's1/p1' }, char: { bold: true } }] }, user, AGENT);
  assert.ok(same.dry_run_id, JSON.stringify(same));
  const broke = await service.agentEdit(docId, { rid, dryRun: true, dryRunId: same.dry_run_id, patch: [{ op: 0, merge: { at: { in: 's1' } } }] }, user, AGENT);
  assert.ok(broke.failed?.length, JSON.stringify(broke));
  assert.match(broke.failed[0].error, /\(patch 의 merge 는 맨 윗 키 단위라 at 가 통째로 바뀌어 same_as 가 빠졌다/, JSON.stringify(broke));
});
