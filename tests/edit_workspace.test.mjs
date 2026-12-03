// 내용·형식 나눠 처리(실험 — 요청 options.workflow='content_format', 사본 도구 get_edit_workspace·edit_workspace·record_edit_stage·publish_edit_workspace).
// 2026-12-03: MCP 를 v3 하나로 하며 그 실험의 도구(예전 연결 v1 에만 있었다)·실행기(server/edit-workflow-runner.js)를 지워 다시 켤 수 없다(config 로도 — server/config.js).
// 실험을 켠 서버에서 두 단계 사본 → 묶음 제안·실행기 단계별 대화·사용량을 보던 시험은 함께 지웠다(원본 backups/mcp-v3-only_2026-12-03/tests/edit_workspace.test.mjs).
// 남은 시험: ① 운영 data 에 남아 있을 수 있는 그 방식의 요청을 v3 서버가 맡지 않고 실패로 닫는지(새 요청은 보통 방식) ② 사본 편집이 쓰던 문서 조각 넣기(server/document-edit.js insertDocumentFeature — 엔진 경로)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { docBytesSync } from '../engine/toc.js';
import { insertDocumentFeature } from '../server/document-edit.js';
import { listFields } from '../engine/fields.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3, runnerRest } from './helpers/mcp3.mjs';

async function sample() { const d = await HwpxDoc.load(fs.readFileSync(fixture('tool_memo_tracked.hwpx'))); d.acceptAll(); return d; }

test('남은 실험 요청: 새 요청은 보통 방식 · 맡기(실행기 REST·MCP task)는 그 요청을 실패로 닫고 보통 요청을 준다 · 사본 도구 없음 · 다시 요청하면 보통 방식', { timeout: 60000 }, async (t) => {
  // 실험 설정을 줘도 꺼진다(server/config.js — 2026-12-03)
  const srv = await startServer({ config: { experiments: { contentFormat: true } } });
  t.after(() => srv.stop());
  const api = srv.api('a'), doc = await uploadDoc(srv.base, srv.tokens.a, docBytesSync(await sample())), D = `/api/docs/${doc.id}`;
  const make = async (options) => (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '내용과 서식을 정리', route: 'queue', target: { ref: 's0/p1' }, options } })).request;
  assert.equal((await api('/api/config')).features.contentFormatWorkflow, false, '편집기는 이 값이 false 면 선택 칸을 보이지 않는다');
  // 새 요청: 그 선택을 버리고 보통 방식으로 만든다(열려 있던 편집기 창이 예전 선택 칸으로 보내도 실패하지 않는다)
  const left = await make({ workflow: 'content_format' }); const left2 = await make({ workflow: 'content_format' });
  for (const r of [left, left2]) assert.equal(r.options.workflow, undefined);
  // 실험을 쓰던 때 만든 요청(운영 data 에 남아 있을 수 있는 꼴)을 흉내: meta.json 에 그 선택을 되살리고 서버를 다시 띄운다
  const metaFile = path.join(srv.dataDir, 'docs', doc.id, 'meta.json');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  for (const rid of [left.rid, left2.rid]) meta.requests.find((r) => r.rid === rid).options.workflow = 'content_format';
  fs.writeFileSync(metaFile, JSON.stringify(meta));
  await srv.restart();
  const plain = await make({ workflow: 'content_format' });
  assert.equal(plain.options.workflow, undefined);
  // 모델 연결(MCP v3): 사본 도구는 없다. 그 방식의 요청을 콕 집어 맡아도 요청 내용을 주지 않고(그만두라는 오류) 실패로 닫는다
  const m = await connectV3(srv, 'a', { session: 'experimentOff2' });
  try {
    const names = (await m.tools()).map((x) => x.name);
    for (const name of ['get_edit_workspace', 'edit_workspace', 'record_edit_stage', 'publish_edit_workspace']) assert.ok(!names.includes(name), name);
    const gone = await m.raw('get_edit_workspace', { doc_id: doc.id, request_id: plain.rid });
    assert.equal(gone.isError, true); assert.match(String(gone.content?.[0]?.text), /not found/i);
    await assert.rejects(m.task(doc.id, left2.rid), (e) => /그만두세요/.test(e.message) && e.code !== 'TOOL_FAILED');
    const closed2 = await api(`${D}/requests/${left2.rid}`);
    assert.deepEqual([closed2.status, closed2.log.at(-1).detail], ['failed', '실험 방식 끝냄'], '콕 집어 맡으려 해도 실패로 닫는다');
  } finally { await m.close(); }
  // 실행기의 대기열 맡기(REST): 남아 있던 실험 요청(left)은 맡기지 않고 실패로 닫으며 보통 요청을 준다
  const got = await runnerRest(srv, 'a', 'experimentOff1').claim({ doc_id: doc.id });
  assert.equal(got.request_id, plain.rid, JSON.stringify(got)); assert.equal(got.mine, true);
  for (const rid of [left.rid]) {
    const closed = await api(`${D}/requests/${rid}`);
    assert.deepEqual([closed.status, closed.log.at(-1).action, closed.log.at(-1).detail], ['failed', 'failed', '실험 방식 끝냄'], `#${rid}`);
    assert.match(closed.error, /^내용·형식 나눠 처리\(실험\)는 더 쓰지 않아/);
  }
  // 사람이 다시 요청하면 보통 방식으로 돈다
  await api(`${D}/requests/${left.rid}/retry`, { method: 'POST', body: {} });
  const again = await api(`${D}/requests/${left.rid}`);
  assert.deepEqual([again.status, again.options.workflow, again.error], ['pending', undefined, null]);
});

test('WASM 컨트롤 조각: 링크·누름틀·각주·미주 생성이 다른 문단·기존 메모·기존 글을 보존한다', async () => {
  const d = await sample(), p0 = d.sections[0].xml.slice(d.resolve('s0/p0').p.start, d.resolve('s0/p0').p.end), text = d.text('s0/p1');
  insertDocumentFeature(d, 'hyperlink', { ref: 's0/p1', start: 0, end: 2, uri: 'https://example.org/path' });
  insertDocumentFeature(d, 'field', { ref: 's0/p1', offset: [...text].length, name: '실험누름틀', guide: '값 입력', editable: true });
  insertDocumentFeature(d, 'note', { ref: 's0/p1', offset: 5, kind: 'footnote', text: '각주 내용' });
  insertDocumentFeature(d, 'note', { ref: 's0/p1', offset: 8, kind: 'endnote', text: '미주 내용' });
  assert.equal(d.text('s0/p1'), text); assert.equal(d.memos().length, 1);
  assert.equal(d.sections[0].xml.slice(d.resolve('s0/p0').p.start, d.resolve('s0/p0').p.end), p0);
  assert.equal(listFields(d)[0].name, '실험누름틀');
  assert.match(d.sections[0].xml, /type="HYPERLINK"/); assert.match(d.sections[0].xml, /<hp:footNote/); assert.match(d.sections[0].xml, /<hp:endNote/);
  assert.match(d.sections[0].xml, /각주 내용/); assert.match(d.sections[0].xml, /미주 내용/);
  const reloaded = await HwpxDoc.load(await d.save()); assert.equal(reloaded.text('s0/p1'), text); assert.equal(listFields(reloaded)[0].name, '실험누름틀');
});

test('앞쪽에 각주·미주를 추가하면 기존 번호와 주석 본문 자동 번호를 함께 다시 매긴다', async () => {
  const doc = await sample();
  for (const kind of ['footnote', 'endnote']) {
    insertDocumentFeature(doc, 'note', { ref: 's0/p1', offset: 8, kind, text: '뒤쪽 주석' });
    insertDocumentFeature(doc, 'note', { ref: 's0/p1', offset: 4, kind, text: '앞쪽 주석' });
    const tag = kind === 'footnote' ? 'hp:footNote' : 'hp:endNote';
    const current = doc.resolve('s0/p1'), notes = current.p.anchors.filter(a => a.inner === tag);
    assert.deepEqual(notes.map(a => a.innerAttrs.get('number')), ['1', '2']);
    assert.deepEqual(notes.map(a => /<hp:autoNum\b[^>]*\bnum="(\d+)"/.exec(current.sec.xml.slice(a.start, a.end))?.[1]), ['1', '2']);
  }
});

