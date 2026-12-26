// Accounts, sessions and the request guards that sit in front of every API route.
//
// With AUTH off (the default, a single-user local app) every request acts as the built-in local user, and two
// guards still apply: state-changing requests must carry the X-CreateNova header (so another website can't
// drive the API from a visitor's browser), and the Host must be a loopback name (so DNS rebinding can't either).
// With AUTH on, requests need a session cookie, and every row is owned by an account.

import { scrypt as scryptCb, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { isIPv6 } from 'node:net';
import express from 'express';
import rateLimit from 'express-rate-limit';
import fs from 'node:fs';
import path from 'node:path';
import { HttpError, badRequest, conflict } from './lib/errors.js';
import { readableCode } from './lib/codes.js';
import { LOCAL_USER_ID } from './db.js';
import { createDemoProject } from './demo.js';
import { POLICY_VERSION } from './privacy.js';

const scrypt = promisify(scryptCb);

// scrypt cost: N=2^15, r=8 (32 MiB per hash). Parameters are stored with each hash, so they can be raised later.
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keylen: 32 };
export const SESSION_COOKIE = 'cn_session';
export const CSRF_HEADER = 'x-createnova';
const SESSION_TTL_MS = 14 * 24 * 3600 * 1000;
const EXTEND_AFTER_MS = 3600 * 1000; // slide the expiry at most once an hour
export const PASSWORD_MIN = 10;
const PASSWORD_MAX = 200;
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

// A short list of passwords that pass a length rule and are still guessed first.
const COMMON = new Set(['password123', 'password1234', '1234567890', '12345678910', 'qwertyuiop', 'iloveyou123', 'administrator', 'letmein123',
  'welcome123', 'passw0rd123', 'qwerty12345', 'abc1234567', 'youtube123', 'createnova', 'createnova1']);

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password, stored) {
  const [alg, N, r, p, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(hash, 'base64url');
  const key = await scrypt(password, Buffer.from(salt, 'base64url'), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(key, expected);
}

// Compared against when the email is unknown, so a wrong email takes as long as a wrong password.
let dummyHash;
const dummy = async () => (dummyHash ??= await hashPassword(randomBytes(12).toString('hex')));

export function passwordProblem(password, email = '') {
  if (typeof password !== 'string') return 'Enter a password';
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters`;
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || (email && lower.includes(email.split('@')[0].toLowerCase()) && email.split('@')[0].length >= 4)) return 'That password is too easy to guess';
  return null;
}

export function normalizeEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/**
 * For whoever runs the server (scripts/reset-password.mjs), never a route: the app sends no email, so it can't check
 * that a request really comes from the account's owner. Replaces the password with a random one and ends every
 * session. Null when no account has that email.
 */
export async function resetPassword(store, email) {
  const creds = store.getCredentials(email);
  if (!creds) return null;
  const password = readableCode();
  store.setPassword(creds.user.id, await hashPassword(password));
  return { password, signedOut: store.deleteSessions(creds.user.id) };
}

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/**
 * The rate-limit key for an address. One IPv6 connection usually has a whole /64 to itself, so a limit keyed on the
 * full address could be dodged by changing the last 64 bits on every try: IPv6 is keyed on its /64.
 */
export function ipKey(ip) {
  let addr = String(ip || '').replace(/%.*$/, '').toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(addr);
  if (mapped) return mapped[1];
  if (!isIPv6(addr)) return addr;
  // An IPv4 tail (64:ff9b::1.2.3.4) becomes two groups, then "::" opens up to the zero groups it stands for.
  addr = addr.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) => `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`);
  const [head, tail] = addr.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = addr.includes('::') ? [...left, ...Array(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    // Another app on the same host can set a cookie that isn't valid percent-encoding: skip it, don't fail the request.
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* not ours */ }
  }
  return out;
}

function sessionCookie(value, { secure, maxAgeMs }) {
  return [`${SESSION_COOKIE}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', secure ? 'Secure' : null,
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`].filter(Boolean).join('; ');
}

/**
 * Guards for every /api request: Host check (local mode), CSRF header on writes, and who the user is.
 * Sets req.user (or leaves it null in AUTH mode without a valid session).
 */
export function guard({ store, config }) {
  return (req, res, next) => {
    if (!config.auth && config.checkHost) {
      const host = String(req.headers.host || '').replace(/:\d+$/, '').toLowerCase();
      if (!LOOPBACK.has(host) && !config.allowedHosts.includes(host)) {
        return next(new HttpError(421, 'bad_host', 'This local app only answers to localhost. Set ALLOWED_HOSTS, or turn on AUTH for a shared deployment.'));
      }
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers[CSRF_HEADER] !== '1') {
      return next(new HttpError(403, 'csrf', 'Missing X-CreateNova header. Requests that change data must come from the app.'));
    }
    if (!config.auth) {
      req.user = { id: LOCAL_USER_ID, isLocal: true };
      return next();
    }
    req.user = null;
    const token = cookies(req)[SESSION_COOKIE];
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      const id = sha256(token);
      const session = store.getSession(id);
      if (session && Date.parse(session.expiresAt) > Date.now()) {
        req.user = store.getUser(session.userId);
        req.sessionId = id;
        if (Date.now() - Date.parse(session.lastSeenAt) > EXTEND_AFTER_MS) {
          store.extendSession(id, SESSION_TTL_MS);
          res.append('Set-Cookie', sessionCookie(token, { secure: config.secureCookies, maxAgeMs: SESSION_TTL_MS }));
        }
      } else if (session) {
        store.deleteSession(id);
      }
    }
    next();
  };
}

// The only API reads a browser makes by itself, as a link, an <img> or a redirect back from Google. None of them
// spends quota or starts work, and a page on another site can't read what they return.
const BROWSER_READS = [/^\/health$/, /^\/exports\/[^/]+\/(files\/[^/]+|bundle\.zip)$/, /^\/google\/callback$/];

/**
 * Reads must come from the app too. Some GETs spend the YouTube budget (a search costs 100 units), and another
 * website can send a GET from a visitor's browser with a plain link or image, which can't carry the X-CreateNova
 * header. Browsers also say where a request came from (Sec-Fetch-Site), so a same-origin request passes without it.
 */
export function appReads(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const site = req.headers['sec-fetch-site'];
  if (req.headers[CSRF_HEADER] === '1' || site === 'same-origin' || site === 'none' || BROWSER_READS.some((re) => re.test(req.path))) return next();
  next(new HttpError(403, 'csrf', 'Missing X-CreateNova header. Requests must come from the app.'));
}

/**
 * With accounts on, YouTube's developer policies (III.A.2) require agreeing to the privacy policy before using
 * the app. An account that hasn't agreed to the current version can still sign out, read /auth/me and agree.
 */
export function requirePolicy(config) {
  return (req, res, next) => {
    if (!config.auth || req.user?.policyVersion === POLICY_VERSION) return next();
    next(new HttpError(403, 'policy_required', 'Agree to the privacy policy and terms to continue.'));
  };
}

/** Everything except health and the sign-in routes needs a user. */
export function requireUser(req, res, next) {
  if (req.user) return next();
  next(new HttpError(401, 'unauthenticated', 'Sign in to continue.'));
}

export function authRouter({ store, config, log, dataDir, connection }) {
  const r = express.Router();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, limit: config.authAttemptsPer15Min, standardHeaders: 'draft-7', legacyHeaders: false, keyGenerator: (req) => ipKey(req.ip),
    handler: (req, res) => res.status(429).json({ error: { code: 'rate_limited', message: 'Too many attempts. Wait a few minutes and try again.' } })
  });

  const startSession = (res, user) => {
    const token = randomBytes(32).toString('base64url');
    store.createSession(sha256(token), user.id, SESSION_TTL_MS);
    store.touchLogin(user.id);
    res.append('Set-Cookie', sessionCookie(token, { secure: config.secureCookies, maxAgeMs: SESSION_TTL_MS }));
  };
  const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, createdAt: u.createdAt, pilotOptIn: u.pilotOptIn,
    policyAccepted: u.policyVersion === POLICY_VERSION });
  const needsAuthMode = (req, res, next) => (config.auth ? next() : next(new HttpError(404, 'not_found', 'Accounts are off. Start with AUTH=on to use them.')));

  r.get('/auth/me', (req, res) => {
    if (!config.auth) return res.json({ auth: false, user: null });
    // Not signed in is an ordinary answer here, not an error: the app asks this on every load.
    res.json({ auth: true, user: req.user ? publicUser(req.user) : null, signup: config.signup, policyVersion: POLICY_VERSION });
  });

  r.post('/auth/signup', needsAuthMode, limiter, async (req, res) => {
    const { email: rawEmail, password, name, invite, agree } = req.body || {};
    const email = normalizeEmail(rawEmail);
    if (!email) throw badRequest('Enter a valid email address');
    const problem = passwordProblem(password, email);
    if (problem) throw badRequest(problem);
    if (config.signup === 'closed') throw new HttpError(403, 'signup_closed', 'Sign-ups are closed on this server.');
    if (agree !== true) throw badRequest('Agree to the privacy policy and terms to create an account.');
    // Digests are equal-length whatever was typed, so the comparison neither throws nor reveals the code's length.
    if (config.signup === 'invite' && (typeof invite !== 'string' || !config.inviteCode
      || !timingSafeEqual(createHash('sha256').update(invite).digest(), createHash('sha256').update(config.inviteCode).digest()))) {
      throw new HttpError(403, 'invite_required', 'That invite code is not valid.');
    }
    // Hash before the check, so nothing awaits between "is the email free?" and creating the account:
    // two sign-ups with the same email at once then get one account and one clear "already exists".
    const passwordHash = await hashPassword(password);
    if (store.getCredentials(email)) throw conflict('An account with that email already exists. Sign in instead.');
    const first = store.countAccounts() === 0;
    const user = store.createUser({ email, name: String(name ?? '').trim().slice(0, 80), passwordHash, policyVersion: POLICY_VERSION });
    const claimed = first ? store.claimLocalData(user.id) : 0;
    if (!claimed && config.seedDemo) createDemoProject(store, user.id, { assetsDir: path.join(dataDir, 'assets') });
    log.info('account created', { first, claimed });
    startSession(res, user);
    res.status(201).json({ user: publicUser(user), claimed });
  });

  r.post('/auth/login', needsAuthMode, limiter, async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, PASSWORD_MAX) : '';
    const creds = email && store.getCredentials(email);
    const ok = creds ? await verifyPassword(password, creds.passwordHash) : (await verifyPassword(password, await dummy()), false);
    if (!ok) throw new HttpError(401, 'bad_credentials', 'Email or password is incorrect.');
    if (req.sessionId) store.deleteSession(req.sessionId); // a fresh session id on every sign-in
    startSession(res, creds.user);
    res.json({ user: publicUser(creds.user) });
  });

  r.post('/auth/logout', needsAuthMode, (req, res) => {
    if (req.sessionId) store.deleteSession(req.sessionId);
    res.append('Set-Cookie', sessionCookie('', { secure: config.secureCookies, maxAgeMs: 0 }));
    res.status(204).end();
  });

  r.post('/auth/agree', needsAuthMode, requireUser, (req, res) => {
    if (req.body?.version !== POLICY_VERSION) throw badRequest('That is not the current version of the privacy policy. Reload and read it again.');
    res.json({ user: publicUser(store.acceptPolicy(req.user.id, POLICY_VERSION)) });
  });

  // Consent to the pilot report: counts and rule names only, never titles, transcripts or images.
  r.post('/auth/pilot', needsAuthMode, requireUser, (req, res) => {
    if (typeof req.body?.optIn !== 'boolean') throw badRequest('optIn must be true or false');
    res.json({ user: publicUser(store.setPilotOptIn(req.user.id, req.body.optIn)) });
  });

  r.post('/auth/password', needsAuthMode, requireUser, limiter, async (req, res) => {
    const { current, next: nextPassword } = req.body || {};
    const creds = store.getCredentials(req.user.email);
    if (!creds || !(await verifyPassword(String(current ?? ''), creds.passwordHash))) throw new HttpError(401, 'bad_credentials', 'Your current password is incorrect.');
    const problem = passwordProblem(nextPassword, req.user.email);
    if (problem) throw badRequest(problem);
    store.setPassword(req.user.id, await hashPassword(nextPassword));
    const ended = store.deleteSessions(req.user.id, { except: req.sessionId });
    res.json({ signedOutElsewhere: ended });
  });

  // Deleting an account deletes everything it owns, files included. The password is asked for again.
  r.delete('/auth/account', needsAuthMode, requireUser, limiter, async (req, res) => {
    const creds = store.getCredentials(req.user.email);
    if (!creds || !(await verifyPassword(String(req.body?.password ?? ''), creds.passwordHash))) throw new HttpError(401, 'bad_credentials', 'Your password is incorrect.');
    const files = store.ownedFiles(req.user.id);
    // A connected YouTube account is disconnected first, so the access is revoked at Google too.
    if (connection) await connection.disconnect(req.user.id);
    store.deleteUser(req.user.id);
    const used = store.filesInUse();
    for (const f of files.assets) if (!used.has(f)) fs.rmSync(path.join(dataDir, 'assets', f), { force: true });
    for (const p of files.projects) fs.rmSync(path.join(dataDir, 'exports', p), { recursive: true, force: true });
    log.info('account deleted', { projects: files.projects.length });
    res.append('Set-Cookie', sessionCookie('', { secure: config.secureCookies, maxAgeMs: 0 }));
    res.status(204).end();
  });

  return r;
}
