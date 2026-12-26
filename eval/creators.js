#!/usr/bin/env node
// Creators who show more than they say (vlogs, gaming, comedy, reactions, sparse Shorts): how often does the checker
// get in the way of an honest title, and how often does it speak up about one the transcript contradicts?
//
// Both sets were written and labelled by agents that never saw the checker. Dev was read while tuning; held out was not.
//
//   npm run eval:creators [-- --verbose] [--check] [--update-baseline]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { indexTranscript, checkCopy } from '../shared/claims.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'creators');
const baselineFile = path.join(root, 'baseline.json');
// For each number, whether a change upward is worse (1) or better (-1).
const WORSE = { honestBlocked: 1, honestAsked: 1, brokenRaised: -1 };

export function scoreCreators(split, format = 'vlog') {
  const videos = JSON.parse(fs.readFileSync(path.join(root, `${split}.json`), 'utf8'));
  const s = { honest: 0, honestBlocked: 0, honestAsked: 0, broken: 0, brokenRaised: 0 };
  const misses = [];
  for (const v of videos) {
    const index = indexTranscript(v.transcript.map((text, i) => ({ id: `s${i + 1}`, text })), { format });
    for (const c of v.cases) {
      const flags = checkCopy(c.text, index, c.field).flags.filter((f) => f.severity !== 'info');
      const blocked = flags.some((f) => f.severity === 'error');
      if (c.label === 'honest') { s.honest++; s.honestBlocked += blocked; s.honestAsked += !blocked && flags.length > 0; } else { s.broken++; s.brokenRaised += flags.length > 0; }
      if ((c.label === 'honest') === (flags.length > 0)) misses.push(`${v.id} ${c.label} "${c.text}" ${flags.map((f) => f.code).join(', ')}`);
    }
  }
  return { ...s, misses };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const result = {};
  for (const split of ['dev', 'heldout']) {
    const { misses, ...s } = scoreCreators(split);
    result[split] = s;
    console.log(`  ${split.padEnd(8)} honest: ${s.honestBlocked} blocked, ${s.honestAsked} questioned of ${s.honest} · broken: ${s.brokenRaised} raised of ${s.broken}`);
    // Held-out misses stay unread until the set is spent.
    if (args.includes('--verbose') && split === 'dev') console.log(misses.map((m) => `      ${m}`).join('\n'));
  }
  if (args.includes('--update-baseline')) fs.writeFileSync(baselineFile, `${JSON.stringify(result, null, 2)}\n`);
  if (args.includes('--check')) {
    const base = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
    const worse = Object.entries(result).flatMap(([split, s]) => Object.entries(WORSE)
      .filter(([k, sign]) => (s[k] - base[split][k]) * sign > 0).map(([k]) => `${split} ${k}: ${base[split][k]} -> ${s[k]}`));
    if (worse.length) { console.error(`\n  Worse than eval/creators/baseline.json:\n  ${worse.join('\n  ')}`); process.exit(1); }
    console.log('\n  No number is worse than eval/creators/baseline.json.');
  }
}
