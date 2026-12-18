// 2026-12-09 사용자 지시: 모든 AI 경로가 웹에서 찾은 파일을 요청 첨부로 받는다(save_result_file 의 url — ChatGPT Work 전용 제한 없음).
// 외부 네트워크 없이: 주소 검사·이름·종류 알아내기·저장(요청 결과 / 요청 없는 문서 첨부)·실행기 도구 범위(core)·HWP 첨부 읽기와 스타일 들여오기.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Store } from '../server/store.js';
import { Service } from '../server/service.js';
import { createMcpServer } from '../server/mcp.js';
import { createWorkFiles, sniffExt, fileNameFor } from '../server/work-files.js';
import { downloadWorkFile, webFileUrl, workDownloadUrl, dispositionName, addressVariants } from '../server/work-file-download.js';
import { API_TOOLS, CLI_REQUEST, RUNNER_EXCLUDED, isWriteTool } from '../server/tool-profiles.js';
import { fixture } from './helpers/server.mjs';
import { mergeAgentPermissions, WEB_PERMISSIONS } from '../scripts/setup-agent.mjs';

const HWP = fs.readFileSync(fixture('hwp_import_min.hwp'));
const HWPX = fs.readFileSync(fixture('tool_memo_tracked.hwpx'));
const json = (r) => { assert.ok(!r.isError, r.content?.[0]?.text); return JSON.parse(r.content.find((c) => c.type === 'text').text); };

function transport(responses, visits = []) {
  return (url, options, callback) => {
    visits.push({ url: String(url), options });
    const req = new EventEmitter();
    req.setTimeout = () => req; req.destroy = () => req;
    req.end = () => queueMicrotask(() => {
      const item = responses.shift();
      assert.ok(item, '예상한 다운로드 횟수를 넘지 않는다');
      if (item.error) return req.emit('error', item.error);   // 응답 전 연결 오류
      const response = Readable.from(item.chunks || []);
      response.statusCode = item.status || 200; response.headers = item.headers || {};
      callback(response);
    });
    return req;
  };
}

test('웹 파일 주소: 공개 http·https 는 받고, 내부·사설·계정 주소·다른 규약은 거절', () => {
  for (const ok of ['http://grad.example.ac.kr/form.hwp', 'https://www.example.org/a/b.pdf?x=1', 'https://cdn.example.com/file#frag']) assert.ok(webFileUrl(ok));
  assert.equal(webFileUrl('https://cdn.example.com/file#frag').hash, '');
  for (const bad of ['http://localhost/f', 'http://127.0.0.1/f', 'https://10.0.0.1/f', 'http://192.168.0.2/f', 'https://[::1]/f', 'https://u:p@example.com/f', 'file:///C:/x.hwp', 'ftp://example.com/f', 'sandbox:/mnt/data/f', 'nonsense']) {
    assert.throws(() => webFileUrl(bad), (e) => e.code === 'BAD_FILE_URL', bad);
  }
  // ChatGPT 파일 참조 주소의 검사(https 만)는 그대로
  assert.throws(() => workDownloadUrl('http://public.example/f'), (e) => e.code === 'BAD_FILE_URL');
});

test('웹 파일 받기: http 주소·클라이언트 이름·리디렉션 재검사·Content-Disposition 이름', async () => {
  const visits = [];
  const out = await downloadWorkFile('http://www.example.ac.kr/download.do?id=3', { web: true, request: transport([
    { status: 302, headers: { location: 'https://files.example.ac.kr/real' } },
    { chunks: [HWP], headers: { 'content-type': 'application/octet-stream', 'content-disposition': "attachment; filename*=UTF-8''%ED%95%99%EC%9C%84%EB%85%BC%EB%AC%B8%20%EC%96%91%EC%8B%9D.hwp" } },
  ], visits) });
  assert.deepEqual(out.bytes, HWP);
  assert.equal(out.name, '학위논문 양식.hwp');
  assert.equal(out.url, 'https://files.example.ac.kr/real');
  assert.equal(visits.length, 2);
  for (const v of visits) { assert.match(v.options.headers['User-Agent'], /hwpx-cowork/); assert.equal(typeof v.options.lookup, 'function'); assert.equal(v.options.headers.Authorization, undefined); }
  await assert.rejects(downloadWorkFile('https://www.example.org/f', { web: true, request: transport([{ status: 302, headers: { location: 'http://10.1.2.3/secret' } }]) }), (e) => e.code === 'BAD_FILE_URL');
  await assert.rejects(downloadWorkFile('https://www.example.org/f', { web: true, request: transport([{ status: 404 }]) }), (e) => e.code === 'FILE_DOWNLOAD_FAILED' && /404/.test(e.message));
  // Content-Disposition 꼴들(latin1 로 온 UTF-8 이름 포함)
  assert.equal(dispositionName('attachment; filename="report.pdf"'), 'report.pdf');
  assert.equal(dispositionName(`attachment; filename="${Buffer.from('서식.hwpx', 'utf8').toString('latin1')}"`), '서식.hwpx');
  assert.equal(dispositionName(''), null);
});

// 2026-12-09 사용자 보고: 글자 그대로(NFC) 한글 주소는 404, 자모를 나눈(NFD) 주소는 200(macOS 에서 올린 파일 이름) — 404 면 다른 꼴로 다시
const UNIV = 'https://gsds.example.ac.kr/wp-content/uploads/2021/11/학위논문-작성-요령-데이터사이언스대학원_202306.hwp';
test('웹 파일 받기: 한글 주소가 404 면 같은 글자의 다른 꼴(NFD·NFC·두 번 인코딩 풂)로 다시 받는다', async () => {
  const nfc = new URL(UNIV).href; const nfd = new URL(UNIV.normalize('NFD')).href;
  assert.notEqual(nfc, nfd);
  assert.deepEqual(addressVariants(new URL(nfc)), [nfd]);
  assert.deepEqual(addressVariants(new URL(nfd)), [nfc]);
  assert.deepEqual(addressVariants(new URL('https://x.example/a/b.pdf?q=1')), [], '한글 없는 주소는 다른 꼴이 없다');
  assert.deepEqual(addressVariants(new URL('https://x.example/%B0%A1.hwp')), [], 'UTF-8 이 아닌 바이트는 그대로');
  assert.deepEqual(addressVariants(new URL('https://x.example/f/%25EC%2596%2591.hwp')), ['https://x.example/f/%EC%96%91.hwp']);
  assert.deepEqual(addressVariants(new URL('https://x.example/down.do?name=' + encodeURIComponent('양식'.normalize('NFD')))), ['https://x.example/down.do?name=' + encodeURIComponent('양식')], '쿼리의 한글도');
  // NFC 404 → NFD 200
  const visits = [];
  const out = await downloadWorkFile(UNIV, { web: true, request: transport([{ status: 404 }, { chunks: [HWP], headers: { 'content-type': 'application/x-hwp' } }], visits) });
  assert.deepEqual(visits.map((v) => v.url), [nfc, nfd]);
  assert.deepEqual(out.bytes, HWP); assert.equal(out.url, nfd); assert.equal(out.fixedAddress, true);
  assert.equal(fileNameFor({ url: out.url, bytes: out.bytes }), '학위논문-작성-요령-데이터사이언스대학원_202306.hwp', '저장 이름은 NFC');
  // 리디렉션 뒤 주소의 404 도 그 주소의 다른 꼴로
  const v2 = [];
  const out2 = await downloadWorkFile('https://www.example.ac.kr/download.do?id=3', { web: true, request: transport([
    { status: 302, headers: { location: UNIV.normalize('NFD') } }, { status: 404 }, { chunks: [HWP] }], v2) });
  assert.deepEqual(v2.map((v) => v.url), ['https://www.example.ac.kr/download.do?id=3', nfd, nfc]); assert.equal(out2.url, nfc);
  // 다른 꼴도 모두 404 면 처음 오류 그대로(한 번씩만 묻는다), 한글 없는 주소의 404 는 다시 묻지 않는다
  const v3 = [];
  await assert.rejects(downloadWorkFile(UNIV, { web: true, request: transport([{ status: 404 }, { status: 404 }], v3) }), (e) => e.code === 'FILE_DOWNLOAD_FAILED' && /404/.test(e.message));
  assert.equal(v3.length, 2);
  const v4 = [];
  await assert.rejects(downloadWorkFile('https://x.example/a.pdf', { web: true, request: transport([{ status: 404 }], v4) }), (e) => /404/.test(e.message));
  assert.equal(v4.length, 1);
  // 404 가 아닌 실패(403 등)는 다른 꼴을 묻지 않는다
  const v5 = [];
  await assert.rejects(downloadWorkFile(UNIV, { web: true, request: transport([{ status: 403 }], v5) }), (e) => /403/.test(e.message));
  assert.equal(v5.length, 1);
});

test('웹 파일 받기: 응답 전 연결 오류는 한 번 다시 묻고, 안내는 원인대로(사설 주소 막음과 가른다)', async () => {
  const reset = () => Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
  // 첫 연결만 끊기면 다시 물어 받는다
  const v1 = [];
  const out = await downloadWorkFile(UNIV, { web: true, request: transport([{ error: reset() }, { chunks: [HWP] }], v1) });
  assert.equal(v1.length, 2); assert.deepEqual(out.bytes, HWP); assert.equal(v1[0].url, v1[1].url, '같은 주소로 다시');
  // 두 번 다 끊기면 연결 오류 코드를 알리고 '사설 주소' 안내는 하지 않는다(다시 묻기는 한 번만)
  const v2 = [];
  await assert.rejects(downloadWorkFile(UNIV, { web: true, request: transport([{ error: reset() }, { error: reset() }], v2) }),
    (e) => e.code === 'FILE_DOWNLOAD_FAILED' && /ECONNRESET/.test(e.message) && !/사설/.test(e.message));
  assert.equal(v2.length, 2);
  // 다시 물은 뒤의 404 도 다른 꼴 주소로 이어진다
  const v3 = [];
  const out3 = await downloadWorkFile(UNIV, { web: true, request: transport([{ error: reset() }, { status: 404 }, { chunks: [HWP] }], v3) });
  assert.equal(v3.length, 3); assert.equal(out3.fixedAddress, true);
  // 내부·사설 주소로 풀린 이름(publicLookup 막음)은 다시 묻지 않고 그 까닭을 알린다
  const v4 = [];
  await assert.rejects(downloadWorkFile(UNIV, { web: true, request: transport([{ error: Object.assign(new Error('Non-public webhook destination'), { reason: 'unsafe_destination' }) }], v4) }),
    (e) => e.code === 'FILE_DOWNLOAD_FAILED' && /사설/.test(e.message));
  assert.equal(v4.length, 1);
  // Work 파일 주소(web 아님)는 예전처럼 한 번만
  const v5 = [];
  await assert.rejects(downloadWorkFile('https://files.example.com/f?sig=1', { request: transport([{ error: reset() }], v5) }), (e) => e.code === 'FILE_DOWNLOAD_FAILED');
  assert.equal(v5.length, 1);
});

// [2026-12-11] 검증예시5 실측: 행정안전부 누리집 FileDown.do 는 파일 이름 머리글에 깨진 바이트(제어 문자)를 실어 엄격한 해석이 HPE_INVALID_HEADER_TOKEN,
//   다른 누리집은 인증서 사슬 오류였는데 글이 '잠시 뒤 다시'라 모델이 같은 파일을 세 번 불렀다
test('웹 파일 받기: 머리글 글자 오류는 너그러운 해석으로 한 번 더, 다시 불러도 같은 연결 오류는 다른 주소를 찾게', async () => {
  const badHeader = () => Object.assign(new Error('Parse Error: Invalid header value char'), { code: 'HPE_INVALID_HEADER_TOKEN' });
  const MOIS = 'https://www.mois.go.kr/cmm/fms/FileDown.do?atchFileId=FILE_1&fileSn=0';
  // 첫 받기만 머리글 오류면 너그러운 해석(insecureHTTPParser)으로 같은 주소를 다시 받는다 — 깨진 이름은 버리고 주소·내용에서 이름
  const v1 = [];
  const broken = 'attachment; filename="1. 2025D ¬\u009cH\u00040Å ¬ÅT íÉ\u0015T';
  const out = await downloadWorkFile(MOIS, { web: true, request: transport([{ error: badHeader() }, { chunks: [HWPX], headers: { 'content-type': 'application/x-msdownload', 'content-disposition': broken } }], v1) });
  assert.equal(v1.length, 2); assert.equal(v1[0].url, v1[1].url, '같은 주소로 다시');
  assert.equal(v1[0].options.insecureHTTPParser, undefined, '처음은 엄격한 해석');
  assert.equal(v1[1].options.insecureHTTPParser, true, '머리글 오류 뒤에만 너그러운 해석');
  assert.deepEqual(out.bytes, HWPX); assert.equal(out.name, null, '제어 문자가 든 이름은 버린다');
  assert.equal(fileNameFor({ header: out.name, url: out.url, mime: out.mime, bytes: out.bytes }), 'FileDown.hwpx');
  assert.equal(dispositionName(broken), null);
  // 너그러운 해석으로도 실패하면 한 번에 그치고(두 번만 묻는다) '다시 불러도 같다 — 다른 주소' 로 알린다
  const v2 = [];
  await assert.rejects(downloadWorkFile(MOIS, { web: true, request: transport([{ error: badHeader() }, { error: badHeader() }], v2) }),
    (e) => e.code === 'FILE_DOWNLOAD_FAILED' && /HPE_INVALID_HEADER_TOKEN — 사이트의 응답 머리글이 HTTP 규격에 맞지 않음/.test(e.message) && /다시 불러도 같다/.test(e.message) && /다른 주소/.test(e.message) && !/잠시 뒤/.test(e.message));
  assert.equal(v2.length, 2);
  // 인증서 오류는 잠깐 뒤 다시 묻지 않는다(한 번) — 글도 다른 주소를 찾게
  for (const code of ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'ENOTFOUND']) {
    const v3 = [];
    await assert.rejects(downloadWorkFile(UNIV, { web: true, request: transport([{ error: Object.assign(new Error(code), { code }) }], v3) }),
      (e) => e.code === 'FILE_DOWNLOAD_FAILED' && e.message.includes(code) && /다시 불러도 같다/.test(e.message) && !/잠시 뒤/.test(e.message), code);
    assert.equal(v3.length, 1, code);
  }
  // 잠깐 끊김(ECONNRESET 두 번)은 예전처럼 '잠시 뒤 다시'
  await assert.rejects(downloadWorkFile(UNIV, { web: true, request: transport([{ error: Object.assign(new Error('x'), { code: 'ECONNRESET' }) }, { error: Object.assign(new Error('x'), { code: 'ECONNRESET' }) }]) }),
    (e) => /잠시 뒤 다시/.test(e.message) && !/다시 불러도 같다/.test(e.message));
});

test('웹 파일 저장: 다른 꼴 주소로 받았으면 결과에 fetched_url 을 싣는다', async () => {
  const s = await setup();
  try {
    const nfd = new URL(UNIV.normalize('NFD')).href;
    const work = createWorkFiles({ config: { attachments: { maxBytes: 4194304, webFetch: true } }, service: s.service, download: async () => ({ bytes: HWP, mime: 'application/x-hwp', name: null, url: nfd, fixedAddress: true }) });
    const saved = await work.save({ doc_id: s.doc.id, url: UNIV }, s.user, null);
    assert.equal(saved.source_url, UNIV); assert.equal(saved.fetched_url, nfd);
    assert.equal(saved.name, '학위논문-작성-요령-데이터사이언스대학원_202306.hwp');
    const plain = createWorkFiles({ config: { attachments: { maxBytes: 4194304, webFetch: true } }, service: s.service, download: async (url) => ({ bytes: HWP, mime: '', name: null, url }) });
    assert.equal((await plain.save({ doc_id: s.doc.id, url: 'https://x.example/b.hwp' }, s.user, null)).fetched_url, undefined);
  } finally { s.close(); }
});

test('파일 종류·이름: 확장자 없는 주소는 바이트로 종류를 붙인다', () => {
  assert.equal(sniffExt(HWP), '.hwp');
  assert.equal(sniffExt(HWPX), '.hwpx');
  assert.equal(sniffExt(Buffer.from('%PDF-1.7 ...')), '.pdf');
  assert.equal(sniffExt(Buffer.from('plain text')), null);
  assert.equal(fileNameFor({ url: 'https://grad.example.ac.kr/files/%EC%96%91%EC%8B%9D.hwp', bytes: HWP }), '양식.hwp');
  assert.equal(fileNameFor({ url: 'https://www.example.ac.kr/board/download.do?id=3', bytes: HWP }), 'download.hwp');
  assert.equal(fileNameFor({ given: '한국대 양식', url: 'https://x.example/a', bytes: HWPX }), '한국대 양식.hwpx');
  assert.equal(fileNameFor({ header: 'paper.pdf', url: 'https://x.example/get', bytes: Buffer.from('%PDF') }), 'paper.pdf');
  assert.equal(fileNameFor({ url: 'https://x.example/', mime: 'application/pdf', bytes: Buffer.from('????') }), '웹파일.pdf');
});

test('실행기 도구 범위: 웹 파일 받기는 API·CLI 실행기에도 있다(ChatGPT 전용 제외 없음)', () => {
  assert.ok(API_TOOLS.includes('save_result_file') && CLI_REQUEST.includes('save_result_file'));
  assert.equal(RUNNER_EXCLUDED.save_result_file, undefined);
  assert.doesNotMatch(Object.values(RUNNER_EXCLUDED).join(' '), /ChatGPT/);
  assert.equal(isWriteTool('save_result_file'), true);
});

async function setup({ on = true } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx-web-file-'));
  const users = [{ name: '작성자', token: 'test-only-web-a', role: 'editor' }];
  // [2026-12-11] 서버 쪽 웹 받기는 관리자가 켠 서버에서만(config.attachments.webFetch — 기본 끔, 꺼진 서버는 아래 'WEB_FETCH_OFF' 시험). 실행기 쪽은 tests/runner_web_file.test.mjs
  const config = { users, publicUrl: 'https://files.example.test', attachments: { maxBytes: 4194304, maxPerDoc: 100, webFetch: on }, agents: { leaseMinutes: 15 }, allowAgentApply: true, experiments: { agencySkill: true } };
  const store = new Store(temp);
  const service = new Service({ store, config, hub: { broadcast() {} }, ai: { enabled: false } });
  const user = { ...users[0], agentSession: 'web-session' };
  const doc = await service.createDocument({ fileName: 'sample.hwpx', bytes: HWPX, user });
  const created = await service.createRequest(doc.id, { kind: 'instruct', instruction: '한국대학교 학위논문 양식 파일을 찾아 스타일을 적용해 줘', route: 'queue', target: { ref: 's0/p1' } }, user);
  const downloads = [];
  const work = createWorkFiles({ config, service, download: async (url, opts) => { downloads.push({ url, opts }); return { bytes: HWP, mime: 'application/octet-stream', name: null, url }; } });
  service.workFiles = work;
  return { service, users, user, doc, rid: created.request.rid, downloads,
    close: () => { const r = path.resolve(temp); assert.ok(path.basename(r).startsWith('hwpx-web-file-')); fs.rmSync(r, { recursive: true, force: true }); } };
}

async function connect(s, toolset) {
  const client = new Client({ name: 'codex', version: 'test' });
  const server = createMcpServer({ service: s.service, user: s.users[0], agentName: 'Codex', agentSession: 'web-session', toolset });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(b); await client.connect(a);
  return { client, close: async () => { await client.close(); await server.close(); } };
}

test('MCP(core — 실행기 범위): 웹 주소 → 요청 결과 첨부(HWP) → 첨부 읽기 → 스타일 들여오기', async () => {
  const s = await setup(); const c = await connect(s, 'core');
  try {
    const names = (await c.client.listTools()).tools.map((t) => t.name);
    assert.ok(names.includes('save_result_file'), names.join(','));
    const call = (name, args) => c.client.callTool({ name, arguments: args });
    json(await call('task', { doc_id: s.doc.id, request_id: s.rid }));
    const url = 'https://graduate.example.ac.kr/board/download.do?fileId=77';
    const saved = json(await call('save_result_file', { doc_id: s.doc.id, request_id: s.rid, expected_attempt: 1, url }));
    assert.match(saved.name, /\.hwp$/);
    assert.equal(saved.source_url, url);
    assert.match(saved.use, /attachment_id/);
    assert.deepEqual(saved.usedBy, [s.rid]);
    assert.equal(s.downloads.length, 1); assert.equal(s.downloads[0].opts.web, true);
    // 같은 주소를 다시 부르면 받지 않고 처음 첨부
    const again = json(await call('save_result_file', { doc_id: s.doc.id, request_id: s.rid, expected_attempt: 1, url }));
    assert.equal(again.aid, saved.aid); assert.equal(again.duplicate, true); assert.equal(s.downloads.length, 1);
    // HWP 첨부의 글을 읽는다(전에는 .hwp 글 뽑기가 없었다)
    const read = await call('read', { doc_id: s.doc.id, view: 'attachment', id: saved.aid });
    assert.ok(!read.isError, read.content?.[0]?.text);
    // HWP 첨부에서 스타일 들여오기(전에는 'HWPX 문서가 아닙니다'로 거절)
    const dry = json(await call('edit', { doc_id: s.doc.id, request_id: s.rid, expected_attempt: 1, dry_run: true, ops: [{ op: 'styles', import: { attachment_id: saved.aid } }] }));
    assert.ok(!dry.failed?.length, JSON.stringify(dry).slice(0, 600));
    assert.doesNotMatch(JSON.stringify(dry), /HWPX 문서가 아닙니다/);
    // url·file 둘 다 / 둘 다 없음은 거절
    for (const args of [{ url, file: { download_url: url, file_id: 'f1' } }, {}]) {
      const bad = await call('save_result_file', { doc_id: s.doc.id, request_id: s.rid, expected_attempt: 1, ...args });
      assert.ok(bad.isError && /BAD_ARGS/.test(bad.content[0].text), bad.content?.[0]?.text);
    }
  } finally { await c.close(); s.close(); }
});

test('MCP(all — 맡은 요청 없이 직접 시킨 일): 웹 주소 → 문서 첨부', async () => {
  const s = await setup(); const c = await connect(s, 'all');
  try {
    const saved = json(await c.client.callTool({ name: 'save_result_file', arguments: { doc_id: s.doc.id, url: 'https://papers.example.org/career-development-2026.pdf', file_name: '경력개발 논문' } }));
    assert.match(saved.name, /^경력개발 논문\.hwp$/);   // 가짜 다운로드는 HWP 바이트 — 이름의 종류는 바이트로
    assert.deepEqual(saved.usedBy, []);
    assert.ok((await s.service.listAttachments(s.doc.id)).some((a) => a.aid === saved.aid));
    const missing = await c.client.callTool({ name: 'save_result_file', arguments: { doc_id: 'nope-doc', url: 'https://papers.example.org/x.pdf' } });
    assert.ok(missing.isError);
  } finally { await c.close(); s.close(); }
});

test('공동 서버 기본(웹 받기 끔): save_result_file {url} 은 받지 않고 실행기로 안내', async () => {
  const s = await setup({ on: false }); const c = await connect(s, 'core');
  try {
    const r = await c.client.callTool({ name: 'save_result_file', arguments: { doc_id: s.doc.id, request_id: s.rid, expected_attempt: 1, url: 'https://graduate.example.ac.kr/form.hwp' } });
    assert.ok(r.isError); assert.match(r.content[0].text, /WEB_FETCH_OFF/);
    assert.equal(s.downloads.length, 0, '웹 주소에 닿지 않는다');
    assert.equal((await s.service.listAttachments(s.doc.id)).length, 0);
  } finally { await c.close(); s.close(); }
});

test('이미 설치한 Claude Code 작업 공간: 예전 본보기가 막아 둔 웹 도구를 연다(다른 deny·allow 는 보존)', () => {
  const settings = { permissions: {
    allow: ['mcp__hwpx__task', 'mcp__hwpx__edit', 'Read(/work/**)'],
    deny: ['mcp__hwpx__apply_proposal', 'WebFetch', 'WebSearch', 'mcp__hwpx__get_attachment_file', 'mcp__hwpx__save_result_file', 'Edit(/CLAUDE.md)'],
  } };
  assert.equal(mergeAgentPermissions(settings), true);
  assert.deepEqual(settings.permissions.deny, ['mcp__hwpx__apply_proposal', 'Edit(/CLAUDE.md)']);
  for (const p of WEB_PERMISSIONS) assert.ok(settings.permissions.allow.includes(p), p);
  assert.equal(mergeAgentPermissions(settings), false, '두 번째는 바꿀 것이 없다');
  // hwpx 작업 공간이 아닌 설정은 건드리지 않는다
  const other = { permissions: { allow: ['Bash(ls)'], deny: ['WebFetch'] } };
  assert.equal(mergeAgentPermissions(other), false);
  assert.deepEqual(other.permissions.deny, ['WebFetch']);
});

// [2026-12-11] 받기 한 번 동안만 쓰는 쿠키(사용자 결정) — 공공기관 사이트의 '쿠키 받고 같은 주소로 다시'(307 + Set-Cookie) 봇 확인
test('웹 파일 받기: 쿠키는 그 받기 한 번 동안만, 준 호스트에만 다시 싣는다', async () => {
  const MOLIT = 'https://www.molit.go.kr/upload/portal/DextUpload/202611/x.hwpx';
  // ① 같은 주소로 되돌리며 쿠키를 주면 두 번째 요청에 그 쿠키를 싣고 받는다(12-10 운영 실행 6번 실패한 꼴)
  const v1 = [];
  const out = await downloadWorkFile(MOLIT, { web: true, request: transport([
    { status: 307, headers: { location: MOLIT, 'set-cookie': ['TMOSHCooKie=abc123; Path=/; HttpOnly'] } },
    { chunks: [HWPX], headers: { 'content-type': 'application/octet-stream', 'set-cookie': ['SCOUTER=z1; Path=/'] } },
  ], v1) });
  assert.deepEqual(out.bytes, HWPX);
  assert.equal(v1.length, 2);
  assert.equal(v1[0].options.headers.Cookie, undefined, '첫 요청은 쿠키 없이');
  assert.equal(v1[1].options.headers.Cookie, 'TMOSHCooKie=abc123');
  // ② 다음 받기는 빈 그릇에서 — 앞 받기의 쿠키를 싣지 않는다(저장·공유 없음)
  const v2 = [];
  await downloadWorkFile(MOLIT, { web: true, request: transport([{ chunks: [HWPX] }], v2) });
  assert.equal(v2[0].options.headers.Cookie, undefined);
  // ③ 다른 호스트로 되돌리면 앞 호스트의 쿠키는 싣지 않는다(Domain 속성으로도 넓히지 않는다)
  const v3 = [];
  await downloadWorkFile('https://www.example.org/f', { web: true, request: transport([
    { status: 302, headers: { location: 'https://cdn.example.org/f', 'set-cookie': ['sid=1; Domain=example.org; Path=/'] } },
    { status: 302, headers: { location: 'https://www.example.org/g' } },
    { chunks: [HWPX] },
  ], v3) });
  assert.equal(v3[1].options.headers.Cookie, undefined, '다른 호스트에는 싣지 않는다');
  assert.equal(v3[2].options.headers.Cookie, 'sid=1', '준 호스트로 돌아오면 싣는다');
  // ④ Secure 쿠키는 http 로 가는 요청에 싣지 않고, Max-Age=0 은 지운다
  const v4 = [];
  await downloadWorkFile('https://files.example.net/a', { web: true, request: transport([
    { status: 302, headers: { location: 'https://files.example.net/b', 'set-cookie': ['s=1; Secure', 'p=2', 'gone=3'] } },
    { status: 302, headers: { location: 'http://files.example.net/c', 'set-cookie': ['gone=; Max-Age=0'] } },
    { chunks: [HWPX] },
  ], v4) });
  assert.equal(v4[1].options.headers.Cookie, 's=1; p=2; gone=3');
  assert.equal(v4[2].options.headers.Cookie, 'p=2');
  // ⑤ 쿠키를 받아도 계속 되돌리면 한도에서 멈추고 그 사실대로 알린다
  const loop = Array.from({ length: 6 }, (_, i) => ({ status: 307, headers: { location: MOLIT, 'set-cookie': [`n${i}=1`] } }));
  await assert.rejects(downloadWorkFile(MOLIT, { web: true, request: transport(loop) }),
    (e) => e.code === 'FILE_DOWNLOAD_FAILED' && /6번 되돌려 보내 멈췄습니다/.test(e.message));
  // ⑥ ChatGPT 파일 참조(Work) 받기는 쿠키를 쓰지 않는다(예전 그대로)
  const v6 = [];
  await downloadWorkFile('https://files.example.com/f?sig=1', { request: transport([
    { status: 302, headers: { location: 'https://files.example.com/g?sig=1', 'set-cookie': ['w=1'] } },
    { chunks: [HWPX] },
  ], v6) });
  assert.equal(v6[1].options.headers.Cookie, undefined);
});
