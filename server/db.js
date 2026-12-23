import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// Ordered, append-only migrations. Never edit one that has shipped; add a new entry.
const MIGRATIONS = [
  `CREATE TABLE projects (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     topic TEXT NOT NULL DEFAULT '',
     audience TEXT NOT NULL DEFAULT '',
     goal TEXT NOT NULL DEFAULT '',
     transcript TEXT NOT NULL DEFAULT '',
     is_demo INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE variants (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     slot INTEGER NOT NULL,
     status TEXT NOT NULL,
     version INTEGER NOT NULL DEFAULT 0,
     data TEXT,
     error TEXT,
     updated_at TEXT NOT NULL,
     UNIQUE (project_id, slot)
   );
   CREATE TABLE variant_versions (
     variant_id TEXT NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
     version INTEGER NOT NULL,
     data TEXT NOT NULL,
     source TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (variant_id, version)
   );
   CREATE TABLE jobs (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     status TEXT NOT NULL,
     slots TEXT NOT NULL,
     done INTEGER NOT NULL DEFAULT 0,
     results TEXT NOT NULL DEFAULT '{}',
     provider TEXT NOT NULL,
     cancel_requested INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX jobs_project ON jobs(project_id, created_at);
   CREATE TABLE exports (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     manifest TEXT NOT NULL,
     created_at TEXT NOT NULL
   );`,
  // 2: design studio. Uploaded assets and a per-project brand kit.
  `ALTER TABLE projects ADD COLUMN brand TEXT NOT NULL DEFAULT '{}';
   CREATE TABLE assets (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     file TEXT NOT NULL,
     src TEXT NOT NULL,
     format TEXT NOT NULL,
     width INTEGER NOT NULL,
     height INTEGER NOT NULL,
     bytes INTEGER NOT NULL,
     name TEXT NOT NULL DEFAULT '',
     created_at TEXT NOT NULL
   );
   CREATE INDEX assets_project ON assets(project_id, created_at);`,
  // 3: research and planning. A board of reference videos, their links to briefs, a planned publish
  // date, and YouTube API bookkeeping (quota spent per Pacific day, cached responses).
  `ALTER TABLE projects ADD COLUMN planned_for TEXT;
   CREATE TABLE reference_videos (
     id TEXT PRIMARY KEY,
     video_id TEXT UNIQUE,
     url TEXT NOT NULL DEFAULT '',
     title TEXT NOT NULL,
     channel_id TEXT,
     channel_title TEXT NOT NULL DEFAULT '',
     published_at TEXT,
     duration_seconds INTEGER,
     view_count INTEGER,
     like_count INTEGER,
     thumbnail_url TEXT,
     observation TEXT NOT NULL DEFAULT '',
     tags TEXT NOT NULL DEFAULT '[]',
     source TEXT NOT NULL,
     fetched_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE project_references (
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     reference_id TEXT NOT NULL REFERENCES reference_videos(id) ON DELETE CASCADE,
     note TEXT NOT NULL DEFAULT '',
     created_at TEXT NOT NULL,
     PRIMARY KEY (project_id, reference_id)
   );
   CREATE INDEX project_references_ref ON project_references(reference_id);
   CREATE TABLE api_usage (
     day TEXT NOT NULL,
     api TEXT NOT NULL,
     units INTEGER NOT NULL DEFAULT 0,
     calls INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (day, api)
   );
   CREATE TABLE api_cache (
     key TEXT PRIMARY KEY,
     body TEXT NOT NULL,
     fetched_at TEXT NOT NULL
   );`,
  // 4: test results. One Studio test per export; each arm is pinned to the exact exported version.
  `CREATE TABLE experiments (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     export_id TEXT NOT NULL UNIQUE REFERENCES exports(id) ON DELETE CASCADE,
     started_on TEXT,
     ended_on TEXT,
     outcome TEXT,
     winner_option INTEGER,
     notes TEXT NOT NULL DEFAULT '',
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX experiments_project ON experiments(project_id, created_at);
   CREATE TABLE experiment_arms (
     experiment_id TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
     option INTEGER NOT NULL,
     variant_id TEXT NOT NULL,
     version INTEGER NOT NULL,
     angle TEXT NOT NULL,
     title TEXT NOT NULL,
     thumbnail_text TEXT NOT NULL DEFAULT '',
     file TEXT NOT NULL,
     sha256 TEXT NOT NULL,
     watch_share REAL,
     impressions INTEGER,
     clicks INTEGER,
     PRIMARY KEY (experiment_id, option)
   );`,
  // 5: lessons log. Dated observations in the creator's words, optionally from a test, linked to briefs.
  `CREATE TABLE lessons (
     id TEXT PRIMARY KEY,
     text TEXT NOT NULL,
     observed_on TEXT NOT NULL,
     experiment_id TEXT REFERENCES experiments(id) ON DELETE SET NULL,
     favours TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE project_lessons (
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     lesson_id TEXT NOT NULL REFERENCES lessons(id) ON DELETE CASCADE,
     created_at TEXT NOT NULL,
     PRIMARY KEY (project_id, lesson_id)
   );
   CREATE INDEX project_lessons_lesson ON project_lessons(lesson_id);`,
  // 6: published performance. The video a project became, and dated metric snapshots imported from a Studio
  // CSV export or typed in. Re-importing the same period on the same day replaces that snapshot.
  `ALTER TABLE projects ADD COLUMN published_video_id TEXT;
   CREATE UNIQUE INDEX projects_published_video ON projects(published_video_id) WHERE published_video_id IS NOT NULL;
   CREATE TABLE video_stats (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     video_id TEXT NOT NULL,
     captured_on TEXT NOT NULL,
     period TEXT NOT NULL DEFAULT '',
     source TEXT NOT NULL,
     views INTEGER,
     impressions INTEGER,
     ctr REAL,
     watch_hours REAL,
     avg_view_seconds INTEGER,
     created_at TEXT NOT NULL,
     UNIQUE (project_id, captured_on, period)
   );`
];

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const current = db.prepare('PRAGMA user_version').get().user_version;
  for (let v = current; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  return db;
}
