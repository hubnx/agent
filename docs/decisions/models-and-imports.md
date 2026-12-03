# Every model, and imports from every competitor

**Decided 2026-11-12.** It widens the model layer ([../port/models.md](../port/models.md), step 1 of the
rewrite) and imports ([../port/imports.md](../port/imports.md), step 9).

## Models: every major one, through the cheapest route its maker allows

Memory, persona and skills are plain files on the person's computer, never inside a provider, so
switching model loses nothing. No part of hubnx Agent depends on one provider.

| The person has | hubnx Agent uses it through | Costs them | The maker's rule | Source |
|---|---|---|---|---|
| A ChatGPT plan (Plus, Pro) | **Sign in with ChatGPT**: OAuth with a loopback callback on `127.0.0.1`, then OpenAI's Responses API with `store: false` | Nothing extra: the plan's allowance, shared with Codex (Plus has a five-hour limit across every app) | Self-serve for open-source apps run on the person's own computer, **with no developer registration**: each person's first sign-in registers hubnx Agent for them. hubnx Agent must stay free to use with a plan, keep tokens only on the person's computer (the system keychain), show OpenAI's "Using ChatGPT plan" and "Manage usage" notices, and get express consent before background use (schedules, step 6). Paid or hosted apps must apply | OpenAI's developer pages, read 2026-11-13 (its terms and help pages refused automated reads, so their quotes are search excerpts: read them by hand before v1) |
| A Claude plan (Max, Ultra, Team) | **An API key from the Claude Console organization linked to their plan**, through hubnx Agent's Anthropic provider | Nothing extra up to the plan's monthly API credit ($100 Max, $200 Ultra, $20–$100 per Team seat; no rollover); then pay-as-you-go. Pro has no credit: Pro users pay per use with a key | **Never the plan's own sign-in** (decided 2026-11-13, reversing 2026-11-12): Anthropic "does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users", including through the Agent SDK, and enforces it "without prior notice". The news-reported "Agent SDK credit" was paused on 2026-06-15. Revisit only with Anthropic's written approval (its sales contact) | [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) › *Authentication and credential use*; [monthly API credits](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans); [Agent SDK with your plan](https://support.claude.com/en/articles/15036540-use-the-agent-sdk-with-your-claude-plan); all read 2026-11-13 |
| A Google account | **Gemini through OpenRouter** (one key, cost reported per call); a native Gemini provider later, on demand | OpenRouter's price | **Not offered as a free route** (decided 2026-11-13): Google's terms say the Gemini API is "for professional or business purposes, not for consumer use", allow "only Paid Services when making API Clients available to users in" the EEA, Switzerland or the UK (hubnx Agent's first market), and on the free tier Google trains on prompts and its reviewers may read them. Gemini app subscriptions may not be used by other apps: accounts were suspended in Feb and Sep 2026 | [Gemini API terms](https://aistudio.google.com/docs/terms), effective 2026-03-23, read 2026-11-13 |
| Any provider's API key | Native for OpenAI, Anthropic and Google; the OpenAI-compatible interface for xAI, Mistral, DeepSeek, Kimi, Qwen and others | Per use, billed by the provider | — | OpenClaw's 67 provider plugins show who is compatible (`port/ledger.csv`) |
| An OpenRouter key | One key, hundreds of models | Per use | — | — |
| Nothing to pay with | Local models: Ollama, LM Studio, llama.cpp | $0, but needs a computer with plenty of memory | — | — |

Each job can use its own model: a cheap or local one for scheduled checks and summaries, the strong one
for conversation. The spending cap counts every route that costs money.

## Imports: bring everything, from wherever it was

| From | What comes over | How |
|---|---|---|
| **OpenClaw** | Persona and memory files (`AGENTS.md`, `SOUL.md`, `USER.md`, `MEMORY.md`, daily notes), skills, MCP servers, scheduled jobs, model choices | Read from its folder; the layout is in our pinned copy |
| **Hermes** | Memories, persona, skills, MCP servers, model choices | OpenClaw's own `extensions/migrate-hermes` (MIT) is the worked example |
| **NanoClaw, nanobot, ZeroClaw, PicoClaw, IronClaw** | Their memory and persona files, skills, schedules | Each format read when step 9 is built |
| **ChatGPT** | What it remembers about the person, and their past conversations | Two ways: a prompt the person runs in ChatGPT ("write out everything you remember about me"), pasted into hubnx Agent, the pattern Claude's memory import has used since March 2026; or the account's data export, read on the person's computer, from which hubnx Agent proposes memories the person keeps or drops. Whether the export holds saved memories: sources disagree, check when built ([ClickUp](https://clickup.com/blog/move-chatgpt-memory-to-claude/), [TechCabal](https://techcabal.com/2026/05/27/4-easy-steps-to-move-your-chatgpt-memory-to-claude/)) |
| **Claude** | claude.ai memory and history (the same two ways); Claude Code's and Claude Desktop's instructions (`CLAUDE.md`), MCP servers and skills | OpenClaw's `extensions/migrate-claude` is the worked example |
| **Gemini, Grok, Muse** | What each remembers | The prompt; Gemini's history also through Google Takeout. Exports from Grok and Muse not yet checked |
| **Cursor and other MCP apps** | Their MCP server lists | Read their config files |
| **Any skill folder** | `SKILL.md` skills, the format Claude, OpenClaw and Hermes share | Copied, sandboxed, off until the person turns each on |

**Every import works the same way** (OpenClaw's importers do the same):
1. hubnx Agent finds the source by itself, or the person points to it.
2. A preview lists what will come over, what can't, and why. Nothing is written yet.
3. hubnx Agent backs up its own state, then writes. The source is never changed.
4. Passwords, keys and tokens come over only on a separate yes, one by one.
5. Schedules arrive paused. Hooks and broad permissions are never imported switched on.
6. A report lists anything left behind.

## Why

- Switchers are hubnx Agent's second audience, and each importer is a page that ranks for "export from
  <competitor>" and "<competitor> alternative".
- A person who has told ChatGPT or Claude about their life for two years won't start again from nothing.
