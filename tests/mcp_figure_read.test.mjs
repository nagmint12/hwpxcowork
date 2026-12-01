import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { HwpxDoc } from '../engine/doc.js';
import { makePng } from './helpers/image.mjs';
import { fixture, root, startServer, uploadDoc } from './helpers/server.mjs';

const textOf = (result) => result.content.filter((item) => item.type === 'text').map((item) => item.text).join('\n');
const assertPng = (result, expected) => {
  assert.ok(!result.isError, textOf(result));
  const images = result.content.filter((item) => item.type === 'image');
  assert.equal(images.length, 1, '픽셀을 담은 MCP image가 한 개 있어야 한다');
  assert.equal(images[0].mimeType, 'image/png');
  assert.deepEqual(Buffer.from(images[0].data, 'base64'), expected);
};

test('v3 문서 그림 읽기는 실제 원본 픽셀을 Codex MCP까지 전달한다', { timeout: 30000 }, async (t) => {
  const srv = await startServer({ ai: 'off', config: { verify: { pages: false } } });
  t.after(() => srv.stop());
  const doc = await HwpxDoc.load(await fs.readFile(fixture('tool_memo_tracked.hwpx')));
  const first = makePng(30, 20, [188, 54, 43]);
  const second = makePng(30, 20, [37, 92, 162]);
  doc.insertPictureAfter(0, 0, { data: first, caption: '대조용 그림' });
  doc.insertPictureAfter(0, 1, { data: second, caption: '읽을 시험 그림' });
  const { id: docId } = await uploadDoc(srv.base, srv.tokens.a, Buffer.from(await doc.save()), 'figure-read.hwpx');
  const api = srv.api('a');
  const docRoute = `/api/docs/${docId}`;
  const session = 'v3-figure-read-test';
  const requestInit = { headers: { Authorization: `Bearer ${srv.tokens.a}`, 'X-Hwpx-Agent-Session': session } };
  const http = new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp?v=3`), { requestInit });
  const httpClient = new Client({ name: 'mcp-figure-read-test', version: '1' });
  const call = (client, name, args) => client.callTool({ name, arguments: { doc_id: docId, ...args } });
  const read = (client, args) => call(client, 'read', args);
  const snapshot = () => fs.readFile(path.join(srv.dataDir, 'docs', docId, 'meta.json'), 'utf8');

  await httpClient.connect(http);
  try {
    const before = await snapshot();
    const figures = await read(httpClient, { view: 'figures' });
    assert.deepEqual(figures.content.map((item) => item.type), ['text']);
    const found = JSON.parse(textOf(figures));
    assert.deepEqual(found.map((item) => [item.figure, item.px]), [['s0/p1', [30, 20]], ['s0/p2', [30, 20]]]);
    assert.match(found[1].caption, /읽을 시험 그림/);
    const id = found[1].figure;

    await t.test('HTTP 읽기에서 주소별 원본 PNG를 받고 문서나 첨부를 변경하지 않는다', async () => {
      assertPng(await read(httpClient, { view: 'figure', id }), second);
      assertPng(await read(httpClient, { view: 'figure', id: found[0].figure }), first);
      const missing = await read(httpClient, { view: 'figure', id: 's0/p0' });
      assert.equal(missing.isError, true);
      assert.match(textOf(missing), /NO_FIGURE/);
      assert.ok(missing.content.every((item) => item.type === 'text'));
      assert.equal(await snapshot(), before);
    });

    const { request } = await api(`${docRoute}/requests`, { method: 'POST', body: {
      kind: 'instruct', target: { scope: 'document', ref: 's0/p0' }, instruction: '시험 그림 확인', route: 'queue',
    } });
    const ownJob = { type: 'request', surface: 'v3', docId, requestId: request.rid, attempt: 1 };
    const stdio = new StdioClientTransport({
      command: process.execPath, args: [path.join(root, 'server', 'codex-mcp.js')], cwd: root, stderr: 'pipe',
      env: {
        HWPX_CODEX_JOB: JSON.stringify({ job: ownJob, session, url: `${srv.base}/mcp`, filesDir: srv.tmpDir }),
        HWPX_COWORK_TOKEN: srv.tokens.a, HWPX_COWORK_DEBUG_DIR: path.join(srv.tmpDir, 'codex-debug'),
      },
    });
    const codexClient = new Client({ name: 'codex-figure-read-test', version: '1' });
    stdio.stderr?.on('data', () => {});
    await codexClient.connect(stdio);
    try {
      const claimed = await call(codexClient, 'task', { request_id: request.rid });
      assert.ok(!claimed.isError, textOf(claimed));
      const claimedSnapshot = await snapshot();
      await t.test('Codex의 실제 stdio 브리지가 image 블록과 원본 바이트를 보존한다', async () => {
        assertPng(await read(codexClient, { view: 'figure', id }), second);
        assert.equal(await snapshot(), claimedSnapshot);
      });
      await t.test('기존 export_figure와 첨부 읽기 경로에서도 원본을 받는다', async () => {
        const exported = await call(codexClient, 'export_figure', { request_id: request.rid, expected_attempt: 1, figure: id });
        assert.ok(!exported.isError, textOf(exported));
        const { aid } = JSON.parse(textOf(exported));
        assert.ok(aid);
        assertPng(await read(codexClient, { view: 'attachment', id: aid }), second);
        assert.deepEqual(await api(`${docRoute}/attachments/${aid}`), second);
      });
    } finally { await codexClient.close(); }
  } finally {
    await http.terminateSession().catch(() => {});
    await httpClient.close();
  }
});
