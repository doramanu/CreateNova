// The review's last small items: chapter drafts past a heading line, WebP backgrounds named .webp, the radar's
// channel limit under concurrent adds, the publish point of a view curve, and the demo written all at once.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, LOCAL_USER_ID } from '../server/db.js';
import { Store } from '../server/store.js';
import { createDemoProject } from '../server/demo.js';
import { createPollinationsImageProvider } from '../server/providers/images.js';
import { MAX_WATCHED } from '../server/routes/radar.js';
import { suggestChapters } from '../shared/upload.js';
import { parseTranscript } from '../shared/transcript.js';
import { viewsAt } from '../shared/early.js';
import { startTestServer } from './helpers.js';

function tempStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-left-'));
  const db = openDb(path.join(dir, 'a.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { store: new Store(db), dir };
}

const TOPICS = ['soil', 'water', 'light', 'pots'];
const timedLines = (n) => Array.from({ length: n }, (_, i) =>
  `[${Math.floor((i * 30) / 60)}:${String((i * 30) % 60).padStart(2, '0')}] Part ${i} is about ${TOPICS[i % 4]} and a few more words.`);

test('a heading line without a timestamp no longer turns chapter drafts off', () => {
  const body = timedLines(12).join('\n');
  const withHeading = suggestChapters(parseTranscript(`REPOTTING A MONSTERA\n${body}`));
  assert.ok(withHeading.chapters.length >= 3, JSON.stringify(withHeading));
  assert.deepEqual(withHeading, suggestChapters(parseTranscript(body)), 'the same chapters as without the heading');
  // Too few timestamped lines is its own reason, not "needs timestamps".
  assert.equal(suggestChapters(parseTranscript(timedLines(2).join('\n'))).reason, 'too-few-lines');
  // Paragraphs with no timestamps at all still say so.
  assert.equal(suggestChapters(parseTranscript('One paragraph.\n\nAnother one.\n\nA third.\n\nAnd a fourth.')).reason, 'needs-timestamps');
});

test('a WebP background from the image service is saved as .webp', async (t) => {
  const { dir } = tempStore(t);
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0, 'ascii');
  webp.writeUInt32LE(22, 4);
  webp.write('WEBPVP8 ', 8, 'ascii');
  webp.set([0x9d, 0x01, 0x2a], 23);
  webp.writeUInt16LE(1280, 26);
  webp.writeUInt16LE(720, 28);
  const provider = createPollinationsImageProvider({ assetsDir: dir, fetchImpl: async () => new Response(webp, { status: 200 }) });
  const bg = await provider.background({ projectId: 'p', angle: { key: 'outcome' }, variation: 0, prompt: 'desk' });
  assert.match(bg.src, /^\/assets\/[0-9a-f-]{36}\.webp$/);
  assert.ok(fs.existsSync(path.join(dir, bg.src.slice('/assets/'.length))));
});

test('two channels added at once can\'t take the watch list past its limit', async (t) => {
  // A YouTube whose channel lookups wait until both requests are in flight.
  let release;
  const gate = new Promise((r) => { release = r; });
  const provider = {
    name: 'youtube-api',
    async channelUploads(ref) {
      await gate;
      return { channel: { channelId: `UC${ref.handle.slice(1)}`, title: ref.handle, handle: ref.handle }, videos: [] };
    }
  };
  const srv = await startTestServer({ providers: { youtube: provider } });
  t.after(() => srv.close());
  for (let i = 0; i < MAX_WATCHED - 1; i++) srv.store.addWatched(LOCAL_USER_ID, { channelId: `UCfill${i}`, title: `Fill ${i}`, handle: `@fill${i}` }, new Date().toISOString());
  const adds = ['@first', '@second'].map((channel) => srv.call('POST', '/api/radar/channels', { channel }));
  await new Promise((r) => setTimeout(r, 50));
  release();
  const statuses = (await Promise.all(adds)).map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 409]);
  assert.equal(srv.store.listWatched(LOCAL_USER_ID).length, MAX_WATCHED);
});

test('a view curve starts at 0 views at publish, even when the first read came days later', () => {
  const publishedAt = '2030-01-01T00:00:00Z';
  const samples = [{ at: '2030-01-03T00:00:00Z', views: 900 }];
  assert.equal(viewsAt(samples, publishedAt, 0), 0);
  assert.equal(viewsAt(samples, publishedAt, 48), 900);
  assert.equal(viewsAt(samples, publishedAt, 12), null, 'between two points too far apart there is still no guess');
});

test('the demo is written all at once: a failure part-way leaves no half-made project', (t) => {
  const { store } = tempStore(t);
  const save = store.saveVariant.bind(store);
  let calls = 0;
  store.saveVariant = (...args) => {
    if (++calls === 2) throw new Error('disk full');
    return save(...args);
  };
  assert.throws(() => createDemoProject(store, LOCAL_USER_ID), /disk full/);
  assert.deepEqual(store.listProjects(LOCAL_USER_ID), []);
  store.saveVariant = save;
  assert.equal(createDemoProject(store, LOCAL_USER_ID).isDemo, true, 'and works when nothing fails');
  assert.equal(store.listProjects(LOCAL_USER_ID)[0].readyVariants, 3);
});

test('a transaction inside another rolls back on its own and leaves the outer one going', (t) => {
  const { store } = tempStore(t);
  store.tx(() => {
    store.createProject({ title: 'Outer', ownerId: LOCAL_USER_ID });
    assert.throws(() => store.tx(() => { store.createProject({ title: 'Inner', ownerId: LOCAL_USER_ID }); throw new Error('no'); }));
  });
  assert.deepEqual(store.listProjects(LOCAL_USER_ID).map((p) => p.title), ['Outer']);
});
