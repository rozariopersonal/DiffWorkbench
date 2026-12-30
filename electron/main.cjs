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
    title: 'DiffWorkbench',
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: '#1d1d1d',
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
    const indexPath = path.join(__dirname, '../dist/diff-workbench/browser/index.html');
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

  ipcMain.handle('dialog:openDocument', async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Import Markdown or Word Document',
      filters: [
        { name: 'Supported Documents', extensions: ['md', 'markdown', 'docx'] },
        { name: 'Markdown Files', extensions: ['md', 'markdown'] },
        { name: 'Word Documents', extensions: ['docx'] },
      ],
      properties: ['openFile'],
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const filePath = result.filePaths[0];
    const fileName = path.basename(filePath);
    const buffer = fs.readFileSync(filePath);
    const isMarkdown = /\.(md|markdown)$/i.test(fileName);
    return {
      fileName,
      base64: buffer.toString('base64'),
      text: isMarkdown ? buffer.toString('utf8') : undefined,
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
  const userDataDir = app.getPath('userData');
  const dbPath = path.join(userDataDir, 'diffworkbench.sqlite');
  if (!fs.existsSync(dbPath)) {
    const configRoot = path.dirname(userDataDir);
    const legacyCandidates = [
      path.join(userDataDir, 'diffproject.sqlite'),
      path.join(userDataDir, 'proofdiff.sqlite'),
      path.join(configRoot, 'diff-project', 'diffproject.sqlite'),
      path.join(configRoot, 'DiffProject', 'diffproject.sqlite'),
      path.join(configRoot, 'ProofDiff', 'proofdiff.sqlite'),
    ];
    for (const legacyPath of legacyCandidates) {
      if (fs.existsSync(legacyPath)) {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
        fs.copyFileSync(legacyPath, dbPath);
        break;
      }
    }
  }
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
