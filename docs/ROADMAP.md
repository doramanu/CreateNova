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

- 150 hand-labelled title and thumbnail cases over ten transcripts in ten niches, written against a [labelling guide](../eval/README.md) before the checker was run. Four transcripts are for development and six are held out (four added in Phase 5, committed before their first run).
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

**Exit gate (met):** a saved reference feeds a brief and the package it influenced. Covered by an API test and by the browser e2e steps for the research board: add a reference, start a brief from it, generate, see *Shaped by* on the options, then see those options listed on the reference.

**Follow-ups:** per-video notes on thumbnails (the API gives the image, not what works in it); a watchlist that refreshes saved channels on a schedule; calendar export (iCal).

## Phase 4: Results and learning (done)

### 4A. Test results (done)

- A Results tab records a YouTube Studio title/thumbnail test against one export. Each arm copies option, version, file and SHA-256 from the manifest, so later edits never move a result.
- Studio's verdict is stored as given: winner, preferred, performed the same, or stopped early. Watch time shares must total 100% (within rounding).
- Optional impressions and clicks add an independent read: a Wilson 95% interval per option and the probability each is best (Beta-Binomial, seeded Monte Carlo). When it disagrees with Studio, the page explains why that can happen (Studio judges watch time, not clicks).

### 4B. Lessons and insights (done)

- A dated lessons log in the creator's words, drafted from a finished test or written freely, optionally favouring one framing or one title pattern.
- Up to five lessons per brief. Generation receives them as quoted data and cites them; generated versions snapshot them, so a lesson lists the briefs and options it shaped.
- Insights: wins per framing and per title pattern, each beside the count chance alone gives. Pattern rows use only tests where the options differed on that pattern. Fewer than five decisive tests are labelled anecdotes, and inconclusive tests stay in the totals.

### 4C. Published performance (done)

- Link a project to the video it became. Import the "Table data.csv" Studio exports from Analytics, matched by column name and video id, or type a snapshot in. Snapshots are dated, labelled with a period and a source, and replace a same-day re-import.
- The direct YouTube Analytics connection was designed here ([ANALYTICS_OAUTH.md](ANALYTICS_OAUTH.md)) and built in Phase 13, once accounts existed.

**Exit gate (met):** results, including inconclusive ones, map to exact exported variants. An API test records "performed the same" and then a winner against an export, edits an option afterwards, and checks the result still names the exported version and checksum. The browser e2e records a test, saves a lesson from it and sees that lesson cited by the next brief's options.

**Follow-ups:** a per-angle chart once there are enough tests; using the published snapshots in insights (CTR by framing across videos, not only within a test); OAuth once accounts exist.

## Phase 5: Validate and ship (done, except the pilot itself and a public deployment)

### 5A. Accounts and access control (done)

- Optional accounts (`AUTH=on`): scrypt passwords, hashed server-side sessions in an HttpOnly SameSite cookie, invite-only sign-up by default, rate-limited sign-in, password change that signs out other devices, and account deletion that removes files.
- Every project, reference and lesson has an owner. Every id in a URL goes through one access module, and another owner's row is a 404, same as a missing one.
- The single-user local mode got safer too. Writes need a custom header, so cross-site form posts fail. The API answers only to localhost, which blocks DNS rebinding.
- The first account takes over data made before accounts were on.

### 5B. Reliability (done)

- Verified online backups: `VACUUM INTO`, a manifest with checksums, verification before the final name, and pruning. A test runs the whole restore.
- A load benchmark with per-operation p50/p95/p99 ([OPERATIONS.md](OPERATIONS.md)).
- An accessibility audit on every screen of the browser test: names, alt text, headings, WCAG AA contrast and keyboard focus. Any finding fails CI.

### 5C. Checker accuracy (done)

- 150 labelled cases, 88 of them held out. The four new transcripts were committed before their first run. The checker was frozen while they were added, and the misses are published by cause ([eval/README.md](../eval/README.md)).

### 5D. Pilot and release (tools done; the pilot and a public deployment need people and a host)

- An opt-in pilot report built from stored history ([PILOT.md](PILOT.md)). It shows the funnel, edits before export, and per rule whether flags were fixed or shipped anyway. It holds counts only.
- [OPERATIONS.md](OPERATIONS.md) covers deployment settings. There's also a [3-minute walkthrough](WALKTHROUGH.md) and a [case study](CASE_STUDY.md) of the failures found while building.

**Exit gate (met for what code can prove):**
- A test sweeps every API route as a second account and gets a 404 every time. Removing one ownership check on purpose turns it red.
- A version-6 database upgrades without losing a row or link.
- A backup taken while the server runs restores to an identical app.
- The browser test passes the accessibility audit on every screen.

**Still open:**
- **Running the pilot with 5–10 creators.** The original plan compared the old tools with the new workflow in alternating order. The report measures the new workflow, so that comparison still needs a session plan.
- **A public demo deployment.** It needs a host and a decision about who may sign up.

## Phase 6: Visual distinctness (done)

**Why this one first.** The "later" list was watchlists, research digests, deeper channel analytics, visual similarity for creator-owned assets, and bulk workflows. No pilot has run yet, so none of them has user evidence behind it. The choice went to the item tied most closely to a rule the product already enforces:
- **The rule it extends.** A test between near-identical options teaches nothing. Titles were already checked for that; thumbnails, half of every test, were not.
- **What it needs.** No new data source, permission or third-party service.
- **How it can be measured.** With a labelled eval, the same way as the text checker.

The other items were left for later:
- **Deeper analytics:** needs real Google OAuth credentials.
- **Watchlists and digests:** spend YouTube quota on scheduled fetches before anyone has asked for them.
- **Bulk workflows:** nothing yet shows they're needed.

### What was built

- **Visual signatures** (`shared/visual.js`): a 64-bit difference hash of luminance for layout, plus a 4×4 grid of mean colours, both from a box-filtered downscale. Two thumbnails look alike only when both are close.
- **A labelled eval** (`npm run eval:visual`): 220 synthetic pairs, with labels fixed by how each pair was made. Designs 0–11 are dev and 12–19 are held out.
  - Plain dHash failed on re-encoding noise in flat areas. That was a dev miss, so it was allowed to change the method: a cell must now be 2 levels brighter than its neighbour to count.
  - Thresholds were chosen on dev only. Dev: 100% precision, 97.2% recall. Held out: 95.8% / 95.8%.
- **In the product:**
  - A live warning when two options look alike, computed from the rendered canvases.
  - At export, the server signs the PNG bytes it receives with its own PNG decoder and records the signature in the manifest.
  - The manifest lists earlier exports from the same account's other videos that look alike.
  - Nothing here blocks an export.

**Exit gate (met):**
- The held-out numbers hold in a test.
- An API test finds look-alikes across one account's videos and never across accounts.
- The e2e copies one option's design onto another and waits for the warning.

**Limits:** the pairs are synthetic, and one author made the generator, the labels and the hash. A thumbnail with the same layout and palette but a different face or photo will look alike to it. JPEG exports (over 2 MB as PNG) aren't checked.

## Phase 7: Checker v2, measured on data nobody tuned against (done)

**Why this one.** The checker is the product's core claim. Its held-out blocking recall (52%) was the weakest
number the project published, and Phase 5 left four miss causes written down but unfixed. Fixing them against
the cases that exposed them would have made the held-out number meaningless. So the phase started with new data.

### What was built

- **A fresh held-out set:**
  - An agent given only the labelling guide wrote six new transcripts and 90 cases.
  - A second agent labelled the same copy blind and agreed on 87 (κ 0.93–1.00 per rule).
  - Disputed cases stay in the files and are never scored. `npm run eval:agreement` recomputes all of this.
  - The old held-out sets became dev, because their misses had been read.
- **Checker fixes from dev misses:**
  - unnumbered lists, ordinal runs and "two of them";
  - singular-only nouns;
  - rate prices and schedules;
  - "takes me" and bare-estimate durations, plus how long things keep;
  - explicit refusals that contradict "Guaranteed";
  - short tokens in the off-topic check.
- **Two eval fixes:** `--split` no longer crashes, and "$3,200" parses as one price.

**Exit gate (met):**
- The fresh sets and their labels were committed with the old checker's baseline before the new checker ran on them.
- The new checker was measured on them once.
- The result is published, as are the misses by cause ([eval/README.md](../eval/README.md#v09-a-fresh-held-out-set-labelled-twice)).

| Fresh held out (87 cases) | v0.8 | v0.9 |
|---|--:|--:|
| All rules F1 | 66.1% | 69.0% |
| Blocks export: precision / recall | 61.9% / 32.5% | 65.2% / 37.5% |

**What it showed.** Dev rose ten points and held out three. Most fixes handle patterns the new copy rarely uses.
The new misses point elsewhere:
- a stemmer bug that makes off-topic raise false alarms;
- experience claims with any verb;
- subjects a video explicitly sets aside;
- contradicted absolutes that labellers block and the checker only warns on.

**Limits.** Both labellers are the same model, so their agreement is not independent human judgement. The fresh
sets are now spent: the next round of fixes needs another fresh set, ideally labelled by pilot creators.

## Phase 8: Checker v3 and a second fresh measurement (done)

**Why this one.** Phase 7's held-out numbers were the weakest the project published, and its misses pointed at
specific, general causes. The protocol was ready to run again.

### What was built

- **A second fresh held-out set:**
  - The v0.9 sets became dev, and an agent with only the labelling guide wrote six new transcripts.
  - A second agent labelled them blind and agreed on 89 of 90.
  - They were committed with the v0.9 checker's baseline before any v1.0 result.
- **Checker fixes** from the v0.9 misses:
  - a stemmer that meets inflections;
  - set-aside subjects block;
  - first-hand claims in any verb, contradicted by first-person refusals;
  - advice nouns are unverified, not unsupported;
  - whole-job totals and "about an hour";
  - contradicted absolutes block.
- **README screenshots** from the browser test.

**Exit gate (met):** measured once on the fresh set, and published with its cost
([eval/README.md](../eval/README.md#v10-a-second-fresh-set-and-fixes-that-carried-over)).

| Fresh held out (89 cases) | v0.9 | v1.0 |
|---|--:|--:|
| All rules F1 | 69.6% | 76.7% |
| Blocks export: precision / recall | 76.2% / 42.1% | 85.2% / 60.5% |
| Experience precision | 66.7% | 60.0% |

**Next for the checker:** unknown units ("80 WPM"), new subjects inside a covered title (the semantic judge), and
prices bound to the item they price. They need another fresh set to measure, ideally one labelled by pilot
creators.

## Phase 9: Creators judge the checker (done)

**Why this one.** Every label the checker has been measured on so far came from its author or from agents
briefed by its author. The people it serves never had a say. The pilot report could only guess at a false
alarm from "exported anyway".

### What was built

- **A verdict on every flag:**
  - **Fair** or **Not a problem**, under each warning and error;
  - after Not a problem, an optional reason from a fixed list.
  - The browser hashes the flag's field, rule and words, and only the hash and the rule reach the server.
- **Quiet a rule for yourself:**
  - after three Not a problem verdicts on a "check this" rule, the flag offers to quiet it;
  - quieted flags fold into a section with Turn back on.
  - Rules that block export can't be quieted.
- **More one-click fixes:**
  - a time the video contradicts is swapped for the time it states;
  - a price for the nearest price it says, or a round ceiling above the cheapest;
  - a removable strong word ("Ultimate", "Proven") is dropped.
  - A fix is offered only when the fixed copy clears the flag without a new unsupported claim.
- **Pilot report:** creator-judged precision, reasons and quieted counts per rule, as counts only.

**Exit gate (met):**
- API tests cover the round trip, validation, isolation and the report.
- The isolation sweep covers the new routes.
- The browser test marks a flag, gives a reason, reloads and finds both kept.
- Detection and the eval baseline are unchanged.

## Tools from research to upload (Phases 10–13)

Tools like vidIQ cover keyword research, competitor tracking, outlier videos, upload SEO and channel analytics.
CreateNova already has:
- the packaging work: three framings, a thumbnail studio and the promise checker;
- research: a reference board with YouTube metadata, title patterns and keyword phrasings without volumes;
- planning: briefs and a calendar;
- learning: test results, the Studio CSV import, lessons and insights.

What follows fills the gaps that fit solo educational creators, in order of value per unit of risk. Each phase
keeps the existing rules:
- data is labelled with its source and fetch time;
- no number is implied that YouTube doesn't give;
- nothing is copied from other creators;
- generated text passes the checker.

### Phase 10: Upload kit (done)

- **Chapters from the transcript.** Starts are placed where the words change and where a speaker opens a
  section ("Next up", "Step two", "So that's it"). Titles are a draft: "Intro", the section's own short opener,
  or its key phrase. They are checked against YouTube's rules: at least three, the first at 0:00, each ten
  seconds or longer.
- **Measured** like the checker: three dev and three held-out caption transcripts. Agents wrote them, with the
  chapters their creators would publish, from a brief that never describes the detector. The untuned drafter's
  held-out score was committed first.
  - Tuned on dev only: dev F1 67% → 77%.
  - Held out, measured once: F1 63% → 67% (precision 62% → 68%, recall 65%).
  - CI fails on any drop.
  - Misses are mostly sections that change subject with no verbal cue.
- **Description:**
  - the brief's promise and the creator's own opening, edited freely;
  - chapters and up to three hashtags composed in at copy time, so they never go stale;
  - the first 150 characters shown as search shows them;
  - sentences checked by the promise checker, except ones the video says word for word.
- **Tags:** the topic, the title's subject, and phrases the video says at least twice, kept under 500 characters.
- **Time to the point:** when most of the title's key words are first said after the intro. It warns when that
  is past the first minute and a fifth of the video.
- **A Studio checklist** (end screen, cards, playlist, captions, audience) and copy buttons.
- **Saved with the project** (migration 10), validated against YouTube's limits.

### Phase 11: Niche radar (done)

- **Watchlist** of up to 20 channels. Each channel's latest 50 uploads cost 3 quota units and are cached for an
  hour, so a daily look at a full watchlist costs about 60 of the default 10,000.
- **New uploads** since the creator last marked the digest seen (the last two weeks the first time).
- **Outliers.** A video's views divided by the median of the same channel's other uploads that are at least a
  week old. It needs five such uploads, and ranks videos at twice the median or more. A small channel's hit
  ranks as high as a big channel's, which a raw view count would hide.
- **Viewer questions** from the top 100 comments under any radar video, or under the creator's own published
  videos. Sentences that ask something are grouped when they share at least two subject words. Numbers alone
  don't make two questions the same. Only the text and like count are read; commenters are never named or
  stored. Comments cost 1 unit and are cached for six hours. Comments turned off read as none.
- **Ideas board.** Save an outlier (with its score and channel), a viewer question (with how many asked) or a
  lesson from Insights as an idea, edit it, dismiss it, or start a brief from it. A brief from a question starts
  with the goal of answering it. Each idea starts one brief.
- **Stored** in migration 11: `watched_channels`, `ideas` and `users.radar_seen_at`, all scoped to the owner.
- **The demo channels** now have ten uploads each and some comments, and their dates move with the clock so the
  digest always has something new.

### Phase 12: Search competition, without made-up volumes (done)

- **A competition read for a phrase** on Quick tools. It covers the top 20 search results (`search.list`, then
  their videos and channels). For each: age, views a day, and channel size (small under 10K subscribers, large
  from 100K). Hidden subscriber counts are shown as hidden, never guessed.
- **The verdict** is rule-based and explained in plain reasons.
  - A small channel "keeps up" when it gets at least half the median views a day of the bigger channels' results.
  - Two or more that keep up make an **opening**.
  - None, with large channels holding 60% or more, is **crowded**.
  - Anything else is **mixed**.
  - Fewer than five results with numbers is **too few to read**.
- **Never a search volume.** The Data API doesn't give one, so the card says so instead of estimating.
- **Cost.** A new phrase costs 102 quota units (100 for the search, 1 each for videos and channels). It is
  counted against the daily budget before the call and cached for a day per phrase, ignoring case and spacing.
  The card shows what a check will cost and what is left today.
- **Into the workflow.** A keyword idea checks its phrase on click, and a read saves as an idea (migration 12
  adds the `search` source) that the Niche radar labels "From a search read".
- **Demo mode** searches eleven more fictional channels offline, with sample phrases that read as an opening,
  mixed and crowded.
- **Tested:** unit tests of the verdict rules, the live provider against a stubbed API (call order, YouTube's
  order kept, hidden counts), the budget and cache, the route, the migration and a browser step.

### Phase 13: Your channel (done; the Google connection needs the owner's OAuth client to switch on)

Built as two parts. Checking Google's documentation and developer policies while building changed the plan:
- **No impressions or CTR.** The Analytics API has neither, so the Studio CSV stays the source for them.
- **No best time to post.** There is no hour-of-day data, so it was dropped rather than guessed.
- **Public numbers last 30 days.** YouTube allows public statistics to be stored that long, no longer.

**13A. First 48 hours, from public data**
- **Reading.** A linked video's public view count is read when its Results page opens and hourly in the
  background, for 72 hours after publishing, at 1 quota unit a read (migration 13: `tracked_videos`,
  `view_samples`).
- **Compared** with the median of the creator's earlier uploads at the same age: ahead at 1.25× or more, behind
  at 0.8× or less, otherwise about usual. Fewer than three earlier uploads with numbers says so instead.
- **Charted.** This video's curve against your usual.
- **Only real samples.** Views are read between real samples, never projected past the last one or across a
  gap of more than 30 hours.
- **Retention.** Public reads are deleted after 30 days, so on its own this compares against the last month's
  uploads. Calculated figures are labelled as not YouTube figures.
- **Demo.** A fictional "your channel" whose uploads have first-week curves; the demo video reads 1.5× its usual
  at 30 hours.

**13B. YouTube Analytics connection** ([details](ANALYTICS_OAUTH.md), [setup](OPERATIONS.md#connecting-youtube-analytics))
- **Sign-in.** Read-only, with PKCE and a single-use state tied to the account. The refresh token is sealed with
  AES-256-GCM under `GOOGLE_TOKEN_KEY` (migration 14: `google_connections`, `oauth_states`).
- **Daily sync.** Each linked project gets a "Since publish" snapshot of views, watch hours and average view
  duration. The channel's recent uploads get their first week, day by day, so your usual has history from the
  first day.
- **Policies applied.** The sync re-checks access and drops deleted videos. Disconnecting revokes the token and
  deletes everything that came from it, and access removed at Google is handled the same way.
- **Off until configured.** It needs a Google OAuth client, and Google's verification before anyone outside the
  test-user list can connect: the owner's decision and account.
- **Tested** against a stubbed Google (`test/google.test.js`). The browser test runs the consent round trip
  against a stand-in Google server.

**The research board follows the same rule.** References read with the API key are refreshed daily once their
details are 25 days old, in batches of 50 videos a unit. Anything still past 30 days is cleared down to the
creator's note, tags and link, and a video YouTube no longer has is cleared at once (migration 15:
`reference_videos.cleared`). Cached API responses go after 30 days too. Tested in `test/retention.test.js`.

**Ideas, versions and exports too.** An idea saved from the radar or a search read keeps its source's YouTube
details (title, channel, score, the viewer question, the verdict) for 29 days, then only its text, the video's id
and the creator's search phrase. Generated versions and export manifests record a YouTube reference by id, link
and source, never its title, and the page names it from the board. Records saved before this are cleaned by the
same daily pass, `manifest.json` on disk included.

**Watched channels and followed videos too.** Opening the radar stores each watched channel's current name, and
the daily pass re-reads names 25 days old; a name still older than 30 days is blanked and the list shows the
creator's @handle. A followed video's title and publish time are refreshed with every view-count read, and a
video read with the API key is forgotten 30 days after its last read; the Results page reads it again when
needed. Demo history and videos from the connected Analytics account are kept (migration 16).

**Privacy policy and terms.** Every copy serves one at `/privacy`, generated from its settings and covering what
YouTube's developer policies require (III.A.1, III.A.2). It is linked from the sidebar, sign-in and the Analytics
card. With accounts on, people agree to it at sign-up, and accounts from before it (or before a new version) agree
before anything else loads (migration 17). Deleting an account now revokes a YouTube connection at Google first.
Tested in `test/privacy.test.js` and in the browser test.

**Before a public deployment.** Fill in `OPERATOR_NAME` and `PRIVACY_CONTACT`, read `/privacy` on the deployed
copy, and go through Google's verification for the Analytics scopes.

### Not planned

- **Copying competitors' tags or titles.** It works against the originality guard.
- **A browser extension.** It is a second product to maintain.
- **AI chat coaching,** while the core tools are unvalidated.
- **Billing and ads,** only after the pilot shows creators keep using it.

## Later, if evidence supports it

Bulk workflows, and visual comparison against reference videos' thumbnails, which would need server-side JPEG decoding.

## Research question (optional)

Under the same generation budget, does checking title promises against transcripts reduce unsupported claims **without** making creators less likely to choose the package? Compare plain generation with evidence-linked generation on the same briefs, with reviewers scoring blind.
