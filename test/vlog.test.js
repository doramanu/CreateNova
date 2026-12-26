import test from 'node:test';
import assert from 'node:assert/strict';
import { indexTranscript, checkCopy, tooLittleSpeech } from '../shared/claims.js';
import { startTestServer } from './helpers.js';

const say = (format, ...lines) => indexTranscript(lines.map((text, i) => ({ id: `s${i + 1}`, text })), { format });
const of = (title, index, code) => checkCopy(title, index, 'title').flags.find((f) => f.code === code);

const TRIP = ['Okay we just landed, look at this view.', 'This noodle stall is $6 and it is so good.'];

test('a claim the video never says blocks a lesson and asks in a vlog', () => {
  for (const [title, code] of [['5 Temples You Must See', 'quantity-unsupported'], ['A $500 Day in Bangkok', 'price-mismatch'],
    ['3 Noodle Stalls You Need', 'quantity-overstated']]) {
    assert.equal(of(title, say('lesson', ...TRIP), code)?.severity, 'error', title);
    const asked = of(title, say('vlog', ...TRIP), code);
    assert.equal(asked?.severity, 'warning', title);
    assert.match(asked.message, /on screen\?/);
    assert.equal(asked.ask, undefined);
    assert.equal(asked.suggestion, undefined, 'no one-click fix for a question');
  }
});

test('what the video says against the copy still blocks a vlog', () => {
  const index = say('vlog', 'I have never tried street food, so today I am only watching.', 'The whole walk took me three hours.',
    'I packed two outfits.');
  assert.equal(of('I Tried Street Food', index, 'experience-contradicted')?.severity, 'error');
  assert.equal(of('A 1 Hour Walk', index, 'duration-mismatch')?.severity, 'error');
  assert.equal(of('My 5 Outfits', index, 'quantity-overstated')?.severity, 'error');
  const priced = say('vlog', 'This bowl was $25.');
  assert.equal(of('Street Food Under $20', priced, 'price-mismatch')?.severity, 'error');
  assert.equal(of('Meals Over $100', priced, 'price-mismatch')?.severity, 'error');
});

test('a lesson is the default', () => {
  assert.equal(indexTranscript([]).format, 'lesson');
});

test('a project keeps its video type, and only a known one', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());
  const made = await srv.call('POST', '/api/projects', { title: 'Trip', format: 'vlog' });
  assert.equal(made.body.project.format, 'vlog');
  const url = `/api/projects/${made.body.project.id}`;
  assert.equal((await srv.call('PATCH', url, { format: 'lesson' })).body.project.format, 'lesson');
  assert.equal((await srv.call('PATCH', url, { format: 'music' })).status, 400);
  assert.equal((await srv.call('GET', url)).body.project.format, 'lesson');
});

test('a transcript with next to no speech is not called checked', () => {
  const segments = (text) => [{ id: 's1', text }];
  assert.equal(tooLittleSpeech(segments('[Music] [Applause] ♪ la la la ♪ okay wow')), true);
  assert.equal(tooLittleSpeech([]), true);
  assert.equal(tooLittleSpeech(segments('Today I am looking at one microphone. It costs $49. I have been using it for a week.')), false);
});

test('"twenty four hours" is twenty four, and a word the copy rules out is not set aside', () => {
  const day = say('lesson', 'We are only eating orange food for twenty four hours.', 'I had one hour of sleep.');
  assert.equal(of('Orange Food for 24 Hours', day, 'quantity-overstated'), undefined);
  const skip = say('lesson', 'I am not doing foundation, it is too humid.');
  assert.equal(of('NO FOUNDATION', skip, 'off-topic-set-aside'), undefined);
  assert.equal(of('My Foundation Routine', skip, 'off-topic-set-aside')?.severity, 'error');
});

test('unnarrated words and actions are notes in a vlog, not things to check', () => {
  const trip = say('vlog', 'Okay we just landed, look at this view.');
  const flags = checkCopy('I Missed the Last Ferry', trip, 'title').flags;
  assert.ok(flags.length && flags.every((f) => f.severity === 'info'), JSON.stringify(flags));
});

test('a brief started from an idea or a reference takes the video type too', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());
  const idea = (await srv.call('POST', '/api/ideas', { text: 'A week on night trains', source: 'manual' })).body;
  assert.equal((await srv.call('POST', `/api/ideas/${idea.id}/brief`, { format: 'music' })).status, 400);
  const made = await srv.call('POST', `/api/ideas/${idea.id}/brief`, { format: 'vlog' });
  assert.equal(made.body.project.project.format, 'vlog');
  const plain = (await srv.call('POST', '/api/ideas', { text: 'Fixing a bike', source: 'manual' })).body;
  assert.equal((await srv.call('POST', `/api/ideas/${plain.id}/brief`)).body.project.project.format, 'lesson');
});
