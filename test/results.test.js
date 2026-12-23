import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { startTestServer, pngDataUrl, DEMO_TRANSCRIPT } from './helpers.js';
import { rng, gamma, wilson, probabilityBest, ctrRead } from '../shared/stats.js';
import { validateResult, describeResult, analyze } from '../shared/experiments.js';

// ---- statistics ---------------------------------------------------------------------------------

test('the PRNG is deterministic and gamma draws have the right mean', () => {
  const a = rng(42); const b = rng(42);
  assert.deepEqual([a(), a(), a()], [b(), b(), b()]);
  for (const shape of [0.5, 1, 3, 40]) {
    const next = rng(shape * 100);
    let sum = 0;
    for (let i = 0; i < 20000; i++) sum += gamma(next, shape);
    assert.ok(Math.abs(sum / 20000 - shape) < shape * 0.05 + 0.02, `Gamma(${shape}) mean ${sum / 20000}`);
  }
});

test('Wilson intervals match published values and stay inside 0..1', () => {
  const w = wilson(50, 1000);
  assert.ok(Math.abs(w.low - 0.0381) < 0.0005 && Math.abs(w.high - 0.0653) < 0.0005, JSON.stringify(w));
  const zero = wilson(0, 20);
  assert.equal(zero.low, 0);
  assert.ok(zero.high > 0.1 && zero.high < 0.2);
  assert.equal(wilson(0, 0).p, null);
});

test('probability-best separates a real gap from noise, and is reproducible', () => {
  const clear = probabilityBest([{ clicks: 400, impressions: 8000 }, { clicks: 300, impressions: 8000 }]);
  assert.ok(clear[0] > 0.99, `clear gap: ${clear}`);
  const noise = probabilityBest([{ clicks: 51, impressions: 1000 }, { clicks: 50, impressions: 1000 }, { clicks: 49, impressions: 1000 }]);
  assert.ok(Math.max(...noise) < 0.5, `noise: ${noise}`);
  assert.ok(Math.abs(noise.reduce((s, x) => s + x, 0) - 1) < 1e-9);
  assert.deepEqual(probabilityBest([{ clicks: 5, impressions: 90 }, { clicks: 9, impressions: 95 }]), probabilityBest([{ clicks: 5, impressions: 90 }, { clicks: 9, impressions: 95 }]));

  const read = ctrRead([{ option: 1, clicks: 400, impressions: 8000 }, { option: 2, clicks: 300, impressions: 8000 }]);
  assert.equal(read.verdict, 'clear');
  assert.equal(read.leader, 1);
  assert.equal(read.lowVolume, false);
  assert.equal(ctrRead([{ option: 1, clicks: 9, impressions: 200 }, { option: 2, clicks: 4, impressions: 210 }]).lowVolume, true);
  assert.equal(ctrRead([{ option: 1, clicks: 9, impressions: 200 }, { option: 2, clicks: null, impressions: 210 }]), null, 'needs every arm');
});

// ---- result rules -------------------------------------------------------------------------------

test('results are validated as a whole, and inconclusive outcomes are valid results', () => {
  const opts = [1, 2, 3];
  assert.deepEqual(validateResult({ outcome: 'same', arms: [] }, opts), []);
  assert.deepEqual(validateResult({ outcome: 'stopped', startedOn: '2026-12-01', endedOn: '2026-12-03' }, opts), []);
  assert.deepEqual(validateResult({ outcome: 'winner', winnerOption: 2, arms: [{ option: 1, watchShare: 30.2 }, { option: 2, watchShare: 41.1 }, { option: 3, watchShare: 28.7 }] }, opts), []);
  const problems = (r) => validateResult(r, opts).join(' | ');
  assert.match(problems({ outcome: 'winner' }), /Pick which option won/);
  assert.match(problems({ outcome: 'same', winnerOption: 1 }), /Only a winner/);
  assert.match(problems({ outcome: 'maybe' }), /outcome must be/);
  assert.match(problems({ startedOn: '2026-12-05', endedOn: '2026-12-01' }), /cannot end before/);
  assert.match(problems({ arms: [{ option: 1, watchShare: 50 }, { option: 2, watchShare: 30 }, { option: 3, watchShare: 30 }] }), /add up to 110%/);
  assert.match(problems({ arms: [{ option: 1, impressions: 10, clicks: 11 }] }), /cannot exceed/);
  assert.match(problems({ arms: [{ option: 4 }] }), /not part of this test/);
  assert.match(problems({ arms: [{ option: 1, impressions: 2.5 }] }), /whole number/);
});

test('a CTR read that disagrees with Studio is explained, not hidden', () => {
  const arms = [{ option: 1, angle: 'Outcome', impressions: 9000, clicks: 540, watchShare: 44 }, { option: 2, angle: 'Problem', impressions: 9000, clicks: 450, watchShare: 56 }];
  const exp = { outcome: 'winner', winnerOption: 2, arms };
  assert.equal(describeResult(exp), 'Winner: option 2 (Problem, 56% of watch time)');
  assert.match(analyze(exp).note, /Studio picked option 2 on watch time, while click-through favours option 1/);
  assert.equal(analyze({ ...exp, winnerOption: 1 }).note, null);
  assert.equal(describeResult({ outcome: 'same', arms }), 'Performed the same');
  assert.match(analyze({ outcome: 'same', arms }).note, /no difference in watch time, but click-through clearly favours option 1/);
  assert.equal(describeResult({ outcome: null, arms }), 'Running');
});

// ---- API ----------------------------------------------------------------------------------------

async function exportedProject(srv) {
  const project = (await srv.call('POST', '/api/projects', { title: 'Mic test', topic: 'Home Recording Audio', transcript: DEMO_TRANSCRIPT })).body.project;
  const gen = await srv.call('POST', `/api/projects/${project.id}/generate`, {});
  await srv.runner.wait(gen.body.job.id);
  const { variants } = (await srv.call('GET', `/api/projects/${project.id}`)).body;
  const clean = variants.filter((v) => v.angle !== 'proof'); // keep the export free of flags
  const manifest = (await srv.call('POST', `/api/projects/${project.id}/exports`, {
    variants: clean.map((v) => ({ id: v.id, version: v.version, image: pngDataUrl() })), acknowledgeFlags: true
  })).body;
  return { project, variants, manifest };
}

test('a test result maps to the exact exported versions, including an inconclusive one', async () => {
  const srv = await startTestServer();
  try {
    const { project, variants, manifest } = await exportedProject(srv);
    const created = await srv.call('POST', `/api/projects/${project.id}/experiments`, { exportId: manifest.exportId, startedOn: '2026-12-01' });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const exp = created.body;
    assert.deepEqual(exp.arms.map((a) => [a.option, a.version, a.sha256]), manifest.variants.map((v) => [v.option, v.version, v.sha256]));
    assert.equal(exp.outcome, null);
    assert.equal((await srv.call('POST', `/api/projects/${project.id}/experiments`, { exportId: manifest.exportId })).status, 409, 'one test per export');

    // Editing an option afterwards doesn't move the test: it stays on the exported version.
    const outcome = variants.find((v) => v.slot === 0);
    await srv.call('PUT', `/api/variants/${outcome.id}`, { baseVersion: outcome.version, title: 'A Later Edit' });
    const after = (await srv.call('GET', `/api/projects/${project.id}/experiments`)).body[0];
    assert.equal(after.arms[0].version, outcome.version);
    assert.notEqual(after.arms[0].title, 'A Later Edit');

    // "Performed the same" is a result: it moves the project to tested.
    const same = await srv.call('PATCH', `/api/experiments/${exp.id}`, { outcome: 'same', endedOn: '2026-12-15',
      arms: [{ option: 1, watchShare: '50.4' }, { option: 2, watchShare: 49.6 }] });
    assert.equal(same.status, 200, JSON.stringify(same.body));
    assert.equal(same.body.arms[0].watchShare, 50.4);
    assert.equal((await srv.call('GET', `/api/projects/${project.id}`)).body.project.stage, 'tested');

    // Winner with CTR numbers: the server returns its own read alongside Studio's verdict.
    const won = await srv.call('PATCH', `/api/experiments/${exp.id}`, { outcome: 'winner', winnerOption: 2,
      arms: [{ option: 1, impressions: '12,000', clicks: 600 }, { option: 2, impressions: 12000, clicks: 540 }] });
    assert.equal(won.status, 200, JSON.stringify(won.body));
    assert.equal(won.body.analysis.ctr.leader, 1);
    assert.match(won.body.analysis.note, /Studio picked option 2/);

    // Switching back to an inconclusive outcome clears the winner.
    assert.equal((await srv.call('PATCH', `/api/experiments/${exp.id}`, { outcome: 'stopped' })).body.winnerOption, null);

    // Invalid results are refused whole.
    for (const bad of [{ outcome: 'winner' }, { outcome: 'winner', winnerOption: 3 }, { arms: [{ option: 1, watchShare: 80 }, { option: 2, watchShare: 80 }] },
      { arms: [{ option: 1, impressions: 10, clicks: 20 }] }, { endedOn: '2026-11-01' }, { arms: [{ option: 1, impressions: 'lots' }] }]) {
      assert.equal((await srv.call('PATCH', `/api/experiments/${exp.id}`, bad)).status, 400, JSON.stringify(bad));
    }
    // A test needs two options from that export.
    const other = (await srv.call('POST', `/api/projects/${project.id}/exports`, { variants: [{ id: variants[1].id, version: variants[1].version, image: pngDataUrl() }] })).body;
    assert.equal((await srv.call('POST', `/api/projects/${project.id}/experiments`, { exportId: other.exportId })).status, 400);
    assert.equal((await srv.call('POST', `/api/projects/${project.id}/experiments`, { exportId: randomUUID() })).status, 404);

    assert.equal((await srv.call('DELETE', `/api/experiments/${exp.id}`)).status, 204);
    assert.equal((await srv.call('GET', `/api/projects/${project.id}`)).body.project.stage, 'exported');
  } finally {
    await srv.close();
  }
});
