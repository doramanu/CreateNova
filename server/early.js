// Follows a project's published video through its first days. Public data has no history, so CreateNova reads
// the view count itself: when the Results page asks, and hourly in the background while the server runs, for
// three days after publishing (1 quota unit a read). The creator's earlier uploads that were followed the same
// way become "your usual". Demo mode backfills the demo channel's history instead, since it never calls YouTube.
// YouTube's developer policies (III.E.4.b) allow public statistics to be stored for 30 days at most, so public
// samples older than that are deleted on every sweep: without the Analytics connection, "your usual" covers the
// last month's uploads.

import { earlyRead, TRACK_HOURS } from '../shared/early.js';

const HOUR_MS = 60 * 60 * 1000;
export const PUBLIC_RETENTION_DAYS = 30;
export const SAMPLE_GAP_MS = 50 * 60 * 1000; // at most one read an hour per video (a little under, so an hourly timer never skips one)

export class EarlyTracker {
  constructor({ store, youtube, log, now = () => new Date() }) {
    Object.assign(this, { store, youtube, log, now });
  }

  /** Starts following a video: its title, channel and publish time, from one (cached) metadata read. */
  async #follow(ownerId, videoId) {
    const known = this.store.trackedVideo(ownerId, videoId);
    if (known) return known;
    const res = await this.youtube.video(videoId, { owner: ownerId });
    if (!res?.video?.publishedAt) return null;
    const v = res.video;
    return this.store.trackVideo(ownerId, { videoId, channelId: v.channelId, title: v.title, publishedAt: v.publishedAt });
  }

  /** Demo only: the demo channel's uploads come with their first week of views, so "your usual" has something to show. */
  async #demoHistory(ownerId, tracked) {
    const provider = this.youtube.provider;
    if (!this.youtube.demo || !provider.viewHistory || !tracked.channelId) return;
    const uploads = await provider.channelUploads({ channelId: tracked.channelId }, 10);
    for (const v of uploads?.videos || []) {
      this.store.trackVideo(ownerId, { videoId: v.videoId, channelId: v.channelId, title: v.title, publishedAt: v.publishedAt });
      for (const s of await provider.viewHistory(v.videoId)) this.store.addViewSample(ownerId, v.videoId, { ...s, source: 'fixture' });
    }
  }

  /**
   * Reads the public view count now, if the video is in its first three days and wasn't read in the last hour.
   * `owner` charges the read to that account's share: given when the creator asked, left out by the hourly sweep.
   */
  async sample(ownerId, tracked, { owner = null } = {}) {
    const now = this.now();
    if (now - Date.parse(tracked.publishedAt) > TRACK_HOURS * HOUR_MS) return false;
    const last = this.store.viewSamples(ownerId, tracked.videoId).at(-1);
    if (last && now - Date.parse(last.at) < SAMPLE_GAP_MS) return false;
    const res = await this.youtube.video(tracked.videoId, { fresh: true, owner });
    if (res?.video?.viewCount == null) return false;
    // The read also refreshes the stored title and publish time, so they are never older than the last sample.
    const v = res.video;
    if (v.publishedAt) this.store.trackVideo(ownerId, { videoId: tracked.videoId, channelId: v.channelId ?? tracked.channelId, title: v.title, publishedAt: v.publishedAt });
    this.store.addViewSample(ownerId, tracked.videoId, { at: now.toISOString(), views: res.video.viewCount, source: this.youtube.name });
    return true;
  }

  /** The early read for a project's linked video, or null when none is linked. */
  async read(ownerId, project) {
    if (!project.publishedVideoId) return null;
    const tracked = await this.#follow(ownerId, project.publishedVideoId);
    if (!tracked) return { video: null, read: null, source: this.youtube.name };
    this.prune();
    await this.#demoHistory(ownerId, tracked);
    let sampleError = null;
    try { await this.sample(ownerId, tracked, { owner: ownerId }); } catch (err) { sampleError = err.message; }
    const samples = this.store.viewSamples(ownerId, tracked.videoId);
    const others = tracked.channelId ? this.store.channelHistory(ownerId, tracked.channelId, tracked.videoId) : [];
    const now = this.now();
    const ageH = (now - Date.parse(tracked.publishedAt)) / HOUR_MS;
    return {
      video: tracked,
      read: earlyRead({ video: tracked, samples, others, now: now.getTime() }),
      samples: samples.length,
      lastSampleAt: samples.at(-1)?.at ?? null,
      source: this.youtube.name,
      tracking: { active: ageH <= TRACK_HOURS, untilHours: TRACK_HOURS, everyMinutes: 60 },
      sampleError
    };
  }

  /** Reads every linked video still in its first three days. Stops at the first quota refusal. */
  async sweep() {
    this.prune();
    const since = new Date(this.now() - TRACK_HOURS * HOUR_MS).toISOString();
    let read = 0;
    for (const v of this.store.videosToSample(since)) {
      try {
        if (await this.sample(v.ownerId, v)) read++;
      } catch (err) {
        this.log?.warn('early sample failed', { code: err.code });
        if (err.status === 429) break;
      }
    }
    if (read) this.log?.info('early samples read', { videos: read });
    return read;
  }

  /** Deletes public view counts past the 30 days YouTube's policies allow. */
  prune() {
    const cutoff = new Date(this.now() - PUBLIC_RETENTION_DAYS * 24 * HOUR_MS).toISOString();
    const n = this.store.deleteOldPublicSamples(cutoff);
    if (n) this.log?.info('old public view counts deleted', { samples: n });
    return n;
  }

  /** Samples in the background while the server runs. The timer doesn't keep the process alive. */
  start(intervalMs = 15 * 60 * 1000) {
    const timer = setInterval(() => { this.sweep().catch((err) => this.log?.warn('early sweep failed', { error: err.message })); }, intervalMs);
    timer.unref?.();
    return () => clearInterval(timer);
  }
}
