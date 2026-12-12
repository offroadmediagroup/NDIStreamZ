'use strict';

const path = require('path');
const { EventEmitter } = require('events');
const { Worker } = require('worker_threads');
const { BrowserWindow, session } = require('electron');
const { chromeUserAgent } = require('./ua');
const { fpsRational, autoZoom } = require('./util');
const { nowMs } = require('./av-sync');

function partitionFor(profile) {
  return `persist:ndistreamz-${(profile || 'default').replace(/[^a-z0-9_-]/gi, '_')}`;
}

function prepareSession(profile) {
  const ses = session.fromPartition(partitionFor(profile));
  ses.setUserAgent(chromeUserAgent());
  return ses;
}

/**
 * A Feed is one website rendered offscreen and published as one NDI source.
 */
class Feed extends EventEmitter {
  constructor(config, { ndiDirs }) {
    super();
    this.config = { ...config };
    this.ndiDirs = ndiDirs;
    this.win = null;
    this.worker = null;
    this.state = 'stopped';
    this.error = null;
    this.stats = { connections: 0, fps: 0 };
    this.videoRect = null;
    // What "Video only" is sending: 'stream' (frames from the video player itself),
    // 'blocked' (site won't let us read its video: cropping the page instead), 'none' (no video found).
    this.extract = { state: 'none', srcWidth: 0, srcHeight: 0 };
    this.lastImage = null;
    this.previewTimer = null;
  }

  get id() { return this.config.id; }

  get zoom() {
    const z = this.config.zoom;
    if (z && z !== 'auto') return Number(z);
    return autoZoom(this.config.width, this.config.height);
  }

  snapshot() {
    return { ...this.config, state: this.state, error: this.error, stats: this.stats, currentUrl: this.currentUrl || '', extract: this.extract };
  }

  setState(state, error = null) {
    this.state = state;
    this.error = error;
    this.emit('changed', this.snapshot());
  }

  start() {
    if (this.win) return;
    const { width, height, fps, url, name, profile } = this.config;
    const rate = fpsRational(fps);
    this.setState('starting');

    this.worker = new Worker(path.join(__dirname, 'sender-worker.js'), {
      workerData: {
        name,
        width,
        height,
        fpsN: rate.n,
        fpsD: rate.d,
        ndiDirs: this.ndiDirs,
        groups: this.config.groups || null,
        audioOffsetMs: this.config.audioOffsetMs || 0,
      },
    });
    this.worker.on('message', (m) => {
      if (m.type === 'ready') this.setState('live');
      else if (m.type === 'error') { this.stop(); this.setState('error', m.message); }
      else if (m.type === 'stats') {
        const { type, ...stats } = m;
        this.stats = stats;
        this.emit('changed', this.snapshot());
      }
    });
    this.worker.on('error', (e) => { this.stop(); this.setState('error', e.message); });

    prepareSession(profile);
    this.win = new BrowserWindow({
      show: false,
      width,
      height,
      useContentSize: true,
      frame: false,
      webPreferences: {
        offscreen: true,
        partition: partitionFor(profile),
        preload: path.join(__dirname, '..', 'preload', 'feed-preload.js'),
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false,
        autoplayPolicy: 'no-user-gesture-required',
        zoomFactor: this.zoom,
      },
    });
    const wc = this.win.webContents;
    wc.setFrameRate(Math.min(240, Math.ceil(rate.n / rate.d)));
    wc.setAudioMuted(!this.config.monitorAudio);
    wc.on('did-finish-load', () => wc.setZoomFactor(this.zoom));
    wc.on('did-start-navigation', (_e, _u, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) this.setExtract({ state: 'none', srcWidth: 0, srcHeight: 0 });
    });
    wc.on('paint', (_e, _dirty, image) => this.onPaint(image));
    wc.on('render-process-gone', () => { if (this.win) wc.reload(); });
    wc.setWindowOpenHandler(({ url: target }) => {
      // Keep everything in this one offscreen page.
      wc.loadURL(target);
      return { action: 'deny' };
    });
    wc.on('did-navigate', (_e, u) => { this.currentUrl = u; this.emit('changed', this.snapshot()); });
    wc.loadURL(url);

    this.previewTimer = setInterval(() => this.emitPreview(), 1000);
    this.liveTimer = setInterval(() => {
      if (this.config.stayLive && this.win) this.win.webContents.send('ndistreamz:command', 'live-check');
    }, 10000);
  }

  stop() {
    clearInterval(this.previewTimer);
    clearInterval(this.liveTimer);
    this.previewTimer = null;
    this.liveTimer = null;
    if (this.worker) {
      this.worker.postMessage({ type: 'stop' });
      const w = this.worker;
      setTimeout(() => w.terminate(), 2000);
      this.worker = null;
    }
    if (this.win) {
      this.win.destroy();
      this.win = null;
    }
    this.lastImage = null;
    this.stats = { connections: 0, fps: 0 };
    if (this.state !== 'error') this.setState('stopped');
  }

  update(config) {
    const needsRestart = ['width', 'height', 'fps', 'name', 'profile', 'groups'].some((k) => k in config && config[k] !== this.config[k]);
    Object.assign(this.config, config);
    if (!this.win) return this.emit('changed', this.snapshot());
    if (needsRestart) {
      this.stop();
      this.start();
      return;
    }
    const wc = this.win.webContents;
    if ('url' in config) wc.loadURL(this.config.url);
    if ('zoom' in config) wc.setZoomFactor(this.zoom);
    if ('mode' in config) this.sendExtractConfig();
    if ('monitorAudio' in config) wc.setAudioMuted(!this.config.monitorAudio);
    if ('audioOffsetMs' in config && this.worker) this.worker.postMessage({ type: 'config', audioOffsetMs: this.config.audioOffsetMs });
    this.emit('changed', this.snapshot());
  }

  /** Tell the page whether to pull frames from its video, and at what size. */
  sendExtractConfig() {
    if (!this.win) return;
    const { width, height, fps, mode } = this.config;
    const rate = fpsRational(fps);
    this.win.webContents.send('ndistreamz:extract', mode === 'video' ? { width, height, fps: rate.n / rate.d } : null);
    if (mode !== 'video') this.setExtract({ state: 'none', srcWidth: 0, srcHeight: 0 });
  }

  setExtract(info) {
    const changed = info.state !== this.extract.state || info.srcWidth !== this.extract.srcWidth || info.srcHeight !== this.extract.srcHeight;
    this.extract = { state: info.state, srcWidth: info.srcWidth | 0, srcHeight: info.srcHeight | 0 };
    if (changed) this.emit('changed', this.snapshot());
  }

  /** A frame pulled straight from the page's video player (RGBA, already at output size). */
  onStreamFrame(msg) {
    if (!this.worker || this.config.mode !== 'video') return;
    const { width, height } = this.config;
    if (msg.width !== width || msg.height !== height || !msg.data || msg.data.byteLength !== width * height * 4) return;
    const d = msg.data;
    const ab = d.byteOffset === 0 && d.byteLength === d.buffer.byteLength ? d.buffer : d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
    this.worker.postMessage({ type: 'frame', buf: ab, width, height, captureMs: msg.captureMs, layout: 'RGBX' }, [ab]);
  }

  /** Called by the preload with the on-page position of the main video. */
  setVideoRect(rect) { this.videoRect = rect; }

  /** Planar float audio from the page. */
  onAudio(msg) {
    if (!this.worker) return;
    this.worker.postMessage({ type: 'audio', ...msg });
  }

  /** Re-lock audio to video without restarting the feed. */
  resync() {
    if (this.worker) this.worker.postMessage({ type: 'resync' });
  }

  onPaint(image) {
    if (!this.worker || image.isEmpty()) return;
    const captureMs = nowMs();
    this.lastImage = image;
    const { width, height, mode } = this.config;
    // The video player's own frames are being sent; the page render is only for the preview.
    if (mode === 'video' && this.extract.state === 'stream') return;
    let bitmap;
    if (mode === 'video' && this.videoRect) {
      bitmap = this.cropToVideo(image);
    }
    if (!bitmap) {
      const size = image.getSize();
      const img = size.width === width && size.height === height ? image : image.resize({ width, height, quality: 'good' });
      bitmap = img.toBitmap();
    }
    if (bitmap.length !== width * height * 4) return;
    const ab = bitmap.byteOffset === 0 && bitmap.byteLength === bitmap.buffer.byteLength
      ? bitmap.buffer
      : bitmap.buffer.slice(bitmap.byteOffset, bitmap.byteOffset + bitmap.byteLength);
    this.worker.postMessage({ type: 'frame', buf: ab, width, height, captureMs }, [ab]);
  }

  /** Crop the painted page to the video element and letterbox it into the output size. */
  cropToVideo(image) {
    const { width, height } = this.config;
    const size = image.getSize();
    const scale = (size.width / width) * this.zoom; // CSS px -> image px
    const r = this.videoRect;
    const x = Math.max(0, Math.round(r.x * scale));
    const y = Math.max(0, Math.round(r.y * scale));
    const w = Math.min(size.width - x, Math.round(r.width * scale));
    const h = Math.min(size.height - y, Math.round(r.height * scale));
    if (w < 16 || h < 16) return null;

    // Fit inside the output keeping aspect ratio (the <video> box may itself be letterboxed).
    const ar = r.videoWidth && r.videoHeight ? r.videoWidth / r.videoHeight : w / h;
    let cw = w, ch = h, cx = x, cy = y;
    if (w / h > ar) { cw = Math.round(h * ar); cx = x + Math.round((w - cw) / 2); }
    else if (w / h < ar) { ch = Math.round(w / ar); cy = y + Math.round((h - ch) / 2); }

    let fw = width, fh = Math.round(width / ar);
    if (fh > height) { fh = height; fw = Math.round(height * ar); }
    fw = Math.max(2, fw); fh = Math.max(2, fh);

    const cropped = image.crop({ x: cx, y: cy, width: cw, height: ch }).resize({ width: fw, height: fh, quality: 'good' });
    const src = cropped.toBitmap();
    if (src.length !== fw * fh * 4) return null;
    if (fw === width && fh === height) return src;

    const out = Buffer.alloc(width * height * 4); // black (alpha ignored, sent as BGRX)
    const ox = Math.floor((width - fw) / 2);
    const oy = Math.floor((height - fh) / 2);
    const rowBytes = fw * 4;
    for (let row = 0; row < fh; row++) {
      src.copy(out, ((oy + row) * width + ox) * 4, row * rowBytes, (row + 1) * rowBytes);
    }
    return out;
  }

  emitPreview() {
    if (!this.lastImage || this.listenerCount('preview') === 0) return;
    const img = this.lastImage.resize({ width: 480 });
    this.emit('preview', img.toDataURL());
  }

  // ---- remote interaction from the control window ----

  /** x, y are 0..1 positions on the preview. */
  click(x, y) {
    if (!this.win) return;
    const wc = this.win.webContents;
    const px = Math.round((x * this.config.width) / this.zoom);
    const py = Math.round((y * this.config.height) / this.zoom);
    wc.sendInputEvent({ type: 'mouseMove', x: px, y: py });
    wc.sendInputEvent({ type: 'mouseDown', x: px, y: py, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: px, y: py, button: 'left', clickCount: 1 });
  }

  scroll(x, y, deltaY) {
    if (!this.win) return;
    const px = Math.round((x * this.config.width) / this.zoom);
    const py = Math.round((y * this.config.height) / this.zoom);
    this.win.webContents.sendInputEvent({ type: 'mouseWheel', x: px, y: py, deltaX: 0, deltaY: -deltaY, canScroll: true });
  }

  typeText(text) {
    if (!this.win) return;
    const wc = this.win.webContents;
    for (const ch of text) {
      if (ch === '\n') {
        wc.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
        wc.sendInputEvent({ type: 'char', keyCode: '\r' });
        wc.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
      } else {
        wc.sendInputEvent({ type: 'char', keyCode: ch });
      }
    }
  }

  key(keyCode) {
    if (!this.win) return;
    const wc = this.win.webContents;
    wc.sendInputEvent({ type: 'keyDown', keyCode });
    wc.sendInputEvent({ type: 'keyUp', keyCode });
  }

  command(cmd) {
    if (!this.win) return;
    const wc = this.win.webContents;
    switch (cmd) {
      case 'reload': wc.reload(); break;
      case 'back': if (wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack(); break;
      case 'forward': if (wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward(); break;
      case 'home': wc.loadURL(this.config.url); break;
      case 'resync':
        this.resync();
        wc.send('ndistreamz:command', 'resync');
        break;
      case 'live':
      case 'live-check':
      case 'playpause':
      case 'play':
      case 'pause':
      case 'fullscreen-video':
        wc.send('ndistreamz:command', cmd);
        break;
    }
  }
}

module.exports = { Feed, partitionFor, prepareSession, fpsRational };
