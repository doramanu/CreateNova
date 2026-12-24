# CreateNova

[![CI](https://github.com/doramanu/CreateNova/actions/workflows/ci.yml/badge.svg)](https://github.com/doramanu/CreateNova/actions/workflows/ci.yml)

**A packaging studio for educational YouTube creators.** Paste a transcript and get three differently framed title and thumbnail options. CreateNova checks every promise in them against what the video actually says, offers fixes, and exports files ready for YouTube Studio. After Studio's test, record which option won and carry the lesson into the next video. Around that: research and search competition before you film, and how the video's first days compare with your usual after you publish.

> If a title says *"I Tested 10 Budget Microphones"* and the video covers three, CreateNova flags it, shows the lines that say three, and offers *"I Tested 3 Budget Microphones"* as a one-click fix.

![The Package stage: three framings of one video. Option 3 promises ten microphones, and the side panel shows the transcript lines that say three, with one-click fixes.](docs/screenshots/package-flags.png)

## Features

- **Three framings per video.** *Outcome*, *Problem* and *Proof*, each with a title and an editable thumbnail: text and image layers, your face photo, backgrounds, undo/redo and full version history.
- **Promise checking.** Every title and thumbnail is checked against the transcript as you type: counts, prices, durations, first-person claims, absolute words, and titles too close to a reference. Each flag shows its evidence, and most come with a one-click fix.
- **Brand kit.** Colours, text style and your photo, applied to new options automatically or to existing ones in one click.
- **Export.** A phone-feed preview and a checklist (1280×720, PNG or JPEG, under 2 MB), then a ZIP with the images, `titles.txt` and a manifest that pins each file to the exact version exported.
- **Upload kit.** Chapters checked against YouTube's rules, a description, tags, hashtags and a Studio checklist with copy buttons.
- **Results and lessons.** Record Studio's test against the export it used, add a click-through read with confidence ranges, and save what you learned. Lessons then guide the next brief.
- **First 48 hours.** A published video's views over its first two days, drawn against how your recent uploads started at the same age: ahead, about usual or behind. Connect YouTube Analytics (read-only, optional) and each project's views and watch time fill in daily, with your past uploads as the comparison from day one.
- **Research board and niche radar.** Save reference videos with what to borrow from each. Watch channels in your niche, spot videos beating their channel's median, and group the questions viewers keep asking into ideas.
- **Search competition.** Check a phrase against YouTube's top results for it: how old they are, their views a day, and whether small channels keep up with big ones. The verdict says if there's an opening. It never invents a search volume, which YouTube doesn't publish.
- **Calendar and projects.** Plan publish dates and keep every project in a searchable table.
- **Two themes.** *Aurora* (dark, the default) and *Dreamscape* (light), switched from the sidebar.

## Screenshots

| Aurora (dark) | Dreamscape (light) |
| --- | --- |
| ![Home: a drop zone for a transcript, recent projects and shortcuts, under an aurora with mountains below.](docs/screenshots/home-dark.png) | ![Home in the light theme, over a lavender sky with clouds and a glass ring.](docs/screenshots/home-light.png) |
| ![Results: the Studio verdict and watch-time share per option beside the published video, whose first 30 hours read 1.5× the channel's usual, drawn against the usual curve.](docs/screenshots/results-dark.png) | ![Brand kit: palette, text and outline colours, lettering and face photo, with live previews of all three thumbnails.](docs/screenshots/brand-light.png) |
| ![Export: a phone-feed preview of the thumbnails, the size and format checklist, and the files ready to download.](docs/screenshots/export-dark.png) | ![Package: three options, each with its thumbnail, an editable title and its check result, above the thumbnail editor.](docs/screenshots/package-light.png) |
| ![Search competition: the phrase "budget microphone" reads as an opening, with two small channels marked as keeping up in the table of top results.](docs/screenshots/search-dark.png) | ![Search competition in the light theme: "pivot tables" reads as crowded, all seven results from channels over 100K subscribers.](docs/screenshots/search-light.png) |
| ![Projects: every project in a table with its stage, last update and an actions menu, plus search and a stage filter.](docs/screenshots/projects-dark.png) | ![Calendar: a month grid with each project on its publish date, and the next two weeks listed beside it.](docs/screenshots/calendar-light.png) |

The screenshots show the built-in demo project. Its presenter is a generated person, not a real creator. They are taken by the browser test on every CI run.

## Quick start

Requires **Node.js 22.13+** (it uses the built-in `node:sqlite`).

```bash
npm install
npm start        # http://127.0.0.1:3000
```

It runs fully offline in demo mode: no API key, no network, deterministic output. A demo project is created on first start; open it from **Recent projects** on the home page.

With Docker (data persists in the volume):

```bash
docker build -t createnova .
docker run -p 3000:3000 -v createnova-data:/data createnova
```

## Configuration

All settings are optional and go in `.env`; see [.env.example](.env.example).

| Variable | Effect |
| --- | --- |
| `OPENAI_API_KEY` | Live text generation instead of the offline generator |
| `IMAGE_PROVIDER=pollinations` | Generated background images |
| `YOUTUBE_API_KEY` | Real public YouTube data on the research board, radar and search competition (otherwise fictional demo channels). A search phrase costs 102 units of the daily budget (`YOUTUBE_DAILY_UNITS`, 2,000 by default) and is cached for a day. With accounts on, each account may spend a quarter of it (`YOUTUBE_ACCOUNT_UNITS`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_TOKEN_KEY` | The YouTube Analytics connection on Insights (read-only). Off without them; setup in [OPERATIONS.md](docs/OPERATIONS.md#connecting-youtube-analytics) |
| `AUTH=on` | Accounts, for sharing one server; put HTTPS in front ([OPERATIONS.md](docs/OPERATIONS.md)) |
| `OPERATOR_NAME`, `PRIVACY_CONTACT` | Who runs this copy and how to reach them, on the privacy policy every copy serves at `/privacy`. The contact is required with the Google settings |

## Development

```bash
npm run dev      # restart on file changes
npm test         # unit and API tests (node:test, real HTTP round trips)
npm run check    # tests plus a parse and import check of every browser module
npm run e2e      # drives the whole app in headless Chrome or Edge; screenshots in e2e-artifacts/
npm run eval     # promise-checker accuracy on labelled cases
```

CI runs on every push and pull request:
- **Tests** on Node 22 and 24.
- **Browser end-to-end run.** It covers every stage and both themes, with an accessibility audit (WCAG AA contrast, headings, names, keyboard focus) on every screen.
- **Checker eval.** It fails if accuracy drops below [`eval/baseline.json`](eval/baseline.json).
- **Docker build and health check.**

## How it works

```mermaid
flowchart LR
  subgraph Browser
    UI["Workspace UI<br/>vanilla ES modules"] --> Canvas["Canvas thumbnail editor"]
    UI --> SharedB["shared/: transcript parser,<br/>promise checker"]
  end
  subgraph Server["Node + Express"]
    API["REST API"] --> Store[("SQLite")]
    API --> Jobs["Job runner<br/>retries, partial results"]
    Jobs --> Text["Text provider<br/>offline or OpenAI"]
    Jobs --> Img["Image provider<br/>offline or Pollinations"]
    API --> YT["YouTube service<br/>quota, cache"] --> YTP["Video metadata<br/>demo or Data API"]
    API --> GA["Analytics connection<br/>Google sign-in, read-only"]
    API --> SharedS["shared/: same checker,<br/>re-run at export"]
  end
  UI -- JSON --> API
```

- **The checker is rule-based on purpose.** The same code runs in the browser for live feedback and on the server as the export gate, and every flag traces back to a rule and a transcript passage.
  - On fresh held-out copy written without seeing the checker, it scores 62% F1. Three in four of its flags are right, and it finds about half the problems. There are 397 labelled cases in all.
  - [eval/README.md](eval/README.md) lists every miss.
- **Every edit is an immutable version.** Exports and test results point at exact versions, and saves use optimistic concurrency.
- **Generation is per option.** One failure never discards the other options, and retrying touches only the one that failed.
- **Nothing from a client or a model is trusted.** Model output and layer documents are schema-validated, and images are checked from their bytes.
- **Third-party data is labelled.** Each reference says whether it came from the YouTube API, demo data or the creator, and when. CreateNova reads public metadata, and with the creator's consent their own Analytics, and never writes to YouTube.

```
server/     Express app, SQLite store, job runner, providers, export pipeline, YouTube service, Analytics connection
shared/     Code shared by browser and server: transcript parsing, promise checks, layer model, competition and early reads
web/        The workspace UI (no build step) and the canvas thumbnail editor
fixtures/   Demo transcript, seeded options, fictional YouTube channels, demo art
test/       node:test suites
eval/       Labelled sets and scoring for the checker and generation
scripts/    Browser end-to-end run, module check, demo art generator
docs/       Architecture, operations, roadmap
```

## Documentation

- [ARCHITECTURE.md](docs/ARCHITECTURE.md): design decisions in depth.
- [WALKTHROUGH.md](docs/WALKTHROUGH.md): a short guided demo.
- [OPERATIONS.md](docs/OPERATIONS.md): deployment, accounts, the YouTube Analytics connection, backups and performance.
- [ANALYTICS_OAUTH.md](docs/ANALYTICS_OAUTH.md): how the Analytics connection signs in, syncs and deletes.
- [ROADMAP.md](docs/ROADMAP.md): what's built and what's next.
- [CASE_STUDY.md](docs/CASE_STUDY.md): what broke while building it.

## Limitations

- **Narrow checks.** The checker understands counts, prices, durations, first-person claims and a set of strong words, not general meaning. A title can mislead in ways it won't catch.
- **Offline generator.** It fills templates from facts in the transcript. It's reliable for demos, but it isn't a writer.
- **No search volumes.** The search competition read describes the results YouTube returns for a phrase. It can't say how many people search for it, because YouTube doesn't publish that.
- **Impressions and CTR come from the CSV.** The YouTube Analytics API doesn't provide them, so even with the connection, those two numbers come from a Studio export.
- **Public numbers are kept 30 days.** YouTube's policies allow no longer, so without the Analytics connection, early performance compares against the last month's uploads only.
- **Single-user by default.** CreateNova is a local app that only answers on localhost; turn on accounts to share a server.
