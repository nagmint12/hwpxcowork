// 0.9.2(앱 본체가 app.asar)를 작은 패치로 파일 단위 업데이트에 옮긴다(deploy/desktop-from-asar · make-desktop-patch --from-asar).
// 받고 넣는 쪽은 배포된 0.9.2 의 코드 그대로다(tests/fixtures/desktop-092/patch-update.mjs — 고치지 않는다: 이미 나간 앱은 바뀌지 않는다).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess, { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as shipped from './fixtures/desktop-092/patch-update.mjs';
import { APP_DIR } from '../scripts/desktop-files.mjs';
import { PATCH_MANIFEST, installerInfo } from '../deploy/desktop/patch-update.mjs';
import { APP_LIST, confirmStart, forgiveStart, installedList, readState, rescue, startUpdates, storeDir, takeReport, undoAtNextStart } from '../deploy/desktop/file-swap.mjs';
import { KEYS, REPO, build, check, github, install, noise, put, release, sent, tree, work } from './helpers/desktop-update.mjs';
import { copyTree, removeTree } from '../server/fs-safe.js';

const HOOK = 'payload/app/integrations/google-drive/desktop/electron.mjs', DRIVE = "export const installDesktopDrive = () => 'drive';\n";
const SWAP = fs.readFileSync(new URL('../deploy/desktop/file-swap.mjs', import.meta.url)), PAGE = noise('page', 30_000);
/** 0.9.2 꼴 빌드: 앱 본체는 app.asar, 파일 목록(app-files.json)이 없다 */
function asarBuild(root, changes = {}, more = {}) {
  build(root, '0.9.2', { [HOOK]: DRIVE, 'payload/app/web/app-111/page.js': PAGE, ...changes }, more); const resources = path.join(root, APP_DIR, 'resources');
  removeTree(path.join(resources, 'app')); fs.unlinkSync(path.join(resources, APP_LIST)); put(path.join(resources, 'app.asar'), 'old body 0.9.2');
  return root;
}
// 새 판: 서버·Node 가 바뀌고, 파일이 하나 없어지고 하나 생기고, 화면 폴더는 이름만 바뀐다
const NEXT = { [HOOK]: DRIVE, 'app/file-swap.mjs': SWAP, 'payload/app/server/index.js': 'server-v2', 'payload/app/scripts/old.mjs': null, 'payload/app/scripts/new.mjs': 'new', 'payload/app/web/app-222/page.js': PAGE, 'runtime/node.exe': 'node-v2' };
const nextBuild = (root, version = '0.9.3', changes = {}, more = {}) => build(root, version, { ...NEXT, ...changes }, more);

let boots = 0;
// HOOK 과 move.mjs 가 부르는 Electron — 시작할 때마다 globalThis.fakeElectron 을 새로 둔다
registerHooks({ resolve(name, context, next) {
  if (name === 'electron') return { shortCircuit: true, format: 'module', url: `data:text/javascript,${encodeURIComponent("const pass = part => new Proxy({}, { get: (_, key) => globalThis.fakeElectron[part][key] }); export const app = pass('app'), dialog = pass('dialog'), shell = pass('shell');")}` };
  const found = next(name, context); return found.url.includes('/.move/') ? { ...found, url: `${found.url}?${boots}` } : found;   // 켤 때마다 새 프로세스처럼 새로 읽는다
} });
/** 0.9.2 앱의 시작 차례: 받아 둔 패치를 넣고(그 판의 코드) → 창을 만들기 전에 HOOK 을 부른다. opened = 그대로 열림(거짓이면 앱을 끝냄) */
async function oldBoot(resources, profile, { between, ...options } = {}) {
  const seen = { spawned: [], boxes: [], relaunched: null }, spawn = childProcess.spawn;
  seen.report = shipped.applyPendingPatch({ profile, payload: path.join(resources, 'payload/app'), appVersion: '0.9.2', ...options });
  between?.();   // 패치를 넣은 뒤 HOOK 을 부르기 전
  const exited = new Promise(resolve => { globalThis.fakeElectron = { app: { getAppPath: () => path.join(resources, 'app.asar'), getPath: () => profile, relaunch: ({ args }) => { seen.relaunched = args; }, exit: resolve }, dialog: { showMessageBoxSync: box => { seen.boxes.push(box); return 0; } }, shell: {} }; });
  childProcess.spawn = (file, args, how) => { seen.spawned.push({ file, args, how }); const child = Object.assign(new EventEmitter(), { unref() {} }); setImmediate(() => child.emit(options.noSpawn ? 'error' : 'spawn', new Error('막힘'))); return child; }; syncBuiltinESMExports();
  try { seen.opened = await Promise.race([import(`${pathToFileURL(path.join(resources, ...HOOK.split('/')))}?${++boots}`).then(m => m.installDesktopDrive() === 'drive'), exited.then(() => false)]); } finally { childProcess.spawn = spawn; syncBuiltinESMExports(); }
  return seen;
}
const setAside = resources => fs.renameSync(path.join(resources, 'app.asar'), path.join(resources, 'update/old-body'));   // switch.mjs 가 하는 일(실제 실행은 첫 시험)
const ask = (resources, profile, fetchImpl, appVersion = '0.9.2') => shipped.downloadPatch({ repo: REPO, appVersion, payload: path.join(resources, 'payload/app'), profile, fetchImpl, publicKey: KEYS.pub, pqPublicKey: KEYS.pqPub });
const payloadOf = resources => Object.fromEntries(Object.entries(tree(path.join(resources, 'payload'))).filter(([rel]) => !rel.startsWith('app/.move/')));
/** 0.9.2 와 새 판의 빌드·릴리스 한 벌, 그리고 0.9.2 를 설치한 앱을 만드는 함수 */
async function scene(t, changes = {}) {
  const dir = await work(t, '옮기기 시험'), old = asarBuild(path.join(dir, 'b2'), {}, {}), next = nextBuild(path.join(dir, 'b3'), '0.9.3', changes, { setup: 'setup-file' }), out = path.join(dir, 'r3');
  const made = await release(next, out, { fromAsar: old }); let n = 0;
  return { dir, old, next, out, made, target: tree(path.join(next, APP_DIR, 'resources')), before: tree(path.join(old, APP_DIR, 'resources')), fresh() { const root = path.join(dir, `설치 ${++n}`); fs.mkdirSync(root); return [install(old, path.join(root, 'app')), path.join(root, '프로필')]; } };
}

test('0.9.2 앱이 작은 패치로 옮겨 와 새 판과 똑같아지고, 그 뒤로는 파일 단위로 업데이트된다', async t => {
  const s = await scene(t), [app, profile] = s.fresh(), log = [];
  assert.equal(s.made.fromAsar.from, '0.9.2'); assert.equal(s.made.fromAsar.asset, 'hwpx-cowork-patch-0.9.3-from-0.9.2.bin');
  const r = await ask(app, profile, github(s.out, { log })); assert.equal(r.action, 'patch'); assert.equal(r.version, '0.9.3'); assert.equal(r.ready, true); assert.equal(r.bytes, s.made.fromAsar.bytes);
  assert.ok(sent(log) < 20_000, `엔진(700KB)·이름만 바뀐 화면(30KB)은 받지 않는다: ${sent(log)}`); assert.deepEqual(tree(app), s.before, '받기만으로는 그대로');

  // 다시 시작 → 0.9.2 가 패치를 넣고 HOOK 을 부른다 → 새 본체를 놓고 switch.mjs 를 띄운 뒤 끝난다. 이때까지 옛 앱의 파일은 온전하다
  process.argv.push('--mode', 'personal', '한글 문서.hwpx');
  let seen; try { seen = await oldBoot(app, profile); } finally { process.argv.splice(-3); }
  assert.equal(seen.report.ok, true); assert.equal(seen.opened, false); assert.deepEqual(seen.boxes, []); assert.equal(seen.spawned.length, 1);
  const { file, args, how } = seen.spawned[0]; assert.equal(file, path.join(app, 'runtime/node.exe')); assert.deepEqual([how.detached, how.windowsHide, how.stdio], [true, true, 'ignore']);
  assert.deepEqual(args.slice(0, 3), [path.join(app, 'update/switch.mjs'), String(process.pid), process.execPath]); assert.deepEqual(args.slice(-3), ['--mode', 'personal', '한글 문서.hwpx'], '더블클릭한 문서도 넘긴다');
  assert.deepEqual(tree(path.join(app, 'payload')), tree(path.join(s.old, APP_DIR, 'resources/payload')), '여기서 멈춰도 온전한 0.9.2 다'); assert.ok(fs.existsSync(path.join(app, 'app.asar')));
  assert.equal(shipped.effectiveVersion('0.9.2', path.join(app, 'payload/app')), '0.9.2'); assert.deepEqual(fs.readdirSync(path.join(profile, 'updates')), [], '받은 파일의 사본도 남기지 않는다');

  // switch.mjs 를 실제로 돌린다: 끝난 앱의 PID, 다시 열 exe 자리에는 받은 인자를 적는 작은 프로그램
  const opened = path.join(s.dir, '열림.json'), marker = path.join(s.dir, 'exe.mjs'), gone = spawnSync(process.execPath, ['-e', '']).pid;
  put(marker, "import fs from 'node:fs'; const [out, ...args] = process.argv.slice(2); fs.writeFileSync(out + '.tmp', JSON.stringify(args)); fs.renameSync(out + '.tmp', out);");
  assert.equal(spawnSync(process.execPath, [args[0], String(gone), process.execPath, marker, opened, '한글 문서.hwpx', '--a b']).status, 0);
  for (let i = 0; i < 100 && !fs.existsSync(opened); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(JSON.parse(fs.readFileSync(opened, 'utf8')), ['한글 문서.hwpx', '--a b']); assert.equal(fs.existsSync(path.join(app, 'app.asar')), false, '이제 새 본체가 열린다');

  // 새 본체의 첫 시작: 다시 시작하지 않고 바로 새 판이 된다
  assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), s.target, '설치 파일로 깐 새 판과 똑같다'); assert.equal(installedList(app).version, '0.9.3');
  assert.deepEqual(takeReport(app), { ok: true, version: '0.9.3', from: '0.9.2', why: undefined, left: undefined }); confirmStart(app);
  assert.deepEqual(fs.readdirSync(path.join(app, 'update')).sort(), ['applied.json', 'store'], '확정하면 옛 본체·도우미를 치운다'); assert.equal(rescue(app), false); assert.deepEqual(startUpdates(app), { restart: false });

  // 다음 판은 파일 단위로, 0.9.2 용 패치는 계속 그 판에만
  const later = nextBuild(path.join(s.dir, 'b4'), '0.9.4', { 'payload/app/server/index.js': 'server-v3' }); await release(later, path.join(s.dir, 'r4'), { fromAsar: s.old }); const small = [];
  const d = await check(app, profile, github(path.join(s.dir, 'r4'), { log: small })); assert.equal(d.action, 'files'); assert.equal(d.count, 2); assert.ok(sent(small) < 3000 && small.every(([name]) => !name.includes('-from-')));
  startUpdates(app); assert.deepEqual(tree(app), tree(path.join(later, APP_DIR, 'resources')));
});

test('옮긴 뒤 치우지 못한 파일은 새 본체가 치운다', async t => {
  const s = await scene(t), [app, profile] = s.fresh(), unlink = fs.unlinkSync; await ask(app, profile, github(s.out));
  fs.unlinkSync = file => { if (String(file).includes(`.move${path.sep}`)) throw Object.assign(new Error('백신이 읽는 중'), { code: 'EBUSY' }); return unlink(file); };
  try { assert.equal((await oldBoot(app, profile)).spawned.length, 1); } finally { fs.unlinkSync = unlink; }
  assert.ok(fs.existsSync(path.join(app, 'payload/app/.move/move.mjs'))); assert.deepEqual(payloadOf(app), payloadOf(path.join(s.old, APP_DIR, 'resources')));
  setAside(app); assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), s.target);
});

// 판 번호만 바꿔 0.9.2 의 코드로 본다. 0.8.5·0.8.10·0.9.0·0.9.1 의 실제 코드도 같은 답(full)을 내는 것을 배포된 app.asar 로 확인했다(2026-12-24) — 그 판들은 설치 파일을 스스로 받지 못하고 내려받기 페이지를 연다
test('기준이 다른 옛 판은 설치 파일로, 새 앱은 옛 칸을 보지 않는다', async t => {
  const s = await scene(t), [app, profile] = s.fresh(), body = shipped.verifyManifest(JSON.parse(fs.readFileSync(path.join(s.out, PATCH_MANIFEST), 'utf8')), KEYS.pub, KEYS.pqPub);
  for (const version of ['0.7.6', '0.8.10', '0.9.0', '0.9.1']) { const r = await ask(app, profile, github(s.out), version); assert.equal(r.action, 'full', version); assert.equal(r.installer.asset, 'HwpxCowork-Setup-0.9.3-20261230.exe'); }
  assert.equal(body.files[0].path, HOOK.slice('payload/app/'.length)); assert.ok(body.files.slice(1).every(f => f.path.startsWith('.move/')), '바꾸는 파일은 하나, 나머지는 새 폴더에'); assert.deepEqual(body.removed, []); assert.ok(installerInfo(body));
  // --from-asar 를 주지 않으면 0.9.2 도 설치 파일로
  await release(s.next, path.join(s.dir, 'plain')); assert.equal((await ask(app, profile, github(path.join(s.dir, 'plain')))).action, 'full');
});

test('새 판이 두 번 열리지 않으면 세 번째 시작에서 0.9.2 로 돌아가고, 그 판은 다시 넣지 않는다', async t => {
  const s = await scene(t), [app, profile] = s.fresh(); await ask(app, profile, github(s.out)); await oldBoot(app, profile); setAside(app);
  assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), s.target);
  assert.deepEqual(startUpdates(app), { restart: true, old: true }); assert.equal(fs.readFileSync(path.join(app, 'app.asar'), 'utf8'), 'old body 0.9.2'); assert.deepEqual(payloadOf(app), payloadOf(path.join(s.old, APP_DIR, 'resources')));
  assert.match(takeReport(app).why, /열리지 않았습니다/); assert.equal((await oldBoot(app, profile)).opened, true, '0.9.2 로 열린다');
  // 0.9.2 가 같은 판을 또 받아 와도 옮기지 않고 알린 뒤 쓰던 판으로 다시 연다. 켤 때 하는 확인은 며칠 쉰다
  assert.equal((await ask(app, profile, github(s.out))).action, 'patch'); const again = await oldBoot(app, profile);
  assert.equal(again.opened, false); assert.equal(again.spawned.length, 0); assert.ok(Array.isArray(again.relaunched)); assert.equal(again.boxes.length, 1); assert.match(again.boxes[0].message, /0\.9\.3 업데이트를 적용하지 못했습니다/); assert.match(again.boxes[0].detail, /열리지 않았습니다[\s\S]*설치 파일/);
  assert.deepEqual(payloadOf(app), payloadOf(path.join(s.old, APP_DIR, 'resources'))); assert.equal(fs.existsSync(path.join(app, 'payload/app/.move')), false); assert.deepEqual(fs.readdirSync(storeDir(app)), []);
  assert.ok(JSON.parse(fs.readFileSync(path.join(profile, 'updates/last-check.json'), 'utf8')).at > Date.now() + 6 * 86400e3); assert.equal((await oldBoot(app, profile)).opened, true, '다시 연 뒤에는 그대로 열린다');
  // 그다음 판은 다시 옮긴다
  const later = nextBuild(path.join(s.dir, 'b4'), '0.9.4'); await release(later, path.join(s.dir, 'r4'), { fromAsar: s.old }); await ask(app, profile, github(path.join(s.dir, 'r4')));
  assert.equal((await oldBoot(app, profile)).spawned.length, 1); setAside(app); assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), tree(path.join(later, APP_DIR, 'resources'))); assert.equal(takeReport(app).ok, true, '앞서 실패한 일은 알리지 않는다');
});

test('새 본체를 불러오지 못하거나, 오류 창에서 되돌리기를 고르거나, 넣다가 잠긴 파일을 만나도 0.9.2 로', async t => {
  const s = await scene(t), old = payloadOf(path.join(s.old, APP_DIR, 'resources'));
  const moved = async () => { const [app, profile] = s.fresh(); await ask(app, profile, github(s.out)); await oldBoot(app, profile); setAside(app); return [app, profile]; };
  const back = app => { assert.ok(fs.existsSync(path.join(app, 'app.asar'))); assert.deepEqual(payloadOf(app), old); assert.equal(readState(app, 'pending'), null); assert.equal(readState(app, 'job'), null); };
  const [broken] = await moved(); assert.equal(rescue(broken), true, 'start.mjs 가 본체를 못 부름 — 업데이트를 넣기도 전'); back(broken); assert.equal(readState(broken, 'failed').version, '0.9.3'); assert.equal(rescue(broken), false);
  const [late] = await moved(); startUpdates(late); assert.equal(rescue(late), true); back(late);
  const [asked] = await moved(); startUpdates(asked); undoAtNextStart(asked); assert.deepEqual(startUpdates(asked), { restart: true, old: true }); back(asked);
  const [locked, profile] = await moved(); const rename = (a, b) => { if (b.endsWith(`server${path.sep}index.js`) || a.endsWith(`server${path.sep}index.js`)) throw Object.assign(new Error('잠김'), { code: 'EBUSY', path: b }); fs.renameSync(a, b); };
  assert.deepEqual(startUpdates(locked, { rename, retries: 0 }), { restart: true, old: true }); back(locked); assert.equal(readState(locked, 'failed').count, 1);
  // 한 번 넣지 못한 것은 다시 해 본다
  await ask(locked, profile, github(s.out)); await oldBoot(locked, profile); setAside(locked); assert.deepEqual(startUpdates(locked), { restart: false }); assert.deepEqual(tree(locked), s.target);
});

/** 파일 하나를 다른 프로그램이 붙들고 있는 것처럼: match 에 맞는 자리의 fs 호출이 times 번 실패한다 */
function held(name, match, times, code = 'EBUSY') { const real = fs[name]; let n = 0; fs[name] = (...args) => { if (args.some(a => typeof a === 'string' && match.test(a.replaceAll(path.sep, '/'))) && n++ < times) throw Object.assign(new Error('잠김'), { code, path: args[0] }); return real(...args); }; return () => { fs[name] = real; return n; }; }
const moveOver = async (s) => { const [app, profile] = s.fresh(); await ask(app, profile, github(s.out)); await oldBoot(app, profile); setAside(app); return [app, profile]; };

test('새 본체의 첫 시작에서 파일을 바꾸기도 전에 막혀도 새 본체에 옛 서버가 붙은 채로 열리지 않는다', async t => {
  const s = await scene(t), old = payloadOf(path.join(s.old, APP_DIR, 'resources')), quick = { retries: 3, retryMs: 1 };
  // 잠깐 붙든 파일은 기다렸다가 넣는다
  const [brief] = await moveOver(s); let free = held('openSync', /payload\/app\/server\/index\.js$/, 2); try { assert.deepEqual(startUpdates(brief, quick), { restart: false }); } finally { assert.ok(free() >= 2); } assert.deepEqual(tree(brief), s.target);
  // 끝까지 붙들었거나(읽지도 못함) 디스크가 꽉 차 기록을 못 쓰면 0.9.2 로
  for (const [name, match, code] of [['openSync', /payload\/app\/server\/index\.js$/, 'EBUSY'], ['openSync', /update\/job\.json\.tmp$/, 'ENOSPC'], ['unlinkSync', /update\/pending\.json$/, 'EBUSY']]) {
    const [app, profile] = await moveOver(s); free = held(name, match, Infinity, code); let r; try { r = startUpdates(app, { retries: 1, retryMs: 1 }); } finally { free(); }
    assert.deepEqual(r, { restart: true, old: true }, `${match}`); assert.ok(fs.existsSync(path.join(app, 'app.asar'))); assert.deepEqual(payloadOf(app), old, `${match}`);
    assert.equal((await oldBoot(app, profile)).opened, true); await ask(app, profile, github(s.out)); await oldBoot(app, profile); setAside(app); assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), s.target, `${match} — 다시 업데이트`);
  }
});

test('되돌릴 때 옛 본체가 잠겨 있으면 다음에 켤 때 이어 되돌린다', async t => {
  const s = await scene(t), old = payloadOf(path.join(s.old, APP_DIR, 'resources')), [app] = await moveOver(s); startUpdates(app); undoAtNextStart(app);
  const free = held('renameSync', /update\/old-body$/, Infinity); let r; try { r = startUpdates(app, { retries: 1, retryMs: 1 }); } finally { free(); }
  assert.deepEqual(r, { restart: false }); assert.ok(readState(app, 'job')?.oldBody, '하던 일이 남아 있다'); assert.match(takeReport(app).left, /EBUSY/);
  assert.deepEqual(startUpdates(app), { restart: true, old: true }); assert.ok(fs.existsSync(path.join(app, 'app.asar'))); assert.deepEqual(payloadOf(app), old); assert.equal(readState(app, 'job'), null);
});

test('되돌리기가 덜 끝난 채 앱이 열려도 확정하지 않는다 — 다음에 켤 때 마저 되돌린다', async t => {
  const s = await scene(t), once = { retries: 1, retryMs: 1 };
  // 0.9.2 에서 옮겨 온 앱: 옛 본체가 잠김
  const [app] = await moveOver(s); startUpdates(app); undoAtNextStart(app); let free = held('renameSync', /update\/old-body$/, Infinity); try { startUpdates(app, once); confirmStart(app); } finally { free(); }
  assert.equal(readState(app, 'applied').confirmed, false); assert.ok(readState(app, 'job')); assert.ok(fs.existsSync(path.join(app, 'update/old-body')));
  assert.deepEqual(startUpdates(app), { restart: true, old: true }); assert.deepEqual(payloadOf(app), payloadOf(path.join(s.old, APP_DIR, 'resources')));
  // 새 앱끼리: 되돌릴 파일이 잠김
  const later = nextBuild(path.join(s.dir, 'b5'), '0.9.5', { 'payload/app/server/index.js': 'server-v5', 'payload/app/scripts/new.mjs': 'new-v5' }); await release(later, path.join(s.dir, 'r5'));
  const next = install(s.next, path.join(s.dir, 'next')); await check(next, path.join(s.dir, 'np'), github(path.join(s.dir, 'r5'))); startUpdates(next); undoAtNextStart(next);
  free = held('renameSync', /payload\/app\/server\/index\.js$/, Infinity); try { assert.deepEqual(startUpdates(next, once), { restart: false }); confirmStart(next); } finally { free(); }
  assert.equal(readState(next, 'applied').confirmed, false); assert.deepEqual(startUpdates(next), { restart: false }); assert.deepEqual(tree(next), s.target); assert.equal(readState(next, 'job'), null);
});

test('다 넣은 뒤 바꾸는 중 기록이 잠겨 남아도 멀쩡한 새 판을 되돌리지 않는다', async t => {
  const s = await scene(t), [app] = await moveOver(s), free = held('unlinkSync', /update\/job\.json$/, 21); try { assert.deepEqual(startUpdates(app), { restart: false }); } finally { free(); }   // 5초(20번) 넘게 잠김
  assert.ok(readState(app, 'job')); confirmStart(app); assert.equal(readState(app, 'job'), null); assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), s.target);
  const [stuck] = await moveOver(s); startUpdates(stuck); fs.copyFileSync(path.join(stuck, 'update/applied.json'), path.join(stuck, 'update/job.json')); const lock = held('unlinkSync', /update\/job\.json$/, Infinity);
  const wait = Atomics.wait; Atomics.wait = () => 'timed-out'; try { assert.throws(() => confirmStart(stuck), /잠김/); } finally { lock(); Atomics.wait = wait; }
  assert.equal(readState(stuck, 'applied').confirmed, false); assert.ok(fs.existsSync(path.join(stuck, 'update/old-body')), '확정하지 못했으면 옛 본체도 남아 있다');
});

test('넣은 직후 백신이 옮기기 파일을 격리하면 쓰던 판으로 열리고, 옛 앱이 새 판이라고 여기지 않는다', async t => {
  const s = await scene(t);
  for (const name of ['move.mjs', 'file-swap.mjs', 'plan.json']) {
    const [app, profile] = s.fresh(), payload = path.join(app, 'payload/app'); await ask(app, profile, github(s.out)); const seen = await oldBoot(app, profile, { between: () => fs.unlinkSync(path.join(payload, '.move', name)) });
    assert.equal(seen.opened, true, name); assert.ok(fs.existsSync(path.join(app, 'app.asar'))); assert.equal(shipped.effectiveVersion('0.9.2', payload), '0.9.2', name);
    assert.equal((await ask(app, profile, github(s.out))).action, 'patch', name); await oldBoot(app, profile); setAside(app); assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), s.target, name);
  }
});

test('판이 바뀌며 폴더가 파일로, 파일이 폴더로 바뀌어도 넣고 되돌린다', async t => {
  const dir = await work(t, '폴더 시험'), old = asarBuild(path.join(dir, 'b2'), { 'payload/app/lib/x/a.js': 'a', 'payload/app/lib/x/b/c.js': 'c', 'payload/app/lib/y': 'y' }), next = nextBuild(path.join(dir, 'b3'), '0.9.3', { 'payload/app/lib/x': 'x 는 이제 파일', 'payload/app/lib/y/z.js': 'y 는 이제 폴더' });
  await release(next, path.join(dir, 'r3'), { fromAsar: old }); const app = install(old, path.join(dir, 'app')), profile = path.join(dir, 'p'), before = payloadOf(app);
  await ask(app, profile, github(path.join(dir, 'r3'))); await oldBoot(app, profile); setAside(app); assert.deepEqual(startUpdates(app), { restart: false }); assert.deepEqual(tree(app), tree(path.join(next, APP_DIR, 'resources')));
  undoAtNextStart(app); assert.deepEqual(startUpdates(app), { restart: true, old: true }); assert.deepEqual(payloadOf(app), before);
});

test('여는 도중에 사용자가 닫은 시작은 세지 않는다', async t => {
  const s = await scene(t), [app, profile] = s.fresh(); await ask(app, profile, github(s.out)); await oldBoot(app, profile); setAside(app);
  for (let i = 0; i < 6; i++) { assert.deepEqual(startUpdates(app), { restart: false }, `${i + 1}번째`); forgiveStart(app); }
  startUpdates(app); confirmStart(app); forgiveStart(app); assert.deepEqual(tree(app), s.target); assert.equal(readState(app, 'applied').confirmed, true);
});

test('옮기기를 시작하지 못하면 알리고 쓰던 판으로 다시 연다', async t => {
  const s = await scene(t), [app, profile] = s.fresh(); await ask(app, profile, github(s.out)); const seen = await oldBoot(app, profile, { noSpawn: true });
  assert.equal(seen.opened, false); assert.ok(Array.isArray(seen.relaunched)); assert.equal(seen.boxes.length, 1); assert.match(seen.boxes[0].detail, /막힘/); assert.deepEqual(payloadOf(app), payloadOf(path.join(s.old, APP_DIR, 'resources'))); assert.equal(readState(app, 'pending'), null);
  assert.equal((await oldBoot(app, profile)).opened, true); await ask(app, profile, github(s.out)); assert.equal((await oldBoot(app, profile)).spawned.length, 1, '한 번은 더 해 본다');
});

test('다른 드라이브에 설치한 0.9.2(파일을 옮기지 못하는 결함)는 아무것도 바뀌지 않는다', async t => {
  const s = await scene(t), [app, profile] = s.fresh(); await ask(app, profile, github(s.out));
  const rename = (a, b) => { if (a.startsWith(app) !== b.startsWith(app)) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV', path: a }); fs.renameSync(a, b); };
  const seen = await oldBoot(app, profile, { rename }); assert.equal(seen.report.ok, false); assert.match(seen.report.error, /EXDEV/); assert.deepEqual(seen.report.notRestored, []); assert.equal(seen.opened, true); assert.deepEqual(tree(app), s.before);
});

// 모든 자리를 보면 1분 남짓이라 평소에는 셋에 하나씩만 본다 — 업데이트 코드를 고쳤으면 HWPX_PART=1·2·3 을 모두 돌린다
for (const part of [Number(process.env.HWPX_PART || 1) - 1]) test(`언제 전원이 꺼져도 0.9.2 아니면 온전한 새 판으로 열리고, 다시 업데이트하면 새 판이 된다(${part + 1}/3)`, { timeout: 180_000 }, async t => {
  const s = await scene(t), old = payloadOf(path.join(s.old, APP_DIR, 'resources')), WRITES = ['writeFileSync', 'renameSync', 'linkSync', 'copyFileSync', 'unlinkSync', 'rmdirSync', 'mkdirSync'];
  const [ready, readyProfile] = s.fresh(); await ask(ready, readyProfile, github(s.out)); let n = 0;
  /** 지금 디스크 상태로 앱을 켠다 — app.asar 가 있으면 0.9.2, 없으면 새 본체. 스스로 다시 시작하면 따라간다. 열린 판을 돌려준다 */
  const power = async (app, profile, dead = () => false) => {
    for (let i = 0; i < 6 && !dead(); i++) {
      if (fs.existsSync(path.join(app, 'app.asar'))) { const seen = await oldBoot(app, profile); if (dead()) return null; if (seen.opened) return '0.9.2'; if (seen.spawned.length) setAside(app); continue; }
      if (startUpdates(app, { retries: 0 }).restart) continue; if (dead()) return null; confirmStart(app); return installedList(app).version;
    }
    if (!dead()) assert.fail('끝없이 다시 시작한다'); return null;
  };
  const ends = {}, sync = fs.fsyncSync; fs.fsyncSync = () => {}; t.after(() => { fs.fsyncSync = sync; });   // 꺼지는 자리는 쓰기 호출로 흉내 내므로 디스크에 내려쓰기는 기다리지 않는다
  for (let k = part; ; k += 3) {
    const root = path.join(s.dir, `꺼짐 ${++n}`), app = path.join(root, 'app'), profile = path.join(root, '프로필'); fs.mkdirSync(root); copyTree(ready, app); copyTree(readyProfile, profile);
    const pending = path.join(profile, 'updates/pending.json'), p = JSON.parse(fs.readFileSync(pending, 'utf8')); p.staged = path.join(profile, 'updates', path.basename(p.staged)); fs.writeFileSync(pending, JSON.stringify(p));
    // k 번 쓴 뒤로는 어떤 쓰기도 되지 않는다(= 그 순간 전원이 꺼짐)
    const real = Object.fromEntries(WRITES.map(name => [name, fs[name]])); let count = 0, off = false;
    for (const name of WRITES) fs[name] = (...args) => { if (off || count++ >= k) { off = true; throw Object.assign(new Error('전원 꺼짐'), { code: 'POWER' }); } return real[name](...args); };
    let whole; try { whole = await power(app, profile, () => off).catch(error => { if (!off) throw error; return null; }); } finally { Object.assign(fs, real); }
    if (!off) { assert.equal(whole, '0.9.3'); assert.ok(k > 40, `쓰기 ${k}번`); removeTree(root); t.diagnostic(`쓰기 ${count}번 가운데 셋에 하나씩, 다시 켰을 때 ${JSON.stringify(ends)}`); break; }
    const version = await power(app, profile), where = `쓰기 ${k}번 뒤 꺼짐 → ${version}`; ends[version] = (ends[version] || 0) + 1;
    if (version === '0.9.2') {
      assert.ok(fs.existsSync(path.join(app, 'app.asar')), `${where}: 새 본체에 옛 서버가 붙은 채로 열리지 않는다`); assert.deepEqual(payloadOf(app), old, where); assert.equal(shipped.effectiveVersion('0.9.2', path.join(app, 'payload/app')), '0.9.2', where);
      await ask(app, profile, github(s.out)); assert.equal(await power(app, profile), '0.9.3', `${where}, 다시 업데이트`);
    }
    assert.deepEqual(tree(app), s.target, where); assert.deepEqual(fs.readdirSync(path.join(app, 'update')).filter(name => name !== 'failed.json').sort(), ['applied.json', 'store'], where); removeTree(root);
  }
  assert.ok(ends['0.9.2'] > 0 && ends['0.9.3'] > 0, JSON.stringify(ends));
});

test('만들기: 옮길 수 없는 빌드면 멈춘다', async t => {
  const dir = await work(t), next = nextBuild(path.join(dir, 'b3')), other = asarBuild(path.join(dir, 'other'), {}, { electron: 'electron-42' }), folder = nextBuild(path.join(dir, 'b1'), '0.9.2');
  await assert.rejects(release(next, path.join(dir, 'r'), { fromAsar: folder }), /app\.asar 인 빌드가 아닙니다/); await assert.rejects(release(next, path.join(dir, 'r'), { fromAsar: other }), /Electron 부분이 달라/); assert.equal(fs.existsSync(path.join(dir, 'r')), false);
  // 명령줄도 --from-asar 를 받는다. 앱에 든 공개 열쇠와 짝이 아닌 시험 열쇠라서 마지막 서명 확인에서 멈추고, 아무것도 남기지 않는다
  const old = asarBuild(path.join(dir, 'b2')); put(path.join(dir, 'ed.pem'), KEYS.priv); put(path.join(dir, 'pq.pem'), KEYS.pqPriv); const cli = (...more) => spawnSync(process.execPath, ['scripts/make-desktop-patch.mjs', '--target', next, '--tag', 't', '--key', path.join(dir, 'ed.pem'), '--pq-key', path.join(dir, 'pq.pem'), '--out', path.join(dir, 'cli'), ...more], { encoding: 'utf8' });
  assert.match(cli('--from-asar', old).stderr, /서명이 맞지 않습니다/); assert.match(cli('--from-asar', folder).stderr, /app\.asar 인 빌드가 아닙니다/); assert.match(cli('--from-asar').stderr, /모르는 인자 또는 값 없음/); assert.equal(fs.existsSync(path.join(dir, 'cli')), false);
});
