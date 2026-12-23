// Wraps a YouTube provider with what a real integration needs: a local daily quota budget (counted in
// the Pacific-time days YouTube uses), a cache so repeat lookups cost nothing, and provenance on every
// result (which source, fetched when). Fixture mode skips the budget because it never calls YouTube.

import { HttpError } from './lib/errors.js';
import { COST, MAX_UPLOADS } from './providers/youtube.js';
import { normalizePhrase } from '../shared/demand.js';

const VIDEO_TTL_MS = 6 * 60 * 60 * 1000;
const CHANNEL_TTL_MS = 60 * 60 * 1000;
const SEARCH_TTL_MS = 24 * 60 * 60 * 1000; // a search costs 100 units, so one look a day per phrase
const API = 'youtube-data';
const VIDEOS_PER_CALL = 50; // videos.list takes up to 50 ids

/** The quota day YouTube resets on (midnight America/Los_Angeles), as YYYY-MM-DD. */
export function quotaDay(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** Turns provider failures into HTTP errors the UI can explain. */
export function toHttpError(err) {
  if (err instanceof HttpError) return err;
  const map = {
    quota_exceeded: [429, 'quota_exceeded'], key_invalid: [502, 'youtube_key'], forbidden: [502, 'youtube_forbidden'],
    youtube_unavailable: [503, 'youtube_unavailable'],
    google_revoked: [409, 'google_revoked'], google_unauthorized: [502, 'google_unauthorized'], google_forbidden: [502, 'google_forbidden'],
    google_unavailable: [503, 'google_unavailable']
  };
  const [status, code] = map[err.code] || [502, 'youtube_error'];
  return new HttpError(status, code, err.message);
}

export class YouTubeService {
  constructor({ provider, store, dailyUnits = 2000, log, now = () => new Date() }) {
    Object.assign(this, { provider, store, dailyUnits, log, now });
  }

  get name() { return this.provider.name; }
  get demo() { return this.provider.name === 'fixture'; }

  status() {
    const day = quotaDay(this.now());
    const used = this.demo ? 0 : this.store.apiUsage(day, API).units;
    return {
      source: this.provider.name, demo: this.demo, day,
      quota: this.demo ? null : { used, limit: this.dailyUnits, remaining: Math.max(0, this.dailyUnits - used) },
      samples: this.demo ? this.provider.samples?.() : undefined
    };
  }

  async #spend(units, fn) {
    if (this.demo) return fn();
    const day = quotaDay(this.now());
    const used = this.store.apiUsage(day, API).units;
    if (used + units > this.dailyUnits) {
      throw new HttpError(429, 'quota_budget', `Today's YouTube budget (${this.dailyUnits} units) is used up. It resets at midnight Pacific time; you can still add videos by hand.`);
    }
    // YouTube charges for a request whether or not it succeeds, so count it before calling.
    this.store.addApiUsage(day, API, units);
    try {
      return await fn();
    } catch (err) {
      if (err.code === 'quota_exceeded') this.store.setApiUsage(day, API, this.dailyUnits);
      this.log?.warn('youtube call failed', { code: err.code });
      throw toHttpError(err);
    }
  }

  async #cached(key, ttlMs, units, fn, { fresh = false } = {}) {
    const hit = this.store.cacheGet(`${this.provider.name}:${key}`);
    if (!fresh && hit && this.now() - new Date(hit.fetchedAt) < ttlMs) return { ...hit, cached: true };
    const body = await this.#spend(units, fn);
    const fetchedAt = this.store.cacheSet(`${this.provider.name}:${key}`, body, this.now().toISOString());
    return { body, fetchedAt, cached: false };
  }

  /** A picture for a watched channel, when the provider has one (the demo channels do). */
  channelArt(channelId) { return this.provider.channelArt?.(channelId) || null; }

  /** One video's public metadata, or null if YouTube has no public video with that id. */
  async video(videoId, { fresh = false } = {}) {
    const { body, fetchedAt, cached } = await this.#cached(`video:${videoId}`, VIDEO_TTL_MS, COST.videos,
      async () => (await this.provider.videos([videoId]))[0] || null, { fresh });
    return body ? { video: body, source: this.provider.name, fetchedAt, cached } : null;
  }

  /**
   * Current public metadata for many videos, 50 to a videos.list call (1 quota unit each), never from the cache.
   * Returns a Map of the ids YouTube still has; an id missing from it is deleted or private.
   */
  async videos(videoIds) {
    const found = new Map();
    for (let i = 0; i < videoIds.length; i += VIDEOS_PER_CALL) {
      const batch = videoIds.slice(i, i + VIDEOS_PER_CALL);
      for (const v of await this.#spend(COST.videos, () => this.provider.videos(batch))) found.set(v.videoId, v);
    }
    return { videos: found, source: this.provider.name, fetchedAt: this.now().toISOString() };
  }

  /** A channel's latest uploads, for browsing before saving references (10) or for the niche radar (50). */
  async channelUploads(ref, { max = 10 } = {}) {
    const n = Math.min(MAX_UPLOADS, max);
    const key = `${ref.handle ? `channel:${ref.handle}` : `channel:${ref.channelId}`}${n === 10 ? '' : `:${n}`}`;
    const { body, fetchedAt, cached } = await this.#cached(key, CHANNEL_TTL_MS, COST.channelUploads, () => this.provider.channelUploads(ref, n));
    return body ? { ...body, source: this.provider.name, fetchedAt, cached } : null;
  }

  /**
   * The top results for a search phrase, each with its channel's subscriber count, for the competition read.
   * Cached for a day per phrase (case and spacing ignored) because search.list costs 100 quota units.
   */
  async search(phrase, { fresh = false } = {}) {
    const query = normalizePhrase(phrase);
    if (!query) return null;
    const { body, fetchedAt, cached } = await this.#cached(`search:${query.toLowerCase()}`, SEARCH_TTL_MS, COST.search, () => this.provider.search(query), { fresh });
    return { query, results: body || [], source: this.provider.name, fetchedAt, cached };
  }

  /** Public top-level comments on one video (text and likes only), for grouping viewers' questions. */
  async comments(videoId) {
    const { body, fetchedAt, cached } = await this.#cached(`comments:${videoId}`, VIDEO_TTL_MS, COST.comments, () => this.provider.comments(videoId));
    return { comments: body || [], source: this.provider.name, fetchedAt, cached };
  }
}
