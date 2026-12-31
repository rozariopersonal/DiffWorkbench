const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  loadState: () => ipcRenderer.invoke('db:loadState'),
  saveState: (state) => ipcRenderer.invoke('db:saveState', state),
  openDocumentFile: () => ipcRenderer.invoke('dialog:openDocument'),
  saveDocxFile: (defaultName, base64) =>
    ipcRenderer.invoke('dialog:saveDocx', { defaultName, base64 }),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  getZoomFactor: () => ipcRenderer.invoke('view:getZoom'),
  setZoomFactor: (factor) => ipcRenderer.invoke('view:setZoom', factor),
  checkForUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  openExternalUrl: (url) => ipcRenderer.invoke('app:openExternal', url),
});
