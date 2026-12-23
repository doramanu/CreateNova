// Niche radar: what is working on channels a creator watches, and what their viewers ask. Pure functions over
// public YouTube metadata and comment text, shared by the server and the page.

import { tokenize, stem, isContentToken } from './text.js';

const DAY = 86_400_000;
/** A video younger than this hasn't had time to show how it does. */
export const MIN_AGE_DAYS = 7;
/** At least this many settled videos make a channel's median worth comparing against. */
export const MIN_BASELINE = 5;
/** Shown as an outlier from this many times its channel's median. */
export const OUTLIER_AT = 2;

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Scores each video against its own channel: views divided by the median views of the channel's other uploads
 * that are at least MIN_AGE_DAYS old. Comparing a video with its own channel keeps a big channel's ordinary
 * upload from looking like a hit. Older videos have had longer to collect views, so a newer video's score is
 * understated rather than overstated; `ageDays` is returned so the page can say so.
 */
export function scoreUploads(videos, { now = new Date() } = {}) {
  const byChannel = new Map();
  for (const v of videos) {
    if (!v || v.viewCount == null || !v.publishedAt) continue;
    const list = byChannel.get(v.channelId) || [];
    list.push(v);
    byChannel.set(v.channelId, list);
  }
  const out = [];
  for (const [channelId, list] of byChannel) {
    const aged = (v) => (now - new Date(v.publishedAt)) / DAY;
    const settled = list.filter((v) => aged(v) >= MIN_AGE_DAYS);
    for (const v of list) {
      const ageDays = Math.max(0, aged(v));
      const others = settled.filter((o) => o.videoId !== v.videoId).map((o) => o.viewCount);
      const base = others.length >= MIN_BASELINE ? median(others) : null;
      out.push({
        ...v, channelId, ageDays: Math.floor(ageDays),
        viewsPerDay: ageDays >= 1 ? Math.round(v.viewCount / ageDays) : null,
        channelMedian: base,
        score: base && ageDays >= MIN_AGE_DAYS ? v.viewCount / base : null,
        reason: !base ? 'few-uploads' : ageDays < MIN_AGE_DAYS ? 'too-new' : null
      });
    }
  }
  return out;
}

/** The videos at least OUTLIER_AT times their channel's median, best first. */
export function outliers(videos, opts = {}) {
  const at = opts.at ?? OUTLIER_AT;
  return scoreUploads(videos, opts).filter((v) => v.score != null && v.score >= at).sort((a, b) => b.score - a.score);
}

/** Uploads published after `since` (or in the last `days` days when nothing was seen yet), newest first. */
export function newUploads(videos, { since = null, now = new Date(), days = 14 } = {}) {
  const from = since ? new Date(since) : new Date(now - days * DAY);
  return videos.filter((v) => v.publishedAt && new Date(v.publishedAt) > from).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

// ---------- viewer questions ----------

const QUESTION_START = /^(?:how|what|why|which|when|where|who|can|could|should|would|will|do|does|did|is|are|was|were|any|has|have)\b/i;
// Words every question shares; they say nothing about what is being asked.
const ASKING = new Set(['need', 'get', 'use', 'work', 'help', 'better', 'good', 'video', 'thanks', 'exactly', 'actually', 'start', 'pick', 'make', 'thing', 'one', 'way']
  .map(stem));

/** The questions in one comment: sentences ending in "?" or opening like one, of at least four words. */
export function questionsIn(text) {
  return String(text || '').replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => tokenize(s).length >= 4 && (s.endsWith('?') || (QUESTION_START.test(s) && !/[.!]$/.test(s))));
}

// Subject words only: "100th" or "10" is shared by unrelated questions about the same video.
const keyOf = (q) => new Set(tokenize(q).filter((t) => isContentToken(t) && !/\d/.test(t)).map(stem).filter((s) => !ASKING.has(s)));
const overlap = (a, b) => {
  let shared = 0;
  for (const x of a) if (b.has(x)) shared++;
  return { shared, jaccard: shared / (a.size + b.size - shared || 1) };
};

/**
 * Groups viewers' questions that ask the same thing ("Is USB enough for the dynamic mic?" and "Do I need an
 * interface for the dynamic mic or is USB enough?"): two questions join when they share at least two subject
 * words, or half of them. Groups are ranked by how many people asked, then by likes. Comment authors are never
 * read or kept.
 */
export function groupQuestions(comments, { limit = 12 } = {}) {
  const groups = [];
  for (const c of comments) {
    // A comment usually asks one thing, even over two sentences: "What about a mic arm? Does it help?"
    const asked = questionsIn(c.text);
    for (const q of asked.length ? [asked.join(' ')] : []) {
      const key = keyOf(q);
      if (key.size < 1) continue;
      let best = null;
      for (const g of groups) {
        const o = overlap(key, g.key);
        if ((o.shared >= 2 || o.jaccard >= 0.5) && (!best || o.jaccard > best.o.jaccard)) best = { g, o };
      }
      const likes = Number(c.likeCount) || 0;
      if (best) {
        best.g.asked++;
        best.g.likes += likes;
        best.g.examples.push(q);
        for (const k of key) best.g.key.add(k);
        if (likes > best.g.topLikes) { best.g.question = q; best.g.topLikes = likes; }
      } else {
        groups.push({ question: q, asked: 1, likes, topLikes: likes, key: new Set(key), examples: [q] });
      }
    }
  }
  return groups.sort((a, b) => b.asked - a.asked || b.likes - a.likes).slice(0, limit)
    .map(({ question, asked, likes, examples }) => ({ question, asked, likes, examples: examples.slice(0, 3) }));
}
