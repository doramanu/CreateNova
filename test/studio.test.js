import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, makePng, DEMO_TRANSCRIPT } from './helpers.js';
import { imageInfo } from '../server/lib/imageInfo.js';
import { applyBrand, defaultLayerDoc, proceduralBackground, validateBrand, DEFAULT_BRAND } from '../shared/layers.js';
import { percentile, summarizeJobs } from '../server/metrics.js';

const brief = { title: 'Budget mic audio', topic: 'Home Recording Audio', transcript: DEMO_TRANSCRIPT };

async function upload(srv, projectId, buf, type = 'image/png') {
  const res = await fetch(`${srv.base}/api/projects/${projectId}/assets`, { method: 'POST', headers: { 'Content-Type': type, 'X-Filename': 'me.png', 'X-CreateNova': '1' }, body: buf });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function generate(srv, projectId, slots) {
  const res = await srv.call('POST', `/api/projects/${projectId}/generate`, slots ? { slots } : {});
  await srv.runner.wait(res.body.job.id);
  return (await srv.call('GET', `/api/projects/${projectId}`)).body;
}

test('uploads are identified from their bytes and limited in size and count', async () => {
  const srv = await startTestServer();
  const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;

  const ok = await upload(srv, id, makePng(400, 600));
  assert.equal(ok.status, 201);
  assert.equal(ok.body.width, 400);
  assert.match(ok.body.src, /^\/assets\/[0-9a-f-]+\.png$/);
  const served = await fetch(srv.base + ok.body.src);
  assert.equal(served.status, 200);
  assert.match(served.headers.get('cache-control'), /immutable/);

  assert.equal((await upload(srv, id, Buffer.from('<svg onload=alert(1)>'), 'image/png')).status, 415, 'content, not Content-Type, decides');
  assert.equal((await upload(srv, id, makePng(20, 20))).status, 400, 'too small');
  assert.equal((await upload(srv, id, Buffer.alloc(9 * 1024 * 1024))).status, 413, 'too large');
  const wrongType = await fetch(`${srv.base}/api/projects/${id}/assets`, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'X-CreateNova': '1' }, body: 'hi' });
  assert.equal(wrongType.status, 415);

  const listed = (await srv.call('GET', `/api/projects/${id}/assets`)).body;
  assert.equal(listed.length, 1);
  await srv.close();
});

test('WebP headers (lossy, lossless, extended) are read correctly', () => {
  const vp8x = Buffer.alloc(30);
  vp8x.write('RIFF', 0); vp8x.write('WEBP', 8); vp8x.write('VP8X', 12);
  vp8x.writeUIntLE(1279, 24, 3); vp8x.writeUIntLE(719, 27, 3);
  assert.deepEqual(imageInfo(vp8x), { format: 'webp', width: 1280, height: 720 });
  const vp8l = Buffer.alloc(30);
  vp8l.write('RIFF', 0); vp8l.write('WEBP', 8); vp8l.write('VP8L', 12); vp8l[20] = 0x2f;
  vp8l.writeUInt32LE((99) | (49 << 14), 21);
  assert.deepEqual(imageInfo(vp8l), { format: 'webp', width: 100, height: 50 });
});

test('the brand kit is validated, applied to new generations, and the face must belong to the project', async () => {
  const srv = await startTestServer();
  const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;
  const other = (await srv.call('POST', '/api/projects', { title: 'Other' })).body.project.id;
  const face = (await upload(srv, id, makePng(500, 700))).body;
  const foreign = (await upload(srv, other, makePng(500, 700))).body;

  assert.equal((await srv.call('PATCH', `/api/projects/${id}`, { brand: { textColor: 'yellow' } })).status, 400);
  assert.equal((await srv.call('PATCH', `/api/projects/${id}`, { brand: { face: { assetId: foreign.id, src: foreign.src, width: 1, height: 1 } } })).status, 400);

  const brand = { palette: ['#101820', '#f2aa4c', '#fefefe'], textColor: '#ffe14d', strokeColor: '#101820', font: 'condensed',
    face: { assetId: face.id, src: '/assets/tampered.png', width: 1, height: 1 } };
  const saved = await srv.call('PATCH', `/api/projects/${id}`, { brand });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.project.brand.face.src, face.src, 'the server fills in face details from the stored asset');
  assert.equal(saved.body.project.brand.face.width, 500);

  const bundle = await generate(srv, id);
  for (const v of bundle.variants) {
    const text = v.layers.layers.find((l) => l.type === 'text');
    const img = v.layers.layers.find((l) => l.type === 'image');
    assert.equal(text.color, '#ffe14d');
    assert.equal(text.font, 'condensed');
    assert.equal(img.role, 'face');
    assert.equal(img.src, face.src);
    assert.ok(text.x + text.w <= img.x, 'text is kept clear of the face');
    assert.deepEqual([...v.layers.background.palette].sort(), [...brand.palette].sort());
  }
  assert.notDeepEqual(bundle.variants[0].layers.background.palette, bundle.variants[1].layers.background.palette, 'options stay visually distinct');

  const deleteInUse = await srv.call('DELETE', `/api/assets/${face.id}`);
  assert.equal(deleteInUse.status, 409);
  await srv.close();
});

test('a thumbnail can only reference images from its own project', async () => {
  const srv = await startTestServer();
  const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;
  const other = (await srv.call('POST', '/api/projects', { title: 'Other' })).body.project.id;
  const mine = (await upload(srv, id, makePng(300, 300))).body;
  const theirs = (await upload(srv, other, makePng(300, 300))).body;
  const v = (await generate(srv, id)).variants[0];

  const withImage = (asset) => ({ ...v.layers, layers: [...v.layers.layers, { id: 'i9', type: 'image', assetId: asset.id, src: asset.src, x: 10, y: 10, w: 200, h: 200, opacity: 1 }] });
  const bad = await srv.call('PUT', `/api/variants/${v.id}`, { baseVersion: v.version, layers: withImage(theirs) });
  assert.equal(bad.status, 400);
  const good = await srv.call('PUT', `/api/variants/${v.id}`, { baseVersion: v.version, layers: withImage(mine) });
  assert.equal(good.status, 200);
  const bg = await srv.call('PUT', `/api/variants/${v.id}`, { baseVersion: good.body.version, layers: { ...good.body.layers, background: { type: 'image', src: mine.src } } });
  assert.equal(bg.status, 200, 'an upload can be the background');

  assert.equal((await srv.call('DELETE', `/api/assets/${mine.id}`)).status, 409, 'in use');
  const unused = (await upload(srv, id, makePng(300, 300))).body;
  assert.equal((await srv.call('DELETE', `/api/assets/${unused.id}`)).status, 204);
  assert.equal((await fetch(srv.base + unused.src)).status, 404, 'file removed');
  await srv.close();
});

test('applyBrand restyles without touching wording or moving existing layers', () => {
  const doc = defaultLayerDoc({ thumbnailText: 'MY WORDS', background: proceduralBackground(1, ['#000000', '#111111', '#222222']) });
  doc.layers[0].x = 300;
  const brand = { ...DEFAULT_BRAND, palette: ['#aa0000', '#00aa00', '#0000aa'], textColor: '#00ffff', font: 'rounded' };
  assert.deepEqual(validateBrand(brand), []);
  const out = applyBrand(doc, brand, 'problem');
  assert.equal(out.layers[0].text, 'MY WORDS');
  assert.equal(out.layers[0].x, 300);
  assert.equal(out.layers[0].color, '#00ffff');
  assert.deepEqual(out.background.palette, ['#00aa00', '#aa0000', '#0000aa']);
  assert.equal(doc.layers[0].color, '#ffffff', 'input is not mutated');
});

test('metrics report latency percentiles and failure rates', async () => {
  assert.equal(percentile([5, 1, 3, 2, 4], 50), 3);
  assert.equal(percentile([1, 2, 3, 4, 100], 95), 100);
  assert.equal(percentile([], 50), null);
  const s = summarizeJobs([
    { status: 'succeeded', ms: 100, results: { 0: { status: 'succeeded', attempts: 1, ms: 30 }, 1: { status: 'succeeded', attempts: 2, ms: 60 } } },
    { status: 'partial', ms: 300, results: { 0: { status: 'failed', attempts: 2, ms: 90 }, 1: { status: 'cancelled' } } }
  ]);
  assert.equal(s.options.total, 3);
  assert.equal(s.options.failureRate, 0.3333);
  assert.equal(s.options.retryRate, 0.6667);
  assert.equal(s.jobs.byStatus.partial, 1);

  const srv = await startTestServer();
  const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;
  await generate(srv, id);
  const m = (await srv.call('GET', '/api/metrics')).body;
  assert.equal(m.jobs.total, 1);
  assert.equal(m.options.total, 3);
  assert.equal(m.options.failureRate, 0);
  assert.ok(m.options.p95Ms >= 0);
  await srv.close();
});
