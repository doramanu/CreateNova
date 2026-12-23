import { api } from '../api.js';
import { h, mount, toast, debounce, choose } from '../dom.js';
import { parseTranscript, formatTimestamp, transcriptDuration, MAX_TRANSCRIPT_CHARS } from '/shared/transcript.js';

const MAX_FILE_BYTES = 1024 * 1024;

export async function render(ctx) {
  const { project } = ctx.bundle;
  const fields = {};
  const status = h('p', { class: 'status', 'aria-live': 'polite' });
  const transcriptInfo = h('small');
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
    pending[key] = e.target.value;
    status.dataset.unsaved = 'true';
    setStatus('Unsaved changes');
    if (key === 'transcript') updateTranscriptInfo();
    save();
  };

  function updateTranscriptInfo() {
    const value = fields.transcript.value;
    const segments = parseTranscript(value);
    const duration = transcriptDuration(segments);
    fields.transcript.setAttribute('aria-invalid', value.length > MAX_TRANSCRIPT_CHARS ? 'true' : 'false');
    transcriptInfo.textContent = value.trim()
      ? `${segments.length} segments · ${value.length.toLocaleString()} / ${MAX_TRANSCRIPT_CHARS.toLocaleString()} characters`
        + (duration != null ? ` · timestamps up to ${formatTimestamp(duration)}` : ' · no timestamps found (evidence will still link to passages)')
      : 'Paste plain text, timestamped lines like "[01:23] …", or an .srt / .vtt caption file.';
    renderInspector(segments);
  }

  function renderInspector(segments) {
    ctx.showInspector(true);
    mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
      h('h3', null, 'How CreateNova reads it'),
      h('p', { class: 'muted small' }, 'Every check and evidence link points at one of these passages. If they look wrong, fix the transcript here.'),
      segments.length
        ? h('div', { class: 'stack-sm' }, segments.slice(0, 80).map((s) => h('div', { class: 'segment' },
          h('span', { class: 'ts' }, s.start != null ? formatTimestamp(s.start) : s.id), s.text)),
        segments.length > 80 ? h('p', { class: 'faint small' }, `…and ${segments.length - 80} more`) : null)
        : h('p', { class: 'notice' }, 'No transcript yet. YouTube Studio can download captions for an uploaded video (Subtitles → ⋮ → Download), or paste your script.')));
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

  const field = (key, label, hint, input) => {
    fields[key] = input;
    input.id = `f-${key}`;
    input.addEventListener('input', onInput(key));
    return h('label', { class: 'field', for: input.id }, h('span', null, label), input, hint ? h('small', null, hint) : null);
  };

  const fileInput = h('input', { type: 'file', accept: '.txt,.srt,.vtt,text/plain', class: 'sr-only', id: 'transcript-file', onchange: loadFile });

  const remove = async () => {
    const ok = await choose({ title: 'Delete this project?', body: h('p', null, 'The brief, all options, their versions and exports will be deleted. This cannot be undone.'),
      actions: [{ key: 'cancel', label: 'Keep it' }, { key: 'delete', label: 'Delete project', primary: true }] });
    if (!ok) return;
    save.cancel();
    pending = {};
    await api.deleteProject(project.id);
    await ctx.refreshProjects();
    ctx.go('#/');
  };

  mount(ctx.main, h('div', { class: 'main-inner' },
    ctx.projectHeader('brief'),
    h('div', { class: 'grid-2' },
      h('div', { class: 'stack' },
        field('title', 'Working title', 'Only for you; the options are generated separately.', h('input', { class: 'input', value: project.title, maxlength: 120, required: true })),
        field('topic', 'Topic', 'A short noun phrase, e.g. "home recording audio". Used to frame the options.', h('input', { class: 'input', value: project.topic, maxlength: 120 }))),
      h('div', { class: 'stack' },
        field('audience', 'Who is it for?', 'The one viewer you most want to click.', h('textarea', { class: 'input', rows: 2, maxlength: 400 }, project.audience)),
        field('goal', 'What does the video deliver?', 'The promise the packaging has to keep.', h('textarea', { class: 'input', rows: 2, maxlength: 600 }, project.goal)))),
    h('div', { class: 'stack', style: { marginTop: '18px' } },
      h('div', { class: 'row' },
        h('label', { class: 'field', for: 'f-transcript', style: { fontWeight: 600 } }, 'Transcript'),
        h('span', { class: 'spacer' }),
        h('label', { class: 'btn small', for: 'transcript-file' }, 'Load .txt / .srt / .vtt'), fileInput),
      (() => {
        const ta = h('textarea', { class: 'input transcript', spellcheck: 'false', placeholder: '[00:00] Today I\'m comparing three budget microphones…' }, project.transcript);
        fields.transcript = ta;
        ta.id = 'f-transcript';
        ta.addEventListener('input', onInput('transcript'));
        return ta;
      })(),
      transcriptInfo,
      h('div', { class: 'row' },
        status,
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn ghost danger small', type: 'button', onclick: remove }, 'Delete project'),
        h('button', { class: 'btn primary', type: 'button', onclick: async () => { await save.flush(); ctx.go(`#/p/${project.id}/package`); } }, 'Continue to package →')))));

  updateTranscriptInfo();
  return () => save.flush();
}
