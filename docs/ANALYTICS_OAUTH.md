# Connecting YouTube Analytics

Built in Phase 13, as designed here in Phase 4, with the changes below. Without it, published numbers come from
the Studio CSV and early performance from public view counts. Setup is in [OPERATIONS.md](OPERATIONS.md).

## What changed from the design

- **No impressions or click-through rate.** The YouTube Analytics API has no thumbnail impressions or CTR
  metric, so those still come from the Studio CSV. The connection reads views, watch time, average view
  duration and average percentage viewed.
- **No "best time to post".** The API has no hour-of-day dimension and no "when your viewers are on YouTube"
  report, so that feature was dropped instead of guessed.
- **Disconnecting always deletes.** The design offered to keep the snapshots as a frozen record. YouTube's
  developer policies (III.D.2.c) require deleting data from a revoked connection, so it is deleted at once.
- **It feeds early performance.** The first week of the channel's recent uploads, day by day, becomes the
  "your usual" that a new video's first 48 hours are compared against.

## Scopes

| Scope | Why |
|---|---|
| `https://www.googleapis.com/auth/yt-analytics.readonly` | Views, watch time and view duration per video, per day |
| `https://www.googleapis.com/auth/youtube.readonly` | The channel's own uploads, to match them to projects and check they still exist |

Read-only. Nothing that uploads, edits, comments or manages a channel, and no revenue scope. Both are needed; a
partial grant is revoked and refused.

## Flow

1. The creator selects **Connect YouTube Analytics** on Insights and goes through Google's authorization-code
   flow with PKCE (S256). `state` is random, stored hashed with the account that started it, single-use, and
   valid for ten minutes.
2. The server exchanges the code and seals the **refresh token** with AES-256-GCM under `GOOGLE_TOKEN_KEY`, a key
   from the environment that is never in the database. No token is logged or sent to the browser.
3. A daily sync (and **Sync now**):
   - checks access is still granted;
   - reads the channel's 12 latest uploads and checks which still exist;
   - stores each upload's first seven days as running totals at Pacific midnight;
   - adds a "Since publish (YouTube Analytics)" snapshot to each linked project, beside CSV and typed-in ones.
   Uploads still in their first three days are left to the hourly public reads, which are finer.
4. Errors get their own messages: quota, removed access, a key Google refuses, and Google being down.

## Retention and disconnecting

- Only the per-video numbers CreateNova shows are stored, never raw reports.
- Data from a video that no longer exists is deleted at the next sync.
- **Disconnect** revokes the token at Google, then deletes every snapshot and daily total that came from the
  connection. CSV imports and typed-in snapshots stay.
- Access removed from the Google account side shows up as `invalid_grant` at the next sync. Everything from the
  connection is deleted, the card says why, and nothing is retried.
- Deleting the CreateNova account deletes the connection, pending sign-ins and every sample.

## Tests

`test/google.test.js` runs the whole flow against a stubbed Google:
- the PKCE verifier is checked against its challenge;
- a state is used once and only by its own account;
- a partial grant is refused and revoked;
- the refresh token is in neither responses nor the database file;
- sync stores running daily totals, and skips deleted and brand-new videos;
- disconnecting revokes and deletes, but leaves typed-in snapshots;
- access removed at Google cleans up the same way;
- deleting the account empties every related table.

The browser test also does the real consent round trip against a stand-in Google server.
