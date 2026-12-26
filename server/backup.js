// Backups that are safe to take while the server is running, and that are checked before they count.
//
// Order matters: the database is snapshotted first (VACUUM INTO reads one consistent transaction), then
// the image and export files are copied. A file is always written before the row that points at it, so
// every file the snapshot references already exists when the copy starts; files created afterwards are
// harmless extras.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const DB_FILE = 'createnova.db';
const FILE_DIRS = ['assets', 'exports'];

const stamp = (d = new Date()) => d.toISOString().replace(/\.\d+Z$/, 'Z').replace(/[-:]/g, '').replace('T', '-');

function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath ?? e.path, e.name));
}

function counts(db) {
  const n = (table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
  const has = (table) => Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));
  return Object.fromEntries(['users', 'projects', 'variant_versions', 'exports', 'experiments', 'reference_videos', 'lessons']
    .filter(has).map((t) => [t, n(t)]));
}

/** Opens a backup read-only and checks it is a whole, current CreateNova database. Throws if not. */
export function verifyBackup(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const dbFile = path.join(dir, DB_FILE);
  if (sha256File(dbFile) !== manifest.database.sha256) throw new Error('database file does not match its checksum');
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
    if (integrity !== 'ok') throw new Error(`integrity check failed: ${integrity}`);
    const version = db.prepare('PRAGMA user_version').get().user_version;
    if (version !== manifest.database.schemaVersion) throw new Error(`schema version ${version}, manifest says ${manifest.database.schemaVersion}`);
    const now = counts(db);
    for (const [table, n] of Object.entries(manifest.database.rows)) {
      if (now[table] !== n) throw new Error(`${table}: ${now[table]} rows, manifest says ${n}`);
    }
  } finally {
    db.close();
  }
  for (const f of manifest.files.list) {
    const file = path.join(dir, f.path);
    if (!fs.existsSync(file) || fs.statSync(file).size !== f.bytes) throw new Error(`missing or truncated: ${f.path}`);
  }
  return manifest;
}

/** When a backup folder was taken, from its name (createnova-20270101-030000Z), or null. */
export function takenAt(name) {
  const m = /^createnova-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})Z$/.exec(name);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
}

// A backup holds everything as it was, deleted accounts and YouTube data included. YouTube's policies allow its
// data 30 days, and the privacy policy says deleted data goes, so backups don't outlive that by default.
export const BACKUP_MAX_AGE_DAYS = 30;

/**
 * Writes <outRoot>/createnova-<UTC stamp>/ with the database, the files and a manifest, verifies it, then removes
 * backups in outRoot older than `maxAgeDays` (0 keeps them) and all but the newest `keep` (0 keeps them).
 * The backup just taken is never removed. Returns the manifest, the directory and what was removed.
 */
export function backup({ dataDir, outRoot, keep = 0, maxAgeDays = BACKUP_MAX_AGE_DAYS, now = new Date() }) {
  const source = path.join(dataDir, DB_FILE);
  if (!fs.existsSync(source)) throw new Error(`no database at ${source}`);
  fs.mkdirSync(outRoot, { recursive: true });
  const dir = path.join(outRoot, `createnova-${stamp(now)}`);
  if (fs.existsSync(dir)) throw new Error(`${dir} already exists`);
  const partial = `${dir}.partial`;
  fs.rmSync(partial, { recursive: true, force: true });
  fs.mkdirSync(partial);

  try {
    const target = path.join(partial, DB_FILE);
    const db = new DatabaseSync(source);
    let rows, schemaVersion;
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
      const snap = new DatabaseSync(target, { readOnly: true });
      try {
        rows = counts(snap);
        schemaVersion = snap.prepare('PRAGMA user_version').get().user_version;
      } finally {
        snap.close();
      }
    } finally {
      db.close();
    }

    const list = [];
    for (const sub of FILE_DIRS) {
      for (const file of walk(path.join(dataDir, sub))) {
        const rel = path.relative(dataDir, file);
        const copy = path.join(partial, rel);
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        // The app keeps running during a backup, so a file listed a moment ago may be gone now (a project deleted,
        // the daily sweep). Leave it out rather than fail the whole backup.
        try { fs.copyFileSync(file, copy); } catch (err) {
          if (err.code === 'ENOENT') continue;
          throw err;
        }
        list.push({ path: rel.split(path.sep).join('/'), bytes: fs.statSync(copy).size });
      }
    }

    const manifest = {
      app: 'createnova',
      createdAt: now.toISOString(),
      database: { file: DB_FILE, schemaVersion, sha256: sha256File(target), bytes: fs.statSync(target).size, rows },
      files: { count: list.length, bytes: list.reduce((s, f) => s + f.bytes, 0), list }
    };
    fs.writeFileSync(path.join(partial, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
    verifyBackup(partial);
    // Only a verified backup gets its final name, so a crash mid-way never leaves something that looks whole.
    fs.renameSync(partial, dir);

    const all = fs.readdirSync(outRoot).filter((n) => takenAt(n) !== null && n !== path.basename(dir)).sort();
    const tooOld = maxAgeDays > 0 ? all.filter((n) => takenAt(n) < now.getTime() - maxAgeDays * 86_400_000) : [];
    const beyondKeep = keep > 0 ? all.slice(0, Math.max(0, all.length - (keep - 1))) : [];
    const pruned = [...new Set([...tooOld, ...beyondKeep])].sort();
    for (const old of pruned) fs.rmSync(path.join(outRoot, old), { recursive: true, force: true });
    return { dir, manifest, pruned };
  } catch (err) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw err;
  }
}
