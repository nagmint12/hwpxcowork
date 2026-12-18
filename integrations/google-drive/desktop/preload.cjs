const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && location.protocol === 'http:' &&
    ['localhost','127.0.0.1'].includes(location.hostname) && location.pathname === '/google-drive.html') {
  contextBridge.exposeInMainWorld('hwpxGoogleDrive', {
    pick: () => ipcRenderer.invoke('desktop-google-drive','pick'),
    get: () => ipcRenderer.invoke('desktop-google-drive','get'),
    clear: () => ipcRenderer.invoke('desktop-google-drive','clear'),
  });
}
