// AI backgrounds: descriptions are scenes only (never people), Pollinations is paced to its free tier's
// one-image-every-45-seconds rule, OpenAI uses the creator's key, and generated images land in the project's images.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { peopleIn, backgroundPrompt, defaultImagePrompt, MAX_IMAGE_PROMPT } from '../shared/imagePrompt.js';
import { createPollinationsImageProvider, createOpenAIImageProvider } from '../server/providers/images.js';
import { checkConfig } from '../server/index.js';
import { loadConfig } from '../server/config.js';
import { startTestServer, makePng } from './helpers.js';

const made = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'createnova-img-')); made.push(d); return d; };
test.after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

test('a description that asks for a person is caught; scenes pass', () => {
  for (const ask of ['a man at a desk', 'Portrait of a youtuber', 'my face with a mic', 'Crowd at a concert', 'selfie in a studio']) assert.ok(peopleIn(ask), ask);
  for (const scene of ['a cosy home studio with a microphone, warm light', 'pivot tables on a laptop screen', 'manual focus lens on a table']) assert.equal(peopleIn(scene), null, scene);
});

test('every description sent says no people, no faces and no text, and is capped', () => {
  const p = backgroundPrompt(`studio desk.   ${'x'.repeat(600)}`);
  assert.match(p, /no people, no faces/);
  assert.match(p, /no text/);
  assert.ok(p.length < MAX_IMAGE_PROMPT + 200);
  assert.match(defaultImagePrompt({ topic: 'budget microphones', angleLabel: 'Proof' }), /^budget microphones, proof mood/);
});

test('pollinations spaces requests 46 seconds apart and sends the guarded description', async () => {
  let clock = 1_000_000;
  const waits = [];
  const urls = [];
  const provider = createPollinationsImageProvider({
    assetsDir: tmp(), now: () => clock, sleep: async (ms) => { waits.push(ms); clock += ms; },
    fetchImpl: async (url) => { urls.push(url); return new Response(makePng(64, 36), { status: 200 }); }
  });
  await provider.image({ prompt: 'studio desk', seed: 1 });
  clock += 10_000;
  await provider.image({ prompt: 'studio desk', seed: 2 });
  assert.deepEqual(waits, [36_000], 'the second image waits out the rest of the 46 seconds');
  assert.match(decodeURIComponent(urls[0]), /studio desk\. A background scene only: no people/);
});

test('pollinations: a 402 waits a turn and tries once more, then says what the limit is', async () => {
  let clock = 0;
  let calls = 0;
  const sleep = async (ms) => { clock += ms; };
  const flaky = createPollinationsImageProvider({ assetsDir: tmp(), now: () => clock, sleep,
    fetchImpl: async () => (++calls === 1 ? new Response('FREE_LIMIT', { status: 402 }) : new Response(makePng(64, 36), { status: 200 })) });
  const { info } = await flaky.image({ prompt: 'desk' });
  assert.equal(info.format, 'png');
  assert.equal(calls, 2);
  const stuck = createPollinationsImageProvider({ assetsDir: tmp(), now: () => clock, sleep, fetchImpl: async () => new Response('FREE_LIMIT', { status: 402 }) });
  await assert.rejects(stuck.image({ prompt: 'desk' }), (err) => /one image every 45 seconds/.test(err.message) && err.retryable === false);
});

test('openai: the creator\'s key, the configured model and size, no response_format; base64 decoded', async () => {
  let sent;
  const provider = createOpenAIImageProvider({ apiKey: 'sk-test', model: 'gpt-image-2', size: '1536x1024', assetsDir: tmp(),
    fetchImpl: async (url, init) => { sent = { url, init, body: JSON.parse(init.body) }; return Response.json({ data: [{ b64_json: makePng(96, 54).toString('base64') }] }); } });
  const { info } = await provider.image({ prompt: 'a desk' });
  assert.equal(sent.url, 'https://api.openai.com/v1/images/generations');
  assert.equal(sent.init.headers.Authorization, 'Bearer sk-test');
  assert.equal(sent.body.model, 'gpt-image-2');
  assert.equal(sent.body.size, '1536x1024');
  assert.equal(sent.body.response_format, undefined);
  assert.match(sent.body.prompt, /no people/);
  assert.deepEqual([info.width, info.height], [96, 54]);
  const bg = await provider.background({ projectId: 'p', angle: { key: 'proof' }, variation: 0, prompt: 'a desk' });
  assert.match(bg.src, /^\/assets\/[0-9a-f-]{36}\.png$/);
});

test('openai: a bad key and a refused description are clear, and not retried', async () => {
  const answer = (status, message) => createOpenAIImageProvider({ apiKey: 'sk', assetsDir: tmp(), fetchImpl: async () => Response.json({ error: { message } }, { status }) });
  await assert.rejects(answer(401, 'nope').image({ prompt: 'x' }), (e) => /rejected the API key/.test(e.message) && !e.retryable);
  await assert.rejects(answer(400, 'safety system').image({ prompt: 'x' }), (e) => /refused this description: safety system/.test(e.message) && !e.retryable);
  await assert.rejects(answer(503, 'busy').image({ prompt: 'x' }), (e) => e.retryable === true);
  assert.throws(() => createOpenAIImageProvider({ apiKey: '', assetsDir: tmp() }), /OPENAI_API_KEY is required/);
});

test('IMAGE_PROVIDER=openai without a key, or an unknown provider, is refused at startup', () => {
  assert.ok(checkConfig(loadConfig({ IMAGE_PROVIDER: 'openai' })).some((p) => /needs OPENAI_API_KEY/.test(p)));
  assert.ok(checkConfig(loadConfig({ IMAGE_PROVIDER: 'dalle' })).some((p) => /not one of fixture, pollinations, openai/.test(p)));
  assert.deepEqual(checkConfig(loadConfig({ IMAGE_PROVIDER: 'openai', OPENAI_API_KEY: 'sk' })), []);
});

test('generating a background: saved to the project\'s images; people refused; off without a generating provider', async () => {
  const prompts = [];
  const image = { name: 'stub', background: async () => ({ type: 'procedural', seed: 1, palette: ['#000000', '#ffffff'], baseColor: '#000000' }),
    image: async ({ prompt }) => { prompts.push(prompt); return { buf: makePng(320, 180), info: { format: 'png', width: 320, height: 180 } }; } };
  const srv = await startTestServer({ providers: { image } });
  try {
    const project = (await srv.call('POST', '/api/projects', { title: 'Mics' })).body.project;
    assert.equal((await srv.call('GET', '/api/health')).body.imageGeneration, true);
    const made = await srv.call('POST', `/api/projects/${project.id}/backgrounds`, { prompt: 'a cosy home studio, warm light' });
    assert.equal(made.status, 201);
    assert.equal(made.body.name, 'Generated background');
    assert.deepEqual([made.body.width, made.body.height], [320, 180]);
    assert.ok((await srv.call('GET', `/api/projects/${project.id}/assets`)).body.some((a) => a.id === made.body.id));
    const person = await srv.call('POST', `/api/projects/${project.id}/backgrounds`, { prompt: 'a woman holding a microphone' });
    assert.equal(person.status, 400);
    assert.match(person.body.error.message, /never show people \("woman"\)/);
    assert.equal((await srv.call('POST', `/api/projects/${project.id}/backgrounds`, { prompt: 'x' })).status, 400);
    assert.deepEqual(prompts, ['a cosy home studio, warm light'], 'refused descriptions never reach the service');
  } finally { await srv.close(); }
  const plain = await startTestServer();
  try {
    const project = (await plain.call('POST', '/api/projects', { title: 'Mics' })).body.project;
    assert.equal((await plain.call('GET', '/api/health')).body.imageGeneration, false);
    const off = await plain.call('POST', `/api/projects/${project.id}/backgrounds`, { prompt: 'a desk' });
    assert.equal(off.status, 409);
    assert.match(off.body.error.message, /IMAGE_PROVIDER=pollinations/);
  } finally { await plain.close(); }
});

test('a failing image service answers 502 with its reason', async () => {
  const { ProviderError } = await import('../server/lib/errors.js');
  const image = { name: 'stub', background: async () => ({}), image: async () => { throw new ProviderError('The free image service allows one image every 45 seconds.'); } };
  const srv = await startTestServer({ providers: { image } });
  try {
    const project = (await srv.call('POST', '/api/projects', { title: 'Mics' })).body.project;
    const res = await srv.call('POST', `/api/projects/${project.id}/backgrounds`, { prompt: 'a desk' });
    assert.equal(res.status, 502);
    assert.match(res.body.error.message, /45 seconds/);
  } finally { await srv.close(); }
});
