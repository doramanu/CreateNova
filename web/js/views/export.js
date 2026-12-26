import { api } from '../api.js';
import { h, mount, toast, choose, timeAgo, icon } from '../dom.js';
import { renderDoc, exportImage } from '../render.js';
import { reviewPackage } from '/shared/review.js';

const MAX_BYTES = 2 * 1024 * 1024;
const fmtSize = (bytes) => (bytes >= 1048576 ? `${(bytes / 1048576).toFixed(2)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const dataUrlBytes = (url) => { const b64 = url.slice(url.indexOf(',') + 1); return Math.floor((b64.length * 3) / 4) - (b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0); };

export async function render(ctx) {
  const projectId = ctx.bundle.project.id;
  const variants = ctx.bundle.variants.filter((v) => v.version > 0);
  const review = reviewPackage(variants, ctx.bundle.segments, { references: ctx.bundle.references, format: ctx.bundle.project.format });
  const include = new Set(variants.map((v) => v.id));
  const result = h('div', { 'aria-live': 'polite' });
  const exportBtn = h('button', { class: 'btn primary xp-go', type: 'button', onclick: () => run(acknowledged()) });
  const feedItems = new Map();

  // The images are rendered once, up front: the checklist reports the real size and format of the files this
  // export will produce, and exporting reuses them instead of rendering again.
  const prepared = new Map(variants.map((v) => [v.id, exportImage(v.layers).then((url) => ({
    url, bytes: dataUrlBytes(url), format: url.startsWith('data:image/png') ? 'png' : 'jpeg', width: v.layers.width, height: v.layers.height
  }))]));
  const sizes = new Map(); // id -> prepared file, once ready

  const ackBox = h('input', { type: 'checkbox', id: 'xp-ack' });
  const ackRow = h('label', { class: 'check-line xp-ack', for: 'xp-ack' }, ackBox, 'I’ve read it and want to export anyway');
  const acknowledged = () => !ackRow.hidden && ackBox.checked;

  const requirements = h('ul', { class: 'xp-reqs', 'aria-live': 'polite' });
  const fileTable = h('tbody');
  const problemsEl = h('div', { class: 'stack-sm' });

  const updateButton = () => {
    mount(exportBtn, icon('download'), `Export ${include.size} option${include.size === 1 ? '' : 's'}`);
    exportBtn.disabled = include.size === 0;
  };

  const chosenVariants = () => variants.filter((v) => include.has(v.id));
  const errorsOf = (v) => review[v.id].flags.filter((f) => f.severity === 'error');

  function feedItem(v) {
    const canvas = h('canvas', { width: 640, height: 360, 'aria-label': `Option ${v.slot + 1} thumbnail at phone size` });
    renderDoc(canvas, v.layers, { onImageLoad: () => renderDoc(canvas, v.layers) });
    const item = h('li', { class: 'export-option xp-feed-item', 'aria-disabled': 'false' },
      h('div', { class: 'xp-thumb' }, canvas, h('span', { class: 'xp-angle' }, `${v.slot + 1} · ${v.angleLabel}`)),
      h('div', { class: 'xp-feed-text' },
        h('div', { class: 'xp-feed-title' }, v.title),
        h('div', { class: 'xp-feed-meta' }, 'Your channel · preview')),
      h('span', { class: 'xp-kebab', 'aria-hidden': 'true' }, icon('dots')));
    feedItems.set(v.id, item);
    return item;
  }

  // ---------- checklist ----------
  function renderRequirements() {
    const files = chosenVariants().map((v) => sizes.get(v.id));
    const pending = files.some((f) => f === undefined);
    const failed = files.some((f) => f === null);
    const ok = files.filter(Boolean);
    const formats = [...new Set(ok.map((f) => f.format.toUpperCase()))].join(' and ');
    const rows = [
      ['1280×720', ok.every((f) => f.width === 1280 && f.height === 720), 'Every image at YouTube’s recommended size.'],
      ['PNG or JPEG', ok.every((f) => f.format === 'png' || f.format === 'jpeg'), formats ? `These are ${formats}.` : ''],
      ['Under 2 MB', ok.every((f) => f.bytes <= MAX_BYTES), ok.length ? `Largest is ${fmtSize(Math.max(...ok.map((f) => f.bytes)))}.` : '']
    ];
    mount(requirements, rows.map(([label, pass, note]) => {
      const state = !files.length ? 'idle' : failed ? 'fail' : pending ? 'pending' : pass ? 'pass' : 'fail';
      return h('li', { class: `xp-req ${state}` },
        h('span', { class: 'xp-box', 'aria-hidden': 'true' }, state === 'pass' ? icon('check') : state === 'fail' ? icon('x') : state === 'pending' ? h('span', { class: 'spinner' }) : null),
        h('span', { class: 'xp-req-label' }, label),
        h('span', { class: 'sr-only' }, state === 'pass' ? ' (met)' : state === 'fail' ? ' (not met)' : state === 'pending' ? ' (checking)' : ''),
        h('span', { class: 'faint small' }, state === 'pass' ? note : state === 'fail' && failed ? 'An image could not be rendered.' : state === 'pending' ? 'Checking…' : ''));
    }));
  }

  const sizeCells = new Map();
  function renderSizes() {
    for (const [id, cell] of sizeCells) {
      const file = sizes.get(id);
      mount(cell, file ? fmtSize(file.bytes) : file === null ? h('span', { class: 'status err' }, 'failed') : h('span', { class: 'faint' }, h('span', { 'aria-hidden': 'true' }, '…'), h('span', { class: 'sr-only' }, 'measuring')));
    }
  }

  function renderFileTable() {
    mount(fileTable, variants.map((v) => {
      const r = review[v.id];
      const errors = r.counts.error || 0;
      const warnings = r.flags.filter((f) => f.severity === 'warning').length;
      const box = h('input', { type: 'checkbox', checked: include.has(v.id), id: `inc-${v.id}`,
        onchange: (e) => {
          if (e.target.checked) include.add(v.id); else include.delete(v.id);
          feedItems.get(v.id)?.setAttribute('aria-disabled', String(!e.target.checked));
          updateButton(); renderRequirements(); renderProblems();
        } });
      const sizeCell = h('td', { class: 'num' });
      sizeCells.set(v.id, sizeCell);
      return h('tr', null,
        h('td', null, h('label', { class: 'check-line', for: box.id }, box, h('span', null, `Option ${v.slot + 1}`, h('span', { class: 'xp-dot', 'aria-hidden': 'true' }, ' · '), v.angleLabel))),
        h('td', null, h('span', { class: 'chip' }, `v${v.version}`)),
        h('td', null, errors ? h('span', { class: 'chip err' }, `${errors} unsupported`) : warnings ? h('span', { class: 'chip warn' }, `${warnings} to check`) : r.thin ? h('span', { class: 'chip warn' }, 'Too little speech to check') : h('span', { class: 'chip ok' }, 'No problems')),
        sizeCell);
    }));
    renderSizes();
  }

  function renderProblems() {
    const chosen = chosenVariants();
    const blocks = [];
    let errorCount = 0;
    for (const v of chosen) {
      const errs = errorsOf(v);
      const warns = review[v.id].flags.filter((f) => f.severity === 'warning');
      errorCount += errs.length;
      if (errs.length) {
        blocks.push(h('div', { class: 'xp-problem err', role: 'group', 'aria-label': `Option ${v.slot + 1} problems` },
          h('div', { class: 'xp-problem-head' }, icon('alert'), h('strong', null, `Option ${v.slot + 1} has ${errs.length} unsupported promise${errs.length > 1 ? 's' : ''}`)),
          h('ul', null, errs.map((f) => h('li', null, f.message)))));
      }
      if (warns.length) {
        blocks.push(h('div', { class: 'xp-problem warn' },
          h('div', { class: 'xp-problem-head' }, icon('alert'), h('strong', null, `Option ${v.slot + 1}: ${warns.length} thing${warns.length > 1 ? 's' : ''} to check`)),
          h('ul', null, warns.map((f) => h('li', null, f.message)))));
      }
    }
    if (!errorCount) ackBox.checked = false;
    ackRow.hidden = !errorCount;
    mount(problemsEl, blocks.length ? blocks : chosen.length ? (chosen.some((v) => review[v.id].thin) ? h('p', { class: 'muted small' }, 'This video has too little speech to check the chosen options.')
      : h('p', { class: 'summary-ok small row' }, icon('check-circle'), 'No problems found in the chosen options.')) : null);
  }

  /**
   * `serverFlags` is the server's own list when it refused the export (422): it re-checks everything and can
   * see problems this page didn't (the transcript edited in another tab), so those are what the dialog shows.
   */
  async function run(acknowledge = false, serverFlags = null) {
    const chosen = chosenVariants();
    const errors = serverFlags ?? chosen.flatMap((v) => errorsOf(v).map((f) => ({ option: v.slot + 1, ...f })));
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
      ackBox.checked = true;
    }

    exportBtn.disabled = true;
    mount(result, h('div', { class: 'row muted xp-working' }, h('span', { class: 'spinner' }), 'Rendering 1280×720 images…'));
    try {
      const payload = [];
      for (const v of chosen) {
        const file = await prepared.get(v.id).catch(() => null);
        payload.push({ id: v.id, version: v.version, image: file?.url || await exportImage(v.layers) });
      }
      const manifest = await api.exportPackage(projectId, { variants: payload, acknowledgeFlags: acknowledge });
      showResult(manifest);
      ctx.bundle.exports.unshift(manifest);
      renderHistory();
      ctx.refreshProjects();
      toast('Export ready.');
    } catch (err) {
      // Ask once with the server's list; never retry on our own (an empty client list used to loop forever).
      if (err.code === 'unresolved_flags' && !serverFlags && err.details?.flags?.length) { mount(result); return run(false, err.details.flags); }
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
    mount(result, h('section', { class: 'card card-pad stack xp-ready', 'aria-labelledby': 'xp-ready-h' },
      h('div', { class: 'row' }, h('span', { class: 'xp-ready-ico', 'aria-hidden': 'true' }, icon('check-circle')), h('h2', { id: 'xp-ready-h' }, 'Export ready'), h('span', { class: 'spacer' }),
        h('a', { class: 'btn primary', href: `/api/exports/${m.exportId}/bundle.zip`, download: '' }, icon('download'), 'Download .zip')),
      h('ul', { class: 'file-list' },
        m.variants.map((v) => h('li', null, icon('file'), h('a', { href: fileUrl(m, v.file), download: '' }, v.file), h('span', { class: 'faint small' }, ` · ${v.width}×${v.height} ${v.format.toUpperCase()} · ${(v.bytes / 1024).toFixed(0)} KB · "${v.title}"`))),
        h('li', null, icon('file'), h('a', { href: fileUrl(m, 'titles.txt'), download: '' }, 'titles.txt')),
        h('li', null, icon('file'), h('a', { href: fileUrl(m, 'manifest.json'), download: '' }, 'manifest.json'), h('span', { class: 'faint small' }, ' · exact versions, checksums and check results'))),
      lookalikeNotice(m),
      h('div', null, h('h3', null, 'Next, in YouTube Studio'), h('ol', { class: 'handoff' }, m.studioHandoff.map((s) => h('li', null, s))))));
  }

  // ---------- history ----------
  const historyEl = h('section', { class: 'card card-pad stack xp-history', 'aria-labelledby': 'xp-history-h' });
  function renderHistory() {
    const list = ctx.bundle.exports;
    historyEl.hidden = !list.length;
    if (!list.length) { mount(historyEl); return; }
    mount(historyEl,
      h('h2', { id: 'xp-history-h' }, 'Export history'),
      h('div', { class: 'xp-table-wrap' }, h('table', { class: 'xp-table' },
        h('thead', null, h('tr', null, ['Date', 'Version(s)', 'File size', 'Checks', 'Files'].map((t) => h('th', { scope: 'col', class: t === 'File size' ? 'num' : null }, t)))),
        h('tbody', null, list.map((m) => {
          const flagged = m.variants.filter((v) => v.acknowledgedFlags?.length);
          const when = new Date(m.createdAt);
          const date = when.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
          return h('tr', null,
            h('td', { class: 'xp-when' }, h('div', null, when.toLocaleDateString([], { dateStyle: 'medium' })),
              h('div', { class: 'faint small' }, `${when.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${timeAgo(m.createdAt)}`)),
            h('td', null, h('div', { class: 'xp-versions' }, m.variants.map((v) => h('span', { class: 'chip', title: `Option ${v.option} · ${v.angle || ''}` }, `${v.option}·v${v.version}`)))),
            h('td', { class: 'num' }, fmtSize(m.variants.reduce((a, v) => a + (v.bytes || 0), 0))),
            h('td', null, flagged.length
              ? [h('span', { class: 'chip warn' }, icon('alert'), 'With flags'), h('div', { class: 'faint small' }, `option ${flagged.map((v) => v.option).join(', ')} acknowledged`)]
              : h('span', { class: 'chip ok' }, icon('check'), 'Checks passed')),
            h('td', null, h('div', { class: 'row xp-files' },
              h('a', { href: fileUrl(m, 'manifest.json'), download: '', 'aria-label': `Manifest of the export from ${date}` }, 'Manifest'),
              h('a', { class: 'btn small', href: `/api/exports/${m.exportId}/bundle.zip`, download: '', 'aria-label': `Download the .zip from ${date}` }, icon('download'), '.zip'))));
        })))),
      h('p', { class: 'faint small' }, 'Each manifest records the exact option versions, a SHA-256 checksum of every image and the check results at export time.'));
  }

  const about = h('section', { class: 'card card-pad stack xp-about', 'aria-labelledby': 'xp-about-h' },
    h('h2', { id: 'xp-about-h' }, 'What you get'),
    h('ul', { class: 'stack-sm xp-bullets' },
      h('li', null, 'One 1280×720 image per option, PNG or JPEG, always under YouTube\'s 2 MB limit.'),
      h('li', null, 'titles.txt with each title next to its thumbnail file.'),
      h('li', null, 'manifest.json linking every file to the exact option version, with a checksum and the check results at export time.')),
    h('p', { class: 'muted small' }, 'Exports are snapshots. Keep editing afterwards; earlier exports stay as they were.'),
    h('h3', null, 'Testing'),
    h('p', { class: 'muted small' }, 'The options are framed differently on purpose (outcome, problem, proof), so a test in Studio tells you which framing your viewers respond to, not just which wording.'));

  const phone = h('div', { class: 'xp-phone' },
    h('div', { class: 'xp-screen' },
      h('div', { class: 'xp-status', 'aria-hidden': 'true' }, h('span', { class: 'xp-island' })),
      h('div', { class: 'xp-appbar', 'aria-hidden': 'true' }, icon('list'), h('span', null, 'Feed'), h('span', { class: 'spacer' }), icon('search')),
      h('ul', { class: 'xp-feed', 'aria-label': 'Options in a phone feed' }, variants.map(feedItem)),
      h('div', { class: 'xp-home', 'aria-hidden': 'true' })));

  ctx.showInspector(false);
  mount(ctx.main, h('div', { class: 'main-inner xp' },
    ctx.projectHeader('export'),
    variants.length
      ? h('div', { class: 'xp-grid' },
        h('section', { class: 'card card-pad xp-preview', 'aria-labelledby': 'xp-preview-h' },
          h('h2', { id: 'xp-preview-h' }, 'Mobile preview'),
          h('p', { class: 'muted xp-sub' }, 'Feed preview: roughly how each option looks in a phone feed.'),
          phone),
        h('div', { class: 'stack xp-side' },
          h('section', { class: 'card card-pad stack xp-checklist', 'aria-labelledby': 'xp-check-h' },
            h('h2', { id: 'xp-check-h' }, 'Export checklist'),
            requirements,
            h('div', { class: 'xp-table-wrap' }, h('table', { class: 'xp-table' },
              h('caption', { class: 'sr-only' }, 'Choose what to export'),
              h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Export'), h('th', { scope: 'col' }, 'Version'), h('th', { scope: 'col' }, 'Checks'), h('th', { scope: 'col', class: 'num' }, 'File size'))),
              fileTable)),
            h('p', { class: 'faint small' }, 'Choose what to export. Sizes are the files this export will produce.'),
            problemsEl,
            ackRow,
            exportBtn),
          result,
          historyEl,
          about))
      : [h('div', { class: 'notice' }, 'Nothing to export yet. ', h('a', { href: `#/p/${projectId}/package` }, 'Generate options first.')),
        h('div', { class: 'stack', style: { marginTop: '18px' } }, historyEl, about)]));

  updateButton();
  renderFileTable();
  renderRequirements();
  renderProblems();
  renderHistory();
  for (const v of variants) {
    prepared.get(v.id).then((f) => { sizes.set(v.id, f); }, () => { sizes.set(v.id, null); })
      .finally(() => { if (!fileTable.isConnected) return; renderSizes(); renderRequirements(); });
  }
  if (ctx.bundle.exports[0] && Date.now() - new Date(ctx.bundle.exports[0].createdAt).getTime() < 60_000) showResult(ctx.bundle.exports[0]);
}
