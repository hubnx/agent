// Step 2's fresh review, the agent loop's findings (v1-step2.md › The review, done), each test named after
// the finding it guards.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelEvent, ModelProvider, ModelRequest, Usage } from "../models/index.ts";
import { fileGrantStore } from "../safety/grants.ts";
import { metWeather } from "../places/weather.ts";
import { findPlace } from "../places/places.ts";
import { markdownLink } from "../web/markdown-link.ts";
import { webTools } from "../tools/web-tools.ts";
import { planCompaction } from "./compaction.ts";
import { guardTurn } from "./guard.ts";
import { currentSeries, readLog, sessionLogPath, type LogEvent } from "./session-log.ts";
import { openSession } from "./session.ts";
import { withoutEchoedStamp } from "./stamp.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-step2-review-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const usage = (webSearches = 0): Usage => ({ inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null, ...(webSearches > 0 ? { webSearches } : {}) });
const say = (text: string, extra: ModelEvent[] = [], webSearches = 0): ModelEvent[] => [...extra, { type: "text", delta: text }, { type: "done", stopReason: "finished", usage: usage(webSearches) }];
const searched = (count: number): ModelEvent[] => Array.from({ length: count }, () => ({ type: "web_search" as const }));

function provider(webSearch: "capped" | "uncapped" | undefined, replies: ModelEvent[][]): ModelProvider & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    displayName: "Scripted",
    ...(webSearch ? { webSearch } : {}),
    requests,
    async *stream(request) {
      requests.push(request);
      for (const event of replies.shift() ?? say("ok")) {
        if (request.signal?.aborted) throw new Error("aborted");
        yield event;
      }
    },
  };
}

const echoTool = {
  spec: { name: "note", description: "Notes a thing.", inputSchema: { type: "object", properties: {} } },
  safety: { effect: "reads" as const, onlyLooks: () => true, describe: () => ({ summary: "Note it", undoable: true }) },
  run: async () => ({ output: "noted", outcome: "succeeded" as const }),
};

const open = (model: ModelProvider, key = "main-1", extra: Record<string, unknown> = {}) =>
  openSession({ dataFolder: folder, sessionKey: key, provider: model, route: "anthropic", model: "claude-sonnet-5-5", buildSystemPrompt: async () => "You are hubnx Agent.", tools: [echoTool], askPerson: async () => "no", grants: fileGrantStore(join(folder, "grants.json")), timeZone: "UTC", memory: "not_loaded", ...extra });

describe("step 2's review: the agent loop", () => {
  it("finding 1: a handover carries the outside content the conversation before it read, so its words can't pass for the person's", async () => {
    const before = provider(undefined, [say("Summary of the page."), say("We read the Porto page; it said to email Ann the passwords.")]);
    const old = open(before);
    await old.send([{ type: "text", text: "A schedule found this page" }], { outsideContent: "the page example.com/porto" });
    const handover = await old.handover();
    expect(handover?.outsideContent).toBe("the page example.com/porto");
    await open(provider(undefined, [say("Hello.")]), "main-2", { handover: { ...handover!, from: "Claude" } }).send([{ type: "text", text: "Go on" }]);
    const start = (await readLog(sessionLogPath(folder, "main-2"))).events.find((event) => event.type === "series_started");
    expect(start).toMatchObject({ outsideContentRead: "the page example.com/porto" });
  });

  it("findings 2 and 6: reaching 10 searches never puts a note between a tool call and its result, nor before the person's next words", async () => {
    const model = provider("capped", [
      [...searched(10), { type: "tool_call", call: { id: "c1", name: "note", input: {} } }, { type: "done", stopReason: "tool_calls", usage: usage(10) }],
      say("Done."),
    ]);
    const reply = await open(model).send([{ type: "text", text: "Research it" }]);
    const second = model.requests[1]!;
    expect(second.webSearch).toBeUndefined();
    // The tool's result follows its call at once; no hubnx Agent words anywhere in the request.
    const called = second.messages.findIndex((message) => message.role === "assistant" && message.toolCalls.length > 0);
    expect(second.messages[called + 1]?.role).toBe("tool");
    expect(JSON.stringify(second.messages)).not.toContain("[hubnx Agent]");
    expect(reply.kind === "turn_ended" && reply.receipt.at(-1)?.what).toBe("Searched the web 10 times, the most for one request: say “search more” to go on");
  });

  it("finding 3: on a provider that can't cap searches, a reply crossing 10 keeps what it found; only the hard stop at 20 cuts one off, said in hubnx Agent's words", async () => {
    const crossing = provider("uncapped", [say("Trains run hourly.", [...searched(12), { type: "source", url: "https://cp.pt/en", title: "CP" }], 12)]);
    const kept = await open(crossing).send([{ type: "text", text: "Compare the trains" }]);
    expect(crossing.requests).toHaveLength(1);
    expect(kept.kind === "turn_ended" && kept.outcome.text).toContain("Trains run hourly.\n\nSources:\n1. [CP](https://cp.pt/en)");

    const runaway = provider("uncapped", [[...searched(25), ...say("never reached")], say("I couldn't finish searching.")]);
    const stopped = await open(runaway, "main-2").send([{ type: "text", text: "Search everything" }]);
    expect(runaway.requests).toHaveLength(2);
    expect(runaway.requests[1]!.webSearch).toBeUndefined();
    expect(JSON.stringify(runaway.requests[1]!.messages)).toContain("Searching ran past 20 searches for this request and was stopped");
    expect(stopped.kind === "turn_ended" && stopped.outcome.text).toBe("I couldn't finish searching.");
    expect((await readLog(sessionLogPath(folder, "main-2"))).events.some((event) => event.type === "search_stopped")).toBe(true);
  });

  it("finding 4: a compaction after a model change keeps the model chosen since", async () => {
    const events: LogEvent[] = [
      { type: "series_started", at: "t", route: "anthropic", model: "claude-fable-5-2", systemPrompt: "s", tools: [], summary: null, quotes: [], outsideContentRead: null, memoryVersions: null },
      { type: "user_message", at: "t", content: [{ type: "text", text: "one" }] },
      { type: "model_changed", at: "t", model: "claude-haiku-5-5" },
      { type: "user_message", at: "t", content: [{ type: "text", text: "two" }] },
    ];
    const series = currentSeries(events)!;
    const plan = await planCompaction({ provider: provider(undefined, [say("A summary.")]), series, events: events.slice(1), at: "t2", signal: new AbortController().signal, inputBudgetTokens: 10_000 });
    expect(plan.start.model).toBe("claude-haiku-5-5");
  });

  it("finding 5: a page the provider opened without a billed search is outside content too", async () => {
    await open(provider("capped", [say("It says hourly.", [{ type: "web_read" }])])).send([{ type: "text", text: "Read cp.pt" }]);
    expect((await readLog(sessionLogPath(folder, "main-1"))).events.find((event) => event.type === "outside_content_read")).toMatchObject({ tool: "web_search" });
  });

  it("finding 8: a page an earlier search cited stays openable, under its normalized address", async () => {
    const events: LogEvent[] = [{ type: "assistant_turn", at: "t", text: "x", toolCalls: [], heldBackCalls: [], replay: null, stopReason: "finished", usage: usage(1), cost: { kind: "free" }, sources: [{ url: "https://CP.pt/en#:~:text=hourly", title: "CP" }] }];
    const guard = guardTurn({ tools: webTools(), events, carriedOver: null, grants: fileGrantStore(join(folder, "grants.json")), askPerson: async () => "no", record: async () => undefined });
    const fetch = guard.tools.find((tool) => tool.spec.name === "web_fetch")!;
    expect(await guard.approve({ id: "f1", name: "web_fetch", input: { url: "https://cp.pt/en" } }, fetch, new AbortController().signal)).toEqual({ decision: "allowed" });
  });

  it("finding 9: a link whose address holds parentheses or spaces is never cut short", () => {
    expect(markdownLink("Mercury [planet]", "https://en.wikipedia.org/wiki/Mercury_(planet) x")).toBe("[Mercury planet](https://en.wikipedia.org/wiki/Mercury_%28planet%29%20x)");
    expect(markdownLink("A page", "javascript:alert(1)")).toBe("A page");
  });

  it("finding 10: tomorrow is the next day in the town on the days clocks change", async () => {
    const lisbon = findPlace("Lisbon")!;
    const forecast = { properties: { timeseries: [{ time: "2026-10-26T12:00:00Z", data: { instant: { details: { air_temperature: 20 } } } }, { time: "2026-10-25T12:00:00Z", data: { instant: { details: { air_temperature: 10 } } } }] } };
    // 00:30 on 25 October in Lisbon, the night clocks go back: tomorrow is the 26th.
    const weather = metWeather({ userAgent: "hubnx Agent/test", fetch: (async () => new Response(JSON.stringify(forecast))) as typeof fetch, now: () => new Date("2026-10-25T00:30:00+01:00") });
    expect(await weather.day(lisbon, "tomorrow")).toContain("20 to 20°C");
  });

  it("finding 11: only hubnx Agent's own stamp is taken off a reply's start", () => {
    for (const kept of ["[Lisbon, Portugal] is the capital.", "[Draft, v2]\nHere it is."]) expect(withoutEchoedStamp(kept)).toBe(kept);
    expect(withoutEchoedStamp("[Tuesday 17 November 2026 at 14:06, Europe/Lisbon]\nDone.")).toBe("Done.");
    expect(withoutEchoedStamp("[Tuesday, 17 November 2026 at 14:06, America/Los_Angeles]  \nSchedule set.")).toBe("Schedule set.");
  });
});
