// YouTube metadata providers. The live one uses only documented YouTube Data API v3 endpoints and fields
// (videos.list, channels.list, playlistItems.list, commentThreads.list at one quota unit each; search.list at 100).
// Nothing is scraped. The fixture
// one serves clearly fictional demo channels so the research board works with no key and no network.

import fs from 'node:fs';
import { ProviderError } from '../lib/errors.js';
import { parseIsoDuration, watchUrl } from '../../shared/youtube.js';
import { viewsAt } from '../../shared/early.js';

/** Quota cost of each operation, in Data API units. */
export const COST = { videos: 1, channelUploads: 3, comments: 1, search: 102 }; // search: search.list (100) + videos + channels

/** How many results a search reads: one search.list page. */
export const SEARCH_RESULTS = 20;

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'for', 'to', 'of', 'in', 'on', 'with', 'how', 'is', 'my', 'your', 'i', 'it', 'vs']);
const words = (text) => String(text).toLowerCase().match(/[a-z0-9$]+/g)?.map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w)).filter((w) => !STOP.has(w)) || [];
// "mic" finds "microphone" and "mics": a word matches when one starts with the other (three letters or more).
const wordMatch = (q, t) => q === t || (Math.min(q.length, t.length) >= 3 && (t.startsWith(q) || q.startsWith(t)));

/** Most uploads one channel lookup reads: one playlistItems page and one videos.list call. */
export const MAX_UPLOADS = 50;

function normalizeVideo(item) {
  const sn = item.snippet || {};
  const thumbs = sn.thumbnails || {};
  const num = (v) => (v == null || v === '' ? null : Number(v));
  return {
    videoId: item.id,
    url: watchUrl(item.id),
    title: sn.title || '',
    channelId: sn.channelId || null,
    channelTitle: sn.channelTitle || '',
    publishedAt: sn.publishedAt || null,
    durationSeconds: parseIsoDuration(item.contentDetails?.duration),
    viewCount: num(item.statistics?.viewCount),
    likeCount: num(item.statistics?.likeCount),
    thumbnailUrl: (thumbs.medium || thumbs.high || thumbs.default)?.url || null
  };
}

export function createYouTubeDataProvider({ apiKey, baseUrl = 'https://www.googleapis.com/youtube/v3', fetchImpl = fetch, timeoutMs = 10_000 }) {
  if (!apiKey) throw new Error('YOUTUBE_API_KEY is required for YOUTUBE_PROVIDER=youtube');

  async function call(resource, params) {
    const url = new URL(`${baseUrl}/${resource}`);
    for (const [k, v] of Object.entries({ ...params, key: apiKey })) url.searchParams.set(k, v);
    let res;
    try {
      res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: 'application/json' } });
    } catch (err) {
      throw new ProviderError(`YouTube didn't respond (${err.name === 'TimeoutError' ? 'timed out' : 'network error'}).`, { code: 'youtube_unavailable', retryable: true });
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const reason = body?.error?.errors?.[0]?.reason || '';
      if (['quotaExceeded', 'dailyLimitExceeded', 'rateLimitExceeded'].includes(reason)) {
        throw new ProviderError('The YouTube API quota for today is used up. It resets at midnight Pacific time.', { code: 'quota_exceeded' });
      }
      if (reason === 'keyInvalid' || (res.status === 400 && /api key/i.test(body?.error?.message || ''))) {
        throw new ProviderError('YouTube rejected the API key. Check YOUTUBE_API_KEY.', { code: 'key_invalid' });
      }
      // `reason` is YouTube's own word for it (commentsDisabled, videoNotFound, playlistNotFound…), kept for callers.
      if (res.status === 403) {
        throw Object.assign(new ProviderError('YouTube refused the request (check the key has the YouTube Data API enabled).', { code: 'forbidden' }), { reason });
      }
      if (res.status === 404) {
        throw Object.assign(new ProviderError('YouTube has no public video or channel with that id (deleted, private or mistyped).', { code: 'not_found' }), { reason });
      }
      throw new ProviderError(`YouTube returned ${res.status}.`, { code: 'youtube_unavailable', retryable: res.status >= 500 });
    }
    return body || {};
  }

  return {
    name: 'youtube-api',
    async videos(ids) {
      if (!ids.length) return [];
      const body = await call('videos', { part: 'snippet,contentDetails,statistics', id: ids.join(','), maxResults: String(ids.length) });
      return (body.items || []).map(normalizeVideo);
    },
    async channelUploads(ref, max = 10) {
      const lookup = ref.handle ? { forHandle: ref.handle } : { id: ref.channelId };
      const ch = (await call('channels', { part: 'snippet,contentDetails', ...lookup })).items?.[0];
      if (!ch) return null;
      const uploads = ch.contentDetails?.relatedPlaylists?.uploads;
      let items = [];
      try {
        if (uploads) items = (await call('playlistItems', { part: 'contentDetails', playlistId: uploads, maxResults: String(max) })).items || [];
      } catch (err) {
        if (err.reason !== 'playlistNotFound') throw err; // a channel that has never uploaded has no uploads playlist
      }
      const ids = items.map((i) => i.contentDetails?.videoId).filter(Boolean);
      return { channel: { channelId: ch.id, title: ch.snippet?.title || '', handle: ch.snippet?.customUrl || ref.handle || null }, videos: await this.videos(ids) };
    },
    /** Top-level public comments, most relevant first. Only the text and like count are kept: no names. */
    async comments(videoId, max = 100) {
      try {
        const body = await call('commentThreads', { part: 'snippet', videoId, maxResults: String(Math.min(100, max)), order: 'relevance', textFormat: 'plainText' });
        return (body.items || []).map((t) => t.snippet?.topLevelComment?.snippet).filter(Boolean)
          .map((c) => ({ text: String(c.textDisplay || ''), likeCount: Number(c.likeCount) || 0 }));
      } catch (err) {
        // Comments turned off on that video means none. Any other refusal (a key without the API enabled, a blocked
        // referrer) is a real problem, and saying "no questions" would hide it.
        if (err.reason === 'commentsDisabled') return [];
        throw err;
      }
    },
    /** The top results for a phrase, in YouTube's order, each with its channel's public subscriber count. */
    async search(query, max = SEARCH_RESULTS) {
      const body = await call('search', { part: 'snippet', type: 'video', q: query, maxResults: String(max), order: 'relevance', safeSearch: 'moderate' });
      const ids = (body.items || []).map((i) => i.id?.videoId).filter(Boolean);
      const videos = await this.videos(ids);
      const channelIds = [...new Set(videos.map((v) => v.channelId).filter(Boolean))];
      const subs = new Map();
      if (channelIds.length) {
        const ch = await call('channels', { part: 'statistics', id: channelIds.join(','), maxResults: String(channelIds.length) });
        for (const c of ch.items || []) subs.set(c.id, c.statistics?.hiddenSubscriberCount || c.statistics?.subscriberCount == null ? null : Number(c.statistics.subscriberCount));
      }
      return ids.map((id) => videos.find((v) => v.videoId === id)).filter(Boolean).map((v) => ({ ...v, channelSubscribers: subs.get(v.channelId) ?? null }));
    }
  };
}

/** Demo data: fictional channels and videos, labelled as such everywhere they appear. */
export function createFixtureYouTubeProvider({ file = new URL('../../fixtures/youtube.json', import.meta.url) } = {}) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  // Dates move with the clock so the demo always has recent uploads: "asOf" in the file is served as now.
  const shift = data.asOf ? Date.now() - Date.parse(data.asOf) : 0;
  const moved = (iso) => (iso && shift ? new Date(Date.parse(iso) + shift).toISOString().replace(/\.\d{3}Z$/, 'Z') : iso);
  // "Your channel (demo)": uploads with views over their first week, so early performance has a curve to read.
  // A video's view count is read off its curve at its current age, so it grows as the clock moves.
  const own = data.own?.channels || [];
  const historyOf = (v, publishedAt, until = Date.now()) => (v.early || [])
    .map(([h, views]) => ({ at: new Date(Date.parse(publishedAt) + h * 3_600_000).toISOString(), views }))
    .filter((p) => Date.parse(p.at) <= until);
  const withCurve = (v, publishedAt) => {
    if (!v.early) return v;
    const ageH = (Date.now() - Date.parse(publishedAt)) / 3_600_000;
    const onCurve = viewsAt(historyOf(v, publishedAt, Infinity), publishedAt, ageH);
    return { ...v, viewCount: onCurve == null ? v.viewCount ?? v.early.at(-1)[1] : Math.round(onCurve) };
  };
  const videos = [...data.channels, ...own].flatMap((c) => c.videos.map((v) => {
    const publishedAt = moved(v.publishedAt);
    const { early, ...rest } = withCurve(v, publishedAt);
    return { ...rest, publishedAt, channelId: c.channelId, channelTitle: c.title };
  }));
  // Channels that only show up in search results, so the demo competition read has big and small channels.
  const searchable = [...data.channels, ...(data.searchOnly?.channels || [])].flatMap((c) => c.videos.map((v) => ({
    ...v, publishedAt: moved(v.publishedAt), channelId: c.channelId, channelTitle: c.title, channelSubscribers: c.subscriberCount ?? null
  })));
  // Illustrated thumbnails for the demo videos (drawn by scripts/demo-art.mjs), served from web/img/demo.
  const artDir = new URL('../../web/img/demo/', import.meta.url);
  const art = (id) => (fs.existsSync(new URL(`${id}.svg`, artDir)) ? `/img/demo/${id}.svg` : null);
  const shape = (v) => ({ ...v, url: watchUrl(v.videoId), thumbnailUrl: art(v.videoId) });
  return {
    name: 'fixture',
    async videos(ids) {
      return ids.map((id) => videos.find((v) => v.videoId === id)).filter(Boolean).map(shape);
    },
    async channelUploads(ref, max = 10) {
      const c = [...data.channels, ...own].find((x) => (ref.handle ? x.handle === ref.handle : x.channelId === ref.channelId));
      if (!c) return null;
      return { channel: { channelId: c.channelId, title: c.title, handle: c.handle },
        videos: videos.filter((v) => v.channelId === c.channelId).slice(0, max).map(shape) };
    },
    async comments(videoId, max = 100) {
      return (data.comments?.[videoId] || []).slice(0, max).map((c) => ({ ...c }));
    },
    /**
     * Demo search: videos whose titles share the phrase's words (all of them for one or two words, all but one
     * for longer phrases), most words matched first, then most viewed.
     */
    async search(query, max = SEARCH_RESULTS) {
      const q = [...new Set(words(query))];
      if (!q.length) return [];
      const need = q.length <= 2 ? q.length : q.length - 1;
      return searchable.map((v) => { const t = words(v.title); return { v, hits: q.filter((w) => t.some((x) => wordMatch(w, x))).length }; })
        .filter((x) => x.hits >= need)
        .sort((a, b) => b.hits - a.hits || b.v.viewCount - a.v.viewCount)
        .slice(0, max).map((x) => shape(x.v));
    },
    /** Views over a demo upload's first week, as [{ at, views }] up to now. Only the demo has this from public data. */
    async viewHistory(videoId) {
      for (const c of own) {
        const v = c.videos.find((x) => x.videoId === videoId);
        if (v) return historyOf(v, moved(v.publishedAt));
      }
      return [];
    },
    /** The demo channels' illustrated avatars. */
    channelArt: (channelId) => art(channelId),
    /** For the UI's "try one of these" hint in demo mode. */
    samples: () => ({ handles: data.channels.map((c) => c.handle), videoUrl: watchUrl(data.channels[0].videos[0].videoId), phrases: ['budget microphone', 'sourdough schedule', 'pivot tables'] })
  };
}
