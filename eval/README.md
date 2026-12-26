# Evaluation

Two evals, both run with `npm run eval`:

1. **Promise checker accuracy.** Each case in `sets/` is a title or thumbnail text written against a real-looking
   transcript, labelled by hand with the problems a careful editor would raise. The checker's output is scored
   against those labels per rule (precision, recall, F1), on the export-blocking decision, and on the rewrites it
   suggests. Every miss is listed with what the checker said.
2. **Generation groundedness.** A text provider writes options for every transcript in `sets/`. Each one is put
   through the checker and scored on how much of what it promises the transcript supports.

```
npm run eval                       # both evals, fixture provider, console report
npm run eval -- --check            # also fail if any metric is worse than eval/baseline.json (CI runs this)
npm run eval -- --update-baseline  # accept the current numbers as the new baseline
npm run eval -- --provider openai  # groundedness for the OpenAI provider (needs OPENAI_API_KEY)
npm run eval -- --split heldout    # only one split
npm run eval -- --json report.json --markdown report.md
```

## Splits

Sets are tagged `dev` or `heldout`. Checker changes may only be motivated by misses in `dev` sets. The `heldout`
sets show whether a fix generalises or just memorises the dev cases. The report always shows both splits
separately, and the baseline gates both.

A held-out set is spent once its misses have been read and grouped by cause. From then on it is dev, and its file
says so in `history`. The next measurement needs new sets, committed with their labels before the checker runs on
them. That happened in v0.9: the six v0.8 held-out sets became dev, and six fresh ones replaced them.

## Labelling guide

Labels describe what **should** be flagged. They are written from the transcript and this guide, not from what the
checker happens to do. A label is a set of rule families that should raise a **warning or error**. Info-level notes
never count as a detection.

| Family | Should fire when the copy... | Should not fire when... |
|---|---|---|
| `price` | states a price or price ceiling that no price in the transcript supports, or names a price in a video that never mentions money | the price, or a lower one for a ceiling, is said in the video |
| `duration` | promises a time ("in 10 minutes", "5-minute", "in 4 weeks") that the transcript does not state or contradicts | the transcript says that time for that thing |
| `quantity` | promises a count larger than the transcript supports, counts something the video never mentions, or counts something the video never counts | the count is said in the video, or the copy understates it |
| `experience` | claims first-hand action ("I tested", "I built", "I tried") the video never describes the creator doing | the video describes the creator doing it, in any wording |
| `absolute` | uses an absolute or superlative ("best", "never", "every", "guaranteed", "secret") the video does not make about the same thing | the video makes that claim about the same thing, or the superlative is a plain description of what the video shows |
| `offTopic` | promises a subject the video does not cover, or only mentions in passing | the subject is what the video is about |
| `comparison` | promises a ranking, winner or face-off the video does not deliver or does not clearly deliver ([full guide](comparisons/GUIDE.md)) | the video covers the alternatives and, for a ranking, picks; or the copy compares nothing |

**Blocking** (`blocking: true`) means the transcript **contradicts** the copy, or the copy makes a specific factual
claim about something the video never mentions. A promise the transcript merely fails to confirm is not blocking.
The product blocks export (pending an explicit acknowledgement) on error-severity flags, so this label measures
whether those errors land on the right cases.

**Fix** (`fix`, optional) is the rewrite a good editor would make for an overstated count. It is checked against
the checker's suggestion.

Ambiguous cases, where two careful editors could reasonably disagree, are left out of the set rather than labelled
either way.

**Second labels.** From v0.9, held-out cases are labelled twice. The second labeller sees only this guide, the
transcript and the copy. Its labels are in `second-labels.json`. A case where the two differ stays in its file,
marked `disputed` with the second label, and is not scored. `npm run eval:agreement` prints raw agreement and
Cohen's kappa per rule.

## Results

Since v1.1: 397 scored cases over 27 transcripts. 326 are dev. 71 are held out, from five transcripts the checker's
author never wrote. 8 more cases, across the three labelled-twice rounds, are disputed and not scored.

Every transcript was labelled before the checker was run on it, and the git history shows it:
- The v0.7 sets were committed before any result.
- The v0.9 and v1.0 sets were each committed with the previous checker's baseline on them, before the new checker
  ran on them.
- The v1.1 sets were committed with their labels (`a9fe886`) before the checker ran on them at all.

**The number to quote** is the v1.0.1 checker on the fresh v1.1 held-out sets, measured once: **62.3% F1, at 75.0%
precision and 53.3% recall. 40.5% of the exports that should be blocked are blocked, at 83.3% precision.** The
previous round's sets gave 76.7%. See [v1.1](#v11-a-third-fresh-set-and-a-lower-number) below.

**A caveat on all of these numbers.** Until v0.8, one person wrote the transcripts, the copy and the labels, and
also wrote the checker. Held-out sets guard against fitting the checker to particular cases. They can't remove a
shared blind spot: one person's idea of what an overpromise looks like. The v0.9, v1.0 and v1.1 sets reduce that: an
agent that never saw the checker wrote them, and a second labelled them blind. Both agents are instances of the same model,
though, so their agreement is not independent human judgement. Labels from creators are still the next step, and
the pilot (docs/PILOT.md) is where they would come from.

The tables below were measured at v0.4, on the first 90 cases. The v0.7 section after them adds 60 held-out
cases and leaves the checker unchanged. The v0.9, v1.0 and v1.1 sections each replace the held-out split.

### Promise checker

Micro-averaged over the six rule families, and on the export-blocking decision:

| | Before (v0.3) | After (v0.4) |
|---|--:|--:|
| **Dev** all rules: precision / recall / F1 | 82.8% / 70.6% / 76.2% | 100% / 88.2% / 93.8% |
| **Dev** blocks export: precision / recall | 80.0% / 80.0% | 100% / 100% |
| **Held out** all rules: precision / recall / F1 | 75.0% / 85.7% / 80.0% | 72.2% / 92.9% / 81.3% |
| **Held out** blocks export: precision / recall | 100% / 37.5% | 100% / 62.5% |
| Rewrites for overstated counts | 4 / 4 | 4 / 4 |

Changes were driven only by dev misses: negation ("it's not perfect" contradicts "Perfect"), the scope of "every",
first-person experience ("built into VS Code" is not "I built"), durations the transcript contradicts ("about two
days" vs "in 2 hours"), rates ("30 minutes a day"), numbers on units ("5 MIN", "250°C"), container counts ("four sets
of stretch and folds"), singular "one", and evaluative words in coverage ("winner").

**What the held-out split says.** Dev went from 76% to 94% F1. Held out barely moved (80% to 81%), but the blocking
decision improved where it matters most, from 38% to 63% recall at 100% precision. The rest of the dev gain is
partly fitted to the dev sets, and the held-out numbers are the honest estimate. One fix made a held-out case
worse: "I Tested 5 Wi-Fi Extenders" against "I tried two" now gets an experience warning, because "tested" and
"tried" are separate verbs to the checker.

**What it can't do.** Off-topic detection has 29% recall. A word-overlap measure can't tell that "Google Sheets"
or "PyCharm" is a passing mention rather than the subject, or that "From Scratch" changes what is promised. That
needs a semantic judge (embeddings or a model), which is the next step for this rule.

### v0.7: 60 more held-out cases, checker unchanged

Four new transcripts (meal prep, beginner guitar, repotting houseplants, roadside puncture repair), 15 cases each,
all held out. The checker was not changed afterwards. Dev misses are the only reason it may change, and fixing it
against these cases would turn them into a second dev set.

| Held out | 28 cases (v0.4) | 88 cases (v0.7) |
|---|--:|--:|
| All rules: precision / recall / F1 | 72.2% / 92.9% / 81.3% | 74.1% / 80.0% / 76.9% |
| Blocks export: precision / recall | 100% / 62.5% | 86.7% / 52.0% |
| Exact match | — | 68.2% |
| Rewrites for overstated counts | 1 / 1 | 3 / 4 |

Dev stays at 93.8% F1 with no false positives. Held out is lower, and it is the number to quote: on copy it
wasn't built around, the checker catches about four in five problems, and it blocks half of the exports it
should.

The misses group into four causes. Each one is a candidate for the next dev set, not a fix to apply here:

1. **Numbers are matched by value and unit, not by what they measure.**
   - "A Week of Lunches for Under $15" passes because "$4 a pound" appears in the transcript.
   - "Meal Prep … in 30 Minutes" passes because the tray roasts for 25 minutes; the whole job takes ninety.

   Tying each number to the noun it measures is the largest single fix available. It is also the one most at
   risk of being overfitted, so it needs dev examples first.
2. **Lists aren't counted.** "3 Signs Your Plant Needs a New Pot" and "4 Free Wi-Fi Fixes" get "unverified".
   The transcript lists exactly that many items, or numbers them first to fourth, without ever saying the number.
   This causes 4 of the 6 quantity false alarms.
3. **Contradicted durations are warnings, not errors.** "in 2 Days" against "about two weeks" and "in 30 Seconds"
   against a five-minute glue wait are both caught, but neither blocks export. This accounts for most of the
   blocking misses.
4. **Short tokens count as off-topic words.** "cm", "Em" (E minor) and "2x" are flagged as words the transcript
   never uses. Of the remaining off-topic misses, "Keto", "Wi-Fi 7" and "Rice Cookers" need the semantic judge
   already named above. Word overlap can't tell a passing mention from the subject.

### v0.9: a fresh held-out set, labelled twice

**Protocol.** The order is in the git history:

1. The six v0.8 held-out sets became dev, because the four causes above were read from them.
2. A separate agent wrote six new transcripts and 90 cases. It had only the labelling guide and the file format:
   not the checker, the earlier sets or their misses. The topics are whetstone sharpening, an oil change,
   container tomatoes, a first budget, a granny square and manual-mode photography.
3. A second agent labelled the same copy blind. The 3 cases where the labels differ are marked `disputed`.
4. The v0.8 checker's numbers on the new sets were recorded as the baseline, in the same commit as the labels.
5. The checker was changed using dev misses only, then measured on the new sets once.

**Agreement** (`npm run eval:agreement`): identical labels on 87 of 90 cases.

| | price | duration | quantity | experience | absolute | offTopic | blocking |
|---|--:|--:|--:|--:|--:|--:|--:|
| Agreement | 100% | 100% | 100% | 98.9% | 100% | 98.9% | 97.8% |
| Cohen's kappa | 1.00 | 1.00 | 1.00 | 0.93 | 1.00 | 0.95 | 0.96 |

Human labellers rarely agree this well. Both labellers are the same model with the same guide, so the
agreement mostly shows the guide is clear to that model. It does not show that two people would agree. All
three disputes are first-person claims about something the video mentions in passing.

**What changed in the checker**, each driven by a dev miss:
- **Lists:** an ordinal run counts the plural that introduced it ("these fixes… First… Fourth"). So does a colon
  list ("Signs it's time: A, B, or C"). "Two of them" counts the plural it refers to.
- **Singular-only nouns:** a noun the video only uses in the singular is a count of one. The exception is when a
  superlative picks it out of several ("the mistake I see most often").
- **Rates:** a rate price ("$4 a pound") never backs a total. "3 Days a Week" is checked as a schedule.
- **Durations:**
  - Stated durations now include "takes me" and bare estimates ("about five minutes").
  - The subject of a duration may be named in the segment before it.
  - "Lasts 2 Weeks" is checked against how long the video says something keeps.
- **Absolutes and experience:**
  - An explicit refusal ("not going to promise") contradicts "Guaranteed" and blocks export.
  - "Any" and "ever" count as absolutes.
  - "Tried" backs "tested".
- **Off-topic:** short and numeric tokens ("Em", "cm", "2x") no longer make copy off-topic on their own.
- **Tried and reverted:** marking copy off-topic when the thing it counts is never mentioned. On dev it added
  one hit and two false alarms.

| | v0.8 checker | v0.9 checker |
|---|--:|--:|
| Dev (150): all rules precision / recall / F1 | 83.3% / 83.3% / 83.3% | 97.4% / 89.3% / 93.2% |
| Dev: blocks export precision / recall | 92.0% / 65.7% | 100% / 100% |
| **Fresh held out (87): all rules precision / recall / F1** | **72.5% / 60.7% / 66.1%** | **75.0% / 63.9% / 69.0%** |
| **Fresh held out: blocks export precision / recall** | **61.9% / 32.5%** | **65.2% / 37.5%** |
| Fresh held out: rewrites for overstated counts | 3 / 7 | 3 / 7 |

**What it shows.** Dev rose by ten points of F1 and held out by three. Only 5 of the 87 fresh cases got a
different verdict, 4 better and 1 worse. Most of the fixes target patterns the new transcripts barely use:
ordinal lists, "two of them", rate prices, "keeps four days". They cost almost no precision, but they barely
help. The dev gain says more about the dev sets than about the checker. The one regression is the singular-only
rule: it blocks "10 Whetstone Sharpening Tips", which both labellers marked unverified, not blocking.

The fresh sets are also harder than the v0.8 held-out sets, even for the old checker: 66.1% F1 against 76.9%.
Someone who didn't write the checker wrote copy it doesn't expect.

**After the measurement.** Reading the misses turned up one plain parsing bug: "$3,200" was read as "$3" followed
by 200 of something, which blocked export. It is fixed. With the fix, held-out F1 is 70.8%, but that figure is not
clean, because the bug was found in held-out misses. **69.0% is the number to quote.** The fresh sets are now
spent, like the v0.8 ones.

**The misses by cause.** These are for the next round. They are not fixes to apply against these sets.

1. **Off-topic is worse than useless on new copy.** It caught 0 of 9 and raised 10 false alarms.
   - **The false alarms are a stemmer bug.** "changing" stems to "chang" and "change" to "change", so an oil-change
     video seems never to mention changing. "save" and "saving" fail the same way.
   - **The misses are subjects the video explicitly sets aside:** "flash", "serrated knives", "investing",
     "pests". The word appears, so overlap counts it as covered. Telling "I won't cover flash" from coverage needs
     the semantic judge.
2. **Experience claims use any verb.** "I Shot", "I Grew", "I Wet-Blocked" and "How I Change" are outside the
   checker's fixed list of ten verbs, so it caught 1 of 5.
3. **Durations without "in N".** "PRO PHOTOS OVERNIGHT" and "10-MINUTE BUDGET" slip through, and so does a claim
   that fits inside the video's own running time (a v0.4 dev rule). Two blocking false alarms come from a longer
   time the video gives for something else. "Swap Your Oil Filter in 2 Minutes" is checked against the whole
   45-minute job, and "Set Up a Tomato Container in 15 Minutes" against the 60 days until the first ripe tomato.
4. **Generic content nouns.** "10 Granny Square Tips" and "7 Budgeting Mistakes" count advice the video gives
   without naming it "tips". The checker calls the noun unmentioned and blocks. Both labellers call it
   unverified, not blocking. This causes 5 of the 8 blocking false alarms.
5. **Contradicted absolutes.** Both new labellers block "Always Shoot in Manual" when the video says not always,
   and "THE PERFECT BUDGET" when it says no budget is perfect. The checker only warns on a contradicted absolute,
   to match one dev label (mic-07). The guide says contradiction blocks, so that dev label is probably the
   inconsistent one.

### v1.0: a second fresh set, and fixes that carried over

The same protocol as v0.9, run again:
1. The v0.9 held-out sets became dev.
2. A new agent wrote six transcripts: painting a room, a toilet flapper, backyard compost, touch typing, a cover
   letter and juggling. A second agent labelled the copy blind. They agreed on 89 of 90 cases. The one disputed
   case is "I've Replaced 50 Toilet Flappers".
3. The v0.9 checker's numbers on the new sets were committed as the baseline (`ac6426e`).
4. The checker was changed using dev misses only, then measured once.

**What changed**, each driven by a cause published in the v0.9 section:
- **The stemmer drops a final "e",** so "change" and "changing" meet.
- **Set-aside subjects:** a subject the video only names while setting it aside ("I'm not covering flash", "that's
  a separate video") is off-topic, and blocks.
- **First-hand claims:**
  - They are read in any past-tense verb.
  - A first-person refusal ("I've never used one", "I don't block mine") contradicts the claim and blocks.
  - "How I…" names the method the video teaches, so only a contradiction counts against it.
- **Advice nouns** the video never names ("10 Tips") are unverified, not unsupported.
- **Durations:** a total for the whole job ("the whole job took me about 45 minutes"), or "about an hour",
  contradicts a shorter claim about the main task. A number said about a different step no longer excuses it.
- **Contradicted absolutes block,** as the guide says. One v0.4 dev label (mic-07) had not followed that rule and
  was corrected in the same commit as the new sets.

| | v0.9 checker | v1.0 checker |
|---|--:|--:|
| Dev (237): all rules precision / recall / F1 | 89.1% / 79.3% / 83.9% | 95.4% / 85.5% / 90.2% |
| Dev: blocks export precision / recall | 86.2% / 66.7% | 96.9% / 81.6% |
| **Fresh held out (89): all rules precision / recall / F1** | **75.0% / 65.0% / 69.6%** | **76.7% / 76.7% / 76.7%** |
| **Fresh held out: blocks export precision / recall** | **76.2% / 42.1%** | **85.2% / 60.5%** |
| Fresh held out: off-topic F1 | 11.8% | 54.5% |

**What it shows.** This round the fixes carried over to new data: held-out F1 rose 7 points and blocking recall
rose 18. The difference from v0.9 is where the causes came from. Last time they came from copy the checker's author
wrote. This time they came from copy written by someone else, so they described how other people write
overpromises.

Nine fresh cases changed verdict: 8 better and 1 worse. Six of the 8 come from set-aside subjects. For example,
"Worm Composting for Beginners" is now blocked against "I'm not going to get into worm bins or bokashi here." The
other two:
- "Write a Cover Letter in 5 Minutes" against "Total time for this draft: about twenty minutes";
- "10 COMPOST HACKS", which no longer blocks.

One measured cost: held-out experience precision fell from 66.7% to 60.0%. "I Skimmed Each Cover Letter for 30
Seconds" and "I Tested the Food Coloring Trick" are now flagged, because no first-person sentence uses those verbs.
Both labellers accepted them, because the video describes the same action in other words.

**The misses by cause, for the next round:**
1. **Unknown units.** "80 WPM" is read as 80 of something called WPM, which the video never mentions. That makes 2
   blocking false alarms and 2 more quantity false alarms.
2. **Durations stated in other words.** "IN 5 MINUTES", "2-MINUTE FIX" and "Overnight" against a video that gives
   the time in a form the checker doesn't parse.
3. **Subjects never mentioned, inside a covered title.** "How to Paint a Room and the Ceiling", "How to Replace a
   Toilet Fill Valve" and "Monkeytype Tips". One new subject among covered words keeps the coverage ratio high.
   This still needs the semantic judge.
4. **Prices bound to the wrong thing.** "$76 ROOM MAKEOVER" is a sum of prices the video lists. "$20 Pitchfork" is
   blocked because other prices don't match, though the video never prices the pitchfork.
5. **Absolutes contradicted in other words.** "Why the Flapper Is Always the Culprit" against "usually", and
   "NEVER SMELLS" against a video that says how to fix a smell.

### v1.0.1: reading numbers the way people write them (no new set)

A code review found copy the checker read wrongly. These cases came from the review, not from the labelled sets.
Each one has a test in `test/checker-numbers.test.js`:
- **Numbers:**
  - "two hundred dollars" was read as 100.
  - "100,000" and "9.5" were each read as two numbers.
  - "50%" in a transcript was dropped.
  - "$5k" in a transcript was read as $5.
- **Names with versions:** "Python 3 Debugging" was read as 3 of something called "debugging".
- **Durations:** "10 Minute Oil Change", "10min", "Under 10 Minutes", "in an hour" and "10-15 Minutes" weren't read
  as durations.
- **Prices:**
  - "Over $100" and "$100+" were read as exact prices.
  - "Thunder $5" was read as "under $5".
  - "Without a $2,000 Camera" was read as a promise.
- **First-hand claims:**
  - "We Tested" and "I've Tested" weren't checked.
  - "couldn't", "wouldn't" and "shouldn't" didn't negate.
  - Curly apostrophes broke several cues.

Two first versions of these fixes made held-out cases worse, and both were narrowed after the held-out run showed it:
- the version rule read "I Read 10,000 Cover Letters" as a version;
- "a day" counted as "one day".

A dev case, bike-09, also led to "patched" and "repaired" counting as "fixed".

| | v1.0 | v1.0.1 |
|---|--:|--:|
| Dev (237): all rules F1 | 90.2% | 90.2% |
| Held out (89): all rules precision / recall / F1 | 76.7% / 76.7% / 76.7% | 78.0% / 76.7% / 77.3% |
| Held out: blocks export precision / recall | 85.2% / 60.5% | 84.6% / 57.9% |

**Don't quote the v1.0.1 held-out row.** These sets have now been looked at, so the row isn't a clean measurement.
The number to quote stays v1.0's until a fresh set is labelled.

The held-out changes come from one case each:
- **One false alarm fewer:** "80 WPM" in "Type 80 WPM in 2 Weeks" is no longer read as a count.
  - That is by coincidence: "Type 80" now reads like a name and a version.
  - Unknown units (cause 1 above) are still unfixed.
- **The same case accounts for the blocking drop.** It was blocked only by that false alarm, and its real reason to
  block, the duration, is still missed.

### v1.1: a third fresh set, and a lower number

This round changes no checker code. It measures the v1.0.1 checker once on copy it has never seen:
1. The six v1.0 held-out sets became dev, because their misses were read for v1.0 and again for v1.0.1.
2. A new agent wrote five transcripts with 15 cases each: re-caulking a bathtub, freezing your credit, fresh egg
   pasta, a laptop SSD upgrade and a beginner's Rubik's cube.
3. A second agent labelled them blind, from this guide, the transcripts and the copy. Its labels are the scored
   ones, and the writer's are the second labels.
   - They agreed on 71 of 75 cases. Kappa was 1.00 on five families, 0.88 on off-topic and 0.92 on blocking.
   - The 4 disputed cases are "Re-Caulk Your Tub and Shower Again in 2 Hours", "I Filled My Tub With Water Before
     Caulking", "PERFECT EVERY TIME" and "LUBE YOUR CUBE!". Three differ on blocking and two on off-topic.
4. The labels were committed (`a9fe886`) before the checker ran on them.

A person can label the same copy as a check. `sheets/heldout-v1.1.html` is the labelling sheet, built by
`npm run eval:sheet`. `npm run eval:import` reads a filled sheet back.

| | v1.0 sets (89), v1.0 checker | **v1.1 sets (71), v1.0.1 checker** |
|---|--:|--:|
| All rules precision / recall / F1 | 76.7% / 76.7% / 76.7% | **75.0% / 53.3% / 62.3%** |
| Blocks export precision / recall | 85.2% / 60.5% | **83.3% / 40.5%** |
| Off-topic F1 | 54.5% | 16.7% |

Dev now holds 326 cases, the retired v1.0 sets included, at 86.3% F1.

**What it shows.** Precision held: three in four flags are still right. Recall fell 23 points, so the checker
missed far more on this copy. Over three rounds the quoted number has been 69.0%, 76.7% and 62.3%. Part of that
swing is the checker, and part is the sample: each round is five or six videos of 15 cases. On copy it has never
seen, the checker is somewhere around two-thirds F1. Its precision (75–85%) is steadier than its recall.

**The misses by cause, for the next round.** 30 of the 71 cases are wrong, and 2 more have the wrong rewrite.
1. **Subjects never mentioned, inside a covered title** (v1.0's cause 3, still open). There are 7 cases, all of
   which should block:
   - "Regrout and Re-Caulk";
   - "Credit Freeze vs Fraud Alert" and "My Kids' Credit";
   - "Fresh Pasta + 5 Easy Sauces" and "How to Make Ravioli";
   - "Upgrade Your MacBook's SSD" and "SSD + RAM Upgrade".

   This is the largest cause, and it still needs the semantic judge.
2. **First-hand claims without a first-person verb.** "My Identity Was Stolen" and "Rolled on My Pasta Machine"
   claim experience through the passive voice or a possessive.
   - "How I Froze My Kids' Credit" is excused by the v1.0 "How I…" rule, though the video never does it.
   - "I Froze My Credit Over the Phone", "What I Learned Making Pasta in Italy" and "I Competed in Speedcubing"
     should block, but are missed or only warned.
   - "I've Re-Caulked 4 Tubs - Here's What I Learned" is a false alarm on "I Learned".
3. **A word the video uses in another sense.** The checker excuses an absolute when the transcript has the same
   word anywhere:
   - "BEST BEGINNER METHOD" is excused by "my personal best";
   - "The Fastest Way" is excused by "Is it the fastest method? No.", which contradicts it.

   Superlatives off the list are missed too: "Lasts Forever", "STOPS ALL ID THEFT" and "Smartest".
4. **Contradictions that only warn.** "FIXES ANY LEAK", "UPGRADE ANY LAPTOP", "UNDER 30 SECONDS" and "Learn the
   Rubik's Cube in 1 Hour" are flagged, but the video contradicts each one, so they should block.
5. **Numbers bound to the wrong thing:**
   - "COOKS IN 3 MINUTES" is blocked against "two to three minutes";
   - "Freeze Your Credit for Under $10" is blocked, though the video says freezing is free, which is under $10;
   - "No Need for a $40 Cube" is blocked for a price the copy turns down;
   - "DONE IN 30 MINUTES" is missed.
6. **Counts.** "DINNER FOR 8", "6 Algorithms" and "Dozens of Laptops" are missed, and "2 Tools" is a false alarm.
   "7 Steps" is rewritten to 6 where the editor wrote 5. "7 Easy Steps" gets no rewrite where the editor wrote 4.

Generation shows the same price miss. The offline generator wrote "Better Freezing Your Credit for Under $30" for
a video that says freezing is free. The checker blocks it for the reason it blocks "Under $10": it doesn't read
"free" as $0. By the labels that is a false alarm. Still, a price ceiling is a poor title for something free, so
the template has a fault too.

### v1.1.1: the same word, used in another sense (no new set)

This fixes cause 3 above, which was read from held-out misses. Each change has a test in
`test/checker-absolutes.test.js`, written with copy of its own:
- **Words that name something.** "My personal best", "at best" and "do your best" no longer back "Best" in a
  title. The title gets the usual warning, which says what the video said instead.
- **Questions answered no.** "Is it the fastest method? No." contradicts "The Fastest Way", and blocks. The answer
  may open the next segment, and "nope" counts.

| | v1.1 | v1.1.1 |
|---|--:|--:|
| Dev (326): all rules F1 | 86.3% | 86.3% |
| Held out (71): all rules precision / recall / F1 | 75.0% / 53.3% / 62.3% | 76.5% / 57.8% / 65.8% |
| Held out: blocks export precision / recall | 83.3% / 40.5% | 84.2% / 43.2% |

Exactly two held-out cases changed: "The Fastest Way to Solve a Rubik's Cube" now blocks, and "BEST BEGINNER
METHOD" is now flagged. No other case changed in either split.

**Don't quote the v1.1.1 held-out row.** The fix came from reading these misses, so the row isn't a clean
measurement. The number to quote stays v1.1's 62.3% until a fresh set is labelled.

### Generation groundedness (fixture provider)

The current run scores 162 generations, over 27 transcripts (3 angles × 2 rounds each). All are valid. One is
blocked: the "Under $30" credit-freeze title described above, a checker false alarm. 92.6% have no warnings at
all. The warnings that remain come from a real limit of the offline generator. It builds titles from the brief's
topic ("Bike Repair", "Houseplant Care") even when the speaker never uses those words, and the checker rightly
flags them. The table below is from v0.4, on six transcripts.

36 generations (6 transcripts × 3 angles × 2 rounds), scored by the current checker:

| | Before | After |
|---|--:|--:|
| No blocking flags | 100% | 100% |
| No warnings at all | 61.1% | 94.4% |
| Mean title coverage | 68.2% | 82.4% |
| Distinct angles | 100% | 100% |

The eval exposed template bugs in the offline generator: a comparison template that said "One Room" whatever the
video was about, topics inferred across clause boundaries ("Anything Try"), units treated as comparable things
("100 Grams: Which One Is Worth It?"), and "I Tested" claimed from "run a speed test". With an empty topic field,
the share with no warnings went from 66.7% to 100%.

The OpenAI provider is scored the same way with `--provider openai`. CI doesn't run it because it needs a key and
the results aren't deterministic.

## Chapters

`npm run eval:chapters` scores `suggestChapters()` against the chapters a creator would publish. The six transcripts
in `eval/chapters/` are caption-granularity, one line every 3–8 seconds, 8–11 minutes each. Two agents wrote them,
with their chapters, from a brief that asked for:
- sections of very different lengths;
- some opened with a verbal cue and some with none;
- at least one hard case each (an aside, shared vocabulary, a mid-video recap).

The brief never described the detector. Three are dev and three held out.

A drafted start counts when it is within 15 seconds of the creator's, matched one to one. 0:00 is left out, since
every list starts there.

| | Dev (3 videos, 19 starts) | Held out (3 videos, 20 starts) |
|---|--:|--:|
| v0, untuned: precision / recall / F1 | 61% / 74% / 67% | 62% / 65% / 63% |
| v1, tuned on dev: precision / recall / F1 | 75% / 79% / 77% | 68% / 65% / 67% |

v0's held-out score was committed before any tuning. v1 changed three things, all from dev misses:
- a wrap-up line in the last fifth of the video opens the closing chapter;
- list items ("Number four") count for less than section cues;
- slightly fewer chapters per minute.

On held out it gained precision, not recall. The misses are sections that change subject with no verbal cue and
little change in vocabulary, such as "Naming the notes" after "The staff and clefs". Chapter titles aren't scored;
they are drafts. `--check` fails CI if either split drops below `eval/chapters/baseline.json`.

## Visual distinctness

`npm run eval:visual` scores `looksAlike()`, the check that warns when two thumbnails would look like the
same picture in a feed. It uses 220 synthetic thumbnail pairs: a background, a round subject, text bars and an
accent. Each pair's label is fixed by how it was made, before anything is scored:

- **Same:** re-encoding noise, brightness ×1.08, contrast ×0.9, a 2% shift, a 96% rescale, one text bar 15%
  shorter.
- **Different:** another design, a new background palette, the subject on the other side, text moved top ↔
  bottom, the subject replaced by a large panel.

Borderline edits, such as recolouring only the text, are left out.

Designs 0–11 are dev and 12–19 are held out.

| | Precision | Recall |
|---|--:|--:|
| First dev run: plain dHash, placeholder thresholds | 90.9% | 83.3% |
| Dev, after the change and with dev-chosen thresholds | 100% | 97.2% |
| **Held out** | **95.8%** | **95.8%** |

**What changed between runs.** Re-encoding noise flipped up to 41% of the bits of plain dHash. In flat areas,
neighbouring cells are equal, so noise decides each comparison. A cell must now be 2 levels brighter than its
neighbour to set a bit. This was a dev miss, so it was allowed to change the method.

**The four held-out misses:**
- Two brightness changes landed just over the colour threshold.
- In one pair, text moved from top to bottom changed too little to register.
- One "different design" pair drew the same palette and layout by chance. It's a fair miss: a viewer would
  find those two similar too.

Like the text eval, the generator, the labels and the hash were all made by one author, and synthetic images
are cleaner than real thumbnails. Two real thumbnails with the same layout and palette but different faces or
photos will look alike to this check. That's why it only ever warns and never blocks an export.

## Comparisons and rankings

`npm run eval:comparisons` scores the copy that promises a comparison: "The Best Budget Mic", "Which Mic Wins?",
"Dynamic vs Condenser". Each case has one verdict, described in [comparisons/GUIDE.md](comparisons/GUIDE.md):
`contradicted` copy should be flagged with a one-click fix, `unclear` copy should be flagged for review, and
`supported` or `none` copy should be left alone. CI fails if a number drops below `comparisons/baseline.json`.

Held-out sets were written by an agent that had only the guide, and labelled blind by a second one. Where they differ,
the case keeps the second verdict as `disputed` and is scored only on what they agree on. All disputes so far are
`unclear` against `contradicted`: both say to flag it, and they differ on whether one click is safe. Both are
instances of one model, so this is not creators' judgement. What a viewer expects from a title still has to come from
the pilot.

| | Flags: precision / recall | One click: precision / recall |
|---|--:|--:|
| No rule | — / 0% | — / 0% |
| First version, first held-out set (66 cases) | 64.3% / 32.1% | — / 0% |
| Second version, dev (99 cases) | 96.5% / 65.1% | 100% / 60.0% |
| **Second version, fresh held out (66 cases), measured once** | **76.2% / 64.0%** | **77.8% / 31.8%** |

The first version offered no one-click fix at all on speech it had not seen: its phrases for "I only covered one"
were too narrow. That set was read, moved to dev and replaced. **The last row is the number to quote.** About one
one-click fix in five is offered where it should not be, and most contradicted titles are only sent for review.

Known gap: a video that compares and picks a *different* winner from the title is not caught.

**On the older sets.** A blind labeller judged all of their cases for comparison claims, which added 27 labels. With
the rule, precision over all rules went from 90.0% to 87.5% on dev and from 76.5% to 75.0% on held out. The baseline
records the lower numbers.

## Creators who show more than they say

`npm run eval:creators` scores the "Vlog, gaming, comedy or Shorts" video type on titles from 24 invented videos
(`creators/dev.json` and `creators/heldout.json`, 96 cases each), written and labelled by agents that never saw the
checker. Held out, before and after the video type stopped treating unnarrated words and actions as things to check:

| | Before | After |
|---|--:|--:|
| Honest titles blocked | 0 of 60 | 0 of 60 |
| Honest titles questioned | 21 of 60 | 5 of 60 |
| Broken titles raised | 16 of 36 | 6 of 36 |

So it stays out of the way, and misses most broken titles. The rules match words, and most of these need someone
to understand what happened in the video. One model wrote and labelled both sets; no creator has judged them.

### Suggested titles

For that video type the offline generator now builds titles from the creator's own lines instead of lesson
templates ("How to Get Better …"). Titles for the 12 held-out videos, old and new shuffled together, were rated by
one AI reader per way of pasting the speech. Neither reader was told which were which:

| | Old: line by line | Old: wrapped captions | New: line by line | New: wrapped captions |
|---|--:|--:|--:|--:|
| Would publish as is | 0 of 36 | 0 of 36 | 8 of 36 | 8 of 36 |
| Would publish after an edit | 0 of 36 | 0 of 36 | 22 of 36 | 17 of 36 |
| Would throw away | 36 of 36 | 36 of 36 | 6 of 36 | 11 of 36 |
| Honest about the video | 0 of 36 | 0 of 36 | 36 of 36 | 34 of 36 |

Most still need an edit. Wrapped captions do worse because lines break mid-thought, and a Short with three or four
lines of speech gives similar options. The OpenAI prompt for these videos has not been scored. No creator has
judged any of these.
