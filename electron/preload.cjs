const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  loadState: () => ipcRenderer.invoke('db:loadState'),
  saveState: (state) => ipcRenderer.invoke('db:saveState', state),
  openDocumentFile: () => ipcRenderer.invoke('dialog:openDocument'),
  saveDocxFile: (defaultName, base64) =>
    ipcRenderer.invoke('dialog:saveDocx', { defaultName, base64 }),
  getAppInfo: () => ipcRenderer.invoke('app:info'),
  driveLoadConfig: () => ipcRenderer.invoke('gdrive:loadConfig'),
  driveSaveSettings: (settings) => ipcRenderer.invoke('gdrive:saveSettings', settings),
  driveSignIn: (config) => ipcRenderer.invoke('gdrive:signIn', config),
  driveGetToken: () => ipcRenderer.invoke('gdrive:getToken'),
  driveSignOut: () => ipcRenderer.invoke('gdrive:signOut'),
});
