import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript, checkCopy } from '../shared/claims.js';
import { reviewPackage } from '../shared/review.js';
import { defaultLayerDoc, proceduralBackground } from '../shared/layers.js';
import { DEMO_TRANSCRIPT } from './helpers.js';

const index = indexTranscript(parseTranscript(DEMO_TRANSCRIPT));
const codes = (text, field) => checkCopy(text, index, field).flags.map((f) => `${f.severity}:${f.code}`);

test('flagship: "I tested 10 microphones" against a transcript covering three is flagged with a supported rewrite', () => {
  const { flags } = checkCopy('I Tested 10 Budget Microphones Under $50', index);
  const f = flags.find((x) => x.code === 'quantity-overstated');
  assert.ok(f, 'expected an overstated-quantity flag');
  assert.equal(f.severity, 'error');
  assert.equal(f.suggestion.text, 'I Tested 3 Budget Microphones Under $50');
  assert.ok(f.evidence.includes('s1'), 'evidence should point at the segment that says "three budget microphones"');
});

test('the corrected title passes the quantity, price and experience checks', () => {
  assert.deepEqual(codes('I Tested 3 Budget Microphones Under $50').filter((c) => c.startsWith('error') || c.startsWith('warning')), []);
});

test('number words, aliases and casing are handled: "TEN MICS" -> "THREE MICS"', () => {
  const f = checkCopy('TEN MICS TESTED', index, 'thumbnail').flags.find((x) => x.code === 'quantity-overstated');
  assert.equal(f.suggestion.text, 'THREE MICS TESTED');
  assert.equal(f.field, 'thumbnail');
});

test('prices in the transcript are not mistaken for counts ("$39 dynamic mic" is not "39 mics")', () => {
  assert.ok(codes('I Tested 10 Mics').includes('error:quantity-overstated'));
});

test('a price ceiling below everything the video mentions is an error', () => {
  assert.ok(codes('Three Mics Under $20').includes('error:price-mismatch'));
});

test('understating is not a broken promise', () => {
  assert.deepEqual(codes('2 Budget Microphones Compared').filter((c) => c.includes('quantity')), []);
});

test('a noun the video never mentions is unsupported', () => {
  assert.ok(codes('5 Webcams Under $50').includes('error:quantity-unsupported'));
});

test('absolute claims the video never makes are warnings; ones it does make are info with evidence', () => {
  assert.ok(codes('The Ultimate Mic Setup').includes('warning:absolute-claim'));
  const best = checkCopy('Best Budget Mic', index).flags.find((f) => f.code === 'absolute-in-transcript');
  assert.equal(best.severity, 'info');
  assert.ok(best.evidence.length > 0);
});

test('unverifiable durations and first-person claims are warnings, not errors', () => {
  assert.ok(codes('Fix Your Mic in 2 Days').includes('warning:duration-unverified'));
  const plain = indexTranscript(parseTranscript('We talk about microphones and rooms. Microphones matter.'));
  assert.ok(checkCopy('I Built a Studio', plain).flags.some((f) => f.code === 'experience-unverified'));
});

test('evidence ranks the most relevant segment first', () => {
  const { evidence } = checkCopy('mic too far away mistake', index);
  assert.equal(evidence[0].segmentId, 's6');
});

test('review flags near-duplicate angles and text that is unreadable at phone size', () => {
  const bg = proceduralBackground(1, ['#111111', '#222222', '#333333']);
  const mk = (id, slot, title, text, fontSize = 116) => {
    const layers = defaultLayerDoc({ thumbnailText: text, background: bg });
    layers.layers[0].fontSize = fontSize;
    return { id, slot, title, layers };
  };
  const review = reviewPackage([
    mk('a', 0, 'Budget Microphone Mistake Beginners Make', 'TOO FAR'),
    mk('b', 1, 'The Budget Microphone Mistake Beginners Make', 'STOP', 30),
    mk('c', 2, 'I Tested 3 Budget Microphones', 'WHICH ONE?')
  ], parseTranscript(DEMO_TRANSCRIPT));
  assert.ok(review.a.flags.some((f) => f.code === 'duplicate-angle'));
  assert.ok(review.b.flags.some((f) => f.code === 'text-too-small'));
  assert.ok(!review.c.flags.some((f) => f.code === 'duplicate-angle'));
  assert.equal(review.c.counts.error, 0);
});

// ---- Rules added after the Phase 2C eval. Each one came from a miss in the dev split (eval/sets). ----

const sourdough = indexTranscript(parseTranscript([
  '[00:00] My weekend sourdough schedule. It takes about two days from feeding the starter to slicing the loaf.',
  '[02:10] Add the salt. Then you do four sets of stretch and folds, thirty minutes apart.',
  '[04:45] Preheat the oven to 250 degrees Celsius for forty-five minutes.'
].join('\n')));
const sdCodes = (text, field) => checkCopy(text, sourdough, field).flags.map((f) => `${f.severity}:${f.code}`);

test('a negated word in the video contradicts the absolute claim ("It\'s not perfect")', () => {
  assert.ok(codes('Perfect Studio Sound With a Budget Mic').includes('warning:absolute-contradicted'));
});

test('"every" is only supported over the same thing ("every day" does not back "Every Analyst")', () => {
  const pivots = indexTranscript(parseTranscript('The three features I use every day are filters and slicers.'));
  const flag = checkCopy('Tips Every Analyst Needs', pivots).flags.find((f) => f.code === 'absolute-claim');
  assert.equal(flag?.severity, 'warning');
  assert.ok(!checkCopy('Features I Use Every Day', pivots).flags.some((f) => f.code === 'absolute-claim'));
});

test('first-person claims need a first-person statement, not just the verb', () => {
  const vscode = indexTranscript(parseTranscript("I'll show you the debugger that's already built into VS Code."));
  assert.ok(checkCopy('I Built a Python Debugger', vscode).flags.some((f) => f.code === 'experience-unverified'));
  assert.ok(!codes('I Tested 3 Budget Microphones').includes('warning:experience-unverified'));
});

test('a duration shorter than the video says it takes is an error with evidence', () => {
  const f = checkCopy('Sourdough Bread in 2 Hours', sourdough).flags.find((x) => x.code === 'duration-mismatch');
  assert.equal(f.severity, 'error');
  assert.deepEqual(f.evidence, ['s1']);
  assert.ok(!sdCodes('Sourdough in 3 Days').includes('error:duration-mismatch'), 'a longer promise is not a broken one');
});

test('rates ("30 minutes a day") are checked as rates, and hyphenated durations are read', () => {
  assert.ok(sdCodes('Sourdough in 30 Minutes a Day').includes('warning:duration-unverified'));
  assert.ok(!sdCodes('2-DAY LOAF', 'thumbnail').some((c) => c.includes('duration')));
});

test('numbers on units measure rather than count ("250°C", "45 Minutes")', () => {
  assert.deepEqual(sdCodes('Bake Sourdough at 250°C for 45 Minutes').filter((c) => !c.startsWith('info')), []);
  assert.equal(checkCopy('Bake Sourdough at 300°C', sourdough).flags.find((x) => x.code === 'quantity-overstated').suggestion.text, 'Bake Sourdough at 250°C');
});

test('"four sets of stretch and folds" counts the folds', () => {
  const f = checkCopy('Sourdough With 5 Stretch and Folds', sourdough).flags.find((x) => x.code === 'quantity-overstated');
  assert.equal(f.suggestion.text, 'Sourdough With 4 Stretch and Folds');
});

test('a singular "one" names a thing rather than promising a count', () => {
  assert.ok(!codes('Three Mics, One Bedroom: Which Is Worth It?').some((c) => c.includes('quantity')));
});
