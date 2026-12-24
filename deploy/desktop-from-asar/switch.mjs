// [hwpx-cowork] 앱이 끝난 뒤 옛 앱 본체(app.asar)를 비켜 놓고 앱을 다시 연다 — move.mjs 가 resources/update 에 두고 띄운다.
//   node switch.mjs <끝나는 앱의 PID> <앱 exe> [앱에 줄 인자…]
// app.asar 가 없으면 Electron 은 resources/app(새 본체)을 연다. 60초 안에 비켜 놓지 못하면 그대로 다시 연다(0.9.2 로 열린다).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const here = import.meta.dirname, [pid, exe, ...args] = process.argv.slice(2);
const running = () => { try { process.kill(Number(pid), 0); return true; } catch (error) { return error.code === 'EPERM'; } };
for (const until = Date.now() + 60000; Date.now() < until; await new Promise(resolve => setTimeout(resolve, 100))) {
  if (running()) continue;   // 앱이 다 끝나기 전에 열면 새 앱이 '이미 켜져 있다'고 보고 스스로 닫힌다
  try { fs.renameSync(path.join(here, '..', 'app.asar'), path.join(here, 'old-body')); break; } catch (error) { if (error.code === 'ENOENT') break; }
}
spawn(exe, args, { detached: true, stdio: 'ignore' }).unref();
