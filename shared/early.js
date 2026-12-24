// Early performance: how a new upload's views are building against the creator's own earlier uploads at the same
// age. Only real samples are used: views are read between two samples (or between publishing, at zero, and the
// first one), never projected past the last sample, and not across a gap longer than MAX_GAP_HOURS.

const HOUR_MS = 60 * 60 * 1000;
export const WINDOW_HOURS = 48;   // the comparison stops here: the first two days are what this is about
export const TRACK_HOURS = 72;    // public samples are taken this long after publishing
export const MIN_BASELINE = 3;    // earlier uploads needed at the same age before "your usual" means anything
export const AHEAD = 1.25;
export const BEHIND = 0.8;
export const MAX_GAP_HOURS = 30;  // two samples further apart than this say too little about the hours between

export const VERDICTS = {
  ahead: { label: 'Ahead of your usual', summary: 'More views than your recent uploads had at the same age.' },
  usual: { label: 'About your usual', summary: 'In line with how your recent uploads started.' },
  behind: { label: 'Behind your usual', summary: 'Fewer views than your recent uploads had at the same age. Early numbers move a lot.' },
  learning: { label: 'Building your usual', summary: 'Not enough earlier uploads with early numbers to compare against yet.' },
  waiting: { label: 'Waiting for numbers', summary: 'No view count has been read for this video yet.' },
  late: { label: 'Linked after its first days', summary: 'View counts are read from when a video is linked, so this one has no start to compare.' }
};

/** Hours between publishing and a time. */
export const ageHours = (publishedAt, at) => (Date.parse(at) - Date.parse(publishedAt)) / HOUR_MS;

/**
 * Views at `hours` after publishing, from samples [{ at, views }]. Publishing counts as zero views. Linear between
 * the samples either side; null when no sample is at or past that age (no projection), or when the samples
 * either side are too far apart to say.
 */
export function viewsAt(samples, publishedAt, hours, maxGap = MAX_GAP_HOURS) {
  const pts = [[0, 0], ...samples.map((s) => [ageHours(publishedAt, s.at), s.views])]
    .filter(([h, v]) => h >= 0 && Number.isFinite(v)).sort((a, b) => a[0] - b[0]);
  if (!pts.length || pts.at(-1)[0] < hours) return null;
  for (let i = 1; i < pts.length; i++) {
    const [h0, v0] = pts[i - 1], [h1, v1] = pts[i];
    if (hours <= h1) {
      if (hours === h1) return v1;
      if (hours === h0) return v0; // the publish point (0 views at hour 0) needs no neighbour
      return h1 - h0 > maxGap ? null : v0 + ((v1 - v0) * (hours - h0)) / (h1 - h0);
    }
  }
  return pts.at(-1)[1];
}

function median(values) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/**
 * Reads one video's start against earlier uploads.
 * video: { publishedAt }, samples: [{ at, views }], others: [{ videoId, title, publishedAt, samples }].
 */
export function earlyRead({ video, samples, others = [], now = Date.now() }) {
  const sorted = [...samples].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const latest = sorted.at(-1) || null;
  const age = Math.max(0, (now - Date.parse(video.publishedAt)) / HOUR_MS);
  const empty = (verdict) => ({ verdict, ...VERDICTS[verdict], reasons: [], ageHours: age, views: latest?.views ?? null,
    curve: [], usualCurve: [], baseline: { count: 0, needed: MIN_BASELINE, videos: [] } });
  if (!latest) return empty(age > TRACK_HOURS ? 'late' : 'waiting');

  const sampledAge = ageHours(video.publishedAt, latest.at);
  const compareAt = Math.min(sampledAge, WINDOW_HOURS);
  const viewsThen = viewsAt(sorted, video.publishedAt, compareAt);
  if (viewsThen == null) return empty('late');
  const earlier = others.filter((o) => Date.parse(o.publishedAt) < Date.parse(video.publishedAt));
  const atAge = earlier.map((o) => ({ ...o, v: viewsAt(o.samples, o.publishedAt, compareAt) })).filter((o) => o.v != null);
  const usual = atAge.length >= MIN_BASELINE ? median(atAge.map((o) => o.v)) : null;
  const ratio = usual ? viewsThen / usual : null;
  const verdict = ratio == null ? 'learning' : ratio >= AHEAD ? 'ahead' : ratio <= BEHIND ? 'behind' : 'usual';

  // Views an hour over the last stretch of samples (at least an hour apart), for "how fast is it moving now".
  const recentFrom = [...sorted].reverse().find((s) => Date.parse(latest.at) - Date.parse(s.at) >= HOUR_MS * 3)
    || [...sorted].reverse().find((s) => Date.parse(latest.at) - Date.parse(s.at) >= HOUR_MS);
  const perHourNow = recentFrom ? (latest.views - recentFrom.views) / ((Date.parse(latest.at) - Date.parse(recentFrom.at)) / HOUR_MS) : null;

  const hoursText = (h) => (h < 1 ? 'its first hour' : `${Math.round(h)} hour${Math.round(h) === 1 ? '' : 's'}`);
  const reasons = [];
  reasons.push(`${Math.round(viewsThen).toLocaleString('en-US')} views at ${hoursText(compareAt)}${sampledAge > WINDOW_HOURS ? ' (the first two days)' : ''}.`);
  if (usual != null) {
    reasons.push(`Your last ${atAge.length} uploads had a median of ${Math.round(usual).toLocaleString('en-US')} at the same age, so this is ${ratio.toFixed(1)}× your usual.`);
  } else {
    reasons.push(`${atAge.length} of the ${MIN_BASELINE} earlier uploads needed have numbers at that age.`);
  }
  if (perHourNow != null && sampledAge <= TRACK_HOURS) reasons.push(`Lately about ${Math.round(perHourNow).toLocaleString('en-US')} views an hour.`);

  // The curves to draw over the first two days: this video's samples, and your usual (median) where enough
  // earlier uploads reach that hour.
  const curve = [{ h: 0, views: 0 }, ...sorted.map((s) => ({ h: ageHours(video.publishedAt, s.at), views: s.views }))].filter((p) => p.h >= 0 && p.h <= WINDOW_HOURS);
  const usualCurve = [];
  for (let h = 0; h <= WINDOW_HOURS; h += 2) {
    const vals = earlier.map((o) => viewsAt(o.samples, o.publishedAt, h)).filter((v) => v != null);
    if (vals.length >= MIN_BASELINE) usualCurve.push({ h, views: median(vals) });
  }

  return {
    verdict, ...VERDICTS[verdict], reasons, ageHours: age, sampledAgeHours: sampledAge, compareAtHours: compareAt,
    views: latest.views, viewsAtCompare: viewsThen, usualAtCompare: usual, ratio, perHourNow,
    baseline: { count: atAge.length, needed: MIN_BASELINE, videos: atAge.map((o) => ({ videoId: o.videoId, title: o.title, views: Math.round(o.v) })) },
    curve, usualCurve
  };
}
