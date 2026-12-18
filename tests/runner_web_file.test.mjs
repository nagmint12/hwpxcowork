// [hwpx-cowork] 2026-12-11 사용자 지시: 공동 서버는 AI 를 대신해 웹에 접속하지도, 압축을 풀지도 않는다.
//   웹 파일은 실행기가 제 PC 에서 받아 올릴 수 있는 종류만 올리고(server/runner-web-file.js), 압축은 작업 폴더(in/web/)에 받아 두어
//   Codex 가 풀어 필요한 파일만 upload_result_file 로 올린다. 서버는 압축·허용하지 않는 종류를 415 로 거절한다(server/file-types.js).
//   시험: 모듈(가짜 받기) · 실행기 다리(server/bridge.js — 임시 서버, 가짜 받기) · 개인 API 실행기(server/worker.js — 가짜 fetch) · 사람 첨부 REST.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { saveWebFileOnRunner, isArchiveFile, localName } from '../server/runner-web-file.js';
import { attachRefusal, attachableName, archiveName } from '../server/file-types.js';
import { createBridge } from '../server/bridge.js';
import { createApiWorker } from '../server/worker.js';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';

const HWP = fs.readFileSync(fixture('hwp_import_min.hwp'));
const HWPX = fs.readFileSync(fixture('tool_memo_tracked.hwpx'));
// 문서 꼴이 아닌 zip(안에 글 하나 — 저장 방식): 이름 a.txt, 내용 'hi'
const ZIP = (() => {
  const name = Buffer.from('a.txt'), data = Buffer.from('hi');
  const crc = 0xd8932aac;   // crc32('hi')
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14); local.writeUInt32LE(2, 18); local.writeUInt32LE(2, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt32LE(crc, 16); central.writeUInt32LE(2, 20); central.writeUInt32LE(2, 24); central.writeUInt16LE(name.length, 28);
  const body = Buffer.concat([local, name, data]);
  const cd = Buffer.concat([central, name]);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(body.length, 16);
  return Buffer.concat([body, cd, end]);
})();
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(200, 1)]);
const PAGE = Buffer.from('<!doctype html><html><head><title>서식 자료실</title></head><body><a href="/files/form.hwp">학위논문 양식.hwp</a></body></html>');

/** 주소 끝으로 바이트를 고르는 가짜 받기(받은 주소를 적는다) */
function fakeDownload(calls = []) {
  return async (url, opts) => {
    calls.push({ url, opts });
    const u = new URL(url);
    if (u.pathname.endsWith('.hwp')) return { bytes: HWP, mime: 'application/octet-stream', name: null, url };
    if (u.pathname.endsWith('.zip')) return { bytes: ZIP, mime: 'application/zip', name: null, url };
    if (u.pathname.endsWith('.exe')) return { bytes: EXE, mime: 'application/octet-stream', name: null, url };
    if (u.pathname.endsWith('/board')) return { bytes: PAGE, mime: 'text/html', charset: 'utf-8', name: null, url };
    if (u.pathname.endsWith('/nfd')) return { bytes: HWP, mime: 'application/x-hwp', name: null, url: `${url}-fixed`, fixedAddress: true };
    throw Object.assign(new Error('없음'), { code: 'FILE_DOWNLOAD_FAILED' });
  };
}

test('파일 종류: 문서·글·PDF·그림·skill 만 — 압축·실행 파일·매크로 꼴·확장자 없음은 거절', () => {
  for (const n of ['a.hwp', 'b.HWPX', 'c.docx', 'd.doc', 'e.pptx', 'f.ppt', 'g.xlsx', 'h.xls', 'i.csv', 'j.md', 'k.txt', 'l.pdf', 'm.png', 'n.jpeg', 'o.svg', 'p.skill', 'q.html', 'r.json', 's.tsv']) assert.ok(attachableName(n), n);
  for (const n of ['a.zip', 'b.tar.gz', 'c.tgz', 'd.7z', 'e.rar', 'f.exe', 'g.xlsm', 'h.js', 'i.py', 'j.bat', '확장자없음', '']) assert.ok(attachRefusal(n), n);
  assert.ok(archiveName('x.ZIP') && archiveName('y.alz') && !archiveName('z.hwpx'));
  assert.match(attachRefusal('자료.zip'), /압축 파일\(\.zip\)은 첨부로 올리지 않습니다 — 내 PC 에서 풀어/);
  assert.equal(isArchiveFile('자료.bin', ZIP), true, '이름이 달라도 바이트가 zip 이면 압축');
  assert.equal(isArchiveFile('양식.hwpx', HWPX), false, 'HWPX 는 zip 꼴이지만 문서');
  assert.equal(localName('../..\\x:y?.zip'), '_.._x_y_.zip');
});

test('실행기 쪽 받기(모듈): 문서는 올리고, 압축은 작업 폴더에 받아 두고, 허용하지 않는 종류·웹 페이지는 올리지 않는다', async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-runner-web-'));
  try {
    const calls = [], ups = [];
    const upload = async (name, bytes) => { ups.push({ name, size: bytes.length }); return { aid: `a${ups.length}`, name }; };
    const opts = { upload, filesDir: work, sub: 'doc1', download: fakeDownload(calls) };
    const doc = await saveWebFileOnRunner({ url: 'https://www.example.go.kr/files/form.hwp' }, opts);
    assert.deepEqual([doc.aid, doc.name, doc.source_url], ['a1', 'form.hwp', 'https://www.example.go.kr/files/form.hwp']);
    assert.match(doc.use, /attachment_id/);
    assert.equal(calls[0].opts.web, true, '웹 주소 규칙(공개 주소만·리디렉션 재검사·쿠키)으로 받는다');
    // 압축: 올리지 않고 in/web/<문서>/ 에 둔다
    const arc = await saveWebFileOnRunner({ url: 'https://data.example.org/files/bundle.zip' }, opts);
    assert.equal(arc.saved, false); assert.equal(arc.archive, true);
    assert.equal(arc.path, path.join(work, 'in', 'web', 'doc1', 'bundle.zip'));
    assert.equal(Buffer.compare(fs.readFileSync(arc.path), ZIP), 0);
    assert.match(arc.note, /풀어서 필요한 파일.*upload_result_file 로 올린다/);
    assert.equal(ups.length, 1, '압축은 올리지 않았다');
    // 작업 폴더가 없는 실행기(API)는 압축을 받지 않는다
    await assert.rejects(saveWebFileOnRunner({ url: 'https://data.example.org/files/bundle.zip' }, { ...opts, filesDir: null }), (e) => e.code === 'ARCHIVE_NOT_UPLOADED');
    // 허용하지 않는 종류
    await assert.rejects(saveWebFileOnRunner({ url: 'https://dl.example.com/setup.exe' }, opts), (e) => e.code === 'BAD_FILE_TYPE');
    // 이름은 바이트가 정한다: HWP 바이트에 .exe 이름을 줘도 .hwp 로(server/file-names.js fileNameFor)
    assert.equal((await saveWebFileOnRunner({ url: 'https://www.example.go.kr/files/form.hwp', file_name: '양식.exe' }, opts)).name, '양식.hwp');
    // 웹 페이지면 저장하지 않고 첨부 링크 후보
    const page = await saveWebFileOnRunner({ url: 'https://www.example.ac.kr/board' }, opts);
    assert.equal(page.saved, false); assert.ok(page.links.some((l) => /form\.hwp$/.test(l.url)), JSON.stringify(page.links));
    // 다른 꼴 주소로 받았으면 fetched_url
    const nfd = await saveWebFileOnRunner({ url: 'https://www.example.go.kr/nfd' }, opts);
    assert.equal(nfd.fetched_url, 'https://www.example.go.kr/nfd-fixed');
    assert.equal(ups.length, 3);
    await assert.rejects(saveWebFileOnRunner({}, opts), (e) => e.code === 'BAD_ARGS');
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
});

test('실행기 쪽 받기(모듈, 실제 받기 함수): 이 PC 의 내부·사설 주소는 받지 않는다', async () => {
  const ups = [];
  for (const url of ['http://127.0.0.1:9/x.hwp', 'http://192.168.0.10/x.hwp', 'http://localhost:9/x.hwp', 'file:///C:/x.hwp']) {
    await assert.rejects(saveWebFileOnRunner({ url }, { upload: async (n) => { ups.push(n); return {}; } }), (e) => /BAD_FILE_URL|FILE_DOWNLOAD|unsafe|내부|사설/.test(`${e.code} ${e.message}`), url);
  }
  assert.equal(ups.length, 0);
});

const json = (r) => { assert.ok(!r.isError, r.content?.[0]?.text); return JSON.parse(r.content[0].text); };

test('실행기 다리(Codex·Claude Code·Gemini): save_result_file {url} 은 이 PC 에서 받아 REST 로 올리고, 압축은 작업 폴더에 — 서버는 웹에 닿지 않는다', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-bridge-web-'));
  let bridge, client;
  try {
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const A = srv.api('a'); const D = `/api/docs/${doc.id}`;
    const req = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '학위논문 양식을 받아 스타일을 맞춰 줘', route: 'queue', target: { ref: 's0/p1' } } })).request;
    const calls = [];
    bridge = await createBridge({ url: `${srv.base}/mcp`, token: srv.tokens.a, log: () => {}, filesDir: work, webDownload: fakeDownload(calls) });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await bridge.start(serverT);
    client = new Client({ name: 'codex-mcp-client', version: 'test' });
    await client.connect(clientT);
    const call = (name, args) => client.callTool({ name, arguments: args });
    json(await call('task', { doc_id: doc.id, request_id: req.rid }));
    // 문서 파일 → 그 요청의 결과 첨부
    const saved = json(await call('save_result_file', { doc_id: doc.id, request_id: req.rid, expected_attempt: 1, url: 'https://graduate.example.ac.kr/files/form.hwp' }));
    assert.match(saved.name, /\.hwp$/); assert.deepEqual(saved.usedBy, [req.rid]); assert.equal(saved.source_url, 'https://graduate.example.ac.kr/files/form.hwp');
    assert.equal(calls.length, 1);
    const read = await call('read', { doc_id: doc.id, view: 'attachment', id: saved.aid });
    assert.ok(!read.isError, read.content?.[0]?.text);
    // 압축 → 작업 폴더(in/web/<문서>/), 서버 첨부는 늘지 않는다
    const arc = json(await call('save_result_file', { doc_id: doc.id, request_id: req.rid, expected_attempt: 1, url: 'https://graduate.example.ac.kr/files/forms.zip' }));
    assert.equal(arc.archive, true); assert.equal(arc.saved, false);
    assert.equal(path.dirname(arc.path), path.join(fs.realpathSync(work), 'in', 'web', doc.id));
    assert.ok(fs.existsSync(arc.path));
    assert.equal((await A(`${D}/attachments`)).length, 1);
    // Codex 가 풀어 필요한 파일만 올린다(풀기는 Codex 의 명령 — 여기서는 푼 결과를 흉내): 문서는 올라가고, 압축은 다리에서 거절
    fs.writeFileSync(path.join(work, 'out', '양식.hwpx'), HWPX);
    const up = json(await call('upload_result_file', { doc_id: doc.id, request_id: req.rid, path: 'out/양식.hwpx', expected_attempt: 1 }));
    assert.equal(up.name, '양식.hwpx');
    fs.copyFileSync(arc.path, path.join(work, 'out', 'forms.zip'));
    const bad = await call('upload_result_file', { doc_id: doc.id, request_id: req.rid, path: 'out/forms.zip', expected_attempt: 1 });
    assert.ok(bad.isError); assert.match(bad.content[0].text, /BAD_FILE_TYPE/);
    // 허용하지 않는 종류의 웹 파일은 올리지 않는다
    const exe = await call('save_result_file', { doc_id: doc.id, request_id: req.rid, expected_attempt: 1, url: 'https://dl.example.com/setup.exe' });
    assert.ok(exe.isError); assert.match(exe.content[0].text, /BAD_FILE_TYPE/);
    // 맡은 요청 없이(직접 시킨 일) → 문서 첨부
    const direct = json(await call('save_result_file', { doc_id: doc.id, url: 'https://papers.example.org/files/paper.hwp', file_name: '참고 논문' }));
    assert.match(direct.name, /^참고 논문\.hwp$/); assert.deepEqual(direct.usedBy, []);
    assert.equal((await A(`${D}/attachments`)).length, 3);
    // 웹 페이지면 링크 후보(저장 없음)
    const page = json(await call('save_result_file', { doc_id: doc.id, request_id: req.rid, expected_attempt: 1, url: 'https://graduate.example.ac.kr/board' }));
    assert.equal(page.saved, false); assert.ok(page.links.length >= 1);
    assert.equal((await A(`${D}/attachments`)).length, 3);
  } finally {
    await client?.close().catch(() => {}); await bridge?.stop().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true }); await srv.stop();
  }
});

test('공동 서버: 사람 첨부 REST 도 압축·허용하지 않는 종류는 415, 허용 종류는 그대로', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  try {
    const doc = await uploadDoc(srv.base, srv.tokens.a, fixture('tool_memo_tracked.hwpx'));
    const post = (name, bytes) => fetch(`${srv.base}/api/docs/${doc.id}/attachments`, { method: 'POST', body: bytes, headers: { Authorization: `Bearer ${srv.tokens.a}`, 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name) } });
    for (const [name, bytes] of [['자료.zip', ZIP], ['setup.exe', EXE], ['양식.hwpx.7z', ZIP]]) {
      const r = await post(name, bytes);
      assert.equal(r.status, 415, name);
      const body = await r.json();
      assert.equal(body.error, 'BAD_FILE_TYPE'); assert.match(body.message, /올리지 않습니다|올릴 수 있는 종류/);
    }
    const ok = await post('양식.hwp', HWP);
    assert.equal(ok.status, 200);
    // 다리 없이 서버 MCP 에 바로 붙은 연결(ChatGPT 등)의 url 거절(WEB_FETCH_OFF)은 tests/web_file_save·archive_attachments 시험
  } finally { await srv.stop(); }
});

test('개인 API 실행기: save_result_file {url} 은 이 PC 에서 받아 그 요청의 결과 파일 REST 로 — 압축은 올리지 않는다', async () => {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push({ url: String(url), init });
    return new Response(JSON.stringify({ aid: 'a7', name: decodeURIComponent(init.headers['X-File-Name']), usedBy: [3] }), { status: 201, headers: { 'Content-Type': 'application/json' } });
  };
  const worker = createApiWorker({ url: 'https://cowork.example.test/mcp', token: 'test-only-token', ai: { runV2: async () => ({}) }, agent: '개인 API AI', fetchImpl, webDownload: fakeDownload(), log: () => {} });
  assert.equal(worker.webFileCall('docs', 'read', { doc_id: 'd1' }), null, '다른 도구는 서버로');
  assert.equal(worker.webFileCall('docs', 'save_result_file', { doc_id: 'd1', request_id: 3, file: { download_url: 'https://x', file_id: 'f' } }), null, 'file 참조는 서버로');
  const r = await worker.webFileCall('docs', 'save_result_file', { doc_id: 'd1', request_id: 3, expected_attempt: 2, url: 'https://graduate.example.ac.kr/files/form.hwp' });
  const out = json(r);
  assert.equal(out.aid, 'a7'); assert.equal(out.source_url, 'https://graduate.example.ac.kr/files/form.hwp');
  assert.equal(sent.length, 1);
  const u = new URL(sent[0].url);
  assert.equal(u.pathname, '/api/docs/d1/requests/3/files');
  assert.equal(u.searchParams.get('attempt'), '2'); assert.equal(u.searchParams.get('agent'), '개인 API AI');
  assert.equal(sent[0].init.headers.Authorization, 'Bearer test-only-token');
  assert.ok(sent[0].init.headers['X-Hwpx-Agent-Session']);
  const office = await worker.webFileCall('office', 'save_result_file', { doc_id: 'o1', request_id: 4, url: 'https://graduate.example.ac.kr/files/form.hwp' });
  assert.ok(!office.isError); assert.equal(new URL(sent[1].url).pathname, '/api/office/o1/requests/4/files');
  const arc = await worker.webFileCall('docs', 'save_result_file', { doc_id: 'd1', request_id: 3, url: 'https://data.example.org/files/bundle.zip' });
  assert.ok(arc.isError); assert.match(arc.content[0].text, /ARCHIVE_NOT_UPLOADED/);
  assert.equal(sent.length, 2, '압축은 올리지 않았다');
});
