#!/usr/bin/env node
// npm run reset-password -- creator@example.com            (DATA_DIR from the environment, default data/)
// npm run pilot -- --reset-password creator@example.com    for a pilot started with npm run pilot
//
// For the person who runs a copy with accounts on. Gives the account a temporary password, shown once here, and
// signs it out everywhere. Works while the server runs. See docs/PILOT.md.
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../server/config.js';
import { openDb, SCHEMA_VERSION } from '../server/db.js';
import { Store } from '../server/store.js';
import { normalizeEmail, resetPassword } from '../server/auth.js';

const fail = (message) => { console.error(`✖ ${message}`); process.exit(1); };

const email = normalizeEmail(process.argv[2]);
if (!email || process.argv.length > 3) fail('Give the email address of one account, for example: npm run reset-password -- creator@example.com');
const file = path.join(loadConfig().dataDir, 'createnova.db');
if (!fs.existsSync(file)) fail(`no database at ${file}`);
// Opening a database upgrades it, which is the server's job: doing it here could change it under a running one.
const peek = new DatabaseSync(file, { readOnly: true });
const version = peek.prepare('PRAGMA user_version').get().user_version;
peek.close();
if (version !== SCHEMA_VERSION) fail(`the database is at schema v${version} and this copy of the app uses v${SCHEMA_VERSION}; restart the server on this version first`);

const db = openDb(file);
const done = await resetPassword(new Store(db), email);
db.close();
if (!done) fail(`no account uses ${email}`);
console.log(`✔ New temporary password for ${email}:

  ${done.password}

It isn't stored or shown again. The old password no longer works, and ${done.signedOut === 0 ? 'nobody was signed in' : `${done.signedOut} signed-in session${done.signedOut === 1 ? ' was' : 's were'} ended`}.
Send it to them privately, and ask them to change it on their Account page.`);
