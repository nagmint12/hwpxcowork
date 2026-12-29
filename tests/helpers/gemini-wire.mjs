// 설치된 Gemini CLI 를 이 PC 안의 가짜 모델 서버에 물려 도구 연결을 처음부터 끝까지 본다 — 구글에는 아무것도 보내지 않고 AI 도 부르지 않는다
// (주소 127.0.0.1 · 만든 API 키 · 임시 홈 폴더 GEMINI_CLI_HOME · 사용 통계와 자동 업데이트 끔). 쓰는 곳: tests/gemini_cli_connect.test.mjs · test-lab/cases/runner/gemini_cli_wire.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { codexEnvironment } from '../../server/codex-ai.js';

export const GEMINI_CLI = path.join(process.env.APPDATA || '', 'npm/node_modules/@google/gemini-cli/bundle/gemini.js');
export const geminiSkip = !fs.existsSync(GEMINI_CLI) && 'Gemini CLI 가 설치되어 있지 않다 — 미검증';

/**
 * CLI 를 한 번 돌린다 → { code, declared: 모델이 받은 도구 이름, response: 모델이 받은 도구 결과 글, stdout, stderr, requests }.
 * settings = .gemini/settings.json 에 쓸 설정, env = 더할 환경 변수, call = 첫 응답에서 부를 도구 { name, args }(없으면 바로 끝낸다), thinking = 모델이 받은 생각 설정
 */
export async function runGemini({ settings, env = {}, call = null, name = 'hwpx', model = 'gemini-2.5-flash', timeoutMs = 60000 }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gemwire-')); const work = path.join(root, 'work'); const home = path.join(root, 'home');
  fs.mkdirSync(path.join(work, '.gemini'), { recursive: true }); fs.mkdirSync(home);
  fs.writeFileSync(path.join(work, '.gemini/settings.json'), JSON.stringify({ ...settings, privacy: { usageStatisticsEnabled: false }, general: { enableAutoUpdate: false, enableAutoUpdateNotification: false }, security: { ...settings.security, auth: { selectedType: 'gemini-api-key' } } }));
  const out = { declared: null, response: null, requests: 0, thinking: null };
  const srv = http.createServer((req, res) => {
    let raw = ''; req.setEncoding('utf8'); req.on('data', (d) => { raw += d; }); req.on('end', () => {
      out.requests++; let body = {}; try { body = JSON.parse(raw); } catch { /* 글 아님 */ }
      if (/countTokens/.test(req.url)) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ totalTokens: 100 })); }
      const fr = (body.contents || []).flatMap((c) => c.parts || []).filter((p) => p.functionResponse).at(-1)?.functionResponse;
      out.declared ??= (body.tools || []).flatMap((t) => t.functionDeclarations || []).map((f) => f.name);
      out.thinking ??= body.generationConfig?.thinkingConfig || null;
      if (fr) out.response = typeof fr.response?.output === 'string' ? fr.response.output : JSON.stringify(fr.response);
      const part = call && !fr && out.declared.includes(call.name) ? { functionCall: { name: call.name, args: call.args } } : { text: '끝' };
      const answer = { candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }, modelVersion: 'fake' };
      if (/stream/i.test(req.url)) { res.setHeader('content-type', 'text/event-stream'); res.end(`data: ${JSON.stringify(answer)}\n\n`); } else { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(answer)); }
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const child = spawn(process.execPath, [GEMINI_CLI, '--prompt', 'go', '--output-format', 'stream-json', '--extensions', 'none', '--allowed-mcp-server-names', name, '--approval-mode', 'yolo', '--model', model],
    { cwd: work, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...codexEnvironment(process.env), GEMINI_CLI_HOME: home, GEMINI_CLI_TRUST_WORKSPACE: 'true', GEMINI_API_KEY: 'fake-key-for-local-stub', GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${srv.address().port}`, ...(typeof env === 'function' ? env(work) : env) } });
  let stdout = ''; let stderr = ''; child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; }); child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });
  const code = await new Promise((r) => { const t = setTimeout(() => child.kill(), timeoutMs); child.on('exit', (c) => { clearTimeout(t); r(c); }); });
  await new Promise((r) => { srv.closeAllConnections(); srv.close(r); });
  try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 임시 폴더 */ }
  return { ...out, code, stdout, stderr: stderr.slice(-800) };
}
