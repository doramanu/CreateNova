#!/usr/bin/env node
// npm run eval [-- --check | --update-baseline | --provider fixture,openai | --split dev|heldout
//                  | --json file | --markdown file | --verbose]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../server/config.js';
import { createFixtureTextProvider } from '../server/providers/fixtureText.js';
import { createOpenAITextProvider } from '../server/providers/openaiText.js';
import {
  FAMILIES, loadSets, runChecker, scoreChecker, runGroundedness, scoreGroundedness,
  baselineOf, compareToBaseline, fmt
} from './lib.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const BASELINE = path.join(here, 'baseline.json');

function parseArgs(argv) {
  const args = { providers: ['fixture'], split: null, check: false, update: false, json: null, markdown: null, verbose: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--check') args.check = true;
    else if (a === '--update-baseline') args.update = true;
    else if (a === '--verbose') args.verbose = true;
    else if (a === '--provider') args.providers = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--split') args.split = argv[++i];
    else if (a === '--json') args.json = argv[++i];
    else if (a === '--markdown') args.markdown = argv[++i];
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (args.split && !['dev', 'heldout'].includes(args.split)) throw new Error('--split must be dev or heldout');
  if ((args.check || args.update) && args.split) throw new Error('--check and --update-baseline need every split');
  return args;
}

function providerFor(name) {
  if (name === 'fixture') return createFixtureTextProvider();
  if (name === 'openai') {
    const { openai } = loadConfig();
    if (!openai.apiKey) throw new Error('--provider openai needs OPENAI_API_KEY (in the environment or .env).');
    return createOpenAITextProvider(openai);
  }
  throw new Error(`Unknown provider: ${name}`);
}

// ---- Reporting ------------------------------------------------------------------------------------

const pad = (s, n) => String(s).padEnd(n);
const lpad = (s, n) => String(s).padStart(n);

function checkerTable(name, s) {
  const lines = [`  ${pad(name, 12)} ${lpad('TP', 4)} ${lpad('FP', 4)} ${lpad('FN', 4)} ${lpad('TN', 4)}  ${lpad('precision', 9)} ${lpad('recall', 7)} ${lpad('F1', 7)}`];
  const row = (label, t) => lines.push(`  ${pad(label, 12)} ${lpad(t.tp, 4)} ${lpad(t.fp, 4)} ${lpad(t.fn, 4)} ${lpad(t.tn ?? '', 4)}  ${lpad(fmt(t.precision), 9)} ${lpad(fmt(t.recall), 7)} ${lpad(fmt(t.f1), 7)}`);
  for (const fam of FAMILIES) row(fam, s.families[fam]);
  row('all rules', s.micro);
  row('blocks export', s.blocking);
  lines.push(`  exact match ${fmt(s.exactMatch)} of ${s.cases} cases · rewrites ${s.fixes.correct}/${s.fixes.total} correct`);
  return lines.join('\n');
}

function missLines(misses) {
  return misses.map((m) => {
    const parts = [];
    if (m.missed.length) parts.push(`missed ${m.missed.join(', ')}`);
    if (m.extra.length) parts.push(`false alarm ${m.extra.join(', ')}`);
    if (m.blocking) parts.push(m.blocking.expected ? 'should block export' : 'blocks export but should not');
    if (m.fix) parts.push(`rewrite "${m.fix.got ?? 'none'}" ≠ "${m.fix.expected}"`);
    const flags = m.flags.length ? `\n        checker: ${m.flags.join('; ')}` : '\n        checker: no warnings';
    return `    ${pad(m.id, 8)} [${m.split}] ${m.field} "${m.text}" → ${parts.join('; ')}${flags}`;
  }).join('\n');
}

function groundednessBlock(provider, g, verbose) {
  const lines = [
    `  ${provider}: ${g.generations} generations, p50 ${g.p50Ms} ms`,
    `    valid output          ${fmt(g.validRate)}`,
    `    no blocking flags     ${fmt(g.blockingFreeRate)}`,
    `    no warnings at all    ${fmt(g.warningFreeRate)}`,
    `    title coverage (mean) ${fmt(g.meanCoverage)}`,
    `    cites evidence        ${fmt(g.citesEvidenceRate)}   agrees with checker's top evidence ${fmt(g.evidenceAgreementRate)}`,
    `    distinct angles       ${fmt(g.distinctRate)}   fits phone limits ${fmt(g.fitsRate)}`
  ];
  const show = verbose ? g.flagged : g.flagged.slice(0, 8);
  if (show.length) {
    lines.push('    flagged generations:');
    for (const f of show) lines.push(`      ${f.set}/${f.angle}#${f.variation} "${f.title}" | "${f.thumbnailText}" → ${f.flags.join('; ')}`);
    if (show.length < g.flagged.length) lines.push(`      … ${g.flagged.length - show.length} more (--verbose)`);
  }
  for (const f of g.failures) lines.push(`    failed: ${f.set}/${f.angle}#${f.variation} ${f.error}`);
  return lines.join('\n');
}

function markdownReport(report) {
  const out = ['# CreateNova eval', '', `Labelled sets fingerprint \`${report.fingerprint}\``, ''];
  for (const [split, s] of Object.entries(report.checker)) {
    out.push(`## Promise checker · ${split} (${s.cases} cases)`, '', '| Rule | TP | FP | FN | TN | Precision | Recall | F1 |', '|---|--:|--:|--:|--:|--:|--:|--:|');
    const row = (label, t) => out.push(`| ${label} | ${t.tp} | ${t.fp} | ${t.fn} | ${t.tn ?? ''} | ${fmt(t.precision)} | ${fmt(t.recall)} | ${fmt(t.f1)} |`);
    for (const fam of FAMILIES) row(fam, s.families[fam]);
    row('**all rules**', s.micro);
    row('**blocks export**', s.blocking);
    out.push('', `Exact match ${fmt(s.exactMatch)} · rewrites ${s.fixes.correct}/${s.fixes.total} correct`, '');
  }
  for (const [provider, g] of Object.entries(report.groundedness)) {
    out.push(`## Generation groundedness · ${provider}`, '', '| Metric | Value |', '|---|--:|');
    out.push(`| Generations | ${g.generations} |`, `| Valid output | ${fmt(g.validRate)} |`, `| No blocking flags | ${fmt(g.blockingFreeRate)} |`,
      `| No warnings | ${fmt(g.warningFreeRate)} |`, `| Mean title coverage | ${fmt(g.meanCoverage)} |`,
      `| Evidence agrees with checker | ${fmt(g.evidenceAgreementRate)} |`, `| Distinct angles | ${fmt(g.distinctRate)} |`, `| Fits phone limits | ${fmt(g.fitsRate)} |`, '');
  }
  const misses = report.checker.all?.misses || [];
  if (misses.length) {
    out.push(`## Misses (${misses.length})`, '', '| Case | Split | Copy | Problem | Checker said |', '|---|---|---|---|---|');
    for (const m of misses) {
      const problem = [m.missed.length && `missed ${m.missed.join(', ')}`, m.extra.length && `false alarm ${m.extra.join(', ')}`,
        m.blocking && (m.blocking.expected ? 'should block' : 'should not block'), m.fix && 'wrong rewrite'].filter(Boolean).join('; ');
      out.push(`| ${m.id} | ${m.split} | ${m.text.replace(/\|/g, '\\|')} | ${problem} | ${(m.flags.join('; ') || '—').replace(/\|/g, '\\|')} |`);
    }
  }
  if (report.regressions?.length) out.push('', '## Regressions', '', ...report.regressions.map((r) => `- ${r}`));
  return `${out.join('\n')}\n`;
}

// ---- Main -----------------------------------------------------------------------------------------

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const { sets: allSets, fingerprint } = loadSets(path.join(here, 'sets'), root);
  const sets = args.split ? allSets.filter((s) => s.split === args.split) : allSets;

  const results = runChecker(sets);
  const checker = {};
  for (const split of ['dev', 'heldout']) {
    const subset = results.filter((r) => r.split === split);
    if (subset.length) checker[split] = scoreChecker(subset);
  }
  checker.all = scoreChecker(results);

  const groundedness = {};
  for (const name of args.providers) groundedness[name] = scoreGroundedness(await runGroundedness(sets, providerFor(name)));

  const report = { fingerprint, checker, groundedness };

  const disputed = sets.reduce((n, s) => n + (s.disputed || 0), 0);
  console.log(`\nCreateNova eval · ${sets.length} transcripts · ${results.length} labelled cases${disputed ? ` (${disputed} disputed, not scored)` : ''} · sets ${fingerprint}\n`);
  for (const [split, s] of Object.entries(checker)) {
    console.log(`Promise checker · ${split}`);
    console.log(checkerTable('rule', s), '\n');
  }
  if (checker.all.misses.length) console.log(`Misses (${checker.all.misses.length})\n${missLines(checker.all.misses)}\n`);
  console.log('Generation groundedness');
  for (const [name, g] of Object.entries(groundedness)) console.log(groundednessBlock(name, g, args.verbose), '\n');

  // Only the splits that ran: `--split heldout` has no dev numbers to record.
  const splits = Object.fromEntries(['dev', 'heldout'].filter((s) => checker[s]).map((s) => [s, checker[s]]));
  const current = baselineOf({ fingerprint, checker: splits, groundedness });
  let exitCode = 0;
  if (args.update) {
    let previous = {};
    try { previous = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch { /* first baseline */ }
    // Keep baselines for providers that were not run this time (an OpenAI run needs a key).
    current.groundedness = { ...(previous.groundedness || {}), ...current.groundedness };
    fs.writeFileSync(BASELINE, `${JSON.stringify(current, null, 2)}\n`);
    console.log(`Baseline written to ${path.relative(root, BASELINE)}.`);
  } else if (args.check) {
    let baseline;
    try { baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8')); } catch {
      throw new Error('No eval/baseline.json yet. Run `npm run eval -- --update-baseline` and commit it.');
    }
    report.regressions = compareToBaseline(current, baseline);
    if (report.regressions.length) {
      console.log(`Worse than the baseline:\n${report.regressions.map((r) => `  - ${r}`).join('\n')}`);
      exitCode = 1;
    } else {
      console.log('No metric is worse than eval/baseline.json.');
    }
  }

  if (args.json) fs.writeFileSync(args.json, `${JSON.stringify(report, null, 2)}\n`);
  const md = markdownReport(report);
  if (args.markdown) fs.writeFileSync(args.markdown, md);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  process.exitCode = exitCode;
}

main().catch((err) => {
  console.error(`eval: ${err.message}`);
  process.exitCode = 2;
});
