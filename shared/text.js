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

/** "10" -> 10, "ten" -> 10, "twenty-five" -> 25, anything else -> null */
export function parseNumber(token) {
  if (token == null) return null;
  const t = String(token).toLowerCase();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  if (t in UNITS) return UNITS[t];
  if (t in TENS) return TENS[t];
  const parts = t.split('-');
  if (parts.length === 2 && parts[0] in TENS && parts[1] in UNITS) return TENS[parts[0]] + UNITS[parts[1]];
  return null;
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

/** Lowercase word tokens, keeping internal apostrophes and hyphens ("don't", "twenty-five"). */
export function tokenize(text) {
  return String(text || '').toLowerCase().replace(/[’]/g, "'").match(/[a-z0-9]+(?:['-][a-z0-9]+)*/g) || [];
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
