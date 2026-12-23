// YouTube's developer policies (III.E.4) let an app keep data read with an API key for 30 days at most: after
// that it must be refreshed or deleted. The research board keeps references for as long as the creator wants, so
// once a day this refreshes the YouTube details of references fetched more than 25 days ago (50 videos to a
// 1-unit call), clears the details of any still older than 30 days (quota spent, server switched off, or the API
// key removed), and deletes cached API responses older than 30 days. The creator's own notes, tags and the
// video's link always stay. Demo data and references entered by hand are not YouTube data, so they are left alone.

const DAY_MS = 24 * 60 * 60 * 1000;
export const RETENTION_DAYS = 30;
export const REFRESH_AFTER_DAYS = 25;
const BATCH = 50;

export class Retention {
  constructor({ store, youtube, log, now = () => new Date() }) {
    Object.assign(this, { store, youtube, log, now });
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

  /** One pass: refresh what's due, then clear and delete whatever is still past 30 days. */
  async run() {
    const result = await this.refresh();
    const cutoff = this.#cutoff(RETENTION_DAYS);
    result.cleared = this.store.clearStaleReferences(cutoff);
    result.cacheDeleted = this.store.deleteOldCache(cutoff);
    if (result.refreshed || result.removed || result.cleared || result.cacheDeleted) this.log?.info('youtube data retention', result);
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
