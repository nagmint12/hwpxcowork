// 웹 편집기의 PC 연결 프로그램 묶기 — ZIP 하나. 웹 편집기와 판이 늘 같도록 사이트를 지을 때 함께 만들어 사이트에 싣는다(deploy/github-pages/build-personal.mjs).
//   node deploy/web-connector/build.mjs [출력 폴더]      결과: <출력 폴더>/HwpxCowork-Web-AI-<판>.zip 과 풀어 놓은 폴더
// 실행기는 설치 앱과 같은 코드(scripts/ai-worker.mjs)를 파일 몇 개로 묶는다. Windows 에서는 함께 넣은 node.exe(설치 앱과 같은 판)로 켜고, macOS·Linux 는 그 기기의 Node.js 22 이상을 쓴다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, '../..');
const require = createRequire(path.join(root, 'package.json')), JSZip = require('jszip');
const pages = createRequire(path.join(root, 'deploy/github-pages/build-worker.mjs'));
const { build } = await import(pathToFileURL(pages.resolve('esbuild')).href);
// 공식 배포본에서 받아 해시를 맞춰 본다(판을 바꾸면 https://nodejs.org/dist/v<판>/SHASUMS256.txt 의 win-x64.zip 값으로)
const NODE = { version: '24.22.2', sha256: 'ca1bff5d8ead13c9f2ea404a176db46bd430704d5b5113734049fa365e7799e2' };
async function nodeRuntime() {
  const name = `node-v${NODE.version}-win-x64`, cached = path.join(os.tmpdir(), name + '.zip'), good = bytes => crypto.createHash('sha256').update(bytes).digest('hex') === NODE.sha256;
  let bytes = fs.existsSync(cached) ? fs.readFileSync(cached) : null;
  if (!bytes || !good(bytes)) {
    const response = await fetch(`https://nodejs.org/dist/v${NODE.version}/${name}.zip`); if (!response.ok) throw Error('Node.js 를 받지 못했습니다: ' + response.status);
    bytes = Buffer.from(await response.arrayBuffer()); if (!good(bytes)) throw Error('받은 Node.js 의 해시가 다릅니다'); fs.writeFileSync(cached, bytes);
  }
  const zip = await JSZip.loadAsync(bytes);
  return Promise.all(['node.exe', 'LICENSE'].map(async file => [file, await zip.file(`${name}/${file}`).async('nodebuffer')]));
}
export async function buildConnector(out, { keepFolder = false, withRuntime = true } = {}) {
const version = JSON.parse(fs.readFileSync(path.join(root, 'deploy/desktop/package.json'), 'utf8')).version;
const NAME = `HwpxCowork-Web-AI-${version}`, dir = path.join(out, NAME);
if (fs.existsSync(dir)) { if (fs.lstatSync(dir).isSymbolicLink()) throw Error('접합에는 쓰지 않습니다'); fs.rmSync(dir, { recursive: true }); }
fs.mkdirSync(path.join(dir, 'runner'), { recursive: true });

const read = file => fs.readFileSync(file, 'utf8');
const common = { bundle: true, format: 'esm', platform: 'node', target: 'node22', legalComments: 'eof', charset: 'utf8', logLevel: 'error', absWorkingDir: root, nodePaths: [path.join(root, 'node_modules')],
  external: ['bufferutil', 'utf-8-validate'], banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } };
const inputs = new Set(), bundle = async options => { for (const file of Object.keys((await build({ ...common, metafile: true, ...options })).metafile.inputs)) inputs.add(file); };
// 실행기 안에 함께 묶인 codex-mcp.js 는 따로 시작하지 않는다(같은 파일이 되면 제 시작 줄이 돈다)
const quiet = alone => [{ name: 'no-second-main', setup(b) { b.onLoad({ filter: /[\\/]server[\\/](codex-mcp|runner-mcp-launch)\.js$/ }, args => ({ contents: alone ? read(args.path).replace(/^if \(process\.argv\[1\].*$/m, '') : read(args.path), loader: 'js' })); } }];
await bundle({ entryPoints: [path.join(here, 'host.mjs')], outfile: path.join(dir, 'host.mjs') });
for (const entries of [['scripts/ai-worker.mjs'], ['server/codex-mcp.js', 'server/runner-mcp-launch.js']]) await bundle({
  entryPoints: entries.map(f => ({ in: path.join(root, f), out: path.basename(f).replace(/\.m?js$/, '') })), outdir: path.join(dir, 'runner'),
  plugins: quiet(entries.length === 1) });
fs.renameSync(path.join(dir, 'runner/ai-worker.js'), path.join(dir, 'runner/ai-worker.mjs'));
fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'hwpx-cowork-web-ai', version, private: true, type: 'module' }, null, 2) + '\n');
fs.writeFileSync(path.join(dir, 'AI 연결 시작.cmd'), ['@echo off', 'chcp 65001 >nul', 'title HWPX Cowork AI', 'set "NODE_OPTIONS="',
  'if not exist "%~dp0host.mjs" (echo ZIP 압축을 먼저 푼 뒤 실행하세요. & pause & exit /b 1)',
  '"%~dp0runtime\\node.exe" "%~dp0host.mjs" %*', 'if errorlevel 1 pause', ''].join('\r\n'));
fs.writeFileSync(path.join(dir, 'start.sh'), '#!/bin/sh\nunset NODE_OPTIONS\ncd "$(dirname "$0")" && exec node host.mjs "$@"\n');
fs.writeFileSync(path.join(dir, '읽어 주세요.txt'), '\ufeff' + [`HWPX Cowork 웹 AI 연결 ${version}`, '',
  '웹 편집기(https://nagmint12.github.io/hwpxcowork/)에서 내 PC의 Claude Code·Codex·Antigravity를 쓰게 해 줍니다.', '',
  '준비', '  Claude Code, Codex, Antigravity CLI 가운데 쓸 것을 설치하고 내 계정으로 로그인합니다.', '     Claude Code: claude auth login     Codex: codex login     Antigravity: agy', '     Windows의 Codex 데스크톱 앱에 로그인해 두었으면 따로 설치하지 않아도 됩니다.', '',
  '설치했는데 [PC에 설치되지 않음]으로 나오면', '  보통 설치하는 자리는 스스로 찾습니다. 다른 자리에 두었으면 그 실행 파일(claude.exe, codex.exe, agy.exe)을', '  [AI 연결 시작.cmd] 위로 끌어다 놓으세요. 한 번 하면 기억합니다.', '',
  '쓰기', '  1. ZIP 압축을 풀고 [AI 연결 시작.cmd]를 두 번 누릅니다. (macOS·Linux: Node.js 22 이상을 설치하고 sh start.sh)', '  2. 웹 편집기가 열립니다. 브라우저가 ‘이 기기의 다른 앱 및 서비스에 액세스’를 물으면 [허용]을 누릅니다.', '  3. [실행기 관리]에서 쓸 AI의 [켜기]를 누릅니다.', '',
  '알아 두기', '  - 검은 창을 닫으면 연결이 끝납니다. 쓰는 동안 열어 두세요.', '  - 웹 편집기 탭을 모두 닫으면 AI도 꺼집니다.', '  - Chrome·Edge·Brave에서 쓰세요. Safari에서는 연결되지 않습니다.',
  '  - 문서는 브라우저에 있고, 이 프로그램은 문서를 따로 저장하지 않습니다. AI에게 맡긴 요청의 글·문서 내용·첨부는 이 프로그램을 거쳐 고른 AI 회사로 갑니다.', '  - AI가 만든 파일과 실행 기록은 내 홈 폴더의 hwpx-cowork-web 폴더에 남습니다.', ''].join('\r\n'));
for (const [from, to] of [['LICENSE', 'LICENSE.txt'], ['NOTICE.md', 'NOTICE.md']]) if (fs.existsSync(path.join(root, from))) fs.copyFileSync(path.join(root, from), path.join(dir, to));

// 묶인 남의 코드의 라이선스 고지
const packages = new Map();
for (const file of inputs) {
  const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file.split(path.sep).join('/')); if (!m || packages.has(m[1])) continue;
  const base = path.resolve(root, m[1]), info = JSON.parse(read(path.join(base, 'package.json')));
  const text = fs.readdirSync(base).filter(n => /^(?:licen[cs]e|notice|copying)/i.test(n)).map(n => read(path.join(base, n)).trim()).join('\n\n');
  if (!info.license && !text) throw Error('라이선스를 확인하세요: ' + info.name);
  packages.set(m[1], `${info.name} ${info.version} — ${typeof info.license === 'string' ? info.license : info.license?.type || ''}\n${text}`);
}
fs.writeFileSync(path.join(dir, 'THIRD-PARTY-LICENSES.txt'), [...packages.values()].sort().join('\n\n' + '-'.repeat(72) + '\n\n') + '\n');

// 파일에 이 PC 의 경로가 남지 않았는지 본다
const files = []; const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(p); } }; walk(dir);
for (const file of files) { const text = read(file); for (const mark of [root, root.split(path.sep).join('/'), root.split(path.sep).join('\\\\')]) if (text.includes(mark)) throw Error('빌드 PC 의 경로가 남았습니다: ' + path.relative(dir, file)); }
if (withRuntime) { fs.mkdirSync(path.join(dir, 'runtime')); for (const [file, bytes] of await nodeRuntime()) { fs.writeFileSync(path.join(dir, 'runtime', file), bytes); files.push(path.join(dir, 'runtime', file)); } }
const zip = new JSZip();
for (const file of files) zip.file(`${NAME}/${path.relative(dir, file).split(path.sep).join('/')}`, fs.readFileSync(file), { date: new Date('2026-01-01T00:00:00Z'), createFolders: false, unixPermissions: file.endsWith('.sh') ? 0o755 : 0o644 });
const target = path.join(out, NAME + '.zip'), bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 }, platform: 'UNIX' });
fs.writeFileSync(target, bytes);
if (!keepFolder) fs.rmSync(dir, { recursive: true });
return { name: NAME + '.zip', zip: target, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), files: files.length };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(await buildConnector(path.resolve(process.argv[2] || path.join(root, 'artifacts/web-connector')), { keepFolder: true })));
