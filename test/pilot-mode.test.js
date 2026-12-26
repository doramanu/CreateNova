import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { APP } from './helpers.js';
import { loadConfig } from '../server/config.js';
import { checkConfig } from '../server/index.js';
import { verifyBackup } from '../server/backup.js';
import { readableCode } from '../server/lib/codes.js';
import { pilotHome, mergeSettings, settingsProblems, pilotEnv, backupDue, readSettings, saveSettings, syncedFolder } from '../server/pilotMode.js';

const SCRIPT = fileURLToPath(new URL('../scripts/pilot.mjs', import.meta.url));
const tempDir = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-pilot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
};
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

test('nothing in .env can loosen a pilot, and it never uses your own data folder', () => {
  const env = { DATA_DIR: '/srv/mine', AUTH: 'off', SIGNUP: 'open', INVITE_CODE: 'x', COOKIE_SECURE: 'false', TRUST_PROXY: '', HOST: '0.0.0.0', PORT: '3000',
    BACKUP_DIR: '/srv/mine-backups', OPENAI_API_KEY: 'sk-test', GOOGLE_CLIENT_ID: 'id' };
  const home = pilotHome(env);
  assert.equal(home, path.resolve('/srv/mine-pilot'));
  const settings = mergeSettings({}, { name: 'Ana', contact: 'ana@example.com' });
  const made = pilotEnv(home, settings, env);
  const config = loadConfig(made);
  assert.deepEqual([config.auth, config.signup, config.secureCookies, config.trustProxy, config.host, config.port], [true, 'invite', true, 1, '127.0.0.1', 3100]);
  assert.equal(config.dataDir, path.join(home, 'data'));
  assert.equal(made.BACKUP_DIR, path.join(home, 'backups'));
  assert.equal(config.inviteCode, settings.inviteCode);
  assert.deepEqual(config.privacy, { operator: 'Ana', contact: 'ana@example.com' });
  assert.equal(config.textProvider, 'openai', 'the providers still come from .env');
  assert.equal(config.google.clientId, '', 'Google sign-in is off without a public address to come back to');
  assert.deepEqual(checkConfig(config), []);
  assert.equal(pilotEnv(home, settings, { ...env, GOOGLE_REDIRECT_URI: 'https://a.example/api/google/callback' }).GOOGLE_CLIENT_ID, 'id');
  assert.equal(pilotHome({ ...env, PILOT_DIR: '/elsewhere' }), path.resolve('/elsewhere'));
});

test('settings are kept between runs, and the invite code changes only when asked', (t) => {
  const home = tempDir(t);
  const first = mergeSettings(readSettings(home), { name: ' Ana ', contact: 'https://example.com/ana' });
  assert.deepEqual(settingsProblems(first), []);
  assert.match(first.inviteCode, /^([a-hjkmnp-z2-9]{4}-){3}[a-hjkmnp-z2-9]{4}$/);
  saveSettings(home, first);
  assert.deepEqual(mergeSettings(readSettings(home)), first);
  const next = mergeSettings(readSettings(home), { 'new-invite': true });
  assert.notEqual(next.inviteCode, first.inviteCode);
  assert.equal(next.name, 'Ana');
  assert.equal(new Set(Array.from({ length: 200 }, readableCode)).size, 200);

  assert.equal(settingsProblems(mergeSettings({})).length, 2, 'a name and a contact are required');
  assert.match(settingsProblems(mergeSettings({}, { name: 'Ana', contact: 'ask me' })).join(), /--contact/);
  assert.match(settingsProblems(mergeSettings({}, { name: 'Ana', contact: 'a@b.co', port: 'abc' })).join(), /--port/);
  fs.writeFileSync(path.join(home, 'pilot.json'), '{');
  assert.throws(() => readSettings(home), /can't be read/, 'a damaged file never quietly becomes a new invite code');
});

test('a backup is due a day after the newest finished one', (t) => {
  const out = tempDir(t);
  const at = Date.UTC(2027, 0, 2, 12);
  assert.equal(backupDue(path.join(out, 'none'), at), true);
  fs.mkdirSync(path.join(out, 'createnova-20270102-110000Z.partial'));
  assert.equal(backupDue(out, at), true, 'an unfinished backup does not count');
  fs.mkdirSync(path.join(out, 'createnova-20270101-120001Z'));
  assert.equal(backupDue(out, at), false);
  assert.equal(backupDue(out, at + 1000), true);
});

test('a pilot in a synced folder is noticed', () => {
  assert.equal(syncedFolder('C:\\Users\\a\\OneDrive\\Desktop\\app\\data-pilot'), 'OneDrive');
  assert.equal(syncedFolder('C:\\Users\\a\\OneDrive - Acme\\app'), 'OneDrive - Acme');
  assert.equal(syncedFolder('/home/a/Dropbox/app'), 'Dropbox');
  assert.equal(syncedFolder('E:\\Projects\\onedrive-notes-app'), null);
  assert.equal(syncedFolder('E:\\Projects\\CreateNova-data-pilot'), null);
});

test('npm run pilot: sign-up by invite over a proxy, a backup on restart, and its own report', async (t) => {
  const home = tempDir(t);
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PILOT_DIR: home, AUTH: 'off', TEXT_PROVIDER: 'fixture', IMAGE_PROVIDER: 'fixture', YOUTUBE_PROVIDER: 'fixture' };
  const refused = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8' });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--name[\s\S]*--contact/);
  assert.equal(fs.existsSync(path.join(home, 'data')), false, 'nothing starts without them');

  const start = async (...args) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stderr.on('data', (d) => { out += d; });
    await new Promise((resolve, reject) => {
      child.stdout.on('data', (d) => { out += d; if (out.includes('Stop with Ctrl+C')) resolve(); });
      child.once('exit', (code) => reject(new Error(`exited ${code}: ${out}`)));
    });
    const stop = () => new Promise((resolve) => { if (child.exitCode !== null || child.signalCode) return resolve(); child.once('exit', resolve); child.kill(); });
    t.after(stop);
    return { out: () => out, stop };
  };
  const signUp = (email, invite) => fetch(`${base}/api/auth/signup`, { method: 'POST',
    headers: { ...APP, 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.9', 'X-Forwarded-Proto': 'https' },
    body: JSON.stringify({ email, password: 'correct horse battery', invite, agree: true }) });

  const one = await start('--name', 'Ana', '--contact', 'ana@example.com', '--port', String(port));
  const { inviteCode } = readSettings(home);
  assert.ok(one.out().includes(inviteCode));
  assert.equal((await fetch(`${base}/api/projects`, { headers: APP })).status, 401);
  assert.equal((await signUp('b@example.com', 'wrong-wrong-wrong')).status, 403);
  const made = await signUp('b@example.com', inviteCode);
  assert.equal(made.status, 201);
  assert.match(made.headers.getSetCookie()[0], /; Secure/);
  assert.match(await (await fetch(`${base}/privacy`)).text(), /ana@example\.com/);
  const second = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8' });
  assert.equal(second.status, 1);
  assert.match(second.stderr, /already running/);
  await one.stop();

  const two = await start('--new-invite');
  assert.match(two.out(), /backed up to/);
  const [name] = fs.readdirSync(path.join(home, 'backups'));
  assert.equal(verifyBackup(path.join(home, 'backups', name)).database.rows.users, 2, 'the creator and the built-in local user');
  assert.equal((await signUp('c@example.com', inviteCode)).status, 403, 'the old code is dead');
  assert.equal((await signUp('c@example.com', readSettings(home).inviteCode)).status, 201);
  const reset = spawnSync(process.execPath, [SCRIPT, '--reset-password', 'c@example.com'], { env, encoding: 'utf8' });
  assert.equal(reset.status, 0, reset.stderr);
  assert.match(reset.stdout, /1 signed-in session was ended/);
  const report = spawnSync(process.execPath, [SCRIPT, '--report'], { env, encoding: 'utf8' });
  assert.equal(report.status, 0, report.stderr);
  assert.match(report.stdout, /By video type/);
  await two.stop();
});
