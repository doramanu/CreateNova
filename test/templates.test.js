// Thumbnail templates: every layout validates, stays in the frame, keeps the background, and only uses the
// option's own words (plus layout labels), so a template never adds a claim the checker hasn't seen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { defaultLayerDoc, textLayer, validateLayerDoc, textWords, THUMB_W, THUMB_H } from '../shared/layers.js';
import { TEMPLATES, applyTemplate, templateInputs } from '../shared/templates.js';

const bg = { type: 'procedural', seed: 7, palette: ['#0b3d3a', '#14806f', '#f4d35e'], baseColor: '#0b3d3a' };
const face = { id: 'i1', type: 'image', role: 'face', assetId: 'f1', src: '/assets/f1.png', x: 700, y: 100, w: 560, h: 620, opacity: 1, outline: { color: '#ffffff', width: 12 } };
const photo = { id: 'i2', type: 'image', assetId: 'p2', src: '/assets/p2.jpg', x: 0, y: 0, w: 800, h: 450, opacity: 1 };
const optionDoc = (text, ...images) => ({ ...defaultLayerDoc({ thumbnailText: text, background: bg }), layers: [...images, textLayer('t1', text)] });
const LABELS = new Set(['BEFORE', 'AFTER', 'VS']);

const cases = [
  { name: 'face only', doc: optionDoc('3 MICS TESTED', face), title: 'I Tested 3 Budget Microphones Under $50' },
  { name: 'two photos', doc: optionDoc('SHURE VS RODE', photo, face), title: 'Shure MV7 vs Rode PodMic' },
  { name: 'no photos', doc: optionDoc('NO MORE ECHO'), title: 'The Simple Home Recording Upgrade That Works' }
];

test('every template that fits gives a valid document inside the frame, with the background kept', () => {
  for (const c of cases) {
    for (const t of TEMPLATES) {
      const { doc, reason } = applyTemplate(t.id, c.doc, { title: c.title });
      if (!doc) { assert.ok(reason, `${t.id} on ${c.name}: no doc and no reason`); continue; }
      assert.deepEqual(validateLayerDoc(doc), [], `${t.id} on ${c.name}`);
      assert.deepEqual(doc.background, c.doc.background, `${t.id} keeps the background`);
      for (const l of doc.layers) {
        assert.ok(l.x >= 0 && l.y >= 0 && l.x + (l.w || 0) <= THUMB_W && (l.h === undefined || l.y + l.h <= THUMB_H), `${t.id} on ${c.name}: ${l.id} outside the frame`);
      }
    }
  }
});

test("a template's words are the option's own words, or a layout label", () => {
  for (const c of cases) {
    const allowed = new Set([...textWords(`${c.doc.layers.at(-1).text} ${c.title}`).map((w) => w.toUpperCase().replace(/[^\p{L}\p{N}$%]/gu, ''))]);
    for (const t of TEMPLATES) {
      const { doc } = applyTemplate(t.id, c.doc, { title: c.title });
      if (!doc) continue;
      for (const l of doc.layers.filter((x) => x.type === 'text')) {
        for (const w of textWords(l.text)) assert.ok(allowed.has(w.replace(/[^\p{L}\p{N}$%]/gu, '')) || LABELS.has(w), `${t.id} on ${c.name} wrote "${w}"`);
      }
    }
  }
});

test('the big number comes from the thumbnail text first, then the title, with its unit', () => {
  const fromText = templateInputs(optionDoc('3 MICS TESTED'), { title: 'Under $50' });
  assert.equal(fromText.number, '3');
  assert.deepEqual(fromText.rest, ['MICS', 'TESTED']);
  assert.equal(templateInputs(optionDoc('NO MORE ECHO'), { title: 'Fix echo for $45' }).number, '$45');
  assert.equal(templateInputs(optionDoc('40% QUIETER'), {}).number, '40%');
  assert.equal(templateInputs(optionDoc('MP3 OR WAV'), { title: 'Which format?' }).number, null);
  assert.match(applyTemplate('big-number', optionDoc('NO MORE ECHO'), { title: 'Stop the echo' }).reason, /Needs a number/);
});

test('versus needs "A vs B" and keeps both sides short', () => {
  assert.deepEqual(templateInputs(optionDoc('EASY FIX'), { title: 'Shure MV7 vs Rode PodMic' }).versus, ['SHURE MV7', 'RODE PODMIC']);
  assert.deepEqual(templateInputs(optionDoc('CUBE VERSUS SPHERE'), {}).versus, ['CUBE', 'SPHERE']);
  assert.match(applyTemplate('versus', optionDoc('EASY FIX'), { title: 'Easy fixes' }).reason, /A vs B/);
});

test('the face comes from the option, else from the brand kit, and keeps its outline', () => {
  const ins = templateInputs(optionDoc('EASY FIX', face), {});
  assert.equal(ins.face.src, face.src);
  const branded = templateInputs(optionDoc('EASY FIX'), { brand: { face: { assetId: 'b1', src: '/assets/b1.png', width: 500, height: 600 }, palette: ['#111111', '#222222', '#ff00aa'] } });
  assert.equal(branded.face.src, '/assets/b1.png');
  assert.equal(branded.accent, '#ff00aa');
  const { doc } = applyTemplate('face-words', optionDoc('EASY FIX', face), {});
  const placed = doc.layers.find((l) => l.type === 'image');
  assert.deepEqual(placed.outline, face.outline);
  assert.equal(placed.role, 'face');
  assert.ok(Math.abs(placed.w / placed.h - face.w / face.h) < 0.01, 'proportions kept');
});

test('separators are not words: "BEFORE / AFTER" has two', () => {
  assert.deepEqual(templateInputs(optionDoc('BEFORE / AFTER'), {}).words, ['BEFORE', 'AFTER']);
});
