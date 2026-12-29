// 목적: 우리 길(서버 → 브리지 → AI 프로그램, 서버 AI → 제공자)은 한글을 늘 글자 그대로 보낸다 — \\uXXXX 로 풀어 보내면 한글 한 글자가 4~5토큰이 된다.
//   2026-12-28: Claude 는 배열로 낸 인자를 다음 요청부터 풀린 꼴로 다시 읽어 큰 편집 하나가 3만~4만 토큰을 더 먹었다. 그것은 API 안쪽의 일이라 바꿀 수 없고(배열은 사용자 결정으로 유지),
//   우리 쪽에서 같은 일이 생기지 않는지만 여기서 지킨다(Python 의 json.dumps 기본값·이스케이프하는 직렬화를 새로 끼우면 실패한다).
// 실행: node scripts/test-run.mjs tests/raw_hangul.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { startServer, uploadDoc, fixture, root } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const ESCAPED = /\\u(?:1[12]|3[0-3]|a[c-f]|[bc][0-9a-f]|d[0-7])[0-9a-f]{2}/i;   // 한글 자모·음절이 풀린 꼴
const raw = (s, what) => { assert.match(s, /[가-힣]/, `${what}: 한글이 있다`); assert.doesNotMatch(s, ESCAPED, `${what}: 한글이 풀리지 않았다`); };

test('서버(HTTP)와 브리지(stdio)가 내보내는 바이트에 한글이 그대로 있다 — 도구 목록·읽기·미리 해 본 편집', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' }); let child;
  try {
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx')); const m = await connectV3(srv, 'a'); const at = /\[(s0\/p\d+)\] \S/.exec(await m.read(doc.id, { view: 'text' }))[1]; await m.close();
    const post = async (body) => (await fetch(`${srv.base}/mcp?agent=Claude`, { method: 'POST', headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }) })).text();
    raw(await post({ method: 'tools/list', params: {} }), '도구 목록'); raw(await post({ method: 'tools/call', params: { name: 'read', arguments: { doc_id: doc.id, view: 'text' } } }), '읽기');
    const ops = [{ op: 'insert', after: at, paragraphs: [{ text: '새로 넣는 한글 문단' }] }];
    const dry = await post({ method: 'tools/call', params: { name: 'edit', arguments: { doc_id: doc.id, ops, dry_run: true } } }); raw(dry, '편집 영수증'); const id = /dr[0-9a-f]{6,16}/.exec(dry)[0];
    raw(await post({ method: 'tools/call', params: { name: 'read', arguments: { doc_id: doc.id, view: 'dry_run', dry_run_id: id, id: '0' } } }), '복구 보기');
    // AI 프로그램이 받는 글 = 브리지의 표준 출력
    child = spawn(process.execPath, [path.join(root, 'server/mcp-stdio.js'), '--url', `${srv.base}/mcp`, '--no-channel', '--agent', 'Claude'], { env: { ...process.env, HWPX_COWORK_TOKEN: srv.tokens.a }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let out = ''; child.stdout.setEncoding('utf8'); child.stdout.on('data', (d) => { out += d; }); const say = (o) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
    const answer = async (id) => { for (let i = 0; i < 300; i++) { const line = out.split('\n').find((l) => l.includes(`"id":${id}`) && l.trim().endsWith('}')); if (line) return line; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`답 ${id} 없음`); };
    say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-code', version: '9' } } }); raw(await answer(1), '브리지 안내'); say({ method: 'notifications/initialized' });
    say({ id: 2, method: 'tools/list', params: {} }); raw(await answer(2), '브리지 도구 목록'); say({ id: 3, method: 'tools/call', params: { name: 'read', arguments: { doc_id: doc.id, view: 'dry_run', dry_run_id: id, id: '0' } } }); raw(await answer(3), '브리지 읽기');
  } finally { child?.kill(); await srv.stop(); }
});

test('edit 는 ops·patch 를 배열로 받고, 긴 글은 문자열 칸 texts 로 받는다', { timeout: 30000 }, async () => {
  const srv = await startServer({ ai: 'off' }); let m;
  try { m = await connectV3(srv, 'a'); const p = (await m.tools()).find((t) => t.name === 'edit').inputSchema.properties; assert.equal(p.ops.type, 'array'); assert.equal(p.patch.type, 'array'); assert.equal(p.texts.type, 'string'); assert.match(p.ops.description, /\{t:1\}/); }
  finally { await m?.close(); await srv.stop(); }
});
