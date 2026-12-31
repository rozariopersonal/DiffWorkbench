const { app, BrowserWindow, dialog, ipcMain, shell } = require('electron');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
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

  const authFilePath = path.join(path.dirname(dbPath), 'gdrive-auth.json');

  const readAuthStore = () => {
    try {
      if (!fs.existsSync(authFilePath)) return {};
      return JSON.parse(fs.readFileSync(authFilePath, 'utf8')) || {};
    } catch {
      return {};
    }
  };

  const writeAuthStore = (next) => {
    fs.mkdirSync(path.dirname(authFilePath), { recursive: true });
    fs.writeFileSync(authFilePath, JSON.stringify(next, null, 2), { mode: 0o600 });
  };

  ipcMain.handle('gdrive:loadConfig', () => {
    const store = readAuthStore();
    return {
      clientId: store.clientId || '',
      hasClientSecret: Boolean(store.clientSecret),
      hasRefreshToken: Boolean(store.refreshToken),
      email: store.email || undefined,
      expiresAt: store.expiresAt || undefined,
      autoSync: Boolean(store.autoSync),
    };
  });

  ipcMain.handle('gdrive:saveSettings', (_event, settings) => {
    const store = readAuthStore();
    const updated = {
      ...store,
      clientId: typeof settings?.clientId === 'string' ? settings.clientId.trim() : store.clientId || '',
      autoSync: settings?.autoSync !== undefined ? Boolean(settings.autoSync) : Boolean(store.autoSync),
    };
    if (typeof settings?.clientSecret === 'string' && settings.clientSecret.trim()) {
      updated.clientSecret = settings.clientSecret.trim();
    }
    writeAuthStore(updated);
    return true;
  });

  ipcMain.handle('gdrive:signOut', () => {
    const store = readAuthStore();
    writeAuthStore({
      clientId: store.clientId || '',
      clientSecret: store.clientSecret || '',
      autoSync: false,
    });
    return true;
  });

  ipcMain.handle('gdrive:getToken', async () => {
    const store = readAuthStore();
    const now = Date.now();
    if (store.accessToken && store.expiresAt && store.expiresAt - now > 60_000) {
      return { ok: true, accessToken: store.accessToken, expiresAt: store.expiresAt, email: store.email };
    }
    if (!store.refreshToken || !store.clientId) {
      return { ok: false, error: 'Google Drive session expired. Please sign in again.' };
    }
    try {
      const body = new URLSearchParams({
        client_id: store.clientId,
        refresh_token: store.refreshToken,
        grant_type: 'refresh_token',
      });
      if (store.clientSecret) {
        body.set('client_secret', store.clientSecret);
      }
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const json = await res.json();
      if (!res.ok || !json.access_token) {
        return {
          ok: false,
          error: json.error_description || json.error || 'Failed to refresh Google Drive token.',
        };
      }
      const expiresAt = Date.now() + Number(json.expires_in || 3600) * 1000;
      writeAuthStore({
        ...store,
        accessToken: json.access_token,
        expiresAt,
      });
      return { ok: true, accessToken: json.access_token, expiresAt, email: store.email };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Network error refreshing token.' };
    }
  });

  ipcMain.handle('gdrive:signIn', async (_event, config) => {
    const existing = readAuthStore();
    const clientId = (config?.clientId || existing.clientId || '').trim();
    const clientSecret = (config?.clientSecret || existing.clientSecret || '').trim();
    if (!clientId) {
      return { ok: false, error: 'Google OAuth Client ID is required.' };
    }

    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    const oauthState = crypto.randomBytes(16).toString('hex');

    return new Promise((resolve) => {
      let settled = false;
      const finish = (payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        try {
          server.close();
        } catch {
          // Ignore server close error
        }
        resolve(payload);
      };

      const server = http.createServer(async (req, res) => {
        try {
          const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
          if (reqUrl.pathname !== '/oauth2callback') {
            res.writeHead(404);
            res.end('Not found');
            return;
          }
          const returnedError = reqUrl.searchParams.get('error');
          const code = reqUrl.searchParams.get('code');
          const stateParam = reqUrl.searchParams.get('state');

          if (returnedError || !code || stateParam !== oauthState) {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(
              '<html><body style="font-family:sans-serif;background:#1d1d1d;color:#e6e6e6;padding:32px;"><h2>DiffWorkbench Sign-In Cancelled</h2><p>You can close this tab.</p></body></html>'
            );
            finish({ ok: false, error: returnedError || 'Authorization was cancelled or invalid.' });
            return;
          }

          const redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`;
          const tokenBody = new URLSearchParams({
            client_id: clientId,
            code,
            code_verifier: codeVerifier,
            redirect_uri: redirectUri,
            grant_type: 'authorization_code',
          });
          if (clientSecret) {
            tokenBody.set('client_secret', clientSecret);
          }

          const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: tokenBody,
          });
          const tokenJson = await tokenRes.json();

          if (!tokenRes.ok || !tokenJson.access_token) {
            const errMsg =
              tokenJson.error_description || tokenJson.error || 'Token exchange with Google failed.';
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(
              `<html><body style="font-family:sans-serif;background:#1d1d1d;color:#e6e6e6;padding:32px;"><h2>Google Sign-In Failed</h2><p>${errMsg}</p></body></html>`
            );
            finish({ ok: false, error: errMsg });
            return;
          }

          let email = existing.email || '';
          try {
            const userRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
              headers: { Authorization: `Bearer ${tokenJson.access_token}` },
            });
            if (userRes.ok) {
              const userInfo = await userRes.json();
              if (userInfo.email) email = userInfo.email;
            }
          } catch {
            // Optional email lookup failed
          }

          const expiresAt = Date.now() + Number(tokenJson.expires_in || 3600) * 1000;
          writeAuthStore({
            ...existing,
            clientId,
            clientSecret: clientSecret || existing.clientSecret || '',
            refreshToken: tokenJson.refresh_token || existing.refreshToken || '',
            accessToken: tokenJson.access_token,
            expiresAt,
            email,
          });

          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            '<html><body style="font-family:sans-serif;background:#1d1d1d;color:#e6e6e6;padding:32px;"><h2>Connected to DiffWorkbench!</h2><p>Google Drive Sync is ready. You can close this browser tab and return to DiffWorkbench.</p></body></html>'
          );
          finish({
            ok: true,
            accessToken: tokenJson.access_token,
            expiresAt,
            email,
          });
        } catch (err) {
          finish({
            ok: false,
            error: err instanceof Error ? err.message : 'Unexpected OAuth callback error.',
          });
        }
      });

      const timeoutId = setTimeout(() => {
        finish({ ok: false, error: 'Google sign-in timed out after 3 minutes.' });
      }, 180_000);

      server.on('error', (err) => {
        finish({ ok: false, error: err.message });
      });

      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
        const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
        authUrl.searchParams.set('client_id', clientId);
        authUrl.searchParams.set('redirect_uri', redirectUri);
        authUrl.searchParams.set('response_type', 'code');
        authUrl.searchParams.set(
          'scope',
          'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email'
        );
        authUrl.searchParams.set('code_challenge', codeChallenge);
        authUrl.searchParams.set('code_challenge_method', 'S256');
        authUrl.searchParams.set('state', oauthState);
        authUrl.searchParams.set('access_type', 'offline');
        authUrl.searchParams.set('prompt', 'consent');

        shell.openExternal(authUrl.toString());
      });
    });
  });

  ipcMain.handle('app:openExternal', async (_event, targetUrl) => {
    try {
      const parsed = new URL(String(targetUrl || ''));
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return false;
      }
      await shell.openExternal(parsed.toString());
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.handle('app:checkUpdate', async () => {
    try {
      const response = await fetch(
        'https://api.github.com/repos/rozariopersonal/DiffWorkbench/releases/latest',
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': `DiffWorkbench/${app.getVersion()}`,
          },
        }
      );
      if (!response.ok) {
        return { ok: false, error: `GitHub API returned ${response.status}` };
      }
      const data = await response.json();
      return {
        ok: true,
        currentVersion: app.getVersion(),
        tagName: data.tag_name || '',
        releaseName: data.name || data.tag_name || '',
        htmlUrl: data.html_url || 'https://github.com/rozariopersonal/DiffWorkbench/releases',
        publishedAt: data.published_at || '',
        body: data.body || '',
        assets: Array.isArray(data.assets)
          ? data.assets.map((a) => ({
              name: a.name || '',
              url: a.browser_download_url || '',
              size: a.size || 0,
            }))
          : [],
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to check for updates.',
      };
    }
  });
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
