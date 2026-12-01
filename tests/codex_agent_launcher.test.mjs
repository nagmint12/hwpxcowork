import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as launcher from '../scripts/codex-agent.mjs';

const { parseCodexAgentArgs, runCodexAgent } = launcher;
const options = { provider: 'codex', url: 'http://localhost:8787/mcp', token: 'NEVER-LOG-TOKEN' };
// 멀티에이전트 'AI 협업' 기능은 2026-12-01 사용자 지시로 지웠다 — 이 실행기는 일반 요청 큐만 처리한다
function setup({ authReady = true, connectionError } = {}) {
  const calls = []; const logs = [];
  const ordinary = { started: 0, stopped: 0,
    async connected() { calls.push('listTools'); return { listTools: async () => ({ tools: [] }) }; },
    async callJson(name) { calls.push(name); return {}; },
    start() { this.started++; }, async stop() { this.stopped++; },
  };
  const dependencies = {
    createWorkerAi: () => ({ async check() { calls.push('auth'); return { ready: authReady, code: authReady ? null : 'CODEX_AUTH_REQUIRED' }; } }),
    createApiWorker: () => ordinary,
    checkWorkerConnection: async () => { calls.push('connection'); if (connectionError) throw connectionError; return { connected: true }; },
    log: line => logs.push(line),
  };
  return { ordinary, dependencies, calls, logs };
}

test('Codex 시작 인자는 기존 모델·주소·명령 옵션을 보존하고 API 제공자로 바꾸지 않는다', () => {
  const env = { HWPX_COWORK_TOKEN: 'local-token' };
  const result = parseCodexAgentArgs(['--model', 'my-model', '--url', 'https://example.test/mcp', '--codex-command', 'C:/my codex.exe', '--check'], env);
  assert.equal(result.provider, 'codex'); assert.equal(result.model, 'my-model'); assert.equal(result.command, 'C:/my codex.exe');
  assert.equal(result.url, 'https://example.test/mcp'); assert.equal(result.check, true);
  assert.equal(parseCodexAgentArgs(['--provider', 'openai'], env).provider, 'codex');
  assert.deepEqual(parseCodexAgentArgs(['--help'], {}), { help: true });
});

test('일반 큐만 시작하고 협업 쪽으로는 서버에 아무것도 보내지 않는다(옛 켜기 환경 값도 무시)', async () => {
  for (const env of [{}, { HWPX_COWORK_ORCHESTRATION: '1' }]) {
    const x = setup(); const control = await runCodexAgent({ options, env, dependencies: x.dependencies });
    assert.equal(control.summary.ordinaryReady, true);
    assert.ok(!Object.keys(control.summary).some(key => /orchestration|agentId/.test(key)), JSON.stringify(control.summary));
    assert.equal(x.ordinary.started, 1);
    assert.deepEqual(x.calls, ['auth', 'connection']);
    assert.ok(x.logs.some(line => line === '일반 요청 자동 처리를 시작했습니다.'));
    assert.ok(!x.logs.join('\n').includes(options.token));
    await control.stop(); await control.stop(); assert.equal(x.ordinary.stopped, 1);
  }
  assert.equal(launcher.orchestrationWanted, undefined);
});

test('--check 는 준비만 확인하고 작업·모델을 시작하지 않는다', async () => {
  const x = setup(); const control = await runCodexAgent({ options: { ...options, check: true }, env: {}, dependencies: x.dependencies });
  assert.equal(control.summary.modelCalled, false); assert.equal(control.summary.queueClaimed, false);
  assert.deepEqual(x.calls, ['auth', 'connection']);
  assert.equal(x.ordinary.started, 0); assert.equal(x.ordinary.stopped, 1);
});

test('사전 점검 실패 시 만든 자원을 정리한다', async () => {
  const login = setup({ authReady: false });
  await assert.rejects(runCodexAgent({ options, env: {}, dependencies: login.dependencies }), { code: 'CODEX_AUTH_REQUIRED' });
  assert.equal(login.ordinary.started, 0); assert.equal(login.calls.includes('connection'), false);
  const offline = setup({ connectionError: Object.assign(new Error('offline'), { code: 'SERVER_UNREACHABLE' }) });
  await assert.rejects(runCodexAgent({ options, env: {}, dependencies: offline.dependencies }), { code: 'SERVER_UNREACHABLE' });
  assert.equal(offline.ordinary.started, 0); assert.equal(offline.ordinary.stopped, 1);
});

// 2026-11-17: 두 번 클릭 시작 파일 start-codex-agent.bat(·-v2)을 지웠다(사용자 결정 — Windows 앱 [AI → 실행기 관리]가 대신한다,
// 사본 backups/v2_default_gui_2026-11-17/). 그 bat 의 글·CRLF·토큰 읽기를 보던 시험도 함께 지우고, 앱이 같은 실행기를 같은 인자·
// 토큰 환경 변수로 띄우는지는 tests/desktop_windows.test.mjs('지운 실행기 bat 이 하던 일을 …')가 본다.
test('안내 글은 지운 bat 대신 node 명령과 앱 메뉴를 알린다', () => {
  assert.equal(fs.existsSync(new URL('../start-codex-agent.bat', import.meta.url)), false);
  const source = fs.readFileSync(new URL('../scripts/codex-agent.mjs', import.meta.url), 'utf8');
  assert.match(source, /\n {2}node scripts\/codex-agent\.mjs \[--check\]/);
  assert.match(source, /\[AI → 실행기 관리\]/);
  assert.doesNotMatch(source, /HWPX_COWORK_ORCHESTRATION|orchestration-worker/);
});
