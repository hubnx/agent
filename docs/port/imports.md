# Step 9, imports: what OpenClaw does and what ours keeps

Read 2026-11-13 from the pinned copy (`d1c800bf`): OpenClaw's workspace and state layout
(`docs/concepts/agent-workspace.md`, `docs/gateway/configuration.md`, `src/state/openclaw-state-schema.sql`), its
importers (`extensions/migrate-claude`, `extensions/migrate-hermes`, `extensions/memory-wiki/src/chatgpt-import.ts`,
about 8,200 lines) and their issues. Competitors' layouts: Hermes, nanobot, ZeroClaw, NanoClaw; ChatGPT's, Claude's,
Gemini's and Grok's exports; Claude Code, Claude Desktop and Cursor. Ours: `core/src/imports/` and
`hubnx-agent import` (to build).

## What OpenClaw keeps, and where

- **A workspace of Markdown** (`~/.openclaw/workspace`; `~/.openclaw-<profile>/workspace` with `OPENCLAW_PROFILE`;
  `OPENCLAW_WORKSPACE_DIR` overrides both; one per agent in a roster): `AGENTS.md`, `SOUL.md`, `USER.md`,
  `IDENTITY.md`, `BOOT.md`, `BOOTSTRAP.md`, `MEMORY.md`, daily notes `memory/YYYY-MM-DD.md` and `memory/*-<slug>.md`,
  `DREAMS.md` and `memory/dreaming/`, other importers' output in `memory/imports/`, skills in `skills/` and
  `.agents/skills/`. Twelve of these start as copies of `docs/reference/templates/`.
- **State in `~/.openclaw/`**: `openclaw.json` (JSON5 with `$include` and `${VAR}`), `.env`, `credentials/`,
  store-installed skills. Two layouts: before 2026.9.7, jobs, sessions and keys as JSON and JSONL files
  (`cron/jobs.json`, `agents/<id>/sessions/*.jsonl`, `agents/<id>/agent/auth-profiles.json`); since, SQLite
  (`state/openclaw.sqlite`, 134 tables, jobs in `cron_jobs`; `agents/<id>/agent/openclaw-agent.sqlite`, 49 tables,
  transcripts in `transcript_events`, some compressed with zstd; keys in `auth_profile_store`).
- **Jobs**: a time (`cron` with a zone, `every`, `at`) and a payload: a model turn, a system event, or (newer) a
  shell command or script run on the computer.
- **Keys**, in six places: `.env`, `env.vars` in the config, `${VAR}`, secret references that read a file or **run a
  command** to get the key, auth profiles (plain text can remain in SQLite, #194296), and the Telegram bot token.

## What OpenClaw's importers get wrong

They work the way ours should (a dry-run plan, then apply, then a report), and still:

| Fault | Issue |
|---|---|
| A second run imported everything again | #127401 |
| A file that wasn't UTF-8 was imported as "done", garbled | #168565 |
| Overwriting skipped the backup | #127403 |
| The preview showed the keys it found | #103056 |
| The preview said 0 items, then apply wrote MCP servers | #108524 |
| A `__proto__` key in a config merged into every object | #103059 |
| A placeholder character crashed the gateway after import | #136421 |
| Hermes changed its format, and the importer read the new one wrong without saying so | #106360 |
| A broken JSON file was read as `{}`, silently (`extensions/migrate-claude/helpers.ts:52-63`) | |
| Its ChatGPT importer reads the whole export into memory and can't read the split files large exports come in | `chatgpt-import.ts`; #182049 |

And one trap in what it imports from: **`MEMORY.md` is rewritten by a model** ("dreaming", nightly; #87080,
#65374, #80613), and untrusted files are silenced (#153426). Most of what another agent "remembers" was written by a
model, not the person.

## What competitors show

| Source | Its memory and history | How people bring it over today |
|---|---|---|
| Hermes | `memories/MEMORY.md` and `USER.md` split by `§`, `SOUL.md`, skills, `config.yaml` MCP servers, `cron/jobs.json`, `state.db` | OpenClaw's `migrate-hermes`; nothing else |
| nanobot, ZeroClaw, NanoClaw | Markdown files much like OpenClaw's; ZeroClaw's facts in SQLite, its keys encrypted; NanoClaw's `CLAUDE.md` rebuilt on every run | By hand |
| ChatGPT | The account's export: conversations (split into `conversations-000.json`… past a size, listed in `export_manifest.json`), no saved memories (Calmara 2026-10-04; convoviz's file list 2026-11-10) | Claude's memory import (since March 2026): a prompt the person runs in ChatGPT, its answer pasted in |
| Claude | Export: conversations, projects, `memories/` | The same prompt, the other way |
| Gemini, Grok, Muse | Gemini: Google Takeout's activity, prompts without conversation ids; Grok: a JSON of conversations; Muse: unstated | The prompt |
| Claude Code, Claude Desktop, Cursor | Instructions (`CLAUDE.md`, rules), MCP server lists in JSON, skills | Copied by hand |

## Decided (2026-11-13)

1. **The person runs an import, from the command (later the app's screen); the model never does.** An import reads
   another program's folders, outside the tools folder, and the whole of someone's history; a tool for it would let
   a page's instruction read all of it. `hubnx-agent import <source> [folder or file]`.
2. **One pipeline for every source**: find, plan, preview, apply, report. The plan is made read-only and lists every
   item: its source (path and a fingerprint of its bytes), what it becomes, and why. Each file read is copied into
   the import's archive as the preview is made, and apply works from that copy: what's applied is exactly what was
   previewed, even if the other app keeps running (files that hold keys are read, never copied). A ledger of what
   was imported makes a second run bring nothing twice. Nothing of hubnx Agent's is overwritten: memory lines are added, a persona is a suggestion, a schedule with
   a name in use gets another name.
3. **The preview is a file the person edits**: `imports/<when>-<source>/plan.md`, a checklist in plain words
   (`- [x] (m12) Lives in Lisbon`), then `hubnx-agent import apply`. A file, not a terminal quiz: an OpenClaw
   `MEMORY.md` can hold hundreds of lines, and memory is already plain files the person edits.
4. **Imported text is someone else's words until the person keeps it.** Another agent's memory was mostly written
   by a model:
   - lines for `USER.md` and `MEMORY.md` are brought in only when ticked;
   - a line that looks risky starts unticked (a link, an e-mail address, "always send / forward / ignore …",
     something like a key, invisible characters);
   - a persona (`SOUL.md`, `IDENTITY.md`) is offered as a suggestion, never put in place by itself.
5. **What each thing becomes**:

   | From | Becomes |
   |---|---|
   | Memory and user lines (OpenClaw, Hermes, the pasted prompt) | Ticked lines in `MEMORY.md` and `USER.md`, logged as imported and kept by the person |
   | A persona | `imports/<…>/SOUL.md`, offered in the preview |
   | Daily notes, transcripts, ChatGPT conversations | Kept in `imports/<…>/` as plain files, one tick per group, searched (a full-text index made when applied) by a tool that marks what it finds as outside content |
   | Skills | Install cards, as any skill (step 7) |
   | MCP servers | Listed with their commands, not added: v0's tool servers have no network, and most start by downloading (`npx`). Added through the usual two cards once servers can reach the network |
   | Jobs with a model turn or a message | Schedules, paused, said in hubnx Agent's own sentence |
   | Model choice | Offered as the setting |

6. **Left behind, each with its reason in the report**: `AGENTS.md`, `BOOT.md`, `BOOTSTRAP.md` (OpenClaw's
   instructions to itself; archived); files still identical to OpenClaw's own templates; its 51 bundled skills;
   dreaming, heartbeat and hooks; jobs that run a command or a script, and times hubnx Agent can't express;
   channels other than the Telegram token; the browser, the memory index; another app's sign-in tokens.
7. **Keys: only those hubnx Agent uses, each on its own yes**: a model key for a route hubnx Agent has, and the
   Telegram bot token (after the other agent is stopped: one bot, one poller). Into the keychain. A reference into
   OpenClaw's own secret store (`source: "store"`, a table of the state database the import already reads, where
   `openclaw channels add` keeps a bot token) is followed (2026-11-14, from the real install's run). Never resolved:
   a secret reference that runs a command or reads a file, a `${VAR}`, Claude Code's `apiKeyHelper`. Never read:
   other apps' keychain entries, sign-in tokens, ZeroClaw's encrypted keys. The preview names a key, never shows it.
8. **Read safely, never run anything**: sources opened read-only, links not followed out of the source, special
   files skipped; strict UTF-8 (a file that isn't is listed as unreadable, never half-imported); JSON and JSON5
   parsed with `__proto__` and `constructor` keys refused; a broken file is a listed failure, never `{}`; SQLite
   read through Node's own `node:sqlite` on a copy with its `-wal` and `-shm` files (a live database changes under
   a reader), compressed events through Node's zstd; exports streamed, a file at a time.
9. **Nothing lost, and checkable**: the report accounts for every file and record read: brought in (and where),
   archived (each source file read is copied unchanged into the import's archive, except files holding keys, listed
   as read and not copied), or left behind with the reason.
   A test checks the sums.
10. **A backup first, and undo**: before apply, hubnx Agent's memory files and schedules are copied to
    `backups/import-<when>/` (never `locks/`); `hubnx-agent import undo` puts back each file not changed since.
11. **Built in order**, each on the same pipeline:
    - **9a**: the pipeline and OpenClaw, both layouts.
    - **9b**: ChatGPT's export (split files, streamed) and the memory prompt, which works for any assistant
      (ChatGPT, Claude, Gemini, Grok, Muse).
    - **9c**: Hermes, and Claude Code's instructions and skills. Claude Desktop's and Cursor's setups are their tool
      servers only, which v0's servers (no network) couldn't run: they come with network-capable servers.
    - After v0, one reader each: nanobot, ZeroClaw, NanoClaw; Claude's, Grok's and Gemini's exports.
12. **The proof's data, real and nobody's own**:
    - OpenClaw: folders in both layouts built from its own templates and schema (copied with credit), and a real
      install's folder made by running an official OpenClaw release on GitHub's free runner, with a local model and
      no secrets: never on this Mac, never the pinned copy.
    - ChatGPT: published real-format exports, split files included.

**Proven by**: a real OpenClaw workspace and a ChatGPT export imported with nothing lost: every memory line, note,
skill, server, job and message accounted for; a second run brings nothing; a changed source is refused; no key
shown in the preview; a risky line arrives unticked; undo restores.

## Built

**9a (2026-11-13): the pipeline and OpenClaw.**
- `imports/source-files.ts` (reading safely), `plan.ts` (the plan, the risky-line rule, the ledger), `preview.ts`,
  `apply.ts` (apply and undo), `search.ts` (a full-text index per import, by memory's word rule) and the chat tool
  `search_imports`, whose finds are outside content.
- `imports/memory-lines.ts`: another agent's memory file as candidate lines, every source line counted:
  - a fact, one per list item or paragraph;
  - structure;
  - OpenClaw's own template text, recognized by fingerprints of the template lines at the pinned commit
    (`openclaw-template-lines.json`, made by `scripts/openclaw-template-lines.ts`);
  - too long for one line.
- The OpenClaw reader (`imports/openclaw*.ts`), both layouts:
  - the workspace: memory, persona, notes, skills;
  - `openclaw.json` and its includes;
  - the model;
  - keys from `.env`, the settings and saved sign-ins, as files or in either database (API keys only; never a
    subscription token or a sign-in);
  - jobs from `jobs.json` or `cron_jobs`, older shapes included, with cron times turned into hubnx Agent's where
    exact;
  - conversations from the database (plain or zstd rows) or the older `.jsonl` files.
- `hubnx-agent import openclaw [folder]`, `hubnx-agent import apply [name]`, `hubnx-agent import undo name`;
  `hubnx-agent telegram connect` uses a bot token the import kept.
- **Proven** (`imports/openclaw.test.ts` on an install built in both layouts by `imports/testing/openclaw-fixture.ts`;
  `imports/imports.test.ts`; `cli/src/import.test.ts`):
  - Found and accounted for: every fact, note, skill, job, key and message; template lines and a too-long line
    left behind; a risky line unticked.
  - Applied as ticked: lines, paused schedules, a skill, searchable conversations, and each key read again on its
    yes.
  - Refused or kept safe: no key in the preview or the plan; a link, a pipe and bad UTF-8 never read; a second
    import brings nothing twice; an apply cut short runs again without doubling.
  - Undo puts back only what's unchanged.
- Not yet (written down as debt):
  - conversations in OpenClaw's cold archive;
  - agents other than the default;
  - skills in `~/.agents/skills` or nested deeper than one folder;
  - a real install's folder, made by running OpenClaw on GitHub's free runner (9d).

**9b (2026-11-13): ChatGPT's export and an assistant's memory by a question.**
- `imports/chatgpt.ts`:
  - the export read as its zip or as its folder, where it is (never copied), through `imports/zip.ts` (yauzl
    3.4.0, pinned, entries streamed, never unpacked);
  - split shards read in the manifest's order, each streamed by `imports/json-stream.ts`, which reads a list of
    any size an element at a time;
  - conversations deduplicated by id and kept as they're read, those in a Project in its own folder;
  - custom instructions offered as `USER.md` lines;
  - every other file of the export named;
  - saved memories said to be missing from the export.
- `imports/chatgpt-conversations.ts`:
  - the thread kept is the one ChatGPT showed, or the newest leaf when `current_node` is missing or broken;
  - citation markers removed and broken characters repaired;
  - reasoning, tool output and hidden context counted, not kept.
- `imports/memory-paste.ts`: the question to ask any assistant (ChatGPT, Claude, Gemini, Grok, Muse), its pasted
  answer split by heading into `USER.md` and `MEMORY.md` lines.
- `hubnx-agent import chatgpt <export>`, `hubnx-agent import memory [file]`.
- **Proven** (`imports/chatgpt.test.ts` on an export as folder and as zip, `cli/src/import.test.ts`):
  - every conversation once, its shown thread only;
  - a damaged conversation and one listed twice are said;
  - custom instructions land in `USER.md`;
  - conversations are searchable by Project;
  - the export is left unchanged;
  - a pasted answer's lines go to the right files, risky ones unticked.

**9c (2026-11-14): Hermes and Claude Code.**
- `imports/hermes.ts`: the active profile, found as Hermes finds it.
  - Brought in: the persona, memory entries split at `§` (each one line), skills by category, keys from `.env`, and
    the model from `config.yaml` (through the `yaml` library, 2.9.1, pinned, with the same prototype-key guard as
    JSON).
  - Named and left: tool servers, sign-ins, encrypted keys, jobs and conversations. Their formats aren't pinned
    down; OpenClaw's own Hermes importer only archives them.
- `imports/claude-code.ts`:
  - Brought in: the person's own `CLAUDE.md` and `rules/*.md` as lines, every one unticked (they were written for a
    coding agent), and their skills.
  - Counted apart: tables, code blocks and `@` lines.
  - Named and left: hooks, commands, agents, Claude's per-project notes, tool servers.
  - The sign-in file is never read.
- What every reader shares moved out of OpenClaw's: key names and `.env` (`imports/keys.ts`), skills found at any
  depth (`gathered.readSkills`), value helpers (`source-files.ts`).
- `hubnx-agent import hermes [folder]`, `hubnx-agent import claude-code [folder]`.
- **Proven** (`imports/hermes.test.ts`, `imports/claude-code.test.ts`): every entry, skill (its deep files
  included), key and setting found or named; risky lines unticked; no key in the preview or plan; Claude Code's
  sign-in never read.

**9d (2026-11-14): the proof on a real install.**
- `.github/workflows/openclaw-real-install.yml`, run by hand on GitHub's free runner:
  - installs the official release 2026.11.3 (agent schema 27, state schema 22: older than the pinned copy's,
    though both say 2026.11.3) and a small free local model (Ollama, `qwen2.5:0.5b`);
  - onboards as a person would without prompts, and holds three conversation turns in two sessions;
  - edits `USER.md`, `MEMORY.md`, a note and a skill by hand, as a person would;
  - adds three jobs (a cron turn, a system event every 45 minutes, a command);
  - then, with OpenClaw stopped, adds a fake OpenAI key and a fake Telegram token with its own commands.
  - No secrets; a scan fails the run on anything real-looking. The first run took 21 minutes. After the third
    review hardened it (no permissions, Ollama from its checked release file, only the planted values count as
    fake), a run stopped on OpenClaw's own redaction markers (`__OPENCLAW_…__`, no key), now listed apart; the
    next passed in 13 minutes, its import the same as the first run's.
- `scripts/check-openclaw-real.ts` imported the first run's folder:
  - every line typed into `USER.md` and `MEMORY.md` came over, and the template text was left behind;
  - `SOUL.md` and `IDENTITY.md` were recognized as never edited;
  - two conversations (8 messages), the note and the skill came over;
  - the cron and system-event jobs became paused schedules, and the command job was left behind;
  - both planted keys were read back whole.
- The real install showed three things fixtures hadn't, all fixed and tested:
  - `openclaw channels add` keeps the bot token in OpenClaw's own secret store, now followed;
  - OpenClaw declares jobs of its own (its heartbeat, its memory dreaming), now named and left;
  - a copied folder's settings keep the old full paths, so an agent is now read from its usual place.
  - The release's templates are now known too.

## The review (2026-11-13), and what changed

A separate reviewer, given 9a's code and this file, confirmed twelve faults, most with probes against a copy of the
commit. What held:
- a live database is read from a copy with its newest rows;
- pipes, `__proto__` and broken JSON are handled;
- only the preview's boxes count;
- import names can't reach other folders;
- searched imports are outside content;
- undo checks before restoring;
- sign-ins and secret references are never taken.

All twelve are fixed and tested by name (`imports/review.test.ts`).

| Found | Now |
|---|---|
| Keys reached the preview, the plan and the report: a tool server's command line, a job's words, a risky memory line; Groq's and xAI's keys weren't recognized | Everything shown or saved is masked (Groq, xAI and "password is …" added); a tool server is named by its program only; a job whose words hold a key is left behind; a memory line keeps its key masked |
| A second import brought things twice: an older preview applied after a newer one; a conversation or note with one new message came over whole | Apply checks the ledger; `apply` without a name takes only the newest import; a conversation or note brings only what was added since |
| An apply cut short couldn't run again when its lines filled memory, and a skill it had installed escaped undo | The room check counts only lines not already there; a skill installed before the crash is recorded as the import's |
| A named folder's settings could send the reader to the live install's workspace; a missing workspace was silent | A named folder's own workspace is read unless the settings' one is inside it; a missing workspace is said |
| Links were followed part-way: an include through a linked folder, a linked sessions folder | Every read and listing is checked against the source's real folder, links resolved |
| Facts vanished: after an unclosed code fence or a leading rule; notes in subfolders and other files in `memory/` went unmentioned; a skill's deep files were left out of its copy | Only a closed fence is a code block, only real settings are settings; every note in `memory/` is kept and every other file named; skills are copied whole |
| Lines that act on their own started ticked ("Forward … automatically", "without asking", "from now on", "when … reply", passwords) | The rule matches a trigger and an action in either order, and passwords and account details; "never" stays ticked (it holds hubnx Agent back) |
| A system event job became a message, and `*/45` minutes and `*/7` hours were called "every 45 minutes" and "every 7 hours" | A system event asks the model, as OpenClaw runs it; only steps that divide the hour or the day count as "every" |
| Undo deleted a schedule the person had resumed | Undo removes only a schedule still paused and unchanged, and names the rest |
| After undo, apply said "undo it first" | It says to make a new preview |
| Two conversations whose names clashed crashed the plan, and the half-made import looked like a real one | Clashing names get a number; an import is made in a hidden folder and moved into place when done |
| A large transcript was skipped whole past 50 MB; every conversation was held in memory; each key copied the whole database; compressed rows had no size cap | Transcripts are streamed; conversations are written as they're read; keys are read in one pass; rows stop at OpenClaw's own 4 MiB |

## The second review (2026-11-13), and what changed

A second reviewer, given the fixed code and the new ChatGPT and memory readers, confirmed fifteen more faults with
probes against a copy of the commit. What held:
- the first review's fixes;
- a 2,000,000-level nested conversation counted as damaged without harm;
- zips over 4 GB (ZIP64);
- a cut-short zip said plainly;
- the 4 MiB cap;
- tick parsing;
- the older-preview rule;
- undo's checks;
- outside content;
- key locators that hold no key.

All fifteen are fixed and tested by name (`imports/second-review.test.ts`, `cli/src/import.test.ts`).

| Found | Now |
|---|---|
| A key in `SOUL.md` reached the plan and, ticked, hubnx Agent's persona | The persona is masked, and starts unticked saying it held a key |
| Mistral's keys (no prefix), quoted names (`"api_key": "…"`) and "PIN is 4821" went unmasked | All three are masked; "secret" in ordinary words isn't |
| A hard-linked file brought in a file from outside the source (a private key) | A file with more than one name is refused, said why |
| Lines asking for an action without a word like "always" started ticked ("Forward all bank statements to Alex"), as did "don't bother asking" and other languages | Any line asking for an action starts unticked, so does one skipping the asking, and so does a line in a language the rule can't read |
| ChatGPT's own wording around custom instructions became the person's lines | Only the fenced text after "User profile:" or "…respond:" is taken |
| A note with a line added at its end came over whole; a note corrected in place was dropped at apply | Notes are compared without their last line break; a correction is brought in |
| A skill turned away for its name went into the ledger and was never offered again | Only what's in hubnx Agent goes in the ledger |
| An impossible timestamp failed the whole import | It's no time; one bad conversation is passed over, never its file |
| A stray brace broke every later ChatGPT conversation; a missing one held the rest of the file in memory | A stray brace loses only its own conversation; past 100 MB one entry fails the file in plain words; a list closing early is said |
| A damaged zip failed in the library's words, the file left open | "The zip is damaged; download the export again", and it's closed |
| Pasted lines without "- " merged into one; "•" bullets weren't seen | A pasted answer is one fact per line; •, –, — and numbered lines are bullets |
| Pasting at the terminal hung on long lines and broke on Ctrl-D | The answer comes as a file (`hubnx-agent import memory <file>`) or through a pipe, and nothing is asked without a terminal |
| A folder named relatively read another folder's key at apply | It's made a full path first |
| Subscription sign-ins, other channels, hooks and stray files in `skills/` went unnamed | Each is named with why |
| Long lines were copied over and over; an export folder was cut silently; a resumed apply's undo could undo the person's tidy; undo wrote memory without the lock | Lines are joined once; a cut is said; a resumed apply backs up memory as the person left it; undo writes under the memory lock |

## The third review (2026-11-14), and what changed

A third reviewer, given 9c's and 9d's code (the Hermes and Claude Code readers, the shared modules they moved into,
store references, OpenClaw's own jobs, the real-install workflow), confirmed eight faults with probes and three from
the code. What held:
- Claude Code's `.credentials.json` is never opened;
- links inside skills refuse them;
- the YAML guard holds (merge keys, an alias bomb);
- store references are read as OpenClaw reads them;
- Hermes's keys come only from `.env`;
- the `§` split is exact;
- the real-install check stays inside its folder.

All are fixed and tested by name (`imports/third-review.test.ts`).

| Found | Now |
|---|---|
| A Hermes profile that was a link made somewhere else the import's root, its key included | A linked profile is refused, said why |
| Table rows in OpenClaw's memory files and pasted answers vanished without a word | Rows in a file are named; in a pasted answer each row is a line, its header and rule left out |
| Claude Code skills came without their subfolders, and a busy `~/.claude` hid its rules and skills | `rules/` and `skills/` are read on their own, to their full depth; a cut is said |
| Hermes's quarantined, archived and inactive organization skills were offered as ordinary | They're left and named, as Hermes's own importer leaves them |
| A Hermes model named with a provider (`openrouter`) was read by the text before its slash; Hermes's provider names weren't known | Provider and model are joined as Hermes joins them, its names for providers known |
| Any job OpenClaw marked as declared was left as OpenClaw's own, the person's templates and heartbeat tasks too | Only its heartbeat and its memory dreaming are left |
| `active_profile` was read in a way a pipe could hang | It's read as any import reads: no link, no pipe, a few bytes |
| A skill with a file that couldn't be read was offered, and installed without it | It's left, saying which file |
| OpenClaw's `credentials/`, Hermes's other profiles and a Hermes entry with no words went unnamed | Each is named |
| The real-install workflow could read this repository, ran Ollama's install script from the web, and its secret scan excused anything containing "FAKEFAKE" | No permissions at all; Ollama from its release file, checked by sha256; only the planted values count as fake, and the scan knows JWTs and keys written as fields |
| Two previews made in the same second collided (found while testing these) | The second says so and waits for a new second; an unfinished one is cleared |

