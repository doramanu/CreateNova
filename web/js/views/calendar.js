// Content calendar: projects placed on their planned publish date, with what still needs doing.
import { api } from '../api.js';
import { h, mount, toast } from '../dom.js';
import { monthGrid, addMonths, localToday, upcoming } from '/shared/calendar.js';

const STAGE = { brief: 'Brief', 'ready to generate': 'Ready to generate', packaging: 'Packaging', exported: 'Exported', tested: 'Tested' };
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export async function render(ctx) {
  const today = localToday();
  let [year, month] = today.split('-').map(Number);
  const head = h('div', { class: 'row' });
  const due = h('div');
  const grid = h('div', { class: 'cal', role: 'grid', 'aria-label': 'Publish calendar' });
  const unscheduled = h('div');

  const chip = (p) => h('a', { class: `cal-item stage-${p.stage.replace(/\s+/g, '-')}`, href: `#/p/${p.id}/${p.readyVariants ? 'package' : 'brief'}`,
    title: `${p.title} · ${STAGE[p.stage] || p.stage}` }, p.title);

  async function schedule(project, value) {
    try {
      await api.updateProject(project.id, { plannedFor: value || null });
      await ctx.refreshProjects();
      draw();
    } catch (err) { toast(err.message, { error: true }); }
  }

  function draw() {
    const projects = ctx.projects;
    const byDay = new Map();
    for (const p of projects.filter((x) => x.plannedFor)) byDay.set(p.plannedFor, [...(byDay.get(p.plannedFor) || []), p]);
    const label = new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    const step = (delta) => () => { ({ year, month } = addMonths(year, month, delta)); draw(); };

    mount(head,
      h('h2', null, label), h('span', { class: 'spacer' }),
      h('button', { class: 'btn small', type: 'button', onclick: step(-1), 'aria-label': 'Previous month' }, '←'),
      h('button', { class: 'btn small', type: 'button', onclick: () => { [year, month] = today.split('-').map(Number); draw(); } }, 'Today'),
      h('button', { class: 'btn small', type: 'button', onclick: step(1), 'aria-label': 'Next month' }, '→'));

    mount(grid,
      h('div', { class: 'cal-row cal-head', role: 'row' }, WEEKDAYS.map((d) => h('div', { role: 'columnheader' }, d))),
      monthGrid(year, month).map((week) => h('div', { class: 'cal-row', role: 'row' }, week.map((d) => h('div', {
        role: 'gridcell', class: `cal-day${d.inMonth ? '' : ' out'}${d.day === today ? ' today' : ''}`, 'aria-label': d.day
      }, h('span', { class: 'cal-num' }, Number(d.day.slice(8))), (byDay.get(d.day) || []).map(chip))))));

    const soon = upcoming(projects, today);
    mount(due, soon.length
      ? h('div', { class: 'card card-pad stack-sm' }, h('h2', null, 'Coming up'),
        h('ul', { class: 'lineage' }, soon.map(({ project: p, days }) => h('li', null,
          h('a', { href: `#/p/${p.id}/brief` }, p.title),
          h('span', { class: `chip ${days < 0 ? 'err' : days <= 3 ? 'warn' : ''}`, style: { marginLeft: '8px' } },
            days < 0 ? `${-days} day${days === -1 ? '' : 's'} overdue` : days === 0 ? 'Today' : `in ${days} day${days === 1 ? '' : 's'}`),
          h('span', { class: 'faint small' }, ` · ${STAGE[p.stage] || p.stage}`)))))
      : null);

    const loose = projects.filter((p) => !p.plannedFor);
    mount(unscheduled, loose.length
      ? h('div', { class: 'card card-pad stack-sm' }, h('h2', null, 'Not scheduled'),
        h('p', { class: 'faint small' }, 'Pick a publish date to place a project on the calendar.'),
        h('ul', { class: 'lineage cal-loose' }, loose.map((p) => h('li', null,
          h('a', { href: `#/p/${p.id}/brief` }, p.title), h('span', { class: 'faint small' }, STAGE[p.stage] || p.stage),
          h('input', { class: 'input small', type: 'date', 'aria-label': `Publish date for ${p.title}`, onchange: (e) => schedule(p, e.target.value) })))))
      : null);
  }

  mount(ctx.main, h('div', { class: 'main-inner stack' },
    h('div', null, h('h1', null, 'Calendar'), h('p', { class: 'muted' }, 'Projects on their planned publish date. Set or change a date here or in the brief.')),
    due, h('section', { class: 'card card-pad stack-sm' }, head, grid), unscheduled));
  await ctx.refreshProjects();
  draw();
}
