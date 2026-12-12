'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { app, BrowserWindow, ipcMain, shell, Menu } = require('electron');
const { Feed, prepareSession, partitionFor } = require('./feed');
const { chromeUserAgent } = require('./ua');
const ndi = require('./ndi');

app.userAgentFallback = chromeUserAgent();
// Keep offscreen pages rendering and playing at full speed when nothing is visible.
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) app.quit();

const feeds = new Map(); // id -> Feed
let control = null;

// ---------- persistence ----------

const storeFile = () => path.join(app.getPath('userData'), 'feeds.json');

function loadStore() {
  try {
    return JSON.parse(fs.readFileSync(storeFile(), 'utf8'));
  } catch {
    return { feeds: [], settings: {} };
  }
}

let store = { feeds: [], settings: {} };

function saveStore() {
  store.feeds = [...feeds.values()].map((f) => f.config);
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true });
  fs.writeFileSync(storeFile(), JSON.stringify(store, null, 2));
}

// Extra folders to search for the NDI runtime: a copy shipped next to the app, and a user-chosen folder.
function ndiDirs() {
  const dirs = [path.join(process.resourcesPath || '', 'ndi')];
  if (store.settings.ndiDir) dirs.unshift(store.settings.ndiDir);
  return dirs;
}

// ---------- feeds ----------

const DEFAULT_FEED = {
  name: 'NDIStreamZ 1',
  url: 'https://www.youtube.com',
  width: 1920,
  height: 1080,
  fps: 30,
  mode: 'video',
  zoom: 'auto',
  profile: 'default',
  monitorAudio: false,
  autoStart: false,
  audioOffsetMs: 0,
  stayLive: false,
};

function broadcast(channel, payload) {
  if (control && !control.isDestroyed()) control.webContents.send(channel, payload);
}

function addFeed(config) {
  const feed = new Feed({ ...DEFAULT_FEED, ...config, id: config.id || crypto.randomUUID() }, { ndiDirs: ndiDirs() });
  feed.on('changed', (snap) => broadcast('feeds:changed', snap));
  feed.on('preview', (dataUrl) => broadcast('feeds:preview', { id: feed.id, dataUrl }));
  feeds.set(feed.id, feed);
  return feed;
}

function feedForWebContents(wc) {
  for (const f of feeds.values()) if (f.win && f.win.webContents === wc) return f;
  return null;
}

function nextName() {
  let i = feeds.size + 1;
  const names = new Set([...feeds.values()].map((f) => f.config.name));
  while (names.has(`NDIStreamZ ${i}`)) i++;
  return `NDIStreamZ ${i}`;
}

// ---------- login / interactive window ----------

function openLoginWindow(feed) {
  prepareSession(feed.config.profile);
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    title: `Sign in / browse: ${feed.config.name} (profile "${feed.config.profile}")`,
    webPreferences: { partition: partitionFor(feed.config.profile), contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'allow' }));
  win.loadURL(feed.win ? feed.win.webContents.getURL() : feed.config.url);
  win.on('closed', () => {
    // Pick up the new cookies in any running feed that shares this profile.
    for (const f of feeds.values()) if (f.win && f.config.profile === feed.config.profile) f.command('reload');
  });
}

// ---------- IPC from the page preload ----------

ipcMain.on('ndistreamz:audio', (e, msg) => {
  const f = feedForWebContents(e.sender);
  if (f) f.onAudio(msg);
});
ipcMain.on('ndistreamz:frame', (e, msg) => {
  const f = feedForWebContents(e.sender);
  if (f) f.onStreamFrame(msg);
});
ipcMain.on('ndistreamz:extract-state', (e, info) => {
  const f = feedForWebContents(e.sender);
  if (f) f.setExtract(info);
});
ipcMain.on('ndistreamz:extract-ready', (e) => {
  const f = feedForWebContents(e.sender);
  if (f) f.sendExtractConfig();
});
ipcMain.on('ndistreamz:video-rect', (e, rect) => {
  const f = feedForWebContents(e.sender);
  if (f) f.setVideoRect(rect);
});

// ---------- IPC from the control window ----------

ipcMain.handle('app:init', () => ({
  feeds: [...feeds.values()].map((f) => f.snapshot()),
  ndi: ndi.status(ndiDirs()),
  platform: process.platform,
  version: app.getVersion(),
}));
ipcMain.handle('ndi:status', () => ndi.status(ndiDirs()));
ipcMain.handle('ndi:download', () => shell.openExternal(ndi.NDI_DOWNLOAD_URL));

ipcMain.handle('feeds:add', (_e, config = {}) => {
  const f = addFeed({ ...config, name: config.name || nextName() });
  saveStore();
  return f.snapshot();
});
ipcMain.handle('feeds:update', (_e, id, patch) => {
  const f = feeds.get(id);
  if (!f) return null;
  f.update(patch);
  saveStore();
  return f.snapshot();
});
ipcMain.handle('feeds:remove', (_e, id) => {
  const f = feeds.get(id);
  if (f) { f.stop(); feeds.delete(id); saveStore(); }
  return true;
});
ipcMain.handle('feeds:start', (_e, id) => {
  const f = feeds.get(id);
  if (!f) return null;
  const st = ndi.status(ndiDirs());
  if (!st.ok) { f.setState('error', st.error); return f.snapshot(); }
  f.start();
  return f.snapshot();
});
ipcMain.handle('feeds:stop', (_e, id) => { feeds.get(id)?.stop(); return feeds.get(id)?.snapshot(); });
ipcMain.handle('feeds:login', (_e, id) => { const f = feeds.get(id); if (f) openLoginWindow(f); });
ipcMain.handle('feeds:click', (_e, id, x, y) => feeds.get(id)?.click(x, y));
ipcMain.handle('feeds:scroll', (_e, id, x, y, dy) => feeds.get(id)?.scroll(x, y, dy));
ipcMain.handle('feeds:type', (_e, id, text) => feeds.get(id)?.typeText(text));
ipcMain.handle('feeds:key', (_e, id, key) => feeds.get(id)?.key(key));
ipcMain.handle('feeds:command', (_e, id, cmd) => feeds.get(id)?.command(cmd));

// ---------- app lifecycle ----------

function createControlWindow() {
  control = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'NDIStreamZ',
    backgroundColor: '#14161a',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'control-preload.js'),
      contextIsolation: true,
      sandbox: true,
    },
  });
  control.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  control.on('closed', () => { control = null; app.quit(); });
}

app.on('second-instance', () => {
  if (control) { if (control.isMinimized()) control.restore(); control.focus(); }
});

app.whenReady().then(() => {
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  store = loadStore();
  for (const cfg of store.feeds || []) addFeed(cfg);
  if (feeds.size === 0) { addFeed({ name: nextName() }); saveStore(); }
  createControlWindow();
  if (ndi.status(ndiDirs()).ok) {
    for (const f of feeds.values()) if (f.config.autoStart) f.start();
  }
  app.on('activate', () => { if (!control) createControlWindow(); });
});

// Closing the control window quits the app (and all feeds) on every platform:
// feeds run invisibly, so leaving them going with no window would be confusing.
// Login windows closing on their own must not quit, hence no default handler.
app.on('window-all-closed', () => {});
app.on('before-quit', () => { for (const f of feeds.values()) f.stop(); });
