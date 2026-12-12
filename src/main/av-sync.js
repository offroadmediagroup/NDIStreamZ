'use strict';

// A/V sync for long-running feeds.
//
// Video and audio come from different clocks: video frames are stamped with
// the wall clock when Chromium paints them, while audio samples are produced
// by the AudioContext's own (sound-card) clock. Over hours these drift apart by
// tens to hundreds of ppm, which receivers show as audio slowly sliding out of
// sync. The AudioAligner fixes that without restarts:
//
//  * every output sample is placed on the shared wall clock (the "cursor");
//  * each incoming block carries the wall time it was captured;
//  * the difference between the two drives a small PI controller that
//    resamples the audio (at most +/-0.5%, inaudible) so it tracks the wall clock;
//  * large jumps (tab stalls, ad breaks, stream reconnects) trigger a hard
//    resync: the cursor snaps to the capture time.

const HARD_RESYNC_MS = 150;
const MAX_CORRECTION = 0.005; // 0.5% = 5000 ppm
const KP = 0.00002; // ratio change per ms of error
const KI = 0.0000001; // integral gain per block
const EMA = 0.02;

class AudioAligner {
  constructor({ sampleRate = 48000, channels = 2 } = {}) {
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.resync();
    this.hardResyncs = 0;
  }

  resync() {
    this.cursorMs = null;
    this.errEma = 0;
    this.integ = 0;
    this.ratio = 1;
    this.phase = -1;
    this.prev = new Float32Array(this.channels);
  }

  /** Current state for the UI: smoothed error (ms) and correction (ppm). */
  stats() {
    return { driftMs: Math.round(this.errEma * 10) / 10, correctionPpm: Math.round((this.ratio - 1) * 1e6) };
  }

  /**
   * @param {Float32Array} planar channels * n samples, channel-major
   * @param {number} n samples per channel
   * @param {number} captureMs wall-clock time of the first sample
   * @returns {{data: Float32Array, samples: number, tcMs: number} | null}
   */
  push(planar, n, captureMs) {
    if (n < 2) return null;
    const ch = this.channels;

    if (this.cursorMs === null || Math.abs(captureMs - this.cursorMs) > HARD_RESYNC_MS) {
      if (this.cursorMs !== null) this.hardResyncs++;
      this.cursorMs = captureMs;
      this.errEma = 0;
      this.integ = 0;
      this.phase = -1;
      for (let c = 0; c < ch; c++) this.prev[c] = planar[c * n];
    }

    const err = captureMs - this.cursorMs; // >0: input is ahead of our output -> make more samples
    this.errEma += EMA * (err - this.errEma);
    this.integ = clamp(this.integ + KI * this.errEma, -MAX_CORRECTION, MAX_CORRECTION);
    this.ratio = 1 + clamp(KP * this.errEma + this.integ, -MAX_CORRECTION, MAX_CORRECTION);

    // Linear-interpolation resampler. Index -1 refers to the previous block's last sample.
    const step = 1 / this.ratio;
    const maxOut = Math.ceil((n + 1) * this.ratio) + 2;
    const out = new Float32Array(maxOut * ch);
    let pos = this.phase;
    let k = 0;
    while (pos < n - 1 && k < maxOut) {
      const i = Math.floor(pos);
      const f = pos - i;
      for (let c = 0; c < ch; c++) {
        const base = c * n;
        const a = i < 0 ? this.prev[c] : planar[base + i];
        const b = planar[base + i + 1];
        out[c * maxOut + k] = a + (b - a) * f;
      }
      k++;
      pos += step;
    }
    this.phase = pos - n;
    for (let c = 0; c < ch; c++) this.prev[c] = planar[c * n + n - 1];

    // Repack to exactly k samples per channel.
    const data = new Float32Array(k * ch);
    for (let c = 0; c < ch; c++) data.set(out.subarray(c * maxOut, c * maxOut + k), c * k);

    const tcMs = this.cursorMs;
    this.cursorMs += (k / this.sampleRate) * 1000;
    return { data, samples: k, tcMs };
  }
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

/** Wall-clock milliseconds, sub-ms precision, comparable across processes. */
function nowMs() { return performance.timeOrigin + performance.now(); }

/** ms -> NDI timecode (100 ns units). */
function toTimecode(ms) { return BigInt(Math.round(ms * 10000)); }

module.exports = { AudioAligner, nowMs, toTimecode, HARD_RESYNC_MS };
