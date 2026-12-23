// Agreement between two labellers of the same cases: raw agreement and Cohen's kappa per rule family and on
// blocking. The held-out sets from v0.9 were labelled twice, and cases where the labels differ are marked
// `disputed` and left out of scoring, as the labelling guide says to do with ambiguous cases.
//
//   npm run eval:agreement      # compares eval/sets with eval/second-labels.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAMILIES } from '../shared/claims.js';

/** Cohen's kappa for two raters on yes/no judgements. Null when it is undefined (both raters constant and equal). */
export function cohensKappa(pairs) {
  const n = pairs.length;
  if (!n) return null;
  const observed = pairs.filter(([a, b]) => a === b).length / n;
  const pa = pairs.filter(([a]) => a).length / n;
  const pb = pairs.filter(([, b]) => b).length / n;
  const expected = pa * pb + (1 - pa) * (1 - pb);
  return expected === 1 ? null : (observed - expected) / (1 - expected);
}

/** True when two labels agree on every family and on blocking. */
export function sameLabel(a, b) {
  return [...a.expect].sort().join() === [...b.expect].sort().join() && a.blocking === b.blocking;
}

/**
 * Compares the labels in `cases` (each { id, expect, blocking }) with `second` (id -> { expect, blocking }).
 * Every case must have a second label.
 */
export function agreement(cases, second) {
  const missing = cases.filter((c) => !second[c.id]).map((c) => c.id);
  if (missing.length) throw new Error(`No second label for ${missing.join(', ')}`);
  const pairsFor = (pick) => cases.map((c) => [pick(c), pick(second[c.id])]);
  const row = (pairs) => ({ agree: pairs.filter(([a, b]) => a === b).length / pairs.length, kappa: cohensKappa(pairs), first: pairs.filter(([a]) => a).length, second: pairs.filter(([, b]) => b).length });
  const families = Object.fromEntries(FAMILIES.map((f) => [f, row(pairsFor((l) => l.expect.includes(f)))]));
  return {
    cases: cases.length,
    exact: cases.filter((c) => sameLabel(c, second[c.id])).length,
    families,
    blocking: row(pairsFor((l) => l.blocking)),
    disagreements: cases.filter((c) => !sameLabel(c, second[c.id])).map((c) => ({ id: c.id, first: { expect: c.expect, blocking: c.blocking }, second: second[c.id] }))
  };
}

function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const second = JSON.parse(fs.readFileSync(path.join(here, 'second-labels.json'), 'utf8'));
  const cases = fs.readdirSync(path.join(here, 'sets')).filter((f) => f.endsWith('.json'))
    .flatMap((f) => JSON.parse(fs.readFileSync(path.join(here, 'sets', f), 'utf8')).cases)
    .filter((c) => second[c.id]);
  const a = agreement(cases, second);
  const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
  const k = (x) => (x == null ? '—' : x.toFixed(2));
  console.log(`\nTwo labellers, ${a.cases} cases: identical labels on ${a.exact} (${pct(a.exact / a.cases)})\n`);
  console.log('  rule          agree   kappa   first  second');
  for (const [name, r] of [...Object.entries(a.families), ['blocking', a.blocking]]) {
    console.log(`  ${name.padEnd(12)} ${pct(r.agree).padStart(6)}  ${k(r.kappa).padStart(6)}  ${String(r.first).padStart(6)}  ${String(r.second).padStart(6)}`);
  }
  console.log(`\n${a.disagreements.length} disputed cases are left out of scoring.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
