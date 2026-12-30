# Step 1, the model layer: what OpenClaw's does and what ours keeps

Read 2026-11-12 from the pinned copy: `packages/ai` (OpenClaw's streaming runtime over the official OpenAI,
Anthropic and Google libraries), `packages/llm-core`, `packages/tool-call-repair` and the provider
extensions. Ours: `core/src/models/`. Anthropic's rules checked 2026-11-13 against Anthropic's own API
reference (the `claude-api` skill, cached 2026-10-06).

## Kept, smaller

| Behavior | OpenClaw | Ours |
|---|---|---|
| One streaming interface for every provider | `packages/ai/src/stream.ts` and a provider registry | `types.ts`: `ModelProvider.stream()` → `ModelEvent`s |
| One provider for every OpenAI-compatible service | 67 provider plugins, many of them a base URL and a key | `openai-compatible.ts` plus a preset per service |
| Anthropic's Messages API | `extensions/anthropic` over Anthropic's library | `anthropic.ts`, plain fetch |
| OpenAI's Responses API, for an API key and a ChatGPT plan alike | `extensions/openai` over OpenAI's library | `openai-responses.ts`, plain fetch, stateless (`store: false`); its encrypted reasoning goes back in order through `replay` |
| Token counts, cache reads and writes, provider-reported cost | `usage.test-support.ts`, per-provider usage code | `Usage`, one meaning for every provider; a reply without counts fails loudly, since the spending cap needs them |
| Errors the person can act on | spread across transports | `ModelError` with one `kind` each (`billing` for an account out of credit); HTTP and stream failures in one place, `http.ts` |
| Tool calls assembled from streamed pieces | transports, `packages/tool-call-repair` | each provider assembles; `tool-calls.ts` decides, for all, which may reach the loop |

## Decided, with the reason

| Decision | Why |
|---|---|
| Plain fetch for every provider; no OpenAI, Anthropic or Google library | Fewer packages to trust in an app holding people's keys. Anthropic's library reads a streamed tool input leniently, so a malformed one can come back silently shortened. Google's pulls in auth, websockets and protobuf. Each provider is one file, so swapping one in for a library touches one file |
| A tool call reaches the loop only when complete, valid JSON and an object; never from a reply cut off at its limit or declined partway | `tool-calls.ts`. A cut-off input can still parse (`{"path": "/tmp"}` of a longer call). The loop answers a held-back call with an error |
| Anthropic's own record of each turn (`replay`) goes back unchanged | Its reasoning blocks carry a signature bound to the conversation; rebuilt or edited, the reasoning is lost or the request refused. Other providers read the turn's text and calls |
| A call Claude refuses because its reasoning is "bound to a different conversation" is sent again with `drop_block` (0.3.1), and so is every later call of that model | The search's limit is part of its tool and counts down within a request, and the reasoning is bound to the tools: after a search, newer Claude models refused the next call and every one after it. One limit for the whole conversation comes in 0.4.0 |
| Anthropic API version pinned (`2026-10-21`, in `anthropic.ts`) | The wire format changes only when we move it. Unknown event types are skipped; an unknown change inside a block fails loudly, since the turn's record would be wrong |
| Anthropic's prompt cache on (top-level `cache_control`) | Each turn of a conversation re-reads the history at a tenth of the input price; writes cost 1.25× |
| No `eager_input_streaming` | It only speeds up showing a tool's input as it's typed, and drops the API's own JSON check. The approval gate needs the whole input anyway |
| A call's cost is priced, free (a runner on this computer) or unpriced, never a silent $0 | `cost.ts` and `prices.ts`. Each price has its page and date, and a date window where the page dates it: Gemini's prices double on fixed dates, an OpenAI promotion ends 2026-11-30 with no later price. Where a page leaves a rule open the higher reading wins, so the cap may overcount, never undercount: DeepSeek's peak price, long-context rates on the whole call, and unreported cache writes assumed |
| No automatic refusal fallback to another Claude model | Anthropic offers one (`fallbacks`), but it switches to a model the person didn't choose, at its own price. An agent that asks first asks: the loop offers the retry (step 2) |
| Thinking and effort left at each model's default | Adaptive thinking is the default on current models. Effort gets tuned when the loop has real tasks to measure |

## Traps, each with its step

| Trap | Where it was met | Ours |
|---|---|---|
| A long streamed line made the parser quadratic | OpenClaw #122513 | Fixed in `server-sent-events.ts`, with a test |
| Small local models write tool calls as text (`<tool_call>…`, fenced JSON) instead of real calls | OpenClaw `packages/tool-call-repair` | Step 2: such text is never shown as words and never run without the same approval gate |
| Gemini rejects parts of JSON Schema | OpenClaw `providers/clean-for-gemini.ts` | Gone with Google's Interactions API, which takes JSON Schema and silently drops the keywords it doesn't use (`minLength` …) |
| Reasoning models through OpenRouter want their `reasoning_details` sent back unchanged with tool calls; leaving them out isn't an error, but the model loses its reasoning (Claude) | [OpenRouter's reasoning docs](https://openrouter.ai/docs/use-cases/reasoning-tokens), read 2026-11-13; how streamed pieces assemble isn't stated plainly | With the first OpenRouter key: record a reasoning reply with tool calls, then keep `reasoning_details` in the turn's record (`replay`) as for Anthropic. Also then: drop the `requestCostInUsage` setting, since OpenRouter now reports usage and cost in every reply and calls `usage: {include: true}` deprecated |
| Some runners report `stop` though they made tool calls | — | Treated as `tool_calls`, with a test. Ollama 0.40.16 reports `tool_calls` correctly (2026-11-13), so the guard is for other runners |
| **Claude's reasoning is valid only in an unchanged conversation**: editing an earlier turn, or changing the system prompt or tool list mid-conversation, invalidates every later reasoning block (a 400 for Anthropic accounts made since 2026-08-31) and empties the prompt cache | Anthropic's *preserved thinking*; OpenClaw's `providers/anthropic-thinking-replay.ts` | **Step 2 and step 5**: a conversation's history is append-only; its system prompt and tool list are fixed when it starts; a memory or persona change mid-conversation is appended as a new message, never edited into the system prompt; compaction replaces the whole history at once |
| Claude Opus 5.5 writes its notes between tool calls as hidden reasoning blocks, so a turn can look silent | Anthropic's model notes | Step 8, when Telegram shows progress: ask for `display: "updates"` |

## Still to build in step 1

1. **A live check of the Anthropic and OpenAI providers** with a key (`SUREHAND_API_KEY=… pnpm check:model
   anthropic claude-haiku-5-5`, `… openai gpt-6-luna`), each replacing a documented-format stream in its test
   with a recording. OpenAI's also settles two things its docs leave open: whether a namespace needs a newer
   model, and whether a function result must name its namespace.
2. ~~The Google provider~~: **deferred until people ask for it** (2026-11-13). Google's terms rule out its free
   key for personal use and in Europe, and Gemini works through OpenRouter today. If built: Google's
   Interactions API, stateless (`store: false`), whose facts are from Google's own pages, read 2026-11-13;
   it reports token counts only at the end, so the cap must reserve the worst case for a broken stream.
3. ~~An OpenAI provider over the Responses API~~: built 2026-11-13 (`openai-responses.ts`). Only that API
   documents cache-write counts, and Sign in with ChatGPT works only through it, so OpenAI left the Chat
   Completions provider, which stays for the compatible services.
4. ~~Sign in with ChatGPT~~: built 2026-11-13 (`chatgpt-sign-in.ts`, route `chatgpt`), from OpenAI's docs:
   PKCE, a `127.0.0.1` callback, the ID token's signature checked against OpenAI's keys, refreshes one at a time.
   OpenAI's DevKit is noncommercially licensed, so none of its code is used. Tested against a stand-in for
   OpenAI's sign-in; a real sign-in takes a ChatGPT account (`pnpm check:model chatgpt gpt-6.1-sol`). Where the
   tokens are kept is step 3's (the system keychain). A Claude plan needs no route of its own: its monthly API
   credit is spent through the Anthropic provider with a key; the plan's own sign-in is forbidden to other apps.
5. **A live check through each route.** Ollama passed 2026-11-13 with `qwen2.5:3b` (tool call, then the
   answer; 7 s on this Mac); the keyed routes wait for a key.

Left to later steps: the refusal's reason and the retry offer (step 2), the context-full stop (step 5,
with compaction; it fails loudly until then), progress notes (step 8).
