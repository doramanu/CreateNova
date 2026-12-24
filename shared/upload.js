// The upload kit: chapters, a description, tags and "time to the point", all drafted from the transcript.
// Runs in the browser and on the server. Everything here is a draft the creator edits; the promise checker
// runs over the result like it does over titles.

import { tokenize, stem, isContentToken, STOPWORDS } from './text.js';
import { formatTimestamp } from './transcript.js';
import { indexTranscript, coverage } from './claims.js';

// YouTube's limits, from its upload form and chapter rules.
export const LIMITS = { description: 5000, tagsTotal: 500, tag: 100, chapterTitle: 100, chapters: 50, minChapterSeconds: 10, minChapters: 3 };
// Where YouTube cuts the description in search and under the video.
export const ABOVE_THE_FOLD = 150;

// Spoken filler that is not stop-listed for the checker but says nothing about a chapter's subject.
const SPOKEN = new Set(['know', 'think', 'want', 'need', 'see', 'look', 'say', 'said', 'make', 'made', 'put', 'take', 'start',
  'pretty', 'way', 'time', 'kind', 'sort', 'little', 'bit', 'stuff', 'guy', 'guys', 'video', 'today', 'first', 'second',
  'third', 'next', 'last', 'good', 'great', 'nice', 'sure', 'mean', 'back', 'much', 'many', 'even', 'still', 'already',
  'always', 'never', 'every', 'thing', 'something', 'anything', 'everything', 'someone', 'people', 'come', 'came', 'use',
  'just', 'gonna', 'wanna', 'yes', 'hey', 'cool', 'probably', 'maybe', 'definitely', 'literally', 'honestly', 'quick',
  'quickly', 'easy', 'simple', 'whole', 'part', 'step', 'talk', 'show', 'tell', 'let', 'try', 'give', 'keep', 'go', 'went',
  'done', 'doing', 'getting', 'going', 'feel', 'find', 'work', 'works', 'okay', 'alright', 'welcome', 'channel', 'subscribe',
  'comment', 'comments', 'thanks', 'watching', 'today', 'again', 'minute', 'minutes', 'second', 'seconds', 'one', 'two',
  'whatever', 'whichever', 'anyway', 'anyways', 'basically', 'kinda', 'gotta', 'bunch', 'couple', 'hmm', 'fine']
  .map(stem));
const isSubject = (t) => isContentToken(t) && t.length > 2 && !SPOKEN.has(stem(t));

// How a speaker opens a new section. Strong cues name the move; weak ones are a beat that often starts one.
const NUMBER_WORD = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten)';
const STRONG_CUE = new RegExp(String.raw`^\s*(?:(?:so|and|okay|ok|alright|all right|right|now|well)[,.!]?\s+)*(?:${[
  String.raw`(?:the\s+)?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|next|last|final)\b(?!\s+(?:time|of\s+all)\b)`,
  String.raw`(?:step|number|part|tip|lesson|round)\s+${NUMBER_WORD}\b`,
  String.raw`let['’]?s\s+(?:talk|look|move|start|get\s+into|go\s+over|jump|dive)`, String.raw`moving\s+on`, String.raw`next\s+up`, String.raw`on(?:\s+)?to\s+`,
  String.raw`here['’]?s\s+(?:the|how|what|why|my|where)\b`, String.raw`(?:to\s+)?(?:wrap|sum)\s+(?:this\s+|it\s+)?up`, String.raw`in\s+summary`,
  String.raw`finally\b`, String.raw`bottom\s+line`, String.raw`(?:quick\s+|to\s+)?recap`, String.raw`the\s+short\s+version`, String.raw`in\s+short`,
  String.raw`tl;?dr`, String.raw`that['’]?s\s+(?:it|all)\b`, String.raw`before\s+we\s+(?:start|begin|get)`, String.raw`first\s+(?:up|off|things\s+first)\b`
].join('|')})`, 'i');
// A list item ("Number four", "The second upgrade") often sits inside one chapter, so it counts for less.
const LIST_CUE = new RegExp(String.raw`^\s*(?:(?:so|and|okay|ok|alright|all right|right|now|well)[,.!]?\s+)*(?:(?:the\s+)?(?:second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b|number\s+${NUMBER_WORD}\b)`, 'i');
// Where the wrap-up starts: "So that's it", "So that's my whole list", "To sum up".
const WRAP = /^\s*(?:(?:so|and|okay|ok|alright|all right|right|well)[,.!]?\s+)*(?:that['’]?s\s+(?:it|all|everything|(?:my|the)\s+(?:whole|full|entire)\s+\w+)|(?:to\s+)?(?:wrap|sum)\s+(?:this\s+|it\s+)?up|in\s+summary|to\s+recap|the\s+short\s+version|bottom\s+line|that\s+covers)\b/i;
const WEAK_CUE = /^\s*(?:okay|ok|alright|all right|now|so|right)\b[,.!]?\s/i;
const OUTRO = /\b(?:thanks\s+for\s+watching|subscribe|see\s+you\s+(?:in|next)|leave\s+(?:a|your)\s+\w+\s+in\s+the\s+comments|in\s+the\s+comments|that['’]?s\s+(?:it|all)\s+for)\b/i;

const words = (text) => String(text || '').replace(/[’]/g, "'").match(/\$?[A-Za-z0-9]+(?:['-][A-Za-z0-9]+)*%?/g) || [];
const timed = (segments) => segments.filter((s) => s.start != null);

/** Roughly how long the last segment runs: about 2.5 words a second, as people talk. */
function videoLength(segments) {
  const last = segments[segments.length - 1];
  return last ? last.start + Math.max(3, Math.round(words(last.text).length / 2.5)) : 0;
}

function tfidf(texts) {
  const docs = texts.map((t) => tokenize(t).filter(isSubject).map(stem));
  const df = new Map();
  for (const d of docs) for (const st of new Set(d)) df.set(st, (df.get(st) || 0) + 1);
  const idf = (st) => Math.log(1 + docs.length / (df.get(st) || 1));
  return { docs, idf };
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (const [k, v] of a) { na += v * v; if (b.has(k)) dot += v * b.get(k); }
  for (const v of b.values()) nb += v * v;
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * Where the topic changes, as the creator would mark chapters. For each gap between two segments it compares the
 * words just before with the words just after (TF-IDF cosine over a window of about 40 seconds), standardises that
 * across the video, and adds a bonus when the next segment opens like a new section ("Next up", "Step two").
 * Boundaries are then taken best first, at least `minGap` seconds apart.
 */
export function suggestChapters(segments, { maxChapters } = {}) {
  const segs = timed(segments);
  // A heading or a stray line without a timestamp is skipped; a transcript mostly without them can't be placed.
  if (!segs.length || segs.length < segments.length / 2) return { chapters: [], reason: 'needs-timestamps' };
  if (segs.length < LIMITS.minChapters) return { chapters: [], reason: 'too-few-lines' };
  const duration = videoLength(segs);
  if (duration < LIMITS.minChapters * LIMITS.minChapterSeconds) return { chapters: [], reason: 'too-short' };

  const gap = duration / segs.length;
  const w = Math.max(1, Math.min(10, Math.round(40 / gap)));
  const { docs, idf } = tfidf(segs.map((s) => s.text));
  const vec = (from, to) => {
    const m = new Map();
    for (let k = Math.max(0, from); k < Math.min(docs.length, to); k++) for (const st of docs[k]) m.set(st, (m.get(st) || 0) + idf(st));
    return m;
  };
  const raw = [];
  for (let i = 1; i < segs.length; i++) raw.push({ i, start: segs[i].start, dis: 1 - cosine(vec(i - w, i), vec(i, i + w)) });
  const mean = raw.reduce((a, r) => a + r.dis, 0) / raw.length;
  const sd = Math.sqrt(raw.reduce((a, r) => a + (r.dis - mean) ** 2, 0) / raw.length) || 1;
  for (const r of raw) {
    const text = segs[r.i].text;
    r.cue = LIST_CUE.test(text) ? 0.6 : STRONG_CUE.test(text) ? 1.2 : WEAK_CUE.test(text) ? 0.3 : 0;
    // The first wrap-up line in the last fifth of the video is where the closing chapter starts.
    if (WRAP.test(text) && r.start >= duration * 0.8 && !raw.some((o) => o.wrap)) { r.wrap = true; r.cue += 1.5; }
    r.score = (r.dis - mean) / sd + r.cue;
  }

  const minGap = Math.max(LIMITS.minChapterSeconds * 2, Math.min(45, duration / 20));
  const cap = Math.min(LIMITS.chapters, maxChapters || Math.max(LIMITS.minChapters, Math.round(duration / 90) + 1));
  const chosen = [0];
  // A closing chapter can be short ("Thanks for watching"); any other has to leave room for what follows.
  const fits = (start, wrap) => chosen.every((c) => Math.abs(c - start) >= minGap) && duration - start >= (wrap ? 15 : minGap);
  // The closing chapter is placed first, so a line just before it can't crowd it out.
  for (const r of [...raw].sort((a, b) => Number(Boolean(b.wrap)) - Number(Boolean(a.wrap)) || b.score - a.score)) {
    if (chosen.length >= cap) break;
    // With fine captions the scores say which gaps stand out; when each segment is a paragraph (w = 1), almost
    // every gap is a change of subject, so the cap and the spacing decide.
    if (w > 1 && r.score < 0.9 && chosen.length >= LIMITS.minChapters) break;
    if (fits(r.start, r.wrap)) chosen.push(r.start);
  }
  chosen.sort((a, b) => a - b);
  if (chosen.length < LIMITS.minChapters) return { chapters: [], reason: 'too-short' };

  const chunks = chosen.map((start, k) => segs.filter((s) => s.start >= start && (k + 1 >= chosen.length || s.start < chosen[k + 1])));
  const chunkIdf = tfidf(chunks.map((c) => c.map((s) => s.text).join(' '))).idf;
  const chapters = chunks.map((c, k) => ({ start: chosen[k], title: chapterTitle(c, k, chunks.length, chunkIdf) }));
  return { chapters, duration };
}

/** A short draft title: "Intro", the section's own short opener ("Here's the fix" -> "The fix"), or its key phrase. */
function chapterTitle(chunk, k, count, idf) {
  if (k === 0) return 'Intro';
  const text = chunk.map((s) => s.text).join(' ');
  if (k === count - 1 && OUTRO.test(text) && words(text).length < 120) return 'Wrap-up';
  const first = text.split(/(?<=[.!?:])\s+/)[0].replace(/[.!?:,;]+$/, '');
  const opener = first.replace(/^(?:(?:so|and|okay|ok|alright|all right|right|now|well)[,.!]?\s+)+/i, '')
    .replace(/^(?:here['’]?s|here\s+is|let['’]?s\s+(?:talk\s+about|look\s+at|get\s+into|go\s+over)|next\s+up,?|moving\s+on\s+to|on\s+to)\s+/i, '');
  const openerWords = words(opener);
  if (openerWords.length >= 1 && openerWords.length <= 6 && openerWords.some(isSubjectWord)) return capitalise(opener);
  return keyPhrase(text, idf) || capitalise(openerWords.slice(0, 6).join(' '));
}

const isSubjectWord = (w) => isSubject(w.toLowerCase().replace(/^\$/, ''));
const capitalise = (s) => {
  const t = String(s).trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
};

/**
 * The best key phrase in `text`: runs of subject words between stopwords and punctuation (RAKE), scored by how
 * often their words occur here and how rare they are elsewhere. Keeps the speaker's casing ("$25 USB condenser").
 */
function phrases(text) {
  const out = [];
  for (const clause of String(text).split(/[.!?,;:()"\u2014\u2013]+|\s-\s/)) {
    let run = [];
    const flush = () => { if (run.length) out.push(run); run = []; };
    for (const w of words(clause)) {
      const lower = w.toLowerCase().replace(/^\$/, '');
      const money = /^\$\d/.test(w);
      if (money || (isSubject(lower) && !STOPWORDS.has(lower))) run.push(w);
      else flush();
    }
    flush();
  }
  return out.filter((p) => p.length <= 4);
}

function keyPhrase(text, idf) {
  const tf = new Map();
  for (const st of tokenize(text).filter(isSubject).map(stem)) tf.set(st, (tf.get(st) || 0) + 1);
  let best = null;
  for (const p of phrases(text)) {
    const stems = p.map((w) => stem(w.toLowerCase().replace(/^\$/, '')));
    const score = stems.reduce((a, st) => a + (tf.get(st) || 0) * idf(st), 0) / Math.sqrt(p.length);
    if (!best || score > best.score) best = { score, p };
  }
  return best ? capitalise(best.p.map((w) => (w === w.toLowerCase() ? w : w)).join(' ')) : '';
}

/** YouTube's chapter rules: at least three, the first at 0:00, each at least ten seconds, in order, each titled. */
export function validateChapters(chapters, duration = null) {
  const problems = [];
  if (!Array.isArray(chapters) || !chapters.length) return ['Add chapters, or leave them out of the description.'];
  if (chapters.length < LIMITS.minChapters) problems.push(`YouTube needs at least ${LIMITS.minChapters} chapters; there are ${chapters.length}.`);
  if (chapters.length > LIMITS.chapters) problems.push(`At most ${LIMITS.chapters} chapters.`);
  if (chapters[0].start !== 0) problems.push('The first chapter has to start at 0:00.');
  chapters.forEach((c, k) => {
    if (!String(c.title || '').trim()) problems.push(`Chapter ${k + 1} needs a title.`);
    if (String(c.title || '').length > LIMITS.chapterTitle) problems.push(`Chapter ${k + 1}'s title is over ${LIMITS.chapterTitle} characters.`);
    if (/[\r\n]/.test(String(c.title || ''))) problems.push(`Chapter ${k + 1}'s title has a line break; YouTube would read the next line as a chapter of its own.`);
    const next = chapters[k + 1]?.start ?? duration;
    if (next != null && next - c.start < LIMITS.minChapterSeconds) {
      problems.push(next <= c.start && k + 1 < chapters.length
        ? `Chapter ${k + 2} starts before or with chapter ${k + 1}; put them in order.`
        : `Chapter ${k + 1} (${formatTimestamp(c.start)}) is under ${LIMITS.minChapterSeconds} seconds long.`);
    }
  });
  return problems;
}

/** The lines YouTube reads as chapters: "0:00 Intro". A title is always one line. */
export function chaptersText(chapters) {
  return (chapters || []).map((c) => `${formatTimestamp(c.start)} ${String(c.title).replace(/\s+/g, ' ').trim()}`).join('\n');
}

/**
 * Tags from what the video says most, with its topic first. Phrases are de-duplicated by their words, never
 * copied from other videos, and kept under YouTube's 500-character total.
 */
export function suggestTags(segments, { topic = '', title = '' } = {}, limit = 12) {
  const text = segments.map((s) => s.text).join('. ');
  const tf = new Map();
  for (const st of tokenize(text).filter(isSubject).map(stem)) tf.set(st, (tf.get(st) || 0) + 1);
  // How often each phrase is said, by its stems: "dynamic mic" and "dynamic mics" are one phrase.
  const said = new Map();
  for (const p of phrases(text)) {
    if (p.some((w) => /\d/.test(w))) continue;
    const stems = p.map((w) => stem(w.toLowerCase()));
    const key = stems.join(' ');
    const entry = said.get(key) || { phrase: p.join(' ').toLowerCase(), stems: new Set(stems), n: 0, words: p.length };
    entry.n++;
    said.set(key, entry);
  }
  // The title's subject: its longest run of subject words, without numbers ("budget microphones").
  const titleSubject = phrases(title).filter((p) => !p.some((w) => /\d/.test(w))).sort((a, b) => b.length - a.length)[0];
  const briefStems = new Set(tokenize(`${topic} ${title}`).filter(isSubject).map(stem));
  // A phrase said at least twice is what the video is about. A lone word ("click", "usually") rarely is, so it
  // has to be part of the topic or title as well.
  const scored = [...said.values()]
    .filter((e) => (e.words > 1 ? e.n >= 2 : e.n >= 3 && e.phrase.length > 3 && briefStems.has([...e.stems][0])))
    .map((e) => ({ ...e, score: e.n * (e.words > 1 ? 2 : 1) + [...e.stems].reduce((a, st) => a + (tf.get(st) || 0), 0) / 10 }));
  const fromBrief = [topic, titleSubject?.length > 1 ? titleSubject.join(' ') : ''].map((t) => t.trim().toLowerCase()).filter((t) => t && t.length <= LIMITS.tag);
  const out = [];
  let total = 0;
  const add = (tag) => {
    const clean = tag.replace(/\s+/g, ' ').trim();
    if (!clean || out.includes(clean) || out.length >= limit) return;
    const cost = clean.length + (out.length ? 2 : 0) + (clean.includes(' ') ? 2 : 0); // YouTube counts quotes on multi-word tags
    if (total + cost > LIMITS.tagsTotal) return;
    out.push(clean);
    total += cost;
  };
  for (const t of fromBrief) add(t);
  const ranked = scored.sort((a, b) => b.score - a.score);
  // A tag inside another, or containing one ("task manager", "open task manager"), adds nothing.
  const chosen = out.map((t) => new Set(tokenize(t).map(stem)));
  const nested = (a, b) => [...a].every((s) => b.has(s)) || [...b].every((s) => a.has(s));
  for (const r of ranked) {
    if (chosen.some((c) => nested(r.stems, c))) continue;
    const before = out.length;
    add(r.phrase);
    if (out.length > before) chosen.push(r.stems);
  }
  // A short video says little twice; then a two- or three-word phrase whose words recur elsewhere can fill in.
  if (out.length < 5) {
    const once = [...said.values()].filter((e) => e.words > 1 && e.words <= 3 && e.n === 1 && [...e.stems].every((st) => (tf.get(st) || 0) >= 2))
      .sort((a, b) => [...b.stems].reduce((x, st) => x + tf.get(st), 0) - [...a.stems].reduce((x, st) => x + tf.get(st), 0));
    for (const r of once) {
      if (out.length >= 5) break;
      if (chosen.some((c) => nested(r.stems, c))) continue;
      add(r.phrase);
      chosen.push(r.stems);
    }
  }
  return out;
}

/** Up to three hashtags from the tags: "#BudgetMicrophones". YouTube shows the first three above the title. */
export function hashtags(tags, n = 3) {
  // Letters in any script count (#CrèmeBrûlée, not #CrmeBrle); YouTube hashtags take them.
  return tags.slice(0, n).map((t) => `#${t.split(/[\s-]+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, '')).filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1)).join('')}`).filter((h) => h.length > 2);
}

/** The opening the creator says themselves ("Today I'm comparing…"): their words, so the checker backs them. */
function openingLine(segments) {
  const sentences = segments.slice(0, 4).flatMap((s) => s.text.split(/(?<=[.!?])\s+/));
  return sentences.find((x) => /\b(?:today|in this video|i['’]ll show|i['’]m going to show|we['’]ll|we['’]re going to|you['’]ll learn)\b/i.test(x))
    || sentences.find((x) => words(x).length >= 8) || '';
}

/** The description's own text, drafted: the brief's promise, then the creator's opening in their own words. */
export function draftIntro({ segments, goal = '' }) {
  const opening = openingLine(segments).trim();
  const promise = goal.trim() && !opening.toLowerCase().includes(goal.trim().toLowerCase()) ? goal.trim() : '';
  return [promise, opening].filter(Boolean).join('\n\n');
}

/**
 * The description as pasted into YouTube: the creator's text, then the chapters, then up to three hashtags.
 * Chapters and hashtags are added here rather than typed in, so editing a chapter never leaves the text stale.
 */
export function composeDescription({ intro = '', chapters = [], tags = [], withChapters = true }) {
  const parts = [intro.trim()];
  if (withChapters && chapters.length) parts.push(`Chapters:\n${chaptersText(chapters)}`);
  const tagsLine = hashtags(tags).join(' ');
  if (tagsLine) parts.push(tagsLine);
  return parts.filter(Boolean).join('\n\n');
}

/** The parts of a description the checker should read: prose, not chapter lines or hashtags. */
export function descriptionProse(description) {
  return String(description || '').split(/\n/).map((l) => l.trim())
    .filter((l) => l && !/^\d{1,2}(?::\d{2}){1,2}\s/.test(l) && !/^(?:#\w+\s*)+$/.test(l) && !/^chapters:?$/i.test(l));
}

/**
 * When the video gets to what the title promises. "Mentioned" is the first segment that names most of the
 * title's subject; "delivered" is the first one after the intro chapter that does, which is when a viewer who
 * clicked for the title starts getting it. Late delivery is a retention risk worth knowing before upload.
 */
export function timeToPoint(title, segments, chapters = []) {
  const segs = timed(segments);
  if (!segs.length || segs.length !== segments.length) return null;
  const index = indexTranscript(segs);
  const subject = coverage(title, index).found;
  if (!subject.length) return { subject: [], mentionedAt: null, deliveredAt: null, late: false };
  const need = Math.max(1, Math.ceil(subject.length / 2));
  const hits = index.docs.filter((d) => subject.filter((st) => d.stems.includes(st)).length >= need).map((d) => d.segment);
  const introEnd = chapters[1]?.start ?? 0;
  const delivered = hits.find((s) => s.start >= introEnd) || null;
  const duration = videoLength(segs);
  const late = delivered ? delivered.start > Math.max(60, duration * 0.2) : hits.length > 0;
  return {
    subject,
    mentionedAt: hits[0]?.start ?? null,
    deliveredAt: delivered?.start ?? null,
    chapter: delivered ? [...chapters].reverse().find((c) => c.start <= delivered.start)?.title ?? null : null,
    late
  };
}

/** Validates a saved upload kit. Returns the clean kit, or throws a list of problems. */
export function validateUploadKit(kit) {
  const problems = [];
  const out = {};
  if (kit == null || typeof kit !== 'object' || Array.isArray(kit)) return { problems: ['The upload kit must be an object.'] };
  if (kit.titleSlot !== undefined) {
    if (![0, 1, 2].includes(kit.titleSlot)) problems.push('titleSlot must be 0, 1 or 2.');
    else out.titleSlot = kit.titleSlot;
  }
  if (kit.description !== undefined) {
    if (typeof kit.description !== 'string') problems.push('description must be text.');
    else if (kit.description.length > LIMITS.description) problems.push(`The description is over YouTube's ${LIMITS.description} characters.`);
    else if (/[<>]/.test(kit.description)) problems.push('YouTube doesn’t allow < or > in a description.');
    else out.description = kit.description;
  }
  if (kit.chapters !== undefined) {
    if (!Array.isArray(kit.chapters) || kit.chapters.length > LIMITS.chapters
      || !kit.chapters.every((c) => c && Number.isInteger(c.start) && c.start >= 0 && c.start < 360000 && typeof c.title === 'string' && c.title.length <= LIMITS.chapterTitle && !/[\r\n]/.test(c.title))) {
      problems.push(`chapters must be up to ${LIMITS.chapters} items of { start: whole seconds, title: one line of up to ${LIMITS.chapterTitle} characters }.`);
    } else out.chapters = kit.chapters.map((c) => ({ start: c.start, title: c.title }));
  }
  if (kit.tags !== undefined) {
    const total = Array.isArray(kit.tags) ? kit.tags.reduce((a, t) => a + String(t).length + (String(t).includes(' ') ? 2 : 0), 0) + Math.max(0, kit.tags.length - 1) * 2 : 0;
    if (!Array.isArray(kit.tags) || !kit.tags.every((t) => typeof t === 'string' && t.trim() && t.length <= LIMITS.tag && !/[<>,]/.test(t))) {
      problems.push(`tags must be a list of words or phrases, each up to ${LIMITS.tag} characters, without commas or < >.`);
    } else if (total > LIMITS.tagsTotal) problems.push(`Tags come to ${total} characters; YouTube allows ${LIMITS.tagsTotal}.`);
    else out.tags = kit.tags.map((t) => t.trim());
  }
  if (kit.checklist !== undefined) {
    const keys = Object.keys(CHECKLIST);
    if (typeof kit.checklist !== 'object' || kit.checklist === null || Object.entries(kit.checklist).some(([k, v]) => !keys.includes(k) || typeof v !== 'boolean')) {
      problems.push(`checklist takes true or false for ${keys.join(', ')}.`);
    } else out.checklist = { ...kit.checklist };
  }
  return problems.length ? { problems } : { kit: out };
}

/** What only the creator can do in YouTube Studio; ticked by hand. */
export const CHECKLIST = {
  endScreen: 'End screen added',
  cards: 'Cards point to related videos',
  playlist: 'Added to a playlist',
  captions: 'Captions checked',
  audience: 'Audience set (made for kids or not)'
};
