// Home: start a video from a transcript, open a recent project, see what's due, jump to the other tools.
import { api } from '../api.js';
import { askVideoType } from '../videoType.js';
import { h, mount, toast, timeAgo, icon } from '../dom.js';
import { projectMenuButton, closeProjectMenu } from './projects.js';
import { localToday } from '/shared/calendar.js';

const STAGE = {
  brief: ['Brief', ''], 'ready to generate': ['Ready to generate', ''], packaging: ['Packaging', 'angle'],
  exported: ['Exported', 'ok'], tested: ['Tested', 'teal']
};
const SHORTCUTS = [
  ['#/research', 'search', 'Research board', 'Videos worth learning from'],
  ['#/calendar', 'calendar', 'Calendar', 'Plan and schedule publishes'],
  ['#/insights', 'chart', 'Insights', 'What your tests add up to'],
  ['#/tools', 'bolt', 'Quick tools', 'Title scorer and keyword ideas']
];
const MAX_FILE = 2 * 1024 * 1024;
const day = (ymd) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

export async function render(ctx) {
  await ctx.refreshProjects();

  const openDemo = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const bundle = await api.createDemo();
      await ctx.refreshProjects();
      ctx.go(`#/p/${bundle.project.id}/package`);
    } catch (err) {
      toast(err.message, { error: true });
      btn.disabled = false;
    }
  };

  // A transcript file becomes a new project, titled from its file name; the brief opens with it filled in.
  async function fromFile(file) {
    if (!file) return;
    if (!/\.(txt|srt|vtt)$/i.test(file.name) && file.type !== 'text/plain') { toast('Use a .txt, .srt or .vtt transcript.', { error: true }); return; }
    if (file.size > MAX_FILE) { toast('That transcript is larger than 2 MB.', { error: true }); return; }
    const format = await askVideoType(ctx.projects);
    if (!format) { fileInput.value = ''; return; } // so choosing the same file again asks again
    try {
      const transcript = await file.text();
      const title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 120) || 'Untitled video';
      const bundle = await api.createProject({ title, transcript, format });
      await ctx.refreshProjects();
      ctx.go(`#/p/${bundle.project.id}/brief`);
    } catch (err) { toast(err.message, { error: true }); }
  }

  const fileInput = h('input', { type: 'file', id: 'home-transcript', class: 'sr-only', accept: '.txt,.srt,.vtt,text/plain',
    onchange: (e) => fromFile(e.target.files[0]) });
  const drop = h('label', { class: 'dropzone', for: 'home-transcript',
    ondragover: (e) => { e.preventDefault(); drop.classList.add('over'); },
    ondragleave: () => drop.classList.remove('over'),
    ondrop: (e) => { e.preventDefault(); drop.classList.remove('over'); fromFile(e.dataTransfer.files[0]); } },
  icon('upload', 'ico big'), h('strong', null, 'Drop a transcript here, or choose a file (.txt, .srt, .vtt)'));

  const today = localToday(); // the creator's own date, as the calendar uses
  const soon = ctx.projects.filter((p) => p.plannedFor && p.plannedFor >= today && !['exported', 'tested'].includes(p.stage))
    .sort((a, b) => a.plannedFor.localeCompare(b.plannedFor)).slice(0, 3);
  const recent = ctx.projects.slice(0, 6);

  mount(ctx.main, h('div', { class: 'main-inner stack home' },
    h('header', { class: 'page-head hero' }, h('div', null,
      h('h1', null, 'Package your next video'),
      h('p', null, 'Paste a transcript. Get three honest title and thumbnail options, checked against what you actually say.'))),
    h('div', { class: 'card dropwrap' }, drop, fileInput),
    h('div', { class: 'row home-actions' },
      h('button', { class: 'btn primary big', type: 'button', id: 'new-project', onclick: () => ctx.createProject() }, icon('plus'), 'New project'),
      h('button', { class: 'btn big', type: 'button', onclick: openDemo }, icon('play'), 'Try the demo project')),
    recent.length ? h('section', { class: 'stack', 'aria-labelledby': 'recent-h' },
      h('div', { class: 'row' }, h('h2', { id: 'recent-h' }, 'Recent projects'), h('span', { class: 'spacer' }), h('a', { class: 'view-all', href: '#/projects' }, 'View all projects', icon('arrow'))),
      h('div', { class: 'grid-3' }, recent.map((p) => {
        const [label, tone] = STAGE[p.stage] || [p.stage, ''];
        // The title is the link (stretched over the card); the "⋯" menu sits above it.
        return h('div', { class: 'card project-card' },
          icon('play', 'ico pc-icon'),
          h('span', { class: 'pc-body' },
            h('a', { class: 'pc-link', href: `#/p/${p.id}/${p.readyVariants ? 'package' : 'brief'}` }, p.title),
            h('span', { class: 'pc-meta' }, h('span', { class: `chip ${tone}` }, label), h('span', { class: 'muted small pc-when' }, `· Updated ${timeAgo(p.updatedAt)}`))),
          projectMenuButton(ctx, p, () => render(ctx)));
      }))) : null,
    soon.length ? h('section', { class: 'stack', 'aria-labelledby': 'soon-h' }, h('h2', { id: 'soon-h' }, 'Coming up'),
      h('div', { class: 'card coming-up' }, soon.map((p) => h('a', { class: 'cu-item', href: `#/p/${p.id}/brief` },
        icon('calendar'), h('b', null, day(p.plannedFor)), h('span', null, `Publish: ${p.title}`))))) : null,
    h('nav', { class: 'shortcuts', 'aria-label': 'Tools' }, SHORTCUTS.map(([href, ic, label, sub]) =>
      h('a', { class: 'card shortcut', href }, icon(ic), h('span', { class: 'sc-text' }, h('b', null, label), h('span', { class: 'muted small' }, sub)), icon('arrow', 'ico pc-go'))))));
  return () => closeProjectMenu();
}
