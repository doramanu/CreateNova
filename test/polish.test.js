// Smaller fixes from the review: indexes, the demo seeding only once, one-line chapter titles, hashtags in any
// script, the pilot report's schema floor, status codes for refused static paths, the CSP, and dates east of UTC.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { openDb } from '../server/db.js';
import { pilotReport, PILOT_MIN_SCHEMA } from '../server/pilot.js';
import { validateUploadKit, validateChapters, chaptersText, hashtags } from '../shared/upload.js';
import { startTestServer } from './helpers.js';

test('a project\'s exports are counted through an index, not a scan of every export', () => {
  const db = openDb(':memory:');
  try {
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT COUNT(*) FROM exports WHERE project_id = ?').all('x').map((r) => r.detail).join(' ');
    assert.match(plan, /USING (COVERING )?INDEX exports_project/);
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
    for (const n of ['exports_project', 'ideas_project', 'lessons_experiment']) assert.ok(names.includes(n), n);
  } finally {
    db.close();
  }
});

test('the demo is seeded into a new database only: deleting everything and restarting doesn\'t bring it back', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-seed-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = await startTestServer({ dataDir: dir, seedDemo: true });
  const projects = (await first.call('GET', '/api/projects')).body;
  assert.equal(projects.length, 1, 'a new copy starts with the demo');
  assert.equal((await first.call('DELETE', `/api/projects/${projects[0].id}`)).status, 204);
  await first.close();
  const again = await startTestServer({ dataDir: dir, seedDemo: true });
  try {
    assert.deepEqual((await again.call('GET', '/api/projects')).body, []);
  } finally {
    await again.close();
  }
});

test('a chapter title is one line: a line break would make YouTube read a chapter that isn\'t there', () => {
  const sneaky = [{ start: 0, title: 'Intro\n0:05 Fake' }, { start: 30, title: 'Two' }, { start: 60, title: 'Three' }];
  assert.equal(validateUploadKit({ chapters: sneaky }).problems.length, 1);
  assert.match(validateChapters(sneaky).join(' '), /Chapter 1's title has a line break/);
  assert.equal(chaptersText(sneaky), '0:00 Intro 0:05 Fake\n0:30 Two\n1:00 Three', 'and the description never splits one');
  assert.equal(validateUploadKit({ chapters: [{ start: 0, title: 'Intro' }] }).problems, undefined);
});

test('hashtags keep accented and non-Latin letters', () => {
  assert.deepEqual(hashtags(['crème brûlée', 'café au lait', 'pivot tables']), ['#CrèmeBrûlée', '#CaféAuLait', '#PivotTables']);
  assert.deepEqual(hashtags(['日本語 レッスン']), ['#日本語レッスン']);
});

test('the pilot report refuses a database from before flag verdicts, rather than crashing on it', () => {
  const old = openDb(':memory:', { upTo: PILOT_MIN_SCHEMA - 1 });
  try {
    assert.throws(() => pilotReport(old), /no such table/, 'what the script\'s version check now stops first');
  } finally {
    old.close();
  }
  const ok = openDb(':memory:', { upTo: PILOT_MIN_SCHEMA });
  try {
    assert.ok(pilotReport(ok).funnel, 'reads a v9 database');
  } finally {
    ok.close();
  }
});

test('a static path the server refuses is a 4xx, not a crash; the CSP pins base-uri and form-action', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());
  // fetch would normalise the path, so send it as written.
  const status = (p) => new Promise((resolve, reject) => {
    http.get(`${srv.base}${p}`, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  for (const p of ['/assets/..%2f..%2fpackage.json', '/%E0%A4%A']) {
    const s = await status(p);
    assert.ok(s >= 400 && s < 500, `${p} answered ${s}`);
  }
  const csp = (await fetch(`${srv.base}/`)).headers.get('content-security-policy');
  assert.match(csp, /base-uri 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /object-src 'none'/);
});

test('a snapshot dated today east of UTC is not "in the future"; two days ahead still is', async (t) => {
  const srv = await startTestServer();
  t.after(() => srv.close());
  const p = (await srv.call('POST', '/api/projects', { title: 'Dated' })).body.project;
  await srv.call('PUT', `/api/projects/${p.id}/published-video`, { video: 'abcdefghijk' });
  const day = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString().slice(0, 10);
  // Kiribati (UTC+14) is on this date now; nowhere is two days ahead.
  assert.equal((await srv.call('POST', `/api/projects/${p.id}/stats`, { views: '10', capturedOn: day(13) })).status, 201);
  const ahead = await srv.call('POST', `/api/projects/${p.id}/stats`, { views: '10', capturedOn: day(48) });
  assert.equal(ahead.status, 400);
  assert.match(ahead.body.error.message, /future/);
});
