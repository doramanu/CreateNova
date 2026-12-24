#!/usr/bin/env node
// npm run pilot-report                     markdown to stdout (DATA_DIR from the environment, default data/)
// npm run pilot-report -- --out pilot.md --json pilot.json
// npm run pilot-report -- --no-local       only accounts that opted in, not the built-in local user
//
// Reads a read-only connection; safe while the server runs. See docs/PILOT.md.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../server/config.js';
import { pilotReport, pilotMarkdown, PILOT_MIN_SCHEMA } from '../server/pilot.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const file = path.join(loadConfig().dataDir, 'createnova.db');
if (!fs.existsSync(file)) { console.error(`✖ no database at ${file}`); process.exit(1); }
const db = new DatabaseSync(file, { readOnly: true });
const version = db.prepare('PRAGMA user_version').get().user_version;
if (version < PILOT_MIN_SCHEMA) { console.error(`✖ database is at schema v${version}; start the server once to upgrade it`); process.exit(1); }
const report = pilotReport(db, { includeLocal: !args.includes('--no-local') });
db.close();
const md = pilotMarkdown(report);
if (opt('json')) fs.writeFileSync(opt('json'), `${JSON.stringify(report, null, 2)}\n`);
if (opt('out')) { fs.writeFileSync(opt('out'), md); console.log(`✔ ${opt('out')}`); } else process.stdout.write(md);
