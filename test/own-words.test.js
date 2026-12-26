import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFixtureTextProvider, analyzeTranscript } from '../server/providers/fixtureText.js';
import { buildMessages } from '../server/providers/openaiText.js';
import { validateGeneration } from '../server/providers/schema.js';
import { parseTranscript } from '../shared/transcript.js';
import { reviewPackage } from '../shared/review.js';
import { defaultLayerDoc, proceduralBackground, DEFAULT_PALETTES } from '../shared/layers.js';
import { ANGLES } from '../shared/angles.js';

const LINES = ['so today we are only eating orange food for twenty four hours', "my flatmate said I'd last until lunch", 'breakfast is easy look',
  'why is there so much cheese', "it's eleven and I want something green so bad", 'get out', "five pm I'm losing it", 'I had one chip', 'so technically I failed', 'he owes me nothing I owe him dinner'];
const lines = LINES.join('\n');
const cues = (() => {
  const rows = [''];
  for (const w of LINES.join(' ').split(' ')) if (`${rows.at(-1)} ${w}`.length > 36) rows.push(w); else rows.push(`${rows.pop()} ${w}`.trim());
  return rows.map((r, i) => `${i + 1}\n00:00:${String(i * 3).padStart(2, '0')},000 --> 00:00:${String(i * 3 + 3).padStart(2, '0')},000\n${r}\n`).join('\n');
})();
const provider = createFixtureTextProvider();
const LESSON = /better|step-by-step|setup|checklist|upgrade|mistake|guide|fixed|fix this/i;

async function options(transcript, extra = {}, variation = 0) {
  const segments = parseTranscript(transcript);
  const project = { title: 'Untitled video', topic: '', format: 'vlog', transcript, ...extra };
  const out = [];
  for (const [slot, angle] of ANGLES.entries()) out.push(validateGeneration(await provider.generate({ project, segments, angle, slot, variation }), segments.map((s) => s.id)));
  return { out, segments };
}

test('a vlog gets titles in its own words, never a lesson, however the transcript was pasted', async () => {
  for (const [name, transcript] of Object.entries({ lines, cues })) {
    const { out, segments } = await options(transcript);
    const spoken = LINES.join(' ').toLowerCase().replace(/twenty four/g, '24');
    for (const o of out) {
      assert.doesNotMatch(`${o.title} ${o.thumbnailText}`, LESSON, name);
      assert.ok(o.title.length <= 70, o.title);
      for (const word of o.title.toLowerCase().match(/[a-z0-9']+/g)) assert.ok(spoken.includes(word), `${name}: "${word}" in "${o.title}" is never said`);
    }
    assert.match(out[2].title, /^Only Eating Orange Food for 24 Hours/, name);
    assert.equal(new Set(out.map((o) => o.title)).size, 3);
    const variants = out.map((o, i) => ({ id: String(i), slot: i, title: o.title, layers: defaultLayerDoc({ thumbnailText: o.thumbnailText, background: proceduralBackground(i, DEFAULT_PALETTES.proof) }) }));
    const review = reviewPackage(variants, segments, { format: 'vlog' });
    for (const [id, r] of Object.entries(review)) assert.deepEqual(r.flags.filter((f) => f.severity !== 'info').map((f) => f.message), [], `${name} option ${id}`);
  }
});

test('the same input gives the same titles, a new take gives others, and the brief\'s topic leads', async () => {
  const titles = async (...args) => (await options(...args)).out.map((o) => o.title);
  const first = await titles(lines);
  assert.deepEqual(await titles(lines), first);
  const second = await titles(lines, {}, 1);
  for (const [i, t] of second.entries()) assert.notEqual(t, first[i]);
  assert.match((await titles(lines, { topic: 'orange food challenge' }))[2], /^Orange Food Challenge/);
  // A topic can be 120 characters long; a title can't.
  for (const t of await titles(lines, { topic: 'a really very long topic about eating only orange food for a whole day and the next morning and also the week that followed' })) assert.ok(t.length <= 70, t);
});

test('a Short with almost nothing said still gets three usable options', async () => {
  for (const transcript of ['[Music]', '[Music]\nokay wow\n[Applause]', "don't drop it\noh no", 'oh no', 'hm']) {
    const { out } = await options(transcript);
    for (const o of out) {
      assert.ok(o.title.trim() && o.thumbnailText.trim(), JSON.stringify([transcript, o]));
      assert.doesNotMatch(`${o.title} ${o.thumbnailText}`, /\[|music|applause|undefined/i);
    }
  }
});

test('the live provider is told a vlog is not a lesson; lessons are asked for as before', () => {
  const segments = parseTranscript(lines);
  const ask = (format) => buildMessages({ project: { title: 'x', format }, segments, angle: ANGLES[1], avoidTitles: [] }).map((m) => m.content).join('\n');
  assert.match(ask('vlog'), /not a lesson/);
  assert.match(ask('vlog'), /what goes wrong, or what is at stake/);
  assert.match(ask('lesson'), /for educational creators/);
  assert.doesNotMatch(ask('lesson'), /not a lesson/);
});

test('a lesson\'s topic is a thing it covers, not a verb or a repeated word', () => {
  const topic = (text) => analyzeTranscript(parseTranscript(text), { topic: '' }).topic;
  assert.equal(topic('Today I am looking at one microphone. It costs $49. I have been using it for a week.'), 'Microphone');
  assert.doesNotMatch(topic('Run run run. The bridge is out. Run run run, the bridge.'), /Run Run/);
});
