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

### 2C. Evaluation (done)

- 90 hand-labelled title and thumbnail cases over six transcripts in six niches, written against a [labelling guide](../eval/README.md) before the checker was run. Four transcripts are for development and two are held out.
- `npm run eval`: a confusion table and precision, recall and F1 per rule, the export-blocking decision, rewrite accuracy, and every miss with what the checker said. CI fails if any gated number drops below `eval/baseline.json`; changing the labels requires an explicit baseline update.
- A groundedness eval for generation: validity, blocking-free and warning-free rates, title coverage, evidence agreement and angle distinctness, per provider (`--provider openai` for the model).
- Eval-driven fixes: eight checker rules from dev misses, and five generator template bugs the groundedness eval exposed.

**Exit gate (met):** the published accuracy figures are dev 94% F1 and held out 81% F1. Export-blocking recall on held-out cases is 63% at 100% precision. Off-topic recall is 29% and is the known gap. Full numbers and misses are in [eval/README.md](../eval/README.md).

**Follow-ups:** a semantic off-topic judge (embeddings or a model) scored on the same sets; verb synonyms for experience claims ("tested" and "tried"); more held-out transcripts, ideally real ones from pilot creators.

### Deferred from the original Phase 2

- Pixel-based readability (contrast measured under the text in the rendered image).
- A side-by-side desktop preview (the phone preview exists).
- Background removal for face photos. Upload a transparent PNG for now.

## Phase 3: Research and planning (done)

### 3A. Research board and YouTube data (done)

- Save reference videos by link (watch, youtu.be, Shorts, embed or a bare id) or by hand, or browse a channel's latest uploads by @handle. Each card keeps three things visibly apart: what YouTube or the creator says (title, channel, date, views "as of"), the creator's own note and tags, and the title patterns the app detected.
- A patterns summary across the board (questions, numbers, comparisons, first person, how-to, price, timeframe…), described as how titles are built, never as why a video did well.
- The YouTube Data API v3 behind a provider interface, with documented fields only (`videos.list`, `channels.list`, `playlistItems.list`). A daily unit budget counted in YouTube's Pacific-time day, a response cache (6 h for videos, 1 h for channels), and source and fetch time stored on every reference. A fixture mode with three fictional channels needs no key. No scraping.

### 3B. Briefs and lineage (done)

- Link up to 8 references to a brief, each with a note on what to borrow, or start a brief straight from a reference.
- Generation receives the references as quoted data: the OpenAI prompt says they inform structure only and must not be copied. The offline provider borrows the dominant pattern (for example a question) and says so in the rationale.
- Each generated version stores a snapshot of the references it used. A reference lists the briefs it feeds, the options generated with it and the exports they reached. The export manifest records references per option.
- An originality guard flags any option whose title is too close to a linked reference: a word overlap of 75% or more, or a shared run of five words.

### 3C. Planning (done)

- A planned publish date on the brief, a month calendar coloured by stage, a "coming up" list for the next 14 days, and quick scheduling for undated projects.
- Keyword suggestions grouped by intent (compare, buy, learn, fix, question) and by shared modifiers, labelled as phrasing ideas, never as search volume.

**Exit gate (met):** a saved reference feeds a brief and the package it influenced. Covered by an API test and by browser e2e steps 13–17: add a reference, start a brief from it, generate, see *Shaped by* on the options, then see those options listed on the reference.

**Follow-ups:** per-video notes on thumbnails (the API gives the image, not what works in it); a watchlist that refreshes saved channels on a schedule; calendar export (iCal).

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
