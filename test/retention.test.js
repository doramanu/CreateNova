import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Retention, RETENTION_DAYS, REFRESH_AFTER_DAYS, IDEA_SOURCE_DAYS, lineageRef } from '../server/retention.js';
import { YouTubeService } from '../server/youtube.js';
import { openDb, LOCAL_USER_ID } from '../server/db.js';
import { Store } from '../server/store.js';
import { buildMessages } from '../server/providers/openaiText.js';
import { parseTranscript } from '../shared/transcript.js';
import { ANGLES } from '../shared/angles.js';
import { startTestServer, silentLog, pngDataUrl, DEMO_TRANSCRIPT } from './helpers.js';

const NOW = new Date('2031-03-01T12:00:00.000Z');
const daysAgo = (d) => new Date(NOW - d * 86_400_000).toISOString();
const id = (n) => `vid${String(n).padStart(8, '0')}`;

/** A stand-in for the YouTube Data API: knows the ids in `alive`, counts videos.list calls, can refuse. */
function fakeApi({ alive = () => true, channels = () => true, fail = null } = {}) {
  const calls = [];
  return {
    calls,
    provider: {
      name: 'youtube-api',
      async channelUploads(ref) {
        calls.push(`channel:${ref.channelId || ref.handle}`);
        if (fail) throw Object.assign(new Error('quota'), { code: fail });
        const channelId = ref.channelId || 'UCwatched000000000000001';
        return channels(channelId) ? { channel: { channelId, title: `Renamed ${channelId}`, handle: ref.handle || '@someone' }, videos: [] } : null;
      },
      async videos(ids) {
        calls.push(ids.length);
        if (fail) throw Object.assign(new Error('quota'), { code: fail });
        return ids.filter(alive).map((videoId) => ({ videoId, url: `https://www.youtube.com/watch?v=${videoId}`, title: `Fresh title ${videoId}`,
          channelId: 'UCsomeone', channelTitle: 'Someone', publishedAt: '2030-05-01T00:00:00Z', durationSeconds: 600, viewCount: 5000, likeCount: 300, thumbnailUrl: 'https://i.ytimg.com/x.jpg' }));
      }
    }
  };
}

function setup(dir, api, { dailyUnits = 100 } = {}) {
  const db = openDb(path.join(dir, 'r.db'));
  const store = new Store(db);
  const youtube = new YouTubeService({ provider: api.provider, store, dailyUnits, log: silentLog, now: () => NOW });
  const retention = new Retention({ store, youtube, log: silentLog, now: () => NOW });
  const ref = (n, { source = 'youtube-api', fetched = 1 } = {}) => store.createReference({
    ownerId: LOCAL_USER_ID, videoId: source === 'manual' ? null : id(n), url: `https://youtu.be/${id(n)}`, title: `Old title ${n}`, channelId: 'UCsomeone',
    channelTitle: 'Someone', publishedAt: '2030-05-01T00:00:00Z', durationSeconds: 600, viewCount: 1200, likeCount: 80,
    thumbnailUrl: 'https://i.ytimg.com/old.jpg', observation: `my note ${n}`, tags: ['keep'], source, fetchedAt: source === 'manual' ? null : daysAgo(fetched)
  });
  return { db, store, youtube, retention, ref };
}

async function inDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-retention-'));
  try { await fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('references near 30 days are refreshed, and a video YouTube no longer has loses its details', () => inDir(async (dir) => {
  const api = fakeApi({ alive: (v) => v !== id(2) });
  const s = setup(dir, api);
  try {
    const due = s.ref(1, { fetched: REFRESH_AFTER_DAYS + 1 });
    const gone = s.ref(2, { fetched: REFRESH_AFTER_DAYS + 1 });
    const recent = s.ref(3, { fetched: 3 });
    const result = await s.retention.run();
    assert.deepEqual([result.refreshed, result.removed, result.cleared], [1, 1, 0]);
    assert.deepEqual(api.calls, [2], 'one videos.list call for both');

    const fresh = s.store.getReference(due.id);
    assert.equal(fresh.viewCount, 5000);
    assert.equal(fresh.title, `Fresh title ${id(1)}`);
    assert.equal(fresh.fetchedAt, NOW.toISOString());
    assert.equal(fresh.cleared, null);
    assert.equal(fresh.observation, 'my note 1');

    const cleared = s.store.getReference(gone.id);
    assert.equal(cleared.cleared, 'removed');
    assert.deepEqual([cleared.viewCount, cleared.likeCount, cleared.thumbnailUrl, cleared.channelTitle, cleared.publishedAt, cleared.durationSeconds],
      [null, null, null, '', null, null]);
    assert.equal(cleared.title, `YouTube video ${id(2)}`);
    assert.deepEqual([cleared.observation, cleared.tags, cleared.videoId, cleared.url], ['my note 2', ['keep'], id(2), `https://youtu.be/${id(2)}`],
      'the creator\'s note, tags and the link stay');

    assert.equal(s.store.getReference(recent.id).viewCount, 1200, 'a recent fetch is left alone');
  } finally { s.db.close(); }
}));

test('when a refresh cannot happen, YouTube details older than 30 days are cleared; demo and hand-entered ones stay', () => inDir(async (dir) => {
  const api = fakeApi({ fail: 'quota_exceeded' });
  const s = setup(dir, api);
  try {
    const old = s.ref(1, { fetched: RETENTION_DAYS + 2 });
    const due = s.ref(2, { fetched: REFRESH_AFTER_DAYS + 1 });
    const demo = s.ref(3, { source: 'fixture', fetched: 90 });
    const manual = s.ref(4, { source: 'manual' });
    const result = await s.retention.run();
    assert.equal(result.error, 'quota_exceeded');
    assert.equal(result.cleared, 1);

    const expired = s.store.getReference(old.id);
    assert.equal(expired.cleared, 'expired');
    assert.equal(expired.viewCount, null);
    assert.equal(expired.observation, 'my note 1');
    assert.equal(s.store.getReference(due.id).viewCount, 1200, 'still inside 30 days: kept for the next try');
    assert.equal(s.store.getReference(demo.id).viewCount, 1200, 'demo data is not YouTube data');
    assert.equal(s.store.getReference(manual.id).title, 'Old title 4');

    // YouTube's refusal used up the day's budget, so a second pass the same day calls nothing and clears nothing new.
    const again = await s.retention.run();
    assert.deepEqual([again.cleared, again.error, api.calls.length], [0, 'quota_budget', 1]);
    assert.equal(s.store.referencesToRefresh(daysAgo(REFRESH_AFTER_DAYS)).length, 1, 'cleared ones wait for Refresh on the card');
  } finally { s.db.close(); }
}));

test('refreshes go 50 videos to a 1-unit call and stop at the day\'s budget', () => inDir(async (dir) => {
  const api = fakeApi();
  const s = setup(dir, api, { dailyUnits: 2 });
  try {
    for (let n = 1; n <= 120; n++) s.ref(n, { fetched: REFRESH_AFTER_DAYS + 1 + n / 1000 });
    const result = await s.retention.run();
    assert.deepEqual(api.calls, [50, 50]);
    assert.equal(result.refreshed, 100);
    assert.equal(result.error, 'quota_budget');
    assert.equal(s.youtube.status().quota.used, 2);
    assert.equal(s.store.referencesToRefresh(daysAgo(REFRESH_AFTER_DAYS)).length, 20, 'the newest 20 wait for tomorrow');
  } finally { s.db.close(); }
}));

test('cached API responses older than 30 days are deleted; the demo never refreshes', () => inDir(async (dir) => {
  const api = fakeApi();
  api.provider.name = 'fixture';
  const s = setup(dir, api);
  try {
    s.store.cacheSet('youtube-api:video:old', { title: 'x' }, daysAgo(RETENTION_DAYS + 1));
    s.store.cacheSet('youtube-api:video:new', { title: 'y' }, daysAgo(2));
    s.ref(1, { source: 'fixture', fetched: 40 });
    const result = await s.retention.run();
    assert.equal(result.cacheDeleted, 1);
    assert.equal(s.store.cacheGet('youtube-api:video:old'), null);
    assert.ok(s.store.cacheGet('youtube-api:video:new'));
    assert.equal(api.calls.length, 0);
  } finally { s.db.close(); }
}));

test('Refresh on a cleared reference fills it in again, or clears it when the video is gone', async () => {
  let alive = true;
  const srv = await startTestServer({ providers: { youtube: fakeApi({ alive: () => alive }).provider } });
  try {
    const ref = await srv.call('POST', '/api/references', { url: `https://youtu.be/${id(7)}`, observation: 'cold open' });
    assert.equal(ref.status, 201, JSON.stringify(ref.body));
    srv.db.prepare('UPDATE reference_videos SET fetched_at = ?').run(new Date(Date.now() - (RETENTION_DAYS + 1) * 86_400_000).toISOString());
    srv.store.clearStaleReferences(new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString());
    const board = await srv.call('GET', '/api/references');
    const listed = board.body.references.find((r) => r.id === ref.body.id);
    assert.equal(listed.cleared, 'expired');
    assert.deepEqual(listed.patterns, []);
    assert.equal(board.body.summary.count, 0, 'a placeholder title is not counted as a title');
    const [, user] = buildMessages({ project: { title: 't' }, segments: parseTranscript('Hello there.'), angle: ANGLES[0], avoidTitles: [],
      references: [{ title: '', note: 'cold open' }] });
    assert.match(user.content, /^- creator's note "cold open"$/m, 'only the note reaches generation');

    const back = await srv.call('POST', `/api/references/${ref.body.id}/refresh`);
    assert.equal(back.status, 200);
    assert.equal(back.body.cleared, null);
    assert.equal(back.body.viewCount, 5000);
    assert.equal(back.body.title, `Fresh title ${id(7)}`);

    alive = false;
    const gone = await srv.call('POST', `/api/references/${ref.body.id}/refresh`);
    assert.equal(gone.status, 200);
    assert.equal(gone.body.cleared, 'removed');
    assert.equal(gone.body.viewCount, null);
    assert.equal(gone.body.observation, 'cold open');
  } finally { await srv.close(); }
});

// ---- ideas, generated versions and exports ------------------------------------------------------

test('a lasting record keeps a YouTube reference\'s id, link and source, but not its title', () => {
  const api = { id: 'a', url: 'u', source: 'youtube-api', title: 'T', channelTitle: 'C' };
  assert.deepEqual(lineageRef(api, { channel: true }), { id: 'a', url: 'u', source: 'youtube-api' });
  assert.deepEqual(lineageRef({ ...api, source: 'manual' }, { channel: true }), { id: 'a', url: 'u', source: 'manual', title: 'T', channel: 'C' });
  assert.deepEqual(lineageRef({ ...api, source: 'fixture' }), { id: 'a', url: 'u', source: 'fixture', title: 'T' });
});

test('ideas lose their YouTube source details after 29 days; the text, video id and search phrase stay', () => inDir(async (dir) => {
  const s = setup(dir, fakeApi());
  try {
    const outlier = s.store.createIdea(LOCAL_USER_ID, { text: 'My angle on budget mics', source: 'outlier', sourceRef: { videoId: id(1), title: 'Their title', channelTitle: 'Them', score: 4.2 } });
    const question = s.store.createIdea(LOCAL_USER_ID, { text: 'Answer: does a pop filter help?', source: 'question', sourceRef: { question: 'does a pop filter help?', asked: 3, videoId: id(2), title: 'Theirs' } });
    const search = s.store.createIdea(LOCAL_USER_ID, { text: 'budget microphone', source: 'search', sourceRef: { query: 'budget microphone', verdict: 'open' } });
    const recent = s.store.createIdea(LOCAL_USER_ID, { text: 'Fresh one', source: 'outlier', sourceRef: { videoId: id(3), title: 'New', score: 2 } });
    s.db.prepare('UPDATE ideas SET created_at = ? WHERE id != ?').run(daysAgo(IDEA_SOURCE_DAYS + 1), recent.id);
    s.db.prepare('UPDATE ideas SET created_at = ? WHERE id = ?').run(daysAgo(IDEA_SOURCE_DAYS - 1), recent.id);

    const result = await s.retention.run();
    assert.equal(result.ideasCleared, 3);
    assert.deepEqual(s.store.getIdea(outlier.id).sourceRef, { videoId: id(1), cleared: true });
    assert.deepEqual(s.store.getIdea(question.id).sourceRef, { videoId: id(2), cleared: true });
    assert.deepEqual(s.store.getIdea(search.id).sourceRef, { query: 'budget microphone', cleared: true });
    assert.equal(s.store.getIdea(outlier.id).text, 'My angle on budget mics');
    assert.equal(s.store.getIdea(recent.id).sourceRef.title, 'New', 'a recent idea keeps its details');
    assert.equal((await s.retention.run()).ideasCleared, 0, 'nothing to do the second time');
  } finally { s.db.close(); }
}));

test('generated versions and exports name YouTube references through the board, and older copies are cleaned', async () => {
  const srv = await startTestServer({ providers: { youtube: fakeApi().provider } });
  try {
    const ref = (await srv.call('POST', '/api/references', { url: `https://youtu.be/${id(9)}` })).body;
    const manual = (await srv.call('POST', '/api/references', { manual: { title: 'Why Is My Bread Flat?' } })).body;
    const project = (await srv.call('POST', '/api/projects', { title: 'Budget mic audio', transcript: DEMO_TRANSCRIPT })).body.project;
    for (const r of [ref, manual]) await srv.call('PUT', `/api/projects/${project.id}/references/${r.id}`, {});
    const gen = await srv.call('POST', `/api/projects/${project.id}/generate`, {});
    await srv.runner.wait(gen.body.job.id);

    const bundle = (await srv.call('GET', `/api/projects/${project.id}`)).body;
    const snap = (v) => Object.fromEntries(v.references.map((r) => [r.source, r]));
    for (const v of bundle.variants) {
      assert.deepEqual(snap(v)['youtube-api'], { id: ref.id, url: ref.url, source: 'youtube-api' });
      assert.equal(snap(v).manual.title, 'Why Is My Bread Flat?');
    }
    assert.equal(bundle.referenceTitles[ref.id], `Fresh title ${id(9)}`, 'the page names it from the board');

    const v = bundle.variants[0];
    const exp = (await srv.call('POST', `/api/projects/${project.id}/exports`, { variants: [{ id: v.id, version: v.version, image: pngDataUrl() }] })).body;
    const top = exp.references.find((r) => r.source === 'youtube-api');
    assert.ok(!('title' in top) && !('channel' in top) && top.fetchedAt, JSON.stringify(top));
    assert.ok(!('title' in exp.variants[0].references.find((r) => r.source === 'youtube-api')));

    // Records saved before this change held titles: the retention pass removes them, in the database and on disk.
    const legacy = (refs) => refs.map((r) => (r.source === 'youtube-api' ? { ...r, title: 'Old title', channel: 'Them' } : r));
    const row = srv.db.prepare('SELECT variant_id, version, data FROM variant_versions WHERE variant_id = ?').get(v.id);
    srv.db.prepare('UPDATE variant_versions SET data = ? WHERE variant_id = ? AND version = ?')
      .run(JSON.stringify({ ...JSON.parse(row.data), references: legacy(JSON.parse(row.data).references) }), row.variant_id, row.version);
    const old = { ...exp, references: legacy(exp.references), variants: exp.variants.map((x) => ({ ...x, references: legacy(x.references) })) };
    srv.store.replaceExportManifest(exp.exportId, old);
    const file = path.join(srv.dir, 'exports', project.id, exp.exportId, 'manifest.json');
    fs.writeFileSync(file, JSON.stringify(old));

    assert.equal(srv.retention.stripSnapshots(), 2);
    assert.ok(!JSON.stringify(srv.store.getVersion(v.id, row.version)).includes('Old title'));
    assert.ok(!fs.readFileSync(file, 'utf8').includes('Old title'));
    const stored = srv.store.listExports(project.id).find((e) => e.exportId === exp.exportId);
    assert.ok(!JSON.stringify(stored).includes('Old title') && JSON.stringify(stored).includes('Why Is My Bread Flat?'), 'hand-entered titles stay');
    assert.equal(srv.retention.stripSnapshots(), 0);
  } finally { await srv.close(); }
});

// ---- watched channels and followed videos -------------------------------------------------------

test('watched channels\' names are refreshed before 30 days, and blanked (keeping the @handle) when they can\'t be', () => inDir(async (dir) => {
  const ok = setup(dir, fakeApi({ channels: (c) => c !== 'UCgone' }));
  try {
    for (const [channelId, days] of [['UCdue', REFRESH_AFTER_DAYS + 1], ['UCgone', REFRESH_AFTER_DAYS + 1], ['UCrecent', 3]]) {
      ok.store.addWatched(LOCAL_USER_ID, { channelId, handle: `@${channelId.toLowerCase()}`, title: `Old ${channelId}` });
      ok.db.prepare('UPDATE watched_channels SET refreshed_at = ? WHERE channel_id = ?').run(daysAgo(days), channelId);
    }
    const result = await ok.retention.run();
    assert.deepEqual([result.channelsRefreshed, result.channelsGone], [1, 1]);
    const byId = Object.fromEntries(ok.store.listWatched(LOCAL_USER_ID).map((c) => [c.channelId, c]));
    assert.equal(byId.UCdue.title, 'Renamed UCdue');
    assert.equal(byId.UCdue.refreshedAt, NOW.toISOString());
    assert.deepEqual([byId.UCgone.title, byId.UCgone.handle], ['', '@ucgone'], 'the name goes, the handle stays');
    assert.equal(byId.UCrecent.title, 'Old UCrecent');
  } finally { ok.db.close(); }
}));

test('when the refresh is refused, names older than 30 days are blanked and younger ones wait', () => inDir(async (dir) => {
  const s = setup(dir, fakeApi({ fail: 'quota_exceeded' }));
  try {
    for (const [channelId, days] of [['UCold', RETENTION_DAYS + 1], ['UCdue', REFRESH_AFTER_DAYS + 1]]) {
      s.store.addWatched(LOCAL_USER_ID, { channelId, handle: null, title: `Old ${channelId}` });
      s.db.prepare('UPDATE watched_channels SET refreshed_at = ? WHERE channel_id = ?').run(daysAgo(days), channelId);
    }
    const result = await s.retention.run();
    assert.equal(result.channelNamesCleared, 1);
    const byId = Object.fromEntries(s.store.listWatched(LOCAL_USER_ID).map((c) => [c.channelId, c.title]));
    assert.deepEqual(byId, { UCold: '', UCdue: 'Old UCdue' });
  } finally { s.db.close(); }
}));

test('followed videos read with the API key are forgotten 30 days after their last read; demo and Analytics ones stay', () => inDir(async (dir) => {
  const s = setup(dir, fakeApi());
  try {
    const follow = (videoId, days, sampleSource) => {
      s.store.trackVideo(LOCAL_USER_ID, { videoId, channelId: 'UCme', title: `Mine ${videoId}`, publishedAt: daysAgo(days + 1) });
      s.db.prepare('UPDATE tracked_videos SET fetched_at = ? WHERE video_id = ?').run(daysAgo(days), videoId);
      if (sampleSource) s.store.addViewSample(LOCAL_USER_ID, videoId, { at: daysAgo(days), views: 100, source: sampleSource });
    };
    follow('oldpublic', RETENTION_DAYS + 1, null);
    follow('oldsampled', RETENTION_DAYS + 1, 'youtube-api');
    follow('demo', RETENTION_DAYS + 40, 'fixture');
    follow('connected', RETENTION_DAYS + 40, 'youtube-analytics');
    follow('recent', 5, 'youtube-api');
    const result = await s.retention.run();
    assert.equal(result.followedDeleted, 2);
    for (const gone of ['oldpublic', 'oldsampled']) assert.equal(s.store.trackedVideo(LOCAL_USER_ID, gone), null, gone);
    for (const kept of ['demo', 'connected', 'recent']) assert.ok(s.store.trackedVideo(LOCAL_USER_ID, kept), kept);
  } finally { s.db.close(); }
}));

test('opening the radar keeps watched channels\' names current, and blanks one YouTube no longer finds', async () => {
  let exists = true;
  const srv = await startTestServer({ providers: { youtube: fakeApi({ channels: () => exists }).provider } });
  try {
    const added = await srv.call('POST', '/api/radar/channels', { channel: '@someone' });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    const channelId = added.body.watchlist[0].channelId;
    srv.db.prepare("UPDATE watched_channels SET title = 'Old name', refreshed_at = '2020-01-01T00:00:00.000Z'").run();
    const digest = (await srv.call('GET', '/api/radar/digest')).body;
    assert.equal(digest.channels[0].title, `Renamed ${channelId}`);
    assert.equal(srv.store.listWatched(LOCAL_USER_ID)[0].title, `Renamed ${channelId}`);
    assert.notEqual(srv.store.listWatched(LOCAL_USER_ID)[0].refreshedAt, '2020-01-01T00:00:00.000Z');

    exists = false;
    srv.store.cacheSet(`youtube-api:channel:${channelId}:50`, null, '2020-01-01T00:00:00.000Z'); // past the hour's cache
    const gone = (await srv.call('GET', '/api/radar/digest')).body;
    assert.match(gone.channels[0].error, /no longer finds/);
    assert.deepEqual([srv.store.listWatched(LOCAL_USER_ID)[0].title, srv.store.listWatched(LOCAL_USER_ID)[0].handle], ['', '@someone']);
  } finally { await srv.close(); }
});
