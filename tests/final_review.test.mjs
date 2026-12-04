import assert from 'node:assert/strict';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { HwpxDoc } from '../engine/doc.js';
import { finalReviewBody, reviewCanRepeat, reviewReady, reviewTokens } from '../server/final-review.js';
import { startServer, uploadDoc } from './helpers/server.mjs';

const intent = '보도자료의 제목 표를 먼저 놓고 그 아래에 조사 결과와 일정을 적어 주세요.';
const summary = '제목 표 아래에 본문과 일정을 정리했습니다.';

async function setup(t, options = {}, body = '초안 본문') {
  const srv = await startServer(options);
  t.after(() => srv.stop());
  const doc = await HwpxDoc.load(fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url)));
  doc.insertParagraphAfter(0, 0, body);
  doc.insertParagraphAfter(0, 1, '초안 일정');
  doc.insertTableAfter(0, 2, { rows: [['보도자료 제목'], ['조사 결과 발표']] });
  doc.acceptAll();
  const { id } = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await doc.save()), '최종 검토 시험.hwpx');
  const base = '/api/docs/' + id;
  const api = srv.api('a');
  const get = suffix => api(base + suffix);
  const post = (suffix, body = {}) => api(base + suffix, { method: 'POST', body });
  const patch = body => api(base + '/settings', { method: 'PATCH', body });
  const request = async () => (await post('/requests', { kind: 'instruct', instruction: intent, target: { scope: 'document' }, route: 'queue' })).request;
  async function tool(name, args) {
    const response = await fetch(srv.base + '/mcp?agent=ReviewTest', {
      method: 'POST', headers: { Authorization: 'Bearer ' + srv.tokens.a, 'X-Hwpx-Agent-Session': 'final-review-test', 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { doc_id: id, ...args } } }),
    });
    const raw = await response.text();
    const line = raw.split(/\r?\n/).find(s => s.startsWith('data:'));
    const msg = JSON.parse(line ? line.slice(5) : raw);
    assert.ok(msg.result && !msg.result.isError, raw);
    return msg.result.content;
  }
  async function answer(rid, ops, done = summary) {
    await tool('task', { request_id: rid });
    const [receipt] = await tool('edit', { request_id: rid, expected_attempt: 1, ops, done });
    assert.equal(JSON.parse(receipt.text).completed, true, receipt.text);
  }
  const originalOps = [
    { op: 'replace', at: 's0/p1', find: '초안 본문', with: '확정 본문' },
    { op: 'replace', at: 's0/p2', find: '초안 일정', with: '확정 일정' },
  ];
  async function lastReview(rid) {
    for (let i = 0; i < 80; i++) {
      const r = await get('/requests/' + rid);
      if (r.lastFinalReview) return get('/requests/' + r.lastFinalReview);
      if (r.finalReviewError) assert.fail(r.finalReviewError);
      await delay(25);
    }
    assert.fail('최종 검토가 등록되지 않았습니다');
  }
  return { srv, id, base, api, get, post, patch, request, tool, answer, originalOps, lastReview };
}

test('모두 반영 뒤 현재 표와 본문을 검토하고 수정 제안을 승인한 뒤 다시 검토한다', async t => {
  const c = await setup(t);
  assert.equal((await c.get('')).settings.aiFinalReview, false);
  await c.patch({ aiFinalReview: true, aiMemo: 'none' });
  const r = await c.request();
  await c.answer(r.rid, c.originalOps);
  const [first] = (await c.get('/proposals')).filter(p => p.rid === r.rid);
  await c.post('/requests/' + r.rid + '/resolve', { apply: [first.pid] });
  assert.equal((await c.get('/requests')).length, 1);
  assert.equal((await c.api.res(c.base + '/requests/' + r.rid + '/final-review', { method: 'POST' })).status, 409);
  await c.post('/requests/' + r.rid + '/resolve', { apply: 'rest' });
  const review = await c.lastReview(r.rid);
  assert.equal(review.by, r.by);
  assert.equal(review.route, 'queue');
  assert.equal(review.finalReviewOf, r.rid);
  assert.match(review.instruction, /제목 표를 먼저/);
  assert.ok(review.instruction.includes(summary));
  const foreign = c.srv.api('b');
  assert.equal((await foreign.res(c.base + '/requests/' + r.rid + '/final-review', { method: 'POST' })).status, 403);
  assert.equal((await foreign(c.base + '/requests/' + review.rid)).instruction, null);
  const [meta, body] = await c.tool('task', { request_id: review.rid });
  assert.equal(JSON.parse(meta.text).final_review_of, r.rid);
  assert.match(body.text, /확정 본문[\s\S]*확정 일정[\s\S]*보도자료 제목/);
  const titleRef = /▦ (s\d+\/p\d+)#t\d+/.exec(body.text)[1];

  await c.patch({ aiApply: 'auto' });
  const [receipt] = await c.tool('edit', { request_id: review.rid, expected_attempt: 1,
    ops: [{ op: 'move_paragraphs', at: titleRef, before: 's0/p1', reason: '제목 표가 본문 다음에 있습니다.' }], done: '제목 표를 본문 앞으로 옮기도록 제안했습니다.' });
  assert.equal(JSON.parse(receipt.text).completed, true, receipt.text);
  assert.equal((await c.get('/proposals')).find(p => p.rid === review.rid).status, 'pending');
  const repeated = await c.post('/requests/' + r.rid + '/final-review', { after: review.rid });
  assert.equal(repeated.request.rid, review.rid);
  await c.post('/requests/' + review.rid + '/resolve', { apply: 'rest' });
  assert.equal((await c.get('/requests')).length, 2, '검토 제안을 반영해도 자동 반복하지 않는다');
  const again = await Promise.all([1, 2].map(() => c.post('/requests/' + r.rid + '/final-review', { after: review.rid })));
  assert.equal(again[0].request.rid, again[1].request.rid);
  const next = again[0].request.rid;
  const [, fixed] = await c.tool('task', { request_id: next });
  assert.match(fixed.text, /보도자료 제목[\s\S]*확정 본문[\s\S]*확정 일정/);
  await c.tool('finish', { request_id: next, expected_attempt: 1, no_changes_reason: '제목 표가 본문 앞에 있고 조사 결과와 일정이 이어집니다.' });
  const completed = await c.get('/requests/' + next);
  assert.equal(completed.status, 'done');
  assert.equal(completed.reviewTokens, undefined);
  await c.api(c.base + '/requests/' + next + '/finish', { method: 'POST', headers: { 'X-Hwpx-Agent-Session': 'final-review-test' },
    body: { status: 'done', agent: 'ReviewTest', attempt: 1, model: 'claude-test', usage: { input: 10, cacheRead: 3, output: 2 } } });
  assert.deepEqual((await c.get('/requests/' + next)).reviewTokens, { input: 13, output: 2 });
  assert.equal((await c.get('/requests')).length, 3);
});

test('옵션을 끄면 추가 요청이 없고 기존 완료 작업도 수동 검토할 수 있다', async t => {
  const c = await setup(t);
  await c.patch({ aiFinalReview: true });
  await c.patch({ aiFinalReview: false, aiApply: 'auto', aiMemo: 'none' });
  const r = await c.request();
  await c.answer(r.rid, c.originalOps);
  assert.equal((await c.get('/requests')).length, 1);
  await c.patch({ aiFinalReview: true });
  assert.equal((await c.get('/requests')).length, 1, '옵션만 켜도 기존 작업을 소급 실행하지 않는다');
  await c.patch({ aiFinalReview: false });
  await c.srv.restart({ ai: 'off' });
  const result = await c.post('/requests/' + r.rid + '/final-review');
  assert.equal(result.request.finalReviewOf, r.rid);
  assert.equal((await c.post('/requests/' + r.rid + '/final-review')).request.rid, result.request.rid);
});

test('자동 반영 시 완료 시점에 한 번만 검토하고, 전부 거절하거나 대기 중이면 자동 검토하지 않는다', async t => {
  const c = await setup(t);
  await c.patch({ aiFinalReview: true, aiApply: 'auto', aiMemo: 'none' });
  const r = await c.request();
  await c.answer(r.rid, c.originalOps);
  const child = await c.lastReview(r.rid);
  await c.tool('finish', { request_id: r.rid, expected_attempt: 1, summary });
  assert.equal((await c.get('/requests')).length, 2);
  await c.patch({ aiApply: 'manual' });
  const other = await c.request();
  await c.answer(other.rid, [{ op: 'replace', at: 's0/p1', find: '확정 본문', with: '다른 본문' }]);
  await c.post('/requests/' + other.rid + '/resolve', { reject: 'rest' });
  assert.equal((await c.get('/requests')).length, 3);
  await c.tool('task', { request_id: child.rid });
  await c.tool('finish', { request_id: child.rid, expected_attempt: 1, no_changes_reason: '추가 제안 없음' });
  assert.equal((await c.get('/requests')).length, 3);
});

test('비공개 수정본·부분 반영과 선택한 대안의 공유 반영을 구별한다', () => {
  const done = { status: 'done' };
  assert.equal(reviewReady(done, [{ status: 'pending', adoptedBy: { editor: { cid: 3 } } }]), false);
  assert.equal(reviewReady(done, [{ status: 'applied', bundle: 'a' }, { status: 'rejected', bundle: 'a' }], true), false);
  assert.equal(reviewReady(done, [{ status: 'applied', gid: 2 }, { status: 'superseded', gid: 2 }], true), true);
  assert.equal(reviewReady({ status: 'working' }, [{ status: 'applied' }], true), false);
  assert.equal(reviewReady(done, [], true), false);
});

test('승인 방식에서 개인 수정본은 검토를 예약하지 않고 병합된 공유 문서를 검토한다', async t => {
  const c = await setup(t);
  await c.patch({ aiFinalReview: true, editMode: 'review', aiMemo: 'none' });
  const r = await c.request();
  await c.answer(r.rid, [c.originalOps[0]]);
  const [p] = (await c.get('/proposals')).filter(p => p.rid === r.rid);
  await c.post('/requests/' + r.rid + '/resolve', { adopt: [p.pid] });
  assert.equal((await c.get('/requests/' + r.rid)).outcome.resolved, true);
  assert.equal((await c.get('/requests')).length, 1);
  assert.equal((await c.api.res(c.base + '/requests/' + r.rid + '/final-review', { method: 'POST' })).status, 409);

  const working = await c.api.res(c.base + '/file?kind=working');
  const draft = await HwpxDoc.load(working.data);
  draft.mergeParagraphText('s0/p1', '확정 본문', { author: c.srv.users.a.name });
  const { cr } = await c.api(c.base + '/drafts/mine?base=' + working.headers.get('x-doc-version'),
    { method: 'PUT', body: Buffer.from(await (await draft.flattened()).save()) });
  const change = '/change-requests/' + cr.cid;
  await c.post(change + '/submit', { title: '조사 본문 반영' });
  await c.srv.api('b')(c.base + change + '/reviews', { method: 'POST', body: { verdict: 'approve' } });
  await c.post(change + '/merge');
  const review = await c.lastReview(r.rid);
  const [, body] = await c.tool('task', { request_id: review.rid });
  assert.match(body.text, /확정 본문[\s\S]*보도자료 제목/);
});

test('저장 직후 서버가 종료된 경우 예약을 복구하며 같은 예약을 중복 실행하지 않는다', async t => {
  const c = await setup(t);
  await c.patch({ aiMemo: 'none', aiApply: 'auto' });
  const r = await c.request();
  await c.answer(r.rid, c.originalOps);
  await c.patch({ aiFinalReview: true });
  // 임시 서버의 저장 후 전송 전 경계에 해당하는 meta를 복원한다.
  const file = c.srv.dataDir + '/docs/' + c.id + '/meta.json';
  const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  meta.requests.find(x => x.rid === r.rid).finalReviewQueued = true;
  fs.writeFileSync(file, JSON.stringify(meta));
  await c.srv.restart({ ai: 'off' });
  const review = await c.lastReview(r.rid);
  await c.srv.restart({ ai: 'off' });
  assert.equal((await c.get('/requests/' + r.rid)).lastFinalReview, review.rid);
  assert.equal((await c.get('/requests')).length, 2);
});

test('긴 문서의 검토가 기본 읽기 분량을 넘으면 v3에서 마지막 제목 표까지 이어 읽는다', async t => {
  const c = await setup(t, {}, '앞쪽 조사 내용입니다. '.repeat(1500));
  const r = await c.request();
  await c.tool('task', { request_id: r.rid });
  await c.tool('finish', { request_id: r.rid, expected_attempt: 1, no_changes_reason: '기존 결과를 확인했습니다.' });
  const { request } = await c.post('/requests/' + r.rid + '/final-review');
  const [header, first] = await c.tool('task', { request_id: request.rid });
  assert.ok(!first.text.includes('보도자료 제목'));
  let cursor = /cursor='([^']+)'/.exec(JSON.parse(header.text).more)?.[1];
  assert.ok(cursor);
  const pages = [first.text];
  while (cursor) {
    const [part] = await c.tool('read', { view: 'text', cursor, max_chars: 4500 });
    pages.push(part.text);
    assert.ok(pages.length < 12);
    cursor = /cursor='([^']+)'/.exec(part.text.slice(part.text.lastIndexOf('</document_context>') + '</document_context>'.length))?.[1];
  }
  assert.match(pages.at(-1), /초안 일정[\s\S]*보도자료 제목/);
});

test('서버 모의 AI는 같은 경로로 검토를 마치며 검토 수정안은 사람이 반영한다', async t => {
  const c = await setup(t, { ai: 'mock' });
  await c.patch({ aiApply: 'auto', aiFinalReview: true, aiMemo: 'none' });
  const { request } = await c.post('/requests', { kind: 'suggest', route: 'server', target: { ref: 's0/p1' } });
  const child = await c.lastReview(request.rid);
  let review = child;
  for (let n = 0; n < 80 && ['working', 'pending'].includes(review.status); n++) {
    await delay(25);
    review = await c.get('/requests/' + child.rid);
  }
  assert.equal(review.route, 'server');
  assert.equal(review.status, 'done', review.error);
  assert.equal((await c.get('/requests')).length, 2);
  assert.ok((await c.get('/proposals')).filter(p => p.rid === child.rid).every(p => p.status === 'pending'));
});

test('최종 검토에서 즉시 반영을 지정해도 실제 공유 문서 변경은 보류한다', async t => {
  const c = await setup(t);
  await c.patch({ aiApply: 'auto', aiFinalReview: true, aiMemo: 'none' });
  const r = await c.request();
  await c.answer(r.rid, [c.originalOps[0]]);
  const review = await c.lastReview(r.rid);
  await c.answer(review.rid, [{ op: 'toc', after: 's0/p0', create_if_missing: true, apply_now: true }], '차례 추가를 제안했습니다.');
  const wanted = (await c.get('/proposals')).filter(p => p.rid === review.rid);
  assert.equal(wanted.length, 1);
  assert.equal(wanted[0].status, 'pending');
  await c.post('/requests/' + review.rid + '/resolve', { reject: 'rest' });
  const { request } = await c.post('/requests/' + r.rid + '/final-review', { after: review.rid });
  assert.notEqual(request.rid, review.rid);
  assert.match(request.instruction, /거절하거나되돌린제안/);
});

test('원래 첨부와 거절 이력을 필요할 때 조회하고 제공된 토큰 수만 합산한다', () => {
  const meta = { proposals: [{ rid: 8, status: 'rejected', pid: 2, ref: 's0/p3' }, { rid: 77, status: 'undone', pid: 99, ref: '무관한 작업' }],
    attachments: [{ aid: 'a1', name: '기준.txt' }, { aid: 'a2', name: '삭제한 자료.txt', deleted: true }] };
  const body = finalReviewBody(meta, { rid: 8, attachments: ['a1','a2'], chat: { mode: 'edit' } }, null);
  assert.equal(body.attachments, undefined);
  assert.match(body.instruction, /기준\.txt/);
  assert.match(body.instruction, /s0\/p3/);
  assert.doesNotMatch(body.instruction, /삭제한 자료|무관한 작업/);
  assert.match(body.instruction, /view='chat', id='8'/);
  assert.equal(reviewTokens({}), null);
  assert.deepEqual(reviewTokens({ usagePast: [{ model: 'claude-test', usage: { input: 2, cacheWrite: 3, output: 1 } }],
    model: 'gpt-test', usage: { input: 10, cacheRead: 3, output: 2 } }), { input: 15, output: 3 });
  assert.equal(reviewCanRepeat({ status: 'failed' }, []), true);
  assert.equal(reviewCanRepeat({ status: 'cancelled' }, [{ status: 'pending' }]), false);
});

test('읽기 전용 요청자도 최종 검토를 맡길 수 있고 공유 문서에 반영하는 권한은 따로 확인한다', async t => {
  const c = await setup(t);
  const r = await c.request();
  await c.answer(r.rid, [c.originalOps[0]]);
  await c.patch({ aiFinalReview: true, editors: [c.srv.users.b.name] });
  assert.equal((await c.get('')).canEdit, false);
  const resolve = '/requests/' + r.rid + '/resolve';
  assert.equal((await c.api.res(c.base + resolve, { method: 'POST', body: { apply: 'rest' } })).status, 403);
  await c.srv.api('admin')(c.base + resolve, { method: 'POST', body: { apply: 'rest' } });
  const child = await c.lastReview(r.rid);
  assert.equal(child.by, r.by);
  await c.tool('task', { request_id: child.rid });
  await c.tool('finish', { request_id: child.rid, expected_attempt: 1, no_changes_reason: '변경된 공유 문서를 확인했습니다.' });
  assert.equal((await c.get('/requests/' + r.rid)).canFinalReview, true);
  assert.equal((await c.srv.api('b')(c.base + '/requests/' + r.rid)).canFinalReview, undefined);
  const next = await c.post('/requests/' + r.rid + '/final-review', { after: child.rid });
  assert.notEqual(next.request.rid, child.rid);
});
