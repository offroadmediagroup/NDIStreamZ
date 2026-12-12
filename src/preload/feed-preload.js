'use strict';

// Runs inside every site page a feed loads (isolated world, sandboxed).
//  1. Taps the audio of every <video>/<audio> on the page with Web Audio and
//     streams it to the main process as planar float PCM for NDI.
//  2. In "Video only" mode, pulls each decoded frame straight from the main
//     <video> element (its own resolution, without the page's overlays or
//     controls) and sends it to the main process for NDI.
//     If the site blocks reading its video (cross-origin media), it reports
//     that, and the main process falls back to cropping the rendered page,
//     for which it also reports where the video sits.
//  3. Handles simple playback commands from the control window.

const { ipcRenderer } = require('electron');

const SAMPLE_RATE = 48000;
const BLOCK = 2048; // ~43 ms per block at 48 kHz

let ctx = null;
let mix = null;
const tapped = new WeakSet();

function ensureAudio() {
  if (ctx) return;
  ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
  mix = ctx.createGain();
  // ScriptProcessor is deprecated but, unlike AudioWorklet, it is not subject
  // to the site's Content-Security-Policy, which matters on YouTube/X/etc.
  const proc = ctx.createScriptProcessor(BLOCK, 2, 2);
  proc.onaudioprocess = (e) => {
    const n = e.inputBuffer.length;
    // Wall-clock time this block is heard, from the context clock, so the main
    // process can line it up with video frames (stamped at paint time).
    const ts = ctx.getOutputTimestamp();
    const blockStartCtx = e.playbackTime - n / ctx.sampleRate;
    const captureMs = ts.performanceTime != null
      ? performance.timeOrigin + ts.performanceTime + (blockStartCtx - ts.contextTime) * 1000
      : performance.timeOrigin + performance.now();
    const planar = new Float32Array(n * 2);
    planar.set(e.inputBuffer.getChannelData(0), 0);
    planar.set(e.inputBuffer.numberOfChannels > 1 ? e.inputBuffer.getChannelData(1) : e.inputBuffer.getChannelData(0), n);
    ipcRenderer.send('ndistreamz:audio', { data: planar, sampleRate: ctx.sampleRate, channels: 2, samples: n, captureMs });
    // Output silence from the tap itself; local monitoring goes through `mix` directly.
    e.outputBuffer.getChannelData(0).fill(0);
    e.outputBuffer.getChannelData(1).fill(0);
  };
  mix.connect(proc);
  proc.connect(ctx.destination);
  mix.connect(ctx.destination); // so the page still plays normally (the app mutes it unless monitoring)
}

function tap(el) {
  if (tapped.has(el)) return;
  tapped.add(el);
  try {
    ensureAudio();
    const src = ctx.createMediaElementSource(el);
    src.connect(mix);
  } catch (err) {
    // Already attached to another graph by the site; leave it alone.
  }
  if (ctx.state !== 'running') ctx.resume().catch(() => {});
}

function scan() {
  document.querySelectorAll('video, audio').forEach(tap);
}

function mainVideo() {
  let best = null;
  let bestArea = 0;
  document.querySelectorAll('video').forEach((v) => {
    const r = v.getBoundingClientRect();
    const area = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) *
                 Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    const score = area * (v.paused ? 0.5 : 1) * (v.readyState > 0 ? 1 : 0.1);
    if (score > bestArea) { bestArea = score; best = v; }
  });
  return best;
}

function reportVideoRect() {
  const v = mainVideo();
  if (!v) return ipcRenderer.send('ndistreamz:video-rect', null);
  const r = v.getBoundingClientRect();
  ipcRenderer.send('ndistreamz:video-rect', {
    x: r.left, y: r.top, width: r.width, height: r.height,
    videoWidth: v.videoWidth, videoHeight: v.videoHeight,
  });
}

// ---------- video stream extraction ----------

let extract = null; // { width, height, fps } from the main process, or null when off
let canvas = null;
let c2d = null;
let attached = null; // the <video> we are pulling frames from
let lastSentMs = 0;
let extractState = '';
let extractInfo = '';
const blocked = new WeakSet(); // videos the site does not let us read

function setExtractState(state, srcWidth = 0, srcHeight = 0) {
  const info = `${state}:${srcWidth}x${srcHeight}`;
  if (info === extractInfo) return;
  extractState = state;
  extractInfo = info;
  ipcRenderer.send('ndistreamz:extract-state', { state, srcWidth, srcHeight });
}

function grab(v, meta) {
  const { width: W, height: H, fps } = extract;
  // Keep to the output frame rate (a 60 fps video feeding a 30 fps output sends every other frame).
  const shownAt = meta.expectedDisplayTime || performance.now();
  if (shownAt - lastSentMs < (1000 / fps) * 0.9) return;
  const vw = meta.width || v.videoWidth;
  const vh = meta.height || v.videoHeight;
  if (!vw || !vh) return;

  if (!canvas || canvas.width !== W || canvas.height !== H) {
    canvas = new OffscreenCanvas(W, H);
    c2d = canvas.getContext('2d', { alpha: false });
    c2d.imageSmoothingQuality = 'high';
  }
  // Fit the whole picture inside the output, black bars where the shapes differ.
  const scale = Math.min(W / vw, H / vh);
  const dw = Math.round(vw * scale);
  const dh = Math.round(vh * scale);
  c2d.fillStyle = '#000';
  if (dw !== W || dh !== H) c2d.fillRect(0, 0, W, H);
  c2d.drawImage(v, Math.floor((W - dw) / 2), Math.floor((H - dh) / 2), dw, dh);

  let img;
  try {
    img = c2d.getImageData(0, 0, W, H);
  } catch (err) {
    // Cross-origin video without CORS: the browser won't let any script read it.
    blocked.add(v);
    attached = null;
    setExtractState('blocked');
    return;
  }
  lastSentMs = shownAt;
  ipcRenderer.send('ndistreamz:frame', {
    data: img.data,
    width: W,
    height: H,
    // When this frame is on screen, on the same clock the audio uses.
    captureMs: performance.timeOrigin + shownAt,
  });
  setExtractState('stream', vw, vh);
}

let generation = 0; // stops an older frame loop when we re-attach to the same video

function attach(v) {
  attached = v;
  lastSentMs = 0;
  const gen = ++generation;
  const onFrame = (_now, meta) => {
    if (gen !== generation || attached !== v || !extract) return;
    v.requestVideoFrameCallback(onFrame);
    grab(v, meta);
  };
  v.requestVideoFrameCallback(onFrame);
}

function checkExtraction() {
  if (!extract) { attached = null; return; }
  const v = mainVideo();
  if (!v) { attached = null; setExtractState('none'); return; }
  if (blocked.has(v)) { attached = null; setExtractState('blocked'); return; }
  if (v !== attached) attach(v);
}

ipcRenderer.on('ndistreamz:extract', (_e, cfg) => {
  extract = cfg;
  attached = null;
  generation++;
  extractInfo = '';
  checkExtraction();
});

ipcRenderer.on('ndistreamz:command', (_e, cmd) => {
  const v = mainVideo();
  if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
  if (!v) return;
  if (cmd === 'play') v.play().catch(() => {});
  else if (cmd === 'pause') v.pause();
  else if (cmd === 'playpause') (v.paused ? v.play().catch(() => {}) : v.pause());
  else if (cmd === 'fullscreen-video') v.scrollIntoView({ block: 'center' });
  else if (cmd === 'live-check') {
    // "Stay at live edge": only act when clearly behind, so normal buffering is left alone.
    if (v.seekable.length && !v.paused) {
      const edge = v.seekable.end(v.seekable.length - 1);
      if (Number.isFinite(edge) && v.duration === Infinity && edge - v.currentTime > 8) v.currentTime = edge - 2;
    }
  }
  else if (cmd === 'live' || cmd === 'resync') {
    // Live streams: jump to the live edge (YouTube/Twitch keep a DVR buffer, and
    // after stalls the player can sit behind live with its own A/V offset).
    if (cmd === 'live' && v.seekable.length) {
      const edge = v.seekable.end(v.seekable.length - 1);
      if (Number.isFinite(edge) && edge - v.currentTime > 3) v.currentTime = edge - 2;
    }
    if (v.playbackRate !== 1 && cmd === 'live') v.playbackRate = 1;
    if (v.paused) v.play().catch(() => {});
  }
});

window.addEventListener('DOMContentLoaded', () => {
  if (window.top !== window) return;
  scan();
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(() => { scan(); reportVideoRect(); checkExtraction(); }, 500);
  ipcRenderer.send('ndistreamz:extract-ready');
});
