# Three-minute walkthrough

A script for showing CreateNova to someone: an interviewer, a creator, a reviewer. It uses demo mode:
offline fixtures, no keys, no network, and the same result every time.

```bash
npm ci && npm start          # http://localhost:3000, with a seeded demo project
```

`npm run e2e` drives this same path in headless Chrome and saves a screenshot of each step to
`e2e-artifacts/`. If a live demo isn't possible, show those.

## 0:00 · The problem (20 s)

> "Educational creators are told to write clickable titles. The easy way to get clicks is to promise
> more than the video delivers: more items, a lower price, a faster result. CreateNova writes and tests
> titles and thumbnails, and it won't let you ship a promise your own transcript doesn't support."

Open **Budget mic audio upgrade** from the rail.

## 0:20 · Generated from the transcript (30 s)

The **Package** tab shows three options, each with a different angle (problem, outcome, proof).

> "Every option cites the line of the transcript it's built on. The thumbnails are real layered designs,
> not flat images: each one opens in the editor."

Point to the evidence quote under a title.

## 0:50 · The checker catches an overpromise (40 s)

In the editor, change a title to **I Tested 10 Budget Microphones Under $20**.

> "Ten mics, under twenty dollars. The video tests three, and the cheapest one is twenty-five. Both
> flags quote the transcript lines that contradict them."

Click **Apply: Use 3** and the count is rewritten. The price flag has its own fix: **Apply: Use $30**, since the
cheapest mic in the video is $25. Click it and the title clears. Then mention:
- The same checker code runs live in the browser and again on the server at export, so the browser
  can't skip it.
- It was measured on 397 labelled cases. Quote the held-out number, from copy written by someone who
  never saw the checker: three in four flags are right, it finds about half the problems, and it blocks two
  in five of the exports that should be blocked. Don't quote the dev number, and name what it misses.

## 1:30 · Export, then learn from the result (40 s)

**Export** produces the PNGs, a manifest with each image's SHA-256, and a zip.

Open **Results**:

> "After a YouTube thumbnail test, record what Studio reported, tied to the exact versions you
> exported. CreateNova computes Wilson intervals and the probability each option is really best, and
> says so when the click-through rates disagree with Studio's pick."

Save the result as a lesson. Then open **Insights**:

> "Lessons go into the next generation as context. Insights compares what tends to win against what
> you'd expect by chance, and warns when there are too few tests to mean anything."

## 2:10 · Research without copying (25 s)

On the **Research board**, a saved reference video can start a new brief.

> "References shape the structure of new options. If a generated title is too close to the reference's
> wording, it's flagged. Borrow the structure, not the wording."

## 2:35 · Built to be shared safely (25 s)

> "With `AUTH=on` it serves several creators from one server. A test sweeps every API route as a
> second account using the first account's ids, and expects 404 every time. Backups are verified before
> they count, every screen in the browser test passes an accessibility audit, and a load benchmark
> measures it."

Finish with [CASE_STUDY.md](CASE_STUDY.md): what broke while building it, and what each failure changed.

## Questions that come up

- **Why rules, not a model, for the checker?** The checker gives the same answer in the browser and on
  the server, every flag points to a line of the transcript, and every miss can be measured. A model is
  the planned next step for off-topic detection, the weakest rule, and would be held to the same eval.
- **Does it scrape YouTube?** No. Research uses the documented YouTube Data API with your key, or
  fictional demo channels. Performance comes from Studio's own CSV export, which you upload.
- **Would it work with real creators?** The pilot report (docs/PILOT.md) is how to find out. It's
  opt-in, it holds counts only, and it shows per rule whether creators fixed flags or shipped them
  anyway.
