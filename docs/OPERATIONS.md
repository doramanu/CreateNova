# Operations

How to keep a CreateNova install safe: deploying it for other people, backups and restores, and
how fast it is.

## Running it for other people

By default CreateNova is a single-person app on `127.0.0.1`, and anyone who can reach it acts as the
one local user. For a pilot or a small team, turn accounts on and put it behind HTTPS.

**Settings.** The server refuses to start with the dangerous combinations.

| Setting | Value | Why |
| --- | --- | --- |
| `AUTH` | `on` | Every request needs a session; each account sees only its own data |
| `SIGNUP` | `invite` (default) or `closed` | `open` lets anyone who finds the URL create an account |
| `INVITE_CODE` | 12+ random characters | Required with `invite`; the server won't start without it |
| `COOKIE_SECURE` | `true` (default with `AUTH=on` and `NODE_ENV=production`) | Session cookie only over HTTPS; also sends HSTS |
| `TRUST_PROXY` | `1` behind one reverse proxy | Rate limits see the real client address, not the proxy's |
| `HOST` | `0.0.0.0` in a container, otherwise leave it | Listen beyond loopback only when something is in front |
| `DATA_DIR` | a persistent volume | Database, uploads and exports (see Backups) |

**With Docker.** CI builds the image, starts it and checks `/api/health` on every push.

```bash
docker build -t createnova .
docker run -d --name createnova -p 127.0.0.1:3000:3000 -v createnova-data:/data \
  -e AUTH=on -e INVITE_CODE="$(openssl rand -base64 18)" -e TRUST_PROXY=1 createnova
```

The port is published on 127.0.0.1 only, so the HTTPS proxy is the only way in.

**HTTPS in front.** Any reverse proxy works. For example, with Caddy (untested here: Docker and Caddy aren't
part of CI), which gets a certificate by itself:

```
studio.example.com {
  reverse_proxy 127.0.0.1:3000
}
```

**What is already protected:**
- **Passwords.** Hashed with scrypt.
- **Sessions.** Stored server-side as hashes. The cookie is HttpOnly and SameSite=Lax, expires after 14
  days, and the expiry slides with use.
- **Cross-site requests.** Writes need a custom header that another site's page can't send.
- **Sign-in attempts.** Rate-limited per IP.
- **Another account's data.** Every id in a URL is checked against the signed-in account.
  `test/auth.test.js` sweeps all 56 API routes with a second account to prove it.
- **Other people's images.** Uploaded images are only served to their owner.

**Your job:**
- Keep the invite code private.
- Run backups to another disk.
- Keep Node and the image up to date.
- Read [PILOT.md](PILOT.md) before collecting a pilot report.

Without accounts, the API answers only to `localhost`, so a web page can't reach it by pointing its own
domain at 127.0.0.1 (DNS rebinding). On a trusted home network you can name extra hosts with
`ALLOWED_HOSTS`. Everyone who reaches the app then shares one set of data.

## Backups

Everything CreateNova knows lives in `DATA_DIR` (default `data/`):

| Path | What |
| --- | --- |
| `createnova.db` (+ `-wal`, `-shm`) | SQLite: accounts, projects, every saved version, tests, lessons |
| `assets/` | Uploaded and generated images |
| `exports/<project>/<export>/` | Exported packages, byte-for-byte what was downloaded |

```bash
npm run backup                          # -> backups/createnova-<UTC time>/
npm run backup -- --out /mnt/bk --keep 14
npm run backup -- --verify backups/createnova-20270101-030000Z
```

You can run it while the server is up. It works in four steps:

1. **The database first.** `VACUUM INTO` writes a compact copy of the database as it stood at a
   single moment, without stopping writers for longer than one read takes. Copying
   `createnova.db` directly would be unsafe: in WAL mode the newest writes may still be in
   `-wal`.
2. **Then the files.** Each image or export file is written before the database row that points
   at it. So by the time the files are copied, every file the snapshot refers to already exists.
   Files created after the snapshot come along as harmless extras.
3. **A manifest and a check.** `manifest.json` records the schema version, row counts, the
   database's SHA-256, and every file with its size. Before the backup counts, it is reopened
   read-only and must pass `PRAGMA integrity_check`, match the checksum and counts, and have every
   listed file present at its full size.
4. **Only then the final name.** Until the check passes, the backup sits in `….partial`. A
   crash mid-backup never leaves something that looks complete.

`--keep N` removes all but the newest N backups after a successful one. Schedule it with cron or
Task Scheduler, and keep at least one copy on another disk or machine.

### Restore

1. Stop the server.
2. Move the current `DATA_DIR` aside. Don't delete it until the restore works.
3. Check the backup: `npm run backup -- --verify <backup dir>`.
4. Copy the backup's `createnova.db`, `assets/` and `exports/` into an empty `DATA_DIR`. The
   `manifest.json` file is harmless if it comes along.
5. Start the server. If the backup came from an older version, its migrations run on start, the
   same as for an upgrade.

`test/backup.test.js` does exactly this. It backs up a running server, restores into a fresh
directory, starts a server on it, and checks that the projects, versions, exports and files
match.

## Performance

```bash
npm run bench                               # 20 signed-in creators for 15 s
npm run bench -- --users 50 --seconds 30 --json bench.json
```

The benchmark starts a real server process with accounts on and offline fixtures, signs up N
creators, and gives each one a project with generated options. Each creator then loops through
the app's everyday requests, keeping one request in flight at a time: list projects, open a
project, save an edit (a new immutable version), and open the research board and insights.

Measured on a laptop (Ryzen 5 5600U, Node 26, Windows 11), December 2026:

| Creators at once | Requests/s | p50 | p95 | p99 | Errors |
| --- | --- | --- | --- | --- | --- |
| 1 | 1,098 | 0.9 ms | 1.7 ms | 2.9 ms | 0 |
| 20 | 1,578 | 12 ms | 17 ms | 19 ms | 0 |

How to read the table:
- **1 creator** shows the time one request costs.
- **20 creators** saturates the single Node process: 20 requests in flight ÷ 1,578 per second
  ≈ 12.7 ms each. Every request is still served, and the tail stays close to the median.

A creator clicks a few times a minute, not hundreds of times a second, so one process has room
for a large pilot. Two things cost more on purpose:
- **Sign-in** (scrypt) takes about 100–150 ms.
- **Generation** is limited by the text provider, not the server. It took 34 ms with the offline
  fixture; with OpenAI, expect seconds.

These are figures for this machine. Use them to spot a regression, not as a capacity promise.
