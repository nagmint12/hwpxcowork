// 브라우저 안 서버의 파일 저장소: 메모리 파일 시스템 + IndexedDB. 저장소 이름과 꼴은 예전 판과 같다(있던 문서가 그대로 열린다).
//  · 저장하는 사이에 새로 바뀐 파일을 잃지 않게(요청 여러 개·AI 도구가 함께 돈다)
//  · 응답과 상관없이 뒤에서 바뀐 것(미룬 저장·작업 기록)도 곧 저장하게(onDirty) 했다.
import { Volume, createFsFromVolume } from 'memfs';
import path from 'path-browserify';

export const files = createFsFromVolume(new Volume());
const home = '/personal';
let dirty = new Set(), removed = new Set();
let recording = false, db = null, notify = () => {};
const personal = name => typeof name === 'string' && (name === home || name.startsWith(home + '/'));
export const onDirty = fn => { notify = fn; };
function recordTree(name) {
  dirty.add(name);
  if (files.statSync(name).isDirectory()) for (const child of files.readdirSync(name)) recordTree(path.join(name, child));
}
function track(method, args) {
  if (!recording) return;
  const names = method === 'rename' ? args.slice(0, 2) : [args[method === 'copyFile' ? 1 : 0]];
  if (!names.some(personal)) return;
  for (const name of names) if (personal(name)) dirty.add(name);
  if (['unlink', 'rm', 'rmdir', 'rename'].includes(method) && personal(args[0])) removed.add(args[0]);
  if (method === 'rename' && personal(args[1])) { removed.add(args[1]); recordTree(args[1]); }   // 있던 폴더를 덮으면 그 안의 옛 파일도 지운다
  notify();
}
// memfs 는 있던 파일을 rename 으로 덮으면 폴더의 파일 수를 하나 더 센다 — 비운 뒤에도 rmdir 이 ENOTEMPTY 를 내, 한 번이라도 고친 문서를 지우면 500 오류가 났다(2026-12-30).
// 덮일 파일을 먼저 지운다(메모리 안이라 사이에 끼어들 것이 없다)
{
  const rename = files.renameSync.bind(files), unlink = files.unlinkSync.bind(files);
  files.renameSync = (from, to) => { if (from !== to && files.existsSync(from) && files.existsSync(to) && !files.lstatSync(to).isDirectory()) unlink(to); return rename(from, to); };
}
const METHODS = ['mkdir', 'writeFile', 'appendFile', 'rename', 'unlink', 'rmdir', 'rm', 'copyFile'];
for (const method of METHODS) {
  const name = method + 'Sync';
  if (!files[name]) continue;
  const original = files[name].bind(files);
  files[name] = (...args) => { const result = original(...args); track(method, args); return result; };
}
// 서버는 fs.promises·콜백 꼴도 쓴다 — 모두 위의 동기 함수로 보내 기록에서 빠지지 않게 한다
const syncNames = [...METHODS, 'readFile', 'stat', 'lstat', 'readdir', 'realpath', 'access', 'chmod', 'utimes', 'mkdtemp'];
files.chmodSync = () => {};
files.utimesSync ||= () => {};
const promises = { ...files.promises };
for (const name of syncNames) if (files[name + 'Sync']) promises[name] = async (...args) => files[name + 'Sync'](...args);
Object.defineProperty(files, 'promises', { value: promises, configurable: true });
for (const name of syncNames) if (files[name + 'Sync']) files[name] = (...args) => { const done = args.pop(); let value, error = null; try { value = files[name + 'Sync'](...args); } catch (e) { error = e; } queueMicrotask(() => done(error, value)); };

export default files;

export { promises };
export const readFileSync = (...a) => files.readFileSync(...a), writeFileSync = (...a) => files.writeFileSync(...a), existsSync = (...a) => files.existsSync(...a), mkdirSync = (...a) => files.mkdirSync(...a),
  statSync = (...a) => files.statSync(...a), lstatSync = (...a) => files.lstatSync(...a), readdirSync = (...a) => files.readdirSync(...a), renameSync = (...a) => files.renameSync(...a), unlinkSync = (...a) => files.unlinkSync(...a),
  rmSync = (...a) => files.rmSync(...a), rmdirSync = (...a) => files.rmdirSync(...a), copyFileSync = (...a) => files.copyFileSync(...a), appendFileSync = (...a) => files.appendFileSync(...a), realpathSync = (...a) => files.realpathSync(...a),
  openSync = (...a) => files.openSync(...a), closeSync = (...a) => files.closeSync(...a), readSync = (...a) => files.readSync(...a), writeSync = (...a) => files.writeSync(...a), fsyncSync = () => {}, chmodSync = () => {},
  createReadStream = (...a) => files.createReadStream(...a), createWriteStream = (...a) => files.createWriteStream(...a), constants = files.constants, readFile = (...a) => files.readFile(...a), writeFile = (...a) => files.writeFile(...a), unlink = (...a) => files.unlink(...a);

const done = tx => new Promise((resolve, reject) => {
  tx.oncomplete = resolve;
  tx.onabort = tx.onerror = () => reject(tx.error || new Error('브라우저 저장소에 쓰지 못했습니다.'));
});
export function putFile(name, bytes) {
  files.mkdirSync(path.dirname(name), { recursive: true });
  files.writeFileSync(name, bytes);
}
let storeName = null;
/** 저장소 연결 — 브라우저가 닫았으면(디스크 문제 등) 다음에 쓸 때 다시 연다 */
async function connection() {
  db ||= await new Promise((resolve, reject) => {
    const open = indexedDB.open(storeName, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('files');
    open.onsuccess = () => { const made = open.result; made.onclose = () => { if (db === made) db = null; }; resolve(made); };
    open.onerror = () => reject(open.error);
  });
  return db;
}
export async function restore(scope) {
  recording = false; dirty = new Set(); removed = new Set();
  storeName = 'hwpx-cowork-personal:' + scope;
  await connection();
  if (files.existsSync(home)) files.rmSync(home, { recursive: true, force: true });
  files.mkdirSync(home, { recursive: true });
  const tx = db.transaction('files', 'readonly');
  const cursor = tx.objectStore('files').openCursor();
  cursor.onsuccess = () => {
    const item = cursor.result;
    if (!item) return;
    if (item.value === null) files.mkdirSync(item.key, { recursive: true });
    else putFile(item.key, item.value);
    item.continue();
  };
  await done(tx);
  recording = true;
}
let saving = Promise.resolve();
/** 지금까지 바뀐 파일을 저장한다. 부른 때까지의 변화가 저장된 뒤 끝난다 */
export function persist() {
  const run = saving.then(write);
  saving = run.catch(() => {});
  return run;
}
async function write() {
  if (!dirty.size && !removed.size) return;
  let tx;
  try { tx = (await connection()).transaction('files', 'readwrite'); }
  catch (error) { if (error?.name !== 'InvalidStateError') throw error; db = null; tx = (await connection()).transaction('files', 'readwrite'); }   // 닫힌 연결 — 한 번 다시 연다
  // 거래를 연 뒤에야 바뀐 목록을 가져온다: 여기까지 실패하면 목록이 그대로 남아 다음 저장 때 다시 쓴다
  const names = dirty, gone = removed; dirty = new Set(); removed = new Set();
  const completion = done(tx); const records = tx.objectStore('files');
  const drop = name => { records.delete(name); records.delete(IDBKeyRange.bound(name + '/', name + '/\uffff')); };
  try {
    for (const name of gone) drop(name);
    for (const name of names) {
      if (!files.existsSync(name)) drop(name);
      else if (files.statSync(name).isDirectory()) records.put(null, name);
      else records.put(new Uint8Array(files.readFileSync(name)), name);
    }
    await completion;
  } catch (error) {
    for (const name of names) dirty.add(name);
    for (const name of gone) removed.add(name);
    try { tx.abort(); } catch { /* 이미 멈춤 */ }
    await completion.catch(() => {});
    throw error;
  }
}
