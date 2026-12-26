// Text helpers shared by the server and the browser. No dependencies, no DOM.

export const STOPWORDS = new Set(`a about above after again against all am an and any are as at be because been
before being below between both but by can could did do does doing down during each few for from further had has
have having he her here hers herself him himself his how i if in into is it its itself just let me more most my
myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such
than that the their theirs them themselves then there these they this those through to too under until up very was
we were what when where which while who whom why will with would you your yours yourself yourselves get got go
going gonna really like okay ok yeah um uh so well also actually basically thing things lot right one's i'm you're
it's that's don't doesn't isn't can't won't i've you've we're they're there's here's let's
you'll we'll i'll they'll it'll you'd we'd i'd they'd`.split(/\s+/));

const UNITS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, dozen: 12
};
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100 };
export const ORDINALS = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  '1st': 1, '2nd': 2, '3rd': 3, '4th': 4, '5th': 5, '6th': 6, '7th': 7, '8th': 8, '9th': 9, '10th': 10
};
const WORD_FOR = Object.fromEntries(Object.entries({ ...UNITS, ...TENS }).filter(([w]) => w !== 'dozen').map(([w, n]) => [n, w]));

/** One word below a hundred: "10", "ten", "twenty-five". */
function smallNumber(t) {
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t in UNITS) return UNITS[t];
  if (t in TENS) return TENS[t];
  const parts = t.split('-');
  if (parts.length === 2 && parts[0] in TENS && parts[1] in UNITS) return TENS[parts[0]] + UNITS[parts[1]];
  return null;
}

const SCALES = { hundred: 100, thousand: 1000 };

/**
 * "10" -> 10, "ten" -> 10, "twenty-five" -> 25, and spoken compounds: "two hundred" -> 200,
 * "five hundred and fifty" -> 550, "twenty-five hundred" -> 2500, "a thousand" -> 1000. Anything else -> null.
 */
const isTens = (word) => { const n = smallNumber(word); return n !== null && n >= 20 && n % 10 === 0 && !/^\d/.test(word); };

export function parseNumber(token) {
  if (token == null) return null;
  const t = String(token).toLowerCase().trim();
  const single = smallNumber(t);
  if (single !== null || !/\s/.test(t)) return single;
  const parts = t.split(/\s+/);
  if (parts[0] === 'a' && parts[1] in SCALES) parts.shift();
  let total = 0;
  let current = 0;
  let afterSmall = false; // "two three" is two numbers, not five
  for (let i = 0; i < parts.length; i++) {
    const w = parts[i];
    if (w === 'and' && i > 0 && i < parts.length - 1 && !afterSmall) continue;
    if (w in SCALES) {
      if (SCALES[w] === 100 && current >= 100) return null; // "two hundred hundred"
      if (SCALES[w] === 100) current = (current || 1) * 100;
      else { total += (current || 1) * 1000; current = 0; }
      afterSmall = false;
      continue;
    }
    const v = smallNumber(w);
    // "twenty four" is one number; "two three" and "four twenty" are two.
    const afterTens = afterSmall && v >= 1 && v <= 9 && isTens(parts[i - 1]);
    if (v === null || (afterSmall && !afterTens)) return null;
    current += v;
    afterSmall = true;
  }
  return total + current;
}

/**
 * Tokens with a spoken compound folded into one: ["two", "hundred", "subs"] -> ["200", "subs"].
 * Only runs that need it change, so a list ("one, two, three") stays three numbers.
 */
export function joinSpokenNumbers(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i++) {
    let best = null;
    for (let j = i + 1; j < Math.min(tokens.length, i + 7); j++) {
      const run = tokens.slice(i, j + 1);
      if (!run.some((w) => w in SCALES) && !(run.length === 2 && isTens(run[0]))) continue;
      const n = parseNumber(run.join(' '));
      if (n !== null) best = { n, end: j };
    }
    if (best) { out.push(String(best.n)); i = best.end; } else out.push(tokens[i]);
  }
  return out;
}

/** Writes n in the same style as `like` ("10" -> "3", "Ten" -> "Three", "TEN" -> "THREE"). */
export function formatNumberLike(n, like) {
  if (/^\d/.test(like) || !(n in WORD_FOR)) return String(n);
  const word = WORD_FOR[n];
  if (like === like.toUpperCase()) return word.toUpperCase();
  if (like[0] === like[0].toUpperCase()) return word[0].toUpperCase() + word.slice(1);
  return word;
}

const ALIASES = {
  mic: 'microphone', mics: 'microphone', vid: 'video', vids: 'video', pic: 'picture', pics: 'picture',
  cam: 'camera', cams: 'camera', yt: 'youtube', thumb: 'thumbnail', thumbs: 'thumbnail', min: 'minute',
  mins: 'minute', sec: 'second', secs: 'second', hr: 'hour', hrs: 'hour', bucks: 'dollar', usd: 'dollar'
};

/** A deliberately small stemmer: the same function runs on titles and transcripts, so consistency matters more than linguistics. */
export function stem(word) {
  let w = String(word).toLowerCase().replace(/['’]s$/, '');
  if (ALIASES[w]) return dropE(ALIASES[w]);
  if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
  else if (w.length > 4 && /(ches|shes|sses|xes|zes)$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w)) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  return dropE(ALIASES[w] || w);
}

// "change" and "changing", "save" and "saving", "mistake" and "mistaken" meet at "chang", "sav", "mistak".
// Without this, a video about changing oil never mentions a "change".
function dropE(w) {
  return w.length > 3 && w.endsWith('e') && !w.endsWith('ee') ? w.slice(0, -1) : w;
}

// A decimal ("9.5") is one token; otherwise words keep internal apostrophes and hyphens ("don't", "twenty-five").
const TOKEN = /\d+(?:\.\d+)+|[a-z0-9]+(?:['-][a-z0-9]+)*/gi;

/**
 * Word tokens in their original case. Curly apostrophes read as straight ones, "100,000" is one number and
 * "50%" reads as "50 percent", so titles and transcripts are split the same way however they are typed.
 */
export function words(text) {
  return String(text || '').replace(/[‘’]/g, "'").replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/(\d)\s*%/g, '$1 percent').match(TOKEN) || [];
}

/** Lowercase word tokens: see words(). */
export function tokenize(text) {
  return words(text).map((w) => w.toLowerCase());
}

export function isContentToken(token) {
  return !STOPWORDS.has(token) && parseNumber(token) === null && !(token in ORDINALS) && token.length > 1;
}

/** Unique stems of the meaningful words in a piece of text. */
export function contentStems(text) {
  return [...new Set(tokenize(text).filter(isContentToken).map(stem))];
}

export function looksPlural(token) {
  return token.length > 3 && token.endsWith('s') && !/(ss|us|is)$/.test(token);
}

export function titleCase(text) {
  const small = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);
  return String(text).trim().split(/\s+/).map((w, i) => {
    const lower = w.toLowerCase();
    if (i > 0 && small.has(lower)) return lower;
    return lower[0] ? lower[0].toUpperCase() + lower.slice(1) : lower;
  }).join(' ');
}

export function jaccard(a, b) {
  const A = new Set(a);
  const B = new Set(b);
  if (!A.size && !B.size) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
