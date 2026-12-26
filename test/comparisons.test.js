import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadComparisonSets, scoreComparisons } from '../eval/comparisons.js';
import { comparisonClaim } from '../shared/comparisons.js';

const set = (cases) => [{ split: 'dev', segments: [{ id: 's1', text: 'One kettle.' }], cases }];
const c = (id, text, verdict) => ({ id, field: 'title', text, verdict });

test('a flag is expected for contradicted and unclear copy, one click only for contradicted', () => {
  // A stand-in checker: the copy says which severity it gets.
  const check = (text) => ({ flags: text === 'quiet' ? [] : [{ code: 'comparison-x', severity: text }] });
  const { bySplit, misses } = scoreComparisons(set([
    c('a', 'error', 'contradicted'), c('b', 'warning', 'contradicted'), c('c', 'error', 'unclear'), c('d', 'quiet', 'supported'), c('e', 'warning', 'none')
  ]), check);
  assert.deepEqual([bySplit.dev.flagPrecision, bySplit.dev.flagRecall], [0.75, 1]);
  assert.deepEqual([bySplit.dev.clickPrecision, bySplit.dev.clickRecall], [0.5, 0.5]);
  assert.deepEqual(misses.map((m) => m.id), ['b', 'c', 'e']);
});

test('a case the labellers dispute is scored only on the questions they agree on', () => {
  const check = () => ({ flags: [{ code: 'comparison-x', severity: 'error' }] });
  const { bySplit } = scoreComparisons(set([{ ...c('a', 'x', 'unclear'), disputed: 'contradicted' }]), check);
  assert.deepEqual([bySplit.dev.flags, bySplit.dev.rightFlags, bySplit.dev.clicks], [1, 1, 0]);
});

test('the comparison sets load, with both splits and every verdict', () => {
  const sets = loadComparisonSets();
  const cases = sets.flatMap((s) => s.cases.map((x) => ({ ...x, split: s.split })));
  assert.equal(new Set(cases.map((x) => x.id)).size, cases.length);
  assert.equal(new Set(cases.filter((x) => x.split === 'dev').map((x) => x.verdict)).size, 4);
  assert.ok(cases.some((x) => x.split === 'heldout'));
});

test('ranked play and a count of wins are gaming terms, not comparisons', () => {
  for (const title of ['Ranked Night With the Squad', 'Solo Ranked Grind to Diamond', 'I Finally Ranked Up', '3 Wins Off the Next Rank']) assert.equal(comparisonClaim(title), null, title);
  for (const title of ['5 Budget Mics Ranked', 'Every Boss Ranked', 'Which Mic Wins?', 'This Mic Wins']) assert.ok(comparisonClaim(title), title);
});
