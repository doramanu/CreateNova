// Turning a person-segmentation mask into a clean cut-out. Pure functions on typed arrays, so they run in
// tests without a browser; web/js/cutout.js runs the model and calls these.

/** Photos are cut out at most this many pixels on the long side: sharp enough for a 1280x720 thumbnail, small enough to upload. */
export const CUTOUT_MAX_SIDE = 1600;
/** Below this share of the frame, the model found no one worth cutting out. */
export const MIN_SUBJECT_SHARE = 0.01;

/**
 * Alpha (0-255) from the model's background confidence (0-1 per pixel). The model's edges are soft over several
 * pixels; stretching the middle of the range makes them crisp without a hard stair-step.
 */
export function alphaFromBackground(background, { low = 0.3, high = 0.7 } = {}) {
  const alpha = new Uint8ClampedArray(background.length);
  const span = high - low;
  for (let i = 0; i < background.length; i++) alpha[i] = ((1 - background[i] - low) / span) * 255;
  return alpha;
}

/** Share of the frame that is clearly subject. */
export function subjectShare(alpha, threshold = 128) {
  let n = 0;
  for (let i = 0; i < alpha.length; i++) if (alpha[i] >= threshold) n++;
  return alpha.length ? n / alpha.length : 0;
}

/**
 * Keeps the main subject and anyone of similar size beside them, and drops small blobs the model mistook for a
 * person (a coat on a hook, a face on a poster). Soft edge pixels survive only next to a kept subject.
 * Changes `alpha` in place and returns it.
 */
export function keepMainSubjects(alpha, width, height, { threshold = 128, minShare = 0.15, edge = 4 } = {}) {
  const n = width * height;
  const label = new Int32Array(n).fill(-1);
  const sizes = [];
  const queue = new Int32Array(n);
  for (let start = 0; start < n; start++) {
    if (label[start] !== -1 || alpha[start] < threshold) continue;
    const id = sizes.length;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    label[start] = id;
    while (head < tail) {
      const p = queue[head++];
      const x = p % width;
      const neighbours = [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width];
      for (const q of neighbours) {
        if (q < 0 || q >= n || label[q] !== -1 || alpha[q] < threshold) continue;
        label[q] = id;
        queue[tail++] = q;
      }
    }
    sizes.push(tail);
  }
  const largest = Math.max(0, ...sizes);
  const kept = new Uint8Array(n);
  for (let p = 0; p < n; p++) if (label[p] !== -1 && sizes[label[p]] >= largest * minShare) kept[p] = 1;
  const near = dilate(kept, width, height, edge);
  for (let p = 0; p < n; p++) if (!near[p]) alpha[p] = 0;
  return alpha;
}

/** A square max filter of radius `r` on a 0/1 mask, done as two one-dimensional passes. */
export function dilate(mask, width, height, r) {
  if (r <= 0) return mask.slice();
  const rows = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let last = -Infinity; // the nearest set pixel at or left of x
    for (let x = 0; x < width; x++) {
      if (mask[row + x]) last = x;
      if (x - last <= r) rows[row + x] = 1;
    }
    last = Infinity;
    for (let x = width - 1; x >= 0; x--) {
      if (mask[row + x]) last = x;
      if (last - x <= r) rows[row + x] = 1;
    }
  }
  const out = new Uint8Array(mask.length);
  for (let x = 0; x < width; x++) {
    let last = -Infinity;
    for (let y = 0; y < height; y++) {
      if (rows[y * width + x]) last = y;
      if (y - last <= r) out[y * width + x] = 1;
    }
    last = Infinity;
    for (let y = height - 1; y >= 0; y--) {
      if (rows[y * width + x]) last = y;
      if (last - y <= r) out[y * width + x] = 1;
    }
  }
  return out;
}

/** The subject's bounding box, padded a little so an outline has room, or null when there is no subject. */
export function subjectBox(alpha, width, height, { threshold = 16, pad = 0.03 } = {}) {
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x] < threshold) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  if (x1 < 0) return null;
  const p = Math.round(pad * Math.max(width, height));
  const x = Math.max(0, x0 - p);
  const y = Math.max(0, y0 - p);
  return { x, y, w: Math.min(width, x1 + 1 + p) - x, h: Math.min(height, y1 + 1 + p) - y };
}

/**
 * Where the cut-out goes so the person stays exactly where they were in the thumbnail: `crop` is the subject's
 * box as fractions of the photo, `layer` the photo's box in the thumbnail.
 */
export function placeCutout(layer, crop) {
  return {
    x: Math.round(layer.x + crop.x * layer.w),
    y: Math.round(layer.y + crop.y * layer.h),
    w: Math.max(20, Math.round(crop.w * layer.w)),
    h: Math.max(20, Math.round(crop.h * layer.h))
  };
}
