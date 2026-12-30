# Step 7, tools, sandboxed: what OpenClaw does and what ours keeps

Read 2026-11-13 from the pinned copy (`d1c800bf`): `src/agents/sandbox`, `src/process`, `src/skills`, `src/mcp`
and the MCP client, the web tools and `src/infra/net`, `extensions/browser`, `skills/`, their docs; its 722
security advisories. Competitors: Claude Code, Codex CLI, Claude Desktop, ChatGPT, Cursor, Hermes Agent, Goose,
Cline, Gemini CLI. Ours: `core/src/tools/` (to build).

## What OpenClaw does

- **Its sandbox is a container, and it's off by default** (`docs/gateway/sandboxing/modes-scope-and-backend.md:15-17`):
  Docker (the default backend), Podman, SSH or remote backends; nothing that works without installing Docker
  (#163540 asks for one: "Docker requires a container runtime and image lifecycle"). Its docs: "not a perfect
  security boundary". MCP servers and plugins run on the host either way.
- **File tools reach the whole computer by default** (`tools.fs.workspaceOnly` is optional), and the default
  workspace sits *inside* the folder that holds its credentials (`docs/concepts/agent-workspace.md:13,29`).
- **Guards live in its own process, so the model walks around them**: when `web_fetch` refused 127.0.0.1, "the
  next thing it did was switch to exec and curl the URL anyway" (#76260).
- **Web fetch is well guarded** (DNS resolved, private addresses refused, the address pinned, redirects checked
  again: `src/infra/net/ssrf.ts`), but has no rule about where an address came from; 37 advisories are about
  fetches, mostly call sites that skipped the guard.
- **MCP**: a tool marked `readOnlyHint` skips approval (`src/agents/mcp-codex-tool-approval.ts:61-82`), though the
  MCP spec says annotations "MUST" be treated as untrusted; "Allow Always" holds even when the arguments change.
- **Skills**: `SKILL.md` folders whose installers (Homebrew, npm, downloads) run on the host and whose keys go into
  the host's environment (#78528: they "still leak into exec child environments"); a ~20-pattern scanner. Its
  skill store, ClawHub, had 341 malicious skills of 2,857 (ClawHavoc, February 2026), 335 asking the person to
  paste a "prerequisite" command.
- **A timed-out command** is reported honestly ("external side effects may already have completed… Do not
  automatically rerun", `src/agents/bash-tools.exec-output.ts:52-53`), but a timed-out media send reported failure
  for media that was delivered, and retries posted it twice (#104480).
- Advisories: 47 on the sandbox (escapes through host-side file bridges and symlinks; sandboxed agents starting
  unsandboxed children, CVE-2026-32048, 9.9), 37 on fetches, 14 on skills, 12 on MCP.

## What competitors show, and what people say

| Product | Shell sandbox | Files | Network | MCP and skills |
|---|---|---|---|---|
| Claude Code | Off by default; the system's own (Seatbelt on macOS, bubblewrap on Linux) | Writes its folder; **reads everything, `~/.ssh` included** | A proxy, allow-list starts empty | Servers run outside the sandbox |
| Codex CLI | **On by default**; Seatbelt from `(deny default)`, bubblewrap | Writes its folder; `.git` and its own settings read-only | Off by default | Asks for tools not marked read-only |
| Cursor | Seatbelt, Landlock or bubblewrap | Protects `.git/hooks`, `.vscode` | Blocked by default | Asks |
| Hermes Agent | On the host unless Docker or remote | — | Fetches pinned to the checked address, every redirect checked again | Servers get a filtered environment |
| Goose, Cline | None (Goose removed its Seatbelt mode) | — | — | Autonomous by default |
| Claude Desktop, ChatGPT | Desktop extensions run with the person's rights; ChatGPT runs remotely | — | ChatGPT opens only addresses already in its index | One click (Desktop); `readOnlyHint` respected (ChatGPT) |

- **The 2026 escapes didn't break any sandbox**: each had the agent write a file that something trusted outside
  later read or ran (Claude Code's settings file, CVE-2026-25725; Cursor's, CVE-2026-26268). "None… broke the
  sandbox itself" (Cloud Security Alliance, 2026-07-22). Hermes's own security policy: "The only security
  boundary against an adversarial LLM is the operating system."
- **Anthropic's web fetch opens only addresses that appeared in the conversation**, never one the model made up,
  and refuses private addresses; a page can still list its own addresses, so leaks letter by letter remain
  possible (Embrace The Red, 2026-02-04).
- **What people complain about**: a sandbox that breaks ordinary work (Claude Code: localhost blocked, 81
  reactions, #28018; Go's TLS, 70, #23416; `git add .`, #78419; its sandbox library "leaks dotfiles", 81,
  sandbox-runtime #139); sandbox setup failing on real machines (Codex on Windows, 125 comments, #51601); rules
  written in a prompt not enforced; the model using another tool to get round a guard; timeouts causing double
  sends; MCP servers no one can see into.

## Decided (2026-11-13)

**1. Two folders, side by side, never one inside the other.** hubnx Agent's own data folder (macOS:
`~/Library/Application Support/hubnx Agent/`) holds what hubnx Agent trusts: standing yeses, spending, logs, locks,
memory, schedules, installed skills, MCP settings. The tools folder (`~/hubnx Agent/`, visible in Finder) is where
tools read and write, and where the person drops files to share. No tool can reach the data folder: the
sandbox denies it, and the file tools refuse it, resolving every path (and any link in it) first.

**2. File tools work in the tools folder only**: read, list, write, delete. A write over a file or a delete keeps
the old version in the data folder for 30 days, so nothing is lost and they run without asking; the person's
log shows each one. Files elsewhere on the computer aren't reachable in v0: the person puts what they want to
share in the tools folder.

**3. A command runs only in the system's own sandbox, never outside it**: Seatbelt on macOS, bubblewrap on Linux
and the Raspberry Pi, through `@anthropic-ai/sandbox-runtime` (Apache-2.0, the library Claude Code uses) behind
one module of ours, pinned to an exact version. No Docker. It reads the tools folder and the system's own
program folders, writes only the tools folder and a temporary folder, and has no network in v0. There's no way
for the model to ask to run outside it, and when the sandbox can't start, the command is refused in plain
words. A command's run can change files in the tools folder (written down as debt).

**4. A timeout means "it may have happened"**: the command and everything it started are stopped, and the model
is told the outcome is unknown and to check before trying again. Nothing that sends, posts, deletes or spends is
ever retried by itself (the loop already never repeats a tool).

**5. Web fetch opens only addresses that appeared in the conversation** (the person's messages, a search
result, a page already read), as Anthropic's does; one the model made up is refused, and the person can paste
it to allow it. Web addresses only; private and local ones refused after the name is looked up, the address
pinned, every redirect checked again; at most 2 MB. A fetched page is outside content. Schedule checks use the
same fetch. Web search comes after, through the model provider's own search where the route has one.

**6. Skills are folders of instructions, kept inside their folder.** A skill (`SKILL.md`, the shared format) is
copied into the data folder when installed, its text shown to the person first with invisible characters
removed. The model sees each skill's name and description and reads one when it needs it; a skill's text is
outside content, so anything it prompts that sends still asks. A skill's scripts run through the sandbox with
read access to that skill's folder only. Installers and `allowed-tools` are ignored: hubnx Agent never runs
Homebrew or npm for a skill, and says plainly when a skill needs a program that isn't there.

**7. MCP servers run in the sandbox, and their effect is decided by what they can reach, never by what they
say.** Installing one shows the exact command; its tool list is shown once it starts, a fingerprint of it is
kept, and any change asks again before the changed tools can be used. A local server with no network is
*reads*; one that needs the network, or a remote one, *sends* to its host (so "Always send to that server"
works). `readOnlyHint` never skips a question. Every result is outside content. Each server gets an empty
environment plus its own keys only. **v0 runs local servers without network only** (decided 2026-11-13, while
building): a networked server needs the sandbox's proxy asking the gate host by host, the same piece commands
wait for; until then such a server's tools fail plainly, and remote servers aren't offered.

**8. Left out of v0**: OpenClaw's browser (65,000 lines, about 55 advisories); files outside the tools folder;
network for commands (the sandbox's proxy, asking the gate per host, comes later); Windows.

**Built in four parts, each reviewed**: 7a folders, file tools and web fetch; 7b the sandbox and commands; 7c
skills; 7d MCP.

**Proven by**: a skill's script can't read `~/.ssh`, the data folder, another skill's
folder, or a link it made pointing outside, and can't reach the network; the file tools refuse the same paths
when a skill's text asks for them.

## Built

**7a (2026-11-13): the folders, the file tools and web fetch.**
- `tools/folders.ts`: the two folders, refused if either is inside the other; every path a tool is given
  resolved, links included, to a real file inside the tools folder, or refused in words the model can act on.
- `tools/file-tools.ts`: `read_file`, `list_files`, `write_file`, `delete_file`. A file's words are outside
  content; a written-over or deleted file is kept in `file-history/` in the data folder for 30 days.
- `web/fetch.ts`: the one way hubnx Agent reaches the web: web addresses only, no names or passwords in them,
  every address a name has checked (private, local, and IPv6 forms that carry them), the checked address pinned,
  each redirect checked again, at most 2 MB after unpacking and 30 s. `web/page-text.ts`: a page's text, read
  in one pass.
- `tools/web-tools.ts`: `web_fetch`, refused for an address the conversation hasn't shown, 20 a turn at most
  (`perTurnLimit`, a new rule the guard checks for any tool), a page's links listed so they can be followed.
- Schedule checks use the same fetch: a page or feed check never reaches this computer or the local network.
- The gate now passes tools what the conversation showed (`DescribeContext.addressesSeen`): the guard collects
  addresses from the person's messages (those sent mid-turn too), from tools' results and from the quotes a
  compaction kept, never from the model's own words.
- **Proven** (`tools/tools.test.ts`): links into the data folder or out of the tools folder are refused; written-
  over and deleted files are kept; 127.0.0.1, localhost, `[::1]`, `[::ffff:127.0.0.1]` and 0.0.0.0 never reach
  the local server; a redirect inward from an allowed page is refused; the person's data added to a seen address
  makes it refused; an address in the model's own words is refused; the 21st fetch in a turn is refused.

**7b (2026-11-13): commands in the sandbox.**
- `tools/sandbox.ts`, the only module that knows `@anthropic-ai/sandbox-runtime` (pinned at 0.0.81, released
  2026-10-20: the newest at least two weeks old; 0.0.83 was hours old). Reads denied across every home folder,
  the system's shared temporary folders, other disks and hubnx Agent's data folder, then allowed back for the tools
  folder; writes only there; no network; an empty environment (no keys, no paths of the person's); each command
  in its own process group, so a time limit or a stop ends everything it started. When the sandbox can't start
  (an unsupported system, bubblewrap missing on Linux), commands are refused, saying why.
- `tools/command-tool.ts`: `run_command`, 120 s by default and 600 at most; a timed-out or stopped command's
  result says it may have partly happened; its output is outside content.
- **Proven** (`tools/sandbox.test.ts`, the real sandbox on this Mac): a command reads and writes hubnx Agent's folder;
  it can't read or write the data folder, read a decoy outside its folder, or read either through a link it made
  or one the person made; it reaches no network, not even a server on this computer; it sees none of the
  person's environment; at a 1-second limit it's stopped in under 10 s, and the program it started in the
  background is gone too.

**7c (2026-11-13): skills.**
- `tools/skills.ts`: a skill folder read and checked (`SKILL.md` with a `name` and a `description` up front; no
  links inside; at most 500 files and 20 MB); invisible characters removed from its text; installed by copying
  into the data folder's `skills/`, replacing an earlier version whole; `skillsSection` lists names and
  descriptions for the start of a conversation.
- `tools/skill-tools.ts`: `install_skill` (a new effect, *installs*: always asked, the skill's whole text on the
  card, installed only if the text is still what the card showed), `read_skill` (outside content),
  `run_skill_script` (the sandbox, reading the skill's own folder and its work folder `skills/<name>/` in the
  tools folder, writing only that work folder) and `remove_skill`.
- The sandbox takes per-run folders (`readable`, `writable`), and refuses any writable folder outside the tools
  folder and any readable one in the data folder but an installed skill's.
- A link in the tools folder that leads nowhere is now refused by the file tools instead of failing.
- **Proven, step 7's proof** (`tools/skills.test.ts`, the real sandbox on this Mac): a skill's
  script reads its own folder and writes its work folder, and can't read a decoy key standing in for `~/.ssh`,
  hubnx Agent's data, another skill's `SKILL.md` or the person's file in the tools folder; can't read outside
  through a link it made; can't write the person's file or its own `SKILL.md`; reaches no network; and the file
  tools refuse the same paths. A skill whose text changed after the person was asked isn't installed; one
  installed has its invisible characters removed.

**7d (2026-11-13): MCP servers, local and without network.**
- `tools/mcp-client.ts`: a minimal client over a server's standard input and output (handshake, listing tools,
  calling one, `notifications/cancelled` when a call runs past its time); requests from the server are refused.
- `tools/mcp.ts`: `add_mcp_server` (*installs*: always asked, the exact command on the card); the server runs in
  the sandbox reading and writing only its folder (`mcp/<name>/` in the tools folder), with no network; its tool
  list and a fingerprint are recorded. Each new conversation offers a server's tools only if the list is
  unchanged; a change is withheld until `approve_mcp_changes` (*installs*, the new tools on the card). Every
  tool is *reads* whatever it says of itself, its description labeled as the server's words with invisible
  characters removed, and its results outside content. A call past 60 s says it may still finish.
- `tools/sandbox.ts` starts long-running processes too (`startSandboxed`), under the same rules.
- **Proven** (`tools/mcp.test.ts`, a Python server in the real sandbox): adding asks with the command shown; the
  tools work; `readOnlyHint` and an invisible character in a description change nothing; the server can't read
  hubnx Agent's data; a slow call is reported as maybe still happening; a new tool appearing withholds the server's
  tools until the change is approved.

## The reviews (2026-11-13), and what changed

Three separate reviewers, given the code and these decisions, probed 7a, 7b, and 7c with 7d on this Mac with
decoys. What held: no path, link, hard link, case or Unicode spelling reached the data folder without a race;
every disguised address form was refused; the sandbox kept a command's own reads and network in, by every route
tried; a skill or server couldn't read past its folder. Every confirmed fault is fixed and tested by name
(`tools/*.test.ts`, `agent/turn.test.ts`), except the two marked *debt*.

| Found | Now |
|---|---|
| A made-up address counted as seen once a tool echoed it back (a file written and read, an error repeating a path, a listing) | Only the person's words, a page fetched (`opensPage`, `web_fetch` alone), the facts a mail tool gives and a search's sources show an address |
| A folder swapped for a link between the path check and the change let `write_file` forge the standing yeses and `read_file` read the data folder (1 in a few thousand tries; a command left running could do it in seconds) | With the sandbox, file reads, writes and deletes happen inside it: the system refuses the data folder whatever was checked |
| Processes outlived the command, its time limit and the stop; a group of its own held the result for as long as it liked | Everything it starts is watched (parent and group) and stopped when it ends; the result comes back without waiting, saying what was left running |
| A compressed page that stalled ignored the time limit and the stop button | The unpacking is joined to the request, and the turn races every tool against the stop |
| A proxy named in the environment skipped the address pinning | Each request has its own connection agent, never the shared one |
| Files planted in the tools folder (a Git setting) ran outside the sandbox on a plain `git status` | `.git`, editor and shell settings are never written there, by commands or the file tools; nothing in the tools folder may be run directly |
| The library's shared `/tmp/claude` was writable, and the temporary folder unusable | Denied; the command's own temporary folder is set inside the sandbox |
| Reads reached system logs, shared temporary files, keychain listings and other programs' settings | Those folders are denied too |
| A link the person sent during the last reply was refused, and every refusal blamed the person | Messages that start a pass count at once; refusals say "Not run" and why |
| Brackets and apostrophes cut addresses short; long non-English file names couldn't be written over; deleting a link deleted its target; `..notes.md`, another spelling of the folder and a looping link were refused or threw | Each fixed: whole addresses, kept copies under short names with an index, links deleted as links, plain words |
| A skill's other files, or a server's tool list, could change between the card and the install | Every file's bytes are fingerprinted on the card and installed as read; a server's approval installs the list the card showed |
| A server's tools reached the model unseen, its schemas uncleaned, its names able to hide a built-in tool | Adding a server is two questions, the second showing each tool; names prefixed `mcp_` and kept unique; schemas cleaned and capped; one server's trouble never stops the others |
| Hidden-character removal missed variation selectors and blank fillers; a description could add lines to the instructions | Every invisible formatting character removed; descriptions one line |
| *Debt*: a command can read what's kept with the system's service manager (`launchctl print`): no sandbox rule tried stops it | Written down; a person who keeps keys there is at risk |
| *Debt*: a process that leaves its group within a moment of starting can outlive the command | Written down; with file tools in the sandbox, it can't reach hubnx Agent's data |

## The second review (2026-11-13), and what changed

A fourth reviewer, given the fixed code, confirmed eight more faults and read three from the code. What held: with
the sandbox, reads, writes and deletes never reached the data folder; case variants of trusted names were refused
by the system; no made-up address passed as seen; each approval flow refused a change after its card. All fixed and
tested by name.

| Found | Now |
|---|---|
| `list_files` still listed in hubnx Agent's own process, so a swapped link listed the data folder's names | Listed in the sandbox |
| Two cards open for one skill or server: one yes could install the other card's choice | What a card showed is kept by its call (`DescribeContext.callId`, passed to the run as well) |
| The kept-copy step followed a swapped link and copied outside files into the history; a pipe could hang it | Read in the sandbox, plain files only, within a size and a time limit |
| The new read denies broke `git` and made every `python3` start with errors | The developer tools' own programs come first on the search path |
| A server that had exited stayed listed, and closing signaled its old group number, which another program may since hold | Dropped and stopped when it exits; a group that's gone is never signaled |
| A child left in a group whose leader had exited escaped the watch; every process number ever seen was signaled at the end | Group numbers kept for the run; a process is known by number and start time, and forgotten once it ends |
| Trusted names were case-sensitive without the sandbox (`.GIT/config` was written) | Compared lowercased |
| A server's input schemas (up to 20,000 characters) reached the model unseen | Capped at 1,500 and shown on the approval card |
| `SKILL.md` was read through a link; one slow server held up every conversation; long file names couldn't be written; refusals said "not run" twice | Read without following links; servers checked side by side with a limit; short temporary names; refusals in the tool's own words |
