import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer } from './helpers.js';
import { parseCsv, parseStudioTable, durationSeconds } from '../shared/studioCsv.js';

const FIXTURE = fs.readFileSync(new URL('../fixtures/studio-table-data.csv', import.meta.url), 'utf8');

test('CSV parsing handles quotes, embedded commas and newlines, CRLF and a BOM', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x, y","say ""hi"""\r\n"multi\nline",2\n\n'), [['a', 'b'], ['x, y', 'say "hi"'], ['multi\nline', '2']]);
  assert.deepEqual(parseCsv('a,,c'), [['a', '', 'c']]);
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual([durationSeconds('0:04:17'), durationSeconds('4:17'), durationSeconds('257'), durationSeconds(''), Number.isNaN(durationSeconds('soon'))], [257, 257, 257, null, true]);
});

test('a Studio table export is read by column name, with the total row set apart', () => {
  const t = parseStudioTable(FIXTURE);
  assert.equal(t.rows.length, 4);
  assert.deepEqual(t.rows[0], { videoId: 'cnDemoOwn01', title: 'I Tested 3 Budget Microphones Under $50', publishedAt: 'Dec 3, 2026',
    views: 21480, impressions: 402118, ctr: 5.34, watchHours: 1803.2, avgViewSeconds: 302 });
  assert.equal(t.total.views, 58912);
  assert.deepEqual(t.missing, []);

  // Reordered, fewer columns, a bad row: still read, and the problem is reported.
  const custom = parseStudioTable('Views,Content\n"1,200",cnDemoOwn01\nlots,cnDemoOwn02\n5,not-an-id\n');
  assert.deepEqual(custom.rows, [{ videoId: 'cnDemoOwn01', title: '', publishedAt: null, views: 1200, impressions: null, ctr: null, watchHours: null, avgViewSeconds: null }]);
  assert.deepEqual(custom.missing, ['title', 'publishedAt', 'watchHours', 'impressions', 'ctr', 'avgViewSeconds']);
  assert.equal(custom.problems.length, 2);
  assert.match(parseStudioTable('Date,Views\n2026-12-01,5').problems[0], /No "Content"/);
});

test('imported and typed-in snapshots attach to the project that became the video', async () => {
  const srv = await startTestServer();
  try {
    const p = (await srv.call('POST', '/api/projects', { title: 'Budget mics' })).body.project;
    const q = (await srv.call('POST', '/api/projects', { title: 'Room fix' })).body.project;
    assert.equal((await srv.call('POST', `/api/projects/${p.id}/stats`, { views: 10 })).status, 409, 'needs a published video first');
    const linked = await srv.call('PUT', `/api/projects/${p.id}/published-video`, { video: 'https://youtu.be/cnDemoOwn01' });
    assert.equal(linked.body.project.publishedVideoId, 'cnDemoOwn01');
    await srv.call('PUT', `/api/projects/${q.id}/published-video`, { video: 'cnDemoOwn02' });
    assert.equal((await srv.call('PUT', `/api/projects/${q.id}/published-video`, { video: 'cnDemoOwn01' })).status, 409, 'one project per video');
    assert.equal((await srv.call('PUT', `/api/projects/${q.id}/published-video`, { video: 'not a link' })).status, 400);

    const importCsv = (body, query = '') => fetch(`${srv.base}/api/analytics/import${query}`, { method: 'POST', headers: { 'Content-Type': 'text/csv', 'X-CreateNova': '1' }, body })
      .then(async (r) => ({ status: r.status, body: await r.json() }));
    const imported = await importCsv(FIXTURE, '?period=Last%2028%20days&capturedOn=2026-12-20');
    assert.equal(imported.status, 200, JSON.stringify(imported.body));
    assert.deepEqual(imported.body.matched.map((m) => m.projectTitle), ['Budget mics', 'Room fix']);
    assert.equal(imported.body.unmatchedCount, 2);
    assert.equal(imported.body.matched[0].source, 'studio-csv');

    // Importing the same period on the same day replaces the snapshot instead of doubling it.
    await importCsv(FIXTURE.replace('"21,480"', '"21,999"'), '?period=Last%2028%20days&capturedOn=2026-12-20');
    let stats = (await srv.call('GET', `/api/projects/${p.id}`)).body.stats;
    assert.equal(stats.length, 1);
    assert.equal(stats[0].views, 21999);

    const manual = await srv.call('POST', `/api/projects/${p.id}/stats`, { capturedOn: '2026-12-21', period: 'First 48 hours', views: '3,400', ctr: '6.1%' });
    assert.equal(manual.status, 201, JSON.stringify(manual.body));
    assert.equal(manual.body.source, 'manual');
    stats = (await srv.call('GET', `/api/projects/${p.id}`)).body.stats;
    assert.deepEqual(stats.map((s) => [s.capturedOn, s.source, s.views]), [['2026-12-21', 'manual', 3400], ['2026-12-20', 'studio-csv', 21999]]);

    for (const [body, why] of [[{ ctr: 140 }, 'ctr over 100'], [{ views: -1 }, 'negative'], [{}, 'empty'], [{ views: 1, capturedOn: '2999-01-01' }, 'future'], [{ views: 1, period: 'x'.repeat(41) }, 'long period']]) {
      assert.equal((await srv.call('POST', `/api/projects/${p.id}/stats`, body)).status, 400, why);
    }
    assert.equal((await importCsv('Date,Views\n2026-12-01,5')).status, 400);
    assert.equal((await importCsv('x'.repeat(3 * 1024 * 1024))).status, 413);

    assert.equal((await srv.call('DELETE', `/api/stats/${manual.body.id}`)).status, 204);
    // Unlinking the video keeps the history it already has.
    await srv.call('PUT', `/api/projects/${p.id}/published-video`, { video: null });
    const after = (await srv.call('GET', `/api/projects/${p.id}`)).body;
    assert.equal(after.project.publishedVideoId, null);
    assert.equal(after.stats.length, 1);
  } finally {
    await srv.close();
  }
});
