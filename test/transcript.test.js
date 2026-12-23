import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscript, formatTimestamp, transcriptDuration } from '../shared/transcript.js';
import { validateLayerDoc, defaultLayerDoc, proceduralBackground } from '../shared/layers.js';
import { imageInfo } from '../server/lib/imageInfo.js';
import { makePng } from './helpers.js';

test('timestamped lines become segments with start times; continuation lines are joined', () => {
  const segs = parseTranscript('[00:00] Hello there.\n0:12 Second line\nstill second\n[1:02:03] Third');
  assert.deepEqual(segs.map((s) => [s.id, s.start]), [['s1', 0], ['s2', 12], ['s3', 3723]]);
  assert.equal(segs[1].text, 'Second line still second');
  assert.equal(transcriptDuration(segs), 3723);
  assert.equal(formatTimestamp(3723), '1:02:03');
});

test('SRT and WebVTT cues are parsed, tags stripped and short cues merged', () => {
  const srt = '1\n00:00:01,000 --> 00:00:03,000\nHello <i>world</i>\n\n2\n00:00:03,500 --> 00:00:05,000\nsecond cue\n';
  const segs = parseTranscript(srt);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].text, 'Hello world second cue');
  assert.equal(segs[0].start, 1);
  const vtt = parseTranscript('WEBVTT\n\n00:05.000 --> 00:07.000\nFrom VTT');
  assert.equal(vtt[0].start, 5);
});

test('plain text is split into readable chunks without timestamps', () => {
  const long = Array.from({ length: 20 }, (_, i) => `Sentence number ${i} talks about microphones and rooms.`).join(' ');
  const segs = parseTranscript(long);
  assert.ok(segs.length > 1);
  assert.ok(segs.every((s) => s.start === null && s.text.length <= 400));
  assert.deepEqual(parseTranscript('   '), []);
});

test('layer documents are validated before they are stored', () => {
  const doc = defaultLayerDoc({ thumbnailText: 'HELLO', background: proceduralBackground(7, ['#000000', '#ffffff']) });
  assert.deepEqual(validateLayerDoc(doc), []);
  assert.ok(validateLayerDoc({ ...doc, width: 100 }).length);
  assert.ok(validateLayerDoc({ ...doc, background: { type: 'image', src: 'https://evil.example/x.png' } }).length);
  assert.ok(validateLayerDoc({ ...doc, layers: [{ ...doc.layers[0], color: 'red' }] }).length);
  assert.ok(validateLayerDoc({ ...doc, layers: [{ ...doc.layers[0], text: 'x'.repeat(81) }] }).length);
});

test('image headers are read from the bytes', () => {
  assert.deepEqual(imageInfo(makePng(1280, 720)), { format: 'png', width: 1280, height: 720 });
  assert.equal(imageInfo(Buffer.from('not an image at all, definitely not')), null);
});
