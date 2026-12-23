# Roadmap

CreateNova is built for **solo educational and tutorial creators who publish long-form videos**. They need to package a real video for the right viewer without overstating what the video delivers. Every phase must leave behind something that works end to end.

The product bet: **creators will prefer packaging they can trust**. That means titles linked to evidence in their own footage, options that differ in framing and not just wording, and a record of what each test taught them.

## Phase 0: Audit (done)

What the original repository actually did, checked by running it:

- The frontend generated images client-side via Pollinations and never called the backend.
- The Express backend called OpenAI, but its `package.json` lacked three of the packages it imports. It only started because the root `node_modules` happened to contain them.
- The README described features (rate limiting, REST architecture) that only existed in this unused backend.

Decision: keep the useful parts (the title scorer, keyword ideas and the Pollinations integration), consolidate into a single Node app, and build the core flow on top.

## Phase 1: Projects and packages (done)

- Saved projects with a brief and transcript (plain, timestamped, SRT or VTT), with autosave.
- Three options per video with fixed, distinct framings: Outcome, Problem and Proof.
- Promise checks with evidence links and one-click rewrites.
- A canvas thumbnail editor with layers, drag and resize, undo/redo and version history.
- Generation jobs with progress, bounded retries, cancellation, partial results and recovery after a restart.
- A validated export (1280×720, under 2 MB, with a manifest and ZIP), gated on unresolved promises.
- An offline demo mode with deterministic fixtures, and 28 automated tests plus a browser walkthrough.

**Exit gate (met):** a seeded project goes from transcript to a saved export without a live key.

## Phase 2: Studio, platform and evaluation

Phase 2 was widened from "design studio" to three parts. A creator tool is only credible if it is pleasant to use (2A), reliable on every change (2B), and measured (2C).

### 2A. Design studio (done)

- An image library per project. Uploads are identified from their bytes (PNG, JPEG, WebP), limited to 8 MB, 64–8000 px and 40 per project, and served immutably.
- A brand kit: three brand colours (rearranged per option so options stay distinct), text and outline colours, three text styles, and a face photo. Applied automatically to new generations and to existing options in one click, without touching wording or layout.
- Image layers with proportional resize and opacity, layer ordering, photo backgrounds that can revert to the generated one, and a layer list.
- Server-side ownership checks: a thumbnail can only reference this project's images, and an image in use can't be deleted.

### 2B. Platform (done)

- GitHub Actions: tests on Node 22 and 24, a browser end-to-end run in headless Chrome over CDP (screenshots kept as an artifact), and a Docker build with a health-checked container.
- A Dockerfile (non-root, data in a volume, health check), `.gitattributes` for consistent line endings.
- `GET /api/metrics`: p50/p95 job and per-option latency, failure rate and retry rate.

**Exit gate (met):** a creator uploads their face, applies the brand, edits an option with an image layer and a photo background, reloads, and exports. This is verified end to end in CI.

### 2C. Evaluation (next, about 1–2 weeks)

- A labelled set of title/transcript pairs: supported, overstated, unsupported and borderline, across several niches.
- `npm run eval`: precision and recall per rule, a confusion table, and every miss listed. Run in CI so a checker change can't silently get worse.
- A groundedness eval for generation: the share of generated titles with zero unsupported promises, per provider.

**Exit gate:** a published accuracy figure for the checker, including what it misses.

### Deferred from the original Phase 2

- Pixel-based readability (contrast measured under the text in the rendered image).
- A side-by-side desktop preview (the phone preview exists).
- Background removal for face photos. Upload a transparent PNG for now.

## Phase 3: Research and planning (about 2 weeks)

- A research board: save reference videos with their URL, date and a one-line "what to learn". Observations are kept separate from AI suggestions.
- Keyword clusters from the existing suggestion tool, labelled as phrasing ideas, never as search volume.
- A content calendar and briefs built from saved references.
- A pilot of the YouTube Data API for public video metadata. Use documented fields only, record where data came from and when, handle quota, and provide a fixture mode. No scraping.

**Exit gate:** a saved reference feeds a brief and the package it influenced.

## Phase 4: Results and learning (about 2 weeks)

- Record A/B test outcomes from Studio against the exact exported versions, including "no clear winner".
- A lessons log: dated observations that can be attached to the next brief and cited by suggestions.
- Read-only analytics through OAuth, only after confirming scopes, retention and how disconnecting works. Manual entry comes first.

**Exit gate:** results, including inconclusive ones, map to exact exported variants.

## Phase 5: Validate and ship (about 4 weeks)

- **Checker accuracy:** build a held-out set of about 150 labelled title/transcript pairs. Report how often unsupported promises are caught and how often valid claims are wrongly flagged. Publish the misses.
- **Creator pilot:** 5–10 creators, comparing the old tools with the new workflow in alternating order. Measure time to first usable export, completion rate, rework, and preference. Report what did not improve.
- **Reliability:** p50/p95 generation time, job failure rate, accessibility pass (keyboard, contrast, screen reader), performance.
- **Release:** accounts and access control before any multi-user deployment, a live demo, a 3-minute walkthrough, and a case study that includes a recorded failure.

## Later, if evidence supports it

Watchlists, scheduled research digests, deeper channel analytics, visual similarity for creator-owned assets, and bulk workflows. Billing and ads only after the product is validated.

## Research question (optional)

Under the same generation budget, does checking title promises against transcripts reduce unsupported claims **without** making creators less likely to choose the package? Compare plain generation with evidence-linked generation on the same briefs, with reviewers scoring blind.
