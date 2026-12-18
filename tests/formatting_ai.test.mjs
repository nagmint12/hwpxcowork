// AI 서식 제안·글자 모양 구간(runs)·서식 범위 충돌. 2026-12-03 MCP 는 v3 하나 — 맡기 = task, 서식 보기 = read(view='format'), 제안 = edit 의 format·replace·insert op
// (예전 claim_next_request·get_formatting·propose_format·propose_change·propose_insert·add_memo 를 옮김). 예전 최종 JSON 실행(parseResult·outputJsonSchema·taskText,
// ai.run 으로 도는 개인 실행기)은 지워져 그 시험도 지웠다 — 원본 backups/mcp-v3-only_2026-12-03/tests/formatting_ai.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { HwpxDoc } from '../engine/doc.js';
import { requestedFormat, requestedRuns } from '../server/format-schema.js';

// 문단 서식을 값으로: read(view='format', at) 의 번호(paraPrId·runs[].charPrId)를 header 항목으로 푼다(번호는 적용·되돌리기로 바뀔 수 있어 값으로 비교)
async function shape(m, docId, ref) {
  const f = await m.read(docId, { view: 'format', at: ref });
  const p = f.paragraphs[0];
  const strip = ({ id, ...rest }) => rest;
  const ch = Object.fromEntries(f.header.charPr.map(c => [c.id, strip(c)])); const pp = Object.fromEntries(f.header.paraPr.map(c => [c.id, strip(c)]));
  return { text: p.text, paragraph: pp[p.paraPrId], runs: p.runs.map(r => ({ start: r.start, end: r.end, char: ch[r.charPrId] })) };
}
async function setup() {
  const srv = await startServer({ ai: 'off' });
  const flat = await (await HwpxDoc.load(await fs.readFile(fixture('tool_memo_tracked.hwpx')))).flattened();
  const upload = await uploadDoc(srv.base, srv.tokens.a, await flat.save());
  const api = srv.api('a'); const route = `/api/docs/${upload.id}`;
  const target = (await api(`${route}/paragraphs`)).find(item => item.ref === 's0/p1');
  const m = await connectV3(srv, 'a', { agent: 'Codex', session: 'formatSess1' });
  const id = upload.id;
  // edit → 영수증. 저장된 제안 하나(op 하나에 제안 하나)를 돌려준다 / 저장 안 됨(failed·stopped)은 그대로
  const one = async (ops, ids = {}) => { const out = await m.edit(id, ops, ids); assert.ok(!out.failed?.length && !out.stopped, JSON.stringify(out)); assert.equal(out.saved.length, 1, JSON.stringify(out)); return out.saved[0]; };
  const refused = async (ops, ids, why) => { const out = await m.edit(id, ops, ids); assert.ok(out.failed?.length, JSON.stringify(out)); assert.deepEqual(out.saved, []); assert.match(out.failed[0].error, why); return out; };
  return { srv, api, route, target, m, id, one, refused, close: async () => { await m.close(); await srv.stop(); } };
}

test('서식 입력: false·null 호환과 요청의 선택 서식 우선(requestedFormat·requestedRuns)', () => {
  assert.deepEqual(requestedFormat({ char: { bold: true, italic: true } }, { char: { bold: false } }), { char: { bold: false, italic: true } });
  assert.deepEqual(requestedRuns([{ text: '글', char: { bold: true } }], { char: { bold: false } }), [{ text: '글', char: { bold: false } }]);
  const modelStyle = { styleId: '1', charPrId: '2', paraPrId: '3', char: { bold: true }, paragraph: { align: 'RIGHT' } };
  assert.deepEqual(requestedFormat(modelStyle, { styleId: '0', char: { bold: false } }), { styleId: '0', char: { bold: false } });
  assert.deepEqual(requestedFormat(modelStyle, { charPrId: '4' }), { styleId: '1', charPrId: '4', paraPrId: '3', paragraph: { align: 'RIGHT' } });
  assert.deepEqual(requestedFormat(modelStyle, { paraPrId: '5' }), { styleId: '1', charPrId: '2', paraPrId: '5', char: { bold: true } });
  assert.equal(requestedRuns([{ text: '글', charPrId: '2', char: { bold: true } }], { styleId: '0' }), undefined);
});

test('MCP formatting proposal stays pending, validates range/ID/attempt, applies and memo-safe undo restores shape', { timeout: 20000 }, async () => {
  const env = await setup(); const { api, route, target, m, id, one, refused } = env;
  try {
    const request = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '서식 검토', route: 'queue', target: { ref: target.ref } } })).request;
    const claimed = await m.task();
    assert.equal(claimed.request_id, request.rid); assert.equal(claimed.doc_id, id);
    const before = await shape(m, id, target.ref);
    assert.ok(before.runs.length);
    const ids = { rid: request.rid, attempt: 1 };
    const fmt = (extra) => ({ op: 'format', at: target.ref, find: target.text, ...extra });
    // 다른 시도 번호: 저장하지 않고 그만두라는 영수증(stopped)
    const stale = await m.edit(id, [fmt({ char: { bold: false } })], { rid: request.rid, attempt: 2 });
    assert.equal(stale.stopped, 'ATTEMPT_CHANGED', JSON.stringify(stale)); assert.ok(!stale.saved?.length);
    // 없는 모양 번호(바꿈의 format.charPrId)·꼴에 없는 키(format 의 char 안 번호)는 저장하지 않는다
    await refused([{ op: 'replace', at: target.ref, find: target.text, with: target.text, format: { charPrId: '9999999' } }], ids, /NO_FORMAT/);
    await refused([fmt({ char: { charPrId: '9999999' } })], ids, /charPrId/);
    // 문단 모양은 문단 전체에만, 빈 범위는 문단 전체로 번지지 않는다
    await refused([{ op: 'format', at: target.ref, start: 0, end: 1, paragraph: { align: 'CENTER' } }], ids, /FORMAT_PARAGRAPH_RANGE/);
    await refused([{ op: 'format', at: target.ref, start: 1, end: 1, char: { bold: false } }], ids, /RANGE/);
    assert.deepEqual(await api(`${route}/proposals`), [], '거절된 호출은 아무것도 남기지 않는다');
    const wanted = !before.runs[0].char.bold;
    const proposal = await one([fmt({ char: { bold: wanted }, reason: '글자 강조 변경' })], ids);
    const stored = (await api(`${route}/proposals`)).find(p => p.pid === proposal.pid);
    assert.equal(stored.type, 'format'); assert.equal(stored.status, 'pending');
    const current = () => shape(m, id, target.ref);
    assert.deepEqual(await current(), before, 'proposing never applies the format');
    await api(`${route}/proposals/${proposal.pid}/apply`, { method: 'POST' });
    assert.ok((await current()).runs.every(run => run.char.bold === wanted));
    const memo = await m.edit(id, [{ op: 'memo', at: target.ref, text: '서식 적용 뒤 추가한 별도 의견' }]);
    assert.ok(memo.saved[0].memo);
    await api(`${route}/proposals/${proposal.pid}/undo`, { method: 'POST' });
    assert.deepEqual(await current(), before);
    assert.ok((await api(`${route}/memos`)).some(x => x.text.includes('서식 적용 뒤 추가한 별도 의견')));
    const old = await one([fmt({ char: { bold: wanted } })], ids);
    const other = await one([fmt({ char: { italic: !before.runs[0].char.italic } })], ids);
    await api(`${route}/proposals/${other.pid}/apply`, { method: 'POST' });
    const rejected = await api.res(`${route}/proposals/${old.pid}/apply`, { method: 'POST' });
    assert.equal(rejected.status, 409); assert.equal(rejected.data.error, 'FORMAT_CONFLICT');
  } finally { await env.close(); }
});

test('rich replacement and insert carry explicit runs through proposal apply and restore original formatting', { timeout: 20000 }, async () => {
  const env = await setup(); const { api, route, target, m, id, one, refused } = env;
  try {
    const request = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '문장과 서식', route: 'queue', target: { ref: target.ref } } })).request;
    await m.task();
    const before = await shape(m, id, target.ref);
    const proposal = await one([{ op: 'replace', at: target.ref, find: target.text, with: '굵은 글 일반 글', format: { paragraph: { align: 'CENTER' } }, runs: [{ text: '굵은 글', char: { bold: true } }, { text: ' 일반 글', char: { bold: false } }] }], { rid: request.rid, attempt: 1 });
    await api(`${route}/proposals/${proposal.pid}/apply`, { method: 'POST' });
    const current = await shape(m, id, target.ref);
    assert.equal(current.text, '굵은 글 일반 글'); assert.equal(current.runs[0].char.bold, true); assert.equal(current.runs.at(-1).char.bold, false);
    assert.equal(current.paragraph.align, 'CENTER');
    await api(`${route}/proposals/${proposal.pid}/undo`, { method: 'POST' });
    assert.deepEqual(await shape(m, id, target.ref), before);
    await refused([{ op: 'insert', after: target.ref, paragraphs: [{ text: '맞지 않는 글', runs: [{ text: '다른 글', char: { bold: false } }] }] }], {}, /runs 의 글을 이으면 text 와 같아야/);
    const inserted = await one([{ op: 'insert', after: target.ref, paragraphs: [{ text: '새 문단', format: { char: { bold: false }, paragraph: { align: 'CENTER' } }, runs: [{ text: '새 문단', char: { italic: true } }] }] }]);
    const applied = await api(`${route}/proposals/${inserted.pid}/apply`, { method: 'POST' });
    assert.ok(applied.insertedRef);
  } finally { await env.close(); }
});

test('independent format ranges apply and undo separately while overlapping stale proposals remain guarded', { timeout: 20000 }, async () => {
  const env = await setup(); const { api, route, target, m, id, one } = env;
  try {
    const length = [...target.text].length; assert.ok(length > 4);
    const request = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '범위별 서식', target: { ref: target.ref }, route: 'queue' } })).request;
    await m.task();
    const before = await shape(m, id, target.ref);
    const ids = { rid: request.rid, attempt: 1 };
    const base = { op: 'format', at: target.ref };
    const bold = await one([{ ...base, start: 0, end: 2, char: { bold: !before.runs[0].char.bold } }], ids);
    const italic = await one([{ ...base, start: 3, end: length, char: { italic: !before.runs.at(-1).char.italic } }], ids);
    const overlap = await one([{ ...base, start: 0, end: 2, char: { italic: true } }], ids);
    await api(`${route}/proposals/${bold.pid}/apply`, { method: 'POST' });
    await api(`${route}/proposals/${italic.pid}/apply`, { method: 'POST' });
    const rejected = await api.res(`${route}/proposals/${overlap.pid}/apply`, { method: 'POST' });
    assert.equal(rejected.status, 409); assert.equal(rejected.data.error, 'FORMAT_CONFLICT');
    await api(`${route}/proposals/${bold.pid}/undo`, { method: 'POST' });
    const remaining = await shape(m, id, target.ref);
    assert.equal(remaining.runs[0].char.bold, before.runs[0].char.bold);
    assert.ok(remaining.runs.filter(run => run.end > 3).every(run => run.char.italic === !before.runs.at(-1).char.italic), 'undo keeps the other accepted range');
    await api(`${route}/proposals/${italic.pid}/undo`, { method: 'POST' });
    assert.deepEqual(await shape(m, id, target.ref), before);
  } finally { await env.close(); }
});

// 예전 '개인 실행기(ai.run 최종 JSON)가 같은 글의 다른 서식을 합치지 않고, 모델이 빠뜨린 선택 서식을 채운다' 시험(2026-12-03 v3 로 옮김):
// 최종 JSON 실행은 지워졌다 — 같은 뜻을 v3 edit 로: 같은 글의 서로 다른 서식 제안은 둘 다 남고, 요청의 선택 서식은 모델이 낸 서식보다 앞선다
test('v3 edit: 같은 글의 서로 다른 서식은 합치지 않고, 요청의 선택 서식이 모델 서식보다 앞선다(본문은 그대로)', { timeout: 20000 }, async () => {
  const env = await setup(); const { api, route, target, m, id } = env;
  try {
    const first = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '서식 비교', target: { ref: target.ref }, route: 'queue' } })).request;
    await m.task(id, first.rid);
    const out = await m.edit(id, [true, false].map(bold => ({ op: 'format', at: target.ref, find: target.text, char: { bold }, reason: '서로 다른 서식' })), { rid: first.rid, attempt: 1 });
    assert.ok(!out.failed?.length, JSON.stringify(out));
    // 두 서식은 [모두 반영]에서 서로 부딪쳐(FORMAT_CONFLICT) edit 의 done 은 완료를 막는다 — 비교안이라 finish 로 닫는다
    assert.equal((await m.finish(id, first.rid, { expected_attempt: 1, summary: '서식 제안을 남겼습니다.' })).status, 'done');
    let proposals = await api(`${route}/proposals`);
    assert.equal(proposals.filter(item => item.rid === first.rid).length, 2, 'same text with different formatting is not deduplicated');
    const second = (await api(`${route}/requests`, { method: 'POST', body: { kind: 'instruct', options: { format: { char: { bold: false } } }, target: { ref: target.ref }, route: 'queue' } })).request;
    await m.task(id, second.rid);
    const out2 = await m.edit(id, [{ op: 'format', at: target.ref, find: target.text, char: { bold: true, italic: true } }], { rid: second.rid, attempt: 1 });
    assert.ok(!out2.failed?.length, JSON.stringify(out2));
    proposals = await api(`${route}/proposals`);
    const forced = proposals.find(item => item.rid === second.rid);
    assert.equal(forced.type, 'format'); assert.deepEqual(forced.format.char, { bold: false, italic: true }, '선택 서식(굵게 없음)이 모델의 굵게를 이긴다'); assert.equal(forced.status, 'pending');
    assert.equal((await api(`${route}/paragraphs`)).find(item => item.ref === target.ref).text, target.text);
  } finally { await env.close(); }
});
