import { api } from '../api.js';
import { h, mount, toast, choose, timeAgo } from '../dom.js';
import { renderDoc, exportImage } from '../render.js';
import { reviewPackage } from '/shared/review.js';

export async function render(ctx) {
  const projectId = ctx.bundle.project.id;
  const variants = ctx.bundle.variants.filter((v) => v.version > 0);
  const review = reviewPackage(variants, ctx.bundle.segments, { references: ctx.bundle.references });
  const include = new Set(variants.map((v) => v.id));
  const result = h('div', { 'aria-live': 'polite' });
  const exportBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => run() });

  const updateButton = () => {
    exportBtn.textContent = `Export ${include.size} option${include.size === 1 ? '' : 's'}`;
    exportBtn.disabled = include.size === 0;
  };

  function optionCard(v) {
    const r = review[v.id];
    const canvas = h('canvas', { width: 640, height: 360, 'aria-label': `Option ${v.slot + 1} thumbnail at phone size` });
    renderDoc(canvas, v.layers, { onImageLoad: () => renderDoc(canvas, v.layers) });
    const box = h('input', { type: 'checkbox', checked: include.has(v.id), id: `inc-${v.id}`,
      onchange: (e) => { if (e.target.checked) include.add(v.id); else include.delete(v.id); card.setAttribute('aria-disabled', String(!e.target.checked)); updateButton(); } });
    const problems = r.flags.filter((f) => f.severity !== 'info');
    const card = h('div', { class: 'card export-option', 'aria-disabled': 'false' },
      h('label', { class: 'row', for: box.id }, box, h('strong', null, `Option ${v.slot + 1} · ${v.angleLabel}`), h('span', { class: 'spacer' }), h('span', { class: 'chip' }, `v${v.version}`)),
      h('div', { class: 'phone' },
        canvas,
        h('div', { class: 'feed-title' }, v.title),
        h('div', { class: 'feed-meta' }, 'Your channel · preview')),
      problems.length
        ? h('ul', { class: 'stack-sm', style: { paddingLeft: '18px', margin: 0 } }, problems.map((f) => h('li', { class: f.severity === 'error' ? 'status err' : 'small' }, f.message)))
        : h('p', { class: 'summary-ok small' }, 'No problems found.'));
    return card;
  }

  async function run(acknowledge = false) {
    const chosen = variants.filter((v) => include.has(v.id));
    const errors = chosen.flatMap((v) => review[v.id].flags.filter((f) => f.severity === 'error').map((f) => ({ option: v.slot + 1, ...f })));
    if (errors.length && !acknowledge) {
      const answer = await choose({
        title: `${errors.length} unsupported promise${errors.length > 1 ? 's' : ''}`,
        body: h('div', { class: 'stack-sm' },
          h('p', null, 'These options promise things the transcript doesn\'t back up. Viewers who click and don\'t get them tend to leave early.'),
          h('ul', { style: { paddingLeft: '18px', margin: 0 } }, errors.map((f) => h('li', null, `Option ${f.option}: ${f.message}`))),
          h('p', { class: 'muted small' }, 'If you export anyway, the manifest records that you chose to.')),
        actions: [{ key: 'fix', label: 'Go fix them', primary: true }, { key: 'anyway', label: 'Export anyway' }]
      });
      if (answer === 'fix') { ctx.go(`#/p/${projectId}/package`); return; }
      if (answer !== 'anyway') return;
      acknowledge = true;
    }

    exportBtn.disabled = true;
    mount(result, h('div', { class: 'row muted' }, h('span', { class: 'spinner' }), 'Rendering 1280×720 images…'));
    try {
      const payload = [];
      for (const v of chosen) payload.push({ id: v.id, version: v.version, image: await exportImage(v.layers) });
      const manifest = await api.exportPackage(projectId, { variants: payload, acknowledgeFlags: acknowledge });
      showResult(manifest);
      ctx.bundle.exports.unshift(manifest);
      renderHistory();
      ctx.refreshProjects();
      toast('Export ready.');
    } catch (err) {
      if (err.code === 'unresolved_flags') { mount(result); return run(false); }
      mount(result, h('div', { class: 'notice err' }, err.message,
        err.status === 409 ? [' ', h('a', { href: `#/p/${projectId}/package` }, 'Review the latest version')] : null));
    } finally {
      updateButton();
    }
  }

  // Thumbnails that look like ones exported for another video. A recognisable series style can be on
  // purpose, so this is a note, not a warning.
  function lookalikeNotice(m) {
    const hits = m.variants.filter((v) => v.lookalikes?.length);
    if (!hits.length) return null;
    return h('div', { class: 'notice' },
      h('strong', null, 'Looks familiar. '),
      hits.map((v) => `Option ${v.option} looks like ${v.lookalikes.map((l) => `your option ${l.option} for "${l.projectTitle}" (${timeAgo(l.exportedAt)})`).join(' and ')}. `),
      'Fine for a series look; if you meant something new, viewers may think they have seen this video already.');
  }

  const fileUrl = (m, name) => `/api/exports/${m.exportId}/files/${encodeURIComponent(name)}`;

  function showResult(m) {
    mount(result, h('section', { class: 'card card-pad stack' },
      h('div', { class: 'row' }, h('h2', null, 'Export ready'), h('span', { class: 'spacer' }),
        h('a', { class: 'btn primary', href: `/api/exports/${m.exportId}/bundle.zip`, download: '' }, 'Download .zip')),
      h('ul', { class: 'file-list' },
        m.variants.map((v) => h('li', null, h('a', { href: fileUrl(m, v.file), download: '' }, v.file), h('span', { class: 'faint small' }, ` · ${v.width}×${v.height} ${v.format.toUpperCase()} · ${(v.bytes / 1024).toFixed(0)} KB · "${v.title}"`))),
        h('li', null, h('a', { href: fileUrl(m, 'titles.txt'), download: '' }, 'titles.txt')),
        h('li', null, h('a', { href: fileUrl(m, 'manifest.json'), download: '' }, 'manifest.json'), h('span', { class: 'faint small' }, ' · exact versions, checksums and check results'))),
      lookalikeNotice(m),
      h('div', null, h('h3', null, 'Next, in YouTube Studio'), h('ol', { class: 'handoff' }, m.studioHandoff.map((s) => h('li', null, s))))));
  }

  const historyEl = h('section', { class: 'stack-sm', style: { marginTop: '24px' } });
  function renderHistory() {
    const list = ctx.bundle.exports;
    mount(historyEl, list.length ? [
      h('h2', null, 'Previous exports'),
      h('div', { class: 'card' }, list.map((m) => h('div', { class: 'row card-pad', style: { borderBottom: '1px solid var(--line)' } },
        h('div', null,
          h('strong', null, new Date(m.createdAt).toLocaleString()), h('span', { class: 'faint small' }, ` · ${timeAgo(m.createdAt)}`),
          h('div', { class: 'muted small' }, m.variants.map((v) => `Option ${v.option} v${v.version}${v.acknowledgedFlags.length ? ' (exported with flags)' : ''}`).join(' · '))),
        h('span', { class: 'spacer' }),
        h('a', { class: 'btn small', href: `/api/exports/${m.exportId}/bundle.zip`, download: '' }, '.zip'))))
    ] : []);
  }

  mount(ctx.main, h('div', { class: 'main-inner' },
    ctx.projectHeader('export'),
    variants.length
      ? [
        h('div', { class: 'row', style: { marginBottom: '14px' } },
          h('p', { class: 'muted' }, 'This is roughly how each option looks in a phone feed. Choose what to export.'),
          h('span', { class: 'spacer' }), exportBtn),
        h('div', { class: 'grid-3' }, variants.map(optionCard)),
        h('div', { style: { marginTop: '18px' } }, result)]
      : h('div', { class: 'notice' }, 'Nothing to export yet. ', h('a', { href: `#/p/${projectId}/package` }, 'Generate options first.')),
    historyEl));

  ctx.showInspector(true);
  mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
    h('h3', null, 'What you get'),
    h('ul', { class: 'stack-sm', style: { paddingLeft: '18px', margin: 0 } },
      h('li', null, 'One 1280×720 image per option, PNG or JPEG, always under YouTube\'s 2 MB limit.'),
      h('li', null, 'titles.txt with each title next to its thumbnail file.'),
      h('li', null, 'manifest.json linking every file to the exact option version, with a checksum and the check results at export time.')),
    h('p', { class: 'muted small' }, 'Exports are snapshots. Keep editing afterwards; earlier exports stay as they were.'),
    h('h3', null, 'Testing'),
    h('p', { class: 'muted small' }, 'The options are framed differently on purpose (outcome, problem, proof), so a test in Studio tells you which framing your viewers respond to, not just which wording.')));

  updateButton();
  renderHistory();
  if (ctx.bundle.exports[0] && Date.now() - new Date(ctx.bundle.exports[0].createdAt).getTime() < 60_000) showResult(ctx.bundle.exports[0]);
}
