// PATH 에 없는 AI 프로그램(Claude Code · Codex · Antigravity)을 찾는 차례와 연결 프로그램의 찾기. 가짜 파일만 쓰고 실제 AI·모델을 부르지 않는다.
// 목적: 다른 PC 에서 데스크톱 앱·npm 의 다른 폴더·pnpm 등에 설치한 AI 를 '설치되지 않음'으로 보던 것(2026-12-28 보고)을 막는다.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { removeTree } from '../server/fs-safe.js';   // Node 24 의 rmSync 는 한글 폴더에서 죽는다
import { cliFolders } from '../server/cli-update.js';
import { resolveCodexCommand } from '../server/codex-ai.js';
import { resolveClaudeCommand } from '../server/claude-cli-ai.js';
import { resolveGoogleCli } from '../server/google-cli-ai.js';
import { findPrograms } from '../scripts/ai-worker.mjs';
import { choosePrograms, chosenPrograms, loginHint, programEnvironment, registryPath } from '../deploy/web-connector/programs.mjs';

const windows = { skip: process.platform !== 'win32' };
/** 빈 PC: 사용자 폴더 하나와 그 안의 AppData. 파일을 두면 그 경로를 돌려준다 */
function pc(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hwpx 실행기-')), local = path.join(home, 'AppData', 'Local'), roaming = path.join(home, 'AppData', 'Roaming');
  t.after(() => removeTree(home));
  const put = (file, text = '', time = 1000) => { const full = path.isAbsolute(file) ? file : path.join(home, file); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, text); fs.utimesSync(full, time, time); return full; };
  return { home, put, env: { PATH: path.join(home, 'empty'), USERPROFILE: home, LOCALAPPDATA: local, APPDATA: roaming } };
}
const find = { claude: env => resolveClaudeCommand('claude', env), codex: env => resolveCodexCommand('codex', env), agy: env => resolveGoogleCli('antigravity', undefined, env) };

// 설치하는 길마다 PC 를 새로 비우고 그 자리에만 둔다
for (const [name, where, file] of [
  ['claude', '공식 설치', '.local/bin/claude.exe'], ['claude', '데스크톱 앱', 'AppData/Local/Claude-Data/claude_abc/claude-code/2.1.358/30b9c0b19dc4/claude.exe'], ['claude', '데스크톱 앱(앞 꼴)', 'AppData/Roaming/Claude/claude-code/2.1.300/claude.exe'],
  ['claude', '스토어 앱', 'AppData/Local/Packages/Claude_abc/LocalCache/Roaming/Claude/claude-code/2.1.300/claude.exe'], ['claude', 'VS Code 확장', '.vscode/extensions/anthropic.claude-code-2.1.358-win32-x64/resources/native-binary/claude.exe'], ['claude', 'winget', 'AppData/Local/Microsoft/WinGet/Links/claude.exe'],
  ['codex', '공식 단독 설치', 'AppData/Local/Programs/OpenAI/Codex/bin/codex.exe'], ['codex', '데스크톱 앱', 'AppData/Local/OpenAI/Codex/bin/0123abcd/codex.exe'], ['codex', 'VS Code 확장', '.vscode/extensions/openai.chatgpt-26.5-win32-x64/bin/windows-x86_64/codex.exe'], ['codex', 'scoop', 'scoop/shims/codex.exe'], ['codex', 'bun', '.bun/bin/codex.exe'],
  ['agy', '공식 설치', 'AppData/Local/agy/bin/agy.exe'], ['agy', '홈의 .gemini', '.gemini/bin/agy.exe'], ['agy', 'winget', 'AppData/Local/Microsoft/WinGet/Links/agy.exe'],
]) test(`PATH 에 없어도 찾는다 — ${name} · ${where}`, windows, async t => {
  const { env, put } = pc(t); await assert.rejects(find[name](env), /찾지 못했습니다/);
  const full = put(file); assert.deepEqual(await find[name](env), { file: full, args: [] });
});

test('npm 의 다른 폴더(.npmrc prefix)·nvm·Volta·pnpm 으로 설치한 것은 .cmd 대신 그 패키지의 파일을 띄운다', windows, async t => {
  for (const [folder, setup] of [['D/npm global', pcx => pcx.put('.npmrc', `registry=x\nprefix = ${path.join(pcx.home, 'D', 'npm global')}\n`)], ['AppData/Roaming/nvm/v24.1.0', () => {}], ['AppData/Local/Volta/tools/image/packages/@openai/codex', () => {}]]) {
    const one = pc(t); setup(one); one.put(folder + '/codex.cmd'); const entry = one.put(folder + '/node_modules/@openai/codex/bin/codex.js');
    assert.deepEqual(await find.codex(one.env), { file: process.execPath, args: [entry] }, folder);
  }
  const two = pc(t), at = 'AppData/Local/pnpm/', cmd = pkg => `@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\global\\5\\node_modules\\${pkg}" %*\r\n)\r\n`;
  two.put(at + 'codex.cmd', cmd('@openai\\codex\\bin\\codex.js')); two.put(at + 'claude.cmd', cmd('@anthropic-ai\\claude-code\\bin\\claude.exe'));
  await assert.rejects(find.codex(two.env), /찾지 못했습니다/, '가리키는 파일이 없으면 쓰지 않는다');
  const js = two.put(at + 'global/5/node_modules/@openai/codex/bin/codex.js'), exe = two.put(at + 'global/5/node_modules/@anthropic-ai/claude-code/bin/claude.exe');
  assert.deepEqual(await find.codex(two.env), { file: process.execPath, args: [js] }); assert.deepEqual(await find.claude(two.env), { file: exe, args: [] });
  const other = pc(t); other.put(at + 'codex.cmd', cmd('evil\\x.js')); other.put(at + 'global/5/node_modules/evil/x.js'); await assert.rejects(find.codex(other.env), /찾지 못했습니다/, '다른 패키지를 가리키는 codex.cmd 는 쓰지 않는다');
});

test('PATH 가 먼저이고, 앱 폴더가 여럿이면 가장 새것을 쓰며, 직접 지정한 경로는 바꾸지 않는다', windows, async t => {
  const { home, env, put } = pc(t), bin = 'AppData/Local/OpenAI/Codex/bin/';
  put(bin + 'ffff/codex.exe', '', 1000); const now = put(bin + 'aaaa/codex.exe', '', 2000); put(bin + 'bbbb/rg.exe', '', 3000);
  assert.equal((await find.codex(env)).file, now);
  const own = put('own/codex.exe'); assert.equal((await find.codex({ ...env, PATH: `"${path.dirname(own)}"` })).file, own, '따옴표로 싼 PATH 도');
  await assert.rejects(resolveCodexCommand(path.join(home, 'none', 'codex.exe'), env), { code: 'CODEX_NOT_FOUND' });
  assert.deepEqual([...cliFolders('other-tool', env)], [env.PATH], '모르는 이름은 PATH 만'); assert.deepEqual([...cliFolders('codex', { PATH: '' }, 'win32')], []);
});

test('macOS·Linux 는 그쪽 설치 자리를 본다', t => {
  const { home, put } = pc(t); put('.nvm/versions/node/v24.1.0/bin/codex'); put('.bun/bin/claude'); put('.local/bin/agy');
  const env = { PATH: '', HOME: home };
  const mine = name => [...cliFolders(name, env, 'darwin')].filter(folder => folder.startsWith(home));
  assert.deepEqual([mine('codex'), mine('claude'), mine('agy')], [[path.join(home, '.nvm/versions/node/v24.1.0/bin')], [path.join(home, '.bun/bin')], [path.join(home, '.local/bin')]]);
});

// 크롬·탐색기는 켤 때의 PATH 를 물려준다 — 그 뒤 설치한 프로그램의 자리는 레지스트리에만 있다
test('레지스트리의 최신 PATH 를 더한다(한글 Windows 의 글자도), API 키는 넘기지 않는다', windows, () => {
  const korean = Buffer.concat([Buffer.from('\r\nHKEY_CURRENT_USER\\Environment\r\n    Path    REG_EXPAND_SZ    %USERPROFILE%\\bin;C:\\Users\\'), Buffer.from([0xc8, 0xab, 0xb1, 0xe6, 0xb5, 0xbf]), Buffer.from('\\bin;%NOPE%\\x\r\n\r\n')]);
  const run = (_exe, args) => ({ stdout: args[1].startsWith('HKCU') ? korean : Buffer.from('    Path    REG_SZ    C:\\Windows\r\n') });
  assert.deepEqual(registryPath({ UserProfile: 'C:\\Users\\a' }, run), ['C:\\Users\\a\\bin', 'C:\\Users\\홍길동\\bin', '%NOPE%\\x', 'C:\\Windows']);
  assert.deepEqual(registryPath({}, () => ({ stdout: null })), []);
  const env = programEnvironment({ Path: 'C:\\A;c:\\a', HWPX_AI_REGISTRY: '0', ANTHROPIC_API_KEY: 'k', npm_config_prefix: 'D:\\npm', npm_config_cache: 'x', CLAUDECODE: '1', KEEP: 'y' });
  assert.deepEqual(Object.keys(env).sort(), ['KEEP', 'Path', 'npm_config_prefix']); assert.equal(env.Path.split(';').filter(x => x.toLowerCase() === 'c:\\a').length, 1);
});

test('끌어다 놓은 실행 파일을 기억하고, 다른 파일은 받지 않는다', windows, t => {
  const { home, put } = pc(t), at = path.join(home, 'connector'), codex = put('어딘가/codex.exe'), agy = put('어딘가/agy.exe');
  assert.deepEqual(choosePrograms(at, [codex], () => true), ['Codex']); assert.deepEqual(choosePrograms(at, [agy], () => true), ['Antigravity']);
  assert.deepEqual(chosenPrograms(at), { codex, antigravity: agy });
  for (const bad of [put('어딘가/cmd.exe'), path.join(home, '없음', 'codex.exe'), path.dirname(codex)]) assert.throws(() => choosePrograms(at, [bad]), /실행 파일이 아닙니다/);
  assert.throws(() => choosePrograms(at, [put('깨짐/codex.exe', 'x')]), /CLI 가 아닙니다/, '실행되지 않는 파일은 기억하지 않는다');
  fs.unlinkSync(codex); assert.deepEqual(chosenPrograms(at), { antigravity: agy }, '지워진 파일은 잊는다');
});

test('이름만으로 켜지지 않는 프로그램의 로그인 안내는 전체 경로로 적는다', windows, t => {
  const { put } = pc(t), file = put('app/claude.exe'), env = { PATH: 'C:\\none', HWPX_AI_REGISTRY: '0' }, line = 'claude auth login 으로 로그인해 주세요.';
  assert.equal(loginHint(line, { file }, env), `"${file}" auth login 으로 로그인해 주세요.`);
  assert.equal(loginHint(line, { file }, { ...env, PATH: path.dirname(file) }), line); assert.equal(loginHint(line, null, env), line);
});

test('지정한 파일이 깨졌으면 스스로 찾은 것을 쓴다', windows, async t => {
  const { home, env, put } = pc(t), broken = put('깨짐/codex.exe', 'x'), good = path.join(home, 'good', 'codex.exe'); fs.mkdirSync(path.dirname(good)); fs.copyFileSync(process.execPath, good);
  const found = await findPrograms({ codex: broken }, { ...env, PATH: path.dirname(good), SystemRoot: process.env.SystemRoot });
  assert.deepEqual(found, { 'claude-code': null, codex: { file: good, version: process.versions.node, chosen: false }, antigravity: null });
});
