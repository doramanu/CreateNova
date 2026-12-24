import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import os from 'node:os';
import { openDb, LOCAL_USER_ID } from '../server/db.js';
import { Store } from '../server/store.js';
import { startTestServer, pngDataUrl, makePng, DEMO_TRANSCRIPT, APP } from './helpers.js';
import { hashPassword, verifyPassword, passwordProblem, normalizeEmail } from '../server/auth.js';
import { checkConfig } from '../server/index.js';
import { loadConfig } from '../server/config.js';
import { POLICY_VERSION } from '../server/privacy.js';

const INVITE = 'pilot-invite-2027';
const AUTH = { AUTH: 'on', SIGNUP: 'invite', INVITE_CODE: INVITE };
const PASSWORD = 'correct horse battery';

async function signUp(srv, email, extra = {}) {
  const c = srv.client();
  const res = await c.call('POST', '/api/auth/signup', { agree: true, email, password: PASSWORD, invite: INVITE, ...extra });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return c;
}

// ---- passwords and config ---------------------------------------------------------------------

test('passwords are salted scrypt hashes, checked in constant time', async () => {
  const a = await hashPassword(PASSWORD);
  const b = await hashPassword(PASSWORD);
  assert.match(a, /^scrypt\$32768\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
  assert.notEqual(a, b, 'salted');
  assert.equal(await verifyPassword(PASSWORD, a), true);
  assert.equal(await verifyPassword('correct horse batterY', a), false);
  assert.equal(await verifyPassword(PASSWORD, 'bcrypt$whatever'), false);

  assert.match(passwordProblem('short'), /at least 10/);
  assert.match(passwordProblem('password123'), /too easy/);
  assert.match(passwordProblem('samruddhi-2027', 'samruddhi@example.com'), /too easy/);
  assert.equal(passwordProblem(PASSWORD, 'a@b.co'), null);
  assert.equal(normalizeEmail('  Me@Example.COM '), 'me@example.com');
  assert.equal(normalizeEmail('nope'), null);
});

test('unsafe deployments are refused at startup', () => {
  assert.match(checkConfig(loadConfig({ AUTH: 'on' })).join(), /INVITE_CODE/);
  assert.match(checkConfig(loadConfig({ AUTH: 'on', INVITE_CODE: 'short' })).join(), /12 characters/);
  assert.deepEqual(checkConfig(loadConfig(AUTH)), []);
  assert.deepEqual(checkConfig(loadConfig({ AUTH: 'on', SIGNUP: 'closed' })), []);
  assert.match(checkConfig(loadConfig({ HOST: '0.0.0.0' })).join(), /without AUTH=on/);
  assert.deepEqual(checkConfig(loadConfig({ HOST: '0.0.0.0', ALLOWED_HOSTS: 'studio.lan' })), []);
});

// ---- local mode guards ------------------------------------------------------------------------

test('without accounts, the API still refuses cross-site writes and foreign Host names', async () => {
  const srv = await startTestServer();
  try {
    const noHeader = await fetch(`${srv.base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: '{"title":"x"}' });
    assert.equal(noHeader.status, 403, 'a form or simple request from another site is refused');
    assert.equal((await srv.call('POST', '/api/projects', { title: 'ok' })).status, 201);
    // DNS rebinding: a page on evil.example resolving to 127.0.0.1 sends its own Host.
    // (fetch will not send a custom Host, so this one uses node:http.)
    const status = (host) => new Promise((resolve, reject) => {
      http.get(`${srv.base}/api/projects`, { headers: { Host: host, 'X-CreateNova': '1' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(await status('evil.example'), 421);
    assert.equal(await status('evil.example:4173'), 421);
    assert.equal(await status('localhost:4173'), 200);
    assert.deepEqual((await srv.call('GET', '/api/auth/me')).body, { auth: false, user: null });
    assert.equal((await srv.call('POST', '/api/auth/login', { email: 'a@b.co', password: PASSWORD })).status, 404, 'no accounts in local mode');
  } finally {
    await srv.close();
  }
});

// ---- accounts ---------------------------------------------------------------------------------

test('sign-up, sign-in, sessions, password change and account deletion', async () => {
  const srv = await startTestServer({ env: { ...AUTH, AUTH_ATTEMPTS_PER_15_MIN: '12' } });
  try {
    assert.equal((await srv.call('GET', '/api/projects')).status, 401);
    assert.deepEqual((await srv.call('GET', '/api/auth/me')).body, { auth: true, user: null, signup: 'invite', policyVersion: POLICY_VERSION });
    assert.equal((await srv.call('GET', '/api/health')).body.auth, true);
    assert.equal((await srv.call('POST', '/api/auth/signup', { agree: true, email: 'a@example.com', password: PASSWORD, invite: 'wrong-invite-code' })).status, 403);
    assert.equal((await srv.call('POST', '/api/auth/signup', { agree: true, email: 'a@example.com', password: PASSWORD, invite: 'pilot-invité-2027' })).status, 403, 'same length in characters, not in bytes');
    assert.equal((await srv.call('POST', '/api/auth/signup', { agree: true, email: 'a@example.com', password: 'short', invite: INVITE })).status, 400);

    const a = srv.client();
    const created = await a.call('POST', '/api/auth/signup', { agree: true, email: 'A@Example.com', password: PASSWORD, invite: INVITE, name: 'Ana' });
    assert.equal(created.status, 201);
    const setCookie = created.headers.getSetCookie()[0];
    assert.match(setCookie, /^cn_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=1209600$/);
    assert.equal((await a.call('GET', '/api/auth/me')).body.user.email, 'a@example.com');
    assert.equal((await srv.call('POST', '/api/auth/signup', { agree: true, email: 'a@example.com', password: PASSWORD, invite: INVITE })).status, 409);

    // The session id is stored hashed: the cookie value is nowhere in the database.
    const token = a.cookie.split('=')[1];
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE id = ?').get(token).n, 0);

    // Wrong email and wrong password get the same answer.
    const wrongPw = await srv.call('POST', '/api/auth/login', { email: 'a@example.com', password: 'not the password' });
    const noUser = await srv.call('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'not the password' });
    assert.deepEqual([wrongPw.status, noUser.status], [401, 401]);
    assert.equal(wrongPw.body.error.message, noUser.body.error.message);

    // A second device, then a password change signs it out.
    const phone = srv.client();
    assert.equal((await phone.call('POST', '/api/auth/login', { email: 'a@example.com', password: PASSWORD })).status, 200);
    assert.equal((await phone.call('GET', '/api/projects')).status, 200);
    const changed = await a.call('POST', '/api/auth/password', { current: PASSWORD, next: 'an even longer passphrase' });
    assert.equal(changed.body.signedOutElsewhere, 1);
    assert.equal((await phone.call('GET', '/api/projects')).status, 401);
    assert.equal((await a.call('GET', '/api/projects')).status, 200, 'this device stays signed in');

    // Sign out ends the session server-side, not just in the browser.
    const stale = a.cookie;
    await a.call('POST', '/api/auth/logout');
    assert.equal((await srv.call('GET', '/api/projects', undefined, { headers: { Cookie: stale } })).status, 401);

    // Deleting the account deletes its data and files.
    const b = await signUp(srv, 'b@example.com');
    const project = (await b.call('POST', '/api/projects', { title: 'Mine', transcript: DEMO_TRANSCRIPT })).body.project;
    const up = await fetch(`${srv.base}/api/projects/${project.id}/assets`, { method: 'POST', headers: { ...APP, 'Content-Type': 'image/png', Cookie: b.cookie }, body: makePng(200, 200) });
    const asset = await up.json();
    assert.equal(up.status, 201);
    assert.ok(fs.existsSync(path.join(srv.dir, 'assets', asset.file)));
    assert.equal((await b.call('DELETE', '/api/auth/account', { password: 'wrong password!' })).status, 401);
    assert.equal((await b.call('DELETE', '/api/auth/account', { password: PASSWORD })).status, 204);
    assert.equal(fs.existsSync(path.join(srv.dir, 'assets', asset.file)), false);
    assert.equal(srv.store.getProject(project.id), null);
    assert.equal((await b.call('GET', '/api/projects')).status, 401);

    // Repeated attempts are rate limited.
    let last;
    for (let i = 0; i < 12; i++) last = await srv.call('POST', '/api/auth/login', { email: 'a@example.com', password: 'guess guess guess' });
    assert.equal(last.status, 429);
  } finally {
    await srv.close();
  }
});

test('the first account claims what was made before accounts were on; later ones start with a demo', async () => {
  const local = await startTestServer();
  const dir = local.dir;
  await local.call('POST', '/api/projects', { title: 'Made locally' });
  await local.call('POST', '/api/references', { url: 'cnDemoAud03' });
  await local.call('POST', '/api/lessons', { text: 'A local lesson' });
  await local.close();

  const srv = await startTestServer({ dataDir: dir, env: AUTH, seedDemo: true });
  try {
    const first = srv.client();
    const res = await first.call('POST', '/api/auth/signup', { agree: true, email: 'owner@example.com', password: PASSWORD, invite: INVITE });
    assert.equal(res.body.claimed, 3);
    assert.deepEqual((await first.call('GET', '/api/projects')).body.map((p) => p.title), ['Made locally']);
    assert.equal((await first.call('GET', '/api/references')).body.references.length, 1);
    const second = await signUp(srv, 'second@example.com');
    assert.deepEqual((await second.call('GET', '/api/projects')).body.map((p) => p.title), ['Budget mic audio upgrade']);
    assert.equal((await second.call('GET', '/api/references')).body.references.length, 0);
    // Each account has its own board: the same video can be saved by both.
    assert.equal((await second.call('POST', '/api/references', { url: 'cnDemoAud03' })).status, 201);
  } finally {
    await srv.close();
  }
});

test('upgrading a version 6 database keeps every row and link, owned by the local user', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-migrate-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'createnova.db');
  const now = '2026-11-01T00:00:00.000Z';
  const p = '11111111-1111-4111-8111-111111111111', r = '22222222-2222-4222-8222-222222222222', l = '33333333-3333-4333-8333-333333333333';

  const old = openDb(file, { upTo: 6 });
  assert.equal(old.prepare('PRAGMA user_version').get().user_version, 6);
  old.prepare('INSERT INTO projects (id, title, created_at, updated_at, published_video_id) VALUES (?, ?, ?, ?, ?)').run(p, 'Old project', now, now, 'cnDemoOwn01');
  old.prepare("INSERT INTO reference_videos (id, video_id, title, source, observation, created_at, updated_at) VALUES (?, 'cnDemoAud03', 'Old ref', 'fixture', 'kept note', ?, ?)").run(r, now, now);
  old.prepare("INSERT INTO project_references (project_id, reference_id, note, created_at) VALUES (?, ?, 'why', ?)").run(p, r, now);
  old.prepare("INSERT INTO lessons (id, text, observed_on, created_at, updated_at) VALUES (?, 'Old lesson', '2026-10-01', ?, ?)").run(l, now, now);
  old.prepare('INSERT INTO project_lessons (project_id, lesson_id, created_at) VALUES (?, ?, ?)').run(p, l, now);
  old.close();

  const db = openDb(file);
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 19);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1, 'foreign keys back on');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    const store = new Store(db);
    assert.equal(store.getProject(p).ownerId, LOCAL_USER_ID);
    assert.equal(store.getProject(p).publishedVideoId, 'cnDemoOwn01');
    const ref = store.getReference(r);
    assert.deepEqual([ref.ownerId, ref.observation], [LOCAL_USER_ID, 'kept note']);
    assert.equal(store.getLesson(l).ownerId, LOCAL_USER_ID);
    // The join rows survived the reference table rebuild and still cascade.
    assert.deepEqual(store.projectReferences(p).map((x) => [x.id, x.note]), [[r, 'why']]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_lessons').get().n, 1);
    db.prepare('DELETE FROM reference_videos WHERE id = ?').run(r);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_references').get().n, 0);
  } finally {
    db.close();
  }
});

// ---- isolation: every route, another account's ids ---------------------------------------------

function routes(router) {
  const out = [];
  const walk = (stack) => {
    for (const l of stack) {
      if (l.route) for (const m of Object.keys(l.route.methods)) out.push({ method: m.toUpperCase(), path: l.route.path });
      else if (l.handle?.stack) walk(l.handle.stack);
    }
  };
  walk(router.stack);
  return out;
}

test('no route lets one account read or change another account\'s data', async () => {
  const srv = await startTestServer({ env: AUTH });
  try {
    const a = await signUp(srv, 'a@example.com');
    const b = await signUp(srv, 'b@example.com');

    // A builds one of everything.
    const project = (await a.call('POST', '/api/projects', { title: 'A secret project', topic: 'Home Recording Audio', transcript: DEMO_TRANSCRIPT })).body.project;
    const job = (await a.call('POST', `/api/projects/${project.id}/generate`, {})).body.job;
    await srv.runner.wait(job.id);
    const variants = (await a.call('GET', `/api/projects/${project.id}`)).body.variants;
    const up = await fetch(`${srv.base}/api/projects/${project.id}/assets`, { method: 'POST', headers: { ...APP, 'Content-Type': 'image/png', Cookie: a.cookie }, body: makePng(200, 200) });
    const asset = await up.json();
    const manifest = (await a.call('POST', `/api/projects/${project.id}/exports`, { variants: variants.map((v) => ({ id: v.id, version: v.version, image: pngDataUrl() })), acknowledgeFlags: true })).body;
    const experiment = (await a.call('POST', `/api/projects/${project.id}/experiments`, { exportId: manifest.exportId })).body;
    await a.call('PATCH', `/api/experiments/${experiment.id}`, { outcome: 'same' });
    const ref = (await a.call('POST', '/api/references', { url: 'cnDemoAud03', observation: 'A private note' })).body;
    await a.call('PUT', `/api/projects/${project.id}/references/${ref.id}`, { note: 'secret' });
    const lesson = (await a.call('POST', '/api/lessons', { text: 'A private lesson', experimentId: experiment.id })).body;
    await a.call('PUT', `/api/projects/${project.id}/lessons/${lesson.id}`);
    await a.call('PUT', `/api/projects/${project.id}/published-video`, { video: 'cnDemoOwn01' });
    const stat = (await a.call('POST', `/api/projects/${project.id}/stats`, { views: 100 })).body;
    const idea = (await a.call('POST', '/api/ideas', { text: 'A private idea' })).body;
    await a.call('POST', '/api/radar/channels', { channel: '@demo.quietroom' });
    for (const x of [job, asset, manifest, experiment, ref, lesson, stat, idea]) assert.ok(x.id || x.exportId, JSON.stringify(x).slice(0, 80));

    const before = JSON.stringify((await a.call('GET', `/api/projects/${project.id}`)).body);
    const secrets = [project.id, ref.id, lesson.id, experiment.id, manifest.exportId, asset.id, stat.id, 'A secret project', 'A private note', 'A private lesson', idea.id, 'A private idea'];

    const mine = (await b.call('GET', '/api/projects')).body[0]; // B's own demo-free project list may be empty
    const bProject = mine?.id || (await b.call('POST', '/api/projects', { title: 'B project' })).body.project.id;
    const ids = {
      projects: project.id, variants: variants[0].id, jobs: job.id, assets: asset.id, exports: manifest.exportId,
      references: ref.id, lessons: lesson.id, experiments: experiment.id, stats: stat.id, ideas: idea.id
    };
    const fill = (p, { ownProject = false } = {}) => p.replace(/^\/(\w+)\/:id/, (m, kind) => `/${kind}/${kind === 'projects' && ownProject ? bProject : ids[kind]}`)
      .replace(':refId', ref.id).replace(':lessonId', lesson.id).replace(':name', manifest.variants[0].file)
      .replace(':channelId', 'UCcnDemoQuietRoomAudio01'); // a channel A watches and B doesn't

    const all = routes(srv.app.locals.apiRouter);
    let checked = 0;
    for (const r of all) {
      if (r.path.includes(':')) {
        const attempts = [fill(r.path)];
        // Cross-links: B's own project with A's reference or lesson.
        if (r.path.startsWith('/projects/:id/') && /:(refId|lessonId)/.test(r.path)) attempts.push(fill(r.path, { ownProject: true }));
        for (const url of attempts) {
          const res = await b.call(r.method, `/api${url}`, r.method === 'GET' ? undefined : {});
          assert.equal(res.status, 404, `${r.method} ${url} answered ${res.status}: ${res.raw.slice(0, 120)}`);
          for (const s of secrets) assert.ok(!res.raw.includes(s), `${r.method} ${url} leaked ${s}`);
          checked++;
        }
      } else if (r.method === 'GET') {
        const res = await b.call('GET', `/api${r.path}`);
        for (const s of secrets) assert.ok(!res.raw.includes(s), `GET ${r.path} leaked ${s}`);
        checked++;
      }
    }
    assert.ok(checked >= 45, `checked ${checked} routes`);
    assert.equal((await a.call('GET', '/api/radar')).body.watchlist.length, 1, 'B could not remove A\'s watched channel');

    // Creating with A's ids in the body is refused too.
    assert.equal((await b.call('POST', `/api/projects/${bProject}/experiments`, { exportId: manifest.exportId })).status, 404);
    assert.equal((await b.call('POST', '/api/lessons', { text: 'steal', experimentId: experiment.id })).status, 404);
    // The CSV import only touches B's own projects.
    const csv = await fetch(`${srv.base}/api/analytics/import`, { method: 'POST', headers: { ...APP, 'Content-Type': 'text/csv', Cookie: b.cookie }, body: 'Content,Views\ncnDemoOwn01,999999\n' });
    assert.equal((await csv.json()).matched.length, 0);
    // Files: A's upload is not served to B or to nobody.
    assert.equal((await fetch(`${srv.base}${asset.src}`, { headers: { Cookie: b.cookie } })).status, 404);
    assert.equal((await fetch(`${srv.base}${asset.src}`)).status, 404);
    // Knowing a file's name and writing it into your own copy doesn't make the file yours.
    const bBrief = (await b.call('POST', '/api/projects', { title: 'B brief', transcript: DEMO_TRANSCRIPT })).body.project;
    await srv.runner.wait((await b.call('POST', `/api/projects/${bBrief.id}/generate`, {})).body.job.id);
    let bVariant = (await b.call('GET', `/api/projects/${bBrief.id}`)).body.variants[0];
    for (const title of [`See ${asset.src}`, `"src":"${asset.src}"`]) {
      const saved = await b.call('PUT', `/api/variants/${bVariant.id}`, { baseVersion: bVariant.version, title });
      assert.equal(saved.status, 200);
      bVariant = saved.body;
      assert.equal((await fetch(`${srv.base}${asset.src}`, { headers: { Cookie: b.cookie } })).status, 404, `title ${title} unlocked the file`);
    }
    const own = await fetch(`${srv.base}${asset.src}`, { headers: { Cookie: a.cookie } });
    assert.equal(own.status, 200);
    assert.match(own.headers.get('cache-control'), /^private/);

    // And nothing B tried changed A's data.
    assert.equal(JSON.stringify((await a.call('GET', `/api/projects/${project.id}`)).body), before);
  } finally {
    await srv.close();
  }
});
