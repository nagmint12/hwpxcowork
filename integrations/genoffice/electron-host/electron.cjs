// [hwpx-cowork] GenOffice 메인 프로세스 코드(apps/slides·pdf 의 main)를 우리 Node 서버에서 돌리기 위한 'electron' 대역 모듈(2026-11-30).
// GenOffice 코드는 고치지 않는다 — 묶을 때(build.mjs) 'electron' 을 이 파일로 바꿔 끼운다.
//  - ipcMain.handle/on 으로 등록된 처리기는 host.handlers/listeners 에 모인다 → 서버가 화면(브라우저)의 요청을 그 처리기로 넘긴다(HTTP IPC)
//  - webContents.send(…) 는 host 의 알림으로 → 서버가 화면에 흘려 준다
//  - protocol.handle(scheme) 은 host.protocols 에 → 서버가 /…/proto 로 대신 답한다(브라우저는 전용 주소를 못 읽는다)
//  - 창·대화상자·인쇄·화면 캡처 같은 데스크톱 기능은 '없음'으로 답한다(웹 탭에서는 쓰지 않는다)
'use strict';
const { EventEmitter } = require('node:events');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const host = (globalThis.__hwpxElectronHost ||= (() => {
  const h = new EventEmitter();
  h.setMaxListeners(0);
  h.handlers = new Map();      // channel → fn(event, ...args)
  h.listeners = new Map();     // channel → Set<fn(event, ...args)>
  h.contents = new Map();      // id → FakeWebContents
  h.protocols = new Map();     // scheme → fn(Request) → Response
  h.base = process.env.HWPX_GENOFFICE_HOST_DIR || path.join(os.tmpdir(), 'hwpx-genoffice-host');
  h.nextId = 1000;
  h.clipboard = { text: '', html: '', rtf: '', image: null, buffers: new Map() };
  // 처리기 하나를 부르는 동안의 '세션 문맥'(host-process.cjs 가 채운다) — 대화상자 대역이 어느 세션(브라우저)에 물을지 안다
  h.als = new (require('node:async_hooks').AsyncLocalStorage)();
  return h;
})());

/** 모르는 멤버도 터지지 않게: 부르면 자기 자신, then 은 없음(약속으로 보이지 않게) */
const noop = new Proxy(function () {}, {
  get: (t, k) => (k === 'then' ? undefined : k === Symbol.toPrimitive ? () => '' : k === Symbol.iterator ? undefined : noop),
  apply: () => noop,
  construct: () => noop,
});
const withFallback = (obj) => new Proxy(obj, { get: (t, k) => (k in t ? t[k] : k === 'then' ? undefined : noop) });

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
    this.id = host.nextId++;
    this._destroyed = false;
    this.session = defaultSession;
    host.contents.set(this.id, this);
  }
  send(channel, ...args) { host.emit('send', this.id, channel, args); }
  isDestroyed() { return this._destroyed; }
  isLoading() { return false; }
  getURL() { return 'hwpx-cowork://genoffice'; }
  getTitle() { return ''; }
  loadURL() { return Promise.resolve(); }
  loadFile() { return Promise.resolve(); }
  executeJavaScript() { return Promise.resolve(undefined); }
  print(_o, cb) { if (typeof cb === 'function') cb(false, '웹 탭에서는 인쇄하지 않습니다'); }
  printToPDF() { return Promise.reject(new Error('웹 탭에서는 PDF 인쇄를 하지 않습니다')); }
  capturePage() { return Promise.reject(new Error('웹 탭에서는 화면 캡처를 하지 않습니다')); }
  setWindowOpenHandler() {}
  focus() {}
  reload() {}
  close() { this.destroy(); }
  destroy() { if (this._destroyed) return; this._destroyed = true; this.emit('destroyed'); host.contents.delete(this.id); }
  getOSProcessId() { return process.pid; }
  getProcessId() { return process.pid; }
  setZoomFactor() {}
  getZoomFactor() { return 1; }
  setVisualZoomLevelLimits() { return Promise.resolve(); }
  invalidate() {}
  startDrag() {}
}
const wrapContents = (wc) => withFallback(wc);

class FakeWindow extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.webContents = wrapContents(new FakeWebContents());
    this.webContents.__win = this;
    this.id = this.webContents.id;
    this._opts = opts;
  }
  static fromWebContents(wc) { return wc?.__win || null; }
  static getFocusedWindow() { return null; }
  static getAllWindows() { return []; }
  static fromId() { return null; }
  isDestroyed() { return this.webContents.isDestroyed(); }
  destroy() { this.webContents.destroy(); }
  close() { this.destroy(); }
  getBounds() { return { x: 0, y: 0, width: 1280, height: 800 }; }
  getContentBounds() { return this.getBounds(); }
  getSize() { return [1280, 800]; }
  getContentSize() { return [1280, 800]; }
  isVisible() { return false; }
  isFocused() { return false; }
  isMinimized() { return false; }
  isMaximized() { return false; }
  isFullScreen() { return false; }
  getTitle() { return ''; }
  loadURL() { return Promise.resolve(); }
  loadFile() { return Promise.resolve(); }
}
const BrowserWindow = new Proxy(FakeWindow, {
  construct: (T, args) => withFallback(new T(...args)),
  get: (t, k) => (k in t ? t[k] : noop),
});
class WebContentsViewImpl { constructor() { this.webContents = wrapContents(new FakeWebContents()); this.webContents.__view = this; } setBounds() {} setVisible() {} }
const WebContentsView = new Proxy(WebContentsViewImpl, { construct: (T, args) => withFallback(new T(...args)) });

const ipcMain = withFallback({
  handle(channel, fn) { host.handlers.set(channel, fn); },
  handleOnce(channel, fn) { host.handlers.set(channel, async (...a) => { host.handlers.delete(channel); return fn(...a); }); },
  removeHandler(channel) { host.handlers.delete(channel); },
  on(channel, fn) { if (!host.listeners.has(channel)) host.listeners.set(channel, new Set()); host.listeners.get(channel).add(fn); return ipcMain; },
  once(channel, fn) { const w = (...a) => { ipcMain.removeListener(channel, w); fn(...a); }; return ipcMain.on(channel, w); },
  removeListener(channel, fn) { host.listeners.get(channel)?.delete(fn); return ipcMain; },
  off(channel, fn) { return ipcMain.removeListener(channel, fn); },
  removeAllListeners(channel) { if (channel) host.listeners.delete(channel); else host.listeners.clear(); return ipcMain; },
  emit() { return false; },
});

const dirFor = (name) => { const d = path.join(host.base, name); try { fs.mkdirSync(d, { recursive: true }); } catch { /* 있음 */ } return d; };
const appEvents = new EventEmitter(); appEvents.setMaxListeners(0);
const paths = {};
const app = withFallback({
  getPath(name) {
    if (name === 'documents' || name === 'downloads' || name === 'desktop') {
      const ctx = host.als?.getStore?.();
      if (ctx?.outDir) return ctx.outDir;
    }
    return paths[name] || (name === 'temp' ? os.tmpdir() : name === 'home' ? os.homedir() : dirFor(name));
  },
  setPath(name, p) { paths[name] = p; },
  getAppPath() { return path.resolve(__dirname, '..', '..', '..', 'vendor', 'genoffice', 'apps', 'shell'); },
  getLocale() { return 'ko'; },
  getSystemLocale() { return 'ko-KR'; },
  getPreferredSystemLanguages() { return ['ko-KR']; },
  getVersion() { return '0.0.0-hwpx'; },
  getName() { return 'GenOffice'; },
  isPackaged: false,
  isReady() { return true; },
  whenReady() { return Promise.resolve(); },
  on(e, fn) { appEvents.on(e, fn); return app; },
  once(e, fn) { appEvents.once(e, fn); return app; },
  off(e, fn) { appEvents.off(e, fn); return app; },
  removeListener(e, fn) { appEvents.removeListener(e, fn); return app; },
  emit(e, ...a) { return appEvents.emit(e, ...a); },
  quit() {}, exit() {}, focus() {}, hide() {}, show() {},
  requestSingleInstanceLock() { return true; },
  addRecentDocument() {}, clearRecentDocuments() {},
  setAppUserModelId() {}, setAsDefaultProtocolClient() { return false; },
  commandLine: { appendSwitch() {}, hasSwitch() { return false; }, getSwitchValue() { return ''; }, appendArgument() {} },
  dock: noop,
});

const protocolApi = withFallback({
  handle(scheme, fn) { host.protocols.set(scheme, fn); },
  unhandle(scheme) { host.protocols.delete(scheme); },
  isProtocolHandled(scheme) { return host.protocols.has(scheme); },
  registerSchemesAsPrivileged() {},
  registerFileProtocol() { return true; },
  registerBufferProtocol() { return true; },
  interceptFileProtocol() { return true; },
});
const defaultSession = withFallback({
  protocol: protocolApi,
  setDisplayMediaRequestHandler() {}, setPermissionRequestHandler() {}, setPermissionCheckHandler() {},
  resolveProxy() { return Promise.resolve('DIRECT'); },
  webRequest: withFallback({}),
  on() {}, setSpellCheckerLanguages() {}, getSpellCheckerLanguages() { return []; }, availableSpellCheckerLanguages: [],
  clearCache() { return Promise.resolve(); },
});

const display = { id: 1, scaleFactor: 1, rotation: 0, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, size: { width: 1920, height: 1080 }, workAreaSize: { width: 1920, height: 1040 } };
const screen = withFallback({ getPrimaryDisplay: () => display, getAllDisplays: () => [display], getDisplayMatching: () => display, getDisplayNearestPoint: () => display, getCursorScreenPoint: () => ({ x: 0, y: 0 }), on() {} });

function image(buf) {
  const b = Buffer.isBuffer(buf) ? buf : buf ? Buffer.from(buf) : Buffer.alloc(0);
  return withFallback({
    isEmpty: () => b.length === 0, toPNG: () => b, toJPEG: () => b, toBitmap: () => b, getBitmap: () => b,
    getSize: () => ({ width: 0, height: 0 }), resize: function () { return this; }, crop: function () { return this; },
    toDataURL: () => `data:image/png;base64,${b.toString('base64')}`, getAspectRatio: () => 1,
  });
}
const nativeImage = withFallback({
  createFromBuffer: (b) => image(b), createFromPath: (p) => { try { return image(fs.readFileSync(p)); } catch { return image(null); } },
  createFromBitmap: (b) => image(b), createFromDataURL: (u) => image(Buffer.from(String(u).split(',')[1] || '', 'base64')), createEmpty: () => image(null),
  createThumbnailFromPath: () => Promise.reject(new Error('미리보기 그림 없음')),
});

const clipboard = withFallback({
  readText: () => host.clipboard.text, writeText: (t) => { host.clipboard.text = String(t ?? ''); },
  readHTML: () => host.clipboard.html || '', writeHTML: (h) => { host.clipboard.html = String(h ?? ''); },
  readRTF: () => host.clipboard.rtf || '', writeRTF: (r) => { host.clipboard.rtf = String(r ?? ''); },
  readBuffer: (f) => host.clipboard.buffers.get(f) || Buffer.alloc(0), writeBuffer: (f, b) => { host.clipboard.buffers.set(f, Buffer.from(b)); },
  availableFormats: () => [
    ...host.clipboard.buffers.keys(),
    ...(host.clipboard.image && !host.clipboard.image.isEmpty() ? ['image/png'] : []),
    ...(host.clipboard.html ? ['text/html'] : []),
    ...(host.clipboard.text ? ['text/plain'] : []),
  ],
  clear: () => { host.clipboard.text = ''; host.clipboard.html = ''; host.clipboard.rtf = ''; host.clipboard.image = null; host.clipboard.buffers.clear(); },
  readImage: () => host.clipboard.image || image(null), writeImage: (img) => { host.clipboard.image = img || image(null); },
  write: (d) => {
    if (d?.text != null) host.clipboard.text = String(d.text);
    if (d?.html != null) host.clipboard.html = String(d.html);
    if (d?.rtf != null) host.clipboard.rtf = String(d.rtf);
    if (d?.image != null) host.clipboard.image = d.image;
  },
  has: (f) => host.clipboard.buffers.has(f) || (f === 'text/plain' && !!host.clipboard.text) || (f === 'image/png' && !!(host.clipboard.image && !host.clipboard.image.isEmpty())),
  read: (f) => (host.clipboard.buffers.has(f) ? host.clipboard.buffers.get(f).toString('utf8') : ''),
});

const FILE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.bmp': 'image/bmp', '.ico': 'image/x-icon',
  '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.html': 'text/html', '.htm': 'text/html', '.txt': 'text/plain' };
async function fileResponse(url) {
  const file = require('node:url').fileURLToPath(url);
  try { return new Response(await fs.promises.readFile(file), { status: 200, headers: { 'Content-Type': FILE_TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' } }); }
  catch { return new Response(null, { status: 404 }); }
}

const webContents = withFallback({
  fromId: (id) => (host.contents.has(id) ? wrapContents(host.contents.get(id)) : null),
  getAllWebContents: () => [...host.contents.values()].map(wrapContents),
  getFocusedWebContents: () => null,
});

module.exports = new Proxy({
  app, ipcMain, BrowserWindow, WebContentsView, BaseWindow: BrowserWindow, BrowserView: WebContentsView, webContents,
  // 저장·열기 대화상자: 이 채널이 허락받은 경우(channels.mjs DIALOG_CHANNELS)에만 세션 문맥이 답한다 —
  //  저장 = 세션 폴더 out/ 의 새 파일(처리기가 쓰고 나면 브라우저가 내려받는다), 열기 = 브라우저 파일 고르기(올린 파일이 세션 폴더 in/ 에).
  //  그 밖에는 늘 '취소'(서버 경로를 고르지 않는다)
  dialog: withFallback({
    showMessageBox: async (_w, o) => ({ response: (o || _w)?.cancelId ?? 0, checkboxChecked: false }),
    showMessageBoxSync: (_w, o) => (o || _w)?.cancelId ?? 0,
    showSaveDialog: async (a, b) => { const c = host.als?.getStore?.(); return c?.saveDialog ? c.saveDialog((b !== undefined ? b : a) || {}) : { canceled: true }; },
    showSaveDialogSync: () => undefined,
    showOpenDialog: async (a, b) => { const c = host.als?.getStore?.(); return c?.openDialog ? c.openDialog((b !== undefined ? b : a) || {}) : { canceled: true, filePaths: [] }; },
    showOpenDialogSync: () => undefined,
    showErrorBox: (t, c) => { console.error(`[genoffice dialog] ${t}: ${c}`); },
  }),
  shell: withFallback({ openExternal: () => Promise.resolve(), openPath: () => Promise.resolve(''), showItemInFolder: () => {}, beep: () => {}, trashItem: () => Promise.resolve() }),
  screen, clipboard, nativeImage,
  // net.fetch('file://…') — Markdown·HTML 의 그림 주소 처리기(md-asset:·html-asset:)가 문서 폴더의 파일을 이렇게 읽는다. Node 의 fetch 는 file: 을 못 읽는다
  net: withFallback({ fetch: (input, init) => (/^file:/i.test(String(input?.url ?? input)) ? fileResponse(String(input?.url ?? input)) : globalThis.fetch(input, init)), connect: () => noop, isOnline: () => true }),
  session: withFallback({ defaultSession, fromPartition: () => defaultSession }),
  protocol: protocolApi,
  Menu: withFallback({ buildFromTemplate: () => withFallback({ popup() {}, items: [], append() {}, closePopup() {} }), setApplicationMenu() {}, getApplicationMenu: () => null }),
  MenuItem: function MenuItem(o) { Object.assign(this, o); },
  nativeTheme: withFallback({ shouldUseDarkColors: false, themeSource: 'system', on() {}, shouldUseHighContrastColors: false }),
  desktopCapturer: withFallback({ getSources: async () => [] }),
  systemPreferences: withFallback({ getMediaAccessStatus: () => 'denied', askForMediaAccess: async () => false, getUserDefault: () => '', isDarkMode: () => false, getAccentColor: () => '1f5fbfff' }),
  powerSaveBlocker: withFallback({ start: () => 0, stop: () => {}, isStarted: () => false }),
  safeStorage: withFallback({ isEncryptionAvailable: () => false, encryptString: (s) => Buffer.from(String(s)), decryptString: (b) => Buffer.from(b).toString() }),
  utilityProcess: withFallback({ fork: () => { throw new Error('웹 탭에서는 보조 프로세스를 띄우지 않습니다'); } }),
  crashReporter: withFallback({ start() {} }),
  globalShortcut: withFallback({ register: () => false, unregister() {}, unregisterAll() {} }),
  Notification: Object.assign(function Notification() { return withFallback({ show() {}, on() {} }); }, { isSupported: () => false }),
  MessageChannelMain: function MessageChannelMain() { return { port1: noop, port2: noop }; },
  __host: host,
}, { get: (t, k) => (k in t ? t[k] : k === '__esModule' ? false : noop) });
