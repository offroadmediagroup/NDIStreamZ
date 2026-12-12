'use strict';
// Exercises the NDI bindings against a tiny mock libndi built in CI (see scripts/mock-ndi.c).
const test = require('node:test');
const assert = require('node:assert');

const lib = process.env.NDISTREAMZ_NDI_LIB;

const { fpsRational, autoZoom } = require('../src/main/util');

test('fpsRational maps NTSC rates', () => {
  assert.deepStrictEqual(fpsRational(29.97), { n: 30000, d: 1001 });
  assert.deepStrictEqual(fpsRational('60'), { n: 60, d: 1 });
});

test('autoZoom', () => {
  assert.strictEqual(autoZoom(1920, 1080), 1);
  assert.strictEqual(autoZoom(3840, 2160), 2);
  assert.strictEqual(autoZoom(1080, 1920), 1);
});

test('NDI sender sends video and audio frames', { skip: !lib && 'NDISTREAMZ_NDI_LIB not set' }, () => {
  const ndi = require('../src/main/ndi');
  const st = ndi.status();
  assert.ok(st.ok, st.error);
  const s = new ndi.Sender('Test');
  const frame = Buffer.alloc(16 * 9 * 4, 7);
  s.video(frame, 16, 9, 30000, 1001);
  s.audio(new Float32Array(2 * 256), 48000, 2, 256);
  assert.strictEqual(typeof s.connections(), 'number');
  s.close();
});
