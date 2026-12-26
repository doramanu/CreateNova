// A creator's verdict on one flag: "fair" (the checker was right to raise it) or "wrong" (a false alarm).
// Verdicts are the only labels in CreateNova that don't come from the checker's author, so the pilot report
// turns them into a precision per rule.
//
// A flag is identified by a hash of its field, rule and the words it matched. The words themselves are never
// stored or sent: the server keeps the verdict and the rule, not the title.

export const VERDICTS = ['fair', 'wrong'];

// Why a flag was "Not a problem". Optional, and a fixed list so the report can count it without storing any text.
export const REASONS = {
  'in-video': 'It’s said in the video, just not in the transcript',
  shown: 'It’s shown on screen, not said',
  framing: 'It’s fair framing for this video',
  misread: 'The checker misread the words',
  other: 'Something else'
};

// "Check this" rules a creator may quiet for their own account. Unsupported claims ("price-mismatch",
// "quantity-overstated", …) can't be quieted: they are the ones the export gate asks about.
export const QUIETABLE = {
  'price-unverified': 'Prices the video never mentions',
  'duration-unverified': 'Times the video never states',
  'quantity-unverified': 'Counts the video never gives',
  'experience-unverified': 'First-person claims the video doesn’t back',
  'absolute-claim': 'Strong words like “best” or “ultimate”',
  'off-transcript': 'Words the video never uses',
  'comparison-unverified': 'Comparisons and rankings the video may not show'
};

// After this many "Not a problem" verdicts on one rule, the flag offers to quiet that rule.
export const QUIET_AFTER = 3;

const KEY = /^[0-9a-f]{16}$/;
export const isFlagKey = (key) => typeof key === 'string' && KEY.test(key);

/** The 16-hex-digit key for a flag. Runs in the browser and in Node (Web Crypto). */
export async function flagKey(flag) {
  const text = `${flag.field}\u0000${flag.code}\u0000${String(flag.match).toLowerCase()}`;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
}
