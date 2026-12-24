import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createServer } from '../server/index.js';
import { loadConfig } from '../server/config.js';
import { crc32 } from '../server/lib/zip.js';

/** A real, solid-colour PNG of the given size (what a browser canvas export produces). */
export function makePng(width, height, rgb = [20, 40, 60]) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))
  ]);
}

export const pngDataUrl = (w = 1280, h = 720) => `data:image/png;base64,${makePng(w, h).toString('base64')}`;

export const silentLog = { info() {}, warn() {}, error() {} };

/** Boots a real HTTP server on a random port against a temp data dir. */
/** The header every state-changing request from the app carries (the server's CSRF guard). */
export const APP = { 'X-CreateNova': '1' };

// Data folders made here are removed when the test process ends (tests may restart a server on one before then).
const madeDirs = new Set();
process.on('exit', () => {
  for (const d of madeDirs) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* a file still open; the OS clears temp eventually */ } }
});

export async function startTestServer({ dataDir, providers, google, seedDemo = false, env = {} } = {}) {
  const dir = dataDir || fs.mkdtempSync(path.join(os.tmpdir(), 'createnova-test-'));
  if (!dataDir) madeDirs.add(dir);
  const config = { ...loadConfig(env), dataDir: dir, seedDemo, generateLimitPerHour: 1000 };
  const ctx = createServer(config, { log: silentLog, providers, google, runner: { retryDelayMs: 1 } });
  const server = await new Promise((resolve) => { const s = ctx.app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  /** A client with its own cookie jar, so tests can act as different signed-in people. */
  function client() {
    let cookie = '';
    async function call(method, url, body, { headers = {} } = {}) {
      const res = await fetch(base + url, {
        method,
        headers: { ...APP, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      for (const c of res.headers.getSetCookie()) {
        const [pair] = c.split(';');
        cookie = pair.endsWith('=') ? '' : pair;
      }
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* binary or empty */ }
      return { status: res.status, body: json, headers: res.headers, raw: text };
    }
    return { call, get cookie() { return cookie; } };
  }
  const { call } = client();

  return {
    ...ctx, dir, base, call, client,
    async close() {
      await Promise.all([...ctx.runner.running.values()]);
      await new Promise((r) => server.close(r));
      ctx.db.close();
    }
  };
}

export const DEMO_TRANSCRIPT = fs.readFileSync(new URL('../fixtures/demo-transcript.txt', import.meta.url), 'utf8');
