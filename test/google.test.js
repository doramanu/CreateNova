import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createGoogleClient, SCOPES } from '../server/providers/google.js';
import { pacificDayEnd } from '../server/analyticsConnection.js';
import { seal, open, parseKey } from '../server/lib/secretBox.js';
import { checkConfig } from '../server/index.js';
import { loadConfig } from '../server/config.js';
import { startTestServer, APP } from './helpers.js';

const KEY = crypto.randomBytes(32).toString('base64');
const REFRESH = 'rt-very-secret-refresh-token';
const DAY = 86_400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/**
 * A pretend Google: the token endpoint (checking the PKCE verifier against the challenge it was shown), revoke,
 * the Data API with a bearer token, and Analytics reports with one row per day.
 */
function fakeGoogle({ scopes = SCOPES, failReport = null } = {}) {
  const g = { challenge: null, revoked: [], removedAtGoogle: false, calls: [] };
  const now = Date.now();
  const uploads = [
    { videoId: 'vidLinked01', title: 'Linked one', publishedAt: new Date(now - 20 * DAY).toISOString() },
    { videoId: 'vidOlder001', title: 'Older one', publishedAt: new Date(now - 30 * DAY).toISOString() },
    { videoId: 'vidOlder002', title: 'Older two', publishedAt: new Date(now - 40 * DAY).toISOString() },
    { videoId: 'vidGone0001', title: 'Deleted since', publishedAt: new Date(now - 50 * DAY).toISOString() },
    { videoId: 'vidFresh001', title: 'Out today', publishedAt: new Date(now - 10 * 3_600_000).toISOString() }
  ];
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  g.fetch = async (input, init = {}) => {
    const url = new URL(input);
    const route = `${url.host}${url.pathname}`;
    g.calls.push(route);
    const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : {};
    const authed = init.headers?.Authorization;
    if (route === 'google.test/token') {
      if (form.grant_type === 'authorization_code') {
        if (form.code !== 'good-code') return json(400, { error: 'invalid_grant' });
        const challenge = crypto.createHash('sha256').update(form.code_verifier).digest('base64url');
        if (challenge !== g.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE mismatch' });
        return json(200, { access_token: 'access-1', refresh_token: REFRESH, scope: scopes.join(' '), expires_in: 3599 });
      }
      if (form.grant_type === 'refresh_token') {
        return g.removedAtGoogle || form.refresh_token !== REFRESH ? json(400, { error: 'invalid_grant' }) : json(200, { access_token: 'access-2', expires_in: 3599 });
      }
    }
    if (route === 'google.test/revoke') { g.revoked.push(form.token); return json(200, {}); }
    if (!/^Bearer access-\d$/.test(authed || '')) return json(401, { error: { message: 'no token' } });
    if (route === 'google.test/data/channels') return json(200, { items: [{ id: 'UCmine', snippet: { title: 'My Channel' }, contentDetails: { relatedPlaylists: { uploads: 'UUmine' } } }] });
    if (route === 'google.test/data/playlistItems') {
      return json(200, { items: uploads.map((v) => ({ snippet: { title: v.title, publishedAt: v.publishedAt }, contentDetails: { videoId: v.videoId, videoPublishedAt: v.publishedAt } })) });
    }
    if (route === 'google.test/data/videos') return json(200, { items: url.searchParams.get('id').split(',').filter((id) => id !== 'vidGone0001').map((id) => ({ id })) });
    if (route === 'google.test/analytics/reports') {
      assert.equal(url.searchParams.get('ids'), 'channel==MINE');
      assert.equal(url.searchParams.get('dimensions'), 'day');
      const video = url.searchParams.get('filters').replace('video==', '');
      if (video === failReport) return json(500, { error: { message: 'Backend Error' } });
      const start = Date.parse(url.searchParams.get('startDate')), end = Date.parse(url.searchParams.get('endDate'));
      const rows = [];
      for (let t = start, i = 0; t <= end && i < 60; t += DAY, i++) rows.push([isoDay(t), video === 'vidLinked01' ? 100 : 50 + i * 10, 300, 180 + i, 41.5]);
      return json(200, { columnHeaders: ['day', 'views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage'].map((name) => ({ name })), rows });
    }
    return json(404, { error: { message: `no route ${route}` } });
  };
  g.client = createGoogleClient({ clientId: 'client-1', clientSecret: 'secret-1', redirectUri: 'http://127.0.0.1/api/google/callback', fetchImpl: g.fetch,
    urls: { auth: 'https://google.test/auth', token: 'https://google.test/token', revoke: 'https://google.test/revoke', data: 'https://google.test/data', analytics: 'https://google.test/analytics' } });
  return g;
}

const env = { AUTH: 'on', SIGNUP: 'open', PRIVACY_CONTACT: 'privacy@example.test', GOOGLE_CLIENT_ID: 'client-1', GOOGLE_CLIENT_SECRET: 'secret-1', GOOGLE_TOKEN_KEY: KEY };

async function signUp(srv, email) {
  const c = srv.client();
  await c.call('POST', '/api/auth/signup', { agree: true, email, password: 'correct horse battery' });
  return c;
}

/** Starts the consent flow and comes back from Google with `code`; returns the redirect's status and target. */
async function connect(srv, g, c, { code = 'good-code', as = c } = {}) {
  const url = new URL((await c.call('POST', '/api/google/connect')).body.url);
  g.challenge = url.searchParams.get('code_challenge');
  const back = await fetch(`${srv.base}/api/google/callback?code=${code}&state=${encodeURIComponent(url.searchParams.get('state'))}`,
    { redirect: 'manual', headers: as.cookie ? { Cookie: as.cookie } : {} });
  return { url, status: back.status, location: back.headers.get('location') };
}

test('secret box: sealed values open only with the same key, and keys are 32 bytes', () => {
  const key = parseKey(KEY);
  const box = seal(key, REFRESH);
  assert.ok(!box.includes(REFRESH));
  assert.notEqual(seal(key, REFRESH), box, 'a fresh IV every time');
  assert.equal(open(key, box), REFRESH);
  assert.throws(() => open(crypto.randomBytes(32), box));
  // Flip one byte of the ciphertext itself (not a base64 character, whose low bits may be padding).
  const parts = box.split('.');
  const ct = Buffer.from(parts[3], 'base64url');
  ct[0] ^= 1;
  assert.throws(() => open(key, [...parts.slice(0, 3), ct.toString('base64url')].join('.')), 'a changed ciphertext fails authentication');
  assert.equal(parseKey('too short'), null);
  assert.equal(parseKey(crypto.randomBytes(32).toString('hex')).length, 32);
});

test('Analytics days end at Pacific midnight, summer and winter', () => {
  assert.equal(pacificDayEnd('2026-07-01'), '2026-07-02T07:00:00.000Z');
  assert.equal(pacificDayEnd('2026-12-01'), '2026-12-02T08:00:00.000Z');
});

test('a Google client without a secret or token key is refused at startup', () => {
  const problems = checkConfig(loadConfig({ GOOGLE_CLIENT_ID: 'x', GOOGLE_TOKEN_KEY: 'short' }));
  assert.ok(problems.some((p) => p.includes('GOOGLE_CLIENT_SECRET')));
  assert.ok(problems.some((p) => p.includes('GOOGLE_TOKEN_KEY')));
  assert.match(checkConfig(loadConfig({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', GOOGLE_TOKEN_KEY: KEY })).join(), /PRIVACY_CONTACT/);
  assert.deepEqual(checkConfig(loadConfig({ GOOGLE_CLIENT_ID: 'x', GOOGLE_CLIENT_SECRET: 'y', GOOGLE_TOKEN_KEY: KEY, PRIVACY_CONTACT: 'https://example.test/privacy' })), []);
});

test('without a Google client the connection says it is not set up', async () => {
  const srv = await startTestServer();
  try {
    assert.equal((await srv.call('GET', '/api/google/status')).body.configured, false);
    assert.equal((await srv.call('POST', '/api/google/connect')).status, 409);
  } finally {
    await srv.close();
  }
});

test('connecting: PKCE and a one-use state tied to the account, read-only scopes, the token sealed, then a sync', async () => {
  const g = fakeGoogle();
  const srv = await startTestServer({ env, google: g.client });
  try {
    const a = await signUp(srv, 'creator@example.test');
    const p = (await a.call('POST', '/api/projects', { title: 'Linked' })).body.project;
    await a.call('PUT', `/api/projects/${p.id}/published-video`, { video: 'vidLinked01' });

    const done = await connect(srv, g, a);
    assert.deepEqual(done.url.searchParams.get('scope').split(' '), SCOPES);
    assert.equal(done.url.searchParams.get('access_type'), 'offline');
    assert.equal(done.url.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(done.status, 303);
    assert.equal(done.location, '/#/insights');
    const status = (await a.call('GET', '/api/google/status')).body;
    assert.equal(status.connected, true);
    assert.equal(status.channelTitle, 'My Channel');
    assert.match(status.note.text, /^Connected to My Channel\. Read the first week of 3 uploads and updated 1 project\.$/);
    assert.equal((await a.call('GET', '/api/google/status')).body.note, null, 'the note shows once');

    // The refresh token is never stored or sent in plain text.
    assert.ok(!JSON.stringify(status).includes(REFRESH));
    srv.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    assert.ok(!fs.readFileSync(path.join(srv.dir, 'createnova.db')).includes(REFRESH), 'not in the database file');

    // The linked project gets a snapshot; earlier uploads get their first week, day by day.
    const stats = (await a.call('GET', `/api/projects/${p.id}`)).body.stats;
    const snap = stats.find((s) => s.source === 'youtube-analytics');
    assert.equal(snap.period, 'Since publish (YouTube Analytics)');
    assert.ok(snap.views >= 2000 && snap.views % 100 === 0, `views ${snap.views}`);
    assert.equal(snap.impressions, null, 'the Analytics API has no impressions');
    const me = (await a.call('GET', '/api/auth/me')).body.user;
    const older = srv.store.viewSamples(me.id, 'vidOlder001');
    assert.equal(older.length, 7);
    assert.deepEqual(older.map((s) => s.views), [50, 110, 180, 260, 350, 450, 560], 'running totals at the end of each day');
    assert.equal(srv.store.viewSamples(me.id, 'vidGone0001').length, 0, 'a deleted video gets nothing');
    assert.equal(srv.store.viewSamples(me.id, 'vidFresh001').length, 0, 'a video in its first three days is left to the hourly public reads');
  } finally {
    await srv.close();
  }
});

test('a state is single-use and belongs to the account that started it; missing scopes are refused and revoked', async () => {
  const g = fakeGoogle();
  const srv = await startTestServer({ env, google: g.client });
  try {
    const a = await signUp(srv, 'a@example.test');
    const b = await signUp(srv, 'b@example.test');
    await connect(srv, g, a, { as: b });
    const bs = (await b.call('GET', '/api/google/status')).body;
    assert.equal(bs.connected, false);
    assert.match(bs.note.text, /expired or was started somewhere else/);
    assert.equal((await a.call('GET', '/api/google/status')).body.connected, false, 'nobody got connected');

    const bad = await connect(srv, g, a, { code: 'wrong-code' });
    assert.equal(bad.status, 303);
    assert.equal((await a.call('GET', '/api/google/status')).body.connected, false);

    const g2 = fakeGoogle({ scopes: [SCOPES[1]] });
    const srv2 = await startTestServer({ env, google: g2.client });
    try {
      const c = await signUp(srv2, 'c@example.test');
      await connect(srv2, g2, c);
      const s = (await c.call('GET', '/api/google/status')).body;
      assert.equal(s.connected, false);
      assert.match(s.note.text, /Both read-only permissions are needed/);
      assert.deepEqual(g2.revoked, [REFRESH], 'a partial grant is handed back');
    } finally {
      await srv2.close();
    }
  } finally {
    await srv.close();
  }
});

test('one video\'s report failing skips that video only, and the sync says so', async () => {
  const g = fakeGoogle({ failReport: 'vidOlder001' });
  const srv = await startTestServer({ env, google: g.client });
  try {
    const a = await signUp(srv, 'creator@example.test');
    const me = (await a.call('GET', '/api/auth/me')).body.user;
    const p = (await a.call('POST', '/api/projects', { title: 'Linked' })).body.project;
    await a.call('PUT', `/api/projects/${p.id}/published-video`, { video: 'vidLinked01' });
    await connect(srv, g, a);
    const sync = (await a.call('POST', '/api/google/sync')).body;
    assert.equal(sync.projects, 1, 'the linked project is still read');
    assert.equal(sync.uploads, 2, 'and the other uploads');
    assert.equal(sync.failed, 1);
    assert.equal(srv.store.viewSamples(me.id, 'vidOlder001').length, 0);
    assert.equal(srv.store.viewSamples(me.id, 'vidOlder002').length, 7);
    assert.match((await a.call('GET', '/api/google/status')).body.lastError, /^One video couldn't be read: /);
  } finally {
    await srv.close();
  }
});

test('disconnecting revokes at Google and deletes what came from it; access removed at Google is noticed and cleaned up', async () => {
  const g = fakeGoogle();
  const srv = await startTestServer({ env, google: g.client });
  try {
    const a = await signUp(srv, 'creator@example.test');
    const me = (await a.call('GET', '/api/auth/me')).body.user;
    const p = (await a.call('POST', '/api/projects', { title: 'Linked' })).body.project;
    await a.call('PUT', `/api/projects/${p.id}/published-video`, { video: 'vidLinked01' });
    await a.call('POST', `/api/projects/${p.id}/stats`, { views: '1234', period: 'Typed in', capturedOn: '2026-01-01' });
    await connect(srv, g, a);
    const sync = (await a.call('POST', '/api/google/sync')).body;
    assert.equal(sync.projects, 1);

    const off = (await a.call('POST', '/api/google/disconnect')).body;
    assert.deepEqual(g.revoked, [REFRESH]);
    assert.ok(off.deleted.stats >= 1 && off.deleted.samples >= 14);
    assert.equal(off.status.connected, false);
    const left = (await a.call('GET', `/api/projects/${p.id}`)).body.stats;
    assert.deepEqual(left.map((s) => s.source), ['manual'], 'typed-in snapshots stay');
    assert.equal(srv.store.viewSamples(me.id, 'vidOlder001').length, 0);

    await connect(srv, g, a);
    g.removedAtGoogle = true;
    const res = await a.call('POST', '/api/google/sync');
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'google_revoked');
    const s = (await a.call('GET', '/api/google/status')).body;
    assert.equal(s.revoked, true);
    assert.match(s.lastError, /numbers that came from it were deleted/);
    assert.equal(srv.store.viewSamples(me.id, 'vidOlder001').length, 0);
    assert.equal(srv.db.prepare('SELECT token FROM google_connections').get().token, null, 'the dead token is gone too');
  } finally {
    await srv.close();
  }
});

test('disconnecting while a sync is reading leaves nothing behind', async () => {
  const g = fakeGoogle();
  const srv = await startTestServer({ env, google: g.client });
  try {
    const a = await signUp(srv, 'creator@example.test');
    const me = (await a.call('GET', '/api/auth/me')).body.user;
    const p = (await a.call('POST', '/api/projects', { title: 'Linked' })).body.project;
    await a.call('PUT', `/api/projects/${p.id}/published-video`, { video: 'vidLinked01' });
    await connect(srv, g, a);
    await a.call('POST', '/api/google/disconnect');
    await connect(srv, g, a);

    // Hold the first Analytics report until the disconnect has gone through.
    let release;
    const held = new Promise((r) => { release = r; });
    let reached;
    const waiting = new Promise((r) => { reached = r; });
    const original = g.client.dailyNumbers.bind(g.client);
    let first = true;
    g.client.dailyNumbers = async (...args) => {
      if (first) { first = false; reached(); await held; }
      return original(...args);
    };
    const sync = a.call('POST', '/api/google/sync');
    await waiting;
    assert.equal((await a.call('POST', '/api/google/disconnect')).status, 200);
    release();
    await sync;
    // The project's own linked video stays followed: that comes from public data, not from the connection.
    for (const table of ['view_samples', 'tracked_videos', 'google_connections']) {
      assert.equal(srv.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE owner_id = ? AND (${table === 'google_connections' ? '1' : "video_id != 'vidLinked01'"})`).get(me.id).n, 0, table);
    }
    assert.equal(srv.db.prepare("SELECT COUNT(*) AS n FROM video_stats WHERE source = 'youtube-analytics'").get().n, 0, 'no Analytics snapshot');
  } finally {
    await srv.close();
  }
});

test('a revoke Google refuses is reported', async () => {
  const g = fakeGoogle();
  const srv = await startTestServer({ env, google: g.client });
  try {
    const a = await signUp(srv, 'creator@example.test');
    await connect(srv, g, a);
    g.client.revoke = async () => { throw Object.assign(new Error('Google is unavailable'), { code: 'google_unavailable' }); };
    const off = (await a.call('POST', '/api/google/disconnect')).body;
    assert.equal(off.revoked, false);
    assert.equal(off.status.connected, false, 'the numbers and token are still deleted here');
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM google_connections').get().n, 0);
  } finally {
    await srv.close();
  }
});

test('the connection goes with the account', async () => {
  const g = fakeGoogle();
  const srv = await startTestServer({ env, google: g.client });
  try {
    const a = await signUp(srv, 'creator@example.test');
    await connect(srv, g, a);
    assert.equal((await a.call('DELETE', '/api/auth/account', { password: 'correct horse battery' })).status, 204);
    assert.deepEqual(g.revoked, [REFRESH], 'the access is revoked at Google, not only forgotten');
    for (const table of ['google_connections', 'oauth_states', 'view_samples', 'tracked_videos']) {
      assert.equal(srv.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, 0, table);
    }
  } finally {
    await srv.close();
  }
});

test('the callback and sync need the app: a stray POST without the header is refused', async () => {
  const srv = await startTestServer({ env });
  try {
    const res = await fetch(`${srv.base}/api/google/connect`, { method: 'POST' });
    assert.equal(res.status, 403);
    assert.ok(APP['X-CreateNova']);
  } finally {
    await srv.close();
  }
});
