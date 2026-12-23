// Small, dependency-free statistics for title/thumbnail test results. Runs in the browser and on the server.
//
// YouTube Studio's own test verdict is based on watch time share, which it does not publish the maths for, so
// CreateNova records that verdict as given. When the creator also enters impressions and clicks per option,
// these functions add an independent read on click-through rate: a Wilson interval per option and the
// probability that each option has the highest true CTR (Beta-Binomial, Monte Carlo with a fixed seed so the
// same numbers always give the same answer).

export const MIN_IMPRESSIONS = 1000; // below this per option, a CTR read is a hint at best
export const CLEAR = 0.95;
export const LEANING = 0.8;

/** Deterministic PRNG (mulberry32). Returns floats in [0, 1). */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normal(next) {
  let u = 0;
  while (u === 0) u = next();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
}

/** Gamma(shape, 1) by Marsaglia and Tsang. */
export function gamma(next, shape) {
  if (shape < 1) return gamma(next, shape + 1) * next() ** (1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal(next);
    const v = (1 + c * x) ** 3;
    if (v <= 0) continue;
    const u = next();
    if (u < 1 - 0.0331 * x ** 4) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}

export function beta(next, a, b) {
  const x = gamma(next, a);
  return x / (x + gamma(next, b));
}

/** Wilson score interval for a proportion. */
export function wilson(successes, trials, z = 1.96) {
  if (!trials) return { p: null, low: null, high: null };
  const p = successes / trials;
  const z2 = z * z;
  const denom = 1 + z2 / trials;
  const centre = (p + z2 / (2 * trials)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denom;
  return { p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/**
 * Probability that each arm has the highest true rate, with a uniform Beta(1, 1) prior.
 * arms: [{ clicks, impressions }]
 */
export function probabilityBest(arms, { draws = 20000, seed = 7 } = {}) {
  const next = rng(seed);
  const wins = arms.map(() => 0);
  for (let i = 0; i < draws; i++) {
    let best = -1;
    let bestValue = -1;
    arms.forEach((a, k) => {
      const v = beta(next, 1 + a.clicks, 1 + a.impressions - a.clicks);
      if (v > bestValue) { bestValue = v; best = k; }
    });
    wins[best]++;
  }
  return wins.map((w) => w / draws);
}

/**
 * CTR read for a finished test. Returns null unless every arm has impressions and clicks.
 * verdict: 'clear' (P(best) >= 95%), 'leaning' (>= 80%) or 'none'.
 */
export function ctrRead(arms) {
  if (arms.length < 2 || arms.some((a) => !Number.isInteger(a.impressions) || !Number.isInteger(a.clicks) || a.impressions <= 0)) return null;
  const pBest = probabilityBest(arms);
  const rows = arms.map((a, i) => ({ option: a.option, ctr: a.clicks / a.impressions, ...wilson(a.clicks, a.impressions), pBest: pBest[i] }));
  const leader = rows.reduce((m, r) => (r.pBest > m.pBest ? r : m));
  const verdict = leader.pBest >= CLEAR ? 'clear' : leader.pBest >= LEANING ? 'leaning' : 'none';
  return { arms: rows, leader: leader.option, verdict, lowVolume: arms.some((a) => a.impressions < MIN_IMPRESSIONS) };
}

export const pct = (x, digits = 1) => (x == null ? '–' : `${(x * 100).toFixed(digits)}%`);
