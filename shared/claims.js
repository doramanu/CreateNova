// Promise checker: compares what a title or thumbnail promises with what the transcript supports.
// Deterministic and explainable on purpose: every flag says what was matched, why, and which segments back it.
//
// Severity: "error" = the transcript contradicts or never supports the promise (export needs acknowledgement),
//           "warning" = a strong claim the checker cannot verify, "info" = useful context, never blocking.

import { tokenize, words, stem, parseNumber, joinSpokenNumbers, formatNumberLike, isContentToken, looksPlural, ORDINALS, STOPWORDS } from './text.js';
import { applySuggestion } from './rewrite.js';
import { findComparison } from './comparisons.js';
import { transcriptDuration, formatTimestamp } from './transcript.js';

const NUM_BODY = '\\d+(?:\\.\\d+)?|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:-(?:one|two|three|four|five|six|seven|eight|nine))?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|hundred|dozen';
const NUM = `(${NUM_BODY})`;
// "10-15 Minutes", "5 to 10 minutes": the copy promises the upper end.
const RANGE_FROM = `(?:(?:${NUM_BODY})\\s*(?:-|–|to)\\s*)?`;
const IS_RANGE = new RegExp(`(?:${NUM_BODY})\\s*(?:-|–|to)\\s*(?:${NUM_BODY})`, 'i');
// "$3,200" is one price, not "$3" followed by a count of 200.
const MONEY = '\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?';
// "Under $50" is a ceiling and "Over $100" or "$100+" a floor. The qualifier must be a whole word: "Thunder $5" is a price of $5.
const PRICE_IN_TITLE = new RegExp(`(?:\\b(under|below|less than|over|above|more than|for|at|only|just)\\s*)?\\$\\s?(${MONEY})(k)?\\b(\\+)?`, 'gi');
const FLOORS = ['over', 'above', 'more than'];
const CEILINGS = ['under', 'below', 'less than'];
// "Without a $2,000 Camera", "No $500 Lens Needed": a price the copy rules out is not a price it promises.
const RULED_OUT = /\b(?:without|no|not|never|skip|ditch|instead\s+of|forget|(?:don['’]t|do\s+not|never)\s+(?:buy|need|get))\s+(?:(?:a|an|the|any|that|your|my)\s+)?$/i;
// "$5k", "two hundred dollars", "a thousand bucks". The spoken run is checked by parseNumber, so it can be loose.
const PRICE_IN_TEXT = new RegExp(`\\$\\s?(${MONEY})(?:(k)\\b)?|\\b((?:(?:a|and|${NUM_BODY})\\s+){0,5}(?:${NUM_BODY}))\\s+(?:dollars?|bucks)\\b`, 'gi');
const money = (s) => Number(s.replace(/,/g, ''));
const TIME_UNITS = 'seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?';
const RATE = '(?:\\s+(?:a|per|each|every)\\s+(day|night|week|month))?';
// "in 10 minutes", "in just 2 hours a day", "Under 10 Minutes", "in an hour", "in 10-15 minutes"
const DURATION = new RegExp(`\\b(?:in\\s+(?:just\\s+|only\\s+|under\\s+|less than\\s+)?|under\\s+|within\\s+|less than\\s+)${RANGE_FROM}(an?|${NUM_BODY})\\s*(${TIME_UNITS})\\b${RATE}`, 'gi');
// A time used as an adjective: "5-minute", "30-Minute Runs", "2-DAY LOAF", "10 Minute Oil Change", "10min", "10-15 Minute".
const HYPHEN_DURATION = new RegExp(`\\b${RANGE_FROM}${NUM}(?:-|\\s+|(?<=\\d))(second|secs?|minute|mins?|hour|hrs?|day|week|month|year)\\b${RATE}`, 'gi');
// A ceiling ("Under 10 Minutes") or a range is met by any shorter time the video states.
const BOUND = /^(?:in\s+)?(?:under|less than|within)\b/i;
// What the transcript says something takes: "it takes about two days", "it took me thirty-eight minutes", "in eight weeks",
// or a bare estimate, "wait until it goes clear, about five minutes". Bounds ("in under five minutes") are left out:
// they do not contradict a shorter claim. A per-item time ("about thirty minutes each") is not a total.
const STATED_DURATION = new RegExp(`\\b(?:(?:(?:takes?|took)(?:\\s+(?:me|you|us))?|in)\\s+(?:about\\s+|around\\s+|roughly\\s+|almost\\s+|nearly\\s+|over\\s+)?|(?:about|around|roughly)\\s+)(an?|${NUM.slice(1, -1)})\\s+(${TIME_UNITS})\\b(?!\\s+(?:each|a|per|every)\\b)`, 'gi');
// How long something keeps: "Lasts 2 Weeks", "keeps for 5 days". The overpromise here is the longer time.
const LONGEVITY = new RegExp(`\\b(?:lasts?|keeps?|stays?\\s+(?:fresh|good))\\s+(?:for\\s+)?(?:up\\s+to\\s+)?${NUM}\\s+(${TIME_UNITS})\\b`, 'gi');
const WHOLE_TASK = /\b(?:whole|entire|total|altogether|all told|start to finish)\b/i;
const STATED_LONGEVITY = new RegExp(`\\b(?:lasts?|keeps?|keep|stays?\\s+(?:fresh|good)|good\\s+for)\\s+(?:for\\s+)?(?:about\\s+|around\\s+|up\\s+to\\s+)?${NUM}\\s+(${TIME_UNITS})\\b`, 'gi');
// "$4 a pound": a rate, which says nothing about what the whole thing costs.
const RATE_AFTER = /^\s*(?:a|an|per|each|every)\s+[a-z]+/i;
// Every word list below is compared with stems, so it is stemmed once here.
const stemAll = (words) => words.map(stem);
const PERIODS = new Set(stemAll(['day', 'night', 'week', 'month', 'year']));
// Nouns that name no particular thing: "three things: levers, a patch kit and a pump".
const GENERIC_NOUNS = stemAll(['thing', 'item']);
// "I Tested", "I Grew", "I Wet-Blocked": "I" and a past-tense verb, regular or on the list of irregular ones below.
// "We Tested" and "I've Tested" make the same claim.
const EXPERIENCE = /\b(?:i|we)(?:['’]ve)?\s+(?:just\s+|finally\s+|actually\s+)?([a-z]+(?:-[a-z]+)*)\b/gi;
// A first-hand claim needs a first-hand statement: "I tested", "we've built", not "built into VS Code".
const FIRST_PERSON = new Set(['i', "i've", "i'd", "i'm", 'we', "we've", "we'd", "we're", 'me', 'my', 'myself']);
// Compared with tokens, which already read curly apostrophes as straight ones.
const NEGATORS = new Set(['not', 'no', 'never', "haven't", "hasn't", "hadn't", "isn't", "aren't", "wasn't", "weren't", "don't", "doesn't", "didn't",
  "won't", "can't", 'cannot', "couldn't", "wouldn't", "shouldn't", 'hardly']);
// Units a number measures rather than counts. Short forms map to the word a transcript would use.
const TIME_UNIT_STEMS = new Set(stemAll(['second', 'minute', 'hour', 'day', 'week', 'month', 'year']));
const MEASURE_UNITS = Object.fromEntries(Object.entries({ c: 'celsius', f: 'fahrenheit', degree: 'degree', g: 'gram', gram: 'gram', kg: 'kilogram', kilogram: 'kilogram',
  lb: 'pound', lbs: 'pound', pound: 'pound', ml: 'milliliter', milliliter: 'milliliter', percent: 'percent', mph: 'mph', km: 'kilometer', mile: 'mile',
  cm: 'centimeter', centimeter: 'centimeter', mm: 'millimeter', millimeter: 'millimeter', inch: 'inch', inche: 'inch' }).map(([k, v]) => [stem(k), stem(v)]));
// "four sets of stretch and folds": the number belongs to the thing inside the container.
const CONTAINERS = new Set(stemAll(['set', 'round', 'kind', 'type', 'pair', 'batch', 'piece', 'layer', 'coat', 'step']));
// The stemmer is regular; these verbs are not. Each list holds the stems a transcript would produce.
const EXPERIENCE_ROOTS = {
  // "I tried two of them" describes the same first-hand trial as "I Tested 5".
  tested: ['test', 'try', 'tri'], tried: ['try', 'tri', 'test'], spent: ['spent', 'spend'], built: ['built', 'build'],
  bought: ['bought', 'buy'], compared: ['compar', 'comparison'], reviewed: ['review'],
  used: ['used', 'use', 'using'], made: ['made', 'make'], ranked: ['rank'],
  grew: ['grow', 'grew', 'grown'], shot: ['shoot', 'shot'], ran: ['run', 'ran'], took: ['take', 'took', 'taken'],
  paid: ['pay', 'paid'], found: ['find', 'found'], lost: ['lose', 'lost'], wrote: ['write', 'wrote', 'written'],
  sold: ['sell', 'sold'], drove: ['drive', 'drove', 'driven'], rode: ['ride', 'rode', 'ridden'], taught: ['teach', 'taught'],
  learnt: ['learn'], saw: ['see', 'saw', 'seen'], ate: ['eat', 'ate', 'eaten'],
  // A fix is a fix whatever the video calls it: "I've patched tubes like this for eight years".
  fixed: ['fix', 'patch', 'repair', 'mend']
};
// Verbs that try something out: a video saying "I've never used one" contradicts "I Tried Both".
const TRIAL_ROOTS = ['test', 'try', 'tri', 'use', 'used', 'using', 'compar'].map((w) => stem(w));
// "I'm not covering flash today", "joining them is a separate video": what a video sets aside is not its subject.
const SET_ASIDE = /\b(?:not\s+(?:going\s+to\s+)?(?:cover(?:ing)?|get(?:ting)?\s+into|go(?:ing)?\s+into|doing|talk(?:ing)?\s+about)|won['’]t\s+(?:cover|get\s+into|go\s+into)|(?:a\s+)?separate\s+video|its\s+own\s+video|another\s+video|whole\s+other\s+topic|out\s+of\s+scope)\b/i;
// Nouns for the advice itself. "10 Granny Square Tips" counts advice the video gives without calling it tips:
// unverified, not unsupported.
const CONTENT_NOUNS = new Set(['tip', 'mistake', 'way', 'reason', 'idea', 'lesson', 'trick', 'hack', 'secret', 'rule', 'habit'].map((w) => stem(w)));
for (const verb of Object.keys(EXPERIENCE_ROOTS)) EXPERIENCE_ROOTS[verb] = stemAll(EXPERIENCE_ROOTS[verb]);
const UNIT_SECONDS = Object.fromEntries(Object.entries({ second: 1, minute: 60, hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 })
  .map(([unit, seconds]) => [stem(unit), seconds]));

export const ABSOLUTE_WORDS = ['best', 'ultimate', 'perfect', 'every', 'never', 'always', 'guaranteed', 'guarantee',
  'instantly', 'nobody', 'everyone', 'everything', 'secret', 'proven', 'fastest', 'cheapest', 'easiest', 'worst',
  'only way', 'number one', '#1', 'any', 'ever'];
// Other words a video uses to make, or to refuse, the same claim.
const ABSOLUTE_SYNONYMS = { guaranteed: stemAll(['guarantee', 'promise']), guarantee: stemAll(['guarantee', 'promise']) };

// Words that describe the packaging rather than the content; not counted against transcript coverage.
const PACKAGING_WORDS = new Set(['video', 'watch', 'youtube', 'tutorial', 'guide', 'tip', 'trick', 'hack', 'review',
  'beginner', 'easy', 'simple', 'quick', 'step', 'way', 'better', 'make', 'need', 'know', 'start', 'fix', 'stop',
  'today', 'new', 'real', 'really', 'honest', 'truth', 'test', 'tested', 'tried', 'compar', 'setup', 'sound',
  'step-by-step', 'checklist', 'upgrade', 'vs', 'versus',
  'second', 'minute', 'hour', 'day', 'week', 'month', 'year', 'dollar', 'price',
  // Evaluative words judge the subject; they are not a subject the video has to mention.
  'mistake', 'reason', 'idea', 'lesson', 'rule', 'habit',
  'win', 'winner', 'beat', 'faster', 'slower', 'cheaper', 'easier', 'harder', 'worth', 'worse', 'bad', 'good', 'great',
  ...ABSOLUTE_WORDS.flatMap((w) => w.split(' '))].map(stem));

/**
 * What kind of video the copy is for. A lesson or review says what it delivers, so a claim the transcript never
 * mentions blocks. A vlog often shows things without saying them, so the same claim is a question for the creator.
 */
export const VIDEO_FORMATS = ['lesson', 'vlog'];
const UNTELLING_IN_VLOGS = new Set(['off-transcript', 'experience-unverified']);

// Captions often carry no punctuation, so a whole video can arrive as one "sentence". Read as one, a single "I'm not
// doing foundation" would set aside everything in it. A run longer than anyone's sentence is split where people start a
// new thought, and at a fixed length where they don't.
const LONGEST_SENTENCE = 40;
const PART_WORDS = 18;
const NEW_THOUGHT = /^(?:okay|ok|so|but|and|oh|wow|alright|anyway|yeah|then|because|now|i|we|(?:i|we|it|he|she|they|that|there)['’](?:m|s|re|ve))$/i;
const MID_CLAIM = /^(?:not|no|never|i|we|a|an|the|to|of|\w+n['’]t|(?:i|we|it|he|she|they)['’]\w+)$/i; // never cut "I'm not | doing foundation"
function spokenParts(sentence) {
  const all = sentence.split(/\s+/);
  if (all.length <= LONGEST_SENTENCE) return [sentence];
  const parts = [[]];
  for (const word of all) {
    const part = parts[parts.length - 1];
    const over = part.length >= PART_WORDS && !MID_CLAIM.test(part[part.length - 1]);
    if (over || (part.length >= 4 && NEW_THOUGHT.test(word))) parts.push([word]);
    else part.push(word);
  }
  return parts.map((p) => p.join(' '));
}

// A Short set to music, or captions that are mostly "[Music]", leave too little to check anything against.
export const MIN_SPOKEN_WORDS = 15;

/** True when the transcript says too little for silence about a claim to mean anything. */
export function tooLittleSpeech(segments) {
  let count = 0;
  for (const s of segments) count += tokenize(String(s.text).replace(/\[[^\]]*\]|\([^)]*\)|♪[^♪]*♪|♪/g, ' ')).length;
  return count < MIN_SPOKEN_WORDS;
}

/** Index a transcript once; reuse it for every title and thumbnail check. */
export function indexTranscript(segments, { format = 'lesson' } = {}) {
  const docs = segments.map((s) => {
    const tokens = tokenize(s.text);
    // Counting view: money removed, so "$39 dynamic mic" is not read as "39 mics", and "two hundred subs" read as 200.
    const countTokens = joinSpokenNumbers(tokenize(s.text.replace(PRICE_IN_TEXT, ' priced ')));
    return { segment: s, tokens, stems: tokens.map(stem), countTokens, countStems: countTokens.map(stem) };
  });
  const df = new Map();
  for (const d of docs) for (const st of new Set(d.stems)) df.set(st, (df.get(st) || 0) + 1);
  const sentences = docs.flatMap((d) => String(d.segment.text).split(/(?<=[.!?;])\s+/).flatMap(spokenParts).map((text) => {
    const tokens = tokenize(text);
    return { text, tokens, stems: tokens.map(stem), id: d.segment.id, setAside: SET_ASIDE.test(text) };
  }));
  // Words the video only ever says while setting them aside ("I'm not covering flash").
  const setAside = new Set();
  for (const x of sentences.filter((x) => x.setAside)) for (const st of x.stems) setAside.add(st);
  for (const x of sentences.filter((x) => !x.setAside)) for (const st of x.stems) setAside.delete(st);
  return { format, segments, docs, df, sentences, setAside, duration: transcriptDuration(segments), counted: countedWithoutNumbers(docs) };
}

const plural = (t) => looksPlural(t) && !t.includes("'");

/**
 * Counts a transcript gives without a number next to the noun:
 * - an ordinal run introduced by a plural: "try these fixes in order. First, … Second, … Fourth, …" counts 4 fixes;
 * - a colon list: "Signs it's time: roots circling, water running, or the soil drying" counts 3 signs;
 * - a pronoun: "cheap plug-in extenders. I tried two of them" counts 2 extenders.
 * Returns a map from noun stem to [{ n, segmentId }].
 */
function countedWithoutNumbers(docs) {
  const out = new Map();
  const add = (token, n, segmentId) => {
    const st = stem(token);
    if (!out.has(st)) out.set(st, []);
    out.get(st).push({ n, kind: 'count', segmentId });
  };
  const sentences = docs.flatMap((d) => String(d.segment.text).split(/(?<=[.!?])\s+/).map((text) => ({ text, tokens: tokenize(text), id: d.segment.id })));

  // Ordinal runs. A sentence that opens with "First," starts a run; the plurals of the sentence before it name the list.
  for (let i = 0; i < sentences.length; i++) {
    if (ORDINALS[sentences[i].tokens[0]] !== 1) continue;
    let last = 1;
    for (let j = i + 1; j < sentences.length && j <= i + 12; j++) {
      const k = ORDINALS[sentences[j].tokens[0]];
      if (k === last + 1) last = k;
    }
    if (last < 2 || i === 0) continue;
    for (const t of sentences[i - 1].tokens.filter(plural)) add(t, last, sentences[i].id);
  }

  sentences.forEach((s, si) => {
    // Colon lists: the first plural before the colon is what the items are.
    const colon = s.text.indexOf(':');
    if (colon > 0) {
      const head = tokenize(s.text.slice(0, colon)).filter(plural)[0];
      const items = listItems(s.text.slice(colon + 1).replace(/[.!?]\s*$/, ''));
      if (head && items.length >= 2 && items.length <= 10 && items.every((x) => x.length <= 12)) add(head, items.length, s.id);
    }
    // "two of them": the last plural before it in the same segment, the previous sentence included.
    s.tokens.forEach((t, i) => {
      const n = parseNumber(t);
      if (n === null || s.tokens[i + 1] !== 'of' || !['them', 'these', 'those'].includes(s.tokens[i + 2])) return;
      const earlier = sentences.slice(0, si).filter((o) => o.id === s.id).flatMap((o) => o.tokens);
      const noun = [...earlier, ...s.tokens.slice(0, i)].slice(-25).filter(plural).pop();
      if (noun) add(noun, n, s.id);
    });
  });
  return out;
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
  return [...found, ...(index.counted?.get(nounStem) || [])];
}

/** The amount a PRICE_IN_TEXT match names, or null. */
function priceValue(m) {
  if (m[1] != null) return money(m[1]) * (m[2] ? 1000 : 1);
  // The spoken run can start early ("it was a ten dollar fix"): the longest tail that parses is the number.
  const parts = m[3].split(/\s+/);
  for (let i = 0; i < parts.length; i++) {
    const n = parseNumber(parts.slice(i).join(' '));
    if (n !== null) return n;
  }
  return null;
}

/** Every amount of money a text names: "$1,200", "$5k", "two hundred dollars". */
export function pricesInText(text) {
  return [...String(text || '').matchAll(PRICE_IN_TEXT)].map(priceValue).filter((v) => v !== null);
}

/** The text with its prices blanked out, so "$39 mic" is not read as 39 mics. */
export function withoutPrices(text) {
  return String(text || '').replace(PRICE_IN_TEXT, ' ');
}

function pricesIn(index) {
  const out = [];
  for (const d of index.docs) {
    for (const m of d.segment.text.matchAll(PRICE_IN_TEXT)) {
      const value = priceValue(m);
      const rate = RATE_AFTER.test(d.segment.text.slice(m.index + m[0].length));
      if (value != null) out.push({ value, rate, segmentId: d.segment.id });
    }
  }
  return out;
}

/** The seven kinds of overpromise the checker looks for; the eval labels and the pilot report use these names. */
export const FAMILIES = ['price', 'duration', 'quantity', 'experience', 'absolute', 'offTopic', 'comparison'];

const FAMILY_BY_CODE = {
  'price-mismatch': 'price', 'price-unverified': 'price',
  'duration-unverified': 'duration', 'duration-mismatch': 'duration',
  'quantity-unsupported': 'quantity', 'quantity-unverified': 'quantity', 'quantity-overstated': 'quantity',
  'experience-unverified': 'experience', 'experience-contradicted': 'experience', 'off-topic-set-aside': 'offTopic',
  'absolute-claim': 'absolute', 'absolute-contradicted': 'absolute',
  'off-transcript': 'offTopic',
  'comparison-unverified': 'comparison', 'comparison-contradicted': 'comparison'
};

/** Every code a warning or error can carry. */
export const FLAG_CODES = Object.keys(FAMILY_BY_CODE);

/** The rule family a flag counts toward, or null. Info-level notes never count as a detection. */
export function familyOf(flag) {
  if (flag.severity !== 'warning' && flag.severity !== 'error') return null;
  return FAMILY_BY_CODE[flag.code] || null;
}

function flag(severity, code, field, match, message, extra = {}) {
  const given = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== undefined));
  return { severity, code, field, match, message, evidence: [], ...given };
}

function checkPrices(text, field, index, flags) {
  const transcriptPrices = pricesIn(index);
  for (const m of text.matchAll(PRICE_IN_TITLE)) {
    const qualifier = (m[1] || '').toLowerCase().replace(/\s+/g, ' ');
    const amount = money(m[2]) * (m[3] ? 1000 : 1);
    const isCeiling = CEILINGS.includes(qualifier);
    const isFloor = FLOORS.includes(qualifier) || Boolean(m[4]);
    if (!qualifier && RULED_OUT.test(text.slice(0, m.index))) continue;
    // "$4 a pound" backs "$4 a Pound", never "a Week of Lunches for Under $15".
    const copyIsRate = RATE_AFTER.test(text.slice(m.index + m[0].length));
    const supporting = transcriptPrices.filter((p) => (copyIsRate || !p.rate)
      && (isCeiling ? p.value <= amount : isFloor ? p.value >= amount : Math.abs(p.value - amount) < 0.5));
    if (supporting.length) continue;
    const evidence = [...new Set(transcriptPrices.map((p) => p.segmentId))];
    if (transcriptPrices.length) {
      const listed = [...new Set(transcriptPrices.map((p) => `$${p.value.toLocaleString('en-US')}`))].slice(0, 4).join(', ');
      flags.push(flag('error', 'price-mismatch', field, m[0].trim(),
        `"${m[0].trim()}" doesn't match the prices in the video (${listed}).`,
        { evidence, suggestion: priceFix(m, isCeiling, isFloor, amount, transcriptPrices.filter((p) => copyIsRate || !p.rate)),
          // A day's total or a price on a sign can be shown without being said. "Under $20" is a limit that a
          // price said in the video breaks, so it keeps blocking.
          ask: isCeiling || isFloor ? undefined : `The prices you say (${listed}) don't include "${m[0].trim()}". Is it shown or added up on screen? Check before you publish.` }));
    } else {
      flags.push(flag('warning', 'price-unverified', field, m[0].trim(),
        `The transcript never mentions a price, so "${m[0].trim()}" can't be checked.`));
    }
  }
  return text.replace(PRICE_IN_TITLE, ' ');
}

/**
 * Durations the transcript states as a point estimate, with the segment that says them. `about` holds the stems the
 * time could be about: its own segment and the one before, since "Practice changing chords… Most students can switch
 * in about two weeks" names the task first.
 */
function statedDurations(index, pattern = STATED_DURATION) {
  const out = [];
  index.docs.forEach((d, k) => {
    const about = new Set([...d.stems, ...(index.docs[k - 1]?.stems || [])]);
    // "The whole job took me about 45 minutes": a total is about the video's task, whatever words the copy uses.
    const total = WHOLE_TASK.test(d.segment.text);
    for (const m of d.segment.text.matchAll(pattern)) {
      if (/^an?$/i.test(m[1]) && /^in\s/i.test(m[0])) continue; // "drying out in a day or two" is not a stated time
      const n = /^an?$/i.test(m[1]) ? 1 : parseNumber(m[1]);
      const unit = stem(m[2]);
      if (n !== null && UNIT_SECONDS[unit]) out.push({ seconds: n * UNIT_SECONDS[unit], said: m[0].trim(), doc: d, about, total });
    }
  });
  return out;
}

function checkLongevity(text, field, index, flags) {
  const subject = topicStems(text);
  for (const m of text.matchAll(LONGEVITY)) {
    const n = parseNumber(m[1]);
    const claimed = n * (UNIT_SECONDS[stem(m[2])] || 0);
    const stated = statedDurations(index, STATED_LONGEVITY);
    if (stated.some((s) => s.seconds >= claimed)) continue;
    const shorter = stated.filter((s) => [...s.about].some((st) => subject.has(st)));
    if (shorter.length) {
      flags.push(flag('error', 'duration-mismatch', field, m[0].trim(),
        `"${m[0].trim()}" promises longer than the video says it keeps ("${shorter[0].said}").`,
        { evidence: [...new Set(shorter.map((s) => s.doc.segment.id))].slice(0, 3), suggestion: durationFix(m, Math.max(...shorter.map((x) => x.seconds))) }));
    } else {
      flags.push(flag('warning', 'duration-unverified', field, m[0].trim(),
        `The transcript doesn't say how long it lasts, so "${m[0].trim()}" can't be checked.`));
    }
  }
  return text.replace(LONGEVITY, ' ');
}

function topicStems(text) {
  return new Set(tokenize(text).filter(isContentToken).map(stem).filter((s) => !PACKAGING_WORDS.has(s)));
}

function checkDurations(text, field, index, flags) {
  // "Under 10 Minute Oil Change" is one claim, though both patterns find it.
  const claims = [];
  for (const m of [...text.matchAll(DURATION), ...[...text.matchAll(HYPHEN_DURATION)].map((x) => Object.assign(x, { adjective: true }))]) {
    if (!claims.some((c) => m.index < c.index + c[0].length && c.index < m.index + m[0].length)) claims.push(m);
  }
  const subject = topicStems(text);
  for (const m of claims) {
    const n = /^an?$/i.test(m[1]) ? 1 : parseNumber(m[1]);
    const unit = stem(m[2]); // "min" and "hrs" stem to their full units
    const rate = m[3] ? stem(m[3]) : null;
    const claimed = `${m[1]} ${m[2]}${rate ? ` a ${m[3]}` : ''}`;
    const claimedSeconds = n * (UNIT_SECONDS[unit] || 0);
    const range = IS_RANGE.test(m[0]);
    // Said in the video: the number followed by the unit (and, for a rate, by "a day" / "per week").
    const said = index.sentences.filter((d) => d.tokens.some((t, i) => {
      // "a" only says one when the copy said it too ("in an Hour"): "fifteen minutes a day" says nothing of "One Day".
      if ((/^an?$/i.test(m[1]) && /^an?$/.test(t) ? 1 : parseNumber(t)) !== n) return false;
      const unitAt = d.stems.slice(i + 1, i + 3).indexOf(unit);
      if (unitAt < 0) return false;
      if (!rate) return true;
      const after = d.tokens.slice(i + 2 + unitAt, i + 5 + unitAt);
      return after.some((a, k) => ['a', 'per', 'each', 'every'].includes(a) && stem(after[k + 1] || '') === rate);
    }));
    const aboutSubject = (d) => d.stems.some((st) => subject.has(st));
    // A longer time the video states for the same subject, or for the whole task, means the copy overpromises.
    // A total only speaks for copy about the video's main task: what its opening segment names.
    const mainTask = index.docs[0]?.stems.some((st) => subject.has(st));
    const longer = rate ? [] : statedDurations(index).filter((s) => s.seconds > claimedSeconds
      && ((s.total && mainTask) || [...s.about].some((st) => subject.has(st))))
      // Cite the whole-job time first: "Total time for this draft: about twenty minutes", not a quoted example.
      .sort((a, b) => Number(b.total && mainTask) - Number(a.total && mainTask));
    // The number being said only backs the copy when its sentence is about the same thing: "drain for about 15 minutes"
    // does not back "Oil Change in 15 Minutes" when the whole job took 45.
    if (said.length && (!longer.length || said.some(aboutSubject))) continue;
    if (!rate) {
      if (longer.length) {
        flags.push(flag('error', 'duration-mismatch', field, m[0].trim(),
          `"${m[0].trim()}" promises less time than the video says it takes ("${longer[0].said}").`,
          { evidence: [...new Set(longer.map((s) => s.doc.segment.id))].slice(0, 3), suggestion: range ? undefined : durationFix(m, longer[0].seconds) }));
        continue;
      }
      // "Under 10 Minutes" and "5-10 Minutes" are met by the 8 minutes the video says it takes.
      if ((range || BOUND.test(m[0])) && statedDurations(index).some((s) => s.seconds <= claimedSeconds
        && ((s.total && mainTask) || [...s.about].some((st) => subject.has(st))))) continue;
      if (unit === stem('minute') && index.duration != null && index.duration <= claimedSeconds) continue; // the video itself fits
    }
    const length = index.duration != null && !rate ? ` The video runs about ${formatTimestamp(index.duration)}.` : '';
    flags.push(flag('warning', 'duration-unverified', field, m[0].trim(),
      `The transcript doesn't say anything takes ${claimed}.${length}`));
  }
  return text.replace(DURATION, ' ').replace(HYPHEN_DURATION, ' ');
}

// `text` has prices and durations blanked out; `fullText` is the copy as written, used for the rewrite.
function checkQuantities(text, field, index, flags, fullText = text) {
  // Keep original casing so the rewrite reads naturally. Split the same way as tokenize, so the two line up.
  const original = words(text);
  const tokens = original.map((w) => w.toLowerCase());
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
    // "Python 3 Debugging", "Blender 4 Lighting Basics": a small number after a name, with nothing counted after it,
    // is a version. "Python 3 Libraries" still counts libraries, and "Read 10,000 Cover Letters" counts letters.
    if (!unit && /^\d/.test(tok) && n < 100 && isName(tokens[i - 1]) && !window.some((w) => looksPlural(w) && !MASS_PLURALS.has(w))) return;
    const nounStem = unit || stem(noun);
    const phrase = [writtenAs(fullText, original[i]), ...original.slice(i + 1, i + 1 + window.indexOf(noun) + 1)].join(' '); // "100,000 Subscribers", as written
    // "3 Days a Week" is a schedule, backed by any "three … a week" in the video ("Three runs a week").
    const after = tokens.slice(i + 1 + window.length, i + 3 + window.length);
    if (['a', 'per', 'each', 'every'].includes(after[0]) && PERIODS.has(stem(after[1] || ''))) {
      if (saysRate(index, n, stem(after[1]))) return;
    }
    const mentions = segmentsWith(index, nounStem);
    const quantities = quantitiesFor(index, nounStem);

    if (quantities.some((q) => q.n === n && q.kind === 'count')) return;
    // "You need three things: levers, a patch kit and a pump" can be what "3 Tools" calls them. Only an exact match
    // is excused: "three things" says nothing about five webcams.
    if (!mentions.length && GENERIC_NOUNS.some((g) => quantitiesFor(index, g).some((q) => q.n === n && q.kind === 'count'))) return;
    if (!mentions.length && CONTENT_NOUNS.has(nounStem)) {
      flags.push(flag('warning', 'quantity-unverified', field, phrase,
        `The video never counts its ${noun.toLowerCase()}. Check that "${phrase}" matches what you cover.`));
      return;
    }
    if (!mentions.length) {
      flags.push(flag('error', 'quantity-unsupported', field, phrase,
        `The video never mentions "${noun}", so "${phrase}" isn't backed by anything you say.`,
        { ask: `You never say "${noun}". Is "${phrase}" shown on screen? Check before you publish.` }));
      return;
    }
    if (!quantities.length && n >= 2 && !unit && !CONTENT_NOUNS.has(nounStem) && onlySingular(index, nounStem)) {
      // The video only ever says "a patch kit" or "the rice cooker": it covers one.
      flags.push(flag('error', 'quantity-overstated', field, phrase,
        `"${phrase}" promises ${n.toLocaleString('en-US')}, but the video only talks about one ${singularIn(index, nounStem) || noun.toLowerCase()}.`, { evidence: mentions.slice(0, 4),
          ask: `You only talk about one ${singularIn(index, nounStem) || noun.toLowerCase()}. Are there ${n.toLocaleString('en-US')} on screen? Check before you publish.` }));
      return;
    }
    if (!quantities.length) {
      flags.push(flag('warning', 'quantity-unverified', field, phrase,
        `The video mentions ${noun} but never says how many. Check that "${phrase}" is accurate.`, { evidence: mentions.slice(0, 4) }));
      return;
    }
    const supported = Math.max(...quantities.map((q) => q.n));
    if (n <= supported) return; // understating is not a broken promise
    const from = writtenAs(fullText, original[i]);
    // "100,000" -> "1,000": a number written with commas keeps them.
    const replacement = from.includes(',') ? supported.toLocaleString('en-US') : formatNumberLike(supported, original[i] || tok);
    // A count of one can't be swapped in: "Top 5 Mics" would become "Top 1 Mics".
    const suggestion = supported >= 2 ? { label: `Use ${replacement}`, from, to: replacement } : null;
    flags.push(flag('error', 'quantity-overstated', field, phrase,
      `"${phrase}" promises ${n.toLocaleString('en-US')}, but the video covers ${supported.toLocaleString('en-US')}.`,
      { evidence: [...new Set(quantities.map((q) => q.segmentId))].slice(0, 4), suggestion: suggestion ? { text: applySuggestion(fullText, suggestion), ...suggestion } : undefined }));
  });
}

/**
 * "A, B, or C" and "A, B, C and D" (the conjunction joins only the last two). Only the conjunction before the last item
 * splits, so "the soil drying out in a day or two" stays one item.
 */
function listItems(text) {
  const parts = text.split(',').map((x) => x.trim()).filter(Boolean);
  const last = parts.pop() || '';
  if (/^(?:and|or)\s/i.test(last) || !parts.length) parts.push(last.replace(/^(?:and|or)\s+/i, ''));
  else parts.push(...last.split(/\s+(?:and|or)\s+/i).slice(0, 2));
  return parts.map(tokenize).filter((x) => x.length);
}

// "The mistake I see most often", "the biggest mistake": a superlative over a noun means there are several.
const SELECTING = new Set(['most', 'biggest', 'main', 'top', 'worst', 'best', 'common', 'favorite', 'favourite']);

/** True when every use of the noun in the transcript is singular, and none picks one out of several. */
function onlySingular(index, nounStem) {
  const picksOne = (d, i) => d.tokens.slice(Math.max(0, i - 2), i).some((w) => SELECTING.has(w))
    || (d.tokens[i - 1] === 'the' && d.tokens.slice(i + 1, i + 5).includes('most'));
  return index.docs.every((d) => d.tokens.every((t, i) => d.stems[i] !== nounStem || (!looksPlural(t) && !picksOne(d, i))));
}

/** The word the video uses for the noun, as it says it: "microphone" rather than the stem "microphon". */
function singularIn(index, nounStem) {
  for (const d of index.docs) {
    const i = d.stems.indexOf(nounStem);
    if (i >= 0) return d.tokens[i];
  }
  return null;
}

// Words before a number that make it a count or a rank, not part of a name: "Tested 10", "Top 5", "Day 3".
const BEFORE_A_COUNT = new Set(['top', 'best', 'worst', 'only', 'first', 'last', 'just', 'over', 'under', 'nearly', 'almost', 'exactly',
  'every', 'day', 'week', 'month', 'year', 'part', 'step', 'level', 'round', 'chapter', 'episode', 'lesson', 'season', 'vol', 'volume']);

// Plurals that name a subject rather than things to count: "Lighting Basics", "Camera Essentials".
const MASS_PLURALS = new Set(['basics', 'essentials', 'fundamentals', 'news', 'physics', 'graphics', 'analytics', 'settings']);

/** True for a word that can name something a version number follows: "Python", "Blender", "iPhone". */
function isName(token) {
  if (!token || STOPWORDS.has(token) || parseNumber(token) !== null || token in ORDINALS || BEFORE_A_COUNT.has(token)) return false;
  // "Tested 10", "Built 3": a verb before the number makes it a count.
  return !Object.hasOwn(EXPERIENCE_ROOTS, token) && !(token.length > 4 && token.endsWith('ed'));
}

/** "three runs a week": the number, then within four words, "a" or "per" and the period. */
function saysRate(index, n, period) {
  return index.docs.some((d) => d.tokens.some((t, i) => parseNumber(t) === n && d.tokens.slice(i + 1, i + 6).some((a, k, rest) =>
    ['a', 'per', 'each', 'every'].includes(a) && stem(rest[k + 1] || '') === period)));
}

/** How a token is written in the copy: tokens drop the commas of "100,000". */
function writtenAs(text, token) {
  if (!/^\d{4,}$/.test(token)) return token;
  const m = String(text).match(new RegExp(`(?:^|[^A-Za-z0-9])(${token.split('').join(',?')})(?![A-Za-z0-9])`));
  return m ? m[1] : token;
}

function checkExperience(text, field, index, flags) {
  const sentences = index.sentences;
  const copyStems = new Set(tokenize(text).filter(isContentToken).map(stem).filter((st) => !PACKAGING_WORDS.has(st)));
  for (const m of text.matchAll(EXPERIENCE)) {
    const verb = m[1].toLowerCase();
    const last = verb.split('-').pop();
    const listed = EXPERIENCE_ROOTS[verb] || EXPERIENCE_ROOTS[last];
    if (!listed && !(last.length > 4 && last.endsWith('ed'))) continue; // "I Need", "I Love": not a claim of having done something
    const roots = listed || [stem(last)];
    const isRoot = (st) => roots.some((r) => st === r || (r.length >= 5 && st.startsWith(r)));
    // "That one change doubled my speed" is first-hand too; the listed verbs keep the stricter "I … tested" form,
    // so "built into my editor" is not "I built".
    const firstHand = (x, i) => x.tokens.slice(Math.max(0, i - 3), i).some((t) => FIRST_PERSON.has(t))
      || (!listed && FIRST_PERSON.has(x.tokens[i + 1]));
    // "How I Saved a 3-Month Emergency Fund" names the method the video teaches. Only a contradiction counts against it.
    const howTo = /\bhow\s+$/i.test(text.slice(0, m.index));
    const negated = (x, i) => x.tokens.slice(Math.max(0, i - 4), i).some((t) => NEGATORS.has(t));
    const objects = new Set([...copyStems].filter((st) => !isRoot(st)));
    // "I haven't grown big heirlooms like Brandywine", "I've never used one of those electric sharpeners".
    const refusals = sentences.filter((x) => x.stems.some((st, i) => (isRoot(st) || TRIAL_ROOTS.includes(st)) && firstHand(x, i) && negated(x, i))
      && (x.stems.some(isRoot) ? true : x.stems.some((st) => objects.has(st))));
    const hits = sentences.filter((x) => x.stems.some((st, i) => isRoot(st) && firstHand(x, i) && !negated(x, i)));
    // A refusal wins when it names something the copy names that no first-hand statement does.
    // The object must be distinctive: "Brandywine" said once, not "pots" said throughout.
    const refusal = refusals.find((r) => !hits.length || [...objects].some((o) => r.stems.includes(o)
      && (index.df.get(o) || 0) <= 1 && !hits.some((h) => h.stems.includes(o))));
    if (refusal) {
      flags.push(flag('error', 'experience-contradicted', field, m[0],
        `"${m[0]}" is a first-person claim, but the video says "${refusal.text.trim()}"`, { evidence: [refusal.id] }));
      continue;
    }
    if (!hits.length && !howTo) {
      const mentions = index.docs.filter((d) => d.stems.some(isRoot));
      const why = mentions.length
        ? `the video only says "${last}" about something else, never that you did it.`
        : `the video never talks about having ${last} anything.`;
      flags.push(flag('warning', 'experience-unverified', field, m[0],
        `"${m[0]}" is a first-person claim, but ${why}`, { evidence: mentions.slice(0, 2).map((d) => d.segment.id) }));
    }
  }
}

// ---------- fixes ----------
// A fix swaps one token (a comparison rewrites the title) and checkCopy keeps it only if the fixed copy clears the flag.

const UNIT_ORDER = ['year', 'month', 'week', 'day', 'hour', 'minute', 'second'];
const capitalise = (w) => w[0].toUpperCase() + w.slice(1);
const caseLike = (word, like) => (like.length > 1 && like === like.toUpperCase() ? word.toUpperCase() : /^[A-Z]/.test(like) ? capitalise(word) : word);

/** "in 2 Hours" -> "in 2 Days" when the video says it takes about two days. `m` is a DURATION, HYPHEN_DURATION or LONGEVITY match. */
function durationFix(m, seconds) {
  const unit = UNIT_ORDER.find((u) => seconds >= UNIT_SECONDS[stem(u)] && seconds % UNIT_SECONDS[stem(u)] === 0);
  if (!unit) return undefined;
  const n = seconds / UNIT_SECONDS[stem(unit)];
  // A digit can run straight into its unit ("10min"); a word can't ("one" is not in "someone").
  const end = /^\d/.test(m[1]) ? '(?![0-9])' : '(?![a-z0-9])';
  const at = m[0].toLowerCase().search(new RegExp(`(^|[^a-z0-9])${m[1].toLowerCase()}${end}`));
  const from = m[0].slice(at).replace(/^[^A-Za-z0-9]/, '');
  const original = from.slice(0, from.toLowerCase().indexOf(m[2].toLowerCase(), m[1].length) + m[2].length);
  // Keep the copy's own form: "10-Minute", "10 Minute" and "10min" stay an adjective, "in 2 Hours" a plural.
  const sep = original.slice(m[1].length, original.length - m[2].length);
  const sameUnit = stem(m[2]) === stem(unit);
  const abbreviated = sameUnit && !/^(?:second|minute|hour|day|week|month|year)s?$/i.test(m[2]);
  // "Under 10 Minute Oil Change": a singular unit after a number other than one is an adjective too.
  const claimedN = /^an?$/i.test(m[1]) ? 1 : parseNumber(m[1]);
  const adjective = m.adjective || (claimedN !== 1 && /^(?:second|minute|hour|day|week|month|year)$/i.test(m[2]));
  const word = abbreviated ? m[2] : adjective || n === 1 ? unit : `${unit}s`;
  const to = `${formatNumberLike(n, m[1])}${sep || (abbreviated ? '' : ' ')}${caseLike(word, m[2])}`;
  return { label: `Use ${to}`, from: original, to };
}

const priceStep = (v) => (v < 20 ? 5 : v < 100 ? 10 : v < 1000 ? 50 : 500);

/**
 * "Under $20" -> "Under $30" when the cheapest thing in the video costs $25; "Over $500" -> "Over $100" when the dearest
 * costs $150; "$50" -> the nearest price the video says.
 */
function priceFix(m, isCeiling, isFloor, amount, prices) {
  if (!prices.length) return undefined;
  let target;
  if (isCeiling) {
    const min = Math.min(...prices.map((p) => p.value));
    target = (Math.floor(min / priceStep(min)) + 1) * priceStep(min);
  } else if (isFloor) {
    const max = Math.max(...prices.map((p) => p.value));
    target = Math.floor(max / priceStep(max)) * priceStep(max);
    if (!target) return undefined;
  } else {
    target = prices.reduce((a, p) => (Math.abs(p.value - amount) < Math.abs(a.value - amount) ? p : a)).value;
  }
  const from = m[0].slice(m[0].indexOf('$')).replace(/\+$/, '').trim(); // "$500+" keeps its "+"
  const fmt = (v) => v.toLocaleString('en-US', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const to = m[3] ? `$${+(target / 1000).toFixed(1)}${m[3]}` : `$${fmt(target)}`;
  return { label: `Use ${to}`, from, to };
}

// Strong words that can go without breaking the sentence: "The Ultimate Guide" -> "The Guide", "5 Proven Tips" -> "5 Tips".
// "Never", "every" or "secret" carry the meaning, so they are left to the creator.
const REMOVABLE = new Set(['best', 'ultimate', 'perfect', 'proven', 'fastest', 'cheapest', 'easiest', 'guaranteed', 'instantly']);

function removal(text, word) {
  if (!REMOVABLE.has(word)) return undefined;
  const m = String(text).match(new RegExp(`(^|[^A-Za-z0-9-])(${word})(?![A-Za-z0-9-])`, 'i'));
  return m ? { label: `Remove "${m[2]}"`, from: m[2], to: '' } : undefined;
}

// "my personal best", "at best", "do your best": the word names a record, a limit or an effort, and claims nothing.
const POSSESSIVES = new Set(['my', 'your', 'his', 'her', 'our', 'their']);
const EFFORT_VERBS = new Set(['do', 'does', 'did', 'doing', 'try', 'tries', 'tried', 'trying']);
function namesNotClaims(word, tokens, i) {
  if (word !== 'best' && word !== 'worst') return false;
  const before = tokens[i - 1];
  return before === 'personal' || before === 'at' || (POSSESSIVES.has(before) && EFFORT_VERBS.has(tokens[i - 2]));
}

/** "Is it the fastest method? No.": a question the video answers no to on the spot. */
function answeredNo(sentences, k) {
  const next = sentences[k + 1];
  return /\?\s*$/.test(sentences[k].text) && !!next && (NEGATORS.has(next.tokens[0]) || next.tokens[0] === 'nope');
}

function checkAbsolutes(text, field, index, flags) {
  const lower = ` ${String(text).toLowerCase()} `;
  for (const word of ABSOLUTE_WORDS) {
    const pattern = new RegExp(`[^a-z0-9#]${word.replace('#', '\\#')}[^a-z0-9]`);
    if (!pattern.test(lower)) continue;
    const parts = word.split(' ').map(stem);
    const hits = index.docs.filter((d) => parts.every((p) => d.stems.includes(p))).map((d) => d.segment.id);
    const single = parts.length === 1 ? parts[0] : null;
    // "I'm not going to promise you'll lose weight" is the opposite of "Guaranteed Weight Loss".
    const refusal = refusedClaim(index, ABSOLUTE_SYNONYMS[word]);
    if (refusal) {
      flags.push(flag('error', 'absolute-contradicted', field, word,
        `The copy says "${word}", but the video says "${refusal.said}".`, { evidence: [refusal.segmentId], suggestion: removal(text, word) }));
      continue;
    }
    // "C is the one everyone struggles with" backs "Every Beginner Struggles": the same claim, about the same thing.
    if (word === 'every' && everyoneSays(index, text)) {
      flags.push(flag('info', 'absolute-in-transcript', field, word, `You make the same claim in the video. Check it's about the same people.`));
      continue;
    }
    if (single && hits.length) {
      const all = index.sentences.flatMap((x, k) => x.stems.map((s, i) => (s === single ? { x, i, k } : null)).filter(Boolean));
      const uses = all.filter(({ x, i }) => !namesNotClaims(word, x.tokens, i));
      // "My personal best is thirty-eight" uses the word without making the claim, so it backs nothing.
      if (!uses.length) {
        const said = all[0].x.tokens.slice(Math.max(0, all[0].i - 2), all[0].i + 1).join(' ');
        flags.push(flag('warning', 'absolute-claim', field, word,
          `"${word}" is a strong claim the video never makes. It only says "${said}", which is not the same claim.`, { suggestion: removal(text, word) }));
        continue;
      }
      // "It's not perfect" is the opposite of "Perfect", and so is "Is it the fastest method? No."
      const denial = (u) => (u.x.tokens.slice(Math.max(0, u.i - 2), u.i).some((t) => NEGATORS.has(t))
        ? u.x.tokens.slice(Math.max(0, u.i - 2), u.i + 1).join(' ')
        : answeredNo(index.sentences, u.k) ? `${u.x.text} ${index.sentences[u.k + 1].text}` : null);
      if (uses.every(denial)) {
        const said = denial(uses[0]);
        // The video says the opposite, so this blocks, as the labelling guide says a contradiction does.
        flags.push(flag('error', 'absolute-contradicted', field, word,
          `The copy says "${word}", but the video says "${said}".`, { evidence: [...new Set(uses.map((u) => u.x.id))].slice(0, 3), suggestion: removal(text, word) }));
        continue;
      }
      // "every day" in the video does not back "Every Analyst": a quantifier is only supported over the same thing.
      if (word === 'every') {
        const scope = scopeAfter(tokenize(text), 'every');
        if (scope && !uses.some(({ x, i }) => x.stems.slice(i + 1, i + 4).includes(scope))) {
          const said = uses[0].x.tokens.slice(uses[0].i, uses[0].i + 3).join(' ');
          flags.push(flag('warning', 'absolute-claim', field, word,
            `The video says "${said}", which is not a claim about every ${asWritten(text, [scope])[0]}.`, { evidence: hits.slice(0, 3) }));
          continue;
        }
      }
    }
    if (hits.length) {
      flags.push(flag('info', 'absolute-in-transcript', field, word,
        `You say "${word}" in the video too. Check it's about the same thing.`, { evidence: hits.slice(0, 3) }));
    } else {
      flags.push(flag('warning', 'absolute-claim', field, word,
        `"${word}" is a strong claim the video never makes. A specific, checkable claim usually earns more trust.`, { suggestion: removal(text, word) }));
    }
  }
}

/** A negated statement of the same claim in other words: "not going to promise" for "guaranteed". */
function refusedClaim(index, synonyms) {
  if (!synonyms) return null;
  for (const d of index.docs) {
    for (let i = 0; i < d.stems.length; i++) {
      if (!synonyms.includes(d.stems[i])) continue;
      const before = d.tokens.slice(Math.max(0, i - 4), i);
      if (before.some((t) => NEGATORS.has(t))) return { said: [...before, d.tokens[i]].join(' '), segmentId: d.segment.id };
    }
  }
  return null;
}

/** "everyone struggles with" in the video, for copy that says "Every … Struggles". */
function everyoneSays(index, text) {
  const claim = new Set(tokenize(text).filter(isContentToken).map(stem));
  return index.docs.some((d) => d.tokens.some((t, i) => (t === 'everyone' || t === 'everybody')
    && d.stems.slice(i + 1, i + 4).some((s) => claim.has(s) && !PACKAGING_WORDS.has(s))));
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

// "Em" (E minor), "cm" and "2x" are too short or too numeric to say a subject is missing; when the video says them,
// they still count as covered.
const isSubjectToken = (t) => isContentToken(t) && t.length > 2 && !/^\d/.test(t);

export function coverage(text, index) {
  const terms = [...new Set(tokenize(text).filter(isContentToken).map(stem))].filter((t) => !PACKAGING_WORDS.has(t));
  const subject = new Set(tokenize(text).filter(isSubjectToken).map(stem));
  const found = terms.filter((t) => index.df.has(t));
  const missing = terms.filter((t) => !index.df.has(t) && subject.has(t));
  const counted = found.length + missing.length;
  return { found, missing, ratio: counted ? found.length / counted : 1 };
}

/** Stems as the copy writes them, for messages people read: "templ" is shown as "temples". */
function asWritten(text, stems) {
  const tokens = tokenize(text);
  return stems.map((st) => tokens.find((t) => stem(t) === st) || st);
}

function checkComparisons(text, field, index, flags) {
  const found = findComparison(text, field, index, { prices: pricesIn(index) });
  if (!found) return;
  const { severity, code, match, message, removable, suggestion, ...extra } = found;
  flags.push(flag(severity, code, field, match, message,
    { ...extra, suggestion: suggestion || (severity === 'error' && field === 'thumbnail' ? removal(text, removable) : undefined) }));
}

/** Check one piece of packaging copy (a title or thumbnail text) against the transcript. */
export function checkCopy(text, index, field = 'title', { fixes = true } = {}) {
  const flags = [];
  if (!String(text || '').trim() || !index.docs.length) return { flags, evidence: [], coverage: { found: [], missing: [], ratio: 1 } };
  let rest = checkPrices(text, field, index, flags);
  rest = checkDurations(rest, field, index, flags);
  rest = checkLongevity(rest, field, index, flags);
  checkQuantities(rest, field, index, flags, text);
  checkExperience(text, field, index, flags);
  checkAbsolutes(text, field, index, flags);
  checkComparisons(text, field, index, flags);
  const cov = coverage(text, index);
  // "NO FOUNDATION" over a video that skips foundation says what the video says.
  const ruledOut = new Set(tokenize(text).flatMap((t, i, all) => (i && NEGATORS.has(all[i - 1]) ? [stem(t)] : [])));
  const setAside = cov.found.filter((st) => index.setAside?.has(st) && !ruledOut.has(st));
  if (setAside.length) {
    const where = index.sentences.find((x) => x.setAside && x.stems.some((st) => setAside.includes(st)));
    flags.push(flag('error', 'off-topic-set-aside', field, setAside.join(', '),
      `The video sets this aside: "${where.text.trim()}"`, { evidence: [where.id] }));
  }
  const missing = asWritten(text, cov.missing).join(', ');
  if (cov.missing.length && cov.ratio < 0.5) {
    flags.push(flag('warning', 'off-transcript', field, cov.missing.join(', '),
      `Most key words here (${missing}) never come up in the video.`));
  } else if (cov.missing.length) {
    flags.push(flag('info', 'off-transcript', field, cov.missing.join(', '),
      `Not mentioned in the video: ${missing}.`));
  }
  settleUnheard(index, flags);
  if (fixes) verifyFixes(text, index, field, flags);
  return { flags, evidence: rankEvidence(text, index), coverage: cov };
}

/**
 * In a vlog, gaming or comedy video most of what happens is never narrated, so unused words and unspoken "I did"
 * claims are notes, not things to check. A flag with `ask` rests only on the transcript not saying something. In a vlog that isn't enough to block: the
 * flag becomes a question. What the video says against the copy still blocks.
 */
function settleUnheard(index, flags) {
  for (const f of flags) {
    if (index.format === 'vlog' && f.ask) Object.assign(f, { severity: 'warning', message: f.ask });
    if (index.format === 'vlog' && f.severity === 'warning' && UNTELLING_IN_VLOGS.has(f.code)) f.severity = 'info';
    delete f.ask;
  }
}

/**
 * Keeps a suggested fix only when it works: the fixed copy has fewer flags of that rule and no new unsupported claim.
 * A fix that trades one broken promise for another is worse than none.
 */
function verifyFixes(text, index, field, flags) {
  const count = (fs, code) => fs.filter((g) => g.code === code).length;
  const errors = new Set(flags.filter((g) => g.severity === 'error').map((g) => g.code));
  for (const f of flags) {
    if (!f.suggestion) continue;
    // One click is for copy the video contradicts. Where support is only unclear, the creator decides.
    if (f.severity !== 'error') { delete f.suggestion; continue; }
    const fixed = applySuggestion(text, f.suggestion);
    // Removing a word must leave something that still reads as a title: "Results Guaranteed!" is not fixed by "Results!".
    const reads = fixed && (f.suggestion.to || tokenize(fixed).length >= 2);
    const after = reads && fixed !== text ? checkCopy(fixed, index, field, { fixes: false }).flags : null;
    if (!after || count(after, f.code) >= count(flags, f.code) || after.some((g) => g.severity === 'error' && !errors.has(g.code))) {
      delete f.suggestion;
      continue;
    }
    f.suggestion.text = fixed;
  }
}
