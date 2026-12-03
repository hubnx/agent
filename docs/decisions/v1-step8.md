# v1 step 8: the launch

Up: [v1-app.md](v1-app.md) › *Built in order*, step 8, and decision 7 (a public launch). What the
launch adds to the app and the repo: the public code, the release and its staged rollout, feedback and "Send the log",
the opt-in daily count, crash reports kept on the computer. Decided 2026-11-18.

## Decided (2026-11-18)

1. **The plan as written.** Kept private.
2. **The website's hosting.** Kept private: the site is its own project, outside this repo.
3. **Crash reports stay on the computer**; only their dates go inside "Send the log" (the reports themselves never
   leave): no Sentry (dropped from v1-app.md › 7 and the privacy page).
4. **The check-in's words**, asked once in the first run, after the first reply, never before; off unless chosen:
   "Help us see whether hubnx Agent is worth building on? Once a day it would send a random number that isn't linked to
   you, its version and whether this is a Mac, Windows or Linux computer. Nothing about you, your files or your
   messages. You can turn it off in Settings." Buttons "Yes, count me" · "No thanks". Settings › About: "Daily count"
   on or off, with the same sentence.
5. **Feedback goes to Hub Nexus's feedback route** (`https://www.hubnx.com/api/feedback`), the app named `surehand`;
   the site's form posts from exactly `https://agent.hubnx.com` (any other origin is refused). A copy run from this
   repo sends dry runs (`?dryRun=1`), which check everything and keep, mail and count nothing.
6. **0.1.0 at 100%**, staging from 0.1.1.
7. **The date.** Kept private.
8. **The code is public from launch**, under AGPL-3.0: one commit of a checked tree, with the design decisions
   (`docs/decisions/`) and the port notes (`docs/port/`).
9. **The README** is for developers too: the home picture at the top, and "For developers" with checkable facts (the
   code's size against OpenClaw's, the asking rule in code, the sandboxes, skills and MCP, the headless command, the
   tests). US spelling ("License") on the site and in the repo.
10. **0.1.0's What's new**, written into `app/src/shared/release-notes.ts` with the version bump at release time:
    "hubnx Agent's first public release: a personal AI agent on your computer that asks before it acts." · "Works with
    your ChatGPT plan, a key from any AI company, or a free AI on your computer." · "Email, calendar, reminders, page
    watching and a morning brief, with a receipt for everything it does." · "Brings over your OpenClaw or Hermes setup,
    or any assistant's memory."

## 1. The website

Kept private: the site is its own project, outside this repo.

## 2. How it's built

- **The public repo**: AGPL-3.0 (`LICENSE`), a README for people (what it is, download, safety, build from source),
  `CONTRIBUTING.md` and a `SECURITY.md`. The contributor agreement is Songbrew's, chosen before launch; until then a
  workflow closes outside pull requests with a kind note (issues stay open). Before it goes public: a secret scan of
  the whole history (gitleaks), nothing private in it (hosting config and secrets never in a public repo), the
  workflows' runs started by hand only.
- **The release**: one script, `app/scripts/release.ts`, in three commands (shaped by step 8's review, release M3–M7):
  - `build [--staging <percent>]`, from a clean tree: the app installed and built from that commit, then every
    system's packages (the Mac's both chips with one feed, signed and notarized; the Windows installer and Linux's,
    built on the Mac; the Store's MSIX on GitHub's Windows machine); an earlier run's folder kept, moved aside;
  - each update file signed (`.sig`) with the release key, over its name and version as well as its bytes, so a
    genuine older installer can't be republished as a newer one; the key's public half is pinned in the repo
    (`app/brand/update-key.pem`), and a key file that doesn't match it is refused;
  - `draft --repo <owner/name> --target <commit>`: the GitHub release as a draft, with the files, the `.sig` files and
    the feeds, tagged at that commit in that repository;
  - `stagingPercentage` in each feed, its flag read strictly before anything is built. The first release goes to
    100%: no copy exists yet. From 0.1.1 the share is named, and `stage --staging <percent> --repo <owner/name>`
    raises it over days, nothing rebuilt, while the reports stay quiet.
- **Electron's Node at 24.22.3 or later** (decision 1): **Electron 45.3.4** (2026-11-17, Node 24.22.3; 45.3.3 was the
  first), allowed though younger than two weeks, as 45.3.2 was, for the Node security release it carries. The core's
  suite passes under it; every proof is run again before release, on each system. Moving to it found a check bug, not
  an Electron one: the calendar check kept a key in the Mac's Keychain (CONTRIBUTING.md › Traps).
- **Feedback and "Send the log"**: the app's form and the site's both post to hubnx.com's `/api/feedback` as
  Songbrew's do (Decided 5). The log goes only when the person presses Send, with keys, addresses and message text
  removed.
- **The opt-in daily check-in**: asked once in the first run, off unless chosen. One request a day to
  `agent.hubnx.com/c` with a random install id, the version and the system, nothing else; counted from the site's
  access log.
- **Crash reports**: dumps kept on the computer (Electron's crash reporter, never uploading); only their dates go
  inside "Send the log" (Decided 3).
- **The 27B gate**: `check-app.ts qwen3.8:27b` once on a Mac (about 18 GB downloaded, removed after), or that tier
  falls back to the 9B (v1-step2.md › Review of 2b, 4). **Passed 2026-11-18** on an Intel Mac's CPU (Xeon W-3245, 16
  cores, 96 GB; Ollama 0.40.16): the schedule set up from the person's own words, its card in 241 s, set up, the
  reply with its receipt, nothing left after Quit; so the strong tier stays `qwen3.8:27b`. The check now gives a model
  of 20B or more 12 minutes a turn, as 4 would have cut this run off by a second.
- **The Store's package**: built with the Store's identity for hubnx Agent, certified before launch day and held
  ("publish manually"), so it goes live at the hour chosen.
- **Proofs**: a release built, its draft's files installed on each system; the update feeds read from GitHub once
  the release is published (GitHub serves drafts' feeds to no one); the check-in counted from a real log line;
  feedback with `?dryRun=1`. Then a fresh review.


## 3. The local AI's speed (decided 2026-11-18)

The 27B gate's run (§ 2) took 241 s to its card on a 16-core Intel CPU, and the 9B 86 s: offered by memory alone, a
"stronger" free AI can read as broken. Decided:

1. **By speed measured on this computer, never by chip names**: the real speed from each local reply, kept per model,
   with whether the model sits in the graphics chip's memory (Ollama's `/api/ps`, `size_vram` above 0).
2. **The stronger AI's offer in the thread** only where the AI runs on a graphics chip and the current one answers
   quickly (10 words a second or more, counted in Ollama's tokens). Otherwise never offered unasked.
3. **Settings › Your AI** lists every tier that fits. Where the AI runs on the processor, each local tier says so:
   "Slow on this computer: about 1½ minutes a reply", and those above it "Slower still: about 4 minutes a reply". The
   person can still choose any of them.
4. **The first run, before any download**: where no graphics chip the AI can use is found, the "This computer" card
   says "On this computer the free AI is slow: a minute or more a reply. Your ChatGPT plan or a key replies in
   seconds." The choice stays.
5. **Never a speed not measured**: the minutes come from this computer's own replies, or, where it has no graphics
   chip the AI can use, from the CPU measurement below.

How:

- **Measured** by a wrapper on the local route's provider, as `withOllamaContext` is (`core/src/models/local-speed.ts`):
  each model call's whole time, from the request to its end, and its speed, the output tokens Ollama reports over that
  whole time. Reading the conversation counts against it: quick on a graphics chip, slow on a processor, so the measure
  errs towards calling a tier slow, never towards offering more (Ollama's own generation timings come only from its
  native API, which hubnx Agent doesn't call). Then `/api/ps` says where that model sits. Kept before the turn ends, so the
  offer under that reply reads it; per model in the data folder (`local-speed.json`, the last five calls), read back
  checked, never sent anywhere, gone with Delete all.
- **"A reply"** is one model call's whole time in a conversation or a schedule's run (a call that gives the AI tools:
  compaction and the handover don't), the median of the last five, as a person waits for each answer.
- **Where it sat** is kept per reply: wholly in the graphics chip's memory, partly (the rest on the processor, about
  as slow), on the processor, or not said. A model's speed is the medians of its replies that sat where its last did.
- **Slow** is a reply of 20 seconds or more on the processor (wholly or partly) or under 10 words a second: a
  6-second reply isn't slow to anyone, whatever ran it (step 8's review, speed 4).
- **"Slower still"** is for a tier stronger than the slow one in use; any other slow tier is "Slow on this computer".
- **Before any reply**, only an Intel Mac is known to have no graphics chip the AI can use (Ollama uses none there;
  the Intel copy run on an Apple chip is still on an Apple chip, asked of macOS); on Windows and Linux nothing is said
  until the first reply is measured. The first run's line shows where a reply is known to take 45 s or more.
- **A tier not yet run here** is judged from the tier in use only, never an older run of another: in use on the
  processor or slow, its time from the CPU measurement (16-core Intel Xeon W-3245, 2026-11-17/18: the light 4B 53 s,
  the balanced 9B 86 s, the strong 27B 241 s) scaled by the tier in use ("about 1½ minutes" on that Xeon becomes about
  2 where the 9B took 120 s); in use quickly on an Apple chip, its words a second scaled by the sizes; otherwise
  nothing, since a bigger tier may not fit a PC's graphics chip and Ollama doesn't say.
- **The stronger AI's offer** (Decided 2, narrowed by step 8's review, speed 1): only on an Apple chip, whose memory
  the graphics chip shares, so what fits the memory fits the chip; after three replies (the first carries the
  model's loading) wholly on it; and only when its words a second, scaled down by the stronger one's size, stay 10 or
  more. A PC with a graphics card can still choose it in Settings, where its speed shows once it has run.
- **Proven**: the wrapper's times and speed on a fake clock; where the model sits from a stand-in `/api/ps`; each
  sentence for each state; the first run's line only where no graphics chip is known; the offer only on a fast
  graphics chip. The first-run check's stand-in Ollama answers `/api/ps` both ways.
- **Built 2026-11-18**: 11 tests of the measure, the record and each case; the words' 2; the first-run check's two
  passes (a graphics chip: the offer; the processor: none, and Settings' lines), with the "slow here" line on this
  Intel Mac.
