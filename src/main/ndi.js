'use strict';

// Minimal NDI sender bindings, loaded at runtime with koffi (no compiler needed).
// The NDI runtime itself is NOT bundled: we look for the copy installed by
// NDI Tools / the NDI Runtime, or one placed next to the app (see README).

const fs = require('fs');
const path = require('path');
const koffi = require('koffi');

const INT64_MAX = 9223372036854775807n;
const fourcc = (s) => s.charCodeAt(0) | (s.charCodeAt(1) << 8) | (s.charCodeAt(2) << 16) | (s.charCodeAt(3) << 24);

const FOURCCS = { BGRA: fourcc('BGRA'), BGRX: fourcc('BGRX'), RGBA: fourcc('RGBA'), RGBX: fourcc('RGBX') };
const FRAME_FORMAT_PROGRESSIVE = 1;

const NDI_DOWNLOAD_URL = 'https://ndi.video/tools/';

function libraryFileName() {
  switch (process.platform) {
    case 'win32':
      return process.arch === 'arm64' ? 'Processing.NDI.Lib.arm64.dll' : 'Processing.NDI.Lib.x64.dll';
    case 'darwin':
      return 'libndi.dylib';
    default:
      return 'libndi.so.6';
  }
}

/** Every place we look for the NDI runtime, in order. */
function candidatePaths(extraDirs = []) {
  const file = libraryFileName();
  const dirs = [...extraDirs];
  for (const v of ['NDI_RUNTIME_DIR_V6', 'NDI_RUNTIME_DIR_V5']) {
    if (process.env[v]) dirs.push(process.env[v]);
  }
  if (process.platform === 'win32') {
    const pf = process.env.ProgramFiles || 'C:\\Program Files';
    dirs.push(
      path.join(pf, 'NDI', 'NDI 6 Runtime', 'v6'),
      path.join(pf, 'NDI', 'NDI 6 Tools', 'Runtime'),
      path.join(pf, 'NDI', 'NDI 5 Runtime', 'v5'),
      path.join(pf, 'NDI', 'NDI 6 SDK', 'Bin', 'x64'),
    );
  } else if (process.platform === 'darwin') {
    dirs.push(
      '/usr/local/lib',
      '/opt/homebrew/lib',
      '/Library/NDI SDK for Apple/lib/macOS',
      '/Library/NDI 6 SDK/lib/macOS',
    );
  } else {
    dirs.push('/usr/lib', '/usr/local/lib', '/usr/lib/x86_64-linux-gnu');
  }
  const out = dirs.map((d) => path.join(d, file));
  if (process.platform === 'linux') out.push('libndi.so.6', 'libndi.so.5', 'libndi.so');
  if (process.env.NDISTREAMZ_NDI_LIB) out.unshift(process.env.NDISTREAMZ_NDI_LIB);
  return out;
}

let api = null;
let loadError = null;
let loadedFrom = null;

function load(extraDirs = []) {
  if (api) return api;
  const tried = [];
  let lib = null;
  for (const p of candidatePaths(extraDirs)) {
    if (path.isAbsolute(p) && !fs.existsSync(p)) {
      tried.push(p);
      continue;
    }
    try {
      lib = koffi.load(p);
      loadedFrom = p;
      break;
    } catch (e) {
      tried.push(`${p} (${e.message})`);
    }
  }
  if (!lib) {
    loadError = `NDI runtime not found. Install NDI Tools or the NDI Runtime from ${NDI_DOWNLOAD_URL}\nLooked in:\n  ${tried.join('\n  ')}`;
    throw new Error(loadError);
  }

  const SendCreate = koffi.struct('NDIlib_send_create_t', {
    p_ndi_name: 'const char *',
    p_groups: 'const char *',
    clock_video: 'bool',
    clock_audio: 'bool',
  });

  const VideoFrameV2 = koffi.struct('NDIlib_video_frame_v2_t', {
    xres: 'int',
    yres: 'int',
    FourCC: 'int',
    frame_rate_N: 'int',
    frame_rate_D: 'int',
    picture_aspect_ratio: 'float',
    frame_format_type: 'int',
    timecode: 'int64_t',
    p_data: 'uint8_t *',
    line_stride_in_bytes: 'int',
    p_metadata: 'const char *',
    timestamp: 'int64_t',
  });

  const AudioFrameV2 = koffi.struct('NDIlib_audio_frame_v2_t', {
    sample_rate: 'int',
    no_channels: 'int',
    no_samples: 'int',
    timecode: 'int64_t',
    p_data: 'float *',
    channel_stride_in_bytes: 'int',
    p_metadata: 'const char *',
    timestamp: 'int64_t',
  });

  koffi.pointer('NDIlib_send_instance_t', koffi.opaque('NDIlib_send_instance_type'));

  api = {
    VideoFrameV2,
    AudioFrameV2,
    initialize: lib.func('bool NDIlib_initialize()'),
    destroy: lib.func('void NDIlib_destroy()'),
    version: lib.func('const char *NDIlib_version()'),
    sendCreate: lib.func('NDIlib_send_instance_t NDIlib_send_create(const NDIlib_send_create_t *p_create_settings)'),
    sendDestroy: lib.func('void NDIlib_send_destroy(NDIlib_send_instance_t p_instance)'),
    sendVideo: lib.func('void NDIlib_send_send_video_v2(NDIlib_send_instance_t p_instance, const NDIlib_video_frame_v2_t *p_video_data)'),
    sendAudio: lib.func('void NDIlib_send_send_audio_v2(NDIlib_send_instance_t p_instance, const NDIlib_audio_frame_v2_t *p_audio_data)'),
    getConnections: lib.func('int NDIlib_send_get_no_connections(NDIlib_send_instance_t p_instance, uint32_t timeout_in_ms)'),
  };

  if (!api.initialize()) {
    api = null;
    loadError = 'NDIlib_initialize() failed. This CPU may not be supported by NDI.';
    throw new Error(loadError);
  }
  return api;
}

function status(extraDirs) {
  try {
    const a = load(extraDirs);
    let version = '';
    try { version = a.version(); } catch { /* older runtimes */ }
    return { ok: true, path: loadedFrom, version };
  } catch (e) {
    return { ok: false, error: e.message, downloadUrl: NDI_DOWNLOAD_URL };
  }
}

class Sender {
  /**
   * @param {string} name NDI source name (machine name is prefixed by NDI)
   * @param {{groups?: string, clockVideo?: boolean}} opts
   */
  constructor(name, opts = {}, extraDirs) {
    this.api = load(extraDirs);
    this.handle = this.api.sendCreate({
      p_ndi_name: name,
      p_groups: opts.groups || null,
      clock_video: opts.clockVideo !== false,
      clock_audio: false,
    });
    if (!this.handle) throw new Error(`Could not create NDI sender "${name}"`);
  }

  /**
   * Send one 32-bit frame (layout 'BGRX', 'RGBX', 'BGRA' or 'RGBA').
   * Blocks to pace output when clockVideo is on.
   */
  video(buf, width, height, fpsN, fpsD = 1, layout = 'BGRX', timecode = INT64_MAX) {
    if (!this.handle) return;
    this.api.sendVideo(this.handle, {
      xres: width,
      yres: height,
      FourCC: FOURCCS[layout] || FOURCCS.BGRX,
      frame_rate_N: fpsN,
      frame_rate_D: fpsD,
      picture_aspect_ratio: width / height,
      frame_format_type: FRAME_FORMAT_PROGRESSIVE,
      timecode,
      p_data: buf,
      line_stride_in_bytes: width * 4,
      p_metadata: null,
      timestamp: 0n,
    });
  }

  /** Send planar float audio: `planar` is a Float32Array of channels * samples. */
  audio(planar, sampleRate, channels, samples, timecode = INT64_MAX) {
    if (!this.handle) return;
    this.api.sendAudio(this.handle, {
      sample_rate: sampleRate,
      no_channels: channels,
      no_samples: samples,
      timecode,
      p_data: planar,
      channel_stride_in_bytes: samples * 4,
      p_metadata: null,
      timestamp: 0n,
    });
  }

  connections() {
    return this.handle ? this.api.getConnections(this.handle, 0) : 0;
  }

  close() {
    if (this.handle) {
      this.api.sendDestroy(this.handle);
      this.handle = null;
    }
  }
}

module.exports = { load, status, Sender, candidatePaths, NDI_DOWNLOAD_URL };
