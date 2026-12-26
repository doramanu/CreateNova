import { api } from '../api.js';
import { h, mount, toast, debounce, choose, icon, timeAgo } from '../dom.js';
import { parseTranscript, formatTimestamp, transcriptDuration, MAX_TRANSCRIPT_CHARS } from '/shared/transcript.js';
import { compactCount } from '/shared/youtube.js';
import { SOURCE_LABEL } from './research.js';
import { favoursLabel } from '/shared/insights.js';

const MAX_LINKED = 8;
const MAX_LESSONS = 5;

const MAX_FILE_BYTES = 1024 * 1024;

export async function render(ctx) {
  const { project } = ctx.bundle;
  const fields = {};
  const status = h('p', { class: 'status', 'aria-live': 'polite' });
  const transcriptCounts = h('span', { class: 'brief-counts' });
  const transcriptInfo = h('small', { class: 'brief-parse' });
  const readsCount = h('span', { class: 'faint' });
  const readsList = h('div', { class: 'brief-reads-list stack-sm' });
  let pending = {};
  let saving = Promise.resolve();

  const setStatus = (text, error = false) => {
    status.textContent = text;
    status.className = `status${error ? ' err' : ''}`;
  };

  const save = debounce(() => {
    const patch = pending;
    pending = {};
    if (!Object.keys(patch).length) return saving;
    status.dataset.unsaved = 'false';
    setStatus('Saving…');
    saving = saving.then(async () => {
      try {
        ctx.bundle = await api.updateProject(project.id, patch);
        setStatus(`Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
        ctx.markSaved();
        if ('title' in patch) ctx.refreshProjects();
      } catch (err) {
        pending = { ...patch, ...pending };
        status.dataset.unsaved = 'true';
        setStatus(`Not saved: ${err.message}`, true);
        if (err.status === 413 && fields.transcript) fields.transcript.setAttribute('aria-invalid', 'true');
      }
    });
    return saving;
  }, 700);

  const onInput = (key) => (e) => {
    pending[key] = key === 'plannedFor' ? e.target.value || null : e.target.value;
    status.dataset.unsaved = 'true';
    setStatus('Unsaved changes');
    if (key === 'transcript') updateTranscriptInfo();
    save();
  };

  function updateTranscriptInfo() {
    const value = fields.transcript.value;
    const segments = parseTranscript(value);
    const duration = transcriptDuration(segments);
    const over = value.length > MAX_TRANSCRIPT_CHARS;
    fields.transcript.setAttribute('aria-invalid', over ? 'true' : 'false');
    transcriptCounts.textContent = `${segments.length} segment${segments.length === 1 ? '' : 's'} · ${value.length.toLocaleString()} / ${MAX_TRANSCRIPT_CHARS.toLocaleString()} characters`;
    transcriptCounts.classList.toggle('over', over);
    transcriptInfo.textContent = value.trim()
      ? (duration != null ? `Timestamps up to ${formatTimestamp(duration)}.` : 'No timestamps found (evidence will still link to passages).')
      : 'Paste plain text, timestamped lines like "[01:23] …", or an .srt / .vtt caption file.';
    renderReads(segments);
  }

  // How CreateNova splits the transcript into passages (was the side panel; now folds out under the transcript).
  function renderReads(segments) {
    readsCount.textContent = segments.length ? ` (${segments.length} passage${segments.length === 1 ? '' : 's'})` : '';
    mount(readsList,
      h('p', { class: 'muted small' }, 'Every check and evidence link points at one of these passages. If they look wrong, fix the transcript here.'),
      segments.length
        ? [segments.slice(0, 80).map((s) => h('div', { class: 'segment' },
          h('span', { class: 'ts' }, s.start != null ? formatTimestamp(s.start) : s.id), s.text)),
        segments.length > 80 ? h('p', { class: 'faint small' }, `…and ${segments.length - 80} more`) : null]
        : h('p', { class: 'notice' }, 'No transcript yet. YouTube Studio can download captions for an uploaded video (Subtitles → ⋮ → Download), or paste your script.'));
  }

  const loadFile = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { toast('That file is larger than 1 MB. Is it a caption file?', { error: true }); return; }
    if (fields.transcript.value.trim()) {
      const ok = await choose({ title: 'Replace the transcript?', body: h('p', null, `The current transcript will be replaced with ${file.name}.`),
        actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'replace', label: 'Replace', primary: true }] });
      if (!ok) return;
    }
    fields.transcript.value = await file.text();
    onInput('transcript')({ target: fields.transcript });
  };

  // One form row: the label on the left, the input and its hint on the right.
  const field = (key, label, hint, input) => {
    fields[key] = input;
    input.id = `f-${key}`;
    input.addEventListener('input', onInput(key));
    if (hint) input.setAttribute('aria-describedby', `f-${key}-hint`);
    return h('div', { class: 'brief-row' },
      h('label', { for: input.id }, label),
      h('div', { class: 'brief-input' }, input, hint ? h('small', { id: `f-${key}-hint` }, hint) : null));
  };

  const fileInput = h('input', { type: 'file', accept: '.txt,.srt,.vtt,text/plain', class: 'sr-only', id: 'transcript-file', onchange: loadFile });

  const remove = async () => {
    const ok = await choose({ title: 'Delete this project?', body: h('p', null, 'The brief, all options, their versions and exports will be deleted. This cannot be undone.'),
      actions: [{ key: 'cancel', label: 'Keep it' }, { key: 'delete', label: 'Delete project', primary: true }] });
    if (!ok) return;
    save.cancel();
    const kept = pending;
    pending = {};
    try {
      await api.deleteProject(project.id);
    } catch (err) {
      pending = { ...kept, ...pending }; // not deleted: the edits still need saving
      if (Object.keys(pending).length) save();
      toast(`Not deleted: ${err.message}`, { error: true });
      return;
    }
    status.dataset.unsaved = 'false'; // the project is gone; nothing left to save
    await ctx.refreshProjects();
    ctx.go('#/');
  };

  // ---------- references ----------
  const refsEl = h('section', { class: 'card card-pad brief-side brief-refs', 'aria-labelledby': 'refs-h' });

  // The saved thumbnail when the research board has one; otherwise a deep-navy tile with the channel's initial.
  const refThumb = (r) => {
    const badge = r.durationSeconds != null ? h('span', { class: 'bref-duration' }, formatTimestamp(r.durationSeconds)) : null;
    if (r.thumbnailUrl) return h('div', { class: 'bref-thumb' }, h('img', { src: r.thumbnailUrl, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' }), badge);
    return h('div', { class: 'bref-thumb placeholder', 'aria-hidden': 'true' }, h('span', null, (r.channelTitle || r.title || '?').trim()[0]?.toUpperCase()), badge);
  };

  function renderRefs() {
    const refs = ctx.bundle.references || [];
    mount(refsEl,
      h('div', { class: 'brief-side-head' }, h('h2', { id: 'refs-h' }, 'Reference videos', h('span', { class: 'brief-count' }, ` (${refs.length} of ${MAX_LINKED})`)),
        h('button', { class: 'btn small', type: 'button', disabled: refs.length >= MAX_LINKED, onclick: addRefs }, icon('plus'), 'Add from research board')),
      h('p', { class: 'faint small' }, 'Optional. Videos to learn from: generation borrows their structure, never their wording or facts, and a title that copies one gets flagged.'),
      refs.length
        ? h('ul', { class: 'ref-links' }, refs.map((r) => h('li', null,
          h('div', { class: 'bref-top' },
            refThumb(r),
            h('div', { class: 'bref-body' },
              h('a', { class: 'bref-title', href: `#/research?ref=${r.id}` }, r.title),
              h('div', { class: 'faint small' }, r.channelTitle || SOURCE_LABEL[r.source] || ''),
              h('div', { class: 'faint small' }, [r.viewCount != null && `${compactCount(r.viewCount)} views`, r.publishedAt && timeAgo(r.publishedAt), r.channelTitle && SOURCE_LABEL[r.source]].filter(Boolean).join(' · ')))),
          h('div', { class: 'bref-borrow' },
            h('span', { class: 'bref-borrow-label', 'aria-hidden': 'true' }, 'What to borrow'),
            h('div', { class: 'bref-borrow-row' },
              h('input', { class: 'input small', value: r.note, maxlength: 300, placeholder: 'e.g. the before/after comparison', 'aria-label': `What to borrow from ${r.title}`,
                onchange: async (e) => {
                  try { ctx.bundle.references = await api.linkReference(project.id, r.id, e.target.value); } catch (err) { toast(err.message, { error: true }); }
                } }),
              h('button', { class: 'btn small ghost', type: 'button', 'aria-label': `Unlink ${r.title}`, onclick: async () => {
                try {
                  await api.unlinkReference(project.id, r.id);
                  ctx.bundle.references = ctx.bundle.references.filter((x) => x.id !== r.id);
                  renderRefs();
                } catch (err) { toast(err.message, { error: true }); }
              } }, 'Unlink'))))))
        : h('p', { class: 'brief-empty muted small' }, 'None linked.'));
  }

  async function addRefs() {
    let board;
    try { board = await api.references(); } catch (err) { toast(err.message, { error: true }); return; }
    const linked = new Set((ctx.bundle.references || []).map((r) => r.id));
    const options = board.references.filter((r) => !linked.has(r.id));
    if (!options.length) {
      toast(board.references.length ? 'Every reference on your board is already linked.' : 'Your research board is empty. Save some videos there first.');
      return;
    }
    const picked = new Set();
    const ok = await choose({ title: 'Add references',
      body: h('div', { class: 'stack-sm pick-list' }, options.map((r) => h('label', { class: 'row' },
        h('input', { type: 'checkbox', onchange: (e) => { if (e.target.checked) picked.add(r.id); else picked.delete(r.id); } }),
        h('span', null, r.title, h('span', { class: 'faint small' }, r.channelTitle ? ` · ${r.channelTitle}` : ''))))),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'add', label: 'Link selected', primary: true }] });
    if (!ok || !picked.size) return;
    try {
      for (const id of picked) ctx.bundle.references = await api.linkReference(project.id, id, board.references.find((r) => r.id === id).observation.slice(0, 300));
    } catch (err) { toast(err.message, { error: true }); }
    renderRefs();
  }

  // ---------- lessons ----------
  const lessonsEl = h('section', { class: 'card card-pad brief-side brief-lessons', 'aria-labelledby': 'lessons-h' });

  function renderLessons() {
    const list = ctx.bundle.lessons || [];
    mount(lessonsEl,
      h('div', { class: 'brief-side-head' }, h('h2', { id: 'lessons-h' }, 'Lessons applied', h('span', { class: 'brief-count' }, ` (${list.length} of ${MAX_LESSONS})`)),
        h('button', { class: 'btn small', type: 'button', disabled: list.length >= MAX_LESSONS, onclick: addLessons }, icon('plus'), 'Add from lessons log')),
      h('p', { class: 'faint small' }, 'Optional. What your past tests taught you. Generation leans on these for framing, and the options they shape cite them.'),
      list.length
        ? h('ul', { class: 'ref-links' }, list.map((l) => h('li', { class: 'lesson-link' },
          h('span', { class: 'lesson-tick' }, icon('check')),
          h('div', { class: 'grow' }, h('a', { href: `#/insights?lesson=${l.id}` }, l.text),
            h('div', { class: 'faint small' }, [l.observedOn, favoursLabel(l.favours) && `favours ${favoursLabel(l.favours)}`].filter(Boolean).join(' · '))),
          h('button', { class: 'btn small ghost', type: 'button', 'aria-label': `Unlink lesson: ${l.text}`, onclick: async () => {
            try {
              await api.unlinkLesson(project.id, l.id);
              ctx.bundle.lessons = ctx.bundle.lessons.filter((x) => x.id !== l.id);
              renderLessons();
            } catch (err) { toast(err.message, { error: true }); }
          } }, 'Unlink'))))
        : h('p', { class: 'brief-empty muted small' }, 'None linked.'));
  }

  async function addLessons() {
    let all;
    try { all = await api.lessons(); } catch (err) { toast(err.message, { error: true }); return; }
    const linked = new Set((ctx.bundle.lessons || []).map((l) => l.id));
    const options = all.filter((l) => !linked.has(l.id));
    if (!options.length) { toast(all.length ? 'Every lesson is already linked.' : 'Your lessons log is empty. Add lessons under Insights, or from a finished test.'); return; }
    const picked = new Set();
    const ok = await choose({ title: 'Add lessons',
      body: h('div', { class: 'stack-sm pick-list' }, options.map((l) => h('label', { class: 'row' },
        h('input', { type: 'checkbox', onchange: (e) => { if (e.target.checked) picked.add(l.id); else picked.delete(l.id); } }),
        h('span', null, l.text, h('span', { class: 'faint small' }, ` · ${l.observedOn}`))))),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'add', label: 'Link selected', primary: true }] });
    if (!ok || !picked.size) return;
    try {
      for (const id of picked) ctx.bundle.lessons = await api.linkLesson(project.id, id);
    } catch (err) { toast(err.message, { error: true }); }
    renderLessons();
  }

  const transcriptArea = h('textarea', { class: 'input transcript', id: 'f-transcript', spellcheck: 'false', 'aria-describedby': 'f-transcript-info',
    placeholder: '[00:00] Today I\'m comparing three budget microphones…' }, project.transcript);
  fields.transcript = transcriptArea;
  transcriptArea.addEventListener('input', onInput('transcript'));
  transcriptInfo.id = 'f-transcript-info';

  mount(ctx.main, h('div', { class: 'main-inner brief' },
    ctx.projectHeader('brief'),
    h('div', { class: 'brief-layout' },
      h('section', { class: 'card brief-main', 'aria-label': 'Brief' },
        h('div', { class: 'brief-form' },
          field('title', 'Working title', 'Only for you; the options are generated separately.', h('input', { class: 'input', value: project.title, maxlength: 120, required: true })),
          field('topic', 'Topic', 'A short noun phrase, e.g. "home recording audio". Used to frame the options.', h('input', { class: 'input', value: project.topic, maxlength: 120 })),
          field('audience', 'Target viewer', 'The one viewer you most want to click.', h('textarea', { class: 'input', rows: 2, maxlength: 400 }, project.audience)),
          field('goal', 'The promise this video makes', 'What the video delivers: the promise the packaging has to keep.', h('textarea', { class: 'input', rows: 3, maxlength: 600 }, project.goal)),
          field('format', 'Video type', 'When much is shown and not said, the check asks or stays quiet instead of blocking.', h('select', { class: 'input' },
            h('option', { value: 'lesson', selected: project.format !== 'vlog' }, 'Lesson or review: it says what it delivers'),
            h('option', { value: 'vlog', selected: project.format === 'vlog' }, 'Vlog, gaming, comedy or Shorts: much is shown, not said'))),
          field('plannedFor', 'Planned publish date', 'Optional. Puts the project on the calendar.', h('input', { class: 'input', type: 'date', value: project.plannedFor || '' }))),
        h('div', { class: 'brief-transcript' },
          h('div', { class: 'brief-transcript-head' },
            h('h2', null, h('label', { for: 'f-transcript' }, 'Transcript')),
            transcriptCounts,
            h('label', { class: 'btn small', for: 'transcript-file' }, icon('upload'), 'Load .txt / .srt / .vtt'), fileInput),
          transcriptArea,
          transcriptInfo,
          h('details', { class: 'brief-reads' },
            h('summary', null, 'How CreateNova reads it', readsCount),
            readsList)),
        h('div', { class: 'brief-foot' },
          status,
          h('span', { class: 'spacer' }),
          h('button', { class: 'btn ghost danger small', type: 'button', onclick: remove }, 'Delete project'),
          h('button', { class: 'btn primary', type: 'button', onclick: async () => { await save.flush(); ctx.go(`#/p/${project.id}/package`); } }, 'Continue to package →'))),
      h('div', { class: 'brief-aside' }, refsEl, lessonsEl))));

  renderRefs();
  renderLessons();
  updateTranscriptInfo();
  return () => save.flush();
}
