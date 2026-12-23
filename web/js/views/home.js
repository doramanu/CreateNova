import { api } from '../api.js';
import { h, mount, toast, timeAgo } from '../dom.js';

const STEPS = [
  ['Brief', 'Paste the transcript and say who the video is for.'],
  ['Package', 'Get three differently framed title and thumbnail options.'],
  ['Check', 'See which promises the video backs up, with the exact lines.'],
  ['Export', 'Download thumbnails, titles and a manifest for Studio.']
];

export async function render(ctx) {
  await ctx.refreshProjects();
  const openDemo = async (e) => {
    e.currentTarget.disabled = true;
    try {
      const bundle = await api.createDemo();
      await ctx.refreshProjects();
      ctx.go(`#/p/${bundle.project.id}/package`);
    } catch (err) {
      toast(err.message, { error: true });
      e.currentTarget.disabled = false;
    }
  };

  mount(ctx.main, h('div', { class: 'main-inner stack' },
    h('section', { class: 'card hero' },
      h('h1', null, 'Package the video you actually made.'),
      h('p', null, 'CreateNova turns a transcript into three distinct title and thumbnail options, flags any promise the video doesn\'t keep, and exports files ready for YouTube Studio.'),
      h('div', { class: 'steps' }, STEPS.map(([t, d]) => h('div', null, h('b', null, t), d))),
      h('div', { class: 'row', style: { marginTop: '18px' } },
        h('button', { class: 'btn primary', type: 'button', onclick: () => ctx.createProject() }, 'Start a new video'),
        h('button', { class: 'btn', type: 'button', onclick: openDemo }, 'Open the sample project'))),
    ctx.projects.length ? h('section', { class: 'stack' },
      h('h2', null, 'Your projects'),
      h('div', { class: 'grid-3' }, ctx.projects.map((p) => h('a', { class: 'card project-card', href: `#/p/${p.id}/${p.readyVariants ? 'package' : 'brief'}` },
        h('strong', null, p.title),
        h('span', { class: 'muted small' }, p.topic || 'No topic yet'),
        h('div', { class: 'row' },
          h('span', { class: `chip ${['exported', 'tested'].includes(p.stage) ? 'ok' : ''}` }, p.stage),
          h('span', { class: 'faint small' }, timeAgo(p.updatedAt))))))) : null));
}
