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

**Blocking** (`blocking: true`) means the transcript **contradicts** the copy, or the copy makes a specific factual
claim about something the video never mentions. A promise the transcript merely fails to confirm is not blocking.
The product blocks export (pending an explicit acknowledgement) on error-severity flags, so this label measures
whether those errors land on the right cases.

**Fix** (`fix`, optional) is the rewrite a good editor would make for an overstated count. It is checked against
the checker's suggestion.

Ambiguous cases, where two careful editors could reasonably disagree, are left out of the set rather than labelled
either way.

## Results

90 cases over 6 transcripts (62 dev, 28 held out). All six were labelled before the checker was run on them.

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

### Generation groundedness (fixture provider)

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
