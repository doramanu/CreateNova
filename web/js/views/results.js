// Results: YouTube Studio title/thumbnail tests recorded against the exact exported versions.
import { api } from '../api.js';
import { h, mount, toast, choose, icon } from '../dom.js';
import { OUTCOMES, describeResult, analyze } from '/shared/experiments.js';
import { pct, MIN_IMPRESSIONS } from '/shared/stats.js';
import { draftLesson } from '/shared/insights.js';
import { lessonDialog } from './insights.js';
import { publishedCard } from './published.js';

const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const int = (n) => (n == null ? '–' : Math.round(n).toLocaleString());
const armName = (a) => `Option ${a.option} · ${a.angle}`;

export async function render(ctx) {
  const projectId = ctx.bundle.project.id;
  const listEl = h('div', { class: 'stack' });
  let lessons = await api.lessons().catch(() => []);
  const pendingEl = h('div');
  const headEl = h('div', null, ctx.projectHeader('results'));
  // A result changes the project's stage, so the header is refreshed from the server after each change.
  const refreshHead = async () => {
    try { ctx.bundle = await api.project(projectId); mount(headEl, ctx.projectHeader('results')); } catch { /* the next visit shows it */ }
    ctx.refreshProjects();
  };
  // The header is rebuilt by refreshHead, so "Saved" is shown once it is back.
  const savedAndRefreshed = () => refreshHead().then(() => ctx.markSaved?.());

  const exportOf = (id) => ctx.bundle.exports.find((m) => m.exportId === id);
  const fileUrl = (exportId, name) => `/api/exports/${exportId}/files/${encodeURIComponent(name)}`;

  function renderAll() {
    const tested = new Set(ctx.bundle.experiments.map((e) => e.exportId));
    const untested = ctx.bundle.exports.filter((m) => !tested.has(m.exportId) && m.variants.length >= 2);
    mount(pendingEl, untested.length
      ? h('section', { class: 'card card-pad stack-sm record-card' },
        h('h2', null, 'Record a test'),
        h('p', { class: 'faint small' }, 'Pick the export whose files you uploaded to Studio\'s test. The result will point at exactly those versions.'),
        h('ul', { class: 'lineage' }, untested.map((m) => h('li', { class: 'row' },
          h('div', { class: 'grow' }, h('strong', null, `Export of ${day(m.createdAt)}`),
            h('div', { class: 'faint small' }, m.variants.map((v) => `Option ${v.option} v${v.version}`).join(' · '))),
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn small primary', type: 'button', onclick: () => start(m) }, 'Record a test')))))
      : null);
    mount(listEl, ctx.bundle.experiments.map(card));
  }

  async function start(m) {
    const picked = new Set(m.variants.map((v) => v.option));
    const started = h('input', { class: 'input', type: 'date', value: today(), 'aria-label': 'Test started on' });
    const ok = await choose({ title: 'Record a test',
      body: h('div', { class: 'stack-sm' },
        h('p', { class: 'muted small' }, 'Which options did you put in the test?'),
        m.variants.map((v) => h('label', { class: 'row' },
          h('input', { type: 'checkbox', checked: true, onchange: (e) => { if (e.target.checked) picked.add(v.option); else picked.delete(v.option); } }),
          h('span', null, `Option ${v.option} (${v.angle}) v${v.version}: `, h('em', null, v.title)))),
        h('label', { class: 'field' }, h('span', null, 'Started on'), started)),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'ok', label: 'Record', primary: true }] });
    if (!ok) return;
    try {
      const exp = await api.createExperiment(projectId, { exportId: m.exportId, options: [...picked].sort(), startedOn: started.value || null });
      ctx.bundle.experiments.unshift(exp);
      renderAll();
      savedAndRefreshed();
    } catch (err) { toast(err.message, { error: true }); }
  }

  function card(exp) {
    const m = exportOf(exp.exportId);
    const analysis = exp.analysis || analyze(exp); // the project bundle carries results without the server's read
    const status = h('p', { class: 'status', 'aria-live': 'polite' });
    const form = { arms: {} };
    let outcome = exp.outcome || '';
    const decisive = () => OUTCOMES[outcome]?.decisive;
    const savedDecisive = Boolean(exp.outcome && OUTCOMES[exp.outcome].decisive);
    const winnerArm = savedDecisive ? exp.arms.find((a) => a.option === exp.winnerOption) : null;
    const won = (a) => winnerArm?.option === a.option;

    // Numbers typed in from Studio, one row per option.
    const numberRow = (a) => {
      const inputs = {
        watchShare: h('input', { class: 'input small', inputmode: 'decimal', value: a.watchShare ?? '', placeholder: '%', 'aria-label': `Option ${a.option} watch time share (%)` }),
        impressions: h('input', { class: 'input small', inputmode: 'numeric', value: a.impressions ?? '', placeholder: 'optional', 'aria-label': `Option ${a.option} impressions` }),
        clicks: h('input', { class: 'input small', inputmode: 'numeric', value: a.clicks ?? '', placeholder: 'optional', 'aria-label': `Option ${a.option} clicks` })
      };
      form.arms[a.option] = inputs;
      return h('div', { class: 'num-row', role: 'row' },
        h('span', { class: 'num-label', role: 'rowheader' }, armName(a)),
        h('span', { role: 'cell' }, inputs.watchShare), h('span', { role: 'cell' }, inputs.impressions), h('span', { role: 'cell' }, inputs.clicks));
    };

    // The three options as exported: thumbnail, title, version.
    const armEl = (a) => h('div', { class: `arm${won(a) ? ' won' : ''}` },
      m ? h('img', { class: 'arm-thumb', src: fileUrl(exp.exportId, a.file), alt: `Option ${a.option} thumbnail as exported`, loading: 'lazy' }) : null,
      h('div', { class: 'arm-body' },
        h('div', { class: 'row wrap arm-chips' }, h('span', { class: 'chip angle' }, `${a.option} · ${a.angle}`), h('span', { class: 'chip' }, `v${a.version}`),
          h('span', { class: 'spacer' }), won(a) ? h('span', { class: 'chip ok' }, OUTCOMES[exp.outcome].label) : null),
        h('div', { class: 'arm-title' }, a.title)));

    const help = h('p', { class: 'faint small' }, OUTCOMES[exp.outcome]?.help || 'Still running in Studio.');
    form.started = h('input', { class: 'input small', type: 'date', value: exp.startedOn || '', 'aria-label': 'Started on' });
    form.ended = h('input', { class: 'input small', type: 'date', value: exp.endedOn || '', 'aria-label': 'Ended on' });
    form.winner = h('select', { class: 'input small', 'aria-label': 'Which option', disabled: !OUTCOMES[exp.outcome]?.decisive },
      h('option', { value: '' }, '–'),
      exp.arms.map((a) => h('option', { value: a.option, selected: exp.winnerOption === a.option }, `Option ${a.option} · ${a.angle}`)));
    form.notes = h('textarea', { class: 'input', rows: 2, maxlength: 1000, placeholder: 'Anything that might explain it: a holiday, a pinned comment, a sponsor read in the first minute…', 'aria-label': 'Notes' }, exp.notes);

    // Studio's verdict as a segmented control (native radios, so arrow keys and screen readers just work).
    const verdicts = [['', 'Still running'], ...Object.entries(OUTCOMES).map(([k, o]) => [k, o.label])];
    const verdictSeg = h('div', { class: 'verdict-seg', role: 'radiogroup', 'aria-label': 'Studio result' },
      verdicts.map(([k, label]) => h('label', { class: 'verdict-opt' },
        h('input', { type: 'radio', name: `verdict-${exp.id}`, value: k, checked: outcome === k,
          onchange: () => { outcome = k; form.winner.disabled = !decisive(); help.textContent = OUTCOMES[k]?.help || 'Still running in Studio.'; } }),
        icon('check', 'ico verdict-tick'), h('span', null, label))));

    async function save() {
      const body = {
        startedOn: form.started.value || null, endedOn: form.ended.value || null,
        outcome: outcome || null, winnerOption: decisive() ? Number(form.winner.value) || null : null,
        notes: form.notes.value,
        arms: exp.arms.map((a) => ({ option: a.option, ...Object.fromEntries(Object.entries(form.arms[a.option]).map(([k, el]) => [k, el.value.trim()])) }))
      };
      status.textContent = 'Saving…';
      status.className = 'status';
      try {
        const saved = await api.updateExperiment(exp.id, body);
        ctx.bundle.experiments = ctx.bundle.experiments.map((e) => (e.id === saved.id ? saved : e));
        renderAll();
        savedAndRefreshed();
        toast('Result saved.');
      } catch (err) {
        status.textContent = err.details?.length > 1 ? err.details.join(' · ') : err.message;
        status.className = 'status err';
      }
    }

    async function saveLesson() {
      const draft = draftLesson(exp);
      const fields = await lessonDialog({ title: 'Save a lesson from this test', ...draft, observedOn: exp.endedOn || undefined,
        intro: 'A starting draft from the result. Rewrite it in your own words: what would you do differently next time?' });
      if (!fields) return;
      try {
        lessons = [await api.addLesson({ ...fields, experimentId: exp.id }), ...lessons];
        renderAll();
        ctx.markSaved?.();
        toast('Lesson saved to your log.');
      } catch (err) { toast(err.message, { error: true }); }
    }

    const fromThis = lessons.filter((l) => l.experimentId === exp.id);

    async function remove() {
      const ok = await choose({ title: 'Delete this test?', body: h('p', null, 'The recorded result is deleted. The export itself stays.'),
        actions: [{ key: 'cancel', label: 'Keep it' }, { key: 'delete', label: 'Delete test', primary: true }] });
      if (!ok) return;
      try {
        await api.deleteExperiment(exp.id);
        ctx.bundle.experiments = ctx.bundle.experiments.filter((e) => e.id !== exp.id);
        renderAll();
        savedAndRefreshed();
      } catch (err) { toast(err.message, { error: true }); }
    }

    const versions = exp.arms.map((a) => `v${a.version}`).join(' / ');
    return h('section', { class: 'card card-pad experiment', 'data-experiment': exp.id },
      h('div', { class: 'row exp-head' },
        h('h2', null, 'YouTube Studio test'),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small ghost danger', type: 'button', onclick: remove }, 'Delete')),
      h('div', { class: 'row wrap exp-meta' },
        h('span', { class: 'export-pill' }, icon('file'), m ? `Export of ${day(m.createdAt)}` : 'Export', h('span', { class: 'dot', 'aria-hidden': 'true' }, '·'), versions),
        h('span', { class: `chip ${exp.outcome ? (OUTCOMES[exp.outcome].decisive ? 'ok' : '') : 'warn'}` }, describeResult(exp))),

      h('div', { class: 'exp-block' },
        h('h3', null, 'Studio verdict'),
        verdictSeg,
        h('div', { class: 'row wrap verdict-extra' },
          h('label', { class: 'inline-field' }, h('span', null, 'Which option'), form.winner),
          help)),

      winnerArm
        ? h('div', { class: 'winner-banner' }, icon('trophy'), h('strong', null, armName(winnerArm)), h('span', { class: 'spacer' }),
          h('span', { class: 'verdict-tag' }, OUTCOMES[exp.outcome].label))
        : exp.outcome
          ? h('div', { class: 'winner-banner neutral' }, icon('check-circle'), h('strong', null, OUTCOMES[exp.outcome].label),
            h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, 'No option named'))
          : null,

      shareBars(exp, won),

      h('div', { class: 'arm-grid' }, exp.arms.map(armEl)),

      ctrTable(exp, analysis),
      readout(analysis),

      h('details', { class: 'exp-block numbers', open: !exp.outcome || null },
        h('summary', null, h('span', { class: 'summary-title' }, 'Numbers from Studio'), h('span', { class: 'faint small' }, 'Watch time share, plus optional impressions and clicks')),
        h('div', { class: 'num-grid', role: 'table', 'aria-label': 'Numbers from Studio' },
          h('div', { class: 'num-row num-head', role: 'row' },
            h('span', { role: 'columnheader' }, 'Option'), h('span', { role: 'columnheader' }, 'Watch %'),
            h('span', { role: 'columnheader' }, 'Impressions'), h('span', { role: 'columnheader' }, 'Clicks')),
          exp.arms.map(numberRow)),
        h('div', { class: 'result-form' },
          h('label', null, h('span', null, 'Started'), form.started),
          h('label', null, h('span', null, 'Ended'), form.ended)),
        form.notes),

      fromThis.length ? h('div', { class: 'stack-sm exp-block' }, h('h3', null, 'Lessons from this test'),
        h('ul', { class: 'lineage' }, fromThis.map((l) => h('li', null, h('a', { href: `#/insights?lesson=${l.id}` }, l.text), h('span', { class: 'faint small' }, ` · ${l.observedOn}`))))) : null,
      h('div', { class: 'row exp-actions' }, status, h('span', { class: 'spacer' }),
        exp.outcome ? h('button', { class: 'btn', type: 'button', onclick: saveLesson }, 'Save as a lesson') : null,
        h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save result')));
  }

  // Watch time share per option, as Studio reported it. The bar is decoration: the number is the data.
  function shareBars(exp, won) {
    if (!exp.arms.some((a) => a.watchShare != null)) return null;
    return h('div', { class: 'exp-block' },
      h('h3', null, 'Watch-time share'),
      h('ul', { class: 'share-list' }, exp.arms.map((a) => h('li', { class: `share-row${won(a) ? ' won' : ''}` },
        h('span', { class: 'share-label' }, armName(a)),
        h('span', { class: 'share-track', 'aria-hidden': 'true' },
          h('span', { class: 'share-fill', style: { width: `${Math.max(0, Math.min(100, a.watchShare ?? 0))}%` } })),
        h('span', { class: 'share-val' }, a.watchShare == null ? '–' : `${a.watchShare}%`)))));
  }

  // CreateNova's own click-through read: a 95% range per option, drawn on one shared scale, and the chance each is best.
  function ctrTable(exp, { ctr }) {
    if (!ctr) return null;
    const lo = Math.min(...ctr.arms.map((r) => r.low));
    const hi = Math.max(...ctr.arms.map((r) => r.high));
    const at = (x) => `${hi > lo ? ((x - lo) / (hi - lo)) * 100 : 50}%`;
    const glyph = (r) => h('span', { class: 'ci', 'aria-hidden': 'true' },
      h('span', { class: 'ci-range', style: { left: at(r.low), width: `calc(${at(r.high)} - ${at(r.low)})` } }),
      h('span', { class: 'ci-dot', style: { left: at(r.ctr) } }));
    return h('div', { class: 'exp-block' },
      h('h3', null, 'Click-through comparison'),
      h('div', { class: 'table-scroll' }, h('table', { class: 'data ctr-table' },
        h('thead', null, h('tr', null,
          h('th', null, 'Option'), h('th', { class: 'num' }, 'Impressions'), h('th', { class: 'num' }, 'Clicks'),
          h('th', null, 'CTR (95% range)'), h('th', { class: 'num' }, 'Chance each is best'))),
        h('tbody', null, ctr.arms.map((r) => {
          const a = exp.arms.find((x) => x.option === r.option);
          return h('tr', { class: r.option === ctr.leader ? 'lead' : null },
            h('td', { class: 'opt' }, armName(a)),
            h('td', { class: 'num' }, int(a.impressions)), h('td', { class: 'num' }, int(a.clicks)),
            h('td', null, h('span', { class: 'ctr-cell' },
              h('span', { class: 'ctr-text' }, h('strong', null, pct(r.ctr)), h('span', { class: 'faint' }, ` ${pct(r.low)}–${pct(r.high)}`)), glyph(r))),
            h('td', { class: 'num best' }, pct(r.pBest, 0)));
        })))));
  }

  function readout({ ctr, note }) {
    if (!ctr && !note) return null;
    const lead = ctr && ctr.arms.find((r) => r.option === ctr.leader);
    const line = !ctr ? null
      : ctr.verdict === 'clear' ? `Click-through: option ${ctr.leader} is very likely the best (${pct(lead.pBest, 0)}).`
        : ctr.verdict === 'leaning' ? `Click-through leans towards option ${ctr.leader} (${pct(lead.pBest, 0)}), not enough to call it.`
          : 'Click-through does not separate the options.';
    return h('div', { class: 'stack-sm' },
      line ? h('div', { class: `notice${ctr.verdict === 'clear' ? ' ok' : ''}` }, line,
        ctr.lowVolume ? ` Fewer than ${MIN_IMPRESSIONS.toLocaleString()} impressions on an option, so treat it as a hint.` : '') : null,
      note ? h('div', { class: 'notice warn with-icon' }, icon('alert'), h('span', null, h('strong', null, 'Click-through disagrees with Studio\'s watch-time verdict. '), note)) : null);
  }

  // How to read a test: the guidance that used to sit in the inspector, kept beside the results.
  const guide = h('section', { class: 'card card-pad read-guide' },
    h('details', null,
      h('summary', null, h('span', { class: 'summary-title' }, 'Reading a test')),
      h('div', { class: 'stack-sm' },
        h('p', { class: 'muted small' }, 'Copy the result of Studio\'s title and thumbnail test here. Inconclusive tests count: they tell you the framing mattered less than you thought.'),
        h('p', { class: 'muted small' }, 'Studio\'s test splits impressions between your options and compares watch time share: how much of the total watch time each option earned. That counts both the click and whether people stayed.'),
        h('ul', { class: 'stack-sm small guide-list' },
          Object.values(OUTCOMES).map((o) => h('li', null, h('strong', null, o.label), `: ${o.help}`))),
        h('h3', null, 'Impressions and clicks'),
        h('p', { class: 'muted small' }, 'Optional. If you enter them, CreateNova adds its own read on click-through rate: a 95% range for each option and the chance each one is truly best. It does not replace Studio\'s verdict, and it says so when the two disagree.'),
        h('p', { class: 'faint small' }, 'CreateNova never reads from or writes to YouTube. Results stay on this machine.'))));

  mount(ctx.main, h('div', { class: 'main-inner results-page' },
    headEl,
    h('div', { class: 'results-layout' },
      h('div', { class: 'results-main stack' },
        ctx.bundle.exports.length
          ? [pendingEl, listEl]
          : h('div', { class: 'notice' }, 'No test to record yet. ', h('a', { href: `#/p/${projectId}/export` }, 'Export your options'), ', run the test in YouTube Studio, then come back.')),
      h('div', { class: 'results-side stack' },
        publishedCard(ctx, refreshHead),
        guide))));

  ctx.showInspector(false);
  renderAll();
}
