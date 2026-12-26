// Offline titles for videos that show more than they say: vlogs, gaming, comedy, reactions, Shorts. Lesson templates
// ("How to Get Better …", "My Step-by-Step … Setup") promise a lesson these videos aren't, so every option here is made
// of the creator's own words: what they set out to do, what goes wrong, and how it ends.

import { STOPWORDS, contentStems, jaccard } from '../../shared/text.js';
import { indexTranscript, checkCopy } from '../../shared/claims.js';
import { peopleIn } from '../../shared/imagePrompt.js';

const MAX_TITLE = 70;
const CUES = /\[[^\]]*\]|\([^)]*\)|♪[^♪]*♪|♪/g; // [Music], (laughs)
const STAMP = /^\s*[[(]?(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?[\])]?\s*[-–:]?\s*/;
const CUE_LINE = /-->/;

// Sounds a sentence starts or ends with that a title doesn't need. "No" and "wait" stay: they carry the moment.
const LEAD = /^(?:(?:um+|uh+|er+|hmm+|okay|ok|so|and|but|well|like|yeah|yep|alright|all right|right|anyway|basically|honestly|literally|actually|guys|hey|hi|hello|now|then|because|cause|look at (?:this|that)|oh(?= (?:okay|so|and|but|yeah|my god)\b))[\s,]+)+/i;
const TAIL = /[\s,]+(?:um+|uh+|okay|ok|like|so|and|but|yeah|you know|i guess|i think|or something|or whatever|right|bye|look|guys|let's go|so fine|which)$/i;
// Words a new thought starts with, in captions that carry no punctuation and wrap anywhere.
const STARTS = /^(?:okay|ok|so|but|and|oh|wow|alright|anyway|yeah|wait|because|then|nope|i|we|he|she|they|there's|(?:i|we|he|she|they|it|that)'(?:m|s|re|ve|d|ll))$/i;

const PREMISE = /\b(?:just got|today|tonight|we're|we are|i'm|i am|gonna|going to|let's|get ready|day \w+(?:[ -]\w+)? of|challenge|trying|reacting|only|every|until|without|rule|i've|see if|night|first time)\b/i;
const TROUBLE = /\b(?:no|not|never|lost|lose|losing|losses|fail|failed|broke|broken|ruined|wrong|worst|hate|missed|miss|gone|stuck|late|closed|hurts?|burnt|burned|dropped|died|dead|panic|scared|can't|couldn't|won't|didn't|nope|terrible|awful|regret|mistake|sorry|stop|help|why|stain|hungry|tired)\b/i;
const FEELING = /\b(?:finally|actually|completely|absolutely|really|so|love|insane|best|worst|wow|crazy|swear|wait|cannot|made it|did it|won|worth|cry|crying|laughing|happy|proud|owe|deserve|perfect)\b/i;
const FIRST = /\b(?:i|i'm|i've|i'd|i'll|we|we're|we've|my|our|me|us)\b/i;
// Lines about the recording rather than the video, and lines that only make sense while pointing at something.
const HOUSEKEEPING = /\b(?:subscribe|like and|comment|link in|sponsor|bell icon|notification|my channel|this video|last video|see you|say hi|hold on|thanks for|thank you for)\b/i;
const POINTING = /^(?:(?:look|this|that|these|those|here|there|it|it's|that's|this is|and this)\b\W*)+(?:\w+\W*)?$/i;
// A line that stops here was cut off: "just gonna leave the", "and then we".
const DANGLING = new Set(['a', 'an', 'the', 'to', 'of', 'and', 'or', 'but', 'with', 'for', 'at', 'in', 'on', 'from', 'by', 'is', 'are', 'was',
  'were', 'my', 'your', 'our', 'their', 'his', 'her', 'its', "it's", "i'm", "we're", 'i', 'we', 'he', 'she', 'they', 'if', 'as', 'than', 'very',
  'really', 'because', 'that', 'gonna', 'just', 'like', 'some', 'every', "that's", "there's", 'have', 'has', 'be', 'can', 'who', 'which', 'when']);

// "I'm not doing foundation it's too humid": captions drop the comma a title needs. Not after words that carry on into
// the next clause ("tell me if I'm wrong", "she said it's fine").
const RUN_ON = /(\S+\s+\S+)\s+(?=(?:i'm|we're|it's|that's|he's|she's|they're|there's|these (?:are|were)|this is)\b)/gi;
const CARRIES_ON = /\b(?:that|if|when|think|know|said|says|saying|say|because|like|and|so|but|what|why|how|where|who|sure|mean|means|hope|guess|until|than|believe|feel|swear|or|as|while|since|though|now|see|the|a|one|all|yes|no|oh|wait)$/i;
const withCommas = (t) => t.replace(RUN_ON, (m, before) => (CARRIES_ON.test(before) || /[,;:]$/.test(before) ? m : `${before}, `));

const wordsOf = (t) => t.split(/\s+/).filter(Boolean);

function trimmed(line) {
  let s = line.replace(CUES, ' ').replace(/[‘’]/g, "'").replace(/[“”"]/g, '').replace(/\s+/g, ' ').trim();
  for (let before = null; before !== s;) { before = s; s = s.replace(LEAD, '').replace(TAIL, '').replace(/^[\s,.;:–-]+|[\s,.;:–-]+$/g, ''); }
  return s;
}

/** Unpunctuated captions as thoughts: a break before a word that starts one, unless the words before it carry on into it. */
function clauses(text) {
  const parts = [[]];
  for (const word of wordsOf(text)) {
    const part = parts[parts.length - 1];
    const before = part[part.length - 1] || '';
    if (part.length >= 3 && STARTS.test(word) && !CARRIES_ON.test(before) && whole(part) && !STARTS.test(before)) parts.push([word]);
    else part.push(word);
  }
  return parts.map((p) => p.join(' '));
}

/** The video split into things said, in order. Uses punctuation when there is some, else the lines as pasted. */
export function thoughts(transcript, segments) {
  const all = segments.map((s) => s.text).join(' ');
  const stops = (all.match(/[.!?](?:\s|$)/g) || []).length;
  let parts;
  if (stops >= 2 && wordsOf(all).length / stops <= 30) parts = all.split(/(?<=[.!?])\s+/);
  else {
    // Caption lines wrap at a width, so their ends mean nothing; lines someone typed end where the thought does.
    const lines = String(transcript || '').split(/\r?\n/).filter((l) => l.trim());
    const captions = CUE_LINE.test(transcript) || lines.filter((l) => STAMP.test(l)).length >= lines.length * 0.3;
    parts = captions || lines.length < 2 ? clauses(all.replace(CUES, ' ')) : lines;
  }
  const out = parts.map(trimmed).filter(Boolean);
  return out.map((text, i) => ({ text, at: out.length > 1 ? i / (out.length - 1) : 0 }));
}

const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const ONES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const COMPOUND = new RegExp(`\\b(${Object.keys(TENS).join('|')})[\\s-](${ONES.join('|')})\\b`, 'gi');
const TEN_WORD = new RegExp(`\\b(${Object.keys(TENS).join('|')})\\b`, 'gi');
/** "twenty four hours" -> "24 hours", as a title writes it. Small numbers stay words. */
const digits = (t) => t.replace(COMPOUND, (_, a, b) => String(TENS[a.toLowerCase()] + ONES.indexOf(b.toLowerCase()) + 1)).replace(TEN_WORD, (w) => String(TENS[w.toLowerCase()]));

const SMALL = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
/** Title case that keeps capitals a word already has inside it: "GRWM", "iPhone", "DIY". */
function headline(text) {
  return wordsOf(digits(withCommas(text))).map((w, i) => {
    if (/[A-Z]/.test(w.slice(1))) return w;
    if (/^[ap]m,?$/i.test(w)) return w.toUpperCase();
    if (i && SMALL.has(w.toLowerCase())) return w.toLowerCase();
    return w.replace(/[a-z]/i, (c) => c.toUpperCase());
  }).join(' ');
}

const whole = (words) => words.length > 0 && !DANGLING.has(words[words.length - 1].toLowerCase().replace(/[^a-z']/g, ''));
const meaning = (words) => words.filter((w) => !STOPWORDS.has(w.toLowerCase().replace(/[^a-z0-9']/g, ''))).length;

/** Lines worth quoting, best first. `score` says what makes one better for the option at hand. */
function quotable(said, { min, max, score }) {
  const seen = new Set();
  return said.map((t) => ({ ...t, words: wordsOf(t.text) }))
    .filter((t) => t.words.length >= min && t.words.length <= max && whole(t.words) && !HOUSEKEEPING.test(t.text) && !POINTING.test(t.text)
      && !seen.has(t.text.toLowerCase()) && seen.add(t.text.toLowerCase()))
    .map((t) => ({ ...t, score: score(t) + Math.min(meaning(t.words), 4) * 0.5 + (FEELING.test(t.text) ? 1 : 0) + (FIRST.test(t.text) ? 1 : 0) }))
    .sort((a, b) => b.score - a.score || a.at - b.at);
}

// "so today we are only eating orange food…" is about eating only orange food: the run-up goes.
const RUN_UP = /^(?:(?:so|today|tonight|okay|and|we're|we are|i'm|i am|i|we|gonna|going to|let's|just|want to|wanna|have to|the (?:rule|plan|challenge)(?: today)? is|rule today is|in this (?:one|video)|you lot|can we)\s+)+/i;
// The surest signs that a line says what the video is.
const PLAN = /\b(?:day \w+(?:[ -]\w+)? of|only|until|without|see if|get ready|challenge|hours?|every|just got|first time|talk about)\b/i;
const CLAUSE_END = /\s+(?:because|but|so|which|cause|and then|and um|I know|you know)\b.*$/i;

/** At most ten words, ending where a phrase can end. */
function cut(words) {
  const at = words.findIndex((w, i) => i >= 5 && /^(?:my|he|she|they)$/i.test(w) && whole(words.slice(0, i)));
  const kept = words.slice(0, at > 0 && at <= 10 ? at : 10);
  while (kept.length > 1 && !whole(kept)) kept.pop();
  return kept;
}

/** What the creator says they are doing, from the first part of the video, best first. */
function premises(said) {
  return said.filter((t) => t.at <= 0.4 && !HOUSEKEEPING.test(t.text) && !/^(?:she|he|they|her|his|their)\b/i.test(t.text))
    .map((t) => {
      const kept = t.text.replace(CLAUSE_END, '');
      const all = wordsOf(trimmed(kept.replace(RUN_UP, '')));
      const words = all.length > 12 ? cut(all) : all;
      const text = words.join(' ');
      return { text, words, at: t.at, says: PREMISE.test(kept), score: Math.min(meaning(words), 6) - t.at * 3 + (PLAN.test(kept) ? 2 : 0) };
    })
    .filter((t) => t.says && t.words.length >= 3 && t.words.length <= 12 && meaning(t.words) >= 2 && whole(t.words) && !POINTING.test(t.text))
    .sort((a, b) => b.score - a.score || a.at - b.at);
}

const UNTITLED = /^(?:untitled(?: video)?|new project|idea from.*|)$/i;
const quote = (t) => `“${headline(t.text)}”`;
const same = (a, b) => jaccard(contentStems(a), contentStems(b)) >= 0.5;

/** The first `n` lines that don't say what one in `taken` says; they join `taken`. */
function take(list, n, taken) {
  const out = [];
  for (const t of list) {
    if (out.length >= n) break;
    if (taken.some((x) => x === t.text || same(x, t.text))) continue;
    out.push(t);
    taken.push(t.text);
  }
  return out;
}

/** A few words of the subject for a thumbnail, ending where a phrase does: "Day 30", not "Day 30 of Teaching". */
function short(subject) {
  const head = subject.split(/[:,]|\s(?:of|for|to|with|in|on|at|from|until|without)\s/i)[0].trim();
  const words = wordsOf(head);
  return words.length >= 2 && words.length <= 4 && whole(words) ? words.join(' ') : '';
}

/** The text up to a length, ending at a word that can end it. */
function within(text, max) {
  if (text.length <= max) return text;
  const words = wordsOf(text);
  while (words.length > 1 && (words.join(' ').length > max || !whole(words))) words.pop();
  return words.join(' ').slice(0, max);
}

const MIN_TITLE = 10; // the shortest title the app accepts
const TAKES = 3; // how many different lines each option has before a new take repeats one

/** Title, thumbnail text and reason for one option. Two options never quote the same line while there are enough. */
export function ownWordsCopy({ project, segments, angle, variation }) {
  const index = indexTranscript(segments, { format: 'vlog' });
  const flagged = (text, field) => checkCopy(text, index, field, { fixes: false }).flags.some((f) => f.severity !== 'info');
  const said = thoughts(project.transcript, segments);
  const starts = premises(said).filter((t) => !flagged(headline(t.text), 'title'));
  const given = project.topic?.trim() || (UNTITLED.test(project.title?.trim() || '') ? '' : project.title.trim());
  const subject = within(given ? headline(given) : starts[0] ? headline(starts[0].text) : '', MAX_TITLE);

  const lines = said.filter((t) => !flagged(headline(t.text), 'title'));
  const scarce = said.length < 8; // a Short may have four lines in it, so two words will do there
  const taken = [subject, ...(scarce ? [] : starts.slice(0, 2).map((t) => t.text))].filter(Boolean);
  const line = { min: scarce ? 2 : 3, max: 9 };
  const together = (t) => `${subject}: ${quote(t)}`;
  const beside = subject ? lines.filter((t) => together(t).length <= MAX_TITLE && !same(subject, t.text)) : lines;
  const ranked = {
    problem: quotable(lines, { ...line, score: (t) => (TROUBLE.test(t.text) ? 4 : -4) + (t.at > 0.1 ? 1 : 0) }),
    outcome: quotable(lines, { ...line, score: (t) => t.at * 4 }),
    proof: quotable(beside, { ...line, score: (t) => t.at * 2 + (TROUBLE.test(t.text) ? 1 : 0) })
  };
  // Every option gets its best line before any option gets a second one.
  const quotes = { problem: [], outcome: [], proof: [] };
  for (let round = 0; round < TAKES; round++) for (const key of scarce ? ['outcome', 'problem', 'proof'] : ['proof', 'outcome', 'problem']) quotes[key].push(...take(ranked[key], 1, taken));
  const chosen = quotes[angle.key][variation % (quotes[angle.key].length || 1)] || null;

  const titles = Object.values(quotes).flat().map((t) => t.text);
  const shouts = quotable(said.filter((t) => !titles.includes(t.text) && !flagged(headline(t.text), 'thumbnail')),
    { min: 2, max: 4, score: (t) => (TROUBLE.test(t.text) ? 1 : 0) + (/[!?]$/.test(t.text) ? 1 : 0) });
  const slot = { outcome: 0, problem: 1, proof: 2 }[angle.key];

  const plain = subject || (chosen ? quote(chosen) : said[0] ? headline(cut(wordsOf(said[0].text)).join(' ')) : 'My Latest Video');
  let copy;
  if (angle.key === 'proof' && subject) {
    // What the video is, with a line that gives the reason to click; then on its own; then with another line.
    const [first, ...rest] = quotes.proof.map(together);
    const others = starts.slice(given ? 0 : 1).map((t) => headline(t.text)).filter((t) => !same(t, subject));
    const forms = [first, subject, ...rest, ...others].filter(Boolean);
    copy = { title: forms[variation % forms.length],
      rationale: 'Says plainly what you set out to do, close to how you put it yourself.' };
  } else if (chosen) {
    copy = { title: quote(chosen), rationale: angle.key === 'problem'
      ? 'Leads with a moment you said out loud, with no set-up, so viewers want to know what happened.'
      : 'Quotes a line from later in the video, so the title hints at how it turns out in your own words.' };
  } else {
    copy = { title: plain, rationale: 'Says plainly what the video is. There are too few spoken lines to quote, so make this one your own.' };
  }
  if (copy.title.length < MIN_TITLE) {
    const more = lines.map(quote).find((q) => q !== copy.title && !same(q, copy.title));
    copy.title = more ? `${copy.title}, ${more}` : `${copy.title}, Caught on Camera`;
  }

  // Three options, three different thumbnails, while the video has the words for it.
  const words = [...shouts.map((t) => headline(t.text)), short(plain.replace(/[“”]/g, '')),
    ...Object.values(quotes).flat().filter((t) => t.words.length <= 4 && !copy.title.includes(headline(t.text))).map((t) => headline(t.text))];
  const every = [...new Set(words.filter(Boolean).map((w) => w.toUpperCase()))];
  // A thumbnail that repeats its title says nothing new.
  const fresh = every.filter((w) => !copy.title.toUpperCase().includes(w));
  const pool = fresh.length ? fresh : every;
  const thumbnailText = pool[(slot + variation * 3) % (pool.length || 1)] || wordsOf(plain.replace(/[“”]/g, '')).slice(0, 3).join(' ').toUpperCase();
  const scene = given || starts[0]?.text || '';
  return { ...copy, thumbnailText: within(thumbnailText, 40), scene: scene && !peopleIn(scene) ? scene : 'an everyday place that suits the video' };
}
