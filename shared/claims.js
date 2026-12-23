// Promise checker: compares what a title or thumbnail promises with what the transcript supports.
// Deterministic and explainable on purpose: every flag says what was matched, why, and which segments back it.
//
// Severity: "error" = the transcript contradicts or never supports the promise (export needs acknowledgement),
//           "warning" = a strong claim the checker cannot verify, "info" = useful context, never blocking.

import { tokenize, stem, parseNumber, formatNumberLike, isContentToken, looksPlural, ORDINALS, STOPWORDS } from './text.js';
import { transcriptDuration, formatTimestamp } from './transcript.js';

const NUM = '(\\d+(?:\\.\\d+)?|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:-(?:one|two|three|four|five|six|seven|eight|nine))?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|hundred|dozen)';
const PRICE_IN_TITLE = /(under|below|less than|for|at|only|just)?\s*\$\s?(\d+(?:\.\d+)?)(k)?\b/gi;
const PRICE_IN_TEXT = new RegExp(`\\$\\s?(\\d+(?:\\.\\d+)?)|\\b${NUM}\\s+(?:dollars?|bucks)\\b`, 'gi');
const DURATION = new RegExp(`\\bin\\s+(?:just\\s+|only\\s+|under\\s+|less than\\s+)?${NUM}\\s+(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?)\\b`, 'gi');
const EXPERIENCE = /\bi\s+(tested|tried|spent|built|bought|compared|reviewed|used|made|ranked)\b/gi;
// The stemmer is regular; these verbs are not. Each list holds the stems a transcript would produce.
const EXPERIENCE_ROOTS = {
  tested: ['test'], tried: ['try', 'tri'], spent: ['spent', 'spend'], built: ['built', 'build'],
  bought: ['bought', 'buy'], compared: ['compar', 'comparison'], reviewed: ['review'],
  used: ['used', 'use', 'using'], made: ['made', 'make'], ranked: ['rank']
};
const UNIT_SECONDS ={ second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };

export const ABSOLUTE_WORDS = ['best', 'ultimate', 'perfect', 'every', 'never', 'always', 'guaranteed', 'guarantee',
  'instantly', 'nobody', 'everyone', 'everything', 'secret', 'proven', 'fastest', 'cheapest', 'easiest', 'worst',
  'only way', 'number one', '#1'];

// Words that describe the packaging rather than the content; not counted against transcript coverage.
const PACKAGING_WORDS = new Set(['video', 'watch', 'youtube', 'tutorial', 'guide', 'tip', 'trick', 'hack', 'review',
  'beginner', 'easy', 'simple', 'quick', 'step', 'way', 'better', 'make', 'need', 'know', 'start', 'fix', 'stop',
  'today', 'new', 'real', 'really', 'honest', 'truth', 'test', 'tested', 'tried', 'compar', 'setup', 'sound',
  'second', 'minute', 'hour', 'day', 'week', 'month', 'year', 'dollar', 'price',
  ...ABSOLUTE_WORDS.flatMap((w) => w.split(' '))].map(stem));

/** Index a transcript once; reuse it for every title and thumbnail check. */
export function indexTranscript(segments) {
  const docs = segments.map((s) => {
    const tokens = tokenize(s.text);
    // Counting view: money removed, so "$39 dynamic mic" is not read as "39 mics".
    const countTokens = tokenize(s.text.replace(PRICE_IN_TEXT, ' priced '));
    return { segment: s, tokens, stems: tokens.map(stem), countTokens, countStems: countTokens.map(stem) };
  });
  const df = new Map();
  for (const d of docs) for (const st of new Set(d.stems)) df.set(st, (df.get(st) || 0) + 1);
  return { segments, docs, df, duration: transcriptDuration(segments) };
}

function segmentsWith(index, stemValue) {
  return index.docs.filter((d) => d.stems.includes(stemValue)).map((d) => d.segment.id);
}

/** Numbers the transcript attaches to a noun: "three microphones", "the second mic", "mic number two". */
export function quantitiesFor(index, nounStem) {
  const found = [];
  for (const d of index.docs) {
    d.countStems.forEach((st, i) => {
      if (st !== nounStem) return;
      for (let back = 1; back <= 3 && i - back >= 0; back++) {
        const tok = d.countTokens[i - back];
        const n = parseNumber(tok);
        if (n !== null) { found.push({ n, kind: 'count', segmentId: d.segment.id }); break; }
        if (tok in ORDINALS) { found.push({ n: ORDINALS[tok], kind: 'ordinal', segmentId: d.segment.id }); break; }
        if (STOPWORDS.has(tok) && tok !== 'the') break;
      }
      if (d.countTokens[i + 1] === 'number' && parseNumber(d.countTokens[i + 2]) !== null) {
        found.push({ n: parseNumber(d.countTokens[i + 2]), kind: 'ordinal', segmentId: d.segment.id });
      }
    });
  }
  return found;
}

function pricesIn(index) {
  const out = [];
  for (const d of index.docs) {
    for (const m of d.segment.text.matchAll(PRICE_IN_TEXT)) {
      const value = m[1] != null ? Number(m[1]) : parseNumber(m[2]);
      if (value != null) out.push({ value, segmentId: d.segment.id });
    }
  }
  return out;
}

function flag(severity, code, field, match, message, extra = {}) {
  return { severity, code, field, match, message, evidence: [], ...extra };
}

function checkPrices(text, field, index, flags) {
  const transcriptPrices = pricesIn(index);
  for (const m of text.matchAll(PRICE_IN_TITLE)) {
    const qualifier = (m[1] || '').toLowerCase();
    const amount = Number(m[2]) * (m[3] ? 1000 : 1);
    const isCeiling = ['under', 'below', 'less than'].includes(qualifier);
    const supporting = transcriptPrices.filter((p) => (isCeiling ? p.value <= amount : Math.abs(p.value - amount) < 0.5));
    if (supporting.length) continue;
    const evidence = [...new Set(transcriptPrices.map((p) => p.segmentId))];
    if (transcriptPrices.length) {
      const listed = [...new Set(transcriptPrices.map((p) => `$${p.value}`))].slice(0, 4).join(', ');
      flags.push(flag('error', 'price-mismatch', field, m[0].trim(),
        `"${m[0].trim()}" doesn't match the prices in the video (${listed}).`, { evidence }));
    } else {
      flags.push(flag('warning', 'price-unverified', field, m[0].trim(),
        `The transcript never mentions a price, so "${m[0].trim()}" can't be checked.`));
    }
  }
  return text.replace(PRICE_IN_TITLE, ' ');
}

function checkDurations(text, field, index, flags) {
  for (const m of text.matchAll(DURATION)) {
    const n = parseNumber(m[1]);
    const unit = stem(m[2]);
    const claimedSeconds = n * (UNIT_SECONDS[unit] || 0);
    const said = index.docs.filter((d) => d.tokens.some((t, i) => parseNumber(t) === n && d.stems.slice(i + 1, i + 3).includes(unit)));
    if (said.length) continue;
    if (unit === 'minute' && index.duration != null && index.duration <= claimedSeconds) continue; // the video itself fits
    const length = index.duration != null ? ` The video runs about ${formatTimestamp(index.duration)}.` : '';
    flags.push(flag('warning', 'duration-unverified', field, m[0].trim(),
      `The transcript doesn't say anything takes ${m[1]} ${m[2]}.${length}`));
  }
  return text.replace(DURATION, ' ');
}

// `text` has prices and durations blanked out; `fullText` is the copy as written, used for the rewrite.
function checkQuantities(text, field, index, flags, fullText = text) {
  const tokens = tokenize(text);
  // Keep original casing so the rewrite reads naturally.
  const original = String(text).match(/[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*/g) || [];
  tokens.forEach((tok, i) => {
    const n = parseNumber(tok);
    if (n === null || (n >= 1900 && n <= 2100)) return;
    const window = [];
    for (let j = i + 1; j <= i + 3 && j < tokens.length; j++) {
      if (STOPWORDS.has(tokens[j]) || parseNumber(tokens[j]) !== null) break;
      window.push(tokens[j]);
    }
    if (!window.length) return;
    const noun = window.find(looksPlural) || window[0];
    const nounStem = stem(noun);
    const phrase = original.slice(i, i + 1 + window.indexOf(noun) + 1).join(' ');
    const quantities = quantitiesFor(index, nounStem);
    const mentions = segmentsWith(index, nounStem);

    if (quantities.some((q) => q.n === n && q.kind === 'count')) return;
    if (!mentions.length) {
      flags.push(flag('error', 'quantity-unsupported', field, phrase,
        `The video never mentions "${noun}", so "${phrase}" isn't backed by anything you say.`));
      return;
    }
    if (!quantities.length) {
      flags.push(flag('warning', 'quantity-unverified', field, phrase,
        `The video mentions ${noun} but never says how many. Check that "${phrase}" is accurate.`, { evidence: mentions.slice(0, 4) }));
      return;
    }
    const supported = Math.max(...quantities.map((q) => q.n));
    if (n <= supported) return; // understating is not a broken promise
    const replacement = formatNumberLike(supported, original[i] || tok);
    const rewrite = replaceToken(fullText, original[i], replacement);
    flags.push(flag('error', 'quantity-overstated', field, phrase,
      `"${phrase}" promises ${n}, but the video covers ${supported}.`,
      { evidence: [...new Set(quantities.map((q) => q.segmentId))].slice(0, 4), suggestion: { text: rewrite, label: `Use ${replacement}`, from: original[i], to: replacement } }));
  });
}

function replaceToken(text, token, replacement) {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`), `$1${replacement}`);
}

function checkExperience(text, field, index, flags) {
  for (const m of text.matchAll(EXPERIENCE)) {
    const roots = EXPERIENCE_ROOTS[m[1].toLowerCase()] || [stem(m[1])];
    const hits = index.docs.filter((d) => d.stems.some((s) => roots.some((r) => s === r || (r.length >= 5 && s.startsWith(r)))));
    if (!hits.length) {
      flags.push(flag('warning', 'experience-unverified', field, m[0],
        `"${m[0]}" is a first-person claim, but the video never talks about having ${m[1].toLowerCase()} anything.`));
    }
  }
}

function checkAbsolutes(text, field, index, flags) {
  const lower = ` ${String(text).toLowerCase()} `;
  for (const word of ABSOLUTE_WORDS) {
    const pattern = new RegExp(`[^a-z0-9#]${word.replace('#', '\\#')}[^a-z0-9]`);
    if (!pattern.test(lower)) continue;
    const parts = word.split(' ').map(stem);
    const hits = index.docs.filter((d) => parts.every((p) => d.stems.includes(p))).map((d) => d.segment.id);
    if (hits.length) {
      flags.push(flag('info', 'absolute-in-transcript', field, word,
        `You say "${word}" in the video too. Check it's about the same thing.`, { evidence: hits.slice(0, 3) }));
    } else {
      flags.push(flag('warning', 'absolute-claim', field, word,
        `"${word}" is a strong claim the video never makes. A specific, checkable claim usually earns more trust.`));
    }
  }
}

/** Rank transcript segments by how much of the text they cover (IDF-weighted term overlap). */
export function rankEvidence(text, index, limit = 3) {
  const terms = [...new Set(tokenize(text).filter(isContentToken).map(stem))];
  const n = index.docs.length || 1;
  return index.docs
    .map((d) => {
      const matched = terms.filter((t) => d.stems.includes(t));
      const score = matched.reduce((sum, t) => sum + Math.log(1 + n / (index.df.get(t) || 1)), 0);
      return { segmentId: d.segment.id, score: Number(score.toFixed(3)), terms: matched };
    })
    .filter((e) => e.score > 0)
    .sort((a, b) => b.score - a.score || a.segmentId.localeCompare(b.segmentId, undefined, { numeric: true }))
    .slice(0, limit);
}

export function coverage(text, index) {
  const terms = [...new Set(tokenize(text).filter(isContentToken).map(stem))].filter((t) => !PACKAGING_WORDS.has(t));
  const found = terms.filter((t) => index.df.has(t));
  const missing = terms.filter((t) => !index.df.has(t));
  return { found, missing, ratio: terms.length ? found.length / terms.length : 1 };
}

/** Check one piece of packaging copy (a title or thumbnail text) against the transcript. */
export function checkCopy(text, index, field = 'title') {
  const flags = [];
  if (!String(text || '').trim() || !index.docs.length) return { flags, evidence: [], coverage: { found: [], missing: [], ratio: 1 } };
  let rest = checkPrices(text, field, index, flags);
  rest = checkDurations(rest, field, index, flags);
  checkQuantities(rest, field, index, flags, text);
  checkExperience(text, field, index, flags);
  checkAbsolutes(text, field, index, flags);
  const cov = coverage(text, index);
  if (cov.missing.length && cov.ratio < 0.5) {
    flags.push(flag('warning', 'off-transcript', field, cov.missing.join(', '),
      `Most key words here (${cov.missing.join(', ')}) never come up in the video.`));
  } else if (cov.missing.length) {
    flags.push(flag('info', 'off-transcript', field, cov.missing.join(', '),
      `Not mentioned in the video: ${cov.missing.join(', ')}.`));
  }
  return { flags, evidence: rankEvidence(text, index), coverage: cov };
}
