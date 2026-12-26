# Operations

How to keep a CreateNova install safe: deploying it for other people, backups and restores, and
how fast it is.

## Running it for other people

By default CreateNova is a single-person app on `127.0.0.1`, and anyone who can reach it acts as the
one local user. For a pilot or a small team, turn accounts on and put it behind HTTPS. For a few creators and no
server, `npm run pilot` does this on your own computer ([PILOT.md](PILOT.md#free-from-your-own-computer)).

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
| `YOUTUBE_ACCOUNT_UNITS` | a quarter of `YOUTUBE_DAILY_UNITS` (default with `AUTH=on`) | The most of the day's YouTube budget one account may spend, so one person's searches can't use up everyone's day. `0` turns it off |
| `OPERATOR_NAME`, `PRIVACY_CONTACT` | your name or organisation; an email address or web page | Shown on the privacy policy at `/privacy` so people know who runs this copy and how to reach you |

**Privacy policy and terms.** Every copy serves one at `/privacy`, generated from its settings, so it only
describes what that copy does (accounts, real YouTube data or the demo, the Analytics connection, OpenAI or
Pollinations). It covers what YouTube's developer policies ask for (III.A.1 and III.A.2): that CreateNova uses
YouTube API Services, a link to Google's Privacy Policy, what is stored and for how long, who else receives
anything, cookies and local storage, deletion, revoking access in the Google account, the YouTube Terms of
Service, and a contact. It is linked from the sidebar, the sign-in screen and the YouTube Analytics card. With
accounts on, people tick an agreement to it when they sign up; an account that hasn't agreed to the current
version (`POLICY_VERSION` in `server/privacy.js`) sees only an agreement screen, and the API answers
`403 policy_required`, until it agrees. Read the page on your own deployment before inviting anyone, and change
`POLICY_VERSION` whenever the text changes in a way people should agree to again.

**Limits per account.** Besides its share of the YouTube budget, an account holds at most 500 projects (demos
count) and a project at most 100 exports. `GET /api/metrics` shows each account its own jobs and exports only.

**With Docker.** CI builds the image, starts it, checks `/api/health` and takes a backup inside it on every push.

```bash
docker build -t createnova .
docker run -d --name createnova -p 127.0.0.1:3000:3000 -v createnova-data:/data -v createnova-backups:/backups \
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
  `test/auth.test.js` sweeps every API route with a second account to prove it.
- **Other people's images.** Uploaded images are only served to their owner.

**Forgotten passwords.** The app sends no email, so you reset them. This prints a temporary password and signs the
account out everywhere, and it's safe while the server runs. Check that the request really comes from the account's
owner first, and ask them to change the password on their Account page.

```bash
npm run reset-password -- creator@example.com
docker exec createnova npm run reset-password -- creator@example.com
```

**Your job:**
- Keep the invite code private.
- Run backups to another disk.
- Keep Node and the image up to date.
- Read [PILOT.md](PILOT.md) before collecting a pilot report.

Without accounts, the API answers only to `localhost`, so a web page can't reach it by pointing its own
domain at 127.0.0.1 (DNS rebinding). On a trusted home network you can name extra hosts with
`ALLOWED_HOSTS`. Everyone who reaches the app then shares one set of data.

## Connecting YouTube Analytics

Optional. Without it, published numbers come from the Studio CSV and early performance from public view counts.
With it, each creator can connect their own channel read-only from the Insights page.

**Set up a Google OAuth client** (in the owner's Google Cloud account):
1. Create a project and enable the **YouTube Data API v3** and the **YouTube Analytics API**.
2. Configure the OAuth consent screen. While it is in testing, only the test users you list can connect, which
   is enough for yourself or a small pilot. Anyone else needs Google's verification of the sensitive scopes, with
   a homepage and a privacy policy.
3. Create an OAuth client of type **Web application**. Add the redirect URI exactly as CreateNova uses it:
   `http://127.0.0.1:3000/api/google/callback` locally, or `https://your.domain/api/google/callback` behind HTTPS
   (then set `GOOGLE_REDIRECT_URI` to it).
4. Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_TOKEN_KEY` (`openssl rand -base64 32`) and
   `PRIVACY_CONTACT`. The server refuses to start with a client ID and no valid key or contact. On the consent
   screen, give `https://your.domain/privacy` as the privacy policy link.

**What it reads:** `yt-analytics.readonly` and `youtube.readonly`, nothing that writes. Each linked project's views,
watch hours and average view duration since publishing, and the first week of the channel's 12 latest uploads,
day by day. The Analytics API has no impressions or click-through rate, so those still come from the CSV. A daily
sync runs while the server is up; "Sync now" runs one at once.

**The token key.** Refresh tokens are sealed with AES-256-GCM under `GOOGLE_TOKEN_KEY`. A backup of the database
holds only sealed tokens, so keep the key somewhere else. If the key is lost or changed, the stored sign-ins
can't be read and each creator has to disconnect and connect again; nothing else is affected.

**YouTube's developer policies,** as CreateNova applies them:
- Disconnecting revokes the token at Google and deletes everything that came from the connection at once.
  Access removed from the Google account side is noticed at the next sync and handled the same way.
- The daily sync re-checks that access is still granted and deletes numbers for videos that no longer exist.
- Public statistics read with the API key (early view counts) are deleted after 30 days.
- Research-board references read with the API key are refreshed once a day when their details are 25 days old
  (50 videos to a 1-unit call). Details still older than 30 days (quota spent, server off, key removed) are
  cleared, keeping the creator's note, tags and link; Refresh on the card fetches them again. A video YouTube no
  longer has is cleared at once. Cached API responses are deleted after 30 days. Ideas keep their source's
  YouTube details for 29 days, then only their text, video id and search phrase. Generated versions and export
  manifests never store YouTube titles (older ones, `manifest.json` files included, are cleaned by the same pass).
  Watched channels' names are refreshed whenever the radar opens and by the pass at 25 days, or blanked at 30
  (the @handle stays). Followed videos read with the API key are forgotten 30 days after their last read.
  The pass runs a minute after start, then daily, and logs `youtube data retention` when it changes anything.
- Figures CreateNova calculates (views a day, "your usual", verdicts) are labelled as not YouTube figures.
- The privacy policy and terms at `/privacy` (see above) link Google's, explain how to remove access in the
  Google account, and say how to reach you. Deleting an account disconnects YouTube first, so the access is
  revoked at Google too.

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
npm run backup -- --max-age-days 0      # keep every backup (see below)
npm run backup -- --verify backups/createnova-20270101-030000Z
```

`BACKUP_DIR` sets where backups go when `--out` isn't given. In the Docker image it is `/backups`, a volume
of its own, so a container is backed up with `docker exec`:

```bash
docker exec createnova npm run backup                 # -> the createnova-backups volume
docker exec createnova npm run pilot-report
```

Keep a copy of that volume off the machine too (for example `docker run --rm -v createnova-backups:/b -v "$PWD":/out
alpine tar czf /out/createnova-backups.tgz -C /b .`).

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

After a successful backup, older ones in the same folder are removed:

- **Older than 30 days, by default.** A backup holds deleted accounts and YouTube data as they were.
  YouTube's policies allow its data 30 days, and the privacy policy promises deleted data is gone from
  backups within 30 days. `--max-age-days N` changes the limit. `0` keeps them all, and then keeping
  that promise is up to you.
- **Beyond the newest N,** with `--keep N`.

The backup just taken is never removed. Schedule it with cron or Task Scheduler. Keep at least one
copy on another disk or machine, under the same 30-day limit.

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
