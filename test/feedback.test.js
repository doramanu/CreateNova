import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../server/db.js';
import { startTestServer, DEMO_TRANSCRIPT } from './helpers.js';
import { flagKey, isFlagKey } from '../shared/feedback.js';
import { pilotReport, pilotMarkdown } from '../server/pilot.js';

test('a flag key is a stable 16-hex-digit hash that ignores case and never contains the words', async () => {
  const f = { field: 'title', code: 'quantity-overstated', match: '10 Budget Microphones' };
  const key = await flagKey(f);
  assert.ok(isFlagKey(key));
  assert.equal(key, await flagKey({ ...f, match: '10 BUDGET MICROPHONES' }));
  assert.notEqual(key, await flagKey({ ...f, field: 'thumbnail' }));
  assert.notEqual(key, await flagKey({ ...f, code: 'quantity-unverified' }));
  assert.ok(!isFlagKey('10 budget microp') && !isFlagKey(key.toUpperCase() + 'x'));
});

test('creators record verdicts and reasons on flags; only the owner can, the words never reach the server, and the pilot report counts them', async () => {
  const srv = await startTestServer({ env: { AUTH: 'on', SIGNUP: 'open' } });
  try {
    const signUp = async (email) => { const c = srv.client(); await c.call('POST', '/api/auth/signup', { agree: true, email, password: 'correct horse battery' }); return c; };
    const a = await signUp('a@example.com');
    const b = await signUp('b@example.com');
    await a.call('POST', '/api/auth/pilot', { optIn: true });

    const project = (await a.call('POST', '/api/projects', { title: 'Mic video', transcript: DEMO_TRANSCRIPT })).body.project;
    await srv.runner.wait((await a.call('POST', `/api/projects/${project.id}/generate`, {})).body.job.id);
    const v = (await a.call('GET', `/api/projects/${project.id}`)).body.variants[0];
    // The page computes keys from the flags it shows; the server only ever sees the key and the rule.
    const flag = { field: 'title', code: 'absolute-claim', severity: 'warning', match: 'Ultimate Secret Microphone' };
    const key = await flagKey(flag);
    const body = { key, code: flag.code, severity: flag.severity };
    const put = (c, extra) => c.call('PUT', `/api/variants/${v.id}/feedback`, { ...body, ...extra });

    assert.equal((await put(a, { verdict: 'fair' })).status, 200);
    assert.deepEqual((await a.call('GET', `/api/variants/${v.id}/feedback`)).body.map((x) => [x.key, x.verdict, x.reason]), [[key, 'fair', null]]);
    // Changing it keeps one row, now with a reason.
    const wrong = await put(a, { verdict: 'wrong', reason: 'framing' });
    assert.equal(wrong.status, 200, wrong.raw);
    assert.equal(wrong.body.reason, 'framing');
    const rows = srv.db.prepare('SELECT * FROM flag_feedback').all();
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).toLowerCase().includes('ultimate'), 'the matched words are not stored');

    // Another account gets a 404, as for a missing option.
    assert.equal((await b.call('GET', `/api/variants/${v.id}/feedback`)).status, 404);
    assert.equal((await put(b, { verdict: 'wrong' })).status, 404);

    // Bad input is refused, including a reason without "wrong" and a reason not on the list.
    for (const bad of [{ key: 'nope', verdict: 'fair' }, { code: 'made-up', verdict: 'fair' }, { severity: 'info', verdict: 'fair' },
      { verdict: 'maybe' }, {}, { verdict: 'fair', reason: 'framing' }, { verdict: 'wrong', reason: 'because' }]) {
      assert.equal((await put(a, bad)).status, 400, JSON.stringify(bad));
    }

    // Rules: A sees their own "not a problem" count and can quiet a "check this" rule, never an unsupported-claim rule.
    assert.deepEqual((await a.call('GET', '/api/flag-rules')).body, { wrong: { 'absolute-claim': 1 }, quiet: [] });
    assert.deepEqual((await a.call('PUT', '/api/flag-rules', { code: 'absolute-claim', quiet: true })).body.quiet, ['absolute-claim']);
    assert.equal((await a.call('PUT', '/api/flag-rules', { code: 'quantity-overstated', quiet: true })).status, 400);
    assert.equal((await a.call('PUT', '/api/flag-rules', { code: 'absolute-claim', quiet: 'yes' })).status, 400);
    assert.deepEqual((await b.call('GET', '/api/flag-rules')).body, { wrong: {}, quiet: [] }, 'B sees none of A\'s');

    const r = pilotReport(srv.db, { includeLocal: false });
    assert.deepEqual([r.judged.absolute.fair, r.judged.absolute.wrong, r.judged.absolute.reasons.framing], [0, 1, 1]);
    assert.equal(r.quieted['absolute-claim'], 1);
    assert.deepEqual([r.byType.lesson.projects, r.byType.lesson.wrong, r.byType.vlog.projects, r.byType.vlog.wrong], [1, 1, 0, 0]);
    // The same project as a vlog, with "it's shown on screen" as the reason, counts on the other side.
    await a.call('PATCH', `/api/projects/${project.id}`, { format: 'vlog' });
    assert.equal((await put(a, { verdict: 'wrong', reason: 'shown' })).body.reason, 'shown');
    const asVlog = pilotReport(srv.db, { includeLocal: false }).byType;
    assert.deepEqual([asVlog.lesson.projects, asVlog.vlog.projects, asVlog.vlog.wrong, asVlog.vlog.shown], [0, 1, 1, 1]);
    const md = pilotMarkdown(r);
    assert.match(md, /\| Vlog, gaming, comedy or Shorts \| 0 \|/);
    assert.match(md, /Creator-judged precision/);
    assert.match(md, /quieted a "check this" rule/);
    assert.ok(!md.toLowerCase().includes('ultimate secret'), 'the report holds counts only');

    // Turning a rule back on, clearing a verdict, and deleting the project all leave nothing behind.
    assert.deepEqual((await a.call('PUT', '/api/flag-rules', { code: 'absolute-claim', quiet: false })).body.quiet, []);
    await put(a, { verdict: null });
    assert.deepEqual((await a.call('GET', `/api/variants/${v.id}/feedback`)).body, []);
    await put(a, { verdict: 'fair' });
    await a.call('DELETE', `/api/projects/${project.id}`);
    assert.equal(srv.db.prepare('SELECT COUNT(*) AS n FROM flag_feedback').get().n, 0);
  } finally {
    await srv.close();
  }
});

test('verdicts given before "shown on screen" was a reason survive the upgrade', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'createnova-feedback-'));
  let db;
  t.after(() => { db?.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const file = path.join(dir, 'old.db');
  const now = '2026-12-01T00:00:00.000Z';
  const old = openDb(file, { upTo: 20 });
  old.prepare("INSERT INTO projects (id, title, created_at, updated_at) VALUES ('p', 'Old', ?, ?)").run(now, now);
  old.prepare("INSERT INTO variants (id, project_id, slot, status, updated_at) VALUES ('v', 'p', 0, 'ready', ?)").run(now);
  old.prepare("INSERT INTO flag_feedback VALUES ('v', '0123456789abcdef', 'absolute-claim', 'warning', 'wrong', 'framing', ?, ?)").run(now, now);
  old.close();
  db = openDb(file);
  assert.deepEqual({ ...db.prepare('SELECT flag_key, verdict, reason FROM flag_feedback').get() }, { flag_key: '0123456789abcdef', verdict: 'wrong', reason: 'framing' });
  db.prepare("UPDATE flag_feedback SET reason = 'shown'").run();
  db.prepare("DELETE FROM projects WHERE id = 'p'").run();
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM flag_feedback').get().n, 0, 'verdicts still go with their project');
});
