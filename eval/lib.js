// Evaluation harness: scores the promise checker against hand-labelled cases, and scores a text
// provider's output for how well the transcript supports it. Pure functions plus loaders, so tests can
// exercise the scoring maths on tiny inputs.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript, checkCopy } from '../shared/claims.js';
import { contentStems, jaccard } from '../shared/text.js';
import { ANGLES } from '../shared/angles.js';
import { DUPLICATE_THRESHOLD } from '../shared/review.js';
import { validateGeneration } from '../server/providers/schema.js';

export const FAMILIES = ['price', 'duration', 'quantity', 'experience', 'absolute', 'offTopic'];

const FAMILY_BY_CODE = {
  'price-mismatch': 'price', 'price-unverified': 'price',
  'duration-unverified': 'duration', 'duration-mismatch': 'duration',
  'quantity-unsupported': 'quantity', 'quantity-unverified': 'quantity', 'quantity-overstated': 'quantity',
  'experience-unverified': 'experience',
  'absolute-claim': 'absolute', 'absolute-contradicted': 'absolute',
  'off-transcript': 'offTopic'
};

/** The rule family a flag counts toward, or null. Info-level notes never count as a detection. */
export function familyOf(flag) {
  if (flag.severity !== 'warning' && flag.severity !== 'error') return null;
  return FAMILY_BY_CODE[flag.code] || null;
}

const SPLITS = new Set(['dev', 'heldout']);

/** Reads every labelled set, validates its shape, and parses its transcript. */
export function loadSets(setsDir, rootDir) {
  const files = fs.readdirSync(setsDir).filter((f) => f.endsWith('.json')).sort();
  const hash = crypto.createHash('sha256');
  const ids = new Set();
  const sets = files.map((file) => {
    const raw = fs.readFileSync(path.join(setsDir, file), 'utf8');
    const set = JSON.parse(raw);
    const transcript = set.transcriptFile
      ? fs.readFileSync(path.join(rootDir, set.transcriptFile), 'utf8')
      : (set.transcript || []).join('\n');
    hash.update(file).update(raw.replace(/\r\n/g, '\n')).update(transcript.replace(/\r\n/g, '\n'));
    const where = `${file}`;
    if (!SPLITS.has(set.split)) throw new Error(`${where}: split must be "dev" or "heldout"`);
    for (const c of set.cases) {
      if (ids.has(c.id)) throw new Error(`${where}: duplicate case id ${c.id}`);
      ids.add(c.id);
      if (!['title', 'thumbnail'].includes(c.field)) throw new Error(`${where} ${c.id}: field must be title or thumbnail`);
      if (!Array.isArray(c.expect) || c.expect.some((f) => !FAMILIES.includes(f))) {
        throw new Error(`${where} ${c.id}: expect must list families from ${FAMILIES.join(', ')}`);
      }
      if (typeof c.blocking !== 'boolean') throw new Error(`${where} ${c.id}: blocking must be true or false`);
    }
    const segments = parseTranscript(transcript);
    if (!segments.length) throw new Error(`${where}: empty transcript`);
    return { ...set, file, segments };
  });
  return { sets, fingerprint: hash.digest('hex').slice(0, 16) };
}

/** Runs the checker on every case and records what it predicted. */
export function runChecker(sets) {
  const results = [];
  for (const set of sets) {
    const index = indexTranscript(set.segments);
    for (const c of set.cases) {
      const { flags } = checkCopy(c.text, index, c.field);
      const predicted = [...new Set(flags.map(familyOf).filter(Boolean))].sort();
      const suggestion = flags.find((f) => f.suggestion)?.suggestion?.text ?? null;
      results.push({
        set: set.id, split: set.split, case: c,
        expected: [...c.expect].sort(), predicted,
        blockingExpected: c.blocking, blockingPredicted: flags.some((f) => f.severity === 'error'),
        suggestion, flags
      });
    }
  }
  return results;
}

function ratio(num, den) {
  return den ? num / den : null;
}

/** Precision, recall and F1 from a 2x2 confusion table. Undefined ratios are null, not 0 or 1. */
export function prf({ tp, fp, fn }) {
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const f1 = precision != null && recall != null && precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : (tp + fp + fn ? 0 : null);
  return { precision, recall, f1 };
}

function confusion(results, expectedOf, predictedOf) {
  const t = { tp: 0, fp: 0, fn: 0, tn: 0 };
  for (const r of results) {
    const e = expectedOf(r);
    const p = predictedOf(r);
    if (e && p) t.tp++;
    else if (!e && p) t.fp++;
    else if (e && !p) t.fn++;
    else t.tn++;
  }
  return { ...t, ...prf(t) };
}

/** Scores checker results: per family, micro-averaged, export blocking, rewrites, exact matches, misses. */
export function scoreChecker(results) {
  const families = {};
  for (const fam of FAMILIES) {
    families[fam] = confusion(results, (r) => r.expected.includes(fam), (r) => r.predicted.includes(fam));
  }
  const sum = (k) => FAMILIES.reduce((n, fam) => n + families[fam][k], 0);
  const micro = { tp: sum('tp'), fp: sum('fp'), fn: sum('fn') };
  const blocking = confusion(results, (r) => r.blockingExpected, (r) => r.blockingPredicted);

  const withFix = results.filter((r) => r.case.fix);
  const fixes = { total: withFix.length, correct: withFix.filter((r) => r.suggestion === r.case.fix).length };

  const misses = [];
  for (const r of results) {
    const missed = r.expected.filter((f) => !r.predicted.includes(f));
    const extra = r.predicted.filter((f) => !r.expected.includes(f));
    const blockingWrong = r.blockingExpected !== r.blockingPredicted;
    const fixWrong = r.case.fix && r.suggestion !== r.case.fix;
    if (missed.length || extra.length || blockingWrong || fixWrong) {
      misses.push({
        id: r.case.id, set: r.set, split: r.split, field: r.case.field, text: r.case.text, note: r.case.note || '',
        missed, extra,
        blocking: blockingWrong ? { expected: r.blockingExpected, predicted: r.blockingPredicted } : null,
        fix: fixWrong ? { expected: r.case.fix, got: r.suggestion } : null,
        flags: r.flags.filter((f) => f.severity !== 'info').map((f) => `${f.severity}:${f.code} "${f.match}"`)
      });
    }
  }
  const exact = results.filter((r) => r.expected.join() === r.predicted.join() && r.blockingExpected === r.blockingPredicted).length;
  return {
    cases: results.length,
    exactMatch: ratio(exact, results.length),
    families, micro: { ...micro, ...prf(micro) }, blocking, fixes, misses
  };
}

/** Generates options for every set with `provider`, then checks each one against its own transcript. */
export async function runGroundedness(sets, provider, { variations = 2 } = {}) {
  const records = [];
  for (const set of sets) {
    const index = indexTranscript(set.segments);
    const segmentIds = set.segments.map((s) => s.id);
    const project = { title: set.topic, topic: set.brief?.topic ?? '', audience: set.brief?.audience ?? '', goal: set.brief?.goal ?? '' };
    for (let variation = 0; variation < variations; variation++) {
      const titles = [];
      for (const [slot, angle] of ANGLES.entries()) {
        const base = { set: set.id, split: set.split, angle: angle.key, variation };
        let out;
        const started = Date.now();
        try {
          const raw = await provider.generate({ project, segments: set.segments, angle, slot, variation, avoidTitles: titles });
          out = validateGeneration(raw, segmentIds);
        } catch (err) {
          records.push({ ...base, valid: false, error: err.message, ms: Date.now() - started });
          continue;
        }
        const title = checkCopy(out.title, index, 'title');
        const thumb = checkCopy(out.thumbnailText, index, 'thumbnail');
        const flags = [...title.flags, ...thumb.flags];
        const ranked = new Set(title.evidence.map((e) => e.segmentId));
        titles.push(out.title);
        records.push({
          ...base, valid: true, ms: Date.now() - started,
          title: out.title, thumbnailText: out.thumbnailText,
          blocking: flags.some((f) => f.severity === 'error'),
          warned: flags.some((f) => f.severity === 'warning'),
          coverage: title.coverage.ratio,
          citesEvidence: out.evidenceSegmentIds.length > 0,
          evidenceAgrees: out.evidenceSegmentIds.some((id) => ranked.has(id)),
          titleFits: out.title.length <= 70,
          thumbFits: out.thumbnailText.split(/\s+/).filter(Boolean).length <= 5,
          flags: flags.filter((f) => f.severity !== 'info').map((f) => `${f.severity}:${f.code} "${f.match}"`)
        });
      }
      // Distinctness across the three angles of one round, as the package review measures it.
      const round = records.filter((r) => r.set === set.id && r.variation === variation && r.valid);
      for (const r of round) {
        const mine = contentStems(r.title);
        r.distinct = round.every((o) => o === r || jaccard(mine, contentStems(o.title)) < DUPLICATE_THRESHOLD);
      }
    }
  }
  return records;
}

export function scoreGroundedness(records) {
  const valid = records.filter((r) => r.valid);
  const rate = (pred, of = valid) => ratio(of.filter(pred).length, of.length);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const ms = records.map((r) => r.ms).sort((a, b) => a - b);
  return {
    generations: records.length,
    validRate: rate((r) => r.valid, records),
    blockingFreeRate: rate((r) => !r.blocking),
    warningFreeRate: rate((r) => !r.blocking && !r.warned),
    meanCoverage: mean(valid.map((r) => r.coverage)),
    citesEvidenceRate: rate((r) => r.citesEvidence),
    evidenceAgreementRate: rate((r) => r.evidenceAgrees),
    distinctRate: rate((r) => r.distinct),
    fitsRate: rate((r) => r.titleFits && r.thumbFits),
    p50Ms: ms.length ? ms[Math.floor((ms.length - 1) / 2)] : null,
    flagged: valid.filter((r) => r.blocking || r.warned).map((r) => ({ set: r.set, angle: r.angle, variation: r.variation, title: r.title, thumbnailText: r.thumbnailText, flags: r.flags })),
    failures: records.filter((r) => !r.valid).map((r) => ({ set: r.set, angle: r.angle, variation: r.variation, error: r.error }))
  };
}

// ---- Baseline gate -------------------------------------------------------------------------------

const GATED_CHECKER = ['precision', 'recall'];
const GATED_GROUNDEDNESS = ['validRate', 'blockingFreeRate', 'warningFreeRate', 'meanCoverage', 'evidenceAgreementRate', 'distinctRate', 'fitsRate'];
const EPSILON = 1e-9;

/** Numbers worth gating, in a stable shape that is easy to diff in review. */
export function baselineOf({ fingerprint, checker, groundedness }) {
  const round = (x) => (x == null ? null : Number(x.toFixed(4)));
  const out = { fingerprint, checker: {}, groundedness: {} };
  for (const [split, s] of Object.entries(checker)) {
    out.checker[split] = { blocking: { precision: round(s.blocking.precision), recall: round(s.blocking.recall) }, micro: { precision: round(s.micro.precision), recall: round(s.micro.recall) } };
    for (const fam of FAMILIES) out.checker[split][fam] = { precision: round(s.families[fam].precision), recall: round(s.families[fam].recall) };
    out.checker[split].fixes = s.fixes.total ? round(s.fixes.correct / s.fixes.total) : null;
  }
  for (const [provider, g] of Object.entries(groundedness)) {
    out.groundedness[provider] = Object.fromEntries(GATED_GROUNDEDNESS.map((k) => [k, round(g[k])]));
  }
  return out;
}

/** Lists every gated number that got worse than the baseline. Improvements never fail. */
export function compareToBaseline(current, baseline) {
  const problems = [];
  if (baseline.fingerprint !== current.fingerprint) {
    problems.push('The labelled sets changed since the baseline was recorded. Review the new numbers and run `npm run eval -- --update-baseline`.');
    return problems;
  }
  const worse = (label, now, then) => {
    if (then == null) return;
    if (now == null || now < then - EPSILON) problems.push(`${label}: ${fmt(now)} (baseline ${fmt(then)})`);
  };
  for (const [split, b] of Object.entries(baseline.checker || {})) {
    const c = current.checker[split];
    if (!c) continue;
    for (const [group, metrics] of Object.entries(b)) {
      if (group === 'fixes') { worse(`checker ${split} rewrite accuracy`, c.fixes, metrics); continue; }
      for (const k of GATED_CHECKER) worse(`checker ${split} ${group} ${k}`, c[group]?.[k], metrics[k]);
    }
  }
  for (const [provider, b] of Object.entries(baseline.groundedness || {})) {
    const c = current.groundedness[provider];
    if (!c) continue;
    for (const k of GATED_GROUNDEDNESS) worse(`groundedness ${provider} ${k}`, c[k], b[k]);
  }
  return problems;
}

export function fmt(x) {
  return x == null ? '—' : `${(x * 100).toFixed(1)}%`;
}
