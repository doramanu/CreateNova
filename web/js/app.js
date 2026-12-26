import { api } from './api.js';
import { h, mount, toast, timeAgo, icon, choose } from './dom.js';
import { askVideoType } from './videoType.js';
import * as home from './views/home.js';
import * as projectsView from './views/projects.js';
import * as brief from './views/brief.js';
import * as brand from './views/brand.js';
import * as packaging from './views/package.js';
import * as exporting from './views/export.js';
import * as tools from './views/tools.js';
import * as research from './views/research.js';
import * as radar from './views/radar.js';
import * as calendar from './views/calendar.js';
import * as results from './views/results.js';
import * as upload from './views/upload.js';
import * as insights from './views/insights.js';
import * as account from './views/account.js';

const els = {
  app: document.getElementById('app'),
  main: document.getElementById('main'),
  inspector: document.getElementById('inspector'),
  list: document.getElementById('project-list'),
  badge: document.getElementById('mode-badge'),
  toolsLink: document.getElementById('tools-link'),
  homeLink: document.getElementById('home-link'),
  themeToggle: document.getElementById('theme-toggle'),
  researchLink: document.getElementById('research-link'),
  radarLink: document.getElementById('radar-link'),
  calendarLink: document.getElementById('calendar-link'),
  insightsLink: document.getElementById('insights-link'),
  accountLink: document.getElementById('account-link'),
  accountEmail: document.getElementById('account-email')
};

const STAGE_LABEL = { brief: 'Brief', 'ready to generate': 'Ready to generate', packaging: 'Packaging', exported: 'Exported', tested: 'Tested' };

/** Shared context handed to every view. */
export const ctx = {
  main: els.main,
  inspector: els.inspector,
  health: null,
  user: null, // set only when the server runs with accounts on
  projects: [],
  bundle: null,

  get signedOutNow() { return Boolean(ctx.health?.auth && !ctx.user); },
  get needsAgreement() { return Boolean(ctx.health?.auth && ctx.user && !ctx.user.policyAccepted); },

  /** The session ended (sign out, account deleted, expired): forget everything and show sign-in. */
  signedOut() {
    ctx.user = null;
    ctx.projects = [];
    ctx.bundle = null;
    if (location.hash !== '#/') history.replaceState(null, '', '#/');
    route();
  },

  showInspector(show) { els.app.classList.toggle('no-inspector', !show); },
  go(hash) { if (location.hash === hash) route(); else location.hash = hash; },

  async refreshProjects() {
    try {
      ctx.projects = await api.projects();
    } catch (err) {
      toast(err.message, { error: true });
    }
    renderRail();
  },

  // Views get a page context (see pageContext) as `this`, so a page still finishing after the user moved on
  // reads and writes its own project, never the one now on screen.
  async loadBundle(id) {
    this.bundle = await api.project(id);
    return this.bundle;
  },

  /** Updates the cached bundle after a save without a full reload. */
  replaceVariant(variant) {
    if (!this.bundle) return;
    this.bundle.variants = this.bundle.variants.map((v) => (v.id === variant.id ? variant : v));
  },

  /** Shows "Saved 10:42" in the project header (views call it after a successful save). */
  markSaved(at = new Date()) {
    const el = document.getElementById('head-save');
    if (!el) return;
    el.querySelector('span').textContent = `Saved ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    el.hidden = false;
  },

  projectHeader(active) {
    const bundle = this.bundle;
    const { project, variants, exports } = bundle;
    const ready = variants.filter((v) => v.version > 0).length;
    const tab = (key, n, label, extra) => h('a', {
      class: 'tab', href: `#/p/${project.id}/${key}`, 'aria-current': active === key ? 'page' : null
    }, h('span', { class: 'num' }, n), label, extra ? h('span', { class: 'faint small' }, extra) : null);
    return [
      h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' }, h('a', { href: '#/' }, 'Projects'), h('span', { 'aria-hidden': 'true' }, '/'), h('span', { 'aria-current': 'page' }, project.title)),
      h('div', { class: 'project-head' },
        h('div', null,
          h('h1', null, project.title),
          h('div', { class: 'meta-row' },
            h('div', { class: 'meta' }, `${STAGE_LABEL[project.stage] || project.stage} · updated ${timeAgo(project.updatedAt)}`,
              project.isDemo ? ' · demo project' : ''),
            h('div', { class: 'save-pill', id: 'head-save', role: 'status', hidden: true }, icon('check-circle'), h('span'))))),
      h('nav', { class: 'tabs', 'aria-label': 'Project stages' },
        tab('brief', 1, 'Brief'),
        tab('brand', 2, 'Brand', project.brand?.palette || project.brand?.face ? 'set' : null),
        tab('package', 3, 'Package', ready ? `${ready}/3` : null),
        tab('export', 4, 'Export', exports.length ? `${exports.length}` : null),
        tab('upload', 5, 'Upload', project.uploadKit ? 'saved' : null),
        tab('results', 6, 'Results', bundle.experiments.length ? `${bundle.experiments.filter((e) => e.outcome).length}/${bundle.experiments.length}` : null))
    ];
  }
};

function renderRail() {
  if (els.list) renderProjectList();
  renderNav();
}

function renderProjectList() {
  const current = location.hash.match(/^#\/p\/([^/]+)/)?.[1];
  mount(els.list, ctx.projects.length
    ? ctx.projects.map((p) => h('li', null, h('a', {
      class: 'rail-item', href: `#/p/${p.id}/${p.readyVariants ? 'package' : 'brief'}`, 'aria-current': p.id === current ? 'page' : null
    }, h('span', { class: 't' }, p.title), h('span', { class: 's' }, `${STAGE_LABEL[p.stage] || p.stage} · ${timeAgo(p.updatedAt)}`))))
    : h('li', { class: 'rail-item' }, h('span', { class: 's' }, 'No projects yet')));
}

function renderNav() {
  const page = location.hash.split('?')[0];
  els.homeLink.setAttribute('aria-current', page === '' || page === '#/' || page === '#/projects' || page.startsWith('#/p/') ? 'page' : 'false');
  els.toolsLink.setAttribute('aria-current', page === '#/tools' ? 'page' : 'false');
  els.researchLink.setAttribute('aria-current', page === '#/research' ? 'page' : 'false');
  els.radarLink.setAttribute('aria-current', page === '#/radar' ? 'page' : 'false');
  els.calendarLink.setAttribute('aria-current', page === '#/calendar' ? 'page' : 'false');
  els.insightsLink.setAttribute('aria-current', page === '#/insights' ? 'page' : 'false');
  els.accountLink.hidden = !ctx.user;
  els.accountEmail.textContent = ctx.user?.email || '';
  els.accountLink.setAttribute('aria-current', page === '#/account' ? 'page' : 'false');
}

function showSignIn() {
  els.app.classList.add('signed-out');
  account.renderSignIn(ctx, {
    signup: ctx.health.signup,
    async onSignedIn(user) {
      ctx.user = user;
      els.app.classList.remove('signed-out');
      if (!ctx.needsAgreement) await ctx.refreshProjects();
      route(); // the address they came with, if any
    }
  });
  document.title = 'Sign in · CreateNova';
}

function showAgreement() {
  els.app.classList.add('signed-out');
  account.renderAgreement(ctx, {
    version: ctx.policyVersion,
    async onAgreed(user) {
      ctx.user = user;
      els.app.classList.remove('signed-out');
      await ctx.refreshProjects();
      route();
    },
    async onSignOut() {
      try { await api.signOut(); } catch { /* signed out locally either way */ }
      ctx.user = null;
      route();
    }
  });
  document.title = 'Privacy policy · CreateNova';
}

let cleanup = null;
let routeSeq = 0; // counts navigations; only ever goes up
let liveSeq = 0;  // the navigation whose page may draw on screen (the previous one again if the user stays)

/**
 * The context one page render gets. While the page is current it is the app's context; once the user has
 * moved on, the page draws into a detached element and keeps its own project, so a slow request finishing
 * late can neither paint over the new page nor swap the project the new page is editing.
 */
function pageContext(seq) {
  const live = () => seq === liveSeq;
  const offscreen = { main: document.createElement('div'), inspector: document.createElement('div') };
  let bundle = null;
  return new Proxy(ctx, {
    get(target, key, receiver) {
      if (key === 'main' || key === 'inspector') return live() ? els[key] : offscreen[key];
      if (key === 'bundle') return bundle;
      if (key === 'live') return live;
      if (key === 'showInspector') return (show) => { if (live()) target.showInspector(show); };
      return Reflect.get(target, key, receiver);
    },
    set(target, key, value) {
      if (key === 'bundle') {
        bundle = value;
        if (live()) target.bundle = value;
        return true;
      }
      target[key] = value;
      return true;
    }
  });
}

let shown = { seq: 0, hash: '#/' }; // the page on screen, to return to if the user chooses to stay

/**
 * Leaving a page saves what it holds. If a save failed (the page marks it with data-unsaved), ask before
 * the edits are lost. A cleanup that disposes the page (stops timers) exposes `save` to run first, so the
 * page still works if they stay; for the others the cleanup is the save. Resolves false to stay.
 */
async function leavePage(seq) {
  const leaving = cleanup;
  if (!leaving) return true;
  const save = leaving.save || leaving;
  try { await save(); } catch { /* the page shows its own error */ }
  if (seq !== routeSeq) return false; // a newer navigation took over while this one saved
  if (!ctx.signedOutNow && els.main.querySelector('[data-unsaved="true"]')) {
    const answer = await choose({
      title: 'Leave without saving?',
      body: h('p', null, 'Some changes on this page could not be saved. If you leave now, they are lost.'),
      actions: [{ key: 'stay', label: 'Stay on this page', primary: true }, { key: 'leave', label: 'Leave anyway' }]
    });
    if (seq !== routeSeq) return false;
    if (answer !== 'leave') {
      liveSeq = shown.seq; // the page on screen is current again
      history.replaceState(null, '', shown.hash);
      renderRail();
      return false;
    }
  }
  cleanup = null;
  if (leaving.save) { try { await leaving(); } catch { /* shown by the view */ } }
  return seq === routeSeq;
}

async function route() {
  const seq = ++routeSeq;
  liveSeq = seq;
  const page = pageContext(seq);
  if (!(await leavePage(seq))) return;
  ctx.bundle = null;
  renderRail();

  const hash = location.hash || '#/';
  const project = hash.match(/^#\/p\/([0-9a-f-]{36})\/(brief|brand|package|export|upload|results)$/);
  ctx.showInspector(false);
  mount(els.inspector);

  if (ctx.signedOutNow) {
    // Keep the address: after signing in, a shared link like #/p/<id>/package still opens.
    showSignIn();
    return;
  }
  if (ctx.needsAgreement) {
    showAgreement();
    return;
  }

  try {
    let rendered;
    if (project) {
      const [, id, stage] = project;
      await page.loadBundle(id); // always fresh: another tab or a finished job may have changed it
      if (seq !== routeSeq) return;
      const view = { brief, brand, package: packaging, export: exporting, upload, results }[stage];
      rendered = await view.render(page);
    } else {
      const path = hash.split('?')[0];
      const view = hash === '#/tools' ? tools
        : path === '#/research' ? research
        : path === '#/projects' ? projectsView
        : hash === '#/radar' ? radar
        : path === '#/insights' ? insights
        : hash === '#/calendar' ? calendar
        : hash === '#/account' && ctx.user ? account
        : home;
      rendered = await view.render(page);
    }
    if (seq !== routeSeq) {
      // The user moved on while this page loaded: it was drawn off-screen; let it stop its timers and save.
      if (typeof rendered === 'function') { try { await rendered(); } catch { /* shown by the view */ } }
      return;
    }
    cleanup = rendered;
    shown = { seq, hash };
    document.title = page.bundle ? `${page.bundle.project.title} · CreateNova` : 'CreateNova';
  } catch (err) {
    if (seq !== routeSeq) return;
    mount(els.main, h('div', { class: 'main-inner' }, h('div', { class: 'notice err' },
      err.status === 404 ? 'That project does not exist (it may have been deleted).' : err.message),
    h('p', { style: { marginTop: '12px' } }, h('a', { href: '#/' }, 'Back to projects'))));
  }
  els.main.focus({ preventScroll: true });
  els.main.scrollTop = 0;
}

async function createProject() {
  const format = await askVideoType(ctx.projects);
  if (!format) return;
  try {
    const bundle = await api.createProject({ title: 'Untitled video', format });
    await ctx.refreshProjects();
    ctx.go(`#/p/${bundle.project.id}/brief`);
  } catch (err) {
    toast(err.message, { error: true });
  }
}

ctx.createProject = createProject;

/** Dark (aurora) is the default; the button offers the other theme and remembers the choice. */
function renderThemeToggle() {
  const dark = document.documentElement.dataset.theme !== 'light';
  els.themeToggle.querySelector('use').setAttribute('href', dark ? '#i-sun' : '#i-moon');
  els.themeToggle.querySelector('span').textContent = dark ? 'Light theme' : 'Dark theme';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#070b1d' : '#f6f5f1');
}
els.themeToggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('cn-theme', next); } catch { /* not remembered, still applied */ }
  renderThemeToggle();
  window.dispatchEvent(new CustomEvent('createnova:theme', { detail: next }));
});
renderThemeToggle();

// Research board's sub-pages (Niche radar) can be folded away; the choice is remembered.
const researchToggle = document.getElementById('research-toggle');
const researchSub = document.getElementById('research-sub');
function setResearchOpen(open) {
  researchToggle.setAttribute('aria-expanded', String(open));
  researchSub.hidden = !open;
}
try { setResearchOpen(localStorage.getItem('cn-research-open') !== 'false'); } catch { setResearchOpen(true); }
researchToggle.addEventListener('click', () => {
  const open = researchToggle.getAttribute('aria-expanded') !== 'true';
  setResearchOpen(open);
  try { localStorage.setItem('cn-research-open', String(open)); } catch { /* not remembered */ }
});
window.addEventListener('hashchange', route);
// The policy changed while the app was open: ask for agreement before anything else.
window.addEventListener('createnova:policy', async () => {
  if (!ctx.user || ctx.needsAgreement) return;
  try { const me = await api.me(); ctx.policyVersion = me.policyVersion; ctx.user = me.user; } catch { /* shown below anyway */ }
  if (ctx.user) ctx.user = { ...ctx.user, policyAccepted: false };
  route();
});
window.addEventListener('createnova:signedout', () => {
  if (!ctx.user) return;
  toast('Your session ended. Sign in again to continue.', { error: true });
  ctx.user = null;
  ctx.projects = [];
  ctx.bundle = null;
  route();
});
window.addEventListener('beforeunload', (e) => {
  if (document.querySelector('[data-unsaved="true"]')) { e.preventDefault(); e.returnValue = ''; }
});

(async function boot() {
  try {
    ctx.health = await api.health();
    mount(els.badge, ctx.health.demoMode
      ? [h('strong', { title: 'Offline fixtures, no API key' }, 'Demo mode'), ' · offline']
      : [h('strong', null, 'Live'), ` · ${ctx.health.textProvider}`]);
  } catch (err) {
    mount(els.badge, 'Server unreachable');
  }
  // Asked even when the health check failed: /auth/me says by itself whether accounts are on, so a passing hiccup at
  // boot still shows the sign-in screen rather than a workspace where every request says "Sign in to continue".
  try {
    const me = await api.me();
    if (me.auth) {
      ctx.health ??= { auth: true, signup: me.signup };
      ctx.user = me.user; // null when not signed in: route() then shows sign-in
      ctx.policyVersion = me.policyVersion;
    }
  } catch { /* unreachable server: the badge already says so */ }
  if (!ctx.signedOutNow && !ctx.needsAgreement) await ctx.refreshProjects();
  route();
})();
