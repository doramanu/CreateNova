// Text that pops: bundled fonts, highlighted words, a box behind the text, effects and tilt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultLayerDoc, textLayer, validateLayerDoc, FONT_STYLES, MAX_TILT, textWords, remapHighlight } from '../shared/layers.js';
import { reviewPackage } from '../shared/review.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const bg = { type: 'procedural', seed: 1, palette: ['#000000', '#ffffff'], baseColor: '#000000' };
const withText = (extra) => ({ ...defaultLayerDoc({ thumbnailText: 'x', background: bg }), layers: [textLayer('t1', 'WHY DOES THIS WORK?', extra)] });

test('words are numbered across lines, the way the renderer and the highlight count them', () => {
  assert.deepEqual(textWords('WHY  DOES this\nWORK?'), ['WHY', 'DOES', 'this', 'WORK?']);
  assert.deepEqual(textWords('   '), []);
});

test('a highlighted word keeps its highlight when words are added before it', () => {
  assert.deepEqual(remapHighlight('WHY DOES THIS WORK?', 'SO WHY DOES THIS WORK?', [3]), [4]);
});

test('a highlighted word that is edited away loses its highlight; the others keep theirs', () => {
  assert.deepEqual(remapHighlight('THE $40 CUBE VS $12', 'THE $40 CUBE', [1, 4]), [1]);
  assert.deepEqual(remapHighlight('ONE TWO', 'ONE TWO', [0, 1]), [0, 1]);
});

test('a repeated word: each highlight finds its own copy', () => {
  assert.deepEqual(remapHighlight('GO GO GO', 'NOW GO GO GO', [0, 1]), [1, 2]);
});

test('the new text fields pass validation within their limits', () => {
  assert.deepEqual(validateLayerDoc(withText({
    font: 'anton', highlight: { color: '#ffd60a', words: [3] }, box: { style: 'lines', color: '#e11d48' }, effect: 'hard', effectColor: '#000000', tilt: -6
  })), []);
  assert.deepEqual(validateLayerDoc(withText({ effect: 'glow', tilt: MAX_TILT })), []);
});

test('bad values for the new text fields are refused', () => {
  const problem = (extra) => validateLayerDoc(withText(extra)).join(' ');
  assert.match(problem({ highlight: { color: 'yellow', words: [0] } }), /highlight/);
  assert.match(problem({ highlight: { color: '#ffd60a', words: [-1] } }), /highlight/);
  assert.match(problem({ highlight: { color: '#ffd60a', words: 'all' } }), /highlight/);
  assert.match(problem({ box: { style: 'circle', color: '#000000' } }), /box/);
  assert.match(problem({ box: { style: 'block' } }), /box/);
  assert.match(problem({ effect: 'sparkle' }), /effect/);
  assert.match(problem({ effectColor: 'red' }), /effectColor/);
  assert.match(problem({ tilt: MAX_TILT + 1 }), /tilt/);
  assert.match(problem({ tilt: 'slightly' }), /tilt/);
});

test('every bundled font has its files served and its licence next to them', () => {
  const css = fs.readFileSync(path.join(root, 'web/styles.css'), 'utf8');
  for (const [key, style] of Object.entries(FONT_STYLES).filter(([, s]) => s.family)) {
    const faces = [...css.matchAll(new RegExp(`font-family: "${style.family}"; font-weight: ${style.weight}; src: url\\(/fonts/([^)]+)\\)`, 'g'))];
    assert.ok(faces.length >= 2, `${key}: expected latin and latin-ext faces in styles.css`);
    for (const [, file] of faces) assert.ok(fs.existsSync(path.join(root, 'web/fonts', file)), `${file} missing`);
    const slug = faces[0][1].replace(/-latin.*$/, '');
    assert.ok(fs.existsSync(path.join(root, 'web/fonts', `OFL-${slug}.txt`)), `${key}: licence missing`);
  }
});

test('text on a box is read against the box: dark text on a yellow box is fine, on a dark box it is not', () => {
  const variant = (box) => ({ id: 'v', slot: 0, title: 'Why does this work', layers: { ...withText({ color: '#111111', stroke: { color: '#000000', width: 0 }, box }) } });
  const contrast = (box) => reviewPackage([variant(box)], [{ id: 's1', start: 0, text: 'why does this work' }]).v.flags.filter((f) => f.code === 'low-contrast');
  assert.equal(contrast(undefined).length, 1, 'dark text on the dark background');
  assert.equal(contrast({ style: 'block', color: '#ffd60a' }).length, 0);
  const [flag] = contrast({ style: 'lines', color: '#222222' });
  assert.match(flag.message, /against its box/);
});
