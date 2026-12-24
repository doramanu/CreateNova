import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscript } from '../shared/transcript.js';
import {
  suggestChapters, validateChapters, chaptersText, suggestTags, hashtags, draftIntro, composeDescription,
  descriptionProse, timeToPoint, validateUploadKit, LIMITS
} from '../shared/upload.js';
import { matchStarts } from '../eval/chapters.js';
import { startTestServer, DEMO_TRANSCRIPT } from './helpers.js';

const demo = parseTranscript(DEMO_TRANSCRIPT);

test('chapters: drafted from where the subject changes, starting at 0:00 and meeting YouTube\'s rules', () => {
  const { chapters, duration } = suggestChapters(demo);
  assert.equal(chapters[0].start, 0);
  assert.equal(chapters[0].title, 'Intro');
  assert.ok(chapters.length >= 3 && chapters.length <= 8, `${chapters.length} chapters`);
  assert.deepEqual(validateChapters(chapters, duration), []);
  // "So the short version" opens the closing chapter, wherever the scores fall.
  assert.equal(chapters[chapters.length - 1].start, 415);
  assert.equal(chapters[chapters.length - 1].title, 'Wrap-up');
  assert.match(chaptersText(chapters), /^0:00 Intro\n0:\d\d /);
});

test('chapters: none without timestamps, and YouTube\'s rules are spelled out', () => {
  assert.deepEqual(suggestChapters(parseTranscript('Just some words without any times.\n\nAnd another paragraph.')), { chapters: [], reason: 'needs-timestamps' });
  const ok = [{ start: 0, title: 'Intro' }, { start: 30, title: 'Setup' }, { start: 90, title: 'Wrap-up' }];
  assert.deepEqual(validateChapters(ok, 120), []);
  assert.match(validateChapters(ok.slice(0, 2), 120).join(' '), /at least 3/);
  assert.match(validateChapters([{ start: 5, title: 'A' }, ...ok.slice(1)], 120).join(' '), /0:00/);
  assert.match(validateChapters([...ok.slice(0, 2), { start: 35, title: 'Too soon' }], 120).join(' '), /under 10 seconds/);
  assert.match(validateChapters([ok[0], ok[2], ok[1]], 120).join(' '), /in order/);
  assert.match(validateChapters([...ok.slice(0, 2), { start: 90, title: ' ' }], 120).join(' '), /needs a title/);
});

test('tags: the topic and the title\'s subject first, then what the video says repeatedly, within 500 characters', () => {
  const tags = suggestTags(demo, { topic: 'Home recording audio', title: 'I Tested 3 Budget Microphones Under $50' });
  assert.deepEqual(tags.slice(0, 2), ['home recording audio', 'budget microphones']);
  assert.ok(tags.includes('dynamic mic'));
  assert.ok(tags.every((t) => !/\d|\$/.test(t)), 'no numbers or prices');
  const total = tags.reduce((a, t) => a + t.length + (t.includes(' ') ? 2 : 0), 0) + (tags.length - 1) * 2;
  assert.ok(total <= LIMITS.tagsTotal);
  assert.deepEqual(hashtags(['home recording audio', 'dynamic mic', 'room-setup', 'extra']), ['#HomeRecordingAudio', '#DynamicMic', '#RoomSetup']);
});

test('description: the creator\'s own opening, then chapters and hashtags; the checker reads only the prose', () => {
  const intro = draftIntro({ segments: demo, goal: 'Sound better at home without buying a studio.' });
  assert.match(intro, /^Sound better at home/);
  assert.match(intro, /Today I'm comparing three budget microphones/);
  const { chapters } = suggestChapters(demo);
  const full = composeDescription({ intro, chapters, tags: ['home recording audio', 'dynamic mic'] });
  assert.match(full, /\n\nChapters:\n0:00 Intro\n/);
  assert.match(full, /\n\n#HomeRecordingAudio #DynamicMic$/);
  assert.deepEqual(descriptionProse(full), intro.split('\n\n'));
});

test('time to the point: when the title\'s subject is reached after the intro, and when that is late', () => {
  const { chapters } = suggestChapters(demo);
  const p = timeToPoint('I Tested 3 Budget Microphones Under $50', demo, chapters);
  assert.equal(p.deliveredAt, 51);
  assert.equal(p.late, false);
  assert.equal(timeToPoint('Bake Better Sourdough', demo, chapters).subject.length, 0, 'nothing in the title comes up');
  assert.equal(timeToPoint('Anything', parseTranscript('No timestamps here.'), []), null);

  const slow = parseTranscript(['[00:00] Welcome back to the channel, so good to have you here today.',
    '[00:40] Before we start, a quick story about my week and the garden.', '[01:30] Thanks to everyone who left a comment last time.',
    '[02:20] Okay, sourdough. Feed the starter the night before.', '[03:10] Mix the sourdough with water and flour.', '[04:00] Bake the sourdough hot.'].join('\n'));
  const late = timeToPoint('Easy Sourdough', slow, [{ start: 0, title: 'Intro' }, { start: 140, title: 'Starter' }, { start: 190, title: 'Bake' }]);
  assert.equal(late.deliveredAt, 140);
  assert.equal(late.late, true);
});

test('the upload kit is validated against YouTube\'s limits', () => {
  assert.deepEqual(validateUploadKit({ titleSlot: 1, description: 'Hi', chapters: [{ start: 0, title: 'Intro' }], tags: ['a b'], checklist: { endScreen: true } }).kit,
    { titleSlot: 1, description: 'Hi', chapters: [{ start: 0, title: 'Intro' }], tags: ['a b'], checklist: { endScreen: true } });
  for (const bad of [{ titleSlot: 3 }, { description: 'x'.repeat(5001) }, { description: 'a <b>' }, { chapters: [{ start: 1.5, title: 'x' }] },
    { tags: ['has, comma'] }, { tags: Array.from({ length: 30 }, (_, i) => `a long tag number ${i}`) }, { checklist: { made: true } }, []]) {
    assert.ok(validateUploadKit(bad).problems?.length, JSON.stringify(bad).slice(0, 60));
  }
});

test('the chapter eval matches starts one to one within the tolerance', () => {
  assert.deepEqual(matchStarts([30, 95, 200], [28, 100, 104, 300]), { matched: 2, missed: [104, 300], extra: [200] });
});

test('the upload kit saves with the project, only for its owner, and merges partial saves', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', SIGNUP: 'open' } });
  try {
    const signUp = async (email) => { const c = srv.client(); await c.call('POST', '/api/auth/signup', { agree: true, email, password: 'correct horse battery' }); return c; };
    const a = await signUp('a@example.com');
    const b = await signUp('b@example.com');
    const project = (await a.call('POST', '/api/projects', { title: 'Mic video', transcript: DEMO_TRANSCRIPT })).body.project;
    assert.equal((await a.call('GET', `/api/projects/${project.id}`)).body.project.uploadKit, null, 'a draft until the creator edits');

    const { chapters } = suggestChapters(demo);
    const saved = await a.call('PUT', `/api/projects/${project.id}/upload-kit`, { description: 'My words', chapters, tags: ['dynamic mic'] });
    assert.equal(saved.status, 200, saved.raw);
    await a.call('PUT', `/api/projects/${project.id}/upload-kit`, { checklist: { endScreen: true } });
    const kit = (await a.call('GET', `/api/projects/${project.id}`)).body.project.uploadKit;
    assert.equal(kit.description, 'My words');
    assert.deepEqual(kit.chapters, chapters);
    assert.deepEqual(kit.checklist, { endScreen: true });
    assert.ok(!('uploadKit' in ((await a.call('GET', '/api/projects')).body[0] || {})), 'the project list stays small');

    assert.equal((await a.call('PUT', `/api/projects/${project.id}/upload-kit`, { tags: ['a, b'] })).status, 400);
    assert.equal((await b.call('PUT', `/api/projects/${project.id}/upload-kit`, { description: 'mine now' })).status, 404);
  } finally {
    await srv.close();
  }
});
