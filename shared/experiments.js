// Title and thumbnail test results, as recorded from YouTube Studio. Runs in the browser and on the server.
// An inconclusive result is a result: "performed the same" and "stopped early" are first-class outcomes.

import { ctrRead, pct } from './stats.js';

export const OUTCOMES = {
  winner: { label: 'Winner', decisive: true, help: 'Studio named a winner.' },
  preferred: { label: 'Preferred', decisive: true, help: 'Studio showed one option ahead, without calling it a winner.' },
  same: { label: 'Performed the same', decisive: false, help: 'No option was clearly better. Worth recording: it says the framing did not matter much here.' },
  stopped: { label: 'Stopped early', decisive: false, help: 'The test ended before Studio reached a verdict.' }
};

export const SHARE_TOLERANCE = 2; // Studio rounds each share, so the total can be off by a point or two

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDay = (d) => typeof d === 'string' && DAY.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`))
  && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

/**
 * Checks a result against the arms that were tested. Returns a list of problems (empty when valid).
 * result: { startedOn, endedOn, outcome, winnerOption, arms: [{ option, watchShare, impressions, clicks }] }
 */
export function validateResult(result, options) {
  const problems = [];
  const { startedOn, endedOn, outcome, winnerOption, arms = [] } = result;
  if (startedOn != null && !isDay(startedOn)) problems.push('startedOn must be a date (YYYY-MM-DD)');
  if (endedOn != null && !isDay(endedOn)) problems.push('endedOn must be a date (YYYY-MM-DD)');
  if (isDay(startedOn) && isDay(endedOn) && endedOn < startedOn) problems.push('The test cannot end before it started');
  if (outcome != null && !OUTCOMES[outcome]) problems.push(`outcome must be one of: ${Object.keys(OUTCOMES).join(', ')}`);
  if (outcome && OUTCOMES[outcome]?.decisive) {
    if (!options.includes(winnerOption)) problems.push('Pick which option won');
  } else if (winnerOption != null) {
    problems.push('Only a winner or preferred result names an option');
  }
  for (const a of arms) {
    if (!options.includes(a.option)) { problems.push(`Option ${a.option} was not part of this test`); continue; }
    if (a.watchShare != null && (typeof a.watchShare !== 'number' || !(a.watchShare >= 0 && a.watchShare <= 100))) problems.push(`Option ${a.option}: watch time share must be 0–100`);
    for (const k of ['impressions', 'clicks']) {
      if (a[k] != null && !(Number.isInteger(a[k]) && a[k] >= 0 && a[k] <= 1e10)) problems.push(`Option ${a.option}: ${k} must be a whole number`);
    }
    if (Number.isInteger(a.impressions) && Number.isInteger(a.clicks) && a.clicks > a.impressions) problems.push(`Option ${a.option}: clicks cannot exceed impressions`);
  }
  const shares = arms.map((a) => a.watchShare).filter((s) => typeof s === 'number');
  if (shares.length === options.length) {
    const total = shares.reduce((s, x) => s + x, 0);
    if (Math.abs(total - 100) > SHARE_TOLERANCE) problems.push(`Watch time shares add up to ${+total.toFixed(1)}%; they should total 100%`);
  }
  return problems;
}

/** One-line description of an experiment's result, for lists and lessons. */
export function describeResult(exp) {
  if (!exp.outcome) return 'Running';
  const o = OUTCOMES[exp.outcome];
  if (!o.decisive) return o.label;
  const arm = exp.arms.find((a) => a.option === exp.winnerOption);
  const share = arm?.watchShare != null ? `, ${arm.watchShare}% of watch time` : '';
  return `${o.label}: option ${exp.winnerOption} (${arm?.angle || '?'}${share})`;
}

/**
 * The independent CTR read, plus a note when it disagrees with Studio's verdict. Studio judges by watch time
 * share, so a higher-CTR option can lose when the people it brings in leave sooner. That is worth seeing.
 */
export function analyze(exp) {
  const read = ctrRead(exp.arms.map((a) => ({ option: a.option, impressions: a.impressions, clicks: a.clicks })));
  let note = null;
  if (read && exp.outcome && OUTCOMES[exp.outcome].decisive && read.verdict !== 'none' && read.leader !== exp.winnerOption) {
    note = `Studio picked option ${exp.winnerOption} on watch time, while click-through favours option ${read.leader}. `
      + 'The option that gets more clicks is not always the one people keep watching.';
  } else if (read && exp.outcome === 'same' && read.verdict === 'clear') {
    note = `Studio saw no difference in watch time, but click-through clearly favours option ${read.leader} (${pct(read.arms.find((r) => r.option === read.leader).pBest, 0)} likely best).`;
  }
  return { ctr: read, note };
}
