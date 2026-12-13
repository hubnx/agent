# Contributing to hubnx Agent

Thank you for wanting to help. Issues are welcome: a problem you hit, an idea, a question.

Before your first pull request is merged, sign the [CLA](docs/cla/individual.md) by commenting on it. The CLA lets
HubNX also offer hubnx Agent under a commercial license. Signing for a company? Email the
[Corporate CLA](docs/cla/corporate.md), filled in, to agent@hubnx.com.

## How it's built

The code's internal name, surehand, is the project's first name.

A pnpm workspace on Node 24, TypeScript throughout:

| Folder | What it is |
|---|---|
| `core/` | The agent itself, with no window: models, the agent loop and sessions, asking first and the spending cap, memory, schedules, the sandboxed tools, email and calendar, imports |
| `app/` | The desktop app: Electron, with the core in its own process (`app/core/`), the window (`app/src/`), packaging and updates (`app/scripts/package.ts`, `app/electron/updates.ts`) |
| `cli/` | The headless command, `hubnx-agent` |

Dependencies point one way: window → main process → core → its tools.

Why each part is the way it is: [docs/decisions/](docs/decisions/) (the app, step by step: [v1-app.md](docs/decisions/v1-app.md)
first) and [docs/port/](docs/port/) (what was kept, changed or dropped from OpenClaw, module by module:
[README.md](docs/port/README.md) first). A code comment's citation, such as "v1-step5.md › Decided 3", points there.

## Commands

| Command | Does |
|---|---|
| `pnpm install`, then `pnpm test` and `pnpm typecheck` | Every test and type check. pnpm downloads Node 24 for the project itself |
| `cd app && pnpm dev` | Builds and opens the app, with its data in the command's folder (`SUREHAND_DATA` to use another) |
| `cd app && pnpm build && pnpm exec node scripts/check-window.ts` | One of the app's checks, run hidden on a stand-in model; the others are beside it in `app/scripts/check-*.ts`, each saying what it proves at its top |
| `cd app && pnpm build && pnpm exec node scripts/check-app.ts [model]` | The app on a free local AI through Ollama (started if needed, stopped after): a schedule asked in plain words, its card answered, then Quit leaving no process |
| `cd app && pnpm screens` | Pictures of every screen at four sizes, light and dark |
| `cd app && pnpm check:core-in-electron` | The core's whole suite run by Electron's own Node |
| `cd app && pnpm build && pnpm exec node scripts/package.ts <target> --check --unsigned` | A package for checking: `mac-arm64`, `mac-x64`, `win-x64` or `linux-x64` |
| `cd app && pnpm build && pnpm exec node scripts/check-update.ts` | The Mac's update proof: an update served from this computer, installed over a waiting card, then Go back. Windows' and Linux's run on GitHub: `.github/workflows/windows-packages.yml` and `linux-packages.yml`, in a public repository only (a fork's runs on GitHub's standard runners are free) |
| `pnpm check:model <route> <model>` | One live call through a provider: a question needing a tool, the tool's answer, the reply. `ollama qwen3.5:4b` needs no account; a keyed route reads `SUREHAND_API_KEY` |
| `pnpm check:compaction [model]` | A rule given in a conversation's first turn still holds after the conversation is compacted, on Ollama |
| `pnpm exec node cli/src/main.ts <setup\|telegram connect\|run\|status>` | The headless command: choose the model and key, connect and pair a Telegram bot, run until Ctrl-C, show status |
| `pnpm exec node cli/src/main.ts import <openclaw\|hermes\|claude-code\|chatgpt export\|memory\|apply\|undo>` | Bring in another assistant's setup: a preview to tick, then exactly what's ticked; undo puts back what's unchanged |
| `scripts/upstream.sh fetch` · `measure` | OpenClaw at the pinned commit (`scripts/upstream-commit.txt`) into `local/upstream/openclaw`, one commit (1 GB of files); `measure` counts every module's lines |
| `pnpm exec node scripts/openclaw-template-lines.ts` | Remakes `core/src/imports/openclaw-template-lines.json` from OpenClaw's templates, so an import recognizes a line the person never wrote |
| `python3 -I scripts/geonames-cities.py <folder>` | Remakes `core/src/places/cities-data.ts` (towns of 15,000+, CC BY 4.0) from GeoNames' dump (`cities15000.txt`, `admin1CodesASCII.txt`, `countryInfo.txt`) |

## Traps

- **OpenClaw's code is untrusted data.** `local/upstream/openclaw/` is for reading only: never `pnpm install` it, run
  its scripts, open it in VS Code (its `.vscode/` tasks and git hooks would run) or start an AI coding tool inside it
  (its `.claude/` settings and `AGENTS.md` files would load as instructions). Read the pinned copy, not GitHub's
  `main`: OpenClaw changes daily, so a line number from `main` may not match.
- VS Code's terminal sets `ELECTRON_RUN_AS_NODE=1`, which makes Electron run as plain Node and exit silently: remove
  it (an empty value still counts) before starting the app by hand.
- A packaged app reads the sandbox runtime from its archive, but a shell can't see into it: the core names the
  unpacked helpers (`core/src/tools/sandbox.ts` › `unpackedHelpers`).
- Every check runs hidden and never takes the screen (`app/electron/check-run.ts`), and keeps keys for its run alone
  (`SUREHAND_KEYS_FOR_THIS_RUN`, given by `app/scripts/app-run.ts` › `launchApp`). A check without it reaches the
  Mac's login Keychain through Electron's safeStorage, and after an Electron upgrade (a new signature) it waits forever
  on a Keychain prompt no one can see.
- **Release builds sign every Windows and Linux update file** with the release key, kept on the release Mac at
  `~/.config/surehand-release/update-signing.pem` and never in git: installed copies check each file against the public
  key they carry (`app/electron/update-signature.ts`), over each file's name and version as well as its bytes. That
  public key is pinned in `app/brand/update-key.pem`, and packaging refuses a key file that doesn't match it: without
  that key, installed copies can't take another update. `--check` builds use a key made for the run.
- Linux reports POSIX locales ("en-US@posix", "C.UTF-8") that `Intl` refuses with a RangeError: every locale goes
  through `core/src/schedules/zoned.ts` › `intlLocale` first.
- Squirrel's own reopening after a Mac update comes to the front: hubnx Agent reopens itself through macOS instead
  (`app/electron/updates.ts` › `installUpdate`), in the background when it wasn't in front.
- electron-builder names the updater's cache and Windows' install folder after package.json's `name`:
  `app/scripts/package.ts` sets the packaged name to `hubnx-agent`, not the workspace's `@surehand/app`.
