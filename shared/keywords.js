// Groups autocomplete phrasings by what the viewer seems to want. These are phrasing ideas only:
// autocomplete says nothing about how many people search, so no volume is ever implied.

import { tokenize, stem, isContentToken } from './text.js';

const INTENTS = [
  { key: 'compare', label: 'Comparisons', test: (p) => /\b(vs\.?|versus|or|compared?|alternatives?|difference)\b/.test(p) },
  { key: 'buy', label: 'Choosing and buying', test: (p) => /\b(best|top|cheap|budget|under|price|worth|review|reviews|buy|deal)\b/.test(p) },
  { key: 'learn', label: 'Learning how', test: (p) => /\b(how to|tutorial|beginners?|guide|course|explained|tips|step by step|basics|learn)\b/.test(p) },
  { key: 'fix', label: 'Fixing a problem', test: (p) => /\b(not working|fix|problem|issue|error|wrong|mistakes?|why (is|does|won['’]t|isn['’]t))\b/.test(p) },
  { key: 'question', label: 'Other questions', test: (p) => /^(what|why|which|is|are|can|should|do|does|when|where|who)\b/.test(p) || p.endsWith('?') }
];

/**
 * @param {string} seed the topic that was searched
 * @param {string[]} phrases suggestions for it
 * @returns {Array<{key: string, label: string, phrases: string[]}>} non-empty groups, in a fixed order
 */
export function clusterPhrases(seed, phrases) {
  const seen = new Set();
  const clean = phrases.map((p) => String(p).toLowerCase().replace(/\s+/g, ' ').trim()).filter((p) => p && !seen.has(p) && seen.add(p));
  const groups = new Map(INTENTS.map((i) => [i.key, { key: i.key, label: i.label, phrases: [] }]));
  const rest = [];
  // Intent comes from what a phrase adds: "budget" in the topic "budget microphone" is not a buying signal.
  const seedWords = new Set(tokenize(seed));
  const added = (p) => p.split(' ').filter((w) => !seedWords.has(w)).join(' ');
  for (const p of clean) {
    const intent = INTENTS.find((i) => i.test(added(p)));
    if (intent) groups.get(intent.key).phrases.push(p);
    else rest.push(p);
  }
  // What's left is grouped by the first word it adds to the topic ("budget microphone *for podcasting*").
  const seedStems = new Set(tokenize(seed).map(stem));
  const byModifier = new Map();
  for (const p of rest) {
    const mod = tokenize(p).filter(isContentToken).map(stem).find((s) => !seedStems.has(s)) || '';
    byModifier.set(mod, [...(byModifier.get(mod) || []), p]);
  }
  const out = [...groups.values()].filter((g) => g.phrases.length);
  const other = [];
  for (const [mod, list] of [...byModifier.entries()].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    if (mod && list.length >= 2) out.push({ key: `mod:${mod}`, label: `…${mod}`, phrases: list });
    else other.push(...list);
  }
  if (other.length) out.push({ key: 'other', label: 'Other phrasings', phrases: other });
  return out;
}
