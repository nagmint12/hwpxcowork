#!/usr/bin/env node
// [hwpx-cowork] 2026-12-02 office 문서 기능(DOCX·PPTX·XLSX·PDF·Markdown·HTML)에 쓰는 GenOffice 를 받아 빌드한다.
// GenOffice(https://github.com/genspark-ai/genoffice, Apache-2.0)는 이 저장소에 들어 있지 않다 — 이 스크립트가 정한 커밋을
// vendor/genoffice 에 받고, 연결부(integrations/genoffice)가 쓰는 생성물을 만든다. 끝나면
//   - 서버: config.json 에 "office": { "enabled": true } 를 두면 문서함에서 office 문서를 만들고 탭으로 엽니다
//   - Windows 앱: node scripts/package-windows-desktop.mjs 가 office 를 함께 싣습니다(번들이 없으면 office 없이 묶음)
//
//   node scripts/prepare-genoffice.mjs [--skip-clone] [--skip-install] [--skip-sidecar] [--jobs <n>]
//
// 필요한 것: git, Node.js 22 이상(npm), Rust(cargo — Excel 계산 엔진 xlsx-sidecar 를 빌드한다, https://rustup.rs).
// 처음 한 번 5~20분(GenOffice 의존성 받기 + Rust 빌드 + 화면 빌드 6개). 받은 GenOffice 원본은 고치지 않는다.
// 만드는 것(모두 생성물 — 손으로 고치지 않음):
//   vendor/genoffice/packages/cli/dist/        GenOffice CLI(MCP stdio — 서버의 office AI 도구가 부른다)
//   vendor/genoffice/apps/sheets/native/xlsx-engine/target/release/xlsx-sidecar(.exe)
//   vendor/genoffice/apps/shell/build/THIRD-PARTY-NOTICES.txt   GenOffice 가 묶은 제3자 구성 요소 고지(앱 묶음 NOTICES 에 넣는다)
//   integrations/genoffice/electron-host/dist/  앱 메인 코드(서버 하위 프로세스로 돈다)·빈 문서 생성기
//   integrations/genoffice/web-apps/<앱>/dist/  Slides·PDF·Sheets·Markdown·HTML 편집기 화면
//   integrations/genoffice/web-docs/dist/       Docs(Word) 편집기 화면
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GO = path.join(ROOT, 'vendor', 'genoffice');
// 연결부가 맞춰 둔 GenOffice 커밋(integrations/genoffice — 편집기 채널 목록 electron-host/channels.json 을 이 판으로 검토했다).
// 다른 판을 쓰려면 그 판의 채널·도구를 다시 검토한다(docs/GENOFFICE_INTEGRATION_2026-11-30.md).
export const GENOFFICE_REPO = 'https://github.com/genspark-ai/genoffice.git';
export const GENOFFICE_COMMIT = '2c17f6a8ece77e646853f80fa29e5d12a93d886b';

const argv = process.argv.slice(2);
const known = new Set(['--skip-clone', '--skip-install', '--skip-sidecar', '--jobs', '--help', '-h']);
for (let i = 0; i < argv.length; i++) {
  if (!known.has(argv[i])) { console.error(`모르는 인자: ${argv[i]} (쓸 수 있는 것: ${[...known].join(' ')})`); process.exit(2); }
  if (argv[i] === '--jobs') i++;
}
if (argv.includes('--help') || argv.includes('-h')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(0);
}
const jobsAt = argv.indexOf('--jobs');
const jobs = jobsAt >= 0 ? Number(argv[jobsAt + 1]) : null;
if (jobsAt >= 0 && !(Number.isInteger(jobs) && jobs > 0)) { console.error('--jobs 뒤에 양의 정수를 주세요'); process.exit(2); }

const log = (text) => console.log(`[prepare-genoffice] ${text}`);
const win = process.platform === 'win32';
function run(command, args, opts = {}) {
  log(`${path.basename(command)} ${args.join(' ')}`);
  // Windows 의 npm·npx 는 .cmd 라 셸을 거친다(인자는 이 스크립트가 정한 것뿐)
  const r = spawnSync(command, args, { cwd: GO, stdio: 'inherit', windowsHide: true, shell: win && /^(npm|npx)$/.test(command), ...opts });
  if (r.error || r.status !== 0) { console.error(`[prepare-genoffice] 실패: ${command} ${args.join(' ')}${r.error ? ' — ' + r.error.message : ''}`); process.exit(1); }
}
const has = (command, args = ['--version']) => { const r = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, shell: win }); return !r.error && r.status === 0; };
const t0 = Date.now();

// 1) GenOffice 원본 받기 — 정한 커밋 하나만(얕게)
if (!argv.includes('--skip-clone')) {
  if (!fs.existsSync(path.join(GO, 'package.json'))) {
    if (!has('git')) { console.error('git 이 필요합니다'); process.exit(1); }
    if (fs.existsSync(GO) && fs.readdirSync(GO).length) { console.error(`${GO} 가 비어 있지 않은데 GenOffice 가 아닙니다 — 옮기거나 지운 뒤 다시 실행하세요`); process.exit(1); }
    fs.mkdirSync(GO, { recursive: true });
    run('git', ['init', '-q']);
    run('git', ['remote', 'add', 'origin', GENOFFICE_REPO]);
    run('git', ['fetch', '--depth', '1', 'origin', GENOFFICE_COMMIT]);
    run('git', ['-c', 'advice.detachedHead=false', 'checkout', '-q', 'FETCH_HEAD']);
  }
  const head = spawnSync('git', ['-C', GO, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout?.trim();
  if (head && head !== GENOFFICE_COMMIT) log(`주의: vendor/genoffice 가 ${head.slice(0, 10)} 입니다(연결부가 검토한 판은 ${GENOFFICE_COMMIT.slice(0, 10)}) — 그대로 빌드합니다`);
}
if (!fs.existsSync(path.join(GO, 'package.json'))) { console.error('vendor/genoffice 가 없습니다(--skip-clone 없이 실행)'); process.exit(1); }

// 2) 의존성 — 설치 스크립트 없이(Electron 내려받기 등은 필요 없다)
if (!argv.includes('--skip-install')) run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund']);

// 3) GenOffice CLI(MCP stdio)
run('npm', ['run', 'build', '-w', '@genoffice/cli']);

// 4) Excel 계산 엔진(xlsx-sidecar, Rust) — GenOffice apps/sheets 의 native:build 와 같은 명령
if (!argv.includes('--skip-sidecar')) {
  if (!has('cargo')) { console.error('cargo(Rust)가 필요합니다 — https://rustup.rs 에서 설치한 뒤 다시 실행하세요(Excel 없이 하려면 --skip-sidecar, 이때 Windows 앱 묶음은 만들 수 없습니다)'); process.exit(1); }
  const engine = 'apps/sheets/native/xlsx-engine';
  run('cargo', ['build', '--release', '--manifest-path', `${engine}/Cargo.toml`, '--config', `${engine}/.cargo/config.toml`, ...(jobs ? ['--jobs', String(jobs)] : [])]);
}

// 5) 연결부 생성물(GenOffice 코드는 고치지 않고 빌드 때 다리만 끼운다)
const node = process.execPath;
for (const script of ['electron-host/build.mjs', 'web-apps/build.mjs', 'web-docs/build.mjs']) {
  run(node, [path.join(ROOT, 'integrations', 'genoffice', script)], { cwd: ROOT });
}

// 6) GenOffice 가 묶은 제3자 구성 요소 고지(앱 묶음의 NOTICES 에 들어간다)
run(node, ['tools/gen-third-party-notices.mjs']);

// 7) 빌드에 든 글꼴이 GenOffice 원본 글꼴 허용 목록(scripts/genoffice-approved-fonts.json)에 있는지 — 없으면 Windows 앱 묶음이 멈춘다(서버로 쓰는 데는 상관없음)
const fonts = spawnSync(node, [path.join(ROOT, 'scripts', 'genoffice-fonts.mjs'), 'check'], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
log(fonts.status === 0 ? fonts.stdout.trim() : `주의: ${(fonts.stderr || fonts.stdout).trim().split('\n')[0]} — Windows 앱으로 묶으려면 원본을 확인하고 node scripts/genoffice-fonts.mjs write`);

const sidecar = path.join(GO, 'apps/sheets/native/xlsx-engine/target/release', win ? 'xlsx-sidecar.exe' : 'xlsx-sidecar');
const outputs = [
  'packages/cli/dist/genoffice.cjs', 'apps/shell/build/THIRD-PARTY-NOTICES.txt',
].map((rel) => path.join(GO, rel)).concat([
  sidecar,
  ...['slides', 'pdf', 'sheets', 'markdown', 'html'].map((app) => path.join(ROOT, 'integrations/genoffice/electron-host/dist', `${app}-main.cjs`)),
  path.join(ROOT, 'integrations/genoffice/electron-host/dist/blank.cjs'),
  path.join(ROOT, 'integrations/genoffice/electron-host/dist/pptx-transfer.cjs'),
  path.join(ROOT, 'integrations/genoffice/electron-host/dist/font-metrics.cjs'),   // 2026-12-02 Docs 화면의 PC 글꼴 판단(서버 PC 글꼴 이름표)
  path.join(ROOT, 'integrations/genoffice/electron-host/dist/pivot-tools.cjs'),   // 2026-12-03 XLSX 피벗 정의 읽기(xlsx-pivot.mjs — build.mjs pivot)
  ...['slides', 'pdf', 'sheets', 'markdown', 'html'].map((app) => path.join(ROOT, 'integrations/genoffice/web-apps', app, 'dist/index.html')),
  path.join(ROOT, 'integrations/genoffice/web-docs/dist/index.html'),
]);
const missing = outputs.filter((file) => !fs.existsSync(file) && !(argv.includes('--skip-sidecar') && file === sidecar));
if (missing.length) { console.error(`[prepare-genoffice] 만들어지지 않은 것:\n  ${missing.map((f) => path.relative(ROOT, f)).join('\n  ')}`); process.exit(1); }
log(`끝(${Math.round((Date.now() - t0) / 1000)}초). 서버는 config.json 에 "office": { "enabled": true } 로 켜고, Windows 앱은 node scripts/package-windows-desktop.mjs 로 묶습니다.`);
