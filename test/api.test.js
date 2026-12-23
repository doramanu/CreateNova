import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, pngDataUrl, makePng, DEMO_TRANSCRIPT } from './helpers.js';
import { createFixtureTextProvider } from '../server/providers/fixtureText.js';
import { ProviderError } from '../server/lib/errors.js';

const brief = { title: 'Budget mic audio', topic: 'Home Recording Audio', transcript: DEMO_TRANSCRIPT };

async function generate(srv, projectId, slots) {
  const res = await srv.call('POST', `/api/projects/${projectId}/generate`, slots ? { slots } : {});
  assert.equal(res.status, 202, JSON.stringify(res.body));
  await srv.runner.wait(res.body.job.id);
  return (await srv.call('GET', `/api/jobs/${res.body.job.id}`)).body;
}

test('transcript -> three distinct options -> edit -> validated export -> survives a restart', async () => {
  let srv = await startTestServer();
  const created = await srv.call('POST', '/api/projects', brief);
  assert.equal(created.status, 201);
  const id = created.body.project.id;
  assert.equal(created.body.project.stage, 'ready to generate');
  assert.ok(created.body.segments.length >= 10);

  const job = await generate(srv, id);
  assert.equal(job.status, 'succeeded');
  assert.equal(job.done, 3);

  let bundle = (await srv.call('GET', `/api/projects/${id}`)).body;
  assert.equal(bundle.variants.length, 3);
  assert.equal(new Set(bundle.variants.map((v) => v.title)).size, 3);
  assert.deepEqual(bundle.variants.map((v) => v.angle), ['outcome', 'problem', 'proof']);
  assert.ok(bundle.variants.every((v) => v.evidenceSegmentIds.length > 0), 'every option cites transcript evidence');

  const review = (await srv.call('GET', `/api/projects/${id}/review`)).body;
  for (const v of bundle.variants) {
    assert.equal(review[v.id].counts.error, 0, `fixture output should be grounded: ${v.title}`);
    assert.ok(!review[v.id].flags.some((f) => f.code === 'duplicate-angle'), 'options should be distinct');
  }

  // Edit with optimistic concurrency.
  const first = bundle.variants[0];
  const edited = await srv.call('PUT', `/api/variants/${first.id}`, { baseVersion: first.version, title: 'Clean Home Audio With a $39 Dynamic Mic' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.version, 2);
  const stale = await srv.call('PUT', `/api/variants/${first.id}`, { baseVersion: 1, title: 'Lost update' });
  assert.equal(stale.status, 409);

  // Export the edited version.
  const exp = await srv.call('POST', `/api/projects/${id}/exports`, { variants: [{ id: first.id, version: 2, image: pngDataUrl() }] });
  assert.equal(exp.status, 201, JSON.stringify(exp.body));
  assert.equal(exp.body.variants[0].version, 2);
  assert.equal(exp.body.variants[0].title, 'Clean Home Audio With a $39 Dynamic Mic');
  assert.match(exp.body.variants[0].sha256, /^[0-9a-f]{64}$/);

  const file = await fetch(`${srv.base}/api/exports/${exp.body.exportId}/files/${exp.body.variants[0].file}`);
  assert.equal(file.status, 200);
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer()).slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  const zip = await fetch(`${srv.base}/api/exports/${exp.body.exportId}/bundle.zip`);
  assert.equal(zip.headers.get('content-type'), 'application/zip');
  assert.deepEqual([...new Uint8Array(await zip.arrayBuffer()).slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  assert.equal((await srv.call('GET', `/api/exports/${exp.body.exportId}/files/..%2F..%2Fcreatenova.db`)).status, 404);

  // Restart against the same data directory: nothing is lost.
  const dir = srv.dir;
  await srv.close();
  srv = await startTestServer({ dataDir: dir });
  bundle = (await srv.call('GET', `/api/projects/${id}`)).body;
  assert.equal(bundle.project.stage, 'exported');
  assert.equal(bundle.variants[0].version, 2);
  assert.equal(bundle.exports[0].exportId, exp.body.exportId);
  const versions = (await srv.call('GET', `/api/variants/${first.id}/versions`)).body;
  assert.deepEqual(versions.map((v) => v.source), ['edit', 'generated']);
  await srv.close();
});

test('a provider failure on one option keeps the others, and retrying it preserves user edits', async () => {
  const failing = new Set([1]);
  const fixture = createFixtureTextProvider();
  const provider = {
    name: 'flaky',
    async generate(input) {
      if (failing.has(input.slot)) throw new ProviderError('model overloaded', { retryable: false });
      return fixture.generate(input);
    }
  };
  const srv = await startTestServer({ providers: { text: provider } });
  const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;

  const job = await generate(srv, id);
  assert.equal(job.status, 'partial');
  assert.equal(job.results[1].status, 'failed');
  assert.match(job.results[1].error, /overloaded/);

  let { variants } = (await srv.call('GET', `/api/projects/${id}`)).body;
  assert.deepEqual(variants.map((v) => v.status), ['ready', 'failed', 'ready']);
  assert.equal((await srv.call('PUT', `/api/variants/${variants[1].id}`, { baseVersion: 0, title: 'Nope nope nope' })).status, 409);

  const edit = await srv.call('PUT', `/api/variants/${variants[0].id}`, { baseVersion: 1, title: 'My own edited title here' });
  assert.equal(edit.status, 200);

  failing.clear();
  const retry = await generate(srv, id, [1]);
  assert.equal(retry.status, 'succeeded');
  ({ variants } = (await srv.call('GET', `/api/projects/${id}`)).body);
  assert.deepEqual(variants.map((v) => v.status), ['ready', 'ready', 'ready']);
  assert.equal(variants[0].title, 'My own edited title here', 'retry must not touch other options');
  assert.equal(variants[0].version, 2);
  await srv.close();
});

test('retryable errors are retried a bounded number of times; invalid model output is rejected', async () => {
  const calls = { 0: 0, 1: 0, 2: 0 };
  const fixture = createFixtureTextProvider();
  const provider = {
    name: 'stub',
    async generate(input) {
      calls[input.slot]++;
      if (input.slot === 0 && calls[0] === 1) throw new ProviderError('HTTP 503', { retryable: true });
      if (input.slot === 2) return { title: '', thumbnailText: 'x', evidenceSegmentIds: 'nope' };
      return fixture.generate(input);
    }
  };
  const srv = await startTestServer({ providers: { text: provider } });
  const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;
  const job = await generate(srv, id);
  assert.equal(job.results[0].status, 'succeeded');
  assert.equal(job.results[0].attempts, 2);
  assert.equal(job.results[2].status, 'failed');
  assert.match(job.results[2].error, /invalid output/);
  assert.equal(calls[2], 2, 'invalid output is retryable but bounded');
  await srv.close();
});

test('a repeat request while a job runs returns the same job, and cancel stops the remaining options', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const fixture = createFixtureTextProvider();
  const provider = { name: 'slow', async generate(input) { await gate; return fixture.generate(input); } };
  const srv = await startTestServer({ providers: { text: provider } });
  const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;

  const a = await srv.call('POST', `/api/projects/${id}/generate`, {});
  const b = await srv.call('POST', `/api/projects/${id}/generate`, {});
  assert.equal(a.status, 202);
  assert.equal(b.status, 200);
  assert.equal(b.body.reused, true);
  assert.equal(b.body.job.id, a.body.job.id);

  assert.equal((await srv.call('POST', `/api/jobs/${a.body.job.id}/cancel`)).status, 200);
  release();
  await srv.runner.wait(a.body.job.id);
  const job = (await srv.call('GET', `/api/jobs/${a.body.job.id}`)).body;
  assert.equal(job.status, 'cancelled');
  assert.equal(job.results[0].status, 'succeeded', 'work finished before the cancel is kept');
  assert.equal(job.results[2].status, 'cancelled');
  await srv.close();
});

test('exports are validated from the bytes and unsupported promises need acknowledgement', async () => {
  const srv = await startTestServer({ seedDemo: true });
  const [demo] = (await srv.call('GET', '/api/projects')).body;
  const { variants } = (await srv.call('GET', `/api/projects/${demo.id}`)).body;
  const proof = variants[2];
  assert.match(proof.title, /10 Budget Microphones/);

  const send = (image, extra = {}) => srv.call('POST', `/api/projects/${demo.id}/exports`, { variants: [{ id: proof.id, version: proof.version, image }], ...extra });

  assert.equal((await send(pngDataUrl(640, 360))).status, 400, 'wrong dimensions');
  assert.equal((await send('data:image/png;base64,aGVsbG8=')).status, 400, 'not a PNG');
  const huge = Buffer.concat([makePng(1280, 720).subarray(0, 33), Buffer.alloc(2.1 * 1024 * 1024)]);
  const tooBig = await send(`data:image/png;base64,${huge.toString('base64')}`);
  assert.equal(tooBig.status, 400);
  assert.match(tooBig.body.error.message, /2 MB/);

  const blocked = await send(pngDataUrl());
  assert.equal(blocked.status, 422);
  assert.equal(blocked.body.error.code, 'unresolved_flags');
  assert.ok(blocked.body.error.details.flags.some((f) => f.code === 'quantity-overstated'));

  const acknowledged = await send(pngDataUrl(), { acknowledgeFlags: true });
  assert.equal(acknowledged.status, 201);
  assert.ok(acknowledged.body.variants[0].acknowledgedFlags.length >= 1, 'the manifest records what was exported anyway');

  // Apply the suggested fix, then export cleanly.
  const fixed = await srv.call('PUT', `/api/variants/${proof.id}`, {
    baseVersion: proof.version, title: 'I Tested 3 Budget Microphones Under $50',
    layers: { ...proof.layers, layers: [{ ...proof.layers.layers[0], text: '3 MICS TESTED' }] }
  });
  assert.equal(fixed.status, 200);
  const stale = await srv.call('POST', `/api/projects/${demo.id}/exports`, { variants: [{ id: proof.id, version: proof.version, image: pngDataUrl() }] });
  assert.equal(stale.status, 409, 'exporting a version that is no longer current is refused');
  const clean = await srv.call('POST', `/api/projects/${demo.id}/exports`, { variants: [{ id: proof.id, version: fixed.body.version, image: pngDataUrl() }] });
  assert.equal(clean.status, 201);
  assert.deepEqual(clean.body.variants[0].acknowledgedFlags, []);
  await srv.close();
});

test('input limits and error shapes', async () => {
  const srv = await startTestServer();
  assert.equal((await srv.call('POST', '/api/projects', { title: '' })).status, 400);
  const long = await srv.call('POST', '/api/projects', { title: 'x', transcript: 'a'.repeat(200_001) });
  assert.equal(long.status, 413);
  assert.match(long.body.error.message, /limit/);
  const bad = await fetch(`${srv.base}/api/projects`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CreateNova': '1' }, body: '{nope' });
  assert.equal(bad.status, 400);
  assert.equal((await srv.call('GET', '/api/projects/not-a-uuid')).status, 404);
  assert.equal((await srv.call('GET', '/api/projects/00000000-0000-4000-8000-000000000000')).status, 404);
  const empty = (await srv.call('POST', '/api/projects', { title: 'No transcript yet' })).body.project.id;
  assert.equal((await srv.call('POST', `/api/projects/${empty}/generate`, {})).status, 400);
  assert.equal((await srv.call('POST', `/api/projects/${empty}/generate`, { slots: [0, 0] })).status, 400);
  const layersBad = await srv.call('POST', '/api/projects', brief);
  const pid = layersBad.body.project.id;
  await generate(srv, pid);
  const v = (await srv.call('GET', `/api/projects/${pid}`)).body.variants[0];
  const res = await srv.call('PUT', `/api/variants/${v.id}`, { baseVersion: v.version, layers: { ...v.layers, width: 10 } });
  assert.equal(res.status, 400);
  assert.ok(res.body.error.details.length);
  await srv.close();
});

test('jobs left running by a crash are marked interrupted on the next start', async () => {
  let srv = await startTestServer();
  const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;
  const job = srv.store.createJob(id, [0, 1, 2], 'fixture');
  srv.store.updateJob(job.id, { status: 'running' });
  const dir = srv.dir;
  await srv.close();
  srv = await startTestServer({ dataDir: dir });
  assert.equal(srv.store.getJob(job.id).status, 'interrupted');
  assert.equal((await srv.call('POST', `/api/projects/${id}/generate`, {})).status, 202, 'a new job can start');
  await srv.close();
});
