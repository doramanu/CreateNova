#!/usr/bin/env node
// Load benchmark: a real server process (accounts on, offline fixtures) and N signed-in creators who
// each loop through what the app does all day: list projects, open one, save an edit, open the research
// board and insights. Reports latency percentiles per operation and overall throughput.
//
//   npm run bench                       20 creators for 15 s
//   npm run bench -- --users 50 --seconds 30 --json bench.json
//
// It measures this server on this machine. Read the numbers as "is anything slow or getting worse",
// not as a capacity promise.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, d) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : d; };
const USERS = Number(opt('users', 20));
const SECONDS = Number(opt('seconds', 15));
const INVITE = 'bench-invite-code-0001';
const TRANSCRIPT = fs.readFileSync(path.join(root, 'fixtures', 'demo-transcript.txt'), 'utf8');

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'createnova-bench-'));
const port = await freePort();
const server = spawn(process.execPath, ['server/main.js'], {
  cwd: root,
  env: { ...process.env, PORT: String(port), DATA_DIR: tmp, OPENAI_API_KEY: '', TEXT_PROVIDER: 'fixture', IMAGE_PROVIDER: 'fixture', YOUTUBE_API_KEY: '',
    AUTH: 'on', SIGNUP: 'invite', INVITE_CODE: INVITE, COOKIE_SECURE: 'false', AUTH_ATTEMPTS_PER_15_MIN: '100000', GENERATE_LIMIT_PER_HOUR: '100000', NODE_ENV: 'production' },
  stdio: ['ignore', 'ignore', 'pipe']
});
let serverErr = '';
server.stderr.on('data', (d) => { serverErr += d; });
// Windows keeps the database locked for a moment after the kill; a leftover temp dir is not worth failing over.
const stop = () => {
  try { server.kill(); } catch { /* gone */ }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* temp dir, cleaned by the OS */ }
};
process.on('exit', stop);
const base = `http://127.0.0.1:${port}`;
for (let i = 0; ; i++) {
  try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
  if (i > 150) { console.error(`server did not start\n${serverErr}`); process.exit(1); }
  await sleep(100);
}

function creator() {
  let cookie = '';
  return async function call(method, url, body) {
    const res = await fetch(`${base}/api${url}`, {
      method,
      headers: { 'X-CreateNova': '1', ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const set = res.headers.getSetCookie()[0];
    if (set) cookie = set.split(';')[0];
    const json = res.status === 204 ? null : await res.json();
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
const fmt = (ms) => (ms < 10 ? ms.toFixed(1) : Math.round(ms).toString());

// ---- setup: sign up, make a project, generate its options ----
const setup = { signup: [], generate: [] };
const people = [];
for (let i = 0; i < USERS; i++) {
  const call = creator();
  let t = performance.now();
  await call('POST', '/auth/signup', { agree: true, email: `bench${i}@example.com`, password: `bench password number ${i}`, invite: INVITE });
  setup.signup.push(performance.now() - t);
  const { project } = await call('POST', '/projects', { title: `Bench ${i}`, topic: 'Home Recording Audio', transcript: TRANSCRIPT });
  t = performance.now();
  const { job } = await call('POST', `/projects/${project.id}/generate`, {});
  for (let status = job.status; !['succeeded', 'failed', 'partial', 'cancelled', 'interrupted'].includes(status); status = (await call('GET', `/jobs/${job.id}`)).status) {
    if (performance.now() - t > 30000) throw new Error(`job ${job.id} still ${status} after 30 s`);
    await sleep(20);
  }
  setup.generate.push(performance.now() - t);
  const variants = (await call('GET', `/projects/${project.id}`)).variants.filter((v) => v.version > 0);
  people.push({ call, project, variants });
}

// ---- load: closed loop, one request in flight per creator ----
const OPS = [
  ['list projects', 3, (p) => p.call('GET', '/projects')],
  ['open project', 3, (p) => p.call('GET', `/projects/${p.project.id}`)],
  ['save edit', 2, async (p) => {
    const v = p.variants[p.n++ % p.variants.length];
    const saved = await p.call('PUT', `/variants/${v.id}`, { baseVersion: v.version, title: `Clean Home Audio, Take ${p.n}` });
    p.variants = p.variants.map((x) => (x.id === saved.id ? saved : x));
  }],
  ['research board', 1, (p) => p.call('GET', '/references')],
  ['insights', 1, (p) => p.call('GET', '/insights')]
];
const deck = OPS.flatMap((op) => Array(op[1]).fill(op));
const samples = Object.fromEntries(OPS.map(([name]) => [name, []]));
let errors = 0;
const firstErrors = [];
const until = performance.now() + SECONDS * 1000;

await Promise.all(people.map(async (p, i) => {
  p.n = 0;
  for (let k = i; performance.now() < until; k++) {
    const [name, , run] = deck[k % deck.length];
    const t = performance.now();
    try {
      await run(p);
      samples[name].push(performance.now() - t);
    } catch (err) {
      errors++;
      if (firstErrors.length < 3) firstErrors.push(err.message.slice(0, 200));
    }
  }
}));

const total = Object.values(samples).reduce((s, a) => s + a.length, 0);
const rows = Object.entries(samples).map(([name, a]) => {
  const s = [...a].sort((x, y) => x - y);
  return { op: name, n: s.length, p50: pct(s, 50), p95: pct(s, 95), p99: pct(s, 99), max: s.at(-1) };
});
const all = Object.values(samples).flat().sort((x, y) => x - y);
const summary = {
  when: new Date().toISOString(), node: process.version, cpu: os.cpus()[0]?.model?.trim(), cores: os.cpus().length,
  users: USERS, seconds: SECONDS, requests: total, errors, rps: Math.round(total / SECONDS),
  overall: { p50: pct(all, 50), p95: pct(all, 95), p99: pct(all, 99) },
  setup: Object.fromEntries(Object.entries(setup).map(([k, a]) => { const s = [...a].sort((x, y) => x - y); return [k, { p50: pct(s, 50), p95: pct(s, 95) }]; })),
  ops: rows
};

console.log(`\nCreateNova load benchmark · ${USERS} signed-in creators · ${SECONDS} s · ${summary.cpu} (${summary.cores} cores) · Node ${process.version}\n`);
console.log(`${'operation'.padEnd(16)}${'requests'.padStart(10)}${'p50 ms'.padStart(9)}${'p95 ms'.padStart(9)}${'p99 ms'.padStart(9)}${'max ms'.padStart(9)}`);
for (const r of rows) console.log(`${r.op.padEnd(16)}${String(r.n).padStart(10)}${fmt(r.p50).padStart(9)}${fmt(r.p95).padStart(9)}${fmt(r.p99).padStart(9)}${fmt(r.max).padStart(9)}`);
console.log(`${'all'.padEnd(16)}${String(total).padStart(10)}${fmt(summary.overall.p50).padStart(9)}${fmt(summary.overall.p95).padStart(9)}${fmt(summary.overall.p99).padStart(9)}`);
console.log(`\n${summary.rps} requests/s · ${errors} errors · sign-up p50 ${fmt(summary.setup.signup.p50)} ms (scrypt, deliberately slow) · generate 3 options p50 ${fmt(summary.setup.generate.p50)} ms (fixture provider)`);
if (firstErrors.length) console.log(`first errors:\n  ${firstErrors.join('\n  ')}`);
if (opt('json')) fs.writeFileSync(opt('json'), `${JSON.stringify(summary, null, 2)}\n`);
process.exit(errors ? 1 : 0);
