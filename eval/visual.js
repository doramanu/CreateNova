#!/usr/bin/env node
// Visual-distinctness eval: does looksAlike() call two thumbnails the same picture exactly when a viewer would?
//
// Thumbnails are drawn synthetically (background, a round subject, text bars, an accent) so every pair's label
// is fixed by how it was made, before anything is scored:
//   same      re-encoding noise, brightness or contrast nudged, shifted 2%, rescaled 96%, one text bar shorter
//   different another design, new background palette, subject mirrored, text moved top<->bottom,
//             subject removed or a large element added
// Borderline edits (recolouring only the text, say) are left out, as in the labelling guide for the checker.
//
// Designs 0-11 are dev (thresholds are chosen there), 12-19 held out. Same caveat as the checker eval: one
// author made the generator, the labels and the hash, and synthetic images are cleaner than real ones.
//
//   npm run eval:visual                  report
//   npm run eval:visual -- --sweep       also show the best thresholds on dev
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { rng } from '../shared/stats.js';
import { visualSignature, visualDistance, THRESHOLDS } from '../shared/visual.js';

const W = 320, H = 180;
const PALETTES = [
  [[18, 32, 64], [240, 200, 40]], [[250, 245, 235], [200, 40, 40]], [[30, 30, 30], [80, 200, 120]],
  [[230, 90, 30], [255, 255, 255]], [[60, 20, 90], [250, 120, 200]], [[200, 230, 250], [20, 60, 140]],
  [[245, 210, 60], [20, 20, 20]], [[20, 110, 90], [250, 250, 210]]
];

function blank(bgTop, bgBottom) {
  const data = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) {
    const t = y / (H - 1);
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) data[o + k] = bgTop[k] + (bgBottom[k] - bgTop[k]) * t;
      data[o + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}
function rect(img, x, y, w, h, c) {
  for (let yy = Math.max(0, Math.round(y)); yy < Math.min(H, Math.round(y + h)); yy++) {
    for (let xx = Math.max(0, Math.round(x)); xx < Math.min(W, Math.round(x + w)); xx++) {
      const o = (yy * W + xx) * 4;
      img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2];
    }
  }
}
function circle(img, cx, cy, r, c) {
  for (let yy = Math.max(0, Math.floor(cy - r)); yy < Math.min(H, Math.ceil(cy + r)); yy++) {
    for (let xx = Math.max(0, Math.floor(cx - r)); xx < Math.min(W, Math.ceil(cx + r)); xx++) {
      if ((xx - cx) ** 2 + (yy - cy) ** 2 <= r * r) { const o = (yy * W + xx) * 4; img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; }
    }
  }
}

function design(seed) {
  const r = rng(seed * 7919 + 13);
  const pal = PALETTES[Math.floor(r() * PALETTES.length)];
  const shade = (c, f) => c.map((v) => Math.max(0, Math.min(255, v * f)));
  return {
    bgTop: pal[0], bgBottom: r() < 0.5 ? pal[0] : shade(pal[0], 0.6), text: pal[1],
    subject: { side: r() < 0.5 ? 'left' : 'right', r: 38 + r() * 22, color: [225, 180, 150].map((v) => v * (0.7 + r() * 0.3)) },
    bars: Array.from({ length: 1 + Math.floor(r() * 3) }, () => 70 + r() * 110),
    textAt: r() < 0.5 ? 'top' : 'bottom',
    accent: r() < 0.5 ? { color: [255, 60, 60] } : null,
    extra: null, shift: 0, scale: 1
  };
}

function render(d) {
  const img = blank(d.bgTop, d.bgBottom);
  const s = d.scale, dx = d.shift * W + (W * (1 - s)) / 2, dy = d.shift * H + (H * (1 - s)) / 2;
  const X = (x) => dx + x * s, Y = (y) => dy + y * s;
  if (d.subject) {
    const cx = d.subject.side === 'left' ? 75 : W - 75;
    circle(img, X(cx), Y(H * 0.55), d.subject.r * s, d.subject.color);
    circle(img, X(cx), Y(H * 0.55 + d.subject.r * 1.6), d.subject.r * 1.3 * s, d.subject.color.map((v) => v * 0.6));
  }
  const textX = d.subject?.side === 'left' ? 150 : 20;
  let y = d.textAt === 'top' ? 18 : H - 18 - d.bars.length * 30;
  for (const len of d.bars) { rect(img, X(textX), Y(y), len * s, 22 * s, d.text); y += 30; }
  if (d.accent) rect(img, X(d.subject?.side === 'left' ? 280 : 120), Y(70), 24 * s, 40 * s, d.accent.color);
  if (d.extra) rect(img, X(d.extra.x), Y(d.extra.y), d.extra.w * s, d.extra.h * s, d.extra.color);
  return img;
}

function post(img, fn) {
  const data = new Uint8ClampedArray(img.data);
  for (let i = 0; i < data.length; i += 4) for (let k = 0; k < 3; k++) data[i + k] = fn(data[i + k], i + k);
  return { ...img, data };
}

const clone = (d) => structuredClone(d);
const SAME = {
  noise: (d, seed) => { const r = rng(seed); return post(render(d), (v) => v + (r() - 0.5) * 16); },
  brighter: (d) => post(render(d), (v) => v * 1.08),
  contrast: (d) => post(render(d), (v) => 128 + (v - 128) * 0.9),
  shifted: (d) => render({ ...clone(d), shift: 0.02 }),
  rescaled: (d) => render({ ...clone(d), scale: 0.96 }),
  shorterLine: (d) => { const e = clone(d); e.bars[0] *= 0.85; return render(e); }
};
const DIFFERENT = {
  otherDesign: (d, seed) => render(design(seed + 1000)),
  newPalette: (d, seed) => {
    const e = clone(d);
    const pal = PALETTES.find((p) => Math.hypot(...p[0].map((v, i) => v - d.bgTop[i])) > 200) || PALETTES[(seed + 3) % PALETTES.length];
    e.bgTop = pal[0]; e.bgBottom = pal[0];
    return render(e);
  },
  mirrored: (d) => { const e = clone(d); e.subject.side = e.subject.side === 'left' ? 'right' : 'left'; return render(e); },
  textMoved: (d) => { const e = clone(d); e.textAt = e.textAt === 'top' ? 'bottom' : 'top'; return render(e); },
  subjectSwap: (d) => { const e = clone(d); if (e.subject) { e.subject = null; } return render({ ...e, extra: { x: 40, y: 40, w: 240, h: 100, color: [250, 250, 250] } }); }
};

export function buildPairs(designs = 20, devDesigns = 12) {
  const pairs = [];
  for (let n = 0; n < designs; n++) {
    const d = design(n);
    const base = visualSignature(render(d));
    const split = n < devDesigns ? 'dev' : 'heldout';
    for (const [name, make] of Object.entries(SAME)) pairs.push({ id: `${n}-${name}`, split, same: true, a: base, b: visualSignature(make(d, n)) });
    for (const [name, make] of Object.entries(DIFFERENT)) pairs.push({ id: `${n}-${name}`, split, same: false, a: base, b: visualSignature(make(d, n)) });
  }
  return pairs.map((p) => ({ ...p, distance: visualDistance(p.a, p.b) }));
}

export function score(pairs, t = THRESHOLDS) {
  const s = { tp: 0, fp: 0, fn: 0, tn: 0, misses: [] };
  for (const p of pairs) {
    const alike = p.distance.layout <= t.layout && p.distance.color <= t.color;
    if (alike && p.same) s.tp++; else if (alike) { s.fp++; s.misses.push({ ...p, said: 'alike' }); }
    else if (p.same) { s.fn++; s.misses.push({ ...p, said: 'different' }); } else s.tn++;
  }
  s.precision = s.tp + s.fp ? s.tp / (s.tp + s.fp) : 1;
  s.recall = s.tp + s.fn ? s.tp / (s.tp + s.fn) : 1;
  return s;
}

/** Best thresholds on a split: full precision first (a false "these look the same" is the costly error), then recall, then the strictest. */
export function sweep(pairs) {
  const better = (x, y) => { for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
  let best = null;
  for (let l = 2; l <= 40; l++) {
    for (let c = 1; c <= 30; c++) {
      const t = { layout: l / 100, color: c / 100 };
      const s = score(pairs, t);
      const key = [s.precision, s.recall, -(t.layout + t.color)];
      if (!best || better(key, best.key)) best = { t, s, key };
    }
  }
  return best;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const pairs = buildPairs();
  const pct = (x) => `${(100 * x).toFixed(1)}%`;
  console.log(`\nVisual distinctness eval · ${pairs.length} labelled pairs · thresholds layout ≤ ${THRESHOLDS.layout}, colour ≤ ${THRESHOLDS.color}\n`);
  for (const split of ['dev', 'heldout']) {
    const s = score(pairs.filter((p) => p.split === split));
    console.log(`  ${split.padEnd(8)} ${String(s.tp + s.fp + s.fn + s.tn).padStart(4)} pairs   "looks alike": precision ${pct(s.precision)}  recall ${pct(s.recall)}   (TP ${s.tp} FP ${s.fp} FN ${s.fn} TN ${s.tn})`);
    for (const m of s.misses) console.log(`      ${m.id.padEnd(16)} ${m.same ? 'same' : 'different'}, said ${m.said}   layout ${m.distance.layout.toFixed(3)} colour ${m.distance.color.toFixed(3)}`);
  }
  if (process.argv.includes('--sweep')) {
    const b = sweep(pairs.filter((p) => p.split === 'dev'));
    console.log(`\n  best on dev: layout ≤ ${b.t.layout}, colour ≤ ${b.t.color} → precision ${pct(b.s.precision)}, recall ${pct(b.s.recall)}`);
  }
  console.log('');
}
