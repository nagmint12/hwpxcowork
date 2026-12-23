// 실제 CLI 0.174의 끔→켬→끔 실험은 docs/AI_SESSIONS_2026-12-23.md. 여기서는 로그인·모델 호출 없이 실행기와 v3 다리를 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { codexExecArgs, codexMcpPrompt, codexTurnNote, CodexProposer } from '../server/codex-ai.js';
import { codexToolPolicy, codexTextResources, createCodexMcpBridge } from '../server/codex-mcp.js';
import { taskEditorInstructions } from '../server/editor-instructions.js';
import { officeMcpPrompt, officeSystemInstructions } from '../server/office-agent-prompt.js';
import { codexSkillConfig } from '../server/runner-personal.js';
import { RunnerSessions } from '../server/runner-sessions.js';
import { removeTree } from '../server/fs-safe.js';

const job = { type: 'request', surface: 'v3', docId: 'demo', requestId: 1, attempt: 1 };
const office = { ...job, type: 'office', kind: 'xlsx', docId: 'o123456789abc' };
const id = '11111111-1111-4111-8111-111111111111';
const next = '22222222-2222-4222-8222-222222222222';
const sandbox = async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-codex-prefs-')));
  t.after(() => removeTree(root));
  return root;
};

test('Codex 요청별 스위치 32조합 × 네 문서 종류 × 새 대화·이어가기', () => {
  const personalMcp = { names: ['desk'], config: ['mcp_servers.desk={command="mine"}'], hidden: [] };
  for (const name of ['hwpx', 'docx', 'pptx', 'xlsx']) for (const resume of [null, id]) for (let bits = 0; bits < 32; bits++) {
    const [shell, web, mcp, skills, agents] = [1, 2, 4, 8, 16].map(n => !!(bits & n));
    const permissions = { shell, web, mcp, skills, agents, files: 'work' };
    const a = codexExecArgs({ mcpName: name, resume, permissions, personalMcp, instructionsFile: 'policy.txt' });
    const has = x => a.includes(x);
    assert.equal(a[a.indexOf('--sandbox') + 1], 'workspace-write');
    assert.equal(has('shell_tool'), !shell); assert.equal(has('unified_exec'), !shell);
    assert.equal(has('web_search="live"'), web); assert.equal(has('web_search="disabled"'), !web);
    assert.ok(has('sandbox_workspace_write.network_access=' + web));
    assert.equal(has('mcp_servers.' + name + '.disabled_tools=["save_result_file"]'), !web);
    assert.equal(has('mcp_servers.' + name + '.tools.save_result_file.approval_mode="approve"'), web);
    assert.equal(has(personalMcp.config[0]), mcp);
    assert.equal(has('skills.include_instructions=true'), skills);
    assert.equal(has('skills.include_instructions=false'), !skills);
    assert.equal(has('agents.enabled=true'), agents); assert.equal(has('agents.max_depth=0'), !agents);
    assert.equal(has('multi_agent'), false, '0.174에서 첫 설정을 대화 전체에 고정하면 안 됨');
    assert.equal(has('resume'), !!resume);
    if (resume) assert.deepEqual(a.slice(-3), ['resume', id, '-']);
  }
});

test('모델 자동 선택은 개인 도구·명령·웹을 상속하지 않는다. 본인 확인 없이는 개인 폴더 사용 불가', async () => {
  const permissions = { files: 'all', shell: true, web: true, agents: true, mcp: true, skills: true };
  const a = codexExecArgs({ connectMcp: false, permissions, instructionsFile: 'judge.txt' });
  for (const s of ['read-only', 'mcp_servers={}', 'skills.include_instructions=false', 'agents.max_depth=0', 'web_search="disabled"', 'shell_tool']) assert.ok(a.includes(s));
  const cli = new CodexProposer();
  await assert.rejects(cli.runMcp(job, { workspace: { permissions }, personal: false }), { code: 'CODEX_INPUT_INVALID' });
});

test('꺼 둔 기능을 프롬프트에서 권하지 않는다. 스킬은 호스트 목록을 보고 하위 에이전트는 내장 도구로', () => {
  const b = { surface: 'v3', instruction: '문장을 다듬어 주세요' };
  const webOnly = codexMcpPrompt(job, b, { shell: false });
  assert.match(webOnly, /web_search/); assert.doesNotMatch(webOnly, /node 의 fetch|명령도 네트워크|tar -xf/);
  assert.doesNotMatch(codexMcpPrompt(job, b, { local: true, platform: 'win32' }), /Windows 샌드박스/);
  const noWeb = { web: false };
  for (const s of [taskEditorInstructions('v3', noWeb), codexMcpPrompt(job, b, noWeb), officeSystemInstructions(office, noWeb),
    officeMcpPrompt(office, b, { ...noWeb, codexHint: true })]) assert.doesNotMatch(s, /save_result_file|web_search|웹 검색으로/);
  const note = codexTurnNote({ skills: true, agents: true, web: false, shell: false }, [], 'xlsx');
  assert.match(note, /Host skills/); assert.match(note, /spawn_agent/); assert.match(note, /server:"xlsx"/);
  assert.doesNotMatch(codexTurnNote({ shell: true }, [], 'hwpx', b), /코드 파일 기준/);
  for (const request of [{ instruction: '파이썬으로 분석해 주세요' }, { instruction: '비용을 예측하는 R 프로그램을 만들어 주세요' },
    { instruction: 'Generate a chart from the data' }, { attachments: [{ name: '자료.CSV' }] }]) {
    assert.match(codexTurnNote({ shell: true }, [], 'hwpx', request), /코드 파일 기준/);
  }
});

test('사용자가 끈 스킬과 목록을 끈 상태의 $스킬명은 Codex 스킬 설정으로 차단', () => {
  const catalog = [{ name: 'active', enabled: true }, { name: 'inactive', enabled: false }];
  assert.equal(codexSkillConfig(catalog, true), 'skills.config=[{"name"="inactive","enabled"=false}]');
  const off = codexSkillConfig(catalog, false);
  assert.match(off, /"active","enabled"=false/); assert.match(off, /"inactive","enabled"=false/);
  assert.ok(codexExecArgs({ permissions: { skills: false }, skillCatalog: catalog }).includes(off));
});

test('웹 끔은 HWPX와 office에서 목록과 직접 호출을 모두 닫는다. 문서와 일반 첨부는 유지', async () => {
  for (const task of [job, office]) {
    let claims = 0;
    const opts = { claimState: async () => { claims++; return { attempt: 1, status: 'working', mine: true, expired: false }; } };
    const p = codexToolPolicy(task, { ...opts, web: false });
    assert.ok(!p.allows('save_result_file'));
    for (const name of ['read', 'edit', 'finish', 'upload_result_file', 'download_attachment_file']) assert.ok(p.allows(name));
    for (const extra of [{}, { file: {} }]) {
      await assert.rejects(p.bind('save_result_file', { url: 'https://example.invalid/test.txt', ...extra }), { code: 'WEB_OFF' });
    }
    assert.equal(claims, 0);
    const yes = codexToolPolicy(task, { ...opts, web: true });
    assert.equal((await yes.bind('save_result_file', { url: 'https://example.invalid/test.txt' })).doc_id, task.docId);
  }
});

test('명령 없이 v3에서 로컬 분석 코드·기록과 켠 스킬만 읽는다. 링크·폴더 이탈·바이너리는 거절', async t => {
  const base = await sandbox(t); const work = path.join(base, 'work'); const skill = path.join(base, 'notes');
  for (const dir of [path.join(work, '내 자료'), path.join(work, 'tmp'), path.join(base, 'history'), skill]) await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(work, '내 자료', 'fit.py'), 'print(14.3)');
  await fs.writeFile(path.join(base, 'history', '1.md'), '공유 기록');
  await fs.writeFile(path.join(skill, 'SKILL.md'), '개인 스킬');
  await fs.writeFile(path.join(skill, 'ref.md'), '규칙');
  await fs.writeFile(path.join(base, 'private.txt'), '밖');
  await fs.writeFile(path.join(work, 'tmp', 'other.txt'), '임시');
  await fs.writeFile(path.join(work, 'bin'), Buffer.from([1, 0, 2]));
  await fs.symlink(skill, path.join(work, 'link'), 'junction');
  const uri = 'hwpx-local:///';
  const off = codexTextResources(work);
  assert.deepEqual(off.list.map(x => x.uri), [uri + 'work', uri + 'history']);
  for (const s of ['skill-0/SKILL.md', 'work/../private.txt', 'work/%2e%2e/private.txt', 'work/..%5Cprivate.txt',
    'work/link/SKILL.md', 'work/bin', 'work/tmp/other.txt', 'work/C:/file', 'work/%2Fprivate.txt']) await assert.rejects(off.read(uri + s), s);
  const bridge = await createCodexMcpBridge({ job, url: 'http://127.0.0.1:1/mcp', token: 'fake', session: 'local', filesDir: work, web: false,
    textAccess: { skills: [{ name: 'notes', root: skill }] }, fetchImpl: async url => {
      assert.equal(url, 'http://127.0.0.1:1/api/config', 'v3 지원 확인 외에 로컬 읽기를 서버로 보내지 않는다');
      return Response.json({ features: { mcp3: true } });
    } });
  const client = new Client({ name: 'codex', version: 'test' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await bridge.server.connect(b); await client.connect(a);
    const read = async u => (await client.readResource({ uri: u })).contents[0].text;
    assert.equal((await client.listResources()).resources.length, 3);
    assert.equal(await read(uri + 'skill-0/SKILL.md'), '개인 스킬');
    assert.equal(await read(uri + 'skill-0/ref.md'), '규칙');
    assert.equal(await read(uri + 'history/1.md'), '공유 기록');
    const dir = JSON.parse(await read(uri + 'work')).find(d => d.name === '내 자료');
    assert.equal(await read(JSON.parse(await read(dir.uri))[0].uri), 'print(14.3)');
    const blocked = await client.callTool({ name: 'save_result_file', arguments: { url: 'https://example.invalid/x' } });
    assert.ok(blocked.isError); assert.match(blocked.content[0].text, /WEB_OFF/);
  } finally { await client.close(); await bridge.stop(); }
});

test('잠긴 옛 대화를 전환해도 폴더와 기록을 유지하고, 기억 지우기는 두 번호 모두 처리', async t => {
  const base = await sandbox(t); const forgotten = [];
  const sessions = new RunnerSessions({ home: base, env: {}, forgetters: { codex: async old => forgotten.push(old) } });
  sessions.setOwner('test', 'me');
  const w = await sessions.open({ kind: 'codex', docId: job.docId, title: '분석' });
  await fs.writeFile(w.stateFile, JSON.stringify({ v: 1, conversations: { main: { id } } }));
  assert.equal(w.legacyCodex, true);
  await fs.writeFile(path.join(w.work, 'fit.py'), 'print(14.3)');
  w.setConversation(next, { previousId: id });
  assert.equal(w.legacyCodex, false); assert.equal(w.conversation, next);
  await w.close(); await sessions.remove(undefined, w.key, { what: 'memory' });
  assert.deepEqual(forgotten.sort(), [id, next]); assert.equal(await fs.readFile(path.join(w.work, 'fit.py'), 'utf8'), 'print(14.3)');
});
