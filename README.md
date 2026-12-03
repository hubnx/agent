# hubnx Agent

**A personal AI agent for your computer that asks before it acts.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/card-laptop-dark.png" />
  <img src="docs/pictures/card-laptop-light.png" alt="hubnx Agent asked before sending an email to ann@example.com: the whole email on a card, marked sent once Send was pressed, then the reply and its receipt." width="760" />
</picture>

hubnx Agent reminds you, watches pages and prices, researches, reads your email and calendar, and remembers what matters
to you. Before it sends, spends, deletes or posts anything, it asks.

[Download](https://agent.hubnx.com/download/) · [How it keeps you safe](https://agent.hubnx.com/safety/) ·
[Switch from OpenClaw](https://agent.hubnx.com/switch-from-openclaw/) · [Privacy](https://agent.hubnx.com/privacy/)

## Why people choose it

- **It asks first.** Anything that sends, spends, deletes or posts waits for your yes, on a card that shows exactly what
  will happen. The rule lives in hubnx Agent's code, so no email or web page can talk it out of asking.
- **It can't overspend.** You set a monthly limit and hubnx Agent stops before going over.
- **It shows what it did.** A receipt under every reply that acted, and a log of everything in plain words.
- **Your AI, your choice.** Your ChatGPT plan, a key from Anthropic, OpenAI and others, or a free AI on your computer.
- **It brings over what you've built.** Your OpenClaw or Hermes setup, your ChatGPT history, or any assistant's memory.
- **It's yours.** Its memory is plain text you can read and change. Your conversations never pass through our servers:
  only what you choose to send reaches Hub Nexus (feedback, the log, an opt-in daily count).

## Download

For Mac (Apple chip or Intel), Windows and Linux, from [agent.hubnx.com/download](https://agent.hubnx.com/download/)
or this repository's [releases](https://github.com/hubnx/agent/releases). Every update is signed and checked before
it installs.

## For developers

- **Small enough to read**: about 22,700 lines of TypeScript without tests (the core 16,200, the app 6,200, the command
  300), where [OpenClaw](https://github.com/openclaw/openclaw) measured 6.3 million lines of code on 2026-11-12
  ([docs/port/README.md](docs/port/README.md)).
- **The asking rule is checked in code, outside the AI**: every call that sends, spends, deletes, posts or installs
  passes a gate the model can't talk its way past ([docs/port/asks-first.md](docs/port/asks-first.md)).
- **Commands in the system's own sandbox**: Seatbelt on macOS, Microsoft's MXC on Windows 11 24H2 and later, bubblewrap
  on Linux; no network, and hubnx Agent's own data out of reach ([docs/port/tools.md](docs/port/tools.md)).
- **Skills and tool servers**: `SKILL.md` skills and local MCP servers, each installed only on the person's yes.
- **Headless, on a Mac for now**: the command in `cli/` runs it without a window on a Mac that's always on, with
  Telegram as its window. It keeps keys in the Mac's keychain, so Linux and Windows wait for a key store of their own.
- **Tested**: over 900 tests, 15 checks that drive the real app's window (hidden), and proofs that install its packages on Mac, Windows and Linux and update them.

## Build it yourself

You need Node 24 and pnpm. Then:

```sh
pnpm install
cd app && pnpm dev
```

Without a window, on a Mac that's always on (Telegram is its window):

```sh
pnpm install
pnpm exec node cli/src/main.ts setup
pnpm exec node cli/src/main.ts telegram connect
pnpm exec node cli/src/main.ts run
```

`pnpm test` and `pnpm typecheck` run the checks. [CONTRIBUTING.md](CONTRIBUTING.md) says how the code is laid out.

## Safety

Commands run in your system's own sandbox: Apple's on a Mac, Microsoft's on Windows 11 24H2 and later, bubblewrap on
Linux. [What the sandbox doesn't stop](https://agent.hubnx.com/safety/) is said plainly. Found a problem? See
[SECURITY.md](SECURITY.md).

## License

hubnx Agent is free software under the GNU Affero General Public License, version 3 ([LICENSE](LICENSE)). Parts are adapted
from [OpenClaw](https://github.com/openclaw/openclaw) under the MIT license, its notice kept in
[LICENSES/openclaw-MIT.txt](LICENSES/openclaw-MIT.txt).

Made by [Hub Nexus](https://hubnx.com).
