// Insights: what the recorded tests add up to, next to what chance alone would give, and the lessons log.
import { api } from '../api.js';
import { h, mount, toast, choose } from '../dom.js';
import { ANGLES } from '/shared/angles.js';
import { PATTERNS } from '/shared/patterns.js';
import { MIN_DECISIVE, favoursLabel } from '/shared/insights.js';
import { ideaDialog } from './radar.js';
import { googleCard } from './googleCard.js';

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const n1 = (x) => (Math.round(x * 10) / 10).toString();

/**
 * Dialog for writing or editing a lesson. Resolves to { text, observedOn, favours } or null.
 * Used here and from a finished test on the Results tab.
 */
export async function lessonDialog({ title = 'New lesson', text = '', observedOn = today(), favours = null, intro } = {}) {
  const textEl = h('textarea', { class: 'input', rows: 3, maxlength: 300, 'aria-label': 'Lesson' }, text);
  const dateEl = h('input', { class: 'input', type: 'date', value: observedOn, 'aria-label': 'Observed on' });
  const current = favours?.angle ? `angle:${favours.angle}` : favours?.pattern ? `pattern:${favours.pattern}` : '';
  const favEl = h('select', { class: 'input', 'aria-label': 'Favours' },
    h('option', { value: '' }, 'No particular framing or pattern'),
    h('optgroup', { label: 'Framing' }, ANGLES.map((a) => h('option', { value: `angle:${a.key}`, selected: current === `angle:${a.key}` }, `${a.label} framing`))),
    h('optgroup', { label: 'Title pattern' }, PATTERNS.map((p) => h('option', { value: `pattern:${p.key}`, selected: current === `pattern:${p.key}` }, p.label))));
  const ok = await choose({ title,
    body: h('div', { class: 'stack-sm' },
      intro ? h('p', { class: 'muted small' }, intro) : null,
      h('label', { class: 'field' }, h('span', null, 'What did you learn? In your words.'), textEl),
      h('div', { class: 'grid-2' },
        h('label', { class: 'field' }, h('span', null, 'Observed on'), dateEl),
        h('label', { class: 'field' }, h('span', null, 'It favours'), favEl)),
      h('p', { class: 'faint small' }, 'Linked to a brief, a lesson steers which framing generation leans on, and the options it shaped cite it. It is never treated as a fact about the video.')),
    actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'save', label: 'Save lesson', primary: true }] });
  if (!ok) return null;
  const [kind, key] = favEl.value.split(':');
  return { text: textEl.value, observedOn: dateEl.value || today(), favours: kind ? { [kind]: key } : null };
}

export async function render(ctx) {
  const selectedId = new URLSearchParams(location.hash.split('?')[1] || '').get('lesson');
  const [data, lessons] = await Promise.all([api.insights(), api.lessons()]);
  let list = lessons;
  const { summary, tests } = data;
  const logEl = h('div', { class: 'stack-sm' });

  const table = (head, rows) => h('table', { class: 'data' },
    h('thead', null, h('tr', null, head.map((x, i) => h('th', { class: i ? 'num' : null }, x)))),
    h('tbody', null, rows));

  const angleRows = summary.angles.map((a) => h('tr', null,
    h('td', null, a.label), h('td', { class: 'num' }, `${a.won} of ${a.tests}`), h('td', { class: 'num faint' }, n1(a.expected)), h('td', { class: 'num' }, a.tied || '–')));
  const patternRows = summary.patterns.map((p) => h('tr', null,
    h('td', null, p.label), h('td', { class: 'num' }, `${p.winnerHad} of ${p.tests}`), h('td', { class: 'num faint' }, n1(p.expected))));

  const { totals } = summary;
  const results = h('section', { class: 'card card-pad stack' },
    h('h2', null, 'What your tests add up to'),
    totals.tests
      ? [
        h('p', null, `${totals.tests} test${totals.tests === 1 ? '' : 's'} recorded: ${totals.decisive} with a winner or preferred option, ${totals.same} performed the same, ${totals.stopped} stopped early.`),
        summary.sufficient ? null : h('div', { class: 'notice warn' }, `With ${totals.decisive} decisive test${totals.decisive === 1 ? '' : 's'} these are anecdotes, not patterns. Treat anything below as a question to test again; ${MIN_DECISIVE} is a bare minimum.`),
        summary.angles.length ? h('div', { class: 'stack-sm' }, h('h3', null, 'Framings'),
          table(['Framing', 'Won', 'By chance', 'Performed the same'], angleRows)) : null,
        summary.patterns.length ? h('div', { class: 'stack-sm' }, h('h3', null, 'Title patterns'),
          h('p', { class: 'faint small' }, 'Only tests where some options used the pattern and some didn\'t. "Won" counts how often the winner was one that used it.'),
          table(['Pattern', 'Won', 'By chance'], patternRows)) : null,
        h('div', { class: 'stack-sm' }, h('h3', null, 'Tests'),
          h('ul', { class: 'lineage' }, tests.map((t) => h('li', null, h('a', { href: `#/p/${t.projectId}/results` }, t.projectTitle),
            h('span', { class: 'faint small' }, ` · ${t.result}${t.endedOn ? ` · ended ${t.endedOn}` : ''}`)))))]
      : h('p', { class: 'muted' }, 'No finished tests yet. After a test in YouTube Studio ends, record it on the project\'s Results tab.'));

  function renderLog() {
    mount(logEl, list.length
      ? h('ul', { class: 'lesson-list' }, list.map(lessonItem))
      : h('p', { class: 'muted small' }, 'No lessons yet. Write one here, or save one from a finished test on a project\'s Results tab.'));
  }

  function lessonItem(l) {
    const fav = favoursLabel(l.favours);
    return h('li', { class: 'lesson', 'aria-current': l.id === selectedId ? 'true' : null, 'data-lesson': l.id },
      h('div', { class: 'lesson-text' }, l.text),
      h('div', { class: 'row wrap small' },
        h('span', { class: 'faint' }, l.observedOn),
        fav ? h('span', { class: 'chip angle' }, `Favours: ${fav}`) : null,
        l.source ? h('a', { href: `#/p/${l.source.projectId}/results` }, `From the test on ${l.source.projectTitle}`) : h('span', { class: 'faint' }, 'Written by you'),
        h('span', { class: 'faint' }, l.projectCount ? `Used by ${l.projectCount} brief${l.projectCount === 1 ? '' : 's'}` : 'Not used yet')),
      h('div', { class: 'lesson-actions' },
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => select(l.id) }, 'Where used'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => toIdea(l) }, 'Make an idea'),
        h('button', { class: 'btn small ghost', type: 'button', onclick: () => edit(l) }, 'Edit'),
        h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => remove(l) }, 'Delete')));
  }

  async function add() {
    const fields = await lessonDialog();
    if (!fields) return;
    try {
      list = [await api.addLesson(fields), ...list].sort((a, b) => b.observedOn.localeCompare(a.observedOn));
      renderLog();
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function toIdea(l) {
    const text = await ideaDialog({ title: 'Make an idea', text: '', intro: `Lesson: "${l.text}" What video would put it to use?` });
    if (!text) return;
    try {
      await api.addIdea({ text, source: 'lesson' });
      toast('Saved to your ideas on the Niche radar');
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function edit(l) {
    const fields = await lessonDialog({ title: 'Edit lesson', ...l });
    if (!fields) return;
    try {
      const saved = await api.updateLesson(l.id, fields);
      list = list.map((x) => (x.id === l.id ? { ...saved, projectCount: x.projectCount } : x));
      renderLog();
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function remove(l) {
    const ok = await choose({ title: 'Delete this lesson?', body: h('p', null, 'It is unlinked from every brief. Options it already shaped keep their record of it.'),
      actions: [{ key: 'cancel', label: 'Keep it' }, { key: 'delete', label: 'Delete', primary: true }] });
    if (!ok) return;
    try {
      await api.deleteLesson(l.id);
      list = list.filter((x) => x.id !== l.id);
      renderLog();
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function select(id) {
    history.replaceState(null, '', `#/insights?lesson=${id}`);
    for (const el of document.querySelectorAll('.lesson')) el.setAttribute('aria-current', String(el.dataset.lesson === id));
    let l;
    try { l = await api.lesson(id); } catch (err) { toast(err.message, { error: true }); return; }
    mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
      h('div', { class: 'stack-sm' }, h('h3', null, 'Lesson'), h('p', null, l.text), h('p', { class: 'faint small' }, l.observedOn)),
      h('div', { class: 'stack-sm' }, h('h3', null, 'Briefs'),
        l.usage.projects.length ? h('ul', { class: 'lineage' }, l.usage.projects.map((p) => h('li', null, h('a', { href: `#/p/${p.id}/brief` }, p.title))))
          : h('p', { class: 'muted small' }, 'Not linked to a brief.')),
      h('div', { class: 'stack-sm' }, h('h3', null, 'Options that cite it'),
        l.usage.versions.length ? h('ul', { class: 'lineage' }, l.usage.versions.map((v) => h('li', null, h('a', { href: `#/p/${v.projectId}/package` }, v.title),
          h('div', { class: 'faint small' }, `${v.projectTitle} · option ${v.option} (${v.angle}) v${v.version}`))))
          : h('p', { class: 'muted small' }, 'None yet. Generate options for a brief that uses it.'))));
  }

  // ---------- Studio CSV import ----------
  const importResult = h('div', { 'aria-live': 'polite' });
  const fileIn = h('input', { type: 'file', accept: '.csv,text/csv', 'aria-label': 'Studio CSV file' });
  const periodIn = h('input', { class: 'input small', value: 'Last 28 days', maxlength: 40, 'aria-label': 'Period the export covers' });
  async function runImport() {
    const file = fileIn.files[0];
    if (!file) { toast('Choose the "Table data.csv" file first.', { error: true }); return; }
    mount(importResult, h('div', { class: 'row muted small' }, h('span', { class: 'spinner' }), 'Reading…'));
    try {
      const r = await api.importStudioCsv(file, { period: periodIn.value.trim() });
      mount(importResult, h('div', { class: 'stack-sm' },
        h('div', { class: `notice ${r.matched.length ? 'ok' : 'warn'}` },
          `${r.rows} video${r.rows === 1 ? '' : 's'} read; ${r.matched.length} matched to your projects and saved as "${r.period || 'no period'}" on ${r.capturedOn}.`,
          r.unmatchedCount ? ` ${r.unmatchedCount} not linked to a project (link a project to its video on the Results tab).` : ''),
        r.matched.length ? h('ul', { class: 'lineage' }, r.matched.map((m) => h('li', null, h('a', { href: `#/p/${m.projectId}/results` }, m.projectTitle),
          h('span', { class: 'faint small' }, ` · ${m.views == null ? '–' : m.views.toLocaleString()} views · CTR ${m.ctr ?? '–'}%`)))) : null,
        r.missing.length ? h('p', { class: 'faint small' }, `Columns not in this file: ${r.missing.join(', ')}.`) : null,
        r.problems.length ? h('p', { class: 'faint small' }, `Skipped: ${r.problems.join('; ')}`) : null));
    } catch (err) {
      mount(importResult, h('div', { class: 'notice err' }, err.message));
    }
  }
  const importCard = h('section', { class: 'card card-pad stack-sm' },
    h('h2', null, 'Import from YouTube Studio'),
    h('p', { class: 'muted small' }, 'In Studio: Analytics → Advanced mode → Content, pick a period, then Export current view → Comma-separated values. Upload the "Table data.csv" file from the download. Rows are matched to projects by their published video.'),
    h('div', { class: 'row wrap' }, fileIn, h('label', { class: 'row small' }, 'Period', periodIn),
      h('span', { class: 'spacer' }), h('button', { class: 'btn primary small', type: 'button', onclick: runImport }, 'Import')),
    importResult,
    h('p', { class: 'faint small' }, 'No account connection needed: you choose what to export. Impressions and click-through rate come only from here.'));

  mount(ctx.main, h('div', { class: 'main-inner stack' },
    h('div', null, h('h1', null, 'Insights'),
      h('p', { class: 'muted' }, 'What your title and thumbnail tests add up to, and the lessons you have drawn from them. Each count sits next to what chance alone would give.')),
    results,
    googleCard(),
    importCard,
    h('section', { class: 'card card-pad stack-sm' },
      h('div', { class: 'row' }, h('h2', null, 'Lessons log'), h('span', { class: 'spacer' }),
        h('button', { class: 'btn small primary', type: 'button', onclick: add }, 'New lesson')),
      h('p', { class: 'faint small' }, 'Dated, in your words. Link lessons to a brief and generation leans on them.'),
      logEl)));

  ctx.showInspector(true);
  mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
    h('h3', null, 'Reading the tables'),
    h('p', { class: 'muted small' }, '"By chance" is how many wins you would expect if the options were equally good: in a three-way test each has a one-in-three chance. A framing that wins about as often as chance predicts is not yet a pattern.'),
    h('p', { class: 'muted small' }, '"Performed the same" results are kept: they are evidence that the framing mattered less than expected for that video.'),
    h('p', { class: 'faint small' }, 'Select "Where used" on a lesson to see the briefs and options it shaped.')));
  renderLog();
  if (selectedId && list.some((l) => l.id === selectedId)) select(selectedId);
}
