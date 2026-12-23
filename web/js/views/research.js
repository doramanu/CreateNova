// Research board: reference videos worth learning from. Three kinds of information are kept visibly apart:
// what YouTube (or the creator) says about the video, what the creator observed, and patterns the app detected.
import { api } from '../api.js';
import { h, mount, toast, choose, debounce, timeAgo } from '../dom.js';
import { parseVideoRef, parseChannelRef, compactCount } from '/shared/youtube.js';
import { PATTERN_LABEL } from '/shared/patterns.js';
import { formatTimestamp } from '/shared/transcript.js';

export const SOURCE_LABEL = { 'youtube-api': 'YouTube Data API', fixture: 'Demo data', manual: 'Entered by hand' };

const date = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '');

function provenance(ref) {
  if (ref.source === 'manual') return 'Entered by hand';
  return `${SOURCE_LABEL[ref.source] || ref.source} · fetched ${timeAgo(ref.fetchedAt)}`;
}

function thumb(ref) {
  const badge = ref.durationSeconds != null ? h('span', { class: 'ref-duration' }, formatTimestamp(ref.durationSeconds)) : null;
  if (ref.thumbnailUrl) return h('div', { class: 'ref-thumb' }, h('img', { src: ref.thumbnailUrl, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }), badge);
  return h('div', { class: 'ref-thumb placeholder', 'aria-hidden': 'true' }, h('span', null, (ref.channelTitle || ref.title || '?').trim()[0]?.toUpperCase()), badge);
}

export async function render(ctx) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  let selectedId = params.get('ref');
  let board = { references: [], summary: { count: 0, patterns: [] } };
  let status = null;
  let tagFilter = null;

  const statusEl = h('div');
  const summaryEl = h('div');
  const filterEl = h('div', { class: 'row wrap' });
  const gridEl = h('div', { class: 'ref-grid' });
  const channelOut = h('div', { 'aria-live': 'polite' });
  const addStatus = h('p', { class: 'status', 'aria-live': 'polite' });

  async function load() {
    [board, status] = await Promise.all([api.references(), api.youtubeStatus()]);
    if (selectedId && !board.references.some((r) => r.id === selectedId)) selectedId = null;
    renderStatus();
    renderSummary();
    renderGrid();
    renderInspector();
  }

  function renderStatus() {
    if (status.demo) {
      mount(statusEl, h('div', { class: 'notice' },
        h('strong', null, 'Demo data. '), 'The channels and videos here are fictional, so the board works without a key. Try ',
        status.samples.handles.map((x, i) => [i ? ', ' : '', h('code', null, x)]), '. Add a ', h('code', null, 'YOUTUBE_API_KEY'), ' to look up real videos.'));
    } else {
      const q = status.quota;
      mount(statusEl, h('div', { class: `notice${q.remaining < q.limit * 0.1 ? ' warn' : ''}` },
        h('strong', null, 'YouTube Data API. '), `${q.used} of ${q.limit} units used today (resets at midnight Pacific). A video lookup costs 1, a channel's uploads 3, and repeat lookups are cached.`));
    }
  }

  function renderSummary() {
    const s = board.summary;
    const tags = [...new Set(board.references.flatMap((r) => r.tags))].sort();
    mount(summaryEl, s.count >= 2
      ? h('div', { class: 'card card-pad stack-sm' },
        h('div', { class: 'row' }, h('h2', null, 'Patterns across your references'), h('span', { class: 'spacer' }),
          h('span', { class: 'faint small' }, `${s.count} titles · median ${s.medianLength} characters`)),
        h('p', { class: 'faint small' }, 'Detected from the titles alone. These describe how titles are built, not why a video did well.'),
        h('div', { class: 'row wrap' }, s.patterns.slice(0, 8).map((p) => h('span', { class: 'chip', title: `${p.count} of ${s.count}` }, `${p.label} · ${p.count}/${s.count}`))))
      : null);
    mount(filterEl, tags.length
      ? [h('span', { class: 'faint small' }, 'Filter:'),
        [null, ...tags].map((t) => h('button', { type: 'button', class: `chip-btn${tagFilter === t ? ' on' : ''}`, 'aria-pressed': String(tagFilter === t),
          onclick: () => { tagFilter = t; renderSummary(); renderGrid(); } }, t ?? 'All'))]
      : null);
  }

  function renderGrid() {
    const refs = board.references.filter((r) => !tagFilter || r.tags.includes(tagFilter));
    mount(gridEl, refs.length ? refs.map(card) : h('p', { class: 'muted' }, board.references.length
      ? 'No references with that tag.'
      : 'Nothing saved yet. Paste a video link above, browse a channel, or enter a video by hand.'));
    if (selectedId) gridEl.querySelector(`[data-ref="${selectedId}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function card(ref) {
    const saveNote = debounce(async (value) => {
      try { replace(await api.updateReference(ref.id, { observation: value })); } catch (err) { toast(err.message, { error: true }); }
    }, 600);
    const note = h('textarea', { class: 'input', rows: 2, maxlength: 500, placeholder: 'What to learn from it (your words)', 'aria-label': `Your note on ${ref.title}`,
      oninput: (e) => saveNote(e.target.value) }, ref.observation);
    const tagsIn = h('input', { class: 'input small', value: ref.tags.join(', '), placeholder: 'tags, comma separated', 'aria-label': `Tags for ${ref.title}`,
      onchange: async (e) => {
        try {
          replace(await api.updateReference(ref.id, { tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) }));
          renderSummary();
        } catch (err) { toast(err.message, { error: true }); }
      } });
    const meta = [ref.channelTitle, date(ref.publishedAt)].filter(Boolean).join(' · ');
    const stats = ref.viewCount != null ? `${compactCount(ref.viewCount)} views as of ${date(ref.fetchedAt)}` : null;
    const titleEl = ref.url
      ? h('a', { href: ref.url, target: '_blank', rel: 'noopener noreferrer' }, ref.title)
      : ref.title;
    return h('article', { class: 'card ref-card', 'data-ref': ref.id, 'aria-current': ref.id === selectedId ? 'true' : null,
      onclick: (e) => { if (e.target.closest('a, button, input, textarea')) return; select(ref.id); } },
    thumb(ref),
    h('div', { class: 'ref-body stack-sm' },
      h('h3', { class: 'ref-title' }, titleEl),
      meta ? h('div', { class: 'faint small' }, meta) : null,
      stats ? h('div', { class: 'small muted' }, stats) : null,
      ref.patterns.length ? h('div', { class: 'row wrap', title: 'Detected from the title' },
        h('span', { class: 'faint small' }, 'Detected:'), ref.patterns.map((p) => h('span', { class: 'chip faint-chip' }, PATTERN_LABEL[p]))) : null,
      note, tagsIn,
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn small primary', type: 'button', onclick: () => startBrief(ref) }, 'Start a brief'),
        h('button', { class: 'btn small', type: 'button', onclick: () => useIn(ref) }, 'Use in a brief…'),
        h('span', { class: 'spacer' }),
        ref.source !== 'manual' ? h('button', { class: 'btn small ghost', type: 'button', title: 'Fetch current views and title', onclick: () => refresh(ref) }, 'Refresh') : null,
        h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => remove(ref) }, 'Remove')),
      h('div', { class: 'faint small' }, provenance(ref), ref.projectCount ? ` · in ${ref.projectCount} brief${ref.projectCount > 1 ? 's' : ''}` : '')));
  }

  function replace(updated) {
    board.references = board.references.map((r) => (r.id === updated.id ? { ...r, ...updated } : r));
    if (updated.id === selectedId) renderInspector(updated);
  }

  function select(id) {
    selectedId = id;
    history.replaceState(null, '', `#/research?ref=${id}`);
    for (const el of gridEl.querySelectorAll('[data-ref]')) el.setAttribute('aria-current', el.dataset.ref === id ? 'true' : 'false');
    renderInspector();
  }

  async function renderInspector(prefetched) {
    ctx.showInspector(true);
    if (!selectedId) {
      mount(ctx.inspector, h('div', { class: 'inspector-inner stack' }, h('h3', null, 'Where references are used'),
        h('p', { class: 'muted' }, 'Select a reference to see the briefs it feeds, the options generated with it, and the exports those options ended up in.')));
      return;
    }
    let ref = prefetched;
    try { if (!ref?.usage) ref = await api.reference(selectedId); } catch (err) { toast(err.message, { error: true }); return; }
    const u = ref.usage;
    mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
      h('div', { class: 'stack-sm' }, h('h3', null, ref.title), h('p', { class: 'faint small' }, provenance(ref), ref.videoId ? ` · ${ref.videoId}` : '')),
      h('div', { class: 'stack-sm' }, h('h3', null, 'Briefs'),
        u.projects.length ? h('ul', { class: 'lineage' }, u.projects.map((p) => h('li', null, h('a', { href: `#/p/${p.id}/brief` }, p.title),
          p.note ? h('div', { class: 'faint small' }, `Borrow: ${p.note}`) : null)))
          : h('p', { class: 'muted small' }, 'Not linked to a brief yet.')),
      h('div', { class: 'stack-sm' }, h('h3', null, 'Options generated with it'),
        u.versions.length ? h('ul', { class: 'lineage' }, u.versions.map((v) => h('li', null, h('a', { href: `#/p/${v.projectId}/package` }, v.title),
          h('div', { class: 'faint small' }, `${v.projectTitle} · option ${v.option} (${v.angle}) v${v.version}`))))
          : h('p', { class: 'muted small' }, 'None yet. Generate options for a brief that uses it.')),
      h('div', { class: 'stack-sm' }, h('h3', null, 'Exports'),
        u.exports.length ? h('ul', { class: 'lineage' }, u.exports.map((e) => h('li', null, h('a', { href: `#/p/${e.projectId}/export` }, e.projectTitle),
          h('div', { class: 'faint small' }, `${date(e.createdAt)} · ${e.options.map((o) => `option ${o.option} v${o.version}`).join(', ')}`))))
          : h('p', { class: 'muted small' }, 'Not in an export yet.')),
      h('p', { class: 'faint small' }, 'Generated versions keep a snapshot of the references they used, so this history survives edits and removals.')));
  }

  // ---------- actions ----------
  async function add(body, { quiet = false } = {}) {
    try {
      const ref = await api.addReference(body);
      selectedId = ref.id;
      if (!quiet) toast('Saved to your board');
      await load();
      return ref;
    } catch (err) {
      if (err.status === 409 && err.details?.id) { select(err.details.id); renderGrid(); }
      throw err;
    }
  }

  const urlIn = h('input', { class: 'input', placeholder: status?.samples?.videoUrl || 'https://www.youtube.com/watch?v=…', 'aria-label': 'YouTube video link' });
  const addBtn = h('button', { class: 'btn primary', type: 'button' }, 'Add');
  const addByUrl = async () => {
    const value = urlIn.value.trim();
    if (!parseVideoRef(value)) { addStatus.textContent = 'Paste a YouTube video link (watch, youtu.be or shorts).'; addStatus.className = 'status err'; return; }
    addBtn.disabled = true;
    addStatus.className = 'status';
    addStatus.textContent = 'Looking it up…';
    try {
      await add({ url: value });
      urlIn.value = '';
      addStatus.textContent = '';
    } catch (err) {
      addStatus.textContent = err.message;
      addStatus.className = 'status err';
    } finally {
      addBtn.disabled = false;
    }
  };
  addBtn.addEventListener('click', addByUrl);
  urlIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') addByUrl(); });

  async function addManually() {
    const f = { title: h('input', { class: 'input', maxlength: 200, required: true }), url: h('input', { class: 'input', maxlength: 500, placeholder: 'https://…' }),
      channelTitle: h('input', { class: 'input', maxlength: 120 }), publishedAt: h('input', { class: 'input', type: 'date' }) };
    const values = {};
    for (const [k, el] of Object.entries(f)) el.addEventListener('input', () => { values[k] = el.value.trim(); });
    const ok = await choose({ title: 'Add a video by hand',
      body: h('div', { class: 'stack-sm' },
        h('p', { class: 'muted small' }, 'For videos the API can\'t see, or when you have no key. It will be labelled as entered by hand.'),
        h('label', { class: 'field' }, h('span', null, 'Title'), f.title),
        h('label', { class: 'field' }, h('span', null, 'Link (optional)'), f.url),
        h('label', { class: 'field' }, h('span', null, 'Channel (optional)'), f.channelTitle),
        h('label', { class: 'field' }, h('span', null, 'Published (optional)'), f.publishedAt)),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'add', label: 'Add to board', primary: true }] });
    if (!ok) return;
    try {
      await add({ manual: Object.fromEntries(Object.entries(values).filter(([, v]) => v)) });
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  const channelIn = h('input', { class: 'input', placeholder: status?.samples?.handles?.[0] || '@channel', 'aria-label': 'Channel handle or link' });
  const channelBtn = h('button', { class: 'btn', type: 'button' }, 'Browse');
  const browse = async () => {
    if (!parseChannelRef(channelIn.value)) { mount(channelOut, h('p', { class: 'status err' }, 'Enter a handle like @name, or a channel link.')); return; }
    channelBtn.disabled = true;
    mount(channelOut, h('span', { class: 'spinner' }));
    try {
      const res = await api.channel(channelIn.value.trim());
      mount(channelOut, h('div', { class: 'stack-sm' },
        h('p', { class: 'faint small' }, `${res.channel.title} · latest uploads · ${SOURCE_LABEL[res.source]}${res.cached ? ', cached' : ''} ${timeAgo(res.fetchedAt)}`),
        h('ul', { class: 'channel-results' }, res.videos.map((v) => {
          const btn = h('button', { class: 'btn small', type: 'button', disabled: Boolean(v.savedAs) }, v.savedAs ? 'Saved' : 'Save');
          btn.addEventListener('click', async () => {
            btn.disabled = true;
            try { await add({ url: v.url }, { quiet: true }); btn.textContent = 'Saved'; toast('Saved to your board'); } catch (err) { btn.disabled = false; toast(err.message, { error: true }); }
          });
          return h('li', null, h('div', null, h('div', null, v.title), h('div', { class: 'faint small' },
            [date(v.publishedAt), v.viewCount != null ? `${compactCount(v.viewCount)} views` : null].filter(Boolean).join(' · '))), btn);
        }))));
    } catch (err) {
      mount(channelOut, h('p', { class: 'status err' }, err.message));
    } finally {
      channelBtn.disabled = false;
    }
  };
  channelBtn.addEventListener('click', browse);
  channelIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') browse(); });

  async function startBrief(ref) {
    try {
      const bundle = await api.briefFromReference(ref.id);
      await ctx.refreshProjects();
      ctx.go(`#/p/${bundle.project.id}/brief`);
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function useIn(ref) {
    await ctx.refreshProjects();
    if (!ctx.projects.length) { toast('Create a project first, or use "Start a brief".'); return; }
    let projectId = ctx.projects[0].id;
    let note = ref.observation;
    const select = h('select', { class: 'input', onchange: (e) => { projectId = e.target.value; } },
      ctx.projects.map((p) => h('option', { value: p.id }, p.title)));
    const noteIn = h('input', { class: 'input', value: note, maxlength: 300, placeholder: 'e.g. the question format', oninput: (e) => { note = e.target.value; } });
    const ok = await choose({ title: 'Use in a brief',
      body: h('div', { class: 'stack-sm' },
        h('label', { class: 'field' }, h('span', null, 'Brief'), select),
        h('label', { class: 'field' }, h('span', null, 'What to borrow'), noteIn, h('small', null, 'Passed to generation as structure to learn from. Never wording or facts.'))),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'link', label: 'Link', primary: true }] });
    if (!ok) return;
    try {
      await api.linkReference(projectId, ref.id, note);
      toast('Linked. It will shape the next options you generate.');
      await load();
    } catch (err) { toast(err.message, { error: true }); }
  }

  async function refresh(ref) {
    try { replace(await api.refreshReference(ref.id)); renderGrid(); toast('Updated'); } catch (err) { toast(err.message, { error: true }); }
  }

  async function remove(ref) {
    const ok = await choose({ title: 'Remove this reference?',
      body: h('p', null, ref.projectCount ? `It will be unlinked from ${ref.projectCount} brief${ref.projectCount > 1 ? 's' : ''}. Options already generated keep their record of it.` : 'Your note on it will be deleted.'),
      actions: [{ key: 'cancel', label: 'Keep it' }, { key: 'remove', label: 'Remove', primary: true }] });
    if (!ok) return;
    try {
      await api.deleteReference(ref.id);
      if (selectedId === ref.id) selectedId = null;
      await load();
    } catch (err) { toast(err.message, { error: true }); }
  }

  mount(ctx.main, h('div', { class: 'main-inner stack' },
    h('div', null, h('h1', null, 'Research board'),
      h('p', { class: 'muted' }, 'Save videos worth learning from and note what to borrow. Link them to a brief and they shape the options you generate: structure only, never wording or facts.')),
    statusEl,
    h('div', { class: 'grid-2', style: { alignItems: 'start' } },
      h('section', { class: 'card card-pad stack-sm' },
        h('h2', null, 'Add a video'),
        h('div', { class: 'row' }, urlIn, addBtn),
        addStatus,
        h('button', { class: 'btn ghost small', type: 'button', onclick: addManually, style: { alignSelf: 'flex-start' } }, 'Enter details by hand')),
      h('section', { class: 'card card-pad stack-sm' },
        h('h2', null, 'Browse a channel'),
        h('div', { class: 'row' }, channelIn, channelBtn),
        channelOut)),
    summaryEl, filterEl, gridEl));

  await load();
  urlIn.placeholder = status.samples?.videoUrl || urlIn.placeholder;
  channelIn.placeholder = status.samples?.handles?.[0] || channelIn.placeholder;
}
