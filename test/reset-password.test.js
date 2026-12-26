import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { startTestServer } from './helpers.js';

const SCRIPT = fileURLToPath(new URL('../scripts/reset-password.mjs', import.meta.url));
const INVITE = 'pilot-invite-2027';
const PASSWORD = 'correct horse battery';
const run = (dir, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8' });

test('a reset gives one account a temporary password while the server runs, and signs it out everywhere', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', INVITE_CODE: INVITE } });
  try {
    const join = async (email) => {
      const c = srv.client();
      assert.equal((await c.call('POST', '/api/auth/signup', { agree: true, email, password: PASSWORD, invite: INVITE })).status, 201);
      return c;
    };
    const ana = await join('ana@example.com');
    const ben = await join('ben@example.com');
    const phone = srv.client();
    const signIn = (c, password, email = 'ana@example.com') => c.call('POST', '/api/auth/login', { email, password });
    await signIn(phone, PASSWORD);
    const project = (await ana.call('POST', '/api/projects', { title: 'Mine' })).body.project;

    const done = run(srv.dir, ' Ana@Example.com ');
    assert.equal(done.status, 0, done.stderr);
    assert.match(done.stdout, /2 signed-in sessions were ended/);
    const temporary = /^ {2}(\S+)$/m.exec(done.stdout)[1];
    assert.equal((await ana.call('GET', '/api/projects')).status, 401);
    assert.equal((await phone.call('GET', '/api/projects')).status, 401);
    assert.equal((await signIn(ana, PASSWORD)).status, 401, 'the old password is dead');
    assert.equal((await signIn(ana, temporary)).status, 200);
    assert.equal((await ana.call('GET', `/api/projects/${project.id}`)).status, 200, 'their work is still there');
    assert.equal((await ana.call('POST', '/api/auth/password', { current: temporary, next: PASSWORD })).status, 200);
    assert.ok(!JSON.stringify(srv.db.prepare('SELECT * FROM users').all()).includes(temporary), 'stored only as a hash');

    assert.equal((await ben.call('GET', '/api/projects')).status, 200, 'nobody else is touched');
    assert.equal((await signIn(srv.client(), PASSWORD, 'ben@example.com')).status, 200);
  } finally {
    await srv.close();
  }
});

test('a reset refuses anything but one existing account, and never upgrades the database', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', INVITE_CODE: INVITE } });
  const { dir } = srv;
  await srv.close();
  const refused = (re, ...args) => {
    const r = run(...args);
    assert.equal(r.status, 1);
    assert.match(r.stderr, re);
  };
  refused(/email address of one account/, dir);
  refused(/email address of one account/, dir, 'ana');
  refused(/email address of one account/, dir, 'a@example.com', 'b@example.com');
  refused(/no account uses nobody@example\.com/, dir, 'nobody@example.com');
  refused(/no database/, path.join(dir, 'elsewhere'), 'a@example.com');
  const file = path.join(dir, 'createnova.db');
  const older = new DatabaseSync(file);
  older.exec('PRAGMA user_version = 20');
  older.close();
  refused(/schema v20/, dir, 'a@example.com');
  const after = new DatabaseSync(file, { readOnly: true });
  assert.equal(after.prepare('PRAGMA user_version').get().user_version, 20);
  after.close();
});
