#!/usr/bin/env node
// Browser end-to-end test over the Chrome DevTools Protocol, with no Puppeteer or Playwright.
// Starts the app against a temp data dir and a headless Chrome/Edge, walks the full creator
// flow, fails on any console error, and saves screenshots to e2e-artifacts/.
//
//   npm run e2e                 (CHROME_PATH=/path/to/chrome to choose a browser)

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { makePng } from '../test/helpers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'e2e-artifacts');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'createnova-e2e-'));
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });

const children = [];
// Stops the browser and server, then removes the run's data and browser profile (tens of MB a run).
const cleanup = () => {
  for (const c of children) { try { c.kill(); } catch { /* already gone */ } }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* the browser may still hold a file; the OS clears temp eventually */ }
};
process.on('exit', cleanup);

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (!found) throw new Error('No Chrome or Edge found. Set CHROME_PATH.');
  return found;
}

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHttp(url, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    try { const r = await fetch(url); if (r.ok) return r; } catch { /* not up yet */ }
    await sleep(150);
  }
  throw new Error(`timed out waiting for ${url}`);
}

// ---------- boot ----------
// A stand-in for Google, so the YouTube Analytics connection runs its real flow in the browser: the consent screen
// sends straight back with a code, the token endpoint checks the PKCE verifier, and the APIs answer for a
// fictional channel whose newest upload is the demo video the project gets linked to.
const google = { challenge: null, revoked: 0 };
let googlePort = 0; // set once the stand-in is listening; it starts before the other ports are picked, so none can collide with it
const HOUR = 3_600_000;
const googleUploads = [['cnDemoOwn01', 30 * HOUR], ['cnE2eOld0001', 9 * 24 * HOUR], ['cnE2eOld0002', 16 * 24 * HOUR], ['cnE2eOld0003', 23 * 24 * HOUR]]
  .map(([videoId, age], i) => ({ videoId, title: `E2E upload ${i + 1}`, publishedAt: new Date(Date.now() - age).toISOString() }));
const googleServer = http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${googlePort}`);
  const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  let raw = '';
  req.on('data', (d) => { raw += d; });
  req.on('end', () => {
    const form = Object.fromEntries(new URLSearchParams(raw));
    if (url.pathname === '/auth') {
      google.challenge = url.searchParams.get('code_challenge');
      const back = new URL(url.searchParams.get('redirect_uri'));
      back.searchParams.set('code', 'e2e-code');
      back.searchParams.set('state', url.searchParams.get('state'));
      res.writeHead(302, { Location: back.toString() }); res.end(); return;
    }
    if (url.pathname === '/token') {
      if (form.grant_type === 'authorization_code') {
        const ok = form.code === 'e2e-code' && crypto.createHash('sha256').update(form.code_verifier || '').digest('base64url') === google.challenge;
        return ok ? send(200, { access_token: 'e2e-access', refresh_token: 'e2e-refresh', scope: 'https://www.googleapis.com/auth/yt-analytics.readonly https://www.googleapis.com/auth/youtube.readonly' })
          : send(400, { error: 'invalid_grant' });
      }
      return send(200, { access_token: 'e2e-access' });
    }
    if (url.pathname === '/revoke') { google.revoked++; return send(200, {}); }
    if (req.headers.authorization !== 'Bearer e2e-access') return send(401, { error: { message: 'no token' } });
    if (url.pathname === '/data/channels') return send(200, { items: [{ id: 'UCcnE2eGoogleChannel01', snippet: { title: 'Demo creator (e2e)' }, contentDetails: { relatedPlaylists: { uploads: 'UUe2e' } } }] });
    if (url.pathname === '/data/playlistItems') return send(200, { items: googleUploads.map((v) => ({ snippet: { title: v.title, publishedAt: v.publishedAt }, contentDetails: { videoId: v.videoId, videoPublishedAt: v.publishedAt } })) });
    if (url.pathname === '/data/videos') return send(200, { items: url.searchParams.get('id').split(',').map((id) => ({ id })) });
    if (url.pathname === '/analytics/reports') {
      const rows = [];
      for (let t = Date.parse(url.searchParams.get('startDate')), i = 0; t <= Date.parse(url.searchParams.get('endDate')); t += 24 * HOUR, i++) {
        rows.push([new Date(t).toISOString().slice(0, 10), 900 - i * 60, 2400, 212, 44.0]);
      }
      return send(200, { columnHeaders: ['day', 'views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage'].map((name) => ({ name })), rows });
    }
    send(404, { error: { message: 'no route' } });
  });
});
await new Promise((r) => googleServer.listen(0, '127.0.0.1', r));
googlePort = googleServer.address().port;
googleServer.unref();
const appPort = await freePort();
const g = `http://127.0.0.1:${googlePort}`;
const googleEnv = { PRIVACY_CONTACT: 'privacy@example.test', GOOGLE_CLIENT_ID: 'e2e-client', GOOGLE_CLIENT_SECRET: 'e2e-secret', GOOGLE_TOKEN_KEY: crypto.randomBytes(32).toString('base64'),
  GOOGLE_AUTH_URL: `${g}/auth`, GOOGLE_TOKEN_URL: `${g}/token`, GOOGLE_REVOKE_URL: `${g}/revoke`, GOOGLE_DATA_URL: `${g}/data`, GOOGLE_ANALYTICS_URL: `${g}/analytics` };

const server = spawn(process.execPath, ['server/main.js'], { cwd: root, env: { ...process.env, PORT: String(appPort), DATA_DIR: path.join(tmp, 'data'), OPENAI_API_KEY: '', TEXT_PROVIDER: 'fixture', IMAGE_PROVIDER: 'fixture', ...googleEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
children.push(server);
let serverLog = '';
server.stdout.on('data', (d) => { serverLog += d; });
server.stderr.on('data', (d) => { serverLog += d; });
const appUrl = `http://127.0.0.1:${appPort}/`;
let authUrl = null;
await waitHttp(`${appUrl}api/health`);

// The browser picks its own debugging port (0) and writes it to DevToolsActivePort in the profile: a port picked
// here and released could be handed to something else before the browser binds it, which is what happened on CI.
const profile = path.join(tmp, 'profile');
// WebGL in software (SwiftShader), the same on every machine: the photo cut-out needs WebGL, and CI has no GPU.
const browser = spawn(findBrowser(), ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  ...(process.env.CI ? ['--no-sandbox'] : []), 'about:blank'], { stdio: 'ignore' });
children.push(browser);
async function devToolsPort(timeout = 15000) {
  const file = path.join(profile, 'DevToolsActivePort');
  for (const end = Date.now() + timeout; Date.now() < end; await sleep(150)) {
    const port = Number(fs.existsSync(file) && fs.readFileSync(file, 'utf8').split('\n')[0]);
    if (port > 0) return port;
  }
  throw new Error('timed out waiting for the browser to open its debugging port');
}
const cdpPort = await devToolsPort();
await waitHttp(`http://127.0.0.1:${cdpPort}/json/version`);

// ---------- CDP client ----------
const page = (await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json()).find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', j, { once: true }); });
let seq = 0;
const pending = new Map();
const problems = [];
ws.addEventListener('message', (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.exceptionThrown') problems.push(`exception: ${msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text}`);
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(msg.params.type)) problems.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') problems.push(`log: ${msg.params.entry.text} ${msg.params.entry.url || ''}`);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const n = ++seq;
  pending.set(n, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
  ws.send(JSON.stringify({ id: n, method, params }));
});
async function ev(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`eval failed: ${expression.slice(0, 120)}\n${r.exceptionDetails.exception?.description}`);
  return r.result.value;
}
async function waitFor(expression, label, timeout = 10000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await ev(`(async () => Boolean(await (${expression})))()`).catch(() => false)) return;
    await sleep(100);
  }
  await shot(`FAILED-${label.replace(/\W+/g, '-')}`);
  throw new Error(`timed out waiting for: ${label}`);
}
async function shot(name) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(outDir, `${name}.png`), Buffer.from(data, 'base64'));
  if (!name.startsWith('FAILED')) await audit(name);
}

// ---------- accessibility audit ----------
// Runs in the page on every screen the scenario photographs. Checks what can be checked mechanically
// and reliably: names for controls, alt text, labelled canvases, unique ids, one h1 and no skipped
// heading levels, and WCAG AA text contrast against the actual composited background. It is not a
// substitute for testing with a screen reader, and the docs say so.
const AUDIT = `(() => {
  const issues = [];
  const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('[aria-hidden="true"], [hidden], dialog:not([open])');
  const describe = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0, 2).join('.') : '') + ' "' + (el.textContent || el.value || '').trim().slice(0, 30) + '"';
  const byIds = (ids) => (ids || '').split(/\\s+/).map((id) => document.getElementById(id)?.textContent.trim() || '').join(' ').trim();
  const name = (el) => (el.getAttribute('aria-label') || '').trim() || byIds(el.getAttribute('aria-labelledby'))
    || (el.labels && [...el.labels].map((l) => l.textContent.trim()).join(' ').trim()) || (el.getAttribute('title') || '').trim()
    || (['BUTTON', 'A', 'SUMMARY', 'OPTION'].includes(el.tagName) ? (el.textContent.trim() || [...el.querySelectorAll('img[alt]')].map((i) => i.alt).join(' ').trim()) : '');

  for (const el of document.querySelectorAll('input:not([type=hidden]), select, textarea, button, a[href], [role=button], [role=tab], [role=switch], summary')) {
    if (visible(el) && !name(el)) issues.push('no accessible name: ' + describe(el));
  }
  for (const img of document.querySelectorAll('img')) if (visible(img) && !img.hasAttribute('alt')) issues.push('img without alt: ' + img.src.slice(-40));
  for (const c of document.querySelectorAll('canvas')) if (visible(c) && !name(c) && c.getAttribute('aria-hidden') !== 'true') issues.push('canvas without a label: ' + describe(c));
  const ids = {};
  for (const el of document.querySelectorAll('[id]')) ids[el.id] = (ids[el.id] || 0) + 1;
  for (const [id, n] of Object.entries(ids)) if (n > 1) issues.push('duplicate id #' + id + ' x' + n);

  const heads = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].filter(visible);
  const h1s = heads.filter((x) => x.tagName === 'H1').length;
  if (h1s !== 1) issues.push(h1s + ' visible h1 elements (want exactly 1)');
  let last = 0;
  for (const hd of heads) {
    const lvl = Number(hd.tagName[1]);
    if (last && lvl > last + 1) issues.push('heading skips a level: h' + last + ' -> ' + describe(hd));
    last = lvl;
  }

  const rgba = (s) => { const m = s.match(/rgba?\\(([^)]+)\\)/); if (!m) return null; const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; };
  const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const over = (top, under) => { const a = top[3]; return [0, 1, 2].map((i) => top[i] * a + under[i] * (1 - a)).concat(1); };
  const background = (el) => {
    const layers = [];
    for (let n = el; n; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.backgroundImage !== 'none') return null; // gradient or image: can't judge reliably
      const c = rgba(cs.backgroundColor);
      if (c && c[3] > 0) { layers.push(c); if (c[3] === 1) break; }
    }
    return layers.reduceRight((acc, c) => over(c, acc), [255, 255, 255, 1]);
  };
  const seen = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el) || el.closest('canvas, svg, option')) continue;
    if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
    if (el.disabled || el.closest('[disabled], [aria-disabled="true"]')) continue; // WCAG exempts inactive controls
    const cs = getComputedStyle(el);
    if (Number(cs.opacity) < 1) continue;
    const bg = background(el);
    const fg = rgba(cs.color);
    if (!bg || !fg) continue;
    const L1 = lum(over(fg, bg)), L2 = lum(bg);
    const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    const size = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
    const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    if (ratio < need) {
      const key = cs.color + '|' + bg.join(',') + '|' + need;
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push('contrast ' + ratio.toFixed(2) + ' < ' + need + ': ' + describe(el) + ' (' + cs.color + ' on rgb(' + bg.slice(0, 3).map(Math.round).join(',') + '))');
    }
  }
  return issues;
})()`;
const a11y = [];
async function audit(screen) {
  for (const issue of await ev(AUDIT)) a11y.push(`${screen}: ${issue}`);
}
async function tabThrough(screen, presses = 25) {
  const seen = [];
  for (let i = 0; i < presses; i++) {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    const f = await ev(`(() => { const el = document.activeElement; if (!el || el === document.body) return null;
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      return { what: el.tagName.toLowerCase() + ' "' + (el.getAttribute('aria-label') || el.textContent || el.value || '').trim().slice(0, 30) + '"',
        ring: (cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0) || cs.boxShadow !== 'none', onScreen: r.width > 0 && r.height > 0 }; })()`);
    if (!f) continue;
    seen.push(f.what);
    if (!f.ring) a11y.push(`${screen}: focus not visible on ${f.what}`);
    if (!f.onScreen) a11y.push(`${screen}: focus went to something invisible: ${f.what}`);
  }
  return seen;
}
const click = (selector, text) => ev(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => ${text ? `e.textContent.includes(${JSON.stringify(text)})` : 'true'}); if (!el) throw new Error('not found: ' + ${JSON.stringify(`${selector} ${text || ''}`)}); el.click(); return true; })()`);
/** Answers "What kind of video is it?", which every new project starts with. */
const pickType = async (type) => {
  await waitFor(`!!document.querySelector('dialog[open] .choice-tile[data-type="${type}"]')`, 'video type asked');
  await ev(`document.querySelector('dialog[open] .choice-tile[data-type="${type}"]').click()`);
};
const projectJson = () => ev(`(async () => (await (await fetch('/api/projects/' + location.hash.split('/')[2])).json()))()`);
async function setFiles(selector, files) {
  const { root: doc } = await send('DOM.getDocument', { depth: -1, pierce: true });
  const { nodeId } = await send('DOM.querySelector', { nodeId: doc.nodeId, selector });
  await send('DOM.setFileInputFiles', { nodeId, files });
}
let step = 0;
const ok = (s) => console.log(`✔ ${String(++step).padStart(2)} ${s}`);

// ---------- scenario ----------
try {
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('DOM.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });

  await send('Page.navigate', { url: appUrl });
  await waitFor(`document.querySelector('.hero') && document.getElementById('mode-badge').textContent.includes('Demo mode')`, 'home');
  await shot('01-home');
  const homeTabs = await tabThrough('01-home', 12);
  ok(`home renders in demo mode; keyboard reaches ${homeTabs.length} controls, each with a visible focus ring`);
  await ev(`document.activeElement?.blur()`);

  await waitFor(`document.querySelectorAll('.project-card').length >= 1`, 'seeded project');
  await ev(`document.querySelector('.project-card .pc-link').click()`);
  await waitFor(`document.querySelectorAll('.option canvas').length === 3 && document.querySelector('.editor canvas')`, 'package view');
  const chips = await ev(`[...document.querySelectorAll('[data-chip]')].map(e => e.textContent)`);
  if (!chips.some((c) => c.includes('unsupported'))) throw new Error(`expected an unsupported promise, got ${chips}`);
  ok(`seeded project flags option 3: ${JSON.stringify(chips)}`);

  await ev(`document.querySelectorAll('.option')[2].click()`);
  await waitFor(`document.querySelector('.inspector .flag.error .ev-link')`, 'flag with evidence');
  await ev(`document.querySelector('.inspector .flag.error .ev-link').click()`);
  await waitFor(`document.querySelector('.inspector .segment.hl')`, 'evidence highlighted');
  await shot('02-flagged');

  // A verdict on a flag, with a reason, survives a reload. Only a hash of the flag and the rule reach the server.
  await waitFor(`document.querySelector('.inspector .flag.error .verdict-btn:not([disabled])')`, 'verdict buttons ready');
  await click('.inspector .flag.error .verdict-btn', 'Not a problem');
  await waitFor(`document.querySelector('.inspector .flag.error .verdict-btn[aria-pressed="true"]')?.textContent === 'Not a problem'`, 'verdict pressed');
  await click('.inspector .flag.error .reasons .chip-btn', 'fair framing');
  await waitFor(`document.querySelector('.inspector .flag.error .reasons [aria-pressed="true"]')?.textContent.includes('fair framing')`, 'reason pressed');
  await shot('02b-verdict');
  // Mark the old page so the wait below can't pass on it before the reload replaces it.
  await ev(`window.__beforeReload = true`);
  await send('Page.reload');
  await waitFor(`!window.__beforeReload && document.querySelectorAll('.option canvas').length === 3 && document.querySelector('.editor canvas')`, 'package view after reload');
  await ev(`document.querySelectorAll('.option')[2].click()`);
  await waitFor(`document.querySelector('.inspector .flag.error .verdict-btn[aria-pressed="true"]')?.textContent === 'Not a problem'
    && document.querySelector('.inspector .flag.error .reasons [aria-pressed="true"]')?.textContent.includes('fair framing')`, 'verdict kept after reload');
  ok('a flag marked "Not a problem", with a reason, is still marked after a reload');

  await click('.inspector .flag.error button.primary', 'Apply');
  await waitFor(`document.querySelectorAll('.option textarea')[2].value.includes('3 Budget')`, 'title fixed');
  await click('.inspector .flag.error button.primary', 'Apply');
  await waitFor(`!document.querySelector('.inspector .flag.error')`, 'all errors fixed');
  await waitFor(`document.querySelector('[data-save]').textContent.startsWith('Saved ·')`, 'autosaved');
  ok('evidence link highlights the passage; both one-click fixes applied and saved');

  // Editor drag + undo, verified against the server.
  const textOf = async () => (await projectJson()).variants[2].layers.layers.find((l) => l.type === 'text');
  const xOf = async () => (await textOf()).x;
  const grab = await textOf(); // grab the headline where it is: 60 px in, half a line down
  const before = grab.x;
  const rect = await ev(`(() => { const r = document.querySelector('.editor canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const sx = rect.x + rect.w * ((grab.x + 60) / 1280);
  const sy = rect.y + rect.h * ((grab.y + grab.fontSize / 2) / 720);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: sx, y: sy, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx + i * 12, y: sy - i * 10, button: 'left' });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: sx + 96, y: sy - 80, button: 'left', clickCount: 1 });
  await waitFor(`!document.querySelector('.editor-tools button[title^="Undo"]').disabled`, 'undo enabled');
  await sleep(900);
  await waitFor(`document.querySelector('[data-save]').textContent.startsWith('Saved ·')`, 'drag saved');
  const moved = await xOf();
  await ev(`document.querySelector('.editor-tools button[title^="Undo"]').click()`);
  await sleep(900);
  await waitFor(`document.querySelector('[data-save]').textContent.startsWith('Saved ·')`, 'undo saved');
  const undone = await xOf();
  if (moved === before || undone !== before) throw new Error(`drag/undo failed: ${before} -> ${moved} -> ${undone}`);
  ok(`editor drag moved text ${before}→${moved}, undo restored ${undone}, both persisted`);

  // New take for one option only.
  const titlesBefore = await ev(`[...document.querySelectorAll('.option textarea')].map(t => t.value)`);
  await ev(`document.querySelectorAll('.option')[0].querySelector('button').click()`);
  await waitFor(`document.querySelector('dialog[open]')`, 'confirm');
  await click('dialog[open] button', 'Generate');
  await waitFor(`document.querySelectorAll('.option textarea').length === 3 && document.querySelectorAll('.option textarea')[0].value !== ${JSON.stringify(titlesBefore[0])}`, 'option 1 regenerated');
  const titlesAfter = await ev(`[...document.querySelectorAll('.option textarea')].map(t => t.value)`);
  if (titlesAfter[1] !== titlesBefore[1] || titlesAfter[2] !== titlesBefore[2]) throw new Error('other options changed');
  ok('new take regenerates option 1 only');

  // ---- Phase 2: brand kit, uploads, image layers ----
  const facePng = path.join(tmp, 'face.png');
  const photoPng = path.join(tmp, 'studio-photo.png');
  fs.copyFileSync(path.join(root, 'fixtures/demo-face.png'), facePng); // the demo presenter, uploaded again as "their" photo
  fs.writeFileSync(photoPng, makePng(1280, 720, [40, 90, 120]));

  await ev(`location.hash = location.hash.replace('/package', '/brand')`);
  await waitFor(`document.querySelectorAll('.preview canvas').length === 3`, 'brand view');
  await setFiles('#library-upload', [facePng, photoPng]);
  // The demo project starts with the demo presenter as its face; the two uploads join it.
  await waitFor(`document.querySelectorAll('.asset-grid .asset-tile').length === 3`, 'two uploads in library');
  await click('.seg button', 'My brand colours');
  await click('.font-option', 'Condensed');
  const faceBefore = (await projectJson()).project.brand.face?.assetId;
  await click('.main button', 'Replace photo');
  await waitFor(`document.querySelectorAll('dialog[open] .asset-thumb').length === 3`, 'picker');
  // The upload by name: the demo presenter already in the library is the same picture at the same size.
  await ev(`[...document.querySelectorAll('dialog[open] .asset-thumb')].find(b => b.title === 'face.png').click()`);
  await waitFor(`document.querySelector('.face-thumb')`, 'face chosen');
  // "Saved" may still be showing from the font change, so wait for the face itself to be stored.
  await waitFor(`(async () => (await (await fetch('/api/projects/' + location.hash.split('/')[2])).json()).project.brand.face?.assetId !== ${JSON.stringify(faceBefore)})()`, 'face saved');
  await waitFor(`document.querySelector('.main .status').textContent === 'Saved'`, 'brand saved');
  const savedBrand = (await projectJson()).project.brand;
  if (savedBrand.font !== 'condensed' || !savedBrand.palette || !savedBrand.face || savedBrand.face.assetId === faceBefore) throw new Error(`brand not saved: ${JSON.stringify(savedBrand)}`);
  await shot('03-brand');
  ok('brand kit: two uploads, brand colours, condensed font and face photo saved');

  await click('.main button', 'Apply to existing options');
  await waitFor(`document.querySelector('dialog[open]')`, 'apply confirm');
  await click('dialog[open] button.primary', 'Apply to');
  await waitFor(`document.querySelector('.toast')?.textContent.includes('Brand applied')`, 'applied');
  const branded = (await projectJson()).variants;
  if (!branded.every((v) => v.layers.layers.some((l) => l.role === 'face') && v.layers.layers.find((l) => l.type === 'text').font === 'condensed')) {
    throw new Error('brand not applied to every option');
  }
  if (branded[2].title !== 'I Tested 3 Budget Microphones Under $50') throw new Error('applying the brand changed the wording');
  ok('brand applied to all three options; wording untouched');

  await ev(`location.hash = location.hash.replace('/brand', '/package')`);
  await waitFor(`document.querySelectorAll('.layer-list li').length >= 3`, 'layer list');
  const layersBefore = await ev(`document.querySelectorAll('.layer-list .layer-pick').length`);
  await click('.editor-tools button', 'Add image');
  await waitFor(`document.querySelectorAll('dialog[open] .asset-thumb').length === 3`, 'image picker');
  await ev(`[...document.querySelectorAll('dialog[open] .asset-thumb')].find(b => b.querySelector('img').naturalWidth < b.querySelector('img').naturalHeight * 1.3).click()`);
  await waitFor(`document.querySelectorAll('.layer-list .layer-pick').length === ${layersBefore + 1}`, 'image layer added');
  await click('.editor-body button', 'Back');
  await click('.editor-tools button', 'Background');
  await waitFor(`document.querySelector('dialog[open]')`, 'background dialog');
  await click('dialog[open] button', 'Choose a photo');
  await waitFor(`document.querySelectorAll('dialog[open] .asset-thumb').length === 3`, 'background picker');
  await ev(`[...document.querySelectorAll('dialog[open] .asset-thumb')].find(b => b.querySelector('img').naturalWidth > b.querySelector('img').naturalHeight).click()`);
  await waitFor(`document.querySelector('.layer-list').textContent.includes('Background: photo')`, 'photo background');
  await sleep(900);
  await waitFor(`document.querySelector('[data-save]').textContent.startsWith('Saved ·')`, 'studio edits saved');
  const studio = (await projectJson()).variants.find((v) => v.layers.background.type === 'image');
  if (!studio || studio.layers.layers.filter((l) => l.type === 'image').length < 2) throw new Error('image layer or photo background not saved');
  await shot('04-studio');
  ok('editor: image layer added and reordered, photo background set, all saved');

  // Photo cut-out: the model runs in the browser, the person is saved as a transparent PNG with an outline
  // where they stood, and Undo brings the photo back.
  const presenter = path.join(tmp, 'presenter.jpg');
  fs.copyFileSync(path.join(root, 'test/fixtures/ai-presenter.jpg'), presenter);
  await click('.editor-tools button', 'Add image');
  await waitFor(`document.querySelectorAll('dialog[open] .asset-thumb').length === 3`, 'image picker (cut-out)');
  await setFiles('#asset-upload', [presenter]);
  await waitFor(`document.querySelectorAll('dialog[open] .asset-thumb').length === 4`, 'presenter uploaded');
  const presenterSrc = await ev(`new URL(document.querySelector('dialog[open] .asset-thumb img').src).pathname`);
  await ev(`document.querySelector('dialog[open] .asset-thumb').click()`);
  const editorLayers = async (label) => {
    await sleep(900);
    await waitFor(`document.querySelector('[data-save]').textContent.startsWith('Saved ·')`, label);
    const id = await ev(`document.querySelector('.editor-tools [data-version]').dataset.version`);
    return (await projectJson()).variants.find((v) => v.id === id).layers.layers;
  };
  const photoLayer = (await editorLayers('presenter saved')).find((l) => l.src === presenterSrc);
  if (!photoLayer) throw new Error('presenter layer not added');
  await waitFor(`!document.querySelector('.toast')`, 'earlier toasts gone', 15000);
  await click('button', 'Remove background');
  const statusNow = `[...document.querySelectorAll('.status.small')].map((s) => s.textContent).join(' | ')`;
  const started = await ev(statusNow);
  const doneOrToast = `[...document.querySelectorAll('.status')].some((s) => s.textContent.startsWith('Background removed')) || document.querySelector('.toast')`;
  try {
    await waitFor(doneOrToast, 'cut-out done', 60000);
  } catch (err) {
    throw new Error(`${err.message}; right after the click the status said: ${started || 'nothing'}; now: ${(await ev(statusNow)) || 'nothing'}`);
  }
  const toastText = await ev(`document.querySelector('.toast')?.textContent || ''`);
  if (toastText) throw new Error(`cut-out failed: ${toastText}`);
  const cut = (await editorLayers('cut-out saved')).find((l) => l.id === photoLayer.id);
  const inside = cut.x >= photoLayer.x && cut.y >= photoLayer.y && cut.x + cut.w <= photoLayer.x + photoLayer.w + 1 && cut.y + cut.h <= photoLayer.y + photoLayer.h + 1;
  if (!cut.src.endsWith('.png') || cut.outline?.width !== 12 || !inside) throw new Error(`cut-out not placed: ${JSON.stringify({ photoLayer, cut })}`);
  const alpha = await ev(`(async () => { const img = new Image(); img.src = ${JSON.stringify(cut.src)}; await img.decode(); const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const g = c.getContext('2d'); g.drawImage(img, 0, 0); const d = g.getImageData(0, 0, c.width, c.height).data; let clear = 0; for (let i = 3; i < d.length; i += 4) if (d[i] === 0) clear++; return clear / (d.length / 4); })()`);
  if (alpha < 0.15 || alpha > 0.85) throw new Error(`cut-out should be partly transparent, ${Math.round(alpha * 100)}% is`);
  await click('.editor-tools button', 'Undo');
  if ((await editorLayers('undo saved')).find((l) => l.id === photoLayer.id).src !== presenterSrc) throw new Error('undo did not bring the photo back');
  await click('.editor-tools button', 'Redo');
  await ev(`(() => { const s = document.querySelector('select[aria-label="Image glow"]'); s.value = 'soft'; s.dispatchEvent(new Event('change')); })()`);
  const savedCut = (await editorLayers('glow saved')).find((l) => l.id === photoLayer.id);
  if (savedCut.src !== cut.src || savedCut.glow?.size !== 24) throw new Error(`cut-out not saved with its glow: ${JSON.stringify(savedCut)}`);
  await shot('04b-cutout');
  ok(`photo cut-out: person kept (${Math.round((1 - alpha) * 100)}% of the crop), placed where they stood with an outline, Undo and Redo work, glow saved`);

  // Text that pops: a bundled font, a highlighted word that stays highlighted through an edit, a box, an effect
  // and a tilt, all saved; the font is loaded before anything is drawn with it.
  await ev(`[...document.querySelectorAll('.layer-list .layer-pick')].find((b) => b.querySelector('.kind')?.textContent === 'Text').click()`);
  await waitFor(`document.querySelectorAll('.word-pick').length > 0`, 'word buttons');
  const setSelect = (label, value) => ev(`(() => { const s = document.querySelector('select[aria-label="${label}"]'); s.value = '${value}'; s.dispatchEvent(new Event('change')); })()`);
  await setSelect('Font style', 'anton');
  const lastWord = await ev(`document.querySelectorAll('.word-pick').length - 1`);
  await ev(`document.querySelectorAll('.word-pick')[${lastWord}].click()`);
  await ev(`(() => { const i = document.querySelector('input[aria-label="Selected text"]'); i.focus(); i.value = 'SO ' + i.value; i.dispatchEvent(new Event('input')); })()`);
  await setSelect('Box behind the text', 'lines');
  await setSelect('Text effect', 'hard');
  await ev(`(() => { const r = document.querySelector('input[aria-label="Tilt in degrees"]'); r.value = '-5'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); })()`);
  const styled = (await editorLayers('text styles saved')).find((l) => l.type === 'text' && l.font === 'anton');
  const words = styled && styled.text.split(/\s+/).filter(Boolean);
  if (!styled || styled.highlight?.words.join() !== String(lastWord + 1) || words[0] !== 'SO' || styled.box?.style !== 'lines' || styled.effect !== 'hard' || styled.tilt !== -5) {
    throw new Error(`text styles not saved: ${JSON.stringify(styled)}`);
  }
  if (!(await ev(`document.querySelector('.word-pick[aria-pressed="true"]')?.textContent === ${JSON.stringify(words[lastWord + 1])}`))) throw new Error('the highlighted word button did not follow its word');
  if (!(await ev(`document.fonts.check('400 40px Anton', 'A')`))) throw new Error('Anton was not loaded');
  await shot('04c-text-styles');
  ok(`text styles: Anton, "${words[lastWord + 1]}" highlighted and still highlighted after a word was added before it, bars behind each line, hard shadow, -5° tilt, all saved`);

  // Shapes, stickers and layer tools: an arrow dragged near the left edge snaps onto it, turns and flips; a sticker
  // is duplicated and the copy hidden; the arrow is locked; the photo is brightened. All saved.
  const pickTile = async (label) => {
    await click('.editor-tools button', 'Shapes & stickers');
    await waitFor(`document.querySelector('dialog[open] .pick-tile')`, 'shape and sticker picker');
    await ev(`document.querySelector('dialog[open] .pick-tile[aria-label=${JSON.stringify(label)}]').click()`);
    await waitFor(`!document.querySelector('dialog[open]')`, 'picker closed');
  };
  await pickTile('Arrow');
  const arrow = (await editorLayers('arrow saved')).find((l) => l.type === 'shape' && l.shape === 'arrow');
  if (!arrow) throw new Error('arrow not added');
  const stage = await ev(`(() => { const r = document.querySelector('.editor canvas').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; })()`);
  const toScreen = (x, y) => ({ x: stage.x + stage.w * (x / 1280), y: stage.y + stage.h * (y / 720) });
  const from = toScreen(arrow.x + arrow.w / 2, arrow.y + arrow.h / 2);
  const to = toScreen(arrow.x + arrow.w / 2 - arrow.x + 6, arrow.y + arrow.h / 2 + 40); // 6 px short of the left edge
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 10; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + ((to.x - from.x) * i) / 10, y: from.y + ((to.y - from.y) * i) / 10, button: 'left' });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
  const slide = (label, value) => ev(`(() => { const r = document.querySelector('input[aria-label="${label}"]'); r.value = '${value}'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); })()`);
  await slide('Rotation in degrees', -30);
  await click('.turn-props button', 'Flip');
  await setSelect('Shape outline', 'thick');
  const turned = (await editorLayers('arrow moved and turned')).find((l) => l.id === arrow.id);
  if (turned.x !== 0 || turned.rotation !== -30 || turned.flip !== true || turned.outline?.width !== 20) throw new Error(`arrow not snapped, turned or flipped: ${JSON.stringify(turned)}`);
  await pickTile('Sticker 🔥');
  const stickerRows = `[...document.querySelectorAll('.layer-row .kind')].filter((k) => k.textContent === 'Sticker').length`;
  await waitFor(`${stickerRows} === 1`, 'sticker in the layer list');
  await click('.editor-body button', 'Duplicate');
  try {
    await waitFor(`${stickerRows} === 2`, 'sticker duplicated', 5000);
  } catch (err) {
    const state = await ev(`JSON.stringify({ rows: [...document.querySelectorAll('.layer-row')].map((r) => r.textContent), duplicate: [...document.querySelectorAll('.editor-body button')].filter((b) => b.textContent.includes('Duplicate')).map((b) => ({ text: b.textContent, disabled: b.disabled })), toast: document.querySelector('.toast')?.textContent })`);
    throw new Error(`${err.message}: ${state}`);
  }
  await ev(`document.querySelector('.layer-row .layer-pick[aria-pressed="true"]').parentElement.querySelector('[title="Hide"]').click()`);
  await ev(`[...document.querySelectorAll('.layer-row')].find((r) => r.querySelector('.kind').textContent === 'Arrow').querySelector('[title="Lock"]').click()`);
  await ev(`[...document.querySelectorAll('.layer-row')].find((r) => r.querySelector('.layer-name').textContent === ${JSON.stringify(`${savedCut.w}×${savedCut.h}`)}).querySelector('.layer-pick').click()`);
  await slide('Brightness', 120);
  const tooled = await editorLayers('layer tools saved');
  const stickers = tooled.filter((l) => l.type === 'sticker' && l.emoji === '🔥');
  if (stickers.length !== 2 || stickers.filter((l) => l.hidden).length !== 1) throw new Error(`sticker not duplicated and hidden: ${JSON.stringify(stickers)}`);
  if (!tooled.find((l) => l.id === arrow.id).locked) throw new Error('arrow not locked');
  if (tooled.find((l) => l.id === photoLayer.id).adjust?.brightness !== 120) throw new Error('photo brightness not saved');
  await click('.layer-row .layer-pick', 'Arrow');
  if (!(await ev(`[...document.querySelectorAll('.editor-body button')].find((b) => b.textContent === 'Remove').disabled`))) throw new Error('a locked layer can be removed');
  await shot('04d-shapes');
  ok('shapes and stickers: arrow snapped to the left edge, turned -30° and flipped; sticker duplicated and the copy hidden; arrow locked; photo brightened; all saved');

  // Templates: every layout drawn with this option's words; the ones that don't fit say why; one is applied,
  // saved with the option's own words, and Undo brings the layout back.
  await click('.editor-tools button', 'Templates');
  await waitFor(`document.querySelectorAll('dialog[open] .template-tile').length === 7`, 'template gallery');
  const tiles = await ev(`[...document.querySelectorAll('dialog[open] .template-tile')].map((b) => ({ name: b.querySelector('strong').textContent, disabled: b.disabled, note: b.querySelector('.small').textContent }))`);
  const off = tiles.filter((t) => t.disabled);
  if (off.map((t) => t.name).join() !== 'Big number,Versus' || !off.every((t) => /^Needs/.test(t.note))) throw new Error(`unexpected templates greyed out: ${JSON.stringify(tiles)}`);
  await sleep(500); // previews draw the photos as they load
  await shot('04e-templates');
  const textBefore = (await editorLayers('before template')).filter((l) => l.type === 'text').map((l) => l.text).join(' ');
  await ev(`[...document.querySelectorAll('dialog[open] .template-tile')].find((b) => b.querySelector('strong').textContent === 'Headline bar').click()`);
  const templated = await editorLayers('template saved');
  const headline = templated.find((l) => l.type === 'text');
  const own = new Set(textBefore.toUpperCase().split(/\s+/));
  if (templated.some((l) => l.type === 'shape' || l.type === 'sticker') || headline?.box?.style !== 'block' || !headline.text.split(' ').every((w) => own.has(w))) {
    throw new Error(`template not applied with the option's words: ${JSON.stringify(templated)}`);
  }
  await click('.editor-tools button', 'Undo');
  if (!(await editorLayers('template undone')).some((l) => l.id === arrow.id)) throw new Error('undo did not bring the layout back');
  ok(`templates: 5 of 7 fit this option (${off.map((t) => t.name).join(' and ')} say what they need); "Headline bar" applied with the option's words "${headline.text}", Undo restored the layout`);

  // Background: generating is off in demo mode and says how to turn it on; a 4:3 photo is extended to 16:9
  // (the whole photo kept, the sides filled), saved as a new image, and Undo puts the original back.
  const backgroundNow = async (label) => {
    await editorLayers(label);
    const id = await ev(`document.querySelector('.editor-tools [data-version]').dataset.version`);
    const bundle = await projectJson();
    return { bg: bundle.variants.find((x) => x.id === id).layers.background, assets: bundle.assets };
  };
  const openBackground = async () => {
    await click('.editor-tools button', 'Background');
    await waitFor(`document.querySelectorAll('dialog[open] .choice-tile').length >= 2`, 'background choices');
  };
  const tileState = (label) => ev(`(() => { const b = [...document.querySelectorAll('dialog[open] .choice-tile')].find((x) => x.querySelector('strong').textContent.startsWith(${JSON.stringify(label)})); return b ? { disabled: b.disabled, note: b.querySelector('.small').textContent } : null; })()`);
  await openBackground();
  const gen = await tileState('Generate one');
  if (!gen?.disabled || !/IMAGE_PROVIDER=pollinations/.test(gen.note)) throw new Error(`generate should be off in demo mode and say how to turn it on: ${JSON.stringify(gen)}`);
  await shot('04f-background');
  await click('dialog[open] .choice-tile', 'Choose a photo');
  await waitFor(`document.querySelectorAll('dialog[open] .asset-thumb').length > 3`, 'background picker (extend)');
  await ev(`[...document.querySelectorAll('dialog[open] .asset-thumb')].find((b) => new URL(b.querySelector('img').src).pathname === ${JSON.stringify(presenterSrc)}).click()`);
  if ((await backgroundNow('presenter background saved')).bg.src !== presenterSrc) throw new Error('presenter photo not set as the background');
  await openBackground();
  if ((await tileState('Extend this photo'))?.disabled !== false) throw new Error('extend should be offered for a 4:3 photo');
  await click('dialog[open] .choice-tile', 'Extend this photo');
  await waitFor(`[...document.querySelectorAll('.toast')].some((t) => /extended to 16:9|could not/.test(t.textContent))`, 'photo extended', 20000);
  const extended = await backgroundNow('extended background saved');
  const wideAsset = extended.assets.find((a) => a.src === extended.bg.src);
  if (!wideAsset || extended.bg.src === presenterSrc || Math.abs(wideAsset.width / wideAsset.height - 16 / 9) > 0.01 || !/16x9\.jpg$/.test(wideAsset.name)) {
    throw new Error(`photo not extended to 16:9: ${JSON.stringify({ bg: extended.bg, wideAsset })}`);
  }
  await click('.editor-tools button', 'Undo');
  if ((await backgroundNow('extend undone')).bg.src !== presenterSrc) throw new Error('undo did not bring the original photo back');
  ok(`background: generating is off in demo mode and says how to turn it on; a 886×665 photo extended to ${wideAsset.width}×${wideAsset.height} and saved; Undo restored it`);

  // Export everything and verify the files.
  await ev(`location.hash = location.hash.replace('/package', '/export')`);
  await waitFor(`document.querySelectorAll('.export-option canvas').length === 3`, 'export view');
  await click('.main button.primary', 'Export 3 options');
  await sleep(400);
  if (await ev(`Boolean(document.querySelector('dialog[open]'))`)) await click('dialog[open] button', 'Export anyway');
  await waitFor(`document.querySelector('a[href$="bundle.zip"]')`, 'export ready', 20000);
  const manifest = await ev(`(async () => (await (await fetch([...document.querySelectorAll('.file-list a')].find(a => a.textContent === 'manifest.json').href)).json()))()`);
  const zip = await ev(`(async () => { const b = new Uint8Array(await (await fetch(document.querySelector('a[href$="bundle.zip"]').href)).arrayBuffer()); return [...b.slice(0, 4)]; })()`);
  if (manifest.variants.length !== 3 || manifest.variants.some((v) => v.width !== 1280 || v.height !== 720 || v.bytes > 2 * 1024 * 1024)) throw new Error(`bad manifest ${JSON.stringify(manifest.variants)}`);
  if (zip.join() !== '80,75,3,4') throw new Error('bad zip');
  await shot('05-exported');
  ok(`export: ${manifest.variants.map((v) => `option ${v.option} v${v.version} ${v.format} ${Math.round(v.bytes / 1024)}KB`).join(', ')} + valid zip`);

  // Upload kit: drafted chapters meet YouTube's rules; an edited chapter title, a removed tag and a ticked
  // checklist item are saved with the project and survive a reload.
  await ev(`location.hash = location.hash.replace('/export', '/upload')`);
  await waitFor(`document.querySelector('[data-chapters-ok]') && document.querySelector('[data-point]') && document.querySelectorAll('.chapter-row').length >= 3`, 'upload view');
  const point = await ev(`document.querySelector('[data-point]').dataset.point + ': ' + document.querySelector('[data-point]').textContent.slice(0, 80)`);
  await ev(`(() => { const t = document.querySelectorAll('.chapter-row .ch-title')[1]; t.value = 'Where the room comes in'; t.dispatchEvent(new Event('change')); })()`);
  await waitFor(`document.querySelector('[data-description]').textContent.includes('Where the room comes in')`, 'chapter title in the description');
  const firstTag = await ev(`document.querySelector('.tag-chip').firstChild.textContent`);
  await click('.tag-chip .chip-x');
  await ev(`[...document.querySelectorAll('.main .check-line')].find(l => l.textContent.includes('End screen')).querySelector('input').click()`);
  await waitFor(`document.querySelector('[data-kit-status]').textContent.startsWith('Saved')`, 'upload kit saved');
  await shot('10b-upload');
  await ev(`window.__beforeReload = true`);
  await send('Page.reload');
  await waitFor(`!window.__beforeReload && document.querySelectorAll('.chapter-row').length >= 3`, 'upload view after reload');
  const kept = await ev(`({ chapter: document.querySelectorAll('.chapter-row .ch-title')[1].value, tags: [...document.querySelectorAll('.tag-chip')].map(t => t.firstChild.textContent),
    endScreen: [...document.querySelectorAll('.main .check-line')].find(l => l.textContent.includes('End screen')).querySelector('input').checked })`);
  if (kept.chapter !== 'Where the room comes in' || kept.tags.includes(firstTag) || !kept.endScreen) throw new Error(`upload kit not kept: ${JSON.stringify(kept)}`);
  ok(`upload kit: chapters meet YouTube's rules, time to the point is ${point.split(':')[0]}; an edited chapter, a removed tag and a ticked checklist item survive a reload`);

  // Record the Studio test against that export: Studio's verdict plus optional click numbers.
  await ev(`location.hash = location.hash.replace('/upload', '/results')`);
  await waitFor(`[...document.querySelectorAll('.main button.primary')].some(b => b.textContent === 'Record a test')`, 'results view');
  await click('.main button.primary', 'Record a test');
  await waitFor(`document.querySelector('dialog[open]')`, 'record dialog');
  await click('dialog[open] button.primary', 'Record');
  await waitFor(`document.querySelectorAll('.experiment .arm').length === 3 && [...document.querySelectorAll('.arm-thumb')].every(i => i.naturalWidth === 1280)`, 'test arms with exported thumbnails');
  await ev(`(() => {
    const set = (label, value) => { const el = document.querySelector('[aria-label="' + label + '"]'); el.value = value; el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input')); };
    [['31.5', '14200', '781'], ['42.1', '14050', '702'], ['26.4', '13980', '615']].forEach(([share, imp, clk], i) => {
      set('Option ' + (i + 1) + ' watch time share (%)', share); set('Option ' + (i + 1) + ' impressions', imp); set('Option ' + (i + 1) + ' clicks', clk);
    });
    document.querySelector('[aria-label="Studio result"] input[value="winner"]').click(); set('Which option', '2');
  })()`);
  await click('.experiment button.primary', 'Save result');
  await waitFor(`document.querySelector('.experiment .chip.ok')?.textContent === 'Winner: option 2 (Problem, 42.1% of watch time)' && document.querySelector('.experiment .notice.warn')`, 'result saved');
  const tested = await projectJson();
  const arms = tested.experiments[0].arms;
  if (tested.project.stage !== 'tested' || arms.map((a) => `${a.option}:v${a.version}`).join() !== manifest.variants.map((v) => `${v.option}:v${v.version}`).join()) {
    throw new Error(`test not mapped to the export: ${JSON.stringify(arms)}`);
  }
  await shot('10-results');
  ok(`test recorded on the exact exported versions (${arms.map((a) => `v${a.version}`).join(', ')}); CTR read disagrees with Studio and says so`);

  await click('.experiment button', 'Save as a lesson');
  await waitFor(`document.querySelector('dialog[open] textarea')?.value.startsWith('The problem framing beat outcome and proof')`, 'lesson draft');
  await click('dialog[open] button.primary', 'Save lesson');
  await waitFor(`document.querySelector('.experiment')?.textContent.includes('Lessons from this test')`, 'lesson saved');
  const lessonList = await ev(`(async () => (await (await fetch('/api/lessons')).json()))()`);
  if (lessonList.length !== 1 || lessonList[0].favours?.angle !== 'problem' || lessonList[0].experimentId !== tested.experiments[0].id) throw new Error(`bad lesson ${JSON.stringify(lessonList)}`);
  ok('lesson saved from the test: drafted from the result, favours the winning framing, linked to the test');

  await ev(`(() => { const i = document.querySelector('[aria-label="Published video link"]'); i.value = 'https://www.youtube.com/watch?v=cnDemoOwn01'; })()`);
  await click('[aria-label="Published video"] button', 'Link');
  await waitFor(`document.querySelector('[aria-label="Published video"] a')?.textContent === 'Open on YouTube'`, 'video linked');
  await waitFor(`document.querySelector('.early-verdict.ahead') && document.querySelector('.early-chart .early-usual')`, 'first 48 hours read');
  const earlyText = await ev(`document.querySelector('.early-card').textContent`);
  if (!/2,961 views at 30 hours/.test(earlyText) || !/median of 6/.test(earlyText)) throw new Error(`early read: ${earlyText}`);
  ok('project linked to its published video; its first 30 hours read ahead of the demo channel\'s usual, drawn against it');

  // Brief autosave, a new project from scratch, tools, narrow viewport.
  await ev(`location.hash = location.hash.replace('/results', '/brief')`);
  await waitFor(`document.getElementById('f-audience')`, 'brief');
  await ev(`(() => { const a = document.getElementById('f-audience'); a.value += ' Mostly laptop users.'; a.dispatchEvent(new Event('input')); })()`);
  await waitFor(`document.querySelector('.main .status').textContent.startsWith('Saved')`, 'brief autosaved');
  ok('brief autosaves');

  await ev(`location.hash = '#/projects'`);
  await waitFor(`document.querySelector('.main h1')?.textContent === 'Projects' && document.querySelectorAll('.proj-table tbody tr').length >= 1`, 'projects page');
  await shot('04b-projects');
  const projTitle = await ev(`document.querySelector('.proj-title').textContent`);
  await ev(`(() => { const s = document.getElementById('proj-search'); s.value = 'zzz-no-such-project'; s.dispatchEvent(new Event('input')); })()`);
  await waitFor(`!document.querySelector('.proj-table') && document.querySelector('.proj-empty')`, 'projects search: nothing matches');
  await ev(`(() => { const s = document.getElementById('proj-search'); s.value = ${JSON.stringify(projTitle.slice(0, 8))}; s.dispatchEvent(new Event('input')); })()`);
  await waitFor(`[...document.querySelectorAll('.proj-title')].some((a) => a.textContent === ${JSON.stringify(projTitle)})`, 'projects search: match');
  ok('projects page lists projects; search narrows the table');

  await ev(`location.hash = '#/'`);
  await waitFor(`document.getElementById('new-project')`, 'home');
  // Every new project starts with the question; cancelling creates nothing.
  const projectCount = () => ev(`(async () => (await (await fetch('/api/projects')).json()).length)()`);
  const projectsBefore = await projectCount();
  await ev(`document.getElementById('new-project').click()`);
  await waitFor(`document.querySelectorAll('dialog[open] .choice-tile[data-type]').length === 2`, 'video type asked');
  await shot('04d-video-type');
  await click('dialog[open] button', 'Cancel');
  await waitFor(`!document.querySelector('dialog[open]')`, 'video type cancelled');
  if (await projectCount() !== projectsBefore) throw new Error('cancelling the video type still created a project');
  await ev(`document.getElementById('new-project').click()`);
  await pickType('vlog');
  await waitFor(`document.getElementById('f-format')?.value === 'vlog'`, 'vlog chosen at creation');
  await ev(`location.hash = '#/'`);
  await waitFor(`document.getElementById('new-project')`, 'home again');
  await ev(`document.getElementById('new-project').click()`);
  await waitFor(`document.activeElement?.dataset.type === 'vlog'`, 'last type has the focus');
  await pickType('lesson');
  ok('a new project asks what kind of video it is: cancel creates nothing, the choice is saved, the last one is offered first');
  await waitFor(`location.hash.endsWith('/brief') && document.getElementById('f-title')?.value === 'Untitled video'`, 'new project');
  await ev(`(() => { const t = document.getElementById('f-transcript'); t.value = ${JSON.stringify('[00:00] My sourdough kept coming out flat. In this video I compare two flours and show the one mistake that ruined five loaves.\n[01:10] The first flour is a cheap all purpose flour. The second flour is a bread flour with more protein.\n[03:00] The mistake: I was proofing too long in a warm kitchen.\n[05:20] I tested both flours with the fixed proof. Bread flour won.')}; t.dispatchEvent(new Event('input')); const tp = document.getElementById('f-topic'); tp.value = 'Sourdough Bread'; tp.dispatchEvent(new Event('input')); })()`);
  await waitFor(`document.querySelector('.main .status').textContent.startsWith('Saved')`, 'new brief saved');
  await click('.main button.primary', 'Continue to package');
  await waitFor(`location.hash.endsWith('/package') && [...document.querySelectorAll('.main button.primary')].some((b) => b.textContent.includes('Generate 3 options') && !b.disabled)`, 'package');
  await click('.main button.primary', 'Generate 3 options');
  await waitFor(`document.querySelectorAll('.option textarea').length === 3`, 'generated', 15000);
  ok(`new project generated: ${JSON.stringify(await ev(`[...document.querySelectorAll('.option textarea')].map(t => t.value)`))}`);

  // Three generated options should not look alike. Then give option 3 option 1's design and the
  // live review should say so for both, from the rendered canvases.
  await waitFor(`document.querySelector('.inspector')?.textContent.includes('Option 1')`, 'inspector for option 1');
  if (await ev(`document.querySelector('.inspector').textContent.includes('looks almost the same')`)) throw new Error('generated options already look alike');
  await ev(`(async () => {
    const id = location.hash.split('/')[2];
    const { variants } = await (await fetch('/api/projects/' + id)).json();
    const [one, , three] = variants;
    const res = await fetch('/api/variants/' + three.id, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CreateNova': '1' }, body: JSON.stringify({ baseVersion: three.version, layers: one.layers }) });
    if (!res.ok) throw new Error('copy failed ' + res.status);
  })()`);
  await ev(`location.hash = location.hash.replace('/package', '/brief')`);
  await waitFor(`document.getElementById('f-title')`, 'brief again');
  await ev(`location.hash = location.hash.replace('/brief', '/package')`);
  await waitFor(`document.querySelector('.inspector')?.textContent.includes("looks almost the same as option 3's")`, 'look-alike thumbnails flagged');
  ok('thumbnails: three generated options look distinct; copying one design onto another is flagged from the rendered canvases');

  await ev(`location.hash = '#/tools'`);
  await waitFor(`document.querySelector('.main h1')?.textContent === 'Quick tools'`, 'tools');
  await ev(`(() => { document.querySelector('.main input').value = '5 Mic Mistakes Beginners Make'; document.querySelector('.main button.primary').click(); })()`);
  await waitFor(`document.querySelector('.score b')`, 'score');
  ok('quick tools work');

  // Search competition: a demo phrase reads as an opening, small channels that keep up are marked, and it saves as an idea.
  await click('.demand-try button', 'budget microphone');
  await waitFor(`document.querySelector('.demand-verdict.opening') && document.querySelectorAll('.demand-table tr.keeps-up').length === 2`, 'competition read');
  if (/search volume:? \d/i.test(await ev(`document.querySelector('.demand-card').textContent`))) throw new Error('the competition read shows a search volume');
  await click('.demand-verdict button', 'Save as idea');
  await waitFor(`document.querySelector('dialog[open] textarea')?.value === 'budget microphone'`, 'search idea dialog');
  await ev(`(() => { const t = document.querySelector('dialog[open] textarea'); t.value = 'The budget mic I would buy again'; t.dispatchEvent(new Event('input')); })()`);
  await click('dialog[open] button.primary', 'Save idea');
  await waitFor(`(async () => (await (await fetch('/api/ideas')).json()).some(i => i.source === 'search' && i.sourceRef?.verdict === 'opening'))()`, 'search idea saved');
  await shot('06b-search-competition');
  ok('search competition: demo phrase read as an opening with 2 small channels keeping up, saved as an idea');

  // Research board -> brief -> package lineage -> calendar.
  await ev(`location.hash = '#/research'`);
  await waitFor(`document.querySelector('.main h1')?.textContent === 'Research board' && document.querySelector('.main .notice')?.textContent.includes('Demo data')`, 'research board');
  await ev(`(() => { const i = document.querySelector('.main input[aria-label="YouTube video link"]'); i.value = 'https://youtu.be/cnDemoAud03'; })()`);
  await click('.main button.primary', 'Add');
  await waitFor(`document.querySelectorAll('.ref-card').length === 1`, 'reference added');
  await ev(`(() => { const i = document.querySelector('.main input[aria-label="Channel handle or link"]'); i.value = '@demo.crumbandcrust'; })()`);
  await click('.main button', 'Browse');
  await waitFor(`document.querySelectorAll('.channel-results li').length === 10`, 'channel uploads');
  await click('.channel-results button', 'Save');
  await waitFor(`document.querySelectorAll('.ref-card').length === 2 && document.querySelector('.channel-results button')?.textContent === 'Saved'`, 'saved from channel');
  await ev(`(() => { const t = [...document.querySelectorAll('.ref-card')].find(c => c.textContent.includes('Dynamic vs Condenser')).querySelector('textarea'); t.value = 'Names both options, then asks'; t.dispatchEvent(new Event('input')); })()`);
  await waitFor(`(async () => (await (await fetch('/api/references')).json()).references.some(r => r.observation === 'Names both options, then asks'))()`, 'observation saved');
  await shot('07-research');
  ok('research board: added by link, browsed a channel and saved from it, note autosaved');

  await ev(`[...document.querySelectorAll('.ref-card')].find(c => c.textContent.includes('Dynamic vs Condenser')).querySelector('button.primary').click()`);
  await pickType('lesson');
  await waitFor(`location.hash.endsWith('/brief') && document.querySelector('.ref-links')?.textContent.includes('Dynamic vs Condenser')`, 'brief from reference');
  const due = new Date(Date.now() + 3 * 86400000);
  const dueDay = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
  const demoTranscript = fs.readFileSync(path.join(root, 'fixtures', 'demo-transcript.txt'), 'utf8');
  await ev(`(() => {
    const t = document.getElementById('f-transcript'); t.value = ${JSON.stringify(demoTranscript)}; t.dispatchEvent(new Event('input'));
    const tp = document.getElementById('f-topic'); tp.value = 'Home Recording Audio'; tp.dispatchEvent(new Event('input'));
    const d = document.getElementById('f-plannedFor'); d.value = ${JSON.stringify(dueDay)}; d.dispatchEvent(new Event('input'));
  })()`);
  await waitFor(`document.querySelector('.main .status').textContent.startsWith('Saved')`, 'reference brief saved');
  const refBrief = await projectJson();
  if (refBrief.project.plannedFor !== dueDay || refBrief.references[0]?.note !== 'Names both options, then asks') throw new Error(`brief not linked: ${JSON.stringify({ plannedFor: refBrief.project.plannedFor, refs: refBrief.references })}`);
  ok('brief started from a reference: linked with the note, publish date saved');

  await click('.main button', 'Add from lessons log');
  await waitFor(`document.querySelectorAll('dialog[open] input[type=checkbox]').length === 1`, 'lesson picker');
  await ev(`document.querySelector('dialog[open] input[type=checkbox]').click()`);
  await click('dialog[open] button.primary', 'Link selected');
  await waitFor(`document.querySelector('.lesson-link')?.textContent.includes('The problem framing beat')`, 'lesson linked');

  await click('.main button.primary', 'Continue to package');
  await waitFor(`location.hash.endsWith('/package') && [...document.querySelectorAll('.main button.primary')].some((b) => b.textContent.includes('Generate 3 options') && !b.disabled)`, 'reference package');
  await click('.main button.primary', 'Generate 3 options');
  await waitFor(`document.querySelectorAll('.option textarea').length === 3 && document.querySelector('.inspector')?.textContent.includes('Shaped by')`, 'shaped options', 15000);
  const outcome = await ev(`document.querySelector('.option textarea').value`);
  if (!outcome.endsWith('?')) throw new Error(`outcome did not borrow the question form: ${outcome}`);
  await ev(`(() => { const t = document.querySelector('.option textarea'); t.value = 'Dynamic vs Condenser: Which Mic for a Bedroom?'; t.dispatchEvent(new Event('input')); })()`);
  await waitFor(`document.querySelector('.inspector')?.textContent.includes('reads a lot like')`, 'originality guard');
  await shot('08-lineage');
  const shaped = await projectJson();
  const problemOpt = shaped.variants.find((v) => v.angle === 'problem');
  if (!/Your lesson from \d{4}-\d{2}-\d{2} favours this framing/.test(problemOpt.rationale) || shaped.variants.some((v) => v.lessons?.length !== 1)) throw new Error(`lesson not applied: ${problemOpt.rationale}`);
  ok(`generation shaped by the reference ("${outcome}") and the lesson (cited on the problem option); copying a reference title is flagged`);

  const refId = refBrief.references[0].id;
  await ev(`location.hash = '#/research?ref=${refId}'`);
  await waitFor(`document.querySelector('.inspector')?.textContent.includes('Options generated with it') && document.querySelectorAll('.inspector .lineage li').length >= 4`, 'reference lineage');
  ok('reference shows where it was used: 1 brief, 3 generated options');

  await ev(`location.hash = '#/calendar'`);
  await waitFor(`[...document.querySelectorAll('.cal-item')].some(a => a.textContent.startsWith('Idea from: Dynamic vs Condenser'))`, 'calendar item');
  await waitFor(`document.querySelector('.main')?.textContent.includes('in 3 days')`, 'coming up');
  await shot('09-calendar');
  // Moving month by keyboard redraws the header; the focus stays on the button that was pressed.
  const calFocus = await ev(`(() => { const b = document.querySelector('[aria-label="Next month"]'); b.focus(); b.click();
    const after = document.activeElement?.getAttribute('aria-label'); document.querySelector('[aria-label="Previous month"]').click(); return after; })()`);
  if (calFocus !== 'Next month') throw new Error(`focus after redrawing the calendar: ${calFocus}`);
  ok('calendar places the project on its publish date and lists it as coming up; month buttons keep the focus');

  await ev(`location.hash = '#/insights'`);
  await waitFor(`document.querySelector('table.data') && document.querySelector('.main')?.textContent.includes('1 test recorded: 1 with a winner')`, 'insights');
  await click('.lesson button', 'Where used');
  await waitFor(`document.querySelector('.inspector')?.textContent.includes('Options that cite it') && document.querySelectorAll('.inspector .lineage li').length === 4`, 'lesson lineage');
  await shot('11-insights');
  ok('insights: the test counted against chance, with an anecdote warning; the lesson lists its brief and the 3 options that cite it');

  // YouTube Analytics: the real consent round trip (against the stand-in Google), a sync, the linked project's
  // snapshot on its Results page, then disconnect, which hands the token back and deletes what came from it.
  await waitFor(`document.querySelector('.google-card button.primary')?.textContent === 'Connect YouTube Analytics'`, 'connect button');
  await click('.google-card button', 'Connect YouTube Analytics');
  await waitFor(`document.querySelector('.google-card .notice.ok')?.textContent.startsWith('Connected to Demo creator (e2e). Read the first week of 3 uploads and updated 1 project.')`, 'analytics connected');
  await ev(`document.querySelector('.google-card').scrollIntoView({ block: 'start' })`);
  await shot('11b-analytics');
  await ev(`location.hash = '#/p/${tested.project.id}/results'`);
  await waitFor(`[...document.querySelectorAll('.snap-src')].some(s => s.textContent.includes('YouTube Analytics'))`, 'analytics snapshot on results');
  await ev(`location.hash = '#/insights'`);
  await waitFor(`document.querySelector('.google-card button.ghost')?.textContent === 'Disconnect'`, 'disconnect button');
  await click('.google-card button', 'Disconnect');
  await waitFor(`document.querySelector('dialog[open]')`, 'disconnect dialog');
  await click('dialog[open] button.primary', 'Disconnect');
  await waitFor(`document.querySelector('.google-card button.primary')?.textContent === 'Connect YouTube Analytics'`, 'disconnected');
  if (google.revoked !== 1) throw new Error(`token revoked ${google.revoked} times`);
  const leftover = await ev(`(async () => (await (await fetch('/api/projects/${tested.project.id}')).json()).stats.filter(s => s.source === 'youtube-analytics').length)()`);
  if (leftover !== 0) throw new Error(`${leftover} analytics snapshots left after disconnecting`);
  ok('YouTube Analytics: connected through the consent round trip with PKCE, synced 3 uploads and the linked project, then disconnected: token revoked, its numbers deleted');

  await setFiles('[aria-label="Studio CSV file"]', [path.join(root, 'fixtures', 'studio-table-data.csv')]);
  await click('.main button', 'Import');
  await waitFor(`document.querySelector('.main .notice.ok')?.textContent.startsWith('4 videos read; 1 matched')`, 'csv imported');
  await ev(`location.hash = '#/p/${tested.project.id}/results'`);
  await waitFor(`[...document.querySelectorAll('[aria-label="Published video"] td')].some(td => td.textContent === '21,480')`, 'snapshot on results');
  await ev(`document.querySelector('[aria-label="Published video"]').scrollIntoView({ block: 'center' })`);
  await shot('12-published');
  ok('Studio CSV imported: 4 rows read, matched to the project by its video, shown as a dated snapshot');

  // Niche radar: watch two channels, find the video that beat its channel, read its viewer questions, save it as an idea, start a brief.
  await ev(`location.hash = '#/radar'`);
  await waitFor(`document.querySelector('.main h1')?.textContent === 'Niche radar' && document.querySelector('.question-list .chip')?.textContent === '3 asked'`, 'radar with own viewer questions');
  for (const handle of ['@demo.quietroom', '@demo.crumbandcrust']) {
    const n = await ev(`document.querySelectorAll('.watch-list li').length`);
    // The button stays disabled while the previous channel's digest loads: wait for it, as a person would.
    await waitFor(`[...document.querySelectorAll('.main button')].some((b) => b.textContent.includes('Watch') && !b.disabled)`, `watch button ready for ${handle}`);
    await ev(`(() => { document.querySelector('[aria-label="Channel handle or link to watch"]').value = ${JSON.stringify(handle)}; })()`);
    await click('.main button', 'Watch');
    await waitFor(`document.querySelectorAll('.watch-list li').length === ${n + 1}`, `watching ${handle}`);
  }
  await waitFor(`document.querySelectorAll('.radar-score').length >= 2 && document.querySelector('.radar-list li .radar-video')?.textContent.includes('Closet')`, 'outliers');
  const topScore = await ev(`document.querySelector('.radar-score strong').textContent`);
  await waitFor(`document.querySelectorAll('#radar-new ~ ul li, .radar-list li').length > 2`, 'new uploads');
  await click('.radar-list li button', 'Viewer questions');
  await waitFor(`document.querySelector('.inspector .question-list li')`, 'outlier questions');
  await click('.radar-list li button.primary', 'Save as idea');
  await waitFor(`document.querySelector('dialog[open] textarea')`, 'idea dialog');
  await ev(`(() => { const t = document.querySelector('dialog[open] textarea'); t.value = 'Treating a closet on a budget: what actually helps'; t.dispatchEvent(new Event('input')); })()`);
  await click('dialog[open] button.primary', 'Save idea');
  await waitFor(`document.querySelector('.idea-text')?.textContent === 'Treating a closet on a budget: what actually helps' && document.querySelector('.idea')?.textContent.includes('its median')`, 'idea saved');
  await shot('15-radar');
  await click('.main button', 'Mark all seen');
  await waitFor(`document.querySelector('.main')?.textContent.includes('You are up to date.')`, 'marked seen');
  await click('.idea button.primary', 'Start a brief');
  await pickType('lesson');
  await waitFor(`location.hash.endsWith('/brief') && document.getElementById('f-title')?.value === 'Treating a closet on a budget: what actually helps'`, 'brief from idea');
  ok(`niche radar: watched 2 channels, top outlier at ${topScore} its channel's median, viewer questions read, saved as an idea that started a brief`);

  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: true });
  await ev(`location.hash = '#/'`);
  await sleep(400);
  await shot('06-narrow');
  ok('narrow viewport renders');

  // Every page again in both themes, now that the demo data is full (projects, references, radar, a test):
  // D-* (dark) and L-* (light). These are audited like the rest and feed the README screenshots.
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  const tourPages = [['home', '#/'], ['projects', '#/projects'], ['research', '#/research'], ['radar', '#/radar'], ['insights', '#/insights'], ['calendar', '#/calendar'], ['tools', '#/tools'],
    ...['brief', 'brand', 'package', 'export', 'upload', 'results'].map((stage) => [stage, `#/p/${tested.project.id}/${stage}`])];
  for (const [theme, prefix] of [['dark', 'D'], ['light', 'L']]) {
    // Through the sidebar switch, as a creator would, so its label matches the theme.
    await ev(`document.documentElement.dataset.theme === '${theme}' || document.getElementById('theme-toggle').click()`);
    for (const [name, hash] of tourPages) {
      await ev(`location.hash = '${hash}'`);
      await waitFor(`document.querySelector('.main h1') && !document.querySelector('.main .loading')`, `${theme} ${name}`);
      await sleep(500);
      if (name === 'tools') {
        // Show a competition read: an opening in dark, a crowded phrase in light.
        await click('.demand-try button', theme === 'dark' ? 'budget microphone' : 'pivot tables');
        await waitFor(`document.querySelector('.demand-verdict.${theme === 'dark' ? 'opening' : 'crowded'}')`, `${theme} competition read`);
        await ev(`document.querySelector('.demand-card').scrollIntoView({ block: 'start' })`);
        await sleep(300);
      }
      await ev(`document.querySelectorAll('.toast').forEach((t) => t.remove())`); // leftover "Saved" toasts from earlier steps
      await shot(`${prefix}-${name}`);
    }
  }
  await ev(`document.getElementById('theme-toggle').click(); localStorage.removeItem('cn-theme')`); // back to dark, the default
  ok(`both themes: ${tourPages.length} pages each photographed and audited with the full demo data`);

  // The thumbnail studio on the demo project, for the README: option 3's template gallery, then "Big number"
  // applied (its "3" comes from the option's own text). Undo leaves the demo as it was.
  await ev(`location.hash = '#/p/${tested.project.id}/package'`);
  await waitFor(`document.querySelectorAll('.card.option').length === 3 && document.querySelector('.editor canvas')`, 'demo package');
  await ev(`document.querySelectorAll('.card.option')[2].click()`);
  await waitFor(`document.querySelector('.editor h2')?.textContent === 'Option 3 thumbnail'`, 'option 3 in the editor');
  await click('.editor-tools button', 'Templates');
  await waitFor(`document.querySelectorAll('dialog[open] .template-tile').length === 7`, 'demo template gallery');
  await sleep(800); // the previews draw the face photo as it loads
  await ev(`document.querySelectorAll('.toast').forEach((t) => t.remove())`);
  await shot('D-templates');
  await ev(`[...document.querySelectorAll('dialog[open] .template-tile')].find((b) => b.querySelector('strong').textContent === 'Big number').click()`);
  await sleep(900);
  await waitFor(`document.querySelector('[data-save]').textContent.startsWith('Saved ·')`, 'demo template saved');
  const demoStage = await ev(`(() => { const r = document.querySelector('.editor canvas').getBoundingClientRect(); return { x: r.x, y: r.y }; })()`);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: demoStage.x + 4, y: demoStage.y + 4, button: 'left', clickCount: 1 }); // deselect
  await ev(`document.querySelector('.editor').scrollIntoView({ block: 'start' }); document.querySelectorAll('.toast').forEach((t) => t.remove())`);
  await sleep(500);
  await shot('D-studio');
  await click('.editor-tools button', 'Undo');
  await sleep(900);
  await waitFor(`document.querySelector('[data-save]').textContent.startsWith('Saved ·')`, 'demo template undone');
  ok('thumbnail studio on the demo project: template gallery and "Big number" applied, photographed for the README, then undone');

  // ---------- client state: slow replies, failed saves and pages that finish late ----------
  // A fetch wrapper in the page lets each step slow down or fail one kind of request, as a flaky network would.
  await ev(`(() => {
    window.__realFetch = window.fetch; window.__hooks = {}; window.__calls = [];
    window.fetch = async (url, opts = {}) => {
      const u = String(url), m = opts.method || 'GET';
      window.__calls.push(m + ' ' + u);
      for (const hook of Object.values(window.__hooks)) { const r = await hook(u, m, opts); if (r) return r; }
      return window.__realFetch(url, opts);
    };
  })()`);
  const fail = (status, code, message, details) => `new Response(JSON.stringify({ error: { code: '${code}', message: '${message}'${details ? `, details: ${details}` : ''} } }), { status: ${status}, headers: { 'Content-Type': 'application/json' } })`;
  // B is edited and exported, so it must have no unsupported promises of its own (step 5 needs the server to
  // be the only one that objects); A is any other generated project.
  const generated = await ev(`(async () => {
    const list = (await (await fetch('/api/projects')).json()).filter((p) => p.readyVariants === 3);
    for (const p of list) p.errors = Object.values(await (await fetch('/api/projects/' + p.id + '/review')).json()).reduce((n, r) => n + r.counts.error, 0);
    return list;
  })()`);
  const editP = generated.find((p) => p.errors === 0 && p.id !== tested.project.id); // the demo project has exports already, and the studio step above just saved it
  const slowP = generated.find((p) => p !== editP && p.id !== editP?.id);
  if (!slowP || !editP) throw new Error(`need two generated projects, one without errors: ${JSON.stringify(generated.map((p) => [p.title, p.errors]))}`);

  // 1. Open project A, then B before A's data arrives. A's late reply used to replace B's data, so B's edits
  //    never saved (stuck on "Saving…") and A's page could paint over B's.
  await ev(`window.__hooks.slow = async (u, m) => { if (m === 'GET' && u.endsWith('/api/projects/${slowP.id}')) await new Promise((r) => setTimeout(r, 1200)); }`);
  await ev(`location.hash = '#/p/${slowP.id}/package'`);
  await sleep(100);
  await ev(`location.hash = '#/p/${editP.id}/package'`);
  await waitFor(`document.querySelectorAll('.option textarea').length === 3 && document.querySelector('.crumbs [aria-current=page]').textContent === ${JSON.stringify(editP.title)}`, 'B package');
  await sleep(1500); // A's reply lands now
  const editedTitle = await ev(`(() => { const t = document.querySelector('.option[aria-current] textarea') || document.querySelector('.option textarea'); t.value = t.value.replace(/\\s*$/, '') + ' Now'; t.dispatchEvent(new Event('input')); return t.value; })()`);
  await waitFor(`document.querySelector('[data-save]').textContent.startsWith('Saved ·')`, 'B title saved after A finished late');
  const onScreen = await ev(`document.querySelector('.crumbs [aria-current=page]').textContent`);
  const savedB = await ev(`(async () => (await (await fetch('/api/projects/${editP.id}')).json()).variants.map((v) => v.title))()`);
  if (onScreen !== editP.title || !savedB.includes(editedTitle)) throw new Error(`late reply leaked: on screen "${onScreen}", saved ${JSON.stringify(savedB)}`);
  await ev(`delete window.__hooks.slow`);
  ok('a late reply for the project left behind neither paints over the new one nor stops its edits saving');

  // 2. Visiting the brand page and leaving saves nothing (it used to PATCH every time, re-sorting the project list).
  await ev(`window.__calls = []`);
  await ev(`location.hash = '#/p/${editP.id}/brand'`);
  await waitFor(`document.querySelector('.bk-previews canvas')`, 'brand page');
  await ev(`location.hash = '#/p/${editP.id}/brief'`);
  await waitFor(`document.getElementById('f-audience')`, 'brief after brand');
  const brandWrites = await ev(`window.__calls.filter((c) => c.startsWith('PATCH'))`);
  if (brandWrites.length) throw new Error(`visiting the brand page wrote: ${brandWrites}`);
  ok('visiting the brand page without changing anything saves nothing');

  // 3. A save that fails is not lost silently: leaving asks first, and "Stay" keeps the page and its edits.
  await ev(`window.__hooks.down = (u, m) => (m === 'PATCH' && u.endsWith('/api/projects/${editP.id}') ? ${fail(503, 'unavailable', 'Server unavailable')} : null)`);
  await ev(`(() => { const a = document.getElementById('f-audience'); a.value += ' Offline edit.'; a.dispatchEvent(new Event('input')); })()`);
  await waitFor(`document.querySelector('.main .status').textContent.startsWith('Not saved')`, 'brief save failed');
  await ev(`location.hash = '#/projects'`);
  await waitFor(`document.querySelector('dialog[open]')?.textContent.includes('Leave without saving?')`, 'leave prompt');
  await shot('17-leave-unsaved');
  await click('dialog[open] button', 'Stay on this page');
  await waitFor(`location.hash === '#/p/${editP.id}/brief' && document.getElementById('f-audience').value.includes('Offline edit.')`, 'stayed with the edit');
  await ev(`delete window.__hooks.down`);
  await ev(`(() => { const a = document.getElementById('f-audience'); a.value += ' Back online.'; a.dispatchEvent(new Event('input')); })()`);
  await waitFor(`document.querySelector('.main .status').textContent.startsWith('Saved')`, 'brief saved once back');
  await ev(`location.hash = '#/projects'`);
  await waitFor(`document.querySelector('.main h1')?.textContent === 'Projects' && !document.querySelector('dialog[open]')`, 'left without a prompt');
  const audience = await ev(`(async () => (await (await fetch('/api/projects/${editP.id}')).json()).project.audience)()`);
  if (!audience.includes('Offline edit.') || !audience.includes('Back online.')) throw new Error(`brief edits lost: ${audience}`);
  ok('a failed save asks before leaving; staying keeps the edit, and it saves once the server is back');

  // 4. One mistyped chapter time no longer holds back the rest of the upload kit.
  await ev(`location.hash = '#/p/${editP.id}/upload'`);
  await waitFor(`document.querySelectorAll('.chapter-row').length >= 3 && document.getElementById('up-desc-text')`, 'upload view (B)');
  await ev(`(() => { const t = document.querySelectorAll('.chapter-row .ch-time')[1]; t.value = '1:2'; t.dispatchEvent(new Event('change')); })()`);
  await ev(`(() => { const d = document.getElementById('up-desc-text'); d.value += ' E2E description note.'; d.dispatchEvent(new Event('input')); })()`);
  await waitFor(`document.querySelector('[data-kit-status]').textContent.startsWith('Saved, except the chapters')`, 'kit saved except chapters');
  const kitSaved = await ev(`(async () => (await (await fetch('/api/projects/${editP.id}')).json()).project.uploadKit?.description || '')()`);
  if (!kitSaved.includes('E2E description note.')) throw new Error('description not saved while a chapter time was wrong');
  await ev(`(() => { const t = document.querySelectorAll('.chapter-row .ch-time')[1]; t.value = '1:20'; t.dispatchEvent(new Event('change')); })()`);
  await waitFor(`/^Saved \\d/.test(document.querySelector('[data-kit-status]').textContent)`, 'kit fully saved');
  ok('a mistyped chapter time no longer blocks saving the description; fixing it saves the chapters too');

  // 5. The server refuses an export for a problem this page didn't see: one dialog with the server's reason,
  //    never an endless retry.
  await ev(`window.__exports = 0; window.__hooks.flags = (u, m, o) => {
    if (m !== 'POST' || !u.endsWith('/exports')) return null;
    window.__exports++;
    return JSON.parse(o.body).acknowledgeFlags === true ? null : ${fail(422, 'unresolved_flags', '1 unsupported promise still in the package.', `{ flags: [{ option: 1, code: 'quantity-unsupported', severity: 'error', message: 'E2E: a problem only the server saw' }] }`)};
  }`);
  await ev(`location.hash = '#/p/${editP.id}/export'`);
  await waitFor(`document.querySelectorAll('.export-option canvas').length === 3`, 'export view (B)');
  await click('.main button.primary', 'Export');
  await waitFor(`document.querySelector('dialog[open]')?.textContent.includes('E2E: a problem only the server saw')`, 'server flags shown');
  await click('dialog[open] button', 'Export anyway');
  await waitFor(`window.__exports >= 2 && document.querySelector('a[href$="bundle.zip"]')`, 'export after acknowledging', 20000);
  const exportPosts = await ev(`window.__exports`);
  if (exportPosts !== 2) throw new Error(`expected 2 export requests, made ${exportPosts}`);
  await ev(`window.fetch = window.__realFetch; delete window.__hooks`);
  ok('an export the server refuses shows the server\'s reason once and goes through when acknowledged (2 requests, no loop)');

  // A ranking the video doesn't deliver: flagged, rewritten in one click, saved as offered.
  const oneMic = await ev(`(async () => {
    const post = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CreateNova': '1' }, body: JSON.stringify(body) }).then((r) => r.json());
    const { project } = await post('/api/projects', { title: 'One mic', transcript: 'Today I am looking at one microphone. It costs $49. I have been using it for a week.' });
    await post('/api/projects/' + project.id + '/generate', {});
    return project.id;
  })()`);
  await waitFor(`(async () => (await (await fetch('/api/projects/${oneMic}')).json()).variants.filter((v) => v.version > 0).length === 3)()`, 'one-mic options');
  await ev(`location.hash = '#/p/${oneMic}/package'`);
  await waitFor(`location.hash.includes('${oneMic}') && document.querySelectorAll('.option canvas').length === 3`, 'one-mic package');
  await ev(`document.querySelector('.option').click()`);
  await ev(`(() => { const t = document.querySelector('.option textarea'); t.value = 'The Best Budget Mic Under $50'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await waitFor(`document.querySelector('.inspector .flag.error')?.textContent.includes('promises a comparison')`, 'comparison flag');
  await shot('02c-comparison');
  await click('.inspector .flag.error button.primary', 'Apply: I Used a $49 Mic');
  await waitFor(`(async () => (await (await fetch('/api/projects/${oneMic}')).json()).variants[0].title === 'I Used a $49 Mic: Here’s What I Found')()`, 'rewrite saved as offered');
  ok('a ranking the video does not deliver is flagged with its passage; the one-click rewrite saves exactly as offered');

  // The same silence blocks a lesson and asks in a vlog.
  const typeTitle = (value) => ev(`(() => { const t = document.querySelector('.option textarea'); t.value = ${JSON.stringify(value)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await typeTitle('5 Temples You Must See');
  await waitFor(`document.querySelector('.inspector .flag.error')?.textContent.includes('never mentions')`, 'unsaid count blocks a lesson');
  await waitFor(`(async () => (await (await fetch('/api/projects/${oneMic}')).json()).variants[0].title === '5 Temples You Must See')()`, 'title saved');
  await ev(`location.hash = '#/p/${oneMic}/brief'`);
  await waitFor(`!!document.querySelector('#f-format')`, 'video type field');
  await ev(`(() => { const s = document.querySelector('#f-format'); s.value = 'vlog'; s.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await waitFor(`(async () => (await (await fetch('/api/projects/${oneMic}')).json()).project.format === 'vlog')()`, 'video type saved');
  await ev(`location.hash = '#/p/${oneMic}/package'`);
  await waitFor(`document.querySelectorAll('.option canvas').length === 3`, 'vlog package');
  await ev(`document.querySelector('.option').click()`);
  await waitFor(`document.querySelector('.inspector .flag.warning')?.parentElement.textContent.includes('shown on screen?')`, 'vlog asks');
  if (await ev(`document.querySelector('.inspector').textContent.includes('never mentions')`)) throw new Error('the vlog still blocks the unsaid count');
  await shot('02d-vlog');
  ok('in a vlog, a count the video never says is asked about instead of blocking');

  // A Short set to music: no screen may call it backed by the video.
  const silent = await ev(`(async () => {
    const send = (method, url, body) => fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-CreateNova': '1' }, body: JSON.stringify(body) }).then((r) => r.json());
    const { project } = await send('POST', '/api/projects', { title: 'Music Short', format: 'vlog', transcript: '[Music]\\nokay wow\\n[Applause]' });
    await send('POST', '/api/projects/' + project.id + '/generate', {});
    return project.id;
  })()`);
  await waitFor(`(async () => (await (await fetch('/api/projects/${silent}')).json()).variants.filter((v) => v.version > 0).length === 3)()`, 'music Short options');
  await ev(`(async () => {
    const { variants } = await (await fetch('/api/projects/${silent}')).json();
    for (const v of variants) await fetch('/api/variants/' + v.id, { method: 'PUT', headers: { 'Content-Type': 'application/json', 'X-CreateNova': '1' },
      body: JSON.stringify({ baseVersion: v.version, title: ['Okay Wow Just Happened', 'Dancing in the Kitchen Again', 'That Jump at the End'][v.slot] }) });
    location.hash = '#/p/${silent}/package';
  })()`);
  const backed = () => ev(`/Backed by the video|backed by the transcript|No problems/.test(document.querySelector('.main').textContent + (document.querySelector('.inspector')?.textContent || ''))`);
  await waitFor(`location.hash.includes('${silent}') && document.querySelectorAll('.option canvas').length === 3
    && [...document.querySelectorAll('.option .opt-status')].every((c) => c.textContent.includes('Not enough speech to check'))`, 'package says it could not check');
  await waitFor(`document.querySelector('.inspector')?.textContent.includes('too little speech to check')`, 'inspector says it could not check');
  if (await backed()) throw new Error('the package page calls a silent video backed');
  await shot('02e-too-little-speech');
  await ev(`location.hash = '#/p/${silent}/export'`);
  await waitFor(`document.querySelectorAll('.export-option canvas').length === 3 && document.querySelector('.main').textContent.includes('Too little speech to check')`, 'export says it could not check');
  if (await backed()) throw new Error('the export page calls a silent video problem-free');
  await ev(`location.hash = '#/p/${silent}/upload'`);
  await waitFor(`document.getElementById('up-title-select') && document.querySelector('.main').textContent.includes('Not enough speech to check')`, 'upload says it could not check');
  if (await backed()) throw new Error('the upload page calls a silent video backed');
  ok('a video with almost no speech is called unchecked, never backed, on the package, export and upload pages');

  const metrics = await (await fetch(`${appUrl}api/metrics`, { headers: { 'X-CreateNova': '1' } })).json();
  ok(`metrics: ${metrics.options.total} options generated, failure rate ${metrics.options.failureRate}, p95 ${metrics.options.p95Ms} ms`);

  // ---------- accounts: a second server with AUTH=on ----------
  const authPort = await freePort();
  const authServer = spawn(process.execPath, ['server/main.js'], { cwd: root, env: { ...process.env, PORT: String(authPort), DATA_DIR: path.join(tmp, 'data-auth'),
    OPENAI_API_KEY: '', TEXT_PROVIDER: 'fixture', IMAGE_PROVIDER: 'fixture', AUTH: 'on', SIGNUP: 'invite', INVITE_CODE: 'e2e-invite-code-2027' }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(authServer);
  authServer.stdout.on('data', (d) => { serverLog += d; });
  authServer.stderr.on('data', (d) => { serverLog += d; });
  authUrl = `http://127.0.0.1:${authPort}/`;
  await waitHttp(`${authUrl}api/health`);
  const type = (selector, value) => ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const submitForm = (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).requestSubmit()`);

  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${authUrl}#/insights` });
  await waitFor(`document.querySelector('.signin-card') && getComputedStyle(document.querySelector('.rail')).display === 'none'`, 'sign-in screen');
  await shot('13-signin');
  ok('accounts on: a signed-out visitor sees only the sign-in screen, no rail, no data');

  await click('.signin-card button.linklike', 'Create an account');
  await type('.signin-card [name=email]', 'creator@example.com');
  await type('.signin-card [name=password]', 'three unrelated words');
  await type('.signin-card [name=invite]', 'not-the-invite');
  await submitForm('.signin-card');
  await waitFor(`document.querySelector('.signin-card [role=alert]')?.textContent.includes('Agree to the privacy policy') && document.activeElement.id === 'signin-agree'`, 'agreement required');
  await shot('13b-signup-agree');
  await click('#signin-agree');
  await submitForm('.signin-card');
  await waitFor(`document.querySelector('.signin-card [role=alert]')?.textContent.includes('invite code is not valid')`, 'bad invite refused');
  await type('.signin-card [name=invite]', 'e2e-invite-code-2027');
  await submitForm('.signin-card');
  await waitFor(`location.hash === '#/insights' && document.querySelector('.main h1')?.textContent === 'Insights' && document.getElementById('account-email').textContent === 'creator@example.com'`, 'signed up, back where they started');
  ok('sign-up needs agreement to the privacy policy and the invite; afterwards the address they opened (#/insights) loads, with their email in the rail');

  await ev(`location.hash = '#/account'`);
  await waitFor(`document.querySelector('.account h1')?.textContent === 'Account'`, 'account page');
  await type('.account form input[autocomplete=current-password]', 'wrong password here');
  await type('.account form input[autocomplete=new-password]', 'four more unrelated words');
  await submitForm('.account form');
  await waitFor(`document.querySelector('.account form .notice.err')?.textContent.includes('current password is incorrect')`, 'wrong current password');
  await click('#pilot-opt-in');
  await waitFor(`(async () => (await (await fetch('/api/auth/me')).json()).user.pilotOptIn === true)()`, 'pilot opt-in saved');
  await ev(`document.getElementById('pilot-title').scrollIntoView({ block: 'center' })`);
  await shot('14-account');
  await click('.account button', 'Sign out');
  await waitFor(`document.querySelector('.signin-card') && location.hash === '#/'`, 'signed out');
  const afterSignOut = await ev(`(async () => (await fetch('/api/projects')).status)()`);
  if (afterSignOut !== 401) throw new Error(`after sign-out /api/projects answered ${afterSignOut}`);
  ok('account page: a wrong current password is refused; pilot consent saved; sign out ends the session on the server (API now 401)');

  await type('.signin-card [name=email]', 'creator@example.com');
  await type('.signin-card [name=password]', 'not my password!');
  await submitForm('.signin-card');
  await waitFor(`document.querySelector('.signin-card [role=alert]')?.textContent === 'Email or password is incorrect.' && document.activeElement.name === 'password'`, 'wrong password');
  await type('.signin-card [name=password]', 'three unrelated words');
  await submitForm('.signin-card');
  await waitFor(`document.querySelectorAll('.project-card').length === 1 && !document.querySelector('.signin-card')`, 'signed in again');
  ok('sign in: a wrong password gets the generic message and focus; the right one restores their projects');

  // A forgotten password: whoever runs the server resets it from the command line while the server is up.
  const reset = spawnSync(process.execPath, ['scripts/reset-password.mjs', 'creator@example.com'], { cwd: root, env: { ...process.env, DATA_DIR: path.join(tmp, 'data-auth') }, encoding: 'utf8' });
  const temporary = /^ {2}(\S+)$/m.exec(reset.stdout)?.[1];
  if (reset.status !== 0 || !temporary) throw new Error(`password reset failed: ${reset.stderr}`);
  await ev('location.reload()');
  await waitFor(`document.querySelector('.signin-card .pw-field')?.textContent.includes('Forgot it?')`, 'signed out by the reset');
  await type('.signin-card [name=email]', 'creator@example.com');
  await type('.signin-card [name=password]', temporary);
  await submitForm('.signin-card');
  await waitFor(`document.querySelectorAll('.project-card').length === 1 && !document.querySelector('.signin-card')`, 'signed in with the temporary password');
  ok('a forgotten password: a reset signs them out, and the temporary password brings their projects back');

  // An account from before the privacy policy (or a newer version of it) agrees before anything else loads.
  const authDb = new DatabaseSync(path.join(tmp, 'data-auth', 'createnova.db'));
  authDb.prepare("UPDATE users SET policy_version = NULL WHERE email = 'creator@example.com'").run();
  authDb.close();
  await ev('location.reload()');
  await waitFor(`document.querySelector('#agree-title')?.textContent === 'Before you continue' && getComputedStyle(document.querySelector('.rail')).display === 'none'`, 'agreement screen');
  const blocked = await ev(`(async () => (await fetch('/api/projects')).status)()`);
  if (blocked !== 403) throw new Error(`before agreeing /api/projects answered ${blocked}`);
  await shot('15-agreement');
  await click('.signin-card button', 'Agree and continue');
  await waitFor(`document.querySelectorAll('.project-card').length === 1 && !document.querySelector('#agree-title')`, 'agreed, projects back');
  ok('an account that hasn\'t agreed to the current privacy policy sees only the agreement (API 403) until it agrees');

  await send('Page.navigate', { url: `${authUrl}privacy` });
  await waitFor(`document.querySelector('.policy h1')?.textContent === 'Privacy policy and terms'`, 'privacy page');
  await shot('16-privacy');
  ok('the privacy policy page is public and passes the same accessibility audit');
} catch (err) {
  console.error(`\n✖ ${err.message}`);
  console.error(`\nServer log (last 2 KB):\n${serverLog.slice(-2048)}`);
  process.exitCode = 1;
}

// The account scenario provokes 401s and 403s on purpose (wrong password, bad invite, API after sign-out);
// Chrome logs each as "Failed to load resource". Only those, from that server, are expected.
if (a11y.length) {
  console.error(`\n✖ accessibility (${a11y.length}):\n  ${[...new Set(a11y)].join('\n  ')}`);
  process.exitCode = 1;
} else if (!process.exitCode) {
  console.log('\n✔ accessibility audit clean on every screen photographed');
}
const real = problems.filter((p) => !/suggestqueries|wikipedia/.test(p) && !(authUrl && p.includes(authUrl) && /status of 40[13]/.test(p)));
if (real.length) {
  console.error(`\n✖ browser problems:\n${real.join('\n')}`);
  process.exitCode = 1;
} else if (!process.exitCode) {
  console.log(`\n✔ no console errors · screenshots in ${path.relative(root, outDir)}/`);
}
ws.close();
cleanup();
process.exit(process.exitCode || 0);
