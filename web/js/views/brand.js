import { api } from '../api.js';
import { h, mount, toast, debounce, choose, icon } from '../dom.js';
import { renderDoc } from '../render.js';
import { pickAsset, uploadFiles, assetTile, ACCEPT } from '../assets.js';
import { applyBrand, defaultLayerDoc, proceduralBackground, brandPalette, FONT_STYLES, DEFAULT_BRAND, DEFAULT_PALETTES } from '/shared/layers.js';
import { ANGLES } from '/shared/angles.js';

const SAMPLE_TEXT = { outcome: 'NO MORE ECHO', problem: 'TOO FAR AWAY', proof: '3 MICS TESTED' };
const FORMATS = 'PNG, JPEG or WebP · up to 8 MB';

/** Dark or light ink for text on a colour swatch, whichever reads better. */
function inkOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lin = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = 0.2126 * lin(n >> 16 & 255) + 0.7152 * lin(n >> 8 & 255) + 0.0722 * lin(n & 255);
  return (1.05 / (L + 0.05)) >= ((L + 0.05) / 0.0601) ? '#ffffff' : '#06101f';
}

export async function render(ctx) {
  const project = ctx.bundle.project;
  const assets = [...ctx.bundle.assets];
  let brand = { ...DEFAULT_BRAND, ...project.brand };
  const status = h('p', { class: 'status', 'aria-live': 'polite' }, 'Saved');

  // Only real edits are saved: just visiting the page must not bump the project's "updated" time or
  // overwrite a brand saved from another tab. `edits` counts changes, so a reply that arrives after a newer
  // edit doesn't put the older brand back.
  let dirty = false;
  let edits = 0;
  let saving = Promise.resolve();
  const save = debounce(() => {
    if (!dirty) return saving;
    dirty = false;
    const sent = edits;
    status.textContent = 'Saving…';
    status.dataset.unsaved = 'true';
    saving = saving.then(async () => {
      try {
        ctx.bundle = await api.updateProject(project.id, { brand });
        if (edits !== sent) return; // newer edits are queued; their save reports
        brand = { ...DEFAULT_BRAND, ...ctx.bundle.project.brand };
        status.textContent = 'Saved';
        status.className = 'status';
        status.dataset.unsaved = 'false';
        ctx.markSaved();
      } catch (err) {
        dirty = true;
        status.textContent = `Not saved: ${err.message}`;
        status.className = 'status err';
        status.dataset.unsaved = 'true';
      }
    });
    return saving;
  }, 500);

  const update = (patch) => {
    edits++;
    dirty = true;
    brand = { ...brand, ...patch };
    status.textContent = 'Unsaved changes';
    status.dataset.unsaved = 'true';
    renderPreview();
    renderControls();
    save();
  };

  // ---------- preview: the first option large, the other two beside each other under it ----------
  const preview = h('div', { class: 'bk-previews' });
  function renderPreview() {
    mount(preview, ANGLES.map((angle, i) => {
      const doc = applyBrand(defaultLayerDoc({ thumbnailText: SAMPLE_TEXT[angle.key], background: proceduralBackground(900 + i, DEFAULT_PALETTES[angle.key]) }), brand, angle.key);
      const canvas = h('canvas', { width: 640, height: 360, class: 'preview-canvas', 'aria-label': `${angle.label} option with this brand kit` });
      renderDoc(canvas, doc, { onImageLoad: () => renderDoc(canvas, doc) });
      return h('figure', { class: `preview${i === 0 ? ' bk-hero' : ''}` }, canvas, h('figcaption', { class: 'muted small' }, `${angle.label}${brand.palette ? '' : ' · default colours'}`));
    }));
  }

  // ---------- controls ----------
  const controls = h('div', { class: 'bk-sections' });

  // A colour shown as its hex value; the whole chip is the (invisible) colour input, so a click opens the picker.
  const swatch = (label, value, onchange, cls = '') => h('label', { class: `bk-swatch ${cls}`, style: { background: value, color: inkOn(value) } },
    h('span', { class: 'bk-hex' }, value.toUpperCase()), icon('edit'),
    h('input', { type: 'color', value, 'aria-label': `${label} colour, ${value.toUpperCase()}`, onchange: (e) => onchange(e.target.value) }));

  const colourField = (label, value, onchange) => h('div', { class: 'bk-colour-field' },
    h('span', { class: 'bk-sub', 'aria-hidden': 'true' }, label),
    h('label', { class: 'bk-colour-box' },
      h('span', { class: 'bk-dot', style: { background: value } }),
      h('span', { class: 'bk-hex' }, value.toUpperCase()), icon('edit'),
      h('input', { type: 'color', value, 'aria-label': `${label}, ${value.toUpperCase()}`, onchange: (e) => onchange(e.target.value) })));

  function renderControls() {
    const ownColours = Boolean(brand.palette);
    const palette = brand.palette || brandPalette({ palette: null }, 'outcome');
    mount(controls,
      h('section', { class: 'bk-section', 'aria-labelledby': 'bk-colours-h' },
        h('h3', { id: 'bk-colours-h' }, 'Brand colours'),
        h('p', { class: 'bk-hint' }, ownColours ? 'Your palette. Click a swatch to change it.' : 'Each option gets a different colour set. Choose "My brand colours" to use your own.'),
        h('div', { class: 'seg bk-seg', role: 'group', 'aria-label': 'Background colours' },
          h('button', { type: 'button', 'aria-pressed': String(!ownColours), onclick: () => update({ palette: null }) }, 'A different colour per option'),
          h('button', { type: 'button', 'aria-pressed': String(ownColours), onclick: () => update({ palette: [...palette] }) }, 'My brand colours')),
        ownColours ? h('div', { class: 'bk-swatches' },
          ['Base', 'Accent', 'Highlight'].map((label, i) => h('div', { class: 'bk-swatch-wrap' },
            swatch(label, brand.palette[i], (v) => { const p = [...brand.palette]; p[i] = v; update({ palette: p }); }),
            h('span', { class: 'bk-swatch-name', 'aria-hidden': 'true' }, label)))) : null),
      h('div', { class: 'bk-colour-row' },
        colourField('Text colour', brand.textColor, (v) => update({ textColor: v })),
        colourField('Outline colour', brand.strokeColor, (v) => update({ strokeColor: v }))),
      h('section', { class: 'bk-section', 'aria-labelledby': 'bk-font-h' },
        h('h3', { id: 'bk-font-h' }, 'Text style'),
        h('p', { class: 'bk-hint' }, 'The lettering for the thumbnail text.'),
        h('div', { class: 'font-options' }, Object.entries(FONT_STYLES).map(([key, f]) => h('button', {
          type: 'button', class: 'font-option', 'aria-pressed': String(brand.font === key), onclick: () => update({ font: key })
        },
        h('span', { class: 'bk-aa', style: { fontFamily: f.stack, fontWeight: String(f.weight) } }, 'Aa'),
        h('span', { class: 'bk-font-name' }, f.label),
        brand.font === key ? h('span', { class: 'bk-check' }, icon('check')) : null)))),
      h('section', { class: 'bk-section', 'aria-labelledby': 'bk-face-h' },
        h('h3', { id: 'bk-face-h' }, 'Face photo'),
        h('p', { class: 'bk-hint' }, 'Added to new options on the right, behind the text. A PNG with a transparent background looks best.'),
        h('div', { class: 'bk-face' },
          brand.face
            ? h('img', { src: brand.face.src, alt: 'Face used in thumbnails', class: 'face-thumb' })
            : h('div', { class: 'bk-face-empty', 'aria-hidden': 'true' }, icon('user')),
          h('div', { class: 'bk-face-actions' },
            brand.face
              ? h('div', { class: 'row wrap' },
                h('button', { class: 'btn', type: 'button', onclick: chooseFace }, icon('upload'), 'Replace photo'),
                h('button', { class: 'btn ghost', type: 'button', onclick: () => update({ face: null }) }, 'Remove'))
              : h('button', { class: 'btn', type: 'button', onclick: chooseFace }, icon('upload'), 'Choose a photo…'),
            h('p', { class: 'bk-hint' }, FORMATS)))));
  }

  async function chooseFace() {
    const asset = await pickAsset({ projectId: project.id, assets, title: 'Choose your face photo', hint: 'Tip: remove the background first (many phone gallery apps can) so only you appear.' });
    renderLibrary();
    if (asset) update({ face: { assetId: asset.id, src: asset.src, width: asset.width, height: asset.height } });
  }

  // ---------- apply to existing options ----------
  async function applyToOptions() {
    const ready = ctx.bundle.variants.filter((v) => v.version > 0);
    if (!ready.length) { toast('No options yet. New options will use the brand kit automatically.'); return; }
    const ok = await choose({
      title: 'Apply the brand kit to all options?',
      body: h('p', null, 'Colours, text style and your face are applied to each option. Wording and positions stay as they are, and each option keeps its previous version in History.'),
      actions: [{ key: 'cancel', label: 'Cancel' }, { key: 'apply', label: `Apply to ${ready.length} option${ready.length > 1 ? 's' : ''}`, primary: true }]
    });
    if (!ok) return;
    await save.flush();
    let applied = 0;
    for (const v of ready) {
      try {
        const saved = await api.saveVariant(v.id, { baseVersion: v.version, layers: applyBrand(v.layers, brand, v.angle) });
        ctx.replaceVariant(saved);
        applied++;
      } catch (err) {
        toast(`Option ${v.slot + 1}: ${err.message}`, { error: true });
      }
    }
    if (applied) toast(`Brand applied to ${applied} option${applied > 1 ? 's' : ''}.`);
  }

  // ---------- image library ----------
  const library = h('div', { class: 'asset-grid' });
  function renderLibrary() {
    mount(library, assets.length ? assets.map((a) => assetTile(a, {
      selected: brand.face?.assetId === a.id,
      actions: h('button', { class: 'btn ghost small danger', type: 'button', 'aria-label': `Delete ${a.name || 'image'}`, onclick: async () => {
        try {
          await api.deleteAsset(a.id);
          assets.splice(assets.indexOf(a), 1);
          renderLibrary();
        } catch (err) { toast(err.message, { error: true }); }
      } }, 'Delete')
    })) : h('p', { class: 'muted small' }, 'Images you upload here can be used as your face, as layers, or as a thumbnail background.'));
  }
  const libraryInput = h('input', { type: 'file', accept: ACCEPT, multiple: true, class: 'sr-only', id: 'library-upload',
    onchange: async (e) => {
      const files = [...e.target.files];
      e.target.value = '';
      const added = await uploadFiles(project.id, files);
      assets.unshift(...added.reverse());
      renderLibrary();
      if (added.length) toast(`Uploaded ${added.length} image${added.length > 1 ? 's' : ''}.`);
    } });

  mount(ctx.main, h('div', { class: 'main-inner brand-page' },
    ctx.projectHeader('brand'),
    h('div', { class: 'bk-layout' },
      h('section', { class: 'card bk-card', 'aria-labelledby': 'bk-h' },
        h('h2', { id: 'bk-h' }, 'Brand kit'),
        h('p', { class: 'bk-lead' }, 'Your look, applied to every option CreateNova generates for this video.'),
        controls),
      h('section', { class: 'card bk-card', 'aria-labelledby': 'bk-preview-h' },
        h('h2', { id: 'bk-preview-h' }, 'Live thumbnail preview'),
        h('p', { class: 'bk-lead' }, 'Real 16:9 previews of the three options, drawn with your current brand settings.'),
        preview,
        h('div', { class: 'bk-apply' },
          h('div', { class: 'bk-apply-text' },
            h('strong', null, 'New options'),
            h('span', { class: 'bk-hint' }, 'Use this brand kit automatically.')),
          status,
          h('button', { class: 'btn primary', type: 'button', onclick: applyToOptions }, icon('copy'), 'Apply to existing options')),
        h('details', { class: 'bk-how' },
          h('summary', null, 'How the brand kit works'),
          h('ul', null,
            h('li', null, 'New options use it automatically.'),
            h('li', null, 'With your own colours, each option still gets a different arrangement of them, so a test compares framings and not three identical looks.'),
            h('li', null, '"Apply to existing options" restyles colours, text and face only. Your wording and layout are kept, and the previous look stays in History.'),
            h('li', null, 'Styles use fonts installed on almost every computer, so what you export matches what you see.')))),
      h('section', { class: 'card bk-card bk-library', 'aria-labelledby': 'bk-lib-h' },
        h('div', { class: 'row' }, h('h2', { id: 'bk-lib-h' }, 'Image library'), h('span', { class: 'spacer' }),
          h('label', { class: 'btn small primary', for: 'library-upload' }, icon('upload'), 'Upload…'), libraryInput),
        h('p', { class: 'muted small' }, 'PNG, JPEG or WebP, up to 8 MB. Files are checked by their contents, not their names.'),
        library))));

  renderPreview();
  renderControls();
  renderLibrary();
  return async () => { await save.flush(); await saving; };
}
