import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript, checkCopy } from '../shared/claims.js';
import { stem } from '../shared/text.js';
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

test('a negated word in the video contradicts the absolute claim, which blocks ("It\'s not perfect")', () => {
  assert.ok(codes('Perfect Studio Sound With a Budget Mic').includes('error:absolute-contradicted'));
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

// ---- v0.9: numbers bound to what they measure, lists, refusals ----------------------------------------------

const chain = indexTranscript(parseTranscript([
  '[00:00] Your bike chain squeaks. Before you buy a new chain, try these fixes in order.',
  '[00:30] First, wipe the chain with a rag. Most noisy chains are just dirty.',
  '[01:10] Second, scrub the cassette with a brush. Third, use a dry lube on the rollers.',
  '[02:00] Signs it needs replacing: it skips under load, it squeaks after oiling, or it stretches past the mark in a month or two.',
  '[02:40] Cleaning a chain in degreaser takes me about twenty minutes. Soak it first, about ten minutes.',
  '[03:30] I bought cheap chain checkers too. I tried three of them and all of them read wrong.',
  '[04:10] My chain tool cost $35. Good lube is about $8 a bottle at the shop I use.',
  '[04:50] A clean chain keeps two weeks of daily riding. Oil it three times a week.',
  "[05:30] I'm not going to promise this saves a worn chain. The mistake I see most often is too much oil."
].join('\n')));
const kCodes = (text, field) => checkCopy(text, chain, field).flags.map((f) => `${f.severity}:${f.code}`);

test('an ordinal run counts the plural that introduced it ("these fixes… First… Third")', () => {
  assert.deepEqual(kCodes('3 Chain Fixes Before You Buy a New Chain').filter((c) => c.includes('quantity')), []);
  const over = checkCopy('5 Chain Fixes Before You Buy a New Chain', chain).flags.find((f) => f.code === 'quantity-overstated');
  assert.equal(over.severity, 'error');
  assert.equal(over.suggestion.text, '3 Chain Fixes Before You Buy a New Chain');
});

test('a colon list counts its items, and a conjunction inside the last item does not split it', () => {
  assert.deepEqual(kCodes('3 Signs Your Chain Needs Replacing').filter((c) => c.includes('quantity')), []);
  assert.ok(kCodes('4 Signs Your Chain Needs Replacing').includes('error:quantity-overstated'));
});

test('"three of them" counts the plural it refers to, and "tried" backs "tested"', () => {
  const flags = kCodes('I Tested 6 Chain Checkers');
  assert.ok(flags.includes('error:quantity-overstated'));
  assert.ok(!flags.some((c) => c.includes('experience')));
});

test('a noun the video only uses in the singular is a count of one', () => {
  assert.ok(kCodes('I Tested 4 Chain Tools').includes('error:quantity-overstated'));
  // "The mistake I see most often" picks one of several, so a count of mistakes is only unverified.
  assert.ok(kCodes('2 Mistakes That Ruin Chains').includes('warning:quantity-unverified'));
});

test('a rate price does not back a total ("$8 a bottle" is not "Under $10")', () => {
  assert.ok(kCodes('A Clean Chain for Under $10').includes('error:price-mismatch'));
  assert.deepEqual(kCodes('Good Lube for $8 a Bottle').filter((c) => c.includes('price')), []);
});

test('stated durations include "takes me" and bare estimates, and longevity is checked the other way', () => {
  assert.ok(kCodes('Clean a Chain in 5 Minutes').includes('error:duration-mismatch'));
  assert.ok(kCodes('A Chain That Lasts 2 Months').includes('error:duration-mismatch'));
  assert.deepEqual(kCodes('A Chain That Lasts 2 Weeks').filter((c) => c.includes('duration')), []);
});

test('a schedule is a rate, not a count ("3 Times a Week")', () => {
  assert.deepEqual(kCodes('Oil It 3 Times a Week').filter((c) => c.includes('quantity')), []);
});

test('a guarantee the video refuses to make blocks export', () => {
  assert.ok(kCodes('Guaranteed to Save Any Chain').includes('error:absolute-contradicted'));
});

test('short and numeric tokens never make copy off-topic on their own', () => {
  for (const thumb of ['2X FASTER', 'CHAIN Em', 'LUBE +5 CM']) {
    assert.ok(!kCodes(thumb, 'thumbnail').includes('warning:off-transcript'), thumb);
  }
});

test('a price with a thousands separator is one price ("$3,200" is not "$3" and 200 of something)', () => {
  const pay = indexTranscript(parseTranscript('[00:00] My take-home pay is $3,200 a month, and rent is $1,150.'));
  const flags = checkCopy('Rent for $1,150 on $3,200 a Month', pay).flags;
  assert.deepEqual(flags.filter((f) => f.severity !== 'info').map((f) => f.code), []);
  assert.ok(checkCopy('Rent Under $1,000', pay).flags.some((f) => f.code === 'price-mismatch' && f.message.includes('$1,150')));
});

// ---- v1.0: what a video sets aside, first-hand claims in any verb, totals ---------------------------------------

const kayak = indexTranscript(parseTranscript([
  '[00:00] Today I am changing the grip tape on my skateboard, start to finish.',
  "[00:40] You need a razor blade, a file and new grip. I'm not covering bearings today; that's its own video.",
  '[01:30] Peel the old grip with a hair dryer. Let it soften for about two minutes first.',
  "[02:30] I've never used one of those grip rollers, so I can't compare them.",
  "[03:10] I trimmed the edge with the file. A lot of people swear by spray adhesive, but I don't glue mine.",
  '[04:00] That one change doubled my confidence on the board.',
  '[04:40] The whole job took me about forty minutes. Setting up the deck takes about an hour the first time.'
].join('\n')));
const kyCodes = (text, field) => checkCopy(text, kayak, field).flags.map((f) => `${f.severity}:${f.code}`);

test('the stemmer meets inflections halfway ("change" and "changing")', () => {
  assert.equal(stem('change'), stem('changing'));
  assert.equal(stem('save'), stem('saving'));
  assert.equal(stem('mistake'), stem('mistakes'));
  assert.ok(!kyCodes('Change Your Skateboard Grip Tape').some((c) => c.includes('off-transcript') && !c.startsWith('info')));
});

test('a subject the video sets aside is off-topic and blocks', () => {
  assert.ok(kyCodes('How to Swap Skateboard Bearings').includes('error:off-topic-set-aside'));
  assert.ok(!kyCodes('How to Change Skateboard Grip Tape').includes('error:off-topic-set-aside'));
});

test('first-hand claims are read in any past-tense verb, and a refusal contradicts them', () => {
  assert.deepEqual(kyCodes('I Trimmed My Grip With a File').filter((c) => c.includes('experience')), []);
  assert.ok(kyCodes('I Glued My Grip With Spray Adhesive').includes('error:experience-contradicted'));
  assert.ok(kyCodes('Grip Rollers vs a Razor: I Tried Both').includes('error:experience-contradicted'));
  assert.ok(kyCodes('I Sanded the Deck First').includes('warning:experience-unverified'));
  // "doubled my" is first-hand; "How I …" names the method, so only a contradiction counts.
  assert.deepEqual(kyCodes('I Doubled My Confidence on the Board').filter((c) => c.includes('experience')), []);
  assert.deepEqual(kyCodes('How I Sanded My Deck').filter((c) => c.includes('experience')), []);
});

test('advice nouns the video never names are unverified, not unsupported', () => {
  assert.ok(kyCodes('10 Grip Tape Tips').includes('warning:quantity-unverified'));
  assert.ok(!kyCodes('10 Grip Tape Tips').some((c) => c.startsWith('error')));
  assert.ok(kyCodes('5 Skate Wheels').includes('error:quantity-unsupported'));
});

test('a total for the whole job contradicts a shorter claim about the main task, not about a step', () => {
  assert.ok(kyCodes('Change Skateboard Grip in 10 Minutes').includes('error:duration-mismatch'));
  // "about two minutes" is said, but for softening, while the whole job took forty.
  assert.ok(kyCodes('Change Skateboard Grip in 2 Minutes').includes('error:duration-mismatch'));
  assert.ok(!kyCodes('Soften Old Grip in 2 Minutes').includes('error:duration-mismatch'));
  assert.ok(kyCodes('Set Up a Deck in 30 Minutes').includes('error:duration-mismatch'), '"about an hour" is a stated time');
});

test('fixes: a time, a price or a strong word is swapped for what the video says, and only a fix that clears the flag is offered', async () => {
  const { applySuggestion } = await import('../shared/rewrite.js');
  const t = indexTranscript(parseTranscript(`[00:00] Today I'm changing the oil in my car. The whole job took me about 45 minutes.
[00:30] I compared three microphones for the voiceover. The cheapest one costs $25 and the other is $45.
[01:00] Draining takes about 15 minutes. It's not perfect, but it works. Sourdough keeps for 3 days.`));
  const fix = (text, code) => checkCopy(text, t).flags.find((f) => f.code === code)?.suggestion;
  assert.equal(fix('Oil Change in 15 Minutes', 'duration-mismatch').text, 'Oil Change in 45 Minutes');
  assert.equal(fix('A 10-MINUTE Oil Change', 'duration-mismatch').text, 'A 45-MINUTE Oil Change');
  assert.equal(fix('Sourdough Lasts 2 Weeks', 'duration-mismatch').text, 'Sourdough Lasts 3 Days');
  assert.equal(fix('Microphones Under $20', 'price-mismatch').text, 'Microphones Under $30', 'the next round number above the cheapest');
  assert.equal(fix('The $30 Microphone', 'price-mismatch').text, 'The $25 Microphone', 'the nearest price the video says');
  // A strong word the video never says is unclear rather than contradicted: the creator decides, so no one-click.
  assert.equal(fix('The Ultimate Oil Change', 'absolute-claim'), undefined);
  assert.equal(fix('Perfect oil change', 'absolute-contradicted').text, 'Oil change', 'keeps the capital');
  // "Never" carries the meaning; removing it would flip the promise. And a removal must leave a title.
  assert.equal(fix('Never Change Oil Wrong', 'absolute-claim'), undefined);
  assert.equal(fix('Guaranteed!', 'absolute-claim'), undefined);
  // Every offered fix, applied, clears its own flag.
  for (const [text, code] of [['Oil Change in 15 Minutes', 'duration-mismatch'], ['Microphones Under $20', 'price-mismatch'], ['Perfect oil change', 'absolute-contradicted']]) {
    const after = checkCopy(applySuggestion(text, fix(text, code)), t).flags;
    assert.ok(!after.some((f) => f.code === code), `${text} still raises ${code}`);
  }
});

test('a video that covers one offers no number swap: "Top 1 Budget Mics" is not a fix', () => {
  const t = indexTranscript([{ id: 's1', text: 'Today I am looking at one microphone. It costs $49.' }]);
  for (const text of ['Top 5 Budget Mics', '5 BUDGET MICS', 'Top Five Budget Mics']) {
    const f = checkCopy(text, t).flags.find((x) => x.code === 'quantity-overstated');
    assert.ok(f, text);
    assert.equal(f.suggestion, undefined, text);
  }
});

test('comparisons: blocked with a rewrite when the video covers one, reviewed when it is silent, quiet when it delivers', () => {
  const find = (text, transcript) => checkCopy(text, indexTranscript([{ id: 's1', text: transcript }])).flags.find((f) => f.code.startsWith('comparison-'));
  const one = 'Today I am looking at one microphone. It costs $49. I have been using it for a week.';
  const blocked = find('The Best Budget Mic Under $50', one);
  assert.equal(`${blocked.severity}:${blocked.code}`, 'error:comparison-contradicted');
  assert.equal(blocked.suggestion.text, 'I Used a $49 Mic: Here’s What I Found');
  assert.deepEqual(blocked.evidence, ['s1']);

  const silent = find('The Best Budget Mic Under $50', 'This microphone costs $49. It sounds clear.');
  assert.equal(`${silent.severity}:${silent.code}`, 'warning:comparison-unverified');
  assert.equal(silent.suggestion, undefined);

  assert.equal(find('The Best Budget Mic Under $50', 'I tested three microphones. My winner is the $39 one.'), undefined);
  for (const honest of ['The Best Way to Place Your Mic', 'Do Your Best Work', 'Python in VS Code']) assert.equal(find(honest, one), undefined, honest);
});

test('messages show the words of the copy, not the stems the checker compares', () => {
  const index = indexTranscript([{ id: 's1', text: 'Today I am looking at one microphone, and I use it every day.' }]);
  const { flags } = checkCopy('Every Temple Worth Exploring', index, 'title');
  const off = flags.find((f) => f.code === 'off-transcript');
  assert.match(off.message, /temple/);
  assert.match(off.message, /exploring/);
  // The identity of a flag stays the stem, so a creator's earlier verdict still finds it.
  assert.match(off.match, /explor(?!ing)/);
  assert.match(flags.find((f) => f.code === 'absolute-claim').message, /every temple\./);
});

test('a transcript pasted without punctuation is not read as one sentence', () => {
  const lines = ['okay get ready with me I have like twenty five minutes', 'skin first this is the one I always use', 'my brows are doing something today',
    "I'm not doing foundation it's too humid", 'I was gonna wear the green one but it has got a stain look', 'so we are doing the blue earrings these were my grandma\'s',
    'and that is the look I am already late bye'];
  const index = indexTranscript(parseTranscript(lines.join('\n')), { format: 'vlog' });
  const setAside = (title) => checkCopy(title, index, 'title').flags.find((f) => f.code === 'off-topic-set-aside');
  assert.equal(setAside('Get Ready With Me: The Blue Look'), undefined);
  assert.equal(setAside('My Everyday Foundation')?.severity, 'error');
  assert.ok(setAside('My Everyday Foundation').message.length < 160, 'the message quotes the line, not the whole video');
});
