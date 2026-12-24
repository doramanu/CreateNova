# Architecture notes

## Shape

One Node process serves the API and the static workspace. Two runtime dependencies: `express` and `express-rate-limit`. Persistence uses the built-in `node:sqlite`, and tests use the built-in `node:test`.

`shared/` holds plain ES modules that run unchanged in the browser and on the server. That is how the promise checker gives live feedback while typing and is still the authority at export: the server re-runs it on the exact versions being exported.

## Data model

| Table | Holds | Notes |
|---|---|---|
| `projects` | brief + raw transcript | The transcript is parsed on read, so parser fixes apply to old projects |
| `variants` | current state of each option (slot 0–2) | `version` increments on every save |
| `variant_versions` | every version ever saved | Immutable. History, restore and export all point here |
| `jobs` | generation runs | Per-slot status, attempts and errors as JSON |
| `exports` | the manifest of each export | Files live in `data/exports/<project>/<export>/` |
| `assets` | uploaded images per project | Files live in `data/assets/<uuid>.<ext>`, served with an immutable cache policy |
| `reference_videos` | saved reference videos | Public metadata plus `source` (`youtube-api`, `fixture` or `manual`) and `fetched_at`, kept apart from the creator's `observation` and `tags`. `cleared` marks details removed under the 30-day rule |
| `project_references` | which references a brief draws on | With a per-brief note. Cascades on either side |
| `api_usage` | YouTube units spent per Pacific day | The budget check reads it before every call |
| `api_cache` | cached YouTube responses | Keyed by provider and request. Rows older than 30 days are deleted |
| `experiments` | a Studio test of one export | Outcome, winner, dates and notes. One per export |
| `experiment_arms` | each option in a test | Copied from the export manifest (version, file, SHA-256), plus watch share, impressions and clicks |
| `lessons` | the lessons log | Text, date, what it favours, and the test it came from (kept if the test is deleted) |
| `project_lessons` | which lessons a brief draws on | Up to five |
| `video_stats` | dated performance snapshots | From a Studio CSV or typed in. One per project, day and period |
| `users` | accounts, plus the built-in local user | scrypt hash, pilot consent, and the privacy policy version agreed to (`policy_version`, `policy_accepted_at`). With accounts off, everything belongs to the local user |
| `flag_feedback` | a creator's verdict on a flag | Fair or wrong, plus an optional reason from a fixed list. Keyed by a SHA-256 of the flag's field, rule and words, computed in the browser, so the words are never stored |
| `quiet_rules` | "check this" rules a creator turned off for themselves | Unsupported-claim rules can't be quieted |
| `watched_channels` | channels on a creator's radar | Id, handle and title, with `refreshed_at` for the 30-day rule. Up to 20 per owner. `users.radar_seen_at` marks the last look |
| `ideas` | the ideas board | Text, where it came from (outlier, question, lesson, manual) with a few plain values about it, status, and the project it started |
| `sessions` | signed-in sessions | The id is the SHA-256 of the cookie value, so a database leak doesn't leak sessions. 14-day sliding expiry |

`projects`, `reference_videos`, `lessons`, `watched_channels` and `ideas` have an `owner_id`. Everything else is owned through its project. `reference_videos` is unique per owner and video, so two creators can save the same video.

`projects.brand` holds the brand kit as JSON (colours, text style, face asset). `projects.planned_for` is the planned publish date (YYYY-MM-DD), and `projects.published_video_id` the video the project became (unique).

Migrations are append-only and tracked with `PRAGMA user_version`.

## Saving and concurrency

The editor saves after 700 ms of inactivity. Every `PUT /api/variants/:id` carries the `baseVersion` it was edited from. If another tab saved first, the server returns 409 with the current version, and the client reloads rather than overwriting it. Restoring an old version appends a new version (`source: restore:v2`), so history is never rewritten.

## Generation jobs

`POST /projects/:id/generate {slots}` returns at once with a job id; the browser polls `GET /jobs/:id`.

- Options are generated in turn (so each can be told to differ from its siblings), validated against a JSON schema, and saved immediately.
- Errors the provider marks as retryable (429, 5xx, invalid JSON) get bounded retries with backoff. Other errors fail that option only.
- A failure never overwrites a good option; it only records the error next to it.
- A second request while a job runs joins the running job, so a double-click costs nothing.
- Cancellation takes effect between options. Finished options are kept.
- Jobs run in-process. On startup, jobs left running are marked `interrupted` and the UI offers a rerun.

The trade-off is deliberate. An in-process runner with SQLite is enough for one user and keeps setup to a single `npm install`. A multi-user deployment would move jobs to a queue, but the per-slot state model stays the same.

## Providers

Text and image providers share one small interface (`generate()` and `background()`), selected by configuration:

- `fixture` text fills angle templates with facts read from the transcript (counts, prices, whether a mistake is discussed). It is deterministic and offline, and a "new take" switches template.
- `openai` text uses chat completions with strict JSON-schema output. The output is validated again regardless, and segment ids the model cites that don't exist are dropped.
- `fixture` images are seeded procedural backgrounds, drawn in the browser.
- `pollinations` and `openai` images are fetched server-side and stored under `data/assets`. Exports never depend on a third-party URL staying alive or sending CORS headers. If the image service fails, the option keeps its copy and gets a drawn background plus a note.
  - Pollinations' free tier allows one image every 45 seconds per network, so requests queue and wait their turn; a 402 waits one more turn before giving up with a clear message.
  - `openai` uses the creator's `OPENAI_API_KEY` (model, size and quality configurable).
  - Generating providers also offer `image()`, behind `POST /api/projects/:id/backgrounds`: a background generated from a description the creator can edit, saved as a project image.
  - Every description is sent as a scene only (`shared/imagePrompt.js`): "no people, no faces, no text" is appended, and a typed description that asks for a person is refused before it reaches the service. A face in a thumbnail is always the creator's own photo.

## Research and YouTube data

`server/youtube.js` wraps a metadata provider (`server/providers/youtube.js`: the Data API v3, or fixtures) in a service that owns quota, caching and provenance:

- **Quota.** Each call's cost is known up front (`videos.list` costs 1 unit; a channel's uploads cost 3: channel, playlist, videos; a video's top comments cost 1; a search phrase costs 102: `search.list` at 100, then its videos and channels). The service adds the cost to today's `api_usage` row before calling and refuses with 429 once `YOUTUBE_DAILY_UNITS` would be exceeded. With accounts on, each lookup a person asks for is also counted against their account in `api_usage_owner`, and refused with `quota_account` past `YOUTUBE_ACCOUNT_UNITS` (a quarter of the budget by default); background work (the 30-day refresh, hourly view reads) draws on the shared budget only. "Today" is the Pacific-time day, because that is when YouTube resets quota. If YouTube itself reports `quotaExceeded`, the day is marked as spent. Fixture mode skips the budget.
- **Cache.** Responses are cached in SQLite (6 h for a video or its comments, 5 minutes for "not found", since a private video or premiere can go public any minute, 1 h for a channel listing, 24 h for a search phrase, keyed without case or extra spaces). A refresh bypasses the cache and is charged.
- **Provenance.** Every reference stores `source` and `fetched_at`, and the UI shows both. View counts are always shown "as of" their fetch time. Hand-entered references are `manual` and can't be refreshed.
- **30-day rule.** YouTube's developer policies let API data be kept 30 days without a refresh. `server/retention.js` runs daily: it refreshes `youtube-api` references fetched over 25 days ago through `YouTubeService.videos` (50 ids to a 1-unit `videos.list` call, never cached), then clears whatever is still past 30 days. Clearing keeps the video id, link, note and tags and sets `cleared` to `expired` or `removed` (gone from YouTube), which the card explains. Cache rows older than 30 days are deleted. Ideas' `source_ref` is cut to the video id and search phrase after 29 days (their details came from results cached up to a day). Lasting records go through `lineageRef`: a version's or export's snapshot of a `youtube-api` reference keeps id, url and source only, and the project bundle's `referenceTitles` names it from the board. Watched channels' names are refreshed by every radar digest and by the pass at 25 days (`refreshed_at`), and blanked at 30, keeping the handle. `tracked_videos.fetched_at` moves with every view-count read; rows read with the API key are deleted 30 days after it, unless they hold demo or Analytics samples. Demo and manual references are not YouTube data and are left alone.
- **Errors** map to HTTP codes the UI can explain: quota (429), a bad key (502), no such video (404, from YouTube's own 404s), YouTube down (503, retryable). A channel that never uploaded has no uploads playlist and reads as no videos; only `commentsDisabled` reads as no comments, so a refused key is reported, not hidden.

## Niche radar

`server/routes/radar.js` uses the same YouTube service, so the radar shares the research board's quota, cache and errors.
`shared/radar.js` does the scoring, in a form the browser could also run:

- **Outliers.** For each video, the median views of the same channel's other uploads that are at least seven days
  old. With five or more, the score is views ÷ that median, and videos at 2× or more are listed. Videos under a week
  old are not scored, because their views are still climbing.
- **Questions.** Comment text is split into sentences; those ending in "?" or opening with a question word are kept.
  Two questions are grouped when their subject words (stemmed, no stopwords, no numbers) share two words or overlap
  by half. A group is led by its most-liked wording and ranked by how many comments asked it, then likes.
- **The digest** reads each watched channel once (cached), and if the day's quota runs out midway, the remaining
  channels say so instead of failing the page.
- **Privacy.** The provider maps a comment to `{ text, likeCount }` before anything else sees it.

## Search competition

`server/routes/demand.js` (`GET /api/search-demand?q=`) runs one search through the same service and hands the
results to `shared/demand.js`. It describes the results YouTube returns and never estimates a search volume, which
the Data API doesn't give:

- **Per result:** age in days, views a day (views ÷ age), and channel size from the channel's public subscriber
  count (small < 10K, large ≥ 100K). A hidden count stays `unknown` and is said in the reasons.
- **Keeping up.** A small channel's result keeps up when its views a day reach half the median of the mid and
  large channels' results.
- **Verdict:** fewer than five results with numbers is `thin`; two or more that keep up is `opening`; none, with
  60% or more of known channels large, is `crowded`; otherwise `mixed`. Each comes with plain reasons (median
  age, how many are from the last year, median views a day).
- **Live search** keeps YouTube's relevance order and reads 20 results. The demo provider matches title words
  (stems and prefixes, stopwords dropped) over the fictional channels.

Title patterns (`shared/patterns.js`) are simple detectors over the title text: a number, a question, first person, how-to, negative, comparison, price, timeframe, brackets, caps. They describe how a title is built. Nothing claims they explain performance.

## Lineage and the originality guard

A brief links to references through `project_references`. When a job generates an option, it passes the linked references (title, channel, note, detected patterns) to the text provider and stores a snapshot `{id, title, url, source}` in the version's data. Lineage is read from those snapshots (`json_each` over `variant_versions`), not from the current links, so it survives unlinking and later edits. Exports are matched through `manifest.variants[].references`.

The OpenAI prompt passes reference titles as JSON-quoted, length-capped data and says they inform structure only, so an instruction hidden in a video title is treated as text.

`reviewPackage()` takes the linked references and adds `too-close-to-reference` when a title's content-word Jaccard is at least 0.75 or it shares a run of five stemmed words. A lower Jaccard (0.6) flagged the demo project's own honest title against a demo reference on the same subject, so the bar was raised; the shared-run rule still catches a pasted or lightly edited reference title.

## Upload kit

`shared/upload.js` drafts everything in the Upload stage, in the browser, from the parsed transcript:

- **Chapters.** For each gap between segments, the TF-IDF cosine of the words in about 40 seconds before and after
  it, standardised across the video, plus a bonus when the next segment opens like a section. With paragraph-sized
  segments, nearly every gap is a change of subject, so the cap (about one chapter per 90 seconds) and the spacing
  decide. A wrap-up line in the last fifth is placed first.
- **Titles and tags.** Key phrases are runs of subject words between stopwords and punctuation (RAKE), weighted by
  how distinctive they are.
- **Time to the point.** The first segment after the intro chapter that says most of the title's key words.

`projects.upload_kit` holds the creator's edits as JSON; until then the page shows a fresh draft. The description
is stored without chapters or hashtags, which are composed in when copied.

## Planning

`shared/calendar.js` builds a Monday-first month grid in UTC (so a date never shifts with the time zone) and lists projects due in the next 14 days, skipping exported ones. `shared/keywords.js` groups suggestion phrases by the intent of the words they add to the seed, so a seed like "budget mic" doesn't put every phrase under *buy*.

## Test results and statistics

A test is recorded against one export, never against the live options: `createExperiment` copies the arms out of the manifest, so editing an option later changes nothing about what was tested. A result is validated as a whole after merging the patch (a decisive outcome needs a winner from the tested options; shares total 100% within two points; clicks never exceed impressions).

Studio's verdict is stored as given, because Studio does not publish its method. `shared/stats.js` adds an independent read when impressions and clicks are entered:

- **Wilson score interval** per option for click-through rate (stays inside 0–1 and behaves at small counts, unlike the normal approximation).
- **Probability best**: each option's CTR gets a Beta(1 + clicks, 1 + misses) posterior, and 20,000 joint draws count how often each is highest. Gamma variates use Marsaglia and Tsang. The PRNG is seeded (mulberry32), so the browser and server produce identical numbers.
- **Verdict**: clear at 95%, leaning at 80%, otherwise none, plus a low-volume warning under 1,000 impressions per option. When this read and Studio's verdict point at different options, the UI says so and explains why it happens.

## Lessons and insights

Lessons follow the same lineage pattern as references: linked to a brief, passed to the provider as quoted data, snapshotted on every generated version (`data.lessons`), and traced back with `json_each`. A lesson can favour one framing or one title pattern. The offline provider uses that to cite the lesson on the matching option, and the OpenAI prompt says lessons guide framing but never override the transcript.

`shared/insights.js` summarises finished tests. For framings it counts wins against the expected wins under chance (1/k per k-way test the framing was in). For title patterns it uses only tests where the options differed on that pattern, the only tests that say anything about it. Below five decisive tests, the page calls the numbers anecdotes.

## Published performance

`shared/studioCsv.js` parses RFC 4180 CSV (quoted fields, doubled quotes, embedded newlines, CRLF, BOM) and maps Studio's Content table by column name, so exports with added, removed or reordered metrics still work. The Total row is set apart, and unreadable rows are skipped and reported. Rows are matched to projects by `published_video_id`. Snapshots are upserted on (project, day, period), so importing the same file twice doesn't double-count.

## Early performance

Public data has no history, so `server/early.js` makes some. A linked video's view count is read when its Results
page opens and every hour in the background (`EARLY_SAMPLE_MINUTES`), for 72 hours after publishing, at 1 unit a
read. Reads go to `view_samples` (owner, video, time, views, source) under `tracked_videos`.

`shared/early.js` compares like with like: views at the same age.
- **Reading a curve.** Views at an age are interpolated between two samples, with publishing as zero. Nothing is
  projected past the last sample or read across a gap of more than 30 hours.
- **Your usual.** The median of the same channel's earlier followed uploads at that age, from three or more.
- **Verdict.** Ahead at 1.25× or more, behind at 0.8× or less, otherwise about usual. Below three earlier uploads
  it says so instead; a video linked after its first days reads as such.
- **Sources.** Public reads are kept 30 days (YouTube's limit for public statistics), so without the Analytics
  connection "your usual" covers the last month. The demo channel serves a fictional first week for each upload.

## YouTube Analytics connection

`server/analyticsConnection.js` with `server/providers/google.js`, built as [ANALYTICS_OAUTH.md](ANALYTICS_OAUTH.md) describes:
- **Sign-in.** Authorization code with PKCE (S256). The state is random, stored hashed with the account that
  started it, single-use and valid for ten minutes. Both read-only scopes must be granted, and a partial grant
  is handed back.
- **Tokens.** Only the refresh token is kept, sealed with AES-256-GCM (`server/lib/secretBox.js`) under
  `GOOGLE_TOKEN_KEY`. Access tokens live for one sync. Neither is logged or sent to the browser.
- **Sync** (daily, or on demand). It reads the channel and its 12 latest uploads, then checks which still exist
  and drops data for any that don't. Uploads past their first three days get their first week from
  `reports.query` (`dimensions=day`, `filters=video==ID`) as running totals at each Pacific midnight. Linked
  projects get a "Since publish (YouTube Analytics)" snapshot.
- **Ending it.** `invalid_grant` on refresh means access was removed at Google: everything from the connection
  is deleted and the card says so. Disconnecting revokes the token and deletes the same. CSV and typed-in
  snapshots are never touched.

## Promise checker

`shared/claims.js` indexes the transcript once (tokens and stems per passage, plus a copy with prices stripped so "$39 mic" is not read as 39 mics), then runs ordered rules over the copy:

Numbers are read the way people say them: "two hundred", "twenty-five hundred", "100,000", "9.5", "$5k" and "10%"
are each one number, and curly apostrophes count as straight ones.

1. **Prices** are compared with the amounts in the transcript. "Under" is a ceiling and "over", "more than" or a
   trailing "+" a floor. A price the copy rules out ("You Don't Need a $2,000 Camera") isn't a claim. A mismatch is
   an error, with a rewrite to a price the video supports.
2. **Durations** ("in 2 hours", "10-Minute", "10 Minute", "under 10 minutes", "in an hour", "2-3 hours", "10 minutes
   a day") must be said in the transcript. A shorter time than the transcript states for the same subject ("the
   whole oil change took me about 45 minutes") is an error, with a rewrite in the copy's own form. A ceiling or range
   is met by a shorter stated time. Rates must match as rates.
3. **How long something keeps** ("Lasts 2 Weeks") is an error when the video says it keeps for less.
4. **Quantities** ("10 microphones") are matched against counts and ordinals near the same noun ("three
   microphones", "the third mic", "four sets of stretch and folds"). Numbers on units ("5 MIN", "250°C") are checked
   as measurements, a singular "one" is not a count, and a version after a name ("Python 3", "Blender 4") is not a
   count either. An overstated number is an error, with a rewrite that swaps exactly that word.
5. **First-person claims** ("I tested", "We tested", "I've tested") need a first-person statement with the matching
   verb, not just the verb ("built into VS Code" doesn't count). When the video refuses it ("I couldn't test the
   Shure", "I've never used one of those"), it is an error.
6. **Absolute words** ("guaranteed", "perfect", "every") are warnings, or notes with evidence if the creator says
   them too. They are errors when the video contradicts them: a negated use ("not perfect") or a refusal ("I'm not
   going to promise you'll lose weight"). "Every" must quantify over the same thing.
7. **Set-aside topics.** A title word the video explicitly sets aside ("I won't cover flash") is an error.
8. **Coverage** measures how many of the title's subject words appear in the video: a warning when most are
   missing, a note otherwise. Packaging and evaluative words ("guide", "winner") are left out.

Errors block export until they are fixed or acknowledged; warnings and notes never do.

Evidence is ranked by IDF-weighted term overlap.

## Evaluation

`eval/` holds labelled sets (one JSON file per transcript, tagged `dev` or `heldout`), a scoring library and a CLI. The checker is scored per rule family. Only warnings and errors count as detections. The export-blocking decision is scored separately, because that is the one with consequences. Generation is scored by running a provider over every set and putting each option through the same checker. `eval/baseline.json` stores the gated numbers and a fingerprint of the labelled sets. CI fails on any regression, and on any label change that wasn't accepted with `--update-baseline`, so the numbers in the README can't silently drift. A unit test runs the same gate, so `npm test` catches regressions before CI does. Held-out cases carry a second, blind label in `eval/second-labels.json`. `eval/agreement.js` reports Cohen's kappa per rule, and a case the two labels disagree on is marked `disputed` and skipped by the loader.

## Visual distinctness

`shared/visual.js` turns RGBA pixels into a signature, `v1:<16 hex>:<96 hex>`:
- **The first part** is a dHash of luminance on a 9×8 grid, with a 2-level margin so flat areas don't flip bits on noise.
- **The second** is the mean colour of each cell on a 4×4 grid.

Both come from area-averaging, so a 160×90 copy and the 1280×720 export give the same answer to within rounding. `looksAlike` needs both distances under thresholds that were chosen on the dev split of `eval/visual.js`.

**In the browser**, the Package view signs a small copy of each option canvas, made on a `willReadFrequently` context, and passes the signatures to `reviewPackage`, which adds a `thumbnail-looks-alike` warning.

**At export**, the server decodes the PNG itself (`server/lib/png.js`: 8-bit, every row filter, palettes, no interlace) rather than trusting the client's signature. It stores the signature per option in the manifest. It also compares each signature with the account's 100 most recent exports from other projects, and records up to three `lookalikes`.

## Export pipeline

1. The browser renders each layer document at 1280×720 using the same renderer as the editor. It falls back to JPEG if the PNG would exceed 2 MB.
2. The server decodes each image and reads format and size from the header bytes, rejecting anything that isn't 1280×720 or is over 2 MB.
3. It refuses versions that are no longer current (409), re-runs the review, and requires `acknowledgeFlags` if errors remain (422).
4. It writes the images, `titles.txt` and `manifest.json` (versions, SHA-256, check counts, acknowledged flags), and serves a ZIP built by a small dependency-free writer.

## Uploads and the brand kit

- Uploads arrive as raw bytes (`Content-Type: image/*`). The server ignores the filename and Content-Type and identifies the format from magic bytes (PNG IHDR, JPEG SOF, WebP VP8/VP8L/VP8X). It rejects anything else (so an SVG with script can't get in), enforces 64–8000 px, and caps each project at 40 images.
- A layer document may only reference images uploaded to its own project, or the background the generator already gave that option. This is checked on every save. Deleting an image that a thumbnail or the brand kit uses returns 409.
- `applyBrand()` (shared) restyles colours, text style and the face layer. It never touches wording or positions, so it is safe to apply to options a creator has already edited. Each application is a new version.
- With a brand palette, each option gets a different arrangement of the same three colours. The brand stays recognisable while the options stay visually distinct, which an A/B test needs.

## Metrics

`GET /api/metrics` derives reliability numbers from the jobs table: job and per-option p50/p95 latency, option failure rate and retry rate. Per-option timings are recorded by the runner in each job's results.

## Testing layers

| Layer | Tool | What it proves |
|---|---|---|
| Unit | `node:test` | Checker rules, parsers, layer validation, metrics maths |
| API | `node:test` + real HTTP on a random port | Flows, failure injection, concurrency, limits, restart recovery |
| Browser | `scripts/e2e.mjs` over raw CDP | The UI works end to end with no console errors, including file uploads, canvas drag, a test result and its lesson applied to the next brief, a CSV import, and a reference followed from the board to generated options and back |
| Eval | `eval/run.js` on labelled sets | The checker's precision and recall per rule, and the groundedness of generated options, are no worse than the baseline |
| Container | CI `docker` job | The image builds, starts as non-root, and passes its health check |
| Isolation | `test/auth.test.js` | Every API route, called as a second account with the first account's ids, answers 404 and leaks no text |
| Accessibility | `scripts/e2e.mjs` | Every photographed screen: accessible names, alt text, headings, AA contrast, visible keyboard focus |
| Operations | `test/backup.test.js`, `npm run bench` | A backup taken while the server runs restores to an identical app; latency percentiles under load |

## Security posture

- Content-Security-Policy with no inline scripts or styles. The UI builds DOM nodes instead of HTML strings, and user text is only ever inserted as text.
- Request size limits (1 MB, or 12 MB for exports), a transcript length limit, UUID-validated ids, and file downloads restricted to names listed in the manifest.
- Generation is rate-limited per hour. YouTube lookups are capped by a daily unit budget. CSV imports are capped at 2 MB and parsed as text, never evaluated.
- The CSP allows images from `i.ytimg.com` only, for reference thumbnails. The YouTube key never leaves the server.
- Google refresh tokens are sealed with AES-256-GCM under a key from the environment; the database alone holds nothing usable. Sign-in uses PKCE and a single-use state bound to the account.
- Logs carry metadata only, never transcripts, images, keys, passwords or session ids.

**Both modes:**
- **Cross-site requests.** Every write needs an `X-CreateNova: 1` header. A page on another site can't add a custom header without a CORS preflight, which the server never approves. Reads need it too (or the browser's `Sec-Fetch-Site: same-origin`), because some GETs spend the YouTube budget and a link or image on another site can send a GET. The only exceptions are what the browser opens by itself: `/api/health`, export downloads and Google's redirect back.

**Local mode (default):**
- **The local user.** Every request acts as the built-in local user.
- **DNS rebinding.** The API refuses any `Host` other than localhost or `ALLOWED_HOSTS`, so a page whose domain resolves to 127.0.0.1 can't read data.

**Accounts mode (`AUTH=on`):**
- **Startup.** The server won't start with invite sign-up and a short invite code.
- **Passwords.** scrypt, N=2^15, with a salt per password. The invite code is compared as equal-length digests.
- **Sign-in.** Wrong password and unknown email get the same message and a comparable delay. Attempts are rate-limited per IP, and per /64 for IPv6, since one connection usually holds a whole /64.
- **Sessions.** The cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` with HSTS in production. Sessions rotate on sign-in and end on the server at sign-out. A password change ends every other session.
- **Ownership.** Every route loads ids through `server/access.js`, so another account's row is indistinguishable from a missing one. Children are checked through their project, and cross-links (my project + your reference) are refused.
- **Files.** Uploaded and generated images are served only to their owner, with `Cache-Control: private`.
- **Deleting an account.** It needs the password again, disconnects YouTube Analytics (revoking at Google), and removes the account's rows and files.
- **Privacy policy.** `server/privacy.js` renders `/privacy` from the configuration, so a demo copy never claims to call YouTube and a copy without OpenAI never mentions it. Sign-up requires `agree: true`; `requirePolicy` answers `403 policy_required` to any account whose `policy_version` isn't the current `POLICY_VERSION`, except the `/auth` routes, and the client shows an agreement screen.
