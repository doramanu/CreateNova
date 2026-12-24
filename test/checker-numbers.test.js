// How the promise checker reads numbers, durations, prices and first-person claims.
// Each case is one a creator would write and the checker once got wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { indexTranscript, checkCopy } from '../shared/claims.js';
import { parseNumber, tokenize } from '../shared/text.js';
import { analyzeTranscript } from '../server/providers/fixtureText.js';

const said = (...texts) => indexTranscript(texts.map((text, i) => ({ id: `s${i + 1}`, start: i * 30, text })));
const check = (title, index) => checkCopy(title, index).flags;
const codes = (title, index) => check(title, index).map((f) => `${f.severity}:${f.code}`);
const serious = (title, index) => codes(title, index).filter((c) => !c.startsWith('info'));

test('spoken compound numbers: "two hundred" is 200, "twenty-five hundred" is 2500', () => {
  assert.equal(parseNumber('two hundred'), 200);
  assert.equal(parseNumber('five hundred and fifty'), 550);
  assert.equal(parseNumber('twenty-five hundred'), 2500);
  assert.equal(parseNumber('three thousand'), 3000);
  assert.equal(parseNumber('hundred'), 100);
  assert.equal(parseNumber('two banana'), null);
});

test('"two hundred dollars" backs a $200 price', () => {
  const index = said('This whole setup cost me two hundred dollars, cables included.');
  assert.deepEqual(codes('My $200 Mic Setup', index).filter((c) => c.includes('price')), []);
});

test('"two hundred subscribers" is a count of 200', () => {
  const index = said('I finally passed two hundred subscribers this month.');
  assert.ok(!codes('How I Got 200 Subscribers', index).some((c) => c.includes('quantity')));
});

test('"100,000" and "9.5" are one number each', () => {
  assert.deepEqual(tokenize('100,000 subs and a 9.5 rating'), ['100000', 'subs', 'and', 'a', '9.5', 'rating']);
  const index = said('I went from 1,000 subscribers to a few more this year.');
  const f = check('How I Got 100,000 Subscribers', index).find((x) => x.code === 'quantity-overstated');
  assert.ok(f, 'expected 100,000 against 1,000 to be overstated');
  assert.match(f.message, /promises 100,000, but the video covers 1,000/);
});

test('a version after a name is not a count: "Python 3", "Blender 4"', () => {
  const index = said('Today we fix one bug in a Python script with the debugger.');
  assert.ok(!codes('Python 3 Debugging for Beginners', index).some((c) => c.includes('quantity')));
  assert.ok(!codes('Blender 4 Lighting Basics', said('Lighting in Blender starts with one key light.')).some((c) => c.includes('quantity')));
  // A plural after a number is still a count.
  assert.ok(codes('Python 3 Libraries You Need', index).some((c) => c.includes('quantity')));
});

test('"We Tested" and "I\'ve Tested" are first-person claims too', () => {
  const index = said('I never tested any microphones, I just read the reviews online.');
  assert.ok(codes('We Tested 3 Microphones', index).includes('error:experience-contradicted'));
  assert.ok(codes('I\'ve Tested 3 Microphones', index).includes('error:experience-contradicted'));
  assert.ok(codes('I’ve Tested 3 Microphones', index).includes('error:experience-contradicted'), 'curly apostrophe');
  const tested = said('We tested three microphones side by side in the same room.');
  assert.deepEqual(serious('We Tested 3 Microphones', tested), []);
});

test('"couldn\'t", "wouldn\'t" and "shouldn\'t" negate like "didn\'t"', () => {
  const index = said('Honestly I couldn\'t test the Brandywine tomatoes this year.');
  assert.ok(codes('I Tested Brandywine Tomatoes', index).includes('error:experience-contradicted'));
  const curly = said('Honestly I couldn’t test the Brandywine tomatoes this year.');
  assert.ok(codes('I Tested Brandywine Tomatoes', curly).includes('error:experience-contradicted'));
});

test('duration forms: "10 Minute", "10min", "Under 10 Minutes", "in an hour", ranges', () => {
  const index = said('Changing the oil is easy.', 'The whole oil change took me about 45 minutes.');
  for (const title of ['10 Minute Oil Change', '10min Oil Change', 'Oil Change Under 10 Minutes', 'Oil Change in 10-15 Minutes', '10-15 Minute Oil Change']) {
    assert.ok(codes(title, index).includes('error:duration-mismatch'), title);
  }
  const hours = said('Baking bread at home.', 'The whole loaf takes about three hours.');
  assert.ok(codes('Bread in an Hour', hours).includes('error:duration-mismatch'));
  // A ceiling the video meets is fine.
  const quick = said('Changing the oil.', 'The whole oil change took me about 8 minutes.');
  assert.deepEqual(serious('Oil Change Under 10 Minutes', quick), []);
  assert.deepEqual(serious('Oil Change in 5-10 Minutes', quick), []);
});

test('the fix for a duration keeps the copy\'s own form', () => {
  const index = said('Changing the oil is easy.', 'The whole oil change took me about 45 minutes.');
  const f = check('10 Minute Oil Change', index).find((x) => x.code === 'duration-mismatch');
  assert.equal(f.suggestion?.text, '45 Minute Oil Change');
});

test('a floor is not an exact price: "Over $100", "$100+"', () => {
  const index = said('The interface I use cost $150, and the arm was $35.');
  assert.ok(!codes('Studio Upgrades Over $100', index).some((c) => c.includes('price')));
  assert.ok(!codes('$100+ Studio Upgrades', index).some((c) => c.includes('price')));
  assert.ok(codes('Studio Upgrades Over $500', index).includes('error:price-mismatch'));
});

test('a word ending in "under" is not a ceiling: "Thunder $5"', () => {
  // Read as "under $5", a $3 pack would back it; read as the price it names, it doesn't.
  const index = said('The Thunder pack costs $3 and it is the one I use.');
  assert.ok(codes('Thunder $5 Pack Review', index).includes('error:price-mismatch'));
});

test('a price the copy rules out is not a promise: "Without a $2,000 Camera"', () => {
  const index = said('Everything here was shot on my phone, which is three years old.');
  assert.ok(!codes('Cinematic Shots Without a $2,000 Camera', index).some((c) => c.includes('price')));
  assert.ok(!codes('No $2,000 Camera Needed', index).some((c) => c.includes('price')));
});

test('"$5k" in a transcript is five thousand dollars', () => {
  const index = said('My first camera cost about $5k, which was a lot back then.');
  assert.ok(!codes('My $5,000 Camera', index).some((c) => c.includes('price')));
  assert.ok(!codes('My $5K Camera', index).some((c) => c.includes('price')));
});

test('"%" in a transcript reads as percent', () => {
  const index = said('After this change my renders were 50% faster on the same laptop.');
  assert.ok(!codes('50 Percent Faster Renders', index).some((c) => c.includes('quantity')));
  assert.ok(!codes('50% Faster Renders', index).some((c) => c.includes('quantity')));
  assert.ok(codes('80% Faster Renders', index).some((c) => c.includes('quantity')));
});

test('the overstated message names the thing, not its stem', () => {
  const index = said('This is the microphone I use for everything.', 'The microphone sits on an arm.');
  const f = check('3 Microphones Compared', index).find((x) => x.code === 'quantity-overstated');
  assert.ok(f);
  assert.match(f.message, /only talks about one microphone\./);
});

test('the offline provider reads "$1,200" as twelve hundred dollars', () => {
  const a = analyzeTranscript([{ id: 's1', start: 0, text: 'The camera body was $1,200 and the lens was $300.' }], { topic: 'camera' });
  assert.equal(a.priceCeiling, 1200);
});

test('the upload kit reads curly apostrophes like straight ones', async () => {
  const { suggestChapters, draftIntro } = await import('../shared/upload.js');
  const { parseTranscript } = await import('../shared/transcript.js');
  const { DEMO_TRANSCRIPT } = await import('./helpers.js');
  const straight = parseTranscript(DEMO_TRANSCRIPT.replace(/[‘’]/g, "'"));
  const curly = parseTranscript(DEMO_TRANSCRIPT.replace(/'/g, '’'));
  assert.ok(DEMO_TRANSCRIPT.includes("'") || DEMO_TRANSCRIPT.includes('’'), 'the demo transcript has apostrophes to test');
  const titles = (segs) => suggestChapters(segs).chapters.map((c) => `${c.start} ${c.title.replace(/’/g, "'")}`);
  assert.deepEqual(titles(curly), titles(straight));
  assert.equal(draftIntro({ segments: curly }).replace(/’/g, "'"), draftIntro({ segments: straight }));
});
