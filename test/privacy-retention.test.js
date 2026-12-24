// What CreateNova keeps and deletes: YouTube text never lands in a field that lasts, generated images go with
// their project, local-mode data moves to the first account, and the daily pass keeps going when one step fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Retention, IDEA_SOURCE_DAYS, RETENTION_DAYS } from '../server/retention.js';
import { YouTubeService } from '../server/youtube.js';
import { openDb, LOCAL_USER_ID } from '../server/db.js';
import { Store } from '../server/store.js';
import { createPollinationsImageProvider } from '../server/providers/images.js';
import { backup } from '../server/backup.js';
import { startTestServer, silentLog, makePng, pngDataUrl, DEMO_TRANSCRIPT } from './helpers.js';

const DAY = 86_400_000;
const daysAgo = (d, now = Date.now()) => new Date(now - d * DAY).toISOString();

/** The Data API, as far as saving a reference needs it. */
const apiProvider = {
  name: 'youtube-api',
  async videos(ids) {
    return ids.map((videoId) => ({ videoId, url: `https://www.youtube.com/watch?v=${videoId}`, title: `Their Title ${videoId}`, channelId: 'UCsomeone',
      channelTitle: 'Someone', publishedAt: '2030-05-01T00:00:00Z', durationSeconds: 600, viewCount: 5000, likeCount: 300, thumbnailUrl: 'https://i.ytimg.com/x.jpg' }));
  },
  async channelUploads() { return null; }
};

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cn-privacy-'));

function setup(dir, { now = new Date() } = {}) {
  const db = openDb(path.join(dir, 'createnova.db'));
  const store = new Store(db);
  const youtube = new YouTubeService({ provider: apiProvider, store, dailyUnits: 100, log: silentLog, now: () => now });
  const retention = new Retention({ store, youtube, log: silentLog, dataDir: dir, now: () => now });
  return { db, store, retention };
}

// ---- YouTube text never becomes a project's title or goal ----

test('a brief from a YouTube reference is not titled with the video\'s title', async () => {
  const srv = await startTestServer({ providers: { youtube: apiProvider } });
  try {
    const ref = (await srv.call('POST', '/api/references', { url: 'https://youtu.be/vidAAAAAAA1', observation: 'Opens on the result' })).body;
    assert.equal(ref.source, 'youtube-api');
    const created = (await srv.call('POST', `/api/references/${ref.id}/brief`, {})).body;
    assert.ok(!created.project.title.includes('Their Title'), created.project.title);
    assert.equal(created.project.title, 'Idea from a saved video');
    assert.equal(created.references[0].note, 'Opens on the result', 'the creator\'s note still links it');
    // A reference typed in by hand is the creator's own words.
    const manual = (await srv.call('POST', '/api/references', { manual: { title: 'Why Is My Bread Flat?' } })).body;
    assert.equal((await srv.call('POST', `/api/references/${manual.id}/brief`, {})).body.project.title, 'Idea from: Why Is My Bread Flat?');
  } finally { await srv.close(); }
});

test('a brief from an idea that is still YouTube\'s wording gets a neutral title and no quoted comment', async () => {
  const srv = await startTestServer();
  try {
    const question = 'Does a pop filter really help with plosives?';
    const verbatim = (await srv.call('POST', '/api/ideas', { text: question, source: 'question', sourceRef: { question, asked: 3, videoId: 'cnDemoOwn01' } })).body;
    const brief = (await srv.call('POST', `/api/ideas/${verbatim.id}/brief`)).body.project.project;
    assert.equal(brief.title, 'Answer a viewer question');
    assert.ok(!brief.goal.includes(question), brief.goal);
    assert.match(brief.goal, /Answer what viewers keep asking/);

    const outlier = (await srv.call('POST', '/api/ideas', { text: 'I Recorded in My Closet', source: 'outlier', sourceRef: { videoId: 'cnDemoAud08', title: 'I Recorded in My Closet', score: 4 } })).body;
    assert.equal((await srv.call('POST', `/api/ideas/${outlier.id}/brief`)).body.project.project.title, 'Idea from a video that did well');

    // Words the creator wrote are theirs.
    const own = (await srv.call('POST', '/api/ideas', { text: 'Pop filters: worth it under $20?', source: 'question', sourceRef: { question, asked: 3 } })).body;
    const mine = (await srv.call('POST', `/api/ideas/${own.id}/brief`)).body.project.project;
    assert.equal(mine.title, 'Pop filters: worth it under $20?');
    assert.ok(!mine.goal.includes(question));
  } finally { await srv.close(); }
});

test('an idea still in YouTube\'s words loses them with its source details; the creator\'s own text stays', async () => {
  const dir = tempDir();
  const s = setup(dir);
  try {
    const question = 'does a pop filter help?';
    const copy = s.store.createIdea(LOCAL_USER_ID, { text: 'Does a pop filter help?', source: 'question', sourceRef: { question, asked: 2 } });
    const title = s.store.createIdea(LOCAL_USER_ID, { text: 'Their Big Title', source: 'outlier', sourceRef: { videoId: 'vidAAAAAAA2', title: 'Their Big Title', score: 3 } });
    const own = s.store.createIdea(LOCAL_USER_ID, { text: 'My answer to the pop filter question', source: 'question', sourceRef: { question, asked: 2 } });
    s.db.prepare('UPDATE ideas SET created_at = ?').run(daysAgo(IDEA_SOURCE_DAYS + 1));
    await s.retention.run();
    assert.equal(s.store.getIdea(copy.id).text, 'A viewer question (YouTube\'s wording removed after 30 days)');
    assert.equal(s.store.getIdea(title.id).text, 'A video that did well (YouTube\'s title removed after 30 days)');
    assert.equal(s.store.getIdea(own.id).text, 'My answer to the pop filter question');
  } finally { s.db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('projects made before this rule lose the YouTube text they copied, in their exports too', async () => {
  const srv = await startTestServer({ providers: { youtube: apiProvider } });
  try {
    const ref = (await srv.call('POST', '/api/references', { url: 'https://youtu.be/vidAAAAAAA3' })).body;
    const fromRef = (await srv.call('POST', `/api/references/${ref.id}/brief`, {})).body.project;
    srv.store.updateProject(fromRef.id, { title: `Idea from: ${ref.title}`, transcript: DEMO_TRANSCRIPT });
    const gen = await srv.call('POST', `/api/projects/${fromRef.id}/generate`, {});
    await srv.runner.wait(gen.body.job.id);
    const v = (await srv.call('GET', `/api/projects/${fromRef.id}`)).body.variants[0];
    const exp = (await srv.call('POST', `/api/projects/${fromRef.id}/exports`, { variants: [{ id: v.id, version: v.version, image: pngDataUrl() }] })).body;
    assert.equal(exp.projectTitle, `Idea from: ${ref.title}`);

    const question = 'Is a $30 mic good enough?';
    const idea = (await srv.call('POST', '/api/ideas', { text: 'My take on cheap mics', source: 'question', sourceRef: { question, asked: 2 } })).body;
    const fromIdea = (await srv.call('POST', `/api/ideas/${idea.id}/brief`)).body.project.project;
    srv.store.updateProject(fromIdea.id, { goal: `Answer what viewers keep asking: "${question}"` });

    await srv.retention.run();
    assert.equal(srv.store.getProject(fromRef.id).title, 'Idea from a saved video');
    assert.equal(srv.store.getProject(fromIdea.id).goal, 'Answer what viewers keep asking.');
    assert.equal(srv.store.getProject(fromIdea.id).title, 'My take on cheap mics');
    const stored = srv.store.listExports(fromRef.id)[0];
    assert.equal(stored.projectTitle, 'Idea from a saved video');
    const onDisk = fs.readFileSync(path.join(srv.dir, 'exports', fromRef.id, exp.exportId, 'manifest.json'), 'utf8');
    assert.ok(!onDisk.includes('Their Title'), 'the manifest on disk too');
  } finally { await srv.close(); }
});

// ---- generated backgrounds ----

test('generated backgrounds go with their project and their account; stray ones are swept', async () => {
  const dir = tempDir();
  const assets = path.join(dir, 'assets');
  const image = createPollinationsImageProvider({ assetsDir: assets, minIntervalMs: 0, fetchImpl: async () => ({ ok: true, status: 200, arrayBuffer: async () => makePng(64, 36) }) });
  const srv = await startTestServer({ dataDir: dir, providers: { image }, env: { AUTH: 'on', SIGNUP: 'open' } });
  const files = () => (fs.existsSync(assets) ? fs.readdirSync(assets) : []);
  try {
    const c = srv.client();
    await c.call('POST', '/api/auth/signup', { agree: true, email: 'a@example.test', password: 'correct horse battery' });
    const make = async (title) => {
      const p = (await c.call('POST', '/api/projects', { title, transcript: DEMO_TRANSCRIPT })).body.project;
      const gen = await c.call('POST', `/api/projects/${p.id}/generate`, {});
      await srv.runner.wait(gen.body.job.id);
      return p;
    };
    const one = await make('One');
    const made = files().length;
    assert.ok(made >= 3, `${made} backgrounds written`);
    const two = await make('Two');
    assert.equal(files().length, made * 2);

    assert.equal((await c.call('DELETE', `/api/projects/${one.id}`)).status, 204);
    assert.equal(files().length, made, 'the deleted project\'s backgrounds are gone, the other\'s stay');
    assert.equal((await c.call('GET', `/api/projects/${two.id}`)).status, 200);

    // A background whose project went mid-generation, or that an older version left behind, is swept after a day.
    fs.writeFileSync(path.join(assets, 'stray-old.png'), makePng(4, 4));
    fs.writeFileSync(path.join(assets, 'stray-new.png'), makePng(4, 4));
    const old = new Date(Date.now() - 2 * DAY);
    fs.utimesSync(path.join(assets, 'stray-old.png'), old, old);
    const swept = await srv.retention.run();
    assert.equal(swept.filesDeleted, 1);
    assert.ok(!files().includes('stray-old.png') && files().includes('stray-new.png'), 'a file written in the last day may still be in use');
    assert.equal(files().length, made + 1, 'files still in use stay');

    assert.equal((await c.call('DELETE', '/api/auth/account', { password: 'correct horse battery' })).status, 204);
    assert.deepEqual(files(), ['stray-new.png'], 'the account\'s backgrounds go with it');
  } finally { await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- switching accounts on ----

test('the first account takes over everything local mode made, the Google connection included', async () => {
  const dir = tempDir();
  const s = setup(dir);
  try {
    const L = LOCAL_USER_ID;
    s.store.createProject({ title: 'Local project', ownerId: L });
    s.store.createIdea(L, { text: 'An idea', source: 'manual' });
    s.store.addWatched(L, { channelId: 'UCwatched000000000000001', handle: '@someone', title: 'Someone' });
    s.store.trackVideo(L, { videoId: 'vidAAAAAAA4', channelId: 'UCx', title: 'Mine', publishedAt: daysAgo(3) });
    s.store.addViewSample(L, 'vidAAAAAAA4', { at: daysAgo(2), views: 100, source: 'youtube-analytics' });
    s.store.setQuietRule(L, 'absolute-claim', true);
    s.store.saveConnection(L, { channelId: 'UCmine', channelTitle: 'Mine', token: 'sealed', scopes: ['a'] });
    s.store.addOauthState('statehash', L, 'sealed-verifier');

    const user = s.store.createUser({ email: 'first@example.test', passwordHash: 'x' });
    assert.ok(s.store.claimLocalData(user.id) > 0);
    const tables = ['projects', 'reference_videos', 'lessons', 'ideas', 'watched_channels', 'tracked_videos', 'view_samples', 'quiet_rules', 'google_connections', 'oauth_states'];
    for (const table of tables) {
      assert.equal(s.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE owner_id = ?`).get(L).n, 0, `${table} left with the local user`);
    }
    assert.equal(s.store.getConnection(user.id)?.channelTitle, 'Mine');
    assert.equal(s.store.viewSamples(user.id, 'vidAAAAAAA4').length, 1);
    assert.equal(s.db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally { s.db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the daily pass ----

test('one failing retention step doesn\'t stop the others, and a manifest that can\'t be rewritten is tried again', async () => {
  const dir = tempDir();
  const s = setup(dir);
  try {
    s.store.cacheSet('old', { x: 1 }, daysAgo(RETENTION_DAYS + 1));
    const realClear = s.store.clearStaleReferences.bind(s.store);
    s.store.clearStaleReferences = () => { throw new Error('disk full'); };
    const result = await s.retention.run();
    assert.equal(result.cacheDeleted, 1, 'later steps still ran');
    assert.deepEqual(result.failed, ['cleared']);
    s.store.clearStaleReferences = realClear;

    // The file is rewritten before the database, so a failed write leaves the export to be tried again.
    const p = s.store.createProject({ title: 'P', ownerId: LOCAL_USER_ID });
    const manifest = { exportId: 'e1', projectId: p.id, projectTitle: 'P', references: [{ id: 'r', source: 'youtube-api', title: 'Their title' }], variants: [] };
    s.db.prepare('INSERT INTO exports (id, project_id, manifest, created_at) VALUES (?, ?, ?, ?)').run('e1', p.id, JSON.stringify(manifest), new Date().toISOString());
    const folder = path.join(dir, 'exports', p.id, 'e1');
    fs.mkdirSync(path.join(folder, 'manifest.json'), { recursive: true }); // a directory where the file should be: writing fails
    assert.equal(s.retention.stripSnapshots(), 0);
    assert.equal(s.store.exportsWithApiTitles().length, 1, 'still listed, so the next pass tries again');
    fs.rmSync(path.join(folder, 'manifest.json'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(manifest));
    assert.equal(s.retention.stripSnapshots(), 1);
    assert.ok(!fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8').includes('Their title'));
  } finally { s.db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('public view counts past 30 days are deleted by the daily pass, even with sampling switched off', async () => {
  const dir = tempDir();
  const s = setup(dir);
  try {
    s.store.trackVideo(LOCAL_USER_ID, { videoId: 'vidAAAAAAA5', channelId: 'UCx', title: 'T', publishedAt: daysAgo(40) });
    s.store.addViewSample(LOCAL_USER_ID, 'vidAAAAAAA5', { at: daysAgo(35), views: 10, source: 'youtube-api' });
    s.store.addViewSample(LOCAL_USER_ID, 'vidAAAAAAA5', { at: daysAgo(35, Date.now() + 1000), views: 12, source: 'youtube-analytics' });
    const result = await s.retention.run();
    assert.equal(result.publicSamplesDeleted, 1);
    assert.deepEqual(s.store.viewSamples(LOCAL_USER_ID, 'vidAAAAAAA5').map((x) => x.source), ['youtube-analytics'], 'the creator\'s own Analytics numbers stay');
  } finally { s.db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('backups older than 30 days are removed after a new one, unless told to keep them', () => {
  const dir = tempDir();
  const out = path.join(dir, 'backups');
  const s = setup(dir);
  s.db.close();
  try {
    const at = (days) => new Date(Date.UTC(2031, 2, 1) - days * DAY);
    backup({ dataDir: dir, outRoot: out, now: at(45) });
    backup({ dataDir: dir, outRoot: out, now: at(20) });
    const { pruned } = backup({ dataDir: dir, outRoot: out, now: at(0) });
    assert.equal(pruned.length, 1, 'the 45-day-old backup');
    assert.equal(fs.readdirSync(out).length, 2);
    backup({ dataDir: dir, outRoot: out, now: at(-40), maxAgeDays: 0 });
    assert.equal(fs.readdirSync(out).length, 3, 'maxAgeDays 0 keeps everything');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
