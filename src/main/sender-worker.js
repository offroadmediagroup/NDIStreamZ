'use strict';

// One worker thread per feed. It owns the NDI sender so that NDI's encode
// and frame pacing never block the UI thread, and it keeps audio and video
// on one shared wall clock (see av-sync.js).
//
// Messages in:  { type: 'frame', buf: ArrayBuffer, width, height, captureMs, layout: 'BGRX' | 'RGBX' }
//               { type: 'audio', data: Float32Array (planar), sampleRate, channels, samples, captureMs }
//               { type: 'config', audioOffsetMs }
//               { type: 'resync' }
//               { type: 'stop' }
// Messages out: { type: 'ready' } | { type: 'error', message }
//               { type: 'stats', connections, fps, driftMs, correctionPpm, resyncs }

const { parentPort, workerData } = require('worker_threads');
const ndi = require('./ndi');
const { AudioAligner, nowMs, toTimecode } = require('./av-sync');

const { name, width, height, fpsN, fpsD, ndiDirs, groups } = workerData;
const frameMs = (1000 * fpsD) / fpsN;
const MAX_OFFSET_MS = 2000;

let sender;
try {
  sender = new ndi.Sender(name, { clockVideo: true, groups }, ndiDirs);
  parentPort.postMessage({ type: 'ready' });
} catch (e) {
  parentPort.postMessage({ type: 'error', message: e.message });
  process.exit(0);
}

// Positive offset = audio later (delay audio). Negative = audio earlier (delay video).
let audioOffsetMs = clampOffset(workerData.audioOffsetMs || 0);

let current = { buf: Buffer.alloc(width * height * 4), captureMs: null, layout: 'BGRX' }; // black until the page paints
const videoQueue = []; // frames held back when video is delayed
const audioQueue = []; // aligned audio chunks waiting for their release time
let aligner = new AudioAligner({ sampleRate: 48000, channels: 2 });
let lastVideoTc = 0;
let lastFrame = null;
let running = true;
let sent = 0;
let resyncs = 0;
let lastStats = nowMs();

function clampOffset(v) {
  return Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, Number(v) || 0));
}

function resync() {
  aligner = new AudioAligner({ sampleRate: 48000, channels: 2 });
  audioQueue.length = 0;
  // Keep only the newest pending frame so video catches up immediately.
  if (videoQueue.length) current = videoQueue[videoQueue.length - 1];
  videoQueue.length = 0;
  lastVideoTc = 0;
  resyncs++;
}

function flushAudio() {
  const now = nowMs();
  const delay = Math.max(0, audioOffsetMs);
  while (audioQueue.length && audioQueue[0].tcMs + delay <= now) {
    const a = audioQueue.shift();
    sender.audio(a.data, 48000, 2, a.samples, toTimecode(a.tcMs + delay));
  }
}

parentPort.on('message', (msg) => {
  switch (msg.type) {
    case 'frame':
      if (msg.width === width && msg.height === height) {
        videoQueue.push({ buf: Buffer.from(msg.buf), captureMs: msg.captureMs, layout: msg.layout || 'BGRX' });
        // Never hold more than the offset needs (plus a little), to bound memory.
        const maxFrames = Math.ceil(Math.max(0, -audioOffsetMs) / frameMs) + 6;
        while (videoQueue.length > maxFrames) current = videoQueue.shift();
      }
      break;
    case 'audio': {
      if (msg.samples <= 0) break;
      const out = aligner.push(msg.data, msg.samples, msg.captureMs ?? nowMs());
      if (out && out.samples > 0) audioQueue.push(out);
      // Bound the queue in case the clock jumps backwards.
      while (audioQueue.length > 200) audioQueue.shift();
      flushAudio();
      break;
    }
    case 'config':
      if ('audioOffsetMs' in msg) audioOffsetMs = clampOffset(msg.audioOffsetMs);
      break;
    case 'resync':
      resync();
      break;
    case 'stop':
      running = false;
      break;
  }
});

function nextVideoFrame() {
  const delay = Math.max(0, -audioOffsetMs);
  const now = nowMs();
  while (videoQueue.length && (videoQueue[0].captureMs ?? 0) + delay <= now) current = videoQueue.shift();
  return current;
}

function loop() {
  if (!running) {
    sender.close();
    process.exit(0);
    return;
  }
  const f = nextVideoFrame();
  // Stamp video on the same wall clock as audio: a new frame keeps its paint
  // time (plus any deliberate video delay); a repeated frame is stamped "now".
  const now0 = nowMs();
  const delay = Math.max(0, -audioOffsetMs);
  let tc = f !== lastFrame && f.captureMs != null ? f.captureMs + delay : now0;
  if (tc <= lastVideoTc) tc = lastVideoTc + 1;
  if (tc > now0 || tc < now0 - 5000) tc = now0; // never stamp ahead of release; guard clock jumps
  lastFrame = f;
  lastVideoTc = tc;

  // clock_video=true makes this call block until the next frame slot,
  // so repeating the latest frame gives a steady output rate even when
  // the page is idle and Chromium stops painting.
  sender.video(f.buf, width, height, fpsN, fpsD, f.layout, toTimecode(tc));
  sent++;
  flushAudio();

  const now = nowMs();
  if (now - lastStats >= 1000) {
    const st = aligner.stats();
    parentPort.postMessage({
      type: 'stats',
      connections: sender.connections(),
      fps: Math.round((sent * 1000) / (now - lastStats)),
      driftMs: st.driftMs,
      correctionPpm: st.correctionPpm,
      resyncs: resyncs + aligner.hardResyncs,
    });
    sent = 0;
    lastStats = now;
  }
  setImmediate(loop); // yield so queued frame/audio messages are handled
}

loop();
