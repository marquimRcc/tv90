const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { app, BrowserWindow, ipcMain, Menu, nativeImage, net, session, shell } = require('electron');
const { discoverCastDevices, CastSessionManager } = require('./castManager.cjs');
const { KidsOfflineManager, serveVideoFileWithRange } = require('./kidsOfflineManager.cjs');

const ALLOWED_API_ORIGIN = 'https://tv90.com.br';
const APP_ICON_PATH = path.join(__dirname, '..', 'public', 'icons', 'tv90-canal90.png');
let mainWindow = null;
let castManager = null;
let kidsOfflineManager = null;
let offlineMediaServer = null;
let offlineMediaOrigin = '';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

let localServer = null;
let localOrigin = 'http://localhost:5173';

function startDistServer(distDir) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(distDir, safePath === '/' ? 'index.html' : safePath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      localServer = server;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

function assertAllowedTv90Url(rawUrl) {
  const parsed = new URL(rawUrl);
  if (parsed.origin !== ALLOWED_API_ORIGIN) {
    throw new Error(`Origem não permitida: ${parsed.origin}`);
  }
  return parsed.toString();
}

function setupYouTubeRefererHeader() {
  session.defaultSession.webRequest.onBeforeSendHeaders(
    {
      urls: [
        'https://*.youtube.com/*',
        'https://*.youtube-nocookie.com/*',
        'https://*.ytimg.com/*',
      ],
    },
    (details, callback) => {
      const headers = { ...details.requestHeaders };
      if (!headers.Referer && !headers.referer) {
        headers.Referer = `${localOrigin}/`;
      }
      callback({ requestHeaders: headers });
    },
  );
}

function startOfflineMediaServer(manager) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const m = /^\/offline-media\/([A-Za-z0-9_-]{11})\.mp4$/i.exec(reqPath);
      const filePath = m ? manager.resolveOfflineVideoPath(m[1]) : null;
      if (!filePath) {
        res.writeHead(404);
        res.end();
        return;
      }
      serveVideoFileWithRange(filePath, req, res, {
        'Access-Control-Allow-Origin': '*',
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      offlineMediaServer = server;
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

async function createWindow() {
  if (process.env.ELECTRON_DEV !== '1') {
    localOrigin = await startDistServer(path.join(__dirname, '..', 'dist'));
  }

  kidsOfflineManager = new KidsOfflineManager((payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tv90:kidsOfflineProgress', payload);
    }
  });
  offlineMediaOrigin = await startOfflineMediaServer(kidsOfflineManager);

  const isKidsSyncWindow =
    process.env.ELECTRON_KIDS_SYNC === '1' || process.argv.includes('--kids-sync');

  setupYouTubeRefererHeader();
  Menu.setApplicationMenu(null);

  const appIcon = fs.existsSync(APP_ICON_PATH) ? nativeImage.createFromPath(APP_ICON_PATH) : undefined;

  const win = new BrowserWindow({
    width: isKidsSyncWindow ? 940 : 1280,
    height: isKidsSyncWindow ? 700 : 780,
    minWidth: 800,
    minHeight: 540,
    autoHideMenuBar: true,
    icon: appIcon,
    backgroundColor: '#070b14',
    title: isKidsSyncWindow ? 'TV 90 — Modo Kids Offline (720p)' : 'TV 90 — Multiplataforma',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });
  mainWindow = win;

  castManager = new CastSessionManager((payload) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tv90:castEvent', payload);
    }
  }, kidsOfflineManager);

  const startUrl = isKidsSyncWindow ? `${localOrigin}/?view=kids-sync` : localOrigin;
  await win.loadURL(startUrl);

  win.webContents.on('did-attach-webview', (_ev, webContents) => {
    webContents.on('context-menu', (_menuEv, params) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('tv90:webviewContextMenu', { x: params.x, y: params.y });
      }
    });
  });

  win.webContents.on('will-attach-webview', (event, webPreferences, params) => {
    try {
      const target = new URL(params.src || '');
      if (target.origin !== ALLOWED_API_ORIGIN) {
        event.preventDefault();
        return;
      }
      webPreferences.preload = path.join(__dirname, 'webviewPreload.cjs');
      webPreferences.nodeIntegration = false;
      webPreferences.contextIsolation = true;
    } catch {
      event.preventDefault();
    }
  });
}

ipcMain.handle('tv90:fetchText', async (_ev, rawUrl) => {
  const url = assertAllowedTv90Url(rawUrl);
  const res = await net.fetch(url, { cache: 'no-store' });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
});

ipcMain.handle('tv90:postJson', async (_ev, rawUrl, body, contentType = 'application/json') => {
  const url = assertAllowedTv90Url(rawUrl);
  const payload = typeof body === 'string' ? body : JSON.stringify(body ?? {});
  const res = await net.fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': contentType },
    body: payload,
  });
  const text = await res.text();
  return { ok: res.ok, status: res.status, text };
});

ipcMain.handle('tv90:openExternal', async (_ev, rawUrl) => {
  const parsed = new URL(rawUrl);
  if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
    await shell.openExternal(parsed.toString());
  }
});

ipcMain.handle('tv90:setFullscreen', (ev, on) => {
  const win = BrowserWindow.fromWebContents(ev.sender);
  if (!win) return false;
  win.setFullScreen(Boolean(on));
  return win.isFullScreen();
});

ipcMain.handle('tv90:castDiscover', async () => {
  return discoverCastDevices(2500);
});

ipcMain.handle('tv90:castConnect', async (_ev, device, syncContext) => {
  if (!castManager) throw new Error('CastManager não inicializado');
  return castManager.connect(device, syncContext);
});

ipcMain.handle('tv90:castSend', async (_ev, cmd, arg) => {
  if (!castManager) throw new Error('CastManager não inicializado');
  return castManager.sendCommand(cmd, arg);
});

ipcMain.handle('tv90:castDisconnect', async () => {
  if (castManager) castManager.disconnect();
  return { ok: true };
});

ipcMain.handle('tv90:kidsOfflineGetManifest', async () => {
  if (!kidsOfflineManager) return null;
  return {
    ...kidsOfflineManager.getManifest(),
    mediaBaseUrl: offlineMediaOrigin,
  };
});

ipcMain.handle('tv90:kidsOfflineGetStatus', async () => {
  if (!kidsOfflineManager) return null;
  return kidsOfflineManager.getStatus();
});

ipcMain.handle('tv90:kidsOfflineStartSync', async (_ev, options) => {
  if (!kidsOfflineManager) throw new Error('KidsOfflineManager não inicializado');
  kidsOfflineManager.startSync(options || {}).catch(() => {});
  return { ok: true };
});

ipcMain.handle('tv90:kidsOfflineStopSync', async () => {
  if (!kidsOfflineManager) return { ok: false };
  return kidsOfflineManager.stopSync();
});

ipcMain.handle('tv90:kidsOfflineOpenDir', async () => {
  if (!kidsOfflineManager) return false;
  fs.mkdirSync(kidsOfflineManager.baseDir, { recursive: true });
  await shell.openPath(kidsOfflineManager.baseDir);
  return true;
});

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (castManager) {
    castManager.shutdown();
  }
  if (offlineMediaServer) {
    offlineMediaServer.close();
    offlineMediaServer = null;
  }
  if (localServer) {
    localServer.close();
    localServer = null;
  }
  if (process.platform !== 'darwin') app.quit();
});
