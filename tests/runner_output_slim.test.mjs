// 실행기 출력 기록의 그림 자료(2026-12-12 — 30쪽 공고문 실험 x01: Codex xhigh 가 쪽 그림 85장을 보다가 출력 기록이 그때의 메모리 보호 한도 16MB 를 넘어
// 저장 직전에 실행기가 멈췄다). CLI 의 JSON 출력에 실린 도구 결과의 긴 base64 자료는 짧은 표지로 바꿔 기억한다.
// 같은 날 사용자 지시로 보호 한도 16MB → 128MB(Codex·Claude Code 함께), 도구 결과 하나(한 줄)의 첨부 자료 64MB 까지.
// 실제 CLI·모델을 부르지 않는다(가짜 프로세스).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { runProcess, slimOutputLine, RUNNER_OUTPUT_LIMITS } from '../server/codex-ai.js';
import { ClaudeCodeProposer } from '../server/claude-cli-ai.js';

const MiB = 1024 * 1024;
const OLD_LIMIT = 16 * MiB;   // 올리기 전 한도 — 가벼운 사례는 이 값을 직접 주어 본다

// 가짜 자식 프로세스: chunks 를 차례로 stdout 에 내고 code 로 끝난다
function fakeSpawn(chunks, { code = 0 } = {}) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    child.stdin = new EventEmitter(); child.stdin.end = () => {};
    child.pid = 0; child.kill = () => { setImmediate(() => child.emit('close', null)); return true; };
    setImmediate(async () => {
      for (const c of chunks) { child.stdout.emit('data', c); await new Promise((r) => setImmediate(r)); }
      child.emit('close', code);
    });
    return child;
  };
}
const launch = { file: 'fake-cli', args: [] };
const b64 = (n) => 'iVBORw0KGgo'.padEnd(n, 'A');
const imageLine = (i, n = 220000) => JSON.stringify({ type: 'item.completed', item: { id: `t${i}`, type: 'mcp_tool_call', tool: 'read', result: { content: [{ type: 'text', text: `쪽 ${i} 그림` }, { type: 'image', data: b64(n), mimeType: 'image/png' }] } } }) + '\n';
const usageLine = JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 30, output_tokens: 10, cached_input_tokens: 5 } }) + '\n';

test('긴 base64 자료는 표지로 바꾸고 나머지 글은 바이트 그대로 — 짧은 줄·자료 없는 줄은 손대지 않는다', () => {
  const line = Buffer.from(imageLine(3));
  const slim = slimOutputLine(line);
  assert.ok(slim.length < 400, String(slim.length));
  const parsed = JSON.parse(slim.toString('utf8'));
  assert.equal(parsed.item.result.content[0].text, '쪽 3 그림', '한글 글은 그대로');
  assert.equal(parsed.item.result.content[1].data, '[image data omitted: 220000 bytes]');
  const short = Buffer.from(imageLine(1, 500)); assert.equal(slimOutputLine(short), short);
  const text = Buffer.from(JSON.stringify({ type: 'x', text: '가'.repeat(20000) }) + '\n'); assert.equal(slimOutputLine(text), text);
  // 큰 자료 한 덩어리(8MB — 정규식으로는 스택이 넘쳤다)도 줄이고, 닫는 따옴표가 없거나 base64 가 아닌 글이 끼면 원문 그대로(던지지 않는다)
  const big = Buffer.from(imageLine(9, 8 * 1024 * 1024));
  assert.equal(JSON.parse(slimOutputLine(big).toString('utf8')).item.result.content[1].data, `[image data omitted: ${8 * 1024 * 1024} bytes]`);
  const open = Buffer.from('{"type":"x","data":"' + b64(6 * 1024 * 1024)); assert.equal(slimOutputLine(open), open);
  const mixed = Buffer.from(JSON.stringify({ data: b64(5000) + ' 글 ' + b64(5000) }) + ' '.repeat(9000)); assert.equal(slimOutputLine(mixed), mixed);
  const escaped = Buffer.from('{"a":{"data":"' + 'AB\\/'.repeat(4000) + '"},"t":"' + '가'.repeat(3000) + '"}\n');   // '/' 를 '\/' 로 적은 자료
  assert.equal(JSON.parse(slimOutputLine(escaped).toString('utf8')).a.data, '[image data omitted: 16000 bytes]');
  // Claude Code 꼴(source.data)도 같다
  const claude = Buffer.from(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: b64(300000) } }] }] } }) + '\n');
  assert.equal(JSON.parse(slimOutputLine(claude).toString('utf8')).message.content[0].content[0].source.data, '[image data omitted: 300000 bytes]');
});

test('쪽 그림 100장(22MB)의 출력도 끝까지 받는다 — 조각 경계가 줄·자료·한글 가운데여도 같다', async () => {
  const whole = Buffer.concat([...Array.from({ length: 100 }, (_, i) => Buffer.from(imageLine(i + 1))), Buffer.from(usageLine)]);
  assert.ok(whole.length > 20 * 1024 * 1024, '예전 보호 한도 16MB 를 넘는 출력');
  const chunks = []; for (let at = 0; at < whole.length; at += 70001) chunks.push(whole.subarray(at, Math.min(whole.length, at + 70001)));   // 줄·한글 바이트 가운데에서 끊긴다
  const got = await runProcess(launch, [], { spawn: fakeSpawn(chunks), timeoutMs: 60000, outputLimit: OLD_LIMIT });   // 줄인 뒤의 크기로 세므로 예전 한도로도 받는다
  assert.equal(got.code, 0);
  assert.ok(got.stdout.length < 100 * 1024, `기억한 글 ${got.stdout.length}자`);
  const lines = got.stdout.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 101);
  assert.equal(lines[41].item.result.content[0].text, '쪽 42 그림');
  assert.equal(lines[41].item.result.content[1].data, '[image data omitted: 220000 bytes]');
  assert.deepEqual(lines[100].usage, { input_tokens: 30, output_tokens: 10, cached_input_tokens: 5 }, '사용량 줄은 그대로');
});

test('그림 아닌 출력이 준 한도를 넘으면 멈춘다 · 줄 끝 없는 큰 조각도(한도의 2배까지)', async () => {
  const text = Buffer.from(JSON.stringify({ type: 'x', text: 'X'.repeat(1024 * 1024) }) + '\n');
  await assert.rejects(runProcess(launch, [], { spawn: fakeSpawn(Array.from({ length: 18 }, () => text)), timeoutMs: 60000, outputLimit: OLD_LIMIT }), (e) => e.code === 'CODEX_OUTPUT_LIMIT');
  await assert.rejects(runProcess(launch, [], { spawn: fakeSpawn(Array.from({ length: 40 }, () => Buffer.alloc(1024 * 1024, 88))), timeoutMs: 60000, outputLimit: OLD_LIMIT }), (e) => e.code === 'CODEX_OUTPUT_LIMIT');
  // 같은 출력(18MB 글 · 줄 끝 없는 40MB)은 기본 한도(128MB)에서는 끝까지 받는다
  assert.equal((await runProcess(launch, [], { spawn: fakeSpawn(Array.from({ length: 18 }, () => text)), timeoutMs: 60000 })).stdout.length, 18 * text.length);
  assert.equal((await runProcess(launch, [], { spawn: fakeSpawn(Array.from({ length: 40 }, () => Buffer.alloc(1024 * 1024, 88))), timeoutMs: 60000 })).stdout.length, 40 * MiB);
  // 큰 자료 한 줄(8MB)이 든 출력도 끝까지 받는다(예전 정규식은 여기서 실행기를 죽였다)
  const big = await runProcess(launch, [], { spawn: fakeSpawn([Buffer.from(imageLine(1, 8 * 1024 * 1024)), Buffer.from(usageLine)]), timeoutMs: 60000 });
  assert.ok(big.stdout.length < 2000 && big.stdout.includes('[image data omitted: 8388608 bytes]'));
  // 한도 안의 보통 출력은 그대로 — 줄 끝 없이 끝난 마지막 조각도 받는다
  const ok = await runProcess(launch, [], { spawn: fakeSpawn([Buffer.from('첫 줄\n둘째 줄(줄 끝 없음)')]), timeoutMs: 60000 });
  assert.equal(ok.stdout, '첫 줄\n둘째 줄(줄 끝 없음)');
});

// [2026-12-12 사용자 지시] 실행기 보호 한도 16MB → 128MB(Codex·Claude Code 모두 — 본 실행은 runProcess 의 기본값을 쓴다), 한 번에 받는 첨부 자료 64MB
test('기본 보호 한도는 128MB · 도구 결과 하나의 첨부 자료는 64MB 까지', () => {
  assert.equal(RUNNER_OUTPUT_LIMITS.output, 128 * MiB);
  assert.equal(RUNNER_OUTPUT_LIMITS.output, 8 * OLD_LIMIT, '올리기 전의 8배');
  assert.equal(RUNNER_OUTPUT_LIMITS.item, 64 * MiB);
  assert.ok(RUNNER_OUTPUT_LIMITS.line >= Math.ceil(64 * MiB / 3) * 4 + 4096, '64MB 파일의 base64(4/3배)와 JSON 겉이 한 줄에 든다');
  assert.ok(RUNNER_OUTPUT_LIMITS.line < RUNNER_OUTPUT_LIMITS.output);
});

test('기본 한도: 그림 아닌 글 127MB 는 끝까지 받고 129MB 는 멈춘다', async () => {
  const line = Buffer.alloc(MiB, 88); line[MiB - 1] = 10;   // 1MB 줄
  const ok = await runProcess(launch, [], { spawn: fakeSpawn(Array.from({ length: 127 }, () => line)), timeoutMs: 120000 });
  assert.equal(ok.stdout.length, 127 * MiB);
  await assert.rejects(runProcess(launch, [], { spawn: fakeSpawn(Array.from({ length: 129 }, () => line)), timeoutMs: 120000 }), (e) => e.code === 'CODEX_OUTPUT_LIMIT');
});

test('기본 한도: 64MB 파일이 실린 도구 결과 한 줄도 끝까지 받는다 · 한 줄 한도를 넘는 줄 끝 없는 조각은 멈춘다', async () => {
  // 64MB 파일의 base64 = 89,478,488자. 문자열 사본을 만들지 않게 Buffer 로 짓는다(Codex 꼴 · Claude Code 꼴)
  const n = Math.ceil(64 * MiB / 3) * 4;
  const wrap = (head, tail) => Buffer.concat([Buffer.from(head), Buffer.alloc(n, 0x41), Buffer.from(tail)]);
  const pieces = (buf, size) => { const list = []; for (let at = 0; at < buf.length; at += size) list.push(buf.subarray(at, Math.min(buf.length, at + size))); return list; };
  const codex = wrap('{"type":"item.completed","item":{"id":"t1","type":"mcp_tool_call","tool":"read","result":{"content":[{"type":"text","text":"첨부 그림"},{"type":"image","data":"', '","mimeType":"image/png"}]}}}\n');
  const claude = wrap('{"type":"user","message":{"content":[{"type":"tool_result","content":[{"type":"image","source":{"type":"base64","media_type":"image/png","data":"', '"}}]}]}}\n');
  for (const [name, line] of [['codex', codex], ['claude', claude]]) {
    // 이미 모은 글이 많아도(40MB) 한 줄 한도는 따로 센다
    const before = Buffer.alloc(MiB, 88); before[MiB - 1] = 10;
    const got = await runProcess(launch, [], { spawn: fakeSpawn([...Array.from({ length: 40 }, () => before), ...pieces(line, 3 * MiB + 17), Buffer.from(usageLine)]), timeoutMs: 120000 });
    assert.equal(got.code, 0, name);
    const tail = got.stdout.slice(40 * MiB);
    assert.ok(tail.length < 2000 && tail.includes(`[image data omitted: ${n} bytes]`), `${name}: ${tail.length}`);
    assert.deepEqual(JSON.parse(tail.trim().split('\n').pop()).usage, { input_tokens: 30, output_tokens: 10, cached_input_tokens: 5 }, '뒤 줄도 그대로');
  }
  // 줄 끝 없이 한 줄 한도(약 86MB)를 넘으면 멈춘다 — 모은 글이 한도 안이어도
  const chunk = Buffer.alloc(MiB, 88);
  const over = Math.ceil(RUNNER_OUTPUT_LIMITS.line / MiB) + 2;
  await assert.rejects(runProcess(launch, [], { spawn: fakeSpawn(Array.from({ length: over }, () => chunk)), timeoutMs: 120000 }), (e) => e.code === 'CODEX_OUTPUT_LIMIT');
});

test('Claude Code 실행기의 본 실행도 같은 기본 한도를 쓴다(한도를 따로 주지 않는다)', async () => {
  const src = await (await import('node:fs/promises')).readFile(new URL('../server/claude-cli-ai.js', import.meta.url), 'utf8');
  const call = /runCli = \(\) => runProcess\(launch, argsFor\(conversation\), \{([^}]*)\}\)/.exec(src);   // 2026-12-23 이어 갈 대화가 없으면 한 번 더 부르느라 함수로 묶였다
  assert.ok(call, 'Claude Code 본 실행의 runProcess 호출');
  assert.ok(!/outputLimit|lineLimit/.test(call[1]), '본 실행은 기본 한도(128MB · 한 줄 64MB 자료)');
  assert.equal(typeof ClaudeCodeProposer, 'function');
});
