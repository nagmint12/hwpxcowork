#!/usr/bin/env node
// [hwpx-cowork] Windows 앱 업데이트 파일 만들기(2026-12-24 파일 단위로 고침) — 새 빌드 폴더(BUILD-INFO.json 이 있는 곳) 하나로 만든다.
// 나온 두 파일을 설치 파일과 함께 GitHub 릴리스 첨부로 올린다(올리기는 따로 — 사용자 승인):
//   hwpx-cowork-patch.json        두 열쇠로 서명한 목록(앱은 Latest 릴리스의 이 이름을 읽는다)
//   hwpx-cowork-files-<판>.bin    그 판의 모든 앱 파일(앞: 파일 목록, 뒤: 파일마다 따로 압축한 내용) — 앱은 필요한 구간만 받는다
//   node scripts/make-desktop-patch.mjs --target <새 빌드> --tag <릴리스 태그> --key <Ed25519 pem> --pq-key <ML-DSA-65 pem> --out <새 폴더>
//        [--from-asar <0.9.2 빌드>] [--notes "한 줄"] [--previous <앞 판 빌드>[,<앞 판 빌드>…]]   ← 앞 판에서 올라올 때 받을 양을 알려 준다(결과에는 영향 없음)
// 기준 판을 고르지 않는다: 어느 판을 쓰든 앱이 제 파일 목록과 견줘 다른 것만 받는다. 설치 파일이 필요한 때는 Electron 부분(shell)이 바뀐 판뿐이다.
// 앱 본체가 app.asar 인 판(0.9.2 이하)은 제 앱에 든 옛 코드로 같은 목록의 base·asset·files·full·installer 칸을 읽는다(기준 판 하나와 똑같아야 패치를 받는다):
//   --from-asar 로 준 판(0.9.2)은 그 판만을 위한 패치 hwpx-cowork-patch-<판>-from-<그 판>.bin 으로 이 방식에 옮겨 온다(deploy/desktop-from-asar) — 이것도 함께 올린다
//   그보다 앞 판과 --from-asar 를 주지 않은 때는 설치 파일로 한 번 올라온다.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { PATCH_APP, PATCH_MANIFEST, PATCH_PUBLIC_KEY, PATCH_PUBLIC_KEY_MLDSA, appListText, changedFiles, filesInfo, installerInfo, planRanges, sha256, signManifest, verifyManifest } from '../deploy/desktop/patch-update.mjs';
import { APP_LIST, installedList } from '../deploy/desktop/file-swap.mjs';
import { APP_DIR, readAppFiles, readFiles, shellId } from './desktop-files.mjs';

const brotli = promisify(zlib.brotliCompress);
const pack = (data, quality = 9) => brotli(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: quality, [zlib.constants.BROTLI_PARAM_LGWIN]: 24, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } });

// 설치 파일의 이름·크기·해시도 목록에 싣는다(파일 단위로 올라올 수 없는 앱이 받아 확인하고 설치 창을 연다). BUILD-INFO 의 값을 실제 파일과 견준다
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

/** 앞 판에서 올라올 때 받을 양(내용이 이미 있는 파일은 받지 않는다) */
function costFrom(build, next, shell) {
  const info = JSON.parse(fs.readFileSync(path.join(build, 'BUILD-INFO.json'), 'utf8')), installed = installedList(path.join(build, APP_DIR, 'resources'));
  if (installed?.shell !== shell) return { from: info.version, installerNeeded: installed ? 'Electron 부분이 다름' : '파일 목록이 없는 판(0.9.2 이하)' };
  const want = changedFiles(installed, next), have = new Set([...installed.files.values()].map(f => f.sha)), need = new Map();
  for (const [rel, sha] of Object.entries(want)) if (sha && !have.has(sha)) need.set(sha, next.get(rel));
  return { from: info.version, changed: Object.keys(want).length, download: need.size, bytes: [...need.values()].reduce((n, f) => n + f.packed, 0), requests: planRanges(need.values()).length };
}

// 0.9.2 앱이 창을 만들기 전에 부르는 유일한 payload/app 파일. 여기에 아래 글을 앞에 붙여 옮기기 코드를 부른다(실패해도 쓰던 판으로 열리게 감싼다)
const HOOK = 'integrations/google-drive/desktop/electron.mjs';
const HOOK_HEAD = `// 앱을 파일 단위로 업데이트하는 새 본체로 옮긴다(deploy/desktop-from-asar). 옮기고 나면 이 줄들이 없는 원래 파일로 돌아간다
import * as electron from 'electron';
import { unlinkSync } from 'node:fs';
try { await (await import('../../../.move/move.mjs')).leaveAsar(electron); }
catch { try { unlinkSync(new URL('../../../.hwpx-patch/applied.json', import.meta.url)); } catch { /* 이미 없다 */ } }   // 옮기지 못했으면(백신이 .move 를 격리함 등) 쓰던 판으로 열고, 옛 앱이 '이미 새 판'이라고 여기지 않게 해 다시 받을 수 있게 둔다

`;
/** 앱 본체가 app.asar 인 판(build)을 이 판으로 옮기는 패치를 그 판의 앱이 읽는 꼴로 만든다. next = 이 판의 파일, resources = 이 판의 resources */
export async function packMove({ build, next, resources, version, shell, listText }) {
  const from = JSON.parse(fs.readFileSync(path.join(build, 'BUILD-INFO.json'), 'utf8')).version, appDir = path.join(build, APP_DIR), old = readFiles(appDir, ['payload', 'runtime']);
  if (!fs.existsSync(path.join(appDir, 'resources/app.asar'))) throw new Error(`--from-asar: 앱 본체가 app.asar 인 빌드가 아닙니다(${from}). 그 판은 파일 단위로 올라옵니다.`);
  if (shellId(appDir) !== shell) throw new Error(`--from-asar: ${from} 과 Electron 부분이 달라 옮길 수 없습니다 — 빼고 만들면 그 판은 설치 파일로 올라옵니다.`);
  const read = (root, rel) => fs.readFileSync(path.join(root, ...rel.split('/'))), have = new Map([...old].map(([rel, f]) => [f.sha, rel]));
  const want = changedFiles({ files: old }, new Map([...next].filter(([rel]) => !rel.startsWith('app/')))), hook = read(path.join(appDir, 'resources/payload/app'), HOOK);
  const was = Object.keys(want).filter(rel => old.has(rel)).map(rel => [rel, old.get(rel).bytes, old.get(rel).sha]), local = {}, store = new Map([[sha256(listText), listText]]);
  for (const [rel, f] of next) if (rel.startsWith('app/')) store.set(f.sha, read(resources, rel));
  for (const [rel, sha] of Object.entries(want)) if (sha && !store.has(sha)) { if (have.has(sha)) local[sha] = have.get(sha); else store.set(sha, read(resources, rel)); }
  want[APP_LIST] = sha256(listText);
  // 내용은 미리 눌러 둔다(.br — move.mjs 가 푼다). 그 판이 읽는 gzip 만으로는 엔진·서버가 바뀐 판에서 3분의 1쯤 더 크다. 품질 11 은 1분 남짓 걸린다
  const kept = await Promise.all([...store].map(async ([sha, data]) => { const small = await pack(data, 11); return small.length < data.length ? [`.move/store/${sha}.br`, small] : [`.move/store/${sha}`, data]; }));
  const code = name => fs.readFileSync(new URL(`../deploy/desktop-from-asar/${name}`, import.meta.url));
  const files = [
    [HOOK, Buffer.concat([Buffer.from(HOOK_HEAD), hook])],   // 바꾸는 파일은 이것 하나 — 맨 앞에 둔다: 다른 드라이브에 설치한 0.9.2 는 파일을 옮기지 못하는데(EXDEV), 그때 아무것도 넣지 않은 채 멈춘다
    ['.move/move.mjs', code('move.mjs')], ['.move/switch.mjs', code('switch.mjs')], ['.move/file-swap.mjs', read(resources, 'app/file-swap.mjs')],
    ['.move/plan.json', Buffer.from(JSON.stringify({ version, from, hook: { path: `payload/app/${HOOK}`, sha: sha256(hook), head: Buffer.byteLength(HOOK_HEAD) }, want, was, local }))],
    ...kept,
  ].map(([rel, data]) => ({ path: rel, bytes: data.length, sha256: sha256(data), data }));
  const list = files.map(({ data, ...f }) => f);   // 0.9.2 의 unpackPatch 꼴: 표지 줄 + 목록 한 줄 + 이어 붙인 내용, 통째로 gzip
  const asset = zlib.gzipSync(Buffer.concat([Buffer.from('HWPXPATCH1\n' + JSON.stringify({ files: list }) + '\n'), ...files.map(f => f.data)]), { level: 9 });
  return { from, changed: Object.keys(want).length - 1, name: `hwpx-cowork-patch-${version}-from-${from}.bin`, asset, list };
}

export async function buildUpdate({ target, tag, keyPem, pqKeyPem, out, fromAsar = '', notes = '', previous = [], now = new Date(), publicKey = PATCH_PUBLIC_KEY, pqPublicKey = PATCH_PUBLIC_KEY_MLDSA }) {
  if (!target || !tag || !keyPem || !pqKeyPem || !out) throw new Error('--target --tag --key --pq-key --out 가 필요합니다.');
  if (fs.existsSync(out)) throw new Error(`이미 있는 폴더입니다: ${out}`);
  const info = JSON.parse(fs.readFileSync(path.join(target, 'BUILD-INFO.json'), 'utf8')), appDir = path.join(target, APP_DIR), resources = path.join(appDir, 'resources');
  // 앱에 든 목록이 지금 파일 그대로인지(목록을 넣은 뒤 빌드 폴더를 고쳤으면 설치한 앱과 어긋난다)
  const list = readAppFiles(appDir, info.version);
  if (fs.readFileSync(path.join(resources, APP_LIST), 'utf8') !== appListText(list)) throw new Error(`앱의 ${APP_LIST} 이 빌드 폴더의 파일과 다릅니다 — 다시 빌드하세요.`);
  if (JSON.parse(fs.readFileSync(path.join(resources, 'app/package.json'), 'utf8')).version !== info.version) throw new Error('앱 본체의 판 번호가 BUILD-INFO 와 다릅니다.');
  const setup = installerOf(target, info), move = fromAsar ? await packMove({ build: fromAsar, next: list.files, resources, version: info.version, shell: list.shell, listText: Buffer.from(appListText(list)) }) : null;

  // 같은 내용은 한 번만 싣는다. 압축해도 줄지 않는 것(그림·글꼴·ZIP)은 그대로 둔다
  const places = new Map(), blocks = []; let at = 0;
  const unique = [...new Map([...list.files].map(([rel, f]) => [f.sha, rel])).entries()].sort(([, a], [, b]) => (a < b ? -1 : 1));
  for (let i = 0; i < unique.length; i += 16) {
    const group = await Promise.all(unique.slice(i, i + 16).map(async ([sha, rel]) => { const data = fs.readFileSync(path.join(resources, ...rel.split('/'))), small = data.length ? await pack(data) : data; return [sha, small.length < data.length ? small : data]; }));
    for (const [sha, block] of group) { places.set(sha, { at, packed: block.length }); blocks.push(block); at += block.length; }
  }
  const files = new Map([...list.files].map(([rel, f]) => [rel, { ...f, ...places.get(f.sha) }]));
  const text = Buffer.from(JSON.stringify({ version: info.version, shell: list.shell, files: [...files].map(([rel, f]) => [rel, f.bytes, f.sha, f.at, f.packed]) }));
  const head = await pack(text), asset = Buffer.concat([head, ...blocks]);

  const body = { app: PATCH_APP, version: info.version, tag, notes, builtAt: now.toISOString(),
    // 옛 앱(app.asar)이 읽는 칸
    ...(move ? { base: move.from, full: false, asset: move.name, bytes: move.asset.length, sha256: sha256(move.asset), files: move.list, removed: [] }
      : { base: info.version, full: true, fullReasons: ['0.9.2 이하는 설치 파일로'], files: [], removed: [] }),
    ...(setup ? { installer: setup } : {}),
    tree: { asset: `hwpx-cowork-files-${info.version}.bin`, bytes: asset.length, sha256: sha256(asset), shell: list.shell, files: files.size, list: { bytes: head.length, sha256: sha256(text) } } };
  if (!filesInfo(body)) throw new Error('앱이 읽을 수 없는 묶음입니다(판 번호·태그를 보세요).');
  const manifest = signManifest(body, keyPem, pqKeyPem);
  verifyManifest(manifest, publicKey, pqPublicKey);   // 앱에 든 두 공개 열쇠로 풀리는지(다른 열쇠로 서명하면 여기서 멈춤)
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, body.tree.asset), asset);
  if (move) fs.writeFileSync(path.join(out, move.name), move.asset);
  fs.writeFileSync(path.join(out, PATCH_MANIFEST), JSON.stringify(manifest, null, 1) + '\n');
  return { out, version: body.version, asset: body.tree.asset, bytes: asset.length, sha256: body.tree.sha256, files: files.size, shell: list.shell, installer: setup?.asset || null, ...(move ? { fromAsar: { from: move.from, asset: move.name, changed: move.changed, bytes: move.asset.length } } : {}), previous: previous.map(build => costFrom(build, files, list.shell)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2), opt = {};
  const KNOWN = new Set(['--target', '--tag', '--key', '--pq-key', '--out', '--from-asar', '--notes', '--previous']);
  for (let i = 0; i < args.length; i += 2) {
    if (!KNOWN.has(args[i]) || args[i + 1] === undefined) { console.error(`모르는 인자 또는 값 없음: ${args[i]}`); process.exit(2); }
    opt[args[i].slice(2)] = args[i + 1];
  }
  const read = file => file && fs.readFileSync(file, 'utf8');
  console.log(JSON.stringify(await buildUpdate({ target: opt.target, tag: opt.tag, keyPem: read(opt.key), pqKeyPem: read(opt['pq-key']), out: opt.out, fromAsar: opt['from-asar'], notes: opt.notes || '', previous: opt.previous?.split(',').filter(Boolean) || [] }), null, 1));
}
