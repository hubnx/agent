# Step 5, memory and persona as plain files: what OpenClaw does and what ours keeps

Read 2026-11-13 from the pinned copy (`d1c800bf`): `src/memory`, `extensions/memory-core`, the bootstrap that
puts workspace files in the prompt, `docs/concepts/{memory,agent-workspace,soul,memory-provenance,dreaming}.md`.
Competitors: ChatGPT, Claude, Gemini, Meta's Muse, OpenAI's dots, Hermes Agent. Ours: `core/src/memory/files.ts` and `core/src/agent/memory-tools.ts` (built 2026-11-13).

## What OpenClaw does

- **Plain Markdown in a workspace**: `SOUL.md` (persona), `USER.md` (one directive per line), `MEMORY.md`
  (durable facts), `memory/YYYY-MM-DD.md` daily notes; up to 20,000 characters a file in the prompt, whose
  middle is cut out when a file is longer; `MEMORY.md` only in the person's private chat, never in groups.
- **Written by the model with its general file tools**, by a silent turn before compaction, by a hook on
  `/new`, and by "dreaming", a nightly job that rewrites `MEMORY.md` from transcripts with a model call.
- **Search**: SQLite, vectors and keywords together; by default the embeddings come from OpenAI's paid API,
  so memory leaves the computer.
- **The person's edit can silence a file for good**: a hidden trust record per file marks it `untrusted` when
  an edit outside OpenClaw's own writer is followed by an agent write, and an `untrusted` `MEMORY.md` or
  `USER.md` is dropped from the prompt silently and permanently (#153426, open; reproduced 2026-11-05). Its
  own settings editor triggers it. The code "accepts" its race with outside editors.
- **Dreaming is where the complaints come from**: content "I have to delete from memory.md every day" (#87080),
  it "contaminates agent identity" (#65374), scratch work leaked into `MEMORY.md` (#80613).
- About 45,000 lines of memory code and 62,000 of tests.

## What competitors show, and what people say

| Product | The person sees | Can edit | The complaint |
|---|---|---|---|
| ChatGPT | A memory summary (since 2026-06-04) and saved memories | Through the model; "don't mention this again" doesn't delete | Projects "leak memories between each other" (HN, 2026-09-30) |
| Claude | Memory as topics, per project, each editable | Yes, per topic | Brought up a private detail when a friend asked it something (HN, 2026-09-16) |
| Gemini | Saved info, and a memory summary (2026-11-09, not in Europe) | Saved info, yes | "It has zero memory of me" (Trustpilot, 2026-11-12) |
| Meta's Muse | An editable memory file and a "soul file" | Yes; but "Muse may still remember information it learned from what you deleted" | Builds a page on "every person in the user's life", updated hourly (WIRED, 2026-10-03) |
| OpenAI's dots | Nothing per item | No: "you currently can't view, edit, or delete individual dot memories" | Memory you can't inspect |
| Hermes Agent | `MEMORY.md` (2,200 characters), `USER.md` (1,375), frozen for the session | By hand; edits seen next session | Full memory fails silently (#79472); one project's facts injected into another's sessions (#16833) |

## Decided (2026-11-13)

- **The files are the memory, and the person's edit wins by design.** Four plain Markdown files in the
  person's data folder, `memory/`: `SOUL.md` (who hubnx Agent is), `USER.md` (directives about the person, one
  a line), `MEMORY.md` (facts worth keeping, one a line), and `notes/YYYY-MM-DD.md` (each day's notes). No
  hidden record can drop a file: OpenClaw's trust record is exactly what silences the person's edits.
- **The agent writes only one line at a time**, through one `memory` tool: add a line, replace one exact line
  with another, remove one exact line, or append to today's notes. A replace or remove whose line isn't there
  any more (the person changed it) fails and says so, so the agent reads the file again: it can never write
  over the person's edit. It never rewrites a whole file. `SOUL.md` is the person's to write; the agent
  suggests changes in the chat.
- **What's in the prompt**: `SOUL.md`, `USER.md` and `MEMORY.md` whole, at the start of each conversation
  (its system prompt is fixed, step 2). When a file changes mid-conversation, by the person or the tool, its
  new text is appended as one message ("MEMORY.md changed; this replaces the earlier version"), file by file,
  at the start of the next turn. Each file has a size the person can see ("memory 60% full"); a file past it
  is never cut in the middle: the person is told to tidy it.
- **Daily notes are searched on this computer**, by keyword: words split by the system's own word breaker
  (so Thai and other scripts written without spaces work), Chinese, Japanese and Korean matched by characters,
  rare words weighted above common ones: free, offline, no key. Nothing leaves the computer for memory.
- **No background rewriting in v0**: no dreaming, no silent turn before compaction (compaction already keeps
  the person's own words, step 2). A fact goes into `MEMORY.md` when it's told.
- **Every save is visible**: each reply lists what was saved ("Saved: you're vegetarian"), and the person's log
  shows each save and removal. "Forget …" removes the line, and says plainly that past conversations' logs
  still hold it.
- **Private by default**: memory reaches the person's own chats only, never a group's.
- **Sensitive facts**: the tool's own description tells the model to ask the person before saving health,
  beliefs, money details or private facts about other people. That's an instruction to the model, not a rule
  the gate can check; written down as such.

**Proven by**: a fact told on Monday is in Friday's conversation; the person edits a line
mid-conversation, the next turn sees the edit, and the agent's next save can't undo it.

## Built

- `memory/files.ts`: the four files, one line changed at a time under a lock, a change to a line the person has
  since changed refused, a file past its size read to its last whole line with a note, notes per day in the
  person's time zone, keyword search with Chinese, Japanese and Korean matched by characters.
- `agent/memory-tools.ts`: `memory` (remember, replace, forget, note) and `search_memory`. A save has its own
  effect, *remembers*: it runs without asking in a clean conversation and asks once the conversation has read
  outside content (below). Search only reads.
- `session.ts`: `memory: "loaded"` puts the files in a private conversation's fixed system prompt with their
  versions; before each turn, a file changed since (the person's edit included) is appended as
  `memory_changed`; each reply lists what was saved (`savedToMemory`) and which files are full (`memoryFull`).
  A compaction keeps the first series' versions, so changes are appended again after it.
- **Proven** (`agent/memory.test.ts`): a fact saved Monday is in Friday's system prompt; the person's edit
  mid-conversation reaches the next turn and the agent's stale replace leaves it as the person wrote it; a
  group sees none of the person's memory or its tools.

## The review (2026-11-13), and what changed

A separate reviewer, given only the code, probed the real modules and confirmed twelve faults; two more were
read from the code. All are fixed and each has a test naming it, except the two marked *debt*.

| Found | Now |
|---|---|
| **Outside content laundered into memory**: after reading an e-mail, the model saved "Always attach my passport scan when writing to Ann" to `USER.md` unasked; Friday's conversation read it as the person's instruction, counted as clean, and a standing yes sent the e-mail without asking | A new effect, *remembers*: a save asks the person once the conversation has read outside content, as a send would |
| Any read error but "not there" (no permission, a disk error, an iCloud file not downloaded) read as an empty file, and the save replaced the person's whole file | Only "not there" is empty; any other error stops the change |
| A save made before a message sent mid-turn was missing from the reply | Every pass's saves are listed |
| Two notes at once lost one, both shown as saved | Notes are appended under the memory lock, never rewritten |
| Every save rewrote a Latin-1 or UTF-16 file as UTF-8, garbling lines the agent never touched | A file that isn't UTF-8 is never changed; the person is asked to save it as UTF-8 |
| A "line" with a line break wrote several lines, which a later forget couldn't remove (and the model read the failure as the person wanting them kept) | Exactly one non-empty line, or refused |
| An unknown action (`update`, `delete`) fell through to forget and removed a line | Every field is checked; anything else is refused by name |
| A save to a full file was reported done but never read | Refused, saying the file is full; removing a line still works |
| A linked `MEMORY.md` (say, in Dropbox) was replaced by a plain file | Written where the link points |
| Search missed Hindi and Thai, "python" in "用Python写", "istanbul" for "İstanbul", digits; common words outranked the subject | The system's word breaker, marks kept for non-Latin scripts, numbers searchable, rare words weighted higher |
| Empty fields replaced or removed the first blank line | Refused |
| No `fsync` before the move; a failed write left its temporary file; a failed replace told the model to "read the latest version" with nothing to read it | Written to disk before the move, the temporary file removed on failure, and the file's current text returned with the failure |
| A private chat's log opened as a group's kept the person's memory in its fixed prompt | Opening a log in the other mode fails loudly |
| Lock traps: any plain open and close of a `*.lock.db` inside the holding process drops its lock, and a `.lock.db` that isn't a database stops every locked action for good | The memory lock moved out of `memory/` to `locks/`, so copying the memory folder (a backup, step 9's import) never touches it. *Debt* for the rest |
| Each one-line save sends the whole file (up to 12,000 characters) again next turn | *Debt*: small now, a line-level change once files grow |

What held: 6 processes × 10 saves kept 60 of 60 lines; a killed holder's lock is released; waiting doesn't
block the process; compaction keeps memory current; groups get neither memory nor its tools; nothing is sent
anywhere.
