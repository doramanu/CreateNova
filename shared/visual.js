// Visual signatures for thumbnails: is this image, to someone scrolling a feed, the same picture as that one?
//
// Two parts, both computed from a box-filtered downscale so the result does not depend on resolution:
// - layout: a 64-bit difference hash (dHash) of luminance on a 9x8 grid. Each bit says whether a cell is
//   brighter than its right-hand neighbour, which survives re-encoding, small brightness changes and
//   rescaling, and changes when the composition changes.
// - colour: the mean colour of each cell on a 4x4 grid. dHash ignores colour, but the same layout in a
//   different palette is a different thumbnail to a viewer (and a legitimate thing to test).
//
// Runs in the browser (from a canvas's ImageData) and on the server (from a decoded PNG). Pure functions.

export const SIGNATURE_VERSION = 'v1';
const COLOR_GRID = 4;

/**
 * Area-averages an RGBA image (composited over white) down to cols x rows cells.
 * Returns per-cell [r, g, b] in 0..255.
 */
export function downscale({ data, width, height }, cols, rows) {
  const sums = new Float64Array(cols * rows * 4); // r, g, b, weight
  for (let y = 0; y < height; y++) {
    const cy = Math.min(rows - 1, Math.floor((y * rows) / height));
    for (let x = 0; x < width; x++) {
      const cx = Math.min(cols - 1, Math.floor((x * cols) / width));
      const i = (y * width + x) * 4;
      const a = data[i + 3] / 255;
      const o = (cy * cols + cx) * 4;
      sums[o] += data[i] * a + 255 * (1 - a);
      sums[o + 1] += data[i + 1] * a + 255 * (1 - a);
      sums[o + 2] += data[i + 2] * a + 255 * (1 - a);
      sums[o + 3] += 1;
    }
  }
  const cells = [];
  for (let c = 0; c < cols * rows; c++) {
    const w = sums[c * 4 + 3] || 1;
    cells.push([sums[c * 4] / w, sums[c * 4 + 1] / w, sums[c * 4 + 2] / w]);
  }
  return cells;
}

const luma = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

// A cell must be this much brighter (0-255) than its neighbour to set a bit. Plain dHash compares equal cells
// in flat areas, which most thumbnails are full of, and re-encoding noise then flips those bits at random.
// Cell averages shrink pixel noise far below this, so real edges still register.
const EDGE = 2;

/** dHash: 64 bits as 16 hex characters. */
export function dhash(image) {
  const cells = downscale(image, 9, 8).map(luma);
  let out = '';
  for (let row = 0; row < 8; row++) {
    let byte = 0;
    for (let col = 0; col < 8; col++) byte = (byte << 1) | (cells[row * 9 + col] > cells[row * 9 + col + 1] + EDGE ? 1 : 0);
    out += hex2(byte);
  }
  return out;
}

/** "v1:<16 hex dHash>:<96 hex: 4x4 cells of rgb>" */
export function visualSignature(image) {
  if (!image?.width || !image?.height) return null;
  const colors = downscale(image, COLOR_GRID, COLOR_GRID).map((c) => c.map(hex2).join('')).join('');
  return `${SIGNATURE_VERSION}:${dhash(image)}:${colors}`;
}

function parse(sig) {
  const m = /^v1:([0-9a-f]{16}):([0-9a-f]{96})$/.exec(String(sig || ''));
  if (!m) return null;
  const colors = [];
  for (let i = 0; i < 96; i += 6) colors.push([0, 2, 4].map((k) => parseInt(m[2].slice(i + k, i + k + 2), 16)));
  return { hash: m[1], colors };
}

function hamming(a, b) {
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

/**
 * How far apart two signatures are. layout: 0..1 (share of dHash bits that differ);
 * color: 0..1 (mean per-cell RGB distance over the largest possible). null if either is missing.
 */
export function visualDistance(a, b) {
  const pa = parse(a), pb = parse(b);
  if (!pa || !pb) return null;
  const max = Math.sqrt(3) * 255;
  const color = pa.colors.reduce((s, c, i) => s + Math.hypot(c[0] - pb.colors[i][0], c[1] - pb.colors[i][1], c[2] - pb.colors[i][2]), 0) / (pa.colors.length * max);
  return { layout: hamming(pa.hash, pb.hash) / 64, color };
}

// Chosen on the dev pairs in eval/visual (npm run eval:visual), then checked on held-out pairs.
export const THRESHOLDS = { layout: 0.11, color: 0.04 };

/** Near-duplicate: a viewer would see the same picture. Both the layout and the colours must be close. */
export function looksAlike(a, b, t = THRESHOLDS) {
  const d = visualDistance(a, b);
  return Boolean(d) && d.layout <= t.layout && d.color <= t.color;
}
