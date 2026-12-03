# v1 step 3: Telegram in the app, the log, schedules, spending, staying awake, your assistant

What step 3's screens show is decided in [v1-screens.md](v1-screens.md) › Step 3 (and its "Your assistant"), with two
debt rows: a Telegram card too long to show whole gets "Show all", and "Ask me again" on Telegram. This file is how
it's built, and the calls made on how. Started 2026-11-17.

## In two halves

| Half | What | Screens reviewed |
|---|---|---|
| 3a | Telegram in the app: connecting a bot and pairing it by a QR code, hubnx Agent running on both channels, cards answered on either; the log, "Waiting for you" pinned | When 3a lands |
| 3b | Schedules (the screen, one card to set up, "Check only", "Did nothing"); spending (the card's cost past a tenth of what's left, "Finish just this task, up to $1 more"); awake while working and for schedules; Telegram's one-line receipt, "Show all", "Ask me again"; your assistant (name, picture, tone) | With step 3's review |

## 3a: Telegram in the app

- **Where**: Settings › Telegram. Not connected: what it's for in one line, and "Connect Telegram".
- **Connecting** (one screen, the steps in order): 1. "Open BotFather" (t.me/BotFather, in the browser or Telegram),
  send `/newbot` and answer its two questions; 2. paste the token it gives (a password field, kept like a key: in
  the app's key store, never shown again); "Connect" checks it with Telegram (`getMe`) before keeping it.
- **Pairing**: a QR code of the one-use link (`t.me/<bot>?start=<code>`, ten minutes) with the link under it, "Scan
  it with your phone's camera, or open the link in Telegram"; its expiry as a clock time; the screen says "Paired with
  @bot" once the person presses Start. Wrong codes past the limit cancel it (the channel's rule), said plainly, with
  "New link". The same code path as the headless command's (`telegramState` › newPairing).
- **Running**: once a token is kept, the running hubnx Agent has Telegram beside the window (`telegramChannelMaker`), so
  a card can be answered on either and settles on both (step 1's conversation already does this).
- **Disconnect**: removes the token and the pairing; the bot itself stays the person's, in BotFather.
- **For the checks**: a stand-in Bot API (`core/src/channels/telegram/stand-in.ts`) through a check-only address
  (`SUREHAND_TELEGRAM_BASE`), honored only unpackaged like the others (`app/electron/check-run.ts`).

Calls on how:
- **The QR code** is drawn in the window by `uqr` (MIT, no dependencies, unjs, 2026-04), behind one module
  (`app/src/window/qr.ts`).
- **Pairing state** is read by the window every two seconds while the QR shows (the pairing lives in the channel's
  state file), so nothing new crosses the core's protocol for it.

## 3a: the log

- **Where**: a "Log" button in the header beside Settings, opening a sheet like Settings (full window on a phone).
- **What**: "Waiting for you" pinned on top (each waiting card, with Open); then today's rows, newest first, from
  the log's events in fixed words (`core/src/agent/activity.ts`, already Telegram's `/log`), each with its effect,
  cost, undo status and source; "Earlier" loads the days before. A row jumps to its place in the conversation.
- **From where**: the current conversation and the schedules' runs, in one list.

## 3a, built (2026-11-17)

- Telegram in the app as planned (`app/src/window/telegram-view.ts`, `app/core/main.ts` › telegramConnect), proven by
  `app/scripts/check-telegram.ts` against the stand-in Bot API: a mistyped token refused, the token checked with
  Telegram before it's kept, the QR code, paired once the person presses Start, a card from a Telegram message settled
  in the window by Telegram's yes, the reply on Telegram, Disconnect.
- **A card goes to every channel** (`core/src/running/ask-everywhere.ts`): the turn's own with a sound, the others
  quietly; the first answer wins and the others end with it (`Channel` › answeredElsewhere), never as withdrawn; what
  comes of it settles the card everywhere it was shown (`card-outcomes.ts`). A schedule's card the same, silent at
  night. Before this, a card went only to the turn's own channel.
- The Log (`app/src/window/log-view.ts`, `core/src/running/log.ts`): "Waiting for you" pinned with Open; a day's rows
  newest first, whose each is ("Your conversation", the schedule's name, its own instruction as "Asked"), a done step
  that can't be undone marked so; a row jumps to its place in the conversation; "Earlier", a day at a time, 90 days.
- Screens: `13-log`, `14-telegram-connect`, `15-telegram-pairing`, `16-telegram-paired`.

## 3a's review (2026-11-17)

Pairing and cards on either channel passed. To fix:
- **The Log, one row per request**: "You: 'Remind me…'" or "Your schedule 'Water' asked: …", the cost of all its AI
  calls summed on that row; under it only what the person cares about (actions done, cards and their answers,
  failures, searches); no row for the AI's own steps ("Worked out 1 next step"); the step-by-step detail one click
  deeper ("Details"), never on the list.
- **One set of marks everywhere**, the receipts': ✓ done, ✗ not done or refused, ⚠ may have happened or failed, a clock
  for waiting.
- **Where a card was answered, shown** (changing an earlier call): "Set up · answered on Telegram", "Sent ·
  answered in the app", on both copies, when the card went to more than one channel: a trust signal if someone else
  answers from the person's phone or with their bot token.
- Agreed: the Log as a header sheet; "Keep this computer awake for schedules" as idle-sleep prevention only.

Fixed (2026-11-17), each with its test:
- **The Log by request** (`core/src/running/log.ts`, `log.test.ts`): a request is the person's message or a schedule's
  run, with what came just before it (a switch of AI, a summary). Its lines are the receipt's (`agent/receipt.ts` ›
  actionOutcomes: calls that only look are left off) with the person's answer ("· you said yes") and "can't be
  undone", then failures (the AI's calls, the turn, the log) and searches; every step under "Details". A call with no
  result is said as it is: "Waiting for your answer" (its card waits now: `status.ts` › waitingCalls), "Under way" (the
  current conversation's last request, or a schedule's run still open), else "May have partly happened" (an earlier
  conversation, or a run a crash cut off).
- **One set of marks** (`core/src/agent/marks.ts`): ✓ ✗ ⚠ and ◷ (a text character, not an emoji, so it reads the same
  in Telegram and the window). A receipt's "failed" is now ⚠, not ✗: a failure may have partly happened.
- **Where a card was answered** (`running/ask-everywhere.ts`, both channels): "· answered on Telegram" / "· answered in
  the app" on every copy when more than one channel showed it; a channel that can't ask now (Telegram not paired)
  isn't counted. Found on the way: a Telegram copy still being sent when the window answered ended as "stopped before
  you answered", and missed its outcome; it now ends with the answer and what came of it (`running.test.ts`).
- A schedule's run that doesn't use the AI (a reminder) has no session: the Log reads those from the schedules' own
  records (3b, item 6).
- Proof: `check-telegram.ts` (both copies say "answered on Telegram"); screens `13-log` (waiting) and `13-log-done`
  (done, Details open).

## 3b: what follows

Planned with 3a's screens: the schedules screen's actions are the person's own (pause, resume, delete with a
confirmation, "Check only", "Run now"), so they don't ask a card; "Keep this computer awake for schedules" holds idle
sleep off while it's on (Electron's power-save blocker), since an app can't wake a sleeping Mac without an
administrator's `pmset`.

The review of the schedules (2026-11-17): passed, with two calls, built the same day:
- **Header words**: Schedules · Log · Settings show icon and word from tablet width up, the icon alone on a phone
  (tooltip and label name it). A clock beside a list didn't say which was which.
- **A zone only when it differs** (changing an earlier call): "(Lisbon time)" only when the schedule's zone isn't
  the computer's now (`schedules/zoned.ts` › zoneNote), on the card, the sheet, the Log and Telegram. The computer's
  zone is read from `/etc/localtime` each time (`running/system-zone.ts`): Node reads it once at start, so after a
  trip, a copy of hubnx Agent left running would still think it was at home.

## 3b: schedules (built in this order)

1. **One module for looking after schedules** (`core/src/schedules/manage.ts`): list (each schedule as the screen and
   the chat say it: its sentence, next run or why it's paused, last run, quiet checks today, this month's spending),
   pause, resume, delete, run now, check only. `manage_schedules` and `set_schedule`'s resume use it, so the chat and
   the screen can't say a schedule differently.
2. **The Schedules sheet**: a header button beside Log and Settings, a sheet like theirs. Each schedule: its name and
   sentence, its state ("Next: today at 5:00 PM", "Paused by you", "Paused after failures: …", "Paused until next
   month: it reached its limit"), its last run, its time zone when it isn't the person's; Pause or Resume, Run now,
   Check only (a schedule with a page or feed to check), Delete with a confirmation in place ("Its record stays in
   hubnx Agent's folder"). None asks a card: the person is the one acting. Nothing yet: one line with an example to ask.
3. **Check only**: the schedule's check, once, now: what it would find, or "nothing new", or why it failed. No AI
   call, no action, and what it saw isn't kept, so the next real run still finds it.
4. **"Did nothing"**: a run that used the AI, did nothing and said nothing tells the person "<name> ran and did
   nothing" in fixed words, and its last run says "did nothing" (a silent run is otherwise a run that seems lost).
5. **The setup card**: the sentence, its time zone, and its next three runs as times ("Next: today 5:00 PM, tomorrow
   5:00 PM, Thu 5:00 PM").
6. **The Log** gets a schedule's runs that didn't use the AI from the schedules' own records (3a's gap).

Built so far (2026-11-17): all six. The sheet (`app/src/window/schedules-view.ts`) is proven by `check-schedules.ts`
(7 passes) and shot as `17-schedules` and `17-schedules-delete`. Check only times out by the check's own limit.
"Did nothing" (`agent/schedule-runs.ts`, `schedules/runner.ts`): a run with neither words nor a step was counted as a
failure before ("The AI finished without saying anything"), so three in a row paused the schedule; now it's a done
run. One that took steps but said nothing sends what it did, from the log, instead of a message with only its name.
The card's next runs: `schedules/timing.ts` › nextRunsWords, on set up, change and resume, not on "Run now".
The Log's runs from the records (`running/log.ts` › scheduleRunRows): told, failed, cut off, still running, and the runs
missed while the computer was off or asleep; a record past 1 MB moves to `archive/`, and runs before that aren't read.

## 3b: spending (built 2026-11-17)

- **At the cap, "Finish just this task, up to $1 more"**: when the month's cap refuses a call in the person's
  conversation, a card asks on every channel ("Your monthly cap of $20.00 is reached" · "$19.96 spent this month" ·
  "After this task, your cap holds again"; Finish just this task, up to $1 more · Stop here). Yes lets the task spend up
  to $1 past what had been spent (`safety/spend.ts` › taskAllowance), and the refused call is made again; the allowance
  lapses when the turn ends, however it ends (`agent/session.ts`). Asked once a turn; past the $1, the refusal says
  so ("This task has used the $1 more you allowed…") and isn't asked again. The answer is in the log as an approval
  (tool `spending_cap`), so the Log shows it. Never for a schedule's run: nobody's watching, and it has its own limit.
- **A card names what the AI's next step could cost** when one reply's worst case (the last call's reserve, the best
  guess at the next) is over a tenth of what's left this month: "The AI's next step could cost up to 40¢, of the
  $3.10 left this month", in whole cents, the worst case rounded up and what's left down (`running/start.ts` ›
  spendingNote, `agent/guard.ts`). Only where calls cost money per use.
- **The review of spending** (2026-11-17): passed, with two additions, built the same day. The cap card
  says when the cap resets, as a date ("Resets on 1 December", the date style runs' times use), and links to Settings
  at the limit ("Change the cap", a link under the buttons, not a third answer; on Telegram, a line saying the cap is
  changed in Settings on the computer). And the month now turns at midnight in the person's zone, not UTC
  (`schedules/zoned.ts` › spendingMonth): the spending record, `/cost`'s today, the headless command's status and a
  schedule's monthly limit all use it. The limit had to move with the record: west of UTC, a schedule paused for its
  limit would have woken when UTC's month turned, been refused by the record still in the old month, and paused again
  for the whole next month.
- **Dates follow the computer's region** (2026-11-17, after "Resets on 1 December"): "December 1"
  in the US, "1 December" in the UK and most of Europe, as times follow its 12/24-hour setting. One function writes a
  date (`schedules/timing.ts` › dateWords); the app reads the region as it starts and hands it to the core, as it does
  the clock (`app/electron/clock.ts` › systemDateOrder), and the headless command uses its locale. So a region changed
  while hubnx Agent runs shows from its next start, as the clock's switch does. The Log's earlier days are headed in words
  ("Monday, November 16"), no longer as "2026-11-16". Proven by `check-clock.ts`: both orders, each region given to its
  launch alone (`-AppleLocale`).
- Proof: `agent/spending.test.ts` (the allowance, asked once, the retry, the log line, the lapse, the card's line) and
  two `running.test.ts` cases through the window. The cap card is the ordinary card view; its picture waits for a
  priced stand-in route in the checks (the scripted stand-in runs on LM Studio, which costs nothing).

## 3b: staying awake (built 2026-11-17)

- **While working** (`app/electron/awake.ts`): while the core says it's working or waiting on the person (a turn, a
  schedule's run, a card), the app holds Electron's power-save blocker of the kind that keeps the system up and lets
  the display sleep, and lets go when the core is idle. No switch. Settings › Staying awake says so in one line, with
  "Closing a laptop's lid or choosing Sleep still puts it to sleep".
- **"Keep this computer awake for schedules"**: off by default; while on, the blocker is held as long as hubnx Agent is
  open (an app can't wake a sleeping Mac at a schedule's time without an administrator's `pmset`, so holding it is the
  only way to be up then). Its help says it uses more battery and that a closed lid still sleeps. Kept in the app's
  preferences (`app/electron/preferences.ts`).
- **On battery, a waiting card holds it 15 minutes at most** (2026-11-17): plugged in, the whole
  wait; work under way, and the switch, hold either way (`app/electron/awake-rule.ts`, tested apart from Electron). A
  schedule's card can wait two hours at night, and if the computer sleeps it still ends safely ("your computer was
  asleep", with "Ask me again"). Work wins over waiting (2026-11-17): the core's waiting status says
  when a task works beside the cards (`running/status.ts` › alsoWorking: every card holds up the one task that asked
  it, "Ask me again" included), so a schedule's run beside a conversation's card is held as work, never let sleep
  mid-run.
- Proof: `check-schedules.ts` reads macOS's own report (`pmset -g assertions`, which changes nothing): hubnx Agent listed
  while a card waits, not once the work is done, and listed while the switch is on, not once it's off (12 passes).
  macOS lists the hold per process as `NoIdleSleepAssertion`, system-wide as `PreventUserIdleSystemSleep`.

## 3b: Telegram (built 2026-11-17)

- **One-line receipt** (`channels/channel.ts` › receiptOneLine): "✓ Did: sent an email to Ann, set up the schedule
  “Water” · ✗ Not sent: an email to Bo (you said no) · 2¢": the done steps in one list, three by name then "and N
  more", each step not done or unsure with its reason, then the cost. The window keeps the full list.
- **"Show all"** (a debt row, closed): a card whose content is past 3,000 characters shows its start, says
  "This is its start: Show all sends the rest, then you can say yes", and offers only Show all and the no; Show all
  sends the whole content in messages of its own, then the card offers its yes. A yes tapped before counts for nothing.
- **"Ask me again"** (a debt row, closed): a Telegram card settled as "no answer by …" carries the button
  (a short token in its data, Telegram allowing 64 bytes); a tap asks again through the same path as the window's,
  a fresh card for the same call. Used once; after a restart the button says the card has expired. `ChannelMaker`
  passes `askAgain` to a channel beside `answer`.
- Proof: `channels/telegram/telegram.test.ts` (Show all, Ask me again), `channels/receipt-line.test.ts`, and
  `running.test.ts` (the receipt on Telegram, Ask me again end to end).

## 3b: your assistant (plan, 2026-11-17; reviewed before building)

What it is: v1-screens.md › Step 3 › "Your assistant". How, in order:
1. **Where it's kept**: hubnx Agent's settings (`running/settings.ts`), so the app, Telegram and the headless command
   share it: `assistant: { name, picture, tone }`. `name` defaults to "hubnx Agent" (1–40 characters, no line breaks);
   `picture` is one of the drawn ones by id, or the person's own image, copied into the data folder
   (`assistant/picture.png`, made square and at most 256 px by the app, never read from where it was picked); `tone` is
   which preset was last applied, or "edited".
2. **The drawn pictures**: eight simple SVGs in the app's style (`app/brand/assistants/*.svg`): flat shapes on the
   brand's green and three neutral grounds, no faces that read as a real person, each named for a screen reader.
3. **How it talks**: three presets (Plain and brief · Warm · Detailed), each a short block of plain sentences written
   into SOUL.md between two marker lines, so the person's own lines in SOUL.md stay as they are; "Edit" opens SOUL.md
   itself (hubnx Agent's folder, the default editor). A SOUL.md whose block was edited by hand shows "Edited by you" and a
   preset asks before replacing it.
4. **Where it shows**: the window draws the picture beside its replies (24 px) and the name in the thread's labels;
   the system prompt says the name; the empty window's heading uses it. Telegram: at pairing, and when the name
   changes, `setMyName` sets the bot's name; the Bot API can't set a bot's picture, so Settings shows a one-line
   BotFather tip (`/setuserpic`) with the chosen picture ready to save.
5. **Suggestions from imports**: OpenClaw's IDENTITY.md (name, emoji) and Hermes's persona become a suggested choice
   in Settings ("From OpenClaw: “Jarvis” · Use it"), never applied by themselves.
6. **Not in the first run**: offered in Settings › Your assistant; "what can you do?" mentions it in one line.
7. **Proof**: tests for the settings and the SOUL.md block (the person's lines kept, an edited block not overwritten
   without asking); a check through the window (choose a name and a drawn picture, apply a tone, see them beside a
   reply; the bot's name set on the Telegram stand-in); screens at four sizes, both themes.

## 3b: your assistant, built (2026-11-17)

As planned, with a rule for the name (2026-11-17): the chosen name only where the assistant speaks
in the conversation (the empty window's heading, the message box, the picture beside replies and its alt text, the
fresh-start line, the stronger-AI offer, "what can you do?"); "hubnx Agent" for the app and its rules (the window title,
the menu bar, Settings' headings, notifications, the asking rules); cards and receipts keep their fixed words. In the
window one module holds the name and picture (`app/src/window/assistant.ts`) and `words.assistant` marks every string
that takes it; every other string is the app's.
- Core: `running/assistant.ts` (the choices, the SOUL.md block, a hand edit asked about), `memory/files.ts` ›
  personaBlockOf / writePersonaBlock (the block between two marker lines, under the memory lock), Telegram's
  `getMyName`/`setMyName` (the bot renamed at each start and on a change, only once the person chose a name, so
  BotFather's name stays otherwise), `imports/suggested-name.ts` (OpenClaw's IDENTITY.md "- Name:" line). The
  prompt now says the app is hubnx Agent and the assistant is called hubnx Agent unless SOUL.md names it.
- App: Settings › Your assistant (`app/src/window/assistant-view.ts`), eight drawn pictures
  (`app/brand/assistants/`), the person's own picture made 256 px square in the main process
  (`app/electron/assistant-picture.ts`), the picture saved as a 512 px PNG for BotFather, Edit SOUL.md.
- A check run gives a picture and a folder to save into (`SUREHAND_PICTURE_FOR_THIS_RUN`,
  `SUREHAND_SAVE_TO_FOR_THIS_RUN`, unpackaged only) instead of the system's dialogs, which would take the screen; Edit
  SOUL.md doesn't open an editor in a check.
- Not built: Hermes keeps no name, so only OpenClaw's is offered; Hermes's persona stays with the import (step 4's
  screen).
- Proof: `running/assistant.test.ts`, `imports/suggested-name.test.ts`, a `running.test.ts` case (the bot renamed),
  `check-assistant.ts` (13 passes), screens `18-assistant`.

## Step 3's fresh review (2026-11-17)

Three reviewers given the code, not the build's conclusions: the app (23: 1 high, 6 medium, 16 low), Telegram (14: 2
high, 5 medium, 7 low), the core (16: 2 high, 3 medium, 11 low). Each finding checked against the code before it's
fixed; each fix names its finding in its test or comment ("step 3's review, app 1"). Also from the review's own looks: Show all cut words mid-way (split at
line breaks, then sentence ends, then word boundaries), and the AI's own malformed attempts showed in receipts
(Details only; "⚠ Couldn't …" if it never got it right); and a layout rule: on a phone a pair of
answer buttons stacks at the full width, the same size, one CSS rule for every pair.

Status (updated as fixed): all 23 of the app review fixed (app 1, 2, 18, 22 with tests in `running.test.ts` and `assistant.test.ts`; app 4 and 23 proven by `check-assistant.ts` choosing a HEIC photo; app 3 and 5 to 21 by reading, the checks and the screens), with the button-pair rule; all 14 of the Telegram review fixed (`channels/telegram/telegram.test.ts` › step 3's review, `running/ask-everywhere.test.ts`), with Show all split where the text breaks; all 16 of the core review fixed (tests named after each in `agent/spending.test.ts`, `running/log.test.ts`, `running/status.test.ts`, `agent/schedules.test.ts`, `running/assistant.test.ts`, `imports/suggested-name.test.ts`), with the AI's own slips kept out of receipts (`agent/receipt.test.ts`; the live Ollama turn's receipt is now one line). The cap card now says "This step would go over your monthly cap of $20.00": the cap can still be a little way off.

The check of the fixes (2026-11-17): step 3 passes. One wording: "would go over your monthly cap", not
"would pass" (which can read as "approve" on a money card), on the cap's card and in every refusal at a cap or limit.
