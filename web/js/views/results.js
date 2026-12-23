// Results: YouTube Studio title/thumbnail tests recorded against the exact exported versions.
import { api } from '../api.js';
import { h, mount, toast, choose } from '../dom.js';
import { OUTCOMES, describeResult, analyze } from '/shared/experiments.js';
import { pct, MIN_IMPRESSIONS } from '/shared/stats.js';
import { draftLesson } from '/shared/insights.js';
import { lessonDialog } from './insights.js';
import { publishedCard } from './published.js';

const day = (iso) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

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

  const exportOf = (id) => ctx.bundle.exports.find((m) => m.exportId === id);
  const fileUrl = (exportId, name) => `/api/exports/${exportId}/files/${encodeURIComponent(name)}`;

  function renderAll() {
    const tested = new Set(ctx.bundle.experiments.map((e) => e.exportId));
    const untested = ctx.bundle.exports.filter((m) => !tested.has(m.exportId) && m.variants.length >= 2);
    mount(pendingEl, untested.length
      ? h('section', { class: 'card card-pad stack-sm' },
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
      refreshHead();
    } catch (err) { toast(err.message, { error: true }); }
  }

  function card(exp) {
    const m = exportOf(exp.exportId);
    const analysis = exp.analysis || analyze(exp); // the project bundle carries results without the server's read
    const status = h('p', { class: 'status', 'aria-live': 'polite' });
    const form = { arms: {} };
    const decisive = () => OUTCOMES[form.outcome.value]?.decisive;

    const armEl = (a) => {
      const inputs = {
        watchShare: h('input', { class: 'input small', inputmode: 'decimal', value: a.watchShare ?? '', placeholder: '%', 'aria-label': `Option ${a.option} watch time share (%)` }),
        impressions: h('input', { class: 'input small', inputmode: 'numeric', value: a.impressions ?? '', placeholder: 'optional', 'aria-label': `Option ${a.option} impressions` }),
        clicks: h('input', { class: 'input small', inputmode: 'numeric', value: a.clicks ?? '', placeholder: 'optional', 'aria-label': `Option ${a.option} clicks` })
      };
      form.arms[a.option] = inputs;
      const ctr = analysis.ctr?.arms.find((r) => r.option === a.option);
      const won = exp.outcome && OUTCOMES[exp.outcome].decisive && exp.winnerOption === a.option;
      return h('div', { class: `arm card${won ? ' won' : ''}` },
        m ? h('img', { class: 'arm-thumb', src: fileUrl(exp.exportId, a.file), alt: `Option ${a.option} thumbnail as exported`, loading: 'lazy' }) : null,
        h('div', { class: 'arm-body stack-sm' },
          h('div', { class: 'row' }, h('span', { class: 'chip angle' }, `${a.option} · ${a.angle}`), h('span', { class: 'chip' }, `v${a.version}`),
            h('span', { class: 'spacer' }), won ? h('span', { class: 'chip ok' }, OUTCOMES[exp.outcome].label) : null),
          h('div', { class: 'arm-title' }, a.title),
          h('div', { class: 'arm-fields' },
            h('label', null, h('span', null, 'Watch %'), inputs.watchShare),
            h('label', null, h('span', null, 'Impressions'), inputs.impressions),
            h('label', null, h('span', null, 'Clicks'), inputs.clicks)),
          ctr ? h('div', { class: 'small muted' }, `CTR ${pct(ctr.ctr)} (95% range ${pct(ctr.low)}–${pct(ctr.high)}) · ${pct(ctr.pBest, 0)} chance it's best`) : null));
    };

    form.started = h('input', { class: 'input small', type: 'date', value: exp.startedOn || '', 'aria-label': 'Started on' });
    form.ended = h('input', { class: 'input small', type: 'date', value: exp.endedOn || '', 'aria-label': 'Ended on' });
    form.outcome = h('select', { class: 'input small', 'aria-label': 'Studio result', onchange: () => { form.winner.disabled = !decisive(); help.textContent = OUTCOMES[form.outcome.value]?.help || 'Still running in Studio.'; } },
      h('option', { value: '', selected: !exp.outcome }, 'Still running'),
      Object.entries(OUTCOMES).map(([k, o]) => h('option', { value: k, selected: exp.outcome === k }, o.label)));
    form.winner = h('select', { class: 'input small', 'aria-label': 'Which option', disabled: !OUTCOMES[exp.outcome]?.decisive },
      h('option', { value: '' }, '–'),
      exp.arms.map((a) => h('option', { value: a.option, selected: exp.winnerOption === a.option }, `Option ${a.option}`)));
    form.notes = h('textarea', { class: 'input', rows: 2, maxlength: 1000, placeholder: 'Anything that might explain it: a holiday, a pinned comment, a sponsor read in the first minute…', 'aria-label': 'Notes' }, exp.notes);
    const help = h('p', { class: 'faint small' }, OUTCOMES[exp.outcome]?.help || 'Still running in Studio.');

    async function save() {
      const body = {
        startedOn: form.started.value || null, endedOn: form.ended.value || null,
        outcome: form.outcome.value || null, winnerOption: decisive() ? Number(form.winner.value) || null : null,
        notes: form.notes.value,
        arms: exp.arms.map((a) => ({ option: a.option, ...Object.fromEntries(Object.entries(form.arms[a.option]).map(([k, el]) => [k, el.value.trim()])) }))
      };
      status.textContent = 'Saving…';
      status.className = 'status';
      try {
        const saved = await api.updateExperiment(exp.id, body);
        ctx.bundle.experiments = ctx.bundle.experiments.map((e) => (e.id === saved.id ? saved : e));
        renderAll();
        refreshHead();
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
        refreshHead();
      } catch (err) { toast(err.message, { error: true }); }
    }

    return h('section', { class: 'card card-pad stack experiment', 'data-experiment': exp.id },
      h('div', { class: 'row' },
        h('h2', null, m ? `Test of the ${day(m.createdAt)} export` : 'Test'),
        h('span', { class: `chip ${exp.outcome ? (OUTCOMES[exp.outcome].decisive ? 'ok' : '') : 'warn'}` }, describeResult(exp)),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small ghost danger', type: 'button', onclick: remove }, 'Delete')),
      h('div', { class: 'arm-grid' }, exp.arms.map(armEl)),
      readout(exp),
      h('div', { class: 'result-form' },
        h('label', null, h('span', null, 'Started'), form.started),
        h('label', null, h('span', null, 'Ended'), form.ended),
        h('label', null, h('span', null, 'Studio result'), form.outcome),
        h('label', null, h('span', null, 'Option'), form.winner)),
      help,
      form.notes,
      fromThis.length ? h('div', { class: 'stack-sm' }, h('h3', null, 'Lessons from this test'),
        h('ul', { class: 'lineage' }, fromThis.map((l) => h('li', null, h('a', { href: `#/insights?lesson=${l.id}` }, l.text), h('span', { class: 'faint small' }, ` · ${l.observedOn}`))))) : null,
      h('div', { class: 'row' }, status, h('span', { class: 'spacer' }),
        exp.outcome ? h('button', { class: 'btn', type: 'button', onclick: saveLesson }, 'Save as a lesson') : null,
        h('button', { class: 'btn primary', type: 'button', onclick: save }, 'Save result')));
  }

  function readout(exp) {
    const { ctr, note } = exp.analysis || analyze(exp);
    if (!ctr && !note) return null;
    const lead = ctr && ctr.arms.find((r) => r.option === ctr.leader);
    const line = !ctr ? null
      : ctr.verdict === 'clear' ? `Click-through: option ${ctr.leader} is very likely the best (${pct(lead.pBest, 0)}).`
        : ctr.verdict === 'leaning' ? `Click-through leans towards option ${ctr.leader} (${pct(lead.pBest, 0)}), not enough to call it.`
          : 'Click-through does not separate the options.';
    return h('div', { class: 'stack-sm' },
      line ? h('div', { class: `notice${ctr.verdict === 'clear' ? ' ok' : ''}` }, line,
        ctr.lowVolume ? ` Fewer than ${MIN_IMPRESSIONS.toLocaleString()} impressions on an option, so treat it as a hint.` : '') : null,
      note ? h('div', { class: 'notice warn' }, note) : null);
  }

  mount(ctx.main, h('div', { class: 'main-inner' },
    headEl,
    h('div', { class: 'stack' },
      ctx.bundle.exports.length
        ? [h('p', { class: 'muted' }, 'Copy the result of Studio\'s title and thumbnail test here. Inconclusive tests count: they tell you the framing mattered less than you thought.'),
          pendingEl, listEl]
        : h('div', { class: 'notice' }, 'No test to record yet. ', h('a', { href: `#/p/${projectId}/export` }, 'Export your options'), ', run the test in YouTube Studio, then come back.'),
      publishedCard(ctx, refreshHead))));

  ctx.showInspector(true);
  mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
    h('h3', null, 'Reading a test'),
    h('p', { class: 'muted small' }, 'Studio\'s test splits impressions between your options and compares watch time share: how much of the total watch time each option earned. That counts both the click and whether people stayed.'),
    h('ul', { class: 'stack-sm small', style: { paddingLeft: '18px', margin: 0 } },
      Object.values(OUTCOMES).map((o) => h('li', null, h('strong', null, o.label), `: ${o.help}`))),
    h('h3', null, 'Impressions and clicks'),
    h('p', { class: 'muted small' }, 'Optional. If you enter them, CreateNova adds its own read on click-through rate: a 95% range for each option and the chance each one is truly best. It does not replace Studio\'s verdict, and it says so when the two disagree.'),
    h('p', { class: 'faint small' }, 'CreateNova never reads from or writes to YouTube. Results stay on this machine.')));

  renderAll();
}
