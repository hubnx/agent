// Web search through the AI's own search (docs/decisions/v1-step2.md › 2c), through a whole session: the searches
// offered and capped at 10 a request, stopped as they stream where a provider can't cap them, the pages listed under
// the reply, the results marked as outside content for every card after, the receipt's line, a paused reply going on.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelEvent, ModelProvider, ModelRequest, Usage } from "../models/index.ts";
import { fileGrantStore } from "../safety/grants.ts";
import { readLog, sessionLogPath } from "./session-log.ts";
import { openSession } from "./session.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-web-search-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const usage = (webSearches = 0): Usage => ({ inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null, ...(webSearches > 0 ? { webSearches } : {}) });

function provider(webSearch: "capped" | "uncapped", replies: ModelEvent[][]): ModelProvider & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    displayName: "Scripted",
    webSearch,
    requests,
    async *stream(request) {
      requests.push(request);
      for (const event of replies.shift() ?? [{ type: "text", delta: "ok" }, { type: "done", stopReason: "finished", usage: usage() }]) {
        if (request.signal?.aborted) throw new Error("aborted");
        yield event;
      }
    },
  };
}

const open = (model: ModelProvider) =>
  openSession({ dataFolder: folder, sessionKey: "main-1", provider: model, route: "anthropic", model: "claude-sonnet-5-5", buildSystemPrompt: async () => "You are hubnx Agent.", tools: [], askPerson: async () => "no", grants: fileGrantStore(join(folder, "grants.json")), timeZone: "UTC", memory: "not_loaded" });

const searched = (count: number): ModelEvent[] => Array.from({ length: count }, () => ({ type: "web_search" as const }));

describe("web search in a request", () => {
  it("offers 10 searches, lists the cited pages under the reply, marks the results as outside content, and says so in the receipt", async () => {
    const model = provider("capped", [
      [...searched(2), { type: "source", url: "https://cp.pt/en", title: "CP — Trains" }, { type: "source", url: "https://www.visitporto.travel/", title: "Visit Porto" }, { type: "text", delta: "Trains to Porto run hourly." }, { type: "done", stopReason: "finished", usage: usage(2) }],
    ]);
    const reply = await open(model).send([{ type: "text", text: "How often do trains go to Porto?" }]);
    expect(model.requests[0]!.webSearch).toEqual({ maxUses: 10 });
    expect(reply.kind === "turn_ended" && reply.outcome.text).toBe("Trains to Porto run hourly.\n\nSources:\n1. [CP — Trains](https://cp.pt/en)\n2. [Visit Porto](https://www.visitporto.travel/)");
    expect(reply.kind === "turn_ended" && reply.receipt.map((line) => line.what)).toEqual(["Searched the web 2 times"]);
    const { events } = await readLog(sessionLogPath(folder, "main-1"));
    expect(events.find((event) => event.type === "outside_content_read")).toMatchObject({ tool: "web_search", source: "web search results (cp.pt, visitporto.travel)" });
    // The history the model reads keeps its own words: the list is for the person.
    expect(events.find((event) => event.type === "assistant_turn")).toMatchObject({ text: "Trains to Porto run hourly.", sources: [{ url: "https://cp.pt/en" }, { url: "https://www.visitporto.travel/" }] });
  });

  it("offers no search where the provider has none, and goes on with a reply its provider paused", async () => {
    const { webSearch: _search, ...none } = provider("capped", []);
    await open(none).send([{ type: "text", text: "Hello" }]);
    expect(none.requests[0]!.webSearch).toBeUndefined();

    const paused = provider("capped", [[...searched(1), { type: "done", stopReason: "paused", usage: usage(1) }], [{ type: "text", delta: "Found it." }, { type: "done", stopReason: "finished", usage: usage() }]]);
    const reply = await open(paused).send([{ type: "text", text: "Look it up" }]);
    expect(paused.requests).toHaveLength(2);
    expect(paused.requests[1]!.webSearch).toEqual({ maxUses: 9 });
    expect(reply.kind === "turn_ended" && reply.outcome.text).toBe("Found it.");
  });
});
