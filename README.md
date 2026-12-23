# CreateNova

[![CI](https://github.com/doramanu/CreateNova/actions/workflows/ci.yml/badge.svg)](https://github.com/doramanu/CreateNova/actions/workflows/ci.yml)

**A packaging studio for educational YouTube creators.** Paste a transcript, get three differently framed title and thumbnail options, see which promises the video actually backs up, fix the ones it doesn't, and export files ready for YouTube Studio. Then record how Studio's test went, and carry the lesson into the next video.

> If a title says *"I Tested 10 Budget Microphones"* and the video covers three, CreateNova flags it, shows the lines at 0:00 and 0:51 that say three, and offers *"I Tested 3 Budget Microphones"* as a one-click fix.

Runs fully offline in demo mode: no API key, no network, deterministic output.

![Three framings of one video. Option 3 promises ten microphones; the panel shows the four transcript lines that say three, with a one-click fix.](docs/images/flagged.png)

Two themes share one layout: **aurora** (dark, the default) and **dreamscape** (light), switched from the sidebar.

| Aurora (dark) | Dreamscape (light) |
| --- | --- |
| ![Home in the dark theme: a drop zone for a transcript, recent projects and shortcuts over a night sky with aurora and mountains.](docs/images/home-dark.png) | ![Home in the light theme: the same page over a lavender sky with clouds and a glass ring.](docs/images/home-light.png) |
| ![Results: the Studio verdict, watch-time share per option, the three exported thumbnails with the winner marked, and the published video beside them.](docs/images/results.png) | ![Projects: every project in a table with its stage, last update and an actions menu, plus search and a stage filter.](docs/images/projects-light.png) |
| ![Research board: reference videos with what to borrow from each, lessons to reuse and title patterns across the references.](docs/images/research.png) | ![Brief: working title, topic, target viewer, the promise and publish date, with the transcript below and linked references and lessons on the right.](docs/images/brief-light.png) |
| ![Niche radar: watched channels, videos far above their channel's median, and questions viewers keep asking.](docs/images/radar.png) | ![Calendar: a month grid with each project on its publish date, and the next two weeks listed beside it.](docs/images/calendar-light.png) |

All screenshots use the built-in demo data: fictional channels and videos, illustrated thumbnails, and a cartoon presenter as the demo face. They come from the browser end-to-end test, which takes them on every CI run after walking through a full project, and checks each screen for accessibility in both themes.

---

## Quick start

Requires Node.js 22.13 or newer (it uses the built-in `node:sqlite`).

```bash
npm install
npm start            # http://127.0.0.1:3000
```

A sample project is created on first start. Open it from the sidebar to see a flagged option straight away.

```bash
npm test             # 113 tests: checker, API flow, accounts, uploads, exports, research, results, statistics, eval maths
npm run check        # tests + parse and import check of every browser module
npm run e2e          # drives the whole app in headless Chrome/Edge over CDP; screenshots in e2e-artifacts/
npm run eval         # checker accuracy on 326 labelled cases + groundedness of generated options
npm run eval:agreement  # how often two labellers agree on the held-out cases
npm run dev          # restart on file changes
```

Or with Docker (data persists in the volume):

```bash
docker build -t createnova .
docker run -p 3000:3000 -v createnova-data:/data createnova
```

Configuration is optional and lives in `.env` (see [.env.example](.env.example)). Set `OPENAI_API_KEY` for live text generation, `IMAGE_PROVIDER=pollinations` for generated background images, and `YOUTUBE_API_KEY` to look up real public videos on the research board (otherwise it uses three fictional demo channels).

## The demo path (about 6 minutes)

1. **Open "Budget mic audio upgrade"** in the sidebar. Option 3 is marked *2 unsupported promises*.
2. **Select option 3.** The inspector explains that "10 Budget Microphones" promises 10 while the video covers 3. Click a timestamp to see the exact transcript passage.
3. **Click "Apply"** on both flags. The title and the thumbnail text are corrected, the checks turn green, and the change autosaves as a new version.
4. **Drag the thumbnail text** in the editor, then press Ctrl+Z. Open **History** to see every version.
5. **Click "New take"** on option 1. Only that option regenerates and the others keep your edits.
6. **Go to Export.** Check the phone-size previews, then export. You get a ZIP with 1280×720 images, `titles.txt`, and a `manifest.json` linking each file to the exact version exported.
7. **Open the Brand tab.** Upload your photo, pick brand colours and a text style. The preview shows all three framings at once. Click **Apply to existing options**: colours, font and your face are applied, and the wording is left alone.
8. **Back in Package**, use **Add image**, **Background** and the layer list to build the thumbnail from your own assets.
9. **Open the Results tab.** Click **Record a test** on the export, enter each option's watch time share from Studio, pick the result (including *Performed the same*), and optionally impressions and clicks. CreateNova adds its own click-through read and says when it disagrees with Studio. Click **Save as a lesson**.
10. **Link the published video** at the bottom of Results (try `https://youtu.be/cnDemoOwn01`), then on **Insights** import [`fixtures/studio-table-data.csv`](fixtures/studio-table-data.csv), a fictional Studio export.
11. **Open the Research board** and add `https://youtu.be/cnDemoAud03`, or browse `@demo.crumbandcrust` and save a video. Write what you'd borrow in the note. The board shows the title patterns it detects across your references.
12. **Click "Start a brief"** on a reference, add your lesson under **Lessons**, paste a transcript and pick a publish date. Generate: the rationale says how the reference and the lesson shaped each option, and the inspector lists both. Paste the reference's own title into an option and it is flagged as too close.
13. **Back on the board**, select the reference: it lists the brief, the options generated with it, and any export they reached. **Calendar** shows the project on its date, and **Insights** shows the test against chance and where the lesson was used.
14. **Start a new project** and paste any transcript (plain text, `[mm:ss]` lines, `.srt` or `.vtt`).

To rehearse failure handling, start with `FIXTURE_FAIL_SLOTS=1 npm start`. Option 2 then fails while options 1 and 3 are kept, and the UI offers a retry for option 2 only.

## What it does

| Stage | What you get |
|---|---|
| **Brief** | Working title, topic, target viewer and the promise the video makes. The transcript is parsed into addressable passages. Autosaves. |
| **Brand** | Brand colours, text colour and outline, three text styles, and your face photo. Applied automatically to new options, or to existing ones in one click. Uploads are identified from their bytes (PNG, JPEG, WebP; up to 8 MB). |
| **Package** | Three options with deliberately different framings (*Outcome*, *Problem*, *Proof*), each with a title and an editable thumbnail: text and image layers, ordering, photo backgrounds, undo/redo and full version history. |
| **Check** | Each title and thumbnail is checked against the transcript as you type. The inspector shows every flag with its evidence and a one-click fix where one is possible (a count, time or price the video states, or dropping a strong word), offered only when the fixed copy passes. Mark any flag **Fair** or **Not a problem** (with a reason if you like); after three, a "check this" rule can be quieted for you. It also warns when two options' thumbnails look like the same picture, since a test between them would teach you nothing. |
| **Export** | Phone-feed preview. Images are validated server-side: 1280×720, PNG or JPEG, under 2 MB. Unsupported promises have to be acknowledged before export, and the manifest records that they were, along with the references each option was generated from. The server also signs each thumbnail and notes any that look like one you exported for another video. |
| **Research** | A board of reference videos with your note on what to borrow, tags, and the title patterns detected across them (questions, numbers, comparisons…). Public metadata comes from the YouTube Data API, with the source and fetch time shown, a daily quota budget and a cache; or enter a video by hand. Link references to a brief and they steer structure, never wording or facts. |
| **Results** | Record YouTube Studio's title and thumbnail test against the export it used, so each option is pinned to the exact version tested. Studio's verdict is kept as given (winner, preferred, performed the same, stopped early). Optional impressions and clicks add a 95% range per option and the chance each is best, with a note when that disagrees with Studio. Link the published video and import Studio's analytics CSV for dated snapshots. |
| **Learn** | A dated lessons log in your words, drafted from a test or written freely. Link lessons to a brief and generation leans on them, and the options cite them. Insights totals wins by framing and title pattern next to what chance would give, and calls fewer than five decisive tests anecdotes. |
| **Radar** | Watch up to 20 channels in your niche. See their new uploads, the videos beating their own channel's median (so a small channel's hit shows up), and the questions viewers keep asking under any video or your own, grouped. Save any of it as an idea, and an idea starts a brief. Commenters are never named or stored. |
| **Upload** | Chapters drafted where the transcript changes subject and checked against YouTube's rules, a description from your own opening with chapters and hashtags added, tags, how soon the video gets to what the title promises, a Studio checklist, and copy buttons. Saved with the project. |
| **Plan** | A month calendar of planned publish dates with what's coming up in the next two weeks, and keyword phrasing ideas grouped by intent (compare, buy, learn, fix, question). They are phrasings, not search volumes. |

### What the promise checker looks for

| Check | Example | Severity |
|---|---|---|
| Overstated quantity | "10 mics" when the video counts 3 (from "three microphones", "the third mic") | Unsupported, with a rewrite |
| Quantity of something never mentioned | "5 webcams" in a microphone video | Unsupported |
| Price outside what the video says | "Under $20" when the mics cost $25–$45 | Unsupported, with a fix |
| Duration the video contradicts | "in 2 hours" when the video says "it takes about two days" | Unsupported, with a fix |
| Unverifiable duration, rate or first-person claim | "in 30 seconds", "10 minutes a day", "I built…" when nothing in the video says so | Check this |
| Absolute claims | "best", "ultimate", "never"; "Perfect" when the video says "it's not perfect"; "every analyst" when the video says "every day" | Check this |
| Too close to a reference | A title that shares most of its words, or a run of five, with a video on your research board | Check this |
| Packaging | Near-duplicate options, text too small at phone size, low contrast, thumbnail repeating the title, truncation | Check this / note |

The checker is rule-based on purpose. It runs identically in the browser (live feedback) and on the server (the export gate), every flag can be traced to a rule and a passage, and it is cheap to test. Generation can be swapped between providers, but the checks stay the same.

### How accurate it is

Measured by [`npm run eval`](eval/README.md) on 326 labelled cases over 22 transcripts. The 89 held-out cases come
from six transcripts that an agent wrote without seeing the checker. A second agent labelled the same copy blind and
agreed on 89 of 90; the disputed case isn't scored. The labels were committed, with the previous checker's score on
them, before the current checker ever ran on them:

| | Dev (237 cases) | Held out (89 cases) |
|---|--:|--:|
| All rules: precision / recall / F1 | 95% / 86% / 90% | 77% / 77% / 77% |
| Blocks export when it should: precision / recall | 97% / 82% | 85% / 61% |

The held-out column is the honest estimate, measured once. On copy written by someone else, the checker:
- catches about three in four problems;
- blocks about three in five of the exports it should;
- is right about six times in seven when it blocks.

The last round of fixes raised held-out F1 from 70% to 77% and blocking recall from 42% to 61%. Those fixes came
from misses on copy someone else wrote, and they carried over to new copy. The round before, the fixes came from the
author's own copy and barely moved the held-out number.

Remaining weak spots: units the checker doesn't know ("80 WPM"), and a new subject inside an otherwise covered
title ("Paint a Room and the Ceiling"). Both labellers are instances of the same model, so their agreement isn't
independent human judgement. [eval/README.md](eval/README.md) lists every miss by cause.

## Architecture

```mermaid
flowchart LR
  subgraph Browser
    UI[Workspace UI<br/>vanilla ES modules] --> Canvas[Canvas renderer + editor]
    UI --> SharedB[shared/: transcript parser,<br/>promise checker, review]
  end
  subgraph Server[Node + Express]
    API[REST API] --> Store[(SQLite<br/>node:sqlite)]
    API --> Jobs[Job runner<br/>retries · cancel · partial results]
    Jobs --> Text[Text provider<br/>fixture | OpenAI]
    Jobs --> Img[Image provider<br/>fixture | Pollinations]
    API --> YT[YouTube service<br/>quota · cache · provenance] --> YTP[Video metadata<br/>fixture | Data API]
    API --> SharedS[shared/: same checker<br/>re-run at export]
    API --> Files[data/exports<br/>PNG/JPEG · manifest · zip]
  end
  UI -- JSON --> API
```

```
server/          Express app, SQLite store, job runner, providers, export pipeline, YouTube service
shared/          Code that runs in both browser and server: transcript parsing, promise checks, layer model,
                 title patterns, calendar and keyword grouping
web/             The workspace UI (no build step) and the canvas thumbnail editor
fixtures/        Sample transcript, seeded options, fictional YouTube channels and a fictional Studio CSV export
test/            node:test suites, including real HTTP round trips
eval/            Labelled sets, scoring, baseline and results for the checker and generation
scripts/         Browser end-to-end run and client module check
docs/            Roadmap and design notes
```

Key decisions are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). In short:

- **Every edit is an immutable version.** Exports point at exact versions. Saves use optimistic concurrency, so a stale tab gets a 409 instead of silently overwriting newer work.
- **Generation is per option.** Each option is generated, validated against a schema and saved on its own. One failure never discards the others, retrying an option touches nothing else, and a repeat click joins the running job instead of paying twice.
- **The thumbnail is a layer document, not a picture.** It stays editable, and the browser renders it with the same code for previews and the export.
- **Nothing from a client or a model is trusted.** Model output is schema-validated, layer documents are validated, export images are checked from their bytes, and the checks are re-run on the server.
- **Privacy by default.** Logs carry metadata only, never transcripts or images. API keys stay server-side.
- **Lineage you can follow.** Each generated version stores a snapshot of the references it was generated from, so a reference shows the briefs, options and exports it fed, even after the brief is edited or the link is removed.
- **Third-party data is labelled.** Every reference says whether it came from the YouTube API, demo data or the creator, and when. View counts are shown "as of" that time. Reference titles reach the model as quoted data, with instructions not to copy them.
- **Results are mapped, not matched.** A test copies the option, version, file and checksum from the export manifest, so later edits never move a result off what was tested. Inconclusive results are stored as results.
- **Honest numbers.** Every insight is shown with its sample size and the count chance would give. The CTR read uses a seeded Monte Carlo, so the same inputs always give the same answer in the browser and on the server.
- **Measured, not guessed.** `GET /api/metrics` reports p50/p95 generation latency, failure rate and retry rate from real jobs, and `npm run eval` reports checker accuracy against labelled cases, with a held-out split.

## Quality gates

Every push and pull request runs [CI](.github/workflows/ci.yml):

1. **Tests** on Node 22 and 24: unit tests for the checker and parsers, plus API tests over real HTTP (failure injection, concurrency, upload validation, export validation, restart recovery).
2. **Browser end-to-end**: [`scripts/e2e.mjs`](scripts/e2e.mjs) starts the app and headless Chrome, then walks the full flow, including uploads through the file picker, canvas drag and undo, brand kit, export, ZIP validation, a test result recorded against the export, a lesson saved from it and applied to the next brief, a Studio CSV imported, and a reference followed from the research board through a brief and generation back to the board, then onto the calendar. It fails on any console error and uploads screenshots as an artifact. It speaks the DevTools Protocol directly, with no Puppeteer or Playwright.
3. **Eval**: scores the checker and the offline generator against the labelled sets and fails if any per-rule precision or recall, or any groundedness rate, drops below [`eval/baseline.json`](eval/baseline.json). The report is shown in the job summary.
4. **Docker**: builds the image, runs it, and checks `/api/health`.

The browser end-to-end step also signs up, signs out and signs back in on a second server with accounts on, and audits every screen it photographs for accessibility (names, alt text, headings, WCAG AA contrast, visible keyboard focus). A test sweeps all 56 API routes as a second account to check that no route reaches another account's data.

## Status

**Done:** Phases 1–11 of the [roadmap](docs/ROADMAP.md):
- **Phase 1:** the core flow.
- **Phase 2:** the design studio, CI, Docker, metrics and the eval.
- **Phase 3:** the research board, YouTube metadata, reference lineage, the calendar and keyword groups.
- **Phase 4:** test results, lessons, insights and the Studio CSV import.
- **Phase 5:** optional accounts with per-account data, verified backups, a load benchmark, an accessibility audit, 150 labelled eval cases and an opt-in pilot report.
- **Phase 6:** visual distinctness of thumbnails, measured on 220 labelled image pairs (held out: 95.8% precision and recall).
- **Phase 7:** a second round of checker fixes, measured on a fresh held-out set that was written without seeing the checker and labelled twice (held-out F1 66% → 69%).
- **Phase 8:** checker v3 from the misses on that fresh set, measured on a second fresh set (held-out F1 70% → 77%, blocking recall 42% → 61%), plus screenshots.
- **Phase 9:** creators judge the checker: Fair / Not a problem on every flag with an optional reason, quieting a "check this" rule for yourself, more verified one-click fixes, and creator-judged precision per rule in the pilot report.
- **Phase 10:** the upload kit: chapters, description, tags, time to the point and a Studio checklist. Chapter starts are measured against creators' own chapters on held-out caption transcripts (F1 67%).
- **Phase 11:** the niche radar: a watchlist, new uploads, outliers against each channel's own median, grouped viewer questions, and an ideas board that starts briefs.

**Proposed next:** a search competition read without made-up volumes, and a channel connection; see [the roadmap](docs/ROADMAP.md#tools-from-research-to-upload-phases-1013). Also running the creator pilot ([PILOT.md](docs/PILOT.md)) and a public demo. On the checker side, the published held-out misses come next: unknown units, new subjects inside a covered title, and prices bound to the wrong item. They will need another fresh set to measure, ideally labelled by pilot creators.

Not built yet: a direct YouTube Analytics connection ([designed](docs/ANALYTICS_OAUTH.md)). CreateNova only reads public video metadata and the files you give it, and never writes to YouTube.

Read more:
- [WALKTHROUGH.md](docs/WALKTHROUGH.md): a 3-minute demo.
- [CASE_STUDY.md](docs/CASE_STUDY.md): what broke while building it.
- [OPERATIONS.md](docs/OPERATIONS.md): deployment, backups and performance.

Known limits:

- The checker understands counts, prices, durations, first-person claims and a set of strong words, not general meaning. A title can be misleading in ways it won't catch; the eval shows which.
- The offline fixture provider fills templates from facts in the transcript. It is reliable for demos, but it is not a writer.
- By default this is a single-user local app that only answers to localhost. To share one server, turn on accounts and put HTTPS in front ([OPERATIONS.md](docs/OPERATIONS.md)).

## Author

**Samruddhi Patil** · [github.com/doramanu](https://github.com/doramanu)
