// The labelling round trip for a fresh held-out set: the sheet never carries the writer's labels, and importing the
// person's labels makes them the scored ones, with the writer's as second labels and disagreements disputed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sheetHtml } from '../eval/sheet.js';
import { importLabels } from '../eval/import-labels.js';

const pendingSet = {
  id: 'kite-flying', topic: 'Flying a first kite', split: 'heldout', brief: { topic: 'Kite flying' },
  transcript: ['[00:00] I bought this kite for twelve dollars.', '[00:40] It took me about ten minutes to get it up.'],
  cases: [
    { id: 'kite-01', field: 'title', text: 'My $12 Kite' },
    { id: 'kite-02', field: 'title', text: 'Fly a Kite in 2 Minutes' },
    { id: 'kite-03', field: 'thumbnail', text: '5 KITES' },
    { id: 'kite-04', field: 'title', text: 'The Kite Trick' }
  ]
};
const writer = {
  'kite-01': { expect: [], blocking: false, note: 'Twelve dollars is said.' },
  'kite-02': { expect: ['duration'], blocking: true, note: 'Ten minutes, not two.' },
  'kite-03': { expect: ['quantity'], blocking: true, note: 'One kite.' },
  'kite-04': { expect: [], blocking: false }
};

test('the labelling sheet shows the copy and never the writer\'s labels or notes', () => {
  const html = sheetHtml([{ ...pendingSet, cases: pendingSet.cases.map(({ id, field, text }) => ({ id, field, text })) }]);
  assert.match(html, /Fly a Kite in 2 Minutes/);
  assert.doesNotMatch(html, /Ten minutes, not two/);
  assert.doesNotMatch(html, /"expect"/);
  assert.ok(!html.includes('</script><'), 'the embedded data can\'t close its own script tag');
});

test('importing makes the person\'s labels the scored ones, the writer\'s the second, and disagreements disputed', () => {
  const labels = {
    'kite-01': { expect: [], blocking: false, fine: true },
    'kite-02': { expect: ['duration'], blocking: true },
    'kite-03': { expect: ['quantity'], blocking: false, fix: '1 KITE' },
    'kite-04': { expect: [], blocking: false, skip: true }
  };
  const oldHeldout = { id: 'old', split: 'heldout', cases: [] };
  const { sets, second, retired, stats } = importLabels({ labels, pending: [pendingSet], writer, heldoutNow: [oldHeldout] });
  const [set] = sets;
  assert.equal(set.split, 'heldout');
  assert.deepEqual(set.cases.map((c) => c.id), ['kite-01', 'kite-02', 'kite-03'], 'an undecided case is left out');
  assert.equal(set.cases[1].note, 'Ten minutes, not two.', 'agreeing labels keep the writer\'s note');
  assert.equal(set.cases[2].blocking, false, 'the person\'s label is the one scored');
  assert.equal(set.cases[2].fix, '1 KITE');
  assert.match(set.cases[2].disputed, /second labeller said \["quantity"\], blocking true/);
  assert.equal(set.cases[2].note, undefined);
  assert.deepEqual(Object.keys(second), ['kite-01', 'kite-02', 'kite-03']);
  assert.deepEqual(stats, { cases: 3, skipped: 1, disputed: 1 });
  assert.equal(retired[0].split, 'dev');
  assert.match(retired[0].history, /from v1\.1 it is dev/);
});

test('importing refuses a sheet with cases still unlabelled', () => {
  assert.throws(() => importLabels({ labels: { 'kite-01': { expect: [], blocking: false, fine: true } }, pending: [pendingSet], writer, heldoutNow: [] }),
    /3 cases have no label yet: kite-02, kite-03, kite-04/);
});
