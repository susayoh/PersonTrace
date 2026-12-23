let electronApi = null;
try {
  electronApi = require('electron');
} catch {
  electronApi = null;
}

if ((!electronApi || typeof electronApi === 'string' || !electronApi.app) && process.env.ELECTRON_RUN_AS_NODE) {
  const { spawn: respawnElectron } = require('node:child_process');
  const cleanEnv = { ...process.env };
  delete cleanEnv.ELECTRON_RUN_AS_NODE;
  const electronBin = typeof electronApi === 'string' ? electronApi : process.execPath;
  const relaunched = respawnElectron(electronBin, process.argv.slice(1), {
    env: cleanEnv,
    stdio: 'inherit',
    windowsHide: false,
  });
  relaunched.on('exit', (code) => {
    process.exit(code ?? 0);
  });
  return;
}

const { app, BrowserWindow, dialog, ipcMain, shell } = electronApi;
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

let autoUpdater = null;
try {
  ({ autoUpdater } = require('electron-updater'));
} catch (err) {
  console.warn(
    '[Person Trace Updater] Failed to load electron-updater:',
    err instanceof Error ? err.message : String(err)
  );
}

const COMPANION_WINDOW_NAMES = new Set([
  'persontrace_google_companion',
  'persontrace_browser_window',
]);

const MEDIA_MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
};

const MAX_IPC_FILE_BYTES = 512 * 1024 * 1024; // 512 MB safety cap per file read
const FOLDER_READ_CONCURRENCY = 8;
const HEALTH_POLL_INTERVAL_MS = 80;
const HEALTH_POLL_TIMEOUT_MS = 15000;

const SPLASH_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Person Trace</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: 100%;
      height: 100%;
      background: #0B0C0E;
      color: #ECEAE4;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      user-select: none;
    }
    .splash {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 20px;
      animation: fadeIn 180ms ease-out;
    }
    .spinner-wrap {
      position: relative;
      width: 54px;
      height: 54px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .spinner-ring {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      border: 2.5px solid rgba(212, 168, 83, 0.16);
      border-top-color: #D4A853;
      border-right-color: rgba(212, 168, 83, 0.65);
      animation: spin 0.78s linear infinite;
      box-shadow: 0 0 24px rgba(212, 168, 83, 0.14);
    }
    .spinner-core {
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: #D4A853;
      box-shadow: 0 0 12px rgba(212, 168, 83, 0.7);
      animation: pulse 1.2s ease-in-out infinite;
    }
    .title {
      font-size: 18px;
      font-weight: 600;
      letter-spacing: 0.03em;
      color: #ECEAE4;
    }
    .subtitle {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #D4A853;
      opacity: 0.85;
    }
    @keyframes spin {
      to { transform: rotate(360deg); }
    }
    @keyframes pulse {
      0%, 100% { transform: scale(0.85); opacity: 0.65; }
      50% { transform: scale(1.1); opacity: 1; }
    }
    @keyframes fadeIn {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }
  </style>
</head>
<body>
  <div class="splash">
    <div class="spinner-wrap" aria-hidden="true">
      <div class="spinner-ring"></div>
      <div class="spinner-core"></div>
    </div>
    <div class="title">Person Trace Starting...</div>
    <div class="subtitle">Initializing Local Research Engine</div>
  </div>
</body>
</html>`;

const SPLASH_DATA_URL = `data:text/html;charset=utf-8,${encodeURIComponent(SPLASH_HTML)}`;

let mainWindow = null;
let serverProcess = null;
let serverPort = null;
let isQuitting = false;

function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  if (rawUrl === 'about:blank') return true;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.on('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close((err) => {
        if (err) reject(err);
        else if (!port) reject(new Error('Failed to bind a free localhost port.'));
        else resolve(port);
      });
    });
  });
}

function checkHealth(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/health', timeout: 300 },
      (res) => {
        let body = '';
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode === 200) {
            try {
              const json = JSON.parse(body);
              resolve(Boolean(json && json.ok));
              return;
            } catch {
              // ignore malformed payload
            }
          }
          resolve(false);
        });
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function waitForServerReady(
  port,
  childProc,
  getLogs,
  timeoutMs = HEALTH_POLL_TIMEOUT_MS
) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    let settled = false;

    const onEarlyExit = (code, signal) => {
      if (settled) return;
      settled = true;
      reject(
        new Error(
          `Backend server exited prematurely (code=${code}, signal=${signal}).\n${getLogs()}`
        )
      );
    };

    childProc.once('exit', onEarlyExit);

    const poll = async () => {
      while (!settled) {
        if (isQuitting) {
          settled = true;
          childProc.removeListener('exit', onEarlyExit);
          resolve();
          return;
        }
        const healthy = await checkHealth(port);
        if (settled) return;
        if (healthy) {
          settled = true;
          childProc.removeListener('exit', onEarlyExit);
          resolve();
          return;
        }
        if (Date.now() - startedAt > timeoutMs) {
          settled = true;
          childProc.removeListener('exit', onEarlyExit);
          reject(
            new Error(
              `Timed out waiting for Person Trace server on port ${port}.\n${getLogs()}`
            )
          );
          return;
        }
        await new Promise((r) => setTimeout(r, HEALTH_POLL_INTERVAL_MS));
      }
    };

    void poll();
  });
}

function stopServerProcess() {
  if (!serverProcess) return;
  const proc = serverProcess;
  serverProcess = null;
  if (!proc.killed) {
    try {
      proc.kill();
    } catch {
      // ignore if process already exited
    }
  }
}

async function startBackendServer() {
  const port = await findFreePort();
  serverPort = port;

  const appRoot = app.isPackaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked')
    : path.resolve(__dirname, '..');

  const serverEntry = path.join(appRoot, 'dist-server', 'server.mjs');
  const distDir = path.join(appRoot, 'dist');

  if (!fs.existsSync(serverEntry)) {
    throw new Error(`Missing bundled server entry: ${serverEntry}`);
  }

  let logBuffer = '';
  const appendLog = (chunk) => {
    logBuffer = (logBuffer + String(chunk)).slice(-4000);
  };

  const child = spawn(process.execPath, [serverEntry], {
    cwd: appRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      PORT: String(port),
      HOST: '127.0.0.1',
      PERSONTRACE_DIST_DIR: distDir,
      USER_DATA_PATH: app.getPath('userData'),
      APP_VERSION: app.getVersion(),
      PERSONTRACE_ENV: 'electron',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  serverProcess = child;

  child.stdout?.on('data', (chunk) => {
    appendLog(chunk);
  });
  child.stderr?.on('data', (chunk) => {
    appendLog(chunk);
  });
  child.on('exit', () => {
    if (serverProcess === child) {
      serverProcess = null;
    }
  });

  await waitForServerReady(port, child, () => logBuffer);
  return port;
}

function attachSecondaryWindowGuards(win) {
  win.setAutoHideMenuBar(true);
  win.webContents.setWindowOpenHandler((details) => {
    if (COMPANION_WINDOW_NAMES.has(details.frameName) && isSafeHttpUrl(details.url)) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1180,
          height: 820,
          minWidth: 800,
          minHeight: 600,
          backgroundColor: '#0B0C0E',
          icon: path.join(__dirname, 'icon.png'),
          autoHideMenuBar: true,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }

    if (isSafeHttpUrl(details.url)) {
      void shell.openExternal(details.url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    if (win !== mainWindow) return;
    if (targetUrl.startsWith('data:text/html')) return;
    if (serverPort && targetUrl.startsWith(`http://127.0.0.1:${serverPort}`)) return;

    event.preventDefault();
    if (isSafeHttpUrl(targetUrl)) {
      void shell.openExternal(targetUrl);
    }
  });
}

function attachWebviewGuards(webviewContents) {
  if (!webviewContents || webviewContents.__persontraceWebviewGuarded) return;
  webviewContents.__persontraceWebviewGuarded = true;

  webviewContents.setWindowOpenHandler((details) => {
    if (isSafeHttpUrl(details.url)) {
      try {
        void webviewContents.loadURL(details.url);
      } catch {
        void shell.openExternal(details.url);
      }
    }
    return { action: 'deny' };
  });

  webviewContents.on('will-navigate', (event, targetUrl) => {
    if (targetUrl.startsWith('about:blank')) return;
    if (!isSafeHttpUrl(targetUrl)) {
      event.preventDefault();
    }
  });
}

function createMainWindow(initialUrl = SPLASH_DATA_URL) {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Person Trace',
    backgroundColor: '#0B0C0E',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: true,
    },
  });

  attachSecondaryWindowGuards(mainWindow);

  mainWindow.webContents.on('will-attach-webview', (_event, webPreferences) => {
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
  });

  mainWindow.webContents.on('did-attach-webview', (_event, webviewContents) => {
    attachWebviewGuards(webviewContents);
  });

  mainWindow.webContents.on('did-create-window', (childWindow) => {
    attachSecondaryWindowGuards(childWindow);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      const loadedUrl = mainWindow.webContents.getURL();
      if (!loadedUrl.startsWith('data:text/html')) {
        mainWindow.webContents.send('updater:status', getUpdaterStatusSnapshot());
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(initialUrl);
}

async function collectMediaEntriesRecursively(rootDir) {
  const rootName = path.basename(rootDir) || rootDir;
  const collected = [];

  async function walk(currentDir, relPrefix) {
    let entries;
    try {
      entries = await fs.promises.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(currentDir, entry.name);
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        await walk(fullPath, nextRel);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        const mimeType = MEDIA_MIME_BY_EXT[ext];
        if (!mimeType) continue;

        try {
          const stat = await fs.promises.stat(fullPath);
          if (!stat.isFile() || stat.size > MAX_IPC_FILE_BYTES) continue;
          collected.push({
            name: entry.name,
            relativePath: `${rootName}/${nextRel}`,
            fullPath,
            sizeBytes: stat.size,
            mimeType,
          });
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  await walk(rootDir, '');
  return { rootName, collected };
}

async function readCollectedFilesInBatches(entries, concurrency = FOLDER_READ_CONCURRENCY) {
  const results = new Array(entries.length);
  let cursor = 0;

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= entries.length) break;
      const item = entries[idx];
      try {
        const buffer = await fs.promises.readFile(item.fullPath);
        results[idx] = {
          name: item.name,
          relativePath: item.relativePath,
          fullPath: item.fullPath,
          sizeBytes: item.sizeBytes,
          mimeType: item.mimeType,
          data: buffer,
        };
      } catch {
        // Skip files that cannot be read
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, entries.length)) },
    () => worker()
  );
  await Promise.all(workers);

  return results.filter(Boolean);
}

function registerIpcHandlers() {
  ipcMain.handle('persontrace:pick-image-folder', async () => {
    const dialogResult = await dialog.showOpenDialog(
      mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined,
      {
        title: 'Select Image Folder to Scan',
        properties: ['openDirectory'],
      }
    );

    if (dialogResult.canceled || !dialogResult.filePaths || dialogResult.filePaths.length === 0) {
      return {
        canceled: true,
        folderPath: '',
        folderName: '',
        files: [],
      };
    }

    const folderPath = dialogResult.filePaths[0];
    const { rootName, collected } = await collectMediaEntriesRecursively(folderPath);
    const files = await readCollectedFilesInBatches(collected, FOLDER_READ_CONCURRENCY);

    return {
      canceled: false,
      folderPath,
      folderName: rootName,
      files,
    };
  });

  ipcMain.handle('persontrace:trash-files', async (_event, rawPaths) => {
    if (!Array.isArray(rawPaths)) {
      return {
        ok: false,
        trashed: [],
        failed: [{ path: '', error: 'Expected an array of local file paths.' }],
      };
    }

    const seen = new Set();
    const trashed = [];
    const failed = [];

    for (const rawPath of rawPaths) {
      if (typeof rawPath !== 'string' || !rawPath.trim() || rawPath.includes('\0')) {
        continue;
      }

      if (!path.isAbsolute(rawPath)) {
        failed.push({ path: rawPath, error: 'Path must be an absolute local path.' });
        continue;
      }

      const resolvedPath = path.resolve(rawPath);
      const dedupeKey = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);

      const ext = path.extname(resolvedPath).toLowerCase();
      if (!MEDIA_MIME_BY_EXT[ext]) {
        failed.push({ path: rawPath, error: 'Refused to trash non-media file type.' });
        continue;
      }

      try {
        const stat = await fs.promises.lstat(resolvedPath);
        if (!stat.isFile()) {
          failed.push({ path: rawPath, error: 'Target is not a regular file.' });
          continue;
        }
        await shell.trashItem(resolvedPath);
        trashed.push(rawPath);
      } catch (err) {
        failed.push({
          path: rawPath,
          error: err instanceof Error ? err.message : 'Failed to move file to Recycle Bin.',
        });
      }
    }

    return {
      ok: failed.length === 0,
      trashed,
      failed,
    };
  });

  ipcMain.handle('updater:get-status', () => {
    return getUpdaterStatusSnapshot();
  });

  ipcMain.handle('updater:check', async () => {
    if (!app.isPackaged) {
      return sendUpdaterStatus({
        status: 'dev',
        percent: null,
        bytesPerSecond: null,
        transferred: null,
        total: null,
        message: 'Auto-updates are disabled in development mode.',
      });
    }

    if (!autoUpdater) {
      return sendUpdaterStatus({
        status: 'error',
        percent: null,
        bytesPerSecond: null,
        transferred: null,
        total: null,
        message: 'Updater module is unavailable.',
      });
    }

    attachAutoUpdaterListeners();
    return runUpdateCheck();
  });

  ipcMain.handle('updater:install', () => {
    if (!app.isPackaged || !autoUpdater) {
      return {
        ok: false,
        message: 'Update installation is only available in packaged builds.',
      };
    }

    if (latestUpdaterState.status !== 'downloaded') {
      return {
        ok: false,
        message: 'No downloaded update is ready to install.',
      };
    }

    isQuitting = true;
    stopServerProcess();
    setImmediate(() => {
      try {
        autoUpdater.quitAndInstall();
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`[Person Trace Updater] quitAndInstall failed: ${message}`);
        isQuitting = false;
        sendUpdaterStatus({
          status: 'error',
          message: `Failed to restart for update: ${message}`,
        });
      }
    });

    return { ok: true };
  });
}

app.on('before-quit', () => {
  isQuitting = true;
  stopServerProcess();
});

app.on('will-quit', () => {
  stopServerProcess();
});

app.on('window-all-closed', () => {
  isQuitting = true;
  stopServerProcess();
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

process.on('exit', () => {
  stopServerProcess();
});

const PROCESS_START_MS = Date.now();

let autoUpdaterInitialized = false;
let autoUpdaterListenersAttached = false;
let isCheckingForUpdate = false;
let latestUpdaterState = {
  status: 'idle',
  currentVersion: '',
  availableVersion: null,
  releaseNotes: null,
  percent: null,
  bytesPerSecond: null,
  transferred: null,
  total: null,
  message: '',
  isPackaged: false,
  available: false,
};

function decodeHtmlEntities(input) {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function normalizeReleaseNotes(rawNotes, maxLength = 4000) {
  if (!rawNotes) return null;

  const chunks = [];
  if (typeof rawNotes === 'string') {
    chunks.push(rawNotes);
  } else if (Array.isArray(rawNotes)) {
    for (const entry of rawNotes) {
      if (!entry) continue;
      if (typeof entry === 'string') {
        chunks.push(entry);
      } else if (typeof entry === 'object' && entry.note) {
        const prefix = entry.version ? `v${String(entry.version).replace(/^v/i, '')}: ` : '';
        chunks.push(`${prefix}${String(entry.note)}`);
      }
    }
  } else {
    return null;
  }

  const combined = chunks
    .map((chunk) =>
      decodeHtmlEntities(
        String(chunk)
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<li[^>]*>/gi, '• ')
          .replace(/<\/(li|p|div|h[1-6]|ul|ol)>/gi, '\n')
          .replace(/<[^>]+>/g, '')
      )
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{2,}/g, '\n')
        .trim()
    )
    .filter(Boolean)
    .join('\n\n')
    .trim();

  if (!combined) return null;
  if (combined.length > maxLength) {
    return `${combined.slice(0, maxLength).trimEnd()}…`;
  }
  return combined;
}

function getCurrentAppVersion() {
  try {
    return app.getVersion();
  } catch {
    return '';
  }
}

function getUpdaterStatusSnapshot() {
  return {
    ...latestUpdaterState,
    currentVersion: getCurrentAppVersion(),
    isPackaged: Boolean(app.isPackaged),
    available: Boolean(autoUpdater),
  };
}

function sendUpdaterStatus(patch) {
  latestUpdaterState = {
    ...getUpdaterStatusSnapshot(),
    ...patch,
  };

  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    mainWindow.webContents &&
    !mainWindow.webContents.isDestroyed()
  ) {
    mainWindow.webContents.send('updater:status', latestUpdaterState);
  }

  return latestUpdaterState;
}

function attachAutoUpdaterListeners() {
  if (autoUpdaterListenersAttached || !autoUpdater) return;
  autoUpdaterListenersAttached = true;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => {
    console.log('[Person Trace Updater] Checking GitHub Releases for updates...');
    sendUpdaterStatus({
      status: 'checking',
      releaseNotes: null,
      percent: null,
      bytesPerSecond: null,
      transferred: null,
      total: null,
      message: 'Checking for updates...',
    });
  });

  autoUpdater.on('update-available', (info) => {
    const version = info && info.version ? String(info.version) : 'unknown';
    const releaseNotes = normalizeReleaseNotes(info && info.releaseNotes);
    console.log(`[Person Trace Updater] Update available: v${version}. Downloading in background...`);
    sendUpdaterStatus({
      status: 'available',
      availableVersion: version,
      releaseNotes,
      percent: 0,
      bytesPerSecond: null,
      transferred: 0,
      total: null,
      message: `Update v${version} available. Downloading...`,
    });
  });

  autoUpdater.on('update-not-available', (info) => {
    const version = info && info.version ? String(info.version) : getCurrentAppVersion();
    console.log(`[Person Trace Updater] App is up to date (v${version}).`);
    sendUpdaterStatus({
      status: 'not-available',
      availableVersion: null,
      releaseNotes: null,
      percent: null,
      bytesPerSecond: null,
      transferred: null,
      total: null,
      message: `You are up to date (v${version}).`,
    });
  });

  autoUpdater.on('download-progress', (progress) => {
    const rawPercent = progress && typeof progress.percent === 'number' ? progress.percent : 0;
    const percent = Math.max(0, Math.min(100, rawPercent));
    sendUpdaterStatus({
      status: 'downloading',
      percent,
      bytesPerSecond:
        progress && typeof progress.bytesPerSecond === 'number' ? progress.bytesPerSecond : null,
      transferred:
        progress && typeof progress.transferred === 'number' ? progress.transferred : null,
      total: progress && typeof progress.total === 'number' ? progress.total : null,
      message: `Downloading update (${Math.round(percent)}%)...`,
    });
  });

  autoUpdater.on('update-downloaded', (info) => {
    const version = info && info.version ? String(info.version) : 'unknown';
    const releaseNotes = normalizeReleaseNotes(info && info.releaseNotes);
    console.log(
      `[Person Trace Updater] Update downloaded: v${version}. It will install automatically when the app quits.`
    );
    sendUpdaterStatus({
      status: 'downloaded',
      availableVersion: version,
      releaseNotes,
      percent: 100,
      bytesPerSecond: null,
      message: `Update v${version} ready to install.`,
    });
  });

  autoUpdater.on('error', (err) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Person Trace Updater] Auto-update error: ${message}`);
    sendUpdaterStatus({
      status: 'error',
      bytesPerSecond: null,
      message,
    });
  });
}

async function runUpdateCheck() {
  if (!app.isPackaged || !autoUpdater) {
    return getUpdaterStatusSnapshot();
  }

  if (isCheckingForUpdate) {
    return getUpdaterStatusSnapshot();
  }

  isCheckingForUpdate = true;
  try {
    await autoUpdater.checkForUpdates();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Person Trace Updater] checkForUpdates failed: ${message}`);
    sendUpdaterStatus({
      status: 'error',
      bytesPerSecond: null,
      message,
    });
  } finally {
    isCheckingForUpdate = false;
  }

  return getUpdaterStatusSnapshot();
}

function setupAutoUpdater() {
  if (autoUpdaterInitialized) return;
  autoUpdaterInitialized = true;

  if (!app.isPackaged) {
    console.log('[Person Trace Updater] Skipping update check in unpackaged/dev mode.');
    latestUpdaterState = {
      ...getUpdaterStatusSnapshot(),
      status: 'dev',
      message: 'Auto-updates are disabled in development mode.',
    };
    return;
  }

  if (!autoUpdater) {
    console.warn('[Person Trace Updater] autoUpdater module unavailable; skipping update check.');
    latestUpdaterState = {
      ...getUpdaterStatusSnapshot(),
      status: 'error',
      message: 'Updater module is unavailable.',
    };
    return;
  }

  try {
    attachAutoUpdaterListeners();
    void runUpdateCheck();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[Person Trace Updater] Failed to initialize auto-updater: ${message}`);
    sendUpdaterStatus({
      status: 'error',
      message,
    });
  }
}

app.whenReady().then(async () => {
  registerIpcHandlers();
  createMainWindow(SPLASH_DATA_URL);
    console.log(`[Person Trace] Splash window created in ${Date.now() - PROCESS_START_MS}ms`);
  setupAutoUpdater();

  app.on('activate', () => {
    if (!isQuitting && BrowserWindow.getAllWindows().length === 0) {
      createMainWindow(
        serverPort ? `http://127.0.0.1:${serverPort}` : SPLASH_DATA_URL
      );
    }
  });

  try {
    const port = await startBackendServer();
    console.log(
      `[Person Trace] Backend ready on http://127.0.0.1:${port} in ${Date.now() - PROCESS_START_MS}ms`
    );
    if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
      void mainWindow.loadURL(`http://127.0.0.1:${port}`);
    }
  } catch (err) {
    stopServerProcess();
    if (!isQuitting) {
      const message = err instanceof Error ? err.message : String(err);
      dialog.showErrorBox('Person Trace Failed to Start', message);
      app.quit();
    }
  }
});
