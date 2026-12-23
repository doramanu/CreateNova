// The thumbnail is stored as a layer document, independent of any rendered image.
// The browser renders it to a canvas; the server only validates it.

export const THUMB_W = 1280;
export const THUMB_H = 720;
export const MAX_LAYERS = 12;
export const MAX_LAYER_TEXT = 80;
const HEX = /^#[0-9a-f]{6}$/i;

export const DEFAULT_PALETTES = {
  outcome: ['#0b3d3a', '#14806f', '#f4d35e'],
  problem: ['#3a0d12', '#b3261e', '#ffb4a8'],
  proof: ['#111827', '#3730a3', '#a5b4fc'],
  custom: ['#1f2937', '#4b5563', '#e5e7eb']
};

export function proceduralBackground(seed, palette) {
  return { type: 'procedural', seed: seed >>> 0, palette: palette.slice(0, 3), baseColor: palette[0] };
}

export function textLayer(id, text, overrides = {}) {
  return {
    id, type: 'text', text: String(text).slice(0, MAX_LAYER_TEXT),
    x: 72, y: 430, w: 1136, fontSize: 116, weight: 900, align: 'left',
    color: '#ffffff', stroke: { color: '#000000', width: 10 },
    ...overrides
  };
}

export function defaultLayerDoc({ thumbnailText, background }) {
  return { width: THUMB_W, height: THUMB_H, background, layers: [textLayer('t1', thumbnailText)] };
}

export function thumbnailTextOf(doc) {
  return (doc?.layers || []).filter((l) => l.type === 'text').map((l) => l.text.trim()).filter(Boolean).join(' ');
}

/** Returns a list of problems; empty means the document is safe to store and render. */
export function validateLayerDoc(doc) {
  const errors = [];
  if (!doc || typeof doc !== 'object') return ['layers must be an object'];
  if (doc.width !== THUMB_W || doc.height !== THUMB_H) errors.push(`canvas must be ${THUMB_W}x${THUMB_H}`);
  const bg = doc.background;
  if (!bg || !['procedural', 'image'].includes(bg.type)) errors.push('background.type must be procedural or image');
  else if (bg.type === 'procedural') {
    if (!Array.isArray(bg.palette) || bg.palette.length < 2 || !bg.palette.every((c) => HEX.test(c))) errors.push('background.palette needs 2-3 hex colours');
    if (!Number.isInteger(bg.seed)) errors.push('background.seed must be an integer');
  } else if (typeof bg.src !== 'string' || !/^\/assets\/[a-z0-9-]+\.(png|jpe?g|webp)$/i.test(bg.src)) {
    errors.push('background.src must point at an uploaded or generated asset');
  }
  if (!Array.isArray(doc.layers)) return [...errors, 'layers.layers must be an array'];
  if (doc.layers.length > MAX_LAYERS) errors.push(`at most ${MAX_LAYERS} layers`);
  const ids = new Set();
  doc.layers.forEach((l, i) => {
    const at = `layer ${i + 1}`;
    if (l?.type !== 'text') { errors.push(`${at}: only text layers are supported`); return; }
    if (typeof l.id !== 'string' || !/^[a-z0-9_-]{1,24}$/i.test(l.id) || ids.has(l.id)) errors.push(`${at}: id must be unique`);
    ids.add(l.id);
    if (typeof l.text !== 'string' || l.text.length > MAX_LAYER_TEXT) errors.push(`${at}: text must be at most ${MAX_LAYER_TEXT} characters`);
    for (const k of ['x', 'y']) if (!Number.isFinite(l[k]) || l[k] < -THUMB_W || l[k] > THUMB_W * 2) errors.push(`${at}: ${k} out of range`);
    if (!Number.isFinite(l.w) || l.w < 40 || l.w > THUMB_W * 2) errors.push(`${at}: width out of range`);
    if (!Number.isFinite(l.fontSize) || l.fontSize < 12 || l.fontSize > 400) errors.push(`${at}: fontSize must be 12-400`);
    if (!HEX.test(l.color)) errors.push(`${at}: color must be a hex colour`);
    if (l.stroke && (!HEX.test(l.stroke.color) || !(l.stroke.width >= 0 && l.stroke.width <= 40))) errors.push(`${at}: invalid stroke`);
    if (!['left', 'center', 'right'].includes(l.align)) errors.push(`${at}: align must be left, center or right`);
  });
  return errors;
}

// WCAG relative luminance contrast, used by the readability check.
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
