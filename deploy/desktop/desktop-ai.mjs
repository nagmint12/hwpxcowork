// [hwpx-cowork 2026-12-02] 데스크톱 앱에서 공식 CLI 준비·구독 로그인을 담당한다. 모델 요청·문서 작업을 하지 않는다.
// Codex · Claude Code · Gemini CLI · Antigravity(`agy -p`) 모두 status · install 을 지원한다. login 은 Codex · Claude Code 만 —
// Google 두 CLI 는 물음에 답해야 하는 화면이라 앱이 명령 창을 열어 준다(host.mjs openLogin — locate 로 실행 파일 자리를 받는다, 2026-12-31).
import path from 'node:path';
import { spawn } from 'node:child_process';
import os from 'node:os';
import { desktopCliPackages, desktopAiSupport, ANTIGRAVITY_INSTALLERS } from './cli-versions.mjs';
import { checkCodex, resolveCodexCommand } from '../../server/codex-ai.js';
import { checkClaudeCode, resolveClaudeCommand } from '../../server/claude-cli-ai.js';
import { GoogleCliProposer, resolveGoogleCli } from '../../server/google-cli-ai.js';

const opt = key => process.argv[process.argv.indexOf(key) + 1];
const provider = opt('--provider'); const action = opt('--action');
const google = ['gemini-cli', 'antigravity'].includes(provider);
if (!['codex', 'claude-code', 'gemini-cli', 'antigravity'].includes(provider) || !['status', 'login', 'install', 'locate'].includes(action)) {
  throw new Error('지원하지 않는 AI 연결 작업입니다.');
}
const support = desktopAiSupport(process.platform, os.release());
if (!support.available) throw new Error(support.message);
const command = provider === 'codex' ? 'codex' : provider === 'claude-code' ? 'claude' : provider === 'gemini-cli' ? 'gemini' : 'agy';

if (action === 'status') {
  if (google) console.log(JSON.stringify(await new GoogleCliProposer({ provider }).check()));
  else console.log(JSON.stringify(await (provider === 'codex' ? checkCodex : checkClaudeCode)({ command })));
} else if (action === 'locate') {
  const launch = await (google ? resolveGoogleCli(provider, command) : provider === 'codex' ? resolveCodexCommand(command) : resolveClaudeCommand(command));
  console.log(JSON.stringify({ file: launch.file, args: launch.args || [] }));
} else {
  let file; let args;
  if (action === 'install') {
    if (provider === 'antigravity') {
      if (process.platform === 'win32') {
        file = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `irm ${ANTIGRAVITY_INSTALLERS.win32} | iex`];
      } else {
        file = '/bin/sh';
        args = ['-c', `curl -fsSL ${ANTIGRAVITY_INSTALLERS.posix} | bash`];
      }
    } else {
      const npm = path.resolve(path.dirname(process.execPath), process.platform === 'win32' ? 'node_modules/npm/bin/npm-cli.js' : '../lib/node_modules/npm/bin/npm-cli.js');
      file = process.execPath;
      args = [npm, 'install', '--global', '--prefix', opt('--prefix'), '--registry=https://registry.npmjs.org', '--no-audit', '--no-fund', desktopCliPackages(process.platform, os.release())[provider]];
    }
  } else {
    if (google) throw new Error('Google 계정 로그인은 명령 창에서 합니다.');
    else {
      const launch = await (provider === 'codex' ? resolveCodexCommand : resolveClaudeCommand)(command);
      file = launch.file; args = [...launch.args, ...(provider === 'codex' ? ['login'] : ['auth', 'login'])];
    }
  }
  const child = spawn(file, args, { env: process.env, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true, detached: process.platform !== 'win32' });
  const stop = () => { try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch {} };
  if (process.connected) { process.on('message', m => { if (m === 'stop') stop(); }); process.once('disconnect', stop); }
  process.on('SIGTERM', stop);
  child.stdout.pipe(process.stdout); child.stderr.pipe(process.stderr);
  child.once('error', () => { console.error('공식 AI 연결 프로그램을 시작하지 못했습니다.'); process.exitCode = 1; if (process.connected) process.disconnect(); });
  child.once('exit', code => { process.exitCode = code ?? 1; if (process.connected) process.disconnect(); });
}
if (['status', 'locate'].includes(action) && process.connected) process.disconnect();
