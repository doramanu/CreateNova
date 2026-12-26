import { api } from '../api.js';
import { h, mount, toast, choose, highlight, timeAgo, icon } from '../dom.js';
import { renderDoc, drawShape } from '../render.js';
import { ThumbnailEditor } from '../editor.js';
import { reviewPackage } from '/shared/review.js';
import { visualSignature } from '/shared/visual.js';
import { SOURCE_LABEL } from './research.js';
import { applySuggestion } from '/shared/rewrite.js';
import { formatTimestamp } from '/shared/transcript.js';
import { ANGLES } from '/shared/angles.js';
import { FONT_STYLES, OUTLINE_WIDTHS, GLOW_SIZES, MAX_TILT, MAX_SHAPE_LINE, SHAPES, STICKERS, ADJUSTMENTS, ADJUST_RANGE, shapeLayer, textWords, remapHighlight } from '/shared/layers.js';
import { placeCutout } from '/shared/cutout.js';
import { TEMPLATES, applyTemplate } from '/shared/templates.js';
import { peopleIn, defaultImagePrompt, MAX_IMAGE_PROMPT } from '/shared/imagePrompt.js';
import { cutOut } from '../cutout.js';
import { pickAsset } from '../assets.js';
import { flagKey, REASONS, QUIETABLE, QUIET_AFTER } from '/shared/feedback.js';

const ACTIVE = ['queued', 'running'];
const SAVE_DELAY = 700;

/** The named size closest to `value`, for showing a stored number in a select. */
const nearestKey = (sizes, value) => Object.entries(sizes).reduce((a, b) => (Math.abs(b[1] - value) < Math.abs(a[1] - value) ? b : a))[0];

export async function render(ctx) {
  const projectId = ctx.bundle.project.id;
  // A version records which references shaped it; YouTube titles come from the research board (30-day rule).
  const lineageItem = (r) => {
    const title = r.title || ctx.bundle.referenceTitles?.[r.id];
    return h('li', null, title ? h('a', { href: `#/research?ref=${r.id}` }, title)
      : r.url ? h('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer' }, 'A video no longer on your research board') : 'A reference no longer on your research board',
    h('span', { class: 'faint small' }, ` · ${SOURCE_LABEL[r.source] || r.source}`));
  };
  const local = new Map();   // variantId -> { title?, layers? } unsaved or not-yet-confirmed edits
  const savers = new Map();  // variantId -> { pending, chain, timer }
  let review = {};
  let selectedId = null;
  let focusSegments = [];
  let pollTimer = null;
  let disposed = false;
  let editor = null;

  // Visual signatures of the option previews, so the review can say when two thumbnails look the same.
  // Signed from a small copy: reading the full canvas back on every edit is slow, and the signature is
  // resolution-independent anyway.
  const signatures = {};
  const signer = Object.assign(document.createElement('canvas'), { width: 160, height: 90 });
  const signerCtx = signer.getContext('2d', { willReadFrequently: true });
  let recheckTimer = null;
  function sign(id, canvas) {
    try {
      signerCtx.clearRect(0, 0, 160, 90);
      signerCtx.drawImage(canvas, 0, 0, 160, 90);
      const sig = visualSignature(signerCtx.getImageData(0, 0, 160, 90));
      if (sig === signatures[id]) return;
      signatures[id] = sig;
      clearTimeout(recheckTimer);
      recheckTimer = setTimeout(() => { if (!disposed) recheck(); }, 150);
    } catch { /* an unreadable canvas just goes unchecked */ }
  }

  const segments = () => ctx.bundle.segments;
  const bySlot = (slot) => ctx.bundle.variants.find((v) => v.slot === slot);
  const view = (v) => (v ? { ...v, ...local.get(v.id) } : null);
  const ready = () => ctx.bundle.variants.filter((v) => v.version > 0).map(view);
  const activeJob = () => (ctx.bundle.job && ACTIVE.includes(ctx.bundle.job.status) ? ctx.bundle.job : null);
  const busySlot = (slot) => Boolean(activeJob()?.slots.includes(slot));

  // ---------- DOM skeleton ----------
  const jobArea = h('div', { 'aria-live': 'polite' });
  const generateBtn = h('button', { class: 'btn primary', type: 'button', onclick: () => generateAll() });
  // The cards hold text fields and buttons, so they are labelled groups rather than listbox options (which can't
  // contain controls). The card being edited is aria-current; focusing its title or clicking it selects it.
  const optionsGrid = h('div', { class: 'grid-3', role: 'group', 'aria-label': 'Packaging options' });
  const editorCard = h('section', { class: 'card editor', 'aria-label': 'Thumbnail editor' });

  const headerEl = h('div', null, ctx.projectHeader('package'));
  mount(ctx.main, h('div', { class: 'main-inner' },
    headerEl,
    h('div', { class: 'row package-actions' }, h('span', { class: 'spacer' }), generateBtn),
    jobArea, optionsGrid, editorCard));
  ctx.showInspector(true);

  // ---------- checks ----------
  function recheck() {
    review = reviewPackage(ready(), segments(), { references: ctx.bundle.references, signatures, format: ctx.bundle.project.format });
    for (const v of ready()) updateCardChip(v.id);
    renderInspector();
  }

  function chipFor(r) {
    if (!r) return h('span', { class: 'opt-status' }, 'Not checked');
    if (r.counts.error) {
      const text = `${r.counts.error} unsupported promise${r.counts.error > 1 ? 's' : ''}`;
      return h('span', { class: 'opt-status err', title: text }, icon('x', 'ico'), h('span', { class: 'txt' }, text));
    }
    if (r.counts.warning) return h('span', { class: 'opt-status warn' }, icon('alert', 'ico'), h('span', { class: 'txt' }, `${r.counts.warning} to review`));
    if (r.thin) return h('span', { class: 'opt-status warn' }, icon('alert', 'ico'), h('span', { class: 'txt' }, 'Not enough speech to check'));
    return h('span', { class: 'opt-status ok' }, icon('check', 'ico'), h('span', { class: 'txt' }, 'Backed by the video'));
  }

  function updateCardChip(id) {
    const slotEl = optionsGrid.querySelector(`[data-chip="${id}"]`);
    if (slotEl) mount(slotEl, chipFor(review[id]));
  }

  // ---------- saving ----------
  function markSaving(id, text, error = false) {
    const el = editorCard.querySelector(`[data-save="${id}"]`);
    if (el) { el.textContent = text; el.className = `status${error ? ' err' : ''}`; }
    const card = optionsGrid.querySelector(`[data-card="${id}"]`);
    if (card) card.dataset.unsaved = String(text !== 'Saved' && !text.startsWith('Saved'));
  }

  function scheduleSave(id, patch) {
    const s = savers.get(id) || { pending: {}, chain: Promise.resolve(), timer: null };
    savers.set(id, s);
    Object.assign(s.pending, patch);
    clearTimeout(s.timer);
    s.timer = setTimeout(() => flush(id), SAVE_DELAY);
    markSaving(id, 'Unsaved changes');
  }

  function flush(id) {
    const s = savers.get(id);
    if (!s) return Promise.resolve();
    clearTimeout(s.timer);
    const patch = s.pending;
    s.pending = {};
    if (!Object.keys(patch).length) return s.chain;
    markSaving(id, 'Saving…');
    s.chain = s.chain.then(async () => {
      const current = ctx.bundle?.variants.find((v) => v.id === id);
      if (!current) throw new Error('this option is no longer in the project');
      try {
        const saved = await api.saveVariant(id, { baseVersion: current.version, ...patch });
        ctx.replaceVariant(saved);
        if (!Object.keys(s.pending).length) local.delete(id);
        markSaving(id, `Saved · v${saved.version}`);
        const label = editorCard.querySelector(`[data-version="${id}"]`);
        if (label) label.textContent = `v${saved.version}`;
      } catch (err) {
        if (err.status === 409) {
          toast('This option changed elsewhere. Loaded the latest version.', { error: true });
          local.delete(id);
          await reload();
        } else {
          s.pending = { ...patch, ...s.pending };
          markSaving(id, `Not saved: ${err.message}`, true);
        }
      }
    }).catch((err) => {
      // Never leave the chain rejected: every later save of this option would be skipped for good.
      markSaving(id, `Not saved: ${err.message}`, true);
    });
    return s.chain;
  }

  const flushAll = () => Promise.all([...savers.keys()].map(flush));

  function editLocal(id, patch) {
    local.set(id, { ...local.get(id), ...patch });
    scheduleSave(id, patch);
    recheck();
  }

  // ---------- generation ----------
  async function generateAll() {
    if (ready().length) {
      const ok = await choose({
        title: 'Generate three new takes?',
        body: h('p', null, 'Each option gets a new version. Your current versions, including edits, stay in each option\'s history.'),
        actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'go', label: 'Generate', primary: true }]
      });
      if (!ok) return;
    }
    await start([0, 1, 2]);
  }

  let starting = false;
  async function start(slots) {
    if (starting) return; // a double click sends one request, not two
    starting = true;
    generateBtn.disabled = true;
    try {
      await flushAll();
      const { job, reused } = await api.generate(projectId, slots);
      if (disposed) return;
      if (reused) toast('A generation is already running for this project.');
      ctx.bundle.job = job;
      renderJob();
      renderOptions();
      poll(job.id);
    } catch (err) {
      toast(err.message, { error: true });
    } finally {
      starting = false;
      if (!disposed) renderJob();
    }
  }

  function poll(jobId) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(async () => {
      if (disposed) return;
      try {
        const job = await api.job(jobId);
        if (disposed) return;
        ctx.bundle.job = job;
        if (ACTIVE.includes(job.status)) { renderJob(); poll(jobId); return; }
        for (const slot of job.slots) { const v = bySlot(slot); if (v) local.delete(v.id); }
        await reload();
        if (job.status === 'succeeded') toast(job.slots.length === 3 ? 'Three options ready.' : `Option ${job.slots.map((s) => s + 1).join(', ')} updated.`);
      } catch (err) {
        if (disposed) return;
        renderJob(err.message);
        poll(jobId);
      }
    }, 600);
  }

  async function cancel() {
    const job = activeJob();
    if (!job) return;
    try {
      const cancelled = await api.cancelJob(job.id);
      if (disposed) return;
      ctx.bundle.job = cancelled;
      renderJob();
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  function renderJob(transientError) {
    const job = ctx.bundle.job;
    const hasAny = ready().length > 0;
    generateBtn.textContent = hasAny ? 'New takes for all three' : 'Generate 3 options';
    generateBtn.disabled = starting || Boolean(activeJob()) || !segments().length;
    if (!segments().length) {
      mount(jobArea, h('div', { class: 'notice warn', style: { marginBottom: '14px' } }, 'Add a transcript in the brief first. Options are generated from what the video actually says. ',
        h('a', { href: `#/p/${projectId}/brief` }, 'Go to brief')));
      return;
    }
    if (!job) { mount(jobArea); return; }
    const failed = job.slots.filter((s) => job.results[s]?.status === 'failed');
    if (ACTIVE.includes(job.status)) {
      const current = job.slots.find((s) => job.results[s]?.status === 'running');
      mount(jobArea, h('div', { class: 'card card-pad stack-sm', style: { marginBottom: '14px' } },
        h('div', { class: 'row' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }),
          h('strong', null, current != null ? `Generating option ${current + 1} (${ANGLES[current].label})…` : 'Starting…'),
          h('span', { class: 'muted small' }, `${job.done} of ${job.slots.length} done · ${job.provider}`),
          h('span', { class: 'spacer' }),
          job.cancelRequested ? h('span', { class: 'muted small' }, 'Stopping after this option…') : h('button', { class: 'btn small', type: 'button', onclick: cancel }, 'Stop')),
        h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': job.slots.length, 'aria-valuenow': job.done },
          h('div', { style: { width: `${Math.max(4, (job.done / job.slots.length) * 100)}%` } })),
        transientError ? h('p', { class: 'status err' }, `Lost contact with the server (${transientError}). Retrying…`) : null));
      return;
    }
    if (job.status === 'interrupted') {
      mount(jobArea, h('div', { class: 'notice warn row', style: { marginBottom: '14px' } },
        h('span', null, 'The last generation was interrupted (the server restarted). Finished options were kept.'),
        h('span', { class: 'spacer' }), h('button', { class: 'btn small', type: 'button', onclick: () => start(job.slots) }, 'Run it again')));
      return;
    }
    if (failed.length) {
      mount(jobArea, h('div', { class: `notice ${failed.length === job.slots.length ? 'err' : 'warn'} row wrap`, style: { marginBottom: '14px' } },
        h('span', null, `${job.slots.length - failed.length} of ${job.slots.length} generated. `,
          failed.map((s) => `Option ${s + 1}: ${job.results[s].error}`).join(' · ')),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn small', type: 'button', onclick: () => start(failed) }, failed.length > 1 ? 'Retry failed options' : `Retry option ${failed[0] + 1}`)));
      return;
    }
    mount(jobArea);
  }

  // ---------- option cards ----------
  function renderOptions() {
    const cards = ANGLES.map((angle, slot) => {
      const v = view(bySlot(slot));
      const head = h('div', { class: 'row opt-head' }, h('span', { class: 'opt-label' }, `${slot + 1} · ${angle.label}`), h('span', { class: 'spacer' }),
        v?.version ? icon('check', 'ico opt-tick') : null);

      if (busySlot(slot)) {
        return h('div', { class: 'card option' }, head, h('div', { class: 'placeholder' }, h('span', { class: 'row' }, h('span', { class: 'spinner' }), 'Generating…')),
          v?.title ? h('p', { class: 'faint small' }, `Current: ${v.title}`) : null);
      }
      if (!v || !v.version) {
        return h('div', { class: 'card option' }, head,
          v?.status === 'failed'
            ? h('div', { class: 'failed' }, h('div', { class: 'stack-sm' }, h('p', null, 'This option failed to generate.'), h('p', { class: 'small' }, v.error),
              h('button', { class: 'btn small', type: 'button', onclick: () => start([slot]) }, 'Retry')))
            : h('div', { class: 'placeholder' }, angle.brief));
      }

      const canvas = h('canvas', { width: 640, height: 360, 'aria-hidden': 'true' });
      renderDoc(canvas, v.layers, { onImageLoad: () => { renderDoc(canvas, view(bySlot(slot)).layers); sign(v.id, canvas); } });
      sign(v.id, canvas);
      const count = h('div', { class: `count${v.title.length > 70 ? ' over' : ''}` }, `${v.title.length}/100`);
      const title = h('textarea', { class: 'input', rows: 2, maxlength: 100, 'aria-label': `Option ${slot + 1} title`, disabled: busySlot(slot) }, v.title);
      const fit = () => { title.style.height = 'auto'; title.style.height = `${title.scrollHeight + 2}px`; };
      requestAnimationFrame(fit);
      title.addEventListener('input', () => {
        fit();
        count.textContent = `${title.value.length}/100`;
        count.className = `count${title.value.length > 70 ? ' over' : ''}`;
        if (title.value.trim()) editLocal(v.id, { title: title.value });
      });
      title.addEventListener('focus', () => select(v.id));

      return h('div', {
        class: 'card option', role: 'group', 'aria-label': `Option ${slot + 1}`, 'aria-current': v.id === selectedId ? 'true' : null,
        dataset: { card: v.id }, onclick: () => select(v.id)
      },
      head, canvas,
      h('div', { class: 'title-edit' }, title, icon('edit', 'ico title-pencil')),
      h('div', { class: 'row opt-meta' }, count, h('span', { class: 'spacer' }), h('span', { class: 'faint small' }, `v${v.version} · ${timeAgo(v.updatedAt)}`)),
      v.note ? h('p', { class: 'status err' }, v.note) : null,
      v.error ? h('p', { class: 'status err' }, `Last new take failed: ${v.error}`) : null,
      h('div', { class: 'row opt-foot' },
        h('span', { 'data-chip': v.id }, chipFor(review[v.id])),
        h('span', { class: 'spacer' }),
        h('button', { class: 'btn link-btn small', type: 'button', onclick: (e) => { e.stopPropagation(); newTake(slot); } }, 'New take')));
    });
    mount(optionsGrid, cards);
  }

  async function newTake(slot) {
    const v = bySlot(slot);
    const ok = await choose({ title: `New take for option ${slot + 1}?`, body: h('p', null, 'The other two options are not touched. This version stays in the history.'),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'go', label: 'Generate', primary: true }] });
    if (ok) { if (v) await flush(v.id); await start([slot]); }
  }

  function refreshCardPreview(id) {
    const v = view(ctx.bundle.variants.find((x) => x.id === id));
    const canvas = optionsGrid.querySelector(`[data-card="${id}"] canvas`);
    if (!canvas || !v) return;
    // A picture added a moment ago (a cut-out, say) may still be loading: draw again once it has.
    const draw = () => { const now = view(ctx.bundle.variants.find((x) => x.id === id)); if (now) { renderDoc(canvas, now.layers); sign(id, canvas); } };
    renderDoc(canvas, v.layers, { onImageLoad: draw });
    sign(id, canvas);
  }

  // ---------- selection + editor ----------
  function select(id) {
    if (id === selectedId) return;
    selectedId = id;
    focusSegments = [];
    for (const card of optionsGrid.querySelectorAll('[data-card]')) {
      if (card.dataset.card === id) card.setAttribute('aria-current', 'true'); else card.removeAttribute('aria-current');
    }
    renderEditor();
    renderInspector();
  }

  function renderEditor() {
    const v = view(ctx.bundle.variants.find((x) => x.id === selectedId));
    if (!v || !v.version) { mount(editorCard, h('p', { class: 'muted' }, ready().length ? 'Select an option to edit its thumbnail.' : 'Generated thumbnails appear here for editing.')); return; }

    const canvas = h('canvas', { width: 1280, height: 720 });
    const undoBtn = h('button', { class: 'btn small', type: 'button', title: 'Undo (Ctrl+Z)', onclick: () => editor.undo() }, 'Undo');
    const redoBtn = h('button', { class: 'btn small', type: 'button', title: 'Redo (Ctrl+Shift+Z)', onclick: () => editor.redo() }, 'Redo');
    const textInput = h('input', { class: 'input', maxlength: 80, 'aria-label': 'Selected text' });
    const sizeInput = h('input', { type: 'range', min: 24, max: 260, 'aria-label': 'Text size' });
    const colorInput = h('input', { type: 'color', 'aria-label': 'Text colour' });
    const outlineBtn = h('button', { type: 'button', 'aria-pressed': 'false' }, 'Outline');
    const alignBtns = ['left', 'center', 'right'].map((a) => h('button', { type: 'button', 'aria-pressed': 'false', dataset: { align: a } }, a[0].toUpperCase() + a.slice(1)));
    const fontSelect = h('select', { class: 'input', 'aria-label': 'Font style' },
      Object.entries(FONT_STYLES).map(([key, f]) => h('option', { value: key }, f.label)));
    const caption = (t) => h('span', { class: 'small muted', style: { display: 'block', fontWeight: 600, marginBottom: '3px' } }, t);
    const props = h('div', { class: 'layer-props' },
      h('label', null, h('span', null, 'Text'), textInput),
      h('label', null, h('span', null, 'Size'), sizeInput),
      h('label', null, h('span', null, 'Colour'), colorInput),
      h('div', null, caption('Style'), h('div', { class: 'row' }, fontSelect, h('div', { class: 'seg' }, outlineBtn))),
      h('div', null, caption('Align'), h('div', { class: 'seg' }, alignBtns)));

    // Text that pops: highlighted words, a box behind the text, an effect and a tilt.
    const wordBtns = h('div', { class: 'word-picks', role: 'group', 'aria-label': 'Highlight words' });
    const highlightColor = h('input', { type: 'color', value: '#ffd60a', 'aria-label': 'Highlight colour' });
    const boxSelect = h('select', { class: 'input', 'aria-label': 'Box behind the text' },
      [['none', 'None'], ['block', 'Behind the text'], ['lines', 'Behind each line']].map(([v, l]) => h('option', { value: v }, l)));
    const boxColor = h('input', { type: 'color', value: '#e11d48', 'aria-label': 'Box colour' });
    const effectSelect = h('select', { class: 'input', 'aria-label': 'Text effect' },
      [['soft', 'Soft shadow'], ['hard', 'Hard shadow'], ['glow', 'Glow'], ['none', 'None']].map(([v, l]) => h('option', { value: v }, l)));
    const effectColor = h('input', { type: 'color', value: '#000000', 'aria-label': 'Effect colour' });
    const tiltInput = h('input', { type: 'range', min: -MAX_TILT, max: MAX_TILT, step: 1, 'aria-label': 'Tilt in degrees' });
    const tiltValue = h('span', { class: 'small muted tilt-value', 'aria-hidden': 'true' });
    const textFx = h('div', { class: 'text-fx' },
      h('div', { class: 'text-fx-words' }, caption('Highlight words'), h('div', { class: 'row' }, wordBtns, highlightColor)),
      h('div', null, caption('Box'), h('div', { class: 'row' }, boxSelect, boxColor)),
      h('div', null, caption('Effect'), h('div', { class: 'row' }, effectSelect, effectColor)),
      h('label', null, caption('Tilt'), h('div', { class: 'row' }, tiltInput, tiltValue)));
    const renderWordBtns = (layer) => {
      const lit = new Set(layer.highlight?.words || []);
      mount(wordBtns, textWords(layer.text).map((word, i) => h('button', {
        type: 'button', class: 'word-pick', 'aria-pressed': String(lit.has(i)), onclick: () => {
          const l = editor.selected;
          if (l?.type !== 'text') return;
          const words = new Set(l.highlight?.words || []);
          if (words.has(i)) words.delete(i); else words.add(i);
          editor.update(l.id, { highlight: words.size ? { color: l.highlight?.color || highlightColor.value, words: [...words].sort((a, b) => a - b) } : undefined });
        }
      }, word)));
    };

    const opacityInput = h('input', { type: 'range', min: 10, max: 100, 'aria-label': 'Image opacity' });
    const imageInfoText = h('p', { class: 'muted small' });
    const cutoutBtn = h('button', { class: 'btn small', type: 'button' }, 'Remove background');
    const cutoutStatus = h('p', { class: 'status small', 'aria-live': 'polite' });
    const sizeLabel = (key) => key[0].toUpperCase() + key.slice(1);
    const edgeOutline = h('select', { class: 'input', 'aria-label': 'Image outline' },
      Object.keys(OUTLINE_WIDTHS).map((k) => h('option', { value: k }, sizeLabel(k))));
    const edgeOutlineColor = h('input', { type: 'color', value: '#ffffff', 'aria-label': 'Image outline colour' });
    const edgeGlow = h('select', { class: 'input', 'aria-label': 'Image glow' },
      Object.keys(GLOW_SIZES).map((k) => h('option', { value: k }, sizeLabel(k))));
    const edgeGlowColor = h('input', { type: 'color', value: '#ffd60a', 'aria-label': 'Image glow colour' });
    // Brightness, contrast and saturation of the photo, each 100% when untouched.
    const adjustInputs = Object.fromEntries(Object.entries(ADJUSTMENTS).map(([key, label]) => [key,
      h('input', { type: 'range', min: ADJUST_RANGE[0], max: ADJUST_RANGE[1], step: 1, value: 100, 'aria-label': label })]));
    const adjustValues = Object.fromEntries(Object.keys(ADJUSTMENTS).map((key) => [key, h('span', { class: 'small muted tilt-value', 'aria-hidden': 'true' })]));
    const adjustReset = h('button', { class: 'btn small ghost', type: 'button' }, 'Reset');
    const imageProps = h('div', { class: 'stack-sm hidden', style: { marginTop: '12px' } },
      h('div', { class: 'row wrap', style: { gap: '16px', alignItems: 'flex-start' } },
        h('div', null, caption('Cut-out'), h('div', { class: 'row' }, cutoutBtn)),
        h('div', null, caption('Outline'), h('div', { class: 'row' }, edgeOutline, edgeOutlineColor)),
        h('div', null, caption('Glow'), h('div', { class: 'row' }, edgeGlow, edgeGlowColor)),
        h('label', { style: { minWidth: '200px' } }, caption('Opacity'), opacityInput)),
      h('div', { class: 'adjust-row' },
        Object.entries(ADJUSTMENTS).map(([key, label]) => h('label', null, caption(label), h('div', { class: 'row' }, adjustInputs[key], adjustValues[key]))),
        h('div', null, caption('\u00a0'), adjustReset)),
      cutoutStatus,
      imageInfoText);

    // Shapes: colour, line, filled or not, and an outline that sets them off the picture.
    const shapeColor = h('input', { type: 'color', value: '#ff2d2d', 'aria-label': 'Shape colour' });
    const shapeLine = h('input', { type: 'range', min: 2, max: MAX_SHAPE_LINE, step: 1, 'aria-label': 'Line thickness' });
    const shapeLineWrap = h('label', null, caption('Line'), shapeLine);
    const shapeFill = h('button', { type: 'button', 'aria-pressed': 'false' }, 'Filled');
    const shapeFillWrap = h('div', null, caption('Fill'), h('div', { class: 'seg' }, shapeFill));
    const shapeOutline = h('select', { class: 'input', 'aria-label': 'Shape outline' },
      Object.keys(OUTLINE_WIDTHS).map((k) => h('option', { value: k }, sizeLabel(k))));
    const shapeOutlineColor = h('input', { type: 'color', value: '#ffffff', 'aria-label': 'Shape outline colour' });
    const shapeOpacity = h('input', { type: 'range', min: 10, max: 100, step: 1, 'aria-label': 'Shape opacity' });
    const shapeProps = h('div', { class: 'row wrap shape-props hidden' },
      h('label', null, caption('Colour'), shapeColor),
      shapeLineWrap, shapeFillWrap,
      h('div', null, caption('Outline'), h('div', { class: 'row' }, shapeOutline, shapeOutlineColor)),
      h('label', null, caption('Opacity'), shapeOpacity));

    // Turning and mirroring, for everything but text (text has its tilt).
    const rotateInput = h('input', { type: 'range', min: -180, max: 180, step: 1, 'aria-label': 'Rotation in degrees' });
    const rotateValue = h('span', { class: 'small muted tilt-value', 'aria-hidden': 'true' });
    const flipBtn = h('button', { type: 'button', 'aria-pressed': 'false' }, 'Flip');
    const turnProps = h('div', { class: 'row wrap turn-props hidden' },
      h('label', null, caption('Rotate'), h('div', { class: 'row' }, rotateInput, rotateValue)),
      h('div', null, caption('Mirror'), h('div', { class: 'seg' }, flipBtn)));

    const forwardBtn = h('button', { class: 'btn small', type: 'button', title: 'Bring forward', onclick: () => editor.moveSelected(1) }, '↑ Forward');
    const backBtn = h('button', { class: 'btn small', type: 'button', title: 'Send backward', onclick: () => editor.moveSelected(-1) }, '↓ Back');
    const duplicateBtn = h('button', { class: 'btn small', type: 'button', title: 'Duplicate (Ctrl+D)', onclick: () => { if (!editor.duplicateSelected()) toast('That is the maximum number of layers.'); } }, 'Duplicate');
    const removeBtn = h('button', { class: 'btn small ghost danger', type: 'button', onclick: () => editor.removeSelected() }, 'Remove');
    const layerList = h('ul', { class: 'layer-list', 'aria-label': 'Layers, front to back' });
    const kindOf = (l) => (l.type === 'image' ? (l.role === 'face' ? 'Face' : 'Image') : l.type === 'shape' ? SHAPES[l.shape] : l.type === 'sticker' ? 'Sticker' : 'Text');
    const nameOf = (l) => (l.type === 'text' ? (l.text || '(empty)').slice(0, 22) : l.type === 'sticker' ? l.emoji : `${l.w}×${l.h}`);
    const renderLayers = () => {
      const doc = editor.doc;
      mount(layerList, [...doc.layers].reverse().map((l) => h('li', { class: `layer-row${l.hidden ? ' is-hidden' : ''}` },
        h('button', { type: 'button', class: 'layer-pick', 'aria-pressed': String(l.id === editor.selectedId), onclick: () => editor.select(l.id) },
          h('span', { class: 'kind' }, kindOf(l)), h('span', { class: 'layer-name' }, nameOf(l))),
        h('button', { type: 'button', class: 'layer-toggle', 'aria-pressed': String(Boolean(l.hidden)), title: l.hidden ? 'Show' : 'Hide',
          'aria-label': `${l.hidden ? 'Show' : 'Hide'} ${kindOf(l)} ${nameOf(l)}`, onclick: () => editor.toggle(l.id, 'hidden') }, icon(l.hidden ? 'eye-off' : 'eye')),
        h('button', { type: 'button', class: 'layer-toggle', 'aria-pressed': String(Boolean(l.locked)), title: l.locked ? 'Unlock' : 'Lock',
          'aria-label': `${l.locked ? 'Unlock' : 'Lock'} ${kindOf(l)} ${nameOf(l)}`, onclick: () => editor.toggle(l.id, 'locked') }, icon(l.locked ? 'lock' : 'unlock')))),
      h('li', null, h('div', { class: 'muted small', style: { padding: '4px 8px' } },
        `Background: ${doc.background.type === 'image' ? 'photo' : 'generated'}`)));
      const i = doc.layers.findIndex((l) => l.id === editor.selectedId);
      forwardBtn.disabled = i < 0 || i === doc.layers.length - 1;
      backBtn.disabled = i <= 0;
      duplicateBtn.disabled = i < 0;
      removeBtn.disabled = i < 0 || Boolean(doc.layers[i]?.locked);
      removeBtn.title = doc.layers[i]?.locked ? 'Unlock the layer to remove it' : '';
    };

    const syncButtons = () => { undoBtn.disabled = !editor.canUndo; redoBtn.disabled = !editor.canRedo; renderLayers(); };

    editor = new ThumbnailEditor(canvas, {
      onChange: (doc) => {
        editLocal(v.id, { layers: doc });
        refreshCardPreview(v.id);
        syncButtons();
        if (editor.selected?.type === 'text') renderWordBtns(editor.selected);
      },
      onSelect: (layer) => {
        props.classList.toggle('hidden', layer?.type !== 'text');
        imageProps.classList.toggle('hidden', layer?.type !== 'image');
        shapeProps.classList.toggle('hidden', layer?.type !== 'shape');
        turnProps.classList.toggle('hidden', !layer || layer.type === 'text');
        if (layer && layer.type !== 'text') {
          rotateInput.value = layer.rotation || 0;
          rotateValue.textContent = `${layer.rotation || 0}°`;
          flipBtn.setAttribute('aria-pressed', String(Boolean(layer.flip)));
        }
        if (layer?.type === 'shape') {
          shapeColor.value = layer.color;
          shapeLine.value = layer.line;
          shapeLineWrap.classList.toggle('hidden', layer.shape === 'arrow' || layer.fill);
          shapeFillWrap.classList.toggle('hidden', layer.shape === 'arrow');
          shapeFill.setAttribute('aria-pressed', String(layer.fill));
          shapeOutline.value = nearestKey(OUTLINE_WIDTHS, layer.outline?.width || 0);
          shapeOpacity.value = Math.round((layer.opacity ?? 1) * 100);
          if (layer.outline) shapeOutlineColor.value = layer.outline.color;
        }
        if (layer?.type === 'image') {
          for (const key of Object.keys(ADJUSTMENTS)) {
            const value = layer.adjust?.[key] ?? 100;
            adjustInputs[key].value = value;
            adjustValues[key].textContent = `${value}%`;
          }
          opacityInput.value = Math.round((layer.opacity ?? 1) * 100);
          edgeOutline.value = nearestKey(OUTLINE_WIDTHS, layer.outline?.width || 0);
          edgeGlow.value = nearestKey(GLOW_SIZES, layer.glow?.size || 0);
          if (layer.outline) edgeOutlineColor.value = layer.outline.color;
          if (layer.glow) edgeGlowColor.value = layer.glow.color;
          imageInfoText.textContent = `${layer.w}×${layer.h} px · drag the blue corner to resize in proportion`;
        } else if (layer) {
          fontSelect.value = layer.font || 'display';
          if (document.activeElement !== textInput) textInput.value = layer.text;
          sizeInput.value = layer.fontSize;
          colorInput.value = layer.color;
          outlineBtn.setAttribute('aria-pressed', String(Boolean(layer.stroke?.width)));
          alignBtns.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.align === layer.align)));
          renderWordBtns(layer);
          if (layer.highlight) highlightColor.value = layer.highlight.color;
          boxSelect.value = layer.box?.style || 'none';
          if (layer.box) boxColor.value = layer.box.color;
          effectSelect.value = layer.effect || 'soft';
          effectColor.value = layer.effectColor || (layer.effect === 'glow' ? '#ffd60a' : '#000000');
          effectColor.disabled = !['hard', 'glow'].includes(layer.effect);
          tiltInput.value = layer.tilt || 0;
          tiltValue.textContent = `${layer.tilt || 0}°`;
        }
        textFx.classList.toggle('hidden', layer?.type !== 'text');
        syncButtons();
      }
    });

    // Text typing coalesces into one undo step per focus session.
    let typingCheckpoint = true;
    textInput.addEventListener('focus', () => { typingCheckpoint = true; });
    textInput.addEventListener('input', () => {
      const l = editor.selected;
      if (!l) return;
      // Highlighted words stay highlighted as the text around them changes.
      const highlight = l.highlight && { ...l.highlight, words: remapHighlight(l.text, textInput.value, l.highlight.words) };
      editor.update(l.id, { text: textInput.value, ...(l.highlight ? { highlight: highlight.words.length ? highlight : undefined } : {}) }, { checkpoint: typingCheckpoint });
      typingCheckpoint = false;
    });
    highlightColor.addEventListener('change', () => { const l = editor.selected; if (l?.highlight) editor.update(l.id, { highlight: { ...l.highlight, color: highlightColor.value } }); });
    const setBox = () => { const l = editor.selected; if (l?.type === 'text') editor.update(l.id, { box: boxSelect.value === 'none' ? undefined : { style: boxSelect.value, color: boxColor.value } }); };
    boxSelect.addEventListener('change', setBox);
    boxColor.addEventListener('change', () => { if (boxSelect.value !== 'none') setBox(); });
    effectSelect.addEventListener('change', () => {
      const l = editor.selected;
      if (l?.type !== 'text') return;
      const effect = effectSelect.value;
      editor.update(l.id, { effect: effect === 'soft' ? undefined : effect, effectColor: ['hard', 'glow'].includes(effect) ? (effect === 'glow' ? '#ffd60a' : '#000000') : undefined });
    });
    effectColor.addEventListener('change', () => { const l = editor.selected; if (l && ['hard', 'glow'].includes(l.effect)) editor.update(l.id, { effectColor: effectColor.value }); });
    let tiltCheckpoint = true;
    tiltInput.addEventListener('pointerdown', () => { tiltCheckpoint = true; });
    tiltInput.addEventListener('input', () => {
      const l = editor.selected;
      if (l?.type !== 'text') return;
      const tilt = Number(tiltInput.value);
      tiltValue.textContent = `${tilt}°`;
      editor.update(l.id, { tilt: tilt || undefined }, { checkpoint: tiltCheckpoint });
      tiltCheckpoint = false;
    });
    tiltInput.addEventListener('change', () => { tiltCheckpoint = true; });
    let sizeCheckpoint = true;
    sizeInput.addEventListener('pointerdown', () => { sizeCheckpoint = true; });
    sizeInput.addEventListener('input', () => { if (editor.selected) { editor.update(editor.selected.id, { fontSize: Number(sizeInput.value) }, { checkpoint: sizeCheckpoint }); sizeCheckpoint = false; } });
    sizeInput.addEventListener('change', () => { sizeCheckpoint = true; });
    colorInput.addEventListener('change', () => editor.selected && editor.update(editor.selected.id, { color: colorInput.value }));
    outlineBtn.addEventListener('click', () => {
      const l = editor.selected;
      if (l) editor.update(l.id, { stroke: l.stroke?.width ? { color: '#000000', width: 0 } : { color: '#000000', width: 10 } });
    });
    alignBtns.forEach((b) => b.addEventListener('click', () => editor.selected && editor.update(editor.selected.id, { align: b.dataset.align })));
    fontSelect.addEventListener('change', () => editor.selected && editor.update(editor.selected.id, { font: fontSelect.value, weight: FONT_STYLES[fontSelect.value].weight }));
    let opacityCheckpoint = true;
    opacityInput.addEventListener('pointerdown', () => { opacityCheckpoint = true; });
    opacityInput.addEventListener('input', () => { if (editor.selected) { editor.update(editor.selected.id, { opacity: Number(opacityInput.value) / 100 }, { checkpoint: opacityCheckpoint }); opacityCheckpoint = false; } });
    opacityInput.addEventListener('change', () => { opacityCheckpoint = true; });

    const setOutline = () => editor.selected?.type === 'image' && editor.update(editor.selected.id, { outline: { color: edgeOutlineColor.value, width: OUTLINE_WIDTHS[edgeOutline.value] } });
    const setGlow = () => editor.selected?.type === 'image' && editor.update(editor.selected.id, { glow: { color: edgeGlowColor.value, size: GLOW_SIZES[edgeGlow.value] } });
    edgeOutline.addEventListener('change', setOutline);
    edgeOutlineColor.addEventListener('change', setOutline);
    edgeGlow.addEventListener('change', setGlow);
    edgeGlowColor.addEventListener('change', setGlow);

    // Sliders make one undo step per drag.
    const slider = (input, apply) => {
      let checkpoint = true;
      input.addEventListener('pointerdown', () => { checkpoint = true; });
      input.addEventListener('keydown', () => { checkpoint = true; });
      input.addEventListener('input', () => { if (editor.selected && apply(editor.selected, Number(input.value), checkpoint) !== false) checkpoint = false; });
      input.addEventListener('change', () => { checkpoint = true; });
    };
    for (const key of Object.keys(ADJUSTMENTS)) {
      slider(adjustInputs[key], (l, value, checkpoint) => {
        if (l.type !== 'image') return false;
        adjustValues[key].textContent = `${value}%`;
        const adjust = { ...l.adjust, [key]: value };
        if (value === 100) delete adjust[key];
        editor.update(l.id, { adjust: Object.keys(adjust).length ? adjust : undefined }, { checkpoint });
      });
    }
    adjustReset.addEventListener('click', () => { const l = editor.selected; if (l?.type === 'image' && l.adjust) editor.update(l.id, { adjust: undefined }); });
    slider(rotateInput, (l, value, checkpoint) => {
      if (l.type === 'text') return false;
      rotateValue.textContent = `${value}°`;
      editor.update(l.id, { rotation: value || undefined }, { checkpoint });
    });
    flipBtn.addEventListener('click', () => { const l = editor.selected; if (l && l.type !== 'text') editor.update(l.id, { flip: l.flip ? undefined : true }); });
    shapeColor.addEventListener('change', () => { const l = editor.selected; if (l?.type === 'shape') editor.update(l.id, { color: shapeColor.value }); });
    slider(shapeLine, (l, value, checkpoint) => { if (l.type !== 'shape') return false; editor.update(l.id, { line: value }, { checkpoint }); });
    slider(shapeOpacity, (l, value, checkpoint) => { if (l.type !== 'shape') return false; editor.update(l.id, { opacity: value === 100 ? undefined : value / 100 }, { checkpoint }); });
    shapeFill.addEventListener('click', () => { const l = editor.selected; if (l?.type === 'shape' && l.shape !== 'arrow') editor.update(l.id, { fill: !l.fill }); });
    const setShapeOutline = () => { const l = editor.selected; if (l?.type === 'shape') editor.update(l.id, { outline: { color: shapeOutlineColor.value, width: OUTLINE_WIDTHS[shapeOutline.value] } }); };
    shapeOutline.addEventListener('change', setShapeOutline);
    shapeOutlineColor.addEventListener('change', setShapeOutline);

    // Templates: every layout drawn with this option's own words, brand and face, so the creator picks by eye.
    const chooseTemplate = async () => {
      const current = view(ctx.bundle.variants.find((x) => x.id === v.id));
      const opts = { title: current?.title || v.title, brand: ctx.bundle.project.brand };
      let focusSet = false;
      const tiles = TEMPLATES.map((t) => {
        const { doc, reason } = applyTemplate(t.id, editor.doc, opts);
        const preview = h('canvas', { width: 320, height: 180, 'aria-hidden': 'true' });
        if (doc) {
          const draw = () => renderDoc(preview, doc, { onImageLoad: draw });
          draw();
        }
        return h('button', {
          type: 'button', class: 'template-tile', disabled: !doc, 'aria-describedby': `tpl-${t.id}`,
          autofocus: doc && !focusSet ? (focusSet = true) : null, // the dialog opens on the first layout you can use
          onclick: (e) => e.currentTarget.closest('dialog').close(`template:${t.id}`)
        }, preview, h('strong', null, t.name), h('span', { class: 'small muted', id: `tpl-${t.id}` }, reason || t.hint));
      });
      const picked = await choose({
        title: 'Templates',
        body: h('div', { class: 'stack-sm' },
          h('p', { class: 'muted small' }, 'Each layout is filled with this option\'s words, your brand and your face. It replaces the layers but keeps the background; Undo brings your layout back.'),
          h('div', { class: 'template-grid' }, tiles)),
        actions: [{ key: 'cancel', label: 'Cancel' }]
      });
      if (!picked?.startsWith('template:')) return;
      const { doc } = applyTemplate(picked.slice('template:'.length), editor.doc, opts);
      if (doc) {
        editor.replaceLayers(doc);
        toast(`${TEMPLATES.find((t) => `template:${t.id}` === picked).name} applied. Undo brings your layout back.`);
      }
    };

    // One picker for both: tiles that add the shape or sticker and close the dialog.
    const addShapeOrSticker = async () => {
      const tile = (key, label, content) => h('button', { type: 'button', class: 'pick-tile', 'aria-label': label, title: label,
        onclick: (e) => e.currentTarget.closest('dialog').close(key) }, content);
      const shapeIcon = (shape) => {
        const c = h('canvas', { width: 96, height: 64, 'aria-hidden': 'true' });
        const g = c.getContext('2d');
        g.scale(96 / 300, 64 / 200);
        const box = shape === 'circle' ? { x: 80, y: 30, w: 140, h: 140 } : { x: 30, y: 40, w: 240, h: 120 };
        drawShape(g, { ...shapeLayer('preview', shape), ...box });
        return c;
      };
      const picked = await choose({
        title: 'Add a shape or sticker',
        body: h('div', { class: 'stack-sm' },
          h('h3', null, 'Shapes'),
          h('div', { class: 'pick-grid shapes' }, Object.entries(SHAPES).map(([key, label]) => tile(`shape:${key}`, label, [shapeIcon(key), h('span', { class: 'small' }, label)]))),
          h('h3', null, 'Stickers'),
          h('div', { class: 'pick-grid' }, STICKERS.map((emoji) => tile(`sticker:${emoji}`, `Sticker ${emoji}`, h('span', { class: 'pick-emoji' }, emoji))))),
        actions: [{ key: 'cancel', label: 'Cancel' }]
      });
      if (!picked) return;
      const [kind, value] = [picked.slice(0, picked.indexOf(':')), picked.slice(picked.indexOf(':') + 1)];
      const ok = kind === 'shape' ? editor.addShape(value) : editor.addSticker(value);
      if (!ok) toast('That is the maximum number of layers.');
    };

    // Cuts the person out of the selected photo, saves the cut-out as a new image, and puts it exactly where
    // the person was. The original photo stays in the library, and Undo brings it back.
    cutoutBtn.addEventListener('click', async () => {
      const layer = editor.selected;
      if (layer?.type !== 'image') return;
      cutoutBtn.disabled = true;
      const stages = { loading: 'Loading the cut-out model (about 30 MB, only the first time)…', finding: 'Finding the person…', cleaning: 'Cleaning up the edges…' };
      cutoutStatus.textContent = 'Getting the photo ready…';
      try {
        const { blob, crop } = await cutOut(layer.src, { onStage: (stage) => { cutoutStatus.textContent = stages[stage]; } });
        cutoutStatus.textContent = 'Saving the cut-out…';
        const original = ctx.bundle.assets.find((a) => a.id === layer.assetId);
        const name = `${(original?.name || 'Photo').replace(/\.[a-z0-9]+$/i, '').slice(0, 60)} cut out.png`;
        const asset = await api.uploadAsset(projectId, new File([blob], name, { type: 'image/png' }));
        ctx.bundle.assets.unshift(asset);
        // The layer may have been moved, replaced or deleted while the model ran.
        const now = editor.doc.layers.find((l) => l.id === layer.id && l.src === layer.src);
        if (!now) { cutoutStatus.textContent = 'The cut-out is in your images; the photo changed while it was being made.'; return; }
        editor.replaceImage(now.id, asset, placeCutout(now, crop), { outline: now.outline?.width ? now.outline : { color: edgeOutlineColor.value, width: OUTLINE_WIDTHS.medium } });
        cutoutStatus.textContent = 'Background removed. Undo brings the photo back.';
      } catch (err) {
        cutoutStatus.textContent = '';
        toast(err.message, { error: true });
      } finally {
        cutoutBtn.disabled = false;
      }
    });

    const addImage = async () => {
      const asset = await pickAsset({ projectId, assets: ctx.bundle.assets, title: 'Add an image layer' });
      if (asset && !editor.addImage(asset)) toast('That is the maximum number of layers.');
    };
    // The background: one of your photos, one generated from a description (scenes only, never people), your photo
    // widened to 16:9, or back to the drawn colours.
    const background = async () => {
      const bg = editor.doc.background;
      const hasPhoto = bg.type === 'image';
      const photoAsset = hasPhoto ? ctx.bundle.assets.find((a) => a.id === bg.assetId) : null;
      const wide = photoAsset && Math.abs(photoAsset.width / photoAsset.height - 16 / 9) < 0.03;
      const canGenerate = Boolean(ctx.health?.imageGeneration);
      const pick = (key, label, note, { disabled = false } = {}) => h('button', {
        type: 'button', class: 'choice-tile', disabled, onclick: (e) => e.currentTarget.closest('dialog').close(key)
      }, h('strong', null, label), h('span', { class: 'small muted' }, note));
      const choice = await choose({
        title: 'Background',
        body: h('div', { class: 'stack-sm' },
          pick('photo', 'Choose a photo…', 'One of your images. Wide (16:9) photos fill it best.'),
          pick('generate', 'Generate one…', canGenerate
            ? 'Describe a scene and the image service draws it. Scenes only: never people, so the face is always your own photo.'
            : 'Off on this copy. Set IMAGE_PROVIDER=pollinations (free) or IMAGE_PROVIDER=openai (your key) to turn it on.', { disabled: !canGenerate }),
          hasPhoto ? pick('extend', 'Extend this photo to 16:9', wide ? 'It is already 16:9.' : 'Keeps the whole photo and fills the sides with a soft, blurred copy of it.', { disabled: wide || !photoAsset }) : null,
          hasPhoto && bg.previous ? pick('generated', 'Use generated colours', 'Back to the drawn background this option started with.') : null),
        actions: [{ key: 'cancel', label: 'Cancel' }]
      });
      if (choice === 'generated') editor.clearBackgroundImage();
      if (choice === 'photo') {
        const asset = await pickAsset({ projectId, assets: ctx.bundle.assets, title: 'Choose a background', hint: 'Fills the whole thumbnail; wide (16:9) photos work best.' });
        if (asset) editor.setBackgroundImage(asset);
      }
      if (choice === 'generate') await generateBackground();
      if (choice === 'extend') await extendBackground(photoAsset);
    };

    const generateBackground = async () => {
      const current = view(ctx.bundle.variants.find((x) => x.id === v.id)) || v;
      const project = ctx.bundle.project;
      const area = h('textarea', { class: 'input', rows: 3, maxlength: MAX_IMAGE_PROMPT, 'aria-label': 'Describe the background' });
      area.value = current.imagePrompt || defaultImagePrompt({ topic: project.topic, title: project.title, angleLabel: current.angleLabel });
      const warn = h('p', { class: 'status small err', 'aria-live': 'polite' });
      const check = () => { const p = peopleIn(area.value); warn.textContent = p ? `"${p}" asks for a person. Generated backgrounds are scenes only: describe a place or objects.` : ''; return !p; };
      area.addEventListener('input', check);
      const slow = /pollinations/.test(ctx.health?.imageProvider || '') ? ' The free service makes one image every 45 seconds, so it can take a minute.' : '';
      for (;;) {
        const go = await choose({
          title: 'Generate a background',
          body: h('div', { class: 'stack-sm' },
            h('p', { class: 'muted small' }, `Written from the transcript for this option; change it as you like. No people or faces: add your own photo as a layer.${slow}`),
            area, warn),
          actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'go', label: 'Generate', primary: true }]
        });
        if (go !== 'go') return;
        if (check() && area.value.trim().length >= 3) break;
        toast(warn.textContent || 'Describe the background first.', { error: true });
      }
      const ed = editor;
      toast(`Generating the background…${slow}`);
      try {
        const asset = await api.generateBackground(projectId, area.value.trim());
        ctx.bundle.assets.unshift(asset);
        if (editor !== ed) { toast('The background is in your images; you switched options while it was being made.'); return; }
        ed.setBackgroundImage(asset);
        toast('Background generated. Undo puts the previous one back.');
      } catch (err) {
        toast(err.message, { error: true });
      }
    };

    // Widens a photo to 16:9 without cropping it: the photo in the middle, a blurred, darkened copy filling the sides.
    const extendBackground = async (asset) => {
      const ed = editor;
      try {
        const img = new Image();
        img.src = asset.src;
        await img.decode();
        const W = Math.max(1280, Math.min(1920, Math.round(img.naturalHeight * 16 / 9)));
        const H = Math.round(W * 9 / 16);
        const c = document.createElement('canvas');
        c.width = W;
        c.height = H;
        const g = c.getContext('2d');
        const cover = Math.max(W / img.naturalWidth, H / img.naturalHeight) * 1.08;
        g.filter = 'blur(32px) brightness(0.7)';
        g.drawImage(img, (W - img.naturalWidth * cover) / 2, (H - img.naturalHeight * cover) / 2, img.naturalWidth * cover, img.naturalHeight * cover);
        g.filter = 'none';
        const fit = Math.min(W / img.naturalWidth, H / img.naturalHeight);
        g.drawImage(img, (W - img.naturalWidth * fit) / 2, (H - img.naturalHeight * fit) / 2, img.naturalWidth * fit, img.naturalHeight * fit);
        const blob = await new Promise((resolve) => c.toBlob(resolve, 'image/jpeg', 0.9));
        const name = `${(asset.name || 'Photo').replace(/\.[a-z0-9]+$/i, '').slice(0, 60)} 16x9.jpg`;
        const wide = await api.uploadAsset(projectId, new File([blob], name, { type: 'image/jpeg' }));
        ctx.bundle.assets.unshift(wide);
        if (editor !== ed) { toast('The widened photo is in your images; you switched options while it was being made.'); return; }
        ed.setBackgroundImage(wide);
        toast('Photo extended to 16:9. Undo puts the original back.');
      } catch (err) {
        toast(err.message || 'The photo could not be extended.', { error: true });
      }
    };

    mount(editorCard,
      h('div', { class: 'editor-tools' },
        h('h2', null, `Option ${v.slot + 1} thumbnail`),
        h('span', { class: 'chip', 'data-version': v.id }, `v${v.version}`),
        h('span', { class: 'spacer' }),
        h('p', { class: 'status', 'data-save': v.id, 'aria-live': 'polite' }, local.has(v.id) ? 'Unsaved changes' : 'Saved'),
        undoBtn, redoBtn,
        h('button', { class: 'btn small', type: 'button', onclick: () => showHistory(v.id) }, 'History')),
      h('div', { class: 'editor-tools editor-add', role: 'toolbar', 'aria-label': 'Add to the thumbnail' },
        h('button', { class: 'btn small primary', type: 'button', onclick: chooseTemplate }, 'Templates'),
        h('button', { class: 'btn small', type: 'button', onclick: () => { if (!editor.addText({ font: ctx.bundle.project.brand?.font || 'display', color: ctx.bundle.project.brand?.textColor || '#ffffff' })) toast('That is the maximum number of layers.'); } }, 'Add text'),
        h('button', { class: 'btn small', type: 'button', onclick: addImage }, 'Add image'),
        h('button', { class: 'btn small', type: 'button', onclick: addShapeOrSticker }, 'Shapes & stickers'),
        h('button', { class: 'btn small', type: 'button', onclick: background }, 'Background')),
      h('div', { class: 'editor-body' },
        h('div', null,
          h('div', { class: 'editor-stage' }, canvas),
          h('p', { class: 'faint small', style: { marginTop: '6px' } }, 'Drag a layer to move it; it snaps to the edges, the centre and other layers (hold Alt to drag freely). Drag the blue corner to resize. Arrow keys nudge (Shift for bigger steps), Ctrl+D duplicates, Delete removes.')),
        h('div', { class: 'stack-sm' },
          h('h3', null, 'Layers'), layerList,
          h('div', { class: 'row wrap' }, forwardBtn, backBtn, duplicateBtn, removeBtn))),
      props, textFx, shapeProps, turnProps, imageProps);
    editor.load(v.layers);
  }

  async function showHistory(id) {
    await flush(id);
    let versions;
    try { versions = await api.versions(id); } catch (err) { toast(err.message, { error: true }); return; }
    const current = ctx.bundle.variants.find((x) => x.id === id).version;
    let chosen = current;
    const picked = await choose({
      title: 'Version history',
      body: h('div', { class: 'stack-sm', style: { maxHeight: '50vh', overflow: 'auto' } }, versions.map((ver) => h('label', { class: 'segment row', style: { alignItems: 'flex-start' } },
        h('input', { type: 'radio', name: 'version', value: ver.version, checked: ver.version === current, onchange: () => { chosen = ver.version; } }),
        h('div', null,
          h('strong', null, `v${ver.version}`), h('span', { class: 'faint small' }, ` · ${ver.source} · ${timeAgo(ver.createdAt)}${ver.version === current ? ' · current' : ''}`),
          h('div', null, ver.title), h('div', { class: 'muted small' }, `Thumbnail: ${ver.thumbnailText}`))))),
      actions: [{ key: 'cancel', label: 'Close' }, { key: 'restore', label: 'Restore selected', primary: true }]
    });
    if (picked !== 'restore' || chosen === current) return;
    try {
      const restored = await api.restore(id, chosen);
      ctx.replaceVariant(restored);
      local.delete(id);
      toast(`Restored v${chosen} as v${restored.version}.`);
      renderOptions();
      renderEditor();
      recheck();
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  // ---------- verdicts on flags ----------
  // Keys are hashes of a flag's field, rule and matched words; they are computed here so the words never leave the page.
  const keyCache = new Map(); // "field|code|match" -> key
  const verdicts = new Map(); // variantId -> Map(key -> { verdict, reason }), loaded on first look
  const flagId = (f) => `${f.field}|${f.code}|${f.match}`;
  // This person's "not a problem" count per rule, and the "check this" rules they quieted. Loaded once per visit.
  let rules = null;
  const isQuiet = (f) => f.severity === 'warning' && Boolean(rules?.quiet.includes(f.code));

  function loadRules() {
    rules = { wrong: {}, quiet: [] };
    api.flagRules().then((r) => { rules = r; renderInspector(); }).catch(() => {}); // optional, like verdicts
  }

  function ensureVerdicts(v, flags) {
    if (!rules) loadRules();
    const missing = flags.filter((f) => !keyCache.has(flagId(f)));
    if (missing.length) {
      Promise.all(missing.map(async (f) => keyCache.set(flagId(f), await flagKey(f)))).then(() => renderInspector());
    }
    if (!verdicts.has(v.id)) {
      verdicts.set(v.id, new Map());
      api.flagFeedback(v.id).then((list) => {
        verdicts.set(v.id, new Map(list.map((x) => [x.key, { verdict: x.verdict, reason: x.reason }])));
        renderInspector();
      }).catch(() => {}); // verdicts are optional; the checks work without them
    }
  }

  async function saveVerdict(v, f, verdict, reason = null) {
    const key = keyCache.get(flagId(f));
    if (!key) return false;
    try {
      await api.setFlagFeedback(v.id, { key, code: f.code, severity: f.severity, verdict, reason });
      const mine = verdicts.get(v.id);
      if (verdict) mine.set(key, { verdict, reason }); else mine.delete(key);
      rules = await api.flagRules().catch(() => rules);
      renderInspector();
      return true;
    } catch (err) {
      toast(err.message, { error: true });
      return false;
    }
  }

  async function setVerdict(v, f, verdict) {
    const current = verdicts.get(v.id)?.get(keyCache.get(flagId(f)))?.verdict;
    const next = current === verdict ? null : verdict; // pressing the same button again clears it
    if (await saveVerdict(v, f, next) && next) {
      toast(next === 'fair' ? 'Noted: a fair flag.' : 'Noted: not a problem. It still shows, so you can decide. Say why below if you like.');
    }
  }

  async function setReason(v, f, reason) {
    const current = verdicts.get(v.id)?.get(keyCache.get(flagId(f)))?.reason;
    await saveVerdict(v, f, 'wrong', current === reason ? null : reason);
  }

  async function setQuiet(code, quiet) {
    try {
      rules = await api.setQuietRule(code, quiet);
      toast(quiet ? `Quieted: ${QUIETABLE[code]}. They now sit under "Quieted" at the bottom.` : `Back on: ${QUIETABLE[code]}.`);
      renderInspector();
    } catch (err) {
      toast(err.message, { error: true });
    }
  }

  function verdictButtons(v, f) {
    if (f.severity === 'info') return null;
    const key = keyCache.get(flagId(f));
    const current = key ? verdicts.get(v.id)?.get(key) : undefined;
    const btn = (verdict, label) => h('button', { class: 'btn small verdict-btn', type: 'button', 'aria-pressed': String(current?.verdict === verdict),
      disabled: !key, onclick: () => setVerdict(v, f, verdict) }, label);
    const wrong = current?.verdict === 'wrong';
    const times = rules?.wrong[f.code] || 0;
    return h('div', { class: 'stack-sm' },
      h('div', { class: 'verdict', role: 'group', 'aria-label': 'Was this flag right?' },
        h('span', { class: 'faint small' }, 'Was this right?'), btn('fair', 'Fair'), btn('wrong', 'Not a problem')),
      wrong ? h('div', { class: 'verdict reasons', role: 'group', 'aria-label': 'Why is it not a problem?' },
        h('span', { class: 'faint small' }, 'Why? (optional)'),
        Object.entries(REASONS).map(([k, label]) => h('button', { class: 'chip-btn', type: 'button', 'aria-pressed': String(current.reason === k),
          onclick: () => setReason(v, f, k) }, label))) : null,
      wrong && f.severity === 'warning' && QUIETABLE[f.code] && times >= QUIET_AFTER && !isQuiet(f)
        ? h('div', { class: 'verdict' },
          h('span', { class: 'faint small' }, `You've said "Not a problem" to this rule ${times} times.`),
          h('button', { class: 'linklike small', type: 'button', onclick: () => setQuiet(f.code, true) }, 'Quiet this rule for me'))
        : null);
  }

  /** Quieted "check this" flags, folded away with a way to turn each rule back on. */
  function quietedSection(quieted) {
    if (!quieted.length) return null;
    const codes = [...new Set(quieted.map((f) => f.code))];
    return h('details', { class: 'quieted' },
      h('summary', { class: 'small muted' }, `Quieted (${quieted.length}): rules you turned off for yourself`),
      h('div', { class: 'stack-sm' },
        quieted.map((f) => h('div', { class: 'flag info' }, h('div', { class: 'where' }, `${f.field} · quieted`), h('p', null, f.message))),
        codes.map((c) => h('div', { class: 'verdict' }, h('span', { class: 'small' }, QUIETABLE[c]),
          h('button', { class: 'btn small', type: 'button', onclick: () => setQuiet(c, false) }, 'Turn back on')))));
  }

  // ---------- inspector ----------
  function applyFix(v, flag) {
    if (flag.field === 'title') {
      const next = applySuggestion(v.title, flag.suggestion);
      const ta = optionsGrid.querySelector(`[data-card="${v.id}"] textarea`);
      if (ta && next) { ta.value = next; ta.dispatchEvent(new Event('input')); }
      return;
    }
    const layer = v.layers.layers.find((l) => applySuggestion(l.text, flag.suggestion) !== null);
    if (layer && editor) editor.update(layer.id, { text: applySuggestion(layer.text, flag.suggestion) });
  }

  function renderInspector() {
    const v = view(ctx.bundle.variants.find((x) => x.id === selectedId));
    if (!v || !v.version) {
      mount(ctx.inspector, h('div', { class: 'inspector-inner stack' }, h('h3', null, 'Promise check'),
        h('p', { class: 'muted' }, 'Select an option to see what it promises and where the video backs it up.')));
      return;
    }
    const r = review[v.id] || { flags: [], evidence: [], coverage: { found: [], missing: [], ratio: 1 }, counts: { error: 0, warning: 0, info: 0 } };
    const segIndex = new Map(segments().map((s) => [s.id, s]));
    const highlightTerms = [...new Set([...r.coverage.found, ...r.evidence.flatMap((e) => e.terms)])];
    const shown = [...new Set([...focusSegments, ...r.evidence.map((e) => e.segmentId), ...(v.evidenceSegmentIds || [])])].filter((id) => segIndex.has(id));

    const evLink = (id) => {
      const s = segIndex.get(id);
      return h('button', { class: 'ev-link', type: 'button', title: s?.text.slice(0, 120),
        onclick: () => { focusSegments = [id]; renderInspector(); ctx.inspector.querySelector(`[data-seg="${id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } },
      s?.start != null ? formatTimestamp(s.start) : id);
    };

    const order = { error: 0, warning: 1, info: 2 };
    const all = [...r.flags].sort((a, b) => order[a.severity] - order[b.severity]);
    ensureVerdicts(v, all.filter((f) => f.severity !== 'info'));
    const flags = all.filter((f) => !isQuiet(f));
    const quieted = all.filter(isQuiet);
    const toReview = r.counts.warning - quieted.length;

    mount(ctx.inspector, h('div', { class: 'inspector-inner stack' },
      h('div', { class: 'stack-sm' },
        h('h3', null, `Option ${v.slot + 1} · ${v.angleLabel}`),
        r.counts.error || toReview
          ? h('p', null, h('strong', null, [r.counts.error && `${r.counts.error} unsupported`, toReview && `${toReview} to review`].filter(Boolean).join(' · ')))
          : h('p', { class: r.thin ? 'muted' : 'summary-ok' }, r.thin ? 'This video has too little speech to check. Compare the title and thumbnail with the video yourself.'
            : quieted.length ? 'Nothing to review, apart from rules you quieted.' : 'Every promise here is backed by the transcript.'),
        h('p', { class: 'muted small' }, `${r.coverage.found.length} of ${r.coverage.found.length + r.coverage.missing.length} key title words come up in the video.`)),
      flags.length ? h('div', { class: 'stack-sm' }, flags.map((f) => h('div', { class: `flag ${f.severity}` },
        h('div', { class: 'where' }, `${f.field} · ${f.severity === 'error' ? 'unsupported' : f.severity === 'warning' ? 'check this' : 'note'}`),
        h('p', null, f.message),
        (f.suggestion || f.evidence?.length) ? h('div', { class: 'actions' },
          f.suggestion ? h('button', { class: 'btn small primary', type: 'button', onclick: () => applyFix(v, f) }, `Apply: ${f.suggestion.text}`) : null,
          (f.evidence || []).map(evLink)) : null,
        verdictButtons(v, f)))) : null,
      quietedSection(quieted),
      v.rationale ? h('div', { class: 'stack-sm' }, h('h3', null, 'Why this framing'), h('p', { class: 'muted' }, v.rationale)) : null,
      v.references?.length ? h('div', { class: 'stack-sm' }, h('h3', null, 'Shaped by'),
        h('p', { class: 'muted small' }, 'Reference videos linked to the brief when this version was generated. They inform structure only; every fact is checked against your transcript.'),
        h('ul', { class: 'lineage' }, v.references.map(lineageItem))) : null,
      v.lessons?.length ? h('div', { class: 'stack-sm' }, h('h3', null, 'Lessons applied'),
        h('p', { class: 'muted small' }, 'Your lessons linked to the brief when this version was generated. They steer framing; they are not facts.'),
        h('ul', { class: 'lineage' }, v.lessons.map((l) => h('li', null, h('a', { href: `#/insights?lesson=${l.id}` }, l.text), h('span', { class: 'faint small' }, ` · ${l.observedOn}`))))) : null,
      h('div', { class: 'stack-sm' },
        h('h3', null, 'Evidence from the transcript'),
        shown.length
          ? shown.map((id) => {
            const s = segIndex.get(id);
            return h('div', { class: `segment${focusSegments.includes(id) ? ' hl' : ''}`, 'data-seg': id },
              h('span', { class: 'ts' }, s.start != null ? formatTimestamp(s.start) : s.id), highlight(s.text, highlightTerms));
          })
          : h('p', { class: 'muted small' }, 'No passage in the transcript matches this title. That usually means it promises something the video doesn\'t cover.')),
      h('p', { class: 'faint small' }, `Generated by ${v.provider}. Checks are rule-based and run on your device and again on export.`)));
  }

  // ---------- lifecycle ----------
  async function reload() {
    await ctx.loadBundle(projectId);
    if (disposed) return;
    if (!ctx.bundle.variants.some((v) => v.id === selectedId)) selectedId = null;
    if (!selectedId) selectedId = ctx.bundle.variants.find((v) => v.version > 0)?.id || null;
    mount(headerEl, ctx.projectHeader('package'));
    renderJob();
    review = reviewPackage(ready(), segments(), { references: ctx.bundle.references, signatures, format: ctx.bundle.project.format });
    renderOptions();
    renderEditor();
    renderInspector();
    ctx.refreshProjects();
  }

  const onKey = (e) => {
    if (!editor || !(e.ctrlKey || e.metaKey) || /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); editor.undo(); } else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); editor.redo(); }
  };
  document.addEventListener('keydown', onKey);

  selectedId = ctx.bundle.variants.find((v) => v.version > 0)?.id || null;
  review = reviewPackage(ready(), segments(), { references: ctx.bundle.references, signatures, format: ctx.bundle.project.format });
  renderJob();
  renderOptions();
  renderEditor();
  renderInspector();
  if (activeJob()) poll(activeJob().id); // resume progress after a reload

  const dispose = async () => {
    disposed = true;
    clearTimeout(pollTimer);
    clearTimeout(recheckTimer);
    document.removeEventListener('keydown', onKey);
    await flushAll();
  };
  // The router saves first and asks before leaving if a save failed; the page stays usable if they stay.
  dispose.save = flushAll;
  return dispose;
}
