'use strict';

/** "29.97" -> {n: 30000, d: 1001}; "30" -> {n: 30, d: 1} */
function fpsRational(fps) {
  const f = Number(fps);
  const ntsc = { 23.976: [24000, 1001], 29.97: [30000, 1001], 59.94: [60000, 1001] };
  if (ntsc[f]) return { n: ntsc[f][0], d: ntsc[f][1] };
  return { n: Math.max(1, Math.round(f)), d: 1 };
}

/** Page zoom so sites lay out like a ~1920px-wide (or 1080px portrait) browser. */
function autoZoom(width, height) {
  const base = width >= height ? 1920 : 1080;
  return Math.max(0.25, Math.min(4, width / base));
}

module.exports = { fpsRational, autoZoom };
