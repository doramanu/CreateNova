#!/usr/bin/env node
// Turns a labelled sheet into held-out sets. Run once, then commit before the checker ever runs on the new sets.
//
//   npm run eval:import -- createnova-labels.json
//
// - The sheet's labels (from a person, or a labeller agent that saw only the guide, transcripts and copy) become
//   each case's `expect`, `blocking` and `fix`. Cases it couldn't decide on are left out, as the guide says to do
//   with ambiguous cases.
// - The writer's labels (pending/second-labels.json) become the second labels in eval/second-labels.json. Where
//   the two differ, the case stays in its file marked `disputed` and is not scored.
// - The sets held out until now become dev: their misses have been read.
// - The new sets move from eval/pending/ to eval/sets/ as `heldout`. The sheet moves to eval/sheets/, and
//   eval/pending/ goes.
// It never runs the checker.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAMILIES } from './lib.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROUND = 'v1.1';

const sameLabel = (a, b) => a.blocking === b.blocking && [...a.expect].sort().join() === [...b.expect].sort().join();
const describe = (l) => `${JSON.stringify([...l.expect].sort())}, blocking ${l.blocking}`;

export function importLabels({ labels, pending, writer, heldoutNow }) {
  const missing = pending.flatMap((s) => s.cases).filter((c) => {
    const l = labels[c.id];
    return !(l && (l.fine || l.skip || l.expect?.length));
  }).map((c) => c.id);
  if (missing.length) throw new Error(`${missing.length} cases have no label yet: ${missing.join(', ')}`);

  const second = {};
  const stats = { cases: 0, skipped: 0, disputed: 0 };
  const sets = pending.map((set) => {
    const cases = [];
    for (const c of set.cases) {
      const l = labels[c.id];
      if (l.skip) { stats.skipped++; continue; }
      const expect = [...new Set(l.expect || [])];
      if (expect.some((f) => !FAMILIES.includes(f))) throw new Error(`${c.id}: unknown family in ${expect.join(', ')}`);
      const mine = { expect, blocking: expect.length ? Boolean(l.blocking) : false };
      const w = writer[c.id];
      if (!w) throw new Error(`${c.id}: no writer label`);
      const theirs = { expect: w.expect, blocking: w.blocking };
      const out = { id: c.id, field: c.field, text: c.text, ...mine };
      if (l.fix && expect.includes('quantity')) out.fix = l.fix;
      // The writer's note explains the writer's label, so it only comes along when the labels agree.
      if (sameLabel(mine, theirs)) { if (w.note) out.note = w.note; } else { out.disputed = `The second labeller said ${describe(theirs)}.`; stats.disputed++; }
      second[c.id] = theirs;
      cases.push(out);
      stats.cases++;
    }
    return { id: set.id, topic: set.topic, split: 'heldout', brief: set.brief, transcript: set.transcript, cases };
  });
  const retired = heldoutNow.map((s) => ({ ...s, split: 'dev', history: `Held out until v1.0, and read again for v1.0.1, so from ${ROUND} it is dev.` }));
  return { sets, second, retired, stats };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const file = process.argv[2];
    if (!file) throw new Error('Give the labels file: npm run eval:import -- createnova-labels.json');
    const got = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
    const pendingDir = path.join(here, 'pending');
    const setsDir = path.join(here, 'sets');
    const pendingFiles = fs.readdirSync(pendingDir).filter((f) => f.endsWith('.json') && f !== 'second-labels.json');
    const pending = pendingFiles.map((f) => JSON.parse(fs.readFileSync(path.join(pendingDir, f), 'utf8')));
    const writer = JSON.parse(fs.readFileSync(path.join(pendingDir, 'second-labels.json'), 'utf8'));
    const heldoutNow = fs.readdirSync(setsDir).filter((f) => f.endsWith('.json'))
      .map((f) => ({ file: f, set: JSON.parse(fs.readFileSync(path.join(setsDir, f), 'utf8')) }))
      .filter(({ set }) => set.split === 'heldout');
    const clash = pending.find((s) => fs.existsSync(path.join(setsDir, `${s.id}.json`)));
    if (clash) throw new Error(`eval/sets/${clash.id}.json already exists`);

    const { sets, second, retired, stats } = importLabels({ labels: got.labels || got, pending, writer, heldoutNow: heldoutNow.map((x) => x.set) });
    const write = (p, v) => fs.writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);
    retired.forEach((s, i) => write(path.join(setsDir, heldoutNow[i].file), s));
    for (const s of sets) write(path.join(setsDir, `${s.id}.json`), s);
    const secondFile = path.join(here, 'second-labels.json');
    write(secondFile, { ...JSON.parse(fs.readFileSync(secondFile, 'utf8')), ...second });
    // The sheet stays, so a person can still label the same copy later as a check on these labels.
    const sheet = path.join(pendingDir, 'labelling-sheet.html');
    if (fs.existsSync(sheet)) {
      fs.mkdirSync(path.join(here, 'sheets'), { recursive: true });
      fs.renameSync(sheet, path.join(here, 'sheets', `heldout-${ROUND}.html`));
    }
    for (const f of fs.readdirSync(pendingDir)) fs.rmSync(path.join(pendingDir, f));
    fs.rmdirSync(pendingDir);
    console.log(`✔ ${sets.length} new held-out sets, ${stats.cases} cases (${stats.skipped} left out as undecided, ${stats.disputed} disputed)`);
    console.log(`✔ ${retired.length} earlier held-out sets are now dev`);
    console.log('Commit these before running the checker on them: git add eval && git commit');
  } catch (err) {
    console.error(`✖ ${err.message}`);
    process.exit(1);
  }
}
