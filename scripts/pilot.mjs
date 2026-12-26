#!/usr/bin/env node
// npm run pilot                            start a copy for invited creators (asks for your name and contact once)
// npm run pilot -- --name "…" --contact …  answer those up front, or change them
// npm run pilot -- --new-invite            replace the invite code; existing accounts keep working
// npm run pilot -- --backups D:/bk         keep the daily backups there from now on
// npm run pilot -- --port 3200             use another port from now on
// npm run pilot -- --reset-password a@b.co  a temporary password for a creator who forgot theirs
// npm run pilot -- --report --out p.md     the pilot report for these creators (see docs/PILOT.md)
//
// Accounts and invites on, its own data folder, a checked backup now and every day it runs. It only answers on
// this computer until you open a tunnel to it.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline/promises';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { backup } from '../server/backup.js';
import { loadConfig } from '../server/config.js';
import { pilotHome, readSettings, saveSettings, mergeSettings, settingsProblems, isContact, pilotEnv, pilotPaths, backupDue, syncedFolder } from '../server/pilotMode.js';

const fail = (message) => { console.error(`✖ ${message}`); process.exit(1); };

async function askMissing(flags, saved) {
  if (!process.stdin.isTTY) return;
  const ask = async (question, ok) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try { for (;;) { const a = (await rl.question(question)).trim(); if (ok(a)) return a; } } finally { rl.close(); }
  };
  if (!(flags.name ?? saved.name)) flags.name = await ask('Who runs this pilot? Creators see this on the privacy policy: ', Boolean);
  if (!(flags.contact ?? saved.contact)) flags.contact = await ask('Email address or web page for their questions: ', isContact);
}

const portFree = (port) => new Promise((resolve) => {
  const probe = net.createServer().once('error', () => resolve(false)).once('listening', () => probe.close(() => resolve(true)));
  probe.listen(port, '127.0.0.1');
});

async function ready(url) {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${url}/api/health`)).ok) return; } catch { /* not listening yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('the server did not start');
}

let flags;
try {
  flags = parseArgs({ options: {
    name: { type: 'string' }, contact: { type: 'string' }, port: { type: 'string' }, backups: { type: 'string' },
    'new-invite': { type: 'boolean' }, report: { type: 'boolean' }, 'reset-password': { type: 'string' }, out: { type: 'string' }, json: { type: 'string' }
  } }).values;
} catch (err) { fail(err.message); }

const home = pilotHome();
let saved;
try { saved = readSettings(home); } catch (err) { fail(err.message); }

if (flags['reset-password'] !== undefined) {
  process.env.DATA_DIR = pilotPaths(home).data;
  process.argv.splice(2, Infinity, flags['reset-password']);
  await import('./reset-password.mjs');
} else if (flags.report) {
  process.env.DATA_DIR = pilotPaths(home).data;
  process.argv.push('--no-local'); // nobody uses this copy without an account
  await import('./pilot-report.mjs');
} else {
  await askMissing(flags, saved);
  const settings = mergeSettings(saved, flags);
  const problems = settingsProblems(settings);
  if (problems.length) fail(`The pilot needs:\n  ${problems.join('\n  ')}`);
  if (!(await portFree(settings.port))) fail(`Port ${settings.port} is in use. Is the pilot already running? Stop it, or pick another port with --port.`);
  saveSettings(home, settings);

  const { data, backups } = pilotPaths(home, settings);
  const synced = syncedFolder(home) || syncedFolder(backups);
  if (synced) console.warn(`! This pilot is in a ${synced} folder, so creators' transcripts are uploaded there too. Set PILOT_DIR (or --backups) to a folder outside it.`);

  // Before the server touches the database: an update may change its format.
  if (fs.existsSync(path.join(data, 'createnova.db'))) {
    try { console.log(`✔ backed up to ${backup({ dataDir: data, outRoot: backups }).dir}`); } catch (err) { fail(`Not started, because the backup failed: ${err.message}`); }
  }

  Object.assign(process.env, pilotEnv(home, settings));
  const script = fileURLToPath(new URL('./backup.mjs', import.meta.url));
  let backingUp = false;
  // Hourly, because a daily timer never fires on a computer that sleeps every night. In its own process, so
  // copying the files doesn't hold up creators.
  setInterval(() => {
    if (backingUp || !backupDue(backups)) return;
    backingUp = true;
    execFile(process.execPath, [script], { env: process.env }, (err, stdout, stderr) => {
      backingUp = false;
      if (err) console.error(`✖ Daily backup failed; trying again in an hour. ${stderr.trim() || err.message}`);
      else console.log(stdout.trim());
    });
  }, 60 * 60 * 1000).unref();

  await import('../server/main.js');
  const url = `http://127.0.0.1:${settings.port}`;
  try { await ready(url); } catch (err) { fail(err.message); }
  const { textProvider, imageProvider } = loadConfig();
  const billed = [textProvider, imageProvider].includes('openai');
  console.log(`
Pilot running, on this computer only: ${url}
  Invite code   ${settings.inviteCode}
  Data          ${data}
  Backups       ${backups}
  Titles        ${textProvider === 'fixture' ? 'built-in generator' : textProvider}${billed ? "\n  ! Creators' requests are billed to your OpenAI key" : ''}

To give creators a link:   tailscale funnel --bg ${settings.port}
To close the link again:   tailscale funnel reset
Setup and what to send them: docs/PILOT.md. Stop with Ctrl+C.
`);
}
