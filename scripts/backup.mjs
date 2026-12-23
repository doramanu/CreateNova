#!/usr/bin/env node
// npm run backup                      -> backups/createnova-<UTC time>/ (DATA_DIR from the environment, default data/)
// npm run backup -- --out D:/bk --keep 14
// npm run backup -- --verify backups/createnova-20270101-030000Z
//
// Safe while the server is running. Restore: stop the server, then copy the backup's createnova.db,
// assets/ and exports/ into DATA_DIR (see docs/OPERATIONS.md).
import path from 'node:path';
import { loadConfig } from '../server/config.js';
import { backup, verifyBackup } from '../server/backup.js';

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
    const { dir, manifest: m, pruned } = backup({ dataDir, outRoot: path.resolve(opt('out') || 'backups'), keep });
    const rel = path.relative(process.cwd(), dir);
    console.log(`✔ ${rel && !rel.startsWith('..') ? rel : dir}`);
    console.log(`  database: schema v${m.database.schemaVersion}, ${mb(m.database.bytes)}, ${Object.entries(m.database.rows).map(([t, n]) => `${n} ${t}`).join(', ')}`);
    console.log(`  files: ${m.files.count} (${mb(m.files.bytes)}), verified`);
    if (pruned.length) console.log(`  removed ${pruned.length} older backup${pruned.length === 1 ? '' : 's'} (keeping ${keep})`);
  }
} catch (err) {
  console.error(`✖ ${err.message}`);
  process.exit(1);
}
