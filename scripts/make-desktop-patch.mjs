#!/usr/bin/env node
// [hwpx-cowork] 2026-12-02 Windows 앱 GitHub 패치 만들기 — 두 빌드 폴더(BUILD-INFO.json 이 있는 곳)를 비교해
// 바뀐 payload 파일만 묶고 서명한 목록을 만든다. 둘 다 GitHub 릴리스 첨부 파일로 올린다(올리기는 따로 — 사용자 승인).
//   node scripts/make-desktop-patch.mjs --base <전체 설치 판 빌드> --target <새 빌드> --tag <릴리스 태그> --key <Ed25519 비밀 열쇠 pem> --pq-key <ML-DSA-65 비밀 열쇠 pem> --out <새 폴더> [--notes "한 줄"]
// 목록은 두 열쇠로 모두 서명한다(2026-12-07 — deploy/desktop/patch-update.mjs 의 두 겹 서명).
// Electron·Node 런타임·앱 본체(desktop-source, 판 번호 칸은 빼고)가 바뀌었으면 패치 대신 '설치 파일 필요(full)' 목록만 만든다.
// 패치는 늘 '전체 설치 판(--base) 기준 누적'이다 — 다음 패치도 같은 --base 로 만든다(그 사이 패치를 건너뛴 사용자도 받게).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PATCH_APP, PATCH_MANIFEST, PATCH_PUBLIC_KEY, PATCH_PUBLIC_KEY_MLDSA, installerInfo, packPatch, sha256, signManifest, verifyManifest, safePatchPath } from '../deploy/desktop/patch-update.mjs';

const APP_DIR = path.join('app', 'Hwpx Cowork-win32-x64');
const IGNORE = rel => rel === 'logs' || rel.startsWith('logs/') || rel.startsWith('.hwpx-patch/');

function hashTree(root, { skip = () => false } = {}) {
  const out = new Map();
  if (!fs.existsSync(root)) return out;
  (function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (skip(rel)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.set(rel, sha256(fs.readFileSync(full)));
    }
  })(root);
  return out;
}
// 2026-12-24 설치 파일의 이름·크기·해시도 목록에 싣는다(앱이 받아 확인하고 설치 창을 연다). BUILD-INFO 의 값을 실제 파일과 견준다
function installerOf(build, info) {
  if (!info.installer?.file) return null;
  const file = [path.join(build, 'installer', info.installer.file), path.join(build, info.installer.file)].find(f => fs.existsSync(f));
  if (!file) throw new Error(`설치 파일이 없습니다: ${info.installer.file}`);
  const data = fs.readFileSync(file);
  if (data.length !== info.installer.bytes || sha256(data) !== info.installer.sha256) throw new Error('설치 파일이 BUILD-INFO 와 다릅니다.');
  const body = { asset: info.installer.file, bytes: data.length, sha256: info.installer.sha256 };
  if (!installerInfo({ tag: 'check', installer: body })) throw new Error(`앱이 받을 수 없는 설치 파일 이름입니다: ${body.asset}`);
  return body;
}
const sameTree = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v);

function desktopSource(build) {
  const tree = hashTree(path.join(build, 'desktop-source'), { skip: rel => rel === 'package.json' });
  const pkgFile = path.join(build, 'desktop-source', 'package.json');
  if (fs.existsSync(pkgFile)) { const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8')); delete pkg.version; tree.set('package.json', sha256(JSON.stringify(pkg))); }
  return tree;
}

export function buildPatch({ base, target, tag, keyPem, pqKeyPem, out, notes = '', now = new Date(), publicKey = PATCH_PUBLIC_KEY, pqPublicKey = PATCH_PUBLIC_KEY_MLDSA }) {
  if (!base || !target || !tag || !keyPem || !pqKeyPem || !out) throw new Error('--base --target --tag --key --pq-key --out 가 필요합니다.');
  if (fs.existsSync(out)) throw new Error(`이미 있는 폴더입니다: ${out}`);
  const info = dir => JSON.parse(fs.readFileSync(path.join(dir, 'BUILD-INFO.json'), 'utf8'));
  const bi = info(base), ti = info(target);
  const payload = dir => path.join(dir, APP_DIR, 'resources', 'payload', 'app');
  for (const dir of [base, target]) if (!fs.existsSync(payload(dir))) throw new Error(`payload 가 없습니다: ${payload(dir)}`);
  const why = [];
  if (bi.electron !== ti.electron) why.push(`Electron ${bi.electron} → ${ti.electron}`);
  if (bi.node !== ti.node) why.push(`Node ${bi.node} → ${ti.node}`);
  if (!sameTree(hashTree(path.join(base, APP_DIR, 'resources', 'runtime')), hashTree(path.join(target, APP_DIR, 'resources', 'runtime')))) why.push('런타임 파일');
  if (!sameTree(desktopSource(base), desktopSource(target))) why.push('앱 본체(desktop-source)');
  const body = { app: PATCH_APP, version: ti.version, base: bi.version, tag, notes, builtAt: now.toISOString(), full: why.length > 0, fullReasons: why, files: [], removed: [] };
  if (body.version === body.base) throw new Error('새 빌드의 판 번호가 기준과 같습니다.');
  const setup = installerOf(target, ti); if (setup) body.installer = setup;   // 기준이 다른 앱도 설치 파일로 업데이트할 수 있게 패치 목록에도 싣는다
  let entries = [];
  if (!body.full) {
    const a = hashTree(payload(base), { skip: IGNORE }), b = hashTree(payload(target), { skip: IGNORE });
    for (const [rel, hash] of b) if (a.get(rel) !== hash) entries.push({ path: rel, data: fs.readFileSync(path.join(payload(target), ...rel.split('/'))) });
    body.removed = [...a.keys()].filter(rel => !b.has(rel)).sort();
    entries.sort((x, y) => x.path.localeCompare(y.path));
    for (const rel of [...entries.map(e => e.path), ...body.removed]) if (!safePatchPath(rel)) throw new Error(`패치에 넣을 수 없는 경로: ${rel}`);
    if (!entries.length && !body.removed.length) throw new Error('payload 에 바뀐 파일이 없습니다.');
    body.files = entries.map(e => ({ path: e.path, bytes: e.data.length, sha256: sha256(e.data) }));
  }
  fs.mkdirSync(out, { recursive: true });
  if (!body.full) {
    const packed = packPatch(entries);
    body.asset = `hwpx-cowork-patch-${body.version}-from-${body.base}.bin`;
    body.bytes = packed.length; body.sha256 = sha256(packed);
    fs.writeFileSync(path.join(out, body.asset), packed);
  }
  const manifest = signManifest(body, keyPem, pqKeyPem);
  verifyManifest(manifest, publicKey, pqPublicKey);   // 앱에 든 두 공개 열쇠로 풀리는지(다른 열쇠로 서명하면 여기서 멈춤)
  fs.writeFileSync(path.join(out, PATCH_MANIFEST), JSON.stringify(manifest, null, 1) + '\n');
  return { out, version: body.version, base: body.base, full: body.full, fullReasons: why, files: body.files.length, removed: body.removed.length, asset: body.asset || null, bytes: body.bytes || 0 };
}

/**
 * 전체 설치 판 릴리스의 목록(패치 파일 없음) — 이 판을 '최신'으로 알린다. 같은 판 앱은 '최신 버전', 더 옛 판(패치 기능이 든 판)은 설치 파일 안내.
 *   node scripts/make-desktop-patch.mjs --installer --target <새 빌드> --tag <릴리스 태그> --key <pem> --pq-key <pem> --out <새 폴더> [--notes "한 줄"]
 */
export function buildInstallerManifest({ target, tag, keyPem, pqKeyPem, out, notes = '', now = new Date(), publicKey = PATCH_PUBLIC_KEY, pqPublicKey = PATCH_PUBLIC_KEY_MLDSA }) {
  if (!target || !tag || !keyPem || !pqKeyPem || !out) throw new Error('--installer 에는 --target --tag --key --pq-key --out 가 필요합니다.');
  if (fs.existsSync(out)) throw new Error(`이미 있는 폴더입니다: ${out}`);
  const ti = JSON.parse(fs.readFileSync(path.join(target, 'BUILD-INFO.json'), 'utf8'));
  const body = { app: PATCH_APP, version: ti.version, base: ti.version, tag, notes, builtAt: now.toISOString(), full: true, fullReasons: ['전체 설치 판'], files: [], removed: [] };
  const setup = installerOf(target, ti); if (setup) body.installer = setup;
  const manifest = signManifest(body, keyPem, pqKeyPem);
  verifyManifest(manifest, publicKey, pqPublicKey);
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, PATCH_MANIFEST), JSON.stringify(manifest, null, 1) + '\n');
  return { out, version: body.version, full: true, installer: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2); const opt = {};
  const installer = args[0] === '--installer'; if (installer) args.shift();
  const KNOWN = new Set(installer ? ['--target', '--tag', '--key', '--pq-key', '--out', '--notes'] : ['--base', '--target', '--tag', '--key', '--pq-key', '--out', '--notes']);
  for (let i = 0; i < args.length; i += 2) {
    if (!KNOWN.has(args[i]) || args[i + 1] === undefined) { console.error(`모르는 인자 또는 값 없음: ${args[i]}`); process.exit(2); }
    opt[args[i].slice(2)] = args[i + 1];
  }
  const keyPem = opt.key && fs.readFileSync(opt.key, 'utf8');
  const pqKeyPem = opt['pq-key'] && fs.readFileSync(opt['pq-key'], 'utf8');
  const result = installer
    ? buildInstallerManifest({ target: opt.target, tag: opt.tag, keyPem, pqKeyPem, out: opt.out, notes: opt.notes || '' })
    : buildPatch({ base: opt.base, target: opt.target, tag: opt.tag, keyPem, pqKeyPem, out: opt.out, notes: opt.notes || '' });
  console.log(JSON.stringify(result, null, 1));
}
