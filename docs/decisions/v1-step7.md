# v1 step 7: commands on Windows, in Microsoft's sandbox (MXC)

Up: [v1-app.md](v1-app.md) › *Built in order*, step 7, and decision 4 (the sandbox on every system). Its facts
were read 2026-11-18; mxc#… are [MXC's issues](https://github.com/microsoft/mxc/issues). Status:
**passed (2026-11-18)**: built, every check passed on the free runner and again after the fresh review's 19
findings were fixed, then its final pass.

## Decided (2026-11-18)

1. **The plan as written, the gate run first.** If session 0 blocks Node, PowerShell or git inside MXC there, the
   step stops and Windows launches with commands refused, MXC in the first update.
2. **Refusal words**: too old, "Commands need Windows 11 version 24H2 or later, whose own sandbox keeps them safe;
   everything else works."; the update missing, "Commands need a newer Windows update: open Settings › Windows
   Update, install what it offers, then restart hubnx Agent." (no month, which would go stale); Windows Server,
   "Commands don't run on Windows Server; everything else works."
3. **The restart notice**: "Windows needs a restart before hubnx Agent can run more commands (a Windows limit after many
   commands); everything else keeps working. Restart Windows when it suits you." Shown when MXC refuses, and a day
   early in the same words if the count of containers since Windows started shows the limit near.
4. **The privacy page** (step 8): "On Windows, Microsoft's sandbox sends Microsoft basic diagnostic events about its
   use; hubnx Agent can't turn these off." plus "They don't include your files or messages" only if MXC's telemetry
   document backs it; otherwise exactly what it says the events contain.
5. **The gaps, told plainly in one place for both systems**: step 8's safety page, a section "What the sandbox
   doesn't stop": the Mac's (the service manager's environment, a quick double start) and Windows' (saved environment
   variables, file names outside the denied folders), each with what hubnx Agent does about it. One line at setup and in
   Settings › Your AI: "Keep keys in hubnx Agent's settings, not in environment variables."
6. **The first wait**: measured. Over about 3 s, the receipt shows "Starting Windows' sandbox…" and the log records
   the time; routinely over 10 s reopens the decision (warming it at hubnx Agent's start).

7. **After the gate (2026-11-18)**: `cmd.exe`, agreed. The PATH folders given read-only only when they hold programs,
   a rule in code, not intent:
   - skipped: the home folder or a parent of it, a parent of any denied folder (hubnx Agent's data, the person's
     documents), a cloud-synced folder (OneDrive, Dropbox, Google Drive), a folder that doesn't exist;
   - the folders given are logged at each start, under the Log's Details, so it's checkable;
   - step 8's "What the sandbox doesn't stop", for Windows: "Commands can read, not change, the folders of programs on
     your PATH."

8. **After the packaged copies (2026-11-18)**: the Log row approved as written (only when there's something to tell,
   the folders under Details, "commands are off" in the refusal words). Skills written for sh, told once, where the
   person decides: on Windows, the install card adds "Made for Mac and Linux: its scripts may not run on Windows." when
   its scripts are (`.sh` files, or a first line `#!/bin/sh` or `#!/usr/bin/env bash`); a fact, the yes still
   installs it. A Python skill adds "Needs Python, which isn't on this computer." only when Python isn't on the PATH.
   No line on step 8's page. The review runs on this Mac, the runner only if a finding needs Windows.

## The test question first: yes, a free machine exists, with one risk

- **GitHub's `windows-11-arm` runner runs Windows 11 Enterprise 25H2, build 26200.9974**: above MXC's floor and the
  October update Node and git need (.9711).
- **Free, within GitHub's included minutes.**
- **The risk**: whether a hosted job runs in session 0 (as a service would) is unverified. If it does, programs that
  need Windows' user interface (`node`, PowerShell) fail inside MXC there (mxc#1465), though they'd work on a
  person's computer. **The first run records it**, before anything is built.
- **It's an ARM machine.** hubnx Agent's Windows build is x64, which runs there under emulation. Native x64 is tested
  by the first users, which is the same for every app this size.

So step 7 runs as planned, gated on the first run (below). If that run shows MXC can't be proven there, the step stops
and Windows launches with commands refused and everything else working, MXC following in the first update
(Decided 1, 2026-11-18).

## The gate: passed (2026-11-18)

`scripts/mxc-gate.ts` by `.github/workflows/windows-mxc-gate.yml` on `windows-11-arm` (Windows 11 25H2, build
26200.9974), on its own arm64 Node and again on x64 Node under emulation, as hubnx Agent ships: about 3 minutes.

- **Session 2, not 0**: Node, git and Python start inside MXC there, so the free runner proves it. MXC's tier is
  `base-container`, its probe clean.
- **Every guarantee held, on both chips**:
  - a command in the files folder (a space and "ë" in its name);
  - hubnx Agent's data folder refused to read and write, also through a junction made inside the files folder;
  - the person's documents refused;
  - no internet and not this computer's own servers, and DNS doesn't resolve either (one gap closed);
  - the time limit ended a command and the child it started;
  - Node ran a script and wrote a file; native git; `del` and `ren`; Python.
- **The first wait is about 0.1 s**: first output after 109–115 ms, later commands 68–78 ms. Far under the 3 s that
  would need "Starting Windows' sandbox…"; check 4 measures it again over 2,000 commands.
- **What the first run taught**:
  - MXC allows only what it's given. Programs outside the folders Windows opens to every app, such as the runner's
    tool cache or what a person installs into their own profile (nvm, Python's per-user install, scoop), are
    "Access is denied" until their folder is given read-only. hubnx Agent gives read-only the folders of the programs on
    the person's PATH, never the home folder itself or a folder that holds hubnx Agent's data.
  - Node needs the drive root listed (confirmed: it fails without it).
  - PowerShell can't load its own commands in the container: hubnx Agent uses `cmd.exe`, and tells the model so.
  - The SDK runs `whoami /user` by bare name, so a PATH with Git's `usr\bin` first finds the wrong one: hubnx Agent's core
    puts Windows' own folders first in its PATH before using the SDK.
  - koffi, the SDK's native bridge, comes as one package per chip: a Windows x64 package built on this Mac must ask
    pnpm for the win32-x64 build (`supportedArchitectures`).
- Still unverified there, as planned: a packaged copy (check 3) and the long run (check 4).

## Built so far (2026-11-18)

- **`core/src/tools/windows-sandbox.ts`**, behind `sandbox.ts`'s same calls. A tool server is a `SandboxedProcess`
  on every system now (stdin, stdout, stop), so `mcp.ts` no longer knows how a system ends one.
- **The file tools on Windows** (decided while building, not by check 4: `cmd.exe` can't write a file byte for byte):
  - reads and lists happen in the core, each checked to be the file at a link-free path inside the files folder after
    it's opened;
  - a write goes to a new file at the files folder's root, which a command can't swap (it would need the home folder),
    then is moved into place inside the sandbox;
  - a removal happens inside the sandbox;
  - so only writes and removals make a container, and the system refuses anything outside the files folder. Paths
    reach `cmd` through the environment, never as part of the command.
- **Packaging**: the SDK pinned at 1.1.0 in core and app, outside the bundle; Windows' package carries only
  `mxc_ffi.dll` (8 MB of 118) and koffi's Windows module, unpacked; Mac's and Linux's carry none of it. pnpm fetches
  Windows x64's native modules too (`supportedArchitectures`), so this Mac packages Windows.
- **`windows-sandbox.test.ts`**: the rules on every computer; the guarantees on the runner through `sandbox.ts`. All
  passed on arm64 (2026-11-18). Its "x64" step had in fact run arm64 again (`pnpm exec` uses pnpm's own Node: the
  review's K2); x64 was proven by the gate and the packaged copies, and since the review the suite asserts its chip
  and ran on both. The first run found two
  faults, both fixed: a removal the sandbox can't see (a hidden file reads as missing to `del`, which still exits 0)
  is now said, not a quiet success; `findstr` holds its output until its input ends, so the tool server test answers
  line by line.

- **Each start's sandbox in the Log** (Decided 7's guardrail): the core appends what commands were given
  read-only, or why they're off, to `sandbox-starts.jsonl` (the last 200 kept), and the Log shows a row when there's
  something to tell: "hubnx Agent started; commands can read, not change, 3 folders of programs on your PATH", each folder
  under Details, or "hubnx Agent started; commands are off: <why>". A plain start on a Mac adds none.
- **The packaged copies passed** (`windows-packaged-sandbox.yml`, 2026-11-18), the x64 build under emulation:
  - the installer's check build, installed silently: `--sandbox-self-test` ran a command and found its data refused;
    opened in the background, its core process recorded its sandbox ready, with the runner's program folders;
  - the Store's MSIX (test identity), installed: the same self-test inside its package passed. Its data folder was
    its package's real `LocalCache` folder (Windows redirects AppData there, and the core's folder check resolves to
    it), and that was refused. The Store copy's real data folders are denied by name too (`storeCopiesOf`).
  - Its first runs found: nothing of the core's console reaches a redirected file on Windows, so the check reads the
    start record instead.

- **The long run passed** (`windows-sandbox-long.test.ts`, 2026-11-18): 2,000 commands through `sandbox.ts`, none
  failed; 172 ms each (median; 176 ms at the 95th percentile, 364 ms at most, the first 186 ms), so the first wait
  needs no words. Windows' non-paged pool grew 7.4 MB over the run (about 3.7 KB a command, noisy): at that rate it
  isn't the wall Codex's users hit after days, which is another Windows resource this can't measure. So there is no
  honest count to warn a day early from: the restart notice shows when Windows refuses (0x800705AA). If people report
  the wall, the Log's start records and a count of containers since Windows started are where to look.

## Step 7's fresh review (2026-11-18)

Two reviewers given the code, not our conclusions: 19 findings (2 high, 7 medium, 10 low), each checked against the
code, 17 fixed with a test or a build, 2 recorded.
- **High, fixed**:
  - Windows' and Linux's packages had stopped building on this Mac: electron-builder tried to compile node-pty, which
    the SDK brings but hubnx Agent never uses. Nothing is rebuilt now; the Windows package built here carries only
    `mxc_ffi.dll` and koffi's Windows x64 module (K1).
  - Could a command reach a denied folder by its 8.3 short name? The suite now reads the data folder by it (`%~sI`):
    refused (S1).
- **Medium, fixed**: a folder is listed inside the sandbox, so a junction swapped in mid-list is refused by the
  system (S3); a read on a drive without file ids is refused, never trusted (S4); "restart Windows" is said by the file
  tools and tool servers too, and MXC's other launch failures give their reason and are logged (S2, K5); the "x64" test
  step really runs x64 (K2); the packaged copies prove a tool server answers (K3); 64 pool threads (K4).
- **Low**: fixed are a temporary file left after a refused write (S6), Store-copy folders denied only where they exist
  (S8), Windows' drive root listed beside the files folder's (S9), the tests' network, DNS and junction checks needing
  a real refusal (K6, K7), srt-win and arm64 koffi left out of Windows' package (K8), Python looked for in the
  sandbox's folders (K9), a start line of another shape skipped (K10). Recorded: new data entries during a skill run
  aren't denied by name, but never granted, so their contents stay unreadable (S5); Server is found from Windows'
  product name (S7).
- **What the reruns showed**: a command can't even make a junction to hubnx Agent's data; MXC refuses it at its making
  (the test now expects that refusal, and its other assertions held on the runner). The packaged copies passed again
  with the tool server answering (2026-11-18). 879 tests here, the app's checks, typecheck.

## How commands run on Windows

- **MXC's ProcessContainer**, through `@microsoft/mxc-sdk` pinned at exactly 1.1.0. That version removed the old
  fallbacks, which needed an administrator and changed permissions on the system drive. It is MIT, needs no
  administrator, and is used by Codex and GitHub Copilot.
- **One module of ours knows it**: `core/src/tools/windows-sandbox.ts`, behind the same `startSandbox`,
  `runSandboxed` and `stopSandbox` that Mac and Linux use, so the agent loop, the cards and the file tools don't
  change. `sandbox.ts` keeps `sandbox-runtime` and dispatches by system.
- **The same guarantees as on Mac and Linux, each a test**: the files folder read-write; hubnx Agent's data folder denied
  (at both its paths in the Store's copy: `%APPDATA%\hubnx Agent` and the package's real `LocalCache`); the person's
  other folders denied; no network; a time limit, after which everything the command started is stopped (MXC puts each
  command in a job that ends its whole tree); output capped at 200 KB; a clean environment we build ourselves.
- **Commands run through `cmd.exe`**, not PowerShell (several startup failures in the container) or git-bash (MSYS2
  still breaks: mxc#1729). Native `git.exe` works.
- **MXC's settings that make ordinary programs work**: listing the drive root (`node script.js` and `del` fail
  without it), with the user folders and the data folder denied, since listing exposes file names; the UI flag on
  (Node won't start without it); a larger thread pool in the core, so tool servers over standard input don't stall.
- **Support detected cheaply, then proven**: the build number, then MXC's in-process backend check and `probe` (which
  makes no container), then one harmless command, as the Linux self-test does. Never `getPlatformSupport()`: it runs
  system tools for up to 15 s and says yes when only Windows Sandbox is on.
- **Packaging**: only the SDK's Windows files (about 12–24 MB of its 118 MB; its terminal library and other systems'
  binaries left out), unpacked from the archive. Nothing inside the Store's package can run in the container, so
  commands use Windows' own `cmd.exe`, and anything hubnx Agent ever runs in the sandbox from its own files is copied out
  first.
- **Windows' kernel leak**: each container leaks kernel memory until a restart (mxc#1486; a Codex user hit the limit
  after 4.7–6 days). hubnx Agent counts containers per boot and, on Windows' "insufficient resources" error, says a
  restart is needed (words below). Whether the file tools then run in the core on Windows, halving the containers, is
  decided by check 3's numbers.

## What the person sees

1. **Where commands can't run.** Proposed, one sentence each, in Settings and on any card that would run a command:
   - Windows 10, or Windows 11 before 24H2 (decided 2026-11-18): "Commands need Windows 11 version 24H2 or later,
     whose own sandbox keeps them safe; everything else works."
   - 24H2 or later without the update MXC needs: "Commands need this month's Windows update: open Settings › Windows
     Update, install it, then restart hubnx Agent."
   - Windows Server: "Commands don't run on Windows Server; everything else works."
2. **When Windows needs a restart** (the kernel leak): "Windows needs a restart before hubnx Agent can run more commands
   (a Windows limit after many commands); everything else keeps working."
3. **The privacy page**: MXC sends Microsoft four diagnostic events about each sandbox, which neither hubnx Agent nor
   Windows' own settings can turn off. Proposed line: "On Windows, Microsoft's sandbox sends Microsoft basic
   diagnostic events about its use; hubnx Agent can't turn these off. They don't include your files or messages."
   (MXC's telemetry document lists the four events. The last sentence is checked against it before it's used.)
4. **The gaps, written down as the Mac's is**: inside the sandbox, commands can read the person's saved environment
   variables (a key saved with `setx` would be readable: mxc#1670) and see file names across the drive outside the
   denied folders; whether DNS lookups leave the computer with all network denied is checked in check 1.
5. **The first command's wait**: one report saw about 28 s before a command's first output. Check 3 measures it. If
   it's more than a few seconds, the receipt says "Starting Windows' sandbox…" while it waits; the words are decided
   with the number.

## Built in order, each check on the free runner

1. **The gate (one run, about 15 minutes), before anything is built** (passed, above): the session number, the build, MXC's backend
   check and probe, then through `cmd.exe` the guarantees above (the data folder refused, also through a junction the
   person made; no network, DNS included; the time limit ending a whole tree), `node script.js`, `del`, native
   `git.exe`, a path with a space and "ë", and the time to first output. Repeated with x64 Node under emulation.
   Passes, or the step stops.
2. **`windows-sandbox.ts` and its tests**: the guarantee suite runs on the runner; the refusals by case.
3. **From the packaged app**: the installer's copy (the core in its utility process) and the Store's copy installed
   with the test identity. MXC starts, the data folder is refused at both paths, a tool server answers over standard
   input. `--sandbox-self-test` on both.
4. **The long run**: 2,000 commands, time per command and kernel memory growth: the file tools' question and the
   restart words.
5. **The fresh review and a final pass**, as every step.

## Costs

Kept private.

## Steps outside the code this needs

None.
