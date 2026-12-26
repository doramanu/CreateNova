// Comparison and ranking claims: "The Best Budget Mic", "Which Mic Wins?", "Dynamic vs Condenser". A title can get every
// number right and still promise a video the creator didn't make.
//
// Three answers. The video compares (and, for a ranking, picks): nothing to say. The video says it covers one, or that
// it didn't compare: blocked, with a rewrite. Anything else: the creator is asked to look, with no rewrite, because a
// transcript that stays quiet about other options proves nothing.

import { tokenize, words, stem, parseNumber, isContentToken, looksPlural, ORDINALS, STOPWORDS } from './text.js';

const SUPERLATIVES = new Set(['best', 'worst', 'fastest', 'cheapest', 'easiest', 'quietest', 'strongest', 'greatest', 'top']);
// "The Best Way to…", "My Best Advice": the superlative is about the creator's own method, not a choice between things.
const METHOD_NOUNS = new Set(['way', 'time', 'advice', 'tip', 'method', 'practice', 'trick', 'hack', 'thing', 'part', 'day', 'life',
  'work', 'result', 'start', 'habit', 'moment', 'version', 'value', 'mistake', 'reason', 'lesson', 'step', 'guide', 'secret', 'level',
  'ratio', 'amount', 'temperature', 'order', 'place', 'spot', 'position', 'routine', 'schedule'].map(stem));
const POSSESSIVES = new Set(['my', 'your', 'our', 'their', 'his', 'her', 'personal', 'at']);
// "Ranked Night", "Solo Ranked Grind": a game mode, not a ranking. So is "I Ranked Up", and "3 Wins in a Row" is a score.
const RANKED_PLAY = new Set(['up', 'night', 'grind', 'game', 'games', 'match', 'matches', 'session', 'solo', 'duo', 'duos', 'squads', 'queue',
  'climb', 'mode', 'play', 'season', 'lobby', 'lobbies', 'run']);
// Words that end the name of the thing being ranked.
const AFTER_NOUN = new Set(['win', 'wins', 'won', 'beat', 'beats', 'ranked', 'compared', 'tested', 'reviewed', 'is', 'are', 'should',
  'ever', 'vs', 'versus', 'in', 'on', 'for', 'under', 'below', 'over']);

// The video says it covers one, or that it didn't compare.
const REFUSES = /\b(?:haven't|have not|hasn't|didn't|did not|not|never|can't|cannot|couldn't|won't)\b[^.!?]*\b(?:compar(?:e|ed|ing)|(?:tried|tested|used|reviewed|owned) (?:(?:any|the|those) )?(?:others?|another)|any others|how they (?:stack up|compare))\b/i;
const ONLY_ONE = /\bthe only\s+(?:[\w'-]+\s+){0,4}?(?:i|we)(?:'ve| have)?\s+(?:ever\s+)?(?:owned|used|tried|tested|had)\b|\b(?:only|just)\s+(?:one|this one)\b|\b(?:this|today'?s)\s+video\s+is\s+(?:about|on)\s+one\b|\b(?:i(?:'m| am)?|we(?:'re| are)?)\s+(?:\w+\s+){0,2}?(?:looking at|testing|reviewing|trying|covering)\s+(?:only\s+|just\s+)?one\b/i;
// The video sets things side by side.
const SIDE_BY_SIDE = /\b(?:(?:two|three|four|five|six) (?:things|methods|options|ways|brands|kinds|types)|(?:other|than the other) (?:two|three)|alternat(?:ing|ed)|switching (?:off|between)|i (?:did|tried|used|tested) both|both|the other (?:one|two|three)|of the (?:two|three|four|five|six)|all (?:two|three|four|five|six)|side by side|head to head|compared (?:to|with|them)|than the (?:other|first|second|third)|the second one|the third (?:one|is))\b/i;
// "I'm not going to pick": copy that names a winner says the opposite.
const DECLINES = /\b(?:not (?:going to|gonna) (?:pick|choose|crown|name)|no (?:clear |single |one )?winner|(?:can't|won't|not) (?:pick|choose|call) (?:a|one))\b/i;
// The video says which it would pick.
const PICKS = /\b(?:winner|wins|won|better for me|comes (?:in )?first|beat the (?:other|rest)|(?:i'm|i am) (?:keeping|buying)|(?:i|we)(?:'d| would)? (?:pick|choose|buy|recommend|prefer|go with|take)|my (?:pick|favou?rite|choice)|(?:the )?best (?:one|value|of)|came out (?:on top|ahead)|beats?)\b/i;
const TRIALS = [['I Tested', ['test']], ['I Tried', ['try', 'tri']], ['I Used', ['used', 'use', 'using'].map(stem)]];
const NEGATED = /\b(?:not|never|haven't|hasn't|didn't|don't|can't|won't)\b/i;

const singular = (word) => word.replace(/ies$/i, 'y').replace(/(ch|sh|ss|x)es$/i, '$1').replace(/([^s])s$/i, '$1');

/** The words naming what is ranked, from position `i`: "Budget Mic" in "Best Budget Mic Under $50". */
function nounAt(tokens, i) {
  const at = [];
  for (let j = i; j < tokens.length && at.length < 3; j++) {
    const t = tokens[j];
    if (STOPWORDS.has(t) || AFTER_NOUN.has(t) || parseNumber(t) !== null || t in ORDINALS) break;
    at.push(j);
  }
  return at;
}

/** The comparison a piece of copy promises, or null. `kind` is "vs", or "pick" when the video has to choose one. */
export function comparisonClaim(text) {
  const original = words(text);
  const tokens = original.map((w) => w.toLowerCase());
  const claim = (kind, match, noun = []) => ({ kind, match, noun: noun.map((i) => original[i]) });
  // "VS Code" is an editor, and "9 vs 17" sets scores side by side, not choices.
  const vs = tokens.findIndex((t, i) => (t === 'vs' || t === 'versus') && tokens[i + 1] !== 'code'
    && !(parseNumber(tokens[i - 1]) !== null && parseNumber(tokens[i + 1]) !== null));
  if (vs > 0 && vs < tokens.length - 1) {
    const left = [];
    for (let j = vs - 1; j >= 0 && left.length < 2 && !STOPWORDS.has(tokens[j]) && parseNumber(tokens[j]) === null; j--) left.unshift(j);
    return claim('vs', original[vs], left);
  }
  const which = tokens.indexOf('which');
  if (which >= 0 && /\b(?:wins?|best|better|should you|worth)\b/i.test(text)) return claim('pick', original[which], nounAt(tokens, which + 1));
  const only = tokens.indexOf('only');
  if (only >= 0 && /\bonly\b[^.?!]*\byou(?:'ll)? (?:ever )?need\b/i.test(text)) return claim('pick', original[only], nounAt(tokens, only + 1));
  if (/\bbeats? (?:them all|all|every|the rest)\b/i.test(text)) {
    const at = tokens.findIndex((t) => t === 'beat' || t === 'beats');
    const noun = at > 0 && isContentToken(tokens[at - 1]) ? [at - 1] : [];
    return claim('pick', original[at], noun);
  }
  const ranked = tokens.findIndex((t, i) => (t === 'ranked' && !(i === 0 || RANKED_PLAY.has(tokens[i + 1]))) || t === 'compared' || t === 'showdown' || t === 'shootout');
  if (ranked >= 0) return claim('pick', original[ranked], ranked > 0 && isContentToken(tokens[ranked - 1]) ? [ranked - 1] : []);
  const wins = tokens.findIndex((t, i) => (t === 'wins' && parseNumber(tokens[i - 1]) === null) || t === 'winner' || t === 'beats' || t === 'beat');
  if (wins >= 0) return claim('pick', original[wins], wins > 0 && isContentToken(tokens[wins - 1]) ? [wins - 1] : []);
  // "I Compared 5 Apps", "I Tried 5 Ways": several of something, first-hand.
  const trial = tokens.findIndex((t, i) => (t === 'i' || t === "i've") && ['tested', 'tried', 'compared', 'ranked'].includes(tokens[i + 1])
    && (parseNumber(tokens[i + 2]) > 1 || tokens[i + 2] === 'every'));
  if (trial >= 0) return claim('pick', original[trial + 1], nounAt(tokens, trial + 3));
  for (const [i, t] of tokens.entries()) {
    if (!SUPERLATIVES.has(t) || POSSESSIVES.has(tokens[i - 1]) || /\bhow to\b/i.test(text)) continue;
    let from = i + 1;
    if (parseNumber(tokens[from]) !== null) from++; // "Top 5 Budget Mics"
    const noun = nounAt(tokens, from);
    if (!noun.length || noun.some((j) => METHOD_NOUNS.has(stem(tokens[j])))) continue;
    return claim('pick', original[i], noun);
  }
  return null;
}

/** What the transcript shows about comparing: how many it covers, whether it chooses, and where it says so. */
function coverageOfAlternatives(index, nounStem) {
  const said = (pattern) => index.sentences.filter((x) => pattern.test(x.text.replace(/’/g, "'")));
  const several = !!nounStem && index.sentences.some((x) => x.tokens.some((t, i) => parseNumber(t) >= 2
    && x.tokens.slice(i + 1, i + 4).some((w, k) => looksPlural(w) && x.stems[i + 1 + k] === nounStem)));
  const side = said(SIDE_BY_SIDE).filter((x) => !NEGATED.test(x.text));
  const refuses = said(REFUSES);
  // "One microphone" counts only where the video speaks of what it covers, not "if you buy one microphone".
  const one = said(ONLY_ONE).filter((x) => !nounStem || x.stems.includes(nounStem) || /\b(?:only|just) this one\b/i.test(x.text));
  return { compares: several || side.length > 0, picks: said(PICKS).some((x) => !NEGATED.test(x.text)), single: [...refuses, ...one], declines: said(DECLINES) };
}

/** A title that keeps the reason to click and claims only what the video did: "I Tested a $49 Mic: Here’s What I Found". */
function rewrite(claim, index, prices) {
  if (!claim.noun.length) return undefined;
  const nounStem = stem(claim.noun[claim.noun.length - 1]);
  if (!index.df.has(nounStem)) return undefined;
  // Only the words the video itself says: "Budget" is dropped from a video that never calls the mic that.
  const name = [...claim.noun.slice(0, -1).filter((w) => index.df.has(stem(w))), singular(claim.noun[claim.noun.length - 1])]
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  const amounts = [...new Set(prices.filter((p) => !p.rate).map((p) => p.value))];
  const price = amounts.length === 1 ? `$${amounts[0].toLocaleString('en-US')} ` : '';
  const article = (price ? /^\$(?:8|11\b|18\b)/.test(price) : /^[aeiou]/i.test(name)) ? 'an' : 'a';
  const firstHand = (roots) => index.sentences.some((x) => !NEGATED.test(x.text)
    && x.tokens.some((t, i) => (t === 'i' || t === "i've") && x.stems.slice(i + 1, i + 4).some((s) => roots.includes(s))));
  const verb = TRIALS.find(([, roots]) => firstHand(roots))?.[0];
  const thing = `${article} ${price}${name}`;
  if (!verb) return { label: 'Use this title', text: `A Closer Look at ${thing}` };
  return { label: 'Use this title', text: `${verb} ${thing}: ${index.df.has(stem('sounds')) ? 'Here’s How It Sounds' : 'Here’s What I Found'}` };
}

/**
 * The finding for one piece of copy, or null.
 * @param {object} index from indexTranscript
 * @param {{prices: Array<{value: number, rate: boolean}>}} facts
 */
export function findComparison(text, field, index, facts) {
  const claim = comparisonClaim(text);
  if (!claim) return null;
  const last = claim.noun[claim.noun.length - 1];
  const nounStem = last ? stem(last) : null;
  const seen = coverageOfAlternatives(index, nounStem);
  const winner = /^(?:wins|winner|beats?)$/i.test(claim.match);
  const against = seen.single.length && !seen.compares ? seen.single : winner ? seen.declines : [];
  if (!against.length && seen.compares && !seen.single.length && (claim.kind === 'vs' || seen.picks)) return null;
  const mentions = index.docs.filter((d) => !nounStem || d.stems.includes(nounStem)).map((d) => d.segment.id);
  if (against.length) {
    return {
      severity: 'error', code: 'comparison-contradicted', match: claim.match,
      message: `"${claim.match}" promises ${winner ? 'a winner' : 'a comparison'}, but the video says "${against[0].text.trim()}"`,
      evidence: [...new Set(against.map((x) => x.id))].slice(0, 3),
      // A thumbnail's words sit in layers, so only the claim word can be swapped there; the checker does that for "best".
      suggestion: field === 'title' ? rewrite(claim, index, facts.prices) : undefined,
      removable: claim.match.toLowerCase()
    };
  }
  return {
    severity: 'warning', code: 'comparison-unverified', match: claim.match,
    message: seen.compares
      ? `The video compares, but doesn't clearly say which one wins. Check that "${claim.match}" is what a viewer will get.`
      : `"${claim.match}" tells a viewer you compared options, and the transcript doesn't clearly show that. Review it before you publish.`,
    evidence: mentions.slice(0, 3)
  };
}
