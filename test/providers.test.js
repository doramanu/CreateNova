import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAITextProvider, buildMessages } from '../server/providers/openaiText.js';
import { createFixtureTextProvider, analyzeTranscript } from '../server/providers/fixtureText.js';
import { validateGeneration } from '../server/providers/schema.js';
import { parseTranscript } from '../shared/transcript.js';
import { ANGLES } from '../shared/angles.js';
import { DEMO_TRANSCRIPT } from './helpers.js';

const segments = parseTranscript(DEMO_TRANSCRIPT);
const project = { title: 'Budget mic', topic: 'Home Recording Audio', audience: 'beginners', goal: '' };
const input = { project, segments, angle: ANGLES[2], slot: 2, variation: 0, avoidTitles: ['Other title'] };

test('fixture analysis reads grounded facts out of the transcript', () => {
  const a = analyzeTranscript(segments, project);
  assert.equal(a.fact.n, 3);
  assert.equal(a.fact.phrase, 'budget microphones');
  assert.equal(a.priceCeiling, 50);
  assert.equal(a.hasMistake, true);
  assert.equal(a.verb, 'Tested');
});

test('fixture output is deterministic and changes on regeneration', async () => {
  const p = createFixtureTextProvider();
  const one = await p.generate(input);
  assert.deepEqual(await p.generate(input), one);
  assert.equal(one.title, 'I Tested 3 Budget Microphones Under $50');
  assert.notEqual((await p.generate({ ...input, variation: 1 })).title, one.title);
});

function stubFetch(respond) {
  const calls = [];
  const fn = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), headers: init.headers }); return respond(); };
  fn.calls = calls;
  return fn;
}
const okJson = (obj) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(obj) } }] }) });

test('openai provider sends a structured-output request with the transcript and returns parsed JSON', async () => {
  const out = { title: 'I Tested 3 Budget Microphones', thumbnailText: 'WHICH ONE?', rationale: 'r', evidenceSegmentIds: ['s1', 's99'], imagePrompt: 'p' };
  const fetchImpl = stubFetch(() => okJson(out));
  const p = createOpenAITextProvider({ apiKey: 'test-key', model: 'm', baseUrl: 'https://x.test/v1', fetchImpl });
  const raw = await p.generate(input);
  const { url, body, headers } = fetchImpl.calls[0];
  assert.equal(url, 'https://x.test/v1/chat/completions');
  assert.equal(headers.Authorization, 'Bearer test-key');
  assert.equal(body.response_format.json_schema.strict, true);
  assert.match(body.messages[1].content, /\[s1 0:00\]/);
  assert.match(body.messages[1].content, /Must be clearly different from: "Other title"/);
  const validated = validateGeneration(raw, segments.map((s) => s.id));
  assert.deepEqual(validated.evidenceSegmentIds, ['s1'], 'unknown segment ids are dropped');
});

test('openai provider classifies failures for the retry policy', async () => {
  const mk = (respond) => createOpenAITextProvider({ apiKey: 'k', model: 'm', baseUrl: 'https://x.test', fetchImpl: stubFetch(respond) });
  await assert.rejects(mk(() => ({ ok: false, status: 429 })).generate(input), (e) => e.retryable === true);
  await assert.rejects(mk(() => ({ ok: false, status: 401 })).generate(input), (e) => e.retryable === false);
  await assert.rejects(mk(() => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'not json' } }] }) })).generate(input), (e) => e.code === 'invalid_output');
  await assert.rejects(mk(() => { throw new TypeError('fetch failed'); }).generate(input), (e) => e.retryable === true);
});

test('prompt keeps long transcripts within budget', () => {
  const many = parseTranscript(Array.from({ length: 400 }, (_, i) => `[${Math.floor(i / 60)}:${String(i % 60).padStart(2, '0')}] ${'word '.repeat(30)}`).join('\n'));
  const msgs = buildMessages({ ...input, segments: many });
  assert.ok(msgs[1].content.length < 16_000);
});

test('fixture topic inference never spans a clause, and skips units', () => {
  const wifi = parseTranscript('Before you spend anything, try these fixes. Move the router. The router matters. Router placement is everything.');
  assert.equal(analyzeTranscript(wifi, { topic: '' }).topic, 'Router');
});

test('fixture only offers a "which one?" comparison when the video walks through the items', async () => {
  const clicks = parseTranscript('Total sales in two clicks. Two clicks is all it takes. I tested it.');
  const p = createFixtureTextProvider();
  const out = await p.generate({ project: { topic: 'Pivot Tables' }, segments: clicks, angle: ANGLES[2], slot: 2, variation: 1 });
  assert.doesNotMatch(out.title, /Which One/);
  const mics = await p.generate({ ...input, variation: 1 });
  assert.match(mics.title, /^3 Budget Microphones: Which One Is Worth It\?$/);
});
