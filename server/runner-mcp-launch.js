// 개인 MCP(stdio) 하나를 띄운다(2026-12-23 — server/runner-personal.js, Codex 용). 인자: <설정 파일> <이름>
// 명령·인자·환경 값(키가 들 수 있다)을 Codex 의 명령줄이나 Codex 자신의 환경에 싣지 않으려고, 실행 폴더의 비공개 파일에서 읽어 그 서버에만 준다. 입출력은 그대로 잇는다
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const [file, name] = process.argv.slice(2);
try {
  const s = JSON.parse(fs.readFileSync(file, 'utf8'))[name];
  const env = { ...process.env, ...s.env }; for (const k of Object.keys(env)) if (/^HWPX_(COWORK|CODEX|PERSONAL)_/i.test(k)) delete env[k];
  // Windows 의 npx·uvx 같은 .cmd 는 셸로만 뜬다 — Codex 처럼 이름을 풀어 준다
  const win = process.platform === 'win32'; const cmd = win && !/\.(exe|com)$/i.test(s.command);
  const quote = (x) => (/^[\w@%+=:,./\\-]+$/.test(x) ? x : `"${String(x).replace(/"/g, '""')}"`);
  const child = cmd ? spawn([s.command, ...s.args].map(quote).join(' '), { env, cwd: s.cwd || undefined, stdio: 'inherit', shell: true, windowsHide: true }) : spawn(s.command, s.args, { env, cwd: s.cwd || undefined, stdio: 'inherit', windowsHide: true });
  child.on('error', () => { process.exitCode = 1; }); child.on('close', (code) => process.exit(code ?? 1));
} catch { process.stderr.write('개인 MCP 를 시작하지 못했습니다\n'); process.exitCode = 1; }
