// Research board: reference videos worth learning from. Three kinds of information are kept visibly apart:
// what YouTube (or the creator) says about the video, what the creator observed, and patterns the app detected.
import { api } from '../api.js';
import { askVideoType } from '../videoType.js';
import { h, mount, toast, choose, debounce, timeAgo, icon } from '../dom.js';
import { parseVideoRef, parseChannelRef, compactCount } from '/shared/youtube.js';
import { PATTERN_LABEL } from '/shared/patterns.js';
import { formatTimestamp } from '/shared/transcript.js';
import { lessonDialog } from './insights.js';

export const SOURCE_LABEL = { 'youtube-api': 'YouTube Data API', fixture: 'Demo data', manual: 'Entered by hand' };

// A bare day ("2026-03-01", a lesson's date or a hand-entered publish date) is a calendar day, not midnight UTC:
// shown in UTC so it doesn't slip to the day before west of Greenwich. Timestamps show in local time.
const date = (iso) => (iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric',
  ...(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? { timeZone: 'UTC' } : {}) }) : '');
const NOT_LINKED = '__none';

// YouTube's rules let CreateNova keep what the API said about a video for 30 days unless it is refreshed.
const CLEARED_NOTE = {
  expired: 'YouTube details removed: they weren\'t refreshed within 30 days, as YouTube\'s rules require. Refresh to fetch them again.',
  removed: 'This video is no longer public on YouTube, so its details were removed.'
};

function provenance(ref) {
  if (ref.source === 'manual') return 'Entered by hand';
  if (ref.cleared) return `${SOURCE_LABEL[ref.source] || ref.source} · details removed`;
  return `${SOURCE_LABEL[ref.source] || ref.source} · fetched ${timeAgo(ref.fetchedAt)}`;
}

/** One of a few deep navy/teal/indigo washes, picked steadily from a seed, for videos and channels without artwork. */
export function artClass(seed) {
  let x = 0;
  for (const c of String(seed || '')) x = (x * 31 + c.codePointAt(0)) >>> 0;
  return `art-${x % 4}`;
}

/** A 16:9 thumbnail: the real image when there is one, else a placeholder. Decorative: the title sits next to it. */
export function videoThumb({ url, seed, badge, cls = '' }) {
  return h('div', { class: `vthumb ${url ? '' : `placeholder ${artClass(seed)}`} ${cls}`, 'aria-hidden': 'true' },
    url ? h('img', { src: url, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }) : icon('play', 'ico vthumb-ico'),
    badge ? h('span', { class: 'vthumb-badge' }, badge) : null);
}

export async function render(ctx) {
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  let selectedId = params.get('ref');
  let board = { references: [], summary: { count: 0, patterns: [] } };
  let status = null;
  let lessons = [];
  let linked = new Map(); // reference id -> [{ id, title, note }] for references linked to a brief
  let addOpen = null;
  let justAdded = null; // highlighted, not selected: a new reference has no lineage to show yet
  const filter = { q: '', project: '', kind: '' };

  const pillEl = h('span');
  const statusEl = h('div');
  const summaryEl = h('section', { class: 'card card-pad stack-sm', 'aria-labelledby': 'res-patterns' });
  const lessonsEl = h('section', { class: 'card card-pad stack-sm', 'aria-labelledby': 'res-lessons' });
  const filterEl = h('div', { class: 'res-filters' });
  const countEl = h('span', { class: 'faint small' });
  const gridEl = h('div', { class: 'ref-list' });
  const channelOut = h('div', { 'aria-live': 'polite' });
  const addStatus = h('p', { class: 'status', 'aria-live': 'polite' });

  async function load() {
    [board, status, lessons] = await Promise.all([api.references(), api.youtubeStatus(), api.lessons().catch(() => null)]);
    if (selectedId && !board.references.some((r) => r.id === selectedId)) selectedId = null;
    if (addOpen === null) addOpen = !board.references.length;
    await loadLinks();
    renderStatus();
    renderAddPanel();
    renderSummary();
    renderLessons();
    renderFilters();
    renderGrid();
    renderInspector();
  }

  // The briefs each linked reference feeds, for its chip and the project filter.
  async function loadLinks() {
    const refs = board.references.filter((r) => r.projectCount);
    const usage = await Promise.all(refs.map((r) => api.reference(r.id).then((x) => x.usage.projects, () => null)));
    linked = new Map(refs.map((r, i) => [r.id, usage[i]]).filter(([, p]) => p));
  }

  function renderStatus() {
    if (status.demo) {
      mount(pillEl, h('span', { class: 'data-pill', title: 'The channels and videos here are fictional' }, 'Demo data'));
      mount(statusEl, h('div', { class: 'notice' },
        h('strong', null, 'Demo data. '), 'The channels and videos here are fictional, so the board works without a key. Try ',
        status.samples.handles.map((x, i) => [i ? ', ' : '', h('code', null, x)]), '. Add a ', h('code', null, 'YOUTUBE_API_KEY'), ' to look up real videos.'));
    } else {
      const q = status.quota;
      mount(pillEl, h('span', { class: 'data-pill' }, 'YouTube Data API'));
      mount(statusEl, h('div', { class: `notice${q.remaining < q.limit * 0.1 ? ' warn' : ''}` },
        h('strong', null, 'YouTube Data API. '), `${q.used} of ${q.limit} units used today (resets at midnight Pacific). A video lookup costs 1, a channel's uploads 3, and repeat lookups are cached.`));
    }
  }

  // ---------- right column ----------
  function renderSummary() {
    const s = board.summary;
    mount(summaryEl,
      h('h2', { id: 'res-patterns' }, 'Patterns across your references'),
      s.count >= 2
        ? [h('p', { class: 'faint small' }, `${s.count} titles · median ${s.medianLength} characters. Detected from the titles alone: how titles are built, not why a video did well.`),
          s.patterns.length
            ? h('ul', { class: 'pattern-list' }, s.patterns.slice(0, 8).map((p) => h('li', null,
              h('span', null, p.label),
              h('span', { class: 'pattern-bar', 'aria-hidden': 'true' }, h('span', { style: { width: `${Math.round((p.count / s.count) * 100)}%` } })),
              h('span', { class: 'muted small' }, `${p.count}/${s.count}`))))
            : h('p', { class: 'muted small' }, 'No shared pattern yet.')]
        : h('p', { class: 'muted small' }, 'Save two or more references and the title patterns they share show up here.'));
  }

  function renderLessons() {
    const list = (lessons || []).slice(0, 4);
    mount(lessonsEl,
      h('div', { class: 'row' }, h('h2', { id: 'res-lessons' }, 'Lessons to reuse'), h('span', { class: 'spacer' }),
        h('a', { class: 'small view-link', href: '#/insights' }, 'View lessons', icon('chevron'))),
      lessons === null ? h('p', { class: 'status err' }, 'The lessons log could not be loaded.')
        : list.length
          ? h('ul', { class: 'res-lessons' }, list.map((l) => h('li', null,
            h('span', { class: 'lesson-tick', 'aria-hidden': 'true' }, icon('check')),
            h('div', null, h('div', { class: 'lesson-text' }, l.text),
              h('div', { class: 'muted small' }, [`Observed ${date(l.observedOn)}`, l.source?.projectTitle ? `from ${l.source.projectTitle}` : null,
                l.projectCount ? `in ${l.projectCount} brief${l.projectCount > 1 ? 's' : ''}` : null].filter(Boolean).join(' · '))))))
          : h('p', { class: 'muted small' }, 'No lessons yet. Record what a test taught you and link it to the next brief.'),
      h('button', { class: 'btn add-lesson', type: 'button', onclick: addLesson }, icon('plus'), 'Add lesson'));
  }

  async function addLesson() {
    const fields = await lessonDialog();
    if (!fields) return;
    try {
      lessons = [await api.addLesson(fields), ...(lessons || [])].sort((a, b) => b.observedOn.localeCompare(a.observedOn));
      renderLessons();
      toast('Lesson saved');
    } catch (err) { toast(err.message, { error: true }); }
  }

  // ---------- filters + references ----------
  const searchIn = h('input', { class: 'input', type: 'search', placeholder: 'Search references and notes…', 'aria-label': 'Search references and notes',
    oninput: (e) => { filter.q = e.target.value.trim().toLowerCase(); renderGrid(); } });

  function renderFilters() {
    const refs = board.references;
    const tags = [...new Set(refs.flatMap((r) => r.tags))].sort();
    const projects = new Map();
    for (const ps of linked.values()) for (const p of ps) projects.set(p.id, p.title);
    if (filter.project && filter.project !== NOT_LINKED && !projects.has(filter.project)) filter.project = '';
    if (filter.kind.startsWith('tag:') && !tags.includes(filter.kind.slice(4))) filter.kind = '';
    const opt = (value, label, current) => h('option', { value, selected: value === current }, label);
    const projectSel = h('select', { class: 'input', 'aria-label': 'Filter by brief', onchange: (e) => { filter.project = e.target.value; renderGrid(); } },
      opt('', 'All projects', filter.project),
      [...projects].sort((a, b) => a[1].localeCompare(b[1])).map(([id, title]) => opt(id, title, filter.project)),
      opt(NOT_LINKED, 'Not in a brief yet', filter.project));
    const sources = [...new Set(refs.map((r) => (r.source === 'manual' ? 'manual' : 'youtube')))];
    const kindSel = h('select', { class: 'input', 'aria-label': 'Filter by tag or source', onchange: (e) => { filter.kind = e.target.value; renderGrid(); } },
      opt('', 'All types', filter.kind),
      sources.length > 1 ? h('optgroup', { label: 'Source' }, opt('src:youtube', 'Looked up on YouTube', filter.kind), opt('src:manual', 'Entered by hand', filter.kind)) : null,
      tags.length ? h('optgroup', { label: 'Tag' }, tags.map((t) => opt(`tag:${t}`, t, filter.kind))) : null);
    mount(filterEl, refs.length
      ? [h('label', { class: 'res-search' }, icon('search'), searchIn), projectSel, kindSel]
      : null);
  }

  function matches(r) {
    const projects = linked.get(r.id) || [];
    if (filter.project === NOT_LINKED ? r.projectCount : filter.project && !projects.some((p) => p.id === filter.project)) return false;
    if (filter.kind.startsWith('tag:') && !r.tags.includes(filter.kind.slice(4))) return false;
    if (filter.kind === 'src:manual' && r.source !== 'manual') return false;
    if (filter.kind === 'src:youtube' && r.source === 'manual') return false;
    if (!filter.q) return true;
    const text = [r.title, r.channelTitle, r.observation, ...r.tags, ...projects.flatMap((p) => [p.title, p.note])].filter(Boolean).join(' ').toLowerCase();
    return text.includes(filter.q);
  }

  function renderGrid() {
    const refs = board.references.filter(matches);
    const total = board.references.length;
    countEl.textContent = total ? (refs.length === total ? `${total}` : `${refs.length} of ${total}`) : '';
    mount(gridEl, refs.length ? refs.map(card) : h('p', { class: 'muted ref-empty' }, total
      ? 'No reference matches those filters.'
      : 'Nothing saved yet. Use "Add reference" to paste a video link, browse a channel, or enter a video by hand.'));
    const focus = justAdded || selectedId;
    if (focus) gridEl.querySelector(`[data-ref="${focus}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  function card(ref) {
    const saveNote = debounce(async (value) => {
      try { replace(await api.updateReference(ref.id, { observation: value })); } catch (err) { toast(err.message, { error: true }); }
    }, 600);
    const note = h('textarea', { class: 'input borrow-note', rows: 2, maxlength: 500, placeholder: 'What to learn from it (your words)', 'aria-label': `What to borrow from ${ref.title} (your note)`,
      oninput: (e) => saveNote(e.target.value) }, ref.observation);
    const tagsIn = h('input', { class: 'input small', value: ref.tags.join(', '), placeholder: 'tags, comma separated', 'aria-label': `Tags for ${ref.title}`,
      onchange: async (e) => {
        try {
          replace(await api.updateReference(ref.id, { tags: e.target.value.split(',').map((t) => t.trim()).filter(Boolean) }));
          renderSummary();
          renderFilters();
        } catch (err) { toast(err.message, { error: true }); }
      } });
    const duration = ref.durationSeconds != null ? formatTimestamp(ref.durationSeconds) : null;
    const meta = [ref.channelTitle, duration, date(ref.publishedAt), ref.source === 'manual' ? 'Entered by hand' : 'YouTube'].filter(Boolean).join(' · ');
    const stats = ref.viewCount != null ? `${compactCount(ref.viewCount)} views as of ${date(ref.fetchedAt)}` : null;
    const projects = linked.get(ref.id);
    const titleEl = ref.url
      ? h('a', { href: ref.url, target: '_blank', rel: 'noopener noreferrer' }, ref.title)
      : ref.title;
    return h('article', { class: `card ref-card${ref.id === justAdded ? ' just-added' : ''}`, 'data-ref': ref.id, 'aria-current': ref.id === selectedId ? 'true' : null,
      onclick: (e) => { if (e.target.closest('a, button, input, textarea, select, label')) return; select(ref.id); } },
    videoThumb({ url: ref.thumbnailUrl, seed: ref.videoId || ref.id, badge: duration, cls: 'ref-thumb' }),
    h('div', { class: 'ref-body stack-sm' },
      h('h3', { class: 'ref-title' }, titleEl),
      ref.cleared
        ? h('p', { class: 'ref-cleared small' }, icon(ref.cleared === 'removed' ? 'alert' : 'calendar'), h('span', null, CLEARED_NOTE[ref.cleared]))
        : h('div', { class: 'muted small' }, meta, stats ? ` · ${stats}` : ''),
      projects?.length || ref.projectCount
        ? h('div', { class: 'row wrap' }, projects?.length
          ? projects.map((p) => h('a', { class: 'chip project-chip', href: `#/p/${p.id}/brief` }, icon('folder'), p.title))
          : h('span', { class: 'chip project-chip' }, icon('folder'), `In ${ref.projectCount} brief${ref.projectCount > 1 ? 's' : ''}`))
        : null,
      h('label', { class: 'borrow' }, h('span', { class: 'borrow-label' }, 'What to borrow:'), note),
      h('div', { class: 'ref-extras' },
        tagsIn,
        ref.patterns.length ? h('div', { class: 'row wrap', title: 'Detected from the title' },
          h('span', { class: 'muted small' }, 'Detected:'), ref.patterns.map((p) => h('span', { class: 'chip faint-chip' }, PATTERN_LABEL[p]))) : null),
      h('div', { class: 'row wrap ref-actions' },
        h('button', { class: 'btn small primary', type: 'button', onclick: () => startBrief(ref) }, 'Start a brief'),
        h('button', { class: 'btn small', type: 'button', onclick: () => useIn(ref) }, 'Use in a brief…'),
        h('span', { class: 'spacer' }),
        ref.source !== 'manual' ? h('button', { class: 'btn small ghost', type: 'button', title: 'Fetch current views and title', onclick: () => refresh(ref) }, 'Refresh') : null,
        h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => remove(ref) }, 'Remove')),
      h('div', { class: 'faint small' }, provenance(ref), ' · ',
        h('button', { class: 'linklike', type: 'button', onclick: () => select(ref.id) }, 'Where it\'s used'))));
  }

  function replace(updated) {
    board.references = board.references.map((r) => (r.id === updated.id ? { ...r, ...updated } : r));
    if (updated.id === selectedId) renderInspector(updated);
  }

  function markCurrent() {
    for (const el of gridEl.querySelectorAll('[data-ref]')) el.setAttribute('aria-current', el.dataset.ref === selectedId ? 'true' : 'false');
  }

  function select(id) {
    selectedId = id;
    history.replaceState(null, '', id ? `#/research?ref=${id}` : '#/research');
    markCurrent();
    renderInspector();
  }

  // Lineage of the selected reference. With nothing selected the inspector stays closed, so the board gets the width.
  async function renderInspector(prefetched) {
    if (!selectedId) { ctx.showInspector(false); mount(ctx.inspector); return; }
    ctx.showInspector(true);
    let ref = prefetched;
    try { if (!ref?.usage) ref = await api.reference(selectedId); } catch (err) { toast(err.message, { error: true }); return; }
    const u = ref.usage;
    mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
      h('div', { class: 'stack-sm' }, h('h3', null, 'Where references are used'), h('p', { class: 'ref-inspect-title' }, ref.title),
        h('p', { class: 'faint small' }, provenance(ref), ref.videoId ? ` · ${ref.videoId}` : '')),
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
      h('p', { class: 'faint small' }, 'Generated versions keep a snapshot of the references they used, so this history survives edits and removals.'),
      h('button', { class: 'btn small ghost', type: 'button', style: { alignSelf: 'flex-start' }, onclick: () => select(null) }, 'Close')));
  }

  // ---------- actions ----------
  async function add(body, { quiet = false } = {}) {
    try {
      const ref = await api.addReference(body);
      justAdded = ref.id;
      if (!quiet) toast('Saved to your board');
      await load();
      return ref;
    } catch (err) {
      if (err.status === 409 && err.details?.id) { select(err.details.id); renderGrid(); }
      throw err;
    }
  }

  const urlIn = h('input', { class: 'input', placeholder: 'https://www.youtube.com/watch?v=…', 'aria-label': 'YouTube video link' });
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
      closeAddPanel();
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
      closeAddPanel();
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  const channelIn = h('input', { class: 'input', placeholder: '@channel', 'aria-label': 'Channel handle or link' });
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
          return h('li', null, h('div', null, h('div', null, v.title), h('div', { class: 'muted small' },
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

  // "Add reference" opens the panel with the three ways in. While it is open, the panel's own "Add" is the primary action.
  const addPanel = h('section', { class: 'card card-pad add-panel', id: 'res-add', 'aria-label': 'Add a reference' },
    h('div', { class: 'add-grid' },
      h('div', { class: 'stack-sm' },
        h('h2', null, 'Add a video'),
        h('div', { class: 'row' }, urlIn, addBtn),
        addStatus,
        h('button', { class: 'btn ghost small', type: 'button', onclick: addManually, style: { alignSelf: 'flex-start' } }, icon('edit'), 'Enter details by hand')),
      h('div', { class: 'stack-sm' },
        h('h2', null, 'Browse a channel'),
        h('div', { class: 'row' }, channelIn, channelBtn),
        channelOut)),
    h('p', { class: 'faint small' }, 'Linked to a brief, a reference shapes the options you generate: structure only, never wording or facts.'),
    statusEl);
  const addToggle = h('button', { type: 'button', 'aria-controls': 'res-add', onclick: () => {
    addOpen = !addOpen;
    renderAddPanel();
    if (addOpen) { addPanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); urlIn.focus({ preventScroll: true }); }
  } }, icon('plus'), 'Add reference');

  function renderAddPanel() {
    addPanel.hidden = !addOpen;
    addToggle.className = `btn${addOpen ? ' on' : ' primary'}`;
    addToggle.setAttribute('aria-expanded', String(addOpen));
  }
  // A single video added by link or by hand closes the panel, so the new card is in view. Saving from a channel keeps it open.
  function closeAddPanel() {
    addOpen = false;
    renderAddPanel();
    gridEl.querySelector(`[data-ref="${justAdded}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  async function startBrief(ref) {
    const format = await askVideoType(ctx.projects);
    if (!format) return;
    try {
      const bundle = await api.briefFromReference(ref.id, format);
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
    try {
      const updated = await api.refreshReference(ref.id);
      replace(updated);
      renderGrid();
      toast(updated.cleared === 'removed' ? 'YouTube no longer has this video, so its details were removed. Your note stays.' : 'Updated');
    } catch (err) { toast(err.message, { error: true }); }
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

  mount(ctx.main, h('div', { class: 'main-inner stack research' },
    h('header', { class: 'page-head' },
      h('div', null, h('h1', null, 'Research board'),
        h('p', { class: 'muted' }, 'Collect references, note what to borrow, and turn research into better videos.')),
      h('div', { class: 'page-actions' }, addToggle, pillEl)),
    addPanel,
    filterEl,
    h('div', { class: 'res-cols' },
      h('section', { class: 'stack-sm res-main', 'aria-labelledby': 'res-refs' },
        h('div', { class: 'row' }, h('h2', { id: 'res-refs' }, 'References'), countEl),
        gridEl),
      h('div', { class: 'stack res-side' }, lessonsEl, summaryEl))));

  await load();
  urlIn.placeholder = status.samples?.videoUrl || urlIn.placeholder;
  channelIn.placeholder = status.samples?.handles?.[0] || channelIn.placeholder;
}
