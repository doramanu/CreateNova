import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

// Owner of every row when accounts are off (and of pre-accounts data until the first account claims it).
export const LOCAL_USER_ID = '00000000-0000-4000-8000-000000000001';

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
   );`,
  // 7: accounts. Every top-level row gets an owner. Without AUTH=on everything belongs to the built-in local
  // user, so single-user installs behave as before; the first account created claims that data.
  // reference_videos is rebuilt because "one row per video" becomes "one row per video per owner".
  { foreignKeysOff: true, sql: `
   CREATE TABLE users (
     id TEXT PRIMARY KEY,
     email TEXT UNIQUE,
     name TEXT NOT NULL DEFAULT '',
     password_hash TEXT,
     is_local INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL,
     last_login_at TEXT
   );
   INSERT INTO users (id, email, name, is_local, created_at) VALUES ('${LOCAL_USER_ID}', NULL, 'Local', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at TEXT NOT NULL,
     expires_at TEXT NOT NULL,
     last_seen_at TEXT NOT NULL
   );
   CREATE INDEX sessions_user ON sessions(user_id);
   ALTER TABLE projects ADD COLUMN owner_id TEXT NOT NULL DEFAULT '${LOCAL_USER_ID}' REFERENCES users(id) ON DELETE CASCADE;
   CREATE INDEX projects_owner ON projects(owner_id, updated_at);
   DROP INDEX projects_published_video;
   CREATE UNIQUE INDEX projects_published_video ON projects(owner_id, published_video_id) WHERE published_video_id IS NOT NULL;
   ALTER TABLE lessons ADD COLUMN owner_id TEXT NOT NULL DEFAULT '${LOCAL_USER_ID}' REFERENCES users(id) ON DELETE CASCADE;
   CREATE INDEX lessons_owner ON lessons(owner_id, observed_on);
   CREATE TABLE reference_videos_new (
     id TEXT PRIMARY KEY,
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     video_id TEXT,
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
     updated_at TEXT NOT NULL,
     UNIQUE (owner_id, video_id)
   );
   INSERT INTO reference_videos_new SELECT id, '${LOCAL_USER_ID}', video_id, url, title, channel_id, channel_title, published_at, duration_seconds,
     view_count, like_count, thumbnail_url, observation, tags, source, fetched_at, created_at, updated_at FROM reference_videos;
   DROP TABLE reference_videos;
   ALTER TABLE reference_videos_new RENAME TO reference_videos;` },
  // 8: pilot consent. Off until the person ticks it on their account page; the pilot report reads only
  // accounts that did (plus the local user, whose data belongs to whoever runs the report).
  `ALTER TABLE users ADD COLUMN pilot_opt_in INTEGER NOT NULL DEFAULT 0;`,
  // 9: a creator's verdict on a flag, with an optional reason picked from a fixed list. Keyed by a hash of the flag,
  // so the flagged words are never stored. And the "check this" rules a creator has quieted for their account.
  `CREATE TABLE flag_feedback (
     variant_id TEXT NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
     flag_key TEXT NOT NULL,
     code TEXT NOT NULL,
     severity TEXT NOT NULL CHECK (severity IN ('warning', 'error')),
     verdict TEXT NOT NULL CHECK (verdict IN ('fair', 'wrong')),
     reason TEXT CHECK (reason IS NULL OR (verdict = 'wrong' AND reason IN ('in-video', 'framing', 'misread', 'other'))),
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (variant_id, flag_key)
   );
   CREATE TABLE quiet_rules (
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     code TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (owner_id, code)
   );`,
  // 10: the upload kit (description, chapters, tags, Studio checklist) as the creator edited it. Null until they do.
  `ALTER TABLE projects ADD COLUMN upload_kit TEXT;`,
  // 11: the niche radar. Channels a creator watches, with when they last looked at the digest, and the ideas
  // board: a video idea, where it came from (a JSON snapshot of the outlier or question), and the brief it became.
  `CREATE TABLE watched_channels (
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     channel_id TEXT NOT NULL,
     handle TEXT,
     title TEXT NOT NULL,
     added_at TEXT NOT NULL,
     PRIMARY KEY (owner_id, channel_id)
   );
   ALTER TABLE users ADD COLUMN radar_seen_at TEXT;
   CREATE TABLE ideas (
     id TEXT PRIMARY KEY,
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     text TEXT NOT NULL,
     source TEXT NOT NULL CHECK (source IN ('outlier', 'question', 'lesson', 'manual')),
     source_ref TEXT,
     status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'used', 'dismissed')),
     project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE INDEX ideas_owner ON ideas (owner_id, created_at);`,

  // 12: search phrases saved from the competition read become ideas too. SQLite can't change a CHECK in place, so
  // the table is rebuilt (nothing references ideas, but the rebuild still runs with the usual foreign-key check).
  { foreignKeysOff: true, sql: `
   CREATE TABLE ideas_new (
     id TEXT PRIMARY KEY,
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     text TEXT NOT NULL,
     source TEXT NOT NULL CHECK (source IN ('outlier', 'question', 'lesson', 'search', 'manual')),
     source_ref TEXT,
     status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'used', 'dismissed')),
     project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   INSERT INTO ideas_new SELECT id, owner_id, text, source, source_ref, status, project_id, created_at, updated_at FROM ideas;
   DROP TABLE ideas;
   ALTER TABLE ideas_new RENAME TO ideas;
   CREATE INDEX ideas_owner ON ideas (owner_id, created_at);` },

  // 13: early performance. Videos followed after publishing (the creator's linked videos, and in demo mode the
  // demo channel's uploads), and dated view counts for each: sampled from public data, or from the demo's history.
  `CREATE TABLE tracked_videos (
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     video_id TEXT NOT NULL,
     channel_id TEXT,
     title TEXT NOT NULL DEFAULT '',
     published_at TEXT NOT NULL,
     created_at TEXT NOT NULL,
     PRIMARY KEY (owner_id, video_id)
   );
   CREATE INDEX tracked_videos_channel ON tracked_videos (owner_id, channel_id, published_at);
   CREATE TABLE view_samples (
     owner_id TEXT NOT NULL,
     video_id TEXT NOT NULL,
     at TEXT NOT NULL,
     views INTEGER NOT NULL CHECK (views >= 0),
     source TEXT NOT NULL,
     PRIMARY KEY (owner_id, video_id, at),
     FOREIGN KEY (owner_id, video_id) REFERENCES tracked_videos (owner_id, video_id) ON DELETE CASCADE
   );`,

  // 14: the YouTube Analytics connection. One per account. The refresh token is sealed with GOOGLE_TOKEN_KEY
  // (AES-256-GCM), so the database alone holds nothing usable; it is cleared when the connection is revoked.
  // oauth_states holds the few minutes between "Connect" and Google's redirect back (state hash, PKCE verifier).
  `CREATE TABLE google_connections (
     owner_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     channel_id TEXT,
     channel_title TEXT NOT NULL DEFAULT '',
     token TEXT,
     scopes TEXT NOT NULL DEFAULT '',
     status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
     connected_at TEXT NOT NULL,
     last_sync_at TEXT,
     last_error TEXT
   );
   CREATE TABLE oauth_states (
     state_hash TEXT PRIMARY KEY,
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     verifier TEXT NOT NULL,
     created_at TEXT NOT NULL
   );`,
  // 15: YouTube's 30-day rule for the research board. A reference whose YouTube details could not be refreshed
  // in time (or whose video is gone) keeps the creator's note and link, and `cleared` says why the rest went.
  `ALTER TABLE reference_videos ADD COLUMN cleared TEXT;
   CREATE INDEX reference_videos_fetched ON reference_videos (source, fetched_at);
   CREATE INDEX api_cache_fetched ON api_cache (fetched_at);`,
  // 16: the same rule for a watched channel's name and a followed video's title and publish time: when each was
  // last read from YouTube, so the daily pass can refresh or remove it.
  `ALTER TABLE watched_channels ADD COLUMN refreshed_at TEXT;
   UPDATE watched_channels SET refreshed_at = added_at;
   ALTER TABLE tracked_videos ADD COLUMN fetched_at TEXT;
   UPDATE tracked_videos SET fetched_at = created_at;`,
  // 17: which version of the privacy policy and terms (/privacy) an account agreed to, and when.
  `ALTER TABLE users ADD COLUMN policy_version TEXT;
   ALTER TABLE users ADD COLUMN policy_accepted_at TEXT;`,
  // 18: each account's share of the day's YouTube quota, so one account can't spend everyone's day.
  `CREATE TABLE api_usage_owner (
     day TEXT NOT NULL,
     api TEXT NOT NULL,
     owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     units INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (day, api, owner_id)
   );`,
  // 19: indexes for foreign keys that were searched without one: a project's exports (counted on every project in
  // the list), and the ideas and lessons a deleted project or test leaves behind.
  `CREATE INDEX exports_project ON exports(project_id, created_at);
   CREATE INDEX ideas_project ON ideas(project_id);
   CREATE INDEX lessons_experiment ON lessons(experiment_id);`,
  // 20: what kind of video a project is. In a vlog, a claim the transcript never says asks instead of blocking.
  `ALTER TABLE projects ADD COLUMN format TEXT NOT NULL DEFAULT 'lesson' CHECK (format IN ('lesson', 'vlog'));`,
  // 21: "It's shown on screen, not said" as a reason a flag is not a problem. SQLite can't change a CHECK in place,
  // so the table is rebuilt; nothing references it.
  { foreignKeysOff: true, sql: `
   CREATE TABLE flag_feedback_new (
     variant_id TEXT NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
     flag_key TEXT NOT NULL,
     code TEXT NOT NULL,
     severity TEXT NOT NULL CHECK (severity IN ('warning', 'error')),
     verdict TEXT NOT NULL CHECK (verdict IN ('fair', 'wrong')),
     reason TEXT CHECK (reason IS NULL OR (verdict = 'wrong' AND reason IN ('in-video', 'shown', 'framing', 'misread', 'other'))),
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     PRIMARY KEY (variant_id, flag_key)
   );
   INSERT INTO flag_feedback_new SELECT variant_id, flag_key, code, severity, verdict, reason, created_at, updated_at FROM flag_feedback;
   DROP TABLE flag_feedback;
   ALTER TABLE flag_feedback_new RENAME TO flag_feedback;` }
];

/** The schema version this copy of the app uses. */
export const SCHEMA_VERSION = MIGRATIONS.length;

// `upTo` stops at an older schema version; only the migration tests use it.
export function openDb(file, { upTo = MIGRATIONS.length } = {}) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  const current = db.prepare('PRAGMA user_version').get().user_version;
  // A database made just now, as opposed to one that is merely empty: the demo is seeded only into a new one.
  Object.defineProperty(db, 'created', { value: current === 0 });
  for (let v = current; v < upTo; v++) {
    const m = typeof MIGRATIONS[v] === 'string' ? { sql: MIGRATIONS[v] } : MIGRATIONS[v];
    // Rebuilding a table means dropping it, which would cascade into its children with foreign keys on.
    // SQLite's documented procedure: switch them off outside the transaction, then verify before committing.
    if (m.foreignKeysOff) db.exec('PRAGMA foreign_keys = OFF');
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      if (m.foreignKeysOff) {
        const broken = db.prepare('PRAGMA foreign_key_check').all();
        if (broken.length) throw new Error(`migration ${v + 1} broke ${broken.length} foreign keys (first: ${JSON.stringify(broken[0])})`);
      }
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    } finally {
      if (m.foreignKeysOff) db.exec('PRAGMA foreign_keys = ON');
    }
  }
  return db;
}
