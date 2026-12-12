'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { AudioAligner } = require('../src/main/av-sync');

function simulate(ppm, hours, jitterMs = 4) {
  const sr = 48000, n = 2048, a = new AudioAligner({ sampleRate: sr, channels: 2 });
  const blockMs = (n / sr) * 1000 * (1 + ppm * 1e-6); // wall time one block really spans
  const blocks = Math.round((hours * 3600e3) / blockMs);
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  const buf = new Float32Array(n * 2);
  let maxLateErr = 0, outSamples = 0;
  const t0 = 1.7e12;
  for (let b = 0; b < blocks; b++) {
    const ideal = t0 + b * blockMs;
    const r = a.push(buf, n, ideal + rnd() * 2 * jitterMs);
    outSamples += r.samples;
    if (b > blocks / 2) maxLateErr = Math.max(maxLateErr, Math.abs(r.tcMs - ideal));
  }
  return { a, maxLateErr, outSamples, blocks };
}

for (const ppm of [0, 300, -500, 2000]) {
  test(`stays in sync over 3 hours with a ${ppm} ppm audio clock`, () => {
    const { a, maxLateErr } = simulate(ppm, 3);
    assert.strictEqual(a.hardResyncs, 0, 'no hard resyncs');
    assert.ok(maxLateErr < 12, `audio within 12 ms of video clock (was ${maxLateErr.toFixed(2)} ms)`);
    assert.ok(Math.abs(a.stats().correctionPpm - ppm) < 150, `correction ${a.stats().correctionPpm} ppm tracks ${ppm}`);
  });
}

test('hard resyncs after a stall', () => {
  const a = new AudioAligner();
  const buf = new Float32Array(4096);
  a.push(buf, 2048, 1000);
  a.push(buf, 2048, 1000 + 42.67);
  const r = a.push(buf, 2048, 5000);
  assert.strictEqual(a.hardResyncs, 1);
  assert.strictEqual(r.tcMs, 5000);
});

test('resampler preserves a sine wave', () => {
  const a = new AudioAligner({ channels: 1 });
  const n = 2048, out = [];
  let t = 0;
  for (let b = 0; b < 20; b++) {
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++, t++) x[i] = Math.sin((2 * Math.PI * 440 * t) / 48000);
    out.push(...a.push(x, n, b * 42.6667).data);
  }
  const peak = Math.max(...out.map(Math.abs));
  assert.ok(peak > 0.98 && peak <= 1.0001, `peak ${peak}`);
});
