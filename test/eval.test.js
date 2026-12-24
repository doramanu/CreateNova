import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { familyOf, prf, scoreChecker, loadSets, runChecker, compareToBaseline, baselineOf, runGroundedness, scoreGroundedness } from '../eval/lib.js';
import { createFixtureTextProvider } from '../server/providers/fixtureText.js';

const result = (id, expected, predicted, blockingExpected = false, blockingPredicted = false, extra = {}) => ({
  set: 's', split: 'dev', case: { id, text: id, field: 'title', ...extra }, expected, predicted, blockingExpected, blockingPredicted,
  suggestion: extra.suggestion ?? null, flags: []
});

test('only warnings and errors count as detections', () => {
  assert.equal(familyOf({ severity: 'error', code: 'quantity-overstated' }), 'quantity');
  assert.equal(familyOf({ severity: 'warning', code: 'off-transcript' }), 'offTopic');
  assert.equal(familyOf({ severity: 'info', code: 'off-transcript' }), null);
  assert.equal(familyOf({ severity: 'warning', code: 'title-truncation' }), null);
});

test('precision, recall and F1 are exact, and undefined when there is nothing to measure', () => {
  assert.deepEqual(prf({ tp: 3, fp: 1, fn: 1 }), { precision: 0.75, recall: 0.75, f1: 0.75 });
  assert.deepEqual(prf({ tp: 0, fp: 0, fn: 0 }), { precision: null, recall: null, f1: null });
  assert.equal(prf({ tp: 0, fp: 2, fn: 1 }).f1, 0);
});

test('scoring builds a confusion table per rule and lists every miss', () => {
  const s = scoreChecker([
    result('a', ['quantity'], ['quantity'], true, true, { fix: 'x', suggestion: 'x' }),
    result('b', ['quantity'], [], true, false),
    result('c', [], ['absolute']),
    result('d', [], [])
  ]);
  assert.deepEqual([s.families.quantity.tp, s.families.quantity.fn, s.families.quantity.tn], [1, 1, 2]);
  assert.equal(s.families.absolute.fp, 1);
  assert.deepEqual([s.blocking.tp, s.blocking.fn], [1, 1]);
  assert.deepEqual(s.fixes, { total: 1, correct: 1 });
  assert.equal(s.exactMatch, 0.5);
  assert.deepEqual(s.misses.map((m) => m.id), ['b', 'c']);
  assert.deepEqual(s.misses[0].missed, ['quantity']);
  assert.deepEqual(s.misses[1].extra, ['absolute']);
});

test('the baseline gate fails on a regression or changed labels, never on an improvement', () => {
  const base = { fingerprint: 'f', checker: { dev: { micro: { precision: 0.9, recall: 0.8 }, fixes: 1 } }, groundedness: { fixture: { validRate: 1 } } };
  const same = structuredClone(base);
  assert.deepEqual(compareToBaseline(same, base), []);
  const better = structuredClone(base);
  better.checker.dev.micro.recall = 0.95;
  assert.deepEqual(compareToBaseline(better, base), []);
  const worse = structuredClone(base);
  worse.checker.dev.micro.precision = 0.85;
  worse.groundedness.fixture.validRate = 0.9;
  assert.equal(compareToBaseline(worse, base).length, 2);
  assert.match(compareToBaseline({ ...base, fingerprint: 'g' }, base)[0], /labelled sets changed/);
});

test('labelled sets are validated when loaded', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-eval-'));
  try {
    const set = { id: 'x', topic: 't', split: 'dev', transcript: ['We compare three mics.'], cases: [{ id: 'x1', field: 'title', text: '3 Mics', expect: ['quantity'], blocking: false }] };
    fs.writeFileSync(path.join(dir, 'x.json'), JSON.stringify(set));
    const { sets, fingerprint } = loadSets(dir, dir);
    assert.equal(sets[0].segments.length, 1);
    assert.match(fingerprint, /^[0-9a-f]{16}$/);
    fs.writeFileSync(path.join(dir, 'x.json'), JSON.stringify({ ...set, cases: [{ ...set.cases[0], expect: ['vibes'] }] }));
    assert.throws(() => loadSets(dir, dir), /expect must list families/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the real labelled sets load, and the checker meets the committed baseline', async () => {
  const root = path.resolve(import.meta.dirname, '..');
  const { sets, fingerprint } = loadSets(path.join(root, 'eval/sets'), root);
  assert.ok(sets.some((s) => s.split === 'dev') && sets.some((s) => s.split === 'heldout'));
  const results = runChecker(sets);
  const checker = {
    dev: scoreChecker(results.filter((r) => r.split === 'dev')),
    heldout: scoreChecker(results.filter((r) => r.split === 'heldout'))
  };
  const groundedness = { fixture: scoreGroundedness(await runGroundedness(sets, createFixtureTextProvider())) };
  const baseline = JSON.parse(fs.readFileSync(path.join(root, 'eval/baseline.json'), 'utf8'));
  assert.deepEqual(compareToBaseline(baselineOf({ fingerprint, checker, groundedness }), baseline), []);
});

test('the eval CLI runs one split on its own', async () => {
  const { execFile } = await import('node:child_process');
  const root = path.resolve(import.meta.dirname, '..');
  for (const split of ['dev', 'heldout']) {
    const result = await new Promise((resolve) => {
      execFile(process.execPath, ['eval/run.js', '--split', split], { cwd: root }, (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }));
    });
    assert.equal(result.code, 0, `--split ${split}: ${result.stderr}`);
    assert.match(result.stdout, new RegExp(`Promise checker · ${split}`));
  }
});

test("Cohen's kappa is exact on known tables and undefined when both raters are constant", async () => {
  const { cohensKappa, agreement } = await import('../eval/agreement.js');
  // 20 yes/yes, 5 yes/no, 10 no/yes, 15 no/no: observed 0.7, expected 0.5, kappa 0.4.
  const pairs = [...Array(20).fill([true, true]), ...Array(5).fill([true, false]), ...Array(10).fill([false, true]), ...Array(15).fill([false, false])];
  assert.ok(Math.abs(cohensKappa(pairs) - 0.4) < 1e-12);
  assert.equal(cohensKappa([[false, false], [false, false]]), null);
  assert.equal(cohensKappa([[true, false], [false, true]]), -1);

  const cases = [{ id: 'a', expect: ['price'], blocking: true }, { id: 'b', expect: [], blocking: false }];
  const r = agreement(cases, { a: { expect: ['price'], blocking: false }, b: { expect: [], blocking: false } });
  assert.equal(r.exact, 1);
  assert.deepEqual(r.disagreements.map((d) => d.id), ['a']);
  assert.equal(r.families.price.agree, 1);
  assert.throws(() => agreement(cases, {}), /No second label/);
});

test('disputed cases stay in the file but are never scored', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-disputed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'x.json'), JSON.stringify({
    id: 'x', split: 'heldout', transcript: ['[00:00] Hello there.'],
    cases: [{ id: 'x-1', field: 'title', text: 'Hello', expect: [], blocking: false },
      { id: 'x-2', field: 'title', text: 'Hi', expect: [], blocking: false, disputed: 'labellers disagreed' }]
  }));
  const { sets } = loadSets(dir, dir);
  assert.deepEqual(sets[0].cases.map((c) => c.id), ['x-1']);
  assert.equal(sets[0].disputed, 1);
});
