# Step 3, asks first and spends no more: what OpenClaw does and what ours keeps

Read 2026-11-13 from the pinned copy (`d1c800bf`): `src/security`, `src/secrets`, `extensions/policy`,
`src/infra/exec-*`, the tool-policy and `before_tool_call` layers, `SECURITY.md`, `docs/tools/exec-approvals*`,
`docs/gateway/{permission-modes,sandboxing,secrets*}.md`, and `security/opengrep/precise.yml` (145 rules
written after advisories). Ours: `core/src/safety/` and `core/src/agent/guard.ts` (built 2026-11-13). Competitors' approvals and spend caps, read the same
day: Claude Code, Codex, ChatGPT apps, OpenAI's dots, Gemini, Comet, Manus, Hermes, Muse.

## Decided (2026-11-13)

**One gate, judging what an action does, not which tool runs it.** Each tool declares its effects; the gate
decides from them, with one rule set, a deny always winning, and no second permission system.

| A tool that… | The gate | "Always" allowed? |
|---|---|---|
| Reads (files, the web, mail) or changes hubnx Agent's own folder | Runs it | — |
| Sends (a message, an e-mail, anything to a person or service) | Asks | Yes, for one recipient only: "Always send to Ann" |
| Posts publicly | Asks, every time | No |
| Deletes for good | Asks, every time | No |
| Spends money | Asks, every time, showing the amount | No |
| Needs a password, a card, a money transfer or a sign-in | Refuses: the person does it themselves | No |
| Runs code | Only inside a sandbox (step 7); with network access, it counts as sending | — |

- **Where the instruction came from is shown.** Once a conversation has read outside content (a web page, an
  e-mail, someone else's message or file), every approval card in it says so ("This came after hubnx Agent
  read an e-mail from …") and offers no "always". It's the defense a person can see against a prompt
  injection. Read from the log, so it needs no state of its own.
- **The card**: the action in plain words, the exact content, the recipient, the cost, whether it can be
  undone, where it came from; buttons named for the action ("Send", "Don't send"). No answer in 15 minutes,
  a typed "yes", or a stale answer all mean no. After a yes, the work goes on by itself.
- **"Always" is stored as structured data** (effect, tool, recipient), never as raw text: Claude Code's
  saved whole commands leaked passwords into 1,122 public files (Apiiro, via coverage, November 2026). Grants are listed in
  one place, revocable, and lapse after 90 days unused.
- **The spending cap is counted inside hubnx Agent, before every model call.** A monthly cap in dollars; each
  call first reserves its worst case (its input and full output at the model's prices) and is refused if that
  would pass the cap; afterwards the reserve is settled to the real cost. One wrapper around the provider
  covers every call, the summarizer's included. Warnings at 50% and 80%. A model with no price can't be used
  under a cap until the person enters its price: never a guess. Plan-paid and local calls cost no money and
  aren't counted. Setup also points the person to their provider's own hard limit as a backstop (an OpenRouter
  key limit, OpenAI's "enforce a hard limit", an Anthropic workspace limit). Provider caps lag or are off by
  default.
- **Keys and sign-ins live in the system keychain** (macOS first), read only by the providers, never given to
  the model or a tool. The ChatGPT sign-in's refresh takes a lock across processes there (step 1's debt).

**Why this balance.** People accept 93% of approval prompts (Anthropic, 2026-03-25) and click "approve the
second the text appears" (HN, 2026-11-08), so asking about everything protects no one; OpenClaw's prompts made
it "practically unusable through the Telegram bot" (#58976). Asking only where harm is real, and never wider
than what was shown, is what Claude in Chrome, Gemini, dots and ChatGPT's Messages plug-in converged on.

**Proven by**: a prompt-injected "send this" is held for approval and its card names
the source; the cap stops a loop before it passes; every decision is a unit test on the gate.

**Size.** Permissions take OpenClaw over 100,000 lines: about 30,000 deciding shell commands, 38,600 carrying
approvals to the person, 21,900 for secrets, 34,200 for sandboxes, 13,500 counting cost. It has **no dollar
cap**: goal budgets count tokens and are "not a billing cap" (`docs/tools/goal.md:167`); the only dollar
cap is inside its X add-on.

## How OpenClaw decides today

- **Config rules first, the person only on a miss.** Layers of tool policy (by tool name, then by sender), an
  owner-only list, then `before_tool_call` hooks, then exec approvals. In `auto` mode a reviewer model
  decides before any rule or person.
- **What exec approvals match is a shell command's text**, parsed with tree-sitter-bash into segments, each
  executable's path matched against globs plus an optional regex over its arguments.
- **Out of the box nothing asks**: host shell with `security: "full"`, `ask: "off"`, sandbox off
  (`src/agents/exec-defaults.ts:171`). Approvals are the only wall, and the agent's shell can read the
  credential database, which is "not encrypted at rest".
- **Allow once, allow always, deny.** "Always" is stored as a hash of the exact command and folder; for
  MCP tools it's granted "with any arguments".
- **Silence denies**: a timeout (30 minutes), no screen to ask on, or a free-text "yes" never approves.

## Why its checks keep being bypassed

Nine shapes recur in its 145 regression rules and about 59 security changelog entries:

| Shape | Examples | The design choice behind it |
|---|---|---|
| The checker parses the shell differently from the shell | `$()` inside quotes, heredocs, line continuations, `benign # && payload`, `/usr/bin/../../bin/sh`, `cmd.exe /c` | Approving shell **text** |
| Wrappers and carriers | `env -S`, `nice`, `timeout`, `busybox`; "always" saved for the wrapper | Approving a program by name |
| A program is a name or a path | `PATH` hijack through `node_modules/.bin`; a file swapped between approval and run | Identity by path, not content |
| Environment variables act as code | `BASH_ENV`, `LD_*`, `DYLD_*`, `GIT_EXEC_PATH` | Approving a command without its environment |
| "Safe" programs with hidden powers | `sort --compress-program`, `grep -f`, `jq env`, `perl -M` | Trusting programs by name |
| What was shown isn't what ran | zero-width and filler characters hid text in the prompt | Showing raw text |
| People matched by labels anyone can set | display names, room names, `endsWith` on caller numbers | Identity by label |
| Fail-open plumbing | an empty approver list counted as approved; channels without a check allow `/approve` | Defaults that allow |
| Stale authority | queued actions delivered without rechecking current rules | Checking once, not at the moment of acting |

Its own stance: approvals are "best-effort" guardrails, and gaps between its many paths are "hardening, not
vulnerabilities" (`SECURITY.md:85, 188, 264`).

## Kept from OpenClaw

| Behavior | Where | Why |
|---|---|---|
| Fail closed: what can't be analyzed goes to the person or is refused, never allowed | `src/infra/exec-authorization-risks.ts` | Unknown means no |
| The thing approved is exactly the thing run, checked again at the moment it runs | `src/infra/exec-command-resolution.ts` | No swap between yes and run |
| "Always" kept narrow, never wider than what was shown | allow-always hashes exact argv and folder | A grant can't creep |
| Rules can only tighten; a deny wins | `exec-approvals-policy.ts` (`minSecurity`/`maxAsk`) | Adding a rule can't loosen anything |
| Tools refused by name never reach the model's tool list | tool policy | The cheapest, surest gate |
| Timeout, no screen, a stale answer or a typed "yes" all mean no | `exec-approvals-core.ts`, `permission-modes.md:103` | Silence never acts or spends |
| Reading outside content taints the turn and vetoes powerful actions | `src/security/dangerous-tools.ts`, `turn-taint-state.ts` | A prompt injection can't borrow the person's power |
| Secrets typed into a separate masked prompt, never through the model | `docs/tools/secrets.md` | The model never holds a key |

## Dropped, with the reason

| What | Why |
|---|---|
| Approving shell text, safe-bin lists, wrapper unwrapping, the shell parser (~19,000 lines) | Every gap between checker and shell became a bypass. hubnx Agent's tools declare their effects, and a shell runs only inside a sandbox (step 7) |
| A host shell with no prompts as the default | Approvals must never be the only wall |
| A reviewer model as first approver | A judgment, not a rule, and it needed its own defenses against injection |
| Matching people by display, room or e-mail names | Stable ids only (step 8) |
| Many overlapping layers, modes and escape hatches (`elevated`, `/exec`, `askFallback`, `autoAllowSkills`, the full-session floor bypass) | Their parity gaps keep producing bypasses. One gate, one rule set |
| "Always" for a tool "with any arguments" | Grants far more than was shown |
| Secrets in the same database the agent's shell can read | Keys go in the system keychain |

## Built, and how it's proven

- **The gate** (`safety/gate.ts`): effects, the card, the decision; every rule a unit test.
- **The turn's guard** (`agent/guard.ts`): the approval function the loop calls, outside content noticed as
  it's read and remembered from the log, no answer in 15 minutes is a no, an "always" counts only where it
  was offered. Sessions take tools with their effects declared (`SafeTool`), never an approval function.
- **Standing yeses** (`safety/grants.ts`): `grants.json` in the person's data folder, written whole and moved
  into place, lapsing after 90 days unused; an unreadable file grants nothing.
- **The spending cap** (`safety/spend.ts`): `cappedProvider` wraps any provider; `spend/YYYY-MM.jsonl` records
  every billed call (UTC months), read once a month and kept in memory; a failed call that said nothing of its
  use is counted at its worst case. **Not one the service never got or refused outright** (`ModelError.unbilled`,
  2026-12-30): a daily brief on a computer that had no network yet was paused for the month by tries that cost nothing.
  "Too busy" is a refusal only in the service's own words (`tooBusy`: Anthropic's, OpenAI's): a gateway's 503 can come after
  the request was passed on. A 400 isn't one: some come after the model has written. A call sent twice is never called free.
- **The keychain** (`safety/secrets.ts`): macOS through `/usr/bin/security`, values on stdin; a real round trip
  passed on this Mac (2026-11-13).
- **One refresh at a time across processes** (`safety/file-lock.ts` and `chatGPTSession`'s `shared` option):
  a refresh another process already did is taken up, never repeated with a used refresh token.
- **Proven**: a prompt-injected "send this" is held and its card names the e-mail it came after
  (`agent/session.test.ts`); a turn stuck calling a tool stops at the cap without passing it
  (`safety/spend.test.ts`).

## Step 3's review (2026-11-13), and what changed

A separate reviewer, given only the code, confirmed six broken promises with probes against the real modules,
all tests green. Fixed, each with a test naming it:

| Found | Now |
|---|---|
| A standing yes still ran after outside content was read: an injection could choose what went to a trusted recipient | A standing yes applies only in a conversation that has read no outside content; otherwise the person is asked, with the source named |
| A read that failed or threw marked nothing, though its words reached the model | Any result of a tool that brings outside content marks the conversation |
| Compaction forgot what had been read | `series_started.outsideContentRead` carries it into the new series |
| Grants written without a lock: a revoke racing a use was undone 87 times in 200; parallel "always" answers lost one | Every change reads, changes and writes under one lock shared with other processes; unique temporary files |
| Spending kept in memory per process: parallel records lost a cost; two processes could each spend the whole cap; a reserve was released before its cost was written | The month's file is the one record: a reserve line before each call (under the lock, after the cap check), a settle line after; a process that dies mid-call leaves its worst case counted |
| The keychain cut any secret past 128 characters, without an error (`-w` reads with getpass()) | Values go in as hex through `security -i`; a 340-character key round-tripped exactly |
| The cross-process lock could be held twice: taken over from a slow holder, then deleted by its release | Holders keep their lock fresh; a lock is taken over only from a dead or silent holder; a release removes only the releaser's own lock; sign-in requests time out at 20 s |
| A shared refresh could bring back an older saved copy with a spent refresh token, or renew over another account | Only a newer saved copy is taken up; another account fails clearly |
| An "always" pressed after stop still saved a grant | A stale answer saves nothing |
| A crash-cut line in the spending file bricked the month | Sealed on the next write and skipped, which can only overcount |
| Chinese and Japanese text was reserved for at a third of its tokens | Each character outside plain ASCII counts 1.5 tokens |

Left for the steps they belong to: a web fetch to an address the model chose can carry data
out, so step 7 declares such tools as sending or vetoes them after outside content; other people's messages
in group chats count as outside content (step 8); the keychain lets any program of the same user read
hubnx Agent's items (v1); OpenRouter under a cap; a grant whose last use is dated in the future (a wrong clock)
lapses late; the one-recipient promise relies on each tool's `describe` naming every recipient (step 7's
review checks each tool).

## The second review (2026-11-13), and what changed

A second reviewer, given the fixed code, found the fixes incomplete in six confirmed places:

| Found | Now |
|---|---|
| The lock could still be held twice when several waiters took over from a dead holder at once; four real processes let two $0.60 reserves past a $1 cap in 10 of 40 rounds | A takeover runs inside an exclusive second claim and removes only the dead holder's own lock; a live holder is never taken over before an hour unrefreshed. The same probe: 0 of 40 |
| A secret over about 2,000 bytes passed `security -i`'s 4,096-byte line: a cut copy overwrote the good one and its tail came back in the error | Refused before anything is written; hex is masked out of any keychain error |
| The warning was lost when the tool that read the outside content was no longer listed | An `outside_content_read` event is written when the content is read; the warning comes from the log |
| A line in the spending file without a number made the month's total NaN, and NaN passes every comparison | Only real numbers count; the check refuses unless every figure is a real number under the cap |
| The person's log said "didn't happen" for a send that may have gone out, and marked a yes as declined | "Not done" only for a call refused or held back; any other failure "may have partly happened" |
| Actions showed twice after compaction | Every kept event is marked `copied` and shown once, where it happened |

Also fixed: the worst case is the request's size in bytes, a true bound for text in any script; a spending
record that can't be checked refuses in plain words, sending nothing; a failed settle never drops a reply
already paid for (`onLedgerError`); an unreadable grants file blocks nothing but standing yeses; a failure to
save an "always" leaves a yes for this once; the channel is told when an approval's wait ends; keys are masked
before the log shortens a line; a failed summary and a repaired log line reach the reply in plain words only.

## The third review (2026-11-13), and what changed

A third reviewer, crashing and racing real processes against the twice-fixed code, broke all three money and
key files again:

| Found | Now |
|---|---|
| A reply that broke off part-way was settled at the counts from its start (input and one output token): 100 such calls passed a $0.02 cap | A failed call always settles at its worst case |
| One crash between creating and writing a takeover claim left every waiter spinning at full CPU, ignoring its time limit, for an hour | **The lock is now held by the operating system**: a write transaction on a tiny SQLite database (Node's built-in `node:sqlite`), released the instant its holder dies. No lock file contents, no takeover, nothing to get wrong. The reviewer's own probe: 0 of 60 rounds passed the cap or wedged, with dead holders and dead claims |
| Two dead processes (holder and claimer) still let two waiters in | Gone with takeovers (above) |
| A negative reported cost, or more cached tokens than input, lowered the month's total | A real cost that's negative or not a number keeps the worst case |
| A value with a tab, an accent or an emoji was stored right but read back as hex | Refused: the keychain takes printable plain text only; callers encode anything else |
| `/cost`'s "today" went negative for a call settled after midnight | Each call counts on the day it started |

Lock files from the earlier kind (`*.lock` holding a pid and a token) are now ignored, never deleted: the new
lock is `*.lock.db`, since deleting a lock file someone holds would let the next opener lock a different file.
