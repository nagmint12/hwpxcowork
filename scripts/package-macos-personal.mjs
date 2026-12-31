#!/usr/bin/env node
// Mac 앱(Hwpx Cowork — macOS 12.1 이상, Intel·Apple Silicon 공용)을 만든다. Windows 앱(scripts/package-windows-desktop.mjs)과 같은 묶음:
//   앱 = deploy/desktop(Electron 43 — macOS 12 를 지원하는 마지막 판) + personal-lite 묶음(서버·편집기·office) + 공식 Node 22(macOS 11 이상)
// 2026-12-19 다시 씀(사용자 지시 '12.1에서 실행가능하게 해줘' — 11-14 판은 office·앱 묶기·실행기 창 이전 것이었다):
//   - office(Word·PowerPoint·PDF)를 싣는다. Excel 계산 엔진(xlsx-sidecar, Rust)은 macOS 시스템 라이브러리(CoreFoundation)를 써서
//     이 Windows PC 에서 Mac 용으로 빌드할 수 없다 — Mac 판에는 없고 Excel 편집 화면이 꺼진다(server/office-host.js 가 엔진이 있을 때만 켠다).
//   - Windows 전용 실행 파일(*.exe·*.dll)은 묶음에서 뺀다.
//   - 앱 코드 사본에 Mac 판 고침(scripts/macos-desktop-patches.mjs — GitHub 패치 끔·macOS 12 의 AI 실행기 판정)을 넣는다.
//   - 앱 묶기(scripts/bundle-app.mjs)는 Windows 판과 같다.
// 서명은 ad-hoc(Developer ID·Apple 공증 아님). 실제 Mac 실행은 이 스크립트가 확인하지 못한다.
//
//   node scripts/package-macos-personal.mjs [--out artifacts/personal-macos-<날짜>] [--arch universal|x64|arm64]
//                                           [--tools <패키징 도구 폴더>] [--esbuild <esbuild 폴더>] [--no-office] [--no-bundle-server]
//                                           [--studio-dir <studio dist>] [--engine-pkg <rhwp pkg>] [--app-version 1.0.1]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import JSZip from 'jszip';
import { MACOS_COMPAT } from '../deploy/macos-compat.mjs';
import { auditMacBinaries } from './macos-binary-audit.mjs';
import { mergeMacApps } from './macos-universal.mjs';
import { auditDesktopProduct } from './desktop-product-audit.mjs';
import { stageDesktopDrive } from './stage-desktop-drive.mjs';
import { applyMacDesktopPatches, MAC_DOCUMENT_INFO } from './macos-desktop-patches.mjs';
import { findNpmCli } from '../deploy/portable/common/npm-location.mjs';
import { assertFontDistributionTree, assertFontDistributionZip } from './rhwp-original-font-policy.mjs';
import { RUNNER_PAYLOAD_FILES } from '../deploy/desktop/runners.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const stamp = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' }).replaceAll('-', '');
const KNOWN = new Set(['--out', '--arch', '--tools', '--esbuild', '--studio-dir', '--engine-pkg', '--no-office', '--no-bundle-server', '--app-version']);
const WITH_VALUE = new Set(['--out', '--arch', '--tools', '--esbuild', '--studio-dir', '--engine-pkg', '--app-version']);
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!KNOWN.has(a)) throw Error('모르는 인자: ' + a);
  if (WITH_VALUE.has(a)) i++;
}
const value = (flag, fallback) => { const i = process.argv.indexOf(flag); return i < 0 ? fallback : process.argv[i + 1]; };
const out = path.resolve(value('--out', path.join(root, 'artifacts', `personal-macos-${stamp}`)));
const requested = value('--arch', 'universal').split(',');
if (requested.some(arch => !['universal', 'arm64', 'x64'].includes(arch))) throw Error('지원하지 않는 아키텍처');
const archs = requested.includes('universal') ? ['x64', 'arm64'] : requested;
const studioDir = path.resolve(value('--studio-dir', path.join(root, 'studio/dist')));
const enginePkg = path.resolve(value('--engine-pkg', path.join(root, 'vendor/rhwp/pkg')));
const ELECTRON = MACOS_COMPAT.electron; const NODE = MACOS_COMPAT.node; const PACKAGER = '20.3.0';
// --app-version: Mac 앱만 따로 고쳐 낼 때의 판(2026-12-31 — Windows 앱의 판은 deploy/desktop/package.json 그대로)
const version = value('--app-version', JSON.parse(fs.readFileSync(path.join(root, 'deploy/desktop/package.json'))).version);
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('판 번호는 1.2.3 꼴이어야 합니다: ' + version);
if (!out.startsWith(path.join(root, 'artifacts') + path.sep)) throw Error('출력은 artifacts 아래에 두세요.');
if (fs.existsSync(out) && fs.readdirSync(out).length) throw Error('이전 앱을 덮어쓰지 않고 새 출력 폴더에 빌드하세요.');
const cache = path.join(os.tmpdir(), 'hwpx-cowork-macos-runtime');
fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(cache, { recursive: true });
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const log = (text) => console.log(`[macos-app] ${text}`);
function run(command, args, opts = {}) {
  const r = spawnSync(command, args, { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.error || r.status !== 0) throw new Error(`${path.basename(command)} 실패: ${(r.stderr || r.stdout || r.error?.message || '').slice(-3000)}`);
  return r.stdout;
}
async function get(url) { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status}: ${url}`); return Buffer.from(await r.arrayBuffer()); }
async function verified(url, hash) {
  const file = path.join(cache, url.split('/').pop());
  if (fs.existsSync(file) && sha(fs.readFileSync(file)) === hash) return file;
  const bytes = await get(url); if (sha(bytes) !== hash) throw new Error('공식 SHA-256 불일치: ' + url);
  fs.writeFileSync(file, bytes); return file;
}
function put(file, bytes, mode = 0o644) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes, { mode }); }
async function extractZip(file, destination, filter = () => true, rename = (n) => n) {
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  for (const e of Object.values(zip.files)) {
    if (e.dir || !filter(e.name)) continue;
    const dst = path.resolve(destination, rename(e.name));
    if (!dst.startsWith(path.resolve(destination) + path.sep)) throw new Error('안전하지 않은 ZIP 경로');
    put(dst, await e.async('nodebuffer'), (e.unixPermissions || 0o644) & 0o777);
  }
}
function nodeFiles(file, destination) {
  const bytes = gunzipSync(fs.readFileSync(file));
  for (let at = 0; at + 512 < bytes.length;) {
    const h = bytes.subarray(at, at + 512); if (h.every(b => b === 0)) break;
    const text = (start, length) => h.subarray(start, start + length).toString().replace(/\0.*$/, '');
    const name = text(0, 100); const prefix = text(345, 155);
    const full = prefix ? prefix + '/' + name : name;
    const size = parseInt(text(124, 12).trim() || '0', 8); const mode = parseInt(text(100, 8).trim() || '644', 8);
    const rel = full.replace(/^[^/]+\//, '');
    if ((h[156] === 0 || h[156] === 48) && (rel === 'bin/node' || rel.startsWith('lib/node_modules/npm/') || rel === 'LICENSE')) {
      const dst = path.resolve(destination, rel);
      if (!dst.startsWith(path.resolve(destination) + path.sep)) throw new Error('안전하지 않은 tar 경로');
      put(dst, bytes.subarray(at + 512, at + 512 + size), mode & 0o777);
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (!fs.existsSync(path.join(destination, 'bin/node')) || !fs.existsSync(path.join(destination, 'lib/node_modules/npm/bin/npm-cli.js'))) throw new Error('Node 또는 npm 누락');
}
function tree(dir) {
  const entries = [];
  const visit = (rel = '') => { for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const name = rel ? `${rel}/${e.name}` : e.name; const file = path.join(dir, name); const stat = fs.lstatSync(file);
    if (stat.isSymbolicLink()) entries.push({ name, link: fs.readlinkSync(file).replaceAll('\\', '/'), mode: 0o120777 });
    else if (stat.isDirectory()) visit(name);
    else {
      // Windows에서는 stat.mode에 POSIX 실행 비트가 없으므로 Mach-O·shebang 형식으로 결정한다.
      const head = Buffer.alloc(4); const fd = fs.openSync(file, 'r');
      try { fs.readSync(fd, head, 0, 4, 0); } finally { fs.closeSync(fd); }
      const macho = ['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe', 'bebafeca', 'cafebabf', 'bfbafeca'].includes(head.toString('hex'));
      const executable = macho || head.subarray(0, 2).toString() === '#!';
      entries.push({ name, file, mode: executable ? 0o100755 : 0o100644 });
    }
  } };
  visit(); return entries;
}
async function archiveApp(appDir, file, readme, metadata) {
  const zip = new JSZip();
  for (const e of tree(appDir)) zip.file(`Hwpx Cowork.app/${e.name}`, e.link ?? fs.readFileSync(e.file), { unixPermissions: e.mode, createFolders: true });
  zip.file('먼저 읽어주세요.txt', '\ufeff' + readme, { unixPermissions: 0o100644 });
  zip.file('BUILD-INFO.json', JSON.stringify(metadata, null, 2) + '\n', { unixPermissions: 0o100644 });
  const bytes = await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  await assertFontDistributionZip(bytes);
  fs.writeFileSync(file, bytes); return { bytes: bytes.length, sha256: sha(bytes), files: Object.values(zip.files).filter(e => !e.dir).length };
}

// ── 1. 패키징 도구 ──
const tools = path.resolve(value('--tools', path.join(out, 'tools')));
if (!fs.existsSync(path.join(tools, 'node_modules/@electron/packager/package.json'))) {
  log('패키징 도구 준비…');
  run(process.execPath, [findNpmCli(), 'install', '--prefix', tools, '--no-audit', '--no-fund', '--ignore-scripts', `@electron/packager@${PACKAGER}`], { stdio: 'inherit' });
}
const requireTools = createRequire(path.join(tools, 'package.json'));
const { packager } = await import(pathToFileURL(requireTools.resolve('@electron/packager')).href);

// ── 2. 앱 코드(deploy/desktop)를 한 번 고정해 쓴다 — 두 CPU 가 같은 앱 코드(같은 ASAR 무결성 값)를 쓰게 ──
const desktopSource = path.join(out, 'desktop-source');
fs.cpSync(path.join(root, 'deploy/desktop'), desktopSource, { recursive: true, errorOnExist: true, force: false });
{ const file = path.join(desktopSource, 'package.json'); const text = fs.readFileSync(file, 'utf8'); fs.writeFileSync(file, text.replace(/("version": )"[^"]+"/, (_, key) => key + JSON.stringify(version))); }
for (const need of ['start.mjs', 'main.mjs', 'host.mjs', 'runners.mjs', 'runners.html', 'runners.js', 'runners.css', 'preload.cjs', 'mode.mjs', 'desktop-ai.mjs', 'cli-versions.mjs', 'server-console.html', 'server-console.css', 'server-console.js', 'editor-preload.cjs', 'office-files.mjs', 'reset-profile.mjs', 'patch-update.mjs', 'file-swap.mjs']) {
  if (!fs.existsSync(path.join(desktopSource, need))) throw new Error('앱 코드에 빠진 파일: deploy/desktop/' + need);
}

// ── 3. 서버·편집기 묶음(personal-lite) ──
const stage = path.join(out, 'payload-source');
const inputs = [...(process.argv.includes('--studio-dir') ? ['--studio-dir', studioDir] : []), ...(process.argv.includes('--engine-pkg') ? ['--engine-pkg', enginePkg] : [])];
const officeCli = path.join(root, 'vendor/genoffice/packages/cli/dist/genoffice.cjs');
const withOffice = !process.argv.includes('--no-office') && fs.existsSync(officeCli);
if (withOffice) inputs.push('--with-office');
log(withOffice ? 'office 문서 기능(GenOffice 번들) 싣기 — Excel 계산 엔진은 Mac 용이 없어 뺀다' : 'office 문서 기능 없이 묶음');
log('서버·편집기 묶음(personal-lite) 만들기…');
run(process.execPath, ['scripts/package-portable.mjs', '--target', 'personal-lite', '--out', stage, ...inputs], { stdio: 'inherit' });
const lite = JSON.parse(fs.readFileSync(path.join(stage, 'release.json'))).packages[0];
const payloadDir = path.join(out, 'payload');
await extractZip(path.join(stage, lite.file), payloadDir, (n) => n.startsWith('hwpx-cowork-personal/app/') || n.startsWith('hwpx-cowork-personal/NOTICES/'), (n) => n.slice('hwpx-cowork-personal/'.length));
const payloadApp = path.join(payloadDir, 'app');
// Windows 앱과 같은 덧붙임: CLI 실행기 공통 경로 + 데스크톱 로그인 보조 모듈
fs.copyFileSync(path.join(root, 'scripts/setup-worker.mjs'), path.join(payloadApp, 'scripts/setup-worker.mjs'));
fs.copyFileSync(path.join(root, 'deploy/portable/personal.mjs'), path.join(payloadApp, 'portable/personal.mjs'));
fs.copyFileSync(path.join(root, 'scripts/quick-tunnel.mjs'), path.join(payloadApp, 'scripts/quick-tunnel.mjs'));
put(path.join(payloadApp, 'scripts/desktop-ai.mjs'), fs.readFileSync(path.join(root, 'deploy/desktop/desktop-ai.mjs'), 'utf8').replaceAll("'../../server/", "'../server/"));
fs.copyFileSync(path.join(root, 'deploy/desktop/cli-versions.mjs'), path.join(payloadApp, 'scripts/cli-versions.mjs'));
for (const name of ['release-downloads.js', 'download-page.js', 'download-page.css']) fs.copyFileSync(path.join(root, 'server', name), path.join(payloadApp, 'server', name));
for (const need of [...RUNNER_PAYLOAD_FILES, 'server/personal-stdio.js', 'server/desktop-pipe.js', 'server/desktop-service.js', 'server/example-docs.js']) if (!fs.existsSync(path.join(payloadApp, need))) throw new Error('앱 묶음에 실행기 파일이 없습니다: ' + need);
await stageDesktopDrive(payloadApp);   // Google Drive 기본 열쇠는 Windows 앱에만(2026-11-24 사용자 결정) — Mac 은 사용자가 설정한다
// Windows 전용 실행 파일을 뺀다(Excel 계산 엔진 xlsx-sidecar.exe·OCR win-ocr.exe 등) — Mac 에서 쓸 수 없다
const windowsOnly = [];
const visitWin = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
  const file = path.join(dir, e.name);
  if (e.isDirectory()) visitWin(file);
  else if (/\.(exe|dll)$/i.test(e.name)) { windowsOnly.push(path.relative(payloadApp, file).replaceAll('\\', '/')); fs.rmSync(file); }
} };
visitWin(payloadApp);
log(`Windows 전용 실행 파일 ${windowsOnly.length}개 뺌: ${windowsOnly.join(', ')}`);
// PDF 보기의 [텍스트 인식]: Windows 의 win-ocr.exe 자리에 macOS 의 Vision 을 부르는 스크립트를 넣는다(2026-12-31). 첫 줄(#!)이 먹게 줄 끝은 LF
put(path.join(payloadApp, 'integrations/genoffice/electron-host/resources/ocr/vision-ocr'), fs.readFileSync(path.join(root, 'scripts/macos-vision-ocr.js'), 'utf8').replaceAll('\r\n', '\n'), 0o755);
// Mac 판 고침 — 앱 코드 사본과 서버 묶음의 사본에만
const macPatches = applyMacDesktopPatches({ desktopSource, payloadApp });
log(`Mac 판 고침 ${macPatches.length}곳`);
const productAudit = auditDesktopProduct({ payload: payloadApp, studioDir, enginePkg, root });
await assertFontDistributionTree(payloadApp);
put(path.join(payloadDir, 'desktop-product.json'), JSON.stringify({ ...productAudit, platform: 'darwin', realMacTested: false }, null, 2) + '\n');
put(path.join(out, 'desktop-product.json'), JSON.stringify({ ...productAudit, platform: 'darwin', realMacTested: false }, null, 2) + '\n');
// 앱 묶기(Windows 판과 같은 scripts/bundle-app.mjs) — 첫 실행 때 Gatekeeper·Spotlight 가 볼 파일 수도 줄어든다
let serverBundle = null;
if (process.argv.includes('--no-bundle-server')) log('묶지 않음(--no-bundle-server)');
else {
  log('앱 묶기…');
  const esbuildArg = process.argv.includes('--esbuild') ? ['--esbuild', value('--esbuild')] : [];
  const r = run(process.execPath, ['scripts/bundle-app.mjs', payloadApp, '--desktop-source', desktopSource, ...esbuildArg]);
  serverBundle = { kind: 'app', ...JSON.parse(r.trim().split('\n').pop()) };
  log(`앱 묶음: 시작 파일 ${serverBundle.entries}개 → 파일 ${serverBundle.outputs.length}개, 앱 파일 ${serverBundle.files}개`);
}

// ── 3-2. 파일 이름을 Mac 의 꼴로 ──
// Finder 의 압축 풀기는 한글 이름을 풀어쓴 꼴(NFD)로 만든다. 봉인(CodeResources)에 모아쓴 꼴(NFC)로 적히면 이름이 달라 '손상되었기 때문에 열 수 없습니다'가 된다
// (2026-12-31 사용자 보고 — 0.9.7~1.0.0, 한글 이름 15~17개). 서명 전에 NFD 로 바꾸면 Finder·ditto·unzip 어느 것으로 풀어도 맞는다. 앱이 그 파일을 찾는 데는 상관없다(APFS 는 두 꼴을 같은 이름으로 본다)
const renamed = [];
const toMacNames = (dir) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
  if (e.isDirectory()) toMacNames(path.join(dir, e.name));
  const mac = e.name.normalize('NFD'); if (mac === e.name) continue;
  if (fs.readdirSync(dir).includes(mac)) throw new Error('같은 이름이 두 꼴로 있습니다: ' + path.join(dir, e.name));
  fs.renameSync(path.join(dir, e.name), path.join(dir, mac)); renamed.push(e.name);
} };
toMacNames(payloadDir); toMacNames(desktopSource);
log(`Mac 의 이름 꼴(NFD)로 바꾼 파일 ${renamed.length}개`);

// ── 4. 서명 도구(rcodesign — Windows 에서 Mac 실행 파일 합치기·ad-hoc 서명) ──
const signerName = 'apple-codesign-0.29.0-x86_64-pc-windows-msvc.zip';
const signerBase = 'https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign/0.29.0/';
const signerHash = (await get(signerBase + signerName + '.sha256')).toString().trim().split(/\s+/)[0];
const signerArchive = await verified(signerBase + signerName, signerHash);
const signerDir = path.join(out, 'signer');
await extractZip(signerArchive, signerDir, name => name.endsWith('rcodesign.exe'));
const signer = tree(signerDir).find(e => e.name.endsWith('rcodesign.exe'))?.file;
if (!signer) throw new Error('rcodesign 누락');
const entitlements = path.join(out, 'entitlements.plist');
put(entitlements, '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/><key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/><key>com.apple.security.cs.disable-library-validation</key><true/></dict></plist>');

// ── 5. CPU 마다 Electron 앱 + 공식 Node ──
const icon = path.join(out, 'app.icns');   // scripts/make-icons.mjs 가 만든 Mac 아이콘(16~1024px)
fs.copyFileSync(path.join(root, 'web/icons/hwpx-cowork.icns'), icon);
const nodeBase = `https://nodejs.org/dist/v${NODE}/`;
const sums = (await get(nodeBase + 'SHASUMS256.txt')).toString();
const bundles = new Map(), runtimeHashes = {};
for (const arch of archs) {
  log(`macOS ${arch}: 공식 Node ${NODE}·Electron ${ELECTRON} 앱 만들기…`);
  const name = `node-v${NODE}-darwin-${arch}.tar.gz`;
  const hash = sums.split('\n').find(l => l.endsWith('  ' + name))?.split('  ')[0];
  if (!hash) throw new Error('공식 Node 체크섬 누락');
  runtimeHashes[arch] = hash;
  const runtime = path.join(out, 'runtime-' + arch, 'runtime');
  nodeFiles(await verified(nodeBase + name, hash), runtime);
  const appOut = path.join(out, 'apps-' + arch);
  const appDir = path.join(appOut, `Hwpx Cowork-darwin-${arch}`, 'Hwpx Cowork.app');
  await packager({ dir: desktopSource, name: 'Hwpx Cowork', executableName: 'Hwpx Cowork', appBundleId: 'kr.hwpx.cowork.personal', appVersion: version, buildVersion: version, platform: 'darwin', arch, electronVersion: ELECTRON, out: appOut, overwrite: false, prune: false, asar: true, icon, extraResource: [payloadDir, runtime], extendInfo: { ...MAC_DOCUMENT_INFO, NSHighResolutionCapable: true, NSDocumentsFolderUsageDescription: '선택한 폴더의 한글 문서를 열고 저장합니다.', NSDownloadsFolderUsageDescription: '선택한 한글 문서를 열고 저장합니다.' } });
  const { downloadArtifact } = await import(pathToFileURL(requireTools.resolve('@electron/get')).href);
  const electronZip = await JSZip.loadAsync(fs.readFileSync(await downloadArtifact({ version: ELECTRON, artifactName: 'electron', platform: 'darwin', arch })));
  for (const [from, to] of [['LICENSE', 'Electron-LICENSE.txt'], ['LICENSES.chromium.html', 'LICENSES.chromium.html']]) {
    const entry = electronZip.file(from); if (!entry) throw new Error('Electron 원문 고지 누락: ' + from);
    put(path.join(appDir, 'Contents/Resources/NOTICES', to), await entry.async('nodebuffer'));
  }
  const plist = requireTools('plist');
  const infoFile = path.join(appDir, 'Contents/Info.plist');
  const appInfo = plist.parse(fs.readFileSync(infoFile, 'utf8'));
  const header = requireTools('@electron/asar').getRawHeader(path.join(appDir, 'Contents/Resources/app.asar')).headerString;
  appInfo.ElectronAsarIntegrity = { 'Resources/app.asar': { algorithm: 'SHA256', hash: sha(header) } };
  put(infoFile, plist.build(appInfo));
  for (const need of ['Contents/MacOS/Hwpx Cowork', 'Contents/Resources/app.asar', 'Contents/Resources/payload/app/server/index.js', 'Contents/Resources/runtime/bin/node']) {
    if (!fs.existsSync(path.join(appDir, need))) throw new Error('앱에 빠진 파일: ' + need);
  }
  auditMacBinaries(appDir, { arch, target: MACOS_COMPAT.target });
  bundles.set(arch, appDir);
}
if (requested.includes('universal')) {
  log('Intel·Apple Silicon 공용 앱으로 합치기…');
  const appDir = path.join(out, 'apps-universal/Hwpx Cowork.app');
  const merged = mergeMacApps({ x64App: bundles.get('x64'), arm64App: bundles.get('arm64'), outApp: appDir, signer, target: MACOS_COMPAT.target });
  put(path.join(out, 'universal-merge.json'), JSON.stringify(merged, null, 2) + '\n');
  bundles.set('universal', appDir);
}

// ── 6. 서명·ZIP ──
const result = [];
for (const arch of requested) {
  const appDir = bundles.get(arch);
  const minimumMacos = fs.readFileSync(path.join(appDir, 'Contents/Info.plist'), 'utf8').match(/<key>LSMinimumSystemVersion<\/key>\s*<string>(.*?)<\/string>/)?.[1];
  if (minimumMacos !== MACOS_COMPAT.minimum) throw new Error('상위 앱의 최소 macOS가 달라졌습니다. 지원 안내를 다시 확인하세요: ' + minimumMacos);
  const binaryAudit = auditMacBinaries(appDir, { arch, target: MACOS_COMPAT.target });
  put(path.join(out, `binary-audit-personal-${arch}.json`), JSON.stringify(binaryAudit, null, 2));
  log(`macOS ${arch}: ad-hoc 서명…`);
  run(signer, ['sign', '--entitlements-xml-file', `*:${entitlements}`, appDir]);
  const sealed = [...fs.readFileSync(path.join(appDir, 'Contents/_CodeSignature/CodeResources'), 'utf8').matchAll(/<key>([^<]*)<\/key>/g)].map((m) => m[1]);
  const wrong = [...sealed, ...tree(appDir).map((e) => e.name)].filter((name) => name !== name.normalize('NFD'));
  if (wrong.length || !sealed.length) throw new Error(`Finder 로 풀면 서명과 어긋날 이름 ${wrong.length}개: ${wrong.slice(0, 5).join(', ')}`);
  const cpu = arch === 'universal' ? 'Intel·Apple Silicon 공용' : arch === 'arm64' ? 'Apple Silicon(M1 이후)' : 'Intel';
  const file = `HwpxCowork-macOS-${version}-${stamp}${arch === 'universal' ? '' : '-' + arch}.zip`;
  const wasmSha256 = sha(fs.readFileSync(path.join(payloadApp, 'vendor/rhwp/pkg/rhwp_bg.wasm')));
  const info = {
    product: 'Hwpx Cowork (Mac 앱)', version, revision: stamp, platform: 'darwin', arch, architectures: arch === 'universal' ? ['x64', 'arm64'] : [arch],
    minimumMacos, targetMacos: MACOS_COMPAT.target, binaryAuditCount: binaryAudit.binaries.length, electron: ELECTRON, node: NODE,
    nodeArchiveSha256: arch === 'universal' ? runtimeHashes : runtimeHashes[arch], coworkPlugin: true, webPatchCount: productAudit.editorPatches.length,
    frontend: 'full-web-product', wasmSha256, office: withOffice ? { word: true, powerpoint: true, pdf: true, excel: false } : false,
    serverBundle: serverBundle ? { kind: serverBundle.kind, files: serverBundle.outputs.length, appFiles: serverBundle.files } : 'none',
    removedWindowsOnly: windowsOnly, macPatches, ai: { macos12: ['codex', 'gemini-cli'], macos13: ['codex', 'claude-code', 'gemini-cli', 'antigravity'] },
    patchUpdates: false, externalShare: false,
    signing: 'ad-hoc (not Developer ID, not notarized)', signer: 'apple-codesign 0.29.0', builtAt: new Date().toISOString(), realMacTested: false,
  };
  const readme = [
    `Hwpx Cowork Mac 앱 ${version} (macOS 12.1 이상, ${cpu})`,
    '',
    '설치',
    '1. ZIP을 두 번 눌러 풉니다.',
    '2. Hwpx Cowork.app을 [응용 프로그램] 폴더로 옮깁니다.',
    '3. 처음 열 때: Hwpx Cowork.app을 Control-클릭(또는 오른쪽 클릭) → [열기] → 확인 창에서 [열기].',
    '   Apple 공증을 받지 않은 앱이라 첫 실행만 이렇게 엽니다. macOS 15부터는 한 번 열려다 막힌 뒤',
    '   시스템 설정 → 개인정보 보호 및 보안 → [그래도 열기]를 누릅니다. 보안 기능을 끄거나 터미널 명령으로 우회할 필요는 없습니다.',
    '4. 처음 켜면 "혼자 쓰기", "여러 사람과 함께 쓰기", "AI 실행기만" 가운데 하나를 고릅니다.',
    '',
    '들어 있는 것',
    '- 한글 문서(HWPX·HWP) 편집, 내 Mac 폴더 연결, 튜토리얼, PDF → 한글 문서·PPT 바꾸기, Word·PowerPoint·PDF 보기와 편집.',
    '- 별도 Node 설치·터미널 명령·서버 주소·로그인 토큰 입력이 필요 없습니다.',
    '',
    'AI 연결(메뉴 [AI → 실행기 관리])',
    '- macOS 12: Codex·Gemini CLI 실행기를 쓸 수 있습니다. Claude Code는 macOS 13 이상이 필요합니다.',
    '- macOS 13 이상: Codex·Claude Code·Gemini CLI·Antigravity.',
    '- 처음 켤 때 연결 프로그램을 받고(인터넷 필요) 브라우저에서 본인 구독 계정으로 로그인합니다. API 키는 필요 없습니다.',
    '- Gemini CLI·Antigravity는 터미널 창이 열리면 그 안내대로 Google 계정으로 로그인합니다.',
    '',
    'Windows 판과 다른 점',
    '- PDF 보기 화면의 [텍스트 인식]은 macOS 13 이상에서 됩니다.',
    '- Excel 편집은 이 판에 없습니다(Excel 계산 엔진의 Mac 판을 아직 만들지 못했습니다).',
    '- [외부 접속 열기](인터넷 임시 주소)는 Windows 판에만 있습니다. 같은 네트워크 안에서는 함께 쓰기 서버에 접속할 수 있습니다.',
    '- 자동 업데이트가 없습니다. 새 판은 새 ZIP으로 받아 앱을 바꿉니다(설정·문서 기록은 남습니다).',
    '',
    '설정·문서 기록: 사용자 Library/Application Support/Hwpx Cowork',
    '앱을 종료하면 이 앱의 서버도 저장을 마친 뒤 종료합니다.',
    '',
  ].join('\r\n');
  const archived = await archiveApp(appDir, path.join(out, file), readme, info);
  result.push({ target: 'macos-app', file, ...archived, ...info });
  fs.writeFileSync(path.join(out, 'macos-apps.json'), JSON.stringify({ version, packages: result }, null, 2) + '\n');
  put(path.join(out, 'BUILD-INFO.json'), JSON.stringify({ ...info, zip: { file, bytes: archived.bytes, sha256: archived.sha256, files: archived.files } }, null, 2) + '\n');
  log(`${file}: ${archived.bytes} bytes / ${archived.sha256}`);
}
