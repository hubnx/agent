# v1's screens: what each one shows (decided 2026-11-14)

The detail behind [v1-app.md](v1-app.md)'s build order, step by step, decided from a screen study: 82 competitor
screenshots and the flows of Muse, dots, Claude, Duet, Nod, OpenClaw, Hermes, Manus and Comet. The rules each card
keeps (what asks, when "always" is offered, 15 minutes and then no, two hours in a scheduled run, a typed "yes" never
counts, the first answer wins) stay as decided in `docs/port/asks-first.md`.

## Step 1: the card, the receipt, the menu bar

**The approval card**
- Drawn from the gate's record (the tool's declared effect and its frozen arguments), never from the model's text:
  Nod's model-written card once asked to "send the thank-you email" for a mail search (Nod PR #799).
- Content, not arguments: names and addresses, the full text, links with their real addresses, attachments by name
  and size, the amount. Never JSON, never an ID.
- A facts row in fixed words: "Can't be undone" or "Spends $X", and where the step came from. A clean source shows
  the person's own words, "You asked at 9:14: …"; after outside content, the amber line replaces it, with no
  "always".
- Verb buttons, no default: "Send / Don't send", "Delete for good / Keep". Return never approves; Esc means no.
  "Always …" sits apart, naming its scope.
- It appears only once the call is final and frozen.
- The deadline is a clock time, "No answer by 9:29 means no", never a countdown.
- Once answered it settles in place with its outcome: "Sent to Ann · 9:16", "Not sent · you said no", "Not sent · no
  answer by 9:29", "May have partly happened".
- A deadline the computer slept through ends as no, said so: "Not sent · your computer was asleep until 9:40". It
  never runs late on a stale yes.
- "Ask me again" on a card that ended without an answer raises a fresh card with a fresh deadline.
- Several tasks' cards wait as a queue with a count ("2 waiting"); one question at a time per task.

**The receipt** ([v1-app.md](v1-app.md) › 8): under each reply in a turn that acted, from the log. Its lines are
short, past tense, in the card's settled words, and keep the person's own no (the one complete list per turn; on
Telegram or in a long turn the card is out of view): "✓ Sent an email to cy@example.com · 9:16 AM", "✗ Not set
up: the schedule “Water” · you said no", "⚠ May have partly happened: an email to bo@example.com · check before
trying again".

**The card's words** (a review, 2026-11-14)
- The title is the verb and its object only ("Set up a schedule: “Water the plants”, every hour"); facts go in the
  facts row ("No cost: it doesn't use the AI · Runs while this computer is on and awake · You asked at …").
- What would go is shown in the reading font; monospace only for commands and code.
- No "To" row when the title names the one recipient; a mail's Subject above its body (step 5).
- "email", not "e-mail", and "the AI", not "the model", wherever the person reads it.

**The window** (the same review)
- No "New conversation" in the header: it contradicts one ongoing conversation. "Start fresh" sits in the app's
  menu (and /new on Telegram), and the thread shows a divider: "Fresh start · 9:14 AM · hubnx Agent still remembers
  you".
- Notifications are offered under the first card that waits, never on first open and never over the thread: "Want a
  notice on this computer when a reminder is due or hubnx Agent needs your yes? · Turn on notifications · Not now";
  asked again after the window is closed with a card waiting, and under a card that sets up a schedule, once each time
  the window opens. A yes to a schedule's card turns them on where the person hasn't chosen, and the offer says so (0.3.1;
  v1-app.md › 6).
- While hubnx Agent isn't running, the message box is disabled and its Send hidden.

**The menu bar** (extends v1-app.md › 6)
- "Waiting for your yes (2)" opens to one line per card, "Send email to Ann · until 9:29", each with Open and its
  no ("Don't send").
- Yes only from the full card: the menu and notifications can say no, never yes, since a yes to unseen text is the
  rubber stamp.
- Telegram's card is a full card, so yes works there.
- Quiet hours (22:00–07:00) hold the notification banner but keep the menu bar's dot.

## Step 2: the first run

- The empty window's line ("Ask hubnx Agent to do something") gets the five starter jobs as tappable cards under it,
  using the room wide windows leave empty.
- "What can you do?" answers with two or three concrete offers from what's connected (v1-app.md › 10), never a list
  of capabilities and never commands (the screenshot stand-in's "Run a command, like `ls ~/"hubnx Agent"`" is engineer
  talk; the real system prompt is checked for anything like it).
- No link to `agent.hubnx.com/guide/` in the prompt or replies until step 8 publishes the guide.
- Replies' lists drawn as lists before these screens: the starter jobs and the offers are
  lists, the first thing a new person reads.
- On the local-model route, a line: "hubnx Agent's asking rules don't depend on the model".
- On the key route, the monthly limit is set during setup, prefilled at $20 ("about one subscription"), changed on
  the same screen.
- A sample card marked "Example · nothing will be sent", which also teaches the receipt.
- A meter under the message box: "$4.10 of $20 this month", or "Using your ChatGPT plan".
- Every surface says plainly that hubnx Agent works while this computer is on and awake.

## Step 3: Telegram, the log, schedules, spending

- Telegram's receipt is one line under a reply that acted: "Did: read 3 e-mails, sent 1 to Ann · 2¢".
- The log pins "Waiting for you" on top; its rows, in fixed words, show the effect, cost, undo status and source;
  each jumps to its place in the chat.
- A schedule's run with no action and no message says "Did nothing" in fixed words.
- Setting up a schedule is one card: the sentence, its time zone and the next three runs.
- "Check only" runs a schedule's check: no model call, no action.
- **Awake while working** (2026-11-17, as Nod 0.8 does): while a turn or a schedule's run is
  going, the computer doesn't idle into sleep (Electron's power-save blocker, released when the work ends), with no
  switch; a closed lid or Sleep still sleeps, and hubnx Agent says so.
- "Keep this computer awake for schedules" (for the times schedules are due): off by default, with the battery cost
  said, and that a closed laptop lid still sleeps.
- A card names its cost when one reply's worst case is over a tenth of what's left this month.
- At the cap: "Finish just this task, up to $1 more", lapsing when the task ends.

- **"Your assistant"** in Settings (2026-11-17): its name (hubnx Agent by default); its picture, from about eight simple
  drawn avatars in the app's style or the person's own image, shown beside its replies; how it talks, three presets
  that write SOUL.md (Plain and brief · Warm · Detailed) and "Edit". At Telegram's pairing the bot's name (and
  picture, where the Bot API allows; otherwise a one-line BotFather tip) is set to match. OpenClaw's IDENTITY.md and
  Hermes's persona fill these as the suggested choice, never put in place by themselves. Not in the first run (the
  first reply comes first): offered in Settings, and "what can you do?" mentions it. Not now: a talking or video avatar
  (heavy downloads or a server). Cost (an estimate): about a day and a half, the eight drawings included.

## Step 4: imports, and the Memory screen

v1 had no Memory screen, and a person who isn't an engineer can't be asked to edit MEMORY.md. It goes beside the
imports, whose preview is a memory checklist too.
- Every line, with who wrote it (you, hubnx Agent, an import) and when, and a link to where it came from.
- Edit and forget, line by line; the screen says it shows everything.
- Forgetting says where else the fact appears: "Also in 3 past conversations · Show · Delete those too".
- A "Changes" list, with Undo on each.

## Step 5: email's cards

- "Edit…" on a send card: the button then reads "Send edited version", and the edited text is what runs. And
  "Save as draft".
- One card for a batch: several similar sends or posts from one step become one card listing every item, each with
  a tick box, and one verb ("Post 7 items"). It still asks every time (Muse needed 14 approvals for 7 posts, an App
  Store review said on 2026-11-10).

## Not now

- A "Don't use memory" switch per chat: there's one conversation.
- Asking before pausing a paid schedule whose results went unread: later; nothing pauses by itself.
- The "You're in Tokyo" time-zone banner: later.
- A per-run ceiling on schedules: later; $1 a month per schedule already bounds a runaway.
