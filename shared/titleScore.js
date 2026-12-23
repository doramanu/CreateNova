// The original CreateNova title scorer, kept as a standalone quick tool.
// It scores general title habits; the transcript-based promise checker lives in claims.js.

const POWER_WORDS = ['secret', 'ultimate', 'proven', 'easy', 'best', 'mistake', 'mistakes', 'never', 'always',
  'finally', 'stop', 'avoid', 'truth', 'honest', 'shocking', 'surprising', 'simple', 'free', 'new', 'top', 'worst'];

export function scoreTitle(title, keyword = '') {
  const checks = [];
  let score = 0;
  const len = title.trim().length;

  if (len >= 40 && len <= 60) {
    checks.push({ pass: true, label: `Good length (${len} characters)`, tip: 'Sits within the ~40-60 character range YouTube tends to display in full.' });
    score += 25;
  } else if (len > 0 && len < 40) {
    checks.push({ pass: false, label: `Short (${len} characters)`, tip: '40-60 characters gives viewers and search more to work with.' });
    score += 10;
  } else if (len > 60) {
    checks.push({ pass: false, label: `May get truncated (${len} characters)`, tip: 'Titles over ~60-70 characters can get cut off in search and suggested videos.' });
    score += 10;
  } else {
    checks.push({ pass: false, label: 'No title entered', tip: 'Type a title to get scored.' });
  }

  if (keyword) {
    const idx = title.toLowerCase().indexOf(keyword.toLowerCase());
    if (idx !== -1 && idx < 25) {
      checks.push({ pass: true, label: 'Keyword appears early', tip: `"${keyword}" shows up near the start, which helps search and scanning.` });
      score += 25;
    } else if (idx !== -1) {
      checks.push({ pass: false, label: 'Keyword present, but late', tip: `Try moving "${keyword}" earlier in the title.` });
      score += 12;
    } else {
      checks.push({ pass: false, label: 'Keyword not found in title', tip: `Consider including "${keyword}" if it's genuinely relevant.` });
    }
  }

  const letters = title.replace(/[^a-zA-Z]/g, '');
  const capsRatio = letters.length ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0;
  if (capsRatio < 0.5) {
    checks.push({ pass: true, label: 'Not overusing caps', tip: 'All-caps titles can look spammy and hurt trust.' });
    score += 15;
  } else if (len > 0) {
    checks.push({ pass: false, label: 'Too many capital letters', tip: 'Heavy ALL CAPS can read as clickbait.' });
  }

  if (/\d/.test(title)) {
    checks.push({ pass: true, label: 'Includes a number', tip: 'Specific numbers make a promise concrete. Make sure the video delivers it.' });
    score += 15;
  } else {
    checks.push({ pass: false, label: 'No number in title', tip: 'Consider a number if it fits naturally and is true.' });
  }

  const lower = title.toLowerCase();
  if (POWER_WORDS.some((w) => new RegExp(`\\b${w}\\b`).test(lower))) {
    checks.push({ pass: true, label: 'Uses a curiosity word', tip: 'Words like "mistake" or "proven" draw clicks when the video backs them up.' });
    score += 20;
  } else {
    checks.push({ pass: false, label: 'No curiosity word', tip: 'Try a word like "mistake," "proven" or "easy" where it fits honestly.' });
  }

  return { score: Math.min(100, Math.round(score)), checks };
}
