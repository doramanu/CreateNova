// Image library: upload and pick a project's images.
import { api } from './api.js';
import { h, mount, toast } from './dom.js';

export const ACCEPT = 'image/png,image/jpeg,image/webp';
const MAX_BYTES = 8 * 1024 * 1024;

/** Uploads files one by one; reports each failure and returns the ones that worked. */
export async function uploadFiles(projectId, files) {
  const done = [];
  for (const file of files) {
    if (!ACCEPT.split(',').includes(file.type)) { toast(`${file.name}: use PNG, JPEG or WebP.`, { error: true }); continue; }
    if (file.size > MAX_BYTES) { toast(`${file.name} is larger than 8 MB.`, { error: true }); continue; }
    try {
      done.push(await api.uploadAsset(projectId, file));
    } catch (err) {
      toast(`${file.name}: ${err.message}`, { error: true });
    }
  }
  return done;
}

export function assetTile(asset, { onclick, selected = false, actions = null } = {}) {
  return h('div', { class: `asset-tile${selected ? ' selected' : ''}` },
    h('button', { type: 'button', class: 'asset-thumb', onclick, 'aria-pressed': selected ? 'true' : null, title: asset.name || 'Image' },
      h('img', { src: asset.src, alt: asset.name || 'Uploaded image', loading: 'lazy' })),
    h('div', { class: 'asset-meta' }, h('span', null, `${asset.width}×${asset.height}`), actions));
}

/** Modal picker. Resolves to the chosen asset, or null. Newly uploaded images are added to `assets` in place. */
export function pickAsset({ projectId, assets, title = 'Choose an image', hint }) {
  return new Promise((resolve) => {
    let chosen = null;
    const grid = h('div', { class: 'asset-grid' });
    const status = h('p', { class: 'status', 'aria-live': 'polite' });

    const render = () => mount(grid, assets.length
      ? assets.map((a) => assetTile(a, { onclick: () => { chosen = a; dlg.close('pick'); } }))
      : h('p', { class: 'muted small' }, 'No images yet. Upload your photo, a product shot or a cut-out PNG.'));

    const input = h('input', { type: 'file', accept: ACCEPT, multiple: true, class: 'sr-only', id: 'asset-upload',
      onchange: async (e) => {
        const files = [...e.target.files];
        e.target.value = '';
        status.textContent = `Uploading ${files.length} image${files.length > 1 ? 's' : ''}…`;
        const added = await uploadFiles(projectId, files);
        assets.unshift(...added.reverse());
        status.textContent = added.length ? `Added ${added.length}.` : '';
        render();
      } });

    const dlg = h('dialog', { 'aria-labelledby': 'asset-dlg-title', class: 'wide' },
      h('div', { class: 'dlg-body stack' },
        h('div', { class: 'row' }, h('h2', { id: 'asset-dlg-title' }, title), h('span', { class: 'spacer' }),
          h('label', { class: 'btn small primary', for: 'asset-upload' }, 'Upload…'), input),
        hint ? h('p', { class: 'muted small' }, hint) : null,
        grid, status),
      h('div', { class: 'dlg-foot' }, h('button', { class: 'btn', type: 'button', onclick: () => dlg.close('cancel') }, 'Cancel')));
    dlg.addEventListener('close', () => { resolve(chosen); dlg.remove(); });
    render();
    document.body.append(dlg);
    dlg.showModal();
  });
}
