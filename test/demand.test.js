import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { competitionRead, normalizePhrase, sizeOf } from '../shared/demand.js';
import { createYouTubeDataProvider, createFixtureYouTubeProvider, COST } from '../server/providers/youtube.js';
import { YouTubeService } from '../server/youtube.js';
import { openDb } from '../server/db.js';
import { Store } from '../server/store.js';
import { startTestServer, silentLog } from './helpers.js';

const now = Date.parse('2026-06-01T00:00:00Z');
const daysAgo = (d) => new Date(now - d * 86_400_000).toISOString();
// One result: views a day and age in days set directly, so each test reads plainly.
const r = (perDay, subs, age = 100) => ({ publishedAt: daysAgo(age), viewCount: perDay * age, channelSubscribers: subs });

test('normalizePhrase trims, collapses spaces, caps length and refuses one character', () => {
  assert.equal(normalizePhrase('  budget   microphone '), 'budget microphone');
  assert.equal(normalizePhrase('a'), null);
  assert.equal(normalizePhrase(42), null);
  assert.equal(normalizePhrase('x'.repeat(300)).length, 100);
});

test('sizeOf: small under 10K, large from 100K, unknown when hidden', () => {
  assert.deepEqual([9_999, 10_000, 99_999, 100_000, null].map(sizeOf), ['small', 'mid', 'mid', 'large', 'unknown']);
});

test('competition read: small channels that keep up make an opening', () => {
  const read = competitionRead([r(900, 500_000), r(800, 2_000), r(500, 60_000), r(700, 5_000), r(1_000, 300_000), r(50, 1_000)], now);
  assert.equal(read.verdict, 'opening');
  assert.equal(read.smallWins, 2, 'the small channel at 50 a day does not keep up');
  assert.deepEqual(read.results.map((x) => x.keepsUp), [false, true, false, true, false, false]);
  assert.equal(read.benchmarkViewsPerDay, 900);
  assert.match(read.reasons[0], /^2 of 6 results come from channels under 10K/);
  assert.deepEqual(read.results.map((x) => x.rank), [1, 2, 3, 4, 5, 6]);
});

test('competition read: big channels and no small wins is crowded', () => {
  const read = competitionRead([r(5_000, 2_400_000), r(4_000, 980_000), r(3_000, 310_000), r(2_000, 145_000), r(100, 3_000), r(800, 40_000)], now);
  assert.equal(read.verdict, 'crowded');
  assert.equal(read.counts.large, 4);
  assert.match(read.reasons[0], /^1 of 6 results comes from channels under 10K subscribers, but none/);
  assert.match(read.reasons[1], /^4 of 6 come from channels with 100K/);
});

test('competition read: one small win among mid channels is mixed', () => {
  const read = competitionRead([r(900, 50_000), r(800, 40_000), r(700, 30_000), r(600, 4_000), r(500, 200_000)], now);
  assert.equal(read.verdict, 'mixed');
  assert.equal(read.smallWins, 1);
  assert.match(read.reasons[0], /^1 of 5 results comes from/);
});

test('competition read: fewer than five measured results is too thin to read', () => {
  const read = competitionRead([r(900, 5_000), r(800, 4_000), r(700, 3_000), { publishedAt: 'nope', viewCount: 5, channelSubscribers: 1 }], now);
  assert.equal(read.verdict, 'thin');
  assert.deepEqual(read.reasons, []);
  assert.equal(competitionRead([], now).verdict, 'thin');
});

test('competition read: hidden subscriber counts are counted and said, never guessed', () => {
  const read = competitionRead([r(900, null), r(800, 300_000), r(700, 200_000), r(600, 150_000), r(500, 120_000)], now);
  assert.equal(read.counts.unknown, 1);
  assert.equal(read.results[0].size, 'unknown');
  assert.equal(read.results[0].keepsUp, false);
  assert.equal(read.verdict, 'crowded', '4 of the 4 known channels are large');
  assert.ok(read.reasons.includes('1 channel hides its subscriber count.'));
  assert.ok(!JSON.stringify(read).toLowerCase().includes('search volume'));
});

test('demo search matches word stems, needs every word of a short phrase and ranks by views', async () => {
  const p = createFixtureYouTubeProvider();
  const mic = await p.search('budget mic');
  assert.ok(mic.length >= 3);
  assert.ok(mic.every((v) => /budget/i.test(v.title) && /mic/i.test(v.title)));
  assert.deepEqual(mic.map((v) => v.viewCount), [...mic.map((v) => v.viewCount)].sort((a, b) => b - a));
  assert.ok(mic.every((v) => 'channelSubscribers' in v && v.url.startsWith('https://www.youtube.com/watch?v=')));
  assert.deepEqual(await p.search('the'), [], 'stop words alone find nothing');
  const reads = {};
  for (const phrase of p.samples().phrases) reads[phrase] = competitionRead(await p.search(phrase)).verdict;
  assert.deepEqual(reads, { 'budget microphone': 'opening', 'sourdough schedule': 'mixed', 'pivot tables': 'crowded' }, 'the demo shows each kind of read');
});

function stubFetch(routes) {
  const calls = [];
  const fn = async (url) => {
    const u = new URL(url);
    calls.push(u);
    const [status, body] = routes[u.pathname.split('/').pop()](u);
    return { ok: status < 400, status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

const apiVideo = (id, channelId) => ({ id, snippet: { title: `Video ${id}`, channelId, channelTitle: channelId, publishedAt: '2025-01-02T00:00:00Z' },
  contentDetails: { duration: 'PT9M' }, statistics: { viewCount: '1000' } });

test('live search: search.list, then videos and channels, in YouTube\'s order with hidden counts left empty', async () => {
  const fetchImpl = stubFetch({
    search: (u) => {
      assert.equal(u.searchParams.get('type'), 'video');
      assert.equal(u.searchParams.get('q'), 'budget mic');
      return [200, { items: [{ id: { videoId: 'bbbbbbbbbbb' } }, { id: { videoId: 'aaaaaaaaaaa' } }, { id: { channelId: 'UCskip' } }] }];
    },
    videos: () => [200, { items: [apiVideo('aaaaaaaaaaa', 'UCa'), apiVideo('bbbbbbbbbbb', 'UCb')] }],
    channels: (u) => {
      assert.equal(u.searchParams.get('part'), 'statistics');
      return [200, { items: [{ id: 'UCa', statistics: { subscriberCount: '4200' } }, { id: 'UCb', statistics: { hiddenSubscriberCount: true } }] }];
    }
  });
  const out = await createYouTubeDataProvider({ apiKey: 'k', fetchImpl }).search('budget mic');
  assert.deepEqual(fetchImpl.calls.map((u) => u.pathname.split('/').pop()), ['search', 'videos', 'channels']);
  assert.deepEqual(out.map((v) => [v.videoId, v.channelSubscribers]), [['bbbbbbbbbbb', null], ['aaaaaaaaaaa', 4200]]);
});

test('live search with no results makes one call', async () => {
  const fetchImpl = stubFetch({ search: () => [200, { items: [] }] });
  assert.deepEqual(await createYouTubeDataProvider({ apiKey: 'k', fetchImpl }).search('zzzz'), []);
  assert.equal(fetchImpl.calls.length, 1);
});

test('a search costs 102 units once a day per phrase, and is refused when the budget can\'t cover it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-demand-'));
  try {
    let calls = 0;
    const provider = { name: 'youtube-api', search: async () => { calls++; return [{ videoId: 'aaaaaaaaaaa', publishedAt: daysAgo(10), viewCount: 10, channelSubscribers: 5 }]; } };
    const db = openDb(path.join(dir, 'a.db'));
    const store = new Store(db);
    let clock = new Date('2030-01-01T12:00:00Z');
    const yt = new YouTubeService({ provider, store, dailyUnits: 250, log: silentLog, now: () => clock });
    const first = await yt.search('Budget  Mic');
    assert.equal(first.query, 'Budget Mic');
    assert.equal(first.cached, false);
    assert.equal(yt.status().quota.used, COST.search);
    const again = await yt.search('budget mic');
    assert.equal(again.cached, true, 'case and spacing don\'t make a new search');
    assert.equal(calls, 1);
    await yt.search('pivot tables');
    assert.equal(yt.status().quota.used, 204);
    await assert.rejects(yt.search('sourdough'), { status: 429, code: 'quota_budget' });
    assert.equal(calls, 2, 'a refused search never reaches YouTube');
    clock = new Date('2030-01-02T13:00:00Z');
    assert.equal((await yt.search('budget mic')).cached, false, 'a day later the phrase is looked up again');
    assert.equal(await yt.search(' '), null);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('API: a search phrase gets a competition read in demo mode, and saves as an idea', async () => {
  const srv = await startTestServer();
  try {
    const c = srv.client();
    const res = await c.call('GET', '/api/search-demand?q=budget%20microphone');
    assert.equal(res.status, 200);
    assert.equal(res.body.source, 'fixture');
    assert.equal(res.body.read.verdict, 'opening');
    assert.ok(res.body.read.results.length >= 5);
    assert.ok(res.body.read.results.every((x) => x.channelTitle.endsWith('(demo)')), 'demo results are labelled');
    assert.equal((await c.call('GET', '/api/search-demand?q=budget%20microphone')).body.cached, true);
    assert.equal((await c.call('GET', '/api/search-demand?q=%20')).status, 400);
    assert.equal((await c.call('GET', '/api/search-demand')).status, 400);

    const idea = (await c.call('POST', '/api/ideas', { text: 'Budget microphone under $50', source: 'search',
      sourceRef: { query: 'budget microphone', verdict: 'opening', extra: 'dropped' } })).body;
    assert.equal(idea.source, 'search');
    assert.deepEqual(idea.sourceRef, { query: 'budget microphone', verdict: 'opening' });
  } finally {
    await srv.close();
  }
});

test('migration 12 keeps existing ideas and lets new ones come from a search', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-mig12-'));
  try {
    const file = path.join(dir, 'old.db');
    const old = openDb(file, { upTo: 11 });
    old.prepare("INSERT INTO users (id, email, password_hash, created_at) VALUES ('u1', 'a@example.test', 'x', '2026-01-01')").run();
    old.prepare("INSERT INTO ideas (id, owner_id, text, source, created_at, updated_at) VALUES ('i1', 'u1', 'Old idea', 'question', '2026-01-01', '2026-01-01')").run();
    assert.throws(() => old.prepare("INSERT INTO ideas (id, owner_id, text, source, created_at, updated_at) VALUES ('i2', 'u1', 'x', 'search', '2026-01-01', '2026-01-01')").run());
    old.close();
    const db = openDb(file, { upTo: 12 });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 12);
    assert.equal(db.prepare("SELECT text FROM ideas WHERE id = 'i1'").get().text, 'Old idea');
    db.prepare("INSERT INTO ideas (id, owner_id, text, source, created_at, updated_at) VALUES ('i2', 'u1', 'New', 'search', '2026-01-01', '2026-01-01')").run();
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
