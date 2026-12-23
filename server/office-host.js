// [hwpx-cowork] GenOffice Slides·PDF·Sheets·Markdown·HTML 편집기 화면을 웹 탭으로 — 그 앱들의 메인 프로세스 코드를 하위 프로세스에서 돌리고(integrations/genoffice/electron-host),
// 화면(브라우저)과는 HTTP 로 IPC 를 잇는다(2026-11-30, 사용자 지시 '그대로 여기에 해당 화면이 탭으로 연결되게').
//  - 세션 = 탭 하나: 작업 파일을 세션 폴더로 복사해 GenOffice 가 그 사본을 열고 저장한다. 저장(slides:save·pdf:save)이 되면 사본을 문서 저장소로 올린다(판 +1).
//  - 채널은 허용 목록만(channels.mjs — 서버 경로·공용 클립보드·인증서·인쇄·GenOffice 자체 AI 는 막음). 보기 권한만 있으면 저장 채널도 막는다.
//  - 메인이 화면에 보내는 알림은 세션마다 모아 두고 화면이 오래 기다리기(long-poll)로 가져간다.
//  - 그림 같은 전용 주소(genoffice-slide-media:)는 화면이 /…/media?sid= 로 바꿔 부른다(<img> 는 토큰 머리글을 못 실으므로 세션 ID 가 열쇠).
import { fork } from 'node:child_process';
import crypto from 'node:crypto';
import { promises as fs, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ServiceError } from './service.js';
import { channelAllowed, SAVE_CHANNELS, DENIED_DEFAULTS, DIALOG_CHANNELS } from '../integrations/genoffice/electron-host/channels.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST_DIR = path.join(ROOT, 'integrations', 'genoffice', 'electron-host');
// 메인 코드 묶음 자리(시험 서버만 HWPX_GENOFFICE_HOST_DIST 로 따로 빌드한 폴더 — electron-host/build.mjs --out. 하위 프로세스도 같은 변수를 읽는다)
const HOST_DIST = process.env.HWPX_GENOFFICE_HOST_DIST ? path.resolve(process.env.HWPX_GENOFFICE_HOST_DIST) : path.join(HOST_DIR, 'dist');
const APP_OF = { pptx: 'slides', pdf: 'pdf', xlsx: 'sheets', md: 'markdown', html: 'html' };
const IDLE_MS = 20 * 60 * 1000;
const EVENT_KEEP = 500;

export function officeAppsAvailable() {
  const sidecar = path.join(ROOT, 'vendor', 'genoffice', 'apps', 'sheets', 'native', 'xlsx-engine', 'target', 'release', process.platform === 'win32' ? 'xlsx-sidecar.exe' : 'xlsx-sidecar');
  return { slides: existsSync(path.join(HOST_DIST, 'slides-main.cjs')), pdf: existsSync(path.join(HOST_DIST, 'pdf-main.cjs')),
    sheets: existsSync(path.join(HOST_DIST, 'sheets-main.cjs')) && existsSync(process.env.HWPX_XLSX_SIDECAR || sidecar),
    markdown: existsSync(path.join(HOST_DIST, 'markdown-main.cjs')), html: existsSync(path.join(HOST_DIST, 'html-main.cjs')) };
}

export class OfficeAppHost {
  /** @param {import('./office.js').OfficeService} office */
  constructor(office, cfg) {
    this.office = office; this.cfg = cfg;
    this.dir = path.join(cfg.dataDir, 'office', '.host');
    this.hosts = new Map();      // userName → { user, child, ready, seq, pending, lastUsed } (사용자별 격리 — 슬라이드·요소 클립보드·서명·시트 범위가 사람끼리 섞이지 않는다)
    this.sessions = new Map();   // sid → { docId, app, user, canEdit, file, version, lastSeen, events[], eseq, waiters[] }
    this._deniedSeen = new Set();
    this.sweeper = setInterval(() => this._sweep(), 60000); this.sweeper.unref?.();
  }

  _hostKey(user) { return String(user || 'default'); }

  _start(user) {
    const key = this._hostKey(user);
    let slot = this.hosts.get(key);
    if (slot?.ready) { slot.lastUsed = Date.now(); return slot.ready; }
    slot = { user: key, child: null, ready: null, seq: 0, pending: new Map(), lastUsed: Date.now() };
    this.hosts.set(key, slot);
    const userHash = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
    slot.ready = new Promise((resolve, reject) => {
      const env = { ...process.env, HWPX_GENOFFICE_HOST_DIR: path.join(this.dir, 'appdata', userHash) };
      let t = null; let over = false;
      // 하위 프로세스가 끝났거나 띄우지 못했다: 맡긴 일과 세션을 실패로 돌리고 자리를 비운다(다음 요청이 새로 띄운다). 한 번만 — 그 뒤 새로 연 세션을 닫지 않게
      const gone = (err) => {
        if (over) return; over = true;
        clearTimeout(t);
        for (const w of slot.pending.values()) w.reject(err);
        slot.pending.clear();
        for (const [sid, s] of [...this.sessions.entries()]) {
          if (this._hostKey(s.user) === key) {
            s.dead = true; this._wake(s);
            this.sessions.delete(sid); this.byMediaKey?.delete(s.mediaKey);
          }
        }
        if (this.hosts.get(key) === slot) this.hosts.delete(key);
        slot.child = null; slot.ready = null;
        reject(err);
      };
      // [hwpx-cowork] 2026-12-23 하위 프로세스의 문제가 서버를 끄지 않게 한다: 'error' 를 듣는 곳이 없으면 띄우기 실패 하나로 서버 프로세스가 통째로 끝난다(소식 처리 중 던진 것도 같다)
      const failed = (e) => new Error(`GenOffice 편집기 하위 프로세스를 띄우지 못했습니다(${e.code || e.message})`);
      let child;
      try { child = fork(path.join(HOST_DIR, 'host-process.cjs'), [], { serialization: 'advanced', env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true }); }
      catch (e) { gone(failed(e)); return; }
      child.on('error', (e) => { if (child.pid == null) gone(failed(e)); else console.error(`[office-host] 하위 프로세스 오류: ${e.code || e.message}`); });
      child.on('exit', (code) => gone(new Error(`GenOffice 편집기 하위 프로세스가 끝났습니다(code ${code}) — 탭을 다시 여세요`)));
      slot.child = child;
      t = setTimeout(() => reject(new Error('GenOffice 편집기 하위 프로세스가 뜨지 않습니다')), 30000);
      const onMessage = (m) => {
        if (m?.event === 'ready') { clearTimeout(t); resolve(slot); return; }
        if (m?.event === 'send') { this._push(m.sid, m.ch, m.args); return; }
        if (m?.event === 'download') { this._offerDownload(m.sid, m.file, m.name); return; }
        if (m?.event === 'pick') { this._askPick(m); return; }
        const w = m?.id != null && slot.pending.get(m.id);
        if (!w) return;
        slot.pending.delete(m.id);
        if (m.ok) w.resolve(m.result); else w.reject(Object.assign(new Error(m.error?.message || 'GenOffice 오류'), { code: m.error?.code || null }));
      };
      child.on('message', (m) => { try { onMessage(m); } catch (e) { console.error(`[office-host] 하위 프로세스 소식을 처리하지 못했습니다: ${e.message}`); } });
    });
    return slot.ready;
  }

  async _req(user, op, msg = {}, timeoutMs = 120000) {
    const slot = await this._start(user);
    slot.lastUsed = Date.now();
    const id = ++slot.seq;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { slot.pending.delete(id); reject(new Error(`GenOffice 편집기 응답 시간 초과: ${op}`)); }, timeoutMs);
      slot.pending.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      // [hwpx-cowork] 2026-12-23 콜백 없이 보내면, 하위 프로세스가 막 죽어 통로만 닫힌 틈(exit 가 오기 전)의 요청 하나가 'error' 이벤트가 되어 서버가 통째로 꺼진다(재현 6/6) — 그 요청만 실패로
      const lost = (e) => { const w = slot.pending.get(id); slot.pending.delete(id); w?.reject(new Error(`GenOffice 편집기 하위 프로세스와 연결이 끊겼습니다(${e.code || e.message}) — 탭을 다시 여세요`)); };
      if (!slot.child) { lost({ code: 'EXITED' }); return; }
      try { slot.child.send({ id, op, ...msg }, (e) => { if (e) lost(e); }); } catch (e) { lost(e); }
    });
  }

  /**
   * Docs 화면(web-docs)의 설치 글꼴 판단 — GenOffice Docs 메인의 docs:font-metrics·docs:font-aliases 를 서버 PC 글꼴로(2026-12-02 'office 에서 내 PC 글꼴').
   * 그 사람의 하위 프로세스가 답한다(첫 색인이 서버를 멈추지 않게). 답은 글꼴 이름·세로 크기뿐(경로 없음). 브라우저가 실제로 그 글꼴을 그리는지는 화면 다리가 다시 본다
   */
  async fonts(user, kind, arg) {
    if (kind === 'metrics') return this._req(user.name, 'fonts', { kind, family: String(arg || '').slice(0, 256) }, 30000);
    if (kind === 'aliases') return this._req(user.name, 'fonts', { kind, names: (Array.isArray(arg) ? arg : []).filter((n) => typeof n === 'string').slice(0, 512) }, 30000);
    throw new ServiceError('BAD_REQUEST', '모르는 글꼴 요청입니다', 400);
  }

  async close() {
    clearInterval(this.sweeper);
    for (const slot of this.hosts.values()) {
      if (slot.child) { try { slot.child.kill(); } catch { /* 끝남 */ } }
    }
    this.hosts.clear();
  }

  // ───────── 세션 ─────────

  /** 탭 하나를 연다: 작업 파일 사본 → GenOffice 메인이 연다 → { sid, app } */
  async open(user, docId) {
    const view = await this.office.get(user, docId);
    const app = APP_OF[view.kind];
    if (!app) throw new ServiceError('KIND', `${view.kind} 문서는 이 편집기 화면이 아닙니다`, 400);
    if (!officeAppsAvailable()[app]) throw new ServiceError('APP_MISSING', `GenOffice ${app} 편집기 묶음이 없습니다(integrations/genoffice/electron-host/build.mjs)`, 503);
    const sid = crypto.randomBytes(24).toString('hex');
    // 그림·미리보기 주소용 열쇠(읽기 전용) — 세션 ID 와 따로. HTML 미리보기 안 문서 스크립트가 주소·<base> 를 읽어도 세션 ID(닫기·IPC)는 모른다.
    // 세션 폴더 이름도 이 열쇠로(폴더 경로가 html-asset: 주소에 실려도 세션 ID 가 드러나지 않게)
    const mediaKey = crypto.randomBytes(24).toString('hex');
    const dir = path.join(this.dir, 'sessions', mediaKey);
    await fs.mkdir(dir, { recursive: true });
    const safeTitle = String(view.title || 'document').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 80) || 'document';
    // 글 파일 문서(2026-12-05)는 원래 확장자로 — GenOffice Markdown 편집기가 확장자로 텍스트 모드를 고른다(.md 면 블록 편집기)
    const file = path.join(dir, `${safeTitle}${view.ext && view.kind === 'md' ? view.ext : '.' + view.kind}`);
    await fs.copyFile(await this.office.filePath(user, docId), file);
    // Markdown·HTML: 문서 옆 그림 폴더(assets/)도 함께 — GenOffice 는 문서 폴더의 assets/ 에서 그림을 읽고 붙여 넣은 그림을 거기에 쓴다
    const assets = await this.office.assetsDir(user, docId);
    if (assets && existsSync(assets)) await fs.cp(assets, path.join(dir, 'assets'), { recursive: true, verbatimSymlinks: true });
    const s = { sid, mediaKey, docId, app, user: user.name, userObj: user, canEdit: (view.perms || []).includes('edit'), file, version: view.version, lastSeen: Date.now(), events: [], eseq: 0, waiters: [] };
    this.sessions.set(sid, s);
    (this.byMediaKey ||= new Map()).set(mediaKey, sid);
    try { await this._req(s.user, 'open', { sid, app, path: file, user: user.name }); }
    catch (e) { this.sessions.delete(sid); this.byMediaKey.delete(mediaKey); await fs.rm(dir, { recursive: true, force: true }); throw e; }
    return { sid, mediaKey, app, version: view.version, canEdit: s.canEdit };
  }

  /** 그림 주소의 열쇠(mediaKey — 옛 화면 다리는 세션 ID)로 세션 */
  _mediaSession(key) {
    const k = String(key || '');
    return this._session(null, this.byMediaKey?.get(k) || k, null);
  }

  /** 이 세션 문서 폴더의 html-asset: 기준 주소(GenOffice preview-document.ts assetBaseHref 와 같은 꼴) */
  _assetBase(s) {
    const dir = path.dirname(s.file).replace(/\\/g, '/').replace(/\/+$/, '');
    return `html-asset://local${(dir.startsWith('/') ? dir : `/${dir}`).split('/').map((x) => encodeURIComponent(x).replace(/%3A/gi, ':')).join('/')}/`;
  }

  _session(user, sid, docId) {
    const s = this.sessions.get(String(sid || ''));
    if (!s || (user && s.user !== user.name) || (docId && s.docId !== docId)) throw new ServiceError('NO_SESSION', '편집기 세션이 없습니다(닫혔거나 서버가 다시 시작됨) — 탭을 다시 여세요', 404);
    s.lastSeen = Date.now();
    return s;
  }

  /** 세션 폴더 안(또는 사본 그 자체) 경로인지 확인 — 서버의 다른 파일에 닿지 않게 지킨다 */
  _insideSession(s, candidate, sub = '') {
    if (typeof candidate !== 'string' || !candidate) return false;
    const root = sub ? path.resolve(path.dirname(s.file), sub) : path.resolve(path.dirname(s.file));
    const resolved = path.resolve(candidate);
    return resolved === root || resolved.startsWith(root + path.sep);
  }

  async invoke(user, docId, sid, ch, args = []) {
    const s = this._session(user, sid, docId);
    if (!channelAllowed(s.app, ch, 'invoke')) {
      // 처리기를 돌리지 않고 '없음' 값 — 화면이 시작할 때 부르는 채널도 있어 오류로 던지지 않는다(channels.mjs DENIED_DEFAULTS)
      if (!this._deniedSeen.has(ch)) { this._deniedSeen.add(ch); console.warn(`[office-host] 막은 채널: ${ch}`); }
      return Object.hasOwn(DENIED_DEFAULTS, ch) ? DENIED_DEFAULTS[ch] : null;
    }
    // 파일 경로를 직접 받는 채널은 이 세션 폴더 안 경로만 허용한다(서버의 다른 파일 열기 방지)
    if (ch === 'workbook:open-encrypted' && !this._insideSession(s, args[0]?.path)) return null;
    if (ch === 'workbook:reopen' && !this._insideSession(s, args[0])) return null;
    if (ch === 'workbook:open-for-merge') {
      const list = Array.isArray(args[0]) ? args[0] : Array.isArray(args[0]?.paths) ? args[0].paths : null;
      if (!list || !list.every((p) => this._insideSession(s, p, 'in'))) return null;
    }
    if (ch === 'pdf:compare-read-open' && !this._insideSession(s, args[0])) return null;
    if (ch === 'slides:export-images' && !this._insideSession(s, args[0]?.dir, 'out')) return { ok: false, error: '세션 내보내기 폴더가 아닙니다' };
    const saving = SAVE_CHANNELS[s.app]?.has(ch);
    if (saving && !s.canEdit) throw new ServiceError('FORBIDDEN', '이 문서를 고칠 권한이 없습니다', 403);
    // 대화상자·생성 파일을 브라우저 길로 바꾸는 채널(DIALOG_CHANNELS) — 열기(파일 고르기)는 사람이 고를 때까지 기다리므로 넉넉히
    const dialogs = {
      save: DIALOG_CHANNELS.save.has(ch),
      open: DIALOG_CHANNELS.open.has(ch),
      saveDir: DIALOG_CHANNELS.saveDir?.has(ch) || false,
      generated: DIALOG_CHANNELS.generated?.has(ch) || false,
    };
    const result = await this._req(s.user, 'invoke', { sid: s.sid, ch, args, dialogs }, dialogs.open ? 6 * 60 * 1000 : 120000);
    // 저장 대화상자를 '취소'한 답({ok:true, canceled:true})은 저장이 아니다
    if (saving && result && result.ok !== false && !result.canceled) await this._syncSaved(s);
    return result;
  }

  async send(user, docId, sid, ch, args = []) {
    const s = this._session(user, sid, docId);
    if (!channelAllowed(s.app, ch, 'send')) return null;
    return this._req(s.user, 'send', { sid: s.sid, ch, args });
  }

  /**
   * 세션 사본을 문서 저장소로(편집기 저장) — 판이 오른다. 이 화면이 연 판(s.version) 뒤에 다른 곳에서 판이 올랐으면
   * 덮어쓰지 않고 CONFLICT — 세션 사본(내 고침)은 남기고 화면에 알린다(내 고침 파일로 받기 · 새 판 다시 열기).
   */
  async _syncSaved(s) {
    const bytes = await fs.readFile(s.file);
    let view;
    try { view = await this.office.save(s.userObj, s.docId, bytes, { baseVersion: s.version }); }
    catch (e) {
      if (e.code === 'CONFLICT') { s.conflict = true; this._push(s.sid, 'hwpx:conflict', [{ version: e.extra?.detail?.version ?? null, message: e.message }]); }
      throw e;
    }
    s.version = view.version; s.conflict = false;
    // 그림 폴더(Markdown·HTML) — 문서 저장이 된 다음에만(판 충돌이면 위에서 멈춘다)
    if (s.app === 'markdown' || s.app === 'html') {
      try { await this.office.syncAssets(s.userObj, s.docId, path.join(path.dirname(s.file), 'assets')); }
      catch (e) { console.warn(`[office-host] 그림 폴더를 저장하지 못했습니다(${s.docId}): ${e.message}`); }
    }
    this._push(s.sid, 'hwpx:saved', [{ version: view.version }]);
  }

  /** 저장 안 한 고침 — 저장이 판 충돌로 막힌 세션은 늘 '있음'(탭이 새 판으로 다시 열어 버리지 않게) */
  async dirty(user, docId, sid) {
    const s = this._session(user, sid, docId);
    return { dirty: !!s.conflict || !!(await this._req(s.user, 'dirty', { sid: s.sid })), conflict: !!s.conflict, version: s.version };
  }

  /** 판 충돌 뒤 내 고침(세션 사본)을 파일로 받기 — 세션 주인만 */
  async copy(user, docId, sid) {
    const s = this._session(user, sid, docId);
    return { bytes: await fs.readFile(s.file), name: path.basename(s.file) };
  }

  async save(user, docId, sid) {
    const s = this._session(user, sid, docId);
    if (!s.canEdit) throw new ServiceError('FORBIDDEN', '이 문서를 고칠 권한이 없습니다', 403);
    const r = await this._req(s.user, 'save', { sid: s.sid });
    if (r && r.ok !== false) await this._syncSaved(s);
    return { ok: !!r && r.ok !== false, version: s.version };
  }

  /** 그림 같은 전용 주소 — 그림 열쇠(mediaKey)가 열쇠(토큰 없음, <img> 는 머리글을 못 싣는다) */
  async media(key, url) {
    const s = this._mediaSession(key);
    if (!/^(genoffice-[a-z-]+|md-asset|html-asset|html-preview):/.test(String(url))) throw new ServiceError('BAD_URL', '전용 주소가 아닙니다', 400);
    const r = await this._req(s.user, 'media', { sid: s.sid, url });
    // HTML 미리보기 문서의 <base href="html-asset://local/<세션 폴더>/"> → 경로꼴 서버 주소 /api/office-app/a/<그림 열쇠>/ (서버 경로를 싣지 않는다 —
    // routes/office.js sendMedia 가 바꿔 낸다). 문서 안 다른 절대 html-asset: 주소도 같은 앞부분이면 함께 바뀐다
    if (r && /^html-preview:/.test(String(url))) r.base = { from: this._assetBase(s), to: `/api/office-app/a/${s.mediaKey}/` };
    return r;
  }

  /** 경로꼴 그림 주소(/api/office-app/a/<그림 열쇠>/<세션 문서 폴더 안 상대 경로>) — 처리기는 그 폴더 밖이면 403 */
  async assetMedia(key, rest) {
    const s = this._mediaSession(key);
    return this.media(s.mediaKey, `${this._assetBase(s)}${String(rest || '')}`);
  }

  // ───────── 대화상자 → 브라우저(내려받기 · 파일 고르기) ─────────

  /** GenOffice 처리기가 '저장 대화상자로 고른 자리'(세션 폴더 out/)에 쓴 파일 → 화면이 내려받는다 */
  _offerDownload(sid, file, name) {
    const s = this.sessions.get(sid);
    if (!s || !file || !path.resolve(file).startsWith(path.dirname(s.file) + path.sep)) return;
    const token = crypto.randomBytes(12).toString('hex');
    (s.downloads ||= new Map()).set(token, { file, name: String(name || path.basename(file)) });
    this._push(sid, 'hwpx:download', [{ token, name: String(name || path.basename(file)) }]);
  }

  download(user, docId, sid, token) {
    const s = this._session(user, sid, docId);
    const d = s.downloads?.get(String(token || ''));
    if (!d || !existsSync(d.file)) throw new ServiceError('NO_FILE', '내려받을 파일이 없습니다(편집기를 다시 열었거나 오래됨)', 404);
    return d;
  }

  /** GenOffice 처리기가 열기 대화상자를 띄웠다 → 화면에 파일 고르기를 맡긴다 */
  _askPick({ sid, token, accept, multiple, title }) {
    const s = this.sessions.get(sid);
    if (!s) return;
    (s.picks ||= new Map()).set(token, { dir: path.join(path.dirname(s.file), 'in', crypto.randomBytes(6).toString('hex')), files: [] });
    this._push(sid, 'hwpx:pick', [{ token, accept: String(accept || ''), multiple: !!multiple, title: String(title || '') }]);
  }

  /** 화면이 고른 파일 하나(바이트) — 세션 폴더 in/ 에 둔다 */
  async pickFile(user, docId, sid, token, name, bytes) {
    const s = this._session(user, sid, docId);
    const p = s.picks?.get(String(token || ''));
    if (!p) throw new ServiceError('NO_PICK', '파일 고르기 요청이 없습니다(시간이 지났거나 취소됨)', 404);
    if (p.files.length >= 20) throw new ServiceError('TOO_MANY', '한 번에 20개까지 고를 수 있습니다', 400);
    let safe = String(name || 'file').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 120) || 'file';
    if (/^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(\.|$)/i.test(safe)) safe = `_${safe}`;   // Windows 장치 이름(파일 대신 장치로 간다)
    // 고른 이름 그대로(GenOffice 가 그 이름으로 문서 그림 폴더에 복사한다) — 같은 이름을 또 고르면 번호 폴더로 나눈다
    const dir = p.files.length ? path.join(p.dir, String(p.files.length)) : p.dir;
    await fs.mkdir(dir, { recursive: true });
    const file = path.join(dir, safe);
    await fs.writeFile(file, bytes);
    p.files.push(file);
    return { ok: true, n: p.files.length };
  }

  /** 고르기 끝(cancel 이면 취소) → GenOffice 처리기의 대화상자가 그 경로로 끝난다 */
  async pickDone(user, docId, sid, token, cancel = false) {
    const s = this._session(user, sid, docId);
    const p = s.picks?.get(String(token || ''));
    if (!p) return { ok: false };
    s.picks.delete(String(token));
    return this._req(s.user, 'picked', { sid: s.sid, token: String(token), paths: cancel ? [] : p.files });
  }

  // ───────── 브라우저 인쇄(인쇄·PDF 로 내보내기) ─────────

  /** 화면이 만든 인쇄용 HTML 을 잠깐 맡는다(세션마다 최근 4개) → 격리된 주소(/api/office-app/print)로 연다 */
  print(user, docId, sid, html, { asset = false, title = '' } = {}) {
    const s = this._session(user, sid, docId);
    const text = String(html || '');
    if (!text) throw new ServiceError('EMPTY', '인쇄할 내용이 없습니다', 400);
    if (text.length > 40 * 1024 * 1024) throw new ServiceError('TOO_LARGE', '인쇄할 문서가 너무 큽니다', 413);
    const token = crypto.randomBytes(12).toString('hex');
    s.prints ||= new Map();
    s.prints.set(token, { html: text, asset: !!asset && s.app === 'html', title: String(title || '').slice(0, 150) });
    while (s.prints.size > 4) s.prints.delete(s.prints.keys().next().value);
    return { token };
  }

  /** PDF 앱 세션의 사본 경로(브라우저 PDF 보기로 인쇄) — PDF 세션만 */
  sessionPdf(sid) {
    const s = this._session(null, sid, null);
    if (s.app !== 'pdf' || !existsSync(s.file)) throw new ServiceError('NO_FILE', 'PDF 세션이 아닙니다', 404);
    return s.file;
  }

  /** 인쇄 문서 — 세션 ID + 한 번 쓰는 토큰이 열쇠(틀 안에서 토큰 머리글을 실을 수 없다). 내준 뒤 토큰은 지운다 */
  printDoc(sid, token) {
    const s = this._session(null, sid, null);
    const p = s.prints?.get(String(token || ''));
    if (!p) throw new ServiceError('NO_PRINT', '인쇄할 문서가 없습니다(다시 인쇄하세요)', 404);
    s.prints.delete(String(token));
    const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    let html = p.html;
    let head = '';
    // HTML 앱: 문서의 상대 주소(그림·CSS)를 세션 문서 폴더로(그림 열쇠 주소 — 서버 경로·세션 ID 를 싣지 않는다). 이미 <base> 가 있으면 그대로
    if (p.asset && !/<base[\s>]/i.test(html)) head += `<base href="/api/office-app/a/${s.mediaKey}/">`;
    if (p.title && !/<title[\s>]/i.test(html)) head += `<title>${esc(p.title)}</title>`;
    if (head) html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + head) : head + html;
    // 인쇄는 편집기 화면(같은 출처)이 이 틀의 print() 를 부른다 — 문서 안 스크립트는 돌지 않는다(routes/office.js 의 sandbox 머리글, allow-scripts 없음)
    return html;
  }

  async closeSession(sid) {
    const s = this.sessions.get(String(sid || ''));
    if (!s) return { ok: true };
    this.sessions.delete(s.sid);
    this.byMediaKey?.delete(s.mediaKey);
    s.dead = true; this._wake(s);
    try { await this._req(s.user, 'close', { sid: s.sid }, 15000); } catch { /* 하위 프로세스가 없음 */ }
    await fs.rm(path.dirname(s.file), { recursive: true, force: true }).catch(() => {});
    return { ok: true };
  }

  _sweep() {
    const now = Date.now();
    for (const s of [...this.sessions.values()]) if (now - s.lastSeen > IDLE_MS) this.closeSession(s.sid);
    for (const [key, slot] of [...this.hosts.entries()]) {
      const hasSession = [...this.sessions.values()].some((s) => this._hostKey(s.user) === key);
      if (!hasSession && now - slot.lastUsed > IDLE_MS) {
        this.hosts.delete(key);
        if (slot.child) { try { slot.child.kill(); } catch { /* 끝남 */ } }
      }
    }
  }

  // ───────── 알림(메인 → 화면) ─────────

  _push(sid, ch, args) {
    const s = this.sessions.get(sid);
    if (!s) return;
    s.events.push({ seq: ++s.eseq, ch, args });
    if (s.events.length > EVENT_KEEP) s.events.splice(0, s.events.length - EVENT_KEEP);
    this._wake(s);
  }
  _wake(s) { const w = s.waiters.splice(0); for (const f of w) f(); }

  /** since 뒤의 알림 — 없으면 waitMs 까지 기다린다 */
  async events(user, docId, sid, since = 0, waitMs = 25000) {
    const s = this._session(user, sid, docId);
    const pick = () => s.events.filter((e) => e.seq > since);
    if (!pick().length && !s.dead) await new Promise((r) => { const t = setTimeout(r, waitMs); s.waiters.push(() => { clearTimeout(t); r(); }); });
    if (s.dead) throw new ServiceError('NO_SESSION', '편집기 세션이 닫혔습니다 — 탭을 다시 여세요', 404);
    s.lastSeen = Date.now();
    return { events: pick(), seq: s.eseq };
  }
}

// ───────── 화면 ↔ 서버 값 꼴(JSON — 이진은 base64 표지) ─────────

const B = '\u0000b'; const AB = '\u0000ab'; const MAP = '\u0000map'; const SET = '\u0000set'; const DATE = '\u0000date';
export function encodeWire(v) {
  if (v === null || v === undefined) return v ?? null;
  if (Buffer.isBuffer(v) || ArrayBuffer.isView(v)) {
    const u8 = Buffer.from(v.buffer, v.byteOffset, v.byteLength);
    return { [B]: u8.toString('base64'), t: Buffer.isBuffer(v) ? 'Uint8Array' : v.constructor.name };
  }
  if (v instanceof ArrayBuffer) return { [AB]: Buffer.from(v).toString('base64') };
  if (v instanceof Map) return { [MAP]: [...v.entries()].map(([k, x]) => [encodeWire(k), encodeWire(x)]) };
  if (v instanceof Set) return { [SET]: [...v].map(encodeWire) };
  if (v instanceof Date) return { [DATE]: v.toISOString() };
  if (Array.isArray(v)) return v.map(encodeWire);
  if (typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) if (x !== undefined && typeof x !== 'function') o[k] = encodeWire(x); return o; }
  if (typeof v === 'bigint') return Number(v);
  return v;
}
export function decodeWire(v) {
  if (v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map(decodeWire);
  if (B in v) { const buf = Buffer.from(v[B], 'base64'); return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength); }
  if (AB in v) { const buf = Buffer.from(v[AB], 'base64'); return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength); }
  if (MAP in v) return new Map(v[MAP].map(([k, x]) => [decodeWire(k), decodeWire(x)]));
  if (SET in v) return new Set(v[SET].map(decodeWire));
  if (DATE in v) return new Date(v[DATE]);
  const o = {}; for (const [k, x] of Object.entries(v)) o[k] = decodeWire(x);
  return o;
}
