// [hwpx-cowork] GenOffice 메인 프로세스 코드(Slides·PDF·Sheets·Markdown·HTML)를 돌리는 하위 프로세스(2026-11-30) — server/office-host.js 가 fork 한다.
// 서버 본체와 따로 두는 까닭: 큰 PPT 조판 같은 무거운 동기 작업이 HWPX 사용자들의 서버를 멈추지 않게, 죽어도 서버가 살아 있게.
// 부모와는 Node IPC(serialization 'advanced' — Buffer·Uint8Array·Map 이 그대로 오간다).
//   부모 → { id, op: 'open'|'invoke'|'send'|'media'|'dirty'|'save'|'close', ... }   ← { id, ok, result } | { id, ok:false, error }
//   ← { event: 'send', sid, ch, args } (GenOffice 메인이 화면에 보내는 알림)
// 채널 허용 여부는 부모(server/office-host.js → channels.mjs)가 먼저 본다. 여기서는 셸 채널의 '꺼진 값'과 세션 사용자 이름만 바꿔 답한다.
'use strict';
const path = require('node:path');
const fs = require('node:fs');

const host = require('./electron.cjs').__host;
const mods = {};
const SIDECAR = process.env.HWPX_XLSX_SIDECAR || path.resolve(__dirname, '..', '..', '..', 'vendor', 'genoffice', 'apps', 'sheets', 'native', 'xlsx-engine', 'target', 'release', process.platform === 'win32' ? 'xlsx-sidecar.exe' : 'xlsx-sidecar');
const sessions = new Map();   // sid → { app, wc, path, user }

function load(app) {
  if (mods[app]) return mods[app];
  const m = require(path.join(__dirname, 'dist', `${app}-main.cjs`));
  if (app === 'slides') m.registerSlidesIpc();
  else if (app === 'pdf') m.configurePdfRuntime({ preloadPath: '', rendererUrl: undefined, rendererFile: '', createDocument: async () => null });
  // Excel: GenOffice 가 Rust 로 만든 xlsx 엔진(xlsx-sidecar)을 하위 프로세스로 띄운다 — apps/sheets/native/xlsx-engine 을 cargo 로 빌드한 것
  else if (app === 'sheets') m.configureSheetsRuntime({ preloadPath: '', rendererUrl: undefined, rendererFile: '', sidecarPath: SIDECAR, createDocument: async () => ({ ok: false, error: '웹 탭에서는 새 문서를 만들지 않습니다' }) });
  // Markdown·HTML(11-30 오후): 내보낸 파일을 '새 탭으로 열기'(shell 의 openGeneratedPath)는 웹에 없다 — 화면 다리가 내려받기로 처리한다
  else if (app === 'markdown') m.configureMarkdownRuntime({ preloadPath: '', rendererUrl: undefined, rendererFile: '', openGeneratedPath: () => true });
  else if (app === 'html') m.configureHtmlRuntime({ preloadPath: '', rendererUrl: undefined, rendererFile: '', openGeneratedPath: () => true });
  else throw new Error(`모르는 앱: ${app}`);
  mods[app] = m;
  return m;
}

let aiDefaults = {};
try { aiDefaults = JSON.parse(fs.readFileSync(path.join(__dirname, 'dist', 'ai-defaults.json'), 'utf8')); } catch { aiDefaults = {}; }
const OFF = 'hwpx-cowork 웹에서는 쓰지 않는 기능입니다';
const PANEL = { side: 'left', fontSize: 'default', customFontSize: 14, spellcheck: true, openInNewDocs: false, showAiSidebar: false, showAiAskTrigger: false };
/** 셸 채널의 '꺼진' 값(channels.mjs SHELL_CHANNELS) */
const SHELL = {
  // GenOffice 기본 UI 말은 중국어 — 우리 웹은 한국어
  'app:get-language': () => 'ko',
  'app:get-theme': () => 'light',
  'app:get-document-theme': () => 'follow',
  'app:get-auto-save-default': () => ({ on: false, updatedAt: 0 }),
  'app:get-ai-panel-prefs': () => PANEL,
  'app:set-ai-panel-prefs': () => PANEL,
  'app:get-author-name': (s) => s.user,
  // 길이 단위: 한국 Office 기본 cm(설정 창 바꿈은 이 세션 화면만 — 저장하지 않음)
  'app:get-measurement-unit': () => ({ unit: 'cm', explicit: false }),
  'app:set-measurement-unit': (s, unit) => ({ unit: ['in', 'cm', 'mm', 'pt', 'pi'].includes(unit) ? unit : 'cm', explicit: true }),
  'ai:get-settings': () => ({ ...aiDefaults, gskToolsEnabled: false }),
  'ai:set-settings': () => ({ ...aiDefaults, gskToolsEnabled: false }),
  'ai:open-model-settings': () => null, 'ai:open-skills-settings': () => null,
  'ai:skills-list': () => [], 'ai:skill-text': () => '',
  'ai:stream': () => { throw new Error(OFF); }, 'ai:stream-cancel': () => null,
  'ai:gsk-status': () => ({ loggedIn: false }), 'ai:gsk-login': () => ({ ok: false, error: OFF }),
  'ai:log-run-failure': () => null, 'ai:suggest-file-name': () => null,
  'ai:web-search': () => ({ results: [], method: 'off', error: OFF }), 'ai:image-search': () => ({ images: [], method: 'off', error: OFF }),
  'project:resolveChat': () => null, 'project:appendChat': () => null, 'project:loadChat': () => null, 'project:rebindChat': () => null,
  'project:listChats': () => [], 'project:deleteChat': () => null, 'home:open-path': () => null,
  // 서버 운영체제 사용자 이름이 아니라 hwpx-cowork 사용자 이름
  'pdf:get-username': (s) => s.user,
  'user:display-name': (s) => s.user,
  // Markdown 종이 꼴: 세션마다 기억만(GenOffice 는 공용 설정 파일에 쓴다)
  'markdown:get-theme': (s) => s.mdTheme || 'default',
  'markdown:set-theme': (s, theme) => (s.mdTheme = typeof theme === 'string' && /^[a-z-]{1,32}$/.test(theme) ? theme : 'default'),
};

const eventFor = (s) => ({
  sender: s.wc, senderFrame: { url: 'hwpx-cowork://genoffice' }, frameId: 0, processId: process.pid,
  reply: (ch, ...a) => s.wc.send(ch, ...a), returnValue: undefined,
});

host.on('send', (wcId, ch, args) => {
  for (const [sid, s] of sessions) if (s.wc.id === wcId) { try { process.send({ event: 'send', sid, ch, args }); } catch { /* 부모가 끊김 */ } }
});

// ── 대화상자 대역(electron.cjs dialog → host.als 문맥) ──
const crypto = require('node:crypto');
const picks = new Map();   // token → { resolve, timer }
const safeName = (n, fallback) => {
  const s = String(n || '').split(/[\\/]/).pop().replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '').slice(0, 120) || fallback;
  return /^(CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³])(\.|$)/i.test(s) ? `_${s}` : s;   // Windows 장치 이름(파일 대신 장치로 간다)
};
function dialogContext(s, sid, dialogs) {
  const ctx = { outputs: [] };
  if (dialogs?.save) {
    ctx.saveDialog = async (o) => {
      const ext = o.filters?.[0]?.extensions?.[0];
      let name = safeName(o.defaultPath, `export${ext ? `.${ext}` : ''}`);
      if (ext && !path.extname(name)) name += `.${ext}`;
      const dir = path.join(path.dirname(s.path), 'out', crypto.randomBytes(6).toString('hex'));
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, name);
      ctx.outputs.push(filePath);
      return { canceled: false, filePath };
    };
  }
  if (dialogs?.open) {
    // 브라우저에 파일 고르기를 맡긴다 — 사람이 고르면 서버가 세션 폴더 in/ 에 받아 두고 'picked' 로 경로를 알린다(5분 넘으면 취소)
    ctx.openDialog = (o) => new Promise((resolve) => {
      const props = o.properties || [];
      if (props.includes('openDirectory')) return resolve({ canceled: true, filePaths: [] });
      const token = crypto.randomBytes(12).toString('hex');
      const timer = setTimeout(() => { picks.delete(token); resolve({ canceled: true, filePaths: [] }); }, 5 * 60 * 1000);
      picks.set(token, { resolve, timer, sid });
      const exts = (o.filters || []).flatMap((f) => f.extensions || []).filter((e) => e && e !== '*');
      try { process.send({ event: 'pick', sid, token, multiple: props.includes('multiSelections'), accept: exts.map((e) => `.${e}`).join(','), title: String(o.title || '') }); }
      catch { clearTimeout(timer); picks.delete(token); resolve({ canceled: true, filePaths: [] }); }
    });
  }
  return ctx;
}

const need = (sid) => { const s = sessions.get(sid); if (!s) throw Object.assign(new Error('세션이 없습니다(닫혔거나 서버가 다시 시작됨)'), { code: 'NO_SESSION' }); return s; };

const OPS = {
  async open({ sid, app, path: file, user }) {
    const m = load(app);
    let view;
    if (app === 'slides') view = m.createSlidesView(file);
    else if (app === 'pdf') view = m.createPdfView(file);
    else if (app === 'markdown') view = m.createMarkdownView(file);
    else if (app === 'html') view = m.createHtmlView(file);
    else { view = m.createSheetsView({ includeAiHandlers: false, openingWorkbook: true }); m.queueWorkbookForView(view.webContents, file); }
    sessions.set(sid, { app, wc: view.webContents, path: file, user: user || '사용자' });
    return { wcId: view.webContents.id };
  },
  async invoke({ sid, ch, args = [], dialogs = null }) {
    const s = need(sid);
    if (SHELL[ch]) return SHELL[ch](s, ...args);
    const fn = host.handlers.get(ch);
    if (!fn) return null;
    const ctx = dialogContext(s, sid, dialogs);
    const result = await host.als.run(ctx, () => fn(eventFor(s), ...args));
    // 처리기가 저장 대화상자로 고른 자리에 쓴 파일 → 브라우저가 내려받는다
    for (const file of ctx.outputs) {
      if (fs.existsSync(file)) { try { process.send({ event: 'download', sid, file, name: path.basename(file) }); } catch { /* 부모가 끊김 */ } }
    }
    return result;
  },
  /** 브라우저가 고른 파일(서버가 세션 폴더 in/ 에 받아 둔 경로) — 없으면 취소 */
  async picked({ sid, token, paths = [] }) {
    const w = picks.get(token);
    if (!w || w.sid !== sid) return { ok: false };
    picks.delete(token); clearTimeout(w.timer);
    w.resolve(paths.length ? { canceled: false, filePaths: paths } : { canceled: true, filePaths: [] });
    return { ok: true };
  },
  async send({ sid, ch, args = [] }) {
    const s = need(sid);
    for (const fn of host.listeners.get(ch) || []) { try { fn(eventFor(s), ...args); } catch (e) { console.error(e); } }
    return null;
  },
  async media({ sid, url }) {
    need(sid);
    const scheme = String(url).split(':')[0];
    const fn = host.protocols.get(scheme);
    if (!fn) return { status: 404 };
    const res = await fn({ url: String(url), method: 'GET', headers: new Headers() });
    if (!res) return { status: 404 };
    const body = Buffer.from(await res.arrayBuffer());
    return { status: res.status, type: res.headers.get('content-type') || 'application/octet-stream', body };
  },
  async dirty({ sid }) {
    const s = need(sid);
    if (s.app === 'slides') return !!mods.slides.slidesIsDirty(s.wc.id);
    if (s.app === 'pdf') return !!mods.pdf.pdfIsDirty(s.wc.id);
    if (s.app === 'markdown') return !!mods.markdown.markdownIsDirty(s.wc.id);
    if (s.app === 'html') return !!mods.html.htmlIsDirty(s.wc.id);
    return mods.sheets.sheetsPendingEditCount(s.wc.id) > 0;
  },
  /** 화면 대신 저장(호스트 탭의 [반영] 앞) — Slides 는 save 처리기, PDF 는 화면에 저장을 시키고 기다린다 */
  async save({ sid }) {
    const s = need(sid);
    if (s.app === 'slides') return host.handlers.get('slides:save')(eventFor(s));
    if (s.app === 'pdf') return { ok: await mods.pdf.flushPdfSave(s.wc) };
    // Sheets·Markdown·HTML: 고친 내용은 화면이 들고 있다 — 화면(electron-renderer.js 다리)이 저장 요청 알림으로 저장한다
    throw new Error('이 편집기의 저장은 편집기 화면에서 합니다');
  },
  async close({ sid }) {
    const s = sessions.get(sid);
    if (s) { sessions.delete(sid); try { s.wc.destroy(); } catch { /* 이미 닫힘 */ } }
    return null;
  },
  async ping() { return { sessions: sessions.size, apps: Object.keys(mods) }; },
};

process.on('message', async (msg) => {
  if (!msg || msg.id == null) return;
  try {
    const fn = OPS[msg.op];
    if (!fn) throw new Error(`모르는 요청: ${msg.op}`);
    const result = await fn(msg);
    process.send({ id: msg.id, ok: true, result });
  } catch (e) {
    try { process.send({ id: msg.id, ok: false, error: { message: e?.message || String(e), code: e?.code || null } }); } catch { /* 부모가 끊김 */ }
  }
});
process.on('disconnect', () => process.exit(0));
process.on('uncaughtException', (e) => { console.error('[genoffice-host]', e); });
process.on('unhandledRejection', (e) => { console.error('[genoffice-host]', e); });
process.send({ event: 'ready' });
