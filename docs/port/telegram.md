# Step 8, Telegram, the first channel: what OpenClaw does and what ours keeps

Read 2026-11-13 from the pinned copy (`d1c800bf`): `extensions/telegram` (56,284 lines of code in 531 files, on the
grammY library), `src/channels` (44,418), `src/pairing` (1,925), and its 722 advisories. Competitors: Hermes Agent,
nanobot, ZeroClaw, NanoClaw, PicoClaw, IronClaw, Anthropic's Claude Code Telegram plugin; Perplexity's and Manus's
shared bots. Telegram's Bot API 10.4 (2026-11-09), its FAQ, features page and terms for bot developers. Ours:
`core/src/channels/telegram/` and the headless command (to build).

## What OpenClaw does

- **Each person's own bot**, made in BotFather, its token pasted in; long polling by default.
- **Pairing**: a stranger who messages the bot gets an 8-character code and is told to "Ask the bot owner to
  approve with: `openclaw pairing approve telegram <CODE>`": a terminal command. When a message
  has no sender it falls back to the chat's id as the person (`dm-access.ts:19`).
- **Reliability plumbing is most of its size**: updates saved to a queue before the polling position moves on;
  duplicates taken once; a 429 pauses every call; a 409 (a second poller) rebuilds the connection; a stalled poll
  restarts after 120 s; a final reply retried once, since "Telegram does not provide an idempotency key".
- **Approval buttons**: callback data within 64 bytes, the tapper's numeric id checked, first answer wins.
- **Trap comments**: an endless typing-indicator loop on a 401 "caused Telegram to delete bots" (#27092); a
  `retry_after` of 401 seconds read as an authorization failure, so trust the error code, never its text (#94787).
- **Advisories**: 21 on Telegram. Their shape: updates other than messages skipped the sender check (button taps
  bypassed pairing, GHSA-j4c9-w69r-cw33; reactions injected events); work done before the check (media downloaded,
  voice transcribed); mutable usernames trusted (GHSA-mj5r-hh7j-4gxf); the token leaked through file links in logs
  (GHSA-xwcj-hwhf-h378); direct-message approvals crossing into groups (six).
- **What users report** (3,560 issues with "telegram" in the title): messages lost silently ("silently" 198,
  "dropped" 65), duplicates (129), polling stalls (189), approvals (84); polling not recovering after sleep (#80605);
  a message sent mid-run never starting a turn (#110727).

## What competitors show

| Agent | Bot | Who may talk | Transport | Approvals |
|---|---|---|---|---|
| Hermes | the person's own (or a managed-bot QR from its setup service) | numeric-id list, everyone denied when unset | polling | buttons; any admitted member may answer |
| ZeroClaw | own, token encrypted | a code printed on the computer, sent as `/bind 123456`; wrong codes lock out | polling | the tapper must be authorized and in the same chat; denied after 120 s |
| NanoClaw, nanobot | own | a code from the terminal | polling | few or none |
| PicoClaw | own | an empty list lets everyone in | polling | none |
| IronClaw | own | deep link or QR | webhook only (a home computer needs a tunnel) | typed yes/no |
| Claude Code plugin | own | 6-character code | polling | buttons; "anyone who can reply through the channel can approve" |
| Perplexity, Manus | one shared bot | linked by QR | their servers | — |

Shared bots appear only in hosted products, which run servers. Telegram's limits: 4,096 characters a message
after formatting, 64 bytes of callback data, a tap shows a progress bar until answered, updates kept 24 hours, about
1 message a second per chat, `retry_after` on a 429, 20 MB downloads, HTML needs only `<`, `>`, `&` escaped. Bot
chats aren't end-to-end encrypted, and link previews are fetched by Telegram's servers (a planted link leaks data,
HN 46954849). Telegram's terms (§4) bind every bot to a privacy policy: with the person's own bot, the person runs
it for themselves.

## Decided (2026-11-13)

**1. Each person's own bot, polled from their own computer; never a shared bot.** A shared bot needs our server
reading every person's messages (one token allows one poller), which breaks "their life stays on their own
machine". Setup: open BotFather, paste the token; hubnx Agent checks it with `getMe`, shows the
bot's name, and keeps the token in the keychain, never in a log (file links carry it). Managed-bot QR setup waits:
the bot that manages them could replace every person's token for good.

**2. Pairing starts on the computer.** hubnx Agent shows a one-time code as a link and a QR code
(`t.me/<bot>?start=<code>`: random, single use, 10 minutes). The person taps it on their phone; hubnx Agent keeps their
numeric Telegram id and the private chat's id, never a username. Whoever has the computer pairs: a stranger who
finds the bot first can't win a race, and nobody types a terminal command.

**3. One sender check, before anything else, for every kind of update** (messages, edits, button taps): no download,
no model call, no reply, before it. Strangers are ignored silently; an update without a sender is refused. hubnx Agent
asks Telegram only for messages, edits, button taps and membership changes.

**4. Approval cards are bound to the person, their chat and the card.** Each card's buttons carry
`a1:<random card id>:<choice>`. A tap counts only from the person, in their private chat, on a card still waiting,
for a choice that card offered (an "always" only where asks-first allows one). Every tap is answered; the first
answer wins and the card then shows the outcome without buttons; a stale card says it has expired. A typed "yes" is
never an approval: it gets a pointer to the buttons. Cards go only to the private chat.

**5. Nothing is lost or doubled.** Each update is saved to an inbox file before the polling position moves on, and
taken once by its id: a message sent during a turn survives a crash. Replies go through an
outbox file, sent again after a reconnect only when they never reached Telegram; a final reply whose sending timed
out is sent again at most once. A 429 pauses every send for its `retry_after`, and sends keep under one a second
per chat. A 401 stops polling and says so plainly, never looping. A 409 says "hubnx Agent is also running somewhere
else with this bot". A stalled poll restarts, after sleep too. After more than 24 hours away, the person is told
messages before a time may not have arrived; a late message is answered with its age said.

**6. Plain, safe messages.** HTML with `<`, `>`, `&` escaped, sent again as plain text if Telegram refuses it;
split at 4,096 characters on paragraph breaks, never inside a tag; very long replies as a file. Link previews are
off on every message (a preview is a fetch nobody approved). The typing indicator is renewed while hubnx Agent works.
Photos and files up to 20 MB are taken after the sender check (0.3, `docs/decisions/0.3-features.md` › 1); voice notes and anything else get a plain line, never silence. A
scheduled run's reply enters the chat marked as that run's.

**7. No groups in v0.** Setup turns off joining groups in BotFather; a bot added to a group leaves it and tells
the person. When groups come (v1), each is its own conversation, only the person's messages start turns, and any
other member's words mark it as having read outside content.

**8. The headless command is part of this step**: a channel needs something running. `hubnx-agent` (in `cli/`) runs
hubnx Agent for one person on their computer: the model route and key from its settings, conversations, schedules,
tools in the sandbox, and Telegram.

**Proven by**: an end-to-end check against a stand-in for Telegram's Bot API on this computer: pairing by code, a
stranger ignored, a message answered, an approval tapped (and a stale or forwarded tap refused), a scheduled message
delivered, a crash mid-turn losing nothing, a 429 and a 409 handled.

## Built

**8a (2026-11-13): the channel.**
- `channels/telegram/api.ts`: the Bot API over fetch (no library), errors by Telegram's code only and never
  carrying the token; link previews off on every message; only messages, edits, taps and membership changes asked
  for.
- `channels/telegram/state.ts`: the paired person, the one-time code, an inbox (each update saved before polling
  moves past it, handled once, kept in memory, rewritten past 5,000 lines) and an outbox.
- `channels/telegram/channel.ts`: polling with Telegram's waits, a refused token, a second poller and a stalled poll
  handled; pairing by the computer's code (five wrong codes spend it); the one sender check first for every update;
  updates taken one at a time in order, a turn started without holding up the next message; cards with buttons
  bound to person, chat and card, the first answer winning, a stale card expired, a typed "yes" pointed to the
  buttons; replies paced to one a second, plain text when HTML is refused, sent again once at most.
- `channels/telegram/format.ts`: Markdown to Telegram's HTML, split at 4,096 characters on paragraph breaks.
- `channels/telegram/stand-in.ts`: the stand-in Bot API the proof runs against.
- **Proven** (`channels/telegram/telegram.test.ts`, against the stand-in): only the computer's code pairs (a
  stranger's `/start`, a wrong code, five guesses don't); a stranger's messages get nothing; the person's message
  reaches the conversation, and one sent during a turn reaches it too; a reply goes as HTML, split, previews off;
  refused HTML is resent plain; a 429's wait is kept; a second poller is told once; a group is left; a message
  whose turn a crash cut off is handled after the restart; a card counts only the person's tap in their chat for a
  choice it offered, refuses a stranger's, a forwarded copy's and a second tap, withdraws when no longer needed.
- Pictures and files came in 0.3 (part 1b, `core/src/channels/telegram/files.ts`); step 8 itself answered them "not supported yet".

**8b (2026-11-13): the headless command, `cli/`.**
- `hubnx-agent setup` (route, model, monthly cap, tools folder; a key typed without echo into the keychain),
  `hubnx-agent telegram connect` (BotFather's steps said, the token checked and kept in the keychain, a one-time
  pairing link shown, waiting until it's used), `hubnx-agent run` (until Ctrl-C), `hubnx-agent status`.
- `core/src/running/` wires one person's copy of hubnx Agent, for the command and the app alike (moved from `cli/` for v1 step 1,
  where it became one conversation across every channel: `docs/decisions/v1-app.md` › 6): the two folders and the
  sandbox; the model under the monthly cap
  (warnings at half and four fifths, told on Telegram); the conversation (`/new` starts the next, `/stop` stops a
  turn), its tools (files, web, commands, skills, schedules, tool servers) fixed per conversation; schedules
  telling and asking on Telegram, their model runs each under its own limit; a late message answered with its age.
- **Proven end to end** (`core/src/running/running.test.ts`, the stand-in Bot API, a scripted model, the real sandbox): the
  person asks for a reminder on Telegram; setting it up asks with buttons; the tap sets it up; "run it now" delivers
  "Water the plants" on Telegram.

## The review (2026-11-13), and what changed

A separate reviewer, given the code and this file's decisions, confirmed eleven faults: nine with probes against
the real modules and a stand-in Telegram, two from the code. What held: only the paired person counts (strangers,
groups, other chats' taps all got nothing); a stranger can spend a pairing code but never pair; a card counts only
its own first tap; the token appears in no message or error; no way out of the HTML was found; every model call is
under the cap; a crash's message is handled after the restart. All eleven are fixed and tested by name
(`channels/telegram/telegram.test.ts`, `running/running.test.ts`, `cli/src/ask.test.ts`).

| Found | Now |
|---|---|
| The "hidden" question for a key or bot token showed it in full on screen | Keys are read one by one with nothing shown; a test types a token at a real terminal and finds none of it on screen |
| Ctrl-C mid-turn left the turn running (one more billed call, a second card) and logged a "no" the person never gave | Closing stops the turn and the schedules' runs first, then says "stopped part-way" on Telegram, then closes the channel; no "no" is logged |
| A forwarded message counted as the person's own instruction | Forwarded and inline-bot messages are outside content, named ("a message forwarded from Mallory"), in a turn of their own |
| A reply was given up when Telegram refused its HTML and then asked for a wait | The plain copy gets the same waits and the same second try |
| After `/new`, the turn already running couldn't be stopped, and `/stop` got no answer | `/new` stops the turn first; `/stop` with nothing running says so |
| Rewriting the inbox raced other writes: messages lost or doubled, and a failed mark ended the process | Every inbox write goes through one queue; a failed mark is said, never fatal |
| A start Telegram refused showed "Telegram getMe: network" and never exited | Plain words for each kind of failure, and nothing is left running |
| A sticker, a voice note or a round video got silence; a video's caption reached the model as if it were the whole message | Anything but text gets "not supported yet", and nothing of it is passed on |
| The outbox kept every reply for good and was read whole for each send (11 MB a year) | It's rewritten without settled replies, as the inbox is |
| Long lines were cut through an emoji; a code block with blank lines was split and shown as formatting; a card's plain copy showed `&lt;` | Cuts fall between characters; code blocks stay whole; the plain copy shows the text as written |
| A link's label could hide its address; an edited message's age was the original's; a schedule could ask before the channel existed; "typing…" showed while waiting for a tap; a spent pairing code waited ten minutes, then said "expired" | Links show their address; the edit's time is used; asks wait for the channel; no "typing…" while a card waits; a spent code is said at once |

**Found while fixing**: a message whose turn closing cut short wasn't marked done, so after the restart it would
have run again, although the person had just been told to ask again if still wanted (and a half-done step could be
done twice). The channel now marks a message as its handler says: answered (the stopped-part-way notice counts), or
kept for the restart, which is what a message arriving while hubnx Agent closes gets; closing waits for marks being
written, never for a turn still running.
