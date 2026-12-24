// [hwpx-cowork] 2026-12-24 앱 본체가 app.asar 인 판(0.9.2)을 파일 단위로 업데이트하는 앱으로 옮긴다 — 설치 파일(250MB) 대신 작은 패치로.
// 그 판의 앱이 받는 패치에만 실린다(scripts/make-desktop-patch.mjs --from-asar). 새 앱에는 들어가지 않는다.
// 0.9.2 의 업데이트는 payload/app 안의 파일만 바꿀 수 있고, app.asar 는 앱이 켜져 있는 동안 잠긴다. 그래서 패치는 앱이 창·서버를 띄우기 전에 부르는
// 파일 하나(plan.hook)만 바꾸고 나머지는 모두 새 폴더 .move(이 폴더)에 둔다. 그 파일이 leaveAsar 를 부르면:
//   1) 새 본체를 resources/app 에 놓고(app.asar 가 있는 동안은 쓰이지 않는다), 바뀐 파일을 '받아 둔 업데이트'로 준비한다
//   2) 패치가 남긴 것을 모두 되돌린다 — 여기서 멈춰도 온전한 0.9.2 다
//   3) switch.mjs 를 띄우고 앱을 끝낸다. switch.mjs 가 app.asar 를 비켜 놓고 앱을 다시 열면 새 본체가 업데이트를 넣는다(file-swap.mjs)
// 어디서 실패하든 0.9.2 로 열린다. 새 판이 열리지 않으면 file-swap.mjs 가 비켜 둔 app.asar 를 제자리로 돌린다.
// fs.rmSync·cpSync 는 쓰지 않는다 — Node 24 에서 한글 경로면 프로세스가 통째로 죽는다.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { APP_LIST, MAX_FAILS, dropState, errorText, hashFile, inside, linkOrCopy, noteFailure, readState, retrying, setFiles, storeDir, writeState } from './file-swap.mjs';

const here = import.meta.dirname, payload = path.dirname(here), resources = path.resolve(payload, '../..'), update = path.join(resources, 'update');
const RELEASES = 'https://github.com/nagmint12/hwpxcowork/releases/latest';

function files(dir, base = dir) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  return entries.flatMap(e => e.isDirectory() ? files(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name)).split(path.sep).join('/')]);
}
function removeTree(dir) {
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return; throw error; }
  for (const e of entries) if (e.isDirectory()) removeTree(path.join(dir, e.name)); else fs.unlinkSync(path.join(dir, e.name));
  fs.rmdirSync(dir);
}
const quietly = fn => { try { fn(); } catch { /* 남아도 해가 없다 */ } };

const store = storeDir(resources), kept = sha => path.join(store, sha);
const put = (sha, data) => { quietly(() => fs.unlinkSync(kept(sha))); fs.writeFileSync(kept(sha), data); };   // 앞서 옮기다 만 것과 하드 링크로 이어져 있을 수 있어 덮어쓰지 않는다

/** 1) 새 본체와 바뀐 파일을 준비한다. 지금 앱이 쓰는 파일은 건드리지 않는다 */
function prepare(plan) {
  fs.mkdirSync(store, { recursive: true });
  for (const name of files(path.join(here, 'store'))) {
    const from = path.join(here, 'store', name);
    if (name.endsWith('.br')) put(name.slice(0, -3), zlib.brotliDecompressSync(fs.readFileSync(from))); else linkOrCopy(from, kept(name));
  }
  for (const [sha, rel] of Object.entries(plan.local)) linkOrCopy(inside(resources, rel), kept(sha));   // 자리(폴더 이름)만 바뀐 파일
  const next = JSON.parse(fs.readFileSync(kept(plan.want[APP_LIST]), 'utf8'));
  const body = Object.fromEntries(next.files.filter(([rel]) => rel.startsWith('app/')).map(([rel, , sha]) => [rel, sha]));
  for (const sha of new Set([...Object.values(body), ...Object.values(plan.want)])) if (sha && hashFile(kept(sha)) !== sha) throw new Error('받은 파일이 손상되었습니다.');
  for (const rel of files(path.join(resources, 'app'))) body[`app/${rel}`] ??= null;   // 지난번에 옮기다 만 판의 파일
  // 지금 판의 파일 목록 = 새 판의 목록에서 바뀔 파일만 지금 것으로. 이 목록이 있어야 새 본체가 업데이트를 넣고, 그 뒤에도 파일 단위로 받는다
  const list = Buffer.from(JSON.stringify({ version: plan.from, shell: next.shell, files: [...next.files.filter(([rel]) => !(rel in plan.want)), ...plan.was] })), sha = createHash('sha256').update(list).digest('hex');
  put(sha, list);
  setFiles(resources, { ...body, [APP_LIST]: sha });
  fs.copyFileSync(path.join(here, 'switch.mjs'), path.join(update, 'switch.mjs'));
  dropState(resources, 'job'); dropState(resources, 'applied');
  const rest = Object.fromEntries(files(here).map(rel => [`payload/app/.move/${rel}`, null]));   // 바로 뒤에 치우지만, 백신이 붙들어 남은 것이 있으면 새 본체가 치운다
  writeState(resources, 'pending', { version: plan.version, want: { ...plan.want, ...rest }, oldBody: true, at: new Date().toISOString() });
}

/** 2) 0.9.2 의 패치가 남긴 것을 되돌린다. 적용 기록 → hook 차례여야 한다: 기록만 지우고 끊겨도 hook 이 다시 불려 이어 한다 */
function restoreOld(plan, profile) {
  const state = path.join(payload, '.hwpx-patch'); let backup = '';
  quietly(() => { backup = JSON.parse(fs.readFileSync(path.join(state, 'applied.json'), 'utf8')).backup; });
  retrying()(() => removeTree(state));   // 남으면 옛 앱이 이미 새 판이라고 여긴다
  const hook = inside(resources, plan.hook.path);   // 원래 파일은 지금 파일에서 앞에 붙인 줄(head 바이트)을 뺀 것이다
  if (hashFile(hook) !== plan.hook.sha) { fs.mkdirSync(store, { recursive: true }); put(plan.hook.sha, fs.readFileSync(hook).subarray(plan.hook.head)); setFiles(resources, { [plan.hook.path]: plan.hook.sha }); }
  quietly(() => removeTree(here));
  if (typeof backup === 'string' && path.dirname(backup) === path.join(profile, 'updates') && path.basename(backup).startsWith('backup-')) quietly(() => removeTree(backup));   // 받은 파일의 사본
}

/** 지금 실행과 같은 인자. 검증 실행은 같은 프로필을 이어 쓰는 꼴로 바꾼다(deploy/desktop/main.mjs relaunchApp 과 같다) */
function sameArgs(app) {
  const args = process.argv.slice(1), at = args.findIndex(a => a === '--verification-profile' || a === '--verification-resume');
  if (at < 0) return args;
  const profile = app.getPath('userData'), token = randomUUID();
  fs.writeFileSync(path.join(profile, '.office-tabs-relaunch'), token, { mode: 0o600 });
  args.splice(at, args[at] === '--verification-resume' ? 3 : 2, '--verification-resume', profile, token);
  return args;
}
/** 3) 앱이 끝나기를 기다렸다가 본체를 바꾸고 다시 여는 작은 프로그램(함께 설치된 Node) */
async function startSwitch(app) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(NODE_OPTIONS|NODE_PATH|ELECTRON_)/i.test(key)));
  const child = spawn(path.join(resources, 'runtime', 'node.exe'), [path.join(update, 'switch.mjs'), String(process.pid), process.execPath, ...sameArgs(app)], { env, detached: true, windowsHide: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('error', reject); child.once('spawn', resolve); });
  child.unref();
}

/** 옛 앱의 주 프로세스에서 창을 만들기 전에 부른다. 옮기기를 시작했으면(또는 실패해 다시 열면) 앱을 끝내므로 돌아오지 않는다 */
export async function leaveAsar({ app, dialog, shell }, { launch = startSwitch } = {}) {
  if (path.basename(app.getAppPath()) !== 'app.asar') return;
  const plan = JSON.parse(fs.readFileSync(path.join(here, 'plan.json'), 'utf8')), profile = app.getPath('userData'), before = readState(resources, 'failed');
  const over = before?.version === plan.version && before.count >= MAX_FAILS;   // 이 PC 에서 이미 열리지 않은 판
  let why = over ? before.why : '';
  const failed = error => { why = errorText(error); noteFailure(resources, plan.version, why, { from: plan.from, reported: true }); };
  if (!over) { try { prepare(plan); } catch (error) { failed(error); } }
  try { restoreOld(plan, profile); } catch (error) { failed(error); throw error; }   // 되돌리지 못하면 이번에는 쓰던 판으로 그대로 열고(hook 이 감싸고 있다) 다음에 켤 때 다시 한다 — 까닭은 update/failed.json 에 남는다
  if (!why) { try { await launch(app); app.exit(0); return await new Promise(() => {}); } catch (error) { failed(error); } }
  // 옮기지 못했다. 준비하던 것을 치우고 쓰던 판으로 다시 연다(지금 실행에는 옛 앱의 '업데이트를 적용했습니다' 알림이 이미 잡혀 있다)
  quietly(() => dropState(resources, 'pending')); for (const sha of files(store)) quietly(() => fs.unlinkSync(kept(sha)));
  if (over) quietly(() => fs.writeFileSync(path.join(profile, 'updates', 'last-check.json'), JSON.stringify({ at: Date.now() + 7 * 86400e3 })));   // 되지 않는 판을 켤 때마다 다시 받지 않게(메뉴의 확인은 된다)
  const choice = dialog.showMessageBoxSync({ type: 'warning', title: 'HWPX Cowork', noLink: true, defaultId: 0, cancelId: 0, message: `${plan.version} 업데이트를 적용하지 못했습니다.`,
    detail: `${why}\n\n쓰던 버전(${plan.from})으로 다시 엽니다. 문서와 설정은 그대로입니다.\n내려받기 페이지에서 설치 파일을 받아 실행하면 업데이트할 수 있습니다.`, buttons: ['확인', '내려받기 페이지 열기'] });
  if (choice === 1) await shell.openExternal(RELEASES);
  app.relaunch({ args: sameArgs(app) }); app.exit(0);
  return new Promise(() => {});
}
