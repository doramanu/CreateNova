// Shared-server limits and failure reporting: each account's share of the YouTube budget, reads only from the app,
// "not found" told apart from "broken", per-account caps, metrics kept to their account, rate-limit keys, and
// backups that survive a file vanishing mid-copy.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, LOCAL_USER_ID } from '../server/db.js';
import { Store } from '../server/store.js';
import { YouTubeService } from '../server/youtube.js';
import { createYouTubeDataProvider } from '../server/providers/youtube.js';
import { createOpenAITextProvider } from '../server/providers/openaiText.js';
import { createGoogleClient } from '../server/providers/google.js';
import { ipKey } from '../server/auth.js';
import { MAX_PROJECTS_PER_ACCOUNT } from '../server/access.js';
import { MAX_EXPORTS_PER_PROJECT } from '../server/app.js';
import { backup } from '../server/backup.js';
import { loadConfig } from '../server/config.js';
import { parseTranscript } from '../shared/transcript.js';
import { ANGLES } from '../shared/angles.js';
import { startTestServer, silentLog, DEMO_TRANSCRIPT } from './helpers.js';

const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-limits-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};
/** A store on a temp database, closed and removed when the test ends (closed first: Windows won't delete an open file). */
function tempStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-limits-'));
  const db = openDb(path.join(dir, 'a.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return new Store(db);
}
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
const reasonError = (status, reason) => json(status, { error: { message: 'x', errors: [{ reason }] } });

/** A pretend YouTube that knows any 11-character id, counting what it was asked. */
function countingProvider() {
  const p = {
    name: 'youtube-api', calls: 0,
    async videos(ids) {
      p.calls++;
      return ids.filter((id) => !id.startsWith('gone')).map((videoId) => ({ videoId, title: `T ${videoId}`, channelId: 'UCx', publishedAt: '2030-01-01T00:00:00Z', viewCount: 10 }));
    },
    async channelUploads(ref) { p.calls++; return { channel: { channelId: ref.channelId || 'UCx', title: 'C', handle: ref.handle || null }, videos: [] }; },
    async comments(videoId) {
      p.calls++;
      if (videoId.startsWith('gone')) throw Object.assign(new Error('YouTube has no public video or channel with that id.'), { code: 'not_found' });
      return [{ text: `How do I start with ${videoId}?`, likeCount: 1 }];
    },
    async search() { p.calls++; return []; }
  };
  return p;
}

// ---- the YouTube budget, shared fairly ----

test('with accounts on, each account spends only its share of the day\'s YouTube budget', async (t) => {
  const store = tempStore(t);
  const a = store.createUser({ email: 'a@example.test', passwordHash: 'x', name: '' }).id;
  const b = store.createUser({ email: 'b@example.test', passwordHash: 'x', name: '' }).id;
  const provider = countingProvider();
  const yt = new YouTubeService({ provider, store, dailyUnits: 400, accountUnits: 204, log: silentLog, now: () => new Date('2030-01-01T12:00:00Z') });

  await yt.search('budget mic', { owner: a });
  await yt.search('pivot tables', { owner: a });
  assert.deepEqual({ used: yt.status(a).quota.used, limit: yt.status(a).quota.limit, remaining: yt.status(a).quota.remaining }, { used: 204, limit: 204, remaining: 0 });
  await assert.rejects(yt.search('sourdough', { owner: a }), { status: 429, code: 'quota_account' });
  await assert.rejects(yt.video('abcdefghijk', { owner: a }), { status: 429, code: 'quota_account' }, 'even one unit is over the share');
  // A cached answer costs nothing, so it is still served.
  assert.equal((await yt.search('budget mic', { owner: a })).cached, true);

  // The other account still has its own share, and the server budget counts both.
  await yt.search('sourdough', { owner: b });
  assert.equal(yt.status(b).quota.used, 102);
  assert.equal(yt.status().quota.used, 306, 'the whole day, as the server sees it');
  assert.equal(yt.status(b).quota.remaining, 94, 'never more than the server has left');

  // Background work (the daily refresh) draws on the shared budget only.
  await yt.video('backgroundd');
  assert.equal(yt.status(a).quota.used, 204);
  assert.equal(yt.status().quota.used, 307);
});

test('accounts get a quarter of the budget by default; without accounts there is no share', () => {
  assert.equal(loadConfig({ AUTH: 'on' }).youtube.accountUnits, 500);
  assert.equal(loadConfig({ AUTH: 'on', YOUTUBE_DAILY_UNITS: '8000' }).youtube.accountUnits, 2000);
  assert.equal(loadConfig({ AUTH: 'on', YOUTUBE_ACCOUNT_UNITS: '0' }).youtube.accountUnits, 0, '0 turns the share off');
  assert.equal(loadConfig({}).youtube.accountUnits, 0);
});

test('the routes charge the signed-in account, and /youtube/status shows its share', async (t) => {
  const provider = countingProvider();
  const srv = await startTestServer({ providers: { youtube: provider }, env: { AUTH: 'on', SIGNUP: 'open', YOUTUBE_DAILY_UNITS: '1000', YOUTUBE_ACCOUNT_UNITS: '110' } });
  t.after(() => srv.close());
  const c = srv.client();
  await c.call('POST', '/api/auth/signup', { agree: true, email: 'a@example.test', password: 'correct horse battery' });
  assert.equal((await c.call('GET', '/api/search-demand?q=budget%20mic')).status, 200);
  assert.equal((await c.call('GET', '/api/youtube/channel?q=@someone')).status, 200);
  const status = (await c.call('GET', '/api/youtube/status')).body.quota;
  assert.equal(status.used, 105);
  assert.equal(status.limit, 110);
  assert.equal(status.server.limit, 1000);
  const refused = await c.call('GET', '/api/search-demand?q=pivot%20tables');
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error.code, 'quota_account');
});

// ---- reads only from the app ----

test('a GET that spends quota must come from the app, not a link or image on another site', async (t) => {
  const provider = countingProvider();
  const srv = await startTestServer({ providers: { youtube: provider } });
  t.after(() => srv.close());
  const url = `${srv.base}/api/search-demand?q=budget%20mic`;
  // What an <img src> or a link on another website sends: no app header, and the browser marks it cross-site.
  const crossSite = await fetch(url, { headers: { 'Sec-Fetch-Site': 'cross-site' } });
  assert.equal(crossSite.status, 403);
  assert.equal((await fetch(url)).status, 403, 'no header and no Sec-Fetch-Site (an old browser, a script) is refused too');
  assert.equal(provider.calls, 0, 'nothing reached YouTube');
  // The app itself: its header, or the browser vouching for same-origin.
  assert.equal((await srv.call('GET', '/api/search-demand?q=budget%20mic')).status, 200);
  assert.equal((await fetch(url, { headers: { 'Sec-Fetch-Site': 'same-origin' } })).status, 200);
  // What the browser opens by itself still works: health, export downloads, Google's redirect back.
  assert.equal((await fetch(`${srv.base}/api/health`)).status, 200);
  assert.notEqual((await fetch(`${srv.base}/api/google/callback`, { redirect: 'manual' })).status, 403);
});

// ---- "not found" is not "broken" ----

test('YouTube\'s 404s read as not found, an empty channel as no uploads, and only commentsDisabled as no comments', async () => {
  const route = (url) => new URL(url).pathname.split('/').pop();
  const fetchImpl = async (url) => {
    const u = new URL(url);
    switch (route(url)) {
      case 'commentThreads':
        if (u.searchParams.get('videoId') === 'deletedvid1') return reasonError(404, 'videoNotFound');
        if (u.searchParams.get('videoId') === 'offoffoffof') return reasonError(403, 'commentsDisabled');
        return reasonError(403, 'forbidden');
      case 'channels': return json(200, { items: [{ id: 'UCnew', snippet: { title: 'New' }, contentDetails: { relatedPlaylists: { uploads: 'UUnew' } } }] });
      case 'playlistItems': return reasonError(404, 'playlistNotFound');
      default: return json(500, {});
    }
  };
  const p = createYouTubeDataProvider({ apiKey: 'k', fetchImpl });
  await assert.rejects(p.comments('deletedvid1'), { code: 'not_found', reason: 'videoNotFound' });
  assert.deepEqual(await p.comments('offoffoffof'), []);
  await assert.rejects(p.comments('anyotherone'), { code: 'forbidden' }, 'a refused key is not "no comments"');
  const empty = await p.channelUploads({ channelId: 'UCnew' });
  assert.deepEqual(empty, { channel: { channelId: 'UCnew', title: 'New', handle: null }, videos: [] });
});

test('"not found" is remembered for five minutes, not six hours, and a deleted video is a 404', async (t) => {
  const store = tempStore(t);
  let clock = new Date('2030-01-01T12:00:00Z');
  const provider = countingProvider();
  const yt = new YouTubeService({ provider, store, dailyUnits: 100, log: silentLog, now: () => clock });
  assert.equal(await yt.video('gonePrivate'), null);
  assert.equal(await yt.video('gonePrivate'), null);
  assert.equal(provider.calls, 1, 'asked again within minutes: the cache answers');
  clock = new Date(clock.getTime() + 6 * 60_000);
  await yt.video('gonePrivate');
  assert.equal(provider.calls, 2, 'a premiere that went public is seen minutes later');
  await assert.rejects(yt.comments('goneDeleted'), { status: 404, code: 'youtube_not_found' });
});

test('one deleted video doesn\'t fail the questions under the others', async (t) => {
  const provider = countingProvider();
  const srv = await startTestServer({ providers: { youtube: provider } });
  t.after(() => srv.close());
  for (const [title, video] of [['Kept', 'keptvideo01'], ['Deleted', 'gonevideo01']]) {
    const p = (await srv.call('POST', '/api/projects', { title })).body.project;
    await srv.call('PUT', `/api/projects/${p.id}/published-video`, { video });
  }
  const res = await srv.call('GET', '/api/radar/my-questions');
  assert.equal(res.status, 200);
  const byTitle = Object.fromEntries(res.body.videos.map((v) => [v.projectTitle, v]));
  assert.equal(byTitle.Kept.comments, 1);
  assert.match(byTitle.Deleted.error, /no public video/);
  assert.equal(res.body.read, 1, 'the kept video\'s comments were still read');
});

// ---- Analytics sync ----

test('the Analytics existence check reads every id, 50 to a call', async () => {
  const asked = [];
  const fetchImpl = async (url) => {
    const ids = new URL(url).searchParams.get('id').split(',');
    asked.push(ids.length);
    return json(200, { items: ids.filter((id) => id !== 'v100').map((id) => ({ id })) });
  };
  const g = createGoogleClient({ clientId: 'c', clientSecret: 's', redirectUri: 'http://127.0.0.1/cb', fetchImpl,
    urls: { auth: 'https://g.test/auth', token: 'https://g.test/token', revoke: 'https://g.test/revoke', data: 'https://g.test/data', analytics: 'https://g.test/analytics' } });
  const ids = Array.from({ length: 120 }, (_, i) => `v${i}`);
  const found = await g.existing('token', ids);
  assert.deepEqual(asked, [50, 50, 20]);
  assert.equal(found.size, 119);
  assert.ok(found.has('v119') && !found.has('v100'));
});

// ---- the text provider says what went wrong ----

test('OpenAI errors carry the provider\'s message (without the key), and refusals and cut-offs are named', async () => {
  const segments = parseTranscript(DEMO_TRANSCRIPT);
  const input = { project: { title: 'T' }, segments, angle: ANGLES[0], avoidTitles: [] };
  const mk = (res) => createOpenAITextProvider({ apiKey: 'k', model: 'm', baseUrl: 'https://x.test', fetchImpl: async () => res });
  await assert.rejects(mk(json(401, { error: { message: 'Incorrect API key provided: sk-proj-abc***xyz.' } })).generate(input),
    (e) => e.message === 'Text provider returned HTTP 401: Incorrect API key provided: [key].' && e.retryable === false);
  await assert.rejects(mk(json(429, { error: { code: 'insufficient_quota', message: 'You exceeded your current quota.' } })).generate(input),
    (e) => /exceeded your current quota/.test(e.message) && e.retryable === false, 'no credit left: waiting won\'t help');
  await assert.rejects(mk(json(429, { error: { code: 'rate_limit_exceeded', message: 'Slow down.' } })).generate(input), (e) => e.retryable === true);
  await assert.rejects(mk(json(200, { choices: [{ finish_reason: 'stop', message: { content: null, refusal: 'I can\'t help with that.' } }] })).generate(input),
    { code: 'refused', retryable: false });
  await assert.rejects(mk(json(200, { choices: [{ finish_reason: 'length', message: { content: '{"title": "Half' } }] })).generate(input),
    { code: 'truncated', retryable: true });
});

// ---- caps and metrics ----

test('an account can hold a bounded number of projects and a project a bounded number of exports', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());
  const insert = srv.db.prepare('INSERT INTO projects (id, owner_id, title, topic, audience, goal, transcript, created_at, updated_at) VALUES (?, ?, ?, \'\', \'\', \'\', \'\', ?, ?)');
  const at = new Date().toISOString();
  for (let i = 0; i < MAX_PROJECTS_PER_ACCOUNT - 1; i++) insert.run(crypto.randomUUID(), LOCAL_USER_ID, `P${i}`, at, at);
  const last = await srv.call('POST', '/api/projects', { title: 'The last one' });
  assert.equal(last.status, 201);
  for (const [method, url] of [['POST', '/api/projects'], ['POST', '/api/demo']]) {
    const res = await srv.call(method, url, method === 'POST' && url === '/api/projects' ? { title: 'One too many' } : undefined);
    assert.equal(res.status, 409, url);
    assert.match(res.body.error.message, /500 projects/);
  }

  const project = last.body.project;
  // The count is checked before anything else is read, so the options needn't be real.
  const body = { variants: [{ id: 'any', version: 1, image: 'data:' }] };
  const addExport = srv.db.prepare('INSERT INTO exports (id, project_id, created_at, manifest) VALUES (?, ?, ?, \'{}\')');
  for (let i = 0; i < MAX_EXPORTS_PER_PROJECT; i++) addExport.run(crypto.randomUUID(), project.id, at);
  const refused = await srv.call('POST', `/api/projects/${project.id}/exports`, body);
  assert.equal(refused.status, 409);
  assert.match(refused.body.error.message, /100 exports/);
});

test('/api/metrics counts only the signed-in account\'s jobs and exports, and times only finished jobs', async (t) => {
  const srv = await startTestServer({ env: { AUTH: 'on', SIGNUP: 'open' } });
  t.after(() => srv.close());
  const signUp = async (email) => {
    const c = srv.client();
    await c.call('POST', '/api/auth/signup', { agree: true, email, password: 'correct horse battery' });
    return c;
  };
  const a = await signUp('a@example.test');
  const b = await signUp('b@example.test');
  const p = (await a.call('POST', '/api/projects', { title: 'A', transcript: DEMO_TRANSCRIPT })).body.project;
  assert.equal((await a.call('POST', `/api/projects/${p.id}/generate`, {})).status, 202);
  await Promise.all([...srv.runner.running.values()]);
  const mine = (await a.call('GET', '/api/metrics')).body;
  assert.equal(mine.jobs.total, 1);
  assert.equal((await b.call('GET', '/api/metrics')).body.jobs.total, 0, 'b sees nothing of a\'s work');

  // A cancelled job's time says nothing about how long generating takes.
  srv.db.prepare(`INSERT INTO jobs (id, project_id, status, slots, results, provider, created_at, updated_at)
    VALUES (?, ?, 'cancelled', '[]', '{}', 'fixture', ?, ?)`).run(crypto.randomUUID(), p.id, '2030-01-01T00:00:00Z', '2030-01-01T01:00:00Z');
  const after = (await a.call('GET', '/api/metrics')).body;
  assert.equal(after.jobs.total, 2);
  assert.equal(after.jobs.byStatus.cancelled, 1);
  assert.equal(after.jobs.p95Ms, mine.jobs.p95Ms, 'the hour-long cancelled job is not in the latency');
});

// ---- rate-limit keys ----

test('rate limits key IPv6 on its /64, so changing the last bits doesn\'t buy more tries', () => {
  assert.equal(ipKey('2001:db8:abcd:12:1::5'), ipKey('2001:db8:abcd:12:ffff:ffff:ffff:9'));
  assert.notEqual(ipKey('2001:db8:abcd:12::1'), ipKey('2001:db8:abcd:13::1'));
  assert.equal(ipKey('2001:0db8:0000:0012:0:0:0:1'), '2001:db8:0:12::/64');
  assert.equal(ipKey('::ffff:10.0.0.1'), '10.0.0.1', 'an IPv4 address written as IPv6 is the IPv4 address');
  assert.equal(ipKey('10.0.0.1'), '10.0.0.1');
  assert.equal(ipKey('fe80::1%eth0'), 'fe80:0:0:0::/64');
});

// ---- backups ----

test('a file deleted while a backup copies is left out, not a failed backup', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());
  const out = tempDir(t);
  const assets = path.join(srv.dir, 'assets');
  fs.mkdirSync(assets, { recursive: true });
  fs.writeFileSync(path.join(assets, 'keep.png'), 'a');
  fs.writeFileSync(path.join(assets, 'vanish.png'), 'b');
  // The app deletes this one between the backup listing the folder and copying it.
  const copy = fs.copyFileSync;
  fs.copyFileSync = (from, to, ...rest) => {
    if (path.basename(from) === 'vanish.png') fs.rmSync(from);
    return copy(from, to, ...rest);
  };
  t.after(() => { fs.copyFileSync = copy; });
  const result = backup({ dataDir: srv.dir, outRoot: out });
  fs.copyFileSync = copy;
  const paths = result.manifest.files.list.map((f) => f.path);
  assert.ok(paths.includes('assets/keep.png'));
  assert.ok(!paths.includes('assets/vanish.png'));
});
