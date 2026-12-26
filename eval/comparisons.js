#!/usr/bin/env node
// Comparison and ranking eval: does the checker speak up when copy promises a comparison the video may not deliver,
// and does it offer one click only when the transcript clearly says otherwise?
//
// Sets live in eval/comparisons/sets/*.json, labelled as eval/comparisons/GUIDE.md describes. Dev is for tuning;
// held out was written and labelled by agents that never saw the rule, before it existed.
//
//   npm run eval:comparisons [-- --verbose] [--check] [--update-baseline]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript, checkCopy } from '../shared/claims.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), 'comparisons');
export const VERDICTS = ['supported', 'contradicted', 'unclear', 'none'];
const METRICS = ['flagPrecision', 'flagRecall', 'clickPrecision', 'clickRecall'];

export function loadComparisonSets(dir = path.join(root, 'sets')) {
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((file) => {
    const set = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (!['dev', 'heldout'].includes(set.split)) throw new Error(`${file}: split must be "dev" or "heldout"`);
    for (const c of set.cases) {
      if (!VERDICTS.includes(c.verdict)) throw new Error(`${file} ${c.id}: verdict must be one of ${VERDICTS.join(', ')}`);
    }
    return { ...set, file, segments: parseTranscript(set.transcript.join('\n')) };
  });
}

/** Scores each split: flags (contradicted or unclear should get one) and one-click flags (contradicted only). */
export function scoreComparisons(sets, check = checkCopy) {
  const bySplit = {};
  const misses = [];
  for (const set of sets) {
    const index = indexTranscript(set.segments);
    const s = (bySplit[set.split] ||= { cases: 0, flags: 0, wantFlags: 0, rightFlags: 0, clicks: 0, wantClicks: 0, rightClicks: 0, rewrites: 0 });
    for (const c of set.cases) {
      const mine = check(c.text, index, c.field).flags.filter((f) => f.code.startsWith('comparison-') && f.severity !== 'info');
      const flagged = mine.length > 0;
      const click = mine.some((f) => f.severity === 'error');
      // `disputed` is the second labeller's verdict. Each question is scored only where both answer it the same way.
      const both = [c.verdict, c.disputed || c.verdict];
      const agreed = (test) => (test(both[0]) === test(both[1]) ? test(both[0]) : null);
      const wantFlag = agreed((v) => v === 'contradicted' || v === 'unclear');
      const wantClick = agreed((v) => v === 'contradicted');
      s.cases++;
      if (wantFlag !== null) { s.flags += flagged; s.wantFlags += wantFlag; s.rightFlags += flagged && wantFlag; }
      if (wantClick !== null) { s.clicks += click; s.wantClicks += wantClick; s.rightClicks += click && wantClick; }
      s.rewrites += wantClick === true && mine.some((f) => f.suggestion);
      if ((wantFlag !== null && flagged !== wantFlag) || (wantClick !== null && click !== wantClick)) {
        misses.push({ id: c.id, split: set.split, text: c.text, verdict: c.verdict, got: mine.map((f) => `${f.severity}:${f.code}`) });
      }
    }
  }
  const ratio = (a, b) => (b ? Number((a / b).toFixed(4)) : null);
  for (const s of Object.values(bySplit)) {
    s.flagPrecision = ratio(s.rightFlags, s.flags);
    s.flagRecall = ratio(s.rightFlags, s.wantFlags);
    s.clickPrecision = ratio(s.rightClicks, s.clicks);
    s.clickRecall = ratio(s.rightClicks, s.wantClicks);
  }
  return { bySplit, misses };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const { bySplit, misses } = scoreComparisons(loadComparisonSets());
  const pct = (x) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
  console.log('Comparison and ranking claims\n');
  for (const [name, s] of Object.entries(bySplit)) {
    console.log(`  ${name.padEnd(8)} ${s.cases} cases · flags: precision ${pct(s.flagPrecision)}, recall ${pct(s.flagRecall)}`
      + ` · one click: precision ${pct(s.clickPrecision)}, recall ${pct(s.clickRecall)} · rewrites offered ${s.rewrites} of ${s.wantClicks}`);
  }
  // Held-out misses stay unread until a set is spent, so --verbose shows dev only.
  if (args.includes('--verbose')) for (const m of misses.filter((x) => x.split === 'dev')) console.log(`    ${m.id} ${m.verdict}: "${m.text}" → ${m.got.join(', ') || 'no flag'}`);
  const file = path.join(root, 'baseline.json');
  if (args.includes('--update-baseline')) {
    const slim = Object.fromEntries(Object.entries(bySplit).map(([k, s]) => [k, Object.fromEntries(METRICS.map((m) => [m, s[m]]))]));
    fs.writeFileSync(file, `${JSON.stringify(slim, null, 2)}\n`);
    console.log('\n  Baseline updated.');
  } else if (args.includes('--check')) {
    const base = JSON.parse(fs.readFileSync(file, 'utf8'));
    const worse = Object.entries(base).flatMap(([split, b]) => METRICS
      .filter((m) => b[m] != null && !(bySplit[split]?.[m] >= b[m]))
      .map((m) => `${split} ${m}: ${pct(bySplit[split]?.[m])} (baseline ${pct(b[m])})`));
    for (const w of worse) console.error(`  ${w}`);
    if (worse.length) process.exitCode = 1;
    else console.log('\n  No number is worse than eval/comparisons/baseline.json.');
  }
}
