// Title patterns: deterministic, explainable facts about how a title is built ("starts with a number",
// "asks a question"). They describe structure only. They are shown as "detected", kept apart from the
// creator's own observations, and never presented as a reason a video performed well.

import { tokenize, stem, parseNumber, contentStems, jaccard } from './text.js';

export const PATTERNS = [
  { key: 'number', many: 'use a number', label: 'Uses a number', test: (t, toks) => toks.some((x) => parseNumber(x) !== null && !(Number(x) >= 1900 && Number(x) <= 2100)) },
  { key: 'question', many: 'ask a question', label: 'Asks a question', test: (t) => /\?\s*$/.test(t) || /^(how|why|what|which|is|are|can|should|do|does)\b/i.test(t) },
  { key: 'firstPerson', many: 'speak in the first person', label: 'First person', test: (t) => /\b(i|i['’]m|i['’]ve|my|we|we['’]re|our)\b/i.test(t) },
  { key: 'howTo', many: 'are how-tos', label: 'How-to', test: (t) => /^\s*how (to|i|you)\b/i.test(t) },
  { key: 'negative', many: 'warn or correct', label: 'Warns or corrects', test: (t) => /\b(stop|never|mistakes?|wrong|avoid|don['’]t|worst|fail(s|ed)?)\b/i.test(t) },
  { key: 'comparison', many: 'compare things', label: 'Compares', test: (t) => /\b(vs\.?|versus|compared|which (one|is))\b/i.test(t) },
  { key: 'price', many: 'name a price', label: 'Names a price', test: (t) => /\$\s?\d/.test(t) || /\b(free|cheap|budget)\b/i.test(t) },
  { key: 'timeframe', many: 'name a time', label: 'Names a time', test: (t) => /\b\d+[- ](second|minute|min|hour|day|week|month|year)s?\b/i.test(t) || /\bin (\w+ )?(seconds?|minutes?|hours?|days?|weeks?)\b/i.test(t) },
  { key: 'brackets', many: 'use brackets', label: 'Brackets or parentheses', test: (t) => /[([].+[)\]]/.test(t) },
  { key: 'caps', many: 'put a word in capitals', label: 'Word in capitals', test: (t) => (t.match(/\b[A-Z]{3,}\b/g) || []).some((w) => !/^(USB|XLR|DIY|USA|PDF|API|AI|CPU|GPU|SQL|HTML|CSS|LED|RGB|PC)$/.test(w)) }
];

/** The patterns one title uses, plus its length. */
export function analyzeTitle(title) {
  const text = String(title || '').trim();
  const toks = tokenize(text);
  return {
    length: text.length,
    words: toks.length,
    patterns: PATTERNS.filter((p) => p.test(text, toks)).map((p) => p.key)
  };
}

export const PATTERN_LABEL = Object.fromEntries(PATTERNS.map((p) => [p.key, p.label]));

/** How often each pattern appears across a set of titles, most common first. */
export function summarizePatterns(titles) {
  const analyses = titles.filter(Boolean).map(analyzeTitle);
  const n = analyses.length;
  if (!n) return { count: 0, medianLength: null, patterns: [] };
  const lengths = analyses.map((a) => a.length).sort((a, b) => a - b);
  const patterns = PATTERNS.map((p) => {
    const count = analyses.filter((a) => a.patterns.includes(p.key)).length;
    return { key: p.key, label: p.label, many: p.many, count, share: count / n };
  }).filter((p) => p.count > 0).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return { count: n, medianLength: lengths[Math.floor((n - 1) / 2)], patterns };
}

export const ORIGINALITY_THRESHOLD = 0.75;
export const COPIED_RUN = 5;

/** Jaccard overlap of the two titles' content words (1 = the same words). */
export function titleSimilarity(a, b) {
  const A = contentStems(a);
  const B = contentStems(b);
  if (A.length < 2 || B.length < 2) return String(a).trim().toLowerCase() === String(b).trim().toLowerCase() ? 1 : 0;
  return jaccard(A, B);
}

/** Longest run of consecutive words two titles share, compared by stem ("budget mics in a bad room" = 6). */
export function longestSharedRun(a, b) {
  const A = tokenize(a).map(stem);
  const B = tokenize(b).map(stem);
  let best = 0;
  const prev = new Array(B.length + 1).fill(0);
  for (let i = 1; i <= A.length; i++) {
    let diag = 0;
    for (let j = 1; j <= B.length; j++) {
      const up = prev[j];
      prev[j] = A[i - 1] === B[j - 1] ? diag + 1 : 0;
      if (prev[j] > best) best = prev[j];
      diag = up;
    }
  }
  return best;
}

/**
 * Originality guard: a title is too close to a reference when it shares most of its words, or copies a
 * phrase of five or more words. Sharing the topic and the structure ("I Tested N …") is allowed: that is
 * what a reference is for.
 */
export function tooCloseToReference(title, referenceTitle) {
  return titleSimilarity(title, referenceTitle) >= ORIGINALITY_THRESHOLD || longestSharedRun(title, referenceTitle) >= COPIED_RUN;
}
