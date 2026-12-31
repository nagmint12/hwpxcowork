// 실행기 PC 의 AI 세션(2026-12-23 사용자 지시): 파일마다(또는 모든 문서에) 세션 하나 — 이어지는 CLI 대화 + 지정한 자리의 작업 폴더.
//   <root>/<세션 폴더>/                 CLI 의 작업 폴더(cwd). Claude Code·Codex·Gemini CLI·Antigravity 가 같은 폴더를 쓴다
//     work/{in,out,…}                  만든 파일 — 요청이 끝나도 남는다(work/tmp/<실행기> 만 지운다)
//     history/<시각>_요청<번호>_<실행기>.md  요청마다 지시·답·바뀐 파일. 모델이 필요할 때 스스로 찾아 본다(첫 입력에 싣지 않는다)
//   <root>/.hwpx-cowork/<열쇠>/          session.json(폴더 이름·제목) · <실행기>.json(이어 갈 CLI 대화 번호) · mem-<실행기>.lock(기억을 잇는 실행) · use-*.lock(쓰는 실행) · run-<실행기>-<표>/
//     작업 폴더 밖에 둔다 — 모델의 파일 도구가 대화 번호를 바꾸지 못하게(지우기가 그 번호를 쓴다)
//   <root>/.hwpx-cowork/<열쇠>.gate      여는 순간과 지우는 동안의 문(한 번에 하나) — 지우는 중에 온 요청은 끝나기를 기다렸다가 새로 연다
//   열쇠 = <문서 id>-<주인 표> · all-<주인 표>. 주인 표 = 서버 id 와 사용자 이름의 해시 — 한 PC 의 다른 서버·다른 사용자와 섞지 않는다.
// 본인 요청에만 쓴다(server/worker.js — server/personal-instructions.js isOwnRequest). 남의 요청은 예전처럼 임시 폴더에서 돌고 지운다.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { cleanPath, DEFAULT_PREFS } from './ai-session-prefs.js';
import { removeRunDirectory } from './codex-ai.js';

export const META_DIR = '.hwpx-cowork';
export const SESSION_KINDS = Object.freeze(['claude-code', 'codex', 'gemini-cli', 'antigravity']);
const KEY_RE = /^[A-Za-z0-9_-]{1,80}$/;
const DOC_RE = /^[A-Za-z0-9_-]{1,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD_RE = /^[A-Za-z0-9_-]{1,40}$/;
const FILES_MAX = 5000;      // 바뀐 파일·크기를 셀 때 보는 파일 수
const LIST_FILES = 20000;
const HISTORY_TEXT = 20000;  // 기록 하나에 남기는 지시·답 글자 수
export const isConversationId = (id) => typeof id === 'string' && UUID_RE.test(id);
const fault = (code, message) => Object.assign(new Error(message), { code });
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
function writeJson(file, value) { const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value, null, 1), { encoding: 'utf8', mode: 0o600 });
  // Windows 백신·색인이 잠깐 쥐면 EPERM — 조금 뒤 다시(server/store.js renameRetry 와 같은 까닭)
  for (let i = 0; ; i++) { try { fs.renameSync(tmp, file); return; } catch (e) { if (i >= 8 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * (i + 1)); } }
}
const isDir = (p) => { try { const s = fs.lstatSync(p); return s.isDirectory() && !s.isSymbolicLink(); } catch { return false; } };
// ── 잠금: 프로세스 사이(실행기마다 따로 도는 node). 만든 쪽이 10초마다 시각을 새로 하고, 60초 넘게 멈췄거나 프로세스가 없으면 남은 것으로 본다
//    (시각을 보는 까닭: 강제로 꺼진 실행기의 번호(PID)를 다른 프로그램이 받으면 PID 만으로는 영원히 '쓰는 중'이 된다)
const BEAT_MS = 10000; const STALE_MS = 60000; const TOKEN = () => crypto.randomBytes(6).toString('hex');
function lockLive(file) { let s; try { s = fs.statSync(file); } catch { return false; } return Date.now() - s.mtimeMs < STALE_MS && alive(readJson(file)?.pid ?? process.pid); }
function takeLock(file) {
  for (let i = 0; i < 3; i++) {
    try {
      const token = TOKEN(); fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token }), { flag: 'wx' });
      const timer = setInterval(() => { try { const d = new Date(); fs.utimesSync(file, d, d); } catch { /* 지워짐 */ } }, BEAT_MS); timer.unref();
      return { file, release() { clearInterval(timer); if (readJson(file)?.token === token) { try { fs.unlinkSync(file); } catch { /* 이미 없음 */ } } } };
    } catch (e) {
      if (!['EEXIST', 'EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      if (lockLive(file)) return null;
      try { fs.unlinkSync(file); } catch { /* 다른 실행기가 먼저 치웠다 */ }
    }
  }
  return null;
}
async function waitLock(file, ms) { for (const end = Date.now() + ms; ;) { const l = takeLock(file); if (l || Date.now() > end) return l; await new Promise((r) => setTimeout(r, 50)); } }
/** within 안의 진짜 폴더인가(중간에 링크·접합이 없다) — 지우기 전에 본다 */
function ownDir(p, within) {
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  try { return fs.statSync(p).isDirectory() && same(fs.realpathSync(p), path.resolve(p)) && path.resolve(p).toLowerCase().startsWith(path.resolve(within).toLowerCase() + path.sep); } catch { return false; }
}
const MARK = '.hwpx-session';   // 세션 폴더 안의 표(열쇠) — 기록의 폴더 이름만 믿고 남의 폴더를 지우지 않게
const marked = (dir, key) => { try { return fs.readFileSync(path.join(dir, MARK), 'utf8').trim() === key; } catch { return false; } };
const alive = (pid) => { if (!Number.isInteger(pid) || pid <= 0) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
export const ownerTag = (serverId, user) => crypto.createHash('sha256').update(`${serverId}\u0000${user}`).digest('hex').slice(0, 8);

/** 폴더 이름으로 쓸 제목: Windows 가 못 쓰는 글자·끝의 점과 빈칸·예약 이름을 피하고 40자까지 */
export function folderTitle(title) {
  // eslint-disable-next-line no-control-regex
  let s = [...String(title || '').replace(/\.(hwpx?|docx|pptx|xlsx)$/i, '').replace(/[\u0000-\u001f\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()].slice(0, 40).join('').replace(/[. ]+$/, '');
  if (!s || s.startsWith('.')) s = `문서 ${s.replace(/^\.+/, '')}`.trim();
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? `${s} 문서` : s;
}

/** 세션 폴더를 둘 수 있는 자리인가 — 드라이브·홈 뿌리, 운영체제·프로그램 폴더는 받지 않는다. → 까닭 글 또는 null */
export function rootProblem(root, { env = process.env, home = os.homedir() } = {}) {
  const c = cleanPath(root); if (!c) return '절대 경로가 아닙니다';
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  const p = norm(c);
  if (path.parse(path.resolve(c)).root.replace(/[\\/]+$/, '').toLowerCase() === p) return '드라이브 전체는 쓸 수 없습니다 — 그 안의 폴더를 지정하세요';
  if (p === norm(home)) return '사용자 폴더 전체는 쓸 수 없습니다 — 그 안의 폴더를 지정하세요';
  const system = [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, ...(process.platform === 'win32' ? [] : ['/bin', '/etc', '/usr', '/System', '/Library'])].filter(Boolean).map(norm);
  if (system.some((s) => p === s || p.startsWith(s + path.sep))) return '운영체제·프로그램 폴더는 쓸 수 없습니다';
  return null;
}

/** 폴더 안 파일 → Map(상대 경로, '크기:시각'). skip = 뿌리 바로 아래에서 빼는 이름 */
function snapshot(dir, skip = [], max = FILES_MAX) {
  const out = new Map(); let bytes = 0;
  const walk = (d, rel) => {
    let list; try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const x of list) {
      if (out.size >= max) return;
      if (!rel && skip.includes(x.name)) continue;
      const p = path.join(d, x.name); const r = rel ? `${rel}/${x.name}` : x.name;
      if (x.isDirectory()) walk(p, r);
      else if (x.isFile()) { try { const s = fs.statSync(p); out.set(r, `${s.size}:${Math.round(s.mtimeMs)}`); bytes += s.size; } catch { /* 그새 지워짐 */ } }
    }
  };
  walk(dir, ''); return { files: out, bytes };
}

/** 휴지통으로 보낸다(Windows·Mac) — 되살릴 수 있게. 그 밖의 OS 는 지운다. 경로는 환경 변수로 넘긴다(명령줄에 싣지 않음).
 *  Mac(2026-12-31): 화면이 '휴지통으로 옮깁니다'라고 하므로 휴지통으로 옮긴다 — macOS 의 trashItemAtURL(다른 디스크도 그 디스크의 휴지통으로 간다), 안 되면 ~/.Trash 로
 *  이름을 바꾼다. 둘 다 안 되면 지우지 않고 멈춘다 */
const MAC_TRASH = "ObjC.import('Foundation'); const to = $.NSProcessInfo.processInfo.environment.objectForKey('HWPX_TRASH_TARGET'); const err = Ref(); if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError($.NSURL.fileURLWithPath(to), Ref(), err)) throw new Error('trash failed');";
export async function trashFolder(target, { spawn = nodeSpawn, platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'darwin') {
    const moved = await new Promise((resolve) => {
      let c; try { c = spawn('/usr/bin/osascript', ['-l', 'JavaScript', '-e', MAC_TRASH], { env: { ...env, HWPX_TRASH_TARGET: target }, stdio: 'ignore' }); } catch { resolve(false); return; }
      const timer = setTimeout(() => c.kill(), 60000); const done = (ok) => { clearTimeout(timer); resolve(ok); }; c.on('error', () => done(false)); c.on('close', (code) => done(code === 0));
    });
    // 없어졌는지는 ENOENT 로만 안다 — 권한 때문에 못 본 것을 '옮겼다'로 보면 세션 기록까지 지운다
    let there = 'yes'; try { fs.lstatSync(target); } catch (e) { there = e.code === 'ENOENT' ? 'no' : 'unknown'; }
    if (there === 'no') return;
    if (moved || there === 'unknown') throw fault('SESSION_IN_USE', '작업 폴더가 휴지통으로 옮겨졌는지 확인하지 못했습니다 — Finder 에서 폴더를 확인해 주세요');
    const stamp = new Date().toISOString().slice(0, 23).replace('T', ' ').replaceAll(':', '.');
    try { fs.renameSync(target, path.join(home, '.Trash', `${path.basename(target)} ${stamp}`)); }
    catch { throw fault('SESSION_IN_USE', '작업 폴더를 휴지통으로 옮기지 못했습니다 — 폴더를 열어 Finder 에서 직접 휴지통으로 옮겨 주세요'); }
    return;
  }
  if (platform !== 'win32') { const r = await removeRunDirectory(target); if (!r.removed) throw fault('SESSION_IN_USE', '다른 프로그램이 쓰는 파일이 있어 다 지우지 못했습니다'); return; }
  const script = "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:HWPX_TRASH_TARGET, 'OnlyErrorDialogs', 'SendToRecycleBin', 'ThrowException')";
  await new Promise((resolve, reject) => {
    const c = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: { ...env, HWPX_TRASH_TARGET: target }, windowsHide: true, stdio: 'ignore' });
    const timer = setTimeout(() => c.kill(), 60000);
    c.on('error', (e) => { clearTimeout(timer); reject(e); }); c.on('close', () => { clearTimeout(timer); resolve(); });
  });
  if (fs.existsSync(target)) throw fault('SESSION_IN_USE', '작업 폴더를 휴지통으로 옮기지 못했습니다 — 그 폴더를 쓰는 프로그램을 닫고 다시 해 주세요');
}

/** 파일 탐색기로 연다(이 PC 화면) */
export function openInExplorer(target, { spawn = nodeSpawn, platform = process.platform } = {}) {
  const [cmd, args] = platform === 'win32' ? ['explorer.exe', [target]] : platform === 'darwin' ? ['open', [target]] : ['xdg-open', [target]];
  return new Promise((resolve, reject) => { const c = spawn(cmd, args, { detached: true, stdio: 'ignore' }); c.once('error', reject); c.once('spawn', () => { c.unref(); resolve(); }); });
}

export class RunnerSessions {
  // forgetters: { 실행기 종류: async (대화 번호) => void } — 그 CLI 가 저장한 대화 지우기(server/runner-conversations.js)
  constructor({ env = process.env, home = os.homedir(), host = os.hostname(), forgetters = {}, open = openInExplorer, trash = trashFolder } = {}) {
    this.env = env; this.home = home; this.host = String(host || 'PC').slice(0, 80); this.forgetters = forgetters; this.openPath = open; this.trash = trash;
    this.defaultRoot = env.HWPX_COWORK_WORK_ROOT?.trim() || path.join(home, 'hwpx-cowork-work');
    this.owner = null; this.rootError = null;
  }
  setOwner(serverId, user) { this.owner = ownerTag(serverId, user); }

  /** 설정의 자리를 쓸 수 있으면 그 자리, 아니면 기본 폴더(까닭은 rootError 로 웹에 알린다) */
  root(prefs = DEFAULT_PREFS) {
    this.rootError = null;
    const ready = (dir) => { fs.mkdirSync(path.join(dir, META_DIR), { recursive: true }); return fs.realpathSync(dir); };
    if (prefs.root) {
      const why = rootProblem(prefs.root, { env: this.env, home: this.home });
      if (!why) { try { return ready(path.resolve(prefs.root)); } catch (e) { this.rootError = `폴더를 만들 수 없습니다(${e.code || '오류'}) — 기본 폴더를 씁니다`; } } else this.rootError = `${why} — 기본 폴더를 씁니다`;
    }
    return ready(this.defaultRoot);
  }

  _meta(root, key) { if (!KEY_RE.test(key)) throw fault('NO_SESSION', '세션을 찾지 못했습니다'); return path.join(root, META_DIR, key); }
  /** 세션 폴더의 실제 경로 — 기록의 이름이 이 자리 바로 아래의 진짜 폴더일 때만 */
  _folder(root, info) {
    const name = info?.folder;
    if (typeof name !== 'string' || !name || name === META_DIR || name === '.' || name === '..' || /[\\/]/.test(name)) return null;
    return path.join(root, name);
  }

  /** 요청 하나의 작업공간을 연다(없으면 만든다). 지우는 중이면 끝나기를 기다린다 */
  async open({ prefs = DEFAULT_PREFS, kind, docId, title, thread = 'main' }) {
    if (!this.owner || !SESSION_KINDS.includes(kind) || !DOC_RE.test(String(docId || ''))) throw fault('NO_SESSION', '세션을 열 수 없습니다');
    const root = this.root(prefs); const all = prefs.mode === 'all';
    const key = all ? `all-${this.owner}` : `${docId}-${this.owner}`;
    const meta = this._meta(root, key); const gate = await waitLock(`${meta}.gate`, 90000);
    if (!gate) throw fault('SESSION_BUSY', '이 세션을 정리하고 있습니다');
    try {
      fs.mkdirSync(meta, { recursive: true });
      const file = path.join(meta, 'session.json'); let info = readJson(file); let dir = this._folder(root, info);
      // 표가 지워졌어도 세션 꼴(work·history)이면 우리 폴더로 본다. 그 밖의 폴더를 가리키면 새로 만든다
      if (dir && isDir(dir) && !marked(dir, key) && !(isDir(path.join(dir, 'work')) && isDir(path.join(dir, 'history')))) dir = null;
      if (!dir) {
        const name = all ? '모든 문서' : folderTitle(title); let folder = name;
        // 이름 잡기 = 폴더 만들기(다른 문서와 이름이 겹쳐도 하나만 성공한다)
        for (let n = 2; ; n++) { try { fs.mkdirSync(path.join(root, folder)); break; } catch (e) { if (e.code !== 'EEXIST' || n > 999) throw e; folder = `${name} (${n})`; } }
        info = { v: 1, key, owner: this.owner, mode: all ? 'all' : 'file', docId: all ? null : docId, folder, createdAt: new Date().toISOString() }; dir = this._folder(root, info);
      }
      info.title = all ? '모든 문서' : String(title || info.title || '문서').slice(0, 200); info.updatedAt = new Date().toISOString();
      fs.mkdirSync(dir, { recursive: true });
      if (!ownDir(dir, root)) throw fault('NO_SESSION', '세션 폴더가 다른 자리로 이어져 있어 쓰지 않습니다');
      for (const sub of ['work/in', 'work/out', 'history']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
      if (!marked(dir, key)) fs.writeFileSync(path.join(dir, MARK), `${key}\n`);
      await this._sweep(meta, dir);
      writeJson(file, info);
      return new SessionWorkspace({ dir, meta, key, kind, info, thread: all || !THREAD_RE.test(String(thread || '')) ? 'main' : thread });
    } finally { gate.release(); }
  }

  _keys(root) { try { return fs.readdirSync(path.join(root, META_DIR)).filter((k) => KEY_RE.test(k) && k.endsWith(`-${this.owner}`)); } catch { return []; } }
  _busy(meta) { try { return fs.readdirSync(meta).filter((n) => /^use-.*\.lock$/.test(n) && lockLive(path.join(meta, n))); } catch { return []; } }

  /** 강제로 꺼진 실행이 남긴 설정·임시 폴더와 잠금(쓰는 실행이 없을 때만 — 문을 쥔 채 부른다) */
  async _sweep(meta, dir) {
    if (this._busy(meta).length) return;
    for (const n of fs.readdirSync(meta)) { const p = path.join(meta, n); if (/^run-/.test(n) && ownDir(p, meta)) await removeRunDirectory(p); else if (/^use-.*\.lock$/.test(n)) { try { fs.unlinkSync(p); } catch { /* 이미 없음 */ } } }
    const tmp = path.join(dir, 'work', 'tmp'); if (ownDir(tmp, dir)) for (const n of fs.readdirSync(tmp)) if (SESSION_KINDS.some((k) => n.startsWith(`${k}-`)) && ownDir(path.join(tmp, n), dir)) await removeRunDirectory(path.join(tmp, n));
  }

  /** 웹에 알릴 목록(최근 것부터) */
  list(prefs = DEFAULT_PREFS) {
    const root = this.root(prefs); const out = []; let budget = LIST_FILES;   // 목록 한 번에 세는 파일 수 — 넘은 세션은 파일 수·크기가 적게 나온다
    for (const key of this._keys(root)) {
      const meta = this._meta(root, key); const info = readJson(path.join(meta, 'session.json')); const dir = this._folder(root, info);
      if (!dir || !isDir(dir)) continue;
      const s = snapshot(dir, [], Math.min(budget, FILES_MAX)); budget -= s.files.size;
      out.push({ key, mode: info.mode === 'all' ? 'all' : 'file', docId: info.docId || null, title: String(info.title || info.folder).slice(0, 200), path: path.join(dir, 'work'), files: s.files.size, bytes: s.bytes, updatedAt: info.updatedAt || null,
        kinds: SESSION_KINDS.filter((k) => Object.keys(readJson(path.join(meta, `${k}.json`))?.conversations || {}).length), busy: this._busy(meta).length > 0 });
    }
    return { host: this.host, root, defaultRoot: this.defaultRoot, rootError: this.rootError, sessions: out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 300) };
  }

  /** 웹의 목록이 보인 자리와 지금 자리가 같은가 — 열쇠는 자리마다 같아서, 다르면 다른 폴더를 건드린다 */
  _sameRoot(root, shown) { if (shown != null && path.resolve(root).toLowerCase() !== path.resolve(String(shown)).toLowerCase()) throw fault('ROOT_CHANGED', '작업 폴더 위치가 바뀌었습니다 — 목록을 새로 고친 뒤 다시 해 주세요'); }

  async openFolder(prefs, key, { root: shown = null } = {}) {
    const root = this.root(prefs); this._sameRoot(root, shown); const dir = this._folder(root, readJson(path.join(this._meta(root, key), 'session.json')));
    if (!key.endsWith(`-${this.owner}`) || !dir || !isDir(dir)) throw fault('NO_SESSION', '세션 폴더를 찾지 못했습니다');
    fs.mkdirSync(path.join(dir, 'work'), { recursive: true }); await this.openPath(path.join(dir, 'work'));
  }

  /**
   * 정리. what: 'memory' = CLI 대화 기억과 history/ 만(작업 파일은 둔다) · 'all' = 세션 폴더까지(Windows 는 휴지통으로).
   * thread 를 주면 그 대화의 기억만. 처리 중인 세션은 거절한다
   */
  async remove(prefs, key, { what = 'memory', thread = null, root: shown = null } = {}) {
    // 자리를 모르고는 폴더를 지우지 않는다(목록을 본 자리와 견줄 수 없다)
    if (what === 'all' && shown == null) throw fault('ROOT_CHANGED', '작업 폴더 위치를 확인하지 못했습니다 — 목록을 새로 고친 뒤 다시 해 주세요');
    const root = this.root(prefs); this._sameRoot(root, shown); const meta = this._meta(root, key);
    if (!key.endsWith(`-${this.owner}`) || !fs.existsSync(path.join(meta, 'session.json'))) throw fault('NO_SESSION', '세션을 찾지 못했습니다');
    // 문을 쥔 채로 지운다 — 그동안 온 요청(open)은 기다렸다가 빈 세션을 새로 연다
    const gate = await waitLock(`${meta}.gate`, 5000); if (!gate) throw fault('SESSION_BUSY', 'AI가 이 세션을 열고 있습니다 — 잠시 뒤 다시 해 주세요');
    try {
      const info = readJson(path.join(meta, 'session.json')); const dir = this._folder(root, info); if (!info || !dir) throw fault('NO_SESSION', '세션을 찾지 못했습니다');
      if (this._busy(meta).length) throw fault('SESSION_BUSY', 'AI가 이 세션에서 작업 중입니다 — 끝난 뒤 다시 해 주세요');
      if (!thread && isDir(dir) && !(marked(dir, key) && ownDir(dir, root))) throw fault('NO_SESSION', '이 폴더가 세션 폴더인지 확인하지 못해 지우지 않았습니다 — 폴더를 직접 확인해 주세요');
      const left = [];
      for (const kind of SESSION_KINDS) {
        const file = path.join(meta, `${kind}.json`); const state = readJson(file); if (!state?.conversations) continue;
        for (const [t, c] of Object.entries(state.conversations)) {
          if (thread && t !== thread) continue;
          const ids = kind === 'codex' ? [c?.id, c?.previousId] : [c?.id];
          for (const id of ids) if (isConversationId(id) && this.forgetters[kind]) { try { await this.forgetters[kind](id); } catch { left.push(kind); } }
          delete state.conversations[t];
        }
        writeJson(file, state);
      }
      if (!thread && isDir(dir)) {
        if (what === 'all') { await this.trash(dir); await removeRunDirectory(meta); }
        else { const h = path.join(dir, 'history'); if (ownDir(h, dir)) await removeRunDirectory(h); fs.mkdirSync(h, { recursive: true }); }
      }
      return { left: [...new Set(left)] };
    } finally { gate.release(); }
  }
}

/** 요청 하나가 쓰는 세션 — CLI 실행기(claude-cli-ai·codex-ai·google-cli-ai)의 runMcp({ workspace }) 로 넘긴다 */
export class SessionWorkspace {
  constructor({ dir, meta, key, kind, info, thread }) {
    Object.assign(this, { dir, meta, key, kind, thread, mode: info.mode, title: info.title });
    this.work = path.join(dir, 'work'); this.history = path.join(dir, 'history'); this.stateFile = path.join(meta, `${kind}.json`);
    // 폴더는 실행마다 따로(같은 실행기를 두 벌 켜도 서로의 설정·임시 파일을 지우지 않게)
    const tag = `${kind}-${TOKEN()}`; this.temp = path.join(this.work, 'tmp', tag); this.runDir = path.join(meta, `run-${tag}`);
    this.use = takeLock(path.join(meta, `use-${tag}.lock`));
    // 같은 실행기를 두 벌 켜 같은 세션을 동시에 돌리면 한 대화에 두 실행이 섞인다 — 뒤에 온 실행은 폴더만 쓰고 기억은 잇지 않는다
    this.memory = takeLock(path.join(meta, `mem-${kind}.lock`)); this.keepsMemory = !!this.memory;
    try {
      if (!ownDir(this.work, dir) || !ownDir(this.history, dir)) throw fault('NO_SESSION', '세션 폴더 안이 다른 자리로 이어져 있어 쓰지 않습니다');
      const tmp = path.join(this.work, 'tmp'); fs.mkdirSync(tmp, { recursive: true }); if (!ownDir(tmp, dir)) throw fault('NO_SESSION', '세션의 임시 폴더가 다른 자리로 이어져 있어 쓰지 않습니다');
      this.makeRun(); this.before = snapshot(this.work, ['tmp']).files;
    } catch (e) { this.unlock(); throw e; }
  }
  makeRun() { for (const d of [this.temp, this.runDir]) fs.mkdirSync(d, { recursive: true }); }
  unlock() { this.memory?.release(); this.use?.release(); }
  get conversation() { const id = this.keepsMemory ? readJson(this.stateFile)?.conversations?.[this.thread]?.id : null; return isConversationId(id) ? id : null; }
  // 예전 Codex 대화 중에 하위 에이전트가 처음부터 잠긴 것만 전환 대상이다.
  get legacyCodex() { return this.kind === 'codex' && !!this.conversation && !readJson(this.stateFile)?.conversations?.[this.thread]?.agentToggle; }
  /** 옛 대화의 전환 가능 여부가 확인된 경우에만 표시한다. 누계와 이전 대화 번호를 보존한다. */
  markAgentToggle(id) {
    if (this.kind !== 'codex' || !this.keepsMemory || !isConversationId(id)) return;
    const state = readJson(this.stateFile); const current = state?.conversations?.[this.thread];
    if (current?.id !== id || current.agentToggle) return;
    current.agentToggle = true;
    writeJson(this.stateFile, state);
  }
  setConversation(id, { previousId } = {}) {
    if (!this.keepsMemory || !isConversationId(id)) return;
    const s = readJson(this.stateFile) || { v: 1 }; s.conversations ??= {};
    if (s.conversations[this.thread]?.id === id) return;
    const prior = previousId || s.conversations[this.thread]?.previousId;
    s.conversations[this.thread] = { id, at: new Date().toISOString(), ...(this.kind === 'codex' ? { agentToggle: true, ...(isConversationId(prior) ? { previousId: prior } : {}) } : {}) };
    writeJson(this.stateFile, s);
  }
  /** 대화 처음부터의 누계로 온 토큰(Codex 0.174 exec resume · agy 1.6.1 --conversation 실측)에서 이번 실행 몫만. 누계는 대화 번호와 함께 적어 둔다 */
  sinceLast(id, usage) {
    if (!this.keepsMemory || !isConversationId(id) || usage?.input == null) return usage;
    const s = readJson(this.stateFile); const c = s?.conversations?.[this.thread]; if (c?.id !== id) return usage;
    const out = { ...usage }; const total = {};
    for (const k of ['input', 'output', 'cacheRead']) { if (usage[k] == null) continue; total[k] = usage[k]; const before = Number(c.tokens?.[k]) || 0; if (before <= usage[k]) out[k] = usage[k] - before; }
    c.tokens = total; writeJson(this.stateFile, s); return out;
  }
  dropConversation() {
    const s = readJson(this.stateFile); const current = s?.conversations?.[this.thread];
    if (!this.keepsMemory || !current) return;
    if (this.kind === 'codex' && isConversationId(current.previousId)) s.conversations[this.thread] = { previousId: current.previousId };
    else delete s.conversations[this.thread];
    writeJson(this.stateFile, s);
  }

  /** 첫 입력에 붙이는 안내 — 폴더가 남는다는 사실과 찾아볼 자리만. 볼지는 모델이 정한다 */
  note({ resumed = false } = {}) {
    return `세션: 이 작업 폴더(${this.dir})는 ${this.mode === 'all' ? '이 사용자의 모든 문서를 잇는' : '이 문서의'} 세션 폴더라 요청이 끝나도 남고, 이 사용자가 연결한 다른 AI(Claude Code·Codex·Gemini·Antigravity)도 같은 폴더를 씁니다. work/ 에는 앞 요청에서 만든 파일이, history/ 에는 요청마다의 지시·답·바뀐 파일 기록(.md)이 있습니다. 지시가 앞 작업을 가리키거나 참고가 될 때 스스로 찾아 보고, 필요 없으면 바로 일합니다. 다시 쓸 코드·자료는 work/ 아래 알아볼 이름의 폴더에 둡니다(work/tmp/ 는 끝나면 비웁니다).${resumed ? ' 이 대화의 앞부분에 나온 문서 글·요청 번호는 지난 요청의 것이니, 이번 요청은 아래 내용을 기준으로 합니다.' : ''}`;
  }

  /** 요청 하나의 기록을 history/ 에 남긴다 */
  record({ rid, instruction, answer, status, title, label }) {
    const now = snapshot(this.work, ['tmp']).files; const changed = [...now].filter(([f, v]) => this.before.get(f) !== v).map(([f]) => f);
    const gone = [...this.before.keys()].filter((f) => !now.has(f));
    const d = new Date(); const p = (n) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
    const cut = (s) => { const c = [...String(s || '').trim()]; return c.length > HISTORY_TEXT ? `${c.slice(0, HISTORY_TEXT).join('')}…` : c.join(''); };
    const text = [`# ${title || this.title} — 요청 #${rid}`, '', `- 시각: ${stamp.replace('_', ' ')}`, `- AI: ${label || this.kind}`, `- 상태: ${status || '미확인'}`, '', '## 지시', '', cut(instruction) || '(없음)', '', '## 답', '', cut(answer) || '(없음)', '',
      '## 바뀐 파일', '', ...(changed.length || gone.length ? [...changed.slice(0, 200).map((f) => `- work/${f}`), ...gone.slice(0, 50).map((f) => `- work/${f} (지움)`)] : ['(없음)']), ''].join('\n');
    fs.mkdirSync(this.history, { recursive: true });
    const file = path.join(this.history, `${stamp}_요청${Number(rid) || 0}_${this.kind}.md`); fs.writeFileSync(file, text, 'utf8');
    this.before = now; return file;
  }

  /** 이 실행이 남긴 임시 파일·설정만 지운다(작업 파일은 둔다) */
  async dropRun() { for (const [d, within] of [[this.temp, this.dir], [this.runDir, this.meta]]) if (ownDir(d, within)) await removeRunDirectory(d); }
  async cleanRun() { await this.dropRun(); this.makeRun(); }
  async close() { try { await this.dropRun(); } finally { this.unlock(); } }
}
