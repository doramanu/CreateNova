// Content calendar: projects placed on their planned publish date, with what still needs doing.
import { api } from '../api.js';
import { h, mount, toast, icon, choose } from '../dom.js';
import { monthGrid, addMonths, localToday, upcoming } from '/shared/calendar.js';

const STAGE = { brief: 'Brief', 'ready to generate': 'Ready to generate', packaging: 'Packaging', exported: 'Exported', tested: 'Tested' };
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const utc = (ymd) => new Date(`${ymd}T00:00:00Z`);
const fmt = (ymd, opts) => utc(ymd).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
const stageKey = (stage) => String(stage).replace(/\s+/g, '-');
const stageChip = (p) => h('span', { class: `stage-chip stage-${stageKey(p.stage)}` }, STAGE[p.stage] || p.stage);

export async function render(ctx) {
  const today = localToday();
  let [year, month] = today.split('-').map(Number);
  const head = h('div', { class: 'cal-toolbar' });
  const due = h('section', { class: 'card card-pad cal-side', 'aria-labelledby': 'cal-soon-h' });
  const grid = h('div', { class: 'cal', role: 'grid', 'aria-labelledby': 'cal-month-h' });
  const unscheduled = h('div');

  const item = (p) => h('a', { class: `cal-item stage-${stageKey(p.stage)}`, href: `#/p/${p.id}/${p.readyVariants ? 'package' : 'brief'}`,
    title: `${p.title} · ${STAGE[p.stage] || p.stage}` }, h('span', { class: 'cal-item-title' }, p.title), stageChip(p));

  async function schedule(project, value) {
    try {
      await api.updateProject(project.id, { plannedFor: value || null });
      await ctx.refreshProjects();
      if (value) ({ year, month } = { year: Number(value.slice(0, 4)), month: Number(value.slice(5, 7)) });
      draw();
      toast(value ? `${project.title} scheduled for ${fmt(value, { day: 'numeric', month: 'long', year: 'numeric' })}.` : 'Date removed.');
    } catch (err) { toast(err.message, { error: true }); }
  }

  // "Schedule project": pick any project and a publish date. Saves the same plannedFor field as the brief.
  async function openSchedule() {
    if (!ctx.projects.length) { toast('Create a project first.', { error: true }); return; }
    const first = ctx.projects.find((p) => !p.plannedFor) || ctx.projects[0];
    const date = h('input', { class: 'input', type: 'date', value: first.plannedFor || today });
    const pick = h('select', { class: 'input', onchange: () => { const p = ctx.projects.find((x) => x.id === pick.value); if (p?.plannedFor) date.value = p.plannedFor; } },
      ctx.projects.map((p) => h('option', { value: p.id, selected: p.id === first.id },
        p.plannedFor ? `${p.title} (now ${fmt(p.plannedFor, { day: 'numeric', month: 'short' })})` : p.title)));
    const ok = await choose({ title: 'Schedule project',
      body: h('div', { class: 'stack' },
        h('p', { class: 'muted small' }, 'Choose a project and the day you plan to publish it. You can also set this in the brief.'),
        h('label', { class: 'field' }, h('span', null, 'Project'), pick),
        h('label', { class: 'field' }, h('span', null, 'Publish date'), date)),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'ok', label: 'Schedule', primary: true }] });
    if (!ok) return;
    const project = ctx.projects.find((p) => p.id === pick.value);
    if (!project || !date.value) { toast('Pick a project and a date.', { error: true }); return; }
    await schedule(project, date.value);
  }

  function draw() {
    const projects = ctx.projects;
    const byDay = new Map();
    for (const p of projects.filter((x) => x.plannedFor)) byDay.set(p.plannedFor, [...(byDay.get(p.plannedFor) || []), p]);
    const label = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const step = (delta) => () => { ({ year, month } = addMonths(year, month, delta)); draw(); };

    mount(head,
      h('button', { class: 'btn icon-btn', type: 'button', onclick: step(-1), 'aria-label': 'Previous month' }, icon('chevron-left')),
      h('h2', { id: 'cal-month-h', 'aria-live': 'polite' }, label),
      h('button', { class: 'btn icon-btn', type: 'button', onclick: step(1), 'aria-label': 'Next month' }, icon('chevron')),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onclick: () => { [year, month] = today.split('-').map(Number); draw(); } }, 'Today'));

    const weeks = monthGrid(year, month);
    mount(grid,
      h('div', { class: 'cal-row cal-head', role: 'row' }, WEEKDAYS.map((d) => h('div', { role: 'columnheader' }, d))),
      weeks.map((week, w) => h('div', { class: 'cal-row', role: 'row' }, week.map((d, i) => {
        const n = Number(d.day.slice(8));
        const isToday = d.day === today;
        // The first cell and each 1st carry the month, as on a wall calendar.
        const num = n === 1 || (w === 0 && i === 0) ? fmt(d.day, { day: 'numeric', month: 'short' }) : String(n);
        return h('div', {
          role: 'gridcell', class: `cal-day${d.inMonth ? '' : ' out'}${isToday ? ' today' : ''}`,
          'aria-label': `${fmt(d.day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}${isToday ? ', today' : ''}`,
          'aria-current': isToday ? 'date' : null
        }, h('span', { class: 'cal-num' }, num), (byDay.get(d.day) || []).map(item));
      }))));

    const soon = upcoming(projects, today);
    mount(due,
      h('h2', { id: 'cal-soon-h' }, 'Coming up ', h('span', { class: 'cal-side-sub' }, '(next 14 days)')),
      soon.length
        ? h('ul', { class: 'soon-list' }, soon.map(({ project: p, days }) => h('li', null,
          h('div', { class: 'soon-body' },
            h('a', { href: `#/p/${p.id}/brief` }, p.title),
            h('span', { class: `soon-when${days < 0 ? ' late' : days <= 3 ? ' near' : ''}` },
              `${fmt(p.plannedFor, { month: 'short', day: 'numeric' })} · `,
              days < 0 ? `${-days} day${days === -1 ? '' : 's'} overdue` : days === 0 ? 'Today' : `in ${days} day${days === 1 ? '' : 's'}`)),
          stageChip(p))))
        : h('p', { class: 'faint small' }, 'Nothing due in the next 14 days that still needs work.'));

    const loose = projects.filter((p) => !p.plannedFor);
    mount(unscheduled, loose.length
      ? h('section', { class: 'card card-pad stack-sm cal-side', 'aria-labelledby': 'cal-loose-h' }, h('h2', { id: 'cal-loose-h' }, 'Not scheduled'),
        h('p', { class: 'faint small' }, 'Pick a publish date to place a project on the calendar.'),
        h('ul', { class: 'cal-loose' }, loose.map((p) => h('li', null,
          h('div', { class: 'soon-body' }, h('a', { href: `#/p/${p.id}/brief` }, p.title), stageChip(p)),
          h('input', { class: 'input small', type: 'date', 'aria-label': `Publish date for ${p.title}`, onchange: (e) => schedule(p, e.target.value) })))))
      : null);
  }

  mount(ctx.main, h('div', { class: 'main-inner calendar-page' },
    h('header', { class: 'page-head' },
      h('div', null, h('h1', null, 'Calendar'), h('p', null, 'Plan your upcoming video releases. Set a publish date here or in the brief.')),
      h('button', { class: 'btn schedule-btn', type: 'button', onclick: openSchedule }, icon('plus'), 'Schedule project')),
    h('div', { class: 'cal-layout' },
      h('section', { class: 'card card-pad cal-card', 'aria-labelledby': 'cal-month-h' }, head, grid),
      h('div', { class: 'cal-aside' }, due, unscheduled))));
  await ctx.refreshProjects();
  draw();
}
