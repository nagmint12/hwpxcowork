// [hwpx-cowork] 2026-12-25 Claude API 길: 코드 실행 안에서 부르는 우리 도구(프로그램 방식 도구 호출 — allowed_callers). 실제 API 는 부르지 않는다(가짜 응답·가짜 SSE).
// 운영 실험 12-24·25: 서버 AI 가 코드로 그린 SVG 여러 장을 그 코드 안에서 `await preview_figure({"svg": s, "width_mm": 150})` 로 미리 보려다 NameError 를 받고
// SVG 를 출력해 받아 도구 인자로 글자 그대로 다시 썼다(11건 가운데 3건). 문서의 꼴 그대로라 받는다(server/api-messages-agent.js CODE_CALL_TOOLS):
//  ① 새 동적판 웹 도구와 preview_figure 가 함께 있으면 그 도구에 allowed_callers 를 달고 코드 실행 도구를 싣는다 — 실행 내내 같은 목록
//  ② 코드 안에서 부른 호출(caller.type = code_execution_…)은 실행하고, 답은 tool_result 블록만·글만(그림은 빼고 까닭을 적는다)·is_error 와 캐시 표지 없이,
//     컨테이너 ID 와 함께 보낸다. 끝 캐시 표지는 그 앞 사용자 차례에 둔다
//  ③ 직접 부른 호출은 예전 그대로(그림 블록·is_error)
//  ④ 첫 요청이 거절되면 이 꼴을 끄고 예전 요청으로 다시 보낸다(웹 도구 단계는 그대로)
//  ⑤ preview_figure 가 없는 도구 목록·웹 도구 단계가 낮은 모델은 예전과 같다
//  ⑥ 스트리밍 조립: tool_use 블록의 caller 가 남는다
//  ⑦ 코드가 읽는 답은 JSON 글자열 — 실제 preview_figure 도구가 돌려준 글에서 값(preview·크기)을 읽는다(그 글의 꼴이 바뀌면 여기서 걸린다)
//   node --test tests/api_code_calls.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { messageFromSse } from '../server/api-messages-stream.js';
import { runMessagesAgent, CODE_CALLER, CODE_CALL_TOOLS, CODE_CALL_NOTE, codeCallText, orderCode, crossedResults, abandonCode, CODE_ORDERS } from '../server/api-messages-agent.js';

const SCHEMA = { type: 'object', properties: {} };
const PNG = 'iVBORw0KGgo=';
function fakeContext(names = ['read', 'edit', 'finish', 'preview_figure']) {
  const executed = [];
  const toolContext = { surface: 'v3', tools: names.map((name) => ({ name, description: '', parameters: SCHEMA })),
    call: async (name, args) => {
      executed.push([name, args]);
      if (name === 'finish' || args?.done) toolContext.finished = { status: 'done', tool: name };
      if (name === 'preview_figure' && args?.svg === 'bad') return { isError: true, content: [{ type: 'text', text: '오류(BAD_FIGURE): svg 를 읽지 못했습니다' }] };
      if (name === 'preview_figure') return { content: [{ type: 'text', text: `미리보기(SVG) — 문서에 보일 크기 150×80.5mm, 미리보기 885×475px. preview id: pv${executed.length}. 아직 문서에 넣지 않았다 — 이대로 넣으려면 edit 의 {op:'figure', after|replace, preview:'pv${executed.length}', caption?} 를 낸다` }, { type: 'image', data: PNG, mimeType: 'image/png' }] };
      return { content: [{ type: 'text', text: '{"ok":true}' }] };
    } };
  return { toolContext, executed };
}
const START = { model: 'claude-opus-5-5', max_tokens: 64000, system: '지시', messages: [{ role: 'user', content: [{ type: 'text', text: '엑셀 집계로 그래프 보고서를 써 줘' }] }] };
const msg = (content, stop_reason, extra = {}) => ({ id: 'msg', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason, usage: { input_tokens: 10, output_tokens: 5 }, content, ...extra });
const box = (id) => ({ container: { id, expires_at: '2026-12-25T01:00:00Z' } });
const use = (id, name, input = {}, caller = null) => ({ type: 'tool_use', id, name, input, ...(caller ? { caller } : {}) });
const inCode = (srv) => ({ type: CODE_CALLER, tool_id: srv });
const RUN = (id) => ({ type: 'server_tool_use', id, name: 'code_execution', input: { code: 'for s in figs:\n    r = await preview_figure({"svg": s, "width_mm": 150})\n    print(r[:400])' } });
const DONE = (id) => ({ type: 'code_execution_tool_result', tool_use_id: id, content: { type: 'code_execution_result', stdout: 'preview id: pv1\npreview id: pv2\n', stderr: '', return_code: 0, content: [] } });
const tails = (m) => (JSON.stringify(m).match(/"cache_control"/g) || []).length;
const agent = (queue, bodies, reject = () => false) => ({ cfg: { model: 'x' }, key: 'k', _messagesRequest: async (url, body) => { bodies.push(structuredClone(body)); if (reject(body)) throw new Error('AI 오류 HTTP 400(키·모델·사용 한도를 확인하세요)'); return queue.shift(); } });

test('① ② ③ 코드 안에서 부른 preview_figure — 실행하고 글만 돌려준다, 직접 부른 호출은 예전 그대로', async () => {
  const bodies = [];
  const queue = [
    msg([use('t0', 'read')], 'tool_use'),
    // 코드가 그림 두 장을 차례로 미리 본다: 첫 호출에서 멈춤 → 답 → 둘째 호출에서 멈춤 → 답 → 코드 끝
    msg([RUN('srvtoolu_1'), use('c1', 'preview_figure', { svg: '<svg>1</svg>', width_mm: 150 }, inCode('srvtoolu_1'))], 'tool_use', box('container_A')),
    msg([use('c2', 'preview_figure', { svg: 'bad' }, inCode('srvtoolu_1'))], 'tool_use', box('container_A')),
    msg([DONE('srvtoolu_1'), use('d1', 'preview_figure', { svg: '<svg>3</svg>' }, { type: 'direct' })], 'tool_use', box('container_A')),
    msg([use('t9', 'finish', { summary: '끝' })], 'tool_use'),
  ];
  const { toolContext, executed } = fakeContext();
  const done = await runMessagesAgent(agent(queue, bodies), {}, structuredClone(START), { toolContext });
  assert.equal(done.finished.tool, 'finish');
  assert.deepEqual(executed.map((x) => x[0]), ['read', 'preview_figure', 'preview_figure', 'preview_figure', 'finish'], '코드 안 호출도 실행한다');
  // ① 도구 목록: preview_figure·read(2026-12-29 — 첨부 자료)에만 allowed_callers, 맨 뒤에 코드 실행 도구 — 실행 내내 같다
  const names = bodies[0].tools.map((x) => x.name);
  assert.deepEqual(names, ['read', 'edit', 'finish', 'preview_figure', 'web_search', 'web_fetch', 'code_execution']);
  assert.deepEqual(bodies[0].tools.find((x) => x.name === 'preview_figure').allowed_callers, ['direct', CODE_CALLER]);
  assert.deepEqual(bodies[0].tools.find((x) => x.name === 'read').allowed_callers, ['direct', CODE_CALLER]); assert.ok(bodies[0].tools.filter((x) => !CODE_CALL_TOOLS.includes(x.name)).every((x) => !x.allowed_callers), '다른 도구(쓰기)에는 달지 않는다');
  assert.equal(bodies[0].tools.at(-1).type, 'code_execution_20260120'); assert.deepEqual(CODE_CALL_TOOLS, ['preview_figure', 'read']);
  for (const b of bodies.slice(1)) assert.deepEqual(b.tools, bodies[0].tools);
  // ② 코드 안 호출에 답하는 요청(셋째·넷째): tool_result 만·글만·is_error 없음·캐시 표지 없음·컨테이너 있음
  const r1 = bodies[2].messages.at(-1); const r2 = bodies[3].messages.at(-1);
  assert.equal(bodies[2].container, 'container_A'); assert.equal(bodies[3].container, 'container_A');
  for (const r of [r1, r2]) { assert.equal(r.role, 'user'); assert.ok(r.content.every((b) => b.type === 'tool_result')); assert.equal(tails(r), 0, '답 블록에 캐시 표지를 달지 않는다'); assert.ok(r.content.every((b) => typeof b.content === 'string' && !('is_error' in b))); }
  // 답의 글은 코드가 읽는 JSON 글자열(2026-12-25(4) — 실제 실행에서 모델 코드가 json.loads 로 읽다가 사람 말 안내 글에서 멈췄다)
  const j1 = JSON.parse(r1.content[0].content);
  assert.deepEqual({ ok: j1.ok, preview: j1.preview, width_mm: j1.width_mm, height_mm: j1.height_mm, px: j1.px }, { ok: true, preview: 'pv2', width_mm: 150, height_mm: 80.5, px: [885, 475] });
  assert.match(j1.text, /preview id: pv2/); assert.match(j1.text, /\{op:'figure', after\|replace, preview:'pv2'/); assert.match(j1.image, /그림은 싣지 않았다/); assert.doesNotMatch(JSON.stringify(r1), new RegExp(PNG));
  const j2 = JSON.parse(r2.content[0].content);
  assert.equal(j2.ok, false); assert.match(j2.error, /^오류\(BAD_FIGURE\)/, '오류는 error 칸에 — is_error 는 쓰지 않는다');
  // 도구 설명 끝에 코드에서 부르는 꼴과 결과의 꼴(그 도구에만)
  assert.ok(bodies[0].tools.find((x) => x.name === 'preview_figure').description.endsWith(CODE_CALL_NOTE.preview_figure)); assert.match(CODE_CALL_NOTE.preview_figure, /json\.loads\(await preview_figure\(/);
  assert.ok(bodies[0].tools.find((x) => x.name === 'read').description.endsWith(CODE_CALL_NOTE.read)); assert.match(CODE_CALL_NOTE.read, /json\.loads\(await read\(/);
  assert.ok(bodies[0].tools.filter((x) => !CODE_CALL_TOOLS.includes(x.name) && x.description != null).every((x) => x.description === ''), '다른 도구의 설명은 그대로');
  // 끝 캐시 표지는 그 앞 사용자 차례(read 의 답)에 — 앞 요청이 쓴 캐시를 그대로 읽는다
  assert.equal(tails(bodies[2].messages[2]), 1); assert.equal(tails(bodies[3].messages[2]), 1); assert.equal(tails(bodies[1].messages[2]), 1);
  // 모델 차례는 받은 그대로 한 차례에 이어 붙지 않는다: [코드 시작 + 호출] → 답 → [둘째 호출] → 답 → [코드 결과 + 직접 호출]
  assert.deepEqual(bodies[4].messages.slice(3).map((m) => [m.role, m.content.map((b) => b.type).join(',')]), [
    ['assistant', 'server_tool_use,tool_use'], ['user', 'tool_result'], ['assistant', 'tool_use'], ['user', 'tool_result'], ['assistant', 'code_execution_tool_result,tool_use'], ['user', 'tool_result']]);
  // ③ 직접 부른 호출의 답은 예전 그대로(그림 블록) — 그리고 끝 캐시 표지를 받는다
  const d = bodies[4].messages.at(-1).content[0];
  assert.ok(Array.isArray(d.content) && d.content.some((b) => b.type === 'image'), '직접 호출에는 그림이 간다'); assert.equal(tails(bodies[4].messages.at(-1)), 1);
});

test('④ 첫 요청이 거절되면 코드 안 호출을 read 부터 줄이고, 그래도 거절되면 예전 요청으로 — 웹 도구 단계는 그대로', async () => {
  const bodies = [];
  const queue = [msg([use('t1', 'read')], 'tool_use'), msg([use('t2', 'finish', {})], 'tool_use')];
  const done = await runMessagesAgent(agent(queue, bodies, (b) => b.tools.some((x) => x.allowed_callers || x.name === 'code_execution')), {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.equal(done.usage.modelCalls, 2, '거절된 요청은 세지 않는다');
  const all = 'read,edit,finish,preview_figure,web_search,web_fetch'; const callable = (b) => b.tools.filter((x) => x.allowed_callers).map((x) => x.name);
  assert.deepEqual(bodies.map((b) => b.tools.map((x) => x.name).join(',')), [all + ',code_execution', all + ',code_execution', all, all]); assert.deepEqual(bodies.map(callable), [['read', 'preview_figure'], ['preview_figure'], [], []]);
  for (const n of ['read', 'preview_figure']) assert.equal(bodies[2].tools.find((x) => x.name === n).description, '', '끈 뒤에는 설명도 예전 그대로'); assert.equal(bodies[2].tools.find((x) => x.name === 'web_search').type, 'web_search_20260318', '웹 도구는 새 동적판 그대로');
  // read 만 받지 않는 서버: 그림 미리보기는 코드 안에서 그대로 부른다
  const some = []; await runMessagesAgent(agent([msg([use('t1', 'finish', {})], 'tool_use')], some, (b) => b.tools.some((x) => x.name === 'read' && x.allowed_callers)), {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.deepEqual(some.map(callable), [['read', 'preview_figure'], ['preview_figure']]); assert.equal(some[1].tools.at(-1).name, 'code_execution');
});

test('⑤ preview_figure 가 없는 목록·동적판을 받지 않는 모델은 예전과 같다', async () => {
  const a = []; await runMessagesAgent(agent([msg([use('t1', 'finish', {})], 'tool_use')], a), {}, structuredClone(START), { toolContext: fakeContext(['read', 'edit', 'finish']).toolContext });
  assert.deepEqual(a[0].tools.map((x) => x.name), ['read', 'edit', 'finish', 'web_search', 'web_fetch']); assert.ok(a[0].tools.every((x) => !x.allowed_callers));
  const b = []; await runMessagesAgent(agent([msg([use('t1', 'finish', {})], 'tool_use')], b), {}, { ...structuredClone(START), model: 'claude-haiku-4-5' }, { toolContext: fakeContext().toolContext });
  assert.deepEqual(b[0].tools.map((x) => x.name), ['read', 'edit', 'finish', 'preview_figure', 'web_search', 'web_fetch'], '기본판 웹 도구에는 코드 실행이 없다'); assert.ok(b[0].tools.every((x) => !x.allowed_callers));
});

test('⑥ 스트리밍 조립: tool_use 블록의 caller 가 남는다', () => {
  const ev = (o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
  const sse = ev({ type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, usage: { input_tokens: 3, output_tokens: 1 } } })
    + ev({ type: 'content_block_start', index: 0, content_block: { type: 'server_tool_use', id: 'srvtoolu_1', name: 'code_execution', input: {} } })
    + ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"code":"r = await preview_figure({})"}' } })
    + ev({ type: 'content_block_stop', index: 0 })
    + ev({ type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'preview_figure', input: {}, caller: { type: CODE_CALLER, tool_id: 'srvtoolu_1' } } })
    + ev({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"svg":"<svg/>","width_mm":150}' } })
    + ev({ type: 'content_block_stop', index: 1 })
    + ev({ type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null, container: { id: 'container_S', expires_at: '2026-12-25T01:00:00Z' } }, usage: { output_tokens: 9 } })
    + ev({ type: 'message_stop' });
  const m = messageFromSse(sse);
  assert.deepEqual(m.content[1].caller, { type: CODE_CALLER, tool_id: 'srvtoolu_1' }); assert.deepEqual(m.content[1].input, { svg: '<svg/>', width_mm: 150 });
  assert.equal(m.stop_reason, 'tool_use'); assert.equal(m.container.id, 'container_S');
});

// [hwpx-cowork] 2026-12-25(4) 답의 값은 실제 도구가 돌려준 글에서 읽는다(server/mcp.js preview_figure 의 결과 글) — 그 글의 꼴이 바뀌어 값이 빠지면 여기서 걸린다
test('⑦ 실제 preview_figure 결과 → 코드가 읽는 JSON: preview·크기·그림이 빠진 까닭', { timeout: 60000 }, async (t) => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js'); const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const { createMcpServer } = await import('../server/mcp.js'); const { Service } = await import('../server/service.js'); const { Store } = await import('../server/store.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-code-call-'));
  t.after(() => { assert.equal(path.dirname(tmp), os.tmpdir()); fs.rmSync(tmp, { recursive: true, force: true }); });
  const user = { name: '시험 사용자', role: 'admin' };
  const store = new Store(path.join(tmp, 'store'));
  const service = new Service({ store, hub: { broadcast() {}, broadcastAll() {} }, config: { dataDir: path.join(tmp, 'data'), configFile: path.join(tmp, 'config.json'), ai: {}, agents: { leaseMinutes: 10 }, verify: { pages: false } }, ai: { enabled: false } });
  const docId = store.create({ fileName: 'doc.hwpx', bytes: fs.readFileSync(new URL('../server/templates/blank.hwpx', import.meta.url)), by: user.name }).id;
  const server = createMcpServer({ service, user, agentName: 'Claude Code' }); const client = new Client({ name: 'test', version: '1' });
  const [x, y] = InMemoryTransport.createLinkedPair(); await server.connect(y); await client.connect(x);
  t.after(async () => { await client.close(); await server.close(); });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 900 540"><rect x="10" y="10" width="880" height="520" fill="#2F5597"/><text x="450" y="280" font-size="40" text-anchor="middle" fill="#fff">그림</text></svg>';
  const r = await client.callTool({ name: 'preview_figure', arguments: { doc_id: docId, svg, width_mm: 150 } });
  assert.ok(!r.isError, JSON.stringify(r.content).slice(0, 300)); assert.ok(r.content.some((b) => b.type === 'image'));
  const j = JSON.parse(codeCallText('preview_figure', r.content, false));
  assert.equal(j.ok, true); assert.match(j.preview, /^pv[0-9a-f]+$/); assert.ok(Math.abs(j.width_mm - 150) < 1, String(j.width_mm)); assert.ok(j.height_mm > 80 && j.height_mm < 100, String(j.height_mm));
  assert.ok(Array.isArray(j.px) && j.px.length === 2 && j.px.every((n) => Number.isInteger(n) && n > 100), JSON.stringify(j.px));
  assert.equal(j.text, r.content.find((b) => b.type === 'text').text); assert.match(j.image, /그림은 싣지 않았다/); assert.doesNotMatch(JSON.stringify(j), /iVBOR/);
  const bad = await client.callTool({ name: 'preview_figure', arguments: { doc_id: docId, svg: '<svg' } });
  if (bad.isError) { const e = JSON.parse(codeCallText('preview_figure', bad.content, true)); assert.equal(e.ok, false); assert.ok(e.error.length > 5); }
});

// [hwpx-cowork] 2026-12-29 네 경로 실험 1라운드 — 서버 AI 가 조사 CSV 240줄을 읽은 뒤 코드에 한 줄씩 다시 적었다(코드 실행 컨테이너에 문서의 첨부가 없다)
test('⑧ 실제 첨부 읽기 → 코드가 읽는 JSON: 감싼 줄 없는 data, 길면 cursor 로 이어 읽어 원본과 같다 · 다른 보기는 text', { timeout: 60000 }, async (t) => {
  const { startServer, uploadDoc, fixture } = await import('./helpers/server.mjs'); const { connectV3 } = await import('./helpers/mcp3.mjs');
  const srv = await startServer({ ai: 'off' }); t.after(() => srv.stop()); const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'), '문서.hwpx');
  const rows = [['번호', '지역', '점수'], ...Array.from({ length: 400 }, (_, i) => [`A${String(i + 1).padStart(3, '0')}`, i % 3 ? '대도시' : '농산어촌', (40 + i / 10).toFixed(1)])];
  const put = await (await fetch(`${srv.base}/api/docs/${doc.id}/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent('조사 "1차".csv') }, body: Buffer.from('\ufeff' + rows.map((r) => r.join(',')).join('\r\n') + '\r\n') })).json();
  const aid = put.aid || put.attachment?.aid || put.id; const m = await connectV3(srv, 'a'); const code = async (args) => { const r = await m.raw('read', { doc_id: doc.id, ...args }); return JSON.parse(codeCallText('read', r.content, !!r.isError)); };
  let j = await code({ view: 'attachment', id: aid, max_chars: 2000 }); assert.equal(j.ok, true); assert.equal(j.kind, 'sheet'); assert.match(j.name, /조사/); assert.ok(!('text' in j), '같은 글을 두 번 싣지 않는다'); assert.match(j.data, /^## 시트: .+ \(401×3\)\n번호\t지역\t점수\nA001\t농산어촌\t40\.0/);
  let data = j.data; let turns = 1; while (j.cursor) { j = await code({ view: 'attachment', id: aid, max_chars: 2000, cursor: j.cursor }); data += j.data; turns++; }
  assert.ok(turns > 2); assert.deepEqual(data.split('\n').slice(1).filter(Boolean).map((l) => l.split('\t')), rows, '이어 읽은 글을 붙이면 원본의 줄·칸 그대로');
  const body = await code({ view: 'text' }); assert.equal(body.ok, true); assert.ok(body.text.length > 10); assert.ok(!('data' in body)); const none = await code({ view: 'attachment', id: 'a99' }); assert.equal(none.ok, false); assert.match(none.error, /오류/);
});

// [hwpx-cowork] 2026-12-29 겹친 코드 실행(A 가 우리 도구를 부르고 멈춘 사이 B·C·D 는 돌지 않고 닫힌다) — 네 경로 실험 3라운드 수정과 abcd 실험에서 실제 API 가 한 두 가지 거절을 그대로 흉내 낸다
const NOTRUN = (id) => ({ type: 'code_execution_tool_result', tool_use_id: id, content: { type: 'code_execution_result', stdout: '', stderr: "This code didn't run because an earlier code_execution call in the same turn hadn't finished, and only one can run at a time.", return_code: 1, content: [] } });
const RESULT = /_tool_result$/; const ids = (c) => c.map((b) => b.id || b.tool_use_id || b.type);
/** 실제 API 의 두 규칙: ① 우리 도구 호출 바로 뒤에는 우리 답만 ② 코드가 부른 호출이 기다리는 차례의 마지막 코드 실행은 멈춘(결과 없는) 것이어야 한다 */
const real = (b) => {
  const m = b.messages; const closed = new Set(m.flatMap((x) => (x.role === 'assistant' ? x.content.filter((y) => RESULT.test(y.type)).map((y) => y.tool_use_id) : [])));
  for (const [i, x] of m.entries()) { if (x.role !== 'assistant') continue; const k = x.content.findIndex((y) => y.type === 'tool_use'); if (k < 0) continue; if (x.content.slice(k).some((y) => y.type !== 'tool_use')) return 'tool_use ids were found without tool_result blocks immediately after'; if (!m[i + 1]) return 'must end with a user message'; }
  const last = m.at(-2); if (last?.role === 'assistant' && last.content.some((y) => y.type === 'tool_use' && String(y.caller?.type).startsWith('code_execution'))) { const codes = m.flatMap((x) => (x.role === 'assistant' ? x.content.filter((y) => y.type === 'server_tool_use') : [])); if (closed.has(codes.at(-1)?.id)) return 'This model does not support assistant message prefill'; if (!b.container) return 'pending programmatic tool calls but no container ID'; }
  return false;
};
for (const n of [2, 3, 4]) test(`⑨ 코드 실행 ${n}개(${'ABCD'.slice(0, n)})를 함께 부른 차례: 돌지 않은 짝을 멈춘 코드 앞에 두어 되돌리고, 그 뒤 차례에서도 같은 꼴이다`, async () => {
  const names = ['A', 'B', 'C', 'D'].slice(0, n); const bodies = []; const others = names.slice(1);
  const queue = [msg([{ type: 'thinking', thinking: '…', signature: 's' }, ...names.map(RUN), use('c1', 'read', { id: 'a1' }, inCode('A')), use('c2', 'read', { id: 'a2' }, inCode('A')), ...others.map(NOTRUN)], 'tool_use', box('box_1')),
    msg([DONE('A'), RUN('E'), use('c3', 'read', { id: 'a3' }, inCode('E'))], 'tool_use', box('box_1')), msg([DONE('E'), use('t9', 'finish', {})], 'tool_use', box('box_1'))];
  const { toolContext, executed } = fakeContext(); const done = await runMessagesAgent(agent(queue, bodies, real), {}, structuredClone(START), { toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.equal(bodies.length, 3, '한 번에 받아들여진다'); assert.deepEqual(executed.map((x) => x[0]), ['read', 'read', 'read', 'finish'], '우리 도구는 한 번씩만 부른다');
  const want = ['thinking', ...others.flatMap((x) => [x, x]), 'A', 'c1', 'c2']; assert.deepEqual(ids(bodies[1].messages[1].content), want); assert.deepEqual(ids(bodies[2].messages[1].content), want, '뒤 차례에서도 같은 꼴(캐시가 이어진다)');
  assert.deepEqual(bodies[1].messages[2].content.map((b) => b.tool_use_id), ['c1', 'c2']); assert.equal(bodies[1].container, 'box_1');
});
test('⑨ 짝이 앞 차례에 걸친 꼴(실제 3라운드): 코드 둘과 직접 읽기를 함께 부르고, 다음 응답에서 A 의 호출 뒤에 B 의 결과가 온다', async () => {
  const bodies = []; const queue = [msg([RUN('A'), RUN('B'), use('d1', 'read', { view: 'figures' })], 'tool_use', box('box_1')), msg([use('c1', 'read', { id: 'a1' }, inCode('A')), NOTRUN('B')], 'tool_use', box('box_1')), msg([DONE('A'), use('t9', 'finish', {})], 'tool_use', box('box_1'))];
  const done = await runMessagesAgent(agent(queue, bodies, real), {}, structuredClone(START), { toolContext: fakeContext().toolContext }); assert.equal(done.finished.tool, 'finish'); assert.equal(bodies.length, 3);
  assert.deepEqual(ids(bodies[2].messages[1].content), ['B', 'B', 'A', 'd1']); assert.deepEqual(ids(bodies[2].messages[3].content), ['c1']);
});
test('⑨ 되돌리는 꼴이 거절되면 다음 꼴로, 모두 거절되면 겹친 코드만 물리고 이어 간다 — 실행 전체가 실패하지 않는다', async () => {
  const start = () => [msg([RUN('A'), RUN('B'), use('c1', 'read', { id: 'a1' }, inCode('A')), NOTRUN('B')], 'tool_use', box('box_1')), msg([use('t9', 'finish', {})], 'tool_use')];
  const tried = []; const only = (k) => (b) => { const c = b.messages[1]?.content; if (!c) return false; const shape = ids(c).join(); tried.push(shape); return shape !== k; };
  for (const [k, want] of [['A,B,c1,B', 2], ['A,c1', 3]]) { tried.length = 0; const bodies = []; const done = await runMessagesAgent(agent(start(), bodies, only(k)), {}, structuredClone(START), { toolContext: fakeContext().toolContext }); assert.equal(done.finished.tool, 'finish'); assert.equal(tried.length, want); assert.equal(tried.at(-1), k); assert.ok(bodies.slice(1).every((b) => b.container === 'box_1'), '멈춘 코드에 답할 때는 컨테이너 ID 를 빼지 않는다'); }
  const bodies = []; const done = await runMessagesAgent(agent(start(), bodies, (b) => b.messages.some((m) => m.role === 'assistant' && m.content.some((x) => x.type === 'server_tool_use'))), {}, structuredClone(START), { toolContext: fakeContext().toolContext });
  assert.equal(done.finished.tool, 'finish'); assert.equal(bodies.length, 1 + CODE_ORDERS.length + 1); const last = bodies.at(-1); assert.ok(!last.container, '물린 뒤에는 새 컨테이너'); assert.deepEqual(last.messages[1].content.map((b) => b.type), ['text']); assert.deepEqual(last.messages[2].content.map((b) => b.type), ['text']); assert.match(last.messages[2].content[0].text, /코드 실행 2개는 한 번에 하나만 돌 수 있어.*하나로 합쳐/);
});
test('⑨ 겹치지 않은 대화는 같은 배열 그대로 보내고, 저장해 둔 대화는 바꾸지 않는다', () => {
  const plain = [{ role: 'user', content: [] }, { role: 'assistant', content: [RUN('A'), DONE('A'), RUN('B'), use('c1', 'read', {}, inCode('B'))] }, { role: 'user', content: [] }]; assert.equal(orderCode(plain), plain); assert.equal(abandonCode(structuredClone(plain)), false);
  const crossed = [{ role: 'user', content: [] }, { role: 'assistant', content: [RUN('A'), RUN('B'), use('c1', 'read', {}, inCode('A')), NOTRUN('B')] }, { role: 'user', content: [] }]; const before = JSON.stringify(crossed);
  assert.equal(crossedResults(crossed).length, 1); const sent = orderCode(crossed); assert.equal(JSON.stringify(crossed), before, '원본 그대로'); assert.deepEqual(new Set(sent[1].content), new Set(crossed[1].content), '블록의 내용은 그대로 — 차례만'); assert.equal(orderCode(crossed, 'raw'), crossed);
  assert.match(CODE_CALL_NOTE.read, /한 번에 하나만 돈다/);
});
