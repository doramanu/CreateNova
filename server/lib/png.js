// A minimal PNG decoder for the images this app produces and accepts: 8-bit greyscale, RGB, grey+alpha,
// RGBA or palette, not interlaced. Returns RGBA pixels, or null for anything else (16-bit, interlaced,
// corrupt), so callers can say "not checked" instead of guessing.
import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const MAX_PIXELS = 4096 * 4096;

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIGNATURE)) return null;
  let width = 0, height = 0, depth = 0, type = -1, interlace = 0, palette = null, alpha = null;
  const idat = [];
  let headers = 0;
  for (let i = 8; i + 8 <= buf.length;) {
    const len = buf.readUInt32BE(i);
    const name = buf.toString('ascii', i + 4, i + 8);
    const body = buf.subarray(i + 8, i + 8 + len);
    if (body.length !== len) return null;
    if (name === 'IHDR') {
      // Exactly one 13-byte header, first: a short or repeated one is a corrupt (or crafted) file.
      if (len !== 13 || ++headers > 1 || i !== 8) return null;
      width = body.readUInt32BE(0); height = body.readUInt32BE(4);
      depth = body[8]; type = body[9]; interlace = body[12];
    } else if (name === 'PLTE') palette = body;
    else if (name === 'tRNS') alpha = body;
    else if (name === 'IDAT') idat.push(body);
    else if (name === 'IEND') break;
    i += 12 + len;
  }
  const channels = CHANNELS[type];
  if (!channels || depth !== 8 || interlace !== 0 || !width || !height || width * height > MAX_PIXELS || (type === 3 && !palette)) return null;

  const stride = width * channels;
  const expected = height * (stride + 1);
  let raw;
  // Inflate no more than the image can hold: a small file of compressed zeros could otherwise expand to
  // gigabytes and stall the server. Anything that would overflow this limit is not a valid image of this size.
  try { raw = zlib.inflateSync(Buffer.concat(idat), { maxOutputLength: expected }); } catch { return null; }
  if (raw.length < expected) return null;

  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? px[out + x - channels] : 0;
      const up = y ? px[out - stride + x] : 0;
      const upLeft = y && x >= channels ? px[out - stride + x - channels] : 0;
      let v = line[x];
      if (filter === 1) v += left;
      else if (filter === 2) v += up;
      else if (filter === 3) v += (left + up) >> 1;
      else if (filter === 4) v += paeth(left, up, upLeft);
      else if (filter !== 0) return null;
      px[out + x] = v & 0xff;
    }
  }

  const data = new Uint8ClampedArray(width * height * 4);
  for (let p = 0, q = 0; p < width * height; p++, q += channels) {
    const o = p * 4;
    if (type === 6) { data[o] = px[q]; data[o + 1] = px[q + 1]; data[o + 2] = px[q + 2]; data[o + 3] = px[q + 3]; }
    else if (type === 2) { data[o] = px[q]; data[o + 1] = px[q + 1]; data[o + 2] = px[q + 2]; data[o + 3] = 255; }
    else if (type === 0) { data[o] = data[o + 1] = data[o + 2] = px[q]; data[o + 3] = 255; }
    else if (type === 4) { data[o] = data[o + 1] = data[o + 2] = px[q]; data[o + 3] = px[q + 1]; }
    else {
      const k = px[q] * 3;
      data[o] = palette[k]; data[o + 1] = palette[k + 1]; data[o + 2] = palette[k + 2];
      data[o + 3] = alpha && px[q] < alpha.length ? alpha[px[q]] : 255;
    }
  }
  return { width, height, data };
}
