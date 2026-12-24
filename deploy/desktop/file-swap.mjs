// [hwpx-cowork] 2026-12-24 앱 파일 바꿔 끼우기 — 받아 둔 새 파일을 설치 폴더에 넣고, 실패·중단·시작 실패면 바꾸기 전으로 되돌린다.
// 설치 폴더의 resources 안에서만 일한다: 같은 드라이브라 이름 바꾸기·하드 링크가 되고(예전에는 프로필에 두어 D: 에 설치하면 늘 실패했다),
// 전체 설치나 제거 때 함께 사라진다.
//   app-files.json            지금 설치된 파일 목록 { version, shell, files: [[경로, 크기, sha256], …] } — 빌드가 넣는다(scripts/desktop-files.mjs)
//   update/store/<sha256>     새 파일과 바뀌기 전 파일(이름 = 내용의 해시)
//   update/pending.json       받아 둔 업데이트 { version, want: { 경로: sha256 | null(지움) }, … }
//   update/job.json           바꿔 끼우는 중 { version, pid, want, back } — 남아 있으면 끊긴 것
//   update/applied.json       마지막으로 넣은 업데이트 { version, from, back, starts, confirmed, reported }
//   update/failed.json        넣지 못했거나 열리지 않아 되돌린 판 { version, count, why, reported }
//   update/old-body           옛 앱 본체(app.asar). 0.9.2 에서 막 옮겨 온 앱에만 있고 확정하면 지운다(deploy/desktop-from-asar) — 위 기록의 oldBody 표지
// 앱을 여는 맨 앞에서 부르므로 동기 함수만 쓴다. fs.rmSync·cpSync 는 쓰지 않는다 — Node 24 에서 한글 경로면 프로세스가 통째로 죽는다.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const APP_LIST = 'app-files.json';
const AREAS = ['app', 'payload', 'runtime'];
const MAX_STARTS = 2;      // 새 판이 이만큼 열리지 못하면 그다음 시작에서 앞 판으로 되돌린다
export const MAX_FAILS = 2; // 같은 판을 이만큼 넣지 못하면 파일 단위 대신 설치 파일로 안내한다

/** 판 비교: 0.7.10 > 0.7.9, 숫자 아닌 꼬리는 무시 */
export function compareVersion(a, b) {
  const pa = String(a).split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  const pb = String(b).split(/[.-]/).map(n => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

/** 업데이트가 바꿀 수 있는 자리: 파일 목록과 app·payload·runtime 아래만(절대 경로·..·역슬래시·드라이브 거절) */
export function safePath(rel) {
  if (rel === APP_LIST) return true;
  if (typeof rel !== 'string' || !rel || rel.length > 400 || /[\\:\0]/.test(rel)) return false;
  const parts = rel.split('/');
  return parts.length > 1 && AREAS.includes(parts[0]) && parts.every(p => p && p !== '.' && p !== '..');
}
export function inside(resources, rel) {
  if (!safePath(rel)) throw new Error(`업데이트 경로가 올바르지 않습니다: ${rel}`);
  return path.join(resources, ...rel.split('/'));
}

/** 파일 내용의 sha256(없거나 그 자리가 폴더면 null — 판이 바뀌며 폴더가 파일로, 파일이 폴더로 바뀔 수 있다) */
export function hashFile(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const hash = crypto.createHash('sha256'), buffer = Buffer.allocUnsafe(1 << 20);
    for (let n; (n = fs.readSync(fd, buffer, 0, buffer.length, null));) hash.update(buffer.subarray(0, n));
    return hash.digest('hex');
  } catch (error) { if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) return null; throw error; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const BUSY = ['EBUSY', 'EPERM', 'EACCES'];
// 앞 실행이 막 끝났거나 백신이 읽는 중이면 잠금이 잠깐 남는다 — 기본 5초까지 다시 시도
export function retrying({ retries = 20, retryMs = 250 } = {}) {
  return fn => { for (let attempt = 0; ; attempt++) { try { return fn(); } catch (error) { if (attempt >= retries || !BUSY.includes(error.code)) throw error; sleep(retryMs); } } };
}
function unlinkIfThere(file) { try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT') throw error; } }

const updateDir = resources => path.join(resources, 'update');
export const storeDir = resources => path.join(updateDir(resources), 'store');
const stateFile = (resources, name) => path.join(updateDir(resources), `${name}.json`);
export function readState(resources, name) { try { return JSON.parse(fs.readFileSync(stateFile(resources, name), 'utf8')); } catch { return null; } }
export function writeState(resources, name, value) {   // 전원이 꺼져도 반쯤 쓴 기록이 남지 않게: 임시 파일 → 디스크에 내려쓰기 → 이름 바꾸기
  const file = stateFile(resources, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const fd = fs.openSync(`${file}.tmp`, 'w');
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  retrying()(() => fs.renameSync(`${file}.tmp`, file));
}
export function dropState(resources, name) { retrying()(() => unlinkIfThere(stateFile(resources, name))); }

/** 지금 설치된 파일 목록(없거나 읽지 못하면 null) — files 는 경로 → { bytes, sha } */
export function installedList(resources) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(resources, APP_LIST), 'utf8'));
    return { version: list.version, shell: list.shell, files: new Map(list.files.map(([rel, bytes, sha]) => [rel, { bytes, sha }])) };
  } catch { return null; }
}

// 하드 링크(자리·시간을 쓰지 않는다), 못 하는 디스크면 복사
export function linkOrCopy(from, to) { unlinkIfThere(to); try { fs.linkSync(from, to); } catch { fs.copyFileSync(from, to); } }

// 파일이 없어진 자리의 폴더: 비어 있을 때만 지워진다(폴더만 만들고 끊긴 자리도 치운다)
function dropEmptyDirs(resources, file) { for (let dir = path.dirname(file); dir !== resources; dir = path.dirname(dir)) { try { fs.rmdirSync(dir); } catch (error) { if (error.code !== 'ENOENT') break; } } }

/**
 * want(경로 → sha256 | null) 대로 설치 폴더를 맞춘다. 바뀌기 전 내용은 store 에 남기고, 새 내용은 store 에서 가져온다.
 * 이미 맞는 파일은 건너뛰므로 끊긴 뒤 다시 불러도 된다. 파일은 늘 통째로 바뀐다(옛것 아니면 새것 — 반쯤 쓴 파일이 없다).
 */
export function setFiles(resources, want, { rename = fs.renameSync, ...io } = {}) {
  const store = storeDir(resources), placing = path.join(updateDir(resources), 'placing'), retry = retrying(io);
  fs.mkdirSync(store, { recursive: true });
  // 다른 프로그램이 띄워 둔 실행 파일(MCP 로 연결한 AI 앱의 node.exe)은 덮거나 지우지 못해도 이름은 바꿀 수 있다
  const aside = file => { const to = path.join(store, `busy-${crypto.randomUUID()}`); rename(file, to); return to; };
  const replace = file => {
    try { rename(placing, file); return; } catch (error) { if (!BUSY.includes(error.code)) throw error; }
    const old = aside(file);
    try { rename(placing, file); } catch (error) { rename(old, file); throw error; }
  };
  const remove = file => { try { unlinkIfThere(file); } catch (error) { if (!BUSY.includes(error.code)) throw error; aside(file); } };
  // 지울 것 먼저 — 지운 파일과 같은 이름의 폴더가 새로 생길 수 있다
  const steps = Object.entries(want).sort(([, a], [, b]) => (a === null ? 0 : 1) - (b === null ? 0 : 1));
  for (const [rel, sha] of steps) {
    const file = inside(resources, rel), now = retry(() => hashFile(file));
    if (now === sha) { if (sha === null) dropEmptyDirs(resources, file); continue; }
    if (now !== null) { const kept = path.join(store, now); if (hashFile(kept) !== now) retry(() => linkOrCopy(file, kept)); }
    if (sha === null) {
      retry(() => remove(file)); dropEmptyDirs(resources, file);
      continue;
    }
    const source = path.join(store, sha);
    if (hashFile(source) !== sha) throw new Error(`받아 둔 파일이 없거나 손상되었습니다: ${rel}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    retry(() => linkOrCopy(source, placing));
    retry(() => replace(file));
  }
}

// 0.9.2 에서 막 옮겨 온 앱은 옛 본체를 제자리로 돌리면 그 앱으로 열린다(Electron 은 app 폴더보다 app.asar 를 먼저 연다). 옛 본체가 없으면 false, 잠겨 있으면 던진다
const OLD_BODY = ['old-body', 'switch.mjs'];
function toOldBody(resources, io) { try { retrying(io)(() => fs.renameSync(path.join(updateDir(resources), OLD_BODY[0]), path.join(resources, 'app.asar'))); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
const quietly = fn => { try { fn(); } catch { /* 디스크가 꽉 찼거나 잠겨 기록하지 못해도 되돌리기는 이어 한다 */ } };

const touchesBody = files => Object.keys(files).some(rel => rel.startsWith('app/') && rel !== 'app/package.json');
export const errorText = error => error.code ? `${error.code} ${error.path || ''}`.trim() : error.message;
export function noteFailure(resources, version, why, extra = {}) {
  const before = readState(resources, 'failed');
  writeState(resources, 'failed', { version, count: (before?.version === version ? before.count : 0) + 1, why, reported: false, ...extra });
}
// 이번 실행에서 덜 끝난 되돌리기(잠긴 파일) — 앱은 열리지만 확정하지 않는다. 확정하면 되돌릴 기록과 옛 파일이 사라져 섞인 채로 굳는다
const unfinished = new Set();
/** 바꾸기 전 파일로(oldBody 면 앱 본체까지) 되돌린다. 다 되돌리지 못하면 job 을 남겨 다음 시작 때 이어 한다. 돌려줌: { done: 다 되돌렸는지, old: 옛 앱 본체(0.9.2)로 돌아가는지 } */
function undo(resources, { version, from, back, oldBody }, why, io, extra) {
  quietly(() => writeState(resources, 'job', { version, from, pid: process.pid, back, oldBody }));
  let left = null, old = false;
  const note = more => quietly(() => writeState(resources, 'failed', { ...readState(resources, 'failed'), ...more }));
  try { setFiles(resources, back, io); } catch (error) { left = errorText(error); }
  quietly(() => noteFailure(resources, version, why, { ...extra, from, ...(left ? { left } : {}) }));
  if (left === null && oldBody) { try { old = toOldBody(resources, io); } catch (error) { left = errorText(error); note({ left }); } }   // 기록을 지우기 전에 — 그 사이에 꺼져도 새 본체에 옛 서버가 붙은 채로 남지 않는다
  if (left !== null) { unfinished.add(resources); return { done: false, old: false }; }
  unfinished.delete(resources);
  quietly(() => dropState(resources, 'applied')); quietly(() => dropState(resources, 'job'));
  return { done: true, old };
}

function applyPending(resources, io) {
  const pending = readState(resources, 'pending'), { oldBody } = pending || {};
  if (!pending) return { restart: false };
  const from = installedList(resources)?.version;
  if (!from || compareVersion(pending.version, from) <= 0) { dropState(resources, 'pending'); return { restart: false }; }
  const back = {}, job = { version: pending.version, from, pid: process.pid, back, oldBody };
  try {
    for (const rel of Object.keys(pending.want)) back[rel] = retrying(io)(() => hashFile(inside(resources, rel)));
    writeState(resources, 'job', job);
    dropState(resources, 'pending');   // 한 번만 해 본다 — 실패하면 다음 확인 때 다시 준비한다(받은 파일은 store 에 남아 다시 받지 않는다). job 을 쓴 뒤에 지워야 그 사이에 꺼져도 하던 일을 잃지 않는다
  } catch (error) {   // 아직 아무 파일도 바꾸지 않았다
    quietly(() => noteFailure(resources, pending.version, errorText(error), { from })); quietly(() => dropState(resources, 'job'));
    if (oldBody) { try { if (toOldBody(resources, io)) return { restart: true, old: true }; } catch { return { restart: false }; } }   // 옛 본체도 잠겨 있으면 받아 둔 업데이트를 남겨 다음에 켤 때 다시 한다
    quietly(() => dropState(resources, 'pending'));
    return { restart: false };
  }
  const restart = touchesBody(pending.want);
  try {
    setFiles(resources, pending.want, io);
    writeState(resources, 'applied', { version: pending.version, from, back, starts: restart ? 0 : 1, confirmed: false, reported: false, oldBody, at: new Date().toISOString() });
  } catch (error) { return undo(resources, job, errorText(error), io).old ? { restart: true, old: true } : { restart: false }; }
  quietly(() => dropState(resources, 'job')); quietly(() => dropState(resources, 'failed'));   // 앞서 넣지 못했던 일은 이제 알릴 것이 아니다
  return { restart };
}

/**
 * 앱 시작 맨 앞(단일 실행 잠금을 얻은 뒤, 서버를 띄우기 전)에서 부른다: 끊긴 작업 되돌리기 → 거듭 열리지 못한 새 판 되돌리기 → 받아 둔 업데이트 넣기.
 * 돌려줌 { restart, old }: restart 가 true 면 앱 본체가 바뀐 것이라 앱을 바로 다시 시작해야 한다. old 면 0.9.2 의 본체로 돌아가는 것이다(그 앱은 까닭을 모른다).
 */
export function startUpdates(resources, io = {}) {
  const job = readState(resources, 'job'), applied = readState(resources, 'applied');
  let undone = null;
  if (job) undone = undo(resources, job, '파일을 바꾸다가 중단되었습니다.', io);
  else if (applied && !applied.confirmed) {
    if (applied.starts < MAX_STARTS) writeState(resources, 'applied', { ...applied, starts: applied.starts + 1 });
    else undone = undo(resources, applied, '새 버전에서 앱이 열리지 않았습니다.', io, { count: MAX_FAILS });
  }
  if (undone?.old) return { restart: true, old: true };
  if (undone?.done && touchesBody((job || applied).back)) return { restart: true };
  return applyPending(resources, io);
}

/** 앱이 열렸다: 방금 넣은 판을 확정하고, 바로 앞 판의 파일만 남기고 store 를 비운다 */
export function confirmStart(resources) {
  const applied = readState(resources, 'applied');
  if (!applied || unfinished.has(resources) || readState(resources, 'pending')) return;
  const drop = file => { try { unlinkIfThere(file); } catch { /* 쓰는 중이면 다음에 */ } };
  if (!applied.confirmed) {
    dropState(resources, 'job');   // 다 넣고도 잠겨 지우지 못한 기록 — 이것이 남은 채 확정하면 다음에 켤 때 멀쩡한 판을 되돌린다(지우지 못하면 확정하지 않는다)
    writeState(resources, 'applied', { ...applied, confirmed: true });
    const keep = new Set(Object.values(applied.back));
    for (const name of fs.readdirSync(storeDir(resources))) if (!keep.has(name)) drop(path.join(storeDir(resources), name));
  }
  for (const name of OLD_BODY) drop(path.join(updateDir(resources), name));   // 확정하자마자 꺼졌으면 다음에 켤 때 치운다
}
/** 여는 도중에 사용자가 앱을 닫았다 — 열리지 못한 시작으로 세지 않는다 */
export function forgiveStart(resources) { const applied = unconfirmedUpdate(resources); if (applied?.starts) writeState(resources, 'applied', { ...applied, starts: applied.starts - 1 }); }

/** 방금 넣고 아직 확정하지 못한 업데이트 { version, from } 또는 null */
export function unconfirmedUpdate(resources) { const applied = readState(resources, 'applied'); return applied && !applied.confirmed ? applied : null; }
/** 다음 시작 때 바로 앞 판으로 되돌리게 한다(사용자가 오류 창에서 고름) */
export function undoAtNextStart(resources) { const applied = unconfirmedUpdate(resources); if (applied) writeState(resources, 'applied', { ...applied, starts: MAX_STARTS }); }

/** 업데이트 결과를 한 번만 돌려준다: { ok: true, version } | { ok: false, version, from, why, left? } | null */
export function takeReport(resources) {
  for (const name of ['failed', 'applied']) {
    const state = readState(resources, name);
    if (!state || state.reported) continue;
    writeState(resources, name, { ...state, reported: true });
    return { ok: name === 'applied', version: state.version, from: state.from, why: state.why, left: state.left };
  }
  return null;
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
/**
 * 앱 본체(main.mjs)를 불러오지 못했을 때 start.mjs 가 부른다 — 바꿔 끼우다 끊겼거나 방금 넣은 판이 잘못된 것이면 되돌린다.
 * true 면 되돌렸으니(또는 다른 창이 바꾸기를 마쳤으니) 앱을 다시 시작한다.
 */
export function rescue(resources, io = {}) {
  let job = readState(resources, 'job');
  for (let i = 0; job && job.pid !== process.pid && alive(job.pid) && i < 100; i++) { sleep(200); job = readState(resources, 'job'); if (!job) return true; }
  if (job) return undo(resources, job, '파일을 바꾸다가 중단되었습니다.', io).done;
  const applied = readState(resources, 'applied'), why = '새 버전에서 앱이 열리지 않았습니다.';
  if (applied && !applied.confirmed) return undo(resources, applied, why, io, { count: MAX_FAILS }).done;
  // 0.9.2 에서 막 옮겨 왔는데 새 본체를 한 번도 열지 못했다(받아 둔 업데이트가 아직 그대로다)
  const pending = readState(resources, 'pending');
  if (!pending?.oldBody) return false;
  quietly(() => noteFailure(resources, pending.version, why, { from: installedList(resources)?.version, count: MAX_FAILS }));
  if (!toOldBody(resources, io)) return false;
  dropState(resources, 'pending');
  return true;
}
