// Projects: every project in one table, with All / Recent tabs, search and a stage filter.
import { api } from '../api.js';
import { h, mount, toast, choose, icon } from '../dom.js';

const STAGE = {
  brief: ['Brief', ''], 'ready to generate': ['Ready to generate', ''], packaging: ['Packaging', 'angle'],
  exported: ['Exported', 'ok'], tested: ['Tested', 'teal']
};
const TILE_ICONS = ['file', 'play', 'folder', 'bookmark', 'chart'];
const WEEK = 7 * 86400000;
const when = (iso) => new Date(iso).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const openHref = (p) => `#/p/${p.id}/${p.readyVariants ? 'package' : 'brief'}`;
let closeMenu = null;

/** Closes an open project menu, if any. */
export function closeProjectMenu() { closeMenu?.(); }

/**
 * The "⋯" menu for one project (Open, Rename, Delete), shown under `button`. Keyboard: arrows, Home/End,
 * Escape. `changed` runs after a rename or delete, with the projects already refreshed.
 */
export function projectMenu(ctx, p, button, changed) {
  closeMenu?.();
  const items = [
    ['Open', () => ctx.go(openHref(p))],
    ['Rename', () => rename(ctx, p, changed)],
    ['Delete', () => remove(ctx, p, changed), 'danger']
  ];
  const menu = h('div', { class: 'proj-menu', role: 'menu', 'aria-label': `Actions for ${p.title}` },
    items.map(([label, run, cls]) => h('button', { type: 'button', role: 'menuitem', class: cls || null, tabindex: '-1',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); close(false); run(); } }, label)));
  const buttons = [...menu.querySelectorAll('button')];
  const onKey = (e) => {
    const i = buttons.indexOf(document.activeElement);
    if (e.key === 'Escape') { e.preventDefault(); close(true); } else if (e.key === 'ArrowDown') { e.preventDefault(); buttons[(i + 1) % buttons.length].focus(); } else if (e.key === 'ArrowUp') { e.preventDefault(); buttons[(i - 1 + buttons.length) % buttons.length].focus(); } else if (e.key === 'Home') { e.preventDefault(); buttons[0].focus(); } else if (e.key === 'End') { e.preventDefault(); buttons.at(-1).focus(); } else if (e.key === 'Tab') close(true); // focus goes back to the button, then Tab moves on from it
  };
  const onDoc = (e) => { if (!menu.contains(e.target) && e.target !== button && !button.contains(e.target)) close(false); };
  function close(refocus) {
    menu.remove();
    document.removeEventListener('pointerdown', onDoc, true);
    button.setAttribute('aria-expanded', 'false');
    closeMenu = null;
    if (refocus) button.focus();
  }
  menu.addEventListener('keydown', onKey);
  document.addEventListener('pointerdown', onDoc, true);
  button.setAttribute('aria-expanded', 'true');
  button.parentElement.append(menu);
  buttons[0].focus();
  closeMenu = () => close(false);
}

/** A "⋯" button that opens projectMenu. */
export function projectMenuButton(ctx, p, changed) {
  const more = h('button', { class: 'btn ghost proj-more', type: 'button', 'aria-label': `Actions for ${p.title}`, 'aria-haspopup': 'menu', 'aria-expanded': 'false',
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); if (more.getAttribute('aria-expanded') === 'true') closeMenu?.(); else projectMenu(ctx, p, more, changed); } }, icon('dots'));
  return h('div', { class: 'proj-menu-wrap' }, more);
}

async function rename(ctx, p, changed) {
  const input = h('input', { class: 'input', id: 'rename-title', value: p.title, maxlength: 120 });
  const done = choose({ title: 'Rename project',
    body: h('div', { class: 'field' }, h('label', { for: 'rename-title', class: 'proj-label' }, 'Working title'), input),
    actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'rename', label: 'Rename', primary: true }] });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') input.closest('dialog')?.close('rename'); });
  input.focus();
  input.select();
  if (!await done) return;
  const title = input.value.trim();
  if (!title || title === p.title) return;
  try {
    await api.updateProject(p.id, { title });
    await ctx.refreshProjects();
    changed?.();
    toast('Project renamed.');
  } catch (err) { toast(err.message, { error: true }); }
}

async function remove(ctx, p, changed) {
  const ok = await choose({ title: 'Delete this project?', body: h('p', null, `"${p.title}": the brief, all options, their versions and exports will be deleted. This cannot be undone.`),
    actions: [{ key: 'cancel', label: 'Keep it' }, { key: 'delete', label: 'Delete project', primary: true }] });
  if (!ok) return;
  try {
    await api.deleteProject(p.id);
    await ctx.refreshProjects();
    changed?.();
    toast('Project deleted.');
  } catch (err) { toast(err.message, { error: true }); }
}

export async function render(ctx) {
  await ctx.refreshProjects();
  let tab = 'all';
  let query = '';
  let stage = '';

  const tabBtn = (key, label) => h('button', { type: 'button', class: 'proj-tab', 'aria-pressed': String(tab === key), onclick: () => { tab = key; renderTabs(); renderTable(); } }, label);
  const tabs = h('div', { class: 'proj-tabs', role: 'group', 'aria-label': 'Show' });
  const renderTabs = () => mount(tabs, tabBtn('all', 'All projects'), tabBtn('recent', 'Recent'));

  const search = h('input', { class: 'input', type: 'search', id: 'proj-search', placeholder: 'Search projects…', 'aria-label': 'Search projects by title or topic',
    oninput: (e) => { query = e.target.value.trim().toLowerCase(); renderTable(); } });
  const stageSelect = h('select', { class: 'input', id: 'proj-stage', 'aria-label': 'Filter by stage', onchange: (e) => { stage = e.target.value; renderTable(); } },
    h('option', { value: '' }, 'Stage: All'),
    Object.entries(STAGE).map(([key, [label]]) => h('option', { value: key }, label)));

  const body = h('div', { class: 'proj-body' });
  const count = h('p', { class: 'proj-count faint small', 'aria-live': 'polite' });

  const visible = () => {
    const since = Date.now() - WEEK;
    return ctx.projects.filter((p) => (tab === 'all' || new Date(p.updatedAt).getTime() >= since)
      && (!stage || p.stage === stage)
      && (!query || `${p.title} ${p.topic || ''}`.toLowerCase().includes(query)));
  };

  // ---------- table ----------
  function renderTable() {
    closeMenu?.();
    const rows = visible();
    count.textContent = ctx.projects.length ? `${rows.length} of ${ctx.projects.length} project${ctx.projects.length === 1 ? '' : 's'}` : '';
    if (!ctx.projects.length) {
      mount(body, h('div', { class: 'proj-empty' }, icon('folder', 'ico big'), h('p', null, 'No projects yet. Start one from a transcript.'),
        h('button', { class: 'btn primary', type: 'button', onclick: () => ctx.createProject() }, icon('plus'), 'New project')));
      return;
    }
    if (!rows.length) {
      mount(body, h('div', { class: 'proj-empty' }, icon('search', 'ico big'),
        h('p', null, tab === 'recent' && !query && !stage ? 'Nothing updated in the last 7 days.' : 'No projects match these filters.'),
        h('button', { class: 'btn', type: 'button', onclick: () => { tab = 'all'; query = ''; stage = ''; search.value = ''; stageSelect.value = ''; renderTabs(); renderTable(); } }, 'Show all projects')));
      return;
    }
    mount(body, h('table', { class: 'proj-table' },
      h('caption', { class: 'sr-only' }, 'Projects'),
      h('thead', null, h('tr', null,
        h('th', { scope: 'col' }, 'Project'), h('th', { scope: 'col' }, 'Stage'), h('th', { scope: 'col' }, 'Last updated'),
        h('th', { scope: 'col' }, h('span', { class: 'sr-only' }, 'Actions')))),
      h('tbody', null, rows.map((p) => {
        const [label, tone] = STAGE[p.stage] || [p.stage, ''];
        const n = ctx.projects.indexOf(p);
        return h('tr', { onclick: (e) => { if (!e.target.closest('a, button, .proj-menu')) ctx.go(openHref(p)); } },
          h('td', null, h('div', { class: 'proj-name' },
            h('span', { class: 'proj-tile', 'aria-hidden': 'true' }, icon(TILE_ICONS[n % TILE_ICONS.length])),
            h('div', { class: 'proj-text' },
              h('a', { href: openHref(p), class: 'proj-title' }, p.title),
              h('span', { class: 'proj-topic' }, p.topic || 'No topic yet')))),
          h('td', null, h('span', { class: `chip ${tone}` }, label)),
          h('td', { class: 'proj-when' }, when(p.updatedAt)),
          h('td', { class: 'proj-actions' }, projectMenuButton(ctx, p, renderTable)));
      }))));
  }

  mount(ctx.main, h('div', { class: 'main-inner projects' },
    h('header', { class: 'page-head' }, h('div', null, h('h1', null, 'Projects'), h('p', { class: 'muted' }, 'Plan, build, test and export your videos.')),
      h('button', { class: 'btn primary big', type: 'button', onclick: () => ctx.createProject() }, icon('plus'), 'New project')),
    tabs,
    h('div', { class: 'proj-filters' },
      h('div', { class: 'proj-search' }, icon('search'), search),
      stageSelect, count),
    h('section', { class: 'card proj-card', 'aria-label': 'Project list' }, body)));

  renderTabs();
  renderTable();
  return () => closeMenu?.();
}
