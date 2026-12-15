// Ponte segura entre a interface e o processo principal.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isElectron: true,
  saveFile: (opts) => ipcRenderer.invoke('save-file', opts),
  openFile: (opts) => ipcRenderer.invoke('open-file', opts),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('toggle-always-on-top'),
  toggleFullscreen: () => ipcRenderer.invoke('toggle-fullscreen'),
  autosaveRead: () => ipcRenderer.invoke('autosave-read'),
  autosaveWrite: (txt) => ipcRenderer.invoke('autosave-write', txt),
  autosaveWriteSync: (txt) => ipcRenderer.sendSync('autosave-write-sync', txt),
});
