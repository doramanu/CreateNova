// Renders a layer document to a canvas. The same code draws card previews, the editor,
// the phone preview and the full-size export, so what you see is what you export.

import { FONT_STYLES } from '/shared/layers.js';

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
 * Waits for the background and every image layer, so an export never captures a half-loaded frame.
 * Throws when one can't be loaded: an export with a grey box where the photo should be is worse than none.
 */
export async function whenReady(doc) {
  const srcs = doc.layers.filter((l) => l.type === 'image').map((l) => l.src);
  if (doc.background?.type === 'image') srcs.push(doc.background.src);
  const loaded = await Promise.all(srcs.map(loadImage));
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

function drawImageLayer(ctx, layer, onImageLoad) {
  const img = readyImage(layer.src, onImageLoad);
  ctx.save();
  ctx.globalAlpha = layer.opacity ?? 1;
  if (img) {
    ctx.drawImage(img, layer.x, layer.y, layer.w, layer.h);
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.fillRect(layer.x, layer.y, layer.w, layer.h);
  }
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
  const lines = [];
  for (const paragraph of String(layer.text).split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const test = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(test).width > layer.w) { lines.push(line); line = word; } else line = test;
    }
    lines.push(line);
  }
  const lineHeight = layer.fontSize * 1.04;
  const widths = lines.map((l) => ctx.measureText(l).width);
  return { lines, widths, lineHeight, height: Math.max(lineHeight, lines.length * lineHeight) };
}

/** Bounding box of a layer in document coordinates. */
export function layerBox(ctx, layer) {
  if (layer.type === 'image') return { x: layer.x, y: layer.y, w: layer.w, h: layer.h };
  const { height } = layoutText(ctx, layer);
  return { x: layer.x, y: layer.y, w: layer.w, h: height };
}

function drawText(ctx, layer) {
  const { lines, lineHeight } = layoutText(ctx, layer);
  ctx.textBaseline = 'top';
  ctx.textAlign = layer.align;
  const x = layer.align === 'center' ? layer.x + layer.w / 2 : layer.align === 'right' ? layer.x + layer.w : layer.x;
  lines.forEach((line, i) => {
    const y = layer.y + i * lineHeight;
    if (layer.stroke?.width) {
      ctx.lineJoin = 'round';
      ctx.miterLimit = 2;
      ctx.lineWidth = layer.stroke.width * 2;
      ctx.strokeStyle = layer.stroke.color;
      ctx.strokeText(line, x, y);
    }
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = layer.fontSize * 0.08;
    ctx.shadowOffsetY = layer.fontSize * 0.03;
    ctx.fillStyle = layer.color;
    ctx.fillText(line, x, y);
    ctx.shadowColor = 'transparent';
  });
}

/**
 * Draws `doc` scaled to fill `canvas`. With `selectedId`, also draws the selection box and resize handle.
 * @returns {Record<string, {x:number,y:number,w:number,h:number}>} layer boxes in document coordinates
 */
export function renderDoc(canvas, doc, { selectedId = null, onImageLoad } = {}) {
  const ctx = canvas.getContext('2d');
  const scale = canvas.width / doc.width;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, doc.width, doc.height);
  drawBackground(ctx, doc.background, doc.width, doc.height, onImageLoad);
  const boxes = {};
  for (const layer of doc.layers) {
    if (layer.type === 'image') drawImageLayer(ctx, layer, onImageLoad);
    else if (layer.type === 'text') drawText(ctx, layer);
    else continue;
    boxes[layer.id] = layerBox(ctx, layer);
  }
  const sel = selectedId && boxes[selectedId];
  if (sel) {
    ctx.save();
    ctx.setLineDash([12, 8]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#ffffff';
    ctx.strokeRect(sel.x - 8, sel.y - 8, sel.w + 16, sel.h + 16);
    ctx.setLineDash([]);
    ctx.fillStyle = '#2563eb';
    ctx.fillRect(sel.x + sel.w + 8 - 14, sel.y + sel.h + 8 - 14, 28, 28);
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
