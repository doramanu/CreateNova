# Case study: what went wrong, and what it changed

CreateNova's claim is that it checks what a title promises against what the video says. A tool like that
is only worth trusting if its own checks are honest. These are the failures found while building it. Each
was caught by a test, an eval or a deliberate attempt to break something. Each entry cites the commit or
test where you can see it.

## 1. A browser test that could not fail

**What happened.** The end-to-end helper `waitFor(expression)` polls the page until an expression is
true. One step waited for a brief's note to appear by checking the result of an `async` function. An async
function always returns a Promise, and a Promise is truthy. So the step passed at once, whatever the page
showed. The screenshot taken right after showed the note still empty, because the test had moved on before
it loaded. Every other `waitFor` on an async condition had the same flaw: those checks could not fail.

**Fix.** `waitFor` now awaits the expression before converting it to a boolean (commit `4c8848b`). Each of
those steps now waits for the condition it names.

**What it changed.** A test that passes on its first run gets checked too. For the account-isolation sweep
in Phase 5, one ownership check was removed on purpose to confirm the sweep goes red. It failed on
`GET /lessons/:id … answered 200`, and the check was put back.

## 2. Green locally, red in CI

**What happened.** The browser test clicked **Record a test** right after navigating to the Results tab.
On a laptop the view had always rendered by then. On a slower CI runner it hadn't:
`not found: .main button.primary Record a test`.

**Fix.** Wait for the view's content, never for time (commit `962d4bb`). The scenario has no fixed
sleeps before an assertion. It waits for the condition the next step depends on.

## 3. A fix that made a held-out case worse

**What happened.** The promise checker was tuned only on development transcripts, and two transcripts were
held out to see whether the fixes generalised. One fix taught the checker that first-person claims need
first-person evidence. Afterwards, the held-out title "I Tested 5 Wi-Fi Extenders" picked up an experience
warning against a transcript that says "I tried two of them". To the checker, "tested" and "tried" are
different verbs.

**What it changed.** The miss is reported, not quietly fixed. Development F1 rose from 76% to 94%, while
held-out F1 only rose from 80% to 81% ([eval/README.md](../eval/README.md)). The held-out figure is the one
the README quotes.

## 4. Sixty more held-out cases, and lower numbers

**What happened.** Phase 5 added four new transcripts (60 cases). Their labels were committed (`b96c209`)
before the checker first ran on them. Held-out F1 fell from 81.3% on 28 cases to 76.9% on 88, and
blocking recall from 62.5% to 52%.

**Decision.** The checker wasn't changed. The eval's rule is that only development misses may motivate a
change, and fixing these cases would turn them into a second development set. The misses are written up
by cause instead. The biggest cause is that numbers are matched by value rather than by what they measure:
"$4 a pound" vouches for "a week of lunches for under $15". That fix needs development examples first.

## 5. An invite check that could crash

**What happened.** The sign-up invite comparison used a constant-time compare after checking that the
two strings had the same length. But it measured length in characters, while the compare works on bytes.
An invite of the right length containing an "é" would throw, and the request would return a 500. This was
found by reading the code again before the commit, not by a user.

**Fix.** Both sides are hashed to equal-length digests before comparing, which also stops the comparison
from revealing the code's length. A test now sends a same-length, multi-byte invite (`test/auth.test.js`).

## 6. Text that failed contrast on every screen

**What happened.** Adding an accessibility audit to the browser test produced 19 findings on the first
run. They all had one cause: the secondary "faint" text colour was 3.0–3.25:1 against its backgrounds,
below the WCAG AA minimum of 4.5:1. Names, alt text, labels, heading order and keyboard focus were already
clean.

**Fix.** One colour token, `#8a8f99` → `#666b77`, checked against every light background in the palette
(at least 4.56:1). The audit now runs on every screen the test photographs, and any finding fails CI
(commit `1ae256e`).

## 7. A schema change that could have deleted links

**What could have happened.** Giving each account its own research board meant rebuilding the
`reference_videos` table, because "one row per video" became "one row per video per owner". SQLite
rebuilds a table by dropping the old one. With foreign keys on, that drop cascades: every link from a
brief to a reference would have been deleted during the upgrade.

**What was done.** The migration runner follows SQLite's documented procedure:
1. Foreign keys are turned off outside the transaction.
2. The table is rebuilt.
3. `PRAGMA foreign_key_check` must come back empty before commit.
4. Foreign keys are turned back on in `finally`.

A test builds a real version-6 database with links and lessons, upgrades it, and checks that every row and
link survived and still cascades.

## 8. A title that could unlock someone else's image

**What happened.** With accounts on, an image file is served only to its owner. A file counts as yours if
your project uploaded it, or if one of your saved options refers to it. Generated backgrounds have no
upload row, which is why the second rule exists. The check looked for `/assets/<file>` anywhere in an
option's saved data, and that includes the title. So anyone who learned the name of another account's
image could type it into a title of their own and download the image. Names are random UUIDs, so this
needed a leaked name. It was still a hole, and the route sweep couldn't see it: every route did return 404
until a title was edited. It was found by re-reading the riskiest new code before opening the pull
request.

**Fix.** The check now matches only a real image reference, the exact JSON `"src":"/assets/<file>"`.
Quotes typed into a title are stored escaped, so no text can produce that sequence. The isolation test now
writes the file name into a second account's title, both bare and dressed up as JSON. It was confirmed to
fail before the fix.

## 9. Ten points on dev, three on held out

**What happened.** Phase 7 fixed the causes published in item 4. First, though, the old held-out sets became
development sets. Then an agent that had never seen the checker wrote six new transcripts, and a second
agent labelled them blind. Both were committed with the old checker's baseline (`03fe564`) before the new
checker ran on them. Dev F1 rose from 83% to 93%, but held-out F1 only rose from 66% to 69%. Only 5 of the
87 new cases changed verdict. The new copy rarely used the patterns the fixes handle: unnumbered lists,
"two of them" and "$4 a pound". It failed in other ways: experience claims with verbs outside the
checker's list, and a stemmer that doesn't match "changing" to "change".

**Decision.** The 69% is the published number. The new misses were written up by cause instead of fixed,
except for one plain parsing bug: "$3,200" read as "$3". That fix is labelled as found in held-out data,
and the figure after it (71%) is not quoted as an estimate. A dev gain is a hypothesis until data
nobody tuned against confirms it, and here most of it wasn't confirmed.

## 10. The second round carried over

**What happened.** Phase 8 ran the Phase 7 protocol again. This time the fixes came from misses on copy someone
else wrote:
- a stemmer that didn't match "change" to "changing";
- subjects the video explicitly sets aside;
- first-hand claims in verbs the checker didn't know.

A second fresh set was committed with the old checker's score (`ac6426e`) before the new checker ran on it.
Held-out F1 rose from 70% to 77%, and blocking recall from 42% to 61%. That is the gain Phase 7 had hoped for and
didn't get.

**Decision.** The number is published together with its one measured cost: experience precision fell from 67% to
60%, because "I Skimmed" is now checked but the video says "skim" in other words. The lesson from items 9 and 10
together is that where the training examples come from matters more than how many fixes are made. Misses on your
own copy teach you about your own copy.

## 11. A plan the API couldn't keep

**What happened.** Phase 13 promised impressions, click-through rate and a best time to post from YouTube
Analytics. Reading Google's metrics and dimensions reference before writing the client showed none of the three
exist in the API: no thumbnail impressions or CTR metric, and no hour-of-day dimension. The developer policies
then ruled out two more parts of the design: public statistics may be kept 30 days at most, and data from a
revoked connection can't be kept as a "frozen record".

**Decision.** Impressions and CTR stay with the Studio CSV, and the best time to post was dropped, not
approximated. Public view counts are deleted after 30 days (`cca63f3`), disconnecting deletes everything that
came from the connection, and calculated figures say they are not YouTube's. The README lists both limits.

## 12. A port two servers wanted

**What happened.** The browser test passed locally and timed out on CI waiting for the browser's debugging
port. `freePort` releases a port as soon as it finds it. The new stand-in Google server asked for a port after
the browser's had been picked but before the browser took it, and on CI it got the same one. In the same PR, an
encryption test flipped the last base64 character to fake tampering; those bits can be padding, so the test
passed or failed by chance and went red on Node 22 only.

**Decision.** The stand-in now listens before any other port is picked (`645df6f`), and the tamper test flips
a ciphertext byte (`6eb51df`). Both were test bugs. They count anyway: a check that passes by luck checks
nothing.

## 13. A third fresh set, and a lower number

**What happened.** The v1.0 held-out sets had been read twice, for v1.0 and v1.0.1, so they became dev. An agent
wrote five new transcripts and a second labelled them blind. The labels were committed (`a9fe886`) before the
checker ran. The checker was unchanged, and held-out F1 was 62%, against 77% on the previous round. Precision held
at 75%, and recall fell from 77% to 53%. The largest cause is still a subject the video never mentions, named
inside an otherwise covered title. A smaller one is new: "BEST BEGINNER METHOD" is excused because the video says
"my personal best".

**Decision.** 62% replaces 77% as the published number, in the README too. Three rounds have given 69%, 77% and
62%, so one round is not a precise estimate. The honest summary is about two-thirds F1, with steadier precision
than recall. Item 10 said the fixes carried over, which was true for one round of 89 cases.

## Patterns

- **Make every check able to fail.** Break the thing on purpose once and watch the test go red.
- **Wait for conditions, not time.**
- **Report the held-out number, and write down a miss before deciding whether it may be fixed.**
- **Once its misses have been read, a held-out set is spent.** Measure the next change on new data.
- **Fix what failed on other people's examples, not only your own.**
- **When a rule's numbers look bad, change what you measure only through the rules you set in advance.**
- **Read the provider's reference and policies before promising a feature built on them.**
