// PC 폴더 연결(docs/LOCAL_FOLDER_APP_2026-11-10.md): 이 서버가 도는 PC 의 폴더를 주인의 개인 문서함에 비춘다.
//   · 그 폴더(와 하위 폴더)의 HWPX 가 문서 목록에 보이고, 처음 열 때 문서로 등록된다(그 전에는 파일만 — 훑기만 한다).
//   · 문서를 고치면(커밋) 그 파일에 다시 쓴다(잠깐 모아서, 임시 파일 → 이름 바꿔 끼우기). PC 파일 = 문서의 지금 기록(current.hwpx)과 같은 바이트.
//   · 파일이 밖에서 바뀌면(한/글에서 저장) 그 파일을 새 기록으로 통째로 읽는다 — PC 파일이 기준이다. 앱에서 고친 것은 이력(기록 파일)에 남는다.
//   · 탐색기에서 옮기거나 이름을 바꾼 파일은 내용(크기·SHA-256)이 같으면 같은 문서로 잇는다. 지운 파일의 문서는 목록에서 숨는다(기록은 남는다).
//   · 함께 검토: 문서를 다른 hwpx-cowork 서버(중앙 서버)에 토큰으로 올리고, 검토가 끝나면 그 서버의 문서를 통째로 가져온다.
// 저장: <dataDir>/local-folders.json { links: [{ id, path, name, owner, folderId }], remotes: [{ id, name, url, user, token(암호문) }] }.
//   문서의 연결은 meta.local = { link, rel, size, mtimeMs, hash, version(파일에 쓴 기록 번호), state }, 보낸 곳은 meta.review.
//   · PC 에서 연 파일(2026-12-22 — 더블클릭·연결 프로그램·브라우저 확장·앱의 [파일 열기]): 폴더를 연결하지 않아도 그 파일 하나를 문서와 잇는다.
//     meta.local.link = 'files', rel = 파일의 전체 경로('/' 로 적음). 개인 문서함 맨 위에 두고 문서함 자리는 PC 자리와 따로다. 문서를 지워도 PC 파일은 그대로 둔다.
//     HWP 는 HWPX 로 바꿔 편집하고, 처음 고칠 때 원본 옆에 새 HWPX 로 쓴다(meta.local.unwritten = 아직 쓰지 않음, from·fromHash = 원본). 원본 HWP 는 건드리지 않는다.
// 이 기능은 config.local.enabled 일 때만 켠다(개인용 앱) — 서버 PC 의 폴더를 여는 일이라 연결·끊기는 관리자가 이 PC 에서 보낸 요청만 받는다(routes/local.js).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import { HwpxDoc } from '../engine/doc.js';
import { ServiceError } from './service.js';
import { writeFileAtomic } from './store.js';
import { folderLabel } from './library.js';
import { removeFile, removeTree, copyTree } from './fs-safe.js';
import { officeKindOf } from '../integrations/genoffice/office-store.mjs';
import { hwpToHwpxIsolated } from './attach-parse.js';

const MAX_LINKS = 20;
const MAX_DEPTH = 7;          // 연결 뿌리 아래 폴더 깊이(문서함 폴더는 8단계까지)
const MAX_ENTRIES = 20000;    // 연결 하나에서 훑는 항목 수 상한(넘으면 나머지는 보이지 않는다 — view().truncated)
const MAX_HASH_PER_SCAN = 200;
const SCAN_MIN_MS = 1500;
const WATCH_MS = 4000;
const RETRY_MS = 5000;
const PSEUDO_RE = /^L[0-9a-f]{20}$/;
// office 문서(2026-12-02 — 사용자 지시 '폴더를 여니까 docx pdf 등이 추가가 안된다'): DOCX·PPTX·XLSX·PDF·Markdown·HTML 도 HWPX 처럼
// PC 폴더 목록에 보이고, 처음 열 때 office 저장소(integrations/genoffice/office-store.mjs)에 등록되며, 고친 작업 파일을 그 PC 파일에 다시 쓴다.
// id 는 office 저장소 꼴(o + 12 hex), 등록 전 id 는 PC 파일 자리에서 정한다. office 기능이 꺼져 있으면(service.office.enabled) 훑지 않는다. HWP 는 여전히 훑지 않는다
const OFFICE_RE = /^o[0-9a-f]{12}$/;
const FILES = 'files';   // 'PC 에서 연 파일'의 연결 이름(폴더 연결 id 는 k + 16진수라 겹치지 않는다)
const HWP_RE = /\.hwp$/i;
const MAX_HWPX = 300 * 1024 * 1024; const MAX_OFFICE = 100 * 1024 * 1024;   // 올리기 한도(deploy/desktop/office-files.mjs 와 같은 값)
const HWPX_RE = /\.hwpx$/i;
const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const SKIP_DIR = new Set(['node_modules', '$recycle.bin', 'system volume information']);
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const nowIso = () => new Date().toISOString();
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const fail = (code, message, status = 400) => new ServiceError(code, message, status);
const relDir = (rel) => (rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '');
const baseOf = (rel) => rel.slice(rel.lastIndexOf('/') + 1);
// 제목 = 파일 이름에서 확장자를 뗀 것(HWPX·office 종류의 확장자만 — 2026-12-02 office 문서도)
const stem = (name) => { const n = String(name); const e = path.extname(n); return e && (HWPX_RE.test(n) || officeKindOf(n)) ? n.slice(0, -e.length) : n; };
const skipName = (name) => name.startsWith('.') || name.startsWith('~$') || name.startsWith('$') || /\.tmp$/i.test(name) || SKIP_DIR.has(name.toLowerCase());
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** 파일·폴더 이름으로 쓸 수 있게: 못 쓰는 글자는 _, 끝의 점·공백을 떼고, 예약 이름·빈 이름이면 fallback. 120자까지 */
export function safeName(name, fallback) {
  let n = [...String(name ?? '').replace(BAD_NAME, '_').replace(/\s+/g, ' ')].slice(0, 120).join('').replace(/[. ]+$/g, '').trim();
  if (!n || RESERVED.test(n)) n = fallback;
  return n;
}

/**
 * 폴더 훑기 → { dirs: [rel](위 폴더가 먼저), files: [{ rel, size, mtimeMs, birthMs }], truncated }. HWPX 가 (아래에) 있는 폴더와 빈 폴더만 싣는다.
 * skip(abs) 가 참인 하위 폴더는 들어가지 않는다(이 앱의 프로그램·데이터 폴더 — 그 안의 기록 파일이 문서로 보이지 않게)
 * accept(name) = 싣는 파일(기본 HWPX 만 — 2026-12-02 office 기능이 켜져 있으면 office 종류도: acceptDocs)
 */
export const acceptHwpx = (name) => HWPX_RE.test(name);
export const acceptDocs = (name) => HWPX_RE.test(name) || !!officeKindOf(name);
export function walkFolder(root, { skip = () => false, accept = acceptHwpx } = {}) {
  const dirs = []; const files = [];
  let count = 0; let truncated = false;
  const visit = (abs, rel, depth) => {
    let entries;
    try { entries = fs.readdirSync(abs, { withFileTypes: true }); } catch { return false; }
    let show = entries.length === 0;
    const sub = [];
    for (const e of entries) {
      if (++count > MAX_ENTRIES) { truncated = true; break; }
      if (skipName(e.name) || e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (depth < MAX_DEPTH && !skip(path.join(abs, e.name))) sub.push(e.name); continue; }
      if (!e.isFile() || !accept(e.name)) continue;
      let st;
      try { st = fs.statSync(path.join(abs, e.name)); } catch { continue; }
      files.push({ rel: rel ? `${rel}/${e.name}` : e.name, size: st.size, mtimeMs: st.mtimeMs, birthMs: st.birthtimeMs || st.mtimeMs });
      show = true;
    }
    for (const name of sub) {
      const r = rel ? `${rel}/${name}` : name;
      const at = dirs.length;
      dirs.push(r);
      if (visit(path.join(abs, name), r, depth + 1)) show = true;
      else dirs.splice(at);   // 문서(HWPX·office)도 없고 비어 있지도 않은 폴더(와 그 아래)는 싣지 않는다
    }
    return show;
  };
  visit(root, '', 0);
  return { dirs, files, truncated };
}

/**
 * walkFolder 와 결과가 같은 비동기 훑기(2026-12-03 — 앱 시작이 오래 걸린 원인): 큰 PC 폴더(바탕화면 8만여 파일)를 동기로 훑는 동안
 * 서버가 다른 요청(앱의 /api/me·문서함 목록)에 답하지 못해 앱 창이 '여는 중'에 몇 초~십여 초 머물렀다. 폴더마다 기다리며 훑어 그사이에도 답한다.
 */
export async function walkFolderAsync(root, { skip = () => false, accept = acceptHwpx } = {}) {
  const dirs = []; const files = [];
  let count = 0; let truncated = false;
  const visit = async (abs, rel, depth) => {
    let entries;
    try { entries = await fs.promises.readdir(abs, { withFileTypes: true }); } catch { return false; }
    let show = entries.length === 0;
    const sub = []; const want = [];
    for (const e of entries) {
      if (++count > MAX_ENTRIES) { truncated = true; break; }
      if (skipName(e.name) || e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (depth < MAX_DEPTH && !skip(path.join(abs, e.name))) sub.push(e.name); continue; }
      if (!e.isFile() || !accept(e.name)) continue;
      want.push(e.name);
    }
    const stats = await Promise.all(want.map((name) => fs.promises.stat(path.join(abs, name)).catch(() => null)));
    want.forEach((name, i) => {
      const st = stats[i];
      if (!st) return;
      files.push({ rel: rel ? `${rel}/${name}` : name, size: st.size, mtimeMs: st.mtimeMs, birthMs: st.birthtimeMs || st.mtimeMs });
      show = true;
    });
    for (const name of sub) {
      const r = rel ? `${rel}/${name}` : name;
      const at = dirs.length;
      dirs.push(r);
      if (await visit(path.join(abs, name), r, depth + 1)) show = true;
      else dirs.splice(at);
    }
    return show;
  };
  await visit(root, '', 0);
  return { dirs, files, truncated };
}

/** instanceId: 이 서버 프로세스의 표식(/api/config 의 nonce) — 검토 서버로 자기 자신을 등록하지 못하게 */
/** 이름을 바꿀 자리에 다른 파일이 있는가. sameKey = 대소문자만 다른 이름 — 보통은 그 파일 자신이지만, 대소문자를 구분하는 Mac 디스크(APFS)에서는 다른 문서일 수 있어
 *  장치·파일 번호로 견준다(2026-12-31 — 견주지 않으면 rename 이 그 문서를 덮어쓴다). Windows 는 예전대로 이름만 본다 */
export function renameTaken(from, to, sameKey, platform = process.platform) {
  if (!fs.existsSync(to)) return false;
  if (!sameKey) return true;
  if (platform === 'win32') return false;
  try { const a = fs.statSync(from, { bigint: true }); const b = fs.statSync(to, { bigint: true }); return a.dev !== b.dev || a.ino !== b.ino; } catch { return true; }
}

/** 경로 열쇠 둘. keyOf = 견주기: Mac 은 한글 이름이 풀어쓴 꼴(NFD)과 모아쓴 꼴(NFC)로 섞여 온다 — 같은 파일이므로 모아쓴 꼴로 맞춘다(2026-12-31). 파일을 여닫을 때는 늘 디스크의 이름 그대로 쓴다.
 *  idKey = 문서·폴더 id: 예전 그대로 둔다(모아쓰기를 넣으면 이미 쓰던 Mac 의 문서 id 가 바뀌어 기록이 끊긴다) */
export function localKeys(platform = process.platform) {
  const fold = platform === 'win32' || platform === 'darwin';
  const idKey = (s) => (fold ? String(s).toLowerCase() : String(s));
  return { idKey, keyOf: (s) => idKey(platform === 'darwin' ? String(s).normalize('NFC') : s) };
}

/** 대소문자를 구분하는 디스크인가(Mac APFS 는 둘 다 있다) — 있는 파일 하나의 이름을 대소문자만 바꿔 물어본다. 모르면 null */
export function caseSensitiveAt(file) {
  const base = path.basename(file); const swapped = base.replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()));
  if (swapped === base) return null;
  let a; try { a = fs.statSync(file, { bigint: true }); } catch { return null; }
  try { const b = fs.statSync(path.join(path.dirname(file), swapped), { bigint: true }); return a.dev !== b.dev || a.ino !== b.ino; } catch (e) { return e.code === 'ENOENT' ? true : null; }
}

/** Mac: 저장은 새 파일로 바꿔 끼우는 것이라 Finder 태그·권한 같은 딸린 정보가 사라졌다(2026-12-31). 원래 파일을 cp -p 로 떠 두고(확장 속성·ACL·권한을 함께 옮긴다) 그 위에 새 내용을 쓴다.
 *  외장·네트워크 폴더에서 오래 걸려도 서버가 멈추지 않게 기다리기만 한다. 뜨지 못하거나 쓸 수 없는 사본이면 치우고 false — 예전처럼 새 파일로 쓴다(저장은 막지 않는다) */
export async function copyWithAttributes(from, to, run = execFile) {
  if (!fs.existsSync(from)) return false;
  const ok = await new Promise((resolve) => { try { run('/bin/cp', ['-p', from, to], { timeout: 10000 }, (error) => resolve(!error)); } catch { resolve(false); } });
  if (ok) { try { fs.accessSync(to, fs.constants.W_OK); return true; } catch { /* 아래에서 치운다 */ } }
  try { fs.unlinkSync(to); } catch { /* 만들어지지 않음 */ }
  return false;
}

export function createLocalFolders({ config, service, instanceId = '', log = (m) => console.error(m), fetchImpl = null, platform = process.platform }) {
  const store = service.store;
  const file = path.join(config.dataDir, 'local-folders.json');
  const keyPath = path.join(path.dirname(config.configFile || path.join(config.root || process.cwd(), 'config.json')), '.hwpx-cowork-secret');
  const opt = config.local && typeof config.local === 'object' ? config.local : {};
  const writeDelay = Number.isFinite(Number(opt.writeDelayMs)) ? Math.max(0, Number(opt.writeDelayMs)) : 1500;
  const trashDir = process.env.HWPX_COWORK_LOCAL_TRASH || (opt.trash === 'folder' ? path.join(config.dataDir, 'local-trash') : null);
  const { keyOf, idKey } = localKeys(platform);
  const hid = (s, n) => sha(Buffer.from(s, 'utf8')).slice(0, n);
  const linkIdOf = (p) => `k${hid(idKey(p), 16)}`;
  const folderIdOf = (link, rel) => `f${hid(`${link}\n${idKey(rel)}`, 20)}`;
  const docIdOf = (link, rel, salt = 0) => `L${hid(`${link}\n${idKey(rel)}\n${salt || ''}`, 20)}`;
  // office 문서(2026-12-02): office 저장소 id 꼴, PC 파일 자리에서 정한다(다시 훑어도 같은 id — 목록이 겹치지 않게)
  const officeIdOf = (link, rel, salt = 0) => `o${hid(`office\n${link}\n${idKey(rel)}\n${salt || ''}`, 12)}`;
  const officeStore = () => (service.office?.enabled ? service.office.store : null);
  const isOffice = (id) => OFFICE_RE.test(String(id ?? ''));
  const absOf = (link, rel) => (link.id === FILES ? path.resolve(String(rel)) : path.join(link.path, ...String(rel).split('/').filter(Boolean)));
  const relOfFile = (abs) => (path.sep === '\\' ? path.resolve(abs).split('\\').join('/') : path.resolve(abs));
  // 대소문자를 구분하는 Mac 디스크의 연결(훑을 때 알아낸다) — 그 안에서는 Report 와 report 가 서로 다른 문서다(2026-12-31, 한 문서로 보면 다른 파일의 글을 읽거나 덮어쓴다)
  const exactLinks = new Set();
  const nfc = (s) => (platform === 'darwin' ? String(s).normalize('NFC') : String(s));
  const relKey = (link, rel) => (exactLinks.has(link) ? nfc(rel) : keyOf(rel));
  const relIn = (dir, abs) => path.relative(nfc(dir), nfc(abs)).split(path.sep).join('/');
  /** 두 경로가 같은 파일인가 — 이름 꼴(대소문자·모아쓰기)만 다르면 같다고 보되, Mac 에서 둘 다 있고 서로 다른 파일이면 다르다 */
  const samePath = (a, b) => keyOf(a) === keyOf(b) && (a === b || platform !== 'darwin' || !renameTaken(a, b, true, platform));
  const pathKey = (link, rel) => `${link}\n${relKey(link, rel)}`;
  const inside = (child, parent) => { const rel = path.relative(nfc(parent), nfc(child)); return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel)); };
  // 이 앱의 폴더: 프로그램(app)·데이터·설정 폴더 — 그 안의 HWPX(문서 기록·틀·체험 문서)는 PC 폴더 문서로 보이지 않는다
  const OWN = [...new Set([config.dataDir, config.root, config.configFile ? path.dirname(config.configFile) : null].filter(Boolean).map((p) => path.resolve(p)))];
  const ownFolder = (abs) => OWN.some((own) => keyOf(path.resolve(abs)) === keyOf(own));

  // ───────── 저장 ─────────
  let state = null;
  const cleanList = (v, ok) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object' && ok(x)) : []);
  function data() {
    if (state) return state;
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      state = {
        version: 1,
        links: cleanList(j.links, (l) => /^k[0-9a-f]{8,40}$/.test(l.id) && typeof l.path === 'string' && typeof l.owner === 'string' && /^f[0-9a-z]{6,40}$/.test(l.folderId)),
        remotes: cleanList(j.remotes, (r) => /^r[0-9a-f]{6,40}$/.test(r.id) && typeof r.url === 'string' && typeof r.token === 'string'),
      };
    } catch (e) {
      if (e.code !== 'ENOENT') throw fail('LOCAL_STORAGE', 'PC 폴더 연결 파일(local-folders.json)을 읽지 못했습니다', 500);
      state = { version: 1, links: [], remotes: [] };
    }
    return state;
  }
  function save() {
    fs.mkdirSync(config.dataDir, { recursive: true });
    writeFileAtomic(file, JSON.stringify(data(), null, 1));
    try { fs.chmodSync(file, 0o600); } catch { /* Windows 는 사용자 폴더 권한을 따른다 */ }
  }
  // 'files' = PC 에서 연 파일(폴더 연결이 아니다 — 목록·끊기·훑기에 나오지 않는다). 주인은 이 앱의 관리자
  const linkOf = (id) => (id === FILES ? { id: FILES, path: '', name: 'PC 파일', owner: (config.users || []).find((u) => u.role === 'admin')?.name || '', folderId: null } : data().links.find((l) => l.id === id) || null);
  /** 문서함 자리가 PC 자리와 어긋났는가. PC 에서 연 파일은 문서함 자리가 PC 자리와 따로라 늘 맞다 */
  const misplacedIn = (m, link, rel) => {
    if (link.id === FILES) return false;
    const dir = relDir(rel);
    return m.folderId !== (dir ? folderIdOf(link.id, dir) : link.folderId) || m.space !== 'private' || m.spaceOwner !== link.owner;
  };
  const assertOwner = (user) => { if (user?.role !== 'admin') throw fail('FORBIDDEN', 'PC 폴더 연결은 이 앱의 관리자만 바꿀 수 있습니다', 403); };
  const gone = () => fail('LOCAL_GONE', '연결이 끊긴 PC 폴더입니다', 409);
  const busy = (what) => fail('LOCAL_BUSY', `${what} — 한/글 등 다른 프로그램에서 그 파일을 닫은 뒤 다시 해 주세요`, 409);

  // ───────── 파일 다루기 ─────────
  let seq = 0;
  function renameOver(from, to) {
    for (let i = 0; ; i++) {
      try { fs.renameSync(from, to); return; } catch (e) {
        if (i >= 2 || !BUSY.has(e.code)) throw e;
        wait(40 * (i + 1));
      }
    }
  }
  const tempFor = (abs) => path.join(path.dirname(abs), `.~cowork-${process.pid}-${++seq}.tmp`);
  /** Mac 에서 저장 전에: 딸린 정보를 옮긴 사본을 떠 둔다 → { staged } | { changed: true }(뜨는 동안 다른 프로그램이 원본을 바꿨다 — 부르는 쪽은 처음부터 다시 견준다) */
  async function stageLocal(abs, st) {
    if (platform !== 'darwin' || !st) return { staged: null };
    const tmp = tempFor(abs); const staged = await copyWithAttributes(abs, tmp) ? tmp : null;
    let now = null; try { now = fs.statSync(abs); } catch { now = null; }
    if (now && now.size === st.size && now.mtimeMs === st.mtimeMs && now.ino === st.ino) return { staged };
    if (staged) { try { removeFile(staged); } catch { /* 남으면 다음 훑기가 건너뛴다 */ } }
    return { changed: true };
  }
  /** 같은 폴더의 임시 파일에 쓰고 바꿔 끼운다(쓰다 멈춰도 PC 파일이 반쯤 쓰인 채 남지 않는다) */
  function writeLocal(abs, bytes, staged = null) {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const tmp = staged || tempFor(abs);
    try { fs.writeFileSync(tmp, bytes); renameOver(tmp, abs); } catch (e) { try { removeFile(tmp); } catch { /* 남으면 다음 훑기가 건너뛴다 */ } throw e; }
  }
  /** 지금 그 파일에 쓸 수 있는가: 다른 프로그램이 쓰기를 막고 열어 두었으면(한/글) 열기부터 실패한다. 다른 까닭의 실패는 쓰기에서 알린다 */
  function writable(abs) {
    try { fs.closeSync(fs.openSync(abs, 'r+')); return true; } catch (e) { return !BUSY.has(e.code); }
  }
  function moveFile(from, to) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { renameOver(from, to); } catch (e) {
      if (e.code !== 'EXDEV') throw e;
      fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL); removeFile(from);   // 다른 디스크로
    }
  }
  function uniqueName(dirAbs, base, ext) {
    for (let i = 1; i < 1000; i++) {
      const name = i === 1 ? `${base}${ext}` : `${base} (${i})${ext}`;
      if (!fs.existsSync(path.join(dirAbs, name))) return name;
    }
    throw fail('NAME_TAKEN', `같은 이름의 파일이 너무 많습니다: ${base}`, 409);
  }
  /** PC 파일 지우기: Windows 는 휴지통으로, 그 밖(또는 실패)에는 앱 데이터의 local-trash 폴더로 옮긴다 — 완전히 지우지 않는다 */
  function trash(abs) {
    if (!fs.existsSync(abs)) return 'missing';
    if (!trashDir && platform === 'win32') {
      try {
        execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
          "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($env:HWPX_TRASH_FILE, 'OnlyErrorDialogs', 'SendToRecycleBin')"],
        { env: { ...process.env, HWPX_TRASH_FILE: abs }, windowsHide: true, timeout: 15000, stdio: 'ignore' });
        if (!fs.existsSync(abs)) return 'recycle';
      } catch { /* 아래 폴더로 */ }
    }
    const dir = trashDir || path.join(config.dataDir, 'local-trash');
    fs.mkdirSync(dir, { recursive: true });
    const to = path.join(dir, `${Date.now().toString(36)}-${path.basename(abs)}`);
    try { moveFile(abs, to); } catch (e) { if (BUSY.has(e.code)) throw busy('파일을 지우지 못했습니다'); throw e; }
    return 'folder';
  }
  /** PC 폴더를 안의 파일째 지우기(2026-12-18): trash 와 같은 길 — Windows 는 휴지통, 그 밖(또는 실패)에는 local-trash 폴더로 옮긴다 */
  function trashTree(abs) {
    if (!fs.existsSync(abs)) return 'missing';
    if (!trashDir && platform === 'win32') {
      try {
        execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
          "Add-Type -AssemblyName Microsoft.VisualBasic; [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($env:HWPX_TRASH_FILE, 'OnlyErrorDialogs', 'SendToRecycleBin')"],
        { env: { ...process.env, HWPX_TRASH_FILE: abs }, windowsHide: true, timeout: 60000, stdio: 'ignore' });
        if (!fs.existsSync(abs)) return 'recycle';
      } catch { /* 아래 폴더로 */ }
    }
    const dir = trashDir || path.join(config.dataDir, 'local-trash');
    fs.mkdirSync(dir, { recursive: true });
    const to = path.join(dir, `${Date.now().toString(36)}-${path.basename(abs)}`);
    try { renameOver(abs, to); } catch (e) {
      if (BUSY.has(e.code)) throw busy('PC 폴더를 지우지 못했습니다(안의 파일이 열려 있습니다)');
      if (e.code !== 'EXDEV') throw e;
      copyTree(abs, to); removeTree(abs);   // 다른 디스크로 — 사본을 다 만든 뒤에만 원래 폴더를 지운다
    }
    return 'folder';
  }

  // ───────── 훑기 ─────────
  // pseudo = 아직 등록하지 않은 HWPX 파일, officePseudo = 아직 등록하지 않은 office 파일(2026-12-02) — 둘 다 id → { link, rel, f(, kind) }
  let index = { at: 0, files: new Map(), pseudo: new Map(), officePseudo: new Map(), present: new Set(), linkOk: new Map(), truncated: new Set() };
  let stale = false;   // 앱에서 문서·폴더를 바꿈 → 다음 목록은 실제 훑기를 기다린다(첫 훑기는 index.at 0 으로 안다 — 2026-12-03 전에는 true 로 시작)
  let chain = Promise.resolve();
  const hints = [];                 // 앱에서 폴더를 옮김: { link, from, to } — 그 아래 문서를 내용 비교 없이 잇는다
  const watch = new Map();          // 문서 id → { abs, size, mtimeMs }(열린 문서의 PC 파일이 밖에서 바뀌는지 본다)
  const timers = new Map();         // 문서 id → 파일 맞춤 예약

  /**
   * 문서 목록을 내기 전에 부른다. 훑기는 차례로(겹치지 않게).
   * 2026-12-03(앱 시작이 오래 걸린 원인): 지난 훑기 결과가 있고 그 뒤 앱에서 바꾼 것이 없으면(stale 아님) 그 결과로 바로 답하고,
   * 1.5초가 지났으면 뒤에서 다시 훑는다(목록 화면이 큰 PC 폴더 훑기를 기다리지 않게 — 화면은 30초마다·창으로 돌아올 때 다시 읽는다).
   * 앱에서 문서·폴더를 바꾼 뒤(stale)·force·첫 훑기는 지금처럼 훑기를 기다린다. 첫 훑기는 지난 실행의 훑기 기록(local-scan-cache.json)이 있으면
   * 그것으로 바로 목록을 만들고(디스크를 훑지 않음) 곧이어 뒤에서 실제로 훑는다.
   */
  function scan({ force = false } = {}) {
    const quick = () => !force && !stale && index.at > 0;
    const later = () => { if (index.fromCache || Date.now() - index.at >= SCAN_MIN_MS) void refresh(); };   // 차례 끝에 붙는다(지금 답을 기다리게 하지 않음) — view().refreshing 이 곧바로 참
    if (quick()) { later(); return Promise.resolve(index); }
    // 차례를 기다린 사이 앞 훑기(앱을 켤 때의 기록 목록 포함)가 끝났으면 그 결과로 답한다
    return queue(() => (quick() ? (later(), index) : doScan({ cache: !force && !stale && index.at === 0 ? readCache() : null })));
  }
  // 훑기가 실패해도 문서 목록은 지난 결과로 낸다(던지지 않는다)
  function queue(fn) {
    const run = chain.then(fn).catch((e) => { log(`[PC 폴더] 훑기 실패: ${e.message}`); return index; });
    chain = run;
    return run;
  }
  let refreshing = null;
  function refresh() {
    if (refreshing) return refreshing;
    refreshing = queue(() => (!stale && !index.fromCache && Date.now() - index.at < SCAN_MIN_MS ? index : doScan())).finally(() => { refreshing = null; });
    return refreshing;
  }

  // 지난 훑기 기록(2026-12-03): 연결마다 { path, truncated, dirs, files } — 앱을 켤 때 이것으로 목록을 바로 만든다(실제 훑기는 곧이어 뒤에서)
  const cacheFile = path.join(config.dataDir, 'local-scan-cache.json');
  let cacheText = null; let cacheJob = Promise.resolve();
  function readCache() {
    try {
      const j = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      return j && j.version === 1 && j.links && typeof j.links === 'object' ? j : null;
    } catch { return null; }
  }
  /** 차례로 쓴다(2026-12-24) — 훑기 둘이 잇달아 끝나면 같은 임시 파일에 겹쳐 써 이름 바꾸기가 실패했고, 그 뒷정리의 rmSync 가 한글 폴더에서 서버를 껐다. 그사이 더 새 기록이 왔으면 앞 것은 쓰지 않는다 */
  function writeCache(walks) {
    const text = JSON.stringify({ version: 1, at: nowIso(), links: Object.fromEntries([...walks].map(([id, w]) => [id, w])) });
    if (text === cacheText) return;
    cacheText = text;
    cacheJob = cacheJob.then(async () => {
      if (text !== cacheText) return;
      const tmp = `${cacheFile}.${process.pid}.tmp`;
      try { await fs.promises.writeFile(tmp, text); await fs.promises.rename(tmp, cacheFile); } catch (e) { log(`[PC 폴더] 훑기 기록을 쓰지 못했습니다: ${e.message}`); try { removeFile(tmp); } catch { /* 다음에 덮어쓴다 */ } }
    });
  }

  /** cache = 지난 실행의 훑기 기록(첫 훑기만) — 있으면 그 연결은 디스크를 훑지 않고, 파일이 제자리에 없는 문서 잇기·PC 파일 맞춤 예약은 실제 훑기에 맡긴다 */
  async function doScan({ cache = null } = {}) {
    stale = false;
    const st = data();
    // 주인 이름이 바뀌었으면(관리자 화면에서 사용자 이름을 바꿈) 연결을 지금 관리자에게 잇는다 — 문서의 자리는 파일 맞춤이 따라 고친다
    const names = new Set((config.users || []).map((u) => u.name));
    const admin = (config.users || []).find((u) => u.role === 'admin');
    let renamed = false;
    for (const link of st.links) if (!names.has(link.owner) && admin) { link.owner = admin.name; renamed = true; }
    if (renamed) save();
    const next = { at: Date.now(), files: new Map(), pseudo: new Map(), officePseudo: new Map(), present: new Set(), linkOk: new Map(), truncated: new Set(), fromCache: false };
    const ostore = officeStore();
    const accept = ostore ? acceptDocs : acceptHwpx;
    const desired = [];
    const walks = new Map();   // 연결 id → 훑기 결과(기록 파일로)
    for (const link of st.links) {
      const cached = cache?.links?.[link.id];
      const fromCache = !!cached && cached.path === link.path && !!cached.office === !!ostore && Array.isArray(cached.dirs) && Array.isArray(cached.files);
      const ok = fromCache || isDir(link.path);
      next.linkOk.set(link.id, ok);
      desired.push({ id: link.folderId, name: folderLabel(link.name), parentId: null, owner: link.owner, local: { link: link.id, rel: '' } });
      const map = new Map();
      if (ok) {
        const w = fromCache ? cached : await walkFolderAsync(link.path, { skip: ownFolder, accept });
        if (fromCache) next.fromCache = true;
        walks.set(link.id, { path: link.path, office: !!ostore, truncated: !!w.truncated, dirs: w.dirs, files: w.files.map((f) => ({ rel: f.rel, size: f.size, mtimeMs: f.mtimeMs, birthMs: f.birthMs })) });
        if (w.truncated) next.truncated.add(link.id);
        for (const rel of w.dirs) desired.push({ id: folderIdOf(link.id, rel), name: folderLabel(baseOf(rel)), parentId: relDir(rel) ? folderIdOf(link.id, relDir(rel)) : link.folderId, owner: link.owner, local: { link: link.id, rel } });
        if (platform === 'darwin' && w.files.length && !exactLinks.has(link.id) && caseSensitiveAt(absOf(link, w.files[0].rel))) exactLinks.add(link.id);
        for (const f of w.files) map.set(relKey(link.id, f.rel), f);
      } else {
        // 폴더가 잠깐 안 보이는 동안(외장 디스크·네트워크 폴더)에는 비친 폴더와 그 권한을 그대로 둔다
        for (const f of service.library.data.folders) if (f.local?.link === link.id && f.local.rel !== '') desired.push({ id: f.id, name: f.name, parentId: f.parentId, owner: f.owner, local: f.local });
      }
      next.files.set(link.id, map);
    }
    try { service.library.mirrorLocal(desired); } catch (e) { log(`[PC 폴더] 폴더 목록을 맞추지 못했습니다: ${e.message}`); }

    const metas = store.list();
    const taken = new Set(metas.map((m) => m.id));
    const claimed = new Map();
    const orphans = [];
    /** PC 에서 연 파일(2026-12-22): 그 파일이 든 폴더를 나중에 연결했으면 그 폴더의 문서로 잇고(같은 파일에 문서 둘이 생기지 않게), 아니면 파일이 있는지만 본다 */
    const placeFile = async (m) => {
      const l = m.local;
      if (l.unwritten) { next.present.add(m.id); if (!next.fromCache && m.version !== l.version) queueSync(m.id, 0); return; }
      const abs = absOf(linkOf(FILES), l.rel);
      for (const link of st.links) {
        if (next.fromCache || !next.linkOk.get(link.id) || !inside(abs, link.path)) continue;
        const f = next.files.get(link.id)?.get(relKey(link.id, relIn(link.path, abs)));
        const key = f ? pathKey(link.id, f.rel) : null;
        // 크기·시각은 문서가 아는 값 그대로 넘긴다 — 그사이 밖에서 바뀌었으면 다음 맞춤이 알아챈다
        if (f && !claimed.has(key) && await (isOffice(m.id) ? relinkOffice : relink)(m.id, link.id, { rel: f.rel, size: l.size, mtimeMs: l.mtimeMs })) { claimed.set(key, m.id); next.present.add(m.id); return; }
      }
      let s = null;
      try { s = await fs.promises.stat(abs); } catch { s = null; }
      if (s?.isFile()) { next.present.add(m.id); noteFile(m, { size: s.size, mtimeMs: s.mtimeMs }, !next.fromCache); } else orphans.push(m);
    };
    const opened = metas.filter((m) => m.local?.link === FILES);
    for (const m of metas) {
      const l = m.local;
      if (!l || !next.files.has(l.link)) continue;
      if (l.unwritten) { next.present.add(m.id); if (!next.fromCache && m.version !== l.version) queueSync(m.id, 0); continue; }
      const f = next.files.get(l.link).get(relKey(l.link, l.rel));
      const key = pathKey(l.link, l.rel);
      if (f && !claimed.has(key)) { claimed.set(key, m.id); next.present.add(m.id); noteFile(m, f, !next.fromCache); } else if (next.linkOk.get(l.link)) orphans.push(m);
    }
    // office 문서(2026-12-02): 등록된 office 문서도 같은 규칙(제자리 → 옮긴 폴더 → 내용이 같은 새 파일)으로 PC 파일에 잇는다
    const officeTaken = new Set();
    if (ostore) {
      let all = [];
      try { all = await ostore.list(); } catch (e) { log(`[PC 폴더] office 문서 목록을 읽지 못했습니다: ${e.message}`); }
      for (const m of all) {
        officeTaken.add(m.id);
        const l = m.local;
        if (l?.link === FILES) opened.push(m);
        if (!l || !next.files.has(l.link)) continue;
        const f = next.files.get(l.link).get(relKey(l.link, l.rel));
        const key = pathKey(l.link, l.rel);
        if (f && !claimed.has(key) && officeKindOf(f.rel) === m.kind) { claimed.set(key, m.id); next.present.add(m.id); noteFile(m, f, !next.fromCache); } else if (next.linkOk.get(l.link)) orphans.push(m);
      }
    }
    for (const m of opened) await placeFile(m);
    // 같은 종류의 파일에만 잇는다(HWPX 문서는 HWPX 파일, office 문서는 같은 office 종류의 파일)
    const sameKind = (m, f) => (isOffice(m.id) ? officeKindOf(f.rel) === m.kind : HWPX_RE.test(f.rel));
    // 파일이 제자리에 없는 문서: 앱에서 옮긴 폴더(hints) 또는 내용이 같은 새 파일로 잇는다
    let hashed = 0;
    const hashOf = (link, f) => {
      if (f.hash === undefined) {
        if (hashed >= MAX_HASH_PER_SCAN) return null;
        hashed++;
        try { f.hash = sha(fs.readFileSync(absOf(link, f.rel))); } catch { f.hash = null; }
      }
      return f.hash;
    };
    // 기록으로 만든 목록(앱을 켤 때)에서는 옮긴 파일 잇기를 하지 않는다 — 곧이어 도는 실제 훑기가 한다
    for (const m of (next.fromCache ? [] : orphans)) {
      const l = m.local;
      let hit = null;
      for (const h of hints) {
        if (h.link !== l.link || !relKey(h.link, l.rel).startsWith(`${relKey(h.link, h.from)}/`)) continue;
        const f = next.files.get(h.link)?.get(relKey(h.link, `${h.to}${l.rel.slice(h.from.length)}`));
        if (f && sameKind(m, f) && !claimed.has(pathKey(h.link, f.rel))) { hit = { link: h.link, f }; break; }
      }
      if (!hit && l.hash) {
        const order = [l.link, ...st.links.map((x) => x.id).filter((id) => id !== l.link)];
        for (const id of order) {
          const link = linkOf(id); const map = next.files.get(id);
          if (!link || !map) continue;
          const same = [...map.values()].filter((f) => sameKind(m, f) && f.size === l.size && !claimed.has(pathKey(id, f.rel)) && hashOf(link, f) === l.hash);
          const f = same.find((x) => keyOf(baseOf(x.rel)) === keyOf(baseOf(l.rel))) || same[0];
          if (f) { hit = { link: id, f }; break; }
        }
      }
      if (hit && await (isOffice(m.id) ? relinkOffice : relink)(m.id, hit.link, hit.f)) { claimed.set(pathKey(hit.link, hit.f.rel), m.id); next.present.add(m.id); }
    }
    if (!next.fromCache) hints.length = 0;
    // 아직 문서로 등록하지 않은 파일(열 때 등록한다) — HWPX 는 L…, office 는 o…(office 저장소에 이미 있는 id 는 피한다)
    for (const link of st.links) {
      for (const f of next.files.get(link.id).values()) {
        if (claimed.has(pathKey(link.id, f.rel))) continue;
        let id;
        if (HWPX_RE.test(f.rel)) {
          for (let salt = 0; ; salt++) { id = docIdOf(link.id, f.rel, salt); if (!taken.has(id)) break; }
          taken.add(id);
          next.pseudo.set(id, { link: link.id, rel: f.rel, f });
        } else {
          for (let salt = 0; ; salt++) { id = officeIdOf(link.id, f.rel, salt); if (!officeTaken.has(id) && !ostore.has(id)) break; }
          officeTaken.add(id);
          next.officePseudo.set(id, { link: link.id, rel: f.rel, f, kind: officeKindOf(f.rel) });
        }
      }
    }
    for (const id of [...watch.keys()]) if (!next.present.has(id)) watch.delete(id);
    index = next;
    if (!next.fromCache) writeCache(walks);
    else setImmediate(() => { void refresh(); });   // 기록으로 만든 목록 → 곧바로 뒤에서 실제로 훑는다
    return index;
  }

  /** 등록된 문서의 PC 파일이 기록과 다르거나(밖에서 바뀜) 아직 쓰지 않은 기록이 있으면 맞춤을 예약한다 */
  function noteFile(m, f, sync = true) {
    const l = m.local; const link = linkOf(l.link);
    const touched = f.size !== l.size || Math.abs(f.mtimeMs - l.mtimeMs) > 2;
    const misplaced = misplacedIn(m, link, l.rel);
    if (!watch.has(m.id)) watch.set(m.id, { abs: absOf(link, l.rel), size: l.size, mtimeMs: l.mtimeMs });
    if (sync && (touched || misplaced || m.version !== l.version)) queueSync(m.id, 0);
  }

  function placeMeta(meta, link, rel) {
    if (link.id !== FILES) {
      const dir = relDir(rel);
      meta.space = 'private'; meta.spaceOwner = link.owner;
      meta.folderId = dir ? folderIdOf(link.id, dir) : link.folderId;
    }
    // office 문서는 파일 이름이 name 칸(office-store meta), HWPX 는 fileName
    if (isOffice(meta.id)) meta.name = baseOf(rel); else meta.fileName = baseOf(rel);
  }

  /** 옮기거나 이름을 바꾼 파일에 문서를 잇는다(문서 큐 안에서 — 진행 중인 저장과 겹치지 않게). 제목이 옛 파일 이름이었으면 새 이름으로 */
  function relink(id, linkId, f) {
    return store.withDoc(id, async () => {
      const meta = store.readMeta(id); const link = linkOf(linkId);
      if (!meta?.local || !link) return false;
      const retitle = meta.title === stem(baseOf(meta.local.rel));
      meta.local = { ...meta.local, link: linkId, rel: f.rel, size: f.size, mtimeMs: f.mtimeMs };
      placeMeta(meta, link, f.rel);
      if (retitle) meta.title = stem(baseOf(f.rel));
      store.saveMetaQuiet(meta);
      watch.set(id, { abs: absOf(link, f.rel), size: f.size, mtimeMs: f.mtimeMs });
      return true;
    }).catch((e) => { log(`[PC 폴더] 문서를 옮긴 파일에 잇지 못했습니다(${id}): ${e.message}`); return false; });
  }
  /** office 문서를 옮기거나 이름을 바꾼 파일에 잇는다(office 저장소의 문서 차례 안에서 — 2026-12-02) */
  function relinkOffice(id, linkId, f) {
    const ostore = officeStore(); const link = linkOf(linkId);
    if (!ostore || !link) return Promise.resolve(false);
    return ostore.withDoc(id, async (meta, io) => {
      if (!meta?.local) return false;
      const retitle = meta.title === stem(baseOf(meta.local.rel));
      meta.local = { ...meta.local, link: linkId, rel: f.rel, size: f.size, mtimeMs: f.mtimeMs };
      placeMeta(meta, link, f.rel);
      if (retitle) meta.title = stem(baseOf(f.rel));
      await io.save({ quiet: true });
      watch.set(id, { abs: absOf(link, f.rel), size: f.size, mtimeMs: f.mtimeMs });
      return true;
    }).catch((e) => { log(`[PC 폴더] 문서를 옮긴 파일에 잇지 못했습니다(${id}): ${e.message}`); return false; });
  }

  // ───────── 파일 맞춤(쓰기·다시 읽기) ─────────
  /** 맞춤 예약. 이미 예약이 있으면 더 이른 쪽만 남긴다(다시 해 보기를 기다리는 중에 목록을 다시 읽으면 곧바로 해 본다) */
  function queueSync(id, delay = writeDelay) {
    const at = Date.now() + delay;
    const had = timers.get(id);
    if (had) { if (had.at <= at) return; clearTimeout(had.t); }
    const t = setTimeout(() => { timers.delete(id); syncAny(id).catch((e) => log(`[PC 폴더] 파일을 맞추지 못했습니다(${id}): ${e.message}`)); }, delay);
    t.unref?.();
    timers.set(id, { t, at });
  }
  const cancelSync = (id) => { const had = timers.get(id); if (had) { clearTimeout(had.t); timers.delete(id); } return !!had; };

  const notify = (id, st) => { try { service.hub?.broadcast(id, { type: 'doc', action: 'local', state: st }); } catch { /* 알림만 */ } };

  /**
   * 문서와 PC 파일을 맞춘다(문서 큐 안에서). PC 파일이 밖에서 바뀌었으면 그 파일을 새 기록으로 읽고(PC 파일이 기준), 아니면서
   * 아직 쓰지 않은 기록이 있으면 PC 파일에 쓴다. 다른 프로그램이 잡고 있어 못 쓰면 state 'locked' 로 두고 5초 뒤 다시 해 본다
   */
  function syncDoc(id) {
    return store.withDoc(id, async () => {
      const meta = store.readMeta(id);
      const link = meta?.local ? linkOf(meta.local.link) : null;
      if (!link) return;
      const l = meta.local;
      if (l.unwritten) { if (meta.version === l.version) return; pickNewFile(link, l); meta.fileName = baseOf(l.rel); }
      const abs = absOf(link, l.rel);
      // 자리(문서함·폴더)가 어긋나 있으면 바로잡는다(연결을 다시 맺음, 옛 자료)
      let quiet = false;
      if (misplacedIn(meta, link, l.rel)) { placeMeta(meta, link, l.rel); quiet = true; }
      let st = null;
      try { st = fs.statSync(abs); } catch (e) { if (e.code !== 'ENOENT') { setState(meta, 'locked', e.code); return; } }
      const dirty = meta.version !== l.version;
      if (st) {
        watch.set(id, { abs, size: st.size, mtimeMs: st.mtimeMs });
        if (st.size !== l.size || Math.abs(st.mtimeMs - l.mtimeMs) > 2) {
          let bytes;
          try { bytes = fs.readFileSync(abs); } catch (e) { setState(meta, 'locked', e.code); queueSync(id, RETRY_MS); return; }
          const hash = sha(bytes);
          if (hash !== l.hash) {
            if (hash === l.badHash) { if (quiet) store.saveMetaQuiet(meta); return; }   // 지난번에 못 읽은 그 파일 그대로
            await importExternal(id, meta, bytes, st, hash);
            return;
          }
          l.size = st.size; l.mtimeMs = st.mtimeMs; quiet = true;   // 내용은 같고 시각만 바뀜
        }
      } else if (!dirty) { watch.delete(id); if (quiet) store.saveMetaQuiet(meta); return; }   // 탐색기에서 지운 파일 — 다음 훑기부터 목록에서 숨는다
      if (!dirty) { if (l.state !== 'ok') { l.state = 'ok'; delete l.error; quiet = true; notify(id, 'ok'); } if (quiet) store.saveMetaQuiet(meta); return; }
      // 다른 프로그램(한/글)이 잡고 있는 동안에는 임시 파일을 써 보지도 않는다(5초마다 큰 파일을 썼다 지우지 않게)
      if (st && !writable(abs)) { setState(meta, 'locked', 'EBUSY'); queueSync(id, RETRY_MS); return; }
      const stage = await stageLocal(abs, st); if (stage.changed) { queueSync(id, 0); return; }
      const bytes = store.currentBytes(id);
      try { writeLocal(abs, bytes, stage.staged); } catch (e) {
        if (!BUSY.has(e.code)) log(`[PC 폴더] ${abs} 에 쓰지 못했습니다: ${e.message}`);
        setState(meta, 'locked', e.code);
        queueSync(id, RETRY_MS);
        return;
      }
      const now = fs.statSync(abs);
      const was = l.state;
      meta.local = { link: l.link, rel: l.rel, size: now.size, mtimeMs: now.mtimeMs, hash: sha(bytes), version: meta.version, state: 'ok', syncedAt: nowIso(), ...sourceOf(l) };
      store.saveMetaQuiet(meta);
      watch.set(id, { abs, size: now.size, mtimeMs: now.mtimeMs });
      index.present.add(id);
      if (was !== 'ok' || l.unwritten) notify(id, 'ok');   // unwritten: 처음 쓰며 PC 파일 자리가 정해졌다
    });
  }

  const sourceOf = (l) => (l.from ? { from: l.from, fromHash: l.fromHash } : {});
  /** 아직 PC 에 쓰지 않은 문서(HWP 에서 바꾼 것)가 쓸 새 파일 자리 — 옆에 같은 이름이 있으면 '이름 (2)'. 있는 파일을 덮어쓰지 않는다 */
  function pickNewFile(link, l) {
    const abs = absOf(link, l.rel);
    const name = uniqueName(path.dirname(abs), stem(path.basename(abs)), path.extname(abs));
    l.rel = `${l.rel.slice(0, l.rel.lastIndexOf('/') + 1)}${name}`;
  }

  function setState(meta, st, error = null) {
    const before = meta.local.state;
    meta.local.state = st;
    if (error) meta.local.error = String(error); else delete meta.local.error;
    store.saveMetaQuiet(meta);
    if (before !== st) notify(meta.id, st);
  }

  /** 문서 종류에 맞는 맞춤(HWPX = syncDoc, office = syncOffice) */
  const syncAny = (id) => (isOffice(id) ? syncOffice(id) : syncDoc(id));
  const notifyOffice = (id, st) => { try { service.office?._broadcast?.(id, { action: 'local', state: st }); } catch { /* 알림만 */ } };

  /**
   * office 문서와 PC 파일을 맞춘다(2026-12-02 — office 저장소의 문서 차례 안에서, syncDoc 과 같은 규칙). PC 파일이 밖에서 바뀌었으면
   * 그 파일로 작업 파일을 통째로 바꾸고(편집기 저장과 같은 단계 — PC 파일이 기준, GenOffice 가 못 여는 파일이면 'unreadable' 로 표시만),
   * 아니면서 아직 쓰지 않은 판이 있으면 작업 파일을 PC 파일에 쓴다(임시 파일 → 이름 바꿔 끼우기). 잡혀 있으면 'locked' 로 두고 5초 뒤 다시
   */
  function syncOffice(id) {
    const ostore = officeStore();
    if (!ostore || !ostore.has(id)) return Promise.resolve();
    return ostore.withDoc(id, async (meta, io) => {
      const link = meta?.local ? linkOf(meta.local.link) : null;
      if (!link) return;
      const l = meta.local;
      const abs = absOf(link, l.rel);
      const state = async (st, error = null) => {
        const before = l.state;
        l.state = st;
        if (error) l.error = String(error); else delete l.error;
        await io.save({ quiet: true });
        if (before !== st) notifyOffice(id, st);
      };
      let quiet = false;
      if (misplacedIn(meta, link, l.rel)) { placeMeta(meta, link, l.rel); quiet = true; }
      let st = null;
      try { st = fs.statSync(abs); } catch (e) { if (e.code !== 'ENOENT') { await state('locked', e.code); return; } }
      const dirty = meta.version !== l.version;
      if (st) {
        watch.set(id, { abs, size: st.size, mtimeMs: st.mtimeMs });
        if (st.size !== l.size || Math.abs(st.mtimeMs - l.mtimeMs) > 2) {
          let bytes;
          try { bytes = fs.readFileSync(abs); } catch (e) { await state('locked', e.code); queueSync(id, RETRY_MS); return; }
          const hash = sha(bytes);
          if (hash !== l.hash) {
            if (hash === l.badHash) { if (quiet) await io.save({ quiet: true }); return; }   // 지난번에 못 연 그 파일 그대로
            try {
              await io.replace(bytes, link.owner, { check: true });
            } catch (e) {
              l.badHash = hash;
              await state('unreadable', e.message);
              return;
            }
            meta.local = { link: l.link, rel: l.rel, size: st.size, mtimeMs: st.mtimeMs, hash, version: meta.version, state: 'ok', syncedAt: nowIso() };
            await io.save();   // 판이 올랐다(편집기·AI 화면이 새 판을 다시 연다). local.version = 판이라 다시 쓰지 않는다
            if (l.state !== 'ok') notifyOffice(id, 'ok');
            return;
          }
          l.size = st.size; l.mtimeMs = st.mtimeMs; quiet = true;   // 내용은 같고 시각만 바뀜
        }
      } else if (!dirty) { watch.delete(id); if (quiet) await io.save({ quiet: true }); return; }   // 탐색기에서 지운 파일 — 다음 훑기부터 목록에서 숨는다
      if (!dirty) { if (l.state !== 'ok') { l.state = 'ok'; delete l.error; quiet = true; notifyOffice(id, 'ok'); } if (quiet) await io.save({ quiet: true }); return; }
      if (st && !writable(abs)) { await state('locked', 'EBUSY'); queueSync(id, RETRY_MS); return; }
      let bytes;
      try { bytes = fs.readFileSync(io.work); } catch (e) { log(`[PC 폴더] office 작업 파일을 읽지 못했습니다(${id}): ${e.message}`); return; }
      const stage = await stageLocal(abs, st); if (stage.changed) { queueSync(id, 0); return; }
      try { writeLocal(abs, bytes, stage.staged); } catch (e) {
        if (!BUSY.has(e.code)) log(`[PC 폴더] ${abs} 에 쓰지 못했습니다: ${e.message}`);
        await state('locked', e.code);
        queueSync(id, RETRY_MS);
        return;
      }
      const now = fs.statSync(abs);
      const was = l.state;
      meta.local = { link: l.link, rel: l.rel, size: now.size, mtimeMs: now.mtimeMs, hash: sha(bytes), version: meta.version, state: 'ok', syncedAt: nowIso() };
      await io.save({ quiet: true });
      watch.set(id, { abs, size: now.size, mtimeMs: now.mtimeMs });
      index.present.add(id);
      if (was !== 'ok') notifyOffice(id, 'ok');
    });
  }

  /** (문서 큐 안) 밖에서 바뀐 PC 파일을 새 기록으로 읽는다. 읽을 수 없는 파일이면 표시만 하고(state 'unreadable') 문서는 그대로 둔다 */
  async function importExternal(id, meta, bytes, st, hash) {
    const link = linkOf(meta.local.link);
    try {
      await service._replaceContent(id, bytes, {
        by: link.owner, note: 'PC 파일에서 다시 읽음',
        after: (m) => { m.local = { link: m.local.link, rel: m.local.rel, size: st.size, mtimeMs: st.mtimeMs, hash, version: m.version, state: 'ok', syncedAt: nowIso(), ...sourceOf(m.local) }; },
      });
    } catch (e) {
      store.cache.delete(id);
      service._wcDrop?.(id);
      if (!(e instanceof ServiceError)) throw e;
      const cur = store.readMeta(id);
      if (cur?.local) { cur.local.badHash = hash; setState(cur, 'unreadable', e.message); }
    }
  }

  /** 등록된 PC 폴더 문서를 부를 때: PC 파일이 그사이 밖에서 바뀌었으면(크기·시각) 먼저 맞춘다 — 열면 늘 지금 파일 내용이다 */
  async function fresh(id) {
    const w = watch.get(id);
    if (!w) return;
    let st;
    try { st = fs.statSync(w.abs); } catch { return; }
    if (st.size === w.size && Math.abs(st.mtimeMs - w.mtimeMs) <= 2) return;
    w.size = st.size; w.mtimeMs = st.mtimeMs;
    cancelSync(id);
    await syncAny(id).catch((e) => log(`[PC 폴더] 파일을 맞추지 못했습니다(${id}): ${e.message}`));
  }

  // 열려 있는 문서의 PC 파일이 밖에서 바뀌었는지 4초마다 본다(목록을 다시 읽지 않아도 편집기에 반영되게)
  const watcher = setInterval(() => {
    for (const id of service.hub?.rooms?.keys?.() || []) {
      const w = watch.get(id);
      if (!w || timers.has(id)) continue;
      let st = null;
      try { st = fs.statSync(w.abs); } catch { continue; }
      if (st.size !== w.size || Math.abs(st.mtimeMs - w.mtimeMs) > 2) { w.size = st.size; w.mtimeMs = st.mtimeMs; queueSync(id, 0); }
    }
  }, WATCH_MS);
  watcher.unref?.();

  // 커밋할 때마다(실시간 편집은 1~3초마다) 곧바로 쓰지 않고 잠깐 모았다가 쓴다
  store.afterCommit = (id, meta) => { if (meta?.local && linkOf(meta.local.link)) queueSync(id, writeDelay); };
  /** office 저장소가 meta 를 저장할 때마다(office.js 가 store.afterSave 에 잇는다 — 2026-12-02): 판이 PC 파일에 쓴 판과 다르면 잠깐 모았다가 쓴다 */
  function officeSaved(meta) {
    if (meta?.local && isOffice(meta.id) && linkOf(meta.local.link) && meta.version !== meta.local.version) queueSync(meta.id, writeDelay);
  }

  /** 예약된 파일 맞춤을 지금 모두 마친다(서버를 끄기 전) */
  async function flush() {
    const ids = [...timers.keys()];
    for (const id of ids) cancelSync(id);
    await Promise.allSettled(ids.map((id) => syncAny(id)));
    // 잠겨 있어 다시 예약된 것은 기다리지 않는다(다음에 켤 때 마저 쓴다) — 끄는 동안 되풀이하지 않게 그 예약만 지운다
    for (const id of ids) cancelSync(id);
  }

  // ───────── 문서 목록에 싣는 것 ─────────
  function pseudoMeta(id, link, f) {
    const dir = relDir(f.rel);
    return {
      id, title: stem(baseOf(f.rel)), fileName: baseOf(f.rel), createdAt: new Date(f.birthMs || f.mtimeMs).toISOString(), createdBy: link.owner, updatedAt: new Date(f.mtimeMs).toISOString(),
      version: 0, versions: [], milestones: [], proposals: [], requests: [], attachments: [], locks: {}, activity: [], changeRequests: [], memoThreads: {},
      seq: { proposal: 0, request: 0, attachment: 0, cr: 0 }, breakView: 1, memoRefs: 1, cellBreaks: 1,
      space: 'private', spaceOwner: link.owner, folderId: dir ? folderIdOf(link.id, dir) : link.folderId,
      local: { link: link.id, rel: f.rel, size: f.size, mtimeMs: f.mtimeMs, state: 'file' },
    };
  }
  /** 아직 등록하지 않은 PC 파일을 문서 꼴로(목록용 — 저장소에는 없다) */
  function pseudoMetas() {
    const out = [];
    for (const [id, p] of index.pseudo) { const link = linkOf(p.link); if (link) out.push(pseudoMeta(id, link, p.f)); }
    return out;
  }
  const isPseudo = (id) => index.pseudo.has(String(id ?? ''));
  /** 아직 등록하지 않은 office 파일을 office 문서 꼴로(server/office.js 의 목록·view 가 읽는 칸 — 저장소에는 없다, 2026-12-02) */
  function officePseudoMeta(id, link, p) {
    const f = p.f; const dir = relDir(f.rel);
    return {
      id, kind: p.kind, name: baseOf(f.rel), title: stem(baseOf(f.rel)), version: 0, summary: '',
      createdAt: new Date(f.birthMs || f.mtimeMs).toISOString(), updatedAt: new Date(f.mtimeMs).toISOString(), by: link.owner, createdBy: link.owner,
      proposals: [], requests: [], memos: [], attachments: [],
      space: 'private', spaceOwner: link.owner, folderId: dir ? folderIdOf(link.id, dir) : link.folderId,
      local: { link: link.id, rel: f.rel, size: f.size, mtimeMs: f.mtimeMs, state: 'file' },
    };
  }
  function officePseudoMetas() {
    const out = [];
    for (const [id, p] of index.officePseudo) { const link = linkOf(p.link); if (link) out.push(officePseudoMeta(id, link, p)); }
    return out;
  }
  const isOfficePseudo = (id) => index.officePseudo.has(String(id ?? ''));
  /** 등록된 PC 폴더 문서가 목록에 보이는가: 연결이 살아 있고 파일이 제자리에 있을 때 */
  const visible = (meta) => !meta?.local || index.present.has(meta.id);
  const linked = (meta) => !!(meta?.local && linkOf(meta.local.link));

  /** 문서 요약에 싣는 표시 { state, path?(주인·관리자만), syncedAt }. state: file(아직 열지 않은 파일)·ok·saving(쓸 것 있음)·locked·unreadable */
  function docView(meta, user) {
    const l = meta.local; const link = linkOf(l.link);
    const mine = !!user && !!link && (user.role === 'admin' || user.name === link.owner);
    const st = l.state === 'file' ? 'file' : l.unwritten && meta.version === l.version ? 'unwritten' : (l.state || 'ok') === 'ok' && meta.version !== l.version ? 'saving' : l.state || 'ok';
    return { state: link ? st : 'unlinked', ...(l.link === FILES ? { single: true } : {}), ...(mine ? { path: absOf(link, l.rel) } : {}), syncedAt: l.syncedAt || null };
  }

  // ───────── 처음 열 때 등록 ─────────
  const ensuring = new Map();
  /** 아직 등록하지 않은 PC 파일의 id 로 문서를 부르면 그때 등록한다(REST·MCP 접근 문에서 부른다). 볼 수 없는 사람이 부르면 아무것도 하지 않는다 */
  async function ensure(id, user) {
    id = String(id ?? '');
    if (watch.has(id)) { await fresh(id); return null; }
    if (!PSEUDO_RE.test(id) || store.has(id)) return null;
    let p = index.pseudo.get(id);
    if (!p) { await scan({ force: true }); p = index.pseudo.get(id); }
    const link = p ? linkOf(p.link) : null;
    if (!link) return null;
    if (user && !service.canRead(user, pseudoMeta(id, link, p.f))) return null;
    if (!ensuring.has(id)) ensuring.set(id, register(id, link, p.f.rel).finally(() => ensuring.delete(id)));
    return ensuring.get(id);
  }
  /**
   * [hwpx-cowork] 2026-12-23 이 PC 파일의 문서가 이미 있는데 문서 정보(meta.json)를 못 읽어 목록에서 빠진 것이면(server/store.js) 새 문서를 만들지 않고 알린다 —
   * 만들면 이력·메모가 든 원래 문서가 숨고, 정보를 되살려도 같은 파일에 문서가 둘이 된다. tried = 이 자리의 id 로 이미 있는 문서들
   */
  function refuseTwin(name, bytes, tried = []) {
    const twin = store.unreadableTwin(bytes, tried);
    if (twin) throw fail('LOCAL_BROKEN', `이 파일의 문서를 열 수 없습니다: ${name} — 문서 정보(meta.json)가 깨졌거나 잠겨 있습니다(문서 ${twin}). PC 파일과 저장된 문서는 그대로 있습니다`, 409);
  }
  async function register(id, link, rel, tried = []) {
    const abs = absOf(link, rel);
    let bytes; let st;
    try { bytes = fs.readFileSync(abs); st = fs.statSync(abs); } catch (e) { throw fail('LOCAL_READ', `PC 파일을 읽지 못했습니다: ${baseOf(rel)} (${e.code || e.message})`, e.code === 'ENOENT' ? 404 : 409); }
    let doc;
    try { doc = await HwpxDoc.load(bytes); } catch (e) { throw fail('BAD_FILE', `HWPX 를 읽지 못했습니다: ${baseOf(rel)} — ${e.message}`); }
    if (!doc.sections.length) throw fail('BAD_FILE', `구역(section)이 없는 파일입니다: ${baseOf(rel)}`);
    if (store.has(id)) return store.readMeta(id);
    refuseTwin(baseOf(rel), bytes, tried);
    const dir = relDir(rel);
    const meta = store.create({
      id, fileName: baseOf(rel), title: stem(baseOf(rel)), bytes, by: link.owner, settings: service._normSettings(null), note: 'PC 파일',
      location: { space: 'private', spaceOwner: link.owner, folderId: dir ? folderIdOf(link.id, dir) : link.folderId },
      extra: { local: { link: link.id, rel, size: st.size, mtimeMs: st.mtimeMs, hash: sha(bytes), version: 1, state: 'ok', syncedAt: nowIso() } },
    });
    store.cache.set(meta.id, { version: 1, doc });
    adopted(meta);
    return meta;
  }
  /**
   * 아직 등록하지 않은 office 파일의 id 로 문서를 부르면 그때 office 저장소에 등록한다(2026-12-02 — server/office.js 의 문서 접근 문 _meta 가 부른다).
   * 등록된 PC 폴더 office 문서면 PC 파일이 밖에서 바뀌었는지 먼저 본다(ensure 와 같은 뜻). 볼 수 없는 사람이 부르면 아무것도 하지 않는다
   */
  async function ensureOffice(id, user) {
    id = String(id ?? '');
    if (!OFFICE_RE.test(id)) return null;
    if (watch.has(id)) { await fresh(id); return null; }
    const ostore = officeStore();
    if (!ostore || ostore.has(id) || !data().links.length) return null;
    let p = index.officePseudo.get(id);
    if (!p) { await scan(); p = index.officePseudo.get(id); }
    const link = p ? linkOf(p.link) : null;
    if (!link) return null;
    if (user && !service.library.docPerms(user, officePseudoMeta(id, link, p)).includes('read')) return null;
    if (!ensuring.has(id)) ensuring.set(id, registerOffice(id, link, p.rel).finally(() => ensuring.delete(id)));
    return ensuring.get(id);
  }
  async function registerOffice(id, link, rel) {
    const ostore = officeStore();
    if (!ostore) return null;
    const abs = absOf(link, rel);
    let bytes; let st;
    try { bytes = fs.readFileSync(abs); st = fs.statSync(abs); } catch (e) { throw fail('LOCAL_READ', `PC 파일을 읽지 못했습니다: ${baseOf(rel)} (${e.code || e.message})`, e.code === 'ENOENT' ? 404 : 409); }
    if (ostore.has(id)) return null;
    const dir = relDir(rel);
    const local = { link: link.id, rel, size: st.size, mtimeMs: st.mtimeMs, hash: sha(bytes), version: 1, state: 'ok', syncedAt: nowIso() };
    // GenOffice 가 못 여는 파일이면 office 저장소가 OPEN(422)으로 거절한다 — 파일은 그대로 두고 목록에도 그대로(다음에 다시 열어 본다)
    const meta = await ostore.create({
      id, name: baseOf(rel), title: stem(baseOf(rel)), bytes, by: link.owner,
      extra: { space: 'private', spaceOwner: link.owner, folderId: dir ? folderIdOf(link.id, dir) : link.folderId, createdBy: link.owner, requests: [], nextRid: 1, local },
    });
    adopted(meta);
    return meta;
  }

  // ───────── PC 에서 연 파일 하나(2026-12-22) ─────────
  let openChain = Promise.resolve();
  /**
   * 파일 하나를 연다 { path } → { id, title, fileName, kind, converted? }. 고치면 그 파일에 저장한다(HWP 는 처음 고칠 때 옆에 새 HWPX 로).
   * 이미 연 파일이면 같은 문서, 연결한 폴더 안의 파일이면 그 폴더의 문서다. 읽기 전용·이 앱의 폴더 안 파일은 거절한다 — 화면이 사본으로 연다.
   */
  function openFile(user, body) {
    const run = openChain.then(() => openOne(user, body || {}));   // 같은 파일을 잇달아 열어도 문서가 둘 생기지 않게 차례로
    openChain = run.catch(() => {});
    return run;
  }
  async function openOne(user, { path: raw }) {
    assertOwner(user);
    const text = String(raw ?? '').trim();
    if (!text || !path.isAbsolute(text)) throw fail('BAD_PATH', '파일의 전체 경로를 넣어 주세요');
    let abs = path.resolve(text); let st;
    try {
      if (fs.lstatSync(abs).isSymbolicLink()) abs = fs.realpathSync(abs);   // 바꿔 끼우기가 링크 자체를 파일로 바꾸지 않게
      st = fs.statSync(abs);
    } catch (e) { throw fail('LOCAL_READ', `PC 파일을 읽지 못했습니다: ${path.basename(abs)} (${e.code || e.message})`, e.code === 'ENOENT' ? 404 : 409); }
    const kind = HWPX_RE.test(abs) ? 'hwpx' : HWP_RE.test(abs) ? 'hwp' : officeStore() ? officeKindOf(abs) : null;
    if (!kind || !st.isFile()) throw fail('KIND', `여기서 여는 종류의 파일이 아닙니다: ${path.basename(abs)}`);
    const hangul = kind === 'hwpx' || kind === 'hwp';
    if (!st.size) throw fail('BAD_FILE', `빈 파일입니다: ${path.basename(abs)}`);
    if (st.size > (hangul ? MAX_HWPX : MAX_OFFICE)) throw fail('TOO_LARGE', `파일이 너무 큽니다: ${path.basename(abs)}`, 413);
    if (OWN.some((own) => inside(abs, own))) throw fail('LOCAL_OWN', '이 앱의 프로그램·데이터 폴더 안의 파일입니다', 409);
    if (kind !== 'hwp') { try { fs.accessSync(abs, fs.constants.W_OK); } catch { throw fail('LOCAL_READONLY', `읽기 전용 파일입니다: ${path.basename(abs)}`, 409); } }

    // 1) 연결한 폴더 안의 파일 = 그 폴더의 문서(훑지 않는 자리 — 숨김 폴더 등 — 는 아래로)
    const link = kind === 'hwp' ? null : data().links.find((l) => inside(abs, l.path));
    if (link) {
      const rel = relIn(link.path, abs);
      await scan({ force: true });
      const hit = [...(hangul ? index.pseudo : index.officePseudo)].find(([, p]) => p.link === link.id && relKey(link.id, p.rel) === relKey(link.id, rel))?.[0]
        || (await localMetas(hangul)).find((m) => m.local.link === link.id && relKey(link.id, m.local.rel) === relKey(link.id, rel))?.id;
      if (hit) { await (hangul ? ensure : ensureOffice)(hit, user); return openedView(hit); }
    }
    // 2) 이미 연 파일 = 같은 문서(그사이 밖에서 바뀌었으면 먼저 다시 읽는다)
    const metas = await localMetas(hangul);
    if (kind !== 'hwp') {
      const known = metas.find((m) => sameFile(m, abs) && !m.local.unwritten && (hangul || m.kind === kind));
      if (known) return reopen(known, abs);
    }
    // 3) 처음 여는 파일 — 받은 파일이라 올리기와 같은 검사를 거친다(종류·내용 꼴·묶음 한도)
    let bytes;
    try { bytes = await fs.promises.readFile(abs); st = fs.statSync(abs); } catch (e) { throw fail('LOCAL_READ', `PC 파일을 읽지 못했습니다: ${path.basename(abs)} (${e.code || e.message})`, 409); }
    const real = (await service._guardUpload(path.basename(abs), bytes, { names: false }))?.name || path.basename(abs);
    if (!hangul) {
      if (officeKindOf(real) !== kind) throw fail('KIND', `이름과 내용의 종류가 다른 파일입니다: ${path.basename(abs)}`);
      const rel = relOfFile(abs); const ostore = officeStore();
      let id; for (let salt = 0; ; salt++) { id = officeIdOf(FILES, rel, salt); if (!ostore.has(id)) break; }
      await registerOffice(id, { ...linkOf(FILES), owner: user.name }, rel);
      return openedView(id);
    }
    if (kind === 'hwpx' && HWPX_RE.test(real)) {
      const rel = relOfFile(abs); const tried = [];
      let id; for (let salt = 0; ; salt++) { id = docIdOf(FILES, rel, salt); if (!store.has(id)) break; tried.push(id); }
      await register(id, { ...linkOf(FILES), owner: user.name }, rel, tried);
      return openedView(id);
    }
    // 4) HWP(또는 이름만 .hwpx 인 HWP): HWPX 로 바꿔 열고, 처음 고칠 때 옆에 새 파일로 쓴다
    if (!/\.hwpx?$/i.test(real)) throw fail('KIND', `한/글 문서가 아닙니다: ${path.basename(abs)}`);
    const from = relOfFile(abs); const fromHash = sha(bytes);
    const had = metas.find((m) => m.local.from && samePath(m.local.from, from) && m.local.fromHash === fromHash);
    if (had) return reopen(had, null);
    if (HWP_RE.test(real)) { try { bytes = await hwpToHwpxIsolated(bytes); } catch (e) { throw fail('BAD_FILE', e.message, e.code === 'NOT_READY' ? 503 : 400); } }
    let doc;
    try { doc = await HwpxDoc.load(bytes); } catch (e) { throw fail('BAD_FILE', `문서를 읽지 못했습니다: ${path.basename(abs)} — ${e.message}`); }
    if (!doc.sections.length) throw fail('BAD_FILE', `구역(section)이 없는 파일입니다: ${path.basename(abs)}`);
    const rel = `${from.slice(0, from.lastIndexOf('/') + 1)}${stem(path.basename(abs)).replace(HWP_RE, '')}.hwpx`;
    const tried = [];
    let id; for (let salt = 0; ; salt++) { id = docIdOf(FILES, `${from}\n${fromHash}`, salt); if (!store.has(id)) break; tried.push(id); }
    refuseTwin(path.basename(abs), bytes, tried);
    const meta = store.create({
      id, fileName: baseOf(rel), title: stem(baseOf(rel)), bytes, by: user.name, settings: service._normSettings(null), note: 'PC 파일(HWP 에서 바꿈)',
      location: { space: 'private', spaceOwner: user.name },
      extra: { local: { link: FILES, rel, size: 0, mtimeMs: 0, hash: null, version: 1, state: 'ok', unwritten: true, from, fromHash } },
    });
    store.cache.set(meta.id, { version: 1, doc });
    index.present.add(meta.id); stale = true;
    return openedView(meta.id);
  }
  const localMetas = async (hangul) => (hangul ? store.list() : await officeStore().list()).filter((m) => m.local);
  /** 그 문서의 PC 파일이 이 파일인가 — 끊은 폴더 연결의 문서도 본다(연결 id 는 폴더 경로에서 정해지므로 위 폴더마다 견준다) */
  function sameFile(m, abs) {
    if (m.local.link === FILES) return samePath(m.local.rel, relOfFile(abs));
    if (linkOf(m.local.link)) return false;
    for (let dir = path.dirname(abs); ; dir = path.dirname(dir)) {
      if (linkIdOf(dir) === m.local.link) return samePath(path.join(dir, ...m.local.rel.split('/')), abs);
      if (path.dirname(dir) === dir) return false;
    }
  }
  /** 전에 연 문서를 다시 연다. 끊은 폴더의 문서였으면 'PC 에서 연 파일'로 바꿔 잇는다(그 비친 폴더가 없어졌으므로 개인 문서함 맨 위로) */
  async function reopen(m, abs) {
    if (abs && m.local.link !== FILES) {
      const move = (meta) => { meta.local = { ...meta.local, link: FILES, rel: relOfFile(abs) }; meta.space = 'private'; meta.folderId = null; };
      if (isOffice(m.id)) await officeStore().withDoc(m.id, async (meta, io) => { move(meta); await io.save({ quiet: true }); });
      else await store.withDoc(m.id, async () => { const meta = store.readMeta(m.id); move(meta); store.saveMetaQuiet(meta); });
    }
    index.present.add(m.id); stale = true;
    cancelSync(m.id);
    await syncAny(m.id);
    return openedView(m.id);
  }
  async function openedView(id) {
    const m = isOffice(id) ? await officeStore().get(id) : store.readMeta(id);
    if (!m) throw fail('NO_DOC', '문서를 열지 못했습니다', 404);
    return { id: m.id, title: m.title, fileName: m.fileName || m.name, kind: m.kind || 'hwpx', ...(m.local?.unwritten ? { converted: true } : {}) };
  }

  /** 방금 등록·연결한 문서를 훑기 결과에 넣는다(다음 훑기 전에도 목록에 보이게) */
  function adopted(meta) {
    const link = linkOf(meta.local.link);
    for (const [pid, p] of index.pseudo) if (p.link === meta.local.link && relKey(p.link, p.rel) === relKey(p.link, meta.local.rel)) index.pseudo.delete(pid);
    for (const [pid, p] of index.officePseudo) if (p.link === meta.local.link && relKey(p.link, p.rel) === relKey(p.link, meta.local.rel)) index.officePseudo.delete(pid);
    index.present.add(meta.id);
    if (link) watch.set(meta.id, { abs: absOf(link, meta.local.rel), size: meta.local.size, mtimeMs: meta.local.mtimeMs });
    stale = true;
  }
  function forget(id) {
    index.present.delete(id); watch.delete(id);
    cancelSync(id);
    stale = true;
  }

  // ───────── 문서·폴더 동작(서비스·문서함이 부른다) ─────────
  /**
   * PC 폴더 안에 새 파일을 만든다 → store.create 에 넘길 { id, fileName, title, local }. 같은 이름이 있으면 '이름 (2)'.
   * 2026-12-02: office 파일 이름(.docx·.pptx·.xlsx·.pdf·.md·.html …)이면 그 확장자 그대로, id 는 office 저장소 꼴(o…)
   */
  function createFile(folder, fileName, bytes, version = 1) {
    const link = linkOf(folder.local.link);
    if (!link) throw gone();
    const office = !!officeKindOf(fileName);
    const ext = office ? path.extname(String(fileName)).toLowerCase() : '.hwpx';
    const dirAbs = absOf(link, folder.local.rel);
    let name; let abs;
    try {
      fs.mkdirSync(dirAbs, { recursive: true });
      name = uniqueName(dirAbs, safeName(stem(fileName), '문서'), ext);
      abs = path.join(dirAbs, name);
      writeLocal(abs, bytes);
    } catch (e) {
      if (e instanceof ServiceError) throw e;
      throw fail('LOCAL_WRITE', `PC 폴더에 파일을 만들지 못했습니다: ${e.code || e.message}`, 409);
    }
    const st = fs.statSync(abs);
    const rel = folder.local.rel ? `${folder.local.rel}/${name}` : name;
    let id;
    const ostore = office ? officeStore() : null;
    if (office) for (let salt = 0; ; salt++) { id = officeIdOf(link.id, rel, salt); if (!ostore?.has(id) && !index.officePseudo.has(id)) break; }
    else for (let salt = 0; ; salt++) { id = docIdOf(link.id, rel, salt); if (!store.has(id)) break; }
    return { id, fileName: name, title: stem(name), local: { link: link.id, rel, size: st.size, mtimeMs: st.mtimeMs, hash: sha(bytes), version, state: 'ok', syncedAt: nowIso() } };
  }
  /** 방금 만든 PC 파일을 되돌린다(문서 등록이 실패했을 때 — 이 앱이 막 쓴 파일이라 휴지통을 거치지 않는다, 2026-12-02) */
  function dropFile(made) {
    const link = linkOf(made?.local?.link);
    if (!link) return;
    try { removeFile(absOf(link, made.local.rel)); } catch (e) { log(`[PC 폴더] 만들다 만 파일을 지우지 못했습니다: ${e.message}`); }
    stale = true;
  }

  /** 문서함의 문서를 PC 폴더로 옮긴다: 지금 기록을 그 폴더의 새 파일로 쓰고 연결한다(meta 를 고친다 — 부르는 쪽이 저장). ext = 파일 확장자(office 문서 — 2026-12-02) */
  function attach(meta, folder, bytes, ext = '.hwpx') {
    const made = createFile(folder, `${meta.title || '문서'}${ext}`, bytes, meta.version);
    meta.local = made.local;
    if (isOffice(meta.id)) meta.name = made.fileName; else meta.fileName = made.fileName;
    adopted(meta);
  }

  /** 문서 이름 바꾸기 = PC 파일 이름 바꾸기 → 실제로 쓰인 제목(파일 이름에 못 쓰는 글자는 _). meta.local·fileName 을 고친다 */
  function renameFile(meta, title) {
    const link = linkOf(meta.local.link);
    if (!link) throw gone();
    const base = safeName(title, null);
    if (!base) throw fail('BAD_TITLE', '파일 이름으로 쓸 수 없는 이름입니다');
    // office 문서는 지금 파일의 확장자 그대로(2026-12-02)
    const name = `${base}${isOffice(meta.id) ? path.extname(meta.local.rel) : '.hwpx'}`;
    const rel = `${meta.local.rel.slice(0, meta.local.rel.lastIndexOf('/') + 1)}${name}`;
    if (rel === meta.local.rel) return base;
    const from = absOf(link, meta.local.rel); const to = absOf(link, rel);
    if (renameTaken(from, to, keyOf(rel) === keyOf(meta.local.rel), platform)) throw fail('NAME_TAKEN', `같은 이름의 파일이 이미 있습니다: ${name}`, 409);
    if (fs.existsSync(from)) {
      try { moveFile(from, to); } catch (e) { if (BUSY.has(e.code)) throw busy('파일 이름을 바꾸지 못했습니다'); throw fail('LOCAL_WRITE', `파일 이름을 바꾸지 못했습니다: ${e.code || e.message}`, 409); }
      const st = fs.statSync(to);
      meta.local.size = st.size; meta.local.mtimeMs = st.mtimeMs;
    }
    meta.local.rel = rel;
    if (isOffice(meta.id)) meta.name = name; else meta.fileName = name;
    watch.set(meta.id, { abs: to, size: meta.local.size, mtimeMs: meta.local.mtimeMs });
    stale = true;
    return base;
  }

  /** PC 폴더 문서를 다른 PC 폴더(같은·다른 연결)로 옮긴다 = 파일 옮기기. meta.local·fileName 을 고친다(자리는 부르는 쪽이) */
  function moveDocFile(meta, folder) {
    const from = linkOf(meta.local.link); const link = linkOf(folder.local.link);
    if (!from || !link) throw gone();
    const dirAbs = absOf(link, folder.local.rel);
    const src = absOf(from, meta.local.rel);
    let name = baseOf(meta.local.rel);
    try {
      fs.mkdirSync(dirAbs, { recursive: true });
      if (fs.existsSync(path.join(dirAbs, name))) name = uniqueName(dirAbs, stem(name), isOffice(meta.id) ? path.extname(name) : '.hwpx');
      if (fs.existsSync(src)) moveFile(src, path.join(dirAbs, name));
    } catch (e) {
      if (e instanceof ServiceError) throw e;
      if (BUSY.has(e.code)) throw busy('파일을 옮기지 못했습니다');
      throw fail('LOCAL_WRITE', `파일을 옮기지 못했습니다: ${e.code || e.message}`, 409);
    }
    const rel = folder.local.rel ? `${folder.local.rel}/${name}` : name;
    const to = path.join(dirAbs, name);
    let st = null; try { st = fs.statSync(to); } catch { st = null; }
    meta.local = { ...meta.local, link: link.id, rel, ...(st ? { size: st.size, mtimeMs: st.mtimeMs } : {}) };
    if (isOffice(meta.id)) meta.name = name; else meta.fileName = name;
    watch.set(meta.id, { abs: to, size: meta.local.size, mtimeMs: meta.local.mtimeMs });
    stale = true;
  }

  /** 문서를 지울 때 PC 파일도 지운다(휴지통·local-trash 로 — 완전히 지우지 않는다) */
  function trashDocFile(meta) {
    const link = linkOf(meta.local.link);
    // PC 에서 연 파일은 문서함에서만 뺀다 — 원본은 사용자의 자리(다운로드·바탕 화면)에 그대로 둔다
    if (link && link.id !== FILES && !meta.local.unwritten) trash(absOf(link, meta.local.rel));
    forget(meta.id);
  }
  /** 아직 등록하지 않은 PC 파일 지우기(문서 '삭제' 권한 — 폴더 권한을 따른다) */
  function removePseudo(id, user) {
    const key = String(id);
    const office = !index.pseudo.has(key) && index.officePseudo.has(key);   // office 파일(2026-12-02)
    const p = office ? index.officePseudo.get(key) : index.pseudo.get(key); const link = p ? linkOf(p.link) : null;
    if (!link) throw fail('NO_DOC', `문서가 없습니다: ${key.slice(0, 64)}`, 404);
    if (!service.docPerms(user, office ? officePseudoMeta(key, link, p) : pseudoMeta(id, link, p.f)).includes('delete')) throw fail('FORBIDDEN', '이 문서를 지울 권한이 없습니다(폴더의 삭제 권한)', 403);
    trash(absOf(link, p.rel));
    index.pseudo.delete(key); index.officePseudo.delete(key); stale = true;
    return true;
  }

  const folderHooks = {
    /** 문서함에서 PC 폴더 안에 폴더를 만들 때: PC 에 실제 폴더를 만든다 → { id, local } */
    createFolder(parent, name) {
      const link = linkOf(parent.local.link);
      if (!link) throw gone();
      const dirName = safeName(name, null);
      if (!dirName) throw fail('BAD_NAME', '폴더 이름으로 쓸 수 없는 이름입니다');
      const rel = parent.local.rel ? `${parent.local.rel}/${dirName}` : dirName;
      const abs = absOf(link, rel);
      if (fs.existsSync(abs)) throw fail('NAME_TAKEN', `같은 이름의 폴더가 이미 있습니다: ${dirName}`, 409);
      try { fs.mkdirSync(abs, { recursive: true }); } catch (e) { throw fail('LOCAL_WRITE', `PC 에 폴더를 만들지 못했습니다: ${e.code || e.message}`, 409); }
      stale = true;
      return { id: folderIdOf(link.id, rel), local: { link: link.id, rel } };
    },
    /** 연결한 폴더의 이름표 바꾸기(PC 폴더 이름은 그대로) */
    renameLink(folder, name) {
      const link = linkOf(folder.local.link);
      if (link) { link.name = name; save(); }
    },
    /** PC 폴더 이름 바꾸기·옮기기(같은 연결 안): 실제 폴더를 옮기고, 그 아래 비친 폴더(권한 포함)와 문서를 새 길로 잇는다 → 새 폴더 항목 */
    moveFolder(folder, name, parent) {
      const link = linkOf(folder.local.link);
      if (!link || !parent?.local) throw gone();
      const dirName = safeName(name, null);
      if (!dirName) throw fail('BAD_NAME', '폴더 이름으로 쓸 수 없는 이름입니다');
      const from = folder.local.rel;
      const to = parent.local.rel ? `${parent.local.rel}/${dirName}` : dirName;
      if (to === from) return folder;
      if (relKey(link.id, to).startsWith(`${relKey(link.id, from)}/`)) throw fail('BAD_MOVE', '폴더를 자기 안으로 옮길 수 없습니다');
      const src = absOf(link, from); const dst = absOf(link, to);
      if (renameTaken(src, dst, keyOf(to) === keyOf(from), platform)) throw fail('NAME_TAKEN', `같은 이름의 폴더가 이미 있습니다: ${dirName}`, 409);
      try { renameOver(src, dst); } catch (e) {
        if (BUSY.has(e.code)) throw busy('폴더를 옮기지 못했습니다(안의 파일이 열려 있습니다)');
        throw fail('LOCAL_WRITE', `폴더를 옮기지 못했습니다: ${e.code || e.message}`, 409);
      }
      // 그 폴더와 아래 비친 폴더: 새 길·새 id 로(권한은 그대로 가져간다)
      const lib = service.library;
      const under = lib.data.folders.filter((f) => f.local?.link === link.id && (f.local.rel === from || relKey(link.id, f.local.rel).startsWith(`${relKey(link.id, from)}/`)));
      for (const f of under) {
        const rel = `${to}${f.local.rel.slice(from.length)}`;
        f.id = folderIdOf(link.id, rel); f.local = { link: link.id, rel };
        f.name = folderLabel(baseOf(rel));
        f.parentId = relDir(rel) ? folderIdOf(link.id, relDir(rel)) : link.folderId;
        f.updatedAt = nowIso();
      }
      lib._save();
      hints.push({ link: link.id, from, to });
      stale = true;
      return lib.folder(folderIdOf(link.id, to)) || folder;
    },
    /**
     * 빈 PC 폴더 지우기(HWPX 가 아닌 파일이 남아 있으면 지우지 않는다).
     * recursive(2026-12-18 — 문서함에서 '안까지 지우기'를 한 번 더 확인한 뒤): 남은 파일이 있으면 폴더째 휴지통으로(지우지 않고 옮긴다)
     */
    removeFolder(folder, { recursive = false } = {}) {
      const link = linkOf(folder.local.link);
      if (!link) return;
      const abs = absOf(link, folder.local.rel);
      try { fs.rmdirSync(abs); } catch (e) {
        if (e.code === 'ENOENT') return;
        if ((e.code === 'ENOTEMPTY' || e.code === 'EEXIST') && recursive) {
          try { trashTree(abs); } catch (e2) {
            if (e2 instanceof ServiceError) throw e2;
            if (BUSY.has(e2.code)) throw busy('PC 폴더를 지우지 못했습니다(안의 파일이 열려 있습니다)');
            throw fail('LOCAL_WRITE', `PC 폴더를 지우지 못했습니다: ${e2.code || e2.message}`, 409);
          }
          stale = true;
          return;
        }
        if (e.code === 'ENOTEMPTY' || e.code === 'EEXIST') throw fail('NOT_EMPTY', 'PC 폴더에 파일이 남아 있습니다(HWPX 가 아닌 파일 포함) — 탐색기에서 비운 뒤 지우세요', 409);
        throw fail('LOCAL_WRITE', `PC 폴더를 지우지 못했습니다: ${e.code || e.message}`, 409);
      }
      stale = true;
    },
  };
  service.library.localHooks = folderHooks;

  // ───────── 연결 ─────────
  function normDir(raw) {
    const text = String(raw ?? '').trim().replace(/^"(.*)"$/, '$1');
    if (!text || !path.isAbsolute(text)) throw fail('BAD_PATH', '폴더의 전체 경로를 넣어 주세요(예: C:\\Users\\이름\\Documents\\보고서)');
    const p = path.resolve(text);
    if (!isDir(p)) throw fail('BAD_PATH', `폴더가 없습니다: ${p}`, 404);
    if (path.parse(p).root === p) throw fail('BAD_PATH', '드라이브 전체는 연결하지 않습니다 — 그 안의 폴더를 고르세요');
    // 이 앱의 프로그램·데이터 폴더 자체(와 그 안)는 연결하지 않는다. 그것을 품은 폴더(예: 앱을 풀어 둔 '문서' 폴더)는 연결하되 훑을 때 그 폴더만 건너뛴다(ownFolder)
    if (OWN.some((own) => inside(p, own))) throw fail('BAD_PATH', '이 앱의 프로그램·데이터 폴더는 연결하지 않습니다');
    return p;
  }
  /** PC 폴더를 주인의 개인 문서함에 연결한다 { path, name? } → 연결 */
  function link(user, { path: raw, name } = {}) {
    assertOwner(user);
    const p = normDir(raw);
    const st = data();
    const id = linkIdOf(p);
    if (st.links.some((l) => l.id === id || samePath(l.path, p))) throw fail('LINKED', '이미 연결한 폴더입니다', 409);
    for (const l of st.links) if (inside(p, l.path) || inside(l.path, p)) throw fail('LINK_OVERLAP', `이미 연결한 폴더와 겹칩니다: ${l.path}`, 409);
    if (st.links.length >= MAX_LINKS) throw fail('TOO_MANY', `PC 폴더는 ${MAX_LINKS}개까지 연결합니다`);
    // 개인 문서함 맨 위에서 이름이 겹치지 않게
    const tops = new Set(service.library.data.folders.filter((f) => f.space === 'private' && f.owner === user.name && !f.parentId).map((f) => f.name));
    const base = folderLabel(name || path.basename(p) || p);
    let label = base;
    for (let i = 2; tops.has(label); i++) label = `${base} (${i})`;
    const entry = { id, path: p, name: label, owner: user.name, folderId: folderIdOf(id, ''), addedAt: nowIso() };
    st.links.push(entry);
    save();
    stale = true;
    return entry;
  }
  /** 연결 끊기: 문서함에서 비친 폴더를 뺀다. PC 의 파일과 앱의 문서 기록은 그대로 둔다(같은 폴더를 다시 연결하면 이어진다) */
  function unlink(user, id) {
    assertOwner(user);
    const st = data();
    const entry = st.links.find((l) => l.id === id);
    if (!entry) throw fail('NO_LINK', '연결한 폴더가 아닙니다', 404);
    st.links = st.links.filter((l) => l !== entry);
    save();
    service.library.dropFolders(service.library.data.folders.filter((f) => f.local?.link === id).map((f) => f.id));
    stale = true;
    return true;
  }
  /** 문서함 화면에 싣는 것: canLink(관리자가 이 PC 에서 연 화면), 연결 목록(주인·관리자만 경로까지), 검토 서버 목록 */
  function view(user, { sameMachine = false } = {}) {
    const admin = user?.role === 'admin';
    return {
      enabled: true, canLink: admin && sameMachine,
      links: data().links.filter((l) => admin || l.owner === user?.name).map((l) => ({ id: l.id, folderId: l.folderId, name: l.name, path: l.path, owner: l.owner, ok: index.linkOk.get(l.id) !== false, truncated: index.truncated.has(l.id) })),
      remotes: admin ? remotesView() : [],
      // 지난 결과로 답하고 뒤에서 다시 훑는 중(2026-12-03) — 화면이 잠시 뒤 한 번 더 읽어 새 결과를 받는다(web app.js load)
      refreshing: !!refreshing || !!index.fromCache,
    };
  }

  /** 이 PC 의 폴더 고르기 창(Windows: 폴더 찾아보기, macOS: choose folder, Linux: zenity) → 경로 | null(취소) */
  function pick({ dryRun = false } = {}) {
    return new Promise((resolve, reject) => {
      const done = (error, stdout) => {
        const out = String(stdout || '').replace(/^\uFEFF/, '').trim();
        if (out) return resolve(out.split(/\r?\n/).pop().trim());
        if (error && error.code !== 1 && !error.killed) return reject(fail('PICK_UNAVAILABLE', '폴더 고르기 창을 열지 못했습니다 — 경로를 직접 넣어 주세요', 501));
        return resolve(null);
      };
      const options = { windowsHide: true, timeout: 10 * 60 * 1000, encoding: 'utf8', env: { ...process.env, HWPX_PICK_DRYRUN: dryRun ? '1' : '' } };
      if (platform === 'win32') {
        const script = [
          '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
          'Add-Type -AssemblyName System.Windows.Forms',
          '$owner = New-Object System.Windows.Forms.Form',
          "$owner.TopMost = $true; $owner.ShowInTaskbar = $false; $owner.Opacity = 0; $owner.StartPosition = 'CenterScreen'; $owner.Width = 1; $owner.Height = 1",
          '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
          "$dialog.Description = 'hwpx-cowork 에 연결할 폴더를 고르세요 (그 폴더의 HWPX 를 열어 고치면 그 파일에 저장됩니다)'",
          '$dialog.ShowNewFolderButton = $true',
          "if ($env:HWPX_PICK_DRYRUN -eq '1') { Write-Output 'DRYRUN'; exit 0 }",
          '$owner.Show(); $owner.Activate()',
          "if ($dialog.ShowDialog($owner) -eq 'OK') { Write-Output $dialog.SelectedPath }",
          '$owner.Close()',
        ].join('\n');
        execFile('powershell', ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], options, done);
      } else if (platform === 'darwin') {
        execFile('osascript', ['-e', dryRun ? 'return "DRYRUN"' : 'POSIX path of (choose folder with prompt "hwpx-cowork 에 연결할 폴더")'], options, done);
      } else {
        execFile(dryRun ? 'echo' : 'zenity', dryRun ? ['DRYRUN'] : ['--file-selection', '--directory', '--title=hwpx-cowork 에 연결할 폴더'], options, done);
      }
    });
  }

  // ───────── 함께 검토(다른 hwpx-cowork 서버) ─────────
  let master = null;
  function masterKey() {
    for (let attempt = 0; attempt < 2 && !master; attempt++) {
      try {
        const bytes = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'base64');
        if (bytes.length !== 32) throw fail('LOCAL_SECRET', '암호 열쇠 파일(.hwpx-cowork-secret)이 손상되었습니다', 500);
        master = bytes;
      } catch (e) {
        if (e instanceof ServiceError) throw e;
        if (e.code !== 'ENOENT') throw fail('LOCAL_SECRET', '암호 열쇠 파일을 읽지 못했습니다', 500);
        try { fs.writeFileSync(keyPath, `${crypto.randomBytes(32).toString('base64')}\n`, { mode: 0o600, flag: 'wx' }); } catch (w) { if (w.code !== 'EEXIST') throw fail('LOCAL_SECRET', '암호 열쇠 파일을 만들지 못했습니다', 500); }
      }
    }
    return master;
  }
  const aad = (id) => Buffer.from(`hwpx-local-remote:${id}`, 'utf8');
  function seal(text, id) {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', masterKey(), iv); cipher.setAAD(aad(id));
    const body = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
    return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${body.toString('base64')}`;
  }
  function unseal(sealed, id) {
    try {
      const [v, iv, tag, body] = String(sealed).split(':');
      if (v !== 'v1') throw new Error('version');
      const decipher = crypto.createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(iv, 'base64')); decipher.setAAD(aad(id)); decipher.setAuthTag(Buffer.from(tag, 'base64'));
      return Buffer.concat([decipher.update(Buffer.from(body, 'base64')), decipher.final()]).toString('utf8');
    } catch (e) {
      if (e instanceof ServiceError) throw e;
      throw fail('REMOTE_TOKEN', '저장한 서버 토큰을 읽지 못했습니다 — 검토 서버를 다시 등록하세요', 409);
    }
  }
  const remoteOf = (id) => { const r = data().remotes.find((x) => x.id === id); if (!r) throw fail('NO_REMOTE', '등록한 검토 서버가 아닙니다', 404); return r; };
  const remotesView = () => data().remotes.map((r) => ({ id: r.id, name: r.name, url: r.url, user: r.user || null }));
  function cleanUrl(raw) {
    let u;
    try { u = new URL(String(raw ?? '').trim()); } catch { throw fail('BAD_URL', '서버 주소를 확인하세요(예: https://example.org)'); }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw fail('BAD_URL', '서버 주소는 http(s):// 로 시작하는 주소여야 합니다');
    return `${u.origin}${u.pathname.replace(/\/(mcp\/?)?$/, '').replace(/\/$/, '')}`;
  }
  async function call(base, token, p, init = {}) {
    let res;
    try {
      res = await (fetchImpl || fetch)(`${base}${p}`, { ...init, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.headers || {}) }, signal: AbortSignal.timeout(60000) });
    } catch (e) { throw fail('REMOTE_UNREACHABLE', `서버에 닿지 못했습니다(${base}): ${e.cause?.code || e.message}`, 502); }
    if (res.status === 401) throw fail('REMOTE_AUTH', '서버가 토큰을 받지 않았습니다 — 토큰을 확인하세요', 502);
    if (!res.ok) {
      let message = '';
      try { message = (await res.json()).message || ''; } catch { /* JSON 아님 */ }
      throw fail('REMOTE_ERROR', `서버가 요청을 받지 않았습니다(${res.status})${message ? ` — ${message}` : ''}`, 502);
    }
    return res;
  }
  const rcall = (r, p, init) => call(r.url, unseal(r.token, r.id), p, init);

  /** 검토 서버 등록 { url, token, name? }: 그 서버에 토큰으로 로그인되는지 확인한 뒤 저장한다(토큰은 암호문으로) */
  async function addRemote(user, { url, token, name } = {}) {
    assertOwner(user);
    const base = cleanUrl(url);
    const tk = String(token ?? '').trim();
    if (!tk) throw fail('BAD_TOKEN', '그 서버의 내 토큰을 넣어 주세요');
    if (!/^[\x21-\x7e]{1,300}$/.test(tk)) throw fail('BAD_TOKEN', '토큰 형식이 아닙니다(영문·숫자·기호만, 공백·한글 없음)');
    let conf;
    try { conf = await (await call(base, null, '/api/config')).json(); } catch (e) { if (e.code === 'REMOTE_UNREACHABLE') throw e; conf = null; }
    if (conf?.name !== 'hwpx-cowork') throw fail('BAD_URL', 'hwpx-cowork 서버 주소가 아닙니다', 502);
    if (conf.nonce && instanceId && conf.nonce === instanceId) throw fail('BAD_URL', '이 앱 자신의 주소입니다 — 함께 검토할 다른 서버의 주소를 넣으세요');
    const me = await (await call(base, tk, '/api/me')).json();
    const id = `r${hid(`${base}\n${me.name}`, 12)}`;
    const st = data();
    const entry = { id, name: folderLabel(name || new URL(base).host), url: base, user: me.name, token: seal(tk, id), addedAt: nowIso() };
    st.remotes = [...st.remotes.filter((r) => r.id !== id), entry].slice(-20);
    save();
    return remotesView().find((r) => r.id === id);
  }
  function removeRemote(user, id) {
    assertOwner(user);
    const st = data();
    remoteOf(id);
    st.remotes = st.remotes.filter((r) => r.id !== id);
    save();
    return true;
  }
  /** 그 서버를 내 토큰으로 여는 주소(#/t/<토큰>/… — 토큰은 주소의 # 뒤라 서버로 가지 않는다) */
  function openUrl(user, id, docId = null) {
    assertOwner(user);
    const r = remoteOf(id);
    return `${r.url}/#/t/${encodeURIComponent(unseal(r.token, r.id))}${docId ? `/doc/${encodeURIComponent(docId)}` : ''}`;
  }
  const reviewOf = (meta) => (meta.review && typeof meta.review === 'object' ? meta.review : null);
  /** 문서 요약에 싣는 '보낸 곳' */
  function reviewView(meta) {
    const v = reviewOf(meta);
    return v ? { remote: v.remote, server: v.server, url: v.url, docId: v.docId, sentAt: v.sentAt, sentVersion: v.sentVersion ?? null, fetchedAt: v.fetchedAt || null } : null;
  }

  /** 함께 검토하러 보내기 { remote, space: 'private'|'public' }: 지금 문서(변경 추적·메모 포함)를 그 서버에 새 문서로 올린다 → { review, openUrl } */
  async function send(user, docId, { remote, space = 'private' } = {}) {
    assertOwner(user);
    const r = remoteOf(remote);
    const { bytes, meta } = await store.withDoc(docId, async () => ({ meta: service._meta(docId), bytes: store.currentBytes(docId) }));
    const name = `${safeName(meta.title, '문서')}.hwpx`;
    const res = await rcall(r, '/api/docs', { method: 'POST', body: bytes, headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': encodeURIComponent(name), 'x-space': space === 'public' ? 'public' : 'private' } });
    const doc = await res.json();
    const review = { remote: r.id, server: r.name, url: r.url, docId: doc.id, title: doc.title, space: doc.space || space, sentAt: nowIso(), sentVersion: meta.version, by: user.name };
    await store.withDoc(docId, async () => {
      const m = store.readMeta(docId);
      if (!m) return;
      m.review = review;
      store.log(m, user.name, 'review.send', `${r.name} 에 보냄`);
      store.saveMetaQuiet(m);
    });
    service.hub?.broadcast(docId, { type: 'doc', action: 'local', state: 'review' });
    return { review: reviewView({ review }), openUrl: openUrl(user, r.id, doc.id) };
  }

  /** 보낸 서버의 지금 상태 → { review, remote: { title, version, updatedAt, proposals, requests, changed } | null, error? } */
  async function reviewStatus(user, docId) {
    assertOwner(user);
    const meta = service._meta(docId);
    const v = reviewOf(meta);
    if (!v) return { review: null, remote: null };
    try {
      const r = remoteOf(v.remote);
      const d = await (await rcall(r, `/api/docs/${encodeURIComponent(v.docId)}`)).json();
      const seen = Number(v.fetchedVersion ?? 1);
      return { review: reviewView(meta), remote: { title: d.title, version: d.version, updatedAt: d.updatedAt, proposals: d.proposals?.pending ?? 0, requests: d.requests ?? 0, memos: d.memos ?? 0, changes: d.changes ?? 0, changed: Number(d.version) > seen }, openUrl: openUrl(user, r.id, v.docId) };
    } catch (e) {
      if (!(e instanceof ServiceError)) throw e;
      return { review: reviewView(meta), remote: null, error: e.message };
    }
  }

  /**
   * 검토본 가져오기 { kind: 'tracked'(기본 — 서버 문서 그대로: 변경 추적·메모 포함) | 'final'(변경을 모두 받아들인 최종본 + 메모) }:
   * 보낸 서버의 문서로 이 문서를 통째로 바꾼다(새 기록 — 그 전 내용은 이력에 남는다). PC 폴더 문서면 곧 PC 파일에도 쓴다
   */
  async function fetchBack(user, docId, { kind = 'tracked' } = {}) {
    assertOwner(user);
    const v = reviewOf(service._meta(docId));
    if (!v) throw fail('NO_REVIEW', '서버에 보낸 적이 없는 문서입니다', 409);
    const r = remoteOf(v.remote);
    const query = kind === 'final' ? 'kind=final&reviews=1' : 'kind=tracked';
    const res = await rcall(r, `/api/docs/${encodeURIComponent(v.docId)}/file?${query}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const info = await (await rcall(r, `/api/docs/${encodeURIComponent(v.docId)}`)).json().catch(() => null);
    const version = Number(res.headers.get('x-doc-version')) || Number(info?.version) || null;
    const out = await service.replaceContent(docId, bytes, {
      by: user.name, note: `검토본 가져옴 — ${r.name}`,
      after: (m) => { m.review = { ...(m.review || v), fetchedAt: nowIso(), fetchedVersion: version, fetchedKind: kind === 'final' ? 'final' : 'tracked' }; },
    });
    return { version: out.version, review: reviewView(service._meta(docId)) };
  }

  function close() { clearInterval(watcher); for (const id of [...timers.keys()]) cancelSync(id); }

  return {
    enabled: true, scan, flush, close, view, link, unlink, pick, openFile,
    /** PC 에서 연 파일인가 — 문서함 안에서는 개인 문서함 폴더 어디로든 옮긴다(PC 파일은 제자리) */
    single: (meta) => meta?.local?.link === FILES,
    pseudoMetas, isPseudo, visible, linked, docView, ensure, adopted, forget,
    createFile, dropFile, attach, renameFile, moveDocFile, trashDocFile, removePseudo,
    officePseudoMetas, isOfficePseudo, ensureOffice, officeSaved,   // office 문서(2026-12-02 — server/office.js 가 부른다)
    remotesView, addRemote, removeRemote, openUrl, send, reviewStatus, fetchBack, reviewView,
    links: () => data().links.map((l) => ({ ...l })),
  };
}
