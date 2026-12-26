// How the promise checker reads an absolute ("best", "fastest") that the video also says.
// The same word in the transcript backs the claim only when the video makes the same claim with it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexTranscript, checkCopy } from '../shared/claims.js';

const said = (...texts) => indexTranscript(texts.map((text, i) => ({ id: `s${i + 1}`, start: i * 30, text })));
const absolutes = (title, index) => checkCopy(title, index).flags.filter((f) => f.code.startsWith('absolute'));
const codes = (title, index) => absolutes(title, index).map((f) => `${f.severity}:${f.code}`);

test('"my personal best" does not back "Best": it names a record, not a claim', () => {
  const index = said('I run this loop most weekends. My personal best is fifty-two minutes.');
  const [f] = absolutes('The Best Way to Run a 10K Loop', index);
  assert.equal(`${f.severity}:${f.code}`, 'warning:absolute-claim');
  assert.match(f.message, /only says "my personal best"/);
  assert.equal(f.suggestion, undefined, 'unclear rather than contradicted, so the creator decides');
});

test('"at best" and "do your best" do not back "Best" either', () => {
  assert.deepEqual(codes('Best Budget Router Settings', said('At best you will gain a few megabits.')), ['warning:absolute-claim']);
  assert.deepEqual(codes('The Best First Sourdough Loaf', said('Your first loaf will be flat. Just do your best.')), ['warning:absolute-claim']);
  assert.deepEqual(codes('Best Practice Routine', said('I tried my best to keep it short.')), ['warning:absolute-claim']);
});

test('a real "best" still backs the claim, even next to "my personal best"', () => {
  const index = said('My personal best is fifty-two minutes.', 'Honestly this is the best route in the city.');
  assert.deepEqual(codes('The Best Running Route in Town', index), ['info:absolute-in-transcript']);
});

test('a question the video answers no to contradicts the claim, and blocks', () => {
  const index = said('Is this the cheapest way to heat a room? No. Not even close. But it is the safest.');
  const [f] = absolutes('The Cheapest Way to Heat a Room', index);
  assert.equal(`${f.severity}:${f.code}`, 'error:absolute-contradicted');
  assert.match(f.message, /the video says "Is this the cheapest way to heat a room\? No\."/);
  assert.deepEqual(f.evidence, ['s1']);
});

test('the answer can open the next segment, and "nope" counts', () => {
  const index = said('So is it the fastest method?', 'Nope. It is the one you will remember.');
  assert.deepEqual(codes('The Fastest Method for Beginners', index), ['error:absolute-contradicted']);
});

test('a question answered yes, or not answered, is not a contradiction', () => {
  assert.deepEqual(codes('The Easiest Bread Recipe', said('Is this the easiest bread you can bake? Yes, by far.')), ['info:absolute-in-transcript']);
  assert.deepEqual(codes('The Easiest Bread Recipe', said('Is this the easiest bread you can bake? Let me show you.')), ['info:absolute-in-transcript']);
});

test('a negation before the word still contradicts it, as before', () => {
  const index = said("It's not perfect, but it holds.");
  assert.deepEqual(codes('The Perfect Shelf Bracket', index), ['error:absolute-contradicted']);
});
