# v1 step 2: settings, keys, the first run (plan, 2026-11-14)

Step 2 of [v1-app.md](v1-app.md) › Built in order, with what [v1-screens.md](v1-screens.md) › Step 2 asks of its
screens. Its proof: a fresh profile goes from first open to a first reply in under 3 minutes with Sign in with
ChatGPT, timed; every size, both themes. Reviewed before it was built; the calls are in § Decided.

## In three parts

| Part | What | About |
|---|---|---|
| 2a | Lists drawn as lists on every channel; the app's own key store; the Settings screen | 2½ days |
| 2b | The first run: welcome, choosing the AI (Sign in with ChatGPT inside the app, a key, or this computer with the model downloaded for you), the monthly limit, the meter under the message box | 2 days |
| 2c | The empty window: the five starter jobs, the example card that teaches the receipt, "what can you do?" answered with offers; the sources the morning brief needs | 2½ days |

Then the proof and screenshots, a fresh review, and a check of the result: about a day. About 8 days in all.

## 2a: lists, keys, Settings

- **Lists** in `core/src/channels/markdown.ts`, a block of its own: bullets in the window, "• " lines on Telegram.
- **Keys in the app**, decision 5 of v1-app.md: Electron's `safeStorage` encrypts, in the main process only (the core's
  process can't call it); the encrypted keys live in the data folder's `app/keys.json`. The core asks the main
  process for a key when it starts, and hands back a refreshed ChatGPT sign-in to be stored. The window only ever
  sends a key once, from a password field, and never reads one back.
  - Linux with no secret service: `safeStorage` would fall back to a fixed password, so hubnx Agent refuses to store a
    key and says how to start one. Windows: the screen says any program of the same user can read it (DPAPI).
  - The command keeps the macOS keychain; the app stops reading it (step 1's bridge goes). Each keeps its own.
- **Settings** (a screen, from the app's menu and a link in the window):
  - Your AI: which one, its sign-in or key, Sign out or Remove; what it costs, in words.
  - Monthly limit (a key's route): the cap, and this month's spend.
  - Quiet hours: 22:00–07:00 by default, now a setting (decision 6).
  - Notifications on or off; start hubnx Agent at login (off; macOS's own notice explained first).
  - hubnx Agent's folder (`~/hubnx Agent`), with Show in Finder; the time zone (this computer's).
  - About: the version, "by Hub Nexus".

## 2b: the first run

1. **Welcome**: one line of what hubnx Agent is ("works on this computer, and asks you first before it sends an
   email, adds a skill or sets up a schedule": what its code asks about, since 0.3.2), that it works while this computer
   is on and awake, and Get started.
2. **Choose your AI**, three choices, each with what it costs:
   - Use your ChatGPT plan: Sign in with ChatGPT, in the browser, back to the app (`chatgpt-sign-in.ts`, built and
     tested against a stand-in for OpenAI's sign-in in v0).
   - A key from an AI company (Anthropic, OpenAI, OpenRouter …): one field, the company's key page opened for
     you; then the monthly limit, prefilled at $20 ("about one subscription"), changed on the same screen.
   - This computer: free and private, slower; Ollama found or its download page opened, then the model downloaded
     with a progress bar (Ollama's own pull). The line "hubnx Agent's asking rules don't depend on the AI" sits here.
3. **The window**, with the meter under the message box: "$4.10 of $20 this month", "Using your ChatGPT plan" or
   "Running on this computer".

## 2c: the empty window

- **Five starter jobs**, tappable cards under "Ask hubnx Agent to do something", none needing an account. A tap puts a
  message in the box with the parts to fill marked, for the person to finish and send:
  - Morning brief at 7:30: the weather for your town and headlines on topics you pick (your day joins with the
    calendar, step 5).
  - Watch a page or a price: a link, then "tell me when it changes" or "when it drops below …".
  - Remind me: once or repeating.
  - Research and compare: the things to compare, a recommendation, the sources.
  - Remember this: shows memory at work.
- **The example card**, marked "Example · nothing will be sent": its buttons settle it in place, and a sample receipt
  under it says "When hubnx Agent does something, a receipt appears under its reply." Gone once the first real
  message is sent.
- **"What can you do?"**: the system prompt gets what's connected, and answers with two or three offers from it,
  never a list of capabilities or commands. No guide link until step 8.
- **The morning brief's sources** (decided after 2c's research, below): the weather from MET Norway's forecast
  (credited; Open-Meteo's free tier is for non-commercial use only), the town from a city list shipped with the app
  (GeoNames, credited), the headlines through the chosen AI's own web search, each with its source as a link; on
  this computer, feeds the person adds, shown as titles and links unchanged. The weather costs nothing; the
  headlines cost their searches, in the receipt.

Built (2026-11-17): the empty window (`app/src/window/empty-view.ts`): the five starter jobs (a tap fills the box,
its first part in brackets selected), the example card marked "Example · nothing will be sent" that settles in place,
and the sample receipt with a sent and a not-sent line; opening at its top. "What can you do?" answers with two or
three offers from what's set up, never tools, commands or a guide (`core/src/running/prompt.ts`). Checked by
`check-first-run.ts`. Web search, the weather and the city list next.

Built (2026-11-17): **the weather**, `weather` (`core/src/tools/weather-tool.ts`): the town found in GeoNames' towns
of 15,000 people or more, shipped with hubnx Agent (`core/src/places/`, made by `scripts/geonames-cities.py`; 34,247
towns, CC BY 4.0, credited on the about page at step 8), and its forecast from MET Norway (`places/weather.ts`: the
app's User-Agent with `agent@hubnx.com`, 4 decimals, kept until `Expires`, asked again with
`If-Modified-Since`, "Data from MET Norway" in every answer). **On in the launch build** (2026-11-20, once a person
at HubNX had accepted MET's terms and `agent@hubnx.com` existed): the app gives the core its version for the
User-Agent (`running/start.ts` › `weather`), MET's credit goes under every answer that used its data, added by code
when the model left it out (`agent/credits.ts`; the system prompt asks for it too, so it isn't said twice), and every app check asks
a stand-in on this computer, never MET (`app/scripts/check-weather.ts`). The headless command has no version yet, so
its brief's weather still comes through web search where the AI has it.
**Headlines**: through web search on the routes that have it; on this computer, a feed the person names, followed by
a schedule whose check tells its new headlines as linked titles, never summarized (the instructions offer it).

### Web search, how (2026-11-17)

- **Where**: the AI's own hosted search, on the routes that have one: OpenAI's API and a ChatGPT plan (Responses
  `web_search`), Anthropic (`web_search_20250305`), OpenRouter (its `openrouter:web_search` server tool). The other
  routes (this computer, xAI, Mistral, DeepSeek, Groq) have none: the instructions say so, and the model asks for links.
- **One request, at most 10 searches, then a card**: the turn gives each call the searches left of 10. Where the
  request can cap them (OpenAI's API `max_tool_calls`, Anthropic and OpenRouter `max_uses`), the cap holds them; on a
  ChatGPT plan, which refuses a cap, the turn counts them as they stream and stops the call at the tenth, then asks
  "Search the web 10 more times?" as a card: yes runs the call again with 10 more; no, without searching. On capped
  routes, the eleventh is simply not offered, and the reply says so.
- **Outside content**: a reply that searched marks the conversation as having read outside content, as opening a
  page does: later cards carry the amber line, and "always" isn't offered.
- **Sources as links**: each reply that searched ends with its sources, title and link (OpenAI's and Anthropic's
  rule), on every channel.
- **Cost**: each search counted in the call's usage and priced per route ($10 per 1,000 on OpenAI's and Anthropic's
  APIs; OpenRouter's reported cost already holds it; a plan's, nothing), so the cap and the receipt see it; the receipt
  says "Searched the web 3 times".
- **Built** (2026-11-17): the three providers' search (`openai-responses.ts`, `anthropic.ts` with its paused reply
  going on, `openai-compatible.ts` for OpenRouter), the turn's 10 a request (`turn.ts`), the guard's outside content
  and the cited pages' addresses (`guard.ts` › noteSearched), the sources under the reply (`sources.ts`), searches in
  the cost, the cap's worst case and the receipt; tested in `agent/web-search.test.ts` and each provider's tests.
  **Changed from the plan**: a ChatGPT plan's runaway is stopped at 10 and the reply says "say 'search more' to go
  on" (a new request, 10 more), rather than a "Search 10 more times?" card: the same guard, no approval machinery
  for a step that costs the plan nothing extra.
- **Found on the way**: v0's cap refused every OpenRouter call as unpriced (OpenRouter's prices weren't in the table;
  its cost comes from its own report after the call). Its named models are now priced at their maker's price plus its
  fee (`prices.ts` › onOpenRouter), and a model chosen from its catalog keeps the catalog's price with the setting
  (`settings.ts` › catalogPrice) for the cap to reserve; tested in `safety/spend.test.ts`.

### 2c's research (2026-11-14)

What it changes, conclusion first:

| Finding | What it means |
|---|---|
| **No publisher read lets an AI summarize its feed**: the Guardian, France 24 and Al Jazeera forbid it; the BBC needs permission for "computer analysis"; ESPN forbids changing headlines; NPR is personal, non-commercial only; the rest unverified. Google News RSS is closed to apps (robots.txt and terms); Bing News RSS allows a personal aggregator only | Decided 3's publisher feeds and news search feed are retired: the brief's headlines come through web search (decision below) |
| **MET Norway**: free, commercial use allowed, credit "Data from MET Norway" (CC BY 4.0); User-Agent with name, version and a contact; under 20 requests a second over all installs; cache and honor `Expires`; never on the hour; coordinates to 4 decimals. Each request's IP and coordinates are logged in Oslo. Since 2026-11-05 its terms must be "read, understood and accepted by a human in authority" | Usable. A person at HubNX accepts the terms (an AI can't), the privacy page says what MET sees (step 8), and the brief runs at a minute off the hour |
| **Nominatim**: one request a second summed over every user; only searches the person starts; the server must be switchable without an update; no periodic lookups, no personal data | Not built in: an app can't switch servers without an update unless we host a setting. **Decided**: the town is found in a list shipped with the app (GeoNames' cities, CC BY 4.0, credited), so no geocoding service is called at all |
| **Hosted web search** on routes 1–4: Sign in with ChatGPT ("subject to model and account/workspace policy"; `max_tool_calls` not accepted, so searches are counted, not capped); OpenAI's and Anthropic's APIs, $10 per 1,000 searches plus result tokens, counts reported per response; OpenRouter's server tool (beta), the provider's price or Exa's $0.007. Citations must show as clickable links (OpenAI, Anthropic) | Decided 2 holds. About a day and a half of work (three providers' tools, citations as links, outside content, the cost in the receipt): said before building |

Decided (2026-11-17):
- **Headlines**: through the chosen AI's own web search, each item's source a clickable link, the searches' cost in
  the receipt, the results outside content. On this computer: feeds the person adds themselves, shown as titles and
  links unchanged, never summarized. hubnx Agent ships no list of publishers.
- **MET Norway**: its terms accepted by a person at HubNX (2026-11-20), so the app's weather is on; its User-Agent
  carries the support alias, never a person's address.
- **No Nominatim**: the shipped city list (better for privacy too).
- **Web search in 2c** (about a day and a half). The ChatGPT plan can't cap searches per request, so they're counted
  in the receipt and the log, and a turn passing 10 searches asks first ("Search 10 more times?") as a card, so a
  looping turn can't run away unseen.

## 2d: which AI from the company (2026-11-17)

Each route offers three plain tiers instead of one fixed model (`core/src/models/choices.ts`):
- **Best · Balanced · Lowest cost**, each a named model with its cost for a typical task from `prices.ts` ("about
  4¢ a task"). The ChatGPT plan uses the best its plan allows; a key starts on Balanced (the person's money, under
  the $20 cap), with Best one tap away and its cost shown. OpenRouter: the three tiers, then "Any model" with a
  search box. This computer: fix 4's memory tiers are its tiers.
- **Where**: "Which AI from <company>" on the key screen under the key (prefilled, so nobody has to touch it), and in
  Settings › Your AI. Changing the model within a company keeps the conversation where the provider's records allow
  it; otherwise it's the switch, with its handover.
- **For schedules and background work** (2026-11-17, after Nod 0.8's "light model"): a second
  line in Settings › Your AI, starting on Lowest cost, so the wake-ups schedules already keep rare are cheap too.
- **Prices in two measured figures** (2026-11-17), in fixed words: "A reminder: about X¢ ·
  Research with sources: about Y¢". X from the app's own reminder turn (about 2,700 tokens of instructions and tools
  in each of two calls, about 350 out); Y measured on its research turn once 2c's web search exists, shown only
  then, never guessed. Rounded up, never down; the card says "estimates; your receipts show the real cost", since
  the meter and receipts are the truth.
- **Built so far** (2026-11-17): the tiers (`core/src/models/choices.ts`; GPT-6.2 Astra and Sol priced from OpenAI's
  page that day; OpenRouter's at each maker's price plus its 5.5% fee on credits, so showing them calls no one);
  "A reminder: about X¢" from the measured turn with a 30% margin for tokenizers, rounded up (`cost.ts` ›
  reminderCostUsd, `words.ts` › aboutCost); "Which AI from <company>" on the key screen, prefilled with Balanced;
  Settings › Your AI's two choices, for conversations and for schedules (schedules start on the lowest cost:
  `settings.ts` › scheduleModelOf); a change of model goes on with the same conversation
  (`session-log.ts` › model_changed, the old model's provider-only reasoning left behind); a ChatGPT plan's own
  models from the account's catalog, its first the default (`chatgpt-models.ts`, checked by `check-sign-in.ts`);
  this computer's tiers in Settings (schedules share the one loaded model), and the stronger tier offered once under
  the first reply, downloaded while hubnx Agent works on, then one ask to switch, the conversation going on (checked
  by `check-first-run.ts` on the stand-in Ollama); OpenRouter's "Any model…", a search over its catalog (models that
  call tools, each at its catalog price), read only once the person chooses it (`openrouter.ts`,
  `app/src/window/any-model-view.ts`). 2d is done (2026-11-17).
- **Not now**: picking a model per task by itself.
- **Cost** (an estimate): about two days: the tiers, their prices and the "typical task" each is priced
  by, the two screens, keeping the conversation within a company, OpenRouter's searchable list (its public models
  list, with prices; each call's cost as OpenRouter reports it), and the schedules' own model.

## Step 2's review (at its end)

- A fresh review of the whole step, not anchored on the build's own conclusions, each finding checked against the
  code and fixed with its test.
- **The 8 GB card's expectation** (2026-11-17, after the 4B's runs varied): on 8 GB, "This
  computer" says before the download that the free AI handles simple requests and sometimes needs them spelled out,
  and that a ChatGPT plan or a key does more. Shipped with the review.
- **A real route's turn** (2026-11-17, after the OpenRouter cap bug that stand-ins hid): a live
  OpenRouter call on a model under 1¢ a reminder, only when a key is handed to the check (`SUREHAND_API_KEY`); never
  read from this Mac's keychain; with none, skipped and named in the result.

### The review, done (2026-11-17)

Three reviewers, each given the code and none of the build's conclusions, one per part: models and money, the agent
loop and its safety, the app. 33 findings,
two found twice (a second ChatGPT session spending the running one's refresh token; a catalog model's price lost on a
later change); every one checked against the code, each fixed with a test named after it
(`core/src/agent/step2-review.test.ts`, `core/src/models/step2-review.test.ts`) or proven by the checks, except where
the debt says why not. The worst:

| Finding | Fixed |
|---|---|
| After switching AI, the new conversation forgot that the one before read outside content, so a page's words carried in the handover could save to memory or send under a standing yes with no card | A handover carries the outside content it was written from (`session.ts` › Handover) |
| "Searching stopped" landed between a tool call and its result, which breaks every later request on Chat Completions providers, or before the person's next words | No such note is recorded; a provider that can't cap searches is cut off only at a hard stop of 20, as `search_stopped`, after the last whole step; the receipt says "the most for one request: say “search more”" |
| On a ChatGPT plan, the tenth search threw away everything found | A reply that crosses 10 finishes and keeps what it found; only the runaway at 20 is cut |
| OpenRouter's searches were reserved at $0, and every search's results left out of the worst case | OpenRouter's searches priced for the reservation; each possible search's results counted as input |
| Settings wouldn't open once a ChatGPT sign-in couldn't refresh, leaving no way to another AI | The plan's models read through the one running session, any failure caught; Settings opens on an error with "Change the AI" |
| The checks' own settings (a stand-in's address, run-only keys, hidden running) worked in any build: any program running as the person could point the ChatGPT token elsewhere | Honored only in a build that isn't packaged; a packaged core's environment never carries them |
| The local route ran its compaction against a guessed 128K while Ollama held 32K or 64K | The context hubnx Agent sets is the window compaction fits |

Also fixed: a compaction after a model change reverted to the old model; a page opened without a billed search wasn't
outside content; cited pages couldn't be opened under their usual address or in a later turn; links with ")" cut
short; "tomorrow" wrong on clock-change days; a reply's own brackets taken for an echoed stamp; big towns missed by
their usual names ("New York", "Lisboa", "Portland, OR"); a sign-in that locked the chooser for minutes and could
switch the AI after the person chose another; a model change cutting off a turn or a waiting card without a word; a
ChatGPT sign-in that couldn't be removed; a key this computer can't read leaving only "Try again"; an empty limit
saved as $0; the meter keeping an old limit; a download in Settings showing no progress; new messages drawn under the
chooser; settings changed before the first choice skipping it; a model's private thinking shown on remote routes;
Ollama's copy step ignoring Stop and not made again after `ollama rm`.

**The live OpenRouter turn**: skipped: no key was handed to the check (`SUREHAND_API_KEY`), and the checks never read
this Mac's keychain. Its first live call is the confirmation still to come.

## Proof

- **Timed first run**: a fresh data folder and profile, Playwright from first open to the first reply, against the
  stand-ins (OpenAI's sign-in, the model); under 3 minutes.
- The clarity check's screenshots at four sizes, both themes: welcome, choose your AI (each choice), the limit,
  Settings, the empty window with its jobs and example card, a filled job, "what can you do?".
- Keys: stored and read back encrypted, never in the window; refused on Linux without a secret service (unit-tested
  with the backend named).

## Built

- **2a** (2026-11-14): lists on every channel; the app's words in `app/src/shared/words.ts`; the key store
  (`app/electron/key-store.ts`, safeStorage's async encryptor, refused on Linux without a secret service); Settings.
- **2b** (2026-11-14): the first run (a fresh install waits for the AI to be chosen; a missing key or sign-in brings
  the choices back, saying why); "Choose the AI hubnx Agent uses" (`app/src/window/choose-ai-view.ts`), reused by
  Settings to switch, with the handover (`core/src/agent/compaction.ts` › writeHandover) and the "Switched to"
  divider; the meter. Proven by `app/scripts/check-first-run.ts` on a stand-in Ollama (first open to first reply:
  2 s) and the sign-in's failure path in the screenshots (an address nothing answers).
  - "Send the log" comes with step 8's log; until then the failure path offers "Copy what happened" (2026-11-14:
    the first real sign-in is at the launch, and step 8 brings the log).
  - The timed proof through Sign in with ChatGPT: `app/scripts/check-sign-in.ts`, a fresh install to its first reply
    in 2 s against a stand-in OpenAI (`stand-in-openai.ts`: its sign-in and its Responses API, over HTTP on this
    computer), the browser's yes taken by the check. Three check-only settings, each harmless outside a check:
    `SUREHAND_CHATGPT_ISSUER` (the sign-in's address), `SUREHAND_OPENAI_BASE` (the ChatGPT route's model address)
    and `SUREHAND_KEYS_FOR_THIS_RUN` (keys sealed with a key held in memory, `run-only-cipher.ts`, so a check never
    reaches the keychain; outside a check it loses keys, never leaks them).

## Review of 2b (2026-11-14)

Passed: the welcome, the key card's and the failure path's words, Settings, the meter. To fix before 2c (the chooser
goes back to it, one size per width):

1. **Three compact choices first**, side by side from tablet width, stacked on a phone: "Your ChatGPT plan · nothing
   extra to pay", "A key from an AI company · pay for what you use", "This computer · free and private, slower".
   ChatGPT's keeps its button; choosing a key or this computer opens only that card's details (one choice per
   screen). Today the open key form pushes "This computer" below the fold.
2. **No message box** until an AI is chosen (welcome, chooser, failure path): greyed, it looks broken.
3. **Which ChatGPT plans work**, on its card, from the sign-in research, so a Free user isn't told by failing.
4. **Today's local models**, not Qwen 2.5: chosen per memory tier on tool-call evidence (a published benchmark, or
   the core's own tool turn on Ollama here), from what Ollama's library carries; named plainly ("A strong AI for
   this computer (9 GB)", the model's name smaller), with the download's time. More than half a day: said first.
5. **Times in the system's format** (12- or 24-hour) everywhere: Settings' quiet hours and the cards.
6. **The focus ring for the keyboard only** (`:focus-visible`), not on a mouse-opened window.

Fixed (2026-11-14): 1 (the three choices share rows through a subgrid, so titles, costs and buttons line up however
the words wrap; a chosen key or this computer opens alone, with "All choices" back; switching marks the AI in use),
2, 3 ("Works with ChatGPT Plus and Pro, not the free plan"; the button says "Continue with ChatGPT", OpenAI's
wording) and 6 (a screen focuses its heading, never a button nobody chose). Found on the way: a click in the
chooser read as "at the bottom", so a resize carried it to its end; following the newest message is now the
conversation's alone. 5 (2026-11-17): one formatter (`core/src/schedules/zoned.ts` › clockWords, clockTime) for
cards, receipts, schedules, the log and quiet hours, set once per process from how the computer shows the time
(macOS's 24-hour switch, else the region's clock: `app/electron/clock.ts`; the headless command from its locale),
proven both ways by `app/scripts/check-clock.ts`. 4 next.

Fix 4's research (2026-11-17), what it changes:
- **`qwen2.5:3b` must go regardless**: Qwen's Research License, non-commercial (the license file in Ollama's package).
- **The context is ours to set**: Ollama defaults to 4K below 24 GB of video memory, and agents need 64K or more;
  the app sets none today, so the local route may cut hubnx Agent's instructions and tools short.
- **Picks on tool-call evidence**, all Apache-2.0: 8 GB `qwen3.5:4b`, 16 GB `qwen3.5:9b`, 24 GB `gpt-oss:20b`, 32 GB
  `qwen3.8:27b`, 64 GB the same at 8 bits; runners-up `muse-glimmer:30b`, `gemma4:12b`, `nemotron-3-nano:4b`. Each is
  measured here on the core's own tool turn before it's offered.
- **Traps**: Qwen 3.5 may leave its answer in `thinking` with empty content (read thinking then); Gemma 4 answers
  empty with thinking off after a tool result. Apple silicon pulls a tag's MLX build since Ollama 0.40 (its own
  size); this Mac is an Intel Xeon, so it checks correctness, not Apple-silicon speed or fit.

Fix 4, built and measured (2026-11-17; the measuring cut to the three smallest):

| Model | The core's tool turn | The app's own turn, from "Remind me every hour to drink some water." | In memory |
|---|---|---|---|
| `qwen3.5:4b` at 32K | Passed (28 s) | The card from the person's own words in 60 s; set up, receipt | 4.2 GB |
| `qwen3.5:9b` at 64K | Passed (42 s) | The card from the person's own words in 86 s; set up, receipt | 8.8 GB |
| `gpt-oss:20b` at 64K | Passed (35 s) | Asked in words ("Do you want me to set a schedule…?") instead of calling the tool; set up only once the call was spelled out; copied the message's time stamp to the start of both replies | 14 GB |

So the tiers are: 8 GB `qwen3.5:4b` (32K), 16 and 24 GB `qwen3.5:9b` (64K), 32 GB `qwen3.8:27b`, 64 GB its 8-bit build,
the 27B on the published evidence (its template and parser are the 9B's). Times are this Intel CPU's at background
priority, not a Mac's. Also built: the local route calls a copy of the model with its tier's context
(`core/src/models/ollama.ts` › withOllamaContext; Ollama's create, sharing the model's files), checked by
`check-first-run.ts`; a reply whose words are empty takes its thinking; a time stamp a model copies to the start of
its reply is taken off before it's kept (`core/src/agent/stamp.ts` › withoutEchoedStamp). The runs are in
`local/app-check/<model>/`; the 9B and 20B were removed after their runs (`ollama rm`).

Decided after it (2026-11-17):
- **Never a long wait before the first reply**: the first run starts on the quickest good tier, light on 8 GB and
  the 9B everywhere above ("Starts with a balanced AI · 6.6 GB · about 18 minutes"). Where a stronger tier fits, the
  card adds "A stronger AI fits this computer. You can download it later while you use this one." After the first
  reply, the thread offers it once ("A stronger AI fits this computer · 30 GB · Download in the background"); hubnx Agent
  keeps working on the 9B, and asks once to switch when the download is done (the conversation carries where Ollama's
  records allow; otherwise the switch, with its handover). Settings › Your AI shows the tiers at any time (Msty's
  pattern). Built with 2d.
- **The 27B is measured before launch**: the same window turn, once, at step 8's checks (v1-app.md); if it fails as
  gpt-oss did, the strong tier falls back to the 9B.

## Decided (2026-11-14)

1. **Sign in with ChatGPT launches on the stand-in proof**: no test account. Its failure path is first-class: what
   happened in plain words, "Use a key instead" and "Use this computer" right there, "Send the log" one tap away. The
   first real sign-in's outcome is logged as a searchable event.
2. **Web search in v1, through the AI the person chose**: the provider's own search wherever the route offers it
   (Sign in with ChatGPT, subject to model and account policy; OpenAI's and Anthropic's APIs; OpenRouter), its cost
   in the receipt and under the cap, and no new key. Results are outside content (the amber line). Local
   models and routes without search: the person gives the links, and the research card says so. First: which routes
   really return results, and each one's cost per search; more than about a day's work is said before building.
3. **The morning brief's sources**: MET Norway (credited in the brief). *Retired 2026-11-17*: Nominatim, and
   headlines from publishers' feeds or a news search feed, since their terms rule out an app's use (2c's research):
   replaced by the shipped city list and web search (2c › Decided).
4. **Start at login**: offered under the first schedule set up, in the plan's words; step 3's "keep this computer
   awake" the same way.

Notes on the plan:
- **The local model** is chosen by the computer's memory (as Jan's fit badges and Msty's Light-to-Powerful slider),
  its download size and time shown before it starts, and said plainly: small models are slower and weaker at tasks.
  The 3-minute target is the ChatGPT route's; the local route states its own honest time.
- **Switchers**: the welcome screen offers "Bring over your OpenClaw setup" (or Hermes) when an install is found,
  leading to step 4's import (until then, a note that it's coming).
- **Strings in one place**: from step 2 on, every person-facing string of the app lives in one keyed module (v2 adds
  languages).
- **Keyboard and screen readers**: Tab order and VoiceOver labels checked in the first run and the starter cards;
  Return never approves any first-run button that spends or connects.
- **The example card's** sample receipt shows a "Not sent · you said no" line beside a "Sent" one.
- The first run's screens are reviewed when 2b lands, before 2c.

How (the calls made while building):
- **Strings**: the app's own words in one keyed module (`app/src/shared/words.ts`) from 2a on; core's new words in
  one core module, its existing ones moved there when v2 adds languages.
- **Changing the AI starts fresh**: a conversation's log holds provider-specific data (Anthropic's signed thinking),
  so switching the AI in Settings starts a fresh conversation, marked by the divider; memory carries over. Saving
  Settings while something works warns first that it stops.
- **With a handover** (2026-11-14): people switch most often when one AI's limits run out
  mid-task, and a bare fresh start then feels like amnesia. Before switching, the old AI writes a short plain-text
  handover (what we were doing, what's left; compaction already writes such summaries), which opens the new
  conversation marked as the handover; if the old AI can't answer, the last compaction summary, or none, said so.
  The divider reads "Switched to <AI> · 9:14 AM · hubnx Agent still remembers you, and picked up where you left off"
  (or "… still remembers you" without one); the old messages stay above it. Settings says before saving:
  "Switching starts a fresh conversation. hubnx Agent keeps its memory and a summary of what you were doing." More
  than half a day of work: a debt row for step 3, and the plain fresh start in 2a.
- **Where it's built**: switching the AI happens in "Choose your AI", which 2b builds for the first run and Settings
  reuses, so the fresh start and its handover land in 2b with it. 2a's Settings shows the AI and removes its key.
- **The keychain is reached only to keep or read a key**: whether keys can be kept is said from the platform alone
  (asking safeStorage starts its encryptor, which on a Mac reaches the keychain), so Settings, the checks and the
  screenshots never touch it. Electron 45's async encryptor is used (the synchronous one is deprecated), and a key
  kept under a replaced system key is encrypted again when read.
