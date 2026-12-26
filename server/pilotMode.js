// `npm run pilot`: the settings for letting a few invited creators use a copy that runs on your own computer.
// Nothing here opens a port to the internet. The server still listens on 127.0.0.1 only, and a tunnel (see
// docs/PILOT.md) is what gives it a public HTTPS address.
import fs from 'node:fs';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { loadConfig } from './config.js';
import { takenAt } from './backup.js';

export const PILOT_PORT = 3100; // not 3000, so your own copy can keep running next to it
const SETTINGS_FILE = 'pilot.json';
const CODE_LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789'; // nothing that looks like something else when read aloud

/** Where the pilot lives: next to your own data, never in it, so creators' work and yours can't mix. */
export function pilotHome(env = process.env) {
  return path.resolve(env.PILOT_DIR || `${loadConfig(env).dataDir}-pilot`);
}

export function readSettings(home) {
  const file = path.join(home, SETTINGS_FILE);
  if (!fs.existsSync(file)) return {};
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error(`${file} can't be read. Fix it, or move it away to set the pilot up again.`); }
}

export function saveSettings(home, settings) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, SETTINGS_FILE), `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
}

export function newInviteCode() {
  const group = () => Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
  return [group(), group(), group(), group()].join('-');
}

/** What was saved, with this run's flags on top. The first run makes the invite code; later runs keep it. */
export function mergeSettings(saved, flags = {}) {
  const port = Number(flags.port ?? saved.port ?? PILOT_PORT);
  return {
    name: String(flags.name ?? saved.name ?? '').trim(),
    contact: String(flags.contact ?? saved.contact ?? '').trim(),
    port,
    backups: flags.backups ? path.resolve(flags.backups) : saved.backups || null,
    inviteCode: flags['new-invite'] || !saved.inviteCode ? newInviteCode() : saved.inviteCode
  };
}

export const isContact = (s) => /^https?:\/\/\S+$/i.test(s) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** Creators agree to a privacy policy that names who runs this copy, so it can't start without them. */
export function settingsProblems(s) {
  const problems = [];
  if (!s.name) problems.push('--name: who runs this pilot, shown on the privacy policy');
  if (!isContact(s.contact)) problems.push('--contact: an email address or web page (https://…) for questions, shown on the privacy policy');
  if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) problems.push('--port: a number from 1 to 65535');
  return problems;
}

export const pilotPaths = (home, settings = {}) => ({ data: path.join(home, 'data'), backups: settings.backups || path.join(home, 'backups') });

/**
 * The environment the server runs with. Your .env still chooses the providers (keys, models), but nothing in it
 * can loosen what protects a shared copy: accounts, invites, HTTPS-only cookies and listening on this computer only.
 */
export function pilotEnv(home, settings, env = process.env) {
  const { data, backups } = pilotPaths(home, settings);
  // Google sends people back to one registered address. Without a public one, connecting could only fail.
  const google = /^https:\/\//i.test(env.GOOGLE_REDIRECT_URI || '') ? {} : { GOOGLE_CLIENT_ID: '' };
  return {
    ...env, ...google,
    NODE_ENV: 'production',
    AUTH: 'on', SIGNUP: 'invite', INVITE_CODE: settings.inviteCode,
    COOKIE_SECURE: 'true', TRUST_PROXY: '1', HOST: '127.0.0.1', PORT: String(settings.port),
    DATA_DIR: data, BACKUP_DIR: backups,
    OPERATOR_NAME: settings.name, PRIVACY_CONTACT: settings.contact
  };
}

export const BACKUP_EVERY_MS = 24 * 60 * 60 * 1000;

/** True when the newest finished backup is a day old, or there is none. */
export function backupDue(outRoot, now = Date.now()) {
  const taken = fs.existsSync(outRoot) ? fs.readdirSync(outRoot).map(takenAt).filter((t) => t !== null) : [];
  return !taken.length || now - Math.max(...taken) >= BACKUP_EVERY_MS;
}

/** The synced folder a path is in, if any: creators' transcripts would be uploaded there too. */
export const syncedFolder = (p) => /(?:^|[\\/])(OneDrive(?: - [^\\/]+)?|Dropbox|Google Drive|iCloud ?Drive)(?=[\\/]|$)/i.exec(p)?.[1] ?? null;
