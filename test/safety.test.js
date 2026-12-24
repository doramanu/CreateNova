// Crash and abuse cases found in the December 2026 review: each one used to take the server down,
// stall it, or answer 500 where a clear 4xx belonged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { startTestServer, makePng, pngDataUrl, DEMO_TRANSCRIPT } from './helpers.js';
import { createFixtureTextProvider } from '../server/providers/fixtureText.js';
import { ProviderError } from '../server/lib/errors.js';
import { decodePng } from '../server/lib/png.js';
import { crc32 } from '../server/lib/zip.js';
import { parseChannelRef } from '../shared/youtube.js';

const brief = { title: 'Budget mic audio', topic: 'Home Recording Audio', transcript: DEMO_TRANSCRIPT };
const AUTH = { AUTH: 'on', SIGNUP: 'invite', INVITE_CODE: 'pilot-invite-2027' };
const signup = (email) => ({ agree: true, email, password: 'correct horse battery', invite: AUTH.INVITE_CODE });

/** A text provider that waits at the gate until the test opens it, then succeeds or fails. */
function gatedProvider({ fail = false } = {}) {
  const fixture = createFixtureTextProvider();
  let open;
  const gate = new Promise((r) => { open = r; });
  let entered;
  const reached = new Promise((r) => { entered = r; });
  return {
    reached, open: () => open(),
    provider: {
      name: 'gated',
      async generate(input) {
        entered();
        await gate;
        if (fail) throw new ProviderError('model overloaded', { retryable: false });
        return fixture.generate(input);
      }
    }
  };
}

/** Collects unhandled rejections for the length of a test: there must be none. */
function watchRejections(t) {
  const seen = [];
  const onRejection = (err) => seen.push(err);
  process.on('unhandledRejection', onRejection);
  t.after(() => process.off('unhandledRejection', onRejection));
  return seen;
}

for (const fail of [false, true]) {
  test(`deleting a project while it generates stops the job quietly (provider ${fail ? 'fails' : 'succeeds'} afterwards)`, async (t) => {
    const rejections = watchRejections(t);
    const gated = gatedProvider({ fail });
    const srv = await startTestServer({ providers: { text: gated.provider } });
    t.after(() => srv.close());
    const id = (await srv.call('POST', '/api/projects', brief)).body.project.id;
    const started = await srv.call('POST', `/api/projects/${id}/generate`, {});
    assert.equal(started.status, 202);
    await gated.reached;

    assert.equal((await srv.call('DELETE', `/api/projects/${id}`)).status, 204);
    gated.open();
    await srv.runner.wait(started.body.job.id); // used to reject: updateJob read a job that no longer existed

    await new Promise((r) => setImmediate(r));
    assert.deepEqual(rejections.map((e) => e.message), []);
    assert.equal(srv.store.getJob(started.body.job.id), null);
    assert.equal((await srv.call('GET', '/api/health')).status, 200);
    // The server keeps serving other work after the deleted project's job stopped.
    const other = (await srv.call('POST', '/api/projects', brief)).body.project.id;
    assert.equal((await srv.call('GET', `/api/projects/${other}`)).status, 200);
  });
}

test('deleting the account while it generates stops the job quietly', async (t) => {
  const rejections = watchRejections(t);
  const gated = gatedProvider();
  const srv = await startTestServer({ env: AUTH, providers: { text: gated.provider } });
  t.after(() => srv.close());
  const c = srv.client();
  assert.equal((await c.call('POST', '/api/auth/signup', signup('maker@example.com'))).status, 201);
  const id = (await c.call('POST', '/api/projects', brief)).body.project.id;
  const started = await c.call('POST', `/api/projects/${id}/generate`, {});
  await gated.reached;
  const gone = await c.call('DELETE', '/api/auth/account', { password: 'correct horse battery' });
  assert.ok([200, 204].includes(gone.status), JSON.stringify(gone.body));
  gated.open();
  await srv.runner.wait(started.body.job.id);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(rejections.map((e) => e.message), []);
  assert.equal((await srv.call('GET', '/api/health')).status, 200);
});

// ---- images -----------------------------------------------------------------------------------

function pngWith(chunks) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunks.map(([t, d]) => chunk(t, d)), chunk('IEND', Buffer.alloc(0))]);
}

const ihdr = (w, h) => { const b = Buffer.alloc(13); b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4); b[8] = 8; b[9] = 2; return b; };

test('a small PNG that inflates far past its declared size is refused without inflating it', () => {
  // 1280x720 RGB needs 2.76 MB of pixel data; this IDAT inflates to 64 MB of zeros from ~64 KB.
  const bomb = pngWith([['IHDR', ihdr(1280, 720)], ['IDAT', zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024))]]);
  assert.ok(bomb.length < 200 * 1024);
  const before = process.memoryUsage().arrayBuffers;
  const t0 = performance.now();
  assert.equal(decodePng(bomb), null);
  assert.ok(performance.now() - t0 < 300, 'refused quickly');
  assert.ok(process.memoryUsage().arrayBuffers - before < 32 * 1024 * 1024, 'never held the inflated bytes');
  // An honest image of the same size still decodes.
  assert.equal(decodePng(makePng(1280, 720)).width, 1280);
});

test('short or repeated PNG headers are corrupt, not a crash', () => {
  // A 6-byte header used to throw RangeError (reading the height past its end) and fail the export with a 500.
  assert.equal(decodePng(pngWith([['IHDR', ihdr(1280, 720).subarray(0, 6)], ['IDAT', zlib.deflateSync(Buffer.alloc(10))]])), null);
  assert.equal(decodePng(pngWith([['IHDR', ihdr(4, 4)], ['IHDR', ihdr(1280, 720)], ['IDAT', zlib.deflateSync(Buffer.alloc(4 * 13))]])), null);
});

test('an export carrying a decompression bomb answers quickly and never stalls the server', async (t) => {
  const srv = await startTestServer({ seedDemo: true });
  t.after(() => srv.close());
  const demo = (await srv.call('GET', '/api/projects')).body[0];
  const variant = (await srv.call('GET', `/api/projects/${demo.id}`)).body.variants[0];
  const bomb = pngWith([['IHDR', ihdr(1280, 720)], ['IDAT', zlib.deflateSync(Buffer.alloc(64 * 1024 * 1024))]]);
  const res = await srv.call('POST', `/api/projects/${demo.id}/exports`, {
    variants: [{ id: variant.id, version: variant.version, image: `data:image/png;base64,${bomb.toString('base64')}` }], acknowledgeFlags: true
  });
  // The export still succeeds, but the bomb was never inflated, so its look is recorded as not checked
  // (the old decoder inflated all 64 MB and "checked" it).
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.variants[0].visual, null);
  // An honest PNG in the same request shape is still checked.
  const honest = await srv.call('POST', `/api/projects/${demo.id}/exports`, {
    variants: [{ id: variant.id, version: variant.version, image: pngDataUrl() }], acknowledgeFlags: true
  });
  assert.ok(honest.body.variants[0].visual, 'an honest image is signed');
});

// ---- inputs that used to answer 500 -----------------------------------------------------------

test('a cookie from another app that is not valid percent-encoding is ignored', async (t) => {
  const srv = await startTestServer({ env: AUTH });
  t.after(() => srv.close());
  const c = srv.client();
  assert.equal((await c.call('POST', '/api/auth/signup', signup('cookie@example.com'))).status, 201);
  const res = await c.call('GET', '/api/projects', undefined, { headers: { Cookie: `other=%E0; ${c.cookie}` } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

test('malformed export and restore bodies get a 400', async (t) => {
  const srv = await startTestServer({ seedDemo: true });
  t.after(() => srv.close());
  const demo = (await srv.call('GET', '/api/projects')).body[0];
  const variant = (await srv.call('GET', `/api/projects/${demo.id}`)).body.variants[0];
  for (const variants of [[null], [1], [{ id: variant.id }], [{ id: variant.id, version: '2', image: pngDataUrl() }]]) {
    const res = await srv.call('POST', `/api/projects/${demo.id}/exports`, { variants });
    assert.equal(res.status, 400, `${JSON.stringify(variants)} -> ${JSON.stringify(res.body)}`);
  }
  for (const version of [{}, [1], '1', 0, 1.5, null]) {
    const res = await srv.call('POST', `/api/variants/${variant.id}/restore`, { version });
    assert.equal(res.status, 400, `${JSON.stringify(version)} -> ${JSON.stringify(res.body)}`);
  }
  assert.equal((await srv.call('POST', `/api/variants/${variant.id}/restore`, { version: 999 })).status, 404);
});

test('a channel link with broken percent-encoding is "not a channel", not a crash', async (t) => {
  assert.equal(parseChannelRef('youtube.com/%E0'), null);
  assert.deepEqual(parseChannelRef('youtube.com/%40maker'), { handle: '@maker' });
  const srv = await startTestServer();
  t.after(() => srv.close());
  assert.equal((await srv.call('GET', '/api/youtube/channel?q=youtube.com/%25E0')).status, 400);
  assert.equal((await srv.call('POST', '/api/radar/channels', { channel: 'youtube.com/%E0' })).status, 400);
});

test('two sign-ups with the same email at once make one account and one clear conflict', async (t) => {
  const srv = await startTestServer({ env: AUTH });
  t.after(() => srv.close());
  const [a, b] = await Promise.all([1, 2].map(() => srv.client().call('POST', '/api/auth/signup', signup('twice@example.com'))));
  assert.deepEqual([a.status, b.status].sort(), [201, 409], JSON.stringify([a.body, b.body]));
});
