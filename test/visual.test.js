import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { decodePng } from '../server/lib/png.js';
import { crc32 } from '../server/lib/zip.js';
import { makePng, startTestServer, DEMO_TRANSCRIPT } from './helpers.js';
import { visualSignature, visualDistance, looksAlike, dhash } from '../shared/visual.js';
import { buildPairs, score } from '../eval/visual.js';
import { reviewPackage } from '../shared/review.js';
import { parseTranscript } from '../shared/transcript.js';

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

test('exports sign thumbnails, flag look-alike options, and find look-alikes from your own earlier videos only', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', SIGNUP: 'open' } });
  const url = (rgb) => `data:image/png;base64,${makePng(1280, 720, rgb).toString('base64')}`;
  // The smallest JPEG the export accepts: SOI, an SOF0 header saying 1280x720, EOI. Never decoded.
  const jpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9]).toString('base64')}`;
  try {
    const exportAll = async (c, title, images) => {
      const project = (await c.call('POST', '/api/projects', { title, transcript: DEMO_TRANSCRIPT })).body.project;
      await srv.runner.wait((await c.call('POST', `/api/projects/${project.id}/generate`, {})).body.job.id);
      const variants = (await c.call('GET', `/api/projects/${project.id}`)).body.variants;
      const res = await c.call('POST', `/api/projects/${project.id}/exports`, { variants: variants.map((v, i) => ({ id: v.id, version: v.version, image: images[i] })), acknowledgeFlags: true });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body;
    };
    const signUp = async (email) => { const c = srv.client(); await c.call('POST', '/api/auth/signup', { agree: true, email, password: 'correct horse battery' }); return c; };
    const a = await signUp('a@example.com');
    const b = await signUp('b@example.com');

    const RED = [200, 30, 30], BLUE = [30, 60, 200], GREEN = [40, 160, 80];
    const first = await exportAll(a, 'Mic video', [url(RED), url(RED), url(BLUE)]);
    const [one, two, three] = first.variants;
    assert.match(one.visual, /^v1:/);
    assert.equal(one.visual, two.visual);
    assert.notEqual(one.visual, three.visual);
    // Options 1 and 2 look the same: the review says so for both of them and not for option 3, as a warning.
    const segments = parseTranscript(DEMO_TRANSCRIPT);
    const vs = first.variants.map((v) => ({ id: v.variantId, slot: v.option - 1, title: v.title, layers: { layers: [] } }));
    const r = reviewPackage(vs, segments, { signatures: Object.fromEntries(first.variants.map((v) => [v.variantId, v.visual])) });
    const alike = (v) => r[v.variantId].flags.filter((f) => f.code === 'thumbnail-looks-alike');
    assert.deepEqual([alike(one).length, alike(two).length, alike(three).length], [1, 1, 0]);
    assert.equal(alike(one)[0].severity, 'warning');
    assert.match(alike(one)[0].message, /option 2's/);
    assert.deepEqual([one.lookalikes, three.lookalikes], [[], []], 'nothing earlier to look like');

    const second = await exportAll(a, 'Sourdough video', [url(GREEN), url(BLUE), jpeg]);
    assert.deepEqual(second.variants[1].lookalikes.map((l) => [l.projectTitle, l.option]), [['Mic video', 3]]);
    assert.deepEqual(second.variants[0].lookalikes, []);
    assert.equal(second.variants[2].visual, null, 'a JPEG is recorded as not checked');

    const other = await exportAll(b, 'Their video', [url(BLUE), url(GREEN), url(RED)]);
    assert.ok(other.variants.every((v) => v.lookalikes.length === 0), 'never matched against another account');
  } finally {
    await srv.close();
  }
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
