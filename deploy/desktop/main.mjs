import { app, BrowserWindow, Menu, Notification, Tray, clipboard, dialog, ipcMain, nativeImage, nativeTheme, net, safeStorage, shell } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DesktopHost } from './host.mjs';
import { desktopPermission } from './permissions.mjs';
import { createBlockedCloseHandler } from './close-policy.mjs';
import { createServerTray } from './server-tray.mjs';
import { findCloudflared, installCloudflared } from './share.mjs';
import { savedMode, saveMode, modeFromArgs, relaunchArgs, personalTransport, savePersonalTransport, MODE_CHOICE, MODES, MODE_LABELS } from './mode.mjs';
import { RUNNER_AIS } from './runners.mjs';
import { officeFileArguments, openOfficeFile, OPENABLE_EXTENSIONS, isOpenable } from './office-files.mjs';
import { runPendingReset, requestReset } from './reset-profile.mjs';
import { checkInstaller, downloadInstaller, downloadUpdate } from './patch-update.mjs';
import { confirmStart, forgiveStart, installedList, startUpdates, takeReport, unconfirmedUpdate, undoAtNextStart } from './file-swap.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const product = 'HWPX Cowork';
const installedProduct = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8')).distribution !== 'portable';
app.setName(product);
if (process.platform === 'win32') app.setAppUserModelId(installedProduct ? 'kr.hwpx.cowork.desktop' : 'hwpx.cowork.office-tabs');
app.commandLine.removeSwitch('user-data-dir');
app.commandLine.removeSwitch('remote-debugging-port');
app.commandLine.removeSwitch('remote-debugging-pipe');
const githubRepository = 'https://github.com/nagmint12/hwpxcowork';
// New verification instances always start in a fresh directory. Join only
// forwards files to a running verification instance. Resume requires a one-use token.
const verificationFlags = ['--verification-profile', '--verification-join', '--verification-resume'];
const requestedVerification = verificationFlags.filter(flag => process.argv.includes(flag));
if (requestedVerification.length > 1) throw Error('한 가지 검증 실행 옵션만 지정해 주세요.');
const verificationFlag = requestedVerification[0];
const verificationAt = verificationFlag ? process.argv.indexOf(verificationFlag) : -1;
const verificationJoin = verificationFlag === '--verification-join';
const defaultProfile = path.join(app.getPath('appData'), installedProduct ? 'Hwpx Cowork' : 'Hwpx Cowork Office Tabs');
let profile = defaultProfile;
if (verificationAt >= 0) {
  const directory = process.argv[verificationAt + 1];
  if (!directory || !path.isAbsolute(directory)) throw Error('검증에는 절대경로의 프로필 폴더가 필요합니다.');
  const marker = path.join(directory, '.office-tabs-verification');
  const resume = path.join(directory, '.office-tabs-relaunch');
  if (verificationFlag === '--verification-profile') {
    if (fs.existsSync(directory)) throw Error('검증에는 아직 없는 새 프로필 폴더가 필요합니다.');
    fs.mkdirSync(directory, { mode: 0o700 });
    fs.writeFileSync(marker, 'office-tabs', { mode: 0o600 });
  } else {
    if (!fs.existsSync(marker) || fs.readFileSync(marker, 'utf8') !== 'office-tabs') throw Error('HWPX Cowork 검증 실행에서 만든 프로필을 지정해 주세요.');
    if (!verificationJoin) {
      const token = process.argv[verificationAt + 2];
      if (!token || !fs.existsSync(resume) || fs.readFileSync(resume, 'utf8') !== token) throw Error('검증 앱 재시작을 확인할 수 없습니다.');
      fs.unlinkSync(resume);
    }
  }
  profile = fs.realpathSync(directory);
  if (!verificationJoin) {
    app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
    app.commandLine.appendSwitch('remote-debugging-port', '0');
  }
}
const sessionData = installedProduct ? profile : path.join(profile, 'browser');
fs.mkdirSync(sessionData, { recursive: true, mode: 0o700 });
app.setPath('userData', profile);
app.setPath('sessionData', sessionData);
// [hwpx-cowork] 2026-12-02 (0.7.1) 모든 사용 내역 초기화 — 옮겨 보관만 하고 지우지 않는다(reset-profile.mjs)
let resetReport = null;
// [hwpx-cowork] GitHub 업데이트(받기 patch-update.mjs · 넣기 file-swap.mjs) — 설치한 앱에서만. 시험은 HWPX_COWORK_PATCH_REPO 로 다른 주소(서명은 그대로 검사)
const patchRepo = process.env.HWPX_COWORK_PATCH_REPO || githubRepository;
const patchesOn = app.isPackaged && installedProduct && (verificationAt < 0 || Boolean(process.env.HWPX_COWORK_PATCH_REPO));
const payloadDir = path.join(process.resourcesPath, 'payload', 'app');
let patchBusy = false; let patchNote = null; let installerStop = null; let downloading = null;   // downloading = { what, percent } 받는 중
let waitingSince = Date.now(); let failureShown = false;   // 여는 중(함께 쓰기는 서버를 켜는 중)이 시작된 때 · '열지 못했습니다' 창이 떠 있음
let startup = '';   // 이번 시작: 'opening'(여는 중) → 'opened'(화면이 열림) → 'confirmed'(함께 쓰기의 서버가 켜짐) | 'failed'. 다른 창에 넘기고 끝나는 실행은 ''
let editor; let runnerWin; let host; let quitting = false; let quittingNow = false; let mode = 'personal'; let shareBusy = false;
let serverTray;
let switchOnQuit = null;
function showEditor() {
  if (!editor || editor.isDestroyed()) return;
  if (editor.isMinimized()) editor.restore();
  editor.show();
  editor.focus();
}
const mac = process.platform === 'darwin';
const TITLES = { personal: `${product} · 내 문서`, shared: `${product} · 공동 작업`, runner: `${product} · AI 실행기` };
// [사용 방식] 메뉴(2026-12-02 (3)): 메뉴 이름에 지금 방식, 맨 위 설명 한 줄, 고르는 항목
const MODE_SHORT = { personal: '혼자 쓰기', shared: '함께 쓰기', runner: 'AI 실행기만' };
const MODE_NOW = { personal: '지금: 혼자 쓰기 — 이 PC에서 나만 씁니다', shared: '지금: 함께 쓰기 — 이 PC가 서버이고 참여자가 접속합니다', runner: '지금: AI 실행기만 — 다른 서버의 AI 작업을 처리합니다' };
const MODE_PICK = { personal: '혼자 쓰기 — 이 PC에서 나만 사용', shared: '함께 쓰기 — 이 PC를 서버로 열어 여러 사람과 사용', runner: 'AI 실행기만 — 다른 서버에 내 AI만 연결' };
const SWITCH_QUESTION = { personal: '혼자 쓰기(개인용)로 바꿀까요?', shared: '여러 사람과 함께 쓰기(공동 작업용)로 바꿀까요?', runner: 'AI 실행기만 쓰는 방식으로 바꿀까요?' };
const ownFile = file => pathToFileURL(path.join(here, file)).href;
// 창 바탕(2026-11-18): 흰색, 어두운 테마면 검은색 — '여는 중' 화면(loading.html)·실행기 창과 같은 색
const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#000000' : '#ffffff');
// 앱 아이콘(scripts/make-icons.mjs) — 처음 실행의 운영 방식 고르기 창에 쓴다
const appIcon = () => { try { const i = nativeImage.createFromPath(path.join(here, 'app-icon.png')); return i.isEmpty() ? undefined : i; } catch { return undefined; } };
const localPage = url => {
  try { const u = new URL(url); return !u.username && !u.password && u.protocol === 'http:' && (host?.portless ? u.origin === 'http://localhost'
    : !!host?.port && ['localhost', '127.0.0.1'].includes(u.hostname) && Number(u.port) === host.port); } catch { return false; }
};
let officeReady = false;
let officeEpoch = 0;
let officeLeaving = false;
let approvedClose = false;
let pendingSave = null;
let pendingReceipt = null;
let officePickerOpen = false;
let fileOperation = Promise.resolve();
let reopenForFiles = false;
const args = process.argv.slice(app.isPackaged ? 1 : 2);
if (verificationAt >= 0) args.splice(args.indexOf(verificationFlag), verificationFlag === '--verification-resume' ? 3 : 2);
const pendingFiles = officeFileArguments(args, process.cwd());
function isOfficePage(url) { return localPage(url) && new URL(url).pathname === '/'; }
function officeFrame() {
  if (!editor || editor.isDestroyed() || editor.webContents.isDestroyed()) return null;
  const frame = editor.webContents.mainFrame;
  return frame && !frame.detached && isOfficePage(frame.url) ? frame : null;
}
function isOfficeSender(event) {
  const frame = officeFrame();
  return frame && event.sender === editor.webContents && event.senderFrame === frame;
}
function sendOfficeCommand(command) {
  if (officeReady && !officeLeaving) officeFrame()?.send('office-tabs:command', command);
}
ipcMain.on('office-tabs:ready', event => {
  if (!isOfficeSender(event)) return;
  officeReady = true;
  refreshMenus();
  drainOfficeFiles();
});
ipcMain.on('office-tabs:closed-preparation', (event, token, saved) => {
  if (isOfficeSender(event) && pendingSave?.token === token) pendingSave.finish(saved === true);
});
ipcMain.on('office-tabs:file-received', (event, token) => {
  if (isOfficeSender(event) && pendingReceipt?.token === token) pendingReceipt.finish(true);
});
ipcMain.on('office-tabs:pick-files', event => {
  if (isOfficeSender(event)) void chooseOfficeFiles().catch(showError);
});
ipcMain.on('office-tabs:application-menu', (event, position) => {
  if (!isOfficeSender(event) || !editor.isFocused()) return;
  const { width, height } = editor.getContentBounds();
  const zoom = editor.webContents.getZoomFactor();
  const options = { window: editor };
  if (Number.isFinite(position?.x) && Number.isFinite(position?.y)) {
    const x = Math.round(position.x * zoom);
    const y = Math.round(position.y * zoom);
    if (x >= 0 && x < width && y >= 0 && y < height) Object.assign(options, { x, y });
  }
  Menu.getApplicationMenu()?.popup(options);
});
// 2026-12-02 웹 앱 아이콘 메뉴의 [실행기 관리] = Alt 메뉴 [AI → 실행기 관리…] 와 같은 창
ipcMain.on('office-tabs:runners', event => {
  if (isOfficeSender(event) && host?.state.aiSupported === true) showRunners();
});
// 2026-12-02 (0.7.1) 관리자 화면 [모든 사용 내역 초기화] — 앱이 직접 확인 창을 띄우고, 확인하면 표지를 남겨 다시 시작한다(옮기기는 다음 실행 맨 앞 runPendingReset)
ipcMain.handle('office-tabs:reset-all', async event => {
  if (!isOfficeSender(event) || quitting) return { cancelled: true };
  const { response } = await dialog.showMessageBox(editor, { type: 'warning', title: product, noLink: true, defaultId: 0, cancelId: 0,
    message: '모든 사용 내역을 초기화할까요?',
    detail: '이 PC 앱의 사용자·로그인·접속 토큰, 서버 설정, 연결한 PC 폴더 목록, 문서함 기록, AI 실행기 설정을 처음 상태로 되돌립니다.\n\n'
      + '이 앱 서버에 저장된 문서와 기록도 목록에서 사라집니다. 지우지는 않고 앱 설정 폴더 안 reset-backup-<시각> 폴더로 옮겨 보관합니다.\n'
      + 'PC 폴더의 파일은 지우지 않습니다(연결만 끊습니다). Codex·Claude 같은 AI 구독 로그인은 그대로입니다.\n\n'
      + '앱이 다시 시작되고 사용 방식 고르기부터 시작합니다.',
    buttons: ['취소', '초기화하고 다시 시작'] });
  if (response !== 1) return { cancelled: true };
  requestReset(profile);
  switchOnQuit = () => {};   // before-quit 이 서버·실행기를 정상 종료한 뒤 다시 시작한다
  setImmediate(() => app.quit());
  return { started: true };
});

async function saveBeforeLeaving(action) {
  if (officeLeaving) return;
  const frame = officeFrame();
  if (!officeReady || !frame) { action(); return; }
  officeLeaving = true;
  refreshMenus();
  await fileOperation;
  const token = randomUUID();
  const saved = officeReady && frame === officeFrame() && await new Promise(resolve => {
    const finish = ok => { clearTimeout(timer); pendingSave = null; resolve(ok); };
    const timer = setTimeout(() => {
      try { if (frame === officeFrame()) frame.send('office-tabs:cancel-close', token); } catch { /* 창이 닫혔다 */ }
      finish(false);
      showError(Error('문서 저장을 확인하고 다시 시도해 주세요.'));
    }, 120000);
    pendingSave = { token, finish };
    try { frame.send('office-tabs:prepare-close', token); }
    catch { finish(false); }
  });
  officeLeaving = false;
  if (saved && frame === officeFrame() && officeReady) action();
  else { switchOnQuit = null; drainOfficeFiles(); }
  refreshMenus();
}

function enqueueOfficeFiles(filePaths) {
  if (filePaths.length && (officeLeaving || quitting)) reopenForFiles = true;
  pendingFiles.push(...filePaths);
  if (mode === 'runner') { void offerPersonalForFiles().catch(showError); return; }
  drainOfficeFiles();
}

// 'AI 실행기만' 방식에는 편집기가 없다 — 더블클릭한 문서를 말없이 버리지 않고 혼자 쓰기로 바꿔 열지 묻는다(2026-12-22)
let offeringPersonal = false;
async function offerPersonalForFiles() {
  if (mode !== 'runner' || offeringPersonal || quitting || !pendingFiles.length || !editor || editor.isDestroyed()) return;
  offeringPersonal = true;
  try {
    const { response } = await dialog.showMessageBox(editor, { type: 'question', message: "혼자 쓰기로 바꿔 문서를 열까요?",
      detail: `지금은 AI 실행기만 쓰는 방식이라 문서를 열 수 없습니다.\n\n${pendingFiles.map(file => path.basename(file)).slice(0, 5).join('\n')}\n\n앱을 다시 시작합니다. 켜 둔 AI 실행기는 정상 종료합니다.`,
      buttons: ['취소', '바꾸고 열기'], defaultId: 1, cancelId: 0, noLink: true });
    if (response !== 1) { pendingFiles.length = 0; return; }
    switchOnQuit = () => saveMode(app.getPath('userData'), 'personal');
    app.quit();
  } finally { offeringPersonal = false; }
}

// Windows 는 앱이 스스로 기본 앱이 되지 못하게 한다 — 설정의 기본 앱 화면을 열어 사용자가 고른다(설치 때 등록: deploy/installer/update.nsh)
async function openDefaultApps() {
  const { response } = await dialog.showMessageBox(editor, { type: 'info', message: 'HWPX·HWP 파일을 이 앱으로 열기',
    detail: `Windows 설정의 [기본 앱]을 엽니다. .hwpx와 .hwp에서 ${product}를 고르면 더블클릭으로 열립니다.\n\n파일을 마우스 오른쪽 단추로 누르고 [연결 프로그램] → [다른 앱 선택]에서 골라도 됩니다.`,
    buttons: ['취소', '설정 열기'], defaultId: 1, cancelId: 0, noLink: true });
  if (response === 1) await shell.openExternal(`ms-settings:defaultapps?registeredAppUser=${encodeURIComponent('Hwpx Cowork')}`);
}

// 브라우저 확장 — 웹 스토어에 올리기 전에는 설치 폴더에 함께 든 확장 폴더를 사용자가 직접 넣는다
const browserExtension = () => path.join(payloadDir, 'integrations', 'browser-open', 'extension');
async function showBrowserExtension() {
  const { response } = await dialog.showMessageBox(editor, { type: 'info', message: '크롬·Brave에서 받은 문서를 새 탭에서 열기',
    detail: '1. 브라우저 주소창에 chrome://extensions를 입력합니다(Brave는 brave://extensions).\n2. [개발자 모드]를 켭니다.\n3. [압축해제된 확장 프로그램을 로드합니다]를 누르고 [폴더 열기]로 열리는 extension 폴더를 고릅니다.\n\n그다음부터 HWPX·HWP 문서를 받으면 [Cowork로 열기] 알림이 나타납니다.',
    buttons: ['닫기', '폴더 열기'], defaultId: 1, cancelId: 0, noLink: true });
  if (response === 1) shell.showItemInFolder(browserExtension());
}

function drainOfficeFiles() {
  if (!officeReady || officeLeaving || !pendingFiles.length || !officeFrame()) return;
  const selected = pendingFiles.splice(0);
  reopenForFiles = false;
  fileOperation = fileOperation.then(() => deliverOfficeFiles(selected)).catch(showError);
}

function sendOfficeFileReceipt(frame) {
  const token = randomUUID();
  return new Promise(resolve => {
    const finish = ok => { clearTimeout(timer); pendingReceipt = null; resolve(ok); };
    const timer = setTimeout(() => finish(false), 300000);
    pendingReceipt = { token, finish };
    try { frame.send('office-tabs:file-end', token); }
    catch { finish(false); }
  });
}

async function deliverOfficeFiles(selected) {
  const frame = officeFrame();
  if (!officeReady || !frame) { pendingFiles.unshift(...selected); return; }
  const epoch = officeEpoch;
  const available = () => officeReady && !quitting && officeEpoch === epoch && frame === officeFrame();
  const batch = randomUUID();
  const errors = [];
  let index = 0;
  for (; index < selected.length; index++) {
    if (!available()) break;
    const filePath = selected[index];
    let file;
    let started = false;
    let complete = false;
    try {
      file = await openOfficeFile(filePath);
      if (!available()) break;
      // path(2026-12-22) — 혼자 쓰기면 서버가 이 PC 파일과 문서를 이어 고친 내용을 원본에 저장한다(web/app.js importFiles → /api/local/open)
      frame.send('office-tabs:file-start', { path: filePath, name: file.name, source: file.source, size: file.size, batch, index, total: selected.length });
      started = true;
      let sent = 0;
      for await (const chunk of file.stream()) {
        if (!available()) break;
        frame.send('office-tabs:file-chunk', chunk);
        sent += chunk.length;
      }
      complete = sent === file.size;
      if (available() && !complete) throw Error('파일을 읽는 동안 크기가 바뀌었습니다.');
    } catch (error) {
      errors.push(`${path.basename(filePath)}\n${error.code ? '파일을 읽을 수 없습니다.' : error.message}`);
    } finally {
      if (file) await file.close();
      if (started && !complete && available()) frame.send('office-tabs:file-end', null);
    }
    if (complete && available() && !await sendOfficeFileReceipt(frame)) {
      if (!available()) break;
      errors.push(`${path.basename(filePath)}\n편집기가 파일 열기 완료를 확인하지 못했습니다. 남은 파일을 다시 선택해 주세요.`);
      index = selected.length;
    }
  }
  if (!available()) {
    if (!quitting) {
      pendingFiles.unshift(...selected.slice(index));
      drainOfficeFiles();
    }
    return;
  }
  if (errors.length) await dialog.showMessageBox(editor, { type: 'error', message: '일부 문서를 열지 못했습니다.', detail: errors.join('\n\n') });
}

async function chooseOfficeFiles() {
  if (!officeReady || officeLeaving || officePickerOpen || !officeFrame()) return;
  officePickerOpen = true;
  try {
    const result = await dialog.showOpenDialog(editor, { title: '파일 열기', properties: ['openFile', 'multiSelections'], filters: [{ name: '문서', extensions: OPENABLE_EXTENSIONS }, { name: '한글 문서', extensions: ['hwpx', 'hwp'] }, { name: 'Word·PowerPoint·Excel·PDF', extensions: ['docx', 'pptx', 'xlsx', 'pdf'] }, { name: 'Markdown·HTML', extensions: ['md', 'markdown', 'html', 'htm'] }] });
    if (!result.canceled) enqueueOfficeFiles(result.filePaths);
  } finally { officePickerOpen = false; }
}
// '다른 서버' 토큰 보관(2026-11-17): Electron safeStorage — Windows 는 사용자 계정 DPAPI, Mac 은 키체인. 평문 저장으로 물러서지 않는다(runners.mjs)
const vault = {
  available() {
    try { return safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend?.() === 'basic_text'); }
    catch { return false; }
  },
  encrypt: text => safeStorage.encryptString(text).toString('base64'),
  decrypt: sealed => safeStorage.decryptString(Buffer.from(String(sealed), 'base64')),
};
let openDesktopDrive;
function guardNavigation(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (localPage(win.webContents.getURL()) && openDesktopDrive?.(win, url)) return { action: 'deny' };
    if (host?.portless && localPage(url)) return { action: 'allow', overrideBrowserWindowOptions: {
      parent: win, webPreferences: { session: win.webContents.session, preload: path.join(here, 'editor-preload.cjs'),
        additionalArguments: ['--hwpx-personal-stdio'], sandbox: true, contextIsolation: true, nodeIntegration: false },
    } };
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-create-window', child => guardNavigation(child));
  win.webContents.on('will-navigate', (event, url) => {
    if (!localPage(url) && url !== ownFile('loading.html') && !(mode === 'shared' && url === ownFile('server-console.html'))) event.preventDefault();
  });
}
function guardWindow(win) {
  guardNavigation(win);
  win.webContents.session.setPermissionCheckHandler((contents, permission, origin, details) => desktopPermission(win.webContents, contents, permission, origin, details, host?.port, host?.portless));
  win.webContents.session.setPermissionRequestHandler((contents, permission, callback, details) => callback(desktopPermission(win.webContents, contents, permission, details?.requestingUrl, details, host?.port, host?.portless)));
}
function routePersonalEditor(session) {
  session.protocol.handle('http', async req => {
    if (new URL(req.url).origin !== 'http://localhost') return session.fetch(req, { bypassCustomProtocolHandlers: true });
    if (!host?.pipe) return new Response(null, { status: 503 });
    const origin = req.headers.get('origin');
    if (origin && origin !== 'http://localhost') return new Response(null, { status: 403 });
    return host.fetch(req.url, { method: req.method, headers: req.headers, signal: req.signal,
      ...(req.body ? { body: req.body, duplex: 'half' } : {}) });
  });
}
// ── AI 실행기 창(runners.html) — 혼자/함께 쓰기는 편집기 위의 작은 창, AI 실행기만 방식은 앱의 첫 창 ──
const runnerPage = () => (mode === 'runner' ? editor : runnerWin);
function showRunners() {
  if (!host) return;
  if (mode === 'runner') { if (editor && !editor.isDestroyed()) { if (editor.isMinimized()) editor.restore(); editor.show(); editor.focus(); } return; }
  if (runnerWin && !runnerWin.isDestroyed()) { runnerWin.focus(); return; }
  runnerWin = new BrowserWindow({ title: 'AI 실행기', parent: editor, width: 780, height: 720, minWidth: 560, minHeight: 480, autoHideMenuBar: true, backgroundColor: windowBackground(),
    webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  runnerWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  runnerWin.webContents.on('will-navigate', e => e.preventDefault());
  runnerWin.on('closed', () => { runnerWin = null; });
  void runnerWin.loadFile(path.join(here, 'runners.html'));
}
function runnerState() {
  const s = host.snapshot();
  return { mode, modeLabel: MODE_LABELS[mode], place: host.place, phase: s.phase, aiSupported: s.aiSupported, aiSupportMessage: s.aiSupportMessage,
    ais: Object.entries(RUNNER_AIS).map(([id, k]) => ({ id, label: k.label, account: k.account, managed: k.managed, mcp: k.mcp, command: k.command })),
    ...host.runners.snapshot() };
}
let pushQueued = false;
function pushRunnerState() {
  if (pushQueued) return;
  pushQueued = true;
  setTimeout(() => {
    pushQueued = false;
    if (!host) return;
    const page = runnerPage();
    if (page && !page.isDestroyed()) page.webContents.send('desktop-state', runnerState());
    refreshMenus();
  }, 80);
}
async function startAutoRunners(scope = 'all') {
  if (!host || quitting) return;
  const failed = await host.runners.startAuto(scope).catch(() => []);
  if (failed.length && !quitting) showRunners();   // 로그인이 풀렸거나 서버가 없으면 실행기 창에서 오류를 보인다
}
async function connectFolder() {
  if (host?.state.phase !== 'ready' || mode !== 'personal' || officeLeaving) return;
  const selected = await dialog.showOpenDialog(editor, { title: '문서가 있는 폴더 연결', properties: ['openDirectory', 'multiSelections'] });
  if (selected.canceled) return;
  try { for (const folder of selected.filePaths) await host.linkFolder(folder); }
  catch (error) { await dialog.showMessageBox(editor, { type: 'error', message: '폴더를 연결하지 못했습니다.', detail: error.message }); }
  finally { sendOfficeCommand('refresh-library'); }
}
let menuKey = '';
// 업데이트는 app/package.json 도 바꾸지만 앱 본체가 그대로면 다시 시작하지 않는다 — Electron 이 켤 때 읽은 app.getVersion() 대신 설치된 목록을 본다
const appVersion = () => (patchesOn && installedList(process.resourcesPath)?.version) || app.getVersion();
async function showAbout(window) {
  const options = {
    type: 'info', title: app.getName(), message: app.getName(),
    detail: `${appVersion()}\n\n${githubRepository}`,
    buttons: ['GitHub 바로가기', '확인'], defaultId: 1, cancelId: 1, noLink: true,
  };
  const { response } = await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
  if (response === 0) await shell.openExternal(githubRepository);
}
function refreshMenus() {
  const s = host?.snapshot() || {};
  const key = `${s.phase}|${s.share}|${s.aiSupported}|${(host?.runners.running() || 0) > 0}|${shareBusy}|${officeReady}|${officeLeaving}`;
  if (key !== menuKey) { menuKey = key; menus(); }
}
function menus() {
  const state = host?.snapshot() || {};
  const shared = mode === 'shared'; const personal = mode === 'personal';
  const tabs = officeReady && !officeLeaving;
  const editorCommand = command => (_item, window) => { if (window === editor) sendOfficeCommand(command); };
  const running = host?.runners.running() || 0;
  // 메뉴(2026-12-02 사용자 지시 '필요한 것만 깔끔하게'): 파일·보기·AI·사용 방식(지금 방식)·도움말.
  // 예전 '개인 연결'(포트 없이 편집(stdio)·브라우저 연결(127.0.0.1) 고르기)은 사용자가 뜻을 알 수 없어 뺐다 — 저장된 연결 방식은
  // 그대로 쓰고(personal-connection.json), '기본 브라우저에서 열기'는 보기에, MCP 설정 복사는 그 방식에서만 AI 메뉴에 둔다.
  // 제품 이름 메뉴(맥 꼴)의 튜토리얼·정보·운영 방식은 도움말로 옮겼다. 맥은 앱 메뉴(가리기·종료)를 따로 둔다.
  // 2026-12-02 (2) 사용자 지시 '편집 메뉴 전체 삭제': Windows·Linux 는 Chromium 이 입력칸·편집기의 Ctrl+Z·Y·X·C·V·A 를 메뉴 없이 처리한다
  // (편집 메뉴 항목은 그 단축키를 다시 적어 둔 것뿐이었다). 맥은 Cmd 단축키가 메뉴를 거쳐야 동작하므로 편집 메뉴를 남긴다.
  // 차례는 자주 쓰는 순서(파일 → 보기 → AI → 사용 방식 → 도움말), MCP 설정 복사는 AI 연결이라 도움말에서 AI 로, 사용 설명서는 도움말 맨 위에 더했다.
  const quit = { role: 'quit', label: mac ? `${product} 종료` : '끝내기' };
  const runnerItems = state.aiSupported === true || mode === 'runner';
  const mcpCopy = personal && !!host?.portless;
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ label: product, submenu: [
      { label: `${product} 정보`, click: (_item, window) => void showAbout(window).catch(showError) }, { type: 'separator' },
      { role: 'hide', label: '가리기' }, quit] }] : []),
    { label: '파일', submenu: [
      { label: '새 문서…', accelerator: 'CmdOrCtrl+N', visible: mode !== 'runner', enabled: tabs, click: editorCommand('new-document') },
      { label: '파일 열기…', accelerator: 'CmdOrCtrl+O', visible: mode !== 'runner', enabled: tabs, click: (_item, window) => {
        if (window === editor) void chooseOfficeFiles().catch(showError);
      } },
      { label: '문서 폴더 연결…', accelerator: 'CmdOrCtrl+Shift+O', visible: personal, enabled: tabs, click: (_item, window) => {
        if (window === editor) void connectFolder();
      } },
      { label: '더블클릭으로 열기 설정…', visible: process.platform === 'win32' && installedProduct && mode !== 'runner', click: () => void openDefaultApps().catch(showError) },
      { label: '브라우저 확장 넣기…', visible: process.platform === 'win32' && installedProduct && mode !== 'runner' && fs.existsSync(browserExtension()), click: () => void showBrowserExtension().catch(showError) },
      { type: 'separator', visible: mode !== 'runner' },
      { label: '탭 닫기', accelerator: 'CmdOrCtrl+W', enabled: !officeLeaving, click: (_item, window) => {
        if (window === editor && mode !== 'runner') sendOfficeCommand('close-tab');
        else window?.close();
      } },
      ...(mac ? [] : [{ type: 'separator' }, quit]),
    ] },
    ...(mac ? [{ label: '편집', submenu: [{ role: 'undo', label: '실행 취소' }, { role: 'redo', label: '다시 실행' }, { type: 'separator' }, { role: 'cut', label: '잘라내기' }, { role: 'copy', label: '복사' }, { role: 'paste', label: '붙여넣기' }, { role: 'selectAll', label: '모두 선택' }] }] : []),
    { label: '보기', submenu: [
      { label: '문서함', accelerator: 'CmdOrCtrl+Shift+L', visible: mode !== 'runner', enabled: tabs, click: editorCommand('library') },
      { label: '다음 탭', accelerator: 'Ctrl+Tab', visible: mode !== 'runner', enabled: tabs, click: editorCommand('next-tab') },
      { label: '이전 탭', accelerator: 'Ctrl+Shift+Tab', visible: mode !== 'runner', enabled: tabs, click: editorCommand('previous-tab') },
      { type: 'separator', visible: mode !== 'runner' },
      { role: 'zoomIn', label: '확대' }, { role: 'zoomOut', label: '축소' }, { role: 'resetzoom', label: '원래 크기' },
      { role: 'togglefullscreen', label: '전체 화면' },
      { type: 'separator' },
      { label: '새로고침', accelerator: 'CmdOrCtrl+R', click: (_item, window) => {
        if (window === editor) void saveBeforeLeaving(() => window.webContents.reload());
        else window?.webContents.reload();
      } },
      { label: '기본 브라우저에서 열기', visible: personal && !host?.portless, enabled: state.phase === 'ready' && !!host?.port, click: () => void openPersonalBrowser().catch(showError) },
    ] },
    { label: 'AI', visible: runnerItems || mcpCopy, submenu: [
      { label: '실행기 관리…', visible: runnerItems, click: showRunners },
      { label: '실행기 모두 끄기', visible: runnerItems, enabled: running > 0, click: () => void host?.runners.stopAll().catch(showError) },
      { type: 'separator', visible: runnerItems && mcpCopy },
      { label: 'AI 앱의 MCP 설정 복사…', visible: mcpCopy, enabled: state.phase === 'ready', click: () => void copyMcpConfig() },
    ] },
    // 2026-12-02 (3) 사용자 지시: '함께 쓰기' 메뉴와 도움말의 '사용 방식 바꾸기'를 하나로 — 메뉴 이름에 지금 방식을 보여 혼자 쓰는 중인지 바로 알게 한다.
    // 방식 고르기(라디오) + 함께 쓰기일 때만 참여자·서버·외부 접속 항목.
    { label: `사용 방식(${MODE_SHORT[mode] || MODE_SHORT.personal})`, submenu: [
      { label: MODE_NOW[mode] || MODE_NOW.personal, enabled: false },
      { type: 'separator' },
      ...MODES.map(m => ({ label: MODE_PICK[m], type: 'radio', checked: m === mode, enabled: !officeLeaving,
        click: () => { if (m !== mode) void switchMode(m).finally(() => { menuKey = ''; refreshMenus(); }); } })),
      { type: 'separator', visible: shared },
      { label: '참여자 관리…', visible: shared, enabled: !officeLeaving && state.phase === 'ready', click: openAdmin },
      { label: '서버 관리', visible: shared, enabled: !officeLeaving, click: () => void saveBeforeLeaving(() => void editor?.loadFile(path.join(here, 'server-console.html')).catch(showError)) },
      { type: 'separator', visible: shared && state.shareSupported === true },
      { label: '외부 접속 열기…', visible: shared && state.shareSupported === true, enabled: state.phase === 'ready' && !['opening', 'on'].includes(state.share) && !shareBusy, click: () => void openShare() },
      { label: '외부 접속 주소 복사', visible: shared && state.share === 'on', click: copyShare },
      { label: '외부 접속 닫기', visible: shared && ['opening', 'on'].includes(state.share), click: () => void host?.closeShare().catch(showError) },
    ] },
    { label: '도움말', submenu: [
      { label: '사용 설명서', accelerator: 'F1', visible: mode !== 'runner', enabled: tabs, click: editorCommand('help') },
      { label: '튜토리얼', visible: mode !== 'runner', enabled: tabs, click: editorCommand('tutorial') },
      { label: '소개 영상', visible: mode !== 'runner', enabled: tabs, click: editorCommand('intro') },
      { type: 'separator', visible: mode !== 'runner' },
      { label: '업데이트 확인…', click: () => patchesOn ? void checkForPatch({ quiet: false }) : void shell.openExternal(`${githubRepository}/releases/latest`).catch(showError) },
      ...(mac ? [] : [{ type: 'separator' }, { label: `${product} 정보`, click: (_item, window) => void showAbout(window).catch(showError) }]),
    ] },
  ]));
}
async function switchMode(next) {
  if (!MODES.includes(next) || next === mode) return;
  const { response } = await dialog.showMessageBox(editor, { type: 'question', message: SWITCH_QUESTION[next],
    detail: '앱을 다시 시작합니다. 방식마다 문서와 설정은 따로 보관되며 지워지지 않습니다. 켜 둔 AI 실행기는 정상 종료합니다.', buttons: ['취소', '바꾸고 다시 시작'], defaultId: 1, cancelId: 0, noLink: true });
  if (response !== 1) return;
  switchOnQuit = () => saveMode(app.getPath('userData'), next);
  app.quit();
}
async function changeTransport(next) {
  if ((next === 'stdio') === host.portless) return;
  const { response } = await dialog.showMessageBox(editor, { type: 'question', message: next === 'stdio' ? '포트 없이 다시 열까요?' : '127.0.0.1 서버로 다시 열까요?',
    detail: '현재 문서함, 연결 폴더, AI 검토 설정을 그대로 사용합니다.', buttons: ['취소', '저장 후 다시 열기'], defaultId: 1, cancelId: 0 });
  if (response !== 1) { menus(); return; }
  switchOnQuit = () => savePersonalTransport(host.userdata, next);
  app.quit();
}
async function openPersonalBrowser() {
  if (mode !== 'personal' || host?.portless || host?.state.phase !== 'ready' || !host.port) return;
  const token = host.freshToken();
  if (!token) throw Error('개인 문서함 접속 정보를 확인하지 못했습니다.');
  await shell.openExternal(`http://127.0.0.1:${host.port}/?teaser=0#/t/${encodeURIComponent(token)}`);
}
async function copyMcpConfig() {
  const { response } = await dialog.showMessageBox(editor, { type: 'info', message: '어느 형식으로 복사할까요?',
    detail: '개인용 앱을 열어 둔 상태에서 로컬 AI 클라이언트의 MCP 설정에 붙여 넣으세요. 같은 문서함과 편집 검토 규칙을 사용합니다.',
    buttons: ['Codex (TOML)', 'MCP 설정 (JSON)', '취소'], defaultId: 0, cancelId: 2 });
  const args = [path.join(host.payload, 'server/personal-stdio.js'), '--profile', host.userdata];
  const name = installedProduct ? 'hwpx_personal' : 'hwpx_office_tabs';
  if (response === 0) clipboard.writeText(`[mcp_servers.${name}]\ncommand = ` + JSON.stringify(host.node) + '\nargs = ' + JSON.stringify(args) + '\n');
  if (response === 1) clipboard.writeText(JSON.stringify({ mcpServers: { [name]: { command: host.node, args } } }, null, 2));
}
function consoleState() {
  const { phase, message, share, shareUrl, shareSupported, aiSupported } = host.snapshot();
  return { phase, message, share, shareUrl, shareSupported, aiSupported, address: host.port ? host.origin : '' };
}
ipcMain.handle('server-console-action', async (event, action) => {
  if (mode !== 'shared' || !editor || event.sender !== editor.webContents || event.senderFrame !== editor.webContents.mainFrame ||
      event.senderFrame.url !== ownFile('server-console.html')) throw Error('공동 작업 서버 관리 화면에서 실행하세요.');
  try {
    const phase = host.state.phase;
    if (action === 'start' && ['stopped', 'error'].includes(phase)) { await host.start(); void startAutoRunners('local'); }
    if (action === 'stop' && ['ready', 'stop-error'].includes(phase)) await host.stopService();
    if (action === 'open' && phase === 'ready') await editor.loadURL(host.origin + '/?teaser=0#/t/' + encodeURIComponent(host.freshToken()));
    if (action === 'ai') showRunners();
    if (action === 'copy') copyShare();
    if (action === 'share' && phase === 'ready') { if (host.state.share === 'on') await host.closeShare(); else await openShare(); }
    return { state: consoleState() };
  } catch (error) { return { error: error.message, state: consoleState() }; }
});
function openAdmin() {
  if (!host?.port) return;
  const frame = officeFrame();
  if (frame) void frame.executeJavaScript("location.hash = '#/admin'").catch(showError);
  else void editor?.loadURL(`http://localhost:${host.port}/#/admin`).catch(showError);
}
function copyShare() { const url = host?.snapshot().shareUrl; if (url) clipboard.writeText(url + '/'); }
async function openShare() {
  if (shareBusy || !host) return;
  shareBusy = true; menus();
  try {
    let exe = findCloudflared(host.userdata);
    if (!exe) {
      const { response } = await dialog.showMessageBox(editor, { type: 'question', message: '외부 접속 프로그램을 받을까요?',
        detail: '다른 PC에서 접속할 주소를 만들려면 Cloudflare의 무료 터널 프로그램(cloudflared, 약 60MB)이 필요합니다. 계정은 필요 없습니다.\n\nCloudflare 공식 배포 파일을 받아 서명을 확인한 뒤 이 앱의 설정 폴더에만 둡니다.',
        buttons: ['취소', '받기'], defaultId: 1, cancelId: 0, noLink: true });
      if (response !== 1) return;
      host.publish({ message: 'cloudflared를 받는 중입니다…' });
      exe = await installCloudflared(host.userdata);
    }
    const { response } = await dialog.showMessageBox(editor, { type: 'warning', message: '이 PC의 서버를 인터넷 주소로 엽니다',
      detail: '주소를 아는 사람은 접속 화면을 볼 수 있고, 문서는 관리자가 추가한 참여자만 각자의 토큰으로 엽니다.\n\n앱을 끄거나 [사용 방식 → 외부 접속 닫기]를 누르면 닫힙니다. 열 때마다 주소가 바뀝니다.',
      buttons: ['취소', '열기'], defaultId: 1, cancelId: 0, noLink: true });
    if (response !== 1) return;
    const url = await host.openShare(exe);
    const done = await dialog.showMessageBox(editor, { type: 'info', message: '외부 접속 주소가 열렸습니다',
      detail: `${url}/\n\n참여자에게 이 주소와 각자의 토큰을 알려 주세요. 참여자는 [사용 방식 → 참여자 관리…]에서 추가합니다.`,
      buttons: ['주소 복사', '닫기'], defaultId: 0, cancelId: 1, noLink: true });
    if (done.response === 0) clipboard.writeText(url + '/');
  } catch (error) { showError(error); }
  finally { shareBusy = false; menus(); }
}
function showError(error) {
  const options = { type: 'error', message: '작업을 마치지 못했습니다.', detail: error.message };
  void (editor && !editor.isDestroyed() ? dialog.showMessageBox(editor, options) : dialog.showMessageBox(options));
}
/**
 * 열지 못했다: 까닭을 알리고 앱을 끝낸다. 방금 업데이트한 판이면 바로 되돌릴 수 있게 한다(그냥 닫아도 두 번 열리지 않으면 그다음에 켤 때 스스로 되돌린다 — file-swap.mjs).
 * stay = 되돌리기를 고르지 않으면 앱을 그대로 둔다(함께 쓰기의 서버 관리 화면)
 */
async function openFailed(error, { message = '앱을 열지 못했습니다.', stay = false } = {}) {
  if (failureShown) return;
  startup = 'failed'; failureShown = true;
  const update = patchesOn && unconfirmedUpdate(process.resourcesPath), parent = editor && !editor.isDestroyed() ? [editor] : [];
  const { response } = await dialog.showMessageBox(...parent, { type: 'error', title: product, message, noLink: true, defaultId: 0, cancelId: 0,
    detail: update ? `${error.message.trim()}\n\n방금 적용한 업데이트(${update.version}) 때문일 수 있습니다. 이전 버전(${update.from})으로 되돌려 다시 열 수 있습니다.` : error.message.trim(),
    buttons: update ? ['닫기', '이전 버전으로 되돌리기'] : ['닫기'] }).finally(() => { failureShown = false; });
  if (update && response === 1) { undoAtNextStart(process.resourcesPath); switchOnQuit = () => {}; }   // switchOnQuit = 끝낸 뒤 다시 띄움
  else if (stay) return;
  app.quit();
}
/** 여는 도중에 사용자가 창을 닫았는지. 창이 없어지며 나는 읽기 오류가 '창이 닫혔다'보다 먼저 올 때가 있어 잠깐 기다렸다 본다 — 그것을 열기 실패로 보면 오류 창이 스치고 실패한 시작으로 센다 */
async function closedWhileOpening() { await new Promise(resolve => setTimeout(resolve, 300)); return quitting || editor === null || Boolean(editor?.isDestroyed()); }
/** 새 판이 열렸다 — 방금 넣은 업데이트를 확정한다(더 되돌리지 않는다) */
function confirmUpdate() { if (patchesOn) { try { confirmStart(process.resourcesPath); } catch { /* 다음에 켤 때 다시 확정한다 */ } } }
/** 창과 서버를 연다. 화면이 열렸으면 true */
async function bootstrap() {
  const resources = process.resourcesPath;
  const payload = path.join(resources, 'payload', 'app');
  const node = path.join(resources, 'runtime', process.platform === 'win32' ? 'node.exe' : 'bin/node');
  const given = modeFromArgs(process.argv);
  const appData = app.getPath('userData');
  const lastMode = given || savedMode(appData);
  if (!lastMode && installedProduct && verificationAt < 0) {
    const choice = dialog.showMessageBoxSync({ type: 'question', icon: appIcon(), title: product, message: MODE_CHOICE.message, detail: MODE_CHOICE.detail, buttons: MODE_CHOICE.buttons, defaultId: 0, cancelId: 0, noLink: true });
    mode = MODE_CHOICE.modes[choice] || 'personal';
    saveMode(appData, mode);
  } else mode = lastMode || 'personal';
  const userdata = path.join(appData, mode);
  // 다른 방식에서 이미 받은 Codex·Claude CLI(<앱 설정>/<방식>/tools)도 찾게 한다 — 방식을 바꿔도 다시 받지 않게
  const transport = mode === 'personal' ? personalTransport(userdata) : 'loopback';
  host = new DesktopHost({ payload, node, userdata, mode, transport, vault, openPath: file => shell.openPath(file), otherUserdata: MODES.filter(m => m !== mode).map(m => path.join(appData, m)) });
  const driveModule = path.join(payload, 'integrations/google-drive/desktop/electron.mjs');
  const { installDesktopDrive } = await import(pathToFileURL(driveModule).href);
  openDesktopDrive = installDesktopDrive({ app, BrowserWindow, ipcMain, shell, dialog, payload, localPage });
  host.runners.on('change', pushRunnerState);
  const runnerOnly = mode === 'runner';
  if (process.platform === 'win32' && !runnerOnly) {
    serverTray = createServerTray({ Tray, Menu, icon: appIcon().resize({ width: 24, height: 24 }), mode, portless: host.portless, showWindow: showEditor, quit: () => app.quit() });
  }
  // 편집기 화면 다리(editor-preload.cjs)에 줄 표지: 포트 없는 개인 연결 · AI 실행기 지원(2026-12-02 — 앱 아이콘 메뉴의 [실행기 관리])
  const editorArgs = [...(host.portless ? ['--hwpx-personal-stdio'] : []), ...(host.state.aiSupported === true ? ['--hwpx-runner-manager'] : [])];
  editor = new BrowserWindow({ title: TITLES[mode], width: runnerOnly ? 880 : 1440, height: runnerOnly ? 780 : 940, minWidth: runnerOnly ? 560 : 900, minHeight: runnerOnly ? 520 : 650, backgroundColor: windowBackground(),
    autoHideMenuBar: process.platform === 'win32' && mode === 'personal',
    webPreferences: { preload: path.join(here, runnerOnly ? 'preload.cjs' : 'editor-preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false,
      ...(host.portless ? { partition: installedProduct ? 'persist:hwpx-personal-stdio' : 'persist:hwpx-office-tabs-stdio' } : {}),
      ...(editorArgs.length ? { additionalArguments: editorArgs } : {}) } });
  if (host.portless) routePersonalEditor(editor.webContents.session);
  guardWindow(editor); refreshMenus();
  if (process.platform === 'win32' && !runnerOnly) {
    editor.webContents.on('did-finish-load', () => {
      const inWorkspace = Boolean(officeFrame());
      editor.setAutoHideMenuBar(inWorkspace || mode === 'personal');
      editor.setMenuBarVisibility(!inWorkspace && mode === 'shared');
    });
  }
  const clearOfficePage = () => {
    officeReady = false;
    officeEpoch++;
    pendingSave?.finish(false);
    pendingReceipt?.finish(false);
    refreshMenus();
  };
  editor.webContents.on('did-start-navigation', (event, details, sameDocument, mainFrame) => {
    const navigation = typeof details === 'object' ? details : event;
    if ((navigation.isMainFrame ?? mainFrame) && !(navigation.isSameDocument ?? navigation.isInPlace ?? sameDocument)) clearOfficePage();
  });
  editor.webContents.on('render-process-gone', clearOfficePage);
  editor.on('close', event => {
    if (approvedClose) { approvedClose = false; return; }
    if (!officeReady || !officeFrame()) return;
    event.preventDefault();
    void saveBeforeLeaving(() => { approvedClose = true; editor.close(); });
  });
  // 웹 편집기의 beforeunload 저장 경고가 창 닫기를 막을 수 있게 서버 종료보다 먼저 닫기를 시도한다.
  if (!runnerOnly) editor.webContents.on('will-prevent-unload', createBlockedCloseHandler({
    confirmDiscard: () => { const discard = dialog.showMessageBoxSync(editor, { type: 'warning',
      message: '저장되지 않은 변경 내용을 버리시겠습니까?',
      detail: '이미 자동 저장된 내용은 유지됩니다. 아직 저장되지 않은 변경 내용은 사라집니다.',
      buttons: ['취소', '변경 내용 버리기'], defaultId: 0, cancelId: 0, noLink: true,
    }) === 1; if (!discard) { switchOnQuit = null; drainOfficeFiles(); menus(); } return discard; },
  }));
  editor.on('closed', () => { editor = null; app.quit(); });
  host.on('state', state => {
    if (!quitting) serverTray?.update(state.phase);
    refreshMenus(); pushRunnerState();
    const atConsole = mode === 'shared' && editor && !editor.isDestroyed() && editor.webContents.getURL() === ownFile('server-console.html');
    if (atConsole) editor.webContents.send('server-console-state', consoleState());
    if (mode === 'shared' && state.phase === 'ready' && startup !== 'confirmed') { startup = 'confirmed'; confirmUpdate(); }   // 함께 쓰기는 서버가 켜져야 새 판이 열린 것이다
    if (mode === 'shared' && state.phase === 'starting') waitingSince = Date.now();
    if (state.phase !== 'error' || quitting || !editor || startup === 'opening') return;   // 여는 중의 실패는 '열지 못했습니다' 창 하나로 알린다
    if (mode === 'shared' && ['opened', 'failed'].includes(startup) && patchesOn && unconfirmedUpdate(process.resourcesPath)) void openFailed(new Error(state.message), { message: '서버를 시작하지 못했습니다.', stay: true });
    else if (!atConsole) showError(new Error(state.message));
  });
  if (mode === 'shared') {
    host.publish({ phase: 'stopped' });
    await editor.loadFile(path.join(here, 'server-console.html'));
    void startAutoRunners('remote');
    return true;
  }
  if (runnerOnly) {   // AI 실행기만: 서버 없이 실행기 창이 곧 앱 창
    await host.start();
    await editor.loadFile(path.join(here, 'runners.html'));
    void startAutoRunners();
    void offerPersonalForFiles().catch(showError);
    return true;
  }
  await editor.loadFile(path.join(here, 'loading.html'));
  try {
    const url = await host.start();
    if (quitting) return;
    await editor.loadURL(url);
    void startAutoRunners();
    return true;
  } catch (error) { if (!await closedWhileOpening()) await openFailed(error, { message: '개인 편집기를 열지 못했습니다.' }); }
}
if (!app.requestSingleInstanceLock({ officeFiles: pendingFiles })) app.quit();
else if (verificationJoin) app.exit(2);
else {
  // 받아 둔 업데이트는 단일 실행 잠금을 얻은 실행에서만, 서버·실행기를 띄우기 전에 넣는다(실패하면 되돌림). 앱 본체도 바뀌었으면 새 본체로 바로 다시 시작한다
  let update = {};
  if (patchesOn) { try { update = startUpdates(process.resourcesPath); } catch { /* 업데이트를 넣지 못해도 앱은 연다 */ } }
  const again = () => { relaunchApp(args); app.exit(0); };
  if (update.old) app.whenReady().then(() => dialog.showMessageBox({ ...failedUpdate(takeReport(process.resourcesPath)), title: product, noLink: true, buttons: ['확인'] })).then(again, again);   // 0.9.2 로 돌아간다 — 그 앱은 까닭을 모르니 여기서 알린다
  else if (update.restart) again();
  else {
    startup = 'opening';
    // 초기화 옮기기는 Chromium 이 저장소를 열기 전에(app ready 전)
    try { resetReport = runPendingReset({ profile, sessionData }); } catch (error) { resetReport = { backup: null, moved: [], failed: [error.message] }; }
    app.on('second-instance', (_event, _argv, _directory, data) => {
      showEditor();
      if (Array.isArray(data?.officeFiles)) enqueueOfficeFiles(data.officeFiles.filter(file => typeof file === 'string' && path.isAbsolute(file)));
    });
    app.whenReady().then(bootstrap).catch(async error => { if (!await closedWhileOpening()) await openFailed(error); })
      .then(async opened => {
        if (!opened) return;   // 열지 못했거나 여는 도중에 닫았다 — 끝나 가는 앱이 '업데이트를 적용했습니다'를 띄우지 않게 여기서 멈춘다(알릴 것은 다음에 켤 때)
        startup = 'opened'; if (mode !== 'shared') confirmUpdate();
        await showResetReport(); await showPatchReport(); schedulePatchCheck();
      }).catch(showError);
  }
}
/** 앱이 끝난 뒤 다시 띄운다. keep = 넘길 인자(보통은 저장한 방식이 쓰이도록 --mode 를 뺀다), 문서는 아직 열지 못한 것만 */
function relaunchApp(keep = relaunchArgs(args)) {
  const next = keep.filter(argument => !isOpenable(argument));   // 2026-12-02: 연 문서 인자(받는 모든 종류)는 다시 넘기지 않는다
  if (verificationAt >= 0) {
    const token = randomUUID();
    fs.writeFileSync(path.join(profile, '.office-tabs-relaunch'), token, { mode: 0o600 });
    next.push('--verification-resume', profile, token);
  }
  app.relaunch({ args: [...next, ...pendingFiles] });
}
function failedUpdate(r) {
  return { type: 'warning', message: `${r.version} 업데이트를 적용하지 못해 이전 버전(${r.from})으로 되돌렸습니다.`,
    detail: [r.why, r.left ? `되돌리지 못한 파일이 있습니다(${r.left}). 앱을 다시 켜면 이어서 되돌립니다.` : '', '[도움말 → 업데이트 확인…]에서 다시 업데이트할 수 있습니다.'].filter(Boolean).join('\n\n') };
}
async function showPatchReport() {
  const r = patchesOn && !quitting && takeReport(process.resourcesPath);
  if (!r) return;
  const options = r.ok ? { type: 'info', message: `${r.version} 업데이트를 적용했습니다.`, detail: '바뀐 파일만 받아 바꿨습니다. 문서와 설정은 그대로입니다.' } : failedUpdate(r);
  const box = { ...options, title: product, noLink: true, buttons: ['확인'] };
  if (editor && !editor.isDestroyed()) await dialog.showMessageBox(editor, box); else await dialog.showMessageBox(box);
}
// 켤 때 조용히 확인(20시간에 한 번, 30초 뒤) — 바뀐 파일을 받아 두고 다시 시작을 묻는다
function schedulePatchCheck() {
  if (!patchesOn) return;
  let last = 0;
  try { last = JSON.parse(fs.readFileSync(path.join(profile, 'updates', 'last-check.json'), 'utf8')).at || 0; } catch { /* 처음 */ }
  if (Date.now() - last < 20 * 3600e3) return;
  setTimeout(() => void checkForPatch({ quiet: true }), 30000).unref?.();
}
async function checkForPatch({ quiet }) {
  const ask = async box => {
    const options = { title: product, noLink: true, ...box };
    return (await (editor && !editor.isDestroyed() ? dialog.showMessageBox(editor, options) : dialog.showMessageBox(options))).response;
  };
  if (!quiet && downloading && !quitting) { await ask({ type: 'info', message: `${downloading.what} 받는 중입니다(${downloading.percent}%).`, detail: '다 받으면 알려 드립니다. 그동안 계속 작업할 수 있습니다.', buttons: ['확인'] }); return; }
  if (patchBusy || quitting) return;
  patchBusy = true;
  const releases = `${githubRepository}/releases/latest`;
  // 조용한 확인(켠 뒤 30초)은 메시지 창을 띄우지 않고 Windows 알림만 — 창이 키보드를 가져가 편집하던 사람의 Tab·화살표·Enter 가
  // 단추로 들어가 앱이 저절로 다시 시작한 일이 있었다(2026-12-02 실제 앱 시험). 창은 알림을 누르거나 [업데이트 확인…]으로 직접 연다
  const offer = async (box, then, body) => {
    if (!quiet) return then(await ask(box));
    if (!Notification.isSupported()) return;
    patchNote = new Notification({ title: product, body });
    patchNote.on('click', () => { patchNote = null; if (quitting) return; showEditor(); void ask(box).then(then).catch(() => {}); });
    patchNote.show();
  };
  try {
    const r = await downloadUpdate({ repo: patchRepo, resources: process.resourcesPath, profile, appVersion: app.getVersion(), fetchImpl: (url, init) => net.fetch(url, init),
      onProgress: part => showProgress('업데이트를', part, quiet) }).finally(() => showProgress(null));
    try { fs.mkdirSync(path.join(profile, 'updates'), { recursive: true }); fs.writeFileSync(path.join(profile, 'updates', 'last-check.json'), JSON.stringify({ at: Date.now(), action: r.action, version: r.version || null })); } catch { /* 기록만 못 함 */ }
    if (quitting || (quiet && r.failed)) return;   // failed = 이 PC 에서 넣지 못해 되돌린 판 — 그때 알렸으니 켤 때마다 다시 알리지 않는다
    if (r.action === 'files') {
      const size = !r.bytes ? '' : r.bytes < 1048576 ? ` (${Math.max(1, Math.round(r.bytes / 1024))}KB)` : ` (${(r.bytes / 1048576).toFixed(1)}MB)`;
      // 기본 단추는 [나중에] — 다른 창에 치던 Enter 가 이 창에 들어가도 앱이 저절로 다시 시작하지 않게
      await offer({ type: 'info', defaultId: 0, cancelId: 0, message: `${r.version} 업데이트를 받았습니다${size}.`,
        detail: `${r.notes ? r.notes + '\n\n' : ''}바뀐 파일만 받았습니다. 앱을 다시 시작하면 적용됩니다(지금 하지 않으면 다음에 켤 때 적용합니다).`, buttons: ['나중에', '지금 다시 시작'] },
        restart => { if (restart === 1 && !quitting) { switchOnQuit = () => {}; setImmediate(() => app.quit()); } },
        `${r.version} 업데이트를 받았습니다. 다음에 켤 때 적용됩니다 — 눌러서 지금 다시 시작할 수 있습니다.`);
    } else if (r.action === 'full' && r.installer) {
      await offer({ type: 'info', defaultId: 0, cancelId: 0, message: `새 버전 ${r.version}이 있습니다.`,
        detail: `${r.notes ? r.notes + '\n\n' : ''}설치 파일(${Math.round(r.installer.bytes / 1048576)}MB)로 업데이트합니다. 앱이 파일을 받아 확인한 뒤 설치할지 다시 묻습니다. 받는 동안 계속 작업할 수 있고, 문서와 설정은 그대로 남습니다.`, buttons: ['나중에', '받아서 설치'] },
        go => { if (go === 1 && !quitting) void installUpdate(r, ask); },
        `새 버전 ${r.version}이 있습니다. 눌러서 받아 설치할 수 있습니다.`);
    } else if (r.action === 'full') {
      await offer({ type: 'info', defaultId: 0, cancelId: 0, message: `새 버전 ${r.version}은 설치 파일로 업데이트해야 합니다.`,
        detail: `${r.notes ? r.notes + '\n\n' : ''}내려받기 페이지에서 설치 파일을 받아 실행하세요. 문서와 설정은 그대로 남습니다.`, buttons: ['닫기', '내려받기 페이지 열기'] },
        open => { if (open === 1) void shell.openExternal(releases); },
        `새 버전 ${r.version}은 설치 파일로 업데이트해야 합니다. 눌러서 자세히 보기.`);
    } else if (!quiet && r.action === 'none') {
      await ask({ type: 'info', message: '최신 버전입니다.', detail: `지금 버전: ${r.current}`, buttons: ['확인'] });
    } else if (!quiet) {
      const open = await ask({ type: 'info', defaultId: 0, cancelId: 0, message: '받을 수 있는 업데이트가 없습니다.', detail: '새 설치 파일이 있는지 GitHub 릴리스 페이지에서 확인할 수 있습니다.', buttons: ['닫기', '릴리스 페이지 열기'] });
      if (open === 1) await shell.openExternal(releases);
    }
  } catch (error) {
    if (!quiet && !quitting) await ask({ type: 'warning', message: '업데이트를 확인하지 못했습니다.', detail: error.message, buttons: ['닫기'] });
  } finally { patchBusy = false; }
}
/** 받는 중을 작업 표시줄 아이콘에 그린다(what = '업데이트를'·'설치 파일을', null 이면 끝). 조용한 확인은 기록만 한다 */
function showProgress(what, part = 0, silent = false) {
  const percent = what === null ? -1 : Math.floor(part * 100);
  if (percent === (downloading?.percent ?? -1)) return;
  downloading = what === null ? null : { what, percent };
  if (!silent && editor && !editor.isDestroyed()) editor.setProgressBar(what === null ? -1 : part);
}
// [hwpx-cowork] 2026-12-24 설치 파일이 필요한 판: 앱이 받아 서명된 목록의 해시와 견주고, 사용자가 [지금 설치]를 누르면 문서 저장·서버 종료 뒤 설치 창을 연다
async function installUpdate(r, ask) {
  if (installerStop || quitting) return;
  installerStop = new AbortController();
  try {
    showProgress('설치 파일을', 0);
    const file = await downloadInstaller({ repo: patchRepo, installer: r.installer, profile, fetchImpl: (url, init) => net.fetch(url, init), signal: installerStop.signal,
      onProgress: part => showProgress('설치 파일을', part) });
    showProgress(null);
    if (quitting) return;
    // 기본 단추는 [나중에] — 받는 동안 문서에 치던 Enter 가 이 창에 들어가도 앱이 저절로 닫히지 않게
    const go = await ask({ type: 'info', defaultId: 0, cancelId: 0, message: `${r.version} 설치 파일을 받아 확인했습니다.`,
      detail: '[지금 설치]를 누르면 문서를 저장하고 앱과 서버를 끈 뒤 설치 창을 엽니다. 설치가 끝나면 앱을 다시 열 수 있습니다.\n[나중에]를 누르면 [도움말 → 업데이트 확인…]에서 다시 받지 않고 설치할 수 있습니다.', buttons: ['나중에', '지금 설치'] });
    if (go !== 1 || quitting) return;
    switchOnQuit = () => openInstaller(file, r.installer);
    setImmediate(() => app.quit());
  } catch (error) {
    if (!quitting) await ask({ type: 'warning', message: '설치 파일을 받지 못했습니다.', detail: `${error.message}\n\n[도움말 → 업데이트 확인…]에서 다시 시도하거나 내려받기 페이지에서 직접 받을 수 있습니다.`, buttons: ['닫기', '내려받기 페이지 열기'], defaultId: 0, cancelId: 0 })
      .then(open => { if (open === 1) void shell.openExternal(`${githubRepository}/releases/latest`); });
  } finally { installerStop = null; showProgress(null); }
}
// before-quit 이 서버를 끈 뒤 부른다. 돌려주는 값이 false 면 앱을 다시 띄우지 않는다(설치 프로그램이 이어서 한다)
async function openInstaller(file, installer) {
  try {
    await checkInstaller(file, installer);
    // 작업 폴더를 설치 파일 자리로 준다 — 앱의 작업 폴더(설치 폴더)를 물려받으면 설치 프로그램이 옛 폴더를 옮기지 못한다
    await new Promise((resolve, reject) => {
      const child = spawn(file, [], { cwd: path.dirname(file), detached: true, stdio: 'ignore' });
      child.once('error', reject); child.once('spawn', () => { child.unref(); resolve(); });
    });
    return false;
  } catch (error) {
    await dialog.showMessageBox({ type: 'warning', title: product, noLink: true, message: '설치 창을 열지 못했습니다.', detail: `${error.message}\n\n앱을 다시 엽니다. 설치 파일은 다음 폴더에 있습니다.\n${path.dirname(file)}`, buttons: ['확인'] });
    return true;
  }
}
async function showResetReport() {
  if (!resetReport || quitting) return;
  const { backup, moved, failed } = resetReport; resetReport = null;
  const where = backup ? `이전 기록은 지우지 않고 다음 폴더로 옮겨 두었습니다.\n${backup}` : '';
  const left = failed.length ? `옮기지 못한 항목: ${failed.join(', ')}\n앱을 모두 닫은 뒤 다시 초기화하면 남은 항목도 옮깁니다.` : '';
  const options = { type: failed.length ? 'warning' : 'info', title: product, noLink: true,
    message: failed.length ? '초기화를 마쳤지만 일부 항목을 옮기지 못했습니다.' : '모든 사용 내역을 초기화했습니다.',
    detail: [where, left, moved.length ? '' : '옮길 기록이 없었습니다.'].filter(Boolean).join('\n\n'), buttons: ['확인'] };
  if (editor && !editor.isDestroyed()) await dialog.showMessageBox(editor, options);
  else await dialog.showMessageBox(options);
}
// 실행기 창이 부르는 일 — 보낸 곳이 우리 runners.html 일 때만. 토큰은 'add-server' 로 한 번 들어와 암호화해 저장하고, 화면에는 다시 보내지 않는다
async function runnerAction(action, value) {
  const runners = host.runners;
  const id = String(value ?? '');
  switch (action) {
    case 'state': return { state: runnerState() };
    case 'add-server': return { server: await runners.addServer({ url: value?.url, token: value?.token }) };
    case 'remove-server': runners.removeServer(id); return {};
    case 'open-server': await shell.openExternal(runners.serverUrl(id)); return {};
    case 'add-runner': {
      const runner = runners.addRunner({ ai: value?.ai, server: value?.server, autoStart: value?.autoStart !== false, mcp: value?.mcp });
      if (value?.start !== false) void runners.start(runner.id).catch(() => { /* 상태·기록에 남는다 */ });
      return { runner };
    }
    case 'update-runner': return { runner: runners.updateRunner(String(value?.id ?? ''), { autoStart: value?.autoStart, mcp: value?.mcp }) };
    case 'remove-runner': await runners.removeRunner(id); return {};
    case 'start': void runners.start(id).catch(() => { /* 상태·기록에 남는다 */ }); return {};
    case 'stop': await runners.stop(id); return {};
    case 'stop-all': await runners.stopAll(); return {};
    case 'log': return { lines: runners.lines(id) };
    case 'open-logs': fs.mkdirSync(runners.logDir, { recursive: true }); await shell.openPath(runners.logDir); return {};
    case 'close': if (mode !== 'runner') runnerWin?.close(); return {};
    default: throw new Error('지원하지 않는 요청입니다.');
  }
}
ipcMain.handle('desktop-action', async (event, action, value) => {
  const page = runnerPage();
  if (!host || !page || page.isDestroyed() || event.sender !== page.webContents || event.senderFrame?.url !== ownFile('runners.html')) throw new Error('지원하지 않는 요청입니다.');
  try { return { ok: true, ...(await runnerAction(String(action), value)) }; }
  catch (error) { return { ok: false, message: error.message }; }
});
app.on('before-quit', event => {
  if (quittingNow) return;
  event.preventDefault(); if (quitting) return;
  if (editor && !editor.isDestroyed()) { editor.close(); return; }
  quitting = true;
  // 여는 도중에 사용자가 닫았거나 함께 쓰기에서 서버를 켜 보지 않았다 — 열리지 못한 시작으로 세지 않는다. 1분 넘게 기다리다 닫은 것은 열리지 않은 것으로 본다(서버가 멈춰 있는 판에서 빠져나오게)
  const waiting = startup === 'opening' || (startup === 'opened' && host?.state.phase === 'starting');
  if (patchesOn && ['opening', 'opened'].includes(startup) && (!waiting || Date.now() - waitingSince < 60000)) { try { forgiveStart(process.resourcesPath); } catch { /* 되풀이되면 앞 판으로 돌아갈 뿐이다 */ } }
  installerStop?.abort(new Error('앱을 끝내면서 받기를 멈췄습니다.'));
  serverTray?.update('stopping');
  void (async () => {
    try {
      await host?.stop();
      if ((switchOnQuit || (reopenForFiles && pendingFiles.length)) && await switchOnQuit?.() !== false) relaunchApp();
      quittingNow = true; app.quit();
    }
    catch (error) { quitting = false; serverTray?.update('error'); await dialog.showMessageBox({ type: 'warning', message: '저장을 마칠 때까지 기다려 주세요.', detail: error.message }); }
  })();
});
app.on('will-quit', () => serverTray?.destroy());
