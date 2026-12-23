// 로그인·실제 CLI 없이 실행기 입력, 옛 대화 메타데이터, 명령 없는 로컬 파일 읽기를 확인한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CodexProposer, codexSkillInput } from '../server/codex-ai.js';
import { codexTextResources } from '../server/codex-mcp.js';
import { ClaudeCodeProposer, claudeMcpPrompt, claudeArgs } from '../server/claude-cli-ai.js';
import { GoogleCliProposer, googleMcpPrompt } from '../server/google-cli-ai.js';
import { RunnerSessions } from '../server/runner-sessions.js';
import { cleanPrefs } from '../server/ai-session-prefs.js';
import { removeTree } from '../server/fs-safe.js';

const job = { type: 'request', surface: 'v3', docId: 'doc1', requestId: 1, attempt: 1 };
const threadId = '11111111-1111-4111-8111-111111111111';
const temp = async t => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hwpx-prefs-edge-')));
  t.after(() => removeTree(dir));
  return dir;
};

// 고정된 Node 모의 프로세스만 실행. app-server 설정 조회 오류도 흉내 낸다.
async function harness(t) {
  const root = await temp(t);
  const sessions = new RunnerSessions({ home: root, env: {} });
  sessions.setOwner('test', 'me');
  const state = { queries: 0, calls: [], reply: null };
  const ai = new CodexProposer({}, {
    env: {}, tempRoot: root, resolveCommand: async () => ({ file: 'fake-only', args: [] }),
    spawn(file, args, opts) {
      assert.equal(file, 'fake-only');
      if (args.includes('app-server')) {
        state.queries++;
        const reply = state.reply ? { result: state.reply } : { error: { code: -1 } };
        return spawn(process.execPath, ['-e', 'process.stdin.once("data",()=>console.log(' + JSON.stringify(JSON.stringify({ id: 2, ...reply })) + '))'], opts);
      }
      assert.ok(args.includes('exec'));
      state.calls.push(args);
      return spawn(process.execPath, ['-e', 'process.stdin.pipe(require("node:fs").createWriteStream(process.argv[1])); console.log(JSON.stringify({type:"thread.started",thread_id:process.argv[2]}))', path.join(root, 'prompt'), threadId], opts);
    },
  });
  ai.check = async () => ({ ready: true, features: new Set() });
  const open = async permissions => {
    const prefs = cleanPrefs({ permissions });
    const w = await sessions.open({ kind: 'codex', prefs, docId: job.docId, title: '실험' });
    w.permissions = prefs.permissions;  // server/worker.js가 넘기는 설정
    return w;
  };
  const run = async (instruction, permissions = {}, office = false) => {
    const workspace = permissions ? await open(permissions) : null;
    const j = office ? { ...job, type: 'office', kind: 'xlsx', docId: 'o123456789abc' } : job;
    const brief = { surface: office ? 'office' : 'v3', kind: office ? 'xlsx' : 'review', doc_id: j.docId, request_id: 1, attempt: 1, instruction };
    try {
      await ai.runMcp(j, { brief, workspace, personal: !!workspace, token: 'test', url: 'http://127.0.0.1:1/mcp', session: 'local' });
      return await fs.readFile(path.join(root, 'prompt'), 'utf8');
    } finally { await workspace?.close(); }
  };
  return { root, state, open, run };
}

test('금액은 개인·다른 사람 요청과 office 모두 스킬 조회 없이 그대로 전달', async t => {
  const { run, state } = await harness(t);
  const text = '예산 $100, $2,000.30, 30$ 및 수식 $$와 =SUM($A$1:$BZ$20), $analysis-format, \\u0024';
  for (const [p, office] of [[{}, false], [null, false], [{}, true]]) {
    const prompt = await run(text, p, office);
    const tag = office ? 'document_context' : 'request_brief';
    const actual = JSON.parse(prompt.split('<' + tag + '>\n').at(-1).split('\n</' + tag + '>')[0]);
    assert.equal(actual.instruction, text);
    assert.doesNotMatch(prompt, /\$/);
  }
  assert.equal(state.queries, 0);
});

test('개인 스킬 목록 장애 시 일반 요청은 스킬 없이 진행하고, 명시한 이름의 차단은 풀지 않는다', async t => {
  const { state, run } = await harness(t);
  const prompt = await run('예산 $100, =$A$1', { skills: true, shell: false });
  assert.match(prompt, /스킬.*불러오지 못|스킬.*읽지 못/);
  assert.ok(state.calls[0].includes('skills.include_instructions=false'));
  assert.doesNotMatch(prompt, /내 스킬 켬|Host skills/);
  for (const p of [null, {}, { skills: true }]) {
    const text = await run('=$A$1 및 $analysis-format [[skill:analysis-format]]', p);
    assert.doesNotMatch(text, /\$|내 스킬 켬|Host skills/);
    assert.match(text, /사용할 수 없/);
    assert.ok(state.calls.at(-1).includes('skills.include_instructions=false'));
  }
  assert.equal(state.calls.length, 4);
  assert.equal(state.queries, 2);
});

test('[[skill:이름]]을 켜진 본인 스킬 한 개와 대조한다. HWPX·오피스 양쪽에서 옛 표기와 구분한다', async t => {
  const { state, root, run } = await harness(t);
  const entry = (name, extra) => ({ name, scope: 'user', enabled: true, path: path.join(root, name, 'SKILL.md'), ...extra });
  state.reply = { data: [{ skills: [
    entry('analysis-format'), entry('동일'), entry('동일'), entry('legacy'),
    entry('off', { enabled: false }), entry('plugin', { pluginId: 'test' }), entry('shared', { scope: 'repo' }),
  ] }] };
  const request = '$legacy [[skill:analysis-format]] [[skill:analysis-format]] [[skill:동일]] [[skill:off]] [[skill:plugin]] [[skill:shared]] [[skill:missing]]';
  for (const office of [false, true]) {
    const text = await run(request, { skills: true }, office);
    assert.deepEqual(text.match(/\$[\p{L}\p{N}_-]+/gu), ['$analysis-format']);
    assert.match(text, /사용할 수 없/);
    assert.ok(state.calls.at(-1).includes('skills.include_instructions=true'));
    assert.ok(state.calls.at(-1).some(s => s.startsWith('skills.config=') && s.includes('"off"')));
    for (const p of [{}, null]) assert.doesNotMatch(await run(request, p, office), /\$/);
  }
  assert.equal(state.queries, 2);
});

test('추가 답변은 지정할 수 있으나 문서·첨부·질문·경로·대소문자 변형은 지정하지 않는다. TSV 원문은 복원 가능하다', () => {
  const context = '<document_context>\n$data & &#36;\t[[skill:data]]\n</document_context>';
  const brief = { surface: 'v3', context, attachments: [{ name: '[[skill:data]]' }],
    instruction: '[[skill:DATA]] [[skill:../data]] $data [[skill:data ]]',
    clarifications: [{ question: '[[skill:data]]', answer: '[[skill:한글-1]]' }] };
  const prompt = codexSkillInput('안내\n' + context, brief, ['한글-1', 'data'].map(name => ({ name, enabled: true })));
  assert.deepEqual(prompt.match(/\$[\p{L}\p{N}_-]+/gu), ['$한글-1']);
  assert.match(prompt, /사용할 수 없/);  // DATA 는 data 와 다르다.
  assert.equal(prompt.slice(prompt.indexOf('<document_context>')).replaceAll('&#36;', '$').replaceAll('&amp;', '&'), context);
});

test('문장 수정과 분석 파일 인계 안내를 구분하고, 경로와 실행법은 공유 결과에 남긴다', async t => {
  const { run } = await harness(t);
  for (const office of [false, true]) {
    assert.doesNotMatch(await run('문장 다듬기', {}, office), /분석 코드|코드 파일 기준|상대 경로와 실행/);
    const analysis = await run('CSV 회귀분석 코드를 만들어 주세요', {}, office);
    assert.match(analysis, /코드 파일 기준/);
    assert.match(analysis, /(?:done|summary).*상대 경로와 실행/);
    assert.doesNotMatch(analysis, /최종 답변은 처리 사실 한 줄/);
    assert.doesNotMatch(await run('CSV 분석', { shell: false }, office), /상대 경로와 실행/);
  }
});

test('확인된 옛 대화만 한 번 검사하고 번호·사용량은 보존한다', async t => {
  const { open, state, run, root } = await harness(t);
  const w = await open({ agents: true });
  const original = { id: threadId, at: '2026-12-22', tokens: { input: 320 } };
  await fs.writeFile(w.stateFile, JSON.stringify({ v: 1, conversations: { main: original } }));
  const file = path.join(root, 'rollout-' + threadId + '.jsonl');
  await w.close();
  await run('검토 1', { agents: true });    // 조회 오류
  state.reply = { thread: { id: threadId, cwd: w.dir, path: file } };
  await fs.writeFile(file, '{}\n');
  await run('검토 2', { agents: true });    // 아직 turn_context 없음
  await fs.writeFile(file, JSON.stringify({ type: 'turn_context', payload: { multi_agent_version: 'v1' } }) + '\n');
  await run('검토 3', { agents: true });
  await run('검토 4', { agents: true });
  assert.equal(state.queries, 3);
  assert.ok(state.calls.every(a => a.includes('resume') && a.includes(threadId)));
  assert.deepEqual(JSON.parse(await fs.readFile(w.stateFile, 'utf8')).conversations.main, { ...original, agentToggle: true });
});

test('Claude Code와 Google 실행기 첫 입력은 웹·명령 옵션을 독립 적용', () => {
  const forbidden = /save_result_file|WebSearch|WebFetch|내장 웹 도구|work\/in\/web|웹 검색으로|웹 자료는/;
  for (const shell of [false, true]) {
    for (const make of [claudeMcpPrompt, googleMcpPrompt]) {
      const off = make(job, {}, { shell, web: false });
      assert.doesNotMatch(off, forbidden);
      assert.match(off, /upload_result_file/);
      assert.equal(off.includes('요청자 본인'), shell);
      assert.match(make(job, {}, { shell, web: true }), /save_result_file/);
    }
    const args = claudeArgs({ web: false, shell, mcpConfigFile: 'mock.json' });
    assert.doesNotMatch(args[args.indexOf('--system-prompt') + 1], forbidden);
  }
});

test('office 실행기에서 웹 설정 변경이 실제 CLI의 지침 파일·첫 입력·브리지에 함께 적용된다', async t => {
  const root = await temp(t); const sessions = new RunnerSessions({ home: root, env: {} });
  sessions.setOwner('test', 'me');
  const script = path.join(root, 'inspect.mjs'); const receipt = path.join(root, 'receipt.json');
  await fs.writeFile(script, `
    import fs from 'node:fs';
    const [out, kind, ...args] = process.argv.slice(2);
    let input = ''; process.stdin.setEncoding('utf8'); for await (const data of process.stdin) input += data;
    const system = kind === 'claude-code' ? args[args.indexOf('--system-prompt') + 1]
      : fs.readFileSync(kind === 'antigravity' ? 'AGENTS.md' : 'GEMINI.md', 'utf8');
    fs.writeFileSync(out, JSON.stringify({system,input,web:JSON.parse(process.env.HWPX_CODEX_JOB).web}));
    console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'ok',stats:{},usage:{}}));
  `);
  for (const [provider, kind] of [['claude-code', 'docx'], ['antigravity', 'xlsx'], ['gemini-cli', 'pptx']]) {
    const deps = { tempRoot: root, env: { USERPROFILE: root, HOME: root },
      resolveCommand: async () => ({ file: process.execPath, args: [script, receipt, provider] }),
      spawn: (file, args, opts) => {
        assert.equal(file, process.execPath); assert.equal(args[0], script);
        return spawn(file, args, opts);
      } };
    const ai = provider === 'claude-code' ? new ClaudeCodeProposer({}, deps) : new GoogleCliProposer({ provider }, deps);
    ai.check = async () => ({ ready: true });
    const task = { ...job, type: 'office', kind, docId: 'o123456789abc' };
    const brief = { surface: 'office', kind, doc_id: task.docId, request_id: 1, attempt: 1, instruction: '문장 다듬기' };
    for (const web of [false, true]) {
      const prefs = cleanPrefs({ permissions: { web, shell: true } });
      const workspace = await sessions.open({ kind: provider, prefs, docId: task.docId, title: '실험' });
      workspace.permissions = prefs.permissions;
      try {
        await ai.runMcp(task, { personal: true, workspace, brief, url: 'http://127.0.0.1:1/mcp', token: 'test', session: 'local' });
        const saved = JSON.parse(await fs.readFile(receipt, 'utf8'));
        assert.equal(saved.web !== false, web, provider);
        assert.equal(saved.system.includes('save_result_file'), web, provider);
        if (!web) assert.doesNotMatch(saved.input + saved.system, /웹 검색으로|save_result_file|WebFetch|내장 웹 도구/, provider);
      } finally { await workspace.close(); }
    }
  }
});

test('명령 끔의 한글 CSV는 UTF-8 우선, 확장 한글 포함 CP949 허용, 잘린 바이트·바이너리·다른 종류는 거절', async t => {
  const root = await temp(t);
  const resources = codexTextResources(root);
  const probe = async (name, bytes) => {
    await fs.writeFile(path.join(root, name), bytes);
    return resources.read('hwpx-local:///work/' + name);
  };
  // Windows 코드 페이지 949. 국문 + 확장 한글 똠·햏 (tests/archive_attachments.test.mjs)
  const cp = Buffer.from([0xb1,0xb9,0xb9,0xae,0x2c,0x8c,0x63,0xc1,0x64,13,10]);
  assert.equal(await probe('예산.CSV', cp), '국문,똠햏\r\n');
  assert.equal(await probe('utf.csv', '\ufeff열,값\n성적,100'), '열,값\n성적,100');
  await assert.rejects(probe('wrong.csv', Buffer.concat([cp, Buffer.from([0x8c])])));
  await assert.rejects(probe('binary.csv', Buffer.from([0x01,0xb1,0xb9])));
  await assert.rejects(probe('binary2.csv', Buffer.from([0x01,0x02,0x03])));
  await assert.rejects(probe('bytes.bin', cp));
  await assert.rejects(probe('large.csv', Buffer.alloc(1024*1024+1, 65)));
});
