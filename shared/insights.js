// What the recorded tests add up to. Every count is shown next to what chance alone would give, and nothing is
// called a pattern until there are enough decisive tests. Inconclusive tests are counted, not dropped.

import { ANGLES } from './angles.js';
import { PATTERNS, analyzeTitle } from './patterns.js';
import { OUTCOMES } from './experiments.js';

export const MIN_DECISIVE = 5;

const angleKey = (label) => ANGLES.find((a) => a.label === label || a.key === label)?.key || null;

/**
 * experiments: finished tests ({ outcome, winnerOption, arms: [{ option, angle, title }] }).
 * Returns totals, per-angle wins and per-pattern contrasts, each with an `expected` count under chance.
 */
export function summarizeResults(experiments) {
  const finished = experiments.filter((e) => e.outcome && OUTCOMES[e.outcome]);
  const decisive = finished.filter((e) => OUTCOMES[e.outcome].decisive && e.arms.some((a) => a.option === e.winnerOption));
  const totals = {
    tests: finished.length,
    decisive: decisive.length,
    same: finished.filter((e) => e.outcome === 'same').length,
    stopped: finished.filter((e) => e.outcome === 'stopped').length
  };

  const angles = ANGLES.map((angle) => {
    const tests = decisive.filter((e) => e.arms.some((a) => angleKey(a.angle) === angle.key));
    const won = tests.filter((e) => angleKey(e.arms.find((a) => a.option === e.winnerOption).angle) === angle.key).length;
    const expected = tests.reduce((s, e) => s + e.arms.filter((a) => angleKey(a.angle) === angle.key).length / e.arms.length, 0);
    const tied = finished.filter((e) => e.outcome === 'same' && e.arms.some((a) => angleKey(a.angle) === angle.key)).length;
    return { key: angle.key, label: angle.label, tests: tests.length, won, expected, tied };
  }).filter((a) => a.tests || a.tied);

  // A test says something about a pattern only if some options had it and some didn't.
  const patterns = PATTERNS.map((p) => {
    let tests = 0; let winnerHad = 0; let expected = 0;
    for (const e of decisive) {
      const has = e.arms.map((a) => analyzeTitle(a.title).patterns.includes(p.key));
      const n = has.filter(Boolean).length;
      if (!n || n === has.length) continue;
      tests++;
      expected += n / has.length;
      if (has[e.arms.findIndex((a) => a.option === e.winnerOption)]) winnerHad++;
    }
    return { key: p.key, label: p.label, tests, winnerHad, expected };
  }).filter((p) => p.tests).sort((a, b) => b.tests - a.tests || (b.winnerHad - b.expected) - (a.winnerHad - a.expected));

  return { totals, angles, patterns, sufficient: decisive.length >= MIN_DECISIVE };
}

/**
 * A starting draft for a lesson from one test, in plain words, for the creator to rewrite. Returns the text and
 * what it favours (the winning framing), or no preference for an inconclusive test.
 */
export function draftLesson(exp) {
  if (!exp.outcome) return null;
  const o = OUTCOMES[exp.outcome];
  if (o.decisive) {
    const win = exp.arms.find((a) => a.option === exp.winnerOption);
    const others = exp.arms.filter((a) => a !== win).map((a) => a.angle);
    if (!win) return null;
    const how = exp.outcome === 'winner' ? 'beat' : 'edged out';
    return { text: `The ${win.angle.toLowerCase()} framing ${how} ${others.map((x) => x.toLowerCase()).join(' and ')}: "${win.title}"`.slice(0, 300),
      favours: angleKey(win.angle) ? { angle: angleKey(win.angle) } : null };
  }
  if (exp.outcome === 'same') {
    return { text: `${exp.arms.map((a) => a.angle).join(', ')} performed the same: the framing did not decide this one.`, favours: null };
  }
  return { text: 'Test stopped early: ', favours: null };
}

const ANGLE_KEYS = ANGLES.map((a) => a.key);
const PATTERN_KEYS = PATTERNS.map((p) => p.key);

/** A lesson may favour one framing or one title pattern, or nothing. Returns a problem message or null. */
export function favoursProblem(f) {
  if (f == null) return null;
  if (typeof f !== 'object' || Array.isArray(f)) return 'favours must be an object';
  const keys = Object.keys(f);
  if (keys.length !== 1) return 'favours names exactly one framing or one pattern';
  if (keys[0] === 'angle') return ANGLE_KEYS.includes(f.angle) ? null : `favours.angle must be one of ${ANGLE_KEYS.join(', ')}`;
  if (keys[0] === 'pattern') return PATTERN_KEYS.includes(f.pattern) ? null : `favours.pattern must be one of ${PATTERN_KEYS.join(', ')}`;
  return 'favours names an angle or a pattern';
}

export function favoursLabel(f) {
  if (!f) return null;
  if (f.angle) return `${ANGLES.find((a) => a.key === f.angle)?.label} framing`;
  return PATTERNS.find((p) => p.key === f.pattern)?.label;
}
