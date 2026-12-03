# v1 step 4: imports as screens, and the Memory screen

What step 4's screens show is decided in [v1-screens.md](v1-screens.md) › Step 4, and its proof in
[v1-app.md](v1-app.md) › Built in order (4): the real OpenClaw install's folder imported through the screens,
everything accounted for; a line forgotten and its change undone. This file is how it's built, and the calls on how.
Started 2026-11-17.

## What's there already

The import pipeline is the core's (`core/src/imports/`, [port/imports.md](../port/imports.md)), driven today by the
headless command (`cli/src/import.ts`): each source's reader makes a plan (every file read and what became of it,
each item and what it becomes, what's left behind and why); the preview is ticked; apply brings in exactly what's
ticked, asking once more for each key; undo puts back what's unchanged since. Step 4 puts screens on that pipeline,
not a second one. Memory is three plain files (`core/src/memory/files.ts`), changed by the memory tool, imports, the
person's hand and Settings › Your assistant; nothing records yet who changed which line.

## In three parts, built in order

| Part | What | Reviewed |
|---|---|---|
| 4a | Imports as screens: choose a source, the preview as a checklist, apply, undo, everything accounted for | The screens, when they land, before 4c |
| 4b | Hermes's persona as a suggestion in Settings › Your assistant | With 4a |
| 4c | The Memory screen: every line with who wrote it, when and where from; edit and forget; where else a fact appears and "Delete those too"; Changes with Undo | With step 4's review |

## 4a: imports as screens

- **Where it starts**: the welcome's "Bring over your OpenClaw setup" (today a "soon" note), and "Bring in from
  another assistant" in the Memory sheet (4c; until 4c lands, in Settings).
- **Choosing a source**: OpenClaw, Hermes, Claude Code (each found by itself, the folder said), ChatGPT (its data
  export, picked in the system's dialog), or any assistant's memory (the question to copy, its answer pasted in a
  box). A source not on this computer says where it looked.
- **The preview, as a checklist** of what the plan holds, grouped as a person thinks of it: what it remembers about
  you (each memory line, with how much room is left), who it is (the persona, unticked), skills, schedules (each as
  its sentence), notes and conversations kept to search, the AI it used, keys found (named, never shown). Each with
  its tick, where it came from, and why it starts unticked when it does. Below: what's left behind, each with why;
  how many files were read, all accounted for (the list one click away); how many an earlier import brought already.
- **Apply**: "Bring in N" → each item's outcome (brought in, already there, not brought in and why). A key found is
  asked about once more in the sheet itself ("Keep the OpenAI key in this computer's key store?"), as the command
  asks; the AI it used is switched to the way Settings switches it.
- **Undo**: the imports list (when, from where, what came over), each with Undo, which says what it couldn't put
  back (a file changed since).
- **For the checks**: the real OpenClaw install's folder (made on GitHub's runner by
  `.github/workflows/openclaw-real-install.yml`, fake keys only) given to a
  check run by a check-only address, honored only unpackaged like the others; a ChatGPT export and a pasted memory
  the same way, so no check opens the system's dialog.

## 4b: Hermes's persona as a suggestion

Hermes keeps no name; its SOUL.md is the persona the import offers. Settings › Your assistant shows it as a suggestion
("From Hermes: its persona · Use it"), never put in place by itself; "Use it" writes it into SOUL.md outside
Settings' own block, asking first where SOUL.md already has the person's own lines.

## 4c: the Memory screen

- **Every line** of what hubnx Agent remembers (USER.md, MEMORY.md; SOUL.md's persona as its own section), each with who
  wrote it (you, hubnx Agent, an import) and when, and a link to where it came from: the moment in the conversation, the
  import and the line it came from. "This is everything hubnx Agent remembers" at the top.
- **Who wrote it** comes from a record of every change kept beside the files (`memory/changes.jsonl`): the memory tool
  writes its conversation and time, an import its name and where the line came from, the Memory screen "you".
  A line found in the files with no change recorded was edited by hand, or was there before the record began.
- **Edit and forget**, line by line, under the memory lock as every write is; an edit made in the file meanwhile is
  never overwritten.
- **Forget** says where else the fact appears: "Also in 3 past conversations · Show · Delete those too".
- **Changes**, newest first, each with Undo, which puts back what that change replaced if the line is still as the
  change left it.

## Calls on how

- One pipeline: the screens call the core's plan, preview, apply and undo; nothing of the command's is copied. The
  ticks live in the plan the screen holds, not in `plan.md`'s checkboxes (the command keeps its file).
- A line with no recorded change reads "Edited by you, or from before hubnx Agent kept track".

## Decided (2026-11-17)

1. **The Memory screen has a door of its own**: a fourth header button, Schedules · Log · Memory · Settings (words from
   tablet width up, icons on a phone), a sheet ending in "Bring in from another assistant". Memory you can read and
   change is a headline promise, not a corner of Settings.
2. **"Delete those too"** removes the sentences holding the fact, never whole messages, each replaced by "[forgotten on
   17 November]": in past conversations (the person's words and the AI's), the window's copy, an import's kept notes and
   conversations, its archived copy and its memory backups; never another app's own folder. With three conditions:
   - **Nothing deleted unseen**: "Also in 3 past conversations · Show" lists each matching sentence with its date and a
     tick (all ticked); "Delete those too" removes exactly the ticked ones. Matching a fact is fuzzy.
   - **The AI's private reasoning**: where a conversation's signed thinking or encrypted reasoning may hold the fact,
     it's dropped (as switching the AI already drops it), never edited; the text the person can see gets the marker.
   - **What survives, said plainly**: the Log keeps that an action happened ("Sent an email to Ann"), its matched text
     replaced; with Telegram paired, the dialog says "Copies in your Telegram chat stay there; delete them in
     Telegram" (a bot can't delete the person's own messages); the line after forgetting says what was removed and
     where ("Forgotten in memory and 3 past conversations").
   Forgetting in past conversations also changes what the AI sees from then on: that's the point.
3. **Forget is undoable for 30 days, then really gone** (2026-11-17): a plain Forget keeps the
   line in `memory/changes.jsonl` for Undo for 30 days, then the record replaces it with "[forgotten on 17 November]" by
   itself (at the next start or the daily housekeeping, whichever comes first). The notice after: "Forgotten. You can
   undo this until 17 December." The screen's top line adds "Forgotten lines are kept for 30 days so you can undo, then
   removed." Why: "'Delete' does not actually mean delete" is ChatGPT memory's complaint (OpenAI forum, 2026-08-01); a
   forgotten fact kept forever in a hidden record is the same trap. **"Delete those too"** is permanent at once, the
   change record included: its dialog says "This can't be undone. Copies in your Telegram chat stay there; delete them
   in Telegram."; the line after, "Forgotten in memory, 3 past conversations and hubnx Agent's record of changes."

4. **"Add a line"** under About you and Worth remembering (2026-11-17, from the review of 4c part 1, which passed
   with four calls on how): a field opens in place, Save writes it, its story reads "You · today at …";
   refused past the room left, with the count shown; a change with Undo like the rest. People shouldn't have to ask
   the AI and hope it saves the right words.

5. **Part 2's review** (2026-11-17): passed with four calls on how. One row per sentence the person said:
   the window's copy folds into its conversation's row and is never named ("Also in a past conversation, a note and
   hubnx Agent's record of changes"). Deleting an archived file whole doesn't touch an import's Undo (Undo restores from
   `backups/`, never the archive), so its row needs no warning. A full file reads "About you is full. This line is 133
   characters too long for the room left: shorten it, or remove a line you don't need."

6. **Everything it remembers or searches is on the sheet** (2026-11-17, on step 4's fresh review: "everything
   hubnx Agent remembers" left out daily notes):
   - **Notes**, below Worth remembering: days newest first, each collapsed ("Monday, November 17 · 4 notes"); each
     line with Edit and Forget like a memory line (Forget undoable for 30 days, "Also in …" offered).
   - **Kept to search**, last: one row per import whose kept notes and conversations `search_imports` reads ("From
     ChatGPT's export · 1,204 conversations · brought in November 17"), with Remove: all of that import's kept files,
     asked first ("This can't be undone"), the memory lines it brought left (they're on the sheet above). Past
     conversations with hubnx Agent aren't searched by any tool, so they get no row (checked: only `search_memory`, over
     memory and notes, and `search_imports`, over imports' kept files, exist).

## Review of 4a and 4b (2026-11-17): passed, with these, all done

- **Times** on the import screens and in the command's files in the person's zone and clock ("Made today at 8:22 PM"),
  never UTC.
- **"Copy the question"** for any assistant's memory: the step most people switching take.
- **What came over**, grouped as the preview ("About you", "Worth remembering", "Schedules (paused until you resume
  them)"), the memory file said once, not before every line.
- **Ticks** in the brand's green everywhere.
- **A Telegram bot's token** found in an import is asked about with "OpenClaw may still be using this bot. Stop
  OpenClaw first, or keep this bot for OpenClaw and make a new one for hubnx Agent." Telegram's 409 (another program reading
  the bot) is said in plain words and retried every 30 seconds (`channels/telegram/channel.ts` › poll), said again if it
  comes back after clearing.

## 4a and 4b, built (2026-11-17)

- **The sheet** (`app/src/window/imports-view.ts`), opened from the welcome's "Bring over your OpenClaw setup" and from
  Settings (until the Memory sheet's door): the sources found (each with where, the home folder as "~"), ChatGPT's
  export (picked in the main process's dialog and handed to the core, never a path from the window), any assistant's
  memory (the question shown, its answer pasted); sources not on this computer in one line. The preview in the core's
  own words (`core/src/imports/preview.ts` › previewView, which the command's `plan.md` is now rendered from too): each
  section, its items ticked or not with where they came from and why unticked, what's left behind, every file read
  (one click away), what an earlier import brought. "Bring in N things" asks about each ticked key once more, one at a
  time ("Key 1 of 2"), then shows what came of each item. The imports made, each with Undo.
- **The AI it used** is switched to after applying, only when its key is kept on this computer (else it says a key is
  needed); a new AI, a kept key or a Telegram token starts hubnx Agent again on it. Refused while hubnx Agent is working.
- **4b**: Settings › Your assistant offers Hermes's persona ("From Hermes: its persona, “…” · Use it"), read again from
  Hermes's SOUL.md when used (keys masked), written beside Settings' own block (`memory/files.ts` › writePersonaOwn),
  the person's own lines in SOUL.md replaced only with their yes.
- **Checks**: `app/scripts/check-import.ts` (10 passes): the real OpenClaw install's folder from GitHub's runner,
  unpacked for the run and given to it alone, from the welcome to the preview (all 13 things, all 11 files read
  accounted for), a key asked about once more and kept out, the line in memory, Undo, OpenClaw's folder unchanged. Check
  runs keep their tools folder apart too (`SUREHAND_TOOLS`, as `SUREHAND_DATA`). Screens `20-import-sources`,
  `20-import-preview`, `20-import-key`, `20-import-done`.

## 4c, part 1 built (2026-11-17): the record, the Memory sheet, edit, forget, Undo

- **The record** (`core/src/memory/changes.ts`): every writer says who, recorded under the memory lock with the
  change (`files.ts`): the memory tool by its tool call, an import by its id and where the line came from, an import
  undone line by line, the Memory screen as "you". A record that can't be written never fails the change (logged
  `surehand_memory_change_record_failed`): the file is the memory. SOUL.md isn't line-recorded: its sheet part shows Settings'
  block apart from the person's own lines, with Edit (their editor) and a link to Settings › Your assistant.
- **The sheet** (`app/src/window/memory-view.ts`, its words from `core/src/memory/view.ts`): a header button of its
  own (Schedules · Log · Memory · Settings); each line with who wrote it and when ("hubnx Agent, in a conversation · today
  at 8:22 PM · Show in the Log", "From OpenClaw (USER.md, line 25) · Show imports", "Edited by you, or from before
  hubnx Agent kept track"); Edit and Forget; "Forgotten. You can undo this until 17 December. Undo"; Who it is (SOUL.md);
  Changes, newest first, Undo offered only on each line's newest change (one whose line changed since can't work); at
  its foot, "Bring in from another assistant" (no longer in Settings). A line put back by Undo keeps the story of the
  change that first wrote it.
- **30 days**: `letForgottenGo` at start and daily (`running/start.ts`), writing only when something is let go.
- **Every sheet one shape**: `dialog.sheet` (the Memory sheet first showed the browser's own); the import sheet's
  wider width above phone width only (on a phone it had left a strip).
- **Proof**: `app/scripts/check-memory.ts` (15 passes): who wrote each line, an edit, a line forgotten and its change
  undone, the changes, Show in the Log, the import's door moved. Screens `21-memory`, `21-memory-forgotten`,
  `21-memory-changes`.
- **Next, part 2**: "Also in N past conversations · Show" and "Delete those too", on decision 2's conditions.

## 4c, part 2: how

- **Where a fact can still be**, read from the formats: each conversation's record (`sessions/*.jsonl`): the person's
  and the AI's words, the memory tool's own call ("line": the fact), tool results, card summaries, asked-again notes,
  compaction summaries and quotes, and two copies of memory itself (the system prompt's "What you remember", and each
  `memory_changed`); the window's copy (`app/thread.jsonl`); hubnx Agent's notes (`memory/notes/`); each import's kept
  notes and conversations, its archive, its memory backups and its search index; the record of changes.
- **Matching** is fuzzy and shown before anything goes: sentences sharing most of the fact's rarer words (the search's
  own terms, `termsOf`), each listed with its date and where, ticked. Memory's own copies inside a conversation are
  one row per conversation ("hubnx Agent's copy of its memory, in the conversation of 17 November").
- **Deleting** replaces exactly the ticked sentences with "[forgotten on 17 November]", walking every text field of a
  record (never ids, times or kinds), under the memory lock; a conversation edited has its provider-only reasoning
  dropped (`replay: null`), as switching the AI drops it; an import's index is made again from its kept files. A
  conversation running now is edited between turns: refused while hubnx Agent is working, as applying an import is.

## 4c, part 2 built (2026-11-17): where else it is, and "Delete those too"

- `core/src/running/forget.ts`: `findCopies` scans the places listed above by the search's own words (`factMatcher`:
  most of the fact's own words, all of a short one's; common words don't count); a conversation's memory copies and
  the record are one row each; a file that can't be edited (an archived database) is a row that would delete it
  whole. `deleteCopies` re-scans under the memory lock and replaces exactly the ticked sentences, ids stable across
  scans; reasoning dropped from an edited conversation; an applied import's index made again from its kept files.
- The window: after Forget, the notice adds "Also in a past conversation, the window's copy, a note and hubnx Agent's
  record of changes. Show": each copy with where and when, all ticked; "Delete those too" says "Delete the 4 ticked
  copies? This can't be undone." (and the Telegram line when a bot is connected) before Delete; the line after:
  "Forgotten in memory, a past conversation, the window's copy and hubnx Agent's record of changes." Refused while
  hubnx Agent works; hubnx Agent started again after, on the edited conversations; the window's conversation drawn again.
- Proof: `forget.test.ts` (4) and `check-memory.ts` (24 passes): copies shown, one unticked and kept, the rest gone
  from the conversation, the window's copy and the record, what else was said kept. Screen `21-memory-copies`.
- Debt: an archived database is matched by its bytes; schedules aren't held while it edits.
- A backup of memory (what an import's Undo puts back) loses a line that was only the fact, rather than gaining a
  "[forgotten on …]" line Undo would write into memory.

## Step 4's fresh review (2026-11-17): 44 findings, all fixed

Three reviewers, given the code and not this file's conclusions: imports (14), the memory record and sheet (14),
forgetting everywhere (16); 3 high, 15 medium, 26 low. Each finding has its fix and its test.
The ones that changed behavior most:
- An import's AI goes through Settings' one switch (handover, fresh start), checked as Settings checks it; it had
  kept the old company's conversation.
- Undo, in memory and in imports, never overwrites a later change: each line's newest change only, enforced in the
  core; an import's fingerprint taken in the lock at its own write.
- "Delete those too" holds hubnx Agent stopped throughout (a Telegram message could be lost mid-edit), matches each
  sentence of a two-sentence line, never edits a conversation into an unreadable one, and touches only what was
  shown (memory's copies of lines still remembered, and their record, are never offered).
- The 30-day let-go: by the calendar day promised, lines removed by hand included, hourly, never over a file it
  can't read.
- Decision 6 came from the review: Notes and Kept to search on the sheet.

## Passed (2026-11-17)

Step 4 passed on its fixes and decision 6. Step 5 (email and the calendar) starts with its plan,
sent before building: email is where prompt injection lands most.
