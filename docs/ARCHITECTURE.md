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

`projects.brand` holds the brand kit as JSON (colours, text style, face asset).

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
- `pollinations` images are fetched server-side and stored under `data/assets`. Exports never depend on a third-party URL staying alive or sending CORS headers. If the image service fails, the option keeps its copy and gets a drawn background plus a note.

## Promise checker

`shared/claims.js` indexes the transcript once (tokens and stems per passage, plus a copy with prices stripped so "$39 mic" is not read as 39 mics), then runs ordered rules over the copy:

1. Prices are compared with the amounts in the transcript, treating "under" as a ceiling.
2. Durations ("in 2 hours", "5-minute", "10 minutes a day") must be said in the transcript. A shorter time than the transcript states for the same subject ("it takes about two days") is an error. Rates must match as rates.
3. Quantities ("10 microphones") are matched against counts and ordinals near the same noun ("three microphones", "the third mic", "four sets of stretch and folds"). Numbers on units ("5 MIN", "250°C") are checked as measurements, and a singular "one" is not a count. An overstated number gets a rewrite that swaps exactly that word.
4. First-person claims ("I tested") need a first-person statement with the matching verb, not just the verb ("built into VS Code" doesn't count).
5. Absolute words are warnings, or notes with evidence if the creator says them too. A negated use ("not perfect") contradicts the claim, and "every" must quantify over the same thing.
6. Coverage measures how many of the title's subject words appear in the video. Packaging and evaluative words ("guide", "winner") are left out.

Evidence is ranked by IDF-weighted term overlap.

## Evaluation

`eval/` holds labelled sets (one JSON file per transcript, tagged `dev` or `heldout`), a scoring library and a CLI. The checker is scored per rule family. Only warnings and errors count as detections. The export-blocking decision is scored separately, because that is the one with consequences. Generation is scored by running a provider over every set and putting each option through the same checker. `eval/baseline.json` stores the gated numbers and a fingerprint of the labelled sets. CI fails on any regression, and on any label change that wasn't accepted with `--update-baseline`, so the numbers in the README can't silently drift. A unit test runs the same gate, so `npm test` catches regressions before CI does.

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
| Browser | `scripts/e2e.mjs` over raw CDP | The UI works end to end with no console errors, including file uploads and canvas drag |
| Eval | `eval/run.js` on labelled sets | The checker's precision and recall per rule, and the groundedness of generated options, are no worse than the baseline |
| Container | CI `docker` job | The image builds, starts as non-root, and passes its health check |

## Security posture (single-user, local)

- Content-Security-Policy with no inline scripts or styles. The UI builds DOM nodes instead of HTML strings, and user text is only ever inserted as text.
- Request size limits (1 MB, or 12 MB for exports), a transcript length limit, UUID-validated ids, and file downloads restricted to names listed in the manifest.
- Generation is rate-limited per hour.
- Logs carry metadata only, never transcripts, images or keys.
- **Not yet:** authentication or access control. Required before any shared deployment (Phase 5).
