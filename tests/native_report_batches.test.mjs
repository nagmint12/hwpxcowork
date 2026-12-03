// 모델 없이 임시 HWPX·포트의 실제 MCP로 보고서 일괄 내용이 임의 개수에서 잘리지 않는지 확인한다.
// 2026-12-03 MCP 는 v3 하나 — 예전 propose_insert·propose_changes·propose_table·complete_request 는 edit 의 insert·replace·table op 와 finish 로 옮겼다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { HwpxDoc } from '../engine/doc.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';
import { receiptPids, assertSaved, proposalsOf } from './helpers/feat3-tbl-util.mjs';

async function setup(source) {
  const srv = await startServer({ ai: 'off' });
  let m;
  try {
    const doc = await uploadDoc(srv.base, srv.tokens.a, source || fixture('tool_memo_tracked.hwpx'));
    const api = srv.api('a'); const D = `/api/docs/${doc.id}`;
    const original = await api(`${D}/paragraphs`);
    const request = (await api(`${D}/requests`, { method: 'POST', body: {
      kind: 'instruct', route: 'queue', target: { ref: original[0].ref, scope: 'document' },
      instruction: '전체 보고서의 원문을 수정하고 필요한 문단과 자료 표를 빠짐없이 제안해 주세요.',
    } })).request;
    m = await connectV3(srv, 'a', { agent: 'BatchTest', session: 'native-report-batch-session' });
    await m.task(doc.id, request.rid);
    // 맡은 요청의 edit(한 호출 = 다 저장되거나 하나도 저장되지 않는다)
    const edit = (ops) => m.edit(doc.id, ops, { rid: request.rid, attempt: 1 });
    return { srv, api, D, doc, original, request, m, edit, close: async () => { await m.close(); await srv.stop(); } };
  } catch (e) { await m?.close(); await srv.stop(); throw e; }
}

test('native MCP는 한 번에 55문단 삽입·51원문 변경을 전부 저장하고 틀린 원문은 거절한다', { timeout: 20000 }, async () => {
  const source = await HwpxDoc.load(await fs.readFile(fixture('tool_memo_tracked.hwpx')));
  for (let i = 0; i < 51; i++) source.insertParagraphAfter(0, 0, `보고서 원문 ${i}: 근거와 분석을 설명한다.`, { author: '시험' });
  source.acceptAll();
  const x = await setup(Buffer.from(await source.save()));
  try {
    const paragraphs = Array.from({ length: 55 }, (_, i) => ({ text: `새 보고서 문단 ${i + 1}: 이 절의 결과와 시사점을 서술한다.` }));
    const inserted = await proposalsOf(x.api, x.doc.id, receiptPids(assertSaved(await x.edit([{ op: 'insert', after: x.original[0].ref, paragraphs }]))));
    assert.equal(inserted.length, 55);
    assert.deepEqual(inserted.map(p => p.text), paragraphs.map(p => p.text));

    const targets = x.original.filter(p => p.text.startsWith('보고서 원문 '));
    assert.equal(targets.length, 51);
    const proposals = targets.map(p => ({ op: 'replace', at: p.ref, find: p.text, with: p.text.replace('설명한다.', '종합하여 제시한다.'), reason: '보고서 표현을 통일한다.' }));
    const changed = await proposalsOf(x.api, x.doc.id, receiptPids(assertSaved(await x.edit(proposals))));
    assert.equal(changed.length, 51);
    assert.deepEqual(changed.map(p => p.replace), proposals.map(p => p.with));
    const invalid = await x.edit([{ op: 'replace', at: targets.at(-1).ref, find: '문서에 없는 원문', with: '잘못된 대체문' }]);
    assert.ok(invalid.failed?.length && !invalid.saved?.length, `배치 허용은 원문 검증을 건너뛰지 않는다: ${JSON.stringify(invalid)}`);

    await x.m.finish(x.doc.id, x.request.rid, { summary: '55문단 추가안과 51곳 표현 개선안을 저장했습니다.', expected_attempt: 1 });
    assert.equal((await x.api(`${x.D}/requests/${x.request.rid}`)).status, 'done');
    const saved = (await x.api(`${x.D}/proposals`)).filter(p => p.rid === x.request.rid);
    assert.equal(saved.length, 106); assert.ok(saved.every(p => p.status === 'pending'));
    assert.equal(saved.filter(p => p.type === 'insert').at(-1).text, paragraphs.at(-1).text);
    assert.equal(saved.filter(p => p.type === 'replace').at(-1).replace, proposals.at(-1).with);
    assert.deepEqual((await x.api(`${x.D}/paragraphs`)).map(p => p.text), x.original.map(p => p.text));
  } finally { await x.close(); }
});

test('native MCP는 201행·31열 표와 11머리행을 자르지 않고 pending 제안에 보존한다', { timeout: 30000 }, async () => {
  const x = await setup();
  try {
    const rows = Array.from({ length: 201 }, (_, r) => Array.from({ length: 31 }, (_, c) => `자료 ${r + 1}-${c + 1}`));
    rows[7].pop();
    rows[200][30] = '마지막 행·마지막 열의 실제 근거값';
    const rc = assertSaved(await x.edit([{ op: 'table', after: x.original[0].ref, rows, header_rows: 11, caption: '전체 자료 표' }]));
    const [saved] = await proposalsOf(x.api, x.doc.id, receiptPids(rc));
    assert.equal(saved.status, 'pending');
    assert.equal(saved.table.rows.length, 201); assert.ok(saved.table.rows.every(r => r.length === 31));
    assert.equal(saved.table.headerRows, 11); assert.equal(saved.table.rows[7][30], '');
    assert.equal(saved.table.rows[200][30], rows[200][30]);
    assert.deepEqual(saved.table.rows[200], rows[200]);
    assert.deepEqual((await x.api(`${x.D}/paragraphs`)).map(p => p.text), x.original.map(p => p.text), '자료 표는 아직 본문에 삽입·렌더링하지 않는다');
  } finally { await x.close(); }
});
