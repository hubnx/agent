# The rewrite: OpenClaw → hubnx Agent

**Method (decided 2026-11-12): every OpenClaw module is read and decided; the behavior worth keeping is
rewritten, smaller and ours. The lines aren't copied one by one.** Rewriting every line one by one, at
OpenClaw's size, would take years and give back a codebase as big as the original, which is the
problem itself (below). The ledger still accounts for every line: no module is left unread.

## How big OpenClaw is

Measured at the pinned commit `d1c800bf` (2026-11-12, version 2026.11.3) by `scripts/upstream.sh measure`;
the per-module numbers are in [ledger.csv](ledger.csv).

| Part | Code lines | Test lines | What it is |
|---|---:|---:|---|
| `src/` (the core) | 2,812,487 | 3,783,611 | The Gateway (the always-on process the channels, apps and model calls go through), agents, config, cron, sessions, skills, memory, security |
| `extensions/` (197 plugins) | 1,123,280 | 1,181,062 | Chat channels, model providers, tools, memory backends |
| `ui/` | 748,140 | 921,834 | The Control UI, the web page that runs the Gateway |
| `apps/` | 450,123 | 392,793 | macOS, iOS, Android and Linux companion apps (Swift, Kotlin) |
| `packages/`, `crates/` | 150,402 | 105,607 | Shared libraries: the model layer, the Gateway protocol, the plugin SDK, a Rust node host |
| `scripts/` and other repo tooling | 1,039,233 | 879,071 | Build, CI, release, benchmarks, its own AI-agent instructions |
| **Total** | **6,325,646** | **7,263,978** | Plus 694,715 lines of docs and 857,488 of data, in 64,686 files |

In early 2026 [NanoClaw's README](https://github.com/nanocoai/nanoclaw) put OpenClaw at "nearly half a million
lines of code". It has grown more than tenfold since, merging "a PR roughly
every two minutes" (#5799) and over 16,000 pull requests from 933 contributors for its 2.0. At 20,000
reviewed lines a day, a fast pace, the code alone would take about 316 working days, and about 680 with its
tests.

## The decision each module gets

Every row of [ledger.csv](ledger.csv) carries one of these:

| Decision | Means |
|---|---|
| `core` | Rewritten into hubnx Agent's core, in step order, each step's notes in this folder (step 1: [models.md](models.md)) |
| `plugin` | Rewritten later as an optional plugin, once the core's plugin interface exists |
| `compatible` | Not rewritten, but hubnx Agent reads what it reads or writes: skills (`SKILL.md`), the workspace files (`AGENTS.md`, `SOUL.md`, `USER.md`, `MEMORY.md`), an OpenClaw install's config to import |
| `drop` | Not needed, with the reason (OpenClaw's own CI, its benchmarks, a provider a generic one covers) |
| `undecided` | Not yet read; nothing stays here once its area is reached |

## How one module is rewritten

1. Read OpenClaw's module and its tests. Their tests are the specification of behavior we keep.
2. Write the behavior down in the ledger row's notes or a file under `docs/port/`: what it must do, and
   its traps (each OpenClaw fix for a CVE is a trap we must not reintroduce).
3. Write ours, with our own tests naming the rule each guards. Smaller is the goal; a module ours that is
   as big as theirs means the design was copied, not rethought.
4. Set the row's `our_module` and `status`.

## License and name

- OpenClaw is MIT: we may copy, change and sell its code if its notice stays. Its license is kept in
  `LICENSES/openclaw-MIT.txt`, and a file adapted closely from one of theirs says so in its first comment
  (`Adapted from OpenClaw src/…, MIT`).
- Never "OpenClaw", "claw" or the lobster in our name, look or domain: the foundation's name, and the
  product renamed twice already over trademarks. "Imports from OpenClaw" is plain description, and allowed.

## The reference copy

`local/upstream/openclaw/` holds OpenClaw at the pinned commit (`scripts/upstream-commit.txt`), fetched by
`scripts/upstream.sh fetch` and ignored by git. It is untrusted: never install its packages, run its
scripts or open it as a project. OpenClaw changes every day; the pin moves only on purpose, and a move
re-measures and lists the modules it changed (debt: that comparison isn't built yet; build it with the
first move).
