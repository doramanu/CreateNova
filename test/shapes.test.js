// Shapes, stickers and layer tools: arrows, circles and boxes, emoji stickers, rotate and flip, photo adjustments,
// hidden and locked layers, duplicates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultLayerDoc, textLayer, shapeLayer, stickerLayer, duplicateLayer, validateLayerDoc, thumbnailTextOf, adjustFilter, toBoxFrame, angleOf,
  STICKERS, MAX_LAYERS
} from '../shared/layers.js';
import { reviewPackage } from '../shared/review.js';

const bg = { type: 'procedural', seed: 1, palette: ['#000000', '#ffffff'], baseColor: '#000000' };
const docWith = (...layers) => ({ ...defaultLayerDoc({ thumbnailText: 'x', background: bg }), layers });
const image = (extra = {}) => ({ id: 'i1', type: 'image', assetId: 'a1', src: '/assets/a1.png', x: 600, y: 100, w: 400, h: 400, opacity: 1, ...extra });
const problem = (layer) => validateLayerDoc(docWith(layer)).join(' ');

test('new shapes and stickers pass validation', () => {
  assert.deepEqual(validateLayerDoc(docWith(
    textLayer('t1', 'LOOK'),
    shapeLayer('s1', 'arrow', { rotation: -35 }),
    shapeLayer('s2', 'circle', { fill: false, outline: { color: '#000000', width: 0 } }),
    shapeLayer('s3', 'box', { fill: true, flip: true }),
    stickerLayer('k1', STICKERS[0], { rotation: 15, hidden: true, locked: true })
  )), []);
});

test('bad shapes and stickers are refused', () => {
  assert.match(problem(shapeLayer('s1', 'star')), /shape must be one of arrow, circle, box/);
  assert.match(problem(shapeLayer('s1', 'box', { color: 'red' })), /color must be a hex colour/);
  assert.match(problem(shapeLayer('s1', 'box', { line: 0 })), /line must be/);
  assert.match(problem(shapeLayer('s1', 'box', { fill: 'yes' })), /fill must be true or false/);
  assert.match(problem(shapeLayer('s1', 'box', { w: 5 })), /w out of range/);
  assert.match(problem(stickerLayer('k1', '🍕')), /built-in stickers/);
  assert.match(problem(stickerLayer('k1', STICKERS[0], { rotation: 270 })), /rotation must be -180 to 180/);
  assert.match(problem(image({ flip: 1 })), /flip must be true or false/);
  assert.match(problem(textLayer('t1', 'X', { hidden: 'no' })), /hidden must be true or false/);
  assert.match(problem({ id: 'q1', type: 'video', x: 0, y: 0 }), /type must be text, image, shape or sticker/);
});

test('photo adjustments: whole percents within range, known names only', () => {
  assert.deepEqual(validateLayerDoc(docWith(image({ adjust: { brightness: 120, contrast: 90, saturation: 0 } }))), []);
  assert.match(problem(image({ adjust: { brightness: 250 } })), /adjust takes/);
  assert.match(problem(image({ adjust: { blur: 10 } })), /adjust takes/);
  assert.match(problem(image({ adjust: { contrast: 99.5 } })), /adjust takes/);
});

test('the photo filter lists only what was changed', () => {
  assert.equal(adjustFilter(undefined), 'none');
  assert.equal(adjustFilter({ brightness: 100 }), 'none');
  assert.equal(adjustFilter({ brightness: 120, saturation: 0 }), 'brightness(120%) saturate(0%)');
  assert.equal(adjustFilter({ contrast: 80 }), 'contrast(80%)');
});

test('a point is turned into a rotated box frame about its centre', () => {
  const box = { x: 0, y: 0, w: 200, h: 100, angle: 90 };
  // A quarter turn clockwise moves the box's right end to the bottom; undoing it brings that point back to the right.
  const p = toBoxFrame(box, { x: 100, y: 150 });
  assert.ok(Math.abs(p.x - 200) < 1e-9 && Math.abs(p.y - 50) < 1e-9, JSON.stringify(p));
  assert.deepEqual(toBoxFrame({ ...box, angle: 0 }, { x: 3, y: 4 }), { x: 3, y: 4 });
});

test('text turns by its tilt, everything else by its rotation', () => {
  assert.equal(angleOf(textLayer('t1', 'X', { tilt: -5, rotation: 40 })), -5);
  assert.equal(angleOf(shapeLayer('s1', 'arrow', { rotation: 40 })), 40);
  assert.equal(angleOf(stickerLayer('k1', STICKERS[0])), 0);
});

test('a duplicate gets a new id, sits a little lower right, and is neither locked nor the face', () => {
  const face = image({ role: 'face', locked: true });
  const doc = docWith(textLayer('t1', 'X'), face);
  const copy = duplicateLayer(doc, face);
  assert.notEqual(copy.id, face.id);
  assert.ok(!doc.layers.some((l) => l.id === copy.id));
  assert.equal(copy.x, face.x + 24);
  assert.equal(copy.y, face.y + 24);
  assert.equal(copy.role, undefined);
  assert.equal(copy.locked, undefined);
  assert.equal(face.role, 'face'); // the original is untouched
  assert.equal(duplicateLayer(doc, shapeLayer('s1', 'arrow')).id[0], 's');
});

test('room for shapes and stickers: up to MAX_LAYERS layers', () => {
  const many = Array.from({ length: MAX_LAYERS }, (_, i) => stickerLayer(`k${i}`, STICKERS[i % STICKERS.length]));
  assert.deepEqual(validateLayerDoc(docWith(...many)), []);
  assert.match(validateLayerDoc(docWith(...many, stickerLayer('kx', STICKERS[0]))).join(' '), new RegExp(`at most ${MAX_LAYERS} layers`));
});

test('hidden text is not in the picture, so the checks leave it out', () => {
  const doc = docWith(textLayer('t1', 'SHOWN'), textLayer('t2', 'tiny secret words', { hidden: true, fontSize: 14, color: '#000000', stroke: { color: '#000000', width: 0 } }));
  assert.equal(thumbnailTextOf(doc), 'SHOWN');
  const result = reviewPackage([{ id: 'v1', slot: 0, title: 'A title that is long enough to pass', layers: doc }], [{ id: 's1', start: 0, end: 5, text: 'shown' }]);
  const codes = result.v1.flags.map((f) => f.code);
  assert.ok(!codes.includes('text-too-small'), codes.join(', '));
  assert.ok(!codes.includes('low-contrast'), codes.join(', '));
});
