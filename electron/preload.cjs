const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  loadState: () => ipcRenderer.invoke('db:loadState'),
  saveState: (state) => ipcRenderer.invoke('db:saveState', state),
  openDocxFile: () => ipcRenderer.invoke('dialog:openDocx'),
  saveDocxFile: (defaultName, base64) =>
    ipcRenderer.invoke('dialog:saveDocx', { defaultName, base64 }),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
});
