// Upload kit: what goes into YouTube's upload form besides the title and thumbnail. Drafted from the transcript,
// edited here, saved with the project, and checked by the same promise checker as titles.
import { api } from '../api.js';
import { h, mount, toast, debounce, choose, icon } from '../dom.js';
import { formatTimestamp, parseTimestamp } from '/shared/transcript.js';
import { indexTranscript, checkCopy } from '/shared/claims.js';
import { reviewPackage } from '/shared/review.js';
import {
  LIMITS, ABOVE_THE_FOLD, CHECKLIST, suggestChapters, validateChapters, suggestTags, hashtags,
  draftIntro, composeDescription, descriptionProse, timeToPoint
} from '/shared/upload.js';

export async function render(ctx) {
  const { project } = ctx.bundle;
  const segments = ctx.bundle.segments || [];
  const index = indexTranscript(segments, { format: project.format });
  const normal = (t) => String(t).toLowerCase().replace(/[^a-z0-9$]+/g, ' ').trim();
  const said = normal(segments.map((s) => s.text).join(' '));
  const ready = ctx.bundle.variants.filter((v) => v.version > 0).sort((a, b) => a.slot - b.slot);
  const review = reviewPackage(ready, segments, { references: ctx.bundle.references, format: project.format });
  const saved = project.uploadKit;
  const drafted = suggestChapters(segments);

  const kit = {
    titleSlot: saved?.titleSlot ?? ready[0]?.slot ?? 0,
    description: saved?.description ?? draftIntro({ segments, goal: project.goal || '' }),
    chapters: saved?.chapters ?? drafted.chapters,
    tags: saved?.tags ?? suggestTags(segments, { topic: project.topic || '', title: ready[0]?.title || project.title }),
    checklist: { ...(saved?.checklist || {}) }
  };
  const duration = drafted.duration ?? (segments.length ? segments[segments.length - 1].start : null);
  let chapterRows = kit.chapters.map((c) => ({ time: formatTimestamp(c.start), title: c.title }));

  const status = h('p', { class: 'status up-status', 'aria-live': 'polite', 'data-kit-status': '' }, saved ? `Saved ${new Date(saved.updatedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : 'Drafted from your transcript. Edits save automatically.');
  const titleOf = () => ready.find((v) => v.slot === kit.titleSlot)?.title || project.title;

  // ---------- saving ----------
  let saving = Promise.resolve();
  let dirty = false; // a visit that changes nothing leaves the draft unsaved, so it keeps following the transcript
  // `unsaved` marks the status for the leave-page and close-tab guards.
  const setStatus = (text, { error = false, unsaved = false } = {}) => {
    status.textContent = text;
    status.className = `status up-status${error ? ' err' : ''}`;
    status.dataset.unsaved = String(unsaved);
  };
  const save = debounce(() => {
    if (!dirty) return saving;
    // One mistyped chapter time no longer holds back the description, tags and checklist: they save,
    // with the last valid chapters, and the chapters stay marked unsaved until the time is fixed.
    const parsed = parsedChapters();
    if (parsed) kit.chapters = parsed;
    dirty = !parsed;
    setStatus('Saving…', { unsaved: true });
    saving = saving.then(async () => {
      try {
        ctx.bundle.project.uploadKit = await api.saveUploadKit(project.id, kit);
        if (parsed) {
          setStatus(`Saved ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
          ctx.markSaved();
        } else {
          setStatus('Saved, except the chapters: a chapter time needs to look like 1:23.', { error: true, unsaved: true });
        }
      } catch (err) {
        dirty = true;
        setStatus(`Not saved: ${err.message}`, { error: true, unsaved: true });
      }
    });
    return saving;
  }, 700);
  const changed = () => {
    dirty = true;
    const parsed = parsedChapters();
    if (parsed) kit.chapters = parsed;
    setStatus('Unsaved changes', { unsaved: true });
    save();
    renderAll();
  };

  function parsedChapters() {
    const out = [];
    for (const row of chapterRows) {
      const start = parseTimestamp(row.time.trim());
      if (start == null || !/^\d{1,2}(?::\d{2}){1,2}$/.test(row.time.trim())) return null;
      out.push({ start, title: row.title });
    }
    return out.sort((a, b) => a.start - b.start);
  }

  // ---------- sections ----------
  const sections = {
    title: h('div', { class: 'up-publish' }),
    point: h('div', { 'aria-live': 'polite' }),
    description: h('section', { class: 'stack', 'aria-labelledby': 'up-desc' }),
    chapters: h('section', { class: 'stack up-chapters', 'aria-labelledby': 'up-chapters' }),
    tags: h('section', { class: 'card card-pad stack up-tags', 'aria-labelledby': 'up-tags' }),
    studio: h('section', { class: 'card card-pad stack up-studio', 'aria-labelledby': 'up-studio' }),
    copy: h('section', { class: 'stack-sm up-copy', 'aria-labelledby': 'up-copy' })
  };

  // The publishing option is built once: re-rendering the select on every edit would drop keyboard focus.
  const titleChip = h('span');
  function renderTitleStatus() {
    const v = ready.find((x) => x.slot === kit.titleSlot);
    const errors = v ? review[v.id]?.counts.error || 0 : 0;
    mount(titleChip, v ? (errors ? h('span', { class: 'chip err' }, icon('alert'), `${errors} unsupported`) : review[v.id]?.thin ? h('span', { class: 'chip warn' }, icon('alert'), 'Not enough speech to check') : h('span', { class: 'chip ok' }, icon('check'), 'Backed by the video')) : null);
  }
  function renderTitle() {
    if (!ready.length) {
      mount(sections.title, h('span', { class: 'up-publish-label' }, 'Publishing option'),
        h('p', { class: 'muted' }, 'Generate options in Package first; the title you publish comes from there.'));
      return;
    }
    const select = h('select', { class: 'input up-select', id: 'up-title-select',
      onchange: (e) => { kit.titleSlot = Number(e.target.value); renderTitleStatus(); changed(); } },
    ready.map((v) => {
      const errors = review[v.id]?.counts.error || 0;
      return h('option', { value: v.slot, selected: v.slot === kit.titleSlot }, `${v.slot + 1} · ${v.angleLabel} — ${v.title}${errors ? ` (${errors} unsupported)` : ''}`);
    }));
    mount(sections.title,
      h('label', { class: 'up-publish-label', for: 'up-title-select' }, 'Publishing option'),
      h('div', { class: 'up-select-wrap' }, select, icon('chevron-down', 'ico up-select-caret')),
      titleChip);
    renderTitleStatus();
  }

  function renderPoint() {
    const p = timeToPoint(titleOf(), segments, kit.chapters);
    let tone = 'ok', text;
    if (!p) { tone = 'info'; text = 'Add timestamps to the transcript to see when the video gets to what the title promises.'; }
    else if (!p.subject.length) { tone = 'warn'; text = 'None of the title’s key words come up in the video, so there’s no point in it to reach.'; }
    else if (p.deliveredAt == null && p.mentionedAt != null) { tone = 'warn'; text = `The title’s subject only comes up in the intro (${formatTimestamp(p.mentionedAt)}), never after it.`; }
    else if (p.deliveredAt == null) { tone = 'warn'; text = 'The video never says most of what the title names in one place.'; }
    else if (p.late) {
      tone = 'warn';
      const share = duration ? ` (${Math.round((p.deliveredAt / duration) * 100)}% in)` : '';
      text = `The video gets to what the title promises at ${formatTimestamp(p.deliveredAt)}${share}${p.chapter ? `, in “${p.chapter}”` : ''}. Viewers who clicked for it may leave during the build-up: a shorter intro or a preview of it up front can help.`;
    } else text = `The title’s promise starts at ${formatTimestamp(p.deliveredAt)}${p.chapter ? `, in “${p.chapter}”` : ''}. Viewers who click for it get to it quickly.`;
    mount(sections.point, h('div', { class: `notice ${tone === 'ok' ? 'ok' : tone === 'warn' ? 'warn' : ''} time-to-point`, 'data-point': tone },
      h('span', { class: 'up-dot', 'aria-hidden': 'true' }),
      h('div', null, h('strong', null, 'Time to the point. '), text,
        h('span', { class: 'up-measured' }, ' Measured from the transcript: when most of the title’s key words are said after the intro.'))));
  }

  function flagList(flags) {
    const shown = flags.filter((f) => f.severity !== 'info');
    return shown.length ? h('div', { class: 'stack-sm' }, shown.map((f) => h('div', { class: `flag ${f.severity}` },
      h('div', { class: 'where' }, `${f.field} · ${f.severity === 'error' ? 'unsupported' : 'check this'}`), h('p', null, f.message)))) : null;
  }

  // The description exactly as it will be pasted, with the line where YouTube cuts it in search.
  const preview = h('pre', { class: 'description-preview', 'aria-label': 'The description as it will be pasted', 'data-description': '' });
  const previewNote = h('div');
  function composed() {
    const parsed = parsedChapters();
    const chaptersOk = parsed && !validateChapters(parsed, duration).length;
    return { full: composeDescription({ intro: kit.description, chapters: chaptersOk ? parsed : [], tags: kit.tags }), chaptersOk };
  }
  function renderPreview() {
    const { full, chaptersOk } = composed();
    // Spaces at the cut stay above the line, so the text below it doesn't start indented.
    const cut = ABOVE_THE_FOLD + (full.slice(ABOVE_THE_FOLD).match(/^[ \t]*/)[0].length);
    mount(preview, h('span', { class: 'up-fold-above' }, full.slice(0, cut)),
      full.length > cut ? [h('span', { class: 'up-fold', 'aria-hidden': 'true' }, h('span', null, `first ${ABOVE_THE_FOLD} characters, shown in search`)), full.slice(cut)] : null);
    mount(previewNote, chaptersOk ? null : h('p', { class: 'small muted' }, 'The chapters aren’t included until they meet YouTube’s rules.'));
  }

  function renderDescription() {
    const area = h('textarea', { class: 'input', id: 'up-desc-text', rows: 5, maxlength: LIMITS.description, value: kit.description,
      oninput: (e) => { kit.description = e.target.value; dirty = true; setStatus('Unsaved changes', { unsaved: true }); save(); renderLive(); } });
    const live = h('div', { class: 'stack-sm' });
    const count = h('p');
    function renderLive() {
      const full = composeDescription({ intro: kit.description, chapters: kit.chapters, tags: kit.tags });
      // A sentence the video says word for word is backed by definition; "key words missing" is noise in prose.
      const flags = descriptionProse(kit.description).flatMap((line) => line.split(/(?<=[.!?])\s+/))
        .filter((sentence) => !said.includes(normal(sentence)))
        .flatMap((sentence) => checkCopy(sentence, index, 'description').flags.filter((f) => f.code !== 'off-transcript'));
      count.className = `small up-count ${full.length > LIMITS.description ? 'status err' : 'muted'}`;
      count.textContent = `${full.length.toLocaleString()} / ${LIMITS.description.toLocaleString()} characters with chapters and hashtags`;
      mount(live, flagList(flags) || h('p', { class: 'summary-ok small row' }, icon('check-circle'), 'Nothing here promises more than the video says.'));
      renderPreview();
    }
    mount(sections.description,
      h('div', { class: 'row' }, h('h2', { id: 'up-desc' }, 'Description'), h('span', { class: 'spacer' }),
        h('button', { class: 'linklike small up-redraft', type: 'button', onclick: async () => {
          if (kit.description.trim() && await choose({ title: 'Redraft the description?', body: h('p', null, 'This replaces your text with a draft from the brief and transcript.'),
            actions: [{ key: 'cancel', label: 'Keep mine' }, { key: 'redraft', label: 'Redraft', primary: true }] }) !== 'redraft') return;
          kit.description = draftIntro({ segments, goal: project.goal || '' });
          changed();
          renderDescription();
        } }, icon('list'), 'Redraft from transcript')),
      h('label', { class: 'small muted', for: 'up-desc-text' }, 'Your words. Chapters and hashtags are added below them when you copy.'),
      h('div', { class: 'up-editor' }, area,
        h('div', { class: 'up-composed' }, h('div', { class: 'up-composed-head' }, h('span', null, 'As it will be pasted'), count), preview)),
      previewNote, live);
    renderLive();
  }

  function renderChapters() {
    const head = h('div', { class: 'row' }, h('h2', { id: 'up-chapters' }, 'Chapters'), h('span', { class: 'spacer' }),
      drafted.chapters.length ? h('button', { class: 'linklike small up-redraft', type: 'button', onclick: async () => {
        if (await choose({ title: 'Redraft the chapters?', body: h('p', null, 'This replaces your chapters with a fresh draft from the transcript.'),
          actions: [{ key: 'cancel', label: 'Keep mine' }, { key: 'redraft', label: 'Redraft', primary: true }] }) !== 'redraft') return;
        chapterRows = drafted.chapters.map((c) => ({ time: formatTimestamp(c.start), title: c.title }));
        kit.chapters = drafted.chapters;
        changed();
      } }, icon('list'), 'Redraft from transcript') : null);
    if (!drafted.chapters.length && !chapterRows.length) {
      mount(sections.chapters, head, h('p', { class: 'muted' }, {
        'needs-timestamps': 'Chapters need a timestamped transcript: lines like [01:23], or an .srt or .vtt file.',
        'too-few-lines': 'The transcript has too few timestamped lines to place three chapters. Add chapters by hand, or load an .srt or .vtt file.'
      }[drafted.reason] || 'This video is too short for chapters: YouTube needs at least three of ten seconds or more.'));
      return;
    }
    const parsed = parsedChapters();
    const problems = parsed ? validateChapters(parsed, duration) : ['A chapter time needs to look like 1:23.'];
    const flags = (parsed || []).flatMap((c) => checkCopy(c.title, index, 'chapter').flags.filter((f) => f.code !== 'off-transcript'));
    const rows = chapterRows.map((row, k) => h('li', { class: 'chapter-row' },
      h('input', { type: 'text', class: 'input ch-time', value: row.time, 'aria-label': `Chapter ${k + 1} start`, inputmode: 'numeric', 'aria-invalid': String(parseTimestamp(row.time) == null),
        onchange: (e) => { row.time = e.target.value; changed(); } }),
      h('input', { type: 'text', class: 'input ch-title', id: `up-ch-title-${k}`, value: row.title, maxlength: LIMITS.chapterTitle, 'aria-label': `Chapter ${k + 1} title`,
        onchange: (e) => { row.title = e.target.value; changed(); } }),
      h('label', { class: 'ch-edit', for: `up-ch-title-${k}`, title: 'Edit the title' }, icon('edit')),
      h('button', { class: 'btn ghost small ch-remove', type: 'button', 'aria-label': `Remove chapter ${k + 1}`, title: 'Remove', onclick: () => { chapterRows.splice(k, 1); changed(); } }, icon('x'))));
    mount(sections.chapters, head,
      h('p', { class: 'small muted' }, 'Drafted where the transcript changes subject. Titles are a starting point: say what each part covers.'),
      h('ul', { class: 'chapter-table' }, rows),
      h('div', { class: 'row wrap up-chapter-foot' },
        problems.length
          ? h('ul', { class: 'status err small', 'data-chapter-problems': '' }, problems.map((p) => h('li', null, p)))
          : h('p', { class: 'summary-ok up-rules-ok', 'data-chapters-ok': '' }, icon('check-circle'),
            h('span', null, 'Meets YouTube’s chapter rules', h('span', { class: 'up-rules-detail' }, ': starts at 0:00, at least three, each ten seconds or longer.'))),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small', type: 'button', onclick: () => {
          const last = parsed?.[parsed.length - 1]?.start ?? 0;
          chapterRows.push({ time: formatTimestamp(Math.min(last + 30, Math.max(0, (duration ?? last + 30) - 10))), title: '' });
          changed();
        } }, icon('plus'), 'Add chapter')),
      flagList(flags));
  }

  function renderTags() {
    const total = kit.tags.reduce((a, t) => a + t.length + (t.includes(' ') ? 2 : 0), 0) + Math.max(0, kit.tags.length - 1) * 2;
    const input = h('input', { type: 'text', class: 'input', id: 'up-tag-add', placeholder: 'Add a tag and press Enter', maxlength: LIMITS.tag,
      onkeydown: (e) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        const tag = e.target.value.replace(/[<>,]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
        if (tag && !kit.tags.includes(tag)) { kit.tags.push(tag); changed(); }
        document.getElementById('up-tag-add')?.focus();
      } });
    const tagsHashed = hashtags(kit.tags);
    const over = total > LIMITS.tagsTotal;
    mount(sections.tags,
      h('div', { class: 'row' }, h('h2', { id: 'up-tags' }, 'Tags'), h('span', { class: 'spacer' }),
        h('span', { class: `small up-tag-count ${over ? 'status err' : 'muted'}` }, `${total} / ${LIMITS.tagsTotal} characters`)),
      h('div', { class: `progress up-progress${over ? ' over' : ''}`, 'aria-hidden': 'true' }, h('div', { style: { width: `${Math.min(100, (total / LIMITS.tagsTotal) * 100)}%` } })),
      h('p', { class: 'small muted' }, 'From what the video says most, never copied from other videos. Tags matter little for search; the first three become hashtags.'),
      h('div', { class: 'tag-list' }, kit.tags.map((t, k) => h('span', { class: 'chip tag-chip' }, t,
        h('button', { class: 'chip-x', type: 'button', 'aria-label': `Remove tag ${t}`, onclick: () => { kit.tags.splice(k, 1); changed(); } }, icon('x'))))),
      h('div', { class: 'row' },
        h('label', { class: 'sr-only', for: 'up-tag-add' }, 'Add a tag'), input,
        h('button', { class: 'linklike small up-redraft', type: 'button', onclick: () => { kit.tags = suggestTags(segments, { topic: project.topic || '', title: titleOf() }); changed(); } }, 'Redraft from transcript')),
      h('div', { class: 'up-hashtags stack-sm' },
        h('h3', null, 'Hashtags'),
        tagsHashed.length
          ? h('div', { class: 'tag-list' }, tagsHashed.map((t) => h('span', { class: 'chip up-hashtag' }, t)))
          : h('p', { class: 'small muted' }, 'none'),
        h('p', { class: 'small muted' }, 'Made from your first three tags and added to the end of the description.')));
  }

  function renderStudio() {
    mount(sections.studio,
      h('h2', { id: 'up-studio' }, 'Studio checklist'),
      h('p', { class: 'small muted' }, 'What only you can do in YouTube Studio. Tick as you go; it saves with the project.'),
      h('div', { class: 'up-checks' }, Object.entries(CHECKLIST).map(([key, label]) => h('label', { class: 'check-line' },
        h('input', { type: 'checkbox', checked: Boolean(kit.checklist[key]), onchange: (e) => { kit.checklist[key] = e.target.checked; changed(); } }), ` ${label}`))));
  }

  async function copy(text, what) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const area = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
      document.body.append(area);
      area.select();
      document.execCommand?.('copy');
      area.remove();
    }
    toast(`Copied the ${what}.`);
  }

  function renderCopy() {
    mount(sections.copy,
      h('h2', { id: 'up-copy', class: 'sr-only' }, 'Copy into YouTube'),
      h('div', { class: 'up-copy-row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => copy(titleOf(), 'title') }, icon('copy'), 'Copy title'),
        h('button', { class: 'btn', type: 'button', onclick: () => copy(composed().full, 'description') }, icon('copy'), 'Copy description'),
        h('button', { class: 'btn', type: 'button', onclick: () => copy(kit.tags.join(', '), 'tags') }, icon('copy'), 'Copy tags')),
      h('p', { class: 'small muted' }, 'Copies exactly what the preview under your description shows.'));
  }

  function renderAll() {
    renderTitleStatus();
    renderPoint();
    renderChapters();
    renderTags();
    renderStudio();
    renderPreview();
  }

  ctx.showInspector(false);
  mount(ctx.main, h('div', { class: 'main-inner stack up' },
    ...ctx.projectHeader('upload'),
    h('div', { class: 'row wrap up-intro' }, h('p', { class: 'muted' }, 'Everything YouTube’s upload form asks for besides the thumbnail, drafted from your transcript and checked like your titles.'), h('span', { class: 'spacer' }), status),
    sections.point,
    sections.title,
    h('div', { class: 'upload-grid' },
      h('div', { class: 'card card-pad up-main' }, sections.description, h('hr', { class: 'up-rule' }), sections.chapters),
      h('div', { class: 'stack' }, sections.tags, sections.studio, sections.copy))));
  renderTitle();
  renderDescription();
  renderCopy();
  renderAll();

  return async () => { await save.flush(); await saving; };
}
