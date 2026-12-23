// Projects: every project in one table, with search and a stage filter.
import { h, mount, timeAgo } from '../dom.js';

export async function render(ctx) {
  await ctx.refreshProjects();
  mount(ctx.main, h('div', { class: 'main-inner stack' },
    h('header', { class: 'page-head' }, h('div', null, h('h1', null, 'Projects'), h('p', { class: 'muted' }, 'Plan, build, test and export your videos.')),
      h('button', { class: 'btn primary', type: 'button', onclick: () => ctx.createProject() }, 'New project')),
    h('ul', { class: 'stack-sm' }, ctx.projects.map((p) => h('li', null, h('a', { href: `#/p/${p.id}/brief` }, p.title), ' · ', p.stage, ' · ', timeAgo(p.updatedAt))))));
}
