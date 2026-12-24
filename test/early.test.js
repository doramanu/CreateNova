import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { viewsAt, earlyRead, MAX_GAP_HOURS } from '../shared/early.js';
import { EarlyTracker } from '../server/early.js';
import { YouTubeService } from '../server/youtube.js';
import { openDb, LOCAL_USER_ID } from '../server/db.js';
import { Store } from '../server/store.js';
import { startTestServer, silentLog } from './helpers.js';

const PUB = '2030-01-10T00:00:00.000Z';
const at = (hours, from = PUB) => new Date(Date.parse(from) + hours * 3_600_000).toISOString();
const curve = (from, pts) => pts.map(([h, views]) => ({ at: at(h, from), views }));
// An earlier upload whose views at hour h are scale × h × 10 (straight lines keep the arithmetic readable).
const earlier = (i, scale) => {
  const publishedAt = at(-24 * 7 * (i + 1));
  return { videoId: `old${i}`, title: `Old ${i}`, publishedAt, samples: curve(publishedAt, [6, 12, 24, 36, 48, 72].map((h) => [h, h * 10 * scale])) };
};

test('viewsAt reads between samples from zero at publishing, and never past the last one or across a long gap', () => {
  const s = curve(PUB, [[10, 1000], [20, 1500]]);
  assert.equal(viewsAt(s, PUB, 0), 0);
  assert.equal(viewsAt(s, PUB, 5), 500);
  assert.equal(viewsAt(s, PUB, 15), 1250);
  assert.equal(viewsAt(s, PUB, 20), 1500);
  assert.equal(viewsAt(s, PUB, 21), null, 'no projection past the last sample');
  const sparse = curve(PUB, [[2, 100], [2 + MAX_GAP_HOURS + 10, 4000]]);
  assert.equal(viewsAt(sparse, PUB, 20), null, 'a gap that long says nothing about the hours inside it');
  assert.equal(viewsAt(sparse, PUB, 2 + MAX_GAP_HOURS + 10), 4000, 'the sample itself is still a fact');
});

test('early read: ahead, about usual and behind, against the median of earlier uploads at the same age', () => {
  const others = [earlier(0, 1), earlier(1, 1.2), earlier(2, 0.8), earlier(3, 1.1)]; // median at 24h: 24 × 10 × 1.05 = 252
  const now = Date.parse(at(24));
  const read = (views) => earlyRead({ video: { publishedAt: PUB }, samples: curve(PUB, [[12, views / 2], [24, views]]), others, now });
  const ahead = read(400);
  assert.equal(ahead.verdict, 'ahead');
  assert.equal(ahead.usualAtCompare, 252);
  assert.equal(ahead.baseline.count, 4);
  assert.match(ahead.reasons[1], /^Your last 4 uploads had a median of 252 at the same age, so this is 1\.6× your usual\.$/);
  assert.equal(read(260).verdict, 'usual');
  assert.equal(read(150).verdict, 'behind');
  assert.equal(ahead.perHourNow, (400 - 200) / 12);
  assert.ok(ahead.usualCurve.length >= 20 && ahead.usualCurve.every((p) => p.h <= 48));
});

test('early read: compares at 48 hours once the first two days are over', () => {
  const others = [earlier(0, 1), earlier(1, 1), earlier(2, 1)];
  const r = earlyRead({ video: { publishedAt: PUB }, samples: curve(PUB, [[24, 300], [48, 960], [60, 1100]]), others, now: Date.parse(at(61)) });
  assert.equal(r.compareAtHours, 48);
  assert.equal(r.viewsAtCompare, 960);
  assert.equal(r.usualAtCompare, 480);
  assert.equal(r.verdict, 'ahead');
  assert.match(r.reasons[0], /at 48 hours \(the first two days\)/);
});

test('early read: says when there is too little to compare, instead of guessing', () => {
  const samples = curve(PUB, [[6, 80], [12, 150]]);
  const now = Date.parse(at(12));
  const learning = earlyRead({ video: { publishedAt: PUB }, samples, others: [earlier(0, 1), earlier(1, 1)], now });
  assert.equal(learning.verdict, 'learning');
  assert.equal(learning.ratio, null);
  assert.match(learning.reasons[1], /^2 of the 3 earlier uploads needed/);
  const later = { videoId: 'newer', title: 'Newer', publishedAt: at(5), samples: curve(at(5), [[12, 900]]) };
  assert.equal(earlyRead({ video: { publishedAt: PUB }, samples, others: [earlier(0, 1), earlier(1, 1), later], now }).baseline.count, 2, 'only uploads published before this one count');
  assert.equal(earlyRead({ video: { publishedAt: PUB }, samples: [], others: [], now }).verdict, 'waiting');
  assert.equal(earlyRead({ video: { publishedAt: PUB }, samples: [], others: [], now: Date.parse(at(200)) }).verdict, 'late');
  assert.equal(earlyRead({ video: { publishedAt: PUB }, samples: curve(PUB, [[200, 9000]]), others: [], now: Date.parse(at(200)) }).verdict, 'late',
    'one reading days later says nothing about the start');
});

function tracker(dir, { views = () => 100, clock }) {
  const db = openDb(path.join(dir, 'a.db'));
  const store = new Store(db);
  let reads = 0;
  const provider = { name: 'youtube-api', videos: async ([id]) => { reads++; return [{ videoId: id, title: 'Mine', channelId: 'UCme', publishedAt: PUB, viewCount: views() }]; } };
  const youtube = new YouTubeService({ provider, store, dailyUnits: 40, log: silentLog, now: () => clock.now });
  const early = new EarlyTracker({ store, youtube, log: silentLog, now: () => clock.now });
  return { db, store, youtube, early, reads: () => reads };
}

test('the tracker reads the public view count at most hourly, for three days, at 1 unit a read', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-early-'));
  try {
    const clock = { now: new Date(at(5)) };
    let v = 500;
    const t = tracker(dir, { views: () => v, clock });
    const p = t.store.createProject({ title: 'Mic video' });
    t.store.updateProject(p.id, { publishedVideoId: 'mineaaaaaaa' });
    const project = t.store.getProject(p.id);
    const first = await t.early.read(LOCAL_USER_ID, project);
    assert.equal(first.samples, 1);
    assert.equal(first.read.verdict, 'learning');
    const used = t.youtube.status().quota.used;
    await t.early.read(LOCAL_USER_ID, project);
    assert.equal(t.store.viewSamples(LOCAL_USER_ID, 'mineaaaaaaa').length, 1, 'a second look within the hour reads nothing');
    assert.equal(t.youtube.status().quota.used, used);
    clock.now = new Date(at(6)); v = 650;
    assert.equal(await t.early.sweep(), 1);
    assert.deepEqual(t.store.viewSamples(LOCAL_USER_ID, 'mineaaaaaaa').map((s) => s.views), [500, 650]);
    assert.equal(t.youtube.status().quota.used, used + 1);
    clock.now = new Date(at(80));
    assert.equal(await t.early.sweep(), 0, 'past three days nothing is read');
    t.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the background sweep only reads videos linked to a project, and stops when the budget runs out', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-early-'));
  try {
    const clock = { now: new Date(at(2)) };
    const t = tracker(dir, { clock });
    t.store.trackVideo(LOCAL_USER_ID, { videoId: 'unlinkedaaa', channelId: 'UCme', title: 'x', publishedAt: PUB });
    assert.equal(await t.early.sweep(), 0);
    for (const id of ['linkedaaaaa', 'linkedbbbbb']) {
      const p = t.store.createProject({ title: id });
      t.store.updateProject(p.id, { publishedVideoId: id });
      t.store.trackVideo(LOCAL_USER_ID, { videoId: id, channelId: 'UCme', title: id, publishedAt: PUB });
    }
    t.store.addApiUsage((await import('../server/youtube.js')).quotaDay(clock.now), 'youtube-data', 39);
    assert.equal(await t.early.sweep(), 1, 'the second read would pass the budget');
    assert.equal(t.reads(), 1);
    t.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('API: the demo video reads ahead of the demo channel\'s usual; samples go with the account', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', SIGNUP: 'open' } });
  try {
    const a = srv.client();
    await a.call('POST', '/api/auth/signup', { agree: true, email: 'early@example.test', password: 'correct horse battery' });
    const p = (await a.call('POST', '/api/projects', { title: 'Mic video' })).body.project;
    assert.equal((await a.call('GET', `/api/projects/${p.id}/early`)).body.linked, false);
    await a.call('PUT', `/api/projects/${p.id}/published-video`, { video: 'cnDemoOwn01' });
    const res = (await a.call('GET', `/api/projects/${p.id}/early`)).body;
    assert.equal(res.source, 'fixture');
    assert.equal(res.video.title, 'I Tested 3 Budget Microphones Under $50');
    assert.equal(res.read.verdict, 'ahead');
    assert.equal(res.read.baseline.count, 6);
    assert.ok(res.read.ratio > 1.4 && res.read.ratio < 1.6, `ratio ${res.read.ratio}`);
    assert.ok(res.read.curve.length > 5 && res.read.usualCurve.length > 10);

    const b = srv.client();
    await b.call('POST', '/api/auth/signup', { agree: true, email: 'other@example.test', password: 'correct horse battery' });
    assert.equal((await b.call('GET', `/api/projects/${p.id}/early`)).status, 404, 'another account can\'t read it');

    const me = (await a.call('GET', '/api/auth/me')).body.user;
    assert.ok(srv.store.viewSamples(me.id, 'cnDemoOwn01').length > 0);
    assert.equal((await a.call('DELETE', '/api/auth/account', { password: 'correct horse battery' })).status, 204);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM view_samples').get().n, 0, 'deleting the account deletes its samples');
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM tracked_videos').get().n, 0);
  } finally {
    await srv.close();
  }
});

test('public view counts are deleted after 30 days, as YouTube\'s policies require; the demo\'s history is not API data', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-early-'));
  try {
    const clock = { now: new Date(at(24 * 40)) };
    const t = tracker(dir, { clock });
    t.store.trackVideo(LOCAL_USER_ID, { videoId: 'oldpublicaa', channelId: 'UCme', title: 'old', publishedAt: PUB });
    t.store.addViewSample(LOCAL_USER_ID, 'oldpublicaa', { at: at(5), views: 10, source: 'youtube-api' });
    t.store.addViewSample(LOCAL_USER_ID, 'oldpublicaa', { at: at(24 * 35), views: 99, source: 'youtube-api' });
    t.store.trackVideo(LOCAL_USER_ID, { videoId: 'demoaaaaaaa', channelId: 'UCme', title: 'demo', publishedAt: PUB });
    t.store.addViewSample(LOCAL_USER_ID, 'demoaaaaaaa', { at: at(5), views: 10, source: 'fixture' });
    assert.equal(t.early.prune(), 1);
    assert.deepEqual(t.store.viewSamples(LOCAL_USER_ID, 'oldpublicaa').map((s) => s.views), [99]);
    clock.now = new Date(at(24 * 70));
    t.early.prune();
    assert.equal(t.store.trackedVideo(LOCAL_USER_ID, 'oldpublicaa'), null, 'a video left with no samples is forgotten too');
    assert.equal(t.store.viewSamples(LOCAL_USER_ID, 'demoaaaaaaa').length, 1);
    t.db.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
