import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, pngDataUrl, DEMO_TRANSCRIPT } from './helpers.js';
import { flagLifecycle, suggestionLifecycle, pilotReport, pilotMarkdown } from '../server/pilot.js';
import { parseTranscript } from '../shared/transcript.js';
import { indexTranscript } from '../shared/claims.js';

const index = indexTranscript(parseTranscript(DEMO_TRANSCRIPT));
const v = (version, source, title) => ({ version, source, data: { title, layers: { layers: [] } } });

test('a flag is followed across versions: fixed by an edit, gone in a new take, or shipped', () => {
  const fixed = flagLifecycle([v(1, 'generated', 'I Tested 10 Budget Microphones Under $50'), v(2, 'edit', 'I Tested 3 Budget Microphones Under $50')], new Set([2]), index);
  assert.deepEqual([fixed.quantity.raised, fixed.quantity.fixed, fixed.quantity.exported], [1, 1, 0]);

  const retaken = flagLifecycle([v(1, 'generated', 'Perfect Studio Sound With a Budget Mic'), v(2, 'generated', 'Why Your Voiceover Sounds Echoey (Mic Distance)')], new Set(), index);
  assert.deepEqual([retaken.absolute.raised, retaken.absolute.regenerated], [1, 1]);

  const shipped = flagLifecycle([v(1, 'generated', 'Perfect Studio Sound With a Budget Mic'), v(2, 'edit', 'Perfect Studio Sound With a Cheap Mic')], new Set([2]), index);
  assert.deepEqual([shipped.absolute.raised, shipped.absolute.exported, shipped.absolute.open], [1, 1, 0], 'one flag across both versions, shipped');

  const open = flagLifecycle([v(1, 'generated', 'Perfect Studio Sound With a Budget Mic')], new Set(), index);
  assert.equal(open.absolute.open, 1);
});

test('the pilot report covers only accounts that opted in and contains no content', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', SIGNUP: 'open' } });
  try {
    const people = [];
    for (const email of ['optin@example.com', 'private@example.com']) {
      const c = srv.client();
      assert.equal((await c.call('POST', '/api/auth/signup', { agree: true, email, password: 'correct horse battery' })).status, 201);
      const project = (await c.call('POST', '/api/projects', { title: `Secret ${email}`, transcript: DEMO_TRANSCRIPT })).body.project;
      const job = (await c.call('POST', `/api/projects/${project.id}/generate`, {})).body.job;
      await srv.runner.wait(job.id);
      people.push({ c, project });
    }
    const [a] = people;
    assert.equal((await a.c.call('GET', '/api/auth/me')).body.user.pilotOptIn, false, 'off until ticked');
    assert.equal((await a.c.call('POST', '/api/auth/pilot', { optIn: 'yes' })).status, 400);
    assert.equal((await a.c.call('POST', '/api/auth/pilot', { optIn: true })).body.user.pilotOptIn, true);

    // A overpromises, fixes it, overpromises again on another option, and exports with the flag acknowledged.
    const variants = (await a.c.call('GET', `/api/projects/${a.project.id}`)).body.variants;
    let first = (await a.c.call('PUT', `/api/variants/${variants[0].id}`, { baseVersion: variants[0].version, title: 'I Tested 10 Budget Microphones Under $50' })).body;
    first = (await a.c.call('PUT', `/api/variants/${first.id}`, { baseVersion: first.version, title: 'I Tested 3 Budget Microphones Under $50' })).body;
    const second = (await a.c.call('PUT', `/api/variants/${variants[1].id}`, { baseVersion: variants[1].version, title: 'Three Mics Under $20' })).body;
    const latest = [first, second, variants[2]];
    const exp = await a.c.call('POST', `/api/projects/${a.project.id}/exports`, { variants: latest.map((x) => ({ id: x.id, version: x.version, image: pngDataUrl() })), acknowledgeFlags: true });
    assert.equal(exp.status, 201);

    const r = pilotReport(srv.db, { includeLocal: false });
    assert.deepEqual(r.accounts, { included: 1, total: 2, local: false });
    assert.equal(r.perAccount.length, 1);
    assert.equal(r.funnel.started, 1);
    assert.equal(r.funnel.exported, 1);
    assert.ok(r.checker.quantity.fixed >= 1, JSON.stringify(r.checker.quantity));
    assert.ok(r.checker.price.exported >= 1, JSON.stringify(r.checker.price));
    assert.equal(r.exportedOptions.total, 3);
    assert.equal(r.exportedOptions.editedFirst, 2);

    const md = pilotMarkdown(r);
    const json = JSON.stringify(r);
    for (const secret of ['Secret', 'example.com', 'Microphones', a.project.id, first.id]) {
      assert.ok(!md.includes(secret) && !json.includes(secret), `report leaks ${secret}`);
    }
  } finally {
    await srv.close();
  }
});

test('suggested wording is followed to the export: used, kept, or changed first', () => {
  const overstated = v(1, 'generated', 'I Tested 10 Budget Microphones Under $50');
  const applied = v(2, 'edit', 'I Tested 3 Budget Microphones Under $50');
  const rewritten = v(3, 'edit', 'My Three Budget Microphones');
  const q = (versions, exported) => suggestionLifecycle(versions, new Set(exported), index).quantity;

  assert.deepEqual(q([overstated, applied], [2]), { offered: 1, used: 1, kept: 1, changed: 0, notExported: 0 });
  assert.deepEqual(q([overstated, applied, rewritten], [3]), { offered: 1, used: 1, kept: 0, changed: 1, notExported: 0 });
  assert.deepEqual(q([overstated, applied], []), { offered: 1, used: 1, kept: 0, changed: 0, notExported: 1 });
  assert.deepEqual(q([overstated, rewritten], [3]), { offered: 1, used: 0, kept: 0, changed: 0, notExported: 0 }, 'their own words are not ours');
});
