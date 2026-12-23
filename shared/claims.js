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
const TIME_UNITS = 'seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?';
const RATE = '(?:\\s+(?:a|per|each|every)\\s+(day|night|week|month))?';
// "in 10 minutes", "in just 2 hours a day"
const DURATION = new RegExp(`\\bin\\s+(?:just\\s+|only\\s+|under\\s+|less than\\s+)?${NUM}\\s+(${TIME_UNITS})\\b${RATE}`, 'gi');
// "5-minute", "30-Minute Runs", "2-DAY LOAF"
const HYPHEN_DURATION = new RegExp(`\\b${NUM}-(second|sec|minute|min|hour|hr|day|week|month|year)\\b${RATE}`, 'gi');
// What the transcript says something takes: "it takes about two days", "it took me thirty-eight minutes", "in eight weeks".
// Bounds ("in under five minutes") are left out: they do not contradict a shorter claim.
const STATED_DURATION = new RegExp(`\\b(?:takes?|took(?:\\s+me)?|in)\\s+(?:about\\s+|around\\s+|roughly\\s+|almost\\s+|nearly\\s+|over\\s+)?${NUM}\\s+(${TIME_UNITS})\\b`, 'gi');
const EXPERIENCE = /\bi\s+(tested|tried|spent|built|bought|compared|reviewed|used|made|ranked)\b/gi;
// A first-hand claim needs a first-hand statement: "I tested", "we've built", not "built into VS Code".
const FIRST_PERSON = new Set(['i', "i've", "i'd", "i'm", 'we', "we've", "we'd", "we're", 'me', 'my', 'myself']);
const NEGATORS = new Set(['not', 'no', 'never', "isn't", "aren't", "wasn't", "weren't", "don't", "doesn't", "didn't", "won't", "can't", 'hardly']);
// Units a number measures rather than counts. Short forms map to the word a transcript would use.
const TIME_UNIT_STEMS = new Set(['second', 'minute', 'hour', 'day', 'week', 'month', 'year']);
const MEASURE_UNITS = { c: 'celsius', f: 'fahrenheit', degree: 'degree', g: 'gram', gram: 'gram', kg: 'kilogram', kilogram: 'kilogram',
  lb: 'pound', lbs: 'pound', pound: 'pound', ml: 'milliliter', milliliter: 'milliliter', percent: 'percent', mph: 'mph', km: 'kilometer', mile: 'mile' };
// "four sets of stretch and folds": the number belongs to the thing inside the container.
const CONTAINERS = new Set(['set', 'round', 'kind', 'type', 'pair', 'batch', 'piece', 'layer', 'coat', 'step']);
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
  'step-by-step', 'checklist', 'upgrade', 'vs', 'versus',
  'second', 'minute', 'hour', 'day', 'week', 'month', 'year', 'dollar', 'price',
  // Evaluative words judge the subject; they are not a subject the video has to mention.
  'win', 'winner', 'beat', 'faster', 'slower', 'cheaper', 'easier', 'harder', 'worth', 'worse', 'bad', 'good', 'great',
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
        if (tok === 'of' && CONTAINERS.has(d.countStems[i - back - 1])) {
          const inner = parseNumber(d.countTokens[i - back - 2]);
          if (inner !== null) found.push({ n: inner, kind: 'count', segmentId: d.segment.id });
          break;
        }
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

/** The six kinds of overpromise the checker looks for; the eval labels and the pilot report use these names. */
export const FAMILIES = ['price', 'duration', 'quantity', 'experience', 'absolute', 'offTopic'];

const FAMILY_BY_CODE = {
  'price-mismatch': 'price', 'price-unverified': 'price',
  'duration-unverified': 'duration', 'duration-mismatch': 'duration',
  'quantity-unsupported': 'quantity', 'quantity-unverified': 'quantity', 'quantity-overstated': 'quantity',
  'experience-unverified': 'experience',
  'absolute-claim': 'absolute', 'absolute-contradicted': 'absolute',
  'off-transcript': 'offTopic'
};

/** The rule family a flag counts toward, or null. Info-level notes never count as a detection. */
export function familyOf(flag) {
  if (flag.severity !== 'warning' && flag.severity !== 'error') return null;
  return FAMILY_BY_CODE[flag.code] || null;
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

/** Durations the transcript states as a point estimate, with the segment that says them. */
function statedDurations(index) {
  const out = [];
  for (const d of index.docs) {
    for (const m of d.segment.text.matchAll(STATED_DURATION)) {
      const n = parseNumber(m[1]);
      const unit = stem(m[2]);
      if (n !== null && UNIT_SECONDS[unit]) out.push({ seconds: n * UNIT_SECONDS[unit], said: m[0].trim(), doc: d });
    }
  }
  return out;
}

function topicStems(text) {
  return new Set(tokenize(text).filter(isContentToken).map(stem).filter((s) => !PACKAGING_WORDS.has(s)));
}

function checkDurations(text, field, index, flags) {
  const claims = [...text.matchAll(DURATION), ...text.matchAll(HYPHEN_DURATION)];
  const subject = topicStems(text);
  for (const m of claims) {
    const n = parseNumber(m[1]);
    const unit = stem(m[2]);
    const rate = m[3] ? stem(m[3]) : null;
    const claimed = `${m[1]} ${m[2]}${rate ? ` a ${m[3]}` : ''}`;
    const claimedSeconds = n * (UNIT_SECONDS[unit] || 0);
    // Said in the video: the number followed by the unit (and, for a rate, by "a day" / "per week").
    const said = index.docs.filter((d) => d.tokens.some((t, i) => {
      if (parseNumber(t) !== n) return false;
      const unitAt = d.stems.slice(i + 1, i + 3).indexOf(unit);
      if (unitAt < 0) return false;
      if (!rate) return true;
      const after = d.tokens.slice(i + 2 + unitAt, i + 5 + unitAt);
      return after.some((a, k) => ['a', 'per', 'each', 'every'].includes(a) && stem(after[k + 1] || '') === rate);
    }));
    if (said.length) continue;
    if (!rate) {
      // A longer time the video states for the same subject means the copy overpromises.
      const longer = statedDurations(index).filter((s) => s.seconds > claimedSeconds && s.doc.stems.some((st) => subject.has(st)));
      if (longer.length) {
        flags.push(flag('error', 'duration-mismatch', field, m[0].trim(),
          `"${m[0].trim()}" promises less time than the video says it takes ("${longer[0].said}").`,
          { evidence: [...new Set(longer.map((s) => s.doc.segment.id))].slice(0, 3) }));
        continue;
      }
      if (unit === 'minute' && index.duration != null && index.duration <= claimedSeconds) continue; // the video itself fits
    }
    const length = index.duration != null && !rate ? ` The video runs about ${formatTimestamp(index.duration)}.` : '';
    flags.push(flag('warning', 'duration-unverified', field, m[0].trim(),
      `The transcript doesn't say anything takes ${claimed}.${length}`));
  }
  return text.replace(DURATION, ' ').replace(HYPHEN_DURATION, ' ');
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
    for (let j = i + 1; j <= i + 4 && j < tokens.length; j++) {
      if (STOPWORDS.has(tokens[j]) || parseNumber(tokens[j]) !== null) break;
      window.push(tokens[j]);
    }
    if (!window.length) return;
    // "5 MIN PIVOTS" measures minutes; "250 C" measures degrees. Otherwise the counted thing is the first plural.
    const unit = TIME_UNIT_STEMS.has(stem(window[0])) ? stem(window[0]) : MEASURE_UNITS[stem(window[0])];
    const noun = unit ? window[0] : window.find(looksPlural) || window[0];
    // "One Bedroom", "One Mic Setting": a singular "one" names a thing rather than promising a count.
    if (n === 1 && !looksPlural(noun)) return;
    const nounStem = unit || stem(noun);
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
    const isRoot = (s) => roots.some((r) => s === r || (r.length >= 5 && s.startsWith(r)));
    const firstHand = (d, i) => d.tokens.slice(Math.max(0, i - 3), i).some((t) => FIRST_PERSON.has(t));
    const mentions = index.docs.filter((d) => d.stems.some(isRoot));
    const hits = mentions.filter((d) => d.stems.some((s, i) => isRoot(s) && firstHand(d, i)));
    if (!hits.length) {
      const why = mentions.length
        ? `the video only says "${m[1].toLowerCase()}" about something else, never that you did it.`
        : `the video never talks about having ${m[1].toLowerCase()} anything.`;
      flags.push(flag('warning', 'experience-unverified', field, m[0],
        `"${m[0]}" is a first-person claim, but ${why}`, { evidence: mentions.slice(0, 2).map((d) => d.segment.id) }));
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
    const single = parts.length === 1 ? parts[0] : null;
    if (single && hits.length) {
      const uses = index.docs.flatMap((d) => d.stems.map((s, i) => (s === single ? { d, i } : null)).filter(Boolean));
      // "It's not perfect" is the opposite of "Perfect".
      if (uses.every(({ d, i }) => d.tokens.slice(Math.max(0, i - 2), i).some((t) => NEGATORS.has(t)))) {
        const said = `${uses[0].d.tokens.slice(Math.max(0, uses[0].i - 2), uses[0].i + 1).join(' ')}`;
        flags.push(flag('warning', 'absolute-contradicted', field, word,
          `The copy says "${word}", but the video says "${said}".`, { evidence: hits.slice(0, 3) }));
        continue;
      }
      // "every day" in the video does not back "Every Analyst": a quantifier is only supported over the same thing.
      if (word === 'every') {
        const scope = scopeAfter(tokenize(text), 'every');
        if (scope && !uses.some(({ d, i }) => d.stems.slice(i + 1, i + 4).includes(scope))) {
          const said = uses[0].d.tokens.slice(uses[0].i, uses[0].i + 3).join(' ');
          flags.push(flag('warning', 'absolute-claim', field, word,
            `The video says "${said}", which is not a claim about every ${scope}.`, { evidence: hits.slice(0, 3) }));
          continue;
        }
      }
    }
    if (hits.length) {
      flags.push(flag('info', 'absolute-in-transcript', field, word,
        `You say "${word}" in the video too. Check it's about the same thing.`, { evidence: hits.slice(0, 3) }));
    } else {
      flags.push(flag('warning', 'absolute-claim', field, word,
        `"${word}" is a strong claim the video never makes. A specific, checkable claim usually earns more trust.`));
    }
  }
}

/** The first content word after `word`: what "every" quantifies over. */
function scopeAfter(tokens, word) {
  const at = tokens.indexOf(word);
  if (at < 0) return null;
  const next = tokens.slice(at + 1).find(isContentToken);
  return next ? stem(next) : null;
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
