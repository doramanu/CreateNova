// The creator's own YouTube Analytics, connected with Google sign-in (read-only). What it adds:
// - each linked project's numbers since publishing (views, watch hours, average view duration) as a dated
//   snapshot on its Results page, beside CSV imports and typed-in ones;
// - the first week of views for the channel's recent uploads, day by day, so "your usual" in the First 48 hours
//   card has history from the start instead of building up from public reads.
// Impressions and click-through rate are not in the Analytics API, so those still come from the Studio CSV.
//
// Following YouTube's developer policies: the refresh token is sealed at rest; a daily sync re-checks access
// (III.E.4.b) and drops data for deleted videos; disconnecting revokes the token and deletes everything that came
// from the connection at once (III.D.2.c); access removed on Google's side is noticed at the next sync and
// handled the same way.

import crypto from 'node:crypto';
import { seal, open } from './lib/secretBox.js';
import { HttpError } from './lib/errors.js';
import { SCOPES } from './providers/google.js';
import { quotaDay } from './youtube.js';
import { TRACK_HOURS } from '../shared/early.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const BASELINE_DAYS = 7;
export const ANALYTICS_PERIOD = 'Since publish (YouTube Analytics)';
// Thrown inside a sync when the connection it started with is gone; the sync then stops without writing.
const DISCONNECTED = Symbol('disconnected');
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const b64url = (buf) => buf.toString('base64url');

/** The instant a Pacific-time day ends: YouTube Analytics counts in Pacific days. */
export function pacificDayEnd(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  for (const hour of [7, 8]) { // midnight Pacific is 07:00 UTC in summer time, 08:00 in winter
    const t = Date.UTC(y, m - 1, d + 1, hour);
    if (quotaDay(new Date(t - 1)) === ymd && quotaDay(new Date(t)) !== ymd) return new Date(t).toISOString();
  }
  return new Date(Date.UTC(y, m - 1, d + 1, 8)).toISOString();
}

export class AnalyticsConnection {
  #notes = new Map(); // one-time messages for the creator after the redirect back from Google

  constructor({ store, client, key, log, now = () => new Date() }) {
    Object.assign(this, { store, client, key, log, now });
  }

  get configured() { return Boolean(this.client?.configured && this.key); }

  status(ownerId) {
    const c = this.store.getConnection(ownerId);
    const note = this.#notes.get(ownerId) || null;
    this.#notes.delete(ownerId);
    return {
      configured: this.configured, connected: c?.status === 'active', revoked: c?.status === 'revoked',
      channelTitle: c?.channelTitle || null, connectedAt: c?.connectedAt || null, lastSyncAt: c?.lastSyncAt || null, lastError: c?.lastError || null, note
    };
  }

  /** Starts Google's consent flow: a one-use state tied to this account, and a PKCE verifier kept sealed. */
  start(ownerId) {
    if (!this.configured) throw new HttpError(409, 'not_configured', 'YouTube Analytics isn\'t set up on this server. See docs/OPERATIONS.md.');
    const state = b64url(crypto.randomBytes(32));
    const verifier = b64url(crypto.randomBytes(48));
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    this.store.addOauthState(sha(state), ownerId, seal(this.key, verifier));
    return this.client.authUrl({ state, challenge });
  }

  /** Google's redirect back. Returns true when connected; otherwise leaves a note saying why not. */
  async finish(ownerId, { code, state, error }) {
    const fail = (msg) => { this.#notes.set(ownerId, { ok: false, text: msg }); return false; };
    if (!this.configured) return fail('YouTube Analytics isn\'t set up on this server.');
    const pending = state ? this.store.takeOauthState(sha(String(state))) : null;
    if (!pending || pending.ownerId !== ownerId) return fail('That sign-in has expired or was started somewhere else. Select Connect to try again.');
    if (error) return fail(error === 'access_denied' ? 'Nothing was connected: access wasn\'t granted on Google\'s screen.' : `Google stopped the sign-in (${String(error).slice(0, 60)}).`);
    if (!code) return fail('Google didn\'t send a sign-in code. Select Connect to try again.');
    let t;
    try { t = await this.client.exchange(String(code), open(this.key, pending.verifier)); } catch (err) { return fail(err.message); }
    const drop = () => this.client.revoke(t.refreshToken || t.accessToken).catch(() => {});
    if (!SCOPES.every((s) => t.scopes.includes(s))) { await drop(); return fail('Both read-only permissions are needed: YouTube Analytics, and your channel\'s uploads to match them to projects.'); }
    if (!t.refreshToken) { await drop(); return fail('Google didn\'t return a lasting sign-in. Remove CreateNova under third-party access in your Google account, then connect again.'); }
    let channel;
    try { channel = await this.client.myChannel(t.accessToken); } catch (err) { await drop(); return fail(err.message); }
    if (!channel) { await drop(); return fail('That Google account has no YouTube channel.'); }
    this.store.saveConnection(ownerId, { channelId: channel.channelId, channelTitle: channel.title, token: seal(this.key, t.refreshToken), scopes: t.scopes });
    this.log?.info('youtube analytics connected');
    let synced = null;
    try { synced = await this.sync(ownerId, { accessToken: t.accessToken }); } catch { /* recorded on the connection */ }
    this.#notes.set(ownerId, { ok: true, text: `Connected to ${channel.title}.${synced ? ` ${this.#syncText(synced)}` : ''}` });
    return true;
  }

  #syncText({ uploads, projects }) {
    return `Read the first week of ${uploads} upload${uploads === 1 ? '' : 's'} and updated ${projects} project${projects === 1 ? '' : 's'}.`;
  }

  /** Access removed on Google's side: delete what came from it, as the policies require, and say so. */
  #revoked(ownerId) {
    this.store.deleteAnalyticsData(ownerId);
    this.store.updateConnection(ownerId, { status: 'revoked', token: null,
      lastError: 'Access was removed from your Google account, so the numbers that came from it were deleted. Connect again to resume.' });
    this.log?.warn('youtube analytics access revoked at google');
  }

  async #accessToken(ownerId, c) {
    let refreshToken;
    try { refreshToken = open(this.key, c.token); } catch {
      this.store.updateConnection(ownerId, { lastError: 'The stored sign-in can\'t be read (GOOGLE_TOKEN_KEY changed). Disconnect and connect again.' });
      throw new HttpError(409, 'token_unreadable', 'The stored sign-in can\'t be read (GOOGLE_TOKEN_KEY changed). Disconnect and connect again.');
    }
    try { return await this.client.refresh(refreshToken); } catch (err) {
      if (err.code === 'google_revoked') this.#revoked(ownerId);
      throw err;
    }
  }

  /**
   * Reads the channel's recent uploads (first week, day by day) and each linked project's totals. Re-checks the
   * account still grants access and drops data for videos that no longer exist.
   */
  async sync(ownerId, { accessToken } = {}) {
    if (!this.configured) throw new HttpError(409, 'not_configured', 'YouTube Analytics isn\'t set up on this server.');
    const c = this.store.getConnection(ownerId);
    if (c?.status !== 'active') throw new HttpError(409, 'not_connected', 'Connect YouTube Analytics first.');
    const now = this.now();
    // Disconnecting can happen while a read is in flight. After every wait, check this is still the same live
    // connection before writing, so nothing lands after the disconnect deleted everything.
    const live = () => {
      const current = this.store.getConnection(ownerId);
      if (current?.status !== 'active' || current.connectedAt !== c.connectedAt) throw DISCONNECTED;
    };
    try {
      const token = accessToken || await this.#accessToken(ownerId, c);
      const channel = await this.client.myChannel(token);
      const uploads = channel?.uploads ? await this.client.recentUploads(token, channel.uploads, 12) : [];
      const projects = this.store.publishedProjects(ownerId);
      // Every linked video is checked, however many: one videos.list call per 50 ids.
      const ids = [...new Set([...uploads.map((v) => v.videoId), ...projects.map((p) => p.publishedVideoId)])];
      const existing = await this.client.existing(token, ids);
      live();
      // Data API reads made with the creator's token count against the same daily key quota: channels, playlist, videos.
      this.store.addApiUsage(quotaDay(now), 'youtube-data', 2 + Math.ceil(ids.length / 50));
      const gone = ids.filter((id) => !existing.has(id));
      if (gone.length) this.store.deleteAnalyticsData(ownerId, gone);
      const yesterday = quotaDay(new Date(now - DAY_MS));
      // One video's report failing (YouTube has no numbers for it yet, a passing error) skips that video only.
      // Losing access stops the whole sync, since every later read would fail the same way.
      const failures = [];
      const numbers = async (videoId, start, end) => {
        try { return await this.client.dailyNumbers(token, videoId, start, end); } catch (err) {
          if (err.code === 'google_revoked') throw err;
          failures.push(err.message);
          return null;
        } finally { live(); }
      };

      let readUploads = 0;
      for (const v of uploads) {
        // A video in its first three days is read hourly from public counts, which is finer than whole days.
        if (!existing.has(v.videoId) || now - Date.parse(v.publishedAt) <= TRACK_HOURS * 3_600_000) continue;
        const start = quotaDay(new Date(v.publishedAt));
        const weekEnd = quotaDay(new Date(Date.parse(v.publishedAt) + (BASELINE_DAYS - 1) * DAY_MS));
        const rows = await numbers(v.videoId, start, weekEnd < yesterday ? weekEnd : yesterday);
        if (!rows?.length) continue;
        this.store.trackVideo(ownerId, { videoId: v.videoId, channelId: channel.channelId, title: v.title, publishedAt: v.publishedAt });
        let total = 0;
        for (const r of rows) {
          total += r.views;
          this.store.addViewSample(ownerId, v.videoId, { at: pacificDayEnd(r.day), views: total, source: 'youtube-analytics' });
        }
        readUploads++;
      }

      let readProjects = 0;
      const capturedOn = now.toISOString().slice(0, 10);
      for (const p of projects) {
        if (!existing.has(p.publishedVideoId)) continue;
        const published = uploads.find((v) => v.videoId === p.publishedVideoId)?.publishedAt || this.store.trackedVideo(ownerId, p.publishedVideoId)?.publishedAt;
        const rows = await numbers(p.publishedVideoId, published ? quotaDay(new Date(published)) : '2006-01-01', quotaDay(now));
        if (!rows?.length) continue;
        const views = rows.reduce((n, r) => n + r.views, 0);
        const minutes = rows.reduce((n, r) => n + r.minutes, 0);
        const weighted = rows.reduce((n, r) => n + (r.avgViewSeconds ?? 0) * r.views, 0);
        this.store.upsertStat(p.id, { videoId: p.publishedVideoId, capturedOn, period: ANALYTICS_PERIOD, source: 'youtube-analytics',
          views, watchHours: Math.round((minutes / 60) * 10) / 10, avgViewSeconds: views ? Math.round(weighted / views) : null, impressions: null, ctr: null });
        readProjects++;
      }

      const lastError = failures.length ? `${failures.length === 1 ? 'One video' : `${failures.length} videos`} couldn't be read: ${failures[0]}` : null;
      this.store.updateConnection(ownerId, { lastSyncAt: now.toISOString(), lastError });
      return { uploads: readUploads, projects: readProjects, removed: gone.length, failed: failures.length };
    } catch (err) {
      if (err === DISCONNECTED) {
        this.log?.info('analytics sync stopped: disconnected while reading');
        return { uploads: 0, projects: 0, removed: 0, disconnected: true };
      }
      if (err.code !== 'google_revoked' && !(err instanceof HttpError)) this.store.updateConnection(ownerId, { lastError: err.message });
      throw err;
    }
  }

  /**
   * Revokes the token at Google and deletes everything that came from the connection. CSV imports stay.
   * `revoked` says whether Google confirmed it; when it didn't, the creator is told to remove the access themselves.
   */
  async disconnect(ownerId) {
    const c = this.store.getConnection(ownerId);
    if (!c) return { deleted: { stats: 0, samples: 0 }, revoked: true };
    let revoked = !c.token; // nothing held, nothing to hand back
    if (c.token && this.key) {
      try { await this.client.revoke(open(this.key, c.token)); revoked = true; } catch (err) { this.log?.warn('google revoke failed', { code: err.code }); }
    }
    const deleted = this.store.deleteAnalyticsData(ownerId);
    this.store.deleteConnection(ownerId);
    this.log?.info('youtube analytics disconnected', { ...deleted, revoked });
    return { deleted, revoked };
  }

  /** The daily sync for every active connection. One account's failure never stops the others. */
  async syncAll() {
    let ok = 0;
    for (const c of this.store.activeConnections()) {
      try { await this.sync(c.ownerId); ok++; } catch (err) { this.log?.warn('analytics sync failed', { code: err.code }); }
    }
    return ok;
  }

  startDaily(intervalMs = DAY_MS) {
    if (!this.configured) return () => {};
    const run = () => { this.syncAll().catch((err) => this.log?.warn('analytics sync failed', { error: err.message })); };
    const first = setTimeout(run, 60_000);
    const timer = setInterval(run, intervalMs);
    first.unref?.(); timer.unref?.();
    return () => { clearTimeout(first); clearInterval(timer); };
  }
}
