// Applies a checker suggestion to a single piece of copy: swaps the exact token, keeping everything else.
// An empty replacement removes the word and tidies the spacing and punctuation it leaves behind.
export function applySuggestion(text, suggestion) {
  if (!suggestion?.from) return suggestion?.text ?? text;
  const escaped = suggestion.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`);
  if (!re.test(text)) return null;
  const out = text.replace(re, (_, pre) => `${pre}${suggestion.to}`);
  return suggestion.to ? out : tidy(out, text);
}

function tidy(s, original) {
  const t = s.replace(/[ \t]{2,}/g, ' ').replace(/ +([!?.,:;])/g, '$1').replace(/^[\s,:;-]+|[\s,:;-]+$/g, '');
  // "Best budget mics" loses its capital with "Best"; give it back.
  return /^[A-Z]/.test(original) && /^[a-z]/.test(t) ? t[0].toUpperCase() + t.slice(1) : t;
}
