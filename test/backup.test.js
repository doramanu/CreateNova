import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startTestServer, pngDataUrl, makePng, DEMO_TRANSCRIPT, APP } from './helpers.js';
import { backup, verifyBackup } from '../server/backup.js';

test('a backup taken while the server runs restores to the same projects and files', async (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-backup-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  const srv = await startTestServer();
  let bundle, asset, manifest;
  try {
    const project = (await srv.call('POST', '/api/projects', { title: 'Backed up', transcript: DEMO_TRANSCRIPT })).body.project;
    const job = (await srv.call('POST', `/api/projects/${project.id}/generate`, {})).body.job;
    await srv.runner.wait(job.id);
    const up = await fetch(`${srv.base}/api/projects/${project.id}/assets`, { method: 'POST', headers: { ...APP, 'Content-Type': 'image/png' }, body: makePng(320, 180) });
    asset = await up.json();
    const variants = (await srv.call('GET', `/api/projects/${project.id}`)).body.variants;
    manifest = (await srv.call('POST', `/api/projects/${project.id}/exports`, { variants: variants.map((v) => ({ id: v.id, version: v.version, image: pngDataUrl() })), acknowledgeFlags: true })).body;
    bundle = (await srv.call('GET', `/api/projects/${project.id}`)).body;

    // The server is still running, with its connection open in WAL mode.
    const result = backup({ dataDir: srv.dir, outRoot: out });
    assert.match(path.basename(result.dir), /^createnova-\d{8}-\d{6}Z$/);
    assert.equal(result.manifest.database.schemaVersion, 15);
    assert.equal(result.manifest.database.rows.projects, srv.db.prepare('SELECT COUNT(*) AS n FROM projects').get().n);
    assert.ok(result.manifest.files.list.some((f) => f.path === `assets/${asset.file}`));
    assert.ok(result.manifest.files.list.some((f) => f.path.startsWith(`exports/${project.id}/${manifest.exportId}/`)));
    assert.equal(fs.readdirSync(out).some((n) => n.endsWith('.partial')), false);

    // Restore = copy into an empty data dir and start on it.
    const restored = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-restored-'));
    t.after(() => fs.rmSync(restored, { recursive: true, force: true }));
    fs.cpSync(result.dir, restored, { recursive: true });
    const again = await startTestServer({ dataDir: restored });
    try {
      const back = (await again.call('GET', `/api/projects/${project.id}`)).body;
      assert.deepEqual(back.variants, bundle.variants);
      assert.deepEqual(back.exports, bundle.exports);
      assert.equal((await fetch(`${again.base}${asset.src}`)).status, 200);
      assert.equal((await fetch(`${again.base}/api/exports/${manifest.exportId}/files/manifest.json`)).status, 200);
    } finally {
      await again.close();
    }

    // A damaged or incomplete backup is caught.
    const damaged = path.join(out, 'damaged');
    fs.cpSync(result.dir, damaged, { recursive: true });
    fs.appendFileSync(path.join(damaged, 'createnova.db'), 'x');
    assert.throws(() => verifyBackup(damaged), /checksum/);
    const incomplete = path.join(out, 'incomplete');
    fs.cpSync(result.dir, incomplete, { recursive: true });
    fs.rmSync(path.join(incomplete, 'assets', asset.file));
    assert.throws(() => verifyBackup(incomplete), /missing or truncated/);
  } finally {
    await srv.close();
  }
});

test('old backups are pruned to the newest few, and a missing database is an error', (t) => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-backup-'));
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-data-'));
  t.after(() => { fs.rmSync(out, { recursive: true, force: true }); fs.rmSync(data, { recursive: true, force: true }); });
  assert.throws(() => backup({ dataDir: data, outRoot: out }), /no database/);

  return startTestServer({ dataDir: data }).then(async (srv) => {
    try {
      for (const day of [1, 2, 3, 4]) backup({ dataDir: data, outRoot: out, keep: 2, now: new Date(Date.UTC(2027, 0, day, 3)) });
      assert.deepEqual(fs.readdirSync(out).sort(), ['createnova-20270103-030000Z', 'createnova-20270104-030000Z']);
      assert.throws(() => backup({ dataDir: data, outRoot: out, now: new Date(Date.UTC(2027, 0, 4, 3)) }), /already exists/);
    } finally {
      await srv.close();
    }
  });
});
