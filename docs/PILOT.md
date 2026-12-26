# Running a pilot

The eval in `eval/` measures the promise checker against cases one person wrote and labelled. A pilot
answers what that can't:
- Do real creators get from a transcript to an export?
- Do they edit what's generated?
- When the checker flags a promise, do they fix it or ship it anyway?

## Setup

### Free, from your own computer

```bash
npm run pilot
```

The first run asks for your name and an email address or web page, which creators see on the privacy policy. It
then prints an invite code and starts a second copy of the app at `http://127.0.0.1:3100`. Your own copy on port
3000 can keep running beside it. In pilot mode:

- Every creator needs an account, and nobody can make one without the invite code.
- Creators' work is kept in its own folder next to yours (`<your data folder>-pilot`, or `PILOT_DIR`).
- A checked backup is made at every restart, and daily while it runs. Backups older than 30 days are deleted.
- Only this computer can open it until you make a link.

**Make the link** with [Tailscale Funnel](https://tailscale.com/kb/1223/funnel). It's free for non-commercial use,
and creators don't have to install anything.

1. Install Tailscale on this computer and sign in.
2. Give the computer a neutral name in Tailscale. The name is part of the public address, and it goes into a
   [permanent public record](https://tailscale.com/kb/1153/enabling-https).
3. With the pilot running, enter `tailscale funnel --bg 3100`. The first time, approve Funnel in the browser page
   it opens. It then prints your address, like `https://studio.example-name.ts.net`. A new address can take 10
   minutes to work.
4. Open the address on your phone with Wi-Fi off. Sign up with the invite code, package a video and read
   `/privacy`, all before you invite anyone.

**While the pilot runs:**
- Creators can use it only while this computer is on, awake, online and running `npm run pilot`. Turn off sleep in
  your power settings, or agree on hours with them.
- The link comes back by itself after a restart. The app doesn't: run `npm run pilot` again.
- Keep backups on another disk with `npm run pilot -- --backups D:/createnova-backups`. The default folder is on the
  same disk as the data.
- If the invite code gets out, run `npm run pilot -- --new-invite`. Existing accounts keep working.
- If a creator forgets their password, run `npm run pilot -- --reset-password creator@example.com` in a second
  terminal. The pilot can keep running. It prints a temporary password and signs them out everywhere. First make sure
  the request really comes from them, for example by replying through the chat or email you already use. Send the
  password there, and ask them to change it on their Account page.
- Your `.env` still applies, so with an OpenAI key set, creators' requests are billed to you.

**To stop:** press Ctrl+C, then enter `tailscale funnel reset`. That closes every link Funnel has open on this
computer. When the pilot is over and you have the report, delete the pilot folder and its backups.

### On a server

Run one server with accounts on (see [OPERATIONS.md](OPERATIONS.md) for HTTPS and backups):

```bash
AUTH=on SIGNUP=invite INVITE_CODE=<12+ random characters> npm start
```

### What to ask creators

Give each participant the address and the invite code. Ask them to:
1. Sign up.
2. Tick **Help improve the checker** on their Account page, if they agree.
3. Package the next two or three videos they publish.

The checkbox is off by default. Unticking it removes the account from the next report.

## What the report contains

```bash
npm run pilot-report                          # markdown to stdout
npm run pilot-report -- --out pilot.md --json pilot.json
npm run pilot -- --report --out pilot.md      # for a pilot started with npm run pilot
```

It's safe to run while the server is up. It uses a read-only connection and nothing extra is tracked: the
report is computed from the versions, exports, tests and lessons the app already stores. It covers only
accounts that opted in, plus the built-in local user, whose data belongs to whoever runs the report.
`--no-local` leaves the local user out. Demo projects are excluded.

| Section | What it counts |
| --- | --- |
| How far projects get | Projects started, with a transcript, generated, edited, exported, with a test result recorded |
| Exported options | How many shipped, how many were edited first, median edits before export, median hours to first export and to the first export a Studio test was run on |
| Suggested wording | Per rule: one-click suggestions **offered** and **used**, then whether each was **kept** in the export, **changed** first or never exported |
| The promise checker in use | Per rule: flags raised, then whether each was **fixed by an edit**, **gone in a new take**, **restored away**, **exported anyway** or **still open** |
| Creators' verdicts on flags | Per rule: how many flags creators marked **Fair** or **Not a problem**, creator-judged precision (fair / both), the reasons given, and how many accounts quieted each "check this" rule |
| By video type | Projects, exports, flags and verdicts for **Lesson or review** and for **Vlog, gaming, comedy or Shorts**, side by side, with how many flags creators said were shown on screen |
| Tests and lessons | Finished tests by outcome, lessons saved and linked to briefs |
| Per account | The same totals per account, labelled A1, A2, … |

**It never contains** titles, thumbnail text, transcripts, images, emails, names or ids.
`test/pilot.test.js` checks this: it plants secret strings in an opted-in account and fails if any reaches the
report.

## How the checker section works

Each option's saved versions are immutable. The report reruns the current checker over each version, oldest
first, and follows every flag, keyed by field, rule and the words it matched, until a version without it
appears. How that version was made says what happened:

- **Fixed by an edit.** The creator changed the copy, and the flag went away. This is the best evidence a
  flag was useful.
- **Gone in a new take.** A regeneration replaced the option.
- **Exported anyway.** The flag was on a version that shipped, after the export dialog asked for an
  acknowledgement. This is the best evidence of a false alarm, though it can also be a deliberate choice.

## Verdicts, reasons and quieted rules

Under each warning or error, the inspector asks "Was this right?" with **Fair** and **Not a problem**. After
"Not a problem" a creator can pick why, from a fixed list: it's said in the video but not the transcript, it's
shown on screen, it's fair framing, the checker misread the words, or something else. After three "Not a problem" verdicts on the
same "check this" rule, the flag offers to quiet that rule for their account; quieted flags fold into a
section with **Turn back on**. Rules that block export can't be quieted.

The browser sends a hash of the flag (field, rule, words), never the words. The server stores the hash, the
rule, the verdict and the reason. These are the only checker labels that don't come from its author, so they
are the first thing to read: a rule with low creator-judged precision and "misread" reasons is a checker bug;
one with "said in the video" reasons points at transcript quality instead.

## How to use the results

A rule with a high "exported anyway" share is the first to re-examine. Take those cases to the labelled eval
as **new dev cases**, labelled by someone other than the checker's author if possible, before changing the
rule. That keeps the held-out split honest.

## Limits

- **The current checker replays old versions.** If the rules changed since a version was saved, the
  report shows what today's checker says about it, not what the creator saw at the time.
- **The current transcript is used.** If a creator edited the transcript after generating, earlier
  versions are judged against the new one.
- **"Exported anyway" isn't proof of a false alarm.** Some creators knowingly keep a strong claim.
  Read it with the per-rule counts, and ask the creators.
- **A handful of creators is anecdote, not statistics.** With fewer than about 10 participants, report
  counts, not percentages.
