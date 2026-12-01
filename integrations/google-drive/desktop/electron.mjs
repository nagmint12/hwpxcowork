import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDesktopSettings } from './settings.mjs';
import { createDriveSession } from './session.mjs';

export function installDesktopDrive({ app, BrowserWindow, ipcMain, shell, dialog, payload, localPage }) {
  const preload = fileURLToPath(new URL('./preload.cjs', import.meta.url));
  const sessions = new Map();
  const drivePage = raw => localPage(raw) && new URL(raw).pathname === '/google-drive.html';
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  function settings() {
    return resolveDesktopSettings({ folder: path.join(app.getPath('appData'), 'HWPX Cowork'), moduleDir });
  }
  ipcMain.handle('desktop-google-drive', async (event, action) => {
    const session = sessions.get(event.sender);
    if (!session || event.senderFrame !== event.sender.mainFrame || !drivePage(event.senderFrame.url)) {
      throw Error('데스크톱 Drive 편집기에서 열어 주세요.');
    }
    if (action === 'clear') { session.clear(); return; }
    if (action === 'pick') return session.pick();
    if (action === 'get') return session.get();
    throw Error('지원하지 않는 Drive 작업입니다.');
  });
  return function openDriveWindow(parent, raw) {
    if (!drivePage(raw)) return false;
    const url = new URL('/google-drive.html', raw).href;
    const win = new BrowserWindow({ parent, width:1280, height:880, title:'Google Drive · HWPX Cowork',
      autoHideMenuBar:true, webPreferences:{ session:parent.webContents.session, preload, sandbox:true, contextIsolation:true, nodeIntegration:false } });
    const contents = win.webContents;
    const session = createDriveSession({ settings, webDir:path.join(payload,'web'), openExternal:url => shell.openExternal(url) });
    sessions.set(contents,session);
    contents.setWindowOpenHandler(() => ({action:'deny'}));
    contents.on('will-navigate',(event, next) => { if (next !== url) event.preventDefault(); });
    contents.on('will-prevent-unload', event => {
      if (dialog.showMessageBoxSync(win,{type:'warning',message:'저장하지 않은 편집 내용을 버리고 닫을까요?',
        buttons:['계속 편집','변경 버리고 닫기'],defaultId:0,cancelId:0}) === 1) event.preventDefault();
    });
    const close = () => { sessions.delete(contents); session.close(); };
    contents.once('render-process-gone', close);
    contents.once('destroyed', close);
    win.loadURL(url).catch(error => { close(); if (!win.isDestroyed()) win.destroy(); dialog.showErrorBox('Google Drive',error.message); });
    return true;
  };
}
