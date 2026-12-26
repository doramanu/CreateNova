import { randomUUID } from 'node:crypto';
import { parseTranscript } from '../shared/transcript.js';
import { DEFAULT_BRAND } from '../shared/layers.js';
import { analyzeTitle } from '../shared/patterns.js';
import { LOCAL_USER_ID } from './db.js';

/** Owner-scoped reads must name their owner: a missing one is a bug, not "everyone". */
const owner = (id) => {
  if (typeof id !== 'string' || !id) throw new Error('owner id required');
  return id;
};

const now = () => new Date().toISOString();
const parse = (s) => (s == null ? null : JSON.parse(s));
// Every table with an owner. A new one belongs here, or local-mode data in it is lost when accounts are switched on.
const LOCAL_DATA_TABLES = ['projects', 'reference_videos', 'lessons', 'ideas', 'watched_channels', 'tracked_videos', 'view_samples',
  'quiet_rules', 'google_connections', 'oauth_states', 'api_usage_owner'];
// An image an option or brand kit points at, as stored: "src":"/assets/<file>".
const ASSET_SRC = /\/assets\/([A-Za-z0-9][A-Za-z0-9._-]*)/g;

export const ACTIVE_JOB_STATUSES = ['queued', 'running'];

/** All SQL lives here. Routes and the job runner only see plain objects. */
export class Store {
  constructor(db) {
    this.db = db;
  }

  #txDepth = 0;

  /** Runs fn in one transaction. A tx inside another becomes a savepoint, so store methods can be combined. */
  tx(fn) {
    const nested = this.#txDepth > 0;
    const sp = `sp${this.#txDepth}`;
    this.db.exec(nested ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
    this.#txDepth++;
    try {
      const out = fn();
      this.db.exec(nested ? `RELEASE ${sp}` : 'COMMIT');
      return out;
    } catch (err) {
      this.db.exec(nested ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK');
      throw err;
    } finally {
      this.#txDepth--;
    }
  }

  // ---- projects ----
  #project(row) {
    if (!row) return null;
    return {
      id: row.id, title: row.title, topic: row.topic, audience: row.audience, goal: row.goal, format: row.format,
      transcript: row.transcript, isDemo: Boolean(row.is_demo), brand: { ...DEFAULT_BRAND, ...parse(row.brand || '{}') }, plannedFor: row.planned_for ?? null, uploadKit: parse(row.upload_kit ?? null), publishedVideoId: row.published_video_id ?? null, ownerId: row.owner_id,
      createdAt: row.created_at, updatedAt: row.updated_at
    };
  }

  createProject(fields) {
    const id = randomUUID();
    const t = now();
    this.db.prepare(`INSERT INTO projects (id, owner_id, title, topic, audience, goal, transcript, format, is_demo, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, fields.ownerId || LOCAL_USER_ID, fields.title, fields.topic || '', fields.audience || '',
      fields.goal || '', fields.transcript || '', fields.format || 'lesson', fields.isDemo ? 1 : 0, t, t);
    return this.getProject(id);
  }

  getProject(id) {
    return this.#project(this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id));
  }

  listProjects(ownerId) {
    const rows = this.db.prepare(`SELECT p.*,
        (SELECT COUNT(*) FROM variants v WHERE v.project_id = p.id AND v.status = 'ready') AS ready_variants,
        (SELECT COUNT(*) FROM exports e WHERE e.project_id = p.id) AS export_count,
        (SELECT COUNT(*) FROM experiments x WHERE x.project_id = p.id AND x.outcome IS NOT NULL) AS tested_count
      FROM projects p WHERE p.owner_id = ? ORDER BY p.updated_at DESC`).all(owner(ownerId));
    return rows.map((r) => ({
      ...this.#project(r),
      transcript: undefined,
      uploadKit: undefined,
      readyVariants: r.ready_variants,
      exportCount: r.export_count,
      stage: stageOf(r.transcript, r.ready_variants, r.export_count, r.tested_count)
    }));
  }

  updateProject(id, fields) {
    const allowed = ['title', 'topic', 'audience', 'goal', 'transcript', 'format', 'brand', 'plannedFor', 'publishedVideoId'];
    const column = (k) => ({ plannedFor: 'planned_for', publishedVideoId: 'published_video_id' }[k] || k);
    const keys = allowed.filter((k) => fields[k] !== undefined);
    if (keys.length) {
      this.db.prepare(`UPDATE projects SET ${keys.map((k) => `${column(k)} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => (k === 'brand' ? JSON.stringify(fields[k]) : fields[k])), now(), id);
    }
    return this.getProject(id);
  }

/** Merges the given parts of the upload kit into the saved one. */
  saveUploadKit(id, parts) {
    const current = this.getProject(id).uploadKit || {};
    const kit = { ...current, ...parts, updatedAt: now() };
    this.db.prepare('UPDATE projects SET upload_kit = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(kit), kit.updatedAt, id);
    return kit;
  }

  // ---- niche radar ----
  listWatched(ownerId) {
    return this.db.prepare('SELECT channel_id, handle, title, added_at, refreshed_at FROM watched_channels WHERE owner_id = ? ORDER BY added_at')
      .all(owner(ownerId)).map((r) => ({ channelId: r.channel_id, handle: r.handle, title: r.title, addedAt: r.added_at, refreshedAt: r.refreshed_at }));
  }

  addWatched(ownerId, { channelId, handle, title }, fetchedAt = now()) {
    const t = now();
    this.db.prepare(`INSERT INTO watched_channels (owner_id, channel_id, handle, title, added_at, refreshed_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner_id, channel_id) DO UPDATE SET handle = excluded.handle, title = excluded.title, refreshed_at = excluded.refreshed_at`)
      .run(owner(ownerId), channelId, handle || null, title, t, fetchedAt);
  }

  /** A watched channel's current name, as read from YouTube at `fetchedAt`, for everyone watching it. */
  refreshWatched({ channelId, title, handle }, fetchedAt) {
    this.db.prepare(`UPDATE watched_channels SET title = ?, handle = COALESCE(?, handle), refreshed_at = ?
      WHERE channel_id = ? AND (refreshed_at IS NULL OR refreshed_at < ?)`).run(title || '', handle || null, fetchedAt, channelId, fetchedAt);
  }

  /** Watched channels (one entry per channel) whose name was last read before the cutoff. */
  watchedToRefresh(cutoffIso) {
    return this.db.prepare(`SELECT channel_id, MIN(refreshed_at) AS refreshed_at FROM watched_channels WHERE title != '' AND refreshed_at < ?
      GROUP BY channel_id ORDER BY refreshed_at`).all(cutoffIso).map((r) => r.channel_id);
  }

  /** Removes a watched channel's name (the creator's own @handle stays): YouTube no longer has it, or it is too old. */
  clearWatchedName(channelId) {
    return this.db.prepare("UPDATE watched_channels SET title = '' WHERE channel_id = ? AND title != ''").run(channelId).changes;
  }

  clearStaleWatched(cutoffIso) {
    return this.db.prepare("UPDATE watched_channels SET title = '' WHERE title != '' AND refreshed_at < ?").run(cutoffIso).changes;
  }

  removeWatched(ownerId, channelId) {
    return this.db.prepare('DELETE FROM watched_channels WHERE owner_id = ? AND channel_id = ?').run(owner(ownerId), channelId).changes > 0;
  }

  radarSeenAt(ownerId) {
    return this.db.prepare('SELECT radar_seen_at FROM users WHERE id = ?').get(owner(ownerId))?.radar_seen_at ?? null;
  }

  markRadarSeen(ownerId, at = now()) {
    this.db.prepare('UPDATE users SET radar_seen_at = ? WHERE id = ?').run(at, owner(ownerId));
    return at;
  }

  #idea(r) {
    if (!r) return null;
    return { id: r.id, ownerId: r.owner_id, text: r.text, source: r.source, sourceRef: parse(r.source_ref), status: r.status,
      projectId: r.project_id, createdAt: r.created_at, updatedAt: r.updated_at };
  }

  listIdeas(ownerId) {
    return this.db.prepare("SELECT * FROM ideas WHERE owner_id = ? ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'used' THEN 1 ELSE 2 END, created_at DESC")
      .all(owner(ownerId)).map((r) => this.#idea(r));
  }

  countIdeas(ownerId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM ideas WHERE owner_id = ?').get(owner(ownerId)).n;
  }

  getIdea(id) {
    return this.#idea(this.db.prepare('SELECT * FROM ideas WHERE id = ?').get(id));
  }

  createIdea(ownerId, { text, source, sourceRef = null }) {
    const id = randomUUID();
    const t = now();
    this.db.prepare('INSERT INTO ideas (id, owner_id, text, source, source_ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, owner(ownerId), text, source, sourceRef ? JSON.stringify(sourceRef) : null, t, t);
    return this.getIdea(id);
  }

  updateIdea(id, fields) {
    const columns = { text: 'text', status: 'status', projectId: 'project_id' };
    const keys = Object.keys(columns).filter((k) => fields[k] !== undefined);
    if (keys.length) {
      this.db.prepare(`UPDATE ideas SET ${keys.map((k) => `${columns[k]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => fields[k]), now(), id);
    }
    return this.getIdea(id);
  }

  deleteIdea(id) {
    return this.db.prepare('DELETE FROM ideas WHERE id = ?').run(id).changes > 0;
  }

  touchProject(id) {
    this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now(), id);
  }

  deleteProject(id) {
    return this.db.prepare('DELETE FROM projects WHERE id = ?').run(id).changes > 0;
  }

  // ---- variants ----
  #variant(row) {
    if (!row) return null;
    return { id: row.id, projectId: row.project_id, slot: row.slot, status: row.status, version: row.version,
      ...(parse(row.data) || {}), error: row.error, updatedAt: row.updated_at };
  }

  listVariants(projectId) {
    return this.db.prepare('SELECT * FROM variants WHERE project_id = ? ORDER BY slot').all(projectId).map((r) => this.#variant(r));
  }

  getVariant(id) {
    return this.#variant(this.db.prepare('SELECT * FROM variants WHERE id = ?').get(id));
  }

  getVariantBySlot(projectId, slot) {
    return this.#variant(this.db.prepare('SELECT * FROM variants WHERE project_id = ? AND slot = ?').get(projectId, slot));
  }

  /**
   * Writes a new immutable version of a slot's variant. `expectedVersion` (optional) gives optimistic
   * concurrency for user edits; generation passes nothing and always appends.
   */
  saveVariant(projectId, slot, data, { source, expectedVersion } = {}) {
    return this.tx(() => {
      const existing = this.db.prepare('SELECT * FROM variants WHERE project_id = ? AND slot = ?').get(projectId, slot);
      if (expectedVersion !== undefined && existing && existing.version !== expectedVersion) {
        const err = new Error('version conflict');
        err.code = 'VERSION_CONFLICT';
        err.current = this.#variant(existing);
        throw err;
      }
      const t = now();
      const id = existing?.id || randomUUID();
      const version = (existing?.version || 0) + 1;
      const json = JSON.stringify(data);
      if (existing) {
        this.db.prepare(`UPDATE variants SET status = 'ready', version = ?, data = ?, error = NULL, updated_at = ? WHERE id = ?`)
          .run(version, json, t, id);
      } else {
        this.db.prepare(`INSERT INTO variants (id, project_id, slot, status, version, data, updated_at) VALUES (?, ?, ?, 'ready', ?, ?, ?)`)
          .run(id, projectId, slot, version, json, t);
      }
      this.db.prepare('INSERT INTO variant_versions (variant_id, version, data, source, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, version, json, source || 'edit', t);
      this.touchProject(projectId);
      return this.getVariant(id);
    });
  }

  /** A failed generation never overwrites a good variant: it only records the error alongside it. */
  markVariantFailed(projectId, slot, message) {
    const existing = this.db.prepare('SELECT id, version FROM variants WHERE project_id = ? AND slot = ?').get(projectId, slot);
    const t = now();
    if (existing) {
      const status = existing.version > 0 ? 'ready' : 'failed';
      this.db.prepare('UPDATE variants SET status = ?, error = ?, updated_at = ? WHERE id = ?').run(status, message, t, existing.id);
    } else {
      this.db.prepare(`INSERT INTO variants (id, project_id, slot, status, version, data, error, updated_at) VALUES (?, ?, ?, 'failed', 0, NULL, ?, ?)`)
        .run(randomUUID(), projectId, slot, message, t);
    }
  }

  // ---- flag verdicts ----
  listFlagFeedback(variantId) {
    return this.db.prepare('SELECT flag_key, code, severity, verdict, reason, updated_at FROM flag_feedback WHERE variant_id = ? ORDER BY updated_at')
      .all(variantId).map((r) => ({ key: r.flag_key, code: r.code, severity: r.severity, verdict: r.verdict, reason: r.reason, updatedAt: r.updated_at }));
  }

  /** Records, changes or (with verdict null) clears a verdict. A reason only goes with "wrong". */
  setFlagFeedback(variantId, { key, code, severity, verdict, reason = null }) {
    if (verdict == null) {
      this.db.prepare('DELETE FROM flag_feedback WHERE variant_id = ? AND flag_key = ?').run(variantId, key);
      return null;
    }
    const t = now();
    const why = verdict === 'wrong' ? reason : null;
    this.db.prepare(`INSERT INTO flag_feedback (variant_id, flag_key, code, severity, verdict, reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (variant_id, flag_key) DO UPDATE SET code = excluded.code, severity = excluded.severity, verdict = excluded.verdict,
        reason = excluded.reason, updated_at = excluded.updated_at`)
      .run(variantId, key, code, severity, verdict, why, t, t);
    return { key, code, severity, verdict, reason: why, updatedAt: t };
  }

  /** How many times this person has called each rule "not a problem", and which rules they have quieted. */
  flagRules(ownerId) {
    const wrong = this.db.prepare(`SELECT f.code, COUNT(*) AS n FROM flag_feedback f JOIN variants v ON v.id = f.variant_id
      JOIN projects p ON p.id = v.project_id WHERE p.owner_id = ? AND f.verdict = 'wrong' GROUP BY f.code`).all(owner(ownerId));
    const quiet = this.db.prepare('SELECT code FROM quiet_rules WHERE owner_id = ? ORDER BY created_at').all(owner(ownerId));
    return { wrong: Object.fromEntries(wrong.map((r) => [r.code, r.n])), quiet: quiet.map((r) => r.code) };
  }

  setQuietRule(ownerId, code, quiet) {
    if (quiet) this.db.prepare('INSERT OR IGNORE INTO quiet_rules (owner_id, code, created_at) VALUES (?, ?, ?)').run(owner(ownerId), code, now());
    else this.db.prepare('DELETE FROM quiet_rules WHERE owner_id = ? AND code = ?').run(owner(ownerId), code);
    return this.flagRules(ownerId);
  }

  listVersions(variantId) {
    return this.db.prepare('SELECT version, source, created_at, data FROM variant_versions WHERE variant_id = ? ORDER BY version DESC')
      .all(variantId).map((r) => ({ version: r.version, source: r.source, createdAt: r.created_at, ...parse(r.data) }));
  }

  getVersion(variantId, version) {
    const r = this.db.prepare('SELECT * FROM variant_versions WHERE variant_id = ? AND version = ?').get(variantId, version);
    return r ? { version: r.version, source: r.source, createdAt: r.created_at, ...parse(r.data) } : null;
  }

  // ---- jobs ----
  #job(row) {
    if (!row) return null;
    return { id: row.id, projectId: row.project_id, status: row.status, slots: parse(row.slots), done: row.done,
      results: parse(row.results), provider: row.provider, cancelRequested: Boolean(row.cancel_requested),
      createdAt: row.created_at, updatedAt: row.updated_at };
  }

  createJob(projectId, slots, provider) {
    const id = randomUUID();
    const t = now();
    const results = Object.fromEntries(slots.map((s) => [s, { status: 'queued', attempts: 0 }]));
    this.db.prepare(`INSERT INTO jobs (id, project_id, status, slots, results, provider, created_at, updated_at) VALUES (?, ?, 'queued', ?, ?, ?, ?, ?)`)
      .run(id, projectId, JSON.stringify(slots), JSON.stringify(results), provider, t, t);
    return this.getJob(id);
  }

  getJob(id) {
    return this.#job(this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id));
  }

  activeJob(projectId) {
    return this.#job(this.db.prepare(`SELECT * FROM jobs WHERE project_id = ? AND status IN ('queued', 'running') ORDER BY created_at DESC LIMIT 1`).get(projectId));
  }

  latestJob(projectId) {
    return this.#job(this.db.prepare('SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(projectId));
  }

  /** Returns the updated job, or null when it is gone (its project or account was deleted mid-run). */
  updateJob(id, { status, done, results }) {
    const job = this.getJob(id);
    if (!job) return null;
    this.db.prepare('UPDATE jobs SET status = ?, done = ?, results = ?, updated_at = ? WHERE id = ?')
      .run(status ?? job.status, done ?? job.done, JSON.stringify(results ?? job.results), now(), id);
    return this.getJob(id);
  }

  requestCancel(id) {
    this.db.prepare('UPDATE jobs SET cancel_requested = 1, updated_at = ? WHERE id = ?').run(now(), id);
    return this.getJob(id);
  }

  /** Jobs cannot survive a restart (they run in-process). Mark them so the UI offers a retry. */
  interruptStaleJobs() {
    return this.db.prepare(`UPDATE jobs SET status = 'interrupted', updated_at = ? WHERE status IN ('queued', 'running')`).run(now()).changes;
  }

  // ---- exports ----
  createExport(projectId, manifest) {
    this.db.prepare('INSERT INTO exports (id, project_id, manifest, created_at) VALUES (?, ?, ?, ?)')
      .run(manifest.exportId, projectId, JSON.stringify(manifest), manifest.createdAt);
    this.touchProject(projectId);
    return manifest;
  }

  listExports(projectId) {
    return this.db.prepare('SELECT manifest FROM exports WHERE project_id = ? ORDER BY created_at DESC').all(projectId).map((r) => parse(r.manifest));
  }

  getExport(id) {
    const r = this.db.prepare('SELECT manifest FROM exports WHERE id = ?').get(id);
    return r ? parse(r.manifest) : null;
  }

  // ---- assets ----
  #asset(r) {
    return r ? { id: r.id, projectId: r.project_id, src: r.src, file: r.file, format: r.format, width: r.width, height: r.height,
      bytes: r.bytes, name: r.name, createdAt: r.created_at } : null;
  }

  createAsset(projectId, { id, file, format, width, height, bytes, name }) {
    this.db.prepare(`INSERT INTO assets (id, project_id, file, src, format, width, height, bytes, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, projectId, file, `/assets/${file}`, format, width, height, bytes, name, now());
    return this.getAsset(id);
  }

  getAsset(id) {
    return this.#asset(this.db.prepare('SELECT * FROM assets WHERE id = ?').get(id));
  }

  listAssets(projectId) {
    return this.db.prepare('SELECT * FROM assets WHERE project_id = ? ORDER BY created_at DESC, rowid DESC').all(projectId).map((r) => this.#asset(r));
  }

  countAssets(projectId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM assets WHERE project_id = ?').get(projectId).n;
  }

  deleteAsset(id) {
    this.db.prepare('DELETE FROM assets WHERE id = ?').run(id);
  }

  // ---- research board ----
  #reference(r) {
    if (!r) return null;
    return {
      id: r.id, ownerId: r.owner_id, videoId: r.video_id, url: r.url, title: r.title, channelId: r.channel_id, channelTitle: r.channel_title,
      publishedAt: r.published_at, durationSeconds: r.duration_seconds, viewCount: r.view_count, likeCount: r.like_count,
      thumbnailUrl: r.thumbnail_url, observation: r.observation, tags: parse(r.tags) || [],
      source: r.source, fetchedAt: r.fetched_at, cleared: r.cleared ?? null, createdAt: r.created_at, updatedAt: r.updated_at,
      // Detected from the title, never written by a person: kept apart from `observation`.
      // A reference cleared under the 30-day rule has only a placeholder title, which says nothing.
      patterns: r.cleared ? [] : analyzeTitle(r.title).patterns
    };
  }

  createReference(f) {
    const id = randomUUID();
    const t = now();
    this.db.prepare(`INSERT INTO reference_videos (id, owner_id, video_id, url, title, channel_id, channel_title, published_at, duration_seconds,
        view_count, like_count, thumbnail_url, observation, tags, source, fetched_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, f.ownerId || LOCAL_USER_ID, f.videoId ?? null, f.url || '', f.title, f.channelId ?? null, f.channelTitle || '', f.publishedAt ?? null,
        f.durationSeconds ?? null, f.viewCount ?? null, f.likeCount ?? null, f.thumbnailUrl ?? null, f.observation || '',
        JSON.stringify(f.tags || []), f.source, f.fetchedAt ?? null, t, t);
    return this.getReference(id);
  }

  getReference(id) {
    return this.#reference(this.db.prepare('SELECT * FROM reference_videos WHERE id = ?').get(id));
  }

  getReferenceByVideo(ownerId, videoId) {
    return this.#reference(this.db.prepare('SELECT * FROM reference_videos WHERE owner_id = ? AND video_id = ?').get(owner(ownerId), videoId));
  }

  countReferences(ownerId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM reference_videos WHERE owner_id = ?').get(owner(ownerId)).n;
  }

  listReferences(ownerId) {
    return this.db.prepare(`SELECT r.*, (SELECT COUNT(*) FROM project_references pr WHERE pr.reference_id = r.id) AS project_count
      FROM reference_videos r WHERE r.owner_id = ? ORDER BY r.created_at DESC, r.rowid DESC`).all(owner(ownerId))
      .map((r) => ({ ...this.#reference(r), projectCount: r.project_count }));
  }

  /** Creator fields (observation, tags) or refreshed metadata; never the source of a manual entry. */
  updateReference(id, fields) {
    const columns = { observation: 'observation', tags: 'tags', title: 'title', channelTitle: 'channel_title', publishedAt: 'published_at',
      durationSeconds: 'duration_seconds', viewCount: 'view_count', likeCount: 'like_count', thumbnailUrl: 'thumbnail_url', fetchedAt: 'fetched_at',
      url: 'url', channelId: 'channel_id', cleared: 'cleared' };
    const keys = Object.keys(columns).filter((k) => fields[k] !== undefined);
    if (keys.length) {
      this.db.prepare(`UPDATE reference_videos SET ${keys.map((k) => `${columns[k]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => (k === 'tags' ? JSON.stringify(fields[k]) : fields[k])), now(), id);
    }
    return this.getReference(id);
  }

  /** References read with the API key whose YouTube details were fetched before the cutoff, oldest first. */
  referencesToRefresh(cutoffIso, limit = 500) {
    return this.db.prepare(`SELECT * FROM reference_videos WHERE source = 'youtube-api' AND cleared IS NULL AND video_id IS NOT NULL
      AND fetched_at < ? ORDER BY fetched_at LIMIT ?`).all(cutoffIso, limit).map((r) => this.#reference(r));
  }

  /**
   * Removes what YouTube supplied about a reference (title, channel name, dates, duration, counts, thumbnail),
   * keeping the creator's note and tags, the video's id and link. `reason` is 'expired' (not refreshed within
   * 30 days) or 'removed' (YouTube no longer has the video). A refresh fills the details in again.
   */
  #clearDetails(where, args, reason) {
    return this.db.prepare(`UPDATE reference_videos SET title = 'YouTube video ' || COALESCE(video_id, ''), channel_title = '', published_at = NULL,
        duration_seconds = NULL, view_count = NULL, like_count = NULL, thumbnail_url = NULL, cleared = ?, updated_at = ?
      WHERE source = 'youtube-api' AND ${where}`).run(reason, now(), ...args).changes;
  }

  clearReference(id, reason) {
    this.#clearDetails('id = ?', [id], reason);
    return this.getReference(id);
  }

  /** YouTube's developer policies (III.E.4) allow API data to be kept 30 days at most without a refresh. */
  clearStaleReferences(cutoffIso) {
    return this.#clearDetails('cleared IS NULL AND fetched_at < ?', [cutoffIso], 'expired');
  }

  deleteReference(id) {
    return this.db.prepare('DELETE FROM reference_videos WHERE id = ?').run(id).changes > 0;
  }

  linkReference(projectId, referenceId, note = '') {
    this.db.prepare(`INSERT INTO project_references (project_id, reference_id, note, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (project_id, reference_id) DO UPDATE SET note = excluded.note`).run(projectId, referenceId, note, now());
    this.touchProject(projectId);
  }

  unlinkReference(projectId, referenceId) {
    const removed = this.db.prepare('DELETE FROM project_references WHERE project_id = ? AND reference_id = ?').run(projectId, referenceId).changes > 0;
    if (removed) this.touchProject(projectId);
    return removed;
  }

  countProjectReferences(projectId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM project_references WHERE project_id = ?').get(projectId).n;
  }

  /** The references a brief draws on, each with the creator's note on what to borrow. */
  projectReferences(projectId) {
    return this.db.prepare(`SELECT r.*, pr.note AS link_note, pr.created_at AS linked_at FROM project_references pr
      JOIN reference_videos r ON r.id = pr.reference_id WHERE pr.project_id = ? ORDER BY pr.created_at, r.rowid`).all(projectId)
      .map((r) => ({ ...this.#reference(r), note: r.link_note, linkedAt: r.linked_at }));
  }

  /**
   * Lineage of one reference: the briefs it is linked to, every generated version it influenced,
   * and every export containing one of those versions.
   */
  referenceUsage(id, ownerId) {
    owner(ownerId);
    const projects = this.db.prepare(`SELECT p.id, p.title, pr.note FROM project_references pr JOIN projects p ON p.id = pr.project_id
      WHERE pr.reference_id = ? AND p.owner_id = ? ORDER BY pr.created_at`).all(id, ownerId).map((r) => ({ id: r.id, title: r.title, note: r.note }));
    const versions = this.db.prepare(`SELECT DISTINCT v.project_id, p.title AS project_title, v.slot, vv.version, vv.created_at,
        json_extract(vv.data, '$.title') AS title, json_extract(vv.data, '$.angleLabel') AS angle
      FROM variant_versions vv JOIN variants v ON v.id = vv.variant_id JOIN projects p ON p.id = v.project_id,
        json_each(vv.data, '$.references') ref
      WHERE vv.source = 'generated' AND p.owner_id = ? AND json_extract(ref.value, '$.id') = ?
      ORDER BY vv.created_at`).all(ownerId, id)
      .map((r) => ({ projectId: r.project_id, projectTitle: r.project_title, option: r.slot + 1, version: r.version, title: r.title, angle: r.angle, createdAt: r.created_at }));
    const exportsUsing = this.db.prepare(`SELECT e.manifest FROM exports e JOIN projects p ON p.id = e.project_id
      WHERE p.owner_id = ? ORDER BY e.created_at`).all(ownerId).map((r) => parse(r.manifest))
      .filter((m) => m.variants.some((v) => (v.references || []).some((ref) => ref.id === id)))
      .map((m) => ({ exportId: m.exportId, projectId: m.projectId, projectTitle: m.projectTitle, createdAt: m.createdAt,
        options: m.variants.filter((v) => (v.references || []).some((ref) => ref.id === id)).map((v) => ({ option: v.option, version: v.version, title: v.title })) }));
    return { projects, versions, exports: exportsUsing };
  }

  // ---- test results ----
  #experiment(r) {
    if (!r) return null;
    const arms = this.db.prepare('SELECT * FROM experiment_arms WHERE experiment_id = ? ORDER BY option').all(r.id).map((a) => ({
      option: a.option, variantId: a.variant_id, version: a.version, angle: a.angle, title: a.title, thumbnailText: a.thumbnail_text,
      file: a.file, sha256: a.sha256, watchShare: a.watch_share, impressions: a.impressions, clicks: a.clicks
    }));
    return { id: r.id, projectId: r.project_id, exportId: r.export_id, startedOn: r.started_on, endedOn: r.ended_on,
      outcome: r.outcome, winnerOption: r.winner_option, notes: r.notes, arms, createdAt: r.created_at, updatedAt: r.updated_at };
  }

  /** Arms are copied from the export manifest, so a result always names the exact versions that were tested. */
  createExperiment(projectId, manifest, options, { startedOn = null } = {}) {
    return this.tx(() => {
      const id = randomUUID();
      const t = now();
      this.db.prepare(`INSERT INTO experiments (id, project_id, export_id, started_on, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(id, projectId, manifest.exportId, startedOn, t, t);
      const insert = this.db.prepare(`INSERT INTO experiment_arms (experiment_id, option, variant_id, version, angle, title, thumbnail_text, file, sha256)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const v of manifest.variants.filter((x) => options.includes(x.option))) {
        insert.run(id, v.option, v.variantId, v.version, v.angle, v.title, v.thumbnailText || '', v.file, v.sha256);
      }
      this.touchProject(projectId);
      return this.getExperiment(id);
    });
  }

  getExperiment(id) {
    return this.#experiment(this.db.prepare('SELECT * FROM experiments WHERE id = ?').get(id));
  }

  getExperimentByExport(exportId) {
    return this.#experiment(this.db.prepare('SELECT * FROM experiments WHERE export_id = ?').get(exportId));
  }

  listExperiments(projectId) {
    return this.db.prepare('SELECT * FROM experiments WHERE project_id = ? ORDER BY created_at DESC, rowid DESC').all(projectId).map((r) => this.#experiment(r));
  }

  /** Every experiment with a recorded outcome, newest first, with its project's title. */
  finishedExperiments(ownerId) {
    return this.db.prepare(`SELECT e.*, p.title AS project_title FROM experiments e JOIN projects p ON p.id = e.project_id
      WHERE e.outcome IS NOT NULL AND p.owner_id = ? ORDER BY COALESCE(e.ended_on, e.updated_at) DESC`).all(owner(ownerId))
      .map((r) => ({ ...this.#experiment(r), projectTitle: r.project_title }));
  }

  updateExperiment(id, fields) {
    return this.tx(() => {
      const columns = { startedOn: 'started_on', endedOn: 'ended_on', outcome: 'outcome', winnerOption: 'winner_option', notes: 'notes' };
      const keys = Object.keys(columns).filter((k) => fields[k] !== undefined);
      this.db.prepare(`UPDATE experiments SET ${keys.map((k) => `${columns[k]} = ?, `).join('')}updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => fields[k]), now(), id);
      const arm = this.db.prepare('UPDATE experiment_arms SET watch_share = ?, impressions = ?, clicks = ? WHERE experiment_id = ? AND option = ?');
      for (const a of fields.arms || []) arm.run(a.watchShare ?? null, a.impressions ?? null, a.clicks ?? null, id, a.option);
      const exp = this.getExperiment(id);
      this.touchProject(exp.projectId);
      return exp;
    });
  }

  deleteExperiment(id) {
    return this.db.prepare('DELETE FROM experiments WHERE id = ?').run(id).changes > 0;
  }

  // ---- lessons ----
  #lesson(r) {
    if (!r) return null;
    return { id: r.id, ownerId: r.owner_id, text: r.text, observedOn: r.observed_on, experimentId: r.experiment_id, favours: parse(r.favours),
      source: r.experiment_id ? { experimentId: r.experiment_id, projectId: r.source_project_id, projectTitle: r.source_project_title } : null,
      createdAt: r.created_at, updatedAt: r.updated_at };
  }

  static #LESSON_SELECT = `SELECT l.*, e.project_id AS source_project_id, p.title AS source_project_title FROM lessons l
    LEFT JOIN experiments e ON e.id = l.experiment_id LEFT JOIN projects p ON p.id = e.project_id`;

  createLesson({ ownerId = LOCAL_USER_ID, text, observedOn, experimentId = null, favours = null }) {
    const id = randomUUID();
    const t = now();
    this.db.prepare('INSERT INTO lessons (id, owner_id, text, observed_on, experiment_id, favours, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, ownerId, text, observedOn, experimentId, favours ? JSON.stringify(favours) : null, t, t);
    return this.getLesson(id);
  }

  getLesson(id) {
    return this.#lesson(this.db.prepare(`${Store.#LESSON_SELECT} WHERE l.id = ?`).get(id));
  }

  countLessons(ownerId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM lessons WHERE owner_id = ?').get(owner(ownerId)).n;
  }

  listLessons(ownerId) {
    return this.db.prepare(`SELECT x.*, (SELECT COUNT(*) FROM project_lessons pl WHERE pl.lesson_id = x.id) AS project_count
      FROM (${Store.#LESSON_SELECT}) x WHERE x.owner_id = ? ORDER BY x.observed_on DESC, x.created_at DESC`).all(owner(ownerId))
      .map((r) => ({ ...this.#lesson(r), projectCount: r.project_count }));
  }

  updateLesson(id, fields) {
    const columns = { text: 'text', observedOn: 'observed_on', favours: 'favours' };
    const keys = Object.keys(columns).filter((k) => fields[k] !== undefined);
    if (keys.length) {
      this.db.prepare(`UPDATE lessons SET ${keys.map((k) => `${columns[k]} = ?`).join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...keys.map((k) => (k === 'favours' ? (fields[k] ? JSON.stringify(fields[k]) : null) : fields[k])), now(), id);
    }
    return this.getLesson(id);
  }

  deleteLesson(id) {
    return this.db.prepare('DELETE FROM lessons WHERE id = ?').run(id).changes > 0;
  }

  linkLesson(projectId, lessonId) {
    this.db.prepare('INSERT OR IGNORE INTO project_lessons (project_id, lesson_id, created_at) VALUES (?, ?, ?)').run(projectId, lessonId, now());
    this.touchProject(projectId);
  }

  unlinkLesson(projectId, lessonId) {
    const removed = this.db.prepare('DELETE FROM project_lessons WHERE project_id = ? AND lesson_id = ?').run(projectId, lessonId).changes > 0;
    if (removed) this.touchProject(projectId);
    return removed;
  }

  projectLessons(projectId) {
    return this.db.prepare(`SELECT x.*, pl.created_at AS linked_at FROM project_lessons pl JOIN (${Store.#LESSON_SELECT}) x ON x.id = pl.lesson_id
      WHERE pl.project_id = ? ORDER BY pl.created_at, x.created_at`).all(projectId).map((r) => ({ ...this.#lesson(r), linkedAt: r.linked_at }));
  }

  /** Lineage of a lesson: briefs it is linked to and generated versions that cited it (from their snapshots). */
  lessonUsage(id, ownerId) {
    owner(ownerId);
    const projects = this.db.prepare(`SELECT p.id, p.title FROM project_lessons pl JOIN projects p ON p.id = pl.project_id
      WHERE pl.lesson_id = ? AND p.owner_id = ? ORDER BY pl.created_at`).all(id, ownerId).map((r) => ({ id: r.id, title: r.title }));
    const versions = this.db.prepare(`SELECT DISTINCT v.project_id, p.title AS project_title, v.slot, vv.version,
        json_extract(vv.data, '$.title') AS title, json_extract(vv.data, '$.angleLabel') AS angle
      FROM variant_versions vv JOIN variants v ON v.id = vv.variant_id JOIN projects p ON p.id = v.project_id,
        json_each(vv.data, '$.lessons') l
      WHERE vv.source = 'generated' AND p.owner_id = ? AND json_extract(l.value, '$.id') = ? ORDER BY vv.created_at`).all(ownerId, id)
      .map((r) => ({ projectId: r.project_id, projectTitle: r.project_title, option: r.slot + 1, version: r.version, title: r.title, angle: r.angle }));
    return { projects, versions };
  }

  // ---- published performance ----
  getProjectByVideo(ownerId, videoId) {
    return this.#project(this.db.prepare('SELECT * FROM projects WHERE owner_id = ? AND published_video_id = ?').get(owner(ownerId), videoId));
  }

  #stat(r) {
    return r ? { id: r.id, projectId: r.project_id, videoId: r.video_id, capturedOn: r.captured_on, period: r.period, source: r.source,
      views: r.views, impressions: r.impressions, ctr: r.ctr, watchHours: r.watch_hours, avgViewSeconds: r.avg_view_seconds, createdAt: r.created_at } : null;
  }

  /** Adds a snapshot, or replaces the one for the same project, day and period. */
  upsertStat(projectId, s) {
    const id = randomUUID();
    this.db.prepare(`INSERT INTO video_stats (id, project_id, video_id, captured_on, period, source, views, impressions, ctr, watch_hours, avg_view_seconds, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (project_id, captured_on, period) DO UPDATE SET video_id = excluded.video_id, source = excluded.source, views = excluded.views,
        impressions = excluded.impressions, ctr = excluded.ctr, watch_hours = excluded.watch_hours, avg_view_seconds = excluded.avg_view_seconds,
        created_at = excluded.created_at`)
      .run(id, projectId, s.videoId, s.capturedOn, s.period || '', s.source, s.views ?? null, s.impressions ?? null, s.ctr ?? null,
        s.watchHours ?? null, s.avgViewSeconds ?? null, now());
    return this.#stat(this.db.prepare('SELECT * FROM video_stats WHERE project_id = ? AND captured_on = ? AND period = ?').get(projectId, s.capturedOn, s.period || ''));
  }

  listStats(projectId) {
    return this.db.prepare('SELECT * FROM video_stats WHERE project_id = ? ORDER BY captured_on DESC, created_at DESC').all(projectId).map((r) => this.#stat(r));
  }

  getStat(id) {
    return this.#stat(this.db.prepare('SELECT * FROM video_stats WHERE id = ?').get(id));
  }

  deleteStat(id) {
    return this.db.prepare('DELETE FROM video_stats WHERE id = ?').run(id).changes > 0;
  }

  // ---- early performance ----
  #tracked(r) {
    return r ? { videoId: r.video_id, channelId: r.channel_id, title: r.title, publishedAt: r.published_at } : null;
  }

  /** Follows a video (or refreshes its title and publish time), for one owner. */
  trackVideo(ownerId, v) {
    const t = now();
    this.db.prepare(`INSERT INTO tracked_videos (owner_id, video_id, channel_id, title, published_at, created_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (owner_id, video_id) DO UPDATE SET channel_id = excluded.channel_id, title = excluded.title, published_at = excluded.published_at,
        fetched_at = excluded.fetched_at`)
      .run(owner(ownerId), v.videoId, v.channelId ?? null, v.title || '', v.publishedAt, t, t);
    return this.trackedVideo(ownerId, v.videoId);
  }

  trackedVideo(ownerId, videoId) {
    return this.#tracked(this.db.prepare('SELECT * FROM tracked_videos WHERE owner_id = ? AND video_id = ?').get(owner(ownerId), videoId));
  }

  /** The owner's other followed uploads from the same channel, each with its samples, newest first. */
  channelHistory(ownerId, channelId, exceptVideoId, limit = 10) {
    return this.db.prepare(`SELECT * FROM tracked_videos WHERE owner_id = ? AND channel_id = ? AND video_id != ?
      AND EXISTS (SELECT 1 FROM view_samples s WHERE s.owner_id = tracked_videos.owner_id AND s.video_id = tracked_videos.video_id)
      ORDER BY published_at DESC LIMIT ?`).all(owner(ownerId), channelId, exceptVideoId, limit)
      .map((r) => ({ ...this.#tracked(r), samples: this.viewSamples(ownerId, r.video_id) }));
  }

  /** Linked videos published after `since` (across owners), for the background sampler. */
  videosToSample(since) {
    return this.db.prepare(`SELECT t.*, (SELECT MAX(at) FROM view_samples s WHERE s.owner_id = t.owner_id AND s.video_id = t.video_id) AS last_at
      FROM tracked_videos t WHERE t.published_at >= ?
      AND EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = t.owner_id AND p.published_video_id = t.video_id)`).all(since)
      .map((r) => ({ ownerId: r.owner_id, ...this.#tracked(r), lastAt: r.last_at }));
  }

  addViewSample(ownerId, videoId, { at, views, source }) {
    this.db.prepare(`INSERT INTO view_samples (owner_id, video_id, at, views, source) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (owner_id, video_id, at) DO UPDATE SET views = excluded.views, source = excluded.source`).run(owner(ownerId), videoId, at, Math.round(views), source);
  }

  /**
   * YouTube's developer policies allow public statistics to be kept for 30 days at most, so view counts read with
   * the API key (source youtube-api) older than the cutoff are deleted, with videos left without any samples.
   * The demo's fictional history and data from the creator's own connected account follow their own rules.
   */
  /**
   * Followed videos whose title and publish time were read with the API key and not again since the cutoff.
   * Videos with demo history or numbers from the creator's connected account are kept; a linked video is read
   * again (1 unit) the next time its Results page asks.
   */
  deleteStaleTracked(cutoffIso) {
    return this.db.prepare(`DELETE FROM tracked_videos WHERE fetched_at < ? AND NOT EXISTS
      (SELECT 1 FROM view_samples s WHERE s.owner_id = tracked_videos.owner_id AND s.video_id = tracked_videos.video_id AND s.source != 'youtube-api')`)
      .run(cutoffIso).changes;
  }

  deleteOldPublicSamples(cutoffIso) {
    const n = this.db.prepare("DELETE FROM view_samples WHERE source = 'youtube-api' AND at < ?").run(cutoffIso).changes;
    this.db.prepare(`DELETE FROM tracked_videos WHERE published_at < ? AND NOT EXISTS
      (SELECT 1 FROM view_samples s WHERE s.owner_id = tracked_videos.owner_id AND s.video_id = tracked_videos.video_id)
      AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = tracked_videos.owner_id AND p.published_video_id = tracked_videos.video_id)`).run(cutoffIso);
    return n;
  }

  viewSamples(ownerId, videoId) {
    return this.db.prepare('SELECT at, views, source FROM view_samples WHERE owner_id = ? AND video_id = ? ORDER BY at').all(owner(ownerId), videoId)
      .map((r) => ({ at: r.at, views: r.views, source: r.source }));
  }

  // ---- YouTube Analytics connection ----
  #connection(r) {
    return r ? { ownerId: r.owner_id, channelId: r.channel_id, channelTitle: r.channel_title, token: r.token, scopes: r.scopes ? r.scopes.split(' ') : [],
      status: r.status, connectedAt: r.connected_at, lastSyncAt: r.last_sync_at, lastError: r.last_error } : null;
  }

  getConnection(ownerId) {
    return this.#connection(this.db.prepare('SELECT * FROM google_connections WHERE owner_id = ?').get(owner(ownerId)));
  }

  saveConnection(ownerId, c) {
    this.db.prepare(`INSERT INTO google_connections (owner_id, channel_id, channel_title, token, scopes, status, connected_at) VALUES (?, ?, ?, ?, ?, 'active', ?)
      ON CONFLICT (owner_id) DO UPDATE SET channel_id = excluded.channel_id, channel_title = excluded.channel_title, token = excluded.token,
        scopes = excluded.scopes, status = 'active', connected_at = excluded.connected_at, last_sync_at = NULL, last_error = NULL`)
      .run(owner(ownerId), c.channelId, c.channelTitle || '', c.token, (c.scopes || []).join(' '), now());
    return this.getConnection(ownerId);
  }

  updateConnection(ownerId, fields) {
    const cols = { status: 'status', token: 'token', lastSyncAt: 'last_sync_at', lastError: 'last_error' };
    const keys = Object.keys(fields).filter((k) => k in cols);
    if (!keys.length) return this.getConnection(ownerId);
    this.db.prepare(`UPDATE google_connections SET ${keys.map((k) => `${cols[k]} = ?`).join(', ')} WHERE owner_id = ?`).run(...keys.map((k) => fields[k] ?? null), owner(ownerId));
    return this.getConnection(ownerId);
  }

  deleteConnection(ownerId) {
    return this.db.prepare('DELETE FROM google_connections WHERE owner_id = ?').run(owner(ownerId)).changes > 0;
  }

  activeConnections() {
    return this.db.prepare("SELECT * FROM google_connections WHERE status = 'active'").all().map((r) => this.#connection(r));
  }

  addOauthState(stateHash, ownerId, verifier) {
    this.db.prepare("DELETE FROM oauth_states WHERE created_at < ?").run(new Date(Date.now() - 15 * 60 * 1000).toISOString());
    this.db.prepare('INSERT INTO oauth_states (state_hash, owner_id, verifier, created_at) VALUES (?, ?, ?, ?)').run(stateHash, owner(ownerId), verifier, now());
  }

  /** Takes a pending sign-in (one use only); null when unknown or older than ten minutes. */
  takeOauthState(stateHash) {
    const r = this.db.prepare('SELECT * FROM oauth_states WHERE state_hash = ?').get(stateHash);
    if (!r) return null;
    this.db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(stateHash);
    return Date.now() - Date.parse(r.created_at) > 10 * 60 * 1000 ? null : { ownerId: r.owner_id, verifier: r.verifier };
  }

  /** Projects with a published video, for syncing their numbers. */
  publishedProjects(ownerId) {
    return this.db.prepare('SELECT * FROM projects WHERE owner_id = ? AND published_video_id IS NOT NULL').all(owner(ownerId)).map((r) => this.#project(r));
  }

  /**
   * Deletes what came from the Analytics connection: snapshots and daily view counts, for all videos or the ones
   * given. CSV imports and typed-in snapshots are the creator's own and stay.
   */
  deleteAnalyticsData(ownerId, videoIds = null) {
    const o = owner(ownerId);
    const only = videoIds ? ` AND video_id IN (${videoIds.map(() => '?').join(',') || "''"})` : '';
    const ids = videoIds || [];
    const stats = this.db.prepare(`DELETE FROM video_stats WHERE source = 'youtube-analytics' AND project_id IN (SELECT id FROM projects WHERE owner_id = ?)${only}`).run(o, ...ids).changes;
    const samples = this.db.prepare(`DELETE FROM view_samples WHERE source = 'youtube-analytics' AND owner_id = ?${only}`).run(o, ...ids).changes;
    this.db.prepare(`DELETE FROM tracked_videos WHERE owner_id = ? AND NOT EXISTS
      (SELECT 1 FROM view_samples s WHERE s.owner_id = tracked_videos.owner_id AND s.video_id = tracked_videos.video_id)
      AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.owner_id = tracked_videos.owner_id AND p.published_video_id = tracked_videos.video_id)`).run(o);
    return { stats, samples };
  }

  // ---- accounts and sessions ----
  #user(r) {
    return r ? { id: r.id, email: r.email, name: r.name, isLocal: Boolean(r.is_local), pilotOptIn: Boolean(r.pilot_opt_in), createdAt: r.created_at, lastLoginAt: r.last_login_at,
      policyVersion: r.policy_version ?? null, policyAcceptedAt: r.policy_accepted_at ?? null } : null;
  }

  getUser(id) {
    return this.#user(this.db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  }

  /** The user and their password hash, for sign-in only. */
  getCredentials(email) {
    const r = this.db.prepare('SELECT * FROM users WHERE email = ? AND is_local = 0').get(email);
    return r ? { user: this.#user(r), passwordHash: r.password_hash } : null;
  }

  countAccounts() {
    return this.db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_local = 0').get().n;
  }

  createUser({ email, name = '', passwordHash, policyVersion = null }) {
    const id = randomUUID();
    const t = now();
    this.db.prepare('INSERT INTO users (id, email, name, password_hash, created_at, policy_version, policy_accepted_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, email, name, passwordHash, t, policyVersion, policyVersion ? t : null);
    return this.getUser(id);
  }

  acceptPolicy(userId, version) {
    this.db.prepare('UPDATE users SET policy_version = ?, policy_accepted_at = ? WHERE id = ?').run(version, now(), userId);
    return this.getUser(userId);
  }

  /**
   * The first account takes over everything made before accounts were switched on: projects and research, and also
   * ideas, watched channels, followed videos, quiet rules and the Google connection. Left with the local user, nobody
   * could see or delete them, and the connection would keep syncing.
   */
  claimLocalData(userId) {
    // view_samples points at tracked_videos by (owner, video): both move in one transaction, checked at its end.
    return this.tx(() => {
      this.db.exec('PRAGMA defer_foreign_keys = ON');
      return LOCAL_DATA_TABLES.reduce((n, table) =>
        n + this.db.prepare(`UPDATE ${table} SET owner_id = ? WHERE owner_id = ?`).run(userId, LOCAL_USER_ID).changes, 0);
    });
  }

  setPilotOptIn(userId, optIn) {
    this.db.prepare('UPDATE users SET pilot_opt_in = ? WHERE id = ?').run(optIn ? 1 : 0, userId);
    return this.getUser(userId);
  }

  setPassword(userId, passwordHash) {
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
  }

  touchLogin(userId) {
    this.db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), userId);
  }

  /** Files to remove when an account goes: its uploads, generated backgrounds and export folders. Rows go by cascade. */
  ownedFiles(userId) {
    const projects = this.db.prepare('SELECT id FROM projects WHERE owner_id = ?').all(userId).map((r) => r.id);
    return { assets: [...new Set(projects.flatMap((id) => this.projectFiles(id)))], projects };
  }

  deleteUser(userId) {
    return this.db.prepare('DELETE FROM users WHERE id = ? AND is_local = 0').run(userId).changes > 0;
  }

  /** Sessions are stored by the SHA-256 of the cookie value, so a leaked database holds no usable cookie. */
  createSession(idHash, userId, ttlMs) {
    const t = new Date();
    this.db.prepare('INSERT INTO sessions (id, user_id, created_at, expires_at, last_seen_at) VALUES (?, ?, ?, ?, ?)')
      .run(idHash, userId, t.toISOString(), new Date(t.getTime() + ttlMs).toISOString(), t.toISOString());
  }

  getSession(idHash) {
    const r = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(idHash);
    return r ? { id: r.id, userId: r.user_id, createdAt: r.created_at, expiresAt: r.expires_at, lastSeenAt: r.last_seen_at } : null;
  }

  extendSession(idHash, ttlMs) {
    const t = new Date();
    this.db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(t.toISOString(), new Date(t.getTime() + ttlMs).toISOString(), idHash);
  }

  deleteSession(idHash) {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(idHash);
  }

  deleteSessions(userId, { except } = {}) {
    return this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND id IS NOT ?').run(userId, except ?? null).changes;
  }

  deleteExpiredSessions() {
    return this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now()).changes;
  }

  /**
   * Whether a file under /assets belongs to this owner: an upload to one of their projects, or a generated
   * background that one of their option versions uses.
   */
  /** The owner's most recent exports from other projects, with each option's visual signature. */
  recentExportSignatures(ownerId, exceptProjectId, limit = 100) {
    return this.db.prepare(`SELECT e.manifest, e.created_at, p.id AS project_id, p.title FROM exports e JOIN projects p ON p.id = e.project_id
      WHERE p.owner_id = ? AND p.id != ? ORDER BY e.created_at DESC LIMIT ?`).all(ownerId, exceptProjectId, limit)
      .map((r) => ({ projectId: r.project_id, projectTitle: r.title, createdAt: r.created_at,
        variants: (parse(r.manifest).variants || []).filter((v) => v.visual).map(({ option, version, visual }) => ({ option, version, visual })) }))
      .filter((e) => e.variants.length);
  }

  ownsAssetFile(ownerId, file) {
    // Match the image reference exactly as JSON.stringify writes it. Any quote a person types (in a title or
    // thumbnail text) is stored escaped as \", so typed text can never produce this sequence.
    const src = `"src":"/assets/${file}"`;
    return Boolean(this.db.prepare(`SELECT 1 FROM assets a JOIN projects p ON p.id = a.project_id WHERE a.file = ? AND p.owner_id = ?
      UNION ALL SELECT 1 FROM variant_versions vv JOIN variants v ON v.id = vv.variant_id JOIN projects p ON p.id = v.project_id
        WHERE p.owner_id = ? AND instr(vv.data, ?) > 0 LIMIT 1`).get(file, ownerId, ownerId, src));
  }

  // ---- external API bookkeeping ----
  apiUsage(day, api) {
    return this.db.prepare('SELECT units, calls FROM api_usage WHERE day = ? AND api = ?').get(day, api) || { units: 0, calls: 0 };
  }

  addApiUsage(day, api, units) {
    this.db.prepare(`INSERT INTO api_usage (day, api, units, calls) VALUES (?, ?, ?, 1)
      ON CONFLICT (day, api) DO UPDATE SET units = units + excluded.units, calls = calls + 1`).run(day, api, units);
  }

  setApiUsage(day, api, units) {
    this.db.prepare(`INSERT INTO api_usage (day, api, units, calls) VALUES (?, ?, ?, 0)
      ON CONFLICT (day, api) DO UPDATE SET units = excluded.units`).run(day, api, units);
  }

  /** Units one account has spent today, toward its share of the day's budget. */
  ownerApiUsage(day, api, ownerId) {
    return this.db.prepare('SELECT units FROM api_usage_owner WHERE day = ? AND api = ? AND owner_id = ?').get(day, api, owner(ownerId))?.units || 0;
  }

  addOwnerApiUsage(day, api, ownerId, units) {
    this.db.prepare(`INSERT INTO api_usage_owner (day, api, owner_id, units) VALUES (?, ?, ?, ?)
      ON CONFLICT (day, api, owner_id) DO UPDATE SET units = units + excluded.units`).run(day, api, owner(ownerId), units);
  }

  cacheGet(key) {
    const r = this.db.prepare('SELECT body, fetched_at FROM api_cache WHERE key = ?').get(key);
    return r ? { body: parse(r.body), fetchedAt: r.fetched_at } : null;
  }

  // ---- snapshots kept to YouTube's 30-day rule (see server/retention.js) ----
  /** Current options and saved versions whose reference snapshots still hold YouTube titles. */
  versionsWithApiTitles() {
    const variants = this.db.prepare(`SELECT id, data FROM variants WHERE data IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(variants.data, '$.references') r WHERE json_extract(r.value, '$.source') = 'youtube-api'
        AND (json_extract(r.value, '$.title') IS NOT NULL OR json_extract(r.value, '$.channel') IS NOT NULL))`).all()
      .map((r) => ({ variantId: r.id, version: null, data: parse(r.data) }));
    const versions = this.db.prepare(`SELECT variant_id, version, data FROM variant_versions WHERE EXISTS (SELECT 1 FROM json_each(variant_versions.data, '$.references') r WHERE json_extract(r.value, '$.source') = 'youtube-api'
        AND (json_extract(r.value, '$.title') IS NOT NULL OR json_extract(r.value, '$.channel') IS NOT NULL))`).all()
      .map((r) => ({ variantId: r.variant_id, version: r.version, data: parse(r.data) }));
    return [...variants, ...versions];
  }

  /** Rewrites a snapshot in place. Only for removing data; a version's content is otherwise immutable. */
  replaceVersionData({ variantId, version }, data) {
    if (version == null) this.db.prepare('UPDATE variants SET data = ? WHERE id = ?').run(JSON.stringify(data), variantId);
    else this.db.prepare('UPDATE variant_versions SET data = ? WHERE variant_id = ? AND version = ?').run(JSON.stringify(data), variantId, version);
  }

  exportsWithApiTitles() {
    return this.db.prepare(`SELECT manifest FROM exports WHERE EXISTS (SELECT 1 FROM json_each(exports.manifest, '$.references') r WHERE json_extract(r.value, '$.source') = 'youtube-api'
        AND (json_extract(r.value, '$.title') IS NOT NULL OR json_extract(r.value, '$.channel') IS NOT NULL))
      OR EXISTS (SELECT 1 FROM json_each(exports.manifest, '$.variants') v WHERE EXISTS (SELECT 1 FROM json_each(v.value, '$.references') r WHERE json_extract(r.value, '$.source') = 'youtube-api'
        AND (json_extract(r.value, '$.title') IS NOT NULL OR json_extract(r.value, '$.channel') IS NOT NULL)))`).all().map((r) => parse(r.manifest));
  }

  replaceExportManifest(exportId, manifest) {
    this.db.prepare('UPDATE exports SET manifest = ? WHERE id = ?').run(JSON.stringify(manifest), exportId);
  }

  /**
   * Projects whose title or goal was copied from YouTube by an older brief: titled "Idea from: …" and linked to a
   * reference read from the API, or with a goal quoting a viewer's comment. See Retention.cleanProjects.
   */
  projectsWithYouTubeWording(titlePrefix, goalPrefix) {
    return this.db.prepare(`SELECT p.id, p.title, p.goal, EXISTS (SELECT 1 FROM project_references pr JOIN reference_videos r ON r.id = pr.reference_id
        WHERE pr.project_id = p.id AND r.source = 'youtube-api') AS from_reference FROM projects p
      WHERE substr(p.title, 1, length(?)) = ? OR substr(p.goal, 1, length(?)) = ?`).all(titlePrefix, titlePrefix, goalPrefix, goalPrefix)
      .map((r) => ({ id: r.id, title: r.title, goal: r.goal, fromReference: Boolean(r.from_reference) }))
      .filter((p) => p.fromReference || p.goal.startsWith(goalPrefix));
  }

  /** Every file under /assets something still points at: an upload, or an image an option or one of its versions uses. */
  filesInUse() {
    const used = new Set(this.db.prepare('SELECT file FROM assets').all().map((r) => r.file));
    const rows = this.db.prepare(`SELECT data FROM variants WHERE data IS NOT NULL UNION ALL SELECT data FROM variant_versions
      UNION ALL SELECT brand FROM projects`).all();
    for (const r of rows) for (const m of String(r.data).matchAll(ASSET_SRC)) used.add(m[1]);
    return used;
  }

  /** The image files a project's options and versions use, generated backgrounds included. */
  projectFiles(projectId) {
    const files = new Set(this.listAssets(projectId).map((a) => a.file));
    const rows = this.db.prepare(`SELECT v.data FROM variants v WHERE v.project_id = ? AND v.data IS NOT NULL
      UNION ALL SELECT vv.data FROM variant_versions vv JOIN variants v ON v.id = vv.variant_id WHERE v.project_id = ?`).all(projectId, projectId);
    for (const r of rows) for (const m of String(r.data).matchAll(ASSET_SRC)) files.add(m[1]);
    return [...files];
  }

  /** Ideas saved before the cutoff whose source details haven't been cleared yet. */
  ideasWithSourceDetails(cutoffIso) {
    return this.db.prepare(`SELECT * FROM ideas WHERE created_at < ? AND source_ref IS NOT NULL AND json_extract(source_ref, '$.cleared') IS NULL`)
      .all(cutoffIso).map((r) => this.#idea(r));
  }

  setIdeaSourceRef(id, sourceRef) {
    this.db.prepare('UPDATE ideas SET source_ref = ? WHERE id = ?').run(JSON.stringify(sourceRef), id);
  }

  /** Cached YouTube responses older than the cutoff. None is ever read after a day, so this only bounds storage. */
  deleteOldCache(cutoffIso) {
    return this.db.prepare('DELETE FROM api_cache WHERE fetched_at < ?').run(cutoffIso).changes;
  }

  cacheSet(key, body, fetchedAt = now()) {
    this.db.prepare(`INSERT INTO api_cache (key, body, fetched_at) VALUES (?, ?, ?)
      ON CONFLICT (key) DO UPDATE SET body = excluded.body, fetched_at = excluded.fetched_at`).run(key, JSON.stringify(body), fetchedAt);
    return fetchedAt;
  }

  // ---- metrics ----
  /** One account's finished jobs and per-option attempts, for p50/p95 latency and failure rates. */
  jobStats(ownerId, limit = 500) {
    return this.db.prepare(`SELECT j.status, j.provider, j.results, j.created_at, j.updated_at FROM jobs j
      JOIN projects p ON p.id = j.project_id WHERE p.owner_id = ? AND j.status NOT IN ('queued', 'running')
      ORDER BY j.created_at DESC LIMIT ?`).all(ownerId, limit)
      .map((r) => ({ status: r.status, provider: r.provider, results: parse(r.results), ms: Date.parse(r.updated_at) - Date.parse(r.created_at) }));
  }

  exportStats(ownerId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM exports e JOIN projects p ON p.id = e.project_id WHERE p.owner_id = ?').get(ownerId).n;
  }

  countProjects(ownerId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE owner_id = ?').get(ownerId).n;
  }

  countExports(projectId) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM exports WHERE project_id = ?').get(projectId).n;
  }

  /** Everything the workspace needs to render a project, in one read. */
  #referenceTitles(ownerId, variants) {
    const ids = [...new Set(variants.flatMap((v) => (v.references || []).map((r) => r.id)))];
    if (!ids.length) return {};
    const rows = this.db.prepare(`SELECT id, title FROM reference_videos WHERE owner_id = ? AND id IN (${ids.map(() => '?').join(', ')})`).all(ownerId, ...ids);
    return Object.fromEntries(rows.map((r) => [r.id, r.title]));
  }

  projectBundle(id) {
    const project = this.getProject(id);
    if (!project) return null;
    const variants = this.listVariants(id);
    const exportsList = this.listExports(id);
    const ready = variants.filter((v) => v.status === 'ready').length;
    const experiments = this.listExperiments(id);
    return {
      project: { ...project, stage: stageOf(project.transcript, ready, exportsList.length, experiments.filter((e) => e.outcome).length) },
      segments: parseTranscript(project.transcript),
      variants,
      job: this.latestJob(id),
      exports: exportsList,
      assets: this.listAssets(id),
      references: this.projectReferences(id),
      // Versions record which references shaped them but not YouTube titles, so their names come from the board.
      referenceTitles: this.#referenceTitles(project.ownerId, variants),
      lessons: this.projectLessons(id),
      experiments,
      stats: this.listStats(id)
    };
  }
}

export function stageOf(transcript, readyVariants, exportCount, testedCount = 0) {
  if (testedCount > 0) return 'tested';
  if (exportCount > 0) return 'exported';
  if (readyVariants > 0) return 'packaging';
  return transcript && transcript.trim() ? 'ready to generate' : 'brief';
}
