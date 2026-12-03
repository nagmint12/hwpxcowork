// 큰 문서 읽기 한도·이어 읽기(2026-12-03 MCP 는 v3 하나로 옮김).
// 예전 연결의 read_document(from/to = 문서 전체 본문 차례)·list_tables(from/limit)·get_request tableInventory·모델 응답 투영(proposalToolResult·modelToolResult·leanReceipt)은
// 도구째 지웠다(사본 backups/mcp-v3-only_2026-12-03/tests/document_read_paging.test.mjs). v3 이어 읽기의 원형 보존·BAD_CURSOR·READ_CHANGED 는 tests/mcp_v3_tsv.test.mjs.
// 여기서는 20구역 표 문서를 관리자가 줄인 응답 한도에서 v3 로 읽는다: 표 전체 목록·구역 범위 읽기·cursor 로 빠짐없이 끝까지·문서 전체 요청 얼개의 표 수·
// API 실행기 도구 연결과 Codex 도구 연결의 같은 읽기·표 고치기 제안의 되돌리기 기록(meta.json 에만, 모델에 보이는 제안 목록에는 없음)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { HwpxDoc } from '../engine/doc.js';
import { Section } from '../engine/section.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createCodexMcpBridge } from '../server/codex-mcp.js';
import { createApiToolContext } from '../server/api-mcp-tools.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const textOf = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const cursorOf = (text) => /\bcursor='([^']+)'/.exec(text.slice(text.lastIndexOf('</document_context>') + '</document_context>'.length))?.[1];

test('실제 MCP·API·Codex(v3): 20구역 표 전체 열거·범위 읽기·cursor·undo 보존', { timeout: 60000 }, async () => {
  const source = await HwpxDoc.load(fs.readFileSync(fixture('tool_memo_tracked.hwpx')));
  source.insertTableAfter(0, 0, { rows: [['항목', '값'], ['첫째', '본문'.repeat(120)]], headerRows: 1, caption: '목록 시험 표' }, { author: '시험' });
  source.acceptAll();
  const xml = source.sections[0].xml;
  source.sections = Array.from({ length: 20 }, (_, i) => new Section(xml, i)); source._rewriteSectionFiles();
  const bytes = await source.save();
  const srv = await startServer({ config: { limits: { mcpResponseChars: 5000 } } });
  let m, bridge, codex;
  try {
    const doc = await uploadDoc(srv.base, srv.tokens.admin, bytes, '20-section-tables.hwpx');
    const D = `/api/docs/${doc.id}`, api = srv.api('admin');
    m = await connectV3(srv, 'admin', { session: 'paging-session' });
    // 표 전체 목록: 구역마다 p1 의 2×2 표 — 20개 모두, 열쇠가 겹치지 않는다
    const listing = await m.read(doc.id, { view: 'tables' });
    assert.match(listing, /^표 20개/);
    const keys = [...listing.matchAll(/^(s\d+\/p\d+#t\d+) (\d+)×(\d+)/gm)];
    assert.equal(keys.length, 20); assert.equal(new Set(keys.map((k) => k[1])).size, 20);
    assert.equal(keys[19][1], 's19/p1#t0');
    assert.ok(keys.every((k) => k[2] === '2' && k[3] === '2'));
    // 구역 범위 읽기: 13번째 구역(s13)만 — 기존 본문 3개 + 표 본문 1개
    const one = await m.read(doc.id, { view: 'text', at: 's13' });
    assert.match(one, /\[s13\/p0\]/); assert.match(one, /s13\/p1#t0/); assert.match(one, /\[s13\/p3\]/); assert.ok(!one.includes('s0/'));
    assert.ok(!/s1[24]\//.test(one), '다른 구역은 싣지 않는다');
    // 줄인 응답 한도(5000자)에서 문서 전체를 cursor 로 끝까지 — 쪽마다 한도 안, 앞으로만, 마지막 쪽에 마지막 구역
    let cursor, pages = 0; const seen = new Set();
    const first = await m.read(doc.id, { view: 'text', max_chars: 1000 });
    let page = first;
    for (;;) {
      assert.ok(page.length <= 5000, `쪽 ${pages}: ${page.length}자`);
      for (const r of page.matchAll(/\[(s\d+)\/p\d+\]/g)) seen.add(r[1]);
      cursor = cursorOf(page); pages++;
      if (!cursor) break;
      assert.ok(pages < 200, '끝까지 진전해야 한다');
      page = await m.read(doc.id, { view: 'text', max_chars: 1000, cursor });
      assert.notEqual(page, first);
    }
    assert.ok(pages > 5, `여러 쪽으로 나뉜다(${pages})`);
    assert.equal(seen.size, 20, '20구역 모두 읽힌다');
    // 문서 전체 요청: 얼개(map)에 구역·표 수
    const req = (await api(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '모든 표를 가운데 정렬', route: 'queue', target: { scope: 'document', ref: 's0/p0' } } })).request;
    const brief = await m.task(doc.id, req.rid);
    assert.match(brief.map, /구역 20/); assert.match(brief.map, /표 20/);
    // API 실행기 도구 연결(같은 v3 read)
    const toolContext = await createApiToolContext({ docId: doc.id, requestId: req.rid, attempt: 1, listTools: () => m.client.listTools(), assertCurrent: async () => {},
      requestStatus: async () => ({ status: 'working', attempt: 1 }), callTool: (name, args) => m.client.callTool({ name, arguments: args }) });
    assert.match(textOf(await toolContext.call('read', { view: 'tables' })), /^표 20개/);
    // Codex 도구 연결(문서·요청·시도 고정)
    bridge = await createCodexMcpBridge({ job: { type: 'request', docId: doc.id, requestId: req.rid, attempt: 1 }, url: `${srv.base}/mcp`, token: srv.tokens.admin, session: 'paging-session', log() {} });
    codex = new Client({ name: 'native-model-test', version: '1' }); const [a, b] = InMemoryTransport.createLinkedPair(); await bridge.server.connect(b); await codex.connect(a);
    const nativeInventory = await codex.callTool({ name: 'read', arguments: { view: 'tables' } }); assert.ok(!nativeInventory.isError, textOf(nativeInventory)); assert.match(textOf(nativeInventory), /^표 20개/);
    // 표 고치기 제안 → 사람이 반영(웹 REST) → 되돌리기 기록은 meta.json 에만, 모델이 읽는 제안 목록에는 없다
    const receipt = await m.edit(doc.id, [{ op: 'table_edit', table: keys[0][1], ops: [{ op: 'table', align: 'CENTER' }] }], { rid: req.rid, attempt: 1 });
    const pid = receipt.saved[0].pid;
    await api(`${D}/proposals/${pid}/apply`, { method: 'POST', body: {} });
    const saved = JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'docs', doc.id, 'meta.json'), 'utf8')).proposals.find((p) => p.pid === pid);
    assert.ok(saved.tableUndo?.before, '운영 데이터 대신 임시 문서의 실제 undo 기록을 확인');
    const listed = (await m.read(doc.id, { view: 'proposals' })).find((p) => p.pid === pid);
    assert.equal(listed.status, 'applied'); assert.equal(listed.tableUndo, undefined);
    assert.ok(saved.tableEdit.labels.length);
    assert.deepEqual(listed.labels, saved.tableEdit.labels.map((l) => ([...l].length > 160 ? `${[...l].slice(0, 160).join('')}…` : l)));
    assert.ok(!JSON.stringify(listed).includes('<hp:'), '되돌리기 XML 을 싣지 않는다');
    await api(`${D}/proposals/${pid}/undo`, { method: 'POST', body: {} });
    assert.equal((await m.read(doc.id, { view: 'proposals' })).find((p) => p.pid === pid).status, 'undone');
  } finally {
    await codex?.close().catch(() => {}); await bridge?.stop(); await m?.close(); await srv.stop();
  }
});
