// The thumbnail is stored as a layer document, independent of any rendered image.
// The browser renders it to a canvas; the server only validates it.

export const THUMB_W = 1280;
export const THUMB_H = 720;
export const MAX_LAYERS = 20;
export const MAX_LAYER_TEXT = 80;
// An outline and a glow around a cut-out photo: the look of most creator thumbnails.
export const MAX_OUTLINE = 40;
export const MAX_GLOW = 80;
export const OUTLINE_WIDTHS = { none: 0, thin: 6, medium: 12, thick: 20 };
export const GLOW_SIZES = { none: 0, soft: 24, strong: 48 };
const HEX = /^#[0-9a-f]{6}$/i;
const ASSET_SRC = /^\/assets\/[a-z0-9-]+\.(png|jpe?g|webp)$/i;

export const DEFAULT_PALETTES = {
  outcome: ['#0b3d3a', '#14806f', '#f4d35e'],
  problem: ['#3a0d12', '#b3261e', '#ffb4a8'],
  proof: ['#111827', '#3730a3', '#a5b4fc'],
  custom: ['#1f2937', '#4b5563', '#e5e7eb']
};

/**
 * Font styles are named, not free-form, so every export renders with a font that is there: either one the machine
 * is known to have, or one CreateNova serves itself (`family`, from web/fonts, all SIL Open Font License).
 */
export const FONT_STYLES = {
  display: { label: 'Heavy', stack: '"Arial Black", "Segoe UI Black", Impact, system-ui, sans-serif', weight: 900 },
  condensed: { label: 'Condensed', stack: 'Impact, Haettenschweiler, "Arial Narrow Bold", "Arial Narrow", sans-serif', weight: 400 },
  rounded: { label: 'Friendly', stack: '"Trebuchet MS", "Segoe UI", system-ui, sans-serif', weight: 800 },
  anton: { label: 'Anton', family: 'Anton', stack: 'Anton, Impact, "Arial Narrow Bold", sans-serif', weight: 400 },
  bebas: { label: 'Bebas Neue', family: 'Bebas Neue', stack: '"Bebas Neue", Impact, "Arial Narrow Bold", sans-serif', weight: 400 },
  montserrat: { label: 'Montserrat Black', family: 'Montserrat', stack: 'Montserrat, "Arial Black", system-ui, sans-serif', weight: 900 },
  bangers: { label: 'Bangers', family: 'Bangers', stack: 'Bangers, Impact, "Comic Sans MS", sans-serif', weight: 400 }
};

// Text that pops: highlighted words, a box behind the text, a shadow or glow, and a slight tilt.
export const TEXT_EFFECTS = ['soft', 'hard', 'glow', 'none']; // no effect field means 'soft', the original look
export const BOX_STYLES = ['block', 'lines'];
export const MAX_TILT = 20;
const MAX_WORDS = 40;

/** The words of a text layer, numbered the way `highlight.words` counts them. */
export const textWords = (text) => String(text).split(/\s+/).filter(Boolean);

/**
 * Keeps the same words highlighted after the text is edited: a word still in its place keeps its highlight, and
 * a highlighted word that moved is found again. Words that are gone lose theirs.
 */
export function remapHighlight(before, after, indexes) {
  const oldWords = textWords(before);
  const newWords = textWords(after);
  const keep = new Set();
  for (const i of indexes) {
    const word = oldWords[i];
    if (word === undefined) continue;
    if (newWords[i] === word && !keep.has(i)) { keep.add(i); continue; }
    const moved = newWords.findIndex((w, j) => w === word && !keep.has(j));
    if (moved !== -1) keep.add(moved);
  }
  return [...keep].sort((a, b) => a - b);
}

// Shapes and stickers point at things: an arrow at the result, a circle round the detail, an emoji for the reaction.
export const SHAPES = { arrow: 'Arrow', circle: 'Circle', box: 'Box' };
export const MAX_SHAPE_LINE = 40;
// Stickers are a fixed set: every one draws with the system's colour emoji font.
export const STICKERS = ['🔥', '😱', '🤯', '😍', '👀', '✅', '❌', '⚠️', '❓', '💰', '💯', '⭐', '👉', '👈', '👇', '🚫', '⏱️', '📈', '📉', '🎯'];
// Photo adjustments, in percent; 100 leaves the photo as it was.
export const ADJUSTMENTS = { brightness: 'Brightness', contrast: 'Contrast', saturation: 'Saturation' };
export const ADJUST_RANGE = [0, 200];
const ID_PREFIX = { text: 't', image: 'i', shape: 's', sticker: 'k' };

/** The angle a layer is drawn at: text has a tilt, everything else a rotation. */
export const angleOf = (layer) => (layer.type === 'text' ? layer.tilt : layer.rotation) || 0;

/** A CSS filter for the photo's brightness, contrast and saturation, or 'none' when they are untouched. */
export function adjustFilter(adjust) {
  if (!adjust) return 'none';
  const parts = [['brightness', adjust.brightness], ['contrast', adjust.contrast], ['saturate', adjust.saturation]]
    .filter(([, v]) => v !== undefined && v !== 100).map(([k, v]) => `${k}(${v}%)`);
  return parts.length ? parts.join(' ') : 'none';
}

/** `p` in a box's own frame: undoes the box's turn about its centre. */
export function toBoxFrame(box, p) {
  if (!box.angle) return p;
  const a = (-box.angle * Math.PI) / 180;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const dx = p.x - cx;
  const dy = p.y - cy;
  return { x: cx + dx * Math.cos(a) - dy * Math.sin(a), y: cy + dx * Math.sin(a) + dy * Math.cos(a) };
}

export function shapeLayer(id, shape, overrides = {}) {
  const size = shape === 'arrow' ? { w: 300, h: 150 } : shape === 'circle' ? { w: 260, h: 260 } : { w: 320, h: 220 };
  return {
    id, type: 'shape', shape, x: Math.round((THUMB_W - size.w) / 2), y: Math.round((THUMB_H - size.h) / 2), ...size,
    color: '#ff2d2d', line: 16, fill: shape === 'arrow', outline: { color: '#ffffff', width: 6 },
    ...overrides
  };
}

export function stickerLayer(id, emoji, overrides = {}) {
  return { id, type: 'sticker', emoji, x: Math.round(THUMB_W / 2 - 80), y: Math.round(THUMB_H / 2 - 80), w: 160, h: 160, ...overrides };
}

/** A copy of `layer` with a new id, a little down and to the right so both can be seen. */
export function duplicateLayer(doc, layer) {
  const copy = JSON.parse(JSON.stringify(layer));
  copy.id = nextLayerId(doc, ID_PREFIX[layer.type] || 'l');
  copy.x += 24;
  copy.y += 24;
  delete copy.role; // a second face photo is just a photo
  delete copy.locked;
  return copy;
}

export function proceduralBackground(seed, palette) {
  return { type: 'procedural', seed: seed >>> 0, palette: palette.slice(0, 3), baseColor: palette[0] };
}

export function textLayer(id, text, overrides = {}) {
  return {
    id, type: 'text', text: String(text).slice(0, MAX_LAYER_TEXT),
    x: 72, y: 430, w: 1136, fontSize: 116, weight: 900, align: 'left', font: 'display',
    color: '#ffffff', stroke: { color: '#000000', width: 10 },
    ...overrides
  };
}

/** An image layer sized to fit `maxW` x `maxH` while keeping the asset's aspect ratio. */
export function imageLayer(id, asset, { x, y, maxW = 560, maxH = 640, role } = {}) {
  const scale = Math.min(maxW / asset.width, maxH / asset.height);
  const w = Math.round(asset.width * scale);
  const h = Math.round(asset.height * scale);
  return { id, type: 'image', assetId: asset.id, src: asset.src, x: x ?? THUMB_W - w - 40, y: y ?? THUMB_H - h, w, h, opacity: 1, ...(role ? { role } : {}) };
}

export function defaultLayerDoc({ thumbnailText, background }) {
  return { width: THUMB_W, height: THUMB_H, background, layers: [textLayer('t1', thumbnailText)] };
}

/** The words a viewer sees: hidden text layers are not in the picture, so they don't count. */
export function thumbnailTextOf(doc) {
  return (doc?.layers || []).filter((l) => l.type === 'text' && !l.hidden).map((l) => l.text.trim()).filter(Boolean).join(' ');
}

export function nextLayerId(doc, prefix) {
  const ids = new Set(doc.layers.map((l) => l.id));
  let n = doc.layers.length + 1;
  while (ids.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

// ---------- brand kit ----------

export const DEFAULT_BRAND = { palette: null, textColor: '#ffffff', strokeColor: '#000000', font: 'display', face: null };

export function validateBrand(brand) {
  const errors = [];
  if (!brand || typeof brand !== 'object') return ['brand must be an object'];
  if (brand.palette !== null && (!Array.isArray(brand.palette) || brand.palette.length !== 3 || !brand.palette.every((c) => HEX.test(c)))) {
    errors.push('palette must be null or three hex colours');
  }
  if (!HEX.test(brand.textColor)) errors.push('textColor must be a hex colour');
  if (!HEX.test(brand.strokeColor)) errors.push('strokeColor must be a hex colour');
  if (!(brand.font in FONT_STYLES)) errors.push(`font must be one of ${Object.keys(FONT_STYLES).join(', ')}`);
  if (brand.face !== null) {
    const f = brand.face;
    if (!f || typeof f.assetId !== 'string' || !ASSET_SRC.test(f.src) || !(f.width > 0) || !(f.height > 0)) errors.push('face must reference an uploaded image');
  }
  return errors;
}

/** Per-option palette from the brand colours: same identity, still visibly different options. */
export function brandPalette(brand, angleKey) {
  if (!brand?.palette) return DEFAULT_PALETTES[angleKey] || DEFAULT_PALETTES.custom;
  const [a, b, c] = brand.palette;
  return { outcome: [a, b, c], problem: [b, a, c], proof: [a, c, b] }[angleKey] || [a, b, c];
}

/**
 * Applies a brand kit to an existing layer document without touching the creator's wording or layout:
 * text colours and font, procedural background palette, and a face layer when the kit has one.
 */
export function applyBrand(doc, brand, angleKey) {
  const next = JSON.parse(JSON.stringify(doc));
  const style = FONT_STYLES[brand.font] || FONT_STYLES.display;
  for (const l of next.layers) {
    if (l.type !== 'text') continue;
    l.color = brand.textColor;
    l.font = brand.font;
    l.weight = style.weight;
    l.stroke = { color: brand.strokeColor, width: l.stroke?.width ?? 10 };
  }
  if (next.background.type === 'procedural') {
    const palette = brandPalette(brand, angleKey);
    next.background = { ...next.background, palette, baseColor: palette[0] };
  }
  const existingFace = next.layers.find((l) => l.role === 'face');
  if (brand.face && !existingFace) {
    const face = imageLayer(nextLayerId(next, 'i'), { id: brand.face.assetId, src: brand.face.src, width: brand.face.width, height: brand.face.height }, { role: 'face' });
    next.layers.unshift(face); // behind the text
    // Keep text clear of the face.
    for (const l of next.layers) if (l.type === 'text' && l.x + l.w > face.x - 20) l.w = Math.max(240, face.x - 20 - l.x);
  } else if (brand.face && existingFace && existingFace.assetId !== brand.face.assetId) {
    Object.assign(existingFace, imageLayer(existingFace.id, { id: brand.face.assetId, src: brand.face.src, width: brand.face.width, height: brand.face.height },
      { x: existingFace.x, y: existingFace.y, maxW: existingFace.w, maxH: existingFace.h, role: 'face' }));
  }
  return next;
}

// ---------- validation ----------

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
  } else if (typeof bg.src !== 'string' || !ASSET_SRC.test(bg.src)) {
    errors.push('background.src must point at an uploaded or generated asset');
  }
  if (!Array.isArray(doc.layers)) return [...errors, 'layers.layers must be an array'];
  if (doc.layers.length > MAX_LAYERS) errors.push(`at most ${MAX_LAYERS} layers`);
  const ids = new Set();
  doc.layers.forEach((l, i) => {
    const at = `layer ${i + 1}`;
    if (typeof l?.id !== 'string' || !/^[a-z0-9_-]{1,24}$/i.test(l.id) || ids.has(l.id)) errors.push(`${at}: id must be unique`);
    ids.add(l?.id);
    for (const k of ['x', 'y']) if (!Number.isFinite(l?.[k]) || l[k] < -THUMB_W || l[k] > THUMB_W * 2) errors.push(`${at}: ${k} out of range`);
    for (const k of ['hidden', 'locked']) if (l?.[k] !== undefined && typeof l[k] !== 'boolean') errors.push(`${at}: ${k} must be true or false`);
    if (['image', 'shape', 'sticker'].includes(l?.type)) {
      if (l.rotation !== undefined && !(Number.isFinite(l.rotation) && Math.abs(l.rotation) <= 180)) errors.push(`${at}: rotation must be -180 to 180 degrees`);
      if (l.flip !== undefined && typeof l.flip !== 'boolean') errors.push(`${at}: flip must be true or false`);
      for (const k of ['w', 'h']) if (!Number.isFinite(l[k]) || l[k] < 20 || l[k] > THUMB_W * 2) errors.push(`${at}: ${k} out of range`);
    }
    if (l?.type === 'text') {
      if (typeof l.text !== 'string' || l.text.length > MAX_LAYER_TEXT) errors.push(`${at}: text must be at most ${MAX_LAYER_TEXT} characters`);
      if (!Number.isFinite(l.w) || l.w < 40 || l.w > THUMB_W * 2) errors.push(`${at}: width out of range`);
      if (!Number.isFinite(l.fontSize) || l.fontSize < 12 || l.fontSize > 400) errors.push(`${at}: fontSize must be 12-400`);
      if (!HEX.test(l.color)) errors.push(`${at}: color must be a hex colour`);
      if (l.stroke && (!HEX.test(l.stroke.color) || !(l.stroke.width >= 0 && l.stroke.width <= 40))) errors.push(`${at}: invalid stroke`);
      if (!['left', 'center', 'right'].includes(l.align)) errors.push(`${at}: align must be left, center or right`);
      if (l.font !== undefined && !(l.font in FONT_STYLES)) errors.push(`${at}: unknown font style`);
      const words = l.highlight?.words;
      if (l.highlight !== undefined && !(HEX.test(l.highlight?.color) && Array.isArray(words) && words.length <= MAX_WORDS
        && words.every((i) => Number.isInteger(i) && i >= 0 && i < MAX_WORDS))) errors.push(`${at}: highlight needs a hex colour and word numbers`);
      if (l.box !== undefined && !(BOX_STYLES.includes(l.box?.style) && HEX.test(l.box.color))) errors.push(`${at}: box needs a style (${BOX_STYLES.join(' or ')}) and a hex colour`);
      if (l.effect !== undefined && !TEXT_EFFECTS.includes(l.effect)) errors.push(`${at}: effect must be one of ${TEXT_EFFECTS.join(', ')}`);
      if (l.effectColor !== undefined && !HEX.test(l.effectColor)) errors.push(`${at}: effectColor must be a hex colour`);
      if (l.tilt !== undefined && !(Number.isFinite(l.tilt) && Math.abs(l.tilt) <= MAX_TILT)) errors.push(`${at}: tilt must be -${MAX_TILT} to ${MAX_TILT} degrees`);
    } else if (l?.type === 'image') {
      if (typeof l.src !== 'string' || !ASSET_SRC.test(l.src)) errors.push(`${at}: image must point at an uploaded asset`);
      if (l.adjust !== undefined && !(l.adjust && typeof l.adjust === 'object' && Object.entries(l.adjust).every(([k, v]) => k in ADJUSTMENTS
        && Number.isInteger(v) && v >= ADJUST_RANGE[0] && v <= ADJUST_RANGE[1]))) errors.push(`${at}: adjust takes ${Object.keys(ADJUSTMENTS).join(', ')} as whole percents, ${ADJUST_RANGE.join('-')}`);
      if (l.opacity !== undefined && !(l.opacity >= 0 && l.opacity <= 1)) errors.push(`${at}: opacity must be 0-1`);
      if (l.outline !== undefined && !(HEX.test(l.outline?.color) && l.outline.width >= 0 && l.outline.width <= MAX_OUTLINE)) errors.push(`${at}: outline needs a hex colour and a width of 0-${MAX_OUTLINE}`);
      if (l.glow !== undefined && !(HEX.test(l.glow?.color) && l.glow.size >= 0 && l.glow.size <= MAX_GLOW)) errors.push(`${at}: glow needs a hex colour and a size of 0-${MAX_GLOW}`);
    } else if (l?.type === 'shape') {
      if (!(l.shape in SHAPES)) errors.push(`${at}: shape must be one of ${Object.keys(SHAPES).join(', ')}`);
      if (!HEX.test(l.color)) errors.push(`${at}: color must be a hex colour`);
      if (!(Number.isFinite(l.line) && l.line >= 1 && l.line <= MAX_SHAPE_LINE)) errors.push(`${at}: line must be 1-${MAX_SHAPE_LINE}`);
      if (typeof l.fill !== 'boolean') errors.push(`${at}: fill must be true or false`);
      if (l.opacity !== undefined && !(l.opacity >= 0 && l.opacity <= 1)) errors.push(`${at}: opacity must be 0-1`);
      if (l.outline !== undefined && !(HEX.test(l.outline?.color) && l.outline.width >= 0 && l.outline.width <= MAX_OUTLINE)) errors.push(`${at}: outline needs a hex colour and a width of 0-${MAX_OUTLINE}`);
    } else if (l?.type === 'sticker') {
      if (!STICKERS.includes(l.emoji)) errors.push(`${at}: sticker must be one of the built-in stickers`);
    } else {
      errors.push(`${at}: type must be text, image, shape or sticker`);
    }
  });
  return errors;
}

/** Every asset a document references (background and image layers). */
export function assetSources(doc) {
  const out = (doc?.layers || []).filter((l) => l.type === 'image').map((l) => l.src);
  if (doc?.background?.type === 'image') out.push(doc.background.src);
  return out;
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
