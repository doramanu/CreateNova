import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { decodePng } from '../server/lib/png.js';
import { crc32 } from '../server/lib/zip.js';
import { makePng } from './helpers.js';
import { visualSignature, visualDistance, looksAlike, dhash } from '../shared/visual.js';
import { buildPairs, score } from '../eval/visual.js';

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

/** RGBA PNG whose rows cycle through all five filter types, so the decoder's unfiltering is exercised. */
function filteredPng(width, height, pixel) {
  const bpp = 4, stride = width * bpp;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) px.set(pixel(x, y), y * stride + x * bpp);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  const rows = [];
  for (let y = 0; y < height; y++) {
    const f = y % 5, row = Buffer.alloc(stride + 1);
    row[0] = f;
    for (let x = 0; x < stride; x++) {
      const v = px[y * stride + x], a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = y && x >= bpp ? px[(y - 1) * stride + x - bpp] : 0;
      row[x + 1] = (v - [0, a, b, (a + b) >> 1, paeth(a, b, c)][f]) & 0xff;
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6;
  return { png: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]), px };
}

test('PNG decoding handles every row filter, RGB and RGBA, and refuses what it cannot read', () => {
  const pixel = (x, y) => [(x * 37 + y) & 0xff, (y * 11) & 0xff, (x ^ y) & 0xff, 128 + ((x + y) & 0x7f)];
  const { png, px } = filteredPng(23, 17, pixel);
  const img = decodePng(png);
  assert.deepEqual([img.width, img.height], [23, 17]);
  assert.deepEqual(Buffer.from(img.data), px);

  const rgb = decodePng(makePng(40, 30, [20, 40, 60]));
  assert.deepEqual([...rgb.data.slice(0, 4)], [20, 40, 60, 255]);

  assert.equal(decodePng(Buffer.from('not a png')), null);
  const truncated = makePng(40, 30);
  assert.equal(decodePng(truncated.subarray(0, truncated.length - 30)), null);
});

test('signatures ignore resolution and re-encoding, and see layout and colour changes', () => {
  const draw = (w, h, { box = 'left', bg = [20, 30, 60] } = {}) => {
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const inBox = y > h * 0.2 && y < h * 0.8 && (box === 'left' ? x < w * 0.4 : x > w * 0.6);
      data.set(inBox ? [240, 200, 40, 255] : [...bg, 255], (y * w + x) * 4);
    }
    return { width: w, height: h, data };
  };
  const base = visualSignature(draw(1280, 720));
  assert.match(base, /^v1:[0-9a-f]{16}:[0-9a-f]{96}$/);
  const quarter = visualDistance(base, visualSignature(draw(320, 180)));
  assert.ok(quarter.layout === 0 && quarter.color < 0.01, `same picture at a quarter of the size: ${JSON.stringify(quarter)}`);
  assert.ok(looksAlike(base, visualSignature(draw(640, 360))));
  assert.ok(!looksAlike(base, visualSignature(draw(1280, 720, { box: 'right' }))), 'subject on the other side');
  assert.ok(!looksAlike(base, visualSignature(draw(1280, 720, { bg: [230, 230, 220] }))), 'same layout, new background');
  assert.equal(visualDistance(base, 'garbage'), null);
  assert.equal(looksAlike(base, null), false);

  // A flat image has no edges: noise in it must not invent any.
  const flat = { width: 100, height: 60, data: new Uint8ClampedArray(100 * 60 * 4).map((_, i) => (i % 4 === 3 ? 255 : 120 + ((i * 7919) % 9) - 4)) };
  assert.equal(dhash(flat), '0000000000000000');
});

test('the visual eval holds its held-out numbers (thresholds were chosen on dev)', () => {
  const pairs = buildPairs();
  assert.equal(pairs.length, 220);
  const dev = score(pairs.filter((p) => p.split === 'dev'));
  const held = score(pairs.filter((p) => p.split === 'heldout'));
  assert.equal(dev.precision, 1);
  assert.ok(dev.recall >= 0.97, `dev recall ${dev.recall}`);
  assert.ok(held.precision >= 0.95 && held.recall >= 0.95, `held out ${held.precision} / ${held.recall}`);
});
