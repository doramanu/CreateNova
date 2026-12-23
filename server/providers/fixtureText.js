// Deterministic, offline text provider. It reads facts out of the transcript (quantities, prices,
// whether a mistake is discussed) and fills angle templates with them, so demo output is grounded
// and repeatable. It is a stand-in for a model, not a replacement for one.

import { tokenize, stem, parseNumber, isContentToken, looksPlural, titleCase, STOPWORDS } from '../../shared/text.js';
import { indexTranscript, rankEvidence } from '../../shared/claims.js';
import { ProviderError } from '../lib/errors.js';

function topBigram(segments) {
  const counts = new Map();
  for (const s of segments) {
    const toks = tokenize(s.text);
    for (let i = 0; i < toks.length - 1; i++) {
      if (isContentToken(toks[i]) && isContentToken(toks[i + 1])) {
        const key = `${toks[i]} ${toks[i + 1]}`;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] || 'your video';
}

export function analyzeTranscript(segments, project) {
  const text = segments.map((s) => s.text).join(' ');
  const lower = text.toLowerCase();
  const prices = [...text.matchAll(/\$\s?(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));

  // "three budget microphones" -> { n: 3, phrase: 'budget microphones' }
  const facts = [];
  const toks = tokenize(text.replace(/\$\s?\d+(?:\.\d+)?/g, ' '));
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
  const fact = facts.filter((f) => nounFreq(f.nounStem) >= 2).sort((a, b) => b.n - a.n)[0] || null;

  return {
    topic: titleCase(project.topic?.trim() || topBigram(segments)),
    priceCeiling: prices.length ? Math.ceil(Math.max(...prices) / 10) * 10 : null,
    fact,
    hasMistake: /\b(mistake|mistakes|wrong|avoid)\b/.test(lower),
    verb: /\btest(ed|ing)?\b/.test(lower) ? 'Tested' : /\bcompar(e|ed|ing)\b/.test(lower) ? 'Compared' : /\b(tried|try)\b/.test(lower) ? 'Tried' : null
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
    (a) => ({ title: a.hasMistake ? `The ${a.topic} Mistake Most Beginners Make` : `What's Really Holding Back Your ${a.topic}`,
      thumbnailText: a.hasMistake ? 'STOP DOING THIS' : 'FIX THIS FIRST',
      rationale: 'Opens with the pain point the video actually fixes, which pulls in viewers who have the problem now.' }),
    (a) => ({ title: a.hasMistake ? `Stop Making This ${a.topic} Mistake` : `The Real Reason Your ${a.topic} Isn't Better`,
      thumbnailText: 'NOT YOUR FAULT',
      rationale: 'Takes the blame off the viewer, which is a softer way into the same problem.' })
  ],
  proof: [
    (a) => (a.fact && a.verb
      ? { title: `I ${a.verb} ${a.fact.n} ${titleCase(a.fact.phrase)}${a.priceCeiling ? ` Under $${a.priceCeiling}` : ''}`,
        thumbnailText: `${a.fact.n} ${a.fact.phrase.split(' ').pop().toUpperCase()} ${a.verb.toUpperCase()}`,
        rationale: 'Leads with what you actually did on camera, which is a concrete, checkable promise.' }
      : { title: `My Step-by-Step ${a.topic} Setup`, thumbnailText: 'MY SETUP',
        rationale: 'Shows the process itself, which works when the video is a walkthrough.' }),
    (a) => (a.fact
      ? { title: `${a.fact.n} ${titleCase(a.fact.phrase)}, One Room: Which Is Worth It?`, thumbnailText: 'WHICH ONE?',
        rationale: 'Turns the comparison into a question the viewer wants answered.' }
      : { title: `What I Changed in My ${a.topic} Setup`, thumbnailText: 'WHAT CHANGED',
        rationale: 'A personal before-and-after, grounded in what the video shows.' })
  ]
};

export function createFixtureTextProvider({ failSlots = [] } = {}) {
  return {
    name: 'fixture',
    async generate({ project, segments, angle, slot, variation = 0 }) {
      if (failSlots.includes(slot)) {
        throw new ProviderError(`Fixture provider was told to fail option ${slot + 1} (FIXTURE_FAIL_SLOTS).`, { code: 'fixture_failure' });
      }
      if (!segments.length) throw new ProviderError('Add a transcript before generating.', { code: 'no_transcript' });
      const analysis = analyzeTranscript(segments, project);
      const options = TEMPLATES[angle.key];
      const copy = options[variation % options.length](analysis);
      const evidence = rankEvidence(copy.title, indexTranscript(segments)).map((e) => e.segmentId);
      return {
        ...copy,
        evidenceSegmentIds: evidence,
        imagePrompt: `${analysis.topic}, ${angle.label.toLowerCase()} mood, cinematic lighting, empty space for text, no lettering`
      };
    }
  };
}
