// Switching AIs mid-conversation (docs/decisions/v1-step2.md › How): the AI before writes a short handover, which
// the next conversation starts from, labeled as that AI's; when it can't write one (its limits reached), the last
// summary, or nothing.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ModelError, type ModelEvent, type ModelProvider, type ModelRequest, type Usage } from "../models/index.ts";
import { fileGrantStore } from "../safety/grants.ts";
import { readLog, sessionLogPath } from "./session-log.ts";
import { openSession } from "./session.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-handover-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const usage: Usage = { inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };
const say = (text: string): ModelEvent[] => [{ type: "text", delta: text }, { type: "done", stopReason: "finished", usage }];

function model(replies: (ModelEvent[] | Error)[]): ModelProvider & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    displayName: "Scripted",
    requests,
    async *stream(request) {
      requests.push(request);
      const next = replies.shift() ?? say("ok");
      if (next instanceof Error) throw next;
      for (const event of next) yield event;
    },
  };
}

const open = (provider: ModelProvider, sessionKey: string, handover?: { text: string; from: string; outsideContent: string | null }) =>
  openSession({ dataFolder: folder, sessionKey, provider, route: "ollama", model: "m", buildSystemPrompt: async () => "You are hubnx Agent.", tools: [], askPerson: async () => "no", grants: fileGrantStore(join(folder, "grants.json")), timeZone: "UTC", memory: "not_loaded", ...(handover ? { handover } : {}) });

describe("a handover between AIs", () => {
  it("is written by the AI before, and opens the next conversation, labelled as that AI's", async () => {
    const before = model([say("Booked the dentist for Tuesday."), say("We were planning a trip to Porto; the hotel is booked, the train isn't.")]);
    const first = open(before, "main-1");
    await first.send([{ type: "text", text: "Book the dentist for Tuesday, then let's plan Porto" }]);
    const handover = await first.handover();
    expect(handover).toEqual({ text: "We were planning a trip to Porto; the hotel is booked, the train isn't.", outsideContent: null });
    expect(JSON.stringify(before.requests.at(-1)?.messages)).toContain("Book the dentist for Tuesday");

    const after = model([say("Let's book the train.")]);
    const next = open(after, "main-2", { ...handover!, from: "your ChatGPT plan" });
    await next.send([{ type: "text", text: "Where were we?" }]);
    const { events } = await readLog(sessionLogPath(folder, "main-2"));
    const start = events.find((event) => event.type === "series_started");
    expect(start?.type === "series_started" && start.summary).toContain("Handover written by your ChatGPT plan, the AI before this one");
    expect(start?.type === "series_started" && start.summary).toContain("the train isn't");
  });

  it("is nothing when the AI before can't write one and there's no summary, and nothing before any message", async () => {
    const limited = model([say("Done."), new ModelError({ kind: "rate_limited", provider: "Scripted", message: "limit reached" })]);
    const first = open(limited, "main-1");
    expect(await first.handover()).toBeNull();
    await first.send([{ type: "text", text: "Hello" }]);
    expect(await first.handover()).toBeNull();
  });
});
