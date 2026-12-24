#!/usr/bin/env node
// npm run backup                      -> backups/createnova-<UTC time>/ (DATA_DIR from the environment, default data/;
//                                        BACKUP_DIR sets where backups go, /backups in the Docker image)
// npm run backup -- --out D:/bk --keep 14
// npm run backup -- --max-age-days 0     (keeps everything; by default backups older than 30 days are removed)
// npm run backup -- --verify backups/createnova-20270101-030000Z
//
// Safe while the server is running. Restore: stop the server, then copy the backup's createnova.db,
// assets/ and exports/ into DATA_DIR (see docs/OPERATIONS.md).
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { backup, verifyBackup, BACKUP_MAX_AGE_DAYS } from '../server/backup.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;

try {
  if (opt('verify')) {
    const m = verifyBackup(path.resolve(opt('verify')));
    console.log(`✔ verified backup from ${m.createdAt}: schema v${m.database.schemaVersion}, ${m.database.rows.projects} projects, ${m.files.count} files`);
  } else {
    const { dataDir } = loadConfig();
    const keep = Number(opt('keep') || 0);
    const maxAgeDays = opt('max-age-days') === undefined ? BACKUP_MAX_AGE_DAYS : Number(opt('max-age-days'));
    if (![keep, maxAgeDays].every((n) => Number.isInteger(n) && n >= 0)) throw new Error('--keep and --max-age-days take a whole number, 0 or more');
    const { dir, manifest: m, pruned } = backup({ dataDir, outRoot: path.resolve(opt('out') || process.env.BACKUP_DIR || 'backups'), keep, maxAgeDays });
    const rel = path.relative(process.cwd(), dir);
    console.log(`✔ ${rel && !rel.startsWith('..') ? rel : dir}`);
    console.log(`  database: schema v${m.database.schemaVersion}, ${mb(m.database.bytes)}, ${Object.entries(m.database.rows).map(([t, n]) => `${n} ${t}`).join(', ')}`);
    console.log(`  files: ${m.files.count} (${mb(m.files.bytes)}), verified`);
    if (pruned.length) console.log(`  removed ${pruned.length} older backup${pruned.length === 1 ? '' : 's'}: ${pruned.join(', ')}`);
  }
} catch (err) {
  console.error(`✖ ${err.message}`);
  process.exit(1);
}
