// YouTube's developer policies (III.E.4) let an app keep data read with an API key for 30 days at most: after
// that it must be refreshed or deleted. The research board keeps references for as long as the creator wants, so
// once a day this refreshes the YouTube details of references fetched more than 25 days ago (50 videos to a
// 1-unit call), clears the details of any still older than 30 days (quota spent, server switched off, or the API
// key removed), and deletes cached API responses older than 30 days. Ideas lose their source's YouTube details
// after 29 days, and generated versions and exports never keep YouTube titles (older ones are cleaned here).
// Watched channels' names are refreshed the same way (or blanked, keeping the creator's @handle), and followed
// videos read with the API key are forgotten 30 days after their last read (the Results page reads them again).
// The creator's own notes, tags, idea text and the video's link always stay. Demo data and references entered
// by hand are not YouTube data, so they are left alone.

import fs from 'node:fs';
import path from 'node:path';

const DAY_MS = 24 * 60 * 60 * 1000;
export const RETENTION_DAYS = 30;
export const REFRESH_AFTER_DAYS = 25;
// An idea's source details came from a radar or search result that may have been cached for up to a day.
export const IDEA_SOURCE_DAYS = RETENTION_DAYS - 1;
const BATCH = 50;

/**
 * What a lasting record (a generated version, an export manifest) keeps about a reference: its id, link and
 * source always; its title and channel only when they aren't YouTube API data. Pages show the title from the
 * research board, which follows the 30-day rule itself.
 */
export function lineageRef(r, { channel = false } = {}) {
  const fromApi = r.source === 'youtube-api';
  return { id: r.id, url: r.url, source: r.source,
    ...(fromApi ? {} : { title: r.title, ...(channel ? { channel: r.channelTitle ?? r.channel } : {}) }) };
}

const API_KEYS = ['title', 'channel', 'channelTitle'];
const stripRef = (r) => (r?.source === 'youtube-api' && API_KEYS.some((k) => k in r) ? Object.fromEntries(Object.entries(r).filter(([k]) => !API_KEYS.includes(k))) : r);

/** A snapshot's references without YouTube titles, or null when there was nothing to remove. */
export function stripSnapshot(data) {
  let changed = false;
  const strip = (refs) => (Array.isArray(refs) ? refs.map((r) => { const s = stripRef(r); if (s !== r) changed = true; return s; }) : refs);
  const out = { ...data, references: strip(data.references) };
  if (Array.isArray(data.variants)) out.variants = data.variants.map((v) => ({ ...v, references: strip(v.references) }));
  if (data.references === undefined) delete out.references;
  return changed ? out : null;
}

// What an idea keeps once its source details expire: the video's id and the creator's own search phrase.
const IDEA_KEEP = ['videoId', 'query'];

export class Retention {
  constructor({ store, youtube, log, dataDir, now = () => new Date() }) {
    Object.assign(this, { store, youtube, log, dataDir, now });
  }

  #cutoff(days) { return new Date(this.now() - days * DAY_MS).toISOString(); }

  /** Refreshes old API references, 50 at a time. Stops at the first failure (usually the day's quota). */
  async refresh() {
    const result = { refreshed: 0, removed: 0, error: null };
    if (this.youtube.name !== 'youtube-api') return result;
    const due = this.store.referencesToRefresh(this.#cutoff(REFRESH_AFTER_DAYS));
    for (let i = 0; i < due.length; i += BATCH) {
      const batch = due.slice(i, i + BATCH);
      let res;
      try {
        res = await this.youtube.videos(batch.map((r) => r.videoId));
      } catch (err) {
        result.error = err.code || err.message;
        this.log?.warn('reference refresh stopped', { code: result.error });
        break;
      }
      for (const ref of batch) {
        const v = res.videos.get(ref.videoId);
        if (v) {
          const { videoId, ...meta } = v;
          this.store.updateReference(ref.id, { ...meta, fetchedAt: res.fetchedAt });
          result.refreshed++;
        } else {
          // Deleted or made private on YouTube: what CreateNova knew about it shouldn't outlive it.
          this.store.clearReference(ref.id, 'removed');
          result.removed++;
        }
      }
    }
    return result;
  }

  /**
   * Removes YouTube titles from generated versions and export manifests saved before snapshots stopped keeping
   * them, including each export's manifest.json on disk. Nothing matches once they are clean.
   */
  stripSnapshots() {
    let n = 0;
    for (const row of this.store.versionsWithApiTitles()) {
      const clean = stripSnapshot(row.data);
      if (clean) { this.store.replaceVersionData(row, clean); n++; }
    }
    for (const m of this.store.exportsWithApiTitles()) {
      const clean = stripSnapshot(m);
      if (!clean) continue;
      this.store.replaceExportManifest(m.exportId, clean);
      const file = this.dataDir && path.join(this.dataDir, 'exports', m.projectId, m.exportId, 'manifest.json');
      if (file && fs.existsSync(file)) fs.writeFileSync(file, JSON.stringify(clean, null, 2));
      n++;
    }
    return n;
  }

  /** Clears the YouTube details of ideas saved more than 29 days ago, keeping the text, video id and search phrase. */
  clearIdeas() {
    const cutoff = this.#cutoff(IDEA_SOURCE_DAYS);
    let n = 0;
    for (const idea of this.store.ideasWithSourceDetails(cutoff)) {
      const kept = Object.fromEntries(Object.entries(idea.sourceRef).filter(([k]) => IDEA_KEEP.includes(k)));
      this.store.setIdeaSourceRef(idea.id, { ...kept, cleared: true });
      n++;
    }
    return n;
  }

  /** Re-reads watched channels whose stored name is 25+ days old (3 units each, shared with the radar's cache). */
  async refreshWatched() {
    const result = { channelsRefreshed: 0, channelsGone: 0 };
    for (const channelId of this.store.watchedToRefresh(this.#cutoff(REFRESH_AFTER_DAYS))) {
      let res;
      try {
        res = await this.youtube.channelUploads({ channelId }, { max: 50 });
      } catch (err) {
        this.log?.warn('watched channel refresh stopped', { code: err.code || err.message });
        break;
      }
      if (res) { this.store.refreshWatched(res.channel, res.fetchedAt); result.channelsRefreshed++; }
      else { this.store.clearWatchedName(channelId); result.channelsGone++; }
    }
    return result;
  }

  /** One pass: refresh what's due, then clear and delete whatever is still past 30 days. */
  async run() {
    const result = { ...await this.refresh(), ...await this.refreshWatched() };
    const cutoff = this.#cutoff(RETENTION_DAYS);
    result.cleared = this.store.clearStaleReferences(cutoff);
    result.channelNamesCleared = this.store.clearStaleWatched(cutoff);
    result.followedDeleted = this.store.deleteStaleTracked(cutoff);
    result.ideasCleared = this.clearIdeas();
    result.snapshotsStripped = this.stripSnapshots();
    result.cacheDeleted = this.store.deleteOldCache(cutoff);
    if (Object.entries(result).some(([k, v]) => k !== 'error' && v)) this.log?.info('youtube data retention', result);
    return result;
  }

  /** Runs once shortly after start, then daily. The timers don't keep the process alive. */
  start(intervalMs = DAY_MS, firstDelayMs = 60 * 1000) {
    const tick = () => { this.run().catch((err) => this.log?.warn('retention pass failed', { error: err.message })); };
    const first = setTimeout(tick, firstDelayMs);
    const timer = setInterval(tick, intervalMs);
    first.unref?.();
    timer.unref?.();
    return () => { clearTimeout(first); clearInterval(timer); };
  }
}
