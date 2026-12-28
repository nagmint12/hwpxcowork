// PATH 에 없는 Codex 자리(Windows) — 실행기(codex-ai.js)와 웹 편집기의 PC 연결 프로그램(deploy/web-connector/host.mjs)이 함께 쓴다.
// Codex 데스크톱 앱은 codex.exe 를 %LOCALAPPDATA%\OpenAI\Codex\bin\<판마다 다른 이름>\ 에 두고 PATH 에 넣지 않는다(2026-12-28 두 PC 에서 확인).
// 로그인(~/.codex)은 앱과 CLI 가 함께 쓴다. macOS 앱 안의 자리는 확인하지 못해 넣지 않았다.
import fs from 'node:fs';
import path from 'node:path';

/** codex.exe 가 실제로 있는 폴더 — 공식 단독 설치, 그다음 데스크톱 앱(가장 새것부터). 이름을 고정하지 않는다(앱이 업데이트되면 바뀐다) */
export function codexFolders(env = process.env, platform = process.platform) {
  const local = Object.entries(env).find(([key]) => key.toLowerCase() === 'localappdata')?.[1];
  if (platform !== 'win32' || !local) return [];
  const made = folder => { try { const s = fs.statSync(path.join(folder, 'codex.exe')); return s.isFile() ? s.mtimeMs : null; } catch { return null; } };
  const bin = path.join(local, 'OpenAI', 'Codex', 'bin');
  let names = []; try { names = fs.readdirSync(bin); } catch { /* 앱이 없는 PC */ }
  const app = [bin, ...names.map(name => path.join(bin, name))].map(folder => ({ folder, time: made(folder) })).filter(x => x.time != null).sort((a, b) => b.time - a.time);
  return [path.join(local, 'Programs', 'OpenAI', 'Codex', 'bin')].filter(folder => made(folder) != null).concat(app.map(x => x.folder));
}
