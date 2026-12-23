import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreUploads, outliers, newUploads, questionsIn, groupQuestions, MIN_AGE_DAYS } from '../shared/radar.js';
import { createYouTubeDataProvider, createFixtureYouTubeProvider } from '../server/providers/youtube.js';
import { startTestServer } from './helpers.js';

const now = new Date('2026-06-01T00:00:00Z');
const daysAgo = (d) => new Date(now - d * 86_400_000).toISOString();
const channel = (id, views, { firstAge = 10 } = {}) => views.map((viewCount, i) => ({ videoId: `${id}${String(i).padStart(9, '0')}`.slice(0, 11), channelId: id, title: `${id} ${i}`, viewCount, publishedAt: daysAgo(firstAge + i * 14) }));

test('outliers: a video is scored against its own channel\'s median, so a big channel\'s ordinary upload is not a hit', () => {
  const small = channel('S', [50_000, 9_000, 11_000, 10_000, 12_000, 8_000]);
  const big = channel('B', [900_000, 1_000_000, 1_100_000, 950_000, 1_050_000, 980_000]);
  const top = outliers([...small, ...big], { now });
  assert.equal(top.length, 1);
  assert.equal(top[0].channelId, 'S');
  assert.equal(top[0].score.toFixed(1), (50_000 / 10_000).toFixed(1));
  assert.equal(top[0].channelMedian, 10_000);
});

test('outliers: too-new videos and channels with too few settled uploads are not scored', () => {
  const fresh = channel('N', [500_000, 10_000, 10_000, 10_000, 10_000, 10_000], { firstAge: 2 });
  const scored = scoreUploads(fresh, { now });
  assert.equal(scored[0].reason, 'too-new');
  assert.equal(scored[0].score, null);
  assert.ok(scored[0].ageDays < MIN_AGE_DAYS);
  const few = scoreUploads(channel('F', [90_000, 1_000, 1_000]), { now });
  assert.ok(few.every((v) => v.reason === 'few-uploads' && v.score === null));
});

test('new uploads: since the last look, or the last two weeks the first time', () => {
  const vids = channel('S', [1, 2, 3, 4], { firstAge: 3 }); // 3, 17, 31, 45 days old
  assert.deepEqual(newUploads(vids, { now }).map((v) => v.viewCount), [1]);
  assert.deepEqual(newUploads(vids, { now, since: daysAgo(35) }).map((v) => v.viewCount), [1, 2, 3]);
});

test('questions: sentences that ask, grouped when they ask the same thing, ranked by how many asked', () => {
  assert.deepEqual(questionsIn('Great video! Do I need an interface for this? Thanks.'), ['Do I need an interface for this?']);
  assert.deepEqual(questionsIn('Love it. Subscribed!'), []);
  assert.deepEqual(questionsIn('Why?'), [], 'too short to be a question worth grouping');
  const groups = groupQuestions([
    { text: 'Do I need an audio interface for the dynamic mic or is USB enough?', likeCount: 40 },
    { text: 'Is USB enough for the dynamic mic, or should I get an interface?', likeCount: 10 },
    { text: 'What about a mic arm? Does it help with distance?', likeCount: 5 },
    { text: 'Would a mic arm help?', likeCount: 3 },
    { text: 'What flour did you use for the 100th loaf?', likeCount: 2 },
    { text: 'What hydration was the 100th loaf?', likeCount: 1 },
    { text: 'Nice.', likeCount: 99 }
  ]);
  assert.deepEqual(groups.map((g) => g.asked), [2, 2, 1, 1]);
  assert.equal(groups[0].question, 'Do I need an audio interface for the dynamic mic or is USB enough?', 'the most-liked wording leads');
  assert.equal(groups[0].likes, 50);
  assert.ok(!groups.some((g) => g.examples.includes('What flour did you use for the 100th loaf?') && g.examples.includes('What hydration was the 100th loaf?')),
    '"100th loaf" alone does not make two questions the same');
});

test('the Data API provider reads comment text and likes only, and treats comments turned off as none', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    const u = new URL(url);
    calls.push(u);
    if (u.searchParams.get('videoId') === 'offoffoffof') return { ok: false, status: 403, json: async () => ({ error: { message: 'x', errors: [{ reason: 'commentsDisabled' }] } }) };
    return { ok: true, status: 200, json: async () => ({ items: [{ snippet: { topLevelComment: { snippet: { textDisplay: 'Is USB enough?', likeCount: 4, authorDisplayName: 'Someone', authorChannelId: { value: 'UCsomeone' } } } } }] }) };
  };
  const p = createYouTubeDataProvider({ apiKey: 'k', fetchImpl });
  assert.deepEqual(await p.comments('abcdefghijk'), [{ text: 'Is USB enough?', likeCount: 4 }]);
  assert.equal(calls[0].pathname.split('/').pop(), 'commentThreads');
  assert.equal(calls[0].searchParams.get('textFormat'), 'plainText');
  assert.deepEqual(await p.comments('offoffoffof'), []);
});

test('the demo provider moves its dates so the newest upload is recent', async () => {
  const { videos } = await createFixtureYouTubeProvider().channelUploads({ handle: '@demo.crumbandcrust' }, 50);
  const newest = Math.max(...videos.map((v) => Date.parse(v.publishedAt)));
  assert.ok(Date.now() - newest < 7 * 86_400_000, 'within a week');
  assert.equal(videos.length, 10);
});

test('the radar: watch channels, read the digest and viewer questions, and turn an idea into a brief', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', SIGNUP: 'open' } });
  try {
    const c = srv.client();
    await c.call('POST', '/api/auth/signup', { agree: true, email: 'a@example.com', password: 'correct horse battery' });

    assert.equal((await c.call('POST', '/api/radar/channels', { channel: 'not a channel' })).status, 400);
    assert.equal((await c.call('POST', '/api/radar/channels', { channel: '@demo.nobody' })).status, 404);
    for (const h of ['@demo.quietroom', '@demo.crumbandcrust', '@demo.quietroom']) assert.equal((await c.call('POST', '/api/radar/channels', { channel: h })).status, 201);
    assert.deepEqual((await c.call('GET', '/api/radar')).body.watchlist.map((w) => w.title), ['Quiet Room Audio (demo)', 'Crumb & Crust (demo)'], 'watching twice keeps one');

    const digest = (await c.call('GET', '/api/radar/digest')).body;
    assert.equal(digest.channels.length, 2);
    assert.equal(digest.outliers[0].title, 'I Recorded in My Closet for a Week');
    assert.ok(digest.outliers.every((v) => v.score >= 2 && v.channelMedian > 0));
    assert.ok(digest.newUploads.length >= 2 && digest.newUploads.length <= 6, `${digest.newUploads.length} new`);
    await c.call('POST', '/api/radar/seen');
    assert.equal((await c.call('GET', '/api/radar/digest')).body.newUploads.length, 0, 'nothing new since the last look');

    const q = (await c.call('GET', '/api/radar/questions?video=cnDemoAud08')).body;
    assert.equal(q.questions[0].question, 'Did the closet actually sound better than blankets on the wall?');
    assert.equal(q.questions[0].asked, 2);
    assert.equal((await c.call('GET', '/api/radar/questions?video=nope')).status, 400);

    // Questions under the creator's own published video.
    const p = (await c.call('POST', '/api/projects', { title: 'Mic video' })).body.project;
    await c.call('PUT', `/api/projects/${p.id}/published-video`, { video: 'cnDemoOwn01' });
    const mine = (await c.call('GET', '/api/radar/my-questions')).body;
    assert.deepEqual(mine.videos.map((v) => v.videoId), ['cnDemoOwn01']);
    assert.equal(mine.questions[0].asked, 3);
    assert.ok(!JSON.stringify(mine).includes('author'), 'no commenter is named');

    // Ideas: saved from a question, edited, turned into a brief once.
    const idea = (await c.call('POST', '/api/ideas', { text: 'Do you need an interface for a USB dynamic mic?', source: 'question',
      sourceRef: { question: mine.questions[0].question, asked: 3, videoId: 'cnDemoOwn01', extra: 'dropped' } })).body;
    assert.deepEqual(idea.sourceRef, { videoId: 'cnDemoOwn01', asked: 3, question: mine.questions[0].question });
    assert.equal((await c.call('POST', '/api/ideas', { text: ' ' })).status, 400);
    assert.equal((await c.call('POST', '/api/ideas', { text: 'x', source: 'rumour' })).status, 400);
    assert.equal((await c.call('PATCH', `/api/ideas/${idea.id}`, { status: 'maybe' })).status, 400);
    const brief = await c.call('POST', `/api/ideas/${idea.id}/brief`);
    assert.equal(brief.status, 201, brief.raw);
    assert.equal(brief.body.project.project.title, 'Do you need an interface for a USB dynamic mic?');
    assert.match(brief.body.project.project.goal, /Answer what viewers keep asking/);
    assert.deepEqual([brief.body.idea.status, brief.body.idea.projectId], ['used', brief.body.project.project.id]);
    assert.equal((await c.call('POST', `/api/ideas/${idea.id}/brief`)).status, 409, 'one brief per idea');

    assert.equal((await c.call('DELETE', '/api/radar/channels/UCcnDemoCrumbAndCrust001')).status, 204);
    assert.equal((await c.call('DELETE', '/api/radar/channels/UCcnDemoCrumbAndCrust001')).status, 404);
    assert.equal((await c.call('DELETE', `/api/ideas/${idea.id}`)).status, 204);
  } finally {
    await srv.close();
  }
});
