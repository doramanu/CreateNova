// Applies a checker suggestion to a single piece of copy: swaps the exact token, keeping everything else.
export function applySuggestion(text, suggestion) {
  if (!suggestion?.from) return suggestion?.text ?? text;
  const escaped = suggestion.from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(^|[^A-Za-z0-9])${escaped}(?![A-Za-z0-9])`);
  return re.test(text) ? text.replace(re, (_, pre) => `${pre}${suggestion.to}`) : null;
}
