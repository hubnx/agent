# hubnx Agent

**A personal AI agent for your computer that asks before it acts.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/pictures/card-laptop-dark.png" />
  <img src="docs/pictures/card-laptop-light.png" alt="hubnx Agent asked before sending an email to ann@example.com: the whole email on a card, marked sent once Send was pressed, then the reply and its receipt." width="760" />
</picture>

hubnx Agent reminds you, watches pages and prices, researches, reads your email and calendar, and remembers what matters
to you. It asks before it sends an email, adds a skill or sets up a schedule; you can choose “Always” for a person
you email.

[Download](https://agent.hubnx.com/download/) · [How it keeps you safe](https://agent.hubnx.com/safety/) ·
[Switch from OpenClaw](https://agent.hubnx.com/switch-from-openclaw/) · [Privacy](https://agent.hubnx.com/privacy/)

If you like the idea, a star at the top of this page helps other people find hubnx Agent.

## Why people choose it

- **It asks first.** Before it sends an email, adds a skill or a tool server (a program that gives it new tools), or
  sets up a schedule, you get a card that shows what will happen, and it waits for your yes. An email's card
  lets you choose “Always” for the person it goes to; it still asks in a chat where it has read a web page, a file or an
  email. The rule lives in hubnx Agent's code, so no email or web page can talk it out of asking.
- **You set the limit.** With an AI company's key, you pay that company for what you use. Give hubnx Agent a monthly
  limit in dollars, and it checks it before each request to the AI
  ([what it counts, and what it can miss](https://agent.hubnx.com/safety/#spending)).
- **It shows what it did.** When you ask it in the chat and it acts, a receipt under its reply says what it did. A
  schedule's message comes without one. The Log lists both, even when a reply is cut short.
- **Your AI, your choice.** Your ChatGPT plan, a key from Anthropic, OpenAI and others, or a free AI on your computer.
- **It brings over what you've built.** Your OpenClaw or Hermes setup, your ChatGPT history, or any assistant's memory.
- **It's yours.** Its memory is plain text you can read and change. Your conversations never pass through our servers:
  only what you choose to send reaches Hub Nexus (feedback, the log, an opt-in daily count).

## Download

For Mac (Apple chip or Intel), Windows and Linux, from [agent.hubnx.com/download](https://agent.hubnx.com/download/)
or this repository's [releases](https://github.com/hubnx/agent/releases). Every update the app installs itself is signed,
and checked before it installs.

## Tell us what's missing

We want hubnx Agent to be the best personal AI agent you can run on your own computer, and we work on it every day.
What's missing for you, or where did it trip you up? [Open an issue](https://github.com/hubnx/agent/issues) or
[send feedback](https://agent.hubnx.com/feedback/).

## For developers

- **Small enough to read**: about 26,500 lines of TypeScript without tests (the core 19,000, the app 7,200, the command
  300), where [OpenClaw](https://github.com/openclaw/openclaw) measured 6.3 million lines of code on 2026-11-12
  ([docs/port/README.md](docs/port/README.md)).
- **The asking rule is checked in code, outside the AI**: every call that sends, installs, sets up a schedule or saves
  to memory after outside content passes a gate the model can't talk its way past
  ([docs/port/asks-first.md](docs/port/asks-first.md)).
- **Commands in the system's own sandbox**: Seatbelt on macOS, Microsoft's MXC on Windows 11 24H2 and later, bubblewrap
  on Linux; no network, and hubnx Agent's own data out of reach ([docs/port/tools.md](docs/port/tools.md)).
- **Skills and tool servers**: `SKILL.md` skills and local MCP servers, each installed only on the person's yes.
- **Headless, on a Mac for now**: the command in `cli/` runs it without a window on a Mac that's always on, with
  Telegram as its window. It keeps keys in the Mac's keychain, so Linux and Windows wait for a key store of their own.
- **Tested**: over 1,300 tests, 19 checks that drive the real app's window (hidden), and proofs that install its packages on Mac, Windows and Linux and update them.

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
