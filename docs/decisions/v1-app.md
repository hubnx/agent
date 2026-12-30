# v1: the installable app (decided 2026-11-14)

v1: the app for Mac, Windows and Linux, with Sign in with ChatGPT,
Telegram, schedules, skills, imports and updates that roll back, **public from its first release: no private beta**
(decided 2026-11-14), as Songbrew launched. The research behind it covered how Claude Desktop,
ChatGPT, LM Studio, Jan, Msty, Ollama, OpenClaw and Hermes ship, update and onboard, and what their users complain
about.

## Decided

1. **Electron, with hubnx Agent's core in a `utilityProcess`.** Songbrew already ships Electron on all three systems:
   a notarized dmg, NSIS, MSIX, AppImage and deb, and electron-updater from its own site. One way across the apps:
   v1 reuses that packaging and its updater rather than starting a second.
   - Electron 45 carries Node 24.22: zstd decompression, `node:sqlite` with full-text search and type stripping all
     work in it (checked 2026-11-14). The app is on 45.3.2, the newest (Node 24.22.2).
   - **Launch gate: an Electron whose Node is 24.22.3 or later** (decided 2026-11-14): Node's security
     release of 2026-11-10 fixed 16 CVEs, two in its HTTPS client, which every model call uses. No stable Electron
     carries it yet (releases.electronjs.org, 2026-11-14: 45.3.2 and 44.11.3 have 24.22.2); move to the first that
     does. The command already runs on 24.22.3 (pnpm fetches the newest Node 24).
   - Tauri would still have to carry Node for the core, losing most of its size advantage, and would add a Rust
     shell and three different webviews.
   - A thin native shell would mean a tray app per system and an updater of our own.
2. **Signing.**
   - **Mac**: Developer ID and notarization.
   - **Windows**: the Microsoft Store listing, public from the first
     release: the Store signs the package, so nobody sees SmartScreen's warning, as with Songbrew. It waits on
     commands being shown to work inside MSIX, which redirects child processes' AppData. The site also offers an
     unsigned per-user installer, saying plainly what SmartScreen shows and why. Trap: Smart App Control blocks
     unsigned apps outright, so the Store copy is the one recommended. Artifact Signing only if the unsigned
     installer's warning turns people away.
   - **Linux**: `.deb` first, since it can install bubblewrap and the AppArmor profile Ubuntu 24.04 needs for the
     sandbox; AppImage second.
3. **Updates that roll back, as no surveyed app does from inside itself.** electron-updater, in a staged rollout.
   - "Rollback" means re-publishing the last good build under a higher version number.
   - The data folder is snapshotted before any migration, and the previous installer kept, behind a "Go back"
     button.
   - An update never restarts over running work: the top complaint about Claude Desktop.
4. **The sandbox on every system.**
   - Mac and Linux keep `@anthropic-ai/sandbox-runtime`.
   - Windows uses Microsoft's MXC: MIT-licensed, generally available since 2026-10-07, with a Node SDK and no
     admin prompt per launch. It needs Windows 11 24H2 or later with the August 2026 update (Node and git in it, the
     October update). Step 7's plan and research: [v1-step7.md](v1-step7.md).
   - Elsewhere on Windows, commands are refused with the reason, as today. `sandbox-runtime`'s Windows support is
     alpha and needs an admin prompt and a local user account.
   - Trap: MXC isn't supported on Windows Server, so GitHub's `windows-2025` runner can't test it;
     `windows-11-arm` meets MXC's floor (v1-step7.md › The test question).
5. **Keys in the app.** Electron's `safeStorage` protects keys from other programs on macOS only.
   - **Windows**: any program of the same user can decrypt them (DPAPI). This is said in the app, and recorded as
     debt.
   - **Linux**: with no secret service running, `safeStorage` falls back to a fixed password. hubnx Agent then
     refuses to store a key, saying how to start one; it never uses the fallback.
6. **Download to a first reply in the app, then everything else** (decided 2026-11-14). The
   app's own chat window is the first surface; Telegram is second and optional, since BotFather is where people
   who aren't engineers drop off (Telegram after the first working chat, as Msty does:
   [its setup](https://docs.msty.ai/claw/setup), read 2026-11-13).
   - Choose a model (Sign in with ChatGPT, a key, or a local model), then the first reply, in the app's window.
     Requirement: from first open to first reply in under 3 minutes with Sign in with ChatGPT (step 2's proof).
   - Approval cards, the log, schedules and imports live in that same window.
   - Then "reach it from your phone": Telegram, by the bot's token and pairing by a QR code on the screen.
   - **One conversation across the window and Telegram** (decided 2026-11-14): the window shows
     the whole thread; a reply goes to the channel its message came from and always shows in the window; a
     schedule's message shows in the window and, once Telegram is paired, also goes there ("Tell me on my phone",
     on after pairing). A card answered on either side is step 3.
   - **Quiet at night** (decided 2026-11-14): from 22:00 to 07:00 in the person's time zone, a
     schedule's messages and cards reach Telegram on time but silently (the Bot API's `disable_notification`);
     a reply in a turn the person started buzzes, since they're awake and waiting. Why: a check can fire at any
     hour, and a 3 a.m. buzz is how people turn the phone side off for good. The hours become a setting in
     step 2's screens.
   - **Except at an hour the person chose** (decided 2026-12-29, 0.3.1): a reminder, brief or check set for 6:30 makes
     its sound at 6:30, quiet hours or not, on this computer, Telegram and Discord. Silent there still: one that comes
     every so many minutes, one more than two minutes late, a brief whose answer took over 15, one run by hand, and a
     schedule's own trouble. Why: "wake me at 6:30" is the person's own word on that hour, and a pill reminder nobody
     hears is one missed.
   - Imports are offered (OpenClaw, Hermes, ChatGPT, an assistant's memory), the preview as a checklist screen.
   - It runs in the background (a menu-bar or tray icon, starting at login once the person turns it on), each
     system's permission prompt explained before it appears.
   - **The menu-bar menu** (decided 2026-11-14): Open hubnx Agent · a status line · Stop · Quit.
     - The status line reads "Waiting for your yes (2)", "Working: <the task in a few words>" or "Idle"; the
       waiting line opens the window at that card.
     - Stop works only while something is working.
     - The icon changes while a yes waits; with the window closed, a system notification says so once per card,
       its permission explained before macOS asks.
     - Why: the product is "asks first", and a yes nobody sees stalls the agent silently.
   - **A notice for each reminder, brief and watch** (decided 2026-12-29, 0.3.1; `electron/notifications.ts`), whether
     the window is open or closed: the schedule's name, then its words, cut to a banner's length; pressing it opens the
     conversation. The yes to a schedule's card turns notices on, so macOS asks its question then, never first at the
     reminder's own time; after "Not now" they stay off until the person turns them on. One the system refuses is
     tried again after 20 seconds, 1 and 3 minutes, since macOS refuses the first while its question is still open. On
     Windows the app says its own id, the one on its Start-menu entry, or the first notice can be lost.
7. **A public launch.**
   - **The code**: the repo goes public at launch under **AGPL-3.0** (decided 2026-11-14, as Songbrew), with a
     contributor agreement for outside code; the name's trademark is not filed, as far as is known (2026-11-19).
     - Why: anyone may use and change the code, but whoever ships a changed copy or runs one as an online
       service must publish it under the same license, so nobody can take it closed or host it without giving
       back; MIT allows both.
     - AGPL can later be relaxed to MIT (the contributor agreement keeps every line ours to relicense); an MIT
       release can never be taken back.
     - Only we could license it to a company for a closed product.
     - What it uses fits: OpenClaw's MIT code (its notice kept, `LICENSES/openclaw-MIT.txt`) and MIT, ISC and
       Apache-2.0 libraries.
     - The cost: the field (OpenClaw, Hermes, nanobot) is MIT, and some companies avoid AGPL; hubnx Agent's users
       are people, not companies building it in.
   - **Downloads**: from `agent.hubnx.com/download/` and the public
     repo's releases; and the Microsoft Store.
   - **Feedback**: a form and a "Send the log" button.
   - **Crash reports**: kept on the computer, sent only inside "Send the log" (v1-step8.md › Decided 3; Sentry dropped).
   - **The daily count** (opt-in): counts who still uses it, from the site host's log (v1-step8.md › Decided 4).

8. **Receipts, and cost people can read** (decided 2026-11-14). The top complaint on every platform is "it says it
   did the job, and didn't"; the second, "the usage meter doesn't add up". And n8n's Nod (v0.7.x, 2026-11-12) now
   ships asks first, approval cards and a $200 default limit.
   - Under every reply in a turn that acted, a receipt built from the log, never from the model's words: each action
     done, each one not done (a no, no answer in time), each failure, and "may have run" for one that started and
     whose result is unknown. A turn that only read has none.
   - It names the cost and who paid: "used your ChatGPT plan, $0 extra", or "$0.03, $4.10 of your $20 this month".
   - Built in step 1, for the window and Telegram alike; step 2's first run teaches it once; step 3 adds a month view.
9. **Email and calendar in v1** (decided 2026-11-14): email is job 2 by the evidence, calendar completes
   the morning brief.
   - Email: read, search, summarize and draft; send only after a yes, the card showing the exact recipients, subject
     and text. IMAP and SMTP with an app password (Gmail, iCloud, Yahoo, Fastmail): the screen opens the provider's
     app-password page and has one field. Every message is outside content. Not in v1: Gmail's OAuth (a restricted
     scope needing a paid assessment), Outlook and Microsoft accounts (after v1).
   - Calendar: read-only, from the calendar's private ICS address (Google, iCloud and Outlook all give one); writing
     events waits.
10. **Starter jobs in step 2's first run**, none needing an account: a morning brief at 07:30 (weather, headlines on
    chosen topics, the day once a calendar is connected), watch a page or a price, remind me, research and compare
    with sources, remember this; and "what can you do?" answered with two or three offers from what's connected.
11. **Not in v1: a browser that acts on logged-in sites** (shopping is Muse's top use, by Meta's Q3 call,
    2026-10-21; United bars agents from booking since 2026-11-12). v1 finds and compares; buying and booking are
    researched after v1.

## Built in order

What each step's screens show: [v1-screens.md](v1-screens.md).
Step 2's plan, its parts and open calls: [v1-step2.md](v1-step2.md).

| Step | What | Proof |
|---|---|---|
| 1 | The app shell on Mac: Electron (Songbrew's stack: electron-builder, Vite, plain TypeScript screens, Playwright), the core in a `utilityProcess`, the chat window as the first surface through an app channel beside Telegram's, the tray, closing cleanly; the approval card and receipts (decision 8, v1-screens.md › Step 1) | The core's tests pass inside the app; a turn on Ollama runs through the window with a card answered there; it quits without leaving a process; screenshots at every width, both themes |
| 2 | Settings and keys in the app (`safeStorage`), the first-run screens with the starter jobs (decision 10), Sign in with ChatGPT | A fresh profile goes from first open to a first reply in under 3 minutes with Sign in with ChatGPT, timed; every device size, both themes (the clarity check) |
| 3 | Telegram pairing by QR, the log and schedules screens | Pairing against the stand-in Bot API from the screen; a card answered in the app or on Telegram |
| 4 | Imports as screens: the preview as a checklist, apply, undo; the Memory screen beside them (every line, who wrote it, edit, forget, undo) | The real OpenClaw install's folder imported through the screens, everything accounted for; a line forgotten and its change undone |
| 5 | Email and calendar (decision 9): reading, searching, summarizing and drafting by IMAP, sending by SMTP after a yes, the app password kept in `safeStorage`; the calendar read from its ICS address. After imports because it needs step 2's key storage and step 3's screens; before packaging, so the first packaged build has it. About a week (3–5 days to read, 1–2 to send, 1–2 for the calendar) | Against stand-in IMAP and SMTP servers and an ICS file on this computer: a message read as outside content, a draft, a send asked with the exact recipients, subject and text, today's events in the morning brief |
| 6 | Packaging and updates: Mac dmg (notarized), Linux deb and AppImage, Windows NSIS; electron-updater, the snapshot and "Go back". From Songbrew, whose release path this reuses: the Store copy skips the updater, so its updates are the Store's, and "Go back" there is the data folder's snapshot before a migration; the Mac App Store refuses self-updating apps and downloaded code, so it isn't our route (Developer ID is); the MSIX is built on GitHub's Windows runner; packages go to a draft release (GitHub's artifact storage refused 187 MB); Squirrel asks for an admin password when a script opens the app; `ELECTRON_RUN_AS_NODE` leaks from VS Code's terminal; pnpm's `allowBuilds` | On GitHub's runners: each package installs, starts, updates to a newer build and goes back |
| 7 | The Windows sandbox (MXC): [v1-step7.md](v1-step7.md) | A command sandboxed on Windows 11, and refused with the reason where MXC can't run |
| 8 | The launch ([v1-step8.md](v1-step8.md)): the public repo (AGPL-3.0, the contributor agreement), the download page or releases, the Microsoft Store listing, feedback, crash reports (opt-in), the daily check-in (opt-in), the launch posts; Electron's Node at 24.22.3 or later (decision 1); the privacy page says what each service sees (MET Norway logs each forecast request's IP address and coordinates in Oslo: v1-step2.md › 2c); **launch gate**: the strong local tier (`qwen3.8:27b`) passes the window's own turn (`app/scripts/check-app.ts qwen3.8:27b`, once, then removed), or that tier falls back to the 9B (v1-step2.md › Review of 2b, 4); the contributor agreement, the same as Songbrew's (*to come*); the support address `agent@hubnx.com` on the privacy and about pages and in MET Norway's User-Agent; hubnx Agent added to Hub Nexus's app list before "Send the log" and the feedback form post to hubnx.com; the release step signs each update file with the release's key, uploads its `.sig` beside it and writes the staged rollout's `stagingPercentage` into each feed (v1-step6.md › 4) | Anyone can install from one link or the Store; the launch check's number can be read |

## Step 1's review (2026-11-14), and what changed

A separate reviewer, given the code of the app's shell and the running hubnx Agent (not this file's conclusions),
found 13 faults, 10 shown by probes. All are fixed, each test named after its finding (`core/src/running/running.test.ts`,
`conversation.test.ts`, `core/src/channels/app/app.test.ts`, `app/scripts/check-window.ts`). What held: the window's
isolation, untrusted text shown only as text, links shown in full, the bridge, the lock, the status counts.

| Found | Now |
|---|---|
| After the core restarted or died, the window kept its dead port: typed text vanished; two "Try again" started two cores | The main process tells the window, which refuses requests at once (the text stays) and reconnects to each new core; one core at a time |
| An overdue schedule plus a channel failing to start hung the start for ever | A failed start rejects what the schedule waits on |
| A burst of forwarded messages lost all after the second | Each waits for no turn to run, then takes its own |
| A turn failing with an error ended the command's process | The turn's copied promise is marked handled |
| A message sent while `/new` opened the next conversation ran in the old one, beyond /stop and Quit; the window's New conversation skipped the closing check | Messages wait for the switch; the button goes through the same door as a message |
| Quit while a message was being shown elsewhere started a turn nothing stopped | Closing is checked again after each wait |
| A card asked while the window loaded its thread vanished, or read as closed | Which cards wait is asked after reading; the window applies what arrived while loading |
| Any string from the window ended a card as the person's no | Only a card's own choices are taken |
| After Quit a waiting card read "no longer needed" | Channels hear that hubnx Agent is closing first, and say so |
| check-app's "no process left" couldn't see the core | It finds the core by its service name and Electron folder, and checks it can see it while it runs |
| A "yes" typed on one channel while a card waited on another reached the model | One guard, in the conversation, for every channel |
| A card that came while the window was open never notified once it closed | The window's closing notifies each card still waiting |
| Unused parts of the running hubnx Agent's surface | Removed |

## Costs

Kept private.
