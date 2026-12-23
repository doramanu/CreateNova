#!/usr/bin/env node
// Chapter-start eval: how close suggestChapters() gets to the chapters a video's creator would publish.
//
// Sets live in eval/chapters/{dev,heldout}/*.json: a caption-granularity transcript and its chapters, written by
// an agent from a brief that never mentions how chapters are detected. Dev is for tuning; held out is measured
// once per change and never tuned on.
//
// A suggested start matches a labelled one within TOLERANCE seconds (one-to-one, nearest first). 0:00 is left out:
// every chapter list starts there. Reported per split: precision, recall and F1 over starts, and the mean
// difference in chapter count.
//
//   npm run eval:chapters [-- --split dev|heldout] [--verbose] [--check]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTranscript, formatTimestamp } from '../shared/transcript.js';
import { suggestChapters } from '../shared/upload.js';

export const TOLERANCE = 15;
const root = path.dirname(fileURLToPath(import.meta.url));

export function loadChapterSets(dir = path.join(root, 'chapters')) {
  const out = [];
  for (const split of ['dev', 'heldout']) {
    const folder = path.join(dir, split);
    if (!fs.existsSync(folder)) continue;
    for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.json')).sort()) {
      const set = JSON.parse(fs.readFileSync(path.join(folder, file), 'utf8'));
      if (set.split !== split) throw new Error(`${split}/${file}: split says "${set.split}"`);
      const segments = parseTranscript(set.transcript.join('\n'));
      const starts = new Set(segments.map((s) => s.start));
      for (const c of set.chapters) if (!starts.has(c.start)) throw new Error(`${file}: chapter at ${c.start}s is not a line's timestamp`);
      out.push({ ...set, file: `${split}/${file}`, segments });
    }
  }
  return out;
}

/** One-to-one matching of suggested to labelled starts within the tolerance, closest pairs first. */
export function matchStarts(got, want, tolerance = TOLERANCE) {
  const pairs = [];
  for (const g of got) for (const w of want) if (Math.abs(g - w) <= tolerance) pairs.push([Math.abs(g - w), g, w]);
  pairs.sort((a, b) => a[0] - b[0]);
  const usedG = new Set(), usedW = new Set();
  for (const [, g, w] of pairs) if (!usedG.has(g) && !usedW.has(w)) { usedG.add(g); usedW.add(w); }
  return { matched: usedG.size, missed: want.filter((w) => !usedW.has(w)), extra: got.filter((g) => !usedG.has(g)) };
}

export function scoreChapters(sets) {
  const bySplit = {};
  const rows = [];
  for (const set of sets) {
    const { chapters } = suggestChapters(set.segments);
    const got = chapters.map((c) => c.start).filter((s) => s > 0);
    const want = set.chapters.map((c) => c.start).filter((s) => s > 0);
    const m = matchStarts(got, want);
    const s = (bySplit[set.split] ||= { sets: 0, matched: 0, got: 0, want: 0, countDiff: 0 });
    s.sets++; s.matched += m.matched; s.got += got.length; s.want += want.length; s.countDiff += chapters.length - set.chapters.length;
    rows.push({ file: set.file, got: chapters, want: set.chapters, ...m });
  }
  for (const s of Object.values(bySplit)) {
    s.precision = s.got ? s.matched / s.got : 0;
    s.recall = s.want ? s.matched / s.want : 0;
    s.f1 = s.precision + s.recall ? (2 * s.precision * s.recall) / (s.precision + s.recall) : 0;
    s.meanCountDiff = s.countDiff / s.sets;
  }
  return { bySplit, rows };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const split = args.includes('--split') ? args[args.indexOf('--split') + 1] : null;
  const sets = loadChapterSets().filter((s) => !split || s.split === split);
  const { bySplit, rows } = scoreChapters(sets);
  const pct = (x) => `${(x * 100).toFixed(1)}%`;
  console.log(`Chapter starts within ±${TOLERANCE}s of the creator's (0:00 excluded)\n`);
  for (const [name, s] of Object.entries(bySplit)) {
    console.log(`  ${name.padEnd(8)} ${s.sets} videos · precision ${pct(s.precision)} · recall ${pct(s.recall)} · F1 ${pct(s.f1)} · chapters vs creator ${s.meanCountDiff >= 0 ? '+' : ''}${s.meanCountDiff.toFixed(1)} per video`);
  }
  if (args.includes('--check')) {
    const base = JSON.parse(fs.readFileSync(path.join(root, 'chapters', 'baseline.json'), 'utf8')).current;
    const worse = Object.entries(bySplit).filter(([name, s]) => base[name] && s.f1 + 1e-3 < base[name].f1);
    for (const [name, s] of worse) console.error(`  ${name} F1 ${pct(s.f1)} is below the baseline's ${pct(base[name].f1)}`);
    if (worse.length) process.exitCode = 1;
    else console.log('\n  No split is worse than eval/chapters/baseline.json.');
  }
  if (args.includes('--verbose')) {
    for (const r of rows) {
      console.log(`\n  ${r.file}`);
      console.log(`    creator: ${r.want.map((c) => `${formatTimestamp(c.start)} ${c.title}`).join(' | ')}`);
      console.log(`    drafted: ${r.got.map((c) => `${formatTimestamp(c.start)} ${c.title}`).join(' | ')}`);
      if (r.missed.length) console.log(`    missed:  ${r.missed.map(formatTimestamp).join(', ')}`);
      if (r.extra.length) console.log(`    extra:   ${r.extra.map(formatTimestamp).join(', ')}`);
    }
  }
}
