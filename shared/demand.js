// A competition read for a search phrase, from the top results YouTube returns for it. It describes the results
// (how old, how many views a day, how big the channels are), never a search volume: the Data API doesn't give one,
// and a made-up number would look more certain than anything here is.

const DAY_MS = 24 * 60 * 60 * 1000;
export const SMALL_CHANNEL = 10_000;  // subscribers: under this, a channel counts as small
export const LARGE_CHANNEL = 100_000; // and from this up, as large
export const MIN_RESULTS = 5;         // fewer results with numbers than this is too thin to read
const RECENT_DAYS = 365;

export const VERDICTS = {
  opening: { label: 'Opening', summary: 'Small channels get views here. A good video has room.' },
  crowded: { label: 'Crowded', summary: 'Big channels hold these results, and no small channel keeps up.' },
  mixed: { label: 'Mixed', summary: 'Some room, but bigger channels lead. A sharp angle matters here.' },
  thin: { label: 'Too few results', summary: 'Not enough results with numbers to read. Try a broader phrase.' }
};

/** Trims, collapses spaces and caps a phrase; null when nothing is left. */
export function normalizePhrase(value) {
  if (typeof value !== 'string') return null;
  const q = value.replace(/\s+/g, ' ').trim().slice(0, 100);
  return q.length >= 2 ? q : null;
}

export function sizeOf(subscribers) {
  if (subscribers == null || !Number.isFinite(subscribers)) return 'unknown';
  if (subscribers < SMALL_CHANNEL) return 'small';
  return subscribers < LARGE_CHANNEL ? 'mid' : 'large';
}

function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

const compact = (n) => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(Math.round(n)));
const ageText = (days) => (days < 60 ? `${Math.round(days)} days` : days < 730 ? `${Math.round(days / 30.4)} months` : `${+(days / 365).toFixed(1)} years`);

/**
 * Reads the results for one phrase. Each result needs publishedAt and viewCount; channelSubscribers may be null
 * (some channels hide it). A small channel "keeps up" when its views a day reach half the median of the bigger
 * channels' results: that is the opening a new video could use.
 */
export function competitionRead(results, now = Date.now()) {
  const rows = results.map((v, i) => {
    const published = Date.parse(v.publishedAt);
    const ageDays = Number.isFinite(published) ? Math.max(1, (now - published) / DAY_MS) : null;
    const viewsPerDay = ageDays && Number.isFinite(v.viewCount) ? v.viewCount / ageDays : null;
    return { ...v, rank: i + 1, ageDays, viewsPerDay, size: sizeOf(v.channelSubscribers) };
  });
  const measured = rows.filter((r) => r.viewsPerDay != null);
  const counts = { small: 0, mid: 0, large: 0, unknown: 0 };
  for (const r of rows) counts[r.size]++;
  const bigger = measured.filter((r) => r.size === 'mid' || r.size === 'large');
  const benchmark = median(bigger.map((r) => r.viewsPerDay));
  for (const r of rows) r.keepsUp = r.size === 'small' && r.viewsPerDay != null && benchmark != null && r.viewsPerDay >= benchmark / 2;
  const smallWins = rows.filter((r) => r.keepsUp).length;
  const known = rows.length - counts.unknown;
  const recent = measured.filter((r) => r.ageDays <= RECENT_DAYS).length;
  const medianViewsPerDay = median(measured.map((r) => r.viewsPerDay));
  const medianAgeDays = median(measured.map((r) => r.ageDays));

  let verdict;
  if (measured.length < MIN_RESULTS) verdict = 'thin';
  else if (smallWins >= 2) verdict = 'opening';
  else if (smallWins === 0 && known && counts.large / known >= 0.6) verdict = 'crowded';
  else verdict = 'mixed';

  const reasons = [];
  if (verdict !== 'thin') {
    reasons.push(smallWins
      ? `${smallWins} of ${rows.length} results ${smallWins === 1 ? 'comes' : 'come'} from channels under ${compact(SMALL_CHANNEL)} subscribers and get at least half the views a day of the bigger channels' results.`
      : counts.small
        ? `${counts.small} of ${rows.length} results ${counts.small === 1 ? 'comes' : 'come'} from channels under ${compact(SMALL_CHANNEL)} subscribers, but none gets half the views a day of the bigger channels' results.`
        : `None of the ${rows.length} results comes from a channel under ${compact(SMALL_CHANNEL)} subscribers.`);
    if (known) reasons.push(`${counts.large} of ${known} ${counts.large === 1 ? 'comes' : 'come'} from channels with ${compact(LARGE_CHANNEL)} subscribers or more.`);
    reasons.push(`Median age ${ageText(medianAgeDays)}; ${recent} of ${measured.length} are from the last year${recent / measured.length >= 0.4 ? ', so new videos do rank' : ''}.`);
    reasons.push(`Median ${compact(medianViewsPerDay)} views a day across the results.`);
    if (counts.unknown) reasons.push(`${counts.unknown} channel${counts.unknown > 1 ? 's hide their' : ' hides its'} subscriber count.`);
  }

  return {
    verdict, ...VERDICTS[verdict], reasons, smallWins, counts, recent,
    medianViewsPerDay, medianAgeDays, benchmarkViewsPerDay: benchmark, results: rows
  };
}
