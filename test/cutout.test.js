// The photo cut-out's mask clean-up, and the outline and glow it adds to an image layer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alphaFromBackground, keepMainSubjects, subjectBox, subjectShare, placeCutout, dilate } from '../shared/cutout.js';
import { defaultLayerDoc, imageLayer, validateLayerDoc, MAX_OUTLINE, MAX_GLOW } from '../shared/layers.js';

/** A width x height mask with the given rectangles set to `value` (0-255). */
function mask(width, height, rects, value = 255) {
  const a = new Uint8ClampedArray(width * height);
  for (const [x0, y0, w, h] of rects) for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) a[y * width + x] = value;
  return a;
}

test('background confidence becomes crisp alpha: sure background is clear, sure person is solid', () => {
  const a = alphaFromBackground(Float32Array.from([1, 0.75, 0.5, 0.25, 0]));
  assert.deepEqual([...a], [0, 0, 128, 255, 255]);
});

test('small blobs away from the person are dropped; a second person of similar size is kept', () => {
  const w = 60;
  const h = 40;
  const a = mask(w, h, [[5, 5, 15, 30], [30, 8, 12, 28], [52, 2, 3, 3]]); // person, second person, blob
  keepMainSubjects(a, w, h, { edge: 0 });
  assert.equal(a[10 * w + 10], 255, 'main person kept');
  assert.equal(a[20 * w + 35], 255, 'second person kept');
  assert.equal(a[3 * w + 53], 0, 'blob dropped');
});

test('soft edge pixels survive next to the person and are cleared far from them', () => {
  const w = 40;
  const h = 20;
  const a = mask(w, h, [[10, 5, 10, 10]]);
  for (const x of [8, 9, 35]) a[10 * w + x] = 60; // faint pixels: two beside the person, one far away
  keepMainSubjects(a, w, h, { edge: 2 });
  assert.equal(a[10 * w + 9], 60);
  assert.equal(a[10 * w + 8], 60);
  assert.equal(a[10 * w + 35], 0);
});

test('dilate grows a mask by its radius in every direction, and no further', () => {
  const w = 9;
  const m = new Uint8Array(w * w);
  m[4 * w + 4] = 1;
  const d = dilate(m, w, w, 2);
  assert.equal(d.reduce((s, v) => s + v, 0), 25);
  assert.equal(d[2 * w + 2], 1);
  assert.equal(d[1 * w + 4], 0);
});

test('the crop is the subject plus a little room for the outline, clamped to the photo', () => {
  const a = mask(100, 50, [[20, 10, 30, 40]]);
  assert.deepEqual(subjectBox(a, 100, 50, { pad: 0.03 }), { x: 17, y: 7, w: 36, h: 43 });
  assert.equal(subjectBox(new Uint8ClampedArray(100), 10, 10), null);
});

test('an empty frame has no subject share; a person filling a quarter has 25%', () => {
  assert.equal(subjectShare(new Uint8ClampedArray(100)), 0);
  assert.equal(subjectShare(mask(10, 10, [[0, 0, 5, 5]])), 0.25);
});

test('the cut-out lands exactly where the person was in the thumbnail', () => {
  const layer = { x: 700, y: 100, w: 500, h: 400 };
  assert.deepEqual(placeCutout(layer, { x: 0.2, y: 0.1, w: 0.5, h: 0.9 }), { x: 800, y: 140, w: 250, h: 360 });
});

test('an image layer can carry an outline and a glow, within limits', () => {
  const doc = defaultLayerDoc({ thumbnailText: 'HELLO', background: { type: 'procedural', seed: 1, palette: ['#000000', '#ffffff'] } });
  const photo = imageLayer('i1', { id: 'a', src: '/assets/abc-123.png', width: 400, height: 600 });
  const withEdges = (extra) => validateLayerDoc({ ...doc, layers: [...doc.layers, { ...photo, ...extra }] });
  assert.deepEqual(withEdges({ outline: { color: '#ffffff', width: 12 }, glow: { color: '#ffd60a', size: 24 } }), []);
  assert.deepEqual(withEdges({ outline: { color: '#ffffff', width: 0 } }), []);
  assert.match(withEdges({ outline: { color: 'white', width: 12 } })[0], /outline/);
  assert.match(withEdges({ outline: { color: '#ffffff', width: MAX_OUTLINE + 1 } })[0], /outline/);
  assert.match(withEdges({ glow: { color: '#ffffff', size: MAX_GLOW + 1 } })[0], /glow/);
  assert.match(withEdges({ glow: null })[0], /glow/);
});
