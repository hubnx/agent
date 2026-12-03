# Step 2, the agent loop and sessions: what OpenClaw's does and what ours keeps

Read 2026-11-13 from the pinned copy (`d1c800bf`): `docs/concepts/{agent-loop,queue,compaction,session*,
system-prompt,retry,model-failover}.md`, `packages/agent-core`, `src/sessions`, and the run loop in
`src/agents`. Ours: `core/src/agent/` (built 2026-11-13: `turn.ts`, `session.ts`, `session-log.ts`, `compaction.ts`).

**Size.** The behavior below fits in about 10,000 of OpenClaw's lines: `packages/agent-core` (the loop
about 3,500, compaction about 2,700) and a session store. Around it sit about 250,000 more: a 75,000-line
runner of retries and recovery, a 15,000-line session-controller state machine, 109,000 lines of channel
reply handling, and 183 database tables. `src/agents` alone is 526,000 lines.

## A turn, as ours runs it

1. The person's message is saved to the session's log before anything else (OpenClaw: user input is
   persisted before it is acknowledged), with the time and place as the turn's first line.
2. One model call per round: the session's fixed system prompt and tool list, its history, the turn so far.
3. Tool calls run, in parallel unless a tool says it must run alone; each waits for the person's yes where
   step 3's rules say so. Results go into the log in the order the model asked for them, every call with a
   result: a held-back, refused, skipped or interrupted call gets one that says so.
4. Rounds repeat until a reply has no tool calls, or the round cap is hit.
5. The reply streams to the channel as it's written.

## Kept, smaller

| Behavior | OpenClaw | Ours |
|---|---|---|
| The model ↔ tool loop | `packages/agent-core/src/agent-loop.ts` `runLoop` (1,060 lines) | One loop, rounds until no tool calls |
| Parallel tools, results kept in the order asked, a per-tool opt-out to run alone | `agent-loop.ts:570–583, 650` | Same |
| Every tool call gets a result | synthetic results in `tool-call-outcome.ts` | Same; providers refuse a conversation without them |
| One run per session at a time | `Agent` refuses a second `prompt()`; the controller serializes per session | One state per log file, shared by every session object on it, so two can't run turns at once |
| A message during a run goes in at the next round | `steer` queue mode, drained before each model request | Same, without skipping calls already decided |
| Stop | `/stop` and a multilingual stop-word list abort the run | `/stop` and the app's stop button only: "exit" or "pare" in a sentence must not halt the agent |
| An interrupted turn is recorded as such | `stopReason: "aborted"` plus a note that background work may still be running (`turn-interruption.ts`) | Same, so the next turn knows actions may be half-done |
| Retries that never repeat finished work | 6 retry and recovery paths; the session's own retry turned off after it replayed tool calls (#73781) | One: rate limits and overloads, with backoff that honors `Retry-After`; never a tool replay |
| Sessions as keys | `agent:<id>:main` for every direct message by default; groups apart (`src/routing/session-key.ts`) | Same default: one session for the person's own chats across channels; each group its own |
| An append-only log per session | SQLite (`transcript_events`), entries in a tree for forks and rewinds | A JSON Lines file per session, one event per line, in the person's data folder: readable, append-only by construction |
| Fitting the context window | `harness/compaction`: threshold `min(window − reserve, 75%)`, the last ~20,000 tokens kept verbatim, tool calls never split from their results, a structured summary, the latest unanswered request kept verbatim | Same rules, one summarizer call |
| An early rule survives compaction | Rules and persona in workspace files re-sent every turn, never in compactable history | Same (the files are step 5) |

## Decided, with the reason

| Decision | Why |
|---|---|
| **A session's system prompt and tool list are fixed when it starts**; a change is appended as a message, and per-turn facts (time, place) go in the turn's first line, never in the system prompt | Claude's reasoning is refused, and every provider's cache emptied, when an earlier part of the conversation changes (`models.md` › *Traps*). OpenClaw learned this too: "any system change re-writes the whole conversation" (`src/agents/transcript-policy.ts:177`), so it pins the prompt, but it still lets tools be added mid-session. Ours doesn't |
| **History is append-only**: nothing in the log is rewritten; compaction starts a new series rather than editing the old one | OpenClaw rewrites old tool results to save space (cache-TTL pruning) and drops failed replies before a retry, both edits that break Claude's reasoning |
| **A round cap per turn** (25, changeable) | OpenClaw has none: only loop-detection heuristics and a 48-hour timeout. A cap bounds what one turn can spend, beside step 3's money cap |
| **No automatic fallback to another model** | It switches to a model the person didn't choose, at its own price. When a model fails or refuses, the person is asked |
| **Retries: rate limits, overloads and network failures only**, up to 5 tries over at most 2 minutes, waiting at least as long as the provider's `Retry-After`; billing, auth, bad requests and refusals never retried | A failed call is billed (a `ModelError` carries its usage since the step 1 review), so retries are counted against the cap like any call |
| **One process, one lock per session**; no writer claims or generation fencing | OpenClaw's 15,000-line controller exists for many processes writing one transcript. hubnx Agent runs one core per computer |
| **Steering at round boundaries only** | OpenClaw also injects into a live OpenAI response and starts tools mid-stream, splitting messages into fragments: fragile, for little gain |
| **JSON Lines, not SQLite, for the log** | A person can read and back up their own history; appends can't rewrite earlier lines. Search across sessions comes with step 5's memory |

## Dropped

| What | Why |
|---|---|
| The session-controller state machine, writer claims, generation fences | One process per computer (above) |
| Queue modes `collect` and `interrupt`, overflow summaries | Steering plus a plain follow-up queue cover a person's messages |
| Plugin hooks that rewrite the prompt or messages (`before_prompt_build`, `context`, `transformContext`) | They break the fixed prefix; skills (step 7) add tools at a session's start instead |
| Auth-profile rotation, cooldown stores, about 40 provider error tables | One key or sign-in per route; `ModelError` kinds classify failures |
| Branches, rewinds, labels in the log | A straight log for v0 |
| Compaction's quality audit and summary-less compaction | One summarizer call plus the verbatim tail; a summary that fails leaves the session as it was and tells the person |
| `NO_REPLY` silent replies, the finalization pass | Channel polish, step 8 at the earliest |

## Traps, each with its step

| Trap | Where OpenClaw met it | Ours |
|---|---|---|
| A retry layer that replays tool calls | #73781 | One retry path, below the tool runner: it retries a model call, never a tool |
| Compaction left the model looping | #77474 (a post-compaction loop guard) | The round cap bounds every turn, compacted or not |
| A summary that times out every turn | #164220 | A failed compaction is reported every time and its cost counted; it's tried again next turn, never committed without a summary |
| Strict OpenAI-compatible servers reject a conversation that starts with an assistant turn | #38962 | After compaction the history starts with the summary as a user message |
| A string versus an array of parts changes the bytes sent, emptying the cache | #3658, #99495 | Each provider builds a turn the same way every time (step 1's `toWire…` functions) |
| Reasoning-only turns passed as successful | #85364 | A reply with neither text nor tool calls is an empty reply, reported as such |
| A tool that times out leaves its outcome unknown | `docs/concepts/agent-loop.md:344` | Step 7, with the tools: a timed-out tool's result says its outcome is unknown, so the model checks before repeating it |
| **A crash mid-tool leaves a call without a result**, and every later request is refused | Step 2's review, 2026-11-13 | Before each turn, every unanswered call gets a failed "may be half-done" result and the turn is noted as cut off, appended, never rewritten |
| A crash-cut line trimmed by its decoded length cuts into the line before when a character was split | Step 2's review | Trimmed by bytes, to the byte after the last newline |
| Any approval answer but "declined" ran the tool | Step 2's review | Only an explicit "allowed" runs a tool; a failed or missing answer is a no, and stop ends a pending approval |
| A summarizer that copies the quotes' heading could pass its own words off as the person's | Step 2's review | The quotes are a field of their own in `series_started`, never parsed back out of a summary |
| A compaction's copies of earlier replies carry their usage again | Step 2's review | Copies are marked `copied`; the spending cap (step 3) and the compaction trigger skip them |
| **A small model's summary invents facts and drops rules**: `qwen2.5:3b` summarized a three-question chat as a meeting with "John Doe" at client@example.com, and lost the person's rule | Our live check, 2026-11-13 (`pnpm check:compaction`) | Every compacted series carries the person's own earlier words, quoted oldest first up to 6,000 characters, through every later compaction too; the summary is labeled as the model's, with the person's words winning where they disagree. With that, the turn-1 rule held. Summaries still need a capable model: a summary-model setting is still to build |

## Built, and how it's proven

- **The loop** (`turn.ts`): rounds, parallel tools with results in the order asked, every call answered, the
  round cap, steering, stop, retries counted for the cap. Approval is a function the caller passes; step 3
  fills in its rules.
- **Sessions** (`session.ts`, `session-log.ts`): keys, the JSON Lines log, one turn at a time, messages that
  join a running turn, a crash-cut last line repaired with a note.
- **Compaction** (`compaction.ts`), with each model's context window (`models/context-windows.ts`, sourced
  figures only, 128,000 otherwise) or the window the person set for a local runner.
- **Proven**: step 2's test passed live on 2026-11-13 (`pnpm check:compaction`, Ollama, free): a rule
  given in turn 1 held after compaction. Unit tests show an interrupted turn is recorded and told to the next
  one, and a compaction adds to the log without changing a line already in it.
