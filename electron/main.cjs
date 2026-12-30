const { app, BrowserWindow, dialog, ipcMain } = require('electron');
const fs = require('fs');
const path = require('path');
const { DatabaseService } = require('./database.cjs');

let mainWindow = null;
let dbService = null;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    title: 'ProofDiff',
    backgroundColor: '#f4f4f5',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  const devUrl = process.env.ELECTRON_START_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    const indexPath = path.join(__dirname, '../dist/text-diff-editor/browser/index.html');
    mainWindow.loadFile(indexPath);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function registerIpcHandlers(dbPath) {
  ipcMain.handle('db:loadState', () => {
    return dbService.loadState();
  });

  ipcMain.handle('db:saveState', (_event, state) => {
    return dbService.saveState(state);
  });

  ipcMain.handle('dialog:openDocx', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Word Document',
      filters: [{ name: 'Word Documents', extensions: ['docx'] }],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const filePath = result.filePaths[0];
    const buffer = fs.readFileSync(filePath);
    return {
      fileName: path.basename(filePath),
      base64: buffer.toString('base64'),
    };
  });

  ipcMain.handle('dialog:saveDocx', async (_event, { defaultName, base64 }) => {
    const result = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Corrected Word Document',
      defaultPath: defaultName || 'corrected.docx',
      filters: [{ name: 'Word Documents', extensions: ['docx'] }],
    });
    if (result.canceled || !result.filePath) {
      return null;
    }
    fs.writeFileSync(result.filePath, Buffer.from(base64, 'base64'));
    return { filePath: result.filePath };
  });

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dbPath,
    platform: process.platform,
  }));
}

app.whenReady().then(async () => {
  const dbPath = path.join(app.getPath('userData'), 'proofdiff.sqlite');
  dbService = new DatabaseService(dbPath);
  await dbService.init();

  registerIpcHandlers(dbPath);
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  if (dbService) {
    dbService.close();
  }
});
