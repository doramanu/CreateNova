// Deterministic, offline text provider. It reads facts out of the transcript (quantities, prices,
// whether a mistake is discussed) and fills angle templates with them, so demo output is grounded
// and repeatable. It is a stand-in for a model, not a replacement for one.

import { tokenize, stem, parseNumber, isContentToken, looksPlural, titleCase, STOPWORDS } from '../../shared/text.js';
import { indexTranscript, rankEvidence, quantitiesFor, pricesInText, withoutPrices } from '../../shared/claims.js';
import { findComparison } from '../../shared/comparisons.js';
import { ownWordsCopy } from './ownWords.js';
import { ProviderError } from '../lib/errors.js';
import { summarizePatterns, analyzeTitle, PATTERN_LABEL } from '../../shared/patterns.js';

// Words that make poor topics on their own: verbs and fillers a transcript uses for everything.
const WEAK_TOPIC = new Set(['make', 'made', 'want', 'need', 'take', 'takes', 'use', 'try', 'know', 'show', 'today', 'video',
  'thing', 'anything', 'something', 'everything', 'probably', 'still', 'start', 'pick', 'grab', 'leave', 'let', 'put',
  'change', 'changes', 'fix', 'fixes', 'help', 'works', 'work', 'cost', 'costs', 'look', 'looking', 'using', 'used', 'nope', 'wow',
  'coming', 'back']);

const topicWord = (t) => isContentToken(t) && !WEAK_TOPIC.has(t) && !NOT_A_THING.has(stem(t)) && t.length > 2;

/** The video's subject when the brief leaves the topic empty: its most repeated two-word phrase, else word. */
function inferTopic(segments) {
  const pairs = new Map();
  const words = new Map();
  for (const s of segments) {
    // Phrases never span a clause: "spend anything, try these" is not a topic.
    for (const clause of s.text.split(/[.,;:!?()]+/)) {
      const toks = tokenize(clause);
      toks.forEach((t, i) => {
        if (!topicWord(t)) return;
        words.set(stem(t), { word: t, n: (words.get(stem(t))?.n || 0) + 1 });
        if (i + 1 < toks.length && topicWord(toks[i + 1]) && stem(t) !== stem(toks[i + 1])) {
          const key = `${t} ${toks[i + 1]}`;
          pairs.set(key, (pairs.get(key) || 0) + 1);
        }
      });
    }
  }
  const best = (m, score) => [...m.entries()].sort((a, b) => score(b[1]) - score(a[1]) || a[0].localeCompare(b[0]))[0];
  const pair = best(pairs, (n) => n);
  if (pair && pair[1] >= 2) return pair[0];
  return best(words, (w) => w.n)?.[1].word || 'your video';
}

// Numbers a creator measures with rather than counts ("20 minutes", "100 grams", "four sets of").
const NOT_A_THING = new Set(['second', 'minute', 'hour', 'day', 'week', 'month', 'year', 'time', 'gram', 'pound', 'degree',
  'percent', 'dollar', 'set', 'round', 'step', 'way', 'kind', 'type'].map(stem));

export function analyzeTranscript(segments, project) {
  const text = segments.map((s) => s.text).join(' ');
  const lower = text.toLowerCase().replace(/[‘’]/g, "'");
  // Read the way the checker reads them: "$1,200" is twelve hundred dollars, not $1.
  const prices = pricesInText(text);

  // "three budget microphones" -> { n: 3, phrase: 'budget microphones' }
  const facts = [];
  const toks = tokenize(withoutPrices(text));
  toks.forEach((t, i) => {
    const n = parseNumber(t);
    if (n === null || n < 2 || n > 100) return;
    const window = [];
    for (let j = i + 1; j <= i + 3 && j < toks.length; j++) {
      if (STOPWORDS.has(toks[j]) || parseNumber(toks[j]) !== null) break;
      window.push(toks[j]);
      if (looksPlural(toks[j])) { facts.push({ n, phrase: window.join(' '), nounStem: stem(toks[j]) }); break; }
    }
  });
  const nounFreq = (st) => tokenize(text).filter((t) => stem(t) === st).length;
  const fact = facts.filter((f) => !NOT_A_THING.has(f.nounStem) && nounFreq(f.nounStem) >= 2).sort((a, b) => b.n - a.n)[0] || null;
  // A "which one?" comparison only fits when the video walks through the items one by one ("the first mic").
  // …and the checker agrees it is one: two tyre levers used together are not a choice.
  const index = indexTranscript(segments);
  const enumerated = !!fact && quantitiesFor(index, fact.nounStem).some((q) => q.kind === 'ordinal')
    && !findComparison(`Which ${fact.phrase.split(' ').pop()} Is Worth It?`, 'title', index, { prices: [] });

  // Only claim "I tested" when the creator says so in the first person.
  const did = (re) => new RegExp(`\\b(?:i|i'm|i've|we|we're|we've)\\s+(?:\\w+\\s+)?${re.source}`).test(lower);
  return {
    topic: titleCase(project.topic?.trim() || inferTopic(segments)),
    priceCeiling: prices.length ? Math.ceil(Math.max(...prices) / 10) * 10 : null,
    fact,
    enumerated,
    hasMistake: /\b(mistake|mistakes|wrong|avoid)\b/.test(lower),
    verb: did(/test(ed|ing)\b/) ? 'Tested' : did(/compar(ed|ing)\b/) ? 'Compared' : did(/(tried|trying)\b/) ? 'Tried' : null
  };
}

const TEMPLATES = {
  outcome: [
    (a) => ({ title: a.priceCeiling ? `Better ${a.topic} for Under $${a.priceCeiling}` : `How to Get Better ${a.topic}`,
      thumbnailText: `${a.topic.split(' ').pop().toUpperCase()} FIXED`,
      rationale: 'Leads with the end result, so viewers who already know what they want click with confidence.' }),
    (a) => ({ title: `The Simple ${a.topic} Upgrade That Works`, thumbnailText: 'BEFORE / AFTER',
      rationale: 'Frames the video as one achievable change, which suits viewers who feel overwhelmed.' })
  ],
  problem: [
    (a) => ({ title: a.hasMistake ? `The ${a.topic} Mistake Most Beginners Make` : `Fix This First: Your ${a.topic} Checklist`,
      thumbnailText: a.hasMistake ? 'STOP DOING THIS' : 'FIX THIS FIRST',
      rationale: 'Opens with the pain point the video actually fixes, which pulls in viewers who have the problem now.' }),
    (a) => ({ title: a.hasMistake ? `Stop Making This ${a.topic} Mistake` : `Why Your ${a.topic} Could Be Better`,
      thumbnailText: 'EASY FIX',
      rationale: 'Frames the problem as easy to fix, which is a softer way into the same pain point.' })
  ],
  proof: [
    (a) => (a.fact && a.verb
      ? { title: `I ${a.verb} ${a.fact.n} ${titleCase(a.fact.phrase)}${a.priceCeiling ? ` Under $${a.priceCeiling}` : ''}`,
        thumbnailText: `${a.fact.n} ${a.fact.phrase.split(' ').pop().toUpperCase()} ${a.verb.toUpperCase()}`,
        rationale: 'Leads with what you actually did on camera, which is a concrete, checkable promise.' }
      : { title: `My Step-by-Step ${a.topic} Setup`, thumbnailText: 'MY SETUP',
        rationale: 'Shows the process itself, which works when the video is a walkthrough.' }),
    (a) => (a.fact && a.enumerated
      ? { title: `${a.fact.n} ${titleCase(a.fact.phrase)}: Which One Is Worth It?`, thumbnailText: 'WHICH ONE?',
        rationale: 'Turns the comparison into a question the viewer wants answered.' }
      : { title: `${a.topic}: My Step-by-Step Guide`, thumbnailText: 'STEP BY STEP',
        rationale: 'Promises the walkthrough itself, which is exactly what the video delivers.' })
  ]
};

/**
 * Borrows structure, never wording, from the reference videos linked to the brief. Only the question form
 * is applied to a title (to the Outcome angle); the most common pattern is named in the rationale either way.
 */
function applyReferenceStyle(copy, references, analysis, angle, variation) {
  const summary = summarizePatterns(references.map((r) => r.title).filter(Boolean));
  if (!summary.count) return copy;
  const top = summary.patterns[0];
  const asks = summary.patterns.find((p) => p.key === 'question');
  let title = copy.title;
  if (angle.key === 'outcome' && variation === 0 && asks && asks.share >= 0.5) title = `How Do You Get Better ${analysis.topic}?`;
  const n = summary.count;
  const pattern = n === 1 ? `your reference, which ${top?.label.toLowerCase()}` : `your references: ${top?.count} of ${n} ${top?.many}`;
  const why = top ? ` Shaped by ${pattern}. The facts still come only from your transcript.` : '';
  return { ...copy, title, rationale: `${copy.rationale}${why}` };
}

/**
 * Applies the creator's lessons from past tests. A lesson that favours this option's framing is cited in its
 * rationale; one that favours a question title turns the first Outcome take into a question. Lessons decide
 * framing only: every fact still comes from the transcript.
 */
function applyLessons(copy, lessons, analysis, angle, variation) {
  const newest = [...lessons].sort((a, b) => b.observedOn.localeCompare(a.observedOn));
  let { title, rationale } = copy;
  const byAngle = newest.find((l) => l.favours?.angle === angle.key);
  const asks = newest.find((l) => l.favours?.pattern === 'question');
  if (asks && angle.key === 'outcome' && variation === 0 && !analyzeTitle(title).patterns.includes('question')) title = `How Do You Get Better ${analysis.topic}?`;
  const byPattern = newest.find((l) => l.favours?.pattern && analyzeTitle(title).patterns.includes(l.favours.pattern));
  const quote = (l) => `"${l.text.length > 120 ? `${l.text.slice(0, 117)}…` : l.text}"`;
  if (byAngle) rationale += ` Your lesson from ${byAngle.observedOn} favours this framing: ${quote(byAngle)}.`;
  else if (byPattern) rationale += ` ${PATTERN_LABEL[byPattern.favours.pattern]}, as your lesson from ${byPattern.observedOn} suggests: ${quote(byPattern)}.`;
  return { ...copy, title, rationale };
}

/** The same credits for copy made of the creator's own words, which no reference or lesson may reword. */
function creditSources(copy, references, lessons, angle) {
  const untouched = { topic: '', title: copy.title };
  const shaped = applyReferenceStyle(copy, references, untouched, angle, 1); // take 1: the first take is the one that may turn into a question
  return { ...applyLessons(shaped, lessons, untouched, angle, 1), title: copy.title };
}

export function createFixtureTextProvider({ failSlots = [] } = {}) {
  return {
    name: 'fixture',
    async generate({ project, segments, angle, slot, variation = 0, references = [], lessons = [] }) {
      if (failSlots.includes(slot)) {
        throw new ProviderError(`Fixture provider was told to fail option ${slot + 1} (FIXTURE_FAIL_SLOTS).`, { code: 'fixture_failure' });
      }
      if (!segments.length) throw new ProviderError('Add a transcript before generating.', { code: 'no_transcript' });
      if (project.format === 'vlog') {
        const { scene, ...own } = ownWordsCopy({ project, segments, angle, variation });
        const copy = creditSources(own, references, lessons, angle);
        return {
          ...copy,
          evidenceSegmentIds: rankEvidence(copy.title, indexTranscript(segments)).map((e) => e.segmentId),
          imagePrompt: `${scene}, ${angle.label.toLowerCase()} mood, cinematic lighting, empty space for text, no lettering`
        };
      }
      const analysis = analyzeTranscript(segments, project);
      const options = TEMPLATES[angle.key];
      const shaped = applyReferenceStyle(options[variation % options.length](analysis), references, analysis, angle, variation);
      const copy = applyLessons(shaped, lessons, analysis, angle, variation);
      const evidence = rankEvidence(copy.title, indexTranscript(segments)).map((e) => e.segmentId);
      return {
        ...copy,
        evidenceSegmentIds: evidence,
        imagePrompt: `${analysis.topic}, ${angle.label.toLowerCase()} mood, cinematic lighting, empty space for text, no lettering`
      };
    }
  };
}
