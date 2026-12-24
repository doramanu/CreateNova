// Renders a layer document to a canvas. The same code draws card previews, the editor,
// the phone preview and the full-size export, so what you see is what you export.

import { FONT_STYLES, angleOf, adjustFilter } from '/shared/layers.js';

const images = new Map();
const fontOf = (layer) => FONT_STYLES[layer.font] || FONT_STYLES.display;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Resolves with the image once loaded, or null if it failed. A failure is not cached, so the next
 * preview or export tries again (the server may have been briefly unreachable).
 */
export function loadImage(src) {
  if (!images.has(src)) {
    const img = new Image();
    const ready = new Promise((resolve) => {
      img.onload = () => resolve(img);
      img.onerror = () => { images.delete(src); resolve(null); };
    });
    img.src = src;
    images.set(src, { img, ready });
  }
  return images.get(src).ready;
}

/**
 * Waits for the background, every image layer and the fonts the text uses, so an export never captures a
 * half-loaded frame or a fallback font.
 * Throws when one can't be loaded: an export with a grey box where the photo should be is worse than none.
 */
export async function whenReady(doc) {
  const shown = doc.layers.filter((l) => !l.hidden);
  const srcs = shown.filter((l) => l.type === 'image').map((l) => l.src);
  if (doc.background?.type === 'image') srcs.push(doc.background.src);
  const [loaded] = await Promise.all([Promise.all(srcs.map(loadImage)), Promise.all(shown.filter((l) => l.type === 'text').map(loadFont))]);
  if (loaded.some((img) => !img)) {
    throw new Error('An image in this thumbnail could not be loaded. Check your connection and try again, or replace the image in the editor.');
  }
}

function readyImage(src, onImageLoad) {
  const entry = images.get(src);
  if (entry?.img.complete && entry.img.naturalWidth) return entry.img;
  loadImage(src).then((img) => img && onImageLoad?.());
  return null;
}

// Outlines are rebuilt only when the image, its size or the outline changes; a drag re-renders many times a second.
const silhouettes = new Map();
const SILHOUETTE_CACHE = 24;

/**
 * The image's shape, grown by `width` and filled with `color`, on a canvas `width` larger on every side.
 * Copies of the image stamped in rings around the original add up to the grown shape; this follows the
 * transparent edge of a cut-out, where a rectangle stroke would not.
 */
function silhouette(img, w, h, width, color) {
  const key = `${img.src}|${w}|${h}|${width}|${color}`;
  if (silhouettes.has(key)) return silhouettes.get(key);
  const c = document.createElement('canvas');
  c.width = Math.ceil(w + 2 * width);
  c.height = Math.ceil(h + 2 * width);
  const g = c.getContext('2d');
  const rings = Math.max(1, Math.ceil(width / 6));
  for (let ring = 1; ring <= rings; ring++) {
    const r = (width * ring) / rings;
    const steps = Math.max(12, Math.ceil(2 * Math.PI * r / 3));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * 2 * Math.PI;
      g.drawImage(img, width + Math.cos(a) * r, width + Math.sin(a) * r, w, h);
    }
  }
  g.drawImage(img, width, width, w, h);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = color;
  g.fillRect(0, 0, c.width, c.height);
  if (silhouettes.size >= SILHOUETTE_CACHE) silhouettes.delete(silhouettes.keys().next().value);
  silhouettes.set(key, c);
  return c;
}

/** Turns the canvas so the layer draws rotated about its centre, and mirrored when flipped. */
function orient(ctx, layer, box) {
  const angle = angleOf(layer);
  if (!angle && !layer.flip) return;
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  ctx.translate(cx, cy);
  if (angle) ctx.rotate((angle * Math.PI) / 180);
  if (layer.flip) ctx.scale(-1, 1);
  ctx.translate(-cx, -cy);
}

function drawImageLayer(ctx, layer, onImageLoad) {
  const img = readyImage(layer.src, onImageLoad);
  ctx.save();
  orient(ctx, layer, layer);
  ctx.globalAlpha = layer.opacity ?? 1;
  if (img) {
    const width = layer.outline?.width || 0;
    const edge = width ? silhouette(img, layer.w, layer.h, width, layer.outline.color) : null;
    if (layer.glow?.size) {
      // Canvas shadows ignore the transform, so scale the blur to match small previews.
      ctx.shadowColor = layer.glow.color;
      ctx.shadowBlur = layer.glow.size * ctx.getTransform().a;
      if (edge) ctx.drawImage(edge, layer.x - width, layer.y - width);
      else ctx.drawImage(img, layer.x, layer.y, layer.w, layer.h);
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
    }
    if (edge) ctx.drawImage(edge, layer.x - width, layer.y - width);
    ctx.filter = adjustFilter(layer.adjust); // the photo only, not its outline
    ctx.drawImage(img, layer.x, layer.y, layer.w, layer.h);
    ctx.filter = 'none';
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.fillRect(layer.x, layer.y, layer.w, layer.h);
  }
  ctx.restore();
}

/** The path of a shape inside its box. Rings are inset by half their line so the line stays inside the box. */
function shapePath(ctx, layer) {
  const { x, y, w, h } = layer;
  ctx.beginPath();
  if (layer.shape === 'arrow') {
    // Pointing right; rotate the layer to point it anywhere.
    const head = Math.min(w * 0.45, h * 0.9);
    const shaft = h * 0.42;
    const mid = y + h / 2;
    ctx.moveTo(x, mid - shaft / 2);
    ctx.lineTo(x + w - head, mid - shaft / 2);
    ctx.lineTo(x + w - head, y);
    ctx.lineTo(x + w, mid);
    ctx.lineTo(x + w - head, y + h);
    ctx.lineTo(x + w - head, mid + shaft / 2);
    ctx.lineTo(x, mid + shaft / 2);
    ctx.closePath();
    return;
  }
  const inset = layer.fill ? 0 : layer.line / 2;
  const iw = Math.max(1, w - 2 * inset);
  const ih = Math.max(1, h - 2 * inset);
  if (layer.shape === 'circle') ctx.ellipse(x + w / 2, y + h / 2, iw / 2, ih / 2, 0, 0, 2 * Math.PI);
  else if (ctx.roundRect) ctx.roundRect(x + inset, y + inset, iw, ih, Math.min(w, h) * 0.06);
  else ctx.rect(x + inset, y + inset, iw, ih);
}

export function drawShape(ctx, layer) {
  ctx.save();
  orient(ctx, layer, layer);
  ctx.globalAlpha = layer.opacity ?? 1;
  ctx.lineJoin = 'round';
  const solid = layer.shape === 'arrow' || layer.fill;
  const edge = layer.outline?.width ? layer.outline : null;
  shapePath(ctx, layer);
  if (edge) {
    // The outline sits behind the shape and shows round its edge.
    ctx.strokeStyle = edge.color;
    ctx.lineWidth = (solid ? 0 : layer.line) + 2 * edge.width;
    ctx.stroke();
  }
  if (solid) {
    ctx.fillStyle = layer.color;
    ctx.fill();
  } else {
    ctx.strokeStyle = layer.color;
    ctx.lineWidth = layer.line;
    ctx.stroke();
  }
  ctx.restore();
}

const EMOJI_FONT = '"Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif';

function drawSticker(ctx, layer) {
  ctx.save();
  orient(ctx, layer, layer);
  ctx.font = `${Math.round(layer.h * 0.82)}px ${EMOJI_FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  // Centred on the glyph's own ink, since emoji fonts sit at different heights.
  const m = ctx.measureText(layer.emoji);
  const y = layer.y + layer.h / 2 + ((m.actualBoundingBoxAscent || 0) - (m.actualBoundingBoxDescent || 0)) / 2;
  ctx.fillText(layer.emoji, layer.x + layer.w / 2, y);
  ctx.restore();
}

function drawProcedural(ctx, bg, w, h) {
  const rand = mulberry32(bg.seed);
  const [c0, c1, c2 = c1] = bg.palette;
  const angle = rand() * Math.PI;
  const dx = Math.cos(angle) * w;
  const dy = Math.sin(angle) * h;
  const grad = ctx.createLinearGradient(w / 2 - dx / 2, h / 2 - dy / 2, w / 2 + dx / 2, h / 2 + dy / 2);
  grad.addColorStop(0, c0);
  grad.addColorStop(1, c1);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 5; i++) {
    const r = (0.15 + rand() * 0.35) * w;
    const x = w * (0.35 + rand() * 0.75);
    const y = h * rand();
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `${c2}${Math.round(40 + rand() * 50).toString(16).padStart(2, '0')}`);
    g.addColorStop(1, `${c2}00`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.globalAlpha = 0.08;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 2;
  const step = 28 + Math.floor(rand() * 20);
  for (let x = -h; x < w; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, h);
    ctx.lineTo(x + h, 0);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawBackground(ctx, bg, w, h, onImageLoad) {
  if (bg.type === 'image') {
    const img = readyImage(bg.src, onImageLoad);
    if (img) {
      const scale = Math.max(w / img.naturalWidth, h / img.naturalHeight);
      const iw = img.naturalWidth * scale;
      const ih = img.naturalHeight * scale;
      ctx.drawImage(img, (w - iw) / 2, (h - ih) / 2, iw, ih);
    } else {
      ctx.fillStyle = '#2b2d33';
      ctx.fillRect(0, 0, w, h);
    }
  } else {
    drawProcedural(ctx, bg, w, h);
  }
  // A soft left-side shade keeps text readable on any background.
  const shade = ctx.createLinearGradient(0, 0, w * 0.75, 0);
  shade.addColorStop(0, 'rgba(0,0,0,0.35)');
  shade.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, w, h);
}

export function layoutText(ctx, layer) {
  const style = fontOf(layer);
  ctx.font = `${layer.weight || style.weight} ${layer.fontSize}px ${style.stack}`;
  // Words keep their number in the whole text (as textWords() counts them), so a highlight follows its word
  // whichever line it wraps onto.
  const rows = [];
  let index = 0;
  for (const paragraph of String(layer.text).split('\n')) {
    let row = [];
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (row.length && ctx.measureText([...row.map((w) => w.word), word].join(' ')).width > layer.w) { rows.push(row); row = []; }
      row.push({ word, index: index++ });
    }
    rows.push(row);
  }
  const lines = rows.map((row) => row.map((w) => w.word).join(' '));
  const lineHeight = layer.fontSize * 1.04;
  const widths = lines.map((l) => ctx.measureText(l).width);
  return { lines, rows, widths, lineHeight, height: Math.max(lineHeight, lines.length * lineHeight) };
}

/** A layer's box in document coordinates before it is turned, and the angle it is turned by about its centre. */
export function layerBox(ctx, layer) {
  const angle = angleOf(layer);
  if (layer.type !== 'text') return { x: layer.x, y: layer.y, w: layer.w, h: layer.h, angle };
  const { height } = layoutText(ctx, layer);
  return { x: layer.x, y: layer.y, w: layer.w, h: height, angle };
}


// Fonts CreateNova serves load on first use. Until then a preview draws with the fallback and draws again once
// the font is in; an export waits for it (see whenReady).
const fontLoads = new Map();
function fontSpec(layer) {
  const style = FONT_STYLES[layer.font];
  return style?.family ? `${layer.weight || style.weight} 40px "${style.family}"` : null;
}
function loadFont(layer) {
  const spec = fontSpec(layer);
  if (!spec || typeof document === 'undefined' || !document.fonts) return Promise.resolve();
  const key = `${spec}|${layer.text}`; // the text picks which character subsets load
  if (!fontLoads.has(key)) fontLoads.set(key, document.fonts.load(spec, layer.text || 'A').catch(() => []));
  return fontLoads.get(key);
}
function fontReady(layer, onLoad) {
  const spec = fontSpec(layer);
  if (!spec || typeof document === 'undefined' || !document.fonts || document.fonts.check(spec, layer.text || 'A')) return;
  loadFont(layer).then(() => onLoad?.());
}

function drawBox(ctx, layer, layout, startX) {
  const { rows, widths, lineHeight, height } = layout;
  const pad = layer.fontSize * 0.16;
  const radius = layer.fontSize * 0.1;
  ctx.fillStyle = layer.box.color;
  const rect = (x, y, w, h) => {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, radius); else ctx.rect(x, y, w, h);
    ctx.fill();
  };
  if (layer.box.style === 'lines') {
    rows.forEach((row, i) => { if (row.length) rect(startX(i) - pad, layer.y + i * lineHeight - pad * 0.35, widths[i] + 2 * pad, lineHeight + pad * 0.4); });
  } else {
    const shown = widths.map((w, i) => [startX(i), startX(i) + w]).filter(([a, b]) => b > a);
    if (!shown.length) return;
    const left = Math.min(...shown.map(([a]) => a));
    const right = Math.max(...shown.map(([, b]) => b));
    rect(left - pad, layer.y - pad * 0.5, right - left + 2 * pad, height + pad);
  }
}

function drawText(ctx, layer) {
  const layout = layoutText(ctx, layer);
  const { rows, lines, widths, lineHeight, height } = layout;
  // Canvas shadows ignore the transform, so they are scaled by hand to look the same in small previews.
  const scale = ctx.getTransform().a;
  ctx.save();
  orient(ctx, layer, { x: layer.x, y: layer.y, w: layer.w, h: height });
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  const startX = (i) => (layer.align === 'center' ? layer.x + (layer.w - widths[i]) / 2 : layer.align === 'right' ? layer.x + layer.w - widths[i] : layer.x);
  const lineY = (i) => layer.y + i * lineHeight;
  if (layer.box) drawBox(ctx, layer, layout, startX);

  const effect = layer.effect || 'soft';
  const stroke = layer.stroke?.width ? layer.stroke : null;
  const strokeLines = (dx = 0, dy = 0) => {
    if (!stroke) return;
    ctx.lineWidth = stroke.width * 2;
    lines.forEach((line, i) => ctx.strokeText(line, startX(i) + dx, lineY(i) + dy));
  };
  if (effect === 'hard') {
    // A solid offset copy behind the text, the 3D sticker look.
    const d = layer.fontSize * 0.07;
    const color = layer.effectColor || '#000000';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    strokeLines(d, d);
    lines.forEach((line, i) => ctx.fillText(line, startX(i) + d, lineY(i) + d));
  }
  if (effect === 'glow') {
    ctx.shadowColor = layer.effectColor || '#ffd60a';
    ctx.shadowBlur = layer.fontSize * 0.3 * scale;
  }
  ctx.strokeStyle = stroke?.color || '#000000';
  strokeLines();
  if (effect === 'glow' && !stroke) lines.forEach((line, i) => { ctx.fillStyle = layer.color; ctx.fillText(line, startX(i), lineY(i)); });
  if (effect === 'soft') {
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = layer.fontSize * 0.08 * scale;
    ctx.shadowOffsetY = layer.fontSize * 0.03 * scale;
  } else {
    ctx.shadowColor = 'transparent';
  }
  // Word by word, so a highlighted word gets its own colour.
  const highlighted = new Set(layer.highlight?.words || []);
  rows.forEach((row, i) => {
    let x = startX(i);
    const y = lineY(i);
    row.forEach(({ word, index }, k) => {
      if (k) x += ctx.measureText(' ').width;
      ctx.fillStyle = highlighted.has(index) ? layer.highlight.color : layer.color;
      ctx.fillText(word, x, y);
      x += ctx.measureText(word).width;
    });
  });
  ctx.restore();
}

/**
 * Draws `doc` scaled to fill `canvas`. Hidden layers are left out. With `selectedId`, also draws the selection
 * box and, unless the layer is locked, its resize handle; `guides` are snapping lines ({x} or {y}) shown while dragging.
 * @returns {Record<string, {x:number,y:number,w:number,h:number,angle:number}>} boxes of the layers drawn, in document coordinates
 */
export function renderDoc(canvas, doc, { selectedId = null, onImageLoad, guides = [] } = {}) {
  const ctx = canvas.getContext('2d');
  const scale = canvas.width / doc.width;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, doc.width, doc.height);
  drawBackground(ctx, doc.background, doc.width, doc.height, onImageLoad);
  const boxes = {};
  for (const layer of doc.layers) {
    if (layer.hidden) continue;
    if (layer.type === 'image') drawImageLayer(ctx, layer, onImageLoad);
    else if (layer.type === 'text') { fontReady(layer, onImageLoad); drawText(ctx, layer); }
    else if (layer.type === 'shape') drawShape(ctx, layer);
    else if (layer.type === 'sticker') drawSticker(ctx, layer);
    else continue;
    boxes[layer.id] = layerBox(ctx, layer);
  }
  if (guides.length) {
    ctx.save();
    ctx.strokeStyle = '#ff3dd6';
    ctx.lineWidth = 2 / scale;
    ctx.beginPath();
    for (const g of guides) {
      if (g.x !== undefined) { ctx.moveTo(g.x, 0); ctx.lineTo(g.x, doc.height); } else { ctx.moveTo(0, g.y); ctx.lineTo(doc.width, g.y); }
    }
    ctx.stroke();
    ctx.restore();
  }
  const sel = selectedId && boxes[selectedId];
  if (sel) {
    const locked = doc.layers.find((l) => l.id === selectedId)?.locked;
    ctx.save();
    orient(ctx, { type: 'shape', rotation: sel.angle }, sel);
    ctx.setLineDash([12, 8]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = locked ? '#9ca3af' : '#ffffff';
    ctx.strokeRect(sel.x - 8, sel.y - 8, sel.w + 16, sel.h + 16);
    ctx.setLineDash([]);
    if (!locked) {
      ctx.fillStyle = '#2563eb';
      ctx.fillRect(sel.x + sel.w + 8 - 14, sel.y + sel.h + 8 - 14, 28, 28);
    }
    ctx.restore();
  }
  return boxes;
}

/** Full-size export. Falls back to JPEG when a photo background makes the PNG exceed YouTube's 2 MB limit. */
export async function exportImage(doc, maxBytes = 2 * 1024 * 1024) {
  await whenReady(doc);
  const canvas = document.createElement('canvas');
  canvas.width = doc.width;
  canvas.height = doc.height;
  renderDoc(canvas, doc);
  let url = canvas.toDataURL('image/png');
  for (const q of [0.92, 0.85, 0.75]) {
    if (url.length * 0.75 <= maxBytes) break;
    url = canvas.toDataURL('image/jpeg', q);
  }
  return url;
}
