// node --test tests/mcp_size_admin.test.mjs — AI 에 보내는 응답 크기와 관리자 설정:
// v3 task 는 서식 번호 없이(서식은 read view='format' 으로 문단별 번호 + 관련 header 만), 응답 한도(관리자 설정 → 바로 적용, 넘치면 줄이거나 나눠 부르라고 거절),
// 사용자 관리(추가·역할·새 토큰·삭제, 마지막 관리자·자기 계정 보호, 설정 파일 저장).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startServer, uploadDoc, fixture } from './helpers/server.mjs';
import { connectV3 } from './helpers/mcp3.mjs';

const here = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const SAMPLE = path.join(here, 'samples', '2025년_전체종합보고서.hwpx');   // 표·서식이 많은 실제 보고서
const hasSample = fs.existsSync(SAMPLE);
test('AI 응답 기본 한도는 10만 자이며 저장한 한도가 우선한다', { timeout: 30000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  try {
    const A = srv.api('admin');
    const defaults = await A('/api/admin/limits');
    assert.equal(defaults.defaults.mcpResponseChars, 100_000);
    assert.equal(defaults.limits.mcpResponseChars, 100_000);
    assert.equal(defaults.saved.mcpResponseChars, null);

    await A('/api/admin/limits', { method: 'PATCH', body: { limits: { mcpResponseChars: 40_000 }, revision: defaults.revision } });
    await srv.restart({ ai: 'off' });
    const saved = await A('/api/admin/limits');
    assert.equal(saved.defaults.mcpResponseChars, 100_000);
    assert.equal(saved.saved.mcpResponseChars, 40_000);
    assert.equal(saved.limits.mcpResponseChars, 40_000);
  } finally { await srv.stop(); }
});

// 2026-12-03 MCP 는 v3 하나: 예전 get_request(문맥에 서식 번호·관련 header)·get_formatting(전체·part·ids·nextFrom)·read_document 대신
// task(요청 내용 — 서식 번호 없음, 서식이 필요한 요청이면 read(view='format') 길만)·read(view='format', at=문단들 — 번호 + 관련 header 만)·read(view='text')
test('v3 task·read(format): 서식은 물을 때만 번호 + 관련 header, 응답 한도를 관리자가 바꾸면 바로 줄인다', { skip: !hasSample && '2025 표본 없음', timeout: 120000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  let m;
  try {
    const doc = await uploadDoc(srv.base, srv.tokens.admin, SAMPLE);
    const A = srv.api('admin'); const D = `/api/docs/${doc.id}`;
    const table = (await A(`${D}/tables`))[0];
    const cell = table.cells.find((c) => c.refs?.length && c.text)?.refs[0];
    const req = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '이 칸의 서식을 다른 표와 맞춰줘', route: 'queue', target: { ref: cell } } })).request;
    m = await connectV3(srv, 'admin', { agent: 'SizeTest', session: 'sizeA' });
    const briefSize = (b) => JSON.stringify(b).length + (b.$context || '').length;
    // 기본(10만 자): 요청 내용에 서식 번호·header 가 없고, 서식 요청이면 read(view='format') 로 그 문단만 보라고 한다
    const full = await m.task(doc.id, req.rid);
    assert.ok(briefSize(full) <= 100_000, `${briefSize(full)}자`);
    assert.ok(!/charPrId|paraPrId|formattingHeader|formattingCatalog/.test(JSON.stringify(full) + full.$context), '요청 내용에 서식 번호를 싣지 않는다');
    assert.ok(Number.isInteger(full.target.cell?.row) && Number.isInteger(full.target.cell?.col) && full.target.cell.table, JSON.stringify(full.target));
    assert.match(full.todo, /read\(view='format', at=/);
    // 서식이 필요 없는 요청(서식 낱말 없음): 서식 안내 없이
    const plainReq = (await A(`${D}/requests`, { method: 'POST', body: { kind: 'instruct', instruction: '시각화해줘', route: 'queue', target: { ref: cell } } })).request;
    const plain = await m.task(doc.id, plainReq.rid);
    assert.doesNotMatch(plain.todo, /view='format'/);
    // 문단 서식: 번호 + 관련 header 만(쓰인 번호는 모두 header 에, 전체 목록보다 작다)
    const para = await m.read(doc.id, { view: 'format', at: cell });
    assert.equal(para.paragraphs[0].ref, cell);
    const used = new Set(para.paragraphs.flatMap((p) => (p.runs || []).map((r) => r.charPrId)));
    assert.ok(used.size && new Set(para.header.charPr.map((c) => c.id)).isSupersetOf(used), '쓰인 글자모양 번호는 모두 header 에 있다');
    const catalog = (await A(`${D}/formatting`)).catalog;
    const totalCharPr = catalog.charProperties.length;
    assert.ok(para.header.charPr.length < totalCharPr, `${para.header.charPr.length} < ${totalCharPr}`);
    const wide = await m.read(doc.id, { view: 'format', at: 's0/p0..p40' });
    assert.ok(wide.paragraphs.length > 20 && JSON.stringify(wide, null, 1).length <= 100_000);
    // 관리자가 한도를 5천 자로 → 다음 호출부터 줄인다
    const L = await A('/api/admin/limits');
    assert.deepEqual([L.limits.mcpResponseChars, L.defaults.mcpResponseChars], [100_000, 100_000]); assert.ok(L.guide.client);
    const bad = await A.res('/api/admin/limits', { method: 'PATCH', body: { limits: { mcpResponseChars: 4000 }, revision: L.revision } });
    assert.deepEqual([bad.status, bad.data.error], [400, 'INVALID_LIMITS']);
    const saved = await A('/api/admin/limits', { method: 'PATCH', body: { limits: { mcpResponseChars: 5000 }, revision: L.revision } });
    assert.equal(saved.limits.mcpResponseChars, 5000);
    assert.equal(JSON.parse(fs.readFileSync(srv.configPath, 'utf8')).limits.mcpResponseChars, 5000, '설정 파일에도 저장');
    const stale = await A.res('/api/admin/limits', { method: 'PATCH', body: { limits: { mcpResponseChars: 6000 }, revision: L.revision } });
    assert.deepEqual([stale.status, stale.data.error], [409, 'CONFIG_CHANGED']);
    // 넓은 서식 읽기는 한도를 넘으면 들어가는 만큼 + 나머지 주소 refsRest(2026-12-13 — 예전: TOO_LARGE 거절), 한 문단은 그대로
    { const part = await m.read(doc.id, { view: 'format', at: 's0/p0..p40' });
      assert.ok(part.paragraphs.length >= 1 && part.refsRest?.length >= 1, JSON.stringify(part).slice(0, 300));
      assert.equal(part.paragraphs.length + part.refsRest.length, 41); assert.match(part.howTo, /응답 한도\(5000자\)/); }
    assert.deepEqual((await m.read(doc.id, { view: 'format', at: cell })).paragraphs, para.paragraphs);
    // 본문 읽기는 한도 안의 쪽 + 이어 읽기
    const read = await m.read(doc.id, { view: 'text' });
    assert.ok(read.length <= 5000, `read ${read.length}자`);
    assert.match(read, /cursor='/);
    // 요청 내용도 줄인 한도 안(대상은 남긴다)
    const small = await m.task(doc.id, req.rid);
    assert.ok(briefSize(small) <= 5000, `task ${briefSize(small)}자`);
    assert.ok(small.$context.includes(String(table.cells.find((c) => c.refs?.[0] === cell).text).slice(0, 10)), '대상 칸 글은 남긴다');
  } finally { await m?.close(); await srv.stop(); }
});

test('관리자 사용자 관리: 추가(토큰 한 번)·역할·새 토큰·삭제가 바로 적용, 마지막 관리자·자기 계정 보호, 관리자만', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  try {
    const A = srv.api('admin');
    const me = async (token) => (await fetch(`${srv.base}/api/me`, { headers: { Authorization: `Bearer ${token}` } })).status;
    const list = await A('/api/admin/users');
    assert.deepEqual(list.users.map((u) => [u.name, u.role, u.me]), [['관리자', 'admin', true], ['홍길동', 'editor', false], ['김검토', 'editor', false]]);
    assert.ok(list.users.every((u) => /^….{4}$/.test(u.tokenHint)) && !JSON.stringify(list).includes(srv.tokens.a), '목록에 토큰 전체를 싣지 않는다');
    assert.equal((await srv.api('a').res('/api/admin/users')).status, 403);
    // 추가 → 토큰으로 바로 접속
    const add = await A('/api/admin/users', { method: 'POST', body: { user: { name: ' 새 사용자 ', role: 'viewer' }, revision: list.revision } });
    assert.deepEqual([add.created.name, add.created.role], ['새 사용자', 'viewer']);
    assert.equal(await me(add.created.token), 200);
    assert.equal((await A.res('/api/admin/users', { method: 'POST', body: { user: { name: '새 사용자' }, revision: add.revision } })).data.error, 'NAME_TAKEN');
    assert.equal((await A.res('/api/admin/users', { method: 'POST', body: { user: { name: 'x', role: 'owner' }, revision: add.revision } })).data.error, 'BAD_ROLE');
    // 역할·새 토큰
    const promoted = await A(`/api/admin/users/${encodeURIComponent('새 사용자')}`, { method: 'PATCH', body: { user: { role: 'editor' }, revision: add.revision } });
    assert.equal(promoted.users.find((u) => u.name === '새 사용자').role, 'editor');
    const re = await A(`/api/admin/users/${encodeURIComponent('새 사용자')}/token`, { method: 'POST', body: { revision: promoted.revision } });
    assert.deepEqual([await me(add.created.token), await me(re.issued.token)], [401, 200]);
    // 보호: 자기 계정 삭제·마지막 관리자 강등
    assert.equal((await A.res(`/api/admin/users/${encodeURIComponent('관리자')}`, { method: 'DELETE', body: { revision: re.revision } })).data.error, 'SELF_DELETE');
    assert.equal((await A.res(`/api/admin/users/${encodeURIComponent('관리자')}`, { method: 'PATCH', body: { user: { role: 'editor' }, revision: re.revision } })).data.error, 'LAST_ADMIN');
    // 삭제 → 바로 401, 설정 파일에서도 빠짐(다른 항목 유지)
    const del = await A(`/api/admin/users/${encodeURIComponent('새 사용자')}`, { method: 'DELETE', body: { revision: re.revision } });
    assert.ok(!del.users.some((u) => u.name === '새 사용자'));
    assert.equal(await me(re.issued.token), 401);
    const file = JSON.parse(fs.readFileSync(srv.configPath, 'utf8'));
    assert.deepEqual(file.users.map((u) => u.name), ['관리자', '홍길동', '김검토']);
    assert.ok(file.dataDir || file.port !== undefined || Object.keys(file).length > 1, '다른 설정 항목은 그대로');
    assert.equal((await A.res('/api/admin/users', { method: 'POST', body: { user: { name: 'y' }, revision: list.revision } })).data.error, 'CONFIG_CHANGED');
  } finally { await srv.stop(); }
});

test('관리자가 토큰을 직접 정한다(비우면 무작위): 형식·중복 거절, 바꾼 토큰으로 바로 접속', { timeout: 60000 }, async () => {
  const srv = await startServer({ ai: 'off' });
  try {
    const A = srv.api('admin');
    const me = async (token) => (await fetch(`${srv.base}/api/me`, { headers: { Authorization: `Bearer ${token}` } })).status;
    const list = await A('/api/admin/users');
    const add = await A('/api/admin/users', { method: 'POST', body: { user: { name: '시험', role: 'editor', token: 'test1234' }, revision: list.revision } });
    assert.equal(add.created.token, 'test1234');
    assert.equal(await me('test1234'), 200);
    for (const bad of ['abc', 'has space', '한글토큰', 'a/b', 'x'.repeat(201)]) {
      assert.equal((await A.res('/api/admin/users', { method: 'POST', body: { user: { name: `b${bad.length}`, token: bad }, revision: add.revision } })).data.error, 'BAD_TOKEN', bad);
    }
    assert.equal((await A.res('/api/admin/users', { method: 'POST', body: { user: { name: '중복', token: srv.tokens.a }, revision: add.revision } })).data.error, 'TOKEN_TAKEN');
    const re = await A(`/api/admin/users/${encodeURIComponent('시험')}/token`, { method: 'POST', body: { revision: add.revision, token: 'demo-2026' } });
    assert.equal(re.issued.token, 'demo-2026');
    assert.deepEqual([await me('test1234'), await me('demo-2026')], [401, 200]);
    assert.equal((await A.res(`/api/admin/users/${encodeURIComponent('시험')}/token`, { method: 'POST', body: { revision: re.revision, token: srv.tokens.a } })).data.error, 'TOKEN_TAKEN');
    const same = await A(`/api/admin/users/${encodeURIComponent('시험')}/token`, { method: 'POST', body: { revision: re.revision, token: 'demo-2026' } });
    assert.equal(same.issued.token, 'demo-2026', '자기 토큰을 그대로 다시 정하는 것은 허용');
    const auto = await A(`/api/admin/users/${encodeURIComponent('시험')}/token`, { method: 'POST', body: { revision: same.revision } });
    assert.ok(auto.issued.token.length >= 32, '비우면 무작위(옵션)');
  } finally { await srv.stop(); }
});
