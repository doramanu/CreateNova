// The pilot report: how creators actually use CreateNova, computed from what the app already stores.
// Nothing extra is tracked. The report reads only accounts that ticked the pilot box (plus the built-in
// local user, whose data belongs to whoever runs it), skips demo projects, and contains counts and rule
// names only: no titles, transcripts, images, emails or ids.
//
// Its most useful part replays the promise checker over every saved version of every option. A flag that
// disappears in the creator's next edit was probably worth raising; one that ships in an export anyway is
// a candidate false alarm (or a deliberate choice). That is checker evidence from people who did not
// write the checker, which the labelled eval cannot provide.

import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript, checkCopy, familyOf, FAMILIES, VIDEO_FORMATS } from '../shared/claims.js';
import { thumbnailTextOf } from '../shared/layers.js';
import { REASONS, QUIETABLE } from '../shared/feedback.js';
import { applySuggestion } from '../shared/rewrite.js';

const OUTCOMES = ['fixed', 'regenerated', 'restored', 'exported', 'open'];
const WORDING = ['offered', 'used', 'kept', 'changed', 'notExported'];
const emptyWording = () => Object.fromEntries(FAMILIES.map((f) => [f, Object.fromEntries(WORDING.map((k) => [k, 0]))]));
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const parse = (s) => { try { return JSON.parse(s); } catch { return {}; } };

/** Promise-checker flags on one saved version, keyed so the same flag can be followed across versions. */
function flagsOf(data, index) {
  const out = new Map();
  for (const [field, text] of [['title', data.title], ['thumbnail', thumbnailTextOf(data.layers)]]) {
    for (const f of checkCopy(text || '', index, field).flags) {
      const family = familyOf(f);
      if (family) out.set(`${field}|${f.code}|${String(f.match).toLowerCase()}`, family);
    }
  }
  return out;
}

/**
 * Follows each flag through a variant's versions (oldest first). A flag's run ends when a version without it
 * is saved; how that version came about says what happened: the creator edited it away, asked for a new
 * take, or restored an older version. Runs still going at the end either shipped in an export or are open.
 */
export function flagLifecycle(versions, exportedVersions, index) {
  const tally = Object.fromEntries(FAMILIES.map((f) => [f, Object.fromEntries([['raised', 0], ...OUTCOMES.map((o) => [o, 0])])]));
  let active = new Map(); // key -> { family, exported }
  for (const v of versions) {
    const now = flagsOf(v.data, index);
    const how = v.source === 'edit' ? 'fixed' : v.source === 'generated' ? 'regenerated' : v.source.startsWith('restore') ? 'restored' : 'regenerated';
    for (const [key, run] of active) if (!now.has(key)) tally[run.family][how]++;
    const next = new Map();
    for (const [key, family] of now) {
      const run = active.get(key) || (tally[family].raised++, { family, exported: false });
      if (exportedVersions.has(v.version)) run.exported = true;
      next.set(key, run);
    }
    active = next;
  }
  for (const run of active.values()) tally[run.family][run.exported ? 'exported' : 'open']++;
  return tally;
}

/**
 * Follows each suggested wording through a variant's versions. A suggestion counts as used when the creator's next
 * edit is exactly what it proposed, and as kept when the last export after that still says it.
 */
export function suggestionLifecycle(versions, exportedVersions, index) {
  const tally = emptyWording();
  const textsOf = (data) => ({ title: data.title || '', thumbnail: thumbnailTextOf(data.layers) });
  const same = (a, b) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
  const offered = new Set();
  const used = [];
  let open = []; // the suggestions showing on the previous version
  for (const v of versions) {
    const texts = textsOf(v.data);
    if (v.source === 'edit') {
      for (const s of open) {
        if (same(texts[s.field], s.after) && !same(texts[s.field], s.before)) used.push({ ...s, version: v.version });
      }
    }
    open = [];
    for (const [field, text] of Object.entries(texts)) {
      for (const f of checkCopy(text, index, field).flags) {
        const family = familyOf(f);
        const after = family && f.suggestion ? applySuggestion(text, f.suggestion) : null;
        if (!after) continue;
        const key = `${field}|${f.code}|${String(f.match).toLowerCase()}`;
        if (!offered.has(key)) { offered.add(key); tally[family].offered++; }
        open.push({ key, family, field, before: text, after });
      }
    }
  }
  // One per flag, the latest time it was used.
  for (const s of new Map(used.map((u) => [u.key, u])).values()) {
    tally[s.family].used++;
    const shipped = versions.filter((v) => v.version >= s.version && exportedVersions.has(v.version)).at(-1);
    tally[s.family][!shipped ? 'notExported' : same(textsOf(shipped.data)[s.field], s.after) ? 'kept' : 'changed']++;
  }
  return tally;
}

/** The report reads flag verdicts and quiet rules, which arrived in schema 9. */
export const PILOT_MIN_SCHEMA = 9;

export function pilotReport(db, { includeLocal = true, now = new Date() } = {}) {
  const accountsTotal = db.prepare('SELECT COUNT(*) AS n FROM users WHERE is_local = 0').get().n;
  const people = db.prepare('SELECT id, is_local FROM users WHERE pilot_opt_in = 1 OR (is_local = 1 AND ?) ORDER BY is_local DESC, created_at')
    .all(includeLocal ? 1 : 0);

  const projectsOf = db.prepare('SELECT * FROM projects WHERE owner_id = ? AND is_demo = 0');
  const variantsOf = db.prepare('SELECT id FROM variants WHERE project_id = ?');
  const versionsOf = db.prepare('SELECT version, source, data, created_at FROM variant_versions WHERE variant_id = ? ORDER BY version');
  const exportsOf = db.prepare('SELECT id, manifest, created_at FROM exports WHERE project_id = ? ORDER BY created_at');
  const testsOf = db.prepare('SELECT outcome, export_id FROM experiments WHERE project_id = ?');
  const lessonsOf = db.prepare('SELECT COUNT(*) AS n FROM lessons WHERE owner_id = ?');
  const verdictsOf = db.prepare(`SELECT f.code, f.severity, f.verdict, f.reason, p.id AS project_id FROM flag_feedback f JOIN variants v ON v.id = f.variant_id
    JOIN projects p ON p.id = v.project_id WHERE p.owner_id = ? AND p.is_demo = 0`);
  const quietOf = db.prepare('SELECT code FROM quiet_rules WHERE owner_id = ?');
  const lessonLinksOf = db.prepare('SELECT COUNT(*) AS n FROM project_lessons pl JOIN projects p ON p.id = pl.project_id WHERE p.owner_id = ? AND p.is_demo = 0');

  const funnel = { started: 0, transcript: 0, generated: 0, edited: 0, exported: 0, tested: 0 };
  const checker = Object.fromEntries(FAMILIES.map((f) => [f, Object.fromEntries([['raised', 0], ...OUTCOMES.map((o) => [o, 0])])]));
  const exportedOptions = { total: 0, editedFirst: 0, editsBefore: [] };
  const hoursToFirstExport = [];
  const hoursToTestedExport = [];
  const wording = emptyWording();
  const outcomes = {};
  const accounts = [];
  // Creators' verdicts on flags: the only labels that don't come from the checker's author.
  const judged = Object.fromEntries(FAMILIES.map((f) => [f, { fair: 0, wrong: 0, reasons: Object.fromEntries(Object.keys(REASONS).map((k) => [k, 0])) }]));
  // How many accounts quieted each "check this" rule: the strongest sign a rule annoys the people it serves.
  const quieted = Object.fromEntries(Object.keys(QUIETABLE).map((c) => [c, 0]));
  // The same signals per video type: a rule that serves lessons can annoy people whose videos show more than they say.
  const byType = Object.fromEntries(VIDEO_FORMATS.map((f) => [f, { projects: 0, exported: 0, flagsRaised: 0, flagsFixed: 0, flagsExported: 0, fair: 0, wrong: 0, shown: 0 }]));
  let lessons = 0, lessonLinks = 0;

  let anon = 0;
  for (const person of people) {
    const row = { account: person.is_local ? 'local' : `A${++anon}`, projects: 0, exported: 0, tested: 0, flagsRaised: 0, flagsFixed: 0, flagsExported: 0 };
    const typeOf = new Map();
    for (const p of projectsOf.all(person.id)) {
      const type = byType[p.format || 'lesson']; // databases from before schema 20 have no type
      typeOf.set(p.id, type);
      type.projects++;
      row.projects++;
      funnel.started++;
      const segments = parseTranscript(p.transcript);
      if (segments.length) funnel.transcript++;
      const index = indexTranscript(segments, { format: p.format });
      const exports = exportsOf.all(p.id).map((e) => ({ ...parse(e.manifest), rowId: e.id, createdAt: e.created_at }));
      const exportedBy = new Map();
      for (const e of exports) for (const v of e.variants || []) {
        if (!exportedBy.has(v.variantId)) exportedBy.set(v.variantId, new Set());
        exportedBy.get(v.variantId).add(v.version);
      }
      let generated = false, edited = false;
      for (const { id } of variantsOf.all(p.id)) {
        const versions = versionsOf.all(id).map((v) => ({ ...v, data: parse(v.data) }));
        if (versions.some((v) => v.source === 'generated')) generated = true;
        if (versions.some((v) => v.source === 'edit')) edited = true;
        const shipped = exportedBy.get(id) || new Set();
        const tally = flagLifecycle(versions, shipped, index);
        const words = suggestionLifecycle(versions, shipped, index);
        for (const f of FAMILIES) for (const k of WORDING) wording[f][k] += words[f][k];
        for (const f of FAMILIES) for (const [k, n] of Object.entries(tally[f])) checker[f][k] += n;
        for (const total of [row, type]) {
          total.flagsRaised += FAMILIES.reduce((s, f) => s + tally[f].raised, 0);
          total.flagsFixed += FAMILIES.reduce((s, f) => s + tally[f].fixed, 0);
          total.flagsExported += FAMILIES.reduce((s, f) => s + tally[f].exported, 0);
        }
        for (const version of shipped) {
          const edits = versions.filter((v) => v.version <= version && v.source === 'edit').length;
          exportedOptions.total++;
          if (edits) exportedOptions.editedFirst++;
          exportedOptions.editsBefore.push(edits);
        }
      }
      if (generated) funnel.generated++;
      if (edited) funnel.edited++;
      if (exports.length) {
        funnel.exported++;
        row.exported++;
        type.exported++;
        hoursToFirstExport.push((Date.parse(exports[0].createdAt) - Date.parse(p.created_at)) / 3600000);
      }
      const tests = testsOf.all(p.id);
      // A Studio test is run on an export the creator was ready to publish.
      const tested = exports.find((e) => tests.some((t) => t.export_id === e.rowId));
      if (tested) hoursToTestedExport.push((Date.parse(tested.createdAt) - Date.parse(p.created_at)) / 3600000);
      const finished = tests.filter((t) => t.outcome);
      if (finished.length) { funnel.tested++; row.tested++; }
      for (const t of finished) outcomes[t.outcome] = (outcomes[t.outcome] || 0) + 1;
    }
    for (const v of verdictsOf.all(person.id)) {
      const fam = familyOf(v);
      if (!fam) continue;
      judged[fam][v.verdict]++;
      if (v.reason) judged[fam].reasons[v.reason]++;
      const type = typeOf.get(v.project_id);
      type[v.verdict]++;
      if (v.reason === 'shown') type.shown++;
    }
    for (const q of quietOf.all(person.id)) if (q.code in quieted) quieted[q.code]++;
    lessons += lessonsOf.get(person.id).n;
    lessonLinks += lessonLinksOf.get(person.id).n;
    accounts.push(row);
  }

  return {
    schema: 'createnova.pilot/1',
    generatedAt: now.toISOString(),
    accounts: { included: people.filter((p) => !p.is_local).length, total: accountsTotal, local: people.some((p) => p.is_local) },
    funnel,
    exportedOptions: { total: exportedOptions.total, editedFirst: exportedOptions.editedFirst, medianEditsBefore: median(exportedOptions.editsBefore) },
    medianHoursToFirstExport: median(hoursToFirstExport),
    medianHoursToTestedExport: median(hoursToTestedExport),
    checker,
    wording,
    judged,
    quieted,
    byType,
    tests: { finished: Object.values(outcomes).reduce((a, b) => a + b, 0), outcomes },
    lessons: { saved: lessons, linkedToBriefs: lessonLinks },
    perAccount: accounts
  };
}

const TYPE_LABEL = { lesson: 'Lesson or review', vlog: 'Vlog, gaming, comedy or Shorts' };
const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '–');

export function pilotMarkdown(r) {
  const f = r.funnel;
  const lines = [
    '# CreateNova pilot report', '',
    `Generated ${r.generatedAt.slice(0, 10)} · ${r.accounts.included} of ${r.accounts.total} accounts opted in${r.accounts.local ? ' · plus the local user' : ''} · demo projects excluded`, '',
    'Counts only. No titles, transcripts, images, emails or ids are in this report.', '',
    '## How far projects get', '',
    '| Stage | Projects | Of started |', '|---|--:|--:|',
    ...[['Started', f.started], ['Transcript pasted', f.transcript], ['Options generated', f.generated], ['Edited by the creator', f.edited], ['Exported', f.exported], ['Test result recorded', f.tested]]
      .map(([k, n]) => `| ${k} | ${n} | ${pct(n, f.started)} |`),
    '',
    `Median time from starting a project to its first export: ${r.medianHoursToFirstExport == null ? '–' : `${r.medianHoursToFirstExport.toFixed(1)} h`}.`,
    `Median time from starting a project to the first export a Studio test was run on: ${r.medianHoursToTestedExport == null ? '–' : `${r.medianHoursToTestedExport.toFixed(1)} h`}.`,
    `Exported options: ${r.exportedOptions.total}, of which ${pct(r.exportedOptions.editedFirst, r.exportedOptions.total)} were edited before export (median ${r.exportedOptions.medianEditsBefore ?? '–'} edits).`, '',
    '## The promise checker in use', '',
    'Each flag is followed across the saved versions of its option.', '',
    '| Rule | Raised | Fixed by an edit | Gone in a new take | Restored away | Exported anyway | Still open |', '|---|--:|--:|--:|--:|--:|--:|',
    ...Object.entries(r.checker).map(([fam, c]) => `| ${fam} | ${c.raised} | ${c.fixed} (${pct(c.fixed, c.raised)}) | ${c.regenerated} | ${c.restored} | ${c.exported} (${pct(c.exported, c.raised)}) | ${c.open} |`),
    '',
    '"Fixed by an edit" is the best sign a flag was useful. "Exported anyway" is the best sign of a false alarm (or a deliberate choice): those rules are the first to re-examine in the labelled eval.', '',
    '## Suggested wording', '',
    'A suggestion counts as used when the next edit is exactly what it proposed, and as kept when the export still says it.', '',
    '| Rule | Offered | Used | Kept in the export | Changed before export | Not exported |', '|---|--:|--:|--:|--:|--:|',
    ...Object.entries(r.wording).map(([fam, w]) => `| ${fam} | ${w.offered} | ${w.used} (${pct(w.used, w.offered)}) | ${w.kept} (${pct(w.kept, w.used)}) | ${w.changed} | ${w.notExported} |`),
    '',
    '## Creators\' verdicts on flags', '',
    'Creators can mark a flag "Fair" or "Not a problem". Precision here is fair / (fair + not a problem): how often the people the checker serves agreed it was right to speak up. These are the only labels that don\'t come from the checker\'s author.', '',
    '| Rule | Fair | Not a problem | Creator-judged precision |', '|---|--:|--:|--:|',
    ...Object.entries(r.judged || {}).map(([fam, j]) => `| ${fam} | ${j.fair} | ${j.wrong} | ${pct(j.fair, j.fair + j.wrong)} |`),
    '',
    'Why creators said "Not a problem", when they said:', '',
    `| Rule | ${Object.values(REASONS).join(' | ')} |`, `|---|${Object.keys(REASONS).map(() => '--:').join('|')}|`,
    ...Object.entries(r.judged || {}).map(([fam, j]) => `| ${fam} | ${Object.keys(REASONS).map((k) => j.reasons?.[k] || 0).join(' | ')} |`),
    '',
    'Accounts that quieted a "check this" rule for themselves:', '',
    '| Rule | Accounts |', '|---|--:|',
    ...Object.entries(r.quieted || {}).map(([code, n]) => `| ${QUIETABLE[code]} (${code}) | ${n} |`),
    '',
    '## By video type', '',
    'Compare the two groups here before changing a rule for everyone.', '',
    '| Video type | Projects | Exported | Flags raised | Fixed by an edit | Exported anyway | Fair | Not a problem | of which shown on screen |', '|---|--:|--:|--:|--:|--:|--:|--:|--:|',
    ...Object.entries(r.byType || {}).map(([type, t]) => `| ${TYPE_LABEL[type]} | ${t.projects} | ${t.exported} | ${t.flagsRaised} | ${t.flagsFixed} (${pct(t.flagsFixed, t.flagsRaised)}) | ${t.flagsExported} (${pct(t.flagsExported, t.flagsRaised)}) | ${t.fair} | ${t.wrong} | ${t.shown} |`),
    '',
    '## Tests and lessons', '',
    `Finished tests: ${r.tests.finished}${r.tests.finished ? ` (${Object.entries(r.tests.outcomes).map(([k, n]) => `${n} ${k}`).join(', ')})` : ''}. Lessons saved: ${r.lessons.saved}; linked to briefs ${r.lessons.linkedToBriefs} times.`, '',
    '## Per account', '',
    '| Account | Projects | Exported | Tested | Flags raised | Fixed by an edit | Exported anyway |', '|---|--:|--:|--:|--:|--:|--:|',
    ...r.perAccount.map((a) => `| ${a.account} | ${a.projects} | ${a.exported} | ${a.tested} | ${a.flagsRaised} | ${a.flagsFixed} | ${a.flagsExported} |`),
    ''
  ];
  return lines.join('\n');
}
