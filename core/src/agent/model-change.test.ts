// Another model from the same company (docs/decisions/v1-step2.md › 2d): the conversation goes on with it, and the
// earlier model's provider-only reasoning (Anthropic's signed thinking, OpenAI's encrypted reasoning) stays behind.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelEvent, ModelProvider, ModelRequest, Usage } from "../models/index.ts";
import { fileGrantStore } from "../safety/grants.ts";
import { activityLines } from "./activity.ts";
import { readLog, sessionLogPath } from "./session-log.ts";
import { openSession } from "./session.ts";

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "surehand-model-change-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
});

const usage: Usage = { inputTokens: 10, outputTokens: 10, cachedInputTokens: 0, cacheWriteInputTokens: 0, reportedCostUsd: null };

function model(reply: ModelEvent[]): ModelProvider & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    displayName: "Anthropic",
    requests,
    async *stream(request) {
      requests.push(request);
      for (const event of reply) yield event;
    },
  };
}

const open = (provider: ModelProvider, modelId: string) =>
  openSession({ dataFolder: folder, sessionKey: "main-1", provider, route: "anthropic", model: modelId, buildSystemPrompt: async () => "You are hubnx Agent.", tools: [], askPerson: async () => "no", grants: fileGrantStore(join(folder, "grants.json")), timeZone: "UTC", memory: "not_loaded" });

describe("choosing another model from the same company", () => {
  it("keeps the conversation, sends it to the new model, and leaves the old model's reasoning behind", async () => {
    const signed = { format: "anthropic-messages" as const, content: [{ type: "thinking", thinking: "…", signature: "sig-sonnet" }, { type: "text", text: "Porto it is." }] };
    const first = model([{ type: "text", delta: "Porto it is." }, { type: "done", stopReason: "finished", usage, replay: signed }]);
    await open(first, "claude-sonnet-5-5").send([{ type: "text", text: "Let's plan a trip to Porto" }]);

    const second = model([{ type: "text", delta: "The train, then." }, { type: "done", stopReason: "finished", usage }]);
    await open(second, "claude-opus-5-5").send([{ type: "text", text: "What's left to book?" }]);

    const sent = second.requests[0]!;
    expect(sent.model).toBe("claude-opus-5-5");
    expect(JSON.stringify(sent.messages)).toContain("Let's plan a trip to Porto");
    expect(JSON.stringify(sent.messages)).toContain("Porto it is.");
    expect(JSON.stringify(sent.messages)).not.toContain("sig-sonnet");
    const { events } = await readLog(sessionLogPath(folder, "main-1"));
    expect(events.filter((event) => event.type === "series_started")).toHaveLength(1);
    expect(events.find((event) => event.type === "model_changed")).toMatchObject({ model: "claude-opus-5-5" });
    expect(activityLines(events, { timeZone: "UTC" }).map((line) => line.text)).toContain("Went on with claude-opus-5-5, the AI you chose");

    // Opened again on the same model: nothing more is recorded.
    await open(model([{ type: "text", delta: "Done." }, { type: "done", stopReason: "finished", usage }]), "claude-opus-5-5").send([{ type: "text", text: "Thanks" }]);
    expect((await readLog(sessionLogPath(folder, "main-1"))).events.filter((event) => event.type === "model_changed")).toHaveLength(1);
  });
});
