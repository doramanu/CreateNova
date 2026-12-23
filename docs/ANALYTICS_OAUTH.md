# Connecting YouTube Analytics (design, not built)

Phase 4 brings published performance in without connecting an account: the creator links a project to its video and imports the CSV that YouTube Studio exports, or types numbers in. This note is the design for the direct connection, and the reasons it waits.

## Why it waits

- **Accounts come first.** OAuth tokens belong to a person. CreateNova is a single-user local app with no sign-in (see the roadmap, Phase 5). Storing a Google refresh token in a database that has no access control would make the app a target for very little gain over the CSV import.
- **Google verification.** The Analytics scopes are sensitive. A public OAuth client needs a verified consent screen, a privacy policy and a homepage before people outside a short test-user list can connect.
- **The CSV import covers the pilot.** Pilot creators can export the Content table from Studio in under a minute. Nothing in Phase 4 needs fresher data than that.

## Scopes

| Scope | Why |
|---|---|
| `https://www.googleapis.com/auth/yt-analytics.readonly` | Read views, watch time, impressions and click-through rate per video |
| `https://www.googleapis.com/auth/youtube.readonly` | List the channel's own uploads, so a project can be matched to its video |

Read-only. Nothing that uploads, edits, comments or manages a channel. `yt-analytics-monetary.readonly` is not requested: revenue is out of scope.

## Flow

1. The signed-in creator clicks **Connect YouTube** and goes through Google's authorization-code flow with PKCE. `state` is bound to their session.
2. The server exchanges the code, stores the **refresh token encrypted at rest** (AES-256-GCM, key from the environment, never in the database), and never sends a token to the browser.
3. A daily job (and a **Refresh** button) calls `reports.query` for the linked videos, per project, for fixed windows: first 48 hours, first 7 days and first 28 days after publishing. These land in the existing `video_stats` table with `source = 'youtube-analytics'` and the time they were fetched, beside CSV and typed-in snapshots.
4. Errors map to the same codes the Data API integration uses: quota, revoked consent and Google being down each get their own message.

## Retention

- Store only the per-video aggregates CreateNova shows, never raw reports.
- Follow the YouTube API Services Developer Policies on how long API data may be stored before it must be refreshed or deleted (check the current policy text when building this). The daily job refreshes what is kept, and anything past the allowed age that can't be refreshed is deleted.
- Data the creator exported themselves (CSV) is theirs and is kept until they delete it.

## Disconnecting

- **Disconnect** revokes the token at Google (`https://oauth2.googleapis.com/revoke`), deletes it locally, and asks whether to delete the snapshots that came from the connection or keep them as a frozen record. Either way, CSV and typed-in snapshots are untouched.
- Revocation from the Google account side is detected on the next refresh (`invalid_grant`). The connection is then marked disconnected, the same choice is offered, and nothing is retried.
- Deleting the CreateNova account deletes tokens and every snapshot.

## Tests to write when it is built

- The token exchange and refresh against a stubbed Google endpoint, including `invalid_grant`.
- The encrypted token never appears in logs, responses or the database in plain text.
- A revoked connection stops all calls and leaves CSV snapshots intact.
- Retention: a snapshot older than the allowed age is refreshed or deleted by the job.
